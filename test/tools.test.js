import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { setLayer } from "../src/descriptors.js";
import { cubeToProfile } from "../src/lut.js";
import { overlayRanges } from "../src/tools/content.js";
import { buildTree } from "../src/tree.js";
import { createServer } from "../src/server.js";
import { ExtendScriptEngine } from "../src/bridge/extendscript.js";
import { FakePhotoshop, createHost } from "./helpers.js";

async function connect() {
  const ps = new FakePhotoshop();
  const server = createServer(ps), client = new Client({ name: "test", version: "1" });
  const [x, y] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(x), client.connect(y)]);
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    if (r.isError) throw new Error(r.content[0].text);
    return r;
  };
  return { ps, client, call };
}
const dir = mkdtempSync(join(tmpdir(), "ps-"));
const image = join(dir, "in.png"), cube = join(dir, "look.cube");
writeFileSync(image, "x"); writeFileSync(cube, `LUT_3D_SIZE 2\n${[0, 1].flatMap((b) => [0, 1].flatMap((g) => [0, 1].map((r) => `${r} ${g} ${b / 2}`))).join("\n")}`);
const stops = { stops: [{ color: "#000", position: 0 }, { color: "#fff", position: 100 }] };
const box = { x: 10, y: 20, width: 300, height: 100 };
const section = (value) => ({ _enum: "layerSectionType", _value: value });
const bounds = { left: { _unit: "pixelsUnit", _value: 100 }, top: { _unit: "pixelsUnit", _value: 100 }, right: { _unit: "pixelsUnit", _value: 300 }, bottom: { _unit: "pixelsUnit", _value: 200 } };
const items = [
  { name: "Background", layerID: 1, itemIndex: 0, background: true, layerSection: section("layerSectionContent"), layerKind: 1, bounds },
  { name: "</Layer group>", layerID: 2, itemIndex: 1, layerSection: section("layerSectionEnd") },
  { name: "Title", layerID: 3, itemIndex: 2, layerSection: section("layerSectionContent"), layerKind: 3, opacity: 128, bounds },
  { name: "Group", layerID: 4, itemIndex: 3, layerSection: section("layerSectionStart"), layerKind: 7 },
];

// Every tool and every variant: arguments that must be accepted and turned into well-formed descriptors.
const CASES = [
  ["create_document", { width: 100, height: 50, background: "#ff0000" }], ["create_document", { width: 100, height: 50, background: "transparent" }], ["open_document", { paths: [image] }], ["activate_document", { document: 1 }],
  ...["psd", "psb", "tif", "pdf", "jpg", "png", "webp", "bmp"].map((e) => ["save_document", { path: join(dir, `out.${e}`) }]), ["save_document", {}], ["close_document", {}],
  ["resize_image", { width: 50 }], ["resize_image", { scale_percent: 50, method: "preserve_details_2" }], ["resize_canvas", { width: 2000, anchor_y: "bottom", fill: "#fff" }],
  ...["selection", "trim_transparent", "trim_top_left_color", "trim_bottom_right_color", "reveal_all"].map((to) => ["crop", { to }]), ["crop", { box }],
  ...[["rotate", { angle: 90 }], ["flip_horizontal"], ["flip_vertical"], ["flatten"], ["merge_visible"], ["duplicate", { name: "d" }], ["convert_mode", { mode: "cmyk" }], ["convert_depth", { depth: 16 }], ["convert_profile", { profile: "Display P3" }], ["assign_profile", { profile: "Display P3" }]].map(([action, a]) => ["document_operation", { action, ...a }]),
  ["guides", { action: "add", orientation: "vertical", positions: [10] }], ["guides", { action: "columns", columns: 12, gutter: 20, margin: 40 }], ["guides", { action: "clear" }], ["set_colors", { foreground: "#123456", background: "cmyk(0,50,100,10)" }],
  ["select_layers", { layers: [3, "Title"] }], ["select_layers", { layers: [] }], ["create_layer", {}], ["create_layer", { kind: "group", name: "g", group_layers: [3] }], ["create_layer", { kind: "artboard", box }],
  ["set_layer", { layers: [3], name: "n", opacity: 50, fill: 20, blend: "multiply", visible: false, label: "red", clip_to_below: true, lock: ["position"] }], ["set_layer", { lock: [] }],
  ...["duplicate", "delete", "merge", "stamp_visible", "ungroup", "rasterize", "rasterize_style", "link", "unlink", "background_to_layer", "layer_to_background", "copy_selection_to_layer", "cut_selection_to_layer", "flip_horizontal", "flip_vertical"].map((action) => ["layer_operation", { action }]),
  ["reorder_layer", { layer: 3, to: "front" }], ["reorder_layer", { layer: 1, to: "inside_top", target: "Group" }], ["align_layers", { align: "left", distribute: "center_y", to_canvas: true }],
  ["transform_layer", { move: { x: 5 }, scale: 50, rotate: 10, skew: { x: 3 }, warp: { style: "arc" } }], ["transform_layer", { layer: 3, place_at: { x: 0, y: 0 } }], ["transform_layer", { target: "selection_outline", scale: 120 }], ["place_file", { path: image, name: "p" }],
  ...["convert", "new_via_copy", "edit_contents", "embed_linked", "convert_to_layers", "update_all_linked", "reset_transform"].map((action) => ["smart_object", { action }]), ["smart_object", { action: "replace_contents", path: image }], ["smart_object", { action: "export_contents", path: join(dir, "c.psb") }],
  ...["create", "apply", "update", "delete"].map((action) => ["layer_comps", { action, name: "A" }]),
  ["create_text", { text: "Hola\nmundo", x: 10, y: 20, style: { font: "Helvetica-Bold", size: 40, color: "#f00", leading: 50, tracking: 10, caps: "all_caps", underline: true }, paragraph: { align: "center", space_after: 4 }, ranges: [{ from: 0, to: 4, style: { color: "#00f" } }], warp: { style: "flag" } }], ["create_text", { text: "x", x: 0, y: 0, width: 300, height: 100, vertical: true }], ["edit_text", { text: "nuevo", style: { size: 20 }, paragraph: { align: "right" }, warp: { style: "none" } }], ["edit_text", { ranges: [{ from: 1, to: 2, style: { faux_bold: true } }] }],
  ["create_shape", { shape: "rectangle", box, radius: [1, 2, 3, 4], fill: "#f00", stroke: { color: "#000", width: 3, dash: [2, 1] }, opacity: 40 }], ...["ellipse", "polygon", "star"].map((shape) => ["create_shape", { shape, box, fill: "#0f0" }]), ["create_shape", { shape: "line", from: { x: 0, y: 0 }, to: { x: 5, y: 5 }, stroke: { color: "#000", width: 1 } }], ["create_shape", { shape: "svg_path", svg: "M0 0 C1 1 2 2 3 3 Z", position: { x: 1, y: 1 } }],
  ["create_fill_layer", { color: "#ff0000", clip_to_below: true }], ["create_fill_layer", { gradient: stops, type: "radial" }], ["create_fill_layer", { pattern: "Grass" }],
  ...[["color", { color: "#fff" }], ["content_aware"], ["gradient", { gradient: stops, from: { x: 0, y: 0 }, to: { x: 9, y: 9 }, on_mask: true }], ["pattern", { pattern: "Grass" }], ["history"], ["clear"], ["stroke", { stroke_width: 2, color: "#000" }]].map(([w, a]) => ["fill", { with: w, ...a }]),
  ["paint_stroke", { points: [{ x: 1, y: 1 }], size: 20, color: "#f00" }], ["paint_stroke", { tool: "healing", svg: "M0 0 L5 5", size: 20 }],
  ...[["brightness_contrast", { brightness: 10 }], ["levels", { channels: [{ input: [10, 240], channel: "green" }] }], ["curves", { channels: [{ points: [[0, 0], [128, 140], [255, 255]] }] }], ["exposure", { exposure: 0.5 }], ["vibrance", { vibrance: 20 }], ["hue_saturation", { hue: 10, ranges: [{ range: "reds", hue: 5 }] }], ["color_balance", { midtones: [10, 0, -10] }], ["black_white", { tint: "#aa8855" }], ["photo_filter", { color: "#f80" }], ["channel_mixer", { monochrome: { red: 40, green: 40, blue: 20 } }], ["selective_color", { colors: [{ range: "reds", cyan: 10 }] }], ["gradient_map", { gradient: stops }], ["color_lookup", { cube_file: cube }], ["invert"], ["posterize", {}], ["threshold", {}]].flatMap(([type, a]) => ["layer", "pixels", "update_layer"].map((apply_as) => ["adjust", { apply_as, adjustment: { type, ...a } }])),
  ...["auto_tone", "auto_contrast", "auto_color", "desaturate", "equalize"].map((type) => ["adjust", { apply_as: "pixels", adjustment: { type } }]), ["shadows_highlights", {}],
  ["layer_style", { effects: { drop_shadow: [{}, { distance: 30 }], inner_shadow: {}, outer_glow: {}, inner_glow: { source: "center" }, stroke: { color: "#fff" }, color_overlay: { color: "#0f0" }, gradient_overlay: { gradient: stops }, pattern_overlay: { pattern: "Grass" }, bevel_emboss: { style: "pillow_emboss" }, satin: {} } }], ["layer_style", { effects: { stroke: { gradient: stops } }, layers: [3], replace_all: true }], ...["copy", "paste", "clear", "hide", "show"].map((action) => ["layer_style", { action }]), ["layer_style", { action: "apply_preset", preset: "S" }],
  ...["all", "none", "inverse", "reselect", "layer_pixels", "layer_mask"].map((what) => ["select_area", { what, layer: 3 }]), ...["new", "add", "subtract", "intersect"].flatMap((mode) => [["select_area", { what: "rectangle", box, mode, feather: 3 }], ["select_area", { what: "subject", mode }]]), ["select_area", { what: "ellipse", box }], ["select_area", { what: "polygon", points: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }] }], ["select_area", { what: "svg_path", svg: "M0 0 L5 0 5 5 Z" }], ["select_area", { what: "sky" }], ["select_area", { what: "color_range", color: "#ff0000" }], ["select_area", { what: "color_range", preset: "skin_tones" }], ["select_area", { what: "magic_wand", at: { x: 1, y: 2 } }], ["select_area", { what: "channel", name: "A" }], ["select_area", { what: "path", name: "P" }],
  ...["expand", "contract", "feather", "border", "smooth", "grow", "similar", "refine"].map((action) => ["modify_selection", { action, amount: 3 }]), ["modify_selection", { action: "save_as_channel", name: "A" }], ["modify_selection", { action: "to_path" }], ...["copy", "copy_merged", "cut", "paste", "paste_in_place", "paste_into_selection"].map((action) => ["clipboard", { action }]),
  ...["add", "delete", "apply", "enable", "disable", "link", "unlink", "invert", "blur", "delete_vector"].map((action) => ["layer_mask", { action }]), ["layer_mask", { action: "refine", density: 50 }], ["layer_mask", { action: "add_vector", svg: "M0 0 L5 0 5 5 Z" }], ...["create", "target", "duplicate", "delete"].map((action) => ["channels", { action, name: "A" }]), ["paths", { action: "create", name: "P", svg: "M0 0 L5 5" }], ["paths", { action: "delete", name: "P" }],
  ["filter", { as_smart_filter: true, fade: { opacity: 50 }, filters: [
    ...["average", "sharpen", "sharpen_edges", "despeckle", "clouds", "difference_clouds", "find_edges", "solarize", "emboss", "color_halftone", "polar_coordinates"].map((type) => ({ type })), ...["gaussian_blur", "box_blur", "high_pass", "median", "minimum", "maximum"].map((type) => ({ type, radius: 2 })),
    { type: "motion_blur", distance: 10 }, { type: "radial_blur", amount: 10 }, { type: "surface_blur", radius: 5, threshold: 10 }, { type: "unsharp_mask", amount: 100, radius: 1 }, { type: "smart_sharpen", amount: 100, radius: 1 }, { type: "add_noise", amount: 5 }, { type: "dust_and_scratches", radius: 2 }, { type: "offset", x: 5, y: 5 }, { type: "lens_flare", x: 1, y: 1 }, { type: "mosaic", cell_size: 5 }, { type: "crystallize", cell_size: 5 }, { type: "twirl", angle: 50 }, { type: "pinch", amount: 10 }, { type: "spherize", amount: 10 }, { type: "ripple", amount: 10 }, { type: "camera_raw", exposure: 0.5, temperature: 10, clarity: 10 },
  ] }], ["filter", { on_mask: true, filters: [{ type: "gaussian_blur", radius: 3 }] }], ["smart_filter", { action: "update", filter: { type: "gaussian_blur", radius: 3 } }], ["smart_filter", { action: "blending", opacity: 40 }], ...["hide", "show", "delete"].map((action) => ["smart_filter", { action }]),
  ["generative_fill", { prompt: "a boat", box }], ["generative_expand", { left: 100, bottom: 50 }], ["generate_image", { prompt: "a boat" }], ["remove_background", {}], ["content_aware_remove", { box }], ...["align", "blend_panorama", "blend_focus_stack"].map((action) => ["auto_align_blend", { action }]),
  ["play_action", { set: "S", action: "A", load: image }], ["animation", { action: "create_frames" }], ["animation", { action: "frames_from_layers" }], ["animation", { action: "add_frame" }], ["animation", { action: "select_frame", frame: 2 }], ["animation", { action: "delete_frame", frame: 2 }], ["animation", { action: "set_delay", delay_seconds: 0.1 }], ["animation", { action: "set_loop", loop: "forever" }], ["animation", { action: "create_video_timeline" }],
  ["history", { action: "undo" }], ["history", { action: "snapshot", name: "s" }], ["history", { action: "restore_snapshot", name: "s" }], ["export_layers", { folder: join(dir, "layers"), scales: [100, 200] }], ["batch_files", { files: [image], folder: join(dir, "batch"), outputs: ["{name}-x.jpg"], max_size: 500 }],
  ["batch_play", { commands: [{ _obj: "invert" }] }], ["get_properties", { of: "layer", properties: ["name"] }], ["status", {}], ["list_documents", {}], ["preview", { layer: "Title" }], ["sample_colors", {}].slice(0, 0), ["list_fonts", { search: "helv" }], ["menu_command", { find: "x" }], ["record_actions", { mode: "start" }], ["reference", { topic: "batchplay" }], ["run_script", { language: "uxp", code: "return 1" }], ["list_layers", {}], ["list_actions", {}], ["metadata", { set: { title: "T" } }], ["generative_upscale", {}],
].filter((c) => c.length);

