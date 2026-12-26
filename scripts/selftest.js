#!/usr/bin/env node
/**
 * Runs the tools against the real Photoshop, on throwaway documents that it closes unsaved.
 *   node scripts/selftest.js [--engine uxp|extendscript] [--only text,filter] [--generative]
 * --generative also tries the Firefly tools, which spend generative credits.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { Photoshop } from "../src/bridge/engine.js";
import { createServer } from "../src/server.js";

const { values: flags } = parseArgs({ options: { engine: { type: "string", default: "auto" }, only: { type: "string" }, generative: { type: "boolean", default: false }, out: { type: "string" } } });
const out = flags.out ?? mkdtempSync(join(tmpdir(), "psmcp-selftest-"));
mkdirSync(out, { recursive: true });
const ps = new Photoshop({ prefer: flags.engine });
await ps.start();
if (flags.engine !== "extendscript") for (let i = 0; i < 40 && !ps.uxp.available(); i++) await new Promise((r) => setTimeout(r, 250));

const server = createServer(ps), client = new Client({ name: "selftest", version: "1" });
const [a, b] = InMemoryTransport.createLinkedPair();
await Promise.all([server.connect(a), client.connect(b)]);

const results = [];
const opened = new Set();
let doc;
const only = flags.only?.split(",");

async function call(name, args) {
  const r = await client.callTool({ name, arguments: args }, { timeout: 900_000 });
  if (r.isError) throw new Error(r.content[0].text);
  const image = r.content.find((c) => c.type === "image");
  let data;
  try { data = JSON.parse(r.content[0].text); } catch { data = r.content[0].text; }
  return { data, image };
}
const NO_DOCUMENT = new Set(["status", "list_fonts", "list_documents", "set_colors", "list_actions", "batch_files", "screenshot"]);
async function check(label, name, args = {}, verify) {
  if (only && !only.some((o) => label.includes(o))) return null;
  const started = Date.now();
  try {
    const r = await call(name, NO_DOCUMENT.has(name) ? args : { document: doc, ...args });
    if (r.image) writeFileSync(join(out, `${String(results.length).padStart(3, "0")}-${label.replace(/\W+/g, "-")}.jpg`), Buffer.from(r.image.data, "base64"));
    const problem = verify && (await verify(r.data));
    if (typeof problem === "string") throw new Error(problem);
    results.push({ ok: true, label });
    console.log(`ok    ${label} (${Date.now() - started} ms)`);
    return r.data;
  } catch (error) {
    results.push({ ok: false, label, error: error.message });
    console.log(`FAIL  ${label}: ${error.message}`);
    return null;
  }
}
const newDocument = async (options = {}) => {
  const { data } = await call("create_document", { name: "MCP selftest", width: 800, height: 600, ...options });
  doc = data.document.id;
  opened.add(doc);
};
const layers = async () => (await call("list_layers", { document: doc })).data.layers;
const box = (x, y, width, height) => ({ x, y, width, height });
const ramp = { stops: [{ color: "#ff5533", position: 0 }, { color: "#3355ff", position: 100 }] };

try {
  console.log(`Output: ${out}`);
  await check("status", "status", {}, (d) => { console.log(JSON.stringify(d.engines), JSON.stringify(d.photoshop)); });

  // Without the Screen Recording permission the clear explanation is the right result.
  await check("screenshot", "screenshot", {}, (d) => (d.windows?.length ? undefined : "no windows")).then((d) => {
    const last = results.at(-1);
    if (!d && last?.label === "screenshot" && last.error.startsWith("macOS does not let")) { Object.assign(last, { ok: true, note: last.error }); console.log("      (no permission: only the message was checked)"); }
  });
  await newDocument();
  await check("layers: tree", "list_layers", {}, (d) => d.layers[0]?.name ? undefined : "no layers read");
  await check("layers: create", "create_layer", { name: "Paint" }, (d) => d.activeLayer?.name === "Paint" ? undefined : `active is ${JSON.stringify(d.activeLayer)}`);
  await check("fill: gradient", "fill", { with: "gradient", gradient: ramp, from: { x: 0, y: 0 }, to: { x: 800, y: 600 }, preview: true });
  await check("history: undo and redo", "history", { action: "undo" });
  await check("history: redo", "history", { action: "redo" });
  await check("history: snapshot", "history", { action: "snapshot", name: "S1" });
  await check("colors", "set_colors", { foreground: "#ff8800", background: "#ffffff" });

  await check("text: point", "create_text", { text: "Hola\nñandú", x: 60, y: 120, style: { size: 64, color: "#ffffff" }, ranges: [{ from: 0, to: 4, style: { color: "#ffee00" } }], name: "Title", preview: true },
    async () => { const t = (await layers()).find((l) => l.name === "Title"); return !t?.box ? "text layer missing" : Math.abs(t.box.x - 60) > 15 ? `box starts at ${t.box.x}` : undefined; });
  await check("text: box", "create_text", { text: "Un párrafo de prueba que debe partirse en varias líneas.", x: 60, y: 300, width: 220, height: 200, style: { size: 24, color: "#ffffff" }, paragraph: { align: "center" }, name: "Body", preview: true });
  await check("text: edit", "edit_text", { layer: "Title", text: "Adiós", style: { size: 80, tracking: 50 }, preview: true });
  await check("text: several styles at once", "edit_text", { layer: "Body", style: { size: 26, tracking: 40, underline: true }, paragraph: { align: "right", space_after: 6 } }, async () => {
    const { textKey: t } = (await call("get_properties", { of: "layer", properties: ["textKey"] })).data, s = t.textStyleRange[0].textStyle, p = t.paragraphStyleRange[0].paragraphStyle;
    return s.tracking === 40 && s.underline?._value !== "underlineOff" && p.align?._value === "right" && p.spaceAfter?._value === 6 ? undefined : JSON.stringify([s, p]);
  });
  await check("text: ranges", "edit_text", { layer: "Title", ranges: [{ from: 1, to: 3, style: { color: "#00ffcc" } }], preview: true });
  await check("text: warp", "edit_text", { layer: "Title", warp: { style: "arc", bend: 30 }, preview: true });

  await check("shape: rounded rectangle", "create_shape", { shape: "rectangle", box: box(400, 60, 180, 100), radius: 24, fill: "#22aa66", stroke: { color: "#ffffff", width: 6 }, name: "Button", preview: true },
    async () => { const l = (await layers()).find((x) => x.name === "Button"); return l?.box && Math.abs(l.box.x - 400) < 8 && Math.abs(l.box.width - 180) < 14 ? undefined : `box ${JSON.stringify(l?.box)}`; });
  await check("shape: ellipse", "create_shape", { shape: "ellipse", box: box(620, 60, 100, 100), fill: "#aa2266", name: "Dot" });
  await check("shape: star", "create_shape", { shape: "star", box: box(400, 200, 120, 120), fill: "#ffcc00", opacity: 90, name: "Star" }, async () => Math.round((await layers()).find((l) => l.name === "Star")?.opacity) === 90 ? undefined : "opacity was ignored");
  await check("shape: line", "create_shape", { shape: "line", from: { x: 400, y: 350 }, to: { x: 700, y: 380 }, stroke: { color: "#ffffff", width: 5, dash: [3, 2] }, name: "Line" });
  await check("shape: svg", "create_shape", { shape: "svg_path", svg: "M0 0 C40 -40 80 40 120 0 V60 H0 Z", position: { x: 560, y: 220 }, fill: "#00aaff", name: "Wave", preview: true });

  await check("layer: properties", "set_layer", { layers: ["Dot"], opacity: 60, fill: 80, blend: "multiply", label: "red", lock: ["position"] }, async () => { const l = (await layers()).find((x) => x.name === "Dot"); return Math.round(l.opacity) === 60 && l.blend === "multiply" ? undefined : JSON.stringify(l); });
  await check("layer: unlock", "set_layer", { layers: ["Dot"], lock: [], visible: true });
  await check("layer: place_at", "transform_layer", { layer: "Star", place_at: { x: 420, y: 420 } }, async () => { const l = (await layers()).find((x) => x.name === "Star"); return Math.abs(l.box.x - 420) < 3 && Math.abs(l.box.y - 420) < 3 ? undefined : JSON.stringify(l.box); });
  await check("layer: scale, rotate, skew", "transform_layer", { layer: "Star", scale: 80, rotate: 15, skew: { x: 5 }, preview: true });
  await check("layer: align", "align_layers", { layers: ["Button", "Dot"], align: "center_y" });
  await check("layer: group", "create_layer", { kind: "group", name: "UI", group_layers: ["Button", "Dot"] }, async () => (await layers()).find((x) => x.name === "UI")?.layers?.length === 2 ? undefined : "group has the wrong contents");
  await check("layer: into group", "reorder_layer", { layer: "Star", to: "inside_top", target: "UI" }, async () => (await layers()).find((x) => x.name === "UI")?.layers?.[0]?.name === "Star" ? undefined : "not inside, on top");
  await check("layer: front", "reorder_layer", { layer: "Line", to: "front" }, async () => (await layers())[0].name === "Line" ? undefined : "not in front");
  await check("layer: duplicate", "layer_operation", { layers: ["Line"], action: "duplicate", name: "Line 2" });
  await check("layer: delete", "layer_operation", { layers: ["Line 2"], action: "delete" }, async () => (await layers()).some((x) => x.name === "Line 2") ? "still there" : undefined);
  await check("layer comps", "layer_comps", { action: "create", name: "C1" });
  await check("layer comps: update", "layer_comps", { action: "update", name: "C1" });
  await check("layer comps: apply", "layer_comps", { action: "apply", name: "C1" });

  await check("style: set", "layer_style", { layers: ["Wave"], effects: { drop_shadow: { distance: 12, size: 16, opacity: 60 }, stroke: { color: "#ffffff", width: 4 } }, preview: true });
  await check("style: merge", "layer_style", { layers: ["Wave"], effects: { gradient_overlay: { gradient: ramp }, inner_glow: {}, outer_glow: {}, bevel_emboss: {}, satin: {}, inner_shadow: {}, color_overlay: { color: "#00ff00", opacity: 20 } }, preview: true },
    async () => { const { data } = await call("get_properties", { of: "layer", properties: ["layerEffects"] }); const keys = Object.keys(data.layerEffects ?? {}); return ["dropShadow", "frameFX", "gradientFill"].every((k) => keys.includes(k) || keys.includes(`${k}Multi`)) ? undefined : `effects present: ${keys}`; });
  await check("style: copy", "layer_style", { layers: ["Wave"], action: "copy" });
  await check("style: paste", "layer_style", { layers: ["Line"], action: "paste" });
  await check("style: hide", "layer_style", { layers: ["Line"], action: "hide" });
  await check("style: show", "layer_style", { layers: ["Line"], action: "show" });
  await check("style: clear", "layer_style", { layers: ["Line"], action: "clear" });

  const adjustments = [
    { type: "brightness_contrast", brightness: 20, contrast: 10 }, { type: "levels", channels: [{ input: [20, 230], gamma: 1.1 }] }, { type: "curves", channels: [{ points: [[0, 0], [128, 150], [255, 255]] }] }, { type: "exposure", exposure: 0.3 },
    { type: "vibrance", vibrance: 30 }, { type: "hue_saturation", hue: 20, ranges: [{ range: "reds", saturation: -30 }] }, { type: "color_balance", midtones: [10, 0, -20] }, { type: "black_white", tint: "#aa8855" }, { type: "photo_filter", color: "#ff8800" },
    { type: "channel_mixer", monochrome: { red: 40, green: 40, blue: 20 } }, { type: "selective_color", colors: [{ range: "reds", cyan: 20 }] }, { type: "gradient_map", gradient: ramp }, { type: "invert" }, { type: "posterize", levels: 5 }, { type: "threshold", level: 100 },
  ];
  const cube = join(out, "warm.cube");
  const steps = Array.from({ length: 33 }, (_, i) => i / 32); // the usual LUT size, about a megabyte
  writeFileSync(cube, `LUT_3D_SIZE 33\n${steps.flatMap((bl) => steps.flatMap((g) => steps.map((r) => [r, g * 0.9, bl * 0.7].map((v) => v.toFixed(6)).join(" ")))).join("\n")}\n`);
  for (const adjustment of [...adjustments, { type: "color_lookup", cube_file: cube }]) {
    await check(`adjust layer: ${adjustment.type}`, "adjust", { adjustment, name: "Adj", preview: true });
    await check(`adjust update: ${adjustment.type}`, "adjust", { adjustment, layer: "Adj", apply_as: "update_layer" });
    await call("layer_operation", { document: doc, layers: ["Adj"], action: "delete" }).catch(() => {});
    // Undone each time, so every adjustment starts from the gradient instead of what the last one left.
    if (await check(`adjust pixels: ${adjustment.type}`, "adjust", { adjustment, layer: "Paint", apply_as: "pixels" })) await call("history", { document: doc, action: "undo" }).catch(() => {});
  }
  for (const type of ["auto_tone", "auto_contrast", "auto_color", "desaturate", "equalize"]) await check(`adjust pixels: ${type}`, "adjust", { adjustment: { type }, layer: "Paint", apply_as: "pixels" });
  await check("shadows/highlights", "shadows_highlights", { layer: "Paint" });
  await call("history", { document: doc, action: "restore_snapshot", name: "S1" }).catch(() => {});

  const selected = () => async () => {
    const r = await client.callTool({ name: "select_area", arguments: { document: doc, what: "inverse" } });
    await call("select_area", { document: doc, what: "inverse" });
    return r.isError ? r.content[0].text : undefined;
  };
  await check("select: rectangle", "select_area", { what: "rectangle", box: box(100, 100, 200, 150) }, selected());
  await check("select: add ellipse", "select_area", { what: "ellipse", mode: "add", box: box(250, 150, 200, 200) });
  await check("select: subtract polygon", "select_area", { what: "polygon", mode: "subtract", points: [{ x: 100, y: 100 }, { x: 150, y: 100 }, { x: 100, y: 180 }] });
  for (const [action, extra] of [["expand", { amount: 5 }], ["contract", { amount: 3 }], ["feather", { amount: 2 }], ["smooth", { amount: 3 }], ["border", { amount: 10 }], ["save_as_channel", { name: "Saved" }], ["grow", { amount: 10 }], ["similar", { amount: 10 }], ["refine", { amount: 3, feather: 1 }], ["to_path", {}]]) {
    await check(`selection: ${action}`, "modify_selection", { action, ...extra });
    if (action === "to_path" || action === "similar") await call("select_area", { document: doc, what: "channel", name: "Saved" }).catch(() => {});
  }
  await check("select: channel", "select_area", { what: "channel", name: "Saved" });
  for (const [mode, x, width] of [["add", 60, 240], ["subtract", 200, 100], ["intersect", 100, 100]]) {
    await call("select_area", { document: doc, what: "rectangle", box: box(60, 100, 140, 100) }).then(() => call("modify_selection", { document: doc, action: "save_as_channel", name: `T-${mode}` })).then(() => call("select_area", { document: doc, what: "rectangle", box: box(100, 100, 200, 100) })).catch(() => {});
    await check(`select: channel, ${mode}`, "select_area", { what: "channel", name: `T-${mode}`, mode }, async () => {
      const { data } = await call("get_properties", { of: "document", id: doc, properties: ["selection"] }), s = data.selection, v = (k) => s[k]._value ?? s[k];
      return v("left") === x && v("right") - v("left") === width ? undefined : JSON.stringify(s);
    });
  }
  await call("select_area", { document: doc, what: "channel", name: "Saved" }).catch(() => {});
  await check("select: move outline", "transform_layer", { target: "selection_outline", move: { x: 20, y: 10 } });
  await check("select: wand", "select_area", { what: "magic_wand", at: { x: 10, y: 10 }, tolerance: 60 });
  await check("select: colour range", "select_area", { what: "color_range", color: "#ff5533", fuzziness: 80 });
  await check("select: svg", "select_area", { what: "svg_path", svg: "M100 100 L300 100 L200 300 Z" });
  await check("channels: list", "channels", { action: "list" }, (d) => (d.length >= 4 ? undefined : JSON.stringify(d)));
  await check("channels: target", "channels", { action: "target", name: "red" });
  await check("channels: composite", "channels", { action: "target", name: "composite" });
  await check("paths: create", "paths", { action: "create", name: "P1", svg: "M0 0 L50 0 50 50 Z" });
  await check("paths: select", "select_area", { what: "path", name: "P1" });

  await call("select_area", { document: doc, what: "ellipse", box: box(200, 150, 400, 300) }).catch(() => {});
  await check("mask: from selection", "layer_mask", { layer: "Paint", action: "add", reveal: "selection", preview: true });
  await call("select_area", { document: doc, what: "none" }).catch(() => {});
  await check("mask: painting goes to the layer", "fill", { with: "color", color: "#00ff00" }, async () => {
    // Green pixels under the untouched mask: selecting green finds the masked ellipse, not a repainted mask.
    const { data } = await call("get_properties", { of: "layer", properties: ["hasUserMask"] });
    await call("select_area", { document: doc, what: "layer_mask", layer: "Paint" });
    const mask = (await call("get_properties", { of: "document", id: doc, properties: ["selection"] })).data.selection;
    await call("select_area", { document: doc, what: "color_range", color: "#00ff00", fuzziness: 10 });
    const green = (await call("get_properties", { of: "document", id: doc, properties: ["selection"] })).data.selection;
    await call("select_area", { document: doc, what: "none" });
    await call("history", { document: doc, action: "undo", steps: 4 });
    const width = (s) => s && (s.right._value ?? s.right) - (s.left._value ?? s.left);
    return data.hasUserMask && Math.abs(width(mask) - 400) < 4 && width(green) >= 396 ? undefined : JSON.stringify({ mask, green });
  });
  for (const [action, extra] of [["invert"], ["blur", { feather: 8 }], ["refine", { density: 80, feather: 4 }], ["disable"], ["enable"], ["unlink"], ["link"]]) await check(`mask: ${action}`, "layer_mask", { layer: "Paint", action, ...extra }, action !== "refine" ? undefined : async () => {
    const { data } = await call("get_properties", { of: "layer", properties: ["userMaskDensity", "userMaskFeather"] });
    return data.userMaskDensity === 204 && (data.userMaskFeather._value ?? data.userMaskFeather) === 4 ? undefined : JSON.stringify(data);
  });
  await check("mask: gradient", "fill", { layer: "Paint", with: "gradient", gradient: { stops: [{ color: "#000000", position: 0 }, { color: "#ffffff", position: 100 }] }, from: { x: 0, y: 0 }, to: { x: 800, y: 0 }, on_mask: true, preview: true });
  await check("mask: select", "select_area", { what: "layer_mask", layer: "Paint" });
  await call("select_area", { document: doc, what: "none" }).catch(() => {});
  await check("mask: apply", "layer_mask", { layer: "Paint", action: "apply" });
  await check("mask: vector", "layer_mask", { layer: "Paint", action: "add_vector", svg: "M100 100 H700 V500 H100 Z", preview: true });
  await check("mask: delete vector", "layer_mask", { layer: "Paint", action: "delete_vector" });

  const filters = [
    { type: "gaussian_blur", radius: 3 }, { type: "motion_blur", angle: 20, distance: 20 }, { type: "radial_blur", amount: 10 }, { type: "box_blur", radius: 4 }, { type: "surface_blur", radius: 5, threshold: 20 }, { type: "average" }, { type: "sharpen" }, { type: "sharpen_edges" },
    { type: "unsharp_mask", amount: 100, radius: 1.5 }, { type: "smart_sharpen", amount: 120, radius: 1.2 }, { type: "high_pass", radius: 10 }, { type: "add_noise", amount: 10 }, { type: "median", radius: 3 }, { type: "dust_and_scratches", radius: 2 }, { type: "despeckle" }, { type: "minimum", radius: 2 }, { type: "maximum", radius: 2 },
    { type: "offset", x: 50, y: 50 }, { type: "clouds" }, { type: "difference_clouds" }, { type: "lens_flare", x: 200, y: 200 }, { type: "emboss" }, { type: "find_edges" }, { type: "solarize" }, { type: "mosaic", cell_size: 10 }, { type: "crystallize", cell_size: 10 }, { type: "color_halftone" },
    { type: "twirl", angle: 90 }, { type: "pinch", amount: 40 }, { type: "spherize", amount: 50 }, { type: "ripple", amount: 100 }, { type: "polar_coordinates" }, { type: "camera_raw", exposure: 0.5, contrast: 20, temperature: 15, clarity: 20 },
  ];
  await call("fill", { document: doc, layer: "Paint", with: "gradient", gradient: ramp, from: { x: 0, y: 0 }, to: { x: 800, y: 600 } }).catch(() => {});
  for (const f of filters) {
    // A failed filter leaves nothing to undo, and undoing anyway would remove the gradient.
    if (await check(`filter: ${f.type}`, "filter", { layer: "Paint", filters: [f], preview: true })) await call("history", { document: doc, action: "undo" }).catch(() => {});
  }
  await check("filter: fade", "filter", { layer: "Paint", filters: [{ type: "gaussian_blur", radius: 20 }], fade: { opacity: 40 } });
  await check("paint: brush", "paint_stroke", { layer: "Paint", svg: "M100 500 C200 300 400 600 700 450", size: 20, hardness: 50, color: "#ffffff", preview: true });
  for (const tool of ["eraser", "dodge", "burn", "blur", "smudge", "healing"]) await check(`paint: ${tool}`, "paint_stroke", { layer: "Paint", tool, points: [{ x: 200, y: 200 }, { x: 260, y: 220 }], size: 30 });
  await check("fill: content aware", "content_aware_remove", { layer: "Paint", box: box(300, 300, 80, 60), preview: true });
  await call("select_area", { document: doc, what: "rectangle", box: box(50, 50, 100, 100) }).catch(() => {});
  await check("fill: stroke", "fill", { layer: "Paint", with: "stroke", stroke_width: 4, color: "#ffffff" });
  await check("clipboard: copy", "clipboard", { layer: "Paint", action: "copy" });
  await check("clipboard: paste", "clipboard", { action: "paste_in_place" });
  await call("select_area", { document: doc, what: "none" }).catch(() => {});

  await check("smart object: convert", "smart_object", { layers: ["Paint"], action: "convert" });
  await check("smart filter: add", "filter", { filters: [{ type: "gaussian_blur", radius: 5 }], as_smart_filter: false });
  await check("smart filter: update", "smart_filter", { action: "update", filter: { type: "gaussian_blur", radius: 12 }, preview: true });
  await check("smart filter: blending", "smart_filter", { action: "blending", opacity: 50 });
  await check("smart filter: hide", "smart_filter", { action: "hide" });
  await check("smart filter: delete", "smart_filter", { action: "delete" });
  await check("smart object: export", "smart_object", { action: "export_contents", path: join(out, "contents.psb") });
  await check("smart object: rasterize", "layer_operation", { action: "rasterize" });
  await check("fill layer: colour", "create_fill_layer", { color: "#334455", name: "Solid", opacity: 40, blend: "overlay" });
  await check("fill layer: gradient", "create_fill_layer", { gradient: ramp, type: "radial", name: "Grad", opacity: 30, preview: true });

  await check("guides: columns", "guides", { action: "columns", columns: 4, gutter: 20, margin: 40 });
  await check("guides: clear", "guides", { action: "clear" });
  await check("metadata", "metadata", { set: { title: "Prueba ñ", keywords: ["uno", "dos"] } }, (d) => d.fileInfo?.objectName === "Prueba ñ" ? undefined : JSON.stringify(d.fileInfo));
  await check("preview: region", "preview", { region: box(0, 0, 400, 300), max_size: 400 }, (d) => d.width <= 400 ? undefined : JSON.stringify(d));
  await check("preview: layer", "preview", { layer: "Solid" });
  if (ps.uxp.available()) await check("sample colours", "sample_colors", { grid: 4 });
  for (const ext of ["psd", "psb", "tif", "pdf", "jpg", "png", "webp", "bmp", "gif"]) await check(`save: ${ext}`, "save_document", { path: join(out, `saved.${ext}`), as_copy: true });
  const jpg = join(out, "saved.jpg");
  await check("place file", "place_file", { path: jpg, name: "Placed", fit: { box: box(500, 400, 200, 150) }, preview: true }, async () => { const l = (await layers()).find((x) => x.name === "Placed"); return l?.kind === "smart_object" && Math.abs(l.box.width - 200) < 3 ? undefined : JSON.stringify(l); });
  await check("smart object: replace", "smart_object", { layers: ["Placed"], action: "replace_contents", path: join(out, "saved.png") });
  await check("export layers", "export_layers", { layers: ["Solid", "Placed"], folder: join(out, "layers"), overwrite: true });
  await check("template", "fill_template", { folder: join(out, "template"), records: [{ name: "uno", changes: [{ layer: "Placed", image: jpg }, { layer: "Solid", visible: false }] }], overwrite: true });
  await check("animation: frames", "animation", { action: "create_frames" });
  await check("animation: delay", "animation", { action: "set_delay", delay_seconds: 0.2 });
  await check("animation: add frame", "animation", { action: "add_frame" });
  await check("animation: loop", "animation", { action: "set_loop", loop: "forever" });

  await newDocument({ name: "MCP selftest 2", background: "#336699" });
  await check("fill: history", "fill", { with: "history" });
  await check("document: canvas", "resize_canvas", { width: 1000, height: 700, anchor_x: "left" });
  await check("document: resize", "resize_image", { width: 500 }, async () => { const { data } = await call("list_documents", {}); const d = data.find((x) => x.id === doc); return d.width === 500 && d.height === 350 ? undefined : `${d.width}x${d.height}`; });
  await check("document: crop", "crop", { box: box(50, 50, 300, 200), delete_pixels: true });
  for (const [action, extra] of [["rotate", { angle: 90 }], ["flip_horizontal"], ["convert_depth", { depth: 16 }], ["convert_depth", { depth: 8 }], ["convert_profile", { profile: "Display P3" }], ["assign_profile", { profile: "sRGB IEC61966-2.1" }], ["convert_mode", { mode: "cmyk" }], ["convert_mode", { mode: "rgb" }], ["flatten"]]) await check(`document: ${action} ${Object.values(extra ?? {})}`, "document_operation", { action, ...extra });
  await check("layer: background to layer", "layer_operation", { action: "background_to_layer", name: "Base" });
  await check("artboard", "create_layer", { kind: "artboard", name: "AB", box: box(0, 0, 200, 200) });
  await check("fonts", "list_fonts", { limit: 3 }, (d) => d.fonts.length ? undefined : "no fonts");
  await check("actions: list", "list_actions", {});
  await check("batch files", "batch_files", { files: [jpg], folder: join(out, "batch"), outputs: ["{name}-small.jpg"], max_size: 200, commands: [{ _obj: "invert" }], overwrite: true }, (d) => (d.processed === 1 ? undefined : JSON.stringify(d)));

  if (flags.generative) {
    // Five generations. The generated photo is the input of the rest.
    const size = (width, height) => async (d) => {
      const now = d.document ?? (await call("list_documents", {})).data.find((x) => x.id === doc);
      if (now.width !== width || now.height !== height) return `size is ${now.width}x${now.height}, not ${width}x${height}`;
    };
    const madeLayer = async (d) => (await layers()).find((l) => l.id === d.activeLayer?.id)?.kind === "smart_object" ? undefined : "no generative layer was made";
    await newDocument({ name: "MCP selftest AI", width: 1024, height: 768 });
    await check("generative: image", "generate_image", { prompt: "photo of a golden retriever dog on a sandy beach, a red bucket on the sand beside it, blue sky, sea horizon", preview: true }, madeLayer);
    await call("document_operation", { document: doc, action: "flatten" });
    for (const what of ["subject", "sky"]) await check(`generative: ${what}`, "select_area", { what });
    await check("generative: fill", "generative_fill", { prompt: "a small white sailboat on the sea", box: box(20, 250, 260, 160), preview: true }, madeLayer);
    await check("generative: fill without a prompt", "generative_fill", { box: box(100, 560, 200, 180), preview: true }, madeLayer);
    await check("generative: expand several sides", "generative_expand", { left: 200, right: 200, top: 150, preview: true }, size(1424, 918));
    await call("document_operation", { document: doc, action: "flatten" });
    await check("generative: upscale", "generative_upscale", { scale: 2, preview: true }, (d) => { opened.add(d.document.id); return size(2848, 1836)(d); });
    await check("generative: remove background", "remove_background", { preview: true }, async () => ((await layers())[0].mask ? undefined : "no mask was made"));
  }
} catch (error) {
  results.push({ ok: false, label: "run stopped early", error: error.message });
} finally {
  for (const id of opened) await call("close_document", { document: id, unsaved: "discard" }).catch((e) => console.log(`could not close ${id}: ${e.message}`));
  const failed = results.filter((r) => !r.ok);
  writeFileSync(join(out, "report.json"), JSON.stringify(results, null, 2));
  console.log(`\n${results.length - failed.length} of ${results.length} passed. Report and images: ${out}`);
  for (const f of failed) console.log(` - ${f.label}: ${f.error}`);
  await client.close();
  await ps.close();
  process.exit(failed.length ? 1 : 0);
}
