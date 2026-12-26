import { z } from "zod";
import { active, en, px, rectangle, selection } from "../descriptors.js";
import { CLOUD, EDIT, args, box, documentInfo, edit, text } from "./common.js";

/**
 * Firefly calls. Adobe does not document these descriptors: they were checked against Photoshop 27.10.
 * They need a signed-in account and spend generative credits.
 */
const firefly = (event, workflow, prompt, { documentId, service, version }) => ({
  _obj: event,
  _target: [{ _ref: "document", _enum: "ordinal", _value: "targetEnum" }],
  documentID: documentId,
  prompt,
  serviceID: service,
  ...(version ? { serviceVersion: version } : {}),
  workflowType: en("genWorkflow", workflow),
  serviceOptionsList: { _obj: "target", [service]: {
    _obj: service, dualCrop: true, gentech_workflow_name: workflow, gi_ADVANCED: '{"enable_mts":true}', gi_CONTENT_PRESERVE: 0, gi_CROP: false, gi_DILATE: false,
    gi_ENABLE_PROMPT_FILTER: true, gi_GUIDANCE: 6, gi_MODE: workflow === "out_painting" ? "tinp" : "ginp", gi_NUM_STEPS: -1, gi_PROMPT: prompt, gi_SEED: -1, gi_SIMILARITY: 0,
  } },
});
const model = {
  service: z.string().default("clio").describe('Generation service. "clio" is Firefly. Learn others with record_actions'),
  service_version: z.string().optional().describe("Only to force a model version"),
};
const slow = { history: false, timeout: 600_000 };