test("every tool variant builds descriptors Photoshop's Action Manager can hold", async () => {
  const { ps, client, call } = await connect();
  ps.items = items;
  ps.answers = { textKey: { textKey: { _obj: "textLayer", textKey: "Hola", textStyleRange: [{ from: 0, to: 5, textStyle: { _obj: "textStyle", tracking: 5 } }] } }, layerEffects: { layerEffects: { _obj: "layerEffects", solidFill: { _obj: "solidFill" } } }, hasBackgroundLayer: { hasBackgroundLayer: true }, fileInfo: { fileInfo: { _obj: "fileInfo" } } };
  for (const [name, args] of CASES) await call(name, args).catch((e) => assert.fail(`${name} ${JSON.stringify(args)}: ${e.message}`));

  const dirty = (v, at) => { // undefined, NaN or null would be dropped silently and change the command's meaning
    assert.ok(v !== undefined && v !== null && !Number.isNaN(v), `bad value at ${at}`);
    if (typeof v === "object") for (const [k, x] of Object.entries(v)) dirty(x, `${at}.${k}`);
  };
  ps.commands.forEach((c) => dirty(c, c._obj));
  const executed = [];
  const es = new ExtendScriptEngine({ runner: createHost({ execute: (e) => { executed.push(e); return {}; } }).runner });
  const { failed } = await es.call("batch", { commands: ps.commands });
  assert.equal(failed, null, failed && JSON.stringify(ps.commands[failed.index]));
  assert.equal(executed.length, ps.commands.filter((c) => c._obj !== "get").length);

  const covered = new Set(CASES.map(([n]) => n));
  const missing = (await client.listTools()).tools.map((t) => t.name).filter((n) => !covered.has(n));
  assert.deepEqual(missing, ["screenshot", "sample_colors", "channels", "fill_template"].filter((n) => !covered.has(n)));
});

