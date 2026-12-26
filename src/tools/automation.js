import { mkdirSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { z } from "zod";
import { active, compact, en } from "../descriptors.js";
import { findLayer, readTree, walk } from "../tree.js";
import { DESTROY, EDIT, READ, args, checkRead, checkWrite, documentInfo, edit, layerId, path, selectDocument, text } from "./common.js";
import { exportTo } from "./documents.js";

const descriptor = z.looseObject({ _obj: z.string() });
const slug = (s) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").trim() || "layer";
const close = { _obj: "close", saving: en("yesNo", "no") };
const outputs = z.array(z.string().regex(/^[^/\\]*\{name\}[^/\\]*\.\w+$/, "Use a file name pattern with {name}, such as {name}@2x.png")).min(1);
const play = (set, action) => ({ _obj: "play", _target: [{ _ref: "action", _name: action }, { _ref: "actionSet", _name: set }] });

export default (tool, ps) => {
  tool("list_actions", "List the recorded actions in the Actions panel.", {}, READ, async () => text(await ps.call("actions")));

  tool("play_action", "Play a recorded action, or load an .atn file first.",
    { set: z.string(), action: z.string(), load: path.optional().describe(".atn file to load first"), document: args.document, preview: args.preview }, DESTROY,
    ({ set, action, load, document, preview }) => edit(ps, `Action ${action}`, { document, preview, history: false, timeout: 1_800_000, commands: [...(load ? [{ _obj: "open", null: checkRead(load) }] : []), play(set, action)] }));

  /** Exports from a throwaway duplicate, so the working document is never touched. */
  const exportLayer = async (doc, layer, file, options) => {
    await ps.batch([...selectDocument(doc.id), { _obj: "select", _target: [{ _ref: "layer", _id: layer.id }], makeVisible: false }]);
    await ps.batch([{ _obj: "make", _target: [{ _ref: "document" }], using: active() }]);
    try {
      if (options.trim) await ps.batch([{ _obj: "trim", trimBasedOn: en("trimBasedOn", "transparency"), top: true, bottom: true, left: true, right: true }], { continueOnError: true });
      if (options.scale !== 100) await ps.batch([{ _obj: "imageSize", width: { _unit: "percentUnit", _value: options.scale }, constrainProportions: true, scaleStyles: true, interfaceIconFrameDimmed: en("interpolationType", "bicubicAutomatic") }]);
      await exportTo(ps, file, { quality: options.quality, overwrite: options.overwrite });
    } finally {
      await ps.batch([close, ...selectDocument(doc.id)]);
    }
  };
  tool("export_layers", "Export layers, groups or artboards as separate files, named after each layer.",
    { document: args.document, layers: args.layers, which: z.enum(["given", "top_level", "all_leaves", "artboards"]).default("top_level").describe("Ignored when layers is given"), folder: path, format: z.enum(["png", "jpg", "webp", "psd", "tif"]).default("png"), scales: z.array(z.number().positive().max(1000)).min(1).default([100]).describe("Percent. Values other than 100 are added to the file name"), trim: z.boolean().default(true), include_hidden: z.boolean().default(false), quality: z.number().min(1).max(100).default(90), overwrite: z.boolean().default(false) }, DESTROY,
    async ({ document, layers: wanted, which, folder, format, scales, trim, include_hidden, quality, overwrite }) => {
      const { document: doc, layers } = await readTree(ps, document);
      const all = [...walk(layers)];
      let chosen;
      if (wanted) chosen = wanted.map((w) => { const l = all.find((x) => x.id === w || x.name === w); if (!l) throw new Error(`Layer not found: ${w}`); return l; });
      else if (which === "given") throw new Error("Give layers");
      else chosen = { top_level: layers, artboards: all.filter((l) => l.kind === "artboard"), all_leaves: all.filter((l) => !l.layers) }[which].filter((l) => include_hidden || l.visible !== false);
      if (!chosen.length) throw new Error("No layers match");
      mkdirSync(folder, { recursive: true });
      const used = new Set(), done = [];
      for (const layer of chosen) {
        let name = slug(layer.name);
        if (used.has(name.toLowerCase())) name += `-${layer.id}`;
        used.add(name.toLowerCase());
        for (const scale of scales) {
          const file = join(folder, `${name}${scale === 100 ? "" : `@${scale}`}.${format}`);
          await exportLayer(doc, layer, file, { trim: trim && layer.kind !== "artboard", scale, quality, overwrite });
          done.push(file);
        }
      }
      return text({ exported: done });
    });

  tool("batch_files", "Process many files: open each, run an action and/or descriptors, export the results and close it without touching the original. One bad file does not stop the rest.",
    { files: z.array(path).min(1), folder: path.describe("Where results go"), outputs: outputs.default(["{name}.png"]).describe("Name patterns. The extension sets the format"), action: z.object({ set: z.string(), action: z.string() }).optional(), commands: z.array(descriptor).optional().describe("batchPlay descriptors run on each file"), max_size: z.number().int().positive().optional().describe("Shrink so the longest side fits"), quality: z.number().min(1).max(100).default(90), overwrite: z.boolean().default(false) }, DESTROY,
    async ({ files, folder, outputs, action, commands = [], max_size, quality, overwrite }) => {
      mkdirSync(folder, { recursive: true });
      const report = [];
      for (const file of files) {
        const targets = outputs.map((p) => join(folder, p.replace("{name}", basename(file, extname(file)))));
        let opened = false;
        try {
          targets.forEach((t) => checkWrite(t, overwrite));
          await ps.batch([{ _obj: "open", null: checkRead(file) }], { timeout: 600_000 });
          opened = true;
          if (action) await ps.batch([play(action.set, action.action)], { timeout: 1_800_000 });
          if (commands.length) await ps.batch(commands, { timeout: 1_800_000 });
          if (max_size) {
            const { width, height } = await documentInfo(ps);
            const side = width >= height ? "width" : "height";
            if (Math.max(width, height) > max_size) await ps.batch([{ _obj: "imageSize", [side]: { _unit: "pixelsUnit", _value: max_size }, constrainProportions: true, scaleStyles: true, interfaceIconFrameDimmed: en("interpolationType", "bicubicAutomatic") }]);
          }
          for (const t of targets) await exportTo(ps, t, { quality, overwrite });
          report.push({ file, outputs: targets });
        } catch (error) {
          report.push({ file, error: error.message });
        } finally {
          if (opened) await ps.batch([close], { continueOnError: true });
        }
      }
      const out = text({ processed: report.filter((r) => !r.error).length, failed: report.filter((r) => r.error).length, report });
      if (report.every((r) => r.error)) out.isError = true;
      return out;
    });

  const change = z.object({ layer: layerId, text: z.string().optional(), image: path.optional().describe("Replaces the contents of a smart object"), visible: z.boolean().optional() });
  tool("fill_template", "Produce many versions of one design: for every record, change texts, swap smart object images and toggle layers, then export. The template is restored after each record.",
    { document: args.document, records: z.array(z.object({ name: z.string(), changes: z.array(change).min(1) })).min(1), folder: path, outputs: outputs.default(["{name}.png"]), quality: z.number().min(1).max(100).default(90), overwrite: z.boolean().default(false) }, DESTROY,
    async ({ document, records, folder, outputs, quality, overwrite }) => {
      const source = await documentInfo(ps, document);
      for (const r of records) for (const c of r.changes) await findLayer(ps, source.id, c.layer); // fail before any work
      mkdirSync(folder, { recursive: true });
      const report = [];
      for (const { name, changes } of records) {
        const targets = outputs.map((p) => join(folder, p.replace("{name}", slug(name))));
        targets.forEach((t) => checkWrite(t, overwrite));
        // Layer ids change in a duplicate, but the order does not.
        const before = [...walk((await readTree(ps, source.id)).layers)];
        await ps.batch([...selectDocument(source.id), { _obj: "duplicate", _target: [{ _ref: "document", _enum: "ordinal", _value: "first" }], name: slug(name) }]);
        try {
          const copy = await documentInfo(ps);
          if (copy.id === source.id) throw new Error("Photoshop did not duplicate the template");
          const after = [...walk((await readTree(ps, copy.id)).layers)];
          const commands = changes.flatMap(({ layer, text: value, image, visible }) => {
            const id = after[before.findIndex((l) => l.id === layer || l.name === layer)].id;
            return [
              { _obj: "select", _target: [{ _ref: "layer", _id: id }], makeVisible: false },
              ...(value === undefined ? [] : [{ _obj: "set", _target: [active("textLayer")], to: { _obj: "textLayer", textKey: value.replace(/\r?\n/g, "\r") } }]),
              ...(image ? [{ _obj: "placedLayerReplaceContents", null: checkRead(image) }] : []),
              ...(visible === undefined ? [] : [{ _obj: visible ? "show" : "hide", _target: [active()] }]),
            ];
          });
          await ps.batch(commands, { timeout: 600_000 });
          for (const t of targets) await exportTo(ps, t, { quality, overwrite });
          report.push({ name, outputs: targets });
        } finally {
          if ((await documentInfo(ps)).id !== source.id) await ps.batch([close, ...selectDocument(source.id)]);
        }
      }
      return text({ made: report });
    });

  tool("animation", "Frame animation and video timeline: build frames, set delays and looping. Export with save_document to .gif.",
    { document: args.document, action: z.enum(["create_frames", "frames_from_layers", "add_frame", "select_frame", "delete_frame", "set_delay", "set_loop", "create_video_timeline"]), frame: z.number().int().min(1).optional(), delay_seconds: z.number().min(0).max(240).optional(), loop: z.union([z.literal("forever"), z.number().int().min(1)]).optional() }, EDIT,
    ({ document, action, frame, delay_seconds, loop }) => {
      const need = (v, what) => { if (v === undefined) throw new Error(`${action} needs ${what}`); return v; };
      const current = [{ _ref: "animationFrameClass", _enum: "ordinal", _value: "targetEnum" }];
      const command = {
        create_frames: () => ({ _obj: "makeFrameAnimation" }), frames_from_layers: () => ({ _obj: "animationFramesFromLayers" }), create_video_timeline: () => ({ _obj: "makeTimeline" }),
        add_frame: () => ({ _obj: "duplicate", _target: current }), delete_frame: () => ({ _obj: "delete", _target: current }),
        select_frame: () => ({ _obj: "select", _target: [{ _ref: "animationFrameClass", _index: need(frame, "frame") }] }),
        set_delay: () => ({ _obj: "set", _target: current, to: { _obj: "animationFrameClass", animationFrameDelay: Math.round(need(delay_seconds, "delay_seconds") * 100) } }),
        set_loop: () => ({ _obj: "set", _target: [{ _ref: "animationClass", _enum: "ordinal", _value: "targetEnum" }], to: compact({ _obj: "animationClass", animationLoopEnum: en("animationLoopType", need(loop, "loop") === "forever" ? "animationLoopForever" : "animationLoopCount"), animationLoopCount: loop === "forever" ? undefined : loop }) }),
      }[action]();
      return edit(ps, `Animation: ${action}`, { document, commands: [...(frame && action !== "select_frame" ? [{ _obj: "select", _target: [{ _ref: "animationFrameClass", _index: frame }] }] : []), command], history: false });
    });
};
