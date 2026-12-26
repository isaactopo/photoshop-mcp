import { z } from "zod";
import { active, blend, color, compact, deg, edges, en, pct, px, rectangle, selection, selectLayers, setLayer, when } from "../descriptors.js";
import { findLayer, readTree, walk } from "../tree.js";
import { DESTROY, EDIT, READ, SAMPLING, args, blendArg, box, checkRead, edit, layerId, path, percent, sampling, selectDocument, text } from "./common.js";

const LABELS = { none: "none", red: "red", orange: "orange", yellow: "yellowColor", green: "grain", blue: "blue", violet: "violet", gray: "gray" };
const ALIGN = { left: "ADSLefts", center_x: "ADSCentersH", right: "ADSRights", top: "ADSTops", center_y: "ADSCentersV", bottom: "ADSBottoms" };
export const WARPS = { none: "warpNone", arc: "warpArc", arc_lower: "warpArcLower", arc_upper: "warpArcUpper", arch: "warpArch", bulge: "warpBulge", shell_lower: "warpShellLower", shell_upper: "warpShellUpper", flag: "warpFlag", wave: "warpWave", fish: "warpFish", rise: "warpRise", fisheye: "warpFisheye", inflate: "warpInflate", squeeze: "warpSqueeze", twist: "warpTwist" };
export const warpArg = z.object({ style: z.enum(Object.keys(WARPS)), bend: z.number().min(-100).max(100).default(50), horizontal: z.number().min(-100).max(100).default(0), vertical: z.number().min(-100).max(100).default(0), orientation: z.enum(["horizontal", "vertical"]).default("horizontal") });
export const warp = (w) => ({ _obj: "warp", warpStyle: en("warpStyle", WARPS[w.style]), warpValue: w.bend, warpPerspective: w.horizontal, warpPerspectiveOther: w.vertical, warpRotate: en("orientation", w.orientation) });

const selectedIds = async (ps, document) => {
  const target = document === undefined ? active("document") : { _ref: "document", _id: document };
  const [r] = await ps.batch([{ _obj: "get", _target: [{ _ref: "property", _property: "targetLayersIDs" }, target] }], { continueOnError: true });
  return (r.targetLayersIDs ?? []).flat().map((x) => x._id);
};

