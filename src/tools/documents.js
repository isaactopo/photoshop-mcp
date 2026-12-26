import { extname } from "node:path";
import { z } from "zod";
import { active, color, compact, deg, edges, en, pct, ppi, px, rectangle, when } from "../descriptors.js";
import { DESTROY, EDIT, READ, SAMPLING, args, box, checkRead, checkWrite, colorArg, documentInfo, edit, path, percent, sampling, selectDocument, text } from "./common.js";

const DOC = [{ _ref: "document", _enum: "ordinal", _value: "first" }];

/** File formats by extension. `keep` ones store layers and become the document's own file. */
const FORMATS = {
  psd: { keep: true, as: () => ({ _obj: "photoshop35Format", maximizeCompatibility: true }) },
  psb: { keep: true, as: () => ({ _obj: "largeDocumentFormat", maximizeCompatibility: true }) },
  tif: { keep: true, as: () => ({ _obj: "TIFF", byteOrder: en("platform", "IBMPC"), LZWCompression: true, layerCompression: en("encoding", "RLE") }) },
  pdf: { keep: true, as: () => ({ _obj: "photoshopPDFFormat", pdfPresetFilename: "High Quality Print", pdfPreserveEditing: true }) },
  jpg: { as: (q) => ({ _obj: "JPEG", extendedQuality: Math.round(q * 0.12), matteColor: en("matteColor", "none") }) },
  png: { as: () => ({ _obj: "PNGFormat", method: en("PNGMethod", "moderate"), PNGInterlaceType: en("PNGInterlaceType", "PNGInterlaceNone"), PNGFilter: en("PNGFilter", "PNGFilterAdaptive"), compression: 6 }) },
  webp: { as: (q) => ({ _obj: "WebPFormat", compression: en("WebPCompression", q === 100 ? "compressionLossless" : "compressionLossy"), quality: q, includeXMPData: false, includeEXIFData: false, includePsExtras: false }) },
  bmp: { as: () => ({ _obj: "bMPFormat", platform: en("platform", "OS2"), bitDepth: en("bitDepth", "bitDepth24"), compression: false }) },
};
const ALIAS = { jpeg: "jpg", tiff: "tif" };
export const EXPORTABLE = "psd, psb, tif, pdf, jpg, png, webp, bmp, gif";

export function saveCommand(file, { quality = 90, overwrite = false, copy } = {}) {
  const ext = extname(file).slice(1).toLowerCase();
  const format = FORMATS[ALIAS[ext] ?? ext];
  if (!format) throw new Error(`Cannot write ".${ext}". Supported: ${EXPORTABLE}`);
  return { _obj: "save", as: format.as(quality), in: checkWrite(file, overwrite), copy: copy ?? !format.keep, lowerCase: true };
}

const GIF = `
  var o = new ExportOptionsSaveForWeb();
  o.format = SaveDocumentType.COMPUSERVEGIF; o.colors = args.colors; o.dither = Dither.DIFFUSION; o.transparency = true; o.includeProfile = false;
  app.activeDocument.exportDocument(new File(args.temp), ExportType.SAVEFORWEB, o);
  var f = new File(args.file); if (f.exists) f.remove();
  if (!new File(args.temp).rename(f.name)) throw new Error("Could not write " + args.file);
  return true;`;

/** Writes the active document to `file`, choosing the format from its extension. */
export async function exportTo(ps, file, options = {}) {
  if (extname(file).toLowerCase() === ".gif") {
    checkWrite(file, options.overwrite);
    // Save for Web mangles names, so it writes a plain temporary name beside the target first.
    const temp = file.replace(/[^/\\]*$/, `psmcp-${Date.now()}.gif`);
    return ps.call("eval", { code: GIF, args: { file, temp, colors: 256 } }, { engine: "extendscript" });
  }
  return ps.batch([saveCommand(file, { copy: true, ...options })], { timeout: 600_000 });
}

