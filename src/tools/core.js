import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { findPhotoshop } from "../bridge/extendscript.js";
import { edges } from "../descriptors.js";
import { DESTROY, EDIT, READ, args, box, documentInfo, layerId, previewContent, text } from "./common.js";
import { TOPICS } from "../reference.js";

const descriptor = z.looseObject({ _obj: z.string() });
const engine = z.enum(["auto", "uxp", "extendscript"]).optional();

export default (tool, ps) => {
  tool("status", "Check the connection first: which engines work, the Photoshop version and the open documents. With launch: true, opens Photoshop if needed (macOS).",
    { launch: z.boolean().optional() }, READ,
    async ({ launch }) => {
      if (launch) {
        const app = findPhotoshop();
        if (!app) throw new Error("Photoshop was not found. Open it by hand or set PHOTOSHOP_APP.");
        await promisify(execFile)("/usr/bin/open", ["-a", app]);
      }
      const engines = {
        uxp: ps.uxp.available() ? { connected: true, ...ps.uxp.info } : { connected: false },
        extendscript: { available: ps.es.available() },
      };
      // Asking ExtendScript for its status would itself launch Photoshop, so only a live plugin is queried here.
      if (!ps.uxp.available() && !ps.es.available()) return text({ engines, hint: "Open Photoshop and check that the MCP Bridge plugin is installed." });
      return text({ engines, photoshop: await ps.call("status"), documents: await ps.call("docs") });
    });

  tool("preview", "See the document, one layer or a region as an image. Use it to check results after edits.",
    { document: args.document, layer: layerId.optional(), region: box.optional(), max_size: z.number().int().min(64).max(4096).default(1024) }, READ,
    async ({ document, layer, region, max_size }) => {
      let layerID = layer;
      if (typeof layer === "string") {
        const [found] = await ps.batch([{ _obj: "get", _target: [{ _ref: "property", _property: "layerID" }, { _ref: "layer", _name: layer }, ...(document ? [{ _ref: "document", _id: document }] : [])] }]);
        layerID = found.layerID;
      }
      return { content: await previewContent(ps, { documentId: document, layerId: layerID, bounds: region && edges(region), maxSize: max_size }) };
    });

  tool("screenshot", "See Photoshop's own windows from outside, dialogs included. Use it when a call times out or Photoshop seems hung or waiting: it works without Photoshop answering. To judge the artwork use preview instead. macOS only, needs the Screen Recording permission. Other apps are never captured.",
    { max_size: z.number().int().min(256).max(4096).default(1400) }, READ,
    async ({ max_size }) => {
      const { info, images } = await ps.screen.capture({ maxSize: max_size });
      return { content: [...text(info).content, ...images.map((data) => ({ type: "image", data, mimeType: "image/jpeg" }))] };
    });

  tool("sample_colors", "Read exact colours of a region as a grid of averaged samples. A 1x1 region is an eyedropper. Needs the plugin.",
    { document: args.document, layer: z.number().int().optional(), region: box.optional(), grid: z.number().int().min(1).max(64).default(8) }, READ,
    async ({ document, layer, region, grid }) => {
      const r = await ps.call("pixels", { documentId: document, layerId: layer, bounds: region && edges(region), grid });
      const hex = r.colors.map((c) => (c.length < 3 ? c : "#" + c.slice(0, 3).map((v) => v.toString(16).padStart(2, "0")).join("") + (c[3] !== undefined && c[3] < 255 ? ` a=${c[3]}` : "")));
      const rows = Array.from({ length: r.height }, (_, y) => hex.slice(y * r.width, (y + 1) * r.width));
      return text({ columns: r.width, rows });
    });

  tool("batch_play", "Run any Photoshop command as raw batchPlay (Action Manager) descriptors. This reaches every feature that has no dedicated tool. Read the 'batchplay' reference for the format, or use record_actions to learn a descriptor by watching it.",
    {
      commands: z.array(descriptor).min(1),
      history_name: z.string().optional().describe("Group everything in one undo step and roll back on failure. Leave out when commands open, close or switch documents"),
      show_dialogs: z.boolean().default(false).describe("Let Photoshop show its dialogs for the person to complete"),
      continue_on_error: z.boolean().default(false),
      timeout_seconds: z.number().int().min(1).max(3600).default(120),
      engine,
    }, DESTROY,
    async ({ commands, history_name, show_dialogs, continue_on_error, timeout_seconds, engine }) =>
      text(await ps.batch(commands, { history: history_name, interactive: show_dialogs, continueOnError: continue_on_error, timeout: timeout_seconds * 1000, engine })));

  tool("get_properties", "Read raw properties of the app, a document, layer, channel, path, action or any other Photoshop object. Leave `property` out for everything (large).",
    {
      of: z.enum(["application", "document", "layer", "channel", "path", "historyState", "adjustmentLayer", "textLayer", "animationClass", "timelineObjectClass"]).default("layer"),
      id: z.number().int().optional(), name: z.string().optional(),
      properties: z.array(z.string()).optional().describe('e.g. ["layerEffects","textKey","smartObject","adjustment","boundsNoEffects"]'),
    }, READ,
    async ({ of, id, name, properties }) => {
      const target = id !== undefined ? { _ref: of, _id: id } : name !== undefined ? { _ref: of, _name: name } : { _ref: of, _enum: "ordinal", _value: "targetEnum" };
      const commands = (properties ?? [null]).map((p) => ({ _obj: "get", _target: p ? [{ _ref: "property", _property: p }, target] : [target] }));
      return text(Object.assign({}, ...(await ps.batch(commands, { continueOnError: true }))));
    });

  if (process.env.PHOTOSHOP_MCP_DISABLE_SCRIPTS !== "1") {
    tool("run_script", "Run JavaScript inside Photoshop when no other tool fits. language 'uxp' is modern async JS with photoshop, app, core, action, constants, uxp and args in scope, already inside executeAsModal. 'extendscript' is ES3 with the classic DOM. Use `return` for the result, as plain data. Set PHOTOSHOP_MCP_DISABLE_SCRIPTS=1 to remove this tool.",
      { language: z.enum(["uxp", "extendscript"]), code: z.string().min(1), args: z.record(z.string(), z.unknown()).optional(), timeout_seconds: z.number().int().min(1).max(3600).default(120) }, DESTROY,
      async ({ language, code, args: values, timeout_seconds }) =>
        text({ result: await ps.call("eval", { code, args: values }, { engine: language, timeout: timeout_seconds * 1000 }) }));
  }

  tool("menu_command", "Find Photoshop menu commands by title (in the app's language) or run one by its id. Commands that open a dialog wait for the person. Needs the plugin.",
    { find: z.string().optional(), command_id: z.number().int().optional() }, DESTROY,
    async ({ find, command_id }) => {
      if (command_id === undefined && !find) throw new Error("Give find or command_id");
      return text(await ps.call("menu", { list: find, commandId: command_id }, { timeout: 600_000 }));
    });

  tool("record_actions", "Learn from the person: start, let them do something by hand in Photoshop, then stop to get the exact descriptors, ready for batch_play. Needs the plugin.",
    { mode: z.enum(["start", "read", "stop"]) }, EDIT,
    async ({ mode }) => text(await ps.call("record", { mode })));

  tool("reference", "Built-in guide to Photoshop descriptors, units and recipes for features without a dedicated tool.",
    { topic: z.enum(Object.keys(TOPICS)) }, READ, async ({ topic }) => text(TOPICS[topic]));

  tool("list_fonts", "Search installed fonts. Text tools need the PostScript name.",
    { search: z.string().optional(), limit: z.number().int().min(1).max(500).default(50) }, READ,
    async ({ search = "", limit }) => {
      const q = search.toLowerCase();
      const fonts = (await ps.call("fonts")).filter((f) => `${f.postScriptName} ${f.family} ${f.style}`.toLowerCase().includes(q));
      return text({ total: fonts.length, fonts: fonts.slice(0, limit) });
    });

  tool("history", "List undo states, step back or forward, jump to a state, or make and restore snapshots.",
    { document: args.document, action: z.enum(["list", "undo", "redo", "go_to", "snapshot", "restore_snapshot"]), steps: z.number().int().min(1).max(100).default(1), index: z.number().int().min(0).optional().describe("From list, for go_to"), name: z.string().optional() }, EDIT,
    async ({ document, action, steps, index, name }) => {
      const doc = await documentInfo(ps, document);
      const pre = document === undefined ? [] : [{ _obj: "select", _target: [{ _ref: "document", _id: doc.id }] }];
      const step = (offset) => ({ _obj: "select", _target: [{ _ref: "historyState", _offset: offset }] });
      if (action === "undo" || action === "redo") await ps.batch([...pre, step(action === "undo" ? -steps : steps)]);
      if (action === "go_to") {
        const states = await ps.call("history", { documentId: doc.id });
        const current = states.findIndex((s) => s.current);
        if (!states[index]) throw new Error("Give the index of a state from action: list");
        if (states[index].snapshot) throw new Error("That state is a snapshot. Use restore_snapshot with its name.");
        if (index !== current) await ps.batch([...pre, step(index - current)]);
      }
      if (action === "snapshot" || action === "restore_snapshot") {
        if (!name) throw new Error("Give the snapshot name");
        await ps.batch([...pre, action === "snapshot"
          ? { _obj: "make", _target: [{ _ref: "snapshotClass" }], from: { _ref: "historyState", _property: "currentHistoryState" }, name, using: { _enum: "historyState", _value: "fullDocument" } }
          : { _obj: "select", _target: [{ _ref: "snapshotClass", _name: name }] }]);
      }
      return text(await ps.call("history", { documentId: doc.id }));
    });
};
