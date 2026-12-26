import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { z } from "zod";
import { active, blend, color, compact, deg, en, gradient, pct, property, px, when } from "../descriptors.js";
import { cubeToProfile } from "../lut.js";
import { EDIT, GRADIENT_TYPES, args, blendArg, checkRead, colorArg, edit, gradientArg, path, percent } from "./common.js";

const signed = z.number().min(-100).max(100);
const byte = z.number().min(0).max(255);
const channelName = z.enum(["composite", "red", "green", "blue", "cyan", "magenta", "yellow", "black"]);
const channelRef = (name) => ({ _ref: "channel", _enum: "channel", _value: { green: "grain", yellow: "yellowColor" }[name] ?? name });
const custom = en("presetKindType", "presetKindCustom");
const triple = z.array(signed).length(3).default([0, 0, 0]);

const RANGES = { reds: [315, 345, 15, 45], yellows: [15, 45, 75, 105], greens: [75, 105, 135, 165], cyans: [135, 165, 195, 225], blues: [195, 225, 255, 285], magentas: [255, 285, 315, 345] };
const SELECTIVE = { reds: "reds", yellows: "yellows", greens: "greens", cyans: "cyans", blues: "blues", magentas: "magentas", whites: "whites", neutrals: "neutrals", blacks: "blacks" };
const mix = z.object({ red: z.number().min(-200).max(200), green: z.number().min(-200).max(200), blue: z.number().min(-200).max(200), constant: z.number().min(-200).max(200).default(0) });

