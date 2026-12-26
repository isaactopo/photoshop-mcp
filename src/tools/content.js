import { z } from "zod";
import { active, blend, color, compact, deg, edges, en, gradient, parseSvgPath, pathComponents, pct, point, property, pt, px, rectangle, setLayer, when } from "../descriptors.js";
import { EDIT, GRADIENT_TYPES, args, blendArg, box, colorArg, documentInfo, edit, gradientArg, percent, layerId } from "./common.js";
import { warp, warpArg } from "./layers.js";

const styleShape = z.object({
  font: z.string().describe("PostScript name, from list_fonts"), size: z.number().positive().describe("Pixels"), color: colorArg,
  tracking: z.number().int(), leading: z.union([z.number().positive(), z.literal("auto")]).describe("Pixels"), baseline_shift: z.number().describe("Pixels"),
  horizontal_scale: z.number().positive(), vertical_scale: z.number().positive(),
  faux_bold: z.boolean(), faux_italic: z.boolean(), underline: z.boolean(), strikethrough: z.boolean(), caps: z.enum(["normal", "all_caps", "small_caps"]),
}).partial();
const ALIGN = { left: "left", center: "center", right: "right", justify: "justifyLeft", justify_all: "justifyAll" };
const paragraphShape = z.object({ align: z.enum(Object.keys(ALIGN)), space_before: z.number(), space_after: z.number(), first_line_indent: z.number(), left_indent: z.number(), right_indent: z.number(), hyphenate: z.boolean() }).partial();
const rangeShape = z.array(z.object({ from: z.number().int().min(0), to: z.number().int().positive(), style: styleShape })).describe("Style parts of the text, by character position. `to` is exclusive");

/** Type sizes are points, and a point is resolution / 72 pixels. */
export const textStyle = (s, resolution) => {
  const points = (v) => pt((v * 72) / resolution);
  return compact({
    _obj: "textStyle", fontPostScriptName: s.font, size: when(s.size, points), color: when(s.color, color), tracking: s.tracking,
    autoLeading: s.leading === undefined ? undefined : s.leading === "auto", leading: typeof s.leading === "number" ? points(s.leading) : undefined,
    baselineShift: when(s.baseline_shift, points), horizontalScale: s.horizontal_scale, verticalScale: s.vertical_scale,
    syntheticBold: s.faux_bold, syntheticItalic: s.faux_italic,
    underline: when(s.underline, (v) => en("underline", v ? "underlineOnLeftInVertical" : "underlineOff")),
    strikethrough: when(s.strikethrough, (v) => en("strikethrough", v ? "xHeightStrikethroughOn" : "strikethroughOff")),
    fontCaps: when(s.caps, (v) => en("fontCaps", { normal: "normal", all_caps: "allCaps", small_caps: "smallCaps" }[v])),
  });
};
const paragraphStyle = (p, resolution) => {
  const points = (v) => pt((v * 72) / resolution);
  return compact({
    _obj: "paragraphStyle", align: when(p.align, (a) => en("alignmentType", ALIGN[a])), spaceBefore: when(p.space_before, points), spaceAfter: when(p.space_after, points),
    firstLineIndent: when(p.first_line_indent, points), startIndent: when(p.left_indent, points), endIndent: when(p.right_indent, points), hyphenate: p.hyphenate,
  });
};

/** Overlays `ranges` on `base` ranges, splitting where they overlap. */
export function overlayRanges(base, ranges, length) {
  const cuts = [...new Set([0, length, ...[...base, ...ranges].flatMap((r) => [r.from, r.to])])].filter((c) => c >= 0 && c <= length).sort((a, b) => a - b);
  return cuts.slice(1).map((to, i) => {
    const from = cuts[i];
    const covering = (list) => list.filter((r) => r.from <= from && r.to >= to).map((r) => r.textStyle);
    return { _obj: "textStyleRange", from, to, textStyle: Object.assign({ _obj: "textStyle" }, ...covering(base), ...covering(ranges)) };
  });
}
const toRanges = (ranges, resolution) => ranges.map((r) => ({ from: r.from, to: r.to, textStyle: textStyle(r.style, resolution) }));
const newlines = (s) => s.replace(/\r\n|\n/g, "\r"); // Photoshop separates paragraphs with CR