test("tree nests groups, top first, and converts opacity", () => {
  const tree = buildTree(items);
  assert.deepEqual(tree.map((l) => l.name), ["Group", "Background"]);
  assert.deepEqual(tree[0].layers[0], { id: 3, name: "Title", kind: "text", opacity: 50.2, box: { x: 100, y: 100, width: 200, height: 100 } });
});

test("fit and place_at compute the offset from the real box", async () => {
  const { ps, call } = await connect();
  ps.items = items;
  await call("transform_layer", { layer: 3, fit: { box: { x: 0, y: 0, width: 400, height: 400 }, mode: "contain" } });
  const t = ps.commands.find((c) => c._obj === "transform");
  assert.deepEqual([t.width._value, t.height._value, t.offset.horizontal._value, t.offset.vertical._value], [200, 200, 0, 50]);
});

test("text sizes in pixels become points at the document resolution", async () => {
  const { ps, call } = await connect();
  await call("create_text", { text: "x", x: 500, y: 400, style: { size: 100 } });
  const { using } = ps.commands.find((c) => c._obj === "make");
  assert.equal(using.textStyleRange[0].textStyle.size._value, 50);
  assert.equal(using.textClickPoint.horizontal._value, 50);
});

test("ranges split and merge styles", () => {
  const r = overlayRanges([{ from: 0, to: 10, textStyle: { a: 1 } }], [{ from: 2, to: 4, textStyle: { b: 2 } }], 10);
  assert.deepEqual(r.map((x) => [x.from, x.to, x.textStyle.a, x.textStyle.b]), [[0, 2, 1, undefined], [2, 4, 1, 2], [4, 10, 1, undefined]]);
});

