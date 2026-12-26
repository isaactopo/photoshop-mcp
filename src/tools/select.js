import { z } from "zod";
import { active, channel, color, compact, edges, en, labColor, parseSvgPath, pathComponents, pct, point, px, rectangle, selection, when } from "../descriptors.js";
import { EDIT, args, box, checkWrite, colorArg, edit, path, percent, selectionBox, text } from "./common.js";

const OPS = { new: "set", add: "addTo", subtract: "subtractFrom", intersect: "intersectWith" };
/** Channels, masks and transparency need their own events: given one, addTo and the like just replace the selection. */
const CHANNEL_OPS = { add: ["add", "to"], subtract: ["subtract", "from"], intersect: ["$Intr", "$With"] };
const loadChannel = (ref, mode) => {
  if (mode === "new") return { _obj: "set", _target: selection, to: ref.length === 1 ? ref[0] : ref };
  const [event, key] = CHANNEL_OPS[mode];
  return { _obj: event, _target: ref, [key]: selection };
};
const deselect = { _obj: "set", _target: selection, to: en("ordinal", "none") };
const PRESETS = { reds: "reds", yellows: "yellows", greens: "greens", cyans: "cyans", blues: "blues", magentas: "magentas", highlights: "highlights", midtones: "midtones", shadows: "shadows", skin_tones: "skinTone", out_of_gamut: "outOfGamut" };
const workPath = [{ _ref: "path", _property: "workPath" }];
const layerFor = (layer) => (layer === undefined ? [] : [typeof layer === "number" ? { _ref: "layer", _id: layer } : { _ref: "layer", _name: layer }]);

