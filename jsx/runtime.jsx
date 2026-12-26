// Runs inside Photoshop's ExtendScript engine (ES3: no JSON, no Array.indexOf, no const/let).
// Mirrors the UXP plugin's operations so both engines accept the same batchPlay-style JSON.
var __psmcp = (function () {
  function tid(name) {
    if (name === "null" || name === "_target") return charIDToTypeID("null");
    if (name.length === 5 && name.charAt(0) === "$") return charIDToTypeID(name.substring(1));
    return stringIDToTypeID(name);
  }
  function sid(id) {
    var s = typeIDToStringID(id);
    return s ? s : "$" + typeIDToCharID(id);
  }
  function isArray(v) { return Object.prototype.toString.call(v) === "[object Array]"; }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  function quote(s) {
    var out = '"', i, c, h;
    for (i = 0; i < s.length; i++) {
      c = s.charCodeAt(i);
      if (c === 34) out += '\\"';
      else if (c === 92) out += "\\\\";
      else if (c < 32 || c > 126) { h = c.toString(16); while (h.length < 4) h = "0" + h; out += "\\u" + h; }
      else out += s.charAt(i);
    }
    return out + '"';
  }
  function stringify(v, depth) {
    var parts = [], i, k, t = typeof v;
    depth = depth || 0;
    if (v === null || v === undefined || t === "function") return "null";
    if (t === "number") return isFinite(v) ? String(v) : "null";
    if (t === "boolean") return String(v);
    if (t === "string") return quote(v);
    if (depth > 40) return "null";
    if (isArray(v)) {
      for (i = 0; i < v.length; i++) parts.push(stringify(v[i], depth + 1));
      return "[" + parts.join(",") + "]";
    }
    // Host DOM objects are huge and cyclic: only plain objects are walked.
    if (v.constructor !== Object) return quote(String(v));
    for (k in v) if (has(v, k) && typeof v[k] !== "function") parts.push(quote(k) + ":" + stringify(v[k], depth + 1));
    return "{" + parts.join(",") + "}";
  }

  function readBinary(path) {
    var f = new File(path), data;
    f.encoding = "BINARY";
    if (!f.open("r")) throw new Error("Cannot read " + path);
    data = f.read();
    f.close();
    return data;
  }

  function toReference(v) {
    if (isArray(v._ref)) v = v._ref;
    var ref = new ActionReference(), list = isArray(v) ? v : [v], i, e, cls;
    for (i = 0; i < list.length; i++) {
      e = list[i];
      cls = tid(e._ref || "property");
      if (has(e, "_property")) ref.putProperty(cls, tid(e._property));
      else if (has(e, "_id")) ref.putIdentifier(cls, e._id);
      else if (has(e, "_index")) ref.putIndex(cls, e._index);
      else if (has(e, "_name")) ref.putName(cls, e._name);
      else if (has(e, "_offset")) ref.putOffset(cls, e._offset);
      else if (has(e, "_enum")) ref.putEnumerated(cls, tid(e._enum), tid(e._value));
      else ref.putClass(cls);
    }
    return ref;
  }
  function isReference(v) {
    // [{_ref: [...]}] is a list of whole references, not one reference.
    if (isArray(v)) return v.length > 0 && !isArray(v[0]) && isReference(v[0]) && !isArray(v[0]._ref);
    return v !== null && typeof v === "object" && !has(v, "_obj") && (has(v, "_ref") || has(v, "_property"));
  }

  // `put(method, args)` abstracts over ActionDescriptor (keyed) and ActionList (positional).
  function putValue(put, v) {
    var t = typeof v, list, i;
    if (v === null || v === undefined) return;
    if (t === "boolean") put("putBoolean", [v]);
    else if (t === "string") put("putString", [v]);
    else if (t === "number") {
      if (v === Math.floor(v) && Math.abs(v) < 2147483648) put("putInteger", [v]);
      else put("putDouble", [v]);
    }
    else if (isReference(v)) put("putReference", [toReference(v)]);
    else if (isArray(v)) {
      list = new ActionList();
      for (i = 0; i < v.length; i++) putValue(function (m, a) { list[m].apply(list, a); }, v[i]);
      put("putList", [list]);
    }
    else if (has(v, "_path")) put("putPath", [new File(v._path)]);
    else if (has(v, "_unit")) put("putUnitDouble", [tid(v._unit), v._value]);
    else if (has(v, "_enum")) put("putEnumerated", [tid(v._enum), tid(v._value)]);
    else if (has(v, "_class")) put("putClass", [tid(v._class)]);
    else if (has(v, "_rawData")) put("putData", [readBinary(v._data)]);
    else put("putObject", [tid(v._obj || "object"), toDescriptor(v)]);
  }
  function toDescriptor(o) {
    var d = new ActionDescriptor(), k;
    function putter(key) {
      return function (m, a) { d[m].apply(d, [tid(key)].concat(a)); };
    }
    for (k in o) {
      if (!has(o, k) || k === "_obj" || k === "_options") continue;
      putValue(putter(k), o[k]);
    }
    return d;
  }

  function fromReference(ref) {
    var out = [], form, cls, e;
    while (true) {
      try { form = ref.getForm(); cls = ref.getDesiredClass(); } catch (err) { break; }
      if (!cls) break;
      e = { _ref: sid(cls) };
      if (form === ReferenceFormType.IDENTIFIER) e._id = ref.getIdentifier();
      else if (form === ReferenceFormType.INDEX) e._index = ref.getIndex();
      else if (form === ReferenceFormType.NAME) e._name = ref.getName();
      else if (form === ReferenceFormType.OFFSET) e._offset = ref.getOffset();
      else if (form === ReferenceFormType.PROPERTY) e._property = sid(ref.getPropertyKey ? ref.getPropertyKey() : 0);
      else if (form === ReferenceFormType.ENUMERATED) { e._enum = sid(ref.getEnumeratedType()); e._value = sid(ref.getEnumeratedValue()); }
      out.push(e);
      try { ref = ref.getContainer(); } catch (err2) { break; }
    }
    return out;
  }
  function getValue(c, k) {
    var t = c.getType(k), T = DescValueType, i, list, out;
    if (t === T.BOOLEANTYPE) return c.getBoolean(k);
    if (t === T.STRINGTYPE) return c.getString(k);
    if (t === T.INTEGERTYPE) return c.getInteger(k);
    if (t === T.DOUBLETYPE) return c.getDouble(k);
    if (t === T.LARGEINTEGERTYPE) return c.getLargeInteger(k);
    if (t === T.UNITDOUBLE) return { _unit: sid(c.getUnitDoubleType(k)), _value: c.getUnitDoubleValue(k) };
    if (t === T.ENUMERATEDTYPE) return { _enum: sid(c.getEnumerationType(k)), _value: sid(c.getEnumerationValue(k)) };
    if (t === T.OBJECTTYPE) return fromDescriptor(c.getObjectValue(k), sid(c.getObjectType(k)));
    if (t === T.REFERENCETYPE) return fromReference(c.getReference(k));
    if (t === T.CLASSTYPE) return { _class: sid(c.getClass(k)) };
    if (t === T.ALIASTYPE) { try { return { _path: c.getPath(k).fsName }; } catch (e) { return { _path: null }; } }
    if (t === T.LISTTYPE) {
      list = c.getList(k); out = [];
      for (i = 0; i < list.count; i++) out.push(getValue(list, i));
      return out;
    }
    return { _rawData: "omitted" };
  }
  function fromDescriptor(d, name) {
    var o = {}, i, k;
    if (name) o._obj = name;
    for (i = 0; i < d.count; i++) {
      k = d.getKey(i);
      try { o[sid(k)] = getValue(d, k); } catch (e) { o[sid(k)] = null; }
    }
    return o;
  }

  function runCommand(c, interactive) {
    var mode = interactive ? DialogModes.ALL : DialogModes.NO, r;
    if (c._obj === "get") r = executeActionGet(toReference(c._target));
    else r = executeAction(tid(c._obj), toDescriptor(c), mode);
    return fromDescriptor(r);
  }

  function activeDoc() { return app.documents.length ? app.activeDocument : null; }
  function docInfo(d) {
    var path = null, profile = null;
    try { path = d.fullName.fsName; } catch (e) {}
    try { profile = d.colorProfileName; } catch (e2) {}
    return {
      id: d.id, name: d.name, path: path, saved: d.saved,
      width: d.width.as("px"), height: d.height.as("px"), resolution: d.resolution,
      mode: String(d.mode).replace("DocumentMode.", ""),
      bitsPerChannel: String(d.bitsPerChannel).replace("BitsPerChannelType.", ""),
      profile: profile, active: d.id === app.activeDocument.id
    };
  }
  function docById(id) {
    var i;
    if (!id) { if (!app.documents.length) throw new Error("No document is open"); return app.activeDocument; }
    for (i = 0; i < app.documents.length; i++) if (app.documents[i].id === id) return app.documents[i];
    throw new Error("No open document has id " + id);
  }
  function findLayer(parent, id) {
    var i, l, hit;
    for (i = 0; i < parent.layers.length; i++) {
      l = parent.layers[i];
      if (l.id === id) return l;
      if (l.typename === "LayerSet") { hit = findLayer(l, id); if (hit) return hit; }
    }
    return null;
  }
  function tempCopy(d, merged) { app.activeDocument = d; return d.duplicate("__psmcp_preview", merged); }

  var ops = {};
  ops.status = function () {
    return { app: app.name, version: app.version, build: app.build, documents: app.documents.length, locale: app.locale };
  };
  ops.docs = function () {
    var out = [], i;
    for (i = 0; i < app.documents.length; i++) out.push(docInfo(app.documents[i]));
    return out;
  };
  ops.batch = function (a) {
    var results = [], failed = null, doc = activeDoc(), before = null;
    if (a.history && doc) before = doc.activeHistoryState;
    function body() {
      var i;
      for (i = 0; i < a.commands.length; i++) {
        try { results.push(runCommand(a.commands[i], a.interactive)); }
        catch (e) {
          results.push({ _obj: "error", message: String(e.message || e), result: e.number || -1 });
          if (!a.continueOnError) { failed = { index: i, message: String(e.message || e) }; return; }
        }
      }
    }
    if (before) {
      __psmcp_body = body;
      doc.suspendHistory(a.history, "__psmcp_body()");
      __psmcp_body = null;
      if (failed) { app.activeDocument = doc; doc.activeHistoryState = before; }
    } else body();
    return { results: results, failed: failed, rolledBack: !!(failed && before) };
  };
  ops.tree = function (a) {
    var d = docById(a.documentId), items = [], i, j, n, bg, item, ref, r;
    function prop(cls, key) {
      ref = new ActionReference();
      ref.putProperty(charIDToTypeID("Prpr"), tid(key));
      if (cls === "document") ref.putIdentifier(tid("document"), d.id);
      else { ref.putIndex(tid("layer"), cls); ref.putIdentifier(tid("document"), d.id); }
      r = executeActionGet(ref);
      return r.hasKey(tid(key)) ? getValue(r, tid(key)) : undefined;
    }
    n = prop("document", "numberOfLayers");
    bg = !!prop("document", "hasBackgroundLayer");
    for (i = bg ? 0 : 1; i <= n; i++) {
      item = {};
      for (j = 0; j < a.keys.length; j++) { try { item[a.keys[j]] = prop(i, a.keys[j]); } catch (e) {} }
      if (item.layerID !== undefined) items.push(item);
    }
    return { document: docInfo(d), items: items };
  };
  ops.preview = function (a) {
    var active = app.activeDocument, d = docById(a.documentId), copy, f, o, w, h, k, b;
    try {
      app.activeDocument = d;
      if (a.layerId) {
        var keep = d.activeLayer;
        runCommand({ _obj: "select", _target: [{ _ref: "layer", _id: a.layerId }], makeVisible: false });
        runCommand({ _obj: "make", _target: [{ _ref: "document" }], using: [{ _ref: "layer", _enum: "ordinal", _value: "targetEnum" }] });
        copy = app.activeDocument;
        app.activeDocument = d; d.activeLayer = keep; app.activeDocument = copy;
        try { copy.trim(TrimType.TRANSPARENT); } catch (e0) {}
        copy.flatten();
      } else { copy = tempCopy(d, true); copy.flatten(); }
      b = a.bounds;
      if (b) copy.crop([UnitValue(b.left, "px"), UnitValue(b.top, "px"), UnitValue(b.right, "px"), UnitValue(b.bottom, "px")]);
      if (copy.mode !== DocumentMode.RGB) copy.changeMode(ChangeMode.RGB);
      if (copy.bitsPerChannel !== BitsPerChannelType.EIGHT) copy.bitsPerChannel = BitsPerChannelType.EIGHT;
      w = copy.width.as("px"); h = copy.height.as("px");
      k = Math.min(1, a.maxSize / Math.max(w, h));
      if (k < 1) copy.resizeImage(UnitValue(Math.max(1, Math.round(w * k)), "px"), UnitValue(Math.max(1, Math.round(h * k)), "px"), 72, ResampleMethod.BICUBICSHARPER);
      f = new File(a.file);
      o = new JPEGSaveOptions(); o.quality = 9; o.embedColorProfile = true;
      copy.saveAs(f, o, true, Extension.LOWERCASE);
      return { file: a.file, width: copy.width.as("px"), height: copy.height.as("px"), sourceWidth: w, sourceHeight: h };
    } finally {
      if (copy) copy.close(SaveOptions.DONOTSAVECHANGES);
      app.activeDocument = active;
    }
  };
  ops.moveLayer = function (a) {
    var d = docById(a.documentId), l = findLayer(d, a.layerId), r = findLayer(d, a.relativeTo);
    if (!l || !r) throw new Error("Layer not found: " + (l ? a.relativeTo : a.layerId));
    l.move(r, ElementPlacement[a.placement]);
    return { moved: true };
  };
  ops.history = function (a) {
    var d = docById(a.documentId), out = [], i;
    for (i = 0; i < d.historyStates.length; i++)
      out.push({ index: i, name: d.historyStates[i].name, snapshot: d.historyStates[i].snapshot, current: d.historyStates[i] === d.activeHistoryState });
    return out;
  };
  ops.fonts = function () {
    var out = [], i, f;
    for (i = 0; i < app.fonts.length; i++) { f = app.fonts[i]; out.push({ postScriptName: f.postScriptName, family: f.family, style: f.style }); }
    return out;
  };
  ops.actions = function () {
    var sets = [], i, j, ref, d, set, n;
    for (i = 1; ; i++) {
      ref = new ActionReference(); ref.putIndex(tid("actionSet"), i);
      try { d = executeActionGet(ref); } catch (e) { break; }
      set = { set: d.getString(tid("name")), actions: [] };
      n = d.getInteger(tid("numberOfChildren"));
      for (j = 1; j <= n; j++) {
        ref = new ActionReference(); ref.putIndex(tid("action"), j); ref.putIndex(tid("actionSet"), i);
        set.actions.push(executeActionGet(ref).getString(tid("name")));
      }
      sets.push(set);
    }
    return sets;
  };
  ops.eval = function (a) {
    return (new Function("args", a.code))(a.args || {});
  };

  function run(request, outPath) {
    var reply, f, dialogs = app.displayDialogs, ruler = app.preferences.rulerUnits;
    try {
      app.displayDialogs = request.args.interactive ? DialogModes.ALL : DialogModes.NO;
      app.preferences.rulerUnits = Units.PIXELS;
      reply = { ok: true, value: ops[request.op](request.args) };
    } catch (e) {
      reply = { ok: false, error: String(e.message || e), line: e.line || null };
    } finally {
      app.preferences.rulerUnits = ruler;
      app.displayDialogs = dialogs;
    }
    f = new File(outPath);
    f.encoding = "UTF-8";
    if (!f.open("w")) throw new Error("Cannot write " + outPath);
    f.write(stringify(reply));
    f.close();
    return "ok";
  }
  return { run: run, toDescriptor: toDescriptor, fromDescriptor: fromDescriptor, stringify: stringify };
})();
var __psmcp_body = null;
