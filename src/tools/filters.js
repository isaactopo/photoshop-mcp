import { z } from "zod";
import { active, blend, compact, en, pct, point, px, when } from "../descriptors.js";
import { EDIT, args, blendArg, documentInfo, edit, percent, selectionBox } from "./common.js";

const radius = (min, max) => z.object({ radius: z.number().min(min).max(max) });
const none = z.object({});
const int = (min, max) => z.number().int().min(min).max(max);

const FILTERS = {
  gaussian_blur: [radius(0.1, 1000), (o) => ({ _obj: "gaussianBlur", radius: px(o.radius) })],
  motion_blur: [z.object({ angle: int(-360, 360).default(0), distance: z.number().min(1).max(2000) }), (o) => ({ _obj: "motionBlur", angle: o.angle, distance: px(o.distance) })],
  radial_blur: [z.object({ amount: int(1, 100), method: z.enum(["spin", "zoom"]).default("spin"), quality: z.enum(["draft", "good", "best"]).default("good") }), (o) => ({ _obj: "radialBlur", amount: o.amount, blurMethod: en("blurMethod", o.method), blurQuality: en("blurQuality", o.quality) })],
  box_blur: [radius(1, 2000), (o) => ({ _obj: "boxblur", radius: px(o.radius) })],
  surface_blur: [z.object({ radius: z.number().min(1).max(100), threshold: int(2, 255) }), (o) => ({ _obj: "surfaceBlur", radius: px(o.radius), threshold: o.threshold })],
  average: [none, () => ({ _obj: "$Avrg" })],
  sharpen: [none, () => ({ _obj: "sharpen" })],
  sharpen_edges: [none, () => ({ _obj: "sharpenEdges" })],
  unsharp_mask: [z.object({ amount: z.number().min(1).max(500), radius: z.number().min(0.1).max(1000), threshold: int(0, 255).default(0) }), (o) => ({ _obj: "unsharpMask", amount: pct(o.amount), radius: px(o.radius), threshold: o.threshold })],
  smart_sharpen: [z.object({ amount: z.number().min(1).max(500), radius: z.number().min(0.1).max(64), reduce_noise: percent.default(10), remove: z.enum(["gaussianBlur", "lensBlur"]).default("lensBlur") }), (o) => ({ _obj: "smartSharpen", presetKind: en("presetKindType", "presetKindCustom"), useLegacy: false, amount: pct(o.amount), radius: px(o.radius), noiseReduction: pct(o.reduce_noise), blur: en("blurType", o.remove) })],
  high_pass: [radius(0.1, 1000), (o) => ({ _obj: "highPass", radius: px(o.radius) })],
  add_noise: [z.object({ amount: z.number().min(0.1).max(400), distribution: z.enum(["uniform", "gaussian"]).default("gaussian"), monochromatic: z.boolean().default(true) }), (o) => ({ _obj: "addNoise", distort: en("distort", o.distribution === "uniform" ? "uniform" : "gaussianDistribution"), noise: pct(o.amount), monochromatic: o.monochromatic })],
  median: [radius(1, 500), (o) => ({ _obj: "median", radius: px(o.radius) })],
  dust_and_scratches: [z.object({ radius: int(1, 100), threshold: int(0, 255).default(0) }), (o) => ({ _obj: "dustAndScratches", radius: o.radius, threshold: o.threshold })],
  despeckle: [none, () => ({ _obj: "despeckle" })],
  minimum: [z.object({ radius: z.number().min(0.2).max(500), shape: z.enum(["squareness", "roundness"]).default("squareness") }), (o) => ({ _obj: "minimum", radius: px(o.radius), preserveShape: en("preserveShape", o.shape) })],
  maximum: [z.object({ radius: z.number().min(0.2).max(500), shape: z.enum(["squareness", "roundness"]).default("squareness") }), (o) => ({ _obj: "maximum", radius: px(o.radius), preserveShape: en("preserveShape", o.shape) })],
  offset: [z.object({ x: z.number().int(), y: z.number().int(), edges: z.enum(["wrap", "repeat", "transparent"]).default("wrap") }), (o) => ({ _obj: "offset", horizontal: o.x, vertical: o.y, fill: en("fillMode", { wrap: "wrap", repeat: "repeat", transparent: "background" }[o.edges]) })],
  clouds: [none, () => ({ _obj: "clouds" })],
  difference_clouds: [none, () => ({ _obj: "differenceClouds" })],
  lens_flare: [z.object({ x: z.number(), y: z.number(), brightness: int(10, 300).default(100), lens: z.enum(["zoom", "prime35", "prime105", "moviePrime"]).default("zoom") }), (o, area) => ({ _obj: "lensFlare", brightness: o.brightness, flareCenter: point((o.x - area.x) / area.width, (o.y - area.y) / area.height, Number), lens: en("lens", o.lens) })],
  emboss: [z.object({ angle: int(-360, 360).default(135), height: int(1, 100).default(3), amount: int(1, 500).default(100) }), (o) => ({ _obj: "emboss", ...o })],
  find_edges: [none, () => ({ _obj: "findEdges" })],
  solarize: [none, () => ({ _obj: "solarize" })],
  mosaic: [z.object({ cell_size: z.number().min(2).max(200) }), (o) => ({ _obj: "mosaic", cellSize: px(o.cell_size) })],
  crystallize: [z.object({ cell_size: int(3, 300) }), (o) => ({ _obj: "crystallize", cellSize: o.cell_size, randomSeed: 1 })],
  color_halftone: [z.object({ radius: int(4, 127).default(8), angles: z.array(int(-360, 360)).length(4).default([108, 162, 90, 45]) }), (o) => ({ _obj: "colorHalftone", radius: o.radius, angle1: o.angles[0], angle2: o.angles[1], angle3: o.angles[2], angle4: o.angles[3] })],
  twirl: [z.object({ angle: int(-999, 999) }), (o) => ({ _obj: "twirl", angle: o.angle })],
  pinch: [z.object({ amount: int(-100, 100) }), (o) => ({ _obj: "pinch", amount: o.amount })],
  spherize: [z.object({ amount: int(-100, 100), axis: z.enum(["normal", "horizontal", "vertical"]).default("normal") }), (o) => ({ _obj: "spherize", amount: o.amount, spherizeMode: en("spherizeMode", { normal: "normal", horizontal: "horizontalOnly", vertical: "verticalOnly" }[o.axis]) })],
  ripple: [z.object({ amount: int(-999, 999), size: z.enum(["small", "medium", "large"]).default("medium") }), (o) => ({ _obj: "ripple", amount: o.amount, rippleSize: en("rippleSize", o.size) })],
  polar_coordinates: [z.object({ to: z.enum(["polar", "rectangular"]).default("polar") }), (o) => ({ _obj: "polar", conversion: en("convert", o.to === "polar" ? "rectangularToPolar" : "polarToRectangular") })],
  // Camera Raw keys only exist as four-character codes, hence the "$" names. Some end in a space.
  camera_raw: [z.object({
    temperature: z.number().min(-100).max(100), tint: z.number().min(-100).max(100), exposure: z.number().min(-5).max(5), contrast: int(-100, 100), highlights: int(-100, 100), shadows: int(-100, 100), whites: int(-100, 100), blacks: int(-100, 100),
    texture: int(-100, 100), clarity: int(-100, 100), dehaze: int(-100, 100), vibrance: int(-100, 100), saturation: int(-100, 100), sharpening: int(0, 150), noise_reduction: int(0, 100), color_noise_reduction: int(0, 100), grain: int(0, 100), vignette: int(-100, 100),
  }).partial(), (o) => compact({
    _obj: "Adobe Camera Raw Filter", $CrVe: "17.0", $PrVN: 6, $PrVe: 184549376,
    ...(o.temperature !== undefined || o.tint !== undefined ? { $WBal: en("$WBal", "$Cst "), $Temp: o.temperature ?? 0, $Tint: o.tint ?? 0 } : {}),
    $Ex12: when(o.exposure, (v) => v * (1 - 1e-7)), // whole numbers would go as integers, which Camera Raw ignores here
     $Cr12: o.contrast, $Hi12: o.highlights, $Sh12: o.shadows, $Wh12: o.whites, $Bk12: o.blacks, $CrTx: o.texture, $Cl12: o.clarity, $Dhze: o.dehaze, $Vibr: o.vibrance, $Strt: o.saturation,
    $Shrp: o.sharpening, "$LNR ": o.noise_reduction, "$CNR ": o.color_noise_reduction, $GRNA: o.grain, $PCVA: o.vignette,
  })],
};
const filterArg = z.discriminatedUnion("type", Object.entries(FILTERS).map(([type, [shape]]) => z.object({ type: z.literal(type), ...shape.shape })));