export default (tool, ps) => {
  /** Reports the box that is selected, so an empty result is noticed. */
  const reportSelection = async (result) => {
    result.content.splice(1, 0, ...text({ selection: await selectionBox(ps) }).content);
    return result;
  };

  tool("select_area", "Make a pixel selection: shapes, everything, nothing, inverse, AI subject or sky, similar colour, a layer's contents or mask, a channel or a saved selection.",
    {
      document: args.document, layer: args.layer, what: z.enum(["rectangle", "ellipse", "polygon", "svg_path", "all", "none", "inverse", "reselect", "subject", "sky", "color_range", "magic_wand", "layer_pixels", "layer_mask", "channel", "path"]),
      mode: z.enum(Object.keys(OPS)).default("new"), box: box.optional(), points: z.array(z.object({ x: z.number(), y: z.number() })).min(3).optional(), svg: z.string().optional(),
      feather: z.number().min(0).max(1000).default(0), anti_alias: z.boolean().default(true),
      color: colorArg.optional().describe("color_range"), preset: z.enum(Object.keys(PRESETS)).optional().describe("color_range instead of color"), fuzziness: z.number().int().min(0).max(200).default(40),
      at: z.object({ x: z.number(), y: z.number() }).optional().describe("magic_wand"), tolerance: z.number().int().min(0).max(255).default(32), contiguous: z.boolean().default(true), all_layers: z.boolean().default(false),
      name: z.string().optional().describe("channel (saved selection) or path"), preview: args.preview,
    }, EDIT,
    async (o) => {
      if (o.mode !== "new" && !(await selectionBox(ps, o.document))) {
        if (o.mode !== "add") throw new Error(`Nothing is selected, so there is nothing to ${o.mode}. Make a selection first.`);
        o.mode = "new";
      }
      const need = (v, what) => { if (v === undefined) throw new Error(`${o.what} needs ${what}`); return v; };
      const into = (to, extra) => [compact({ _obj: OPS[o.mode], _target: selection, to, ...extra })];
      const soft = { antiAlias: o.anti_alias, feather: o.feather ? px(o.feather) : undefined };
      // Photoshop fails to trace a path with antiAlias but no feather.
      const traced = { version: 1, vectorMaskParams: true, antiAlias: o.anti_alias, feather: px(o.feather) };
      // Commands that only replace the selection are combined with the old one through a temporary channel.
      const TEMP = "__psmcp_selection";
      const saved = (name) => [{ _ref: "channel", _name: name }];
      // They would also only look inside the current selection, so it is cleared first.
      const combine = (commands) => o.mode === "new" ? [deselect, ...commands] : [
        { _obj: "duplicate", _target: selection, name: TEMP }, deselect, ...commands,
        // `old - new` is not symmetric, so both are saved for a subtraction.
        ...(o.mode === "subtract"
          ? [{ _obj: "duplicate", _target: selection, name: `${TEMP}2` }, loadChannel(saved(TEMP), "new"), loadChannel(saved(`${TEMP}2`), "subtract"), { _obj: "delete", _target: saved(`${TEMP}2`) }]
          : [loadChannel(saved(TEMP), o.mode)]),
        { _obj: "delete", _target: saved(TEMP) },
      ];
      const commands = {
        rectangle: () => into(rectangle(edges(need(o.box, "box"))), { feather: soft.feather }),
        ellipse: () => into(rectangle(edges(need(o.box, "box")), "ellipse"), soft),
        polygon: () => into({ _obj: "polygon", points: need(o.points, "points").map((p) => point(p.x, p.y)) }, soft),
        svg_path: () => [{ _obj: "set", _target: workPath, to: pathComponents(parseSvgPath(need(o.svg, "svg"))) }, ...into(workPath, traced), { _obj: "delete", _target: workPath }],
        all: () => [{ _obj: "set", _target: selection, to: en("ordinal", "allEnum") }],
        none: () => [deselect],
        inverse: () => [{ _obj: "inverse" }],
        reselect: () => [{ _obj: "set", _target: selection, to: en("ordinal", "previous") }],
        subject: () => combine([{ _obj: "autoCutout", sampleAllLayers: o.all_layers }]),
        sky: () => combine([{ _obj: "selectSky", sampleAllLayers: o.all_layers }]),
        color_range: () => {
          if (!o.color === !o.preset) throw new Error("color_range needs color or preset");
          return combine([{ _obj: "colorRange", fuzziness: o.fuzziness, ...(o.preset ? { colors: en("colors", PRESETS[o.preset]) } : { minimum: labColor(o.color), maximum: labColor(o.color) }), colorModel: 0 }]);
        },
        magic_wand: () => into(point(need(o.at, "at").x, o.at.y), { tolerance: o.tolerance, antiAlias: o.anti_alias, contiguous: o.contiguous, merged: o.all_layers || undefined }),
        layer_pixels: () => [loadChannel([channel("transparencyEnum"), ...layerFor(o.layer)], o.mode)],
        layer_mask: () => [loadChannel([channel("mask"), ...layerFor(o.layer)], o.mode)],
        channel: () => [loadChannel([{ _ref: "channel", _name: need(o.name, "name") }], o.mode)],
        path: () => into([{ _ref: "path", _name: need(o.name, "name") }], traced),
      }[o.what]();
      const usesActive = !["layer_pixels", "layer_mask"].includes(o.what);
      return reportSelection(await edit(ps, `Select ${o.what}`, { document: o.document, layer: usesActive ? o.layer : undefined, preview: o.preview, commands }));
    });

  const MODIFY = {
    expand: (o) => ({ _obj: "expand", by: px(o.amount), selectionModifyEffectAtCanvasBounds: false }),
    contract: (o) => ({ _obj: "contract", by: px(o.amount), selectionModifyEffectAtCanvasBounds: false }),
    feather: (o) => ({ _obj: "feather", radius: px(o.amount), selectionModifyEffectAtCanvasBounds: false }),
    border: (o) => ({ _obj: "border", width: px(o.amount) }), smooth: (o) => ({ _obj: "smoothness", radius: px(o.amount), selectionModifyEffectAtCanvasBounds: false }),
    grow: (o) => ({ _obj: "grow", _target: selection, tolerance: o.amount, antiAlias: true }), similar: (o) => ({ _obj: "similar", _target: selection, tolerance: o.amount, antiAlias: true }),
    refine: (o) => ({ _obj: "refineSelectionEdge", refineEdgeBorderRadius: px(o.amount), refineEdgeBorderContrast: pct(o.contrast), refineEdgeSmooth: o.smooth, refineEdgeFeatherRadius: px(o.feather), refineEdgeChoke: pct(o.shift_edge), refineEdgeAutoRadius: true, refineEdgeDecontaminate: false, refineEdgeOutput: en("refineEdgeOutput", "selectionOutputToSelection") }),
    save_as_channel: (o) => ({ _obj: "duplicate", _target: selection, name: o.name }),
    to_path: (o) => ({ _obj: "make", _target: [{ _ref: "path" }], from: { _ref: "selectionClass", _property: "selection" }, tolerance: px(o.amount ?? 2) }),
  };
  tool("modify_selection", "Expand, contract, feather, border, smooth, grow or refine the edge of the selection, save it as a channel or turn it into a work path. To move, scale or rotate its outline use transform_layer.",
    { document: args.document, action: z.enum(Object.keys(MODIFY)), amount: z.number().min(0).optional().describe("Pixels, or tolerance for grow and similar, or radius for refine"), name: z.string().optional().describe("save_as_channel"), contrast: percent.default(0), smooth: percent.default(0), feather: z.number().min(0).max(1000).default(0), shift_edge: z.number().min(-100).max(100).default(0), preview: args.preview }, EDIT,
    async ({ document, action, preview, ...o }) => {
      if (o.amount === undefined && !["save_as_channel", "to_path"].includes(action)) throw new Error(`${action} needs amount`);
      if (action === "save_as_channel" && !o.name) throw new Error("save_as_channel needs name");
      return reportSelection(await edit(ps, `Selection: ${action}`, { document, preview, commands: [MODIFY[action](o)] }));
    });

  tool("clipboard", "Copy, cut or paste pixels. copy_merged takes all visible layers. paste_in_place keeps the position.",
    { document: args.document, layer: args.layer, action: z.enum(["copy", "copy_merged", "cut", "paste", "paste_in_place", "paste_into_selection"]) }, EDIT,
    ({ document, layer, action }) => edit(ps, action, { document, layer, commands: [{ copy: { _obj: "copyEvent" }, copy_merged: { _obj: "copyMerged" }, cut: { _obj: "cut" }, paste: { _obj: "paste" }, paste_in_place: { _obj: "paste", inPlace: true }, paste_into_selection: { _obj: "pasteInto" } }[action]] }));

  const maskRef = [channel("mask")];
  const layerSet = (values) => ({ _obj: "set", _target: [active()], to: { _obj: "layer", ...values } });
  // "RGB" means the composite in every colour mode.
  const backToPixels = { _obj: "select", _target: [channel("RGB")], makeVisible: false };
  const onMask = (...commands) => [{ _obj: "select", _target: maskRef, makeVisible: false }, ...commands, backToPixels];
  const MASK = {
    add: (o) => [{ _obj: "make", new: { _class: "channel" }, at: channel("mask"), using: en("userMaskEnabled", { all: "revealAll", none: "hideAll", selection: "revealSelection", outside_selection: "hideSelection", transparency: "transparencyEnum" }[o.reveal]) }, backToPixels], // a new mask stays targeted, so later painting would go to it
    delete: () => [{ _obj: "delete", _target: maskRef }], apply: () => [{ _obj: "delete", _target: maskRef, apply: true }],
    enable: () => [layerSet({ userMaskEnabled: true })], disable: () => [layerSet({ userMaskEnabled: false })],
    link: () => [layerSet({ userMaskLinked: true })], unlink: () => [layerSet({ userMaskLinked: false })],
    invert: () => onMask({ _obj: "invert" }),
    refine: (o) => [ // one `set` with both would only apply the density
      ...(o.density === undefined ? [] : [layerSet({ userMaskDensity: pct(o.density) })]), ...(o.feather === undefined ? [] : [layerSet({ userMaskFeather: px(o.feather) })]),
    ],
    blur: (o) => onMask({ _obj: "gaussianBlur", radius: px(o.feather ?? 5) }),
    add_vector: (o) => [{ _obj: "set", _target: workPath, to: pathComponents(parseSvgPath(o.svg)) }, { _obj: "make", _target: [{ _ref: "path" }], at: { _ref: "path", _enum: "path", _value: "vectorMask" }, using: { _ref: "path", _enum: "ordinal", _value: "targetEnum" } }, { _obj: "delete", _target: workPath }],
    delete_vector: () => [{ _obj: "delete", _target: [{ _ref: "path", _enum: "path", _value: "vectorMask" }] }],
  };
  tool("layer_mask", "Add, apply, delete, toggle, link, invert, blur or soften a layer mask, or add a vector mask from an SVG path. To paint gradients on a mask use fill with on_mask.",
    { document: args.document, layer: args.layer, action: z.enum(Object.keys(MASK)), reveal: z.enum(["all", "none", "selection", "outside_selection", "transparency"]).default("all"), density: percent.optional(), feather: z.number().min(0).max(1000).optional(), svg: z.string().optional().describe("add_vector: path data in canvas pixels"), preview: args.preview }, EDIT,
    ({ document, layer, action, preview, ...o }) => {
      if (action === "add_vector" && !o.svg) throw new Error("add_vector needs svg");
      if (action === "refine" && o.density === undefined && o.feather === undefined) throw new Error("refine needs density or feather");
      return edit(ps, `Mask: ${action}`, { document, layer, preview, commands: MASK[action](o) });
    });

  tool("channels", "List, create, view, duplicate or delete channels. Select what later edits apply to, such as one colour channel.",
    { document: args.document, action: z.enum(["list", "create", "target", "duplicate", "delete"]), name: z.string().optional().describe('An alpha channel name, or "composite", "red", "green", "blue", "mask" for target') }, EDIT,
    async ({ document, action, name }) => {
      if (action === "list") {
        const where = document === undefined ? active("document") : { _ref: "document", _id: document };
        const [{ numberOfChannels }] = await ps.batch([{ _obj: "get", _target: [{ _ref: "property", _property: "numberOfChannels" }, where] }]);
        const reads = Array.from({ length: numberOfChannels }, (_, i) => ({ _obj: "get", _target: [{ _ref: "property", _property: "channelName" }, { _ref: "channel", _index: i + 1 }, where] }));
        return text((await ps.batch(reads, { continueOnError: true })).map((r, i) => ({ index: i + 1, name: r.channelName })));
      }
      if (!name) throw new Error(`${action} needs name`);
      const builtin = { composite: "RGB", red: "red", green: "grain", blue: "blue", mask: "mask" }[name];
      const ref = [builtin ? channel(builtin) : { _ref: "channel", _name: name }];
      const command = { create: { _obj: "make", new: { _obj: "channel", name, colorIndicates: en("maskIndicator", "maskedAreas"), color: color("#ff0000"), opacity: 50 } }, target: { _obj: "select", _target: ref }, duplicate: { _obj: "duplicate", _target: ref }, delete: { _obj: "delete", _target: ref } }[action];
      return edit(ps, `Channel ${action}`, { document, commands: [command] });
    });

  tool("paths", "Create a saved path from SVG data, delete one, or export all paths as an Illustrator file.",
    { document: args.document, action: z.enum(["create", "delete", "export_ai"]), name: z.string().optional(), svg: z.string().optional(), path: path.optional().describe("export_ai: .ai file"), overwrite: z.boolean().default(false) }, EDIT,
    async ({ document, action, name, svg, path: file, overwrite }) => {
      if (action === "export_ai") {
        if (!file) throw new Error("export_ai needs path");
        checkWrite(file, overwrite);
        await edit(ps, "Activate", { document, commands: [], history: false, reportLayer: false });
        await ps.call("eval", { code: "app.activeDocument.exportDocument(new File(args.file), ExportType.ILLUSTRATORPATHS); return true;", args: { file } }, { engine: "extendscript" });
        return text({ exported: file });
      }
      if (!name || (action === "create" && !svg)) throw new Error("Give name, and svg to create");
      const commands = action === "delete" ? [{ _obj: "delete", _target: [{ _ref: "path", _name: name }] }] : [
        { _obj: "set", _target: workPath, to: pathComponents(parseSvgPath(svg)) },
        { _obj: "make", _target: [{ _ref: "path" }], from: { _ref: "path", _property: "workPath" }, name },
      ];
      return edit(ps, `Path ${action}`, { document, commands, reportLayer: false });
    });
};
