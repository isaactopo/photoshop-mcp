/** Builders for batchPlay values. Both engines take exactly this JSON. */
export const px = (v) => ({ _unit: "pixelsUnit", _value: v });
export const pct = (v) => ({ _unit: "percentUnit", _value: v });
export const deg = (v) => ({ _unit: "angleUnit", _value: v });
export const pt = (v) => ({ _unit: "pointsUnit", _value: v });
export const ppi = (v) => ({ _unit: "densityUnit", _value: v });
export const en = (type, value) => ({ _enum: type, _value: value });

export const active = (ref = "layer") => ({ _ref: ref, _enum: "ordinal", _value: "targetEnum" });
export const property = (name, ...owner) => [{ _ref: "property", _property: name }, ...owner];
export const selection = [{ _ref: "channel", _property: "selection" }];
export const channel = (value) => ({ _ref: "channel", _enum: "channel", _value: value });

/** A layer given by id, by name, or omitted for the active one. */
export const layerRef = (layer, ref = "layer") =>
  layer === undefined ? active(ref) : typeof layer === "number" ? { _ref: ref, _id: layer } : { _ref: ref, _name: layer };

export const selectLayers = (layers) =>
  (layers === undefined ? [] : [layers].flat()).map((layer, i) => ({
    _obj: "select",
    _target: [layerRef(layer)],
    ...(i ? { selectionModifier: en("selectionModifierType", "addToSelection") } : {}),
    makeVisible: false,
  }));

/** Drops undefined entries so optional parameters never reach Photoshop. */
export const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
export const when = (v, fn) => (v === undefined ? undefined : fn(v));

/** Commands to set layer properties. Photoshop drops all but one group when name, label and blending share a `set`. */
export const setLayer = ({ name, color, ...blending }) =>
  [{ name }, { color }, blending].map(compact).filter((to) => Object.keys(to).length).map((to) => ({ _obj: "set", _target: [active()], to: { _obj: "layer", ...to } }));

/** "#rrggbb", "#rgb" or "cmyk(c,m,y,k)" with percentages. */
export function parseColor(input) {
  const cmyk = /^cmyk\(([^)]*)\)$/i.exec(input.trim());
  if (cmyk) {
    const [c, m, y, k] = cmyk[1].split(",").map(Number);
    if (![c, m, y, k].every((v) => v >= 0 && v <= 100)) throw new Error(`"${input}": CMYK values go from 0 to 100`);
    return { c, m, y, k };
  }
  let hex = input.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(hex)) hex = [...hex].map((x) => x + x).join("");
  if (!/^[0-9a-f]{6}$/i.test(hex)) throw new Error(`"${input}" is not a colour. Use #rrggbb or cmyk(c,m,y,k).`);
  const n = parseInt(hex, 16);
  return { r: n >> 16, g: (n >> 8) & 255, b: n & 255 };
}
/** "grain" and "yellowColor" are Photoshop's real key names for green and yellow. */
export function color(input) {
  const c = parseColor(input);
  return "c" in c
    ? { _obj: "CMYKColorClass", cyan: c.c, magenta: c.m, yellowColor: c.y, black: c.k }
    : { _obj: "RGBColor", red: c.r, grain: c.g, blue: c.b };
}
export function labColor(input) {
  const c = parseColor(input);
  if ("c" in c) throw new Error("Colour range needs an RGB or hex colour");
  const lin = [c.r, c.g, c.b].map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  // Linear sRGB to XYZ relative to D50, which Photoshop's Lab uses.
  const xyz = [
    (0.4360747 * lin[0] + 0.3850649 * lin[1] + 0.1430804 * lin[2]) / 0.96422,
    0.2225045 * lin[0] + 0.7168786 * lin[1] + 0.0606169 * lin[2],
    (0.0139322 * lin[0] + 0.0971045 * lin[1] + 0.7141733 * lin[2]) / 0.82521,
  ].map((t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116));
  return { _obj: "labColor", luminance: 116 * xyz[1] - 16, a: 500 * (xyz[0] - xyz[1]), b: 200 * (xyz[1] - xyz[2]) };
}

export const point = (x, y, unit = px) => ({ _obj: "paint", horizontal: unit(x), vertical: unit(y) });
export const rectangle = ({ left, top, right, bottom }, name = "rectangle") =>
  ({ _obj: name, top: px(top), left: px(left), bottom: px(bottom), right: px(right) });
/** Accepts {x,y,width,height} and returns edges. */
export const edges = (b) => ({ left: b.x, top: b.y, right: b.x + b.width, bottom: b.y + b.height });