test("effects are merged with existing ones", async () => {
  const { ps, call } = await connect();
  ps.answers = { layerEffects: { layerEffects: { _obj: "layerEffects", solidFill: { _obj: "solidFill" }, dropShadow: { old: true } } } };
  await call("layer_style", { effects: { drop_shadow: { distance: 5 } } });
  const { to } = ps.commands.find((c) => c._obj === "set");
  assert.ok(to.solidFill);
  assert.equal(to.dropShadow.distance._value, 5);
});

test("files are never overwritten or lost silently", async () => {
  const { ps, call } = await connect();
  await assert.rejects(call("save_document", { path: image }), /already exists/);
  await call("save_document", { path: image, overwrite: true });
  ps.documents[0].saved = false;
  await assert.rejects(call("close_document"), /unsaved/);
  await assert.rejects(call("open_document", { paths: ["/no/such.psd"] }), /not found/);
  await assert.rejects(call("open_document", { paths: ["relative.psd"] }), /absolute/);
});

test("fill_template works on a duplicate, mapping layers by position", async () => {
  const { ps, call } = await connect();
  ps.items = items;
  const batch = ps.batch.bind(ps), base = ps.call.bind(ps);
  ps.batch = async (commands, options) => {
    for (const c of commands) {
      if (c._obj === "duplicate") { ps.documents[0].active = false; ps.documents.push({ ...ps.documents[0], id: 2, active: true }); }
      if (c._obj === "close") { ps.documents.pop(); ps.documents[0].active = true; }
    }
    return batch(commands, options);
  };
  ps.call = (op, args, o) => (op === "tree" && args.documentId === 2 ? { document: ps.documents[1], items: items.map((i) => ({ ...i, layerID: i.layerID + 100 })) } : base(op, args, o));
  await call("fill_template", { folder: join(dir, "t"), records: [{ name: "a/b", changes: [{ layer: "Title", text: "Uno" }] }, { name: "c", changes: [{ layer: 3, text: "Dos" }] }] });
  assert.equal(ps.documents.length, 1);
  const picked = ps.commands.filter((c) => c._obj === "select" && c._target[0]._ref === "layer").map((c) => c._target[0]._id);
  assert.deepEqual(picked, [103, 103]);
  assert.ok(ps.commands.some((c) => c.in?._path === join(dir, "t", "a_b.png")));
});

test("bad colours and unknown parameters are refused", async () => {
  const { call } = await connect();
  await assert.rejects(call("set_colors", { foreground: "reddish" }));
  await assert.rejects(call("set_layer", { opacitty: 3 }));
});

test("layer properties Photoshop would drop are set one group at a time", () => {
  assert.deepEqual(setLayer({ name: "n", color: undefined, opacity: 1, mode: 2 }).map((c) => c.to), [{ _obj: "layer", name: "n" }, { _obj: "layer", opacity: 1, mode: 2 }]);
});

test("a .cube LUT becomes a device-link profile with blue as the fastest axis", () => {
  const rows = [0, 1].flatMap((b) => [0, 1].flatMap((g) => [0, 1].map((r) => `${r} ${g} ${b / 2}`)));
  const icc = cubeToProfile(`TITLE "x"\n# note\nLUT_3D_SIZE 2\n${rows.join("\n")}\n`);
  assert.equal(icc.readUInt32BE(0), icc.length);
  const table = icc.indexOf("mft2") + 52 + 12;
  assert.deepEqual([3, 4, 5].map((i) => icc.readUInt16BE(table + i * 2)), [0, 0, 32768]);
  assert.throws(() => cubeToProfile("LUT_3D_SIZE 2\n0 0 0"), /not a valid/);
  assert.throws(() => cubeToProfile(`LUT_3D_SIZE 2\nDOMAIN_MAX 2 2 2\n${rows.join("\n")}`), /domain/);
});