export default (tool, ps) => {
  tool("list_layers", "The layer tree, top layer first, with ids, kinds, boxes, opacity, blend mode, masks, and which layers are selected.",
    { document: args.document, search: z.string().optional().describe("Only layers whose name contains this, as a flat list") }, READ,
    async ({ document, search }) => {
      const tree = await readTree(ps, document);
      const selected = await selectedIds(ps, document);
      if (!search) return text({ ...tree, selected });
      const hits = [...walk(tree.layers)].filter((l) => l.name.toLowerCase().includes(search.toLowerCase())).map(({ layers, ...l }) => l);
      return text({ document: tree.document, selected, matches: hits });
    });

  tool("select_layers", "Make one or more layers the active selection. An empty list deselects all.", { document: args.document, layers: z.array(layerId) }, EDIT,
    async ({ document, layers }) => {
      await ps.batch([...selectDocument(document), ...(layers.length ? selectLayers(layers) : [{ _obj: "selectNoLayers", _target: [active()] }])]);
      return text({ selected: await selectedIds(ps, document) });
    });

  tool("create_layer", "Create an empty layer, a group (optionally around existing layers) or an artboard.",
    { document: args.document, kind: z.enum(["layer", "group", "artboard"]).default("layer"), name: z.string().optional(), group_layers: z.array(layerId).optional().describe("group: layers to put inside"), box: box.optional().describe("artboard"), above: layerId.optional(), opacity: percent.optional(), blend: blendArg.optional() }, EDIT,
    ({ document, kind, name, group_layers, box: area, above, opacity, blend: mode }) => {
      if (kind === "artboard" && !area) throw new Error("artboard needs box");
      const using = compact({ _obj: kind === "group" ? "layerSection" : "layer", name, opacity: when(opacity, pct), mode: when(mode, blend) });
      const command = {
        layer: { _obj: "make", _target: [{ _ref: "layer" }], using },
        group: { _obj: "make", _target: [{ _ref: "layerSection" }], ...(group_layers ? { from: active() } : {}), using },
        artboard: { _obj: "make", _target: [{ _ref: "artboardSection" }], using: compact({ _obj: "artboardSection", name }), artboardRect: area && rectangle(edges(area), "classFloatRect") },
      }[kind];
      return edit(ps, `Create ${kind}`, { document, layers: group_layers ?? above, commands: [command] });
    });

  tool("set_layer", "Change layer properties: name, opacity, fill, blend mode, visibility, colour label, locks and clipping mask.",
    {
      document: args.document, layers: args.layers, name: z.string().optional(), opacity: percent.optional(), fill: percent.optional(), blend: blendArg.optional(), visible: z.boolean().optional(),
      label: z.enum(Object.keys(LABELS)).optional(), clip_to_below: z.boolean().optional(),
      lock: z.array(z.enum(["all", "transparency", "pixels", "position"])).optional().describe("The full set of locks. [] unlocks"), preview: args.preview,
    }, EDIT,
    ({ document, layers, name, opacity, fill, blend: mode, visible, label, clip_to_below, lock, preview }) => {
      const target = [active()];
      const commands = [];
      if (lock?.length === 0) commands.push(locks([]));
      commands.push(...setLayer({ name, opacity: when(opacity, pct), fillOpacity: when(fill, pct), mode: when(mode, blend), color: when(label, (l) => en("color", LABELS[l])) }));
      if (clip_to_below !== undefined) commands.push({ _obj: clip_to_below ? "groupEvent" : "ungroup", _target: target });
      if (visible !== undefined) commands.push({ _obj: visible ? "show" : "hide", _target: target });
      if (lock?.length) commands.push(locks(lock));
      if (!commands.length) throw new Error("Nothing to change");
      return edit(ps, "Set layer", { document, layers, preview, commands });
    });
  const locks = (names) => ({ _obj: "applyLocking", _target: [active()], layerLocking: { _obj: "layerLocking", protectAll: names.includes("all"), protectTransparency: names.includes("transparency"), protectComposite: names.includes("pixels"), protectPosition: names.includes("position") } });

  const ACTIONS = {
    duplicate: (o) => [compact({ _obj: "duplicate", _target: [active()], name: o.name, version: 5 })],
    delete: () => [{ _obj: "delete", _target: [active()] }],
    merge: () => [{ _obj: "mergeLayersNew" }],
    stamp_visible: () => [{ _obj: "mergeVisible", duplicate: true }],
    ungroup: () => [{ _obj: "ungroupLayersEvent", _target: [active()] }],
    rasterize: () => [{ _obj: "rasterizeLayer", _target: [active()] }],
    rasterize_style: () => [{ _obj: "rasterizeLayer", _target: [active()], what: en("rasterizeItem", "layerStyle") }],
    link: () => [{ _obj: "linkSelectedLayers", _target: [active()] }],
    unlink: () => [{ _obj: "unlinkSelectedLayers", _target: [active()] }],
    background_to_layer: (o) => [{ _obj: "set", _target: [{ _ref: "layer", _property: "background" }], to: { _obj: "layer", name: o.name ?? "Layer 0", opacity: pct(100), mode: blend("normal") } }],
    layer_to_background: () => [{ _obj: "make", _target: [{ _ref: "backgroundLayer" }], using: active() }],
    copy_selection_to_layer: () => [{ _obj: "copyToLayer" }],
    cut_selection_to_layer: () => [{ _obj: "cutToLayer" }],
    flip_horizontal: () => [{ _obj: "flip", _target: [active()], axis: en("orientation", "horizontal") }],
    flip_vertical: () => [{ _obj: "flip", _target: [active()], axis: en("orientation", "vertical") }],
  };
  tool("layer_operation", "Duplicate, delete, merge, stamp, ungroup, rasterize, link, flip or convert layers, or lift the selection to a new layer.",
    { document: args.document, layers: args.layers, action: z.enum(Object.keys(ACTIONS)), name: z.string().optional().describe("duplicate, background_to_layer"), preview: args.preview }, DESTROY,
    ({ document, layers, action, name, preview }) => edit(ps, action, { document, layers, preview, commands: ACTIONS[action]({ name }) }));

  const PLACE = { above: "PLACEBEFORE", below: "PLACEAFTER", inside_top: "PLACEATBEGINNING", inside_bottom: "PLACEATEND" };
  tool("reorder_layer", "Move a layer in the stack: relative to another layer, into a group, or to the front or back.",
    { document: args.document, layer: layerId, to: z.enum([...Object.keys(PLACE), "front", "back", "forward", "backward"]), target: layerId.optional().describe("Reference layer or group") }, EDIT,
    async ({ document, layer, to, target }) => {
      if (!PLACE[to]) {
        const value = { front: "front", back: "back", forward: "next", backward: "previous" }[to];
        return edit(ps, "Reorder layer", { document, layer, commands: [{ _obj: "move", _target: [active()], to: { _ref: "layer", _enum: "ordinal", _value: value } }] });
      }
      if (target === undefined) throw new Error(`${to} needs target`);
      const source = await findLayer(ps, document, layer);
      const anchor = await findLayer(ps, document, target);
      if (to.startsWith("inside") && !anchor.layer.layers) throw new Error(`"${anchor.layer.name}" is not a group`);
      await ps.call("moveLayer", { documentId: source.document.id, layerId: source.layer.id, relativeTo: anchor.layer.id, placement: PLACE[to] });
      return text({ moved: source.layer.name, to, target: anchor.layer.name });
    });

  tool("align_layers", "Align or distribute layers against each other, the canvas or the current selection.",
    { document: args.document, layers: args.layers, align: z.enum(Object.keys(ALIGN)).optional(), distribute: z.enum(Object.keys(ALIGN)).optional(), to_canvas: z.boolean().default(false), preview: args.preview }, EDIT,
    ({ document, layers, align, distribute, to_canvas, preview }) => {
      if (!align && !distribute) throw new Error("Give align or distribute");
      const make = (event, side) => ({ _obj: event, _target: [active()], using: en("alignDistributeSelector", ALIGN[side]), alignToCanvas: to_canvas });
      return edit(ps, "Align layers", { document, layers, preview, commands: [...(align ? [make("align", align)] : []), ...(distribute ? [make("distribute", distribute)] : [])] });
    });

  tool("transform_layer", "Move, scale, rotate, skew or warp a layer or the current pixel selection. `move` is relative. `place_at` and `fit` use canvas pixels and work out the offset.",
    {
      document: args.document, layer: args.layer, target: z.enum(["layer", "selection_outline"]).default("layer"),
      move: z.object({ x: z.number().default(0), y: z.number().default(0) }).optional(),
      scale: z.union([z.number(), z.object({ x: z.number(), y: z.number() })]).optional().describe("Percent"), rotate: z.number().optional().describe("Clockwise degrees"),
      skew: z.object({ x: z.number().default(0), y: z.number().default(0) }).optional(), warp: warpArg.optional(),
      place_at: z.object({ x: z.number(), y: z.number() }).optional().describe("Top-left corner of the layer"),
      fit: z.object({ box, mode: z.enum(["contain", "cover", "stretch"]).default("contain") }).optional(),
      sampling: z.enum(Object.keys(SAMPLING)).default("automatic"), preview: args.preview,
    }, EDIT,
    async ({ document, layer, target, move, scale, rotate, skew, warp: warpOptions, place_at, fit, sampling: method, preview }) => {
      let offset = move, size = typeof scale === "number" ? { x: scale, y: scale } : scale;
      if (place_at || fit) {
        if (move || scale !== undefined || rotate !== undefined || skew) throw new Error("Use place_at or fit on its own, without move, scale, rotate or skew");
        const wanted = layer ?? (await selectedIds(ps, document))[0];
        const { layer: found } = await findLayer(ps, document, wanted);
        if (!found.box) throw new Error(`"${found.name}" is empty`);
        const b = found.box;
        if (place_at) offset = { x: place_at.x - b.x, y: place_at.y - b.y };
        else {
          const kx = fit.box.width / b.width, ky = fit.box.height / b.height;
          const k = fit.mode === "contain" ? Math.min(kx, ky) : Math.max(kx, ky);
          size = fit.mode === "stretch" ? { x: kx * 100, y: ky * 100 } : { x: k * 100, y: k * 100 };
          // Scaling is around the centre, so only the centres have to meet.
          offset = { x: fit.box.x + fit.box.width / 2 - (b.x + b.width / 2), y: fit.box.y + fit.box.height / 2 - (b.y + b.height / 2) };
        }
      }
      if (!offset && !size && rotate === undefined && !skew && !warpOptions) throw new Error("Nothing to transform");
      const command = compact({
        _obj: "transform", _target: target === "layer" ? [active()] : selection,
        freeTransformCenterState: en("quadCenterState", "QCSAverage"),
        offset: { _obj: "offset", horizontal: px(offset?.x ?? 0), vertical: px(offset?.y ?? 0) },
        width: when(size?.x, pct), height: when(size?.y, pct), angle: when(rotate, deg),
        skew: when(skew, (s) => ({ _obj: "paint", horizontal: deg(s.x), vertical: deg(s.y) })),
        warp: when(warpOptions, warp), interfaceIconFrameDimmed: sampling(method),
      });
      return edit(ps, "Transform", { document, layer, preview, commands: [command] });
    });

  tool("place_file", "Place an image, PSD, SVG or PDF from disk as a smart object layer, embedded or linked.",
    { document: args.document, path, name: z.string().optional(), linked: z.boolean().default(false), fit: z.object({ box, mode: z.enum(["contain", "cover", "stretch"]).default("contain") }).optional(), preview: args.preview }, EDIT,
    async ({ document, path: file, name, linked, fit, preview }) => {
      const commands = [{ _obj: "placeEvent", null: checkRead(file), linked, freeTransformCenterState: en("quadCenterState", "QCSAverage"), offset: { _obj: "offset", horizontal: px(0), vertical: px(0) } }];
      if (name) commands.push({ _obj: "set", _target: [active()], to: { _obj: "layer", name } });
      const placed = await edit(ps, "Place file", { document, commands, preview: preview && !fit, timeout: 600_000 });
      if (!fit) return placed;
      const { activeLayer } = JSON.parse(placed.content[0].text);
      const { layer: { box: b } } = await findLayer(ps, document, activeLayer.id);
      const kx = fit.box.width / b.width, ky = fit.box.height / b.height;
      const k = fit.mode === "contain" ? Math.min(kx, ky) : Math.max(kx, ky);
      return edit(ps, "Fit placed file", { document, layer: activeLayer.id, preview, commands: [{
        _obj: "transform", _target: [active()], freeTransformCenterState: en("quadCenterState", "QCSAverage"),
        offset: { _obj: "offset", horizontal: px(fit.box.x + fit.box.width / 2 - b.x - b.width / 2), vertical: px(fit.box.y + fit.box.height / 2 - b.y - b.height / 2) },
        width: pct((fit.mode === "stretch" ? kx : k) * 100), height: pct((fit.mode === "stretch" ? ky : k) * 100), interfaceIconFrameDimmed: sampling(),
      }] });
    });

  const SMART = {
    convert: () => ({ _obj: "newPlacedLayer" }),
    new_via_copy: () => ({ _obj: "placedLayerMakeCopy" }),
    edit_contents: () => ({ _obj: "placedLayerEditContents" }),
    replace_contents: (f) => ({ _obj: "placedLayerReplaceContents", null: checkRead(f) }),
    relink: (f) => ({ _obj: "placedLayerRelinkToFile", null: checkRead(f) }),
    export_contents: (f) => ({ _obj: "placedLayerExportContents", null: { _path: f, _write: true } }),
    embed_linked: () => ({ _obj: "placedLayerConvertToEmbedded" }),
    convert_to_layers: () => ({ _obj: "placedLayerConvertToLayers" }),
    update_all_linked: () => ({ _obj: "placedLayerUpdateAllModified" }),
    reset_transform: () => ({ _obj: "placedLayerResetTransforms" }),
  };
  tool("smart_object", "Convert layers to a smart object, or edit, replace, relink, export, embed or unpack one. edit_contents opens the contents as a document: save and close it to update.",
    { document: args.document, layers: args.layers, action: z.enum(Object.keys(SMART)), path: path.optional().describe("replace_contents, relink, export_contents"), preview: args.preview }, EDIT,
    ({ document, layers, action, path: file, preview }) => {
      if (["replace_contents", "relink", "export_contents"].includes(action) && !file) throw new Error(`${action} needs path`);
      return edit(ps, action, { document, layers, preview, history: action !== "edit_contents", commands: [SMART[action](file)], timeout: 600_000 });
    });

  tool("layer_comps", "Create, apply, update or delete layer comps.",
    { document: args.document, action: z.enum(["create", "apply", "update", "delete"]), name: z.string(), visibility: z.boolean().default(true), position: z.boolean().default(true), appearance: z.boolean().default(true), comment: z.string().optional() }, EDIT,
    ({ document, action, name, visibility, position, appearance, comment }) => {
      const target = [{ _ref: "compsClass", _name: name }];
      const command = {
        create: { _obj: "make", _target: [{ _ref: "compsClass" }], using: compact({ _obj: "compsClass", useVisibility: visibility, usePosition: position, useAppearance: appearance, title: name, comment }) },
        apply: { _obj: "applyComp", _target: target }, update: { _obj: "recapture", _target: target }, delete: { _obj: "delete", _target: target },
      }[action];
      return edit(ps, `Layer comp ${action}`, { document, commands: [command] });
    });
};