/** Each adjustment: its parameters and the descriptor that serves both as a layer and as a direct pixel edit. */
const ADJUSTMENTS = {
  brightness_contrast: [z.object({ brightness: z.number().min(-150).max(150).default(0), contrast: signed.default(0), legacy: z.boolean().default(false) }),
    (o) => ({ _obj: "brightnessEvent", brightness: o.brightness, center: o.contrast, useLegacy: o.legacy })], // "center" is Photoshop's key for contrast
  levels: [z.object({ channels: z.array(z.object({ channel: channelName.default("composite"), input: z.tuple([byte, byte]).default([0, 255]), gamma: z.number().min(0.01).max(9.99).default(1), output: z.tuple([byte, byte]).default([0, 255]) })).min(1) }),
    (o) => ({ _obj: "levels", presetKind: custom, adjustment: o.channels.map((c) => ({ _obj: "levelsAdjustment", channel: channelRef(c.channel), input: c.input, gamma: c.gamma, output: c.output })) })],
  curves: [z.object({ channels: z.array(z.object({ channel: channelName.default("composite"), points: z.array(z.tuple([byte, byte])).min(2).max(16).describe("[input, output]") })).min(1) }),
    (o) => ({ _obj: "curves", presetKind: custom, adjustment: o.channels.map((c) => ({ _obj: "curvesAdjustment", channel: channelRef(c.channel), curve: c.points.map(([horizontal, vertical]) => ({ _obj: "paint", horizontal, vertical })) })) })],
  exposure: [z.object({ exposure: z.number().min(-20).max(20).default(0), offset: z.number().min(-0.5).max(0.5).default(0), gamma: z.number().min(0.01).max(9.99).default(1) }),
    (o) => ({ _obj: "exposure", presetKind: custom, exposure: o.exposure, offset: o.offset, gammaCorrection: o.gamma })],
  vibrance: [z.object({ vibrance: signed.default(0), saturation: signed.default(0) }), (o) => ({ _obj: "vibrance", ...o })],
  hue_saturation: [z.object({ hue: z.number().min(-180).max(360).default(0), saturation: signed.default(0), lightness: signed.default(0), colorize: z.boolean().default(false).describe("Then hue is 0-360 and saturation 0-100"), ranges: z.array(z.object({ range: z.enum(Object.keys(RANGES)), hue: z.number().min(-180).max(180).default(0), saturation: signed.default(0), lightness: signed.default(0) })).default([]) }),
    (o) => ({ _obj: "hueSaturation", presetKind: custom, colorize: o.colorize, adjustment: [
      { _obj: "hueSatAdjustmentV2", hue: !o.colorize && o.hue > 180 ? o.hue - 360 : o.hue, saturation: o.saturation, lightness: o.lightness },
      ...o.ranges.map((r) => { const [beginRamp, beginSustain, endSustain, endRamp] = RANGES[r.range]; return { _obj: "hueSatAdjustmentV2", localRange: Object.keys(RANGES).indexOf(r.range) + 1, beginRamp, beginSustain, endSustain, endRamp, hue: r.hue, saturation: r.saturation, lightness: r.lightness }; }),
    ] })],
  color_balance: [z.object({ shadows: triple, midtones: triple, highlights: triple, preserve_luminosity: z.boolean().default(true) }).describe("[cyan-red, magenta-green, yellow-blue]"),
    (o) => ({ _obj: "colorBalance", shadowLevels: o.shadows, midtoneLevels: o.midtones, highlightLevels: o.highlights, preserveLuminosity: o.preserve_luminosity })],
  black_white: [z.object({ reds: z.number().default(40), yellows: z.number().default(60), greens: z.number().default(40), cyans: z.number().default(60), blues: z.number().default(20), magentas: z.number().default(80), tint: colorArg.optional() }),
    (o) => compact({ _obj: "blackAndWhite", presetKind: custom, red: o.reds, yellow: o.yellows, grain: o.greens, cyan: o.cyans, blue: o.blues, magenta: o.magentas, useTint: Boolean(o.tint), tintColor: when(o.tint, color) })],
  photo_filter: [z.object({ color: colorArg, density: percent.default(25), preserve_luminosity: z.boolean().default(true) }),
    (o) => ({ _obj: "photoFilter", color: color(o.color), density: o.density, preserveLuminosity: o.preserve_luminosity })],
  channel_mixer: [z.object({ monochrome: mix.optional(), red: mix.optional(), green: mix.optional(), blue: mix.optional() }),
    (o) => { const m = (v) => ({ _obj: "channelMatrix", red: pct(v.red), grain: pct(v.green), blue: pct(v.blue), constant: pct(v.constant) }); return compact({ _obj: "channelMixer", presetKind: custom, monochromatic: Boolean(o.monochrome), gray: when(o.monochrome, m), red: when(o.red, m), grain: when(o.green, m), blue: when(o.blue, m) }); }],
  selective_color: [z.object({ method: z.enum(["relative", "absolute"]).default("relative"), colors: z.array(z.object({ range: z.enum(Object.keys(SELECTIVE)), cyan: signed.default(0), magenta: signed.default(0), yellow: signed.default(0), black: signed.default(0) })).min(1) }),
    (o) => ({ _obj: "selectiveColor", presetKind: custom, method: en("correctionMethod", o.method), colorCorrection: o.colors.map((c) => ({ _obj: "colorCorrection", colors: en("colors", SELECTIVE[c.range]), cyan: pct(c.cyan), magenta: pct(c.magenta), yellowColor: pct(c.yellow), black: pct(c.black) })) })],
  gradient_map: [z.object({ gradient: gradientArg, reverse: z.boolean().default(false), dither: z.boolean().default(true) }), (o) => ({ _obj: "gradientMapClass", gradient: gradient(o.gradient), reverse: o.reverse, dither: o.dither })],
  color_lookup: [z.object({ cube_file: path.describe(".cube LUT") }),
    (o) => { checkRead(o.cube_file); const cube = readFileSync(o.cube_file); return { _obj: "colorLookup", lookupType: en("colorLookupType", "3DLUT"), name: basename(o.cube_file), dither: true, profile: { _rawData: "base64", _data: cubeToProfile(cube.toString()).toString("base64") }, LUTFormat: en("LUTFormatType", "LUTFormatCUBE"), dataOrder: en("colorLookupOrder", "rgbOrder"), tableOrder: en("colorLookupOrder", "bgrOrder"), LUT3DFileData: { _rawData: "base64", _data: cube.toString("base64") }, LUT3DFileName: o.cube_file }; }],
  invert: [z.object({}), () => ({ _obj: "invert" })],
  posterize: [z.object({ levels: z.number().int().min(2).max(255).default(4) }), (o) => ({ _obj: "posterization", levels: o.levels })],
  threshold: [z.object({ level: z.number().int().min(1).max(255).default(128) }), (o) => ({ _obj: "thresholdClassEvent", level: o.level })],
};
const PIXEL_ONLY = {
  auto_tone: () => ({ _obj: "levels", auto: true }), auto_contrast: () => ({ _obj: "levels", autoContrast: true }), auto_color: () => ({ _obj: "levels", autoBlackWhite: true, autoNeutrals: true }),
  desaturate: () => ({ _obj: "desaturate" }), equalize: () => ({ _obj: "equalize" }),
};
const adjustmentArg = z.discriminatedUnion("type", [
  ...Object.entries(ADJUSTMENTS).map(([type, [shape]]) => z.object({ type: z.literal(type), ...shape.shape })),
  ...Object.keys(PIXEL_ONLY).map((type) => z.object({ type: z.literal(type) })),
]);

