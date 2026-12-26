import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { BLEND_MODES, active, en, property, selectLayers } from "../descriptors.js";

export const layerId = z.union([z.number().int(), z.string()]);
export const args = {
  document: z.number().int().optional().describe("Document id. Defaults to the active document"),
  layer: layerId.optional().describe("Layer id (preferred) or exact name. Defaults to the active layer"),
  layers: z.array(layerId).min(1).optional().describe("Layer ids or names. Defaults to the selected layers"),
  preview: z.boolean().optional().describe("Also return an image of the result"),
};
/** One compact string: colours appear dozens of times in the schemas, which the client loads whole. */
export const colorArg = z.string().regex(/^(#?([0-9a-f]{3}|[0-9a-f]{6})|cmyk\((\s*\d+(\.\d+)?\s*,){3}\s*\d+(\.\d+)?\s*\))$/i, "Use #rrggbb or cmyk(c,m,y,k)");
export const box = z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() }).describe("Pixels from the top-left corner");
export const percent = z.number().min(0).max(100);
export const blendArg = z.enum(Object.keys(BLEND_MODES));
export const gradientArg = z.object({
  stops: z.array(z.object({ color: colorArg, position: percent })).min(2),
  opacity_stops: z.array(z.object({ opacity: percent, position: percent })).min(2).optional(),
});
export const GRADIENT_TYPES = ["linear", "radial", "angle", "reflected", "diamond"];
export const path = z.string().refine(isAbsolute, "Use an absolute path");

export const text = (value) => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] });

export function checkRead(file) {
  if (!existsSync(file)) throw new Error(`File not found: ${file}`);
  return { _path: file };
}
export function checkWrite(file, overwrite) {
  if (existsSync(file) && !overwrite) throw new Error(`${file} already exists. Pass overwrite: true to replace it.`);
  return { _path: file, _write: true };
}

export const selectDocument = (id) => (id === undefined ? [] : [{ _obj: "select", _target: [{ _ref: "document", _id: id }] }]);
const readActive = ["layerID", "name"].map((key) => ({ _obj: "get", _target: property(key, active()) }));

export async function previewContent(ps, options = {}) {
  const { base64, mimeType, ...size } = await ps.call("preview", { maxSize: 1024, ...options });
  return [
    { type: "text", text: JSON.stringify(size) },
    { type: "image", data: base64, mimeType },
  ];
}

/**
 * Runs an edit as one undo step and reports the layer it left active.
 * `document` and `layers` are made active first, since many commands only act on the active target.
 */
export async function edit(ps, title, { document, layer, layers, preview, commands, history = true, reportLayer = true, extra, ...options }) {
  const target = layers ?? layer;
  // Switching document has to happen before the undo step opens on it.
  if (document !== undefined) await ps.batch(selectDocument(document), options);
  await ps.batch([...selectLayers(target), ...commands], { ...options, history: history ? `MCP: ${title}` : undefined });
  const result = { done: title, ...extra };
  if (reportLayer) {
    // Documents without a selected layer make this read fail, which is not an edit failure.
    const [id, name] = await ps.batch(readActive, { continueOnError: true });
    if (id?.layerID !== undefined) result.activeLayer = { id: id.layerID, name: name?.name };
  }
  const out = text(result);
  if (preview) out.content.push(...(await previewContent(ps)));
  return out;
}

export const documentInfo = async (ps, id) => {
  const docs = await ps.call("docs");
  const doc = docs.find((d) => (id === undefined ? d.active : d.id === id));
  if (!doc) throw new Error(id === undefined ? "No document is open" : `No open document has id ${id}`);
  return doc;
};

/** The box around the current selection, or null. */
export const selectionBox = async (ps, id) => {
  const [{ selection: s }] = await ps.batch([{ _obj: "get", _target: property("selection", id === undefined ? active("document") : { _ref: "document", _id: id }) }], { continueOnError: true });
  const v = (k) => s[k]._value ?? s[k];
  return s && s.right !== undefined ? { x: v("left"), y: v("top"), width: v("right") - v("left"), height: v("bottom") - v("top") } : null;
};

export const SAMPLING = {
  automatic: "bicubicAutomatic", preserve_details: "preserveDetailsUpscale", preserve_details_2: "deepUpscale",
  bicubic_smoother: "bicubicSmoother", bicubic_sharper: "bicubicSharper", bicubic: "bicubic", nearest: "nearestNeighbor", bilinear: "bilinear",
};
export const sampling = (name = "automatic") => en("interpolationType", SAMPLING[name]);
/** Annotation shorthands. */
export const READ = { readOnlyHint: true, openWorldHint: false };
export const EDIT = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
export const DESTROY = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
export const CLOUD = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };
