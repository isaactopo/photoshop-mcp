import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { readFileSync, writeFileSync } from "node:fs";

/** Minimal stand-in for ExtendScript's Action Manager, strict about types like the real one. */
export function createHost({ execute = () => ({}), get = () => ({}) } = {}) {
  const ids = new Map(), names = new Map();
  const id = (s) => { if (!ids.has(s)) { ids.set(s, ids.size + 1000); names.set(ids.get(s), s); } return ids.get(s); };
  const T = Object.fromEntries(["BOOLEANTYPE", "STRINGTYPE", "INTEGERTYPE", "DOUBLETYPE", "LARGEINTEGERTYPE", "UNITDOUBLE", "ENUMERATEDTYPE", "OBJECTTYPE", "REFERENCETYPE", "CLASSTYPE", "ALIASTYPE", "LISTTYPE", "RAWTYPE"].map((k) => [k, k]));
  const FORM = Object.fromEntries(["IDENTIFIER", "INDEX", "NAME", "OFFSET", "PROPERTY", "ENUMERATED", "CLASSTYPE"].map((k) => [k, k]));
  const check = (ok, what) => { if (!ok) throw new Error("Illegal argument: " + what); };
  const num = (v) => check(typeof v === "number", "number"), isId = (v) => check(names.has(v), "unknown id " + v);
  const put = {
    putBoolean: (v) => (check(typeof v === "boolean", "boolean"), { t: T.BOOLEANTYPE, v }), putString: (v) => (check(typeof v === "string", "string"), { t: T.STRINGTYPE, v }),
    putInteger: (v) => (check(Number.isInteger(v), "integer"), { t: T.INTEGERTYPE, v }), putDouble: (v) => (num(v), { t: T.DOUBLETYPE, v }),
    putUnitDouble: (u, v) => (isId(u), num(v), { t: T.UNITDOUBLE, u, v }), putEnumerated: (e, v) => (isId(e), isId(v), { t: T.ENUMERATEDTYPE, e, v }),
    putObject: (c, v) => (isId(c), check(v instanceof ActionDescriptor, "descriptor"), { t: T.OBJECTTYPE, c, v }), putReference: (v) => (check(v instanceof ActionReference, "reference"), { t: T.REFERENCETYPE, v }),
    putClass: (v) => (isId(v), { t: T.CLASSTYPE, v }), putPath: (v) => (check(v instanceof File, "file"), { t: T.ALIASTYPE, v }), putList: (v) => (check(v instanceof ActionList, "list"), { t: T.LISTTYPE, v }), putData: (v) => ({ t: T.RAWTYPE, v }),
  };
  const read = { getBoolean: "v", getString: "v", getInteger: "v", getDouble: "v", getUnitDoubleType: "u", getUnitDoubleValue: "v", getEnumerationType: "e", getEnumerationValue: "v", getObjectType: "c", getObjectValue: "v", getReference: "v", getClass: "v", getPath: "v", getList: "v", getType: "t" };
  class ActionDescriptor { m = new Map(); get count() { return this.m.size; } getKey(i) { return [...this.m.keys()][i]; } hasKey(k) { return this.m.has(k); } }
  class ActionList { a = []; get count() { return this.a.length; } }
  for (const [name, make] of Object.entries(put)) {
    ActionDescriptor.prototype[name] = function (k, ...a) { isId(k); this.m.set(k, make(...a)); };
    ActionList.prototype[name] = function (...a) { this.a.push(make(...a)); };
  }
  for (const [name, field] of Object.entries(read)) {
    ActionDescriptor.prototype[name] = function (k) { return this.m.get(k)[field]; };
    ActionList.prototype[name] = function (i) { return this.a[i][field]; };
  }
  class ActionReference {
    parts = []; at = 0;
    getForm() { return this.parts[this.at]?.form; } getDesiredClass() { return this.parts[this.at]?.cls; }
    getContainer() { const r = new ActionReference(); r.parts = this.parts; r.at = this.at + 1; return r; }
  }
  for (const [name, form] of [["Identifier", "IDENTIFIER"], ["Index", "INDEX"], ["Name", "NAME"], ["Offset", "OFFSET"], ["Class", "CLASSTYPE"]]) {
    ActionReference.prototype["put" + name] = function (cls, v) { isId(cls); this.parts.push({ form: FORM[form], cls, v }); };
    ActionReference.prototype["get" + name] = function () { return this.parts[this.at].v; };
  }
  ActionReference.prototype.putProperty = function (cls, v) { isId(cls); isId(v); this.parts.push({ form: "PROPERTY", cls, v }); };
  ActionReference.prototype.putEnumerated = function (cls, e, v) { isId(cls); isId(e); isId(v); this.parts.push({ form: "ENUMERATED", cls, e, v }); };
  ActionReference.prototype.getEnumeratedType = function () { return this.parts[this.at].e; };
  ActionReference.prototype.getEnumeratedValue = function () { return this.parts[this.at].v; };
  class File {
    constructor(p) { this.fsName = p; }
    open(mode) { this.buf = ""; this.mode = mode; return true; } read() { return readFileSync(this.fsName, "latin1"); } write(s) { this.buf += s; } close() { if (this.mode === "w") writeFileSync(this.fsName, this.buf); }
  }
  const refJson = (r) => r.parts.map((p) => ({ cls: names.get(p.cls), form: p.form, v: p.form === "PROPERTY" ? names.get(p.v) : p.v }));
  const context = vm.createContext({
    ActionDescriptor, ActionList, ActionReference, File, DescValueType: T, ReferenceFormType: FORM, DialogModes: { NO: "NO", ALL: "ALL" }, Units: { PIXELS: "px" },
    // Four-character codes and string ids share one table; "null" and "$..." stay recognisable.
    charIDToTypeID: (s) => { check(s.length === 4, "char id"); return id(s === "null" ? "null" : "$" + s); }, stringIDToTypeID: (s) => { check(typeof s === "string" && s, "string id"); return id(s); },
    typeIDToStringID: (i) => (names.get(i) ?? "").startsWith("$") ? "" : names.get(i) ?? "", typeIDToCharID: (i) => names.get(i).slice(1),
    app: { displayDialogs: "ALL", preferences: { rulerUnits: "cm" }, documents: { length: 0 }, name: "Adobe Photoshop", version: "27.0.0" },
  });
  const from = (o) => context.__psmcp.toDescriptor(o);
  context.executeAction = (event, desc) => from(execute(names.get(event), context.__psmcp.fromDescriptor(desc, names.get(event))));
  context.executeActionGet = (ref) => from(get(refJson(ref)));
  return { context, runner: async (script) => { vm.runInContext(await readFile(script, "utf8"), context); } };
}