// ---------- layer styles ----------

const shadow = { color: colorArg.default("#000000"), opacity: percent.default(35), blend: blendArg.default("multiply"), angle: z.number().default(120), distance: z.number().min(0).default(10), spread: percent.default(0), size: z.number().min(0).max(250).default(10), noise: percent.default(0) };
const glow = { color: colorArg.default("#ffffff"), opacity: percent.default(50), blend: blendArg.default("screen"), spread: percent.default(0), size: z.number().min(0).max(250).default(20), noise: percent.default(0) };
const overlay = { opacity: percent.default(100), blend: blendArg.default("normal") };
const effectsShape = z.object({
  drop_shadow: z.union([z.object(shadow), z.array(z.object(shadow)).min(1).max(10)]), inner_shadow: z.union([z.object(shadow), z.array(z.object(shadow)).min(1).max(10)]),
  outer_glow: z.object(glow), inner_glow: z.object({ ...glow, source: z.enum(["edge", "center"]).default("edge") }),
  stroke: z.object({ color: colorArg.optional(), gradient: gradientArg.optional(), gradient_angle: z.number().default(90), width: z.number().min(1).max(500).default(3), position: z.enum(["outside", "inside", "center"]).default("outside"), ...overlay }),
  color_overlay: z.object({ color: colorArg, ...overlay }),
  gradient_overlay: z.object({ gradient: gradientArg, type: z.enum(GRADIENT_TYPES).default("linear"), angle: z.number().default(90), scale: z.number().min(10).max(1000).default(100), reverse: z.boolean().default(false), ...overlay }),
  pattern_overlay: z.object({ pattern: z.string(), scale: z.number().min(1).max(1000).default(100), ...overlay }),
  bevel_emboss: z.object({ style: z.enum(["inner_bevel", "outer_bevel", "emboss", "pillow_emboss", "stroke_emboss"]).default("inner_bevel"), technique: z.enum(["smooth", "chisel_hard", "chisel_soft"]).default("smooth"), depth: z.number().min(1).max(1000).default(100), direction: z.enum(["up", "down"]).default("up"), size: z.number().min(0).max(250).default(7), soften: z.number().min(0).max(16).default(0), angle: z.number().default(120), altitude: z.number().min(0).max(90).default(30), highlight_color: colorArg.default("#ffffff"), highlight_opacity: percent.default(50), shadow_color: colorArg.default("#000000"), shadow_opacity: percent.default(50) }),
  satin: z.object({ color: colorArg.default("#000000"), opacity: percent.default(50), blend: blendArg.default("multiply"), angle: z.number().default(19), distance: z.number().min(1).max(250).default(11), size: z.number().min(0).max(250).default(14), invert: z.boolean().default(true) }),
}).partial();