export default (tool, ps) => {
  /** Lens flare places its centre as a fraction of the selection, or of the canvas without one. */
  const flareArea = async (type, document) => type !== "lens_flare" ? undefined : (await selectionBox(ps, document)) ?? { x: 0, y: 0, ...(await documentInfo(ps, document)) };

  tool("filter", "Apply one or more filters in order. as_smart_filter keeps them editable by converting the layer to a smart object first (layers that already are one get smart filters anyway). Filters fall back to the selection when there is one.",
    { document: args.document, layer: args.layer, filters: z.array(filterArg).min(1), as_smart_filter: z.boolean().default(false), on_mask: z.boolean().default(false), fade: z.object({ opacity: percent, blend: blendArg.default("normal") }).optional().describe("Weaken the last filter. Not for smart filters"), preview: args.preview }, EDIT,
    async ({ document, layer, filters, as_smart_filter, on_mask, fade, preview }) => {
      if (on_mask && as_smart_filter) throw new Error("Masks cannot take smart filters");
      const area = await flareArea(filters.find((f) => f.type === "lens_flare")?.type, document);
      const target = (value) => ({ _obj: "select", _target: [{ _ref: "channel", _enum: "channel", _value: value }], makeVisible: false });
      return edit(ps, `Filter: ${filters.map((f) => f.type).join(", ")}`, { document, layer, preview, timeout: 600_000, commands: [
        ...(as_smart_filter ? [{ _obj: "newPlacedLayer" }] : []), ...(on_mask ? [target("mask")] : []),
        ...filters.map(({ type, ...values }) => FILTERS[type][1](values, area)),
        ...(fade ? [{ _obj: "fade", opacity: pct(fade.opacity), mode: blend(fade.blend) }] : []), ...(on_mask ? [target("RGB")] : []),
      ] });
    });

  tool("smart_filter", "Change, hide, show or delete a smart filter on the active smart object. index 1 is the first filter in Photoshop's list.",
    { document: args.document, layer: args.layer, index: z.number().int().min(1).default(1), action: z.enum(["update", "hide", "show", "delete", "blending"]), filter: z.looseObject({ type: z.enum(Object.keys(FILTERS)) }).optional().describe("Same shape as an entry of the filter tool"), opacity: percent.optional(), blend: blendArg.optional(), preview: args.preview }, EDIT,
    async ({ document, layer, index, action, filter, opacity, blend: mode, preview }) => {
      const target = [{ _ref: "filterFX", _index: index }, active()];
      const set = (values) => ({ _obj: "set", _target: target, filterFX: { _obj: "filterFX", ...values } });
      if (action === "update" && !filter) throw new Error("update needs filter");
      const area = await flareArea(filter?.type, document);
      const command = {
        update: () => { const { type, ...values } = filterArg.parse(filter); return set({ filter: FILTERS[type][1](values, area) }); },
        blending: () => set({ blendOptions: compact({ _obj: "blendOptions", opacity: when(opacity, pct), mode: when(mode, blend) }) }),
        hide: () => ({ _obj: "hide", _target: target }), show: () => ({ _obj: "show", _target: target }), delete: () => ({ _obj: "delete", _target: target }),
      }[action]();
      return edit(ps, `Smart filter ${action}`, { document, layer, preview, commands: [command] });
    });
};