/** An engine that records calls and answers like Photoshop with one open document. */
export class FakePhotoshop {
  commands = [];
  calls = [];
  documents = [{ id: 1, name: "Test.psd", path: "/tmp/Test.psd", saved: true, width: 1000, height: 800, resolution: 144, active: true }];
  items = [];
  answers = {};
  uxp = { available: () => true, info: { version: "27.0.0" } };
  es = { available: () => false };
  async call(op, args, options) {
    this.calls.push({ op, args, options });
    if (op === "docs") return structuredClone(this.documents);
    if (op === "tree") return { document: this.documents[0], items: this.items };
    if (op === "preview") return { base64: "AAAA", mimeType: "image/jpeg", width: 10, height: 8 };
    if (op === "fonts") return [{ postScriptName: "Helvetica-Bold", family: "Helvetica", style: "Bold" }];
    return {};
  }
  async batch(commands, options) {
    this.commands.push(...commands);
    this.calls.push({ op: "batch", commands, options });
    return commands.map((c) => {
      if (c._obj === "generativeUpscale") this.documents = [{ ...this.documents[0], active: false }, { ...this.documents[0], id: 2, active: true }];
      if (c._obj !== "get") return {};
      const key = c._target[0]._property;
      return { layerID: { layerID: 7 }, name: { name: "Layer 7" }, selection: { selection: { left: 0, top: 0, right: 10, bottom: 10 } }, ...this.answers }[key] ?? { [key]: undefined };
    });
  }
}