const linear = { _obj: "shapeCurveType", name: "Linear" };
const on = { enabled: true, present: true, showInDialog: true };
const shadowFx = (name) => (o) => ({ _obj: name, ...on, mode: blend(o.blend), color: color(o.color), opacity: pct(o.opacity), useGlobalAngle: false, localLightingAngle: deg(o.angle), distance: px(o.distance), chokeMatte: px(o.spread), blur: px(o.size), noise: pct(o.noise), antiAlias: false, transferSpec: linear, ...(name === "dropShadow" ? { layerConceals: true } : {}) });
const glowFx = (name) => (o) => ({ _obj: name, ...on, mode: blend(o.blend), color: color(o.color), opacity: pct(o.opacity), glowTechnique: en("matteTechnique", "softMatte"), chokeMatte: px(o.spread), blur: px(o.size), noise: pct(o.noise), shadingNoise: pct(0), antiAlias: false, transferSpec: linear, inputRange: pct(50), ...(o.source ? { innerGlowSource: en("innerGlowSourceType", `${o.source}Glow`) } : {}) });
const EFFECTS = {
  drop_shadow: ["dropShadow", shadowFx("dropShadow")], inner_shadow: ["innerShadow", shadowFx("innerShadow")],
  outer_glow: ["outerGlow", glowFx("outerGlow")], inner_glow: ["innerGlow", glowFx("innerGlow")],
  stroke: ["frameFX", (o) => {
    if (!o.color === !o.gradient) throw new Error("stroke needs color or gradient");
    return { _obj: "frameFX", ...on, style: en("frameStyle", { outside: "outsetFrame", inside: "insetFrame", center: "centeredFrame" }[o.position]), mode: blend(o.blend), opacity: pct(o.opacity), size: px(o.width), overprint: false,
      ...(o.color ? { paintType: en("frameFill", "solidColor"), color: color(o.color) } : { paintType: en("frameFill", "gradientFill"), gradient: gradient(o.gradient), angle: deg(o.gradient_angle), type: en("gradientType", "linear"), reverse: false, scale: pct(100), align: true, dither: true }) };
  }],
  color_overlay: ["solidFill", (o) => ({ _obj: "solidFill", ...on, mode: blend(o.blend), opacity: pct(o.opacity), color: color(o.color) })],
  gradient_overlay: ["gradientFill", (o) => ({ _obj: "gradientFill", ...on, mode: blend(o.blend), opacity: pct(o.opacity), gradient: gradient(o.gradient), angle: deg(o.angle), type: en("gradientType", o.type), reverse: o.reverse, dither: true, align: true, scale: pct(o.scale), offset: { _obj: "paint", horizontal: pct(0), vertical: pct(0) } })],
  pattern_overlay: ["patternFill", (o) => ({ _obj: "patternFill", ...on, mode: blend(o.blend), opacity: pct(o.opacity), pattern: { _obj: "pattern", name: o.pattern }, scale: pct(o.scale), align: true })],
  bevel_emboss: ["bevelEmboss", (o) => ({ _obj: "bevelEmboss", ...on, highlightMode: blend("screen"), highlightColor: color(o.highlight_color), highlightOpacity: pct(o.highlight_opacity), shadowMode: blend("multiply"), shadowColor: color(o.shadow_color), shadowOpacity: pct(o.shadow_opacity),
    bevelTechnique: en("bevelTechnique", { smooth: "softMatte", chisel_hard: "preciseMatte", chisel_soft: "slopeLimitMatte" }[o.technique]), bevelStyle: en("bevelEmbossStyle", o.style.replace(/_(.)/, (_, c) => c.toUpperCase())),
    useGlobalAngle: false, localLightingAngle: deg(o.angle), localLightingAltitude: deg(o.altitude), strengthRatio: pct(o.depth), blur: px(o.size), bevelDirection: en("bevelEmbossStampStyle", o.direction === "up" ? "stampIn" : "stampOut"), transferSpec: linear, antialiasGloss: false, softness: px(o.soften), useShape: false, useTexture: false })],
  satin: ["chromeFX", (o) => ({ _obj: "chromeFX", ...on, mode: blend(o.blend), color: color(o.color), antiAlias: true, invert: o.invert, opacity: pct(o.opacity), localLightingAngle: deg(o.angle), distance: px(o.distance), blur: px(o.size), mappingShape: linear })],
};