export default (tool, ps) => {
  tool("list_documents", "List open documents with size, resolution, colour mode, path and unsaved state.", {}, READ, async () => text(await ps.call("docs")));

  tool("create_document", "Create a new document.",
    {
      name: z.string().default("Untitled"), width: z.number().positive().max(300000), height: z.number().positive().max(300000).describe("Pixels"),
      resolution: z.number().positive().default(72), mode: z.enum(["rgb", "cmyk", "lab", "grayscale"]).default("rgb"),
      depth: z.union([z.literal(8), z.literal(16), z.literal(32)]).default(8), background: z.union([z.enum(["white", "transparent", "background_color"]), colorArg]).default("white"),
      profile: z.string().optional().describe('e.g. "sRGB IEC61966-2.1", "Display P3", "Coated FOGRA39 (ISO 12647-2:2004)"'), preview: args.preview,
    }, EDIT,
    async ({ name, width, height, resolution, mode, depth, background, profile, preview }) => {
      const length = (v) => ({ _unit: "distanceUnit", _value: (v * 72) / resolution });
      const preset = { white: "white", transparent: "transparent", background_color: "backgroundColor" }[background];
      const commands = [{
        _obj: "make", // with a _target Photoshop fails whenever another document is open
        new: compact({
          _obj: "document", name, artboard: false, autoPromoteBackgroundLayer: false,
          mode: { _class: { rgb: "RGBColorMode", cmyk: "CMYKColorMode", lab: "labColorMode", grayscale: "grayscaleMode" }[mode] },
          width: length(width), height: length(height), resolution: ppi(resolution), pixelScaleFactor: 1, depth, profile,
          fill: en("fill", preset ?? "white"),
        }),
      }];
      if (!preset) commands.push({ _obj: "fill", using: en("fillContents", "color"), color: color(background), opacity: pct(100), mode: en("blendMode", "normal") });
      await ps.batch(commands);
      return edit(ps, "Create document", { commands: [], history: false, preview, extra: { document: await documentInfo(ps) } });
    });

  tool("open_document", "Open image or Photoshop files, including camera raw files with their current settings.",
    { paths: z.array(path).min(1), preview: args.preview }, EDIT,
    async ({ paths, preview }) => {
      await ps.batch(paths.map((p) => ({ _obj: "open", null: checkRead(p) })), { timeout: 600_000 });
      return edit(ps, "Open", { commands: [], history: false, preview, extra: { documents: await ps.call("docs") } });
    });

  tool("activate_document", "Bring an open document to the front.", { document: z.number().int() }, EDIT,
    async ({ document }) => { await ps.batch(selectDocument(document)); return text(await documentInfo(ps)); });

  tool("save_document", `Save the document. With a path it saves or exports in the format of the extension (${EXPORTABLE}). Flat formats are always written as a copy.`,
    { document: args.document, path: path.optional(), as_copy: z.boolean().optional().describe("Keep working on the original file"), quality: z.number().min(1).max(100).default(90).describe("jpg and webp. webp at 100 is lossless"), overwrite: z.boolean().default(false) }, DESTROY,
    async ({ document, path: file, as_copy, quality, overwrite }) => {
      await ps.batch(selectDocument(document));
      const doc = await documentInfo(ps, document);
      if (!file) {
        if (!doc.path) throw new Error("This document was never saved. Give a path.");
        await ps.batch([{ _obj: "save" }], { timeout: 600_000 });
        return text({ saved: doc.path });
      }
      if (extname(file).toLowerCase() === ".gif") await exportTo(ps, file, { overwrite });
      else await ps.batch([saveCommand(file, { quality, overwrite, copy: as_copy })], { timeout: 600_000 });
      return text({ saved: file });
    });

  tool("close_document", "Close a document. Unsaved changes stop it unless you say what to do with them.",
    { document: args.document, unsaved: z.enum(["fail", "save", "discard"]).default("fail") }, DESTROY,
    async ({ document, unsaved }) => {
      const doc = await documentInfo(ps, document);
      if (!doc.saved && unsaved === "fail") throw new Error(`"${doc.name}" has unsaved changes. Pass unsaved: "save" or "discard".`);
      if (unsaved === "save" && !doc.path) throw new Error("This document has no file yet. Use save_document with a path first.");
      await ps.batch([...selectDocument(doc.id), { _obj: "close", saving: en("yesNo", unsaved === "save" ? "yes" : "no") }], { timeout: 600_000 });
      return text({ closed: doc.name });
    });

  tool("resize_image", "Resample the image. Give one side to keep the proportions.",
    { document: args.document, width: z.number().positive().optional(), height: z.number().positive().optional(), scale_percent: z.number().positive().optional(), resolution: z.number().positive().optional(), method: z.enum(Object.keys(SAMPLING)).default("automatic"), preview: args.preview }, EDIT,
    async ({ document, width, height, scale_percent, resolution, method, preview }) => {
      if (scale_percent) width = height = undefined;
      if (!width && !height && !scale_percent && !resolution) throw new Error("Give width, height, scale_percent or resolution");
      const command = compact({
        _obj: "imageSize",
        width: scale_percent ? pct(scale_percent) : when(width, px), height: when(height, px), resolution: when(resolution, ppi),
        constrainProportions: !(width && height), scaleStyles: true,
        interfaceIconFrameDimmed: sampling(method),
      });
      return edit(ps, "Resize image", { document, preview, commands: [command] });
    });

  tool("resize_canvas", "Change the canvas size without scaling the image.",
    { document: args.document, width: z.number().positive().optional(), height: z.number().positive().optional(), anchor_x: z.enum(["left", "center", "right"]).default("center"), anchor_y: z.enum(["top", "center", "bottom"]).default("center"), fill: colorArg.optional().describe("Colour of the new area. Only applies with a Background layer"), preview: args.preview }, EDIT,
    ({ document, width, height, anchor_x, anchor_y, fill, preview }) =>
      edit(ps, "Resize canvas", { document, preview, commands: [compact({
        _obj: "canvasSize", width: when(width, px), height: when(height, px),
        horizontal: en("horizontalLocation", anchor_x), vertical: en("verticalLocation", anchor_y === "bottom" ? "bottomEnum" : anchor_y),
        canvasExtensionColorType: en("canvasExtensionColorType", fill ? "color" : "backgroundColor"), canvasExtensionColor: when(fill, color),
      })] }));

  tool("crop", "Crop to a box (it may exceed the canvas to extend it), to the selection, or trim empty borders.",
    { document: args.document, to: z.enum(["box", "selection", "trim_transparent", "trim_top_left_color", "trim_bottom_right_color", "reveal_all"]).default("box"), box: box.optional(), angle: z.number().default(0), delete_pixels: z.boolean().default(false).describe("False keeps the hidden pixels"), preview: args.preview }, EDIT,
    ({ document, to, box: area, angle, delete_pixels, preview }) => {
      if (to === "box" && !area) throw new Error("Give box");
      const trim = (by) => ({ _obj: "trim", trimBasedOn: en("trimBasedOn", by), top: true, bottom: true, left: true, right: true });
      const command = {
        box: () => ({ _obj: "crop", to: rectangle(edges(area)), angle: deg(angle), delete: delete_pixels, cropAspectRatioModeKey: en("cropAspectRatioModeClass", "pureAspectRatio"), constrainProportions: false }),
        selection: () => ({ _obj: "crop", delete: delete_pixels }),
        trim_transparent: () => trim("transparency"),
        trim_top_left_color: () => trim("topLeftPixelColor"),
        trim_bottom_right_color: () => trim("bottomRightPixelColor"),
        reveal_all: () => ({ _obj: "revealAll" }),
      }[to]();
      return edit(ps, "Crop", { document, preview, commands: [command] });
    });

  tool("document_operation", "Rotate, flip, flatten, merge or duplicate the whole document, or change its colour mode, bit depth or profile.",
    {
      document: args.document,
      action: z.enum(["rotate", "flip_horizontal", "flip_vertical", "flatten", "merge_visible", "duplicate", "convert_mode", "convert_depth", "convert_profile", "assign_profile"]),
      angle: z.number().optional().describe("rotate, clockwise degrees"), name: z.string().optional().describe("duplicate"), merged: z.boolean().default(false),
      mode: z.enum(["rgb", "cmyk", "lab", "grayscale"]).optional(), depth: z.union([z.literal(8), z.literal(16), z.literal(32)]).optional(),
      profile: z.string().optional(), intent: z.enum(["perceptual", "relative", "saturation", "absolute"]).default("relative"), preview: args.preview,
    }, EDIT,
    ({ document, action, angle, name, merged, mode, depth, profile, intent, preview }) => {
      const need = (v, what) => { if (v === undefined) throw new Error(`${action} needs ${what}`); return v; };
      const make = {
        rotate: () => ({ _obj: "rotateEventEnum", _target: DOC, angle: deg(need(angle, "angle")) }),
        flip_horizontal: () => ({ _obj: "flip", _target: DOC, axis: en("orientation", "horizontal") }),
        flip_vertical: () => ({ _obj: "flip", _target: DOC, axis: en("orientation", "vertical") }),
        flatten: () => ({ _obj: "flattenImage" }),
        merge_visible: () => ({ _obj: "mergeVisible" }),
        duplicate: () => compact({ _obj: "duplicate", _target: DOC, name, merged: merged || undefined }),
        convert_mode: () => ({ _obj: "convertMode", to: { _class: { rgb: "RGBColorMode", cmyk: "CMYKColorMode", lab: "labColorMode", grayscale: "grayscaleMode" }[need(mode, "mode")] }, merge: false, rasterize: false }),
        convert_depth: () => ({ _obj: "convertMode", depth: need(depth, "depth"), merge: false, rasterize: false }),
        convert_profile: () => ({ _obj: "convertToProfile", _target: DOC, to: need(profile, "profile"), intent: en("intent", { perceptual: "image", relative: "colorimetric", saturation: "graphics", absolute: "absColorimetric" }[intent]), mapBlack: true, dither: true, flatten: false }),
        assign_profile: () => ({ _obj: "assignProfile", _target: DOC, profile: need(profile, "profile") }),
      };
      return edit(ps, action, { document, preview, commands: [make[action]()], history: action !== "duplicate" });
    });

  tool("guides", "Add, lay out or clear guides.",
    { document: args.document, action: z.enum(["add", "columns", "clear"]), orientation: z.enum(["horizontal", "vertical"]).optional(), positions: z.array(z.number()).optional().describe("Pixels"), columns: z.number().int().min(1).optional(), rows: z.number().int().min(1).optional(), gutter: z.number().min(0).default(0), margin: z.number().min(0).default(0) }, EDIT,
    async ({ document, action, orientation, positions, columns, rows, gutter, margin }) => {
      const add = (side, at) => ({ _obj: "make", _target: [{ _ref: "good" }], new: { _obj: "good", position: px(at), orientation: en("orientation", side) } });
      let commands;
      if (action === "clear") commands = [{ _obj: "clearAllGuides" }];
      else if (action === "add") {
        if (!orientation || !positions?.length) throw new Error("add needs orientation and positions");
        commands = positions.map((p) => add(orientation, p));
      } else {
        const doc = await documentInfo(ps, document);
        const lines = (count, size) => {
          if (!count) return [];
          const cell = (size - 2 * margin - gutter * (count - 1)) / count;
          return [...new Set(Array.from({ length: count }, (_, i) => margin + i * (cell + gutter)).flatMap((s) => [s, s + cell]).map((v) => Math.round(v * 100) / 100))];
        };
        commands = [...lines(columns, doc.width).map((v) => add("vertical", v)), ...lines(rows, doc.height).map((v) => add("horizontal", v))];
        if (!commands.length) throw new Error("Give columns or rows");
      }
      return edit(ps, "Guides", { document, commands, reportLayer: false });
    });

  tool("metadata", "Read or write the file information (title, author, description, keywords, copyright). Reading also returns the raw XMP.",
    { document: args.document, set: z.object({ title: z.string(), author: z.string(), description: z.string(), copyright: z.string(), keywords: z.array(z.string()) }).partial().optional() }, EDIT,
    async ({ document, set }) => {
      const target = document === undefined ? active("document") : { _ref: "document", _id: document };
      const read = (p) => ({ _obj: "get", _target: [{ _ref: "property", _property: p }, target] });
      if (set) {
        const [old] = await ps.batch([read("fileInfo")]);
        const { title, author, description, copyright, keywords } = set;
        await ps.batch([{ _obj: "set", _target: [{ _ref: "property", _property: "fileInfo" }, target], to: compact({ ...old.fileInfo, _obj: "fileInfo", objectName: title, byline: author, caption: description, copyrightNotice: copyright, keywords }) }]);
      }
      return text(Object.assign({}, ...(await ps.batch([read("fileInfo"), read("XMPMetadataAsUTF8")], { continueOnError: true }))));
    });

  tool("set_colors", "Set the foreground and background colours.", { foreground: colorArg.optional(), background: colorArg.optional() }, EDIT,
    async ({ foreground, background }) => {
      const set = (which, value) => (value ? [{ _obj: "set", _target: [{ _ref: "color", _property: which }], to: color(value) }] : []);
      await ps.batch([...set("foregroundColor", foreground), ...set("backgroundColor", background)]);
      return text({ foreground, background });
    });
};