export const BLEND_MODES = {
  pass_through: "passThrough", normal: "normal", dissolve: "dissolve", darken: "darken", multiply: "multiply",
  color_burn: "colorBurn", linear_burn: "linearBurn", darker_color: "darkerColor", lighten: "lighten", screen: "screen",
  color_dodge: "colorDodge", linear_dodge: "linearDodge", lighter_color: "lighterColor", overlay: "overlay",
  soft_light: "softLight", hard_light: "hardLight", vivid_light: "vividLight", linear_light: "linearLight",
  pin_light: "pinLight", hard_mix: "hardMix", difference: "difference", exclusion: "exclusion",
  subtract: "blendSubtraction", divide: "blendDivide", hue: "hue", saturation: "saturation", color: "color", luminosity: "luminosity",
};
export const blend = (mode) => en("blendMode", BLEND_MODES[mode]);

export function gradient({ stops, opacity_stops }) {
  const at = (v) => Math.round(v * 40.96); // 0-100 % to Photoshop's 0-4096 scale
  return {
    _obj: "gradientClassEvent",
    name: "Custom",
    gradientForm: en("gradientForm", "customStops"),
    interfaceIconFrameDimmed: 4096,
    colors: stops.map((s) => ({ _obj: "colorStop", color: color(s.color), type: en("colorStopType", "userStop"), location: at(s.position), midpoint: 50 })),
    transparency: (opacity_stops ?? [{ position: 0, opacity: 100 }, { position: 100, opacity: 100 }]).map((s) => ({
      _obj: "transferSpec", opacity: pct(s.opacity), location: at(s.position), midpoint: 50,
    })),
  };
}

const node = (p) => ({ _obj: "pathPoint", anchor: point(...p.at), forward: point(...(p.out ?? p.at)), backward: point(...(p.in ?? p.at)), smooth: Boolean(p.in && p.out) });
export const pathComponents = (subpaths) => [{
  _obj: "pathComponent",
  shapeOperation: en("shapeOperation", "add"),
  subpathListKey: subpaths.map((s) => ({ _obj: "subpathsList", closedSubpath: s.closed, points: s.points.map(node) })),
}];

/** SVG path data (M L H V C S Q T Z, absolute or relative) to Photoshop subpaths. */
export function parseSvgPath(d, { x: dx = 0, y: dy = 0, scale = 1 } = {}) {
  const tokens = d.match(/[a-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? [];
  const subpaths = [];
  let i = 0, cmd = "", cur = [0, 0], start = [0, 0], ctrl = null, sub = null;
  const map = ([x, y]) => [x * scale + dx, y * scale + dy];
  const num = () => {
    const v = Number(tokens[i++]);
    if (!Number.isFinite(v)) throw new Error("Malformed SVG path data");
    return v;
  };
  const open = () => { if (!sub) subpaths.push((sub = { closed: false, points: [{ at: map(cur) }] })); };
  const curve = (c1, c2, end) => {
    open();
    sub.points.at(-1).out = map(c1);
    sub.points.push({ at: map(end), in: map(c2) });
    ctrl = c2; cur = end;
  };
  while (i < tokens.length) {
    if (/[a-z]/i.test(tokens[i])) cmd = tokens[i++];
    else if (!cmd || /z/i.test(cmd)) throw new Error("Malformed SVG path data");
    const rel = cmd === cmd.toLowerCase();
    const xy = () => { const p = [num(), num()]; return rel ? [p[0] + cur[0], p[1] + cur[1]] : p; };
    const line = (p) => { open(); sub.points.push({ at: map(p) }); cur = p; ctrl = null; };
    const reflect = () => (ctrl ? [2 * cur[0] - ctrl[0], 2 * cur[1] - ctrl[1]] : cur);
    const quad = (q, end) => {
      curve(q.map((v, k) => cur[k] + (2 / 3) * (v - cur[k])), q.map((v, k) => end[k] + (2 / 3) * (v - end[k])), end);
      ctrl = q;
    };
    switch (cmd.toUpperCase()) {
      case "M": cur = start = xy(); sub = null; ctrl = null; cmd = rel ? "l" : "L"; break;
      case "L": line(xy()); break;
      case "H": line([num() + (rel ? cur[0] : 0), cur[1]]); break;
      case "V": line([cur[0], num() + (rel ? cur[1] : 0)]); break;
      case "C": curve(xy(), xy(), xy()); break;
      case "S": curve(reflect(), xy(), xy()); break;
      case "Q": quad(xy(), xy()); break;
      case "T": quad(reflect(), xy()); break;
      case "Z": {
        if (sub) {
          const [first, last] = [sub.points[0], sub.points.at(-1)];
          // An explicit return to the start would otherwise leave a doubled corner.
          if (sub.points.length > 1 && Math.hypot(first.at[0] - last.at[0], first.at[1] - last.at[1]) < 1e-6) {
            if (last.in) first.in = last.in;
            sub.points.pop();
          }
          sub.closed = true;
        }
        sub = null; cur = start; ctrl = null; break;
      }
      default: throw new Error(`SVG command "${cmd}" is not supported. Convert arcs to curves first.`);
    }
  }
  if (!subpaths.length) throw new Error("The SVG path is empty");
  return subpaths;
}