export default (tool, ps) => {
  tool("adjust", "Colour and tone adjustments. As a layer (default, non-destructive), directly on the pixels, or updating an existing adjustment layer. An active selection becomes the mask. auto_*, desaturate and equalize only work on pixels.",
    { document: args.document, layer: args.layer, adjustment: adjustmentArg, apply_as: z.enum(["layer", "pixels", "update_layer"]).default("layer"), clip_to_below: z.boolean().default(false), name: z.string().optional(), opacity: percent.optional(), blend: blendArg.optional(), preview: args.preview }, EDIT,
    ({ document, layer, adjustment: { type, ...values }, apply_as, clip_to_below, name, opacity, blend: mode, preview }) => {
      const pixelOnly = PIXEL_ONLY[type];
      const settings = pixelOnly ? pixelOnly() : ADJUSTMENTS[type][1](values);
      if (pixelOnly && apply_as !== "pixels") throw new Error(`${type} changes pixels directly. Pass apply_as: "pixels".`);
      const command = {
        pixels: type === "gradient_map" ? { ...settings, _obj: "gradientMapEvent" } : settings,
        update_layer: { _obj: "set", _target: [active("adjustmentLayer")], to: settings },
        layer: { _obj: "make", _target: [{ _ref: "adjustmentLayer" }], using: compact({ _obj: "adjustmentLayer", name, opacity: when(opacity, pct), mode: when(mode, blend), group: clip_to_below || undefined, type: settings }) },
      }[apply_as];
      return edit(ps, `Adjust: ${type}`, { document, layer, preview, commands: [command] });
    });

  tool("shadows_highlights", "Recover shadows and highlights on the pixels, or as a smart filter on a smart object.",
    { document: args.document, layer: args.layer, shadows: percent.default(35), highlights: percent.default(0), tonal_width: percent.default(50), radius: z.number().int().min(0).max(2500).default(30), color: signed.default(20), midtone: signed.default(0), preview: args.preview }, EDIT,
    ({ document, layer, shadows, highlights, tonal_width, radius, color: colour, midtone, preview }) => {
      const tones = (amount) => ({ _obj: "adaptCorrectTones", amount: pct(amount), width: pct(tonal_width), radius });
      return edit(ps, "Shadows/Highlights", { document, layer, preview, commands: [{ _obj: "adaptCorrect", shadowMode: tones(shadows), highlightMode: tones(highlights), blackClip: 0.01, whiteClip: 0.01, center: midtone, colorCorrection: colour }] });
    });

  tool("layer_style", "Add or replace layer effects (shadow, glow, stroke, overlays, bevel, satin), or copy, paste, clear, hide or apply a saved style. Effects you do not name are kept unless replace_all is true.",
    { document: args.document, layers: args.layers, action: z.enum(["set", "copy", "paste", "clear", "hide", "show", "apply_preset"]).default("set"), effects: effectsShape.optional(), replace_all: z.boolean().default(false), preset: z.string().optional(), preview: args.preview }, EDIT,
    async ({ document, layers, action, effects = {}, replace_all, preset, preview }) => {
      if (action !== "set") {
        if (action === "apply_preset" && !preset) throw new Error("apply_preset needs preset");
        const toggle = (event) => ({ _obj: event, _target: [{ _ref: [{ _ref: "layerEffects" }, active()] }] }); // only accepted as a list of references
        const command = { copy: { _obj: "copyEffects" }, paste: { _obj: "pasteEffects", allowPasteFXOnLayerSet: true }, clear: { _obj: "disableLayerStyle", _target: [active()] }, hide: toggle("hide"), show: toggle("show"), apply_preset: { _obj: "applyStyle", _target: [{ _ref: "style", _name: preset }], to: [active()] } }[action];
        return edit(ps, `Layer style: ${action}`, { document, layers, preview, commands: [command] });
      }
      const wanted = Object.entries(effects);
      if (!wanted.length) throw new Error("Give at least one effect");
      const built = {};
      for (const [name, value] of wanted) {
        const [key, build] = EFFECTS[name];
        // Several copies of one effect live in a separate "Multi" list.
        built[key] = undefined; built[`${key}Multi`] = undefined;
        if (Array.isArray(value)) built[`${key}Multi`] = value.map(build); else built[key] = build(value);
      }
      const targets = layers ?? [undefined];
      let result;
      for (const [i, layer] of targets.entries()) {
        let old = {};
        if (!replace_all) {
          await edit(ps, "Select layer", { document, layer, commands: [], history: false, reportLayer: false });
          const [read] = await ps.batch([{ _obj: "get", _target: property("layerEffects", active()) }], { continueOnError: true });
          old = read.layerEffects ?? {};
        }
        result = await edit(ps, "Layer style", { document, layer, preview: preview && i === targets.length - 1, commands: [{ _obj: "set", _target: property("layerEffects", active()), to: compact({ scale: pct(100), ...old, ...built, _obj: "layerEffects" }) }] });
      }
      return result;
    });
};