export const strokeShape = z.object({ color: colorArg, width: z.number().positive(), align: z.enum(["inside", "center", "outside"]).default("center"), cap: z.enum(["butt", "round", "square"]).default("butt"), join: z.enum(["miter", "round", "bevel"]).default("miter"), dash: z.array(z.number().min(0)).optional().describe("Dash and gap lengths in stroke widths") });
const title = (s) => s[0].toUpperCase() + s.slice(1);

export default (tool, ps) => {
  tool("create_text", "Create an editable text layer. With width and height it is a paragraph box, otherwise it is point text whose baseline starts at x, y.",
    { document: args.document, text: z.string().min(1), x: z.number(), y: z.number(), width: z.number().positive().optional(), height: z.number().positive().optional(), style: styleShape.default({}), paragraph: paragraphShape.default({}), ranges: rangeShape.optional(), vertical: z.boolean().default(false), name: z.string().optional(), warp: warpArg.optional(), above: layerId.optional(), preview: args.preview }, EDIT,
    async ({ document, text: raw, x, y, width, height, style, paragraph, ranges = [], vertical, name, warp: warpOptions, above, preview }) => {
      if (Boolean(width) !== Boolean(height)) throw new Error("A paragraph box needs both width and height");
      const doc = await documentInfo(ps, document);
      const content = newlines(raw);
      const base = [{ from: 0, to: content.length + 1, textStyle: textStyle({ size: 48, color: "#000000", ...style }, doc.resolution) }];
      const points = (v) => pt((v * 72) / doc.resolution);
      const shape = width
        ? { char: en("char", "box"), bounds: { _obj: "rectangle", top: points(0), left: points(0), bottom: points(height), right: points(width) } }
        : { char: en("char", "paint") };
      const command = {
        _obj: "make", _target: [{ _ref: "textLayer" }],
        using: compact({
          _obj: "textLayer", textKey: content,
          textClickPoint: point((x / doc.width) * 100, (y / doc.height) * 100, pct),
          textShape: [{ _obj: "textShape", orientation: en("orientation", vertical ? "vertical" : "horizontal"), transform: { _obj: "transform", xx: 1, xy: 0, yx: 0, yy: 1, tx: 0, ty: 0 }, ...shape }],
          antiAlias: en("antiAliasType", "antiAliasSharp"),
          textStyleRange: overlayRanges(base, toRanges(ranges, doc.resolution), content.length + 1),
          paragraphStyleRange: [{ _obj: "paragraphStyleRange", from: 0, to: content.length + 1, paragraphStyle: paragraphStyle({ align: "left", ...paragraph }, doc.resolution) }],
          warp: when(warpOptions, warp),
        }),
      };
      return edit(ps, "Create text", { document, layer: above, preview, commands: [command, ...(name ? [{ _obj: "set", _target: [active()], to: { _obj: "layer", name } }] : [])] });
    });

  tool("edit_text", "Change the text or style of an existing text layer, whole or by character ranges. What you leave out keeps its look.",
    { document: args.document, layer: args.layer, text: z.string().min(1).optional(), style: styleShape.optional(), paragraph: paragraphShape.optional(), ranges: rangeShape.optional(), warp: warpArg.optional(), preview: args.preview }, EDIT,
    async ({ document, layer, text: raw, style, paragraph, ranges, warp: warpOptions, preview }) => {
      const doc = await documentInfo(ps, document);
      const target = active("textLayer");
      const commands = [];
      if (raw !== undefined) commands.push({ _obj: "set", _target: [target], to: { _obj: "textLayer", textKey: newlines(raw) } });
      if (style) commands.push({ _obj: "set", _target: property("textStyle", target), to: textStyle(style, doc.resolution) });
      if (paragraph) commands.push({ _obj: "set", _target: property("paragraphStyle", target), to: paragraphStyle(paragraph, doc.resolution) });
      if (warpOptions) commands.push({ _obj: "set", _target: [target], to: { _obj: "textLayer", warp: warp(warpOptions) } });
      if (!commands.length && !ranges) throw new Error("Nothing to change");
      const read = { _obj: "get", _target: property("textKey", active()) };
      if (!ranges) return edit(ps, "Edit text", { document, layer, preview, commands });
      await edit(ps, "Edit text", { document, layer, commands });
      const [{ textKey: current }] = await ps.batch([read]);
      const length = current.textKey.length + 1;
      return edit(ps, "Style text ranges", { preview, commands: [{ _obj: "set", _target: [target], to: { _obj: "textLayer", textStyleRange: overlayRanges(current.textStyleRange, toRanges(ranges, doc.resolution), length) } }] });
    });

  tool("create_shape", "Create an editable vector shape layer: rectangle (with corner radii), ellipse, polygon, star, line, or any SVG path.",
    {
      document: args.document, shape: z.enum(["rectangle", "ellipse", "polygon", "star", "line", "svg_path"]),
      box: box.optional().describe("rectangle, ellipse, polygon, star"), radius: z.union([z.number().min(0), z.array(z.number().min(0)).length(4)]).optional().describe("Rectangle corners: one value, or [top-left, top-right, bottom-right, bottom-left]"),
      sides: z.number().int().min(3).max(100).default(5).describe("polygon, star"), inner_ratio: z.number().min(0.01).max(1).default(0.4).describe("star"),
      from: z.object({ x: z.number(), y: z.number() }).optional(), to: z.object({ x: z.number(), y: z.number() }).optional(),
      svg: z.string().optional().describe("SVG path data without arcs"), position: z.object({ x: z.number(), y: z.number(), scale: z.number().positive().default(1) }).optional().describe("svg_path offset and scale"),
      fill: z.union([colorArg, z.literal("none")]).optional(), stroke: strokeShape.optional(), opacity: percent.optional(), name: z.string().optional(), above: layerId.optional(), preview: args.preview,
    }, EDIT,
    ({ document, shape, box: area, radius, sides, inner_ratio, from, to, svg, position, fill, stroke, opacity, name, above, preview }) => {
      if (["rectangle", "ellipse", "polygon", "star"].includes(shape) && !area) throw new Error(`${shape} needs box`);
      if (shape === "line" && !(from && to && stroke)) throw new Error("line needs from, to and stroke");
      if (shape === "svg_path" && !svg) throw new Error("svg_path needs svg");
      const filled = shape !== "line" && fill !== "none";
      if (!filled && !stroke) throw new Error("Without a fill the shape needs a stroke");
      const commands = [];
      let geometry;
      if (shape === "rectangle") {
        const [tl, tr, br, bl] = Array.isArray(radius) ? radius : Array(4).fill(radius ?? 0);
        geometry = { ...rectangle(edges(area)), unitValueQuadVersion: 1, topRight: px(tr), topLeft: px(tl), bottomLeft: px(bl), bottomRight: px(br) };
      } else if (shape === "ellipse") geometry = rectangle(edges(area), "ellipse");
      else {
        let subpaths;
        if (shape === "line") subpaths = [{ closed: false, points: [{ at: [from.x, from.y] }, { at: [to.x, to.y] }] }];
        else if (shape === "svg_path") subpaths = parseSvgPath(svg, position);
        else {
          const count = shape === "star" ? sides * 2 : sides;
          const points = Array.from({ length: count }, (_, i) => {
            const a = (i / count) * 2 * Math.PI - Math.PI / 2, k = shape === "star" && i % 2 ? inner_ratio : 1;
            return { at: [area.x + (area.width / 2) * (1 + k * Math.cos(a)), area.y + (area.height / 2) * (1 + k * Math.sin(a))] };
          });
          subpaths = [{ closed: true, points }];
        }
        // A shape layer made without geometry takes the current work path.
        commands.push({ _obj: "set", _target: property("workPath").map(({ _property }) => ({ _ref: "path", _property })), to: pathComponents(subpaths) });
      }
      const solid = (c) => ({ _obj: "solidColorLayer", color: color(c) });
      const strokeStyle = {
        _obj: "strokeStyle", strokeStyleVersion: 2, strokeEnabled: Boolean(stroke), fillEnabled: filled,
        ...(stroke && {
          strokeStyleLineWidth: px(stroke.width), strokeStyleLineAlignment: en("strokeStyleLineAlignment", `strokeStyleAlign${title(stroke.align)}`),
          strokeStyleLineCapType: en("strokeStyleLineCapType", `strokeStyle${title(stroke.cap)}Cap`), strokeStyleLineJoinType: en("strokeStyleLineJoinType", `strokeStyle${title(stroke.join)}Join`),
          strokeStyleLineDashSet: (stroke.dash ?? []).map((v) => ({ _unit: "noneUnit", _value: v })), strokeStyleMiterLimit: 100, strokeStyleScaleLock: false, strokeStyleStrokeAdjust: false,
          strokeStyleBlendMode: blend("normal"), strokeStyleOpacity: pct(100), strokeStyleContent: solid(stroke.color),
        }),
      };
      commands.push({ _obj: "make", _target: [{ _ref: "contentLayer" }], using: compact({ _obj: "contentLayer", type: solid(filled ? (fill ?? "#000000") : "#000000"), shape: geometry, strokeStyle }) });
      commands.push(...setLayer({ name, opacity: when(opacity, pct) }));
      return edit(ps, `Create ${shape}`, { document, layer: above, preview, commands });
    });

  tool("create_fill_layer", "Create an editable solid colour, gradient or pattern fill layer. An active selection becomes its mask.",
    { document: args.document, color: colorArg.optional(), gradient: gradientArg.optional(), pattern: z.string().optional().describe("Name of an installed pattern"), type: z.enum(GRADIENT_TYPES).default("linear"), angle: z.number().default(90), scale: z.number().positive().default(100), reverse: z.boolean().default(false), name: z.string().optional(), opacity: percent.optional(), blend: blendArg.optional(), clip_to_below: z.boolean().default(false), above: layerId.optional(), preview: args.preview }, EDIT,
    ({ document, color: solid, gradient: g, pattern, type, angle, scale, reverse, name, opacity, blend: mode, clip_to_below, above, preview }) => {
      const kinds = [
        solid && { _obj: "solidColorLayer", color: color(solid) },
        g && { _obj: "gradientLayer", gradient: gradient(g), angle: deg(angle), type: en("gradientType", type), scale: pct(scale), reverse, dither: true },
        pattern && { _obj: "patternLayer", pattern: { _obj: "pattern", name: pattern }, scale: pct(scale) },
      ].filter(Boolean);
      if (kinds.length !== 1) throw new Error("Give exactly one of color, gradient or pattern");
      return edit(ps, "Create fill layer", { document, layer: above, preview, commands: [{ _obj: "make", _target: [{ _ref: "contentLayer" }], using: compact({ _obj: "contentLayer", name, opacity: when(opacity, pct), mode: when(mode, blend), group: clip_to_below || undefined, type: kinds[0] }) }] });
    });

  tool("fill", "Paint pixels: fill the selection (or whole layer) with a colour, content-aware fill, a pattern or history, clear it, stroke its edge, or draw a gradient. Can paint on the layer mask.",
    {
      document: args.document, layer: args.layer, with: z.enum(["color", "content_aware", "gradient", "pattern", "history", "clear", "stroke"]), color: colorArg.optional(), pattern: z.string().optional(),
      gradient: gradientArg.optional(), type: z.enum(GRADIENT_TYPES).default("linear"), from: z.object({ x: z.number(), y: z.number() }).optional(), to: z.object({ x: z.number(), y: z.number() }).optional(),
      stroke_width: z.number().positive().optional(), stroke_position: z.enum(["inside", "center", "outside"]).default("center"),
      on_mask: z.boolean().default(false), opacity: percent.default(100), blend: blendArg.default("normal"), preserve_transparency: z.boolean().default(false), preview: args.preview,
    }, EDIT,
    (o) => {
      const need = (v, what) => { if (v === undefined) throw new Error(`${o.with} needs ${what}`); return v; };
      const common = { opacity: pct(o.opacity), mode: blend(o.blend), preserveTransparency: o.preserve_transparency };
      const command = {
        color: () => ({ _obj: "fill", using: en("fillContents", "color"), color: color(need(o.color, "color")), ...common }),
        content_aware: () => ({ _obj: "fill", using: en("fillContents", "contentAware"), contentAwareColorAdaptationFill: true, contentAwareRotateFill: false, contentAwareScaleFill: false, contentAwareMirrorFill: false, opacity: common.opacity, mode: common.mode }),
        pattern: () => ({ _obj: "fill", using: en("fillContents", "pattern"), pattern: { _obj: "pattern", name: need(o.pattern, "pattern") }, ...common }),
        history: () => ({ _obj: "fill", using: en("fillContents", "saved"), ...common } /* Photoshop's name for the History Brush source */),
        clear: () => ({ _obj: "delete" }),
        stroke: () => ({ _obj: "stroke", width: px(need(o.stroke_width, "stroke_width")), location: en("strokeLocation", o.stroke_position), color: color(need(o.color, "color")), ...common }),
        gradient: () => ({ _obj: "gradientClassEvent", from: point(need(o.from, "from").x, o.from.y), to: point(need(o.to, "to").x, o.to.y), type: en("gradientType", o.type), dither: true, useMask: true, opacity: common.opacity, mode: common.mode, gradient: gradient(need(o.gradient, "gradient")) }),
      }[o.with]();
      const onMask = (value) => ({ _obj: "select", _target: [{ _ref: "channel", _enum: "channel", _value: value }], makeVisible: false });
      return edit(ps, `Fill: ${o.with}`, { document: o.document, layer: o.layer, preview: o.preview, commands: o.on_mask ? [onMask("mask"), command, onMask("RGB")] : [command] });
    });

  const TOOLS = { brush: "paintbrushTool", pencil: "pencilTool", eraser: "eraserTool", dodge: "dodgeTool", burn: "burnInTool", sponge: "saturationTool", blur: "blurTool", sharpen: "sharpenTool", smudge: "smudgeTool", healing: "spotHealingBrushTool" };
  tool("paint_stroke", "Paint along a path with a brush-type tool, for retouching or drawing: brush, pencil, eraser, dodge, burn, sponge, blur, sharpen, smudge or spot healing. Uses each tool's current options besides size and hardness.",
    { document: args.document, layer: args.layer, tool: z.enum(Object.keys(TOOLS)).default("brush"), points: z.array(z.object({ x: z.number(), y: z.number() })).min(1).optional(), svg: z.string().optional().describe("SVG path data in canvas pixels, instead of points"), size: z.number().min(1).max(5000), hardness: percent.default(100), color: colorArg.optional(), simulate_pressure: z.boolean().default(false), preview: args.preview }, EDIT,
    ({ document, layer, tool: name, points, svg, size, hardness, color: paint, simulate_pressure, preview }) => {
      if (Boolean(points) === Boolean(svg)) throw new Error("Give points or svg");
      // A path needs two nodes, so a single dab gets a second one next to it.
      const nodes = points?.length === 1 ? [points[0], { x: points[0].x + 0.1, y: points[0].y }] : points;
      const subpaths = svg ? parseSvgPath(svg) : [{ closed: false, points: nodes.map((p) => ({ at: [p.x, p.y] })) }];
      const work = [{ _ref: "path", _property: "workPath" }];
      return edit(ps, `Paint: ${name}`, { document, layer, preview, commands: [
        ...(paint ? [{ _obj: "set", _target: [{ _ref: "color", _property: "foregroundColor" }], to: color(paint) }] : []),
        { _obj: "select", _target: [{ _ref: TOOLS[name] }] },
        { _obj: "set", _target: [active("brush")], to: { _obj: "brush", masterDiameter: px(size), hardness: pct(hardness) } },
        { _obj: "set", _target: work, to: pathComponents(subpaths) },
        { _obj: "stroke", _target: work, using: { _class: TOOLS[name] }, simulatePressure: simulate_pressure },
        { _obj: "delete", _target: work },
      ] });
    });
};