export default (tool, ps) => {
  tool("generative_fill", "Firefly generative fill of the current selection, or of a box. Leave the prompt empty to remove what is there and extend the surroundings. Makes a generative layer. Uses generative credits.",
    { document: args.document, prompt: z.string().default(""), box: box.optional(), ...model, preview: args.preview }, CLOUD,
    async ({ document, prompt, box: area, service, service_version, preview }) => {
      const doc = await documentInfo(ps, document);
      const pre = area ? [{ _obj: "set", _target: selection, to: rectangle({ left: area.x, top: area.y, right: area.x + area.width, bottom: area.y + area.height }) }] : [];
      return edit(ps, "Generative fill", { document, preview, ...slow, commands: [...pre, firefly("syntheticFill", "in_painting", prompt, { documentId: doc.id, service, version: service_version })] });
    });

  tool("generative_expand", "Extend the canvas and let Firefly paint the new area. Uses generative credits.",
    { document: args.document, left: z.number().int().min(0).default(0), top: z.number().int().min(0).default(0), right: z.number().int().min(0).default(0), bottom: z.number().int().min(0).default(0), prompt: z.string().default(""), overlap: z.number().int().min(0).max(200).default(8).describe("Pixels of the original included so the seam blends"), ...model, preview: args.preview }, CLOUD,
    async ({ document, left, top, right, bottom, prompt, overlap, service, service_version, preview }) => {
      if (!(left || top || right || bottom)) throw new Error("Give at least one side to extend");
      const doc = await documentInfo(ps, document);
      const [{ hasBackgroundLayer }] = await ps.batch([{ _obj: "get", _target: [{ _ref: "property", _property: "hasBackgroundLayer" }, { _ref: "document", _id: doc.id }] }]);
      const inner = { left: left ? left + overlap : 0, top: top ? top + overlap : 0, right: left + doc.width - (right ? overlap : 0), bottom: top + doc.height - (bottom ? overlap : 0) };
      return edit(ps, "Generative expand", { document, preview, ...slow, commands: [
        // A Background layer would fill the new area with a flat colour instead of leaving it empty.
        ...(hasBackgroundLayer ? [{ _obj: "set", _target: [{ _ref: "layer", _property: "background" }], to: { _obj: "layer", name: "Original" } }] : []),
        { _obj: "crop", to: rectangle({ left: -left, top: -top, right: doc.width + right, bottom: doc.height + bottom }), angle: { _unit: "angleUnit", _value: 0 }, delete: false, cropAspectRatioModeKey: en("cropAspectRatioModeClass", "pureAspectRatio"), constrainProportions: false },
        { _obj: "set", _target: selection, to: rectangle(inner) },
        { _obj: "inverse" },
        firefly("syntheticFill", "out_painting", prompt, { documentId: doc.id, service, version: service_version }),
      ] });
    });

  tool("generate_image", "Create an image from text on a new generative layer of the open document. Uses generative credits.",
    { document: args.document, prompt: z.string().min(1), ...model, preview: args.preview }, CLOUD,
    async ({ document, prompt, service, service_version, preview }) => {
      const doc = await documentInfo(ps, document);
      // Photoshop's own "syntheticTextToImage" event fails from scripts, so this fills the whole canvas instead.
      return edit(ps, "Generate image", { document, preview, ...slow, commands: [{ _obj: "set", _target: selection, to: en("ordinal", "allEnum") }, firefly("syntheticFill", "in_painting", prompt, { documentId: doc.id, service, version: service_version })] });
    });

  tool("generative_upscale", "Upscale with Firefly by 2x or 4x. The result opens as a new document, with the original enlarged on a layer below. Uses more generative credits than a fill (Photoshop says 5 to 10). For a free local upscale use resize_image with preserve_details_2.",
    { document: args.document, scale: z.union([z.literal(2), z.literal(4)]).default(2), preview: args.preview }, CLOUD,
    async ({ document, scale, preview }) => {
      const before = await documentInfo(ps, document);
      const out = await edit(ps, "Generative upscale", { document, preview, ...slow, reportLayer: false, commands: [{ _obj: "generativeUpscale", _target: [{ _ref: "document", _enum: "ordinal", _value: "targetEnum" }], scale, serviceID: "clio", serviceVersion: "clio_f16_async" }] });
      const after = await documentInfo(ps);
      if (after.id === before.id) throw new Error("Photoshop did not open an upscaled document");
      out.content[0] = text({ done: "Generative upscale", document: after }).content[0];
      return out;
    });

  tool("remove_background", "Hide the layer's background behind a mask using AI. Free, but the cloud quality setting may upload the image.",
    { document: args.document, layer: args.layer, preview: args.preview }, CLOUD,
    ({ document, layer, preview }) => edit(ps, "Remove background", { document, layer, preview, timeout: 600_000, commands: [{ _obj: "removeBackground" }] }));

  tool("content_aware_remove", "Remove what is selected, or a box, with local content-aware fill. Free, no cloud. Works on a pixel layer.",
    { document: args.document, layer: args.layer, box: box.optional(), expand: z.number().min(0).max(100).default(4), preview: args.preview }, EDIT,
    ({ document, layer, box: area, expand, preview }) => edit(ps, "Content-aware remove", { document, layer, preview, commands: [
      ...(area ? [{ _obj: "set", _target: selection, to: rectangle({ left: area.x, top: area.y, right: area.x + area.width, bottom: area.y + area.height }) }] : []),
      ...(expand ? [{ _obj: "expand", by: px(expand), selectionModifyEffectAtCanvasBounds: false }] : []),
      { _obj: "fill", using: en("fillContents", "contentAware"), contentAwareColorAdaptationFill: true, contentAwareRotateFill: false, contentAwareScaleFill: false, contentAwareMirrorFill: false, opacity: { _unit: "percentUnit", _value: 100 }, mode: en("blendMode", "normal") },
      { _obj: "set", _target: selection, to: en("ordinal", "none") },
    ] }));

  tool("auto_align_blend", "Align several photo layers by their content, or blend them into a panorama or a focus stack.",
    { document: args.document, layers: args.layers, action: z.enum(["align", "blend_panorama", "blend_focus_stack"]), preview: args.preview }, EDIT,
    ({ document, layers, action, preview }) => edit(ps, action, { document, layers, preview, timeout: 900_000, commands: [action === "align"
      ? { _obj: "align", _target: [active()], using: en("alignDistributeSelector", "ADSContent"), apply: en("projection", "auto"), vignette: false, radialDistort: false }
      : { _obj: "mergeAlignedLayers", apply: en("autoBlendType", action === "blend_panorama" ? "panorama" : "maxDOF"), colorCorrection: true, autoTransparencyFill: false }] }));
};
