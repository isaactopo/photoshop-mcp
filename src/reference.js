import { BLEND_MODES } from "./descriptors.js";

/** On-demand notes for the model, kept out of the tool list to save context. */
export const TOPICS = {
  batchplay: `batchPlay descriptors, accepted by batch_play and batch_files (both engines):
- Command: {"_obj":"eventName", "_target":[reference...], ...parameters}
- Reference, most specific first: [{"_ref":"property","_property":"layerEffects"},{"_ref":"layer","_id":12},{"_ref":"document","_id":59}]
  Forms: _id, _index, _name, _offset (relative), {"_enum":"ordinal","_value":"targetEnum"} for the active one.
- Some commands want a list of whole references: {"null":[{"_ref":[{"_ref":"layerEffects"},{"_ref":"layer","_enum":"ordinal","_value":"targetEnum"}]}]}
- Units: {"_unit":"pixelsUnit","_value":10}. Also percentUnit, angleUnit, pointsUnit, densityUnit, distanceUnit (points).
- Enum: {"_enum":"blendMode","_value":"multiply"}. Class: {"_class":"RGBColorMode"}.
- File: {"_path":"/absolute/file.psd"}. Add "_write":true when Photoshop will write it. "open" and "placeEvent" take it in the key "null".
- RGB colour: {"_obj":"RGBColor","red":255,"grain":128,"blue":0}. "grain" really is green, and "yellowColor" is CMYK yellow.
- Read: {"_obj":"get","_target":[...]}. Always prefer one _property to a whole object.
- Four-character codes are written with a dollar sign: "$Ex12".
To find an unknown descriptor: record_actions start, do it once by hand, record_actions stop, replay with batch_play.`,
  recipes: `Features without a dedicated tool. Run with batch_play. Those marked * open a dialog, so pass show_dialogs: true.
- Fit on screen: {"_obj":"select","_target":[{"_ref":"menuItemClass","_enum":"menuItemType","_value":"fitOnScreen"}]}
- Actual pixels: same with "_value":"actualPixels"
- Select a tool: {"_obj":"select","_target":[{"_ref":"moveTool"}]}
- Liquify*: {"_obj":"$LqFy"}
- Neural Filters*: {"_obj":"neuralGalleryFilters"}
- Sky replacement*: use menu_command with find: "sky" (or the localised title)
- Select and Mask*: {"_obj":"smartBrushWorkspace","presetKind":{"_enum":"presetKindType","_value":"presetKindCustom"}}
- Isolate layers: {"_obj":"$Isol"} is not stable across versions, prefer menu_command
- Purge caches: {"_obj":"purge","null":{"_enum":"purgeItem","_value":"allEnum"}}
- Detect faces and landmarks, Content-Aware Scale, Puppet Warp, Perspective Warp: record once with record_actions.
- Grain and Clarity adjustment layers (Photoshop 27.4+): record once with record_actions.`,
  workflow: `Good practice:
1. status, then list_layers. Use layer ids: names can repeat.
2. Prefer non-destructive work: adjust as a layer, masks instead of erasing, as_smart_filter for filters.
3. Pass preview: true on the steps where the look matters, and judge the picture before going on.
4. Each tool call is one undo step and rolls back if it fails. history can step back or jump.
5. Take a history snapshot before a long series of destructive edits.
6. Coordinates are document pixels from the top-left corner, at any resolution. Text sizes are pixels too.
7. Nothing is saved until save_document. Existing files are only replaced with overwrite: true.
8. generative_* tools spend the person's generative credits: ask before using them repeatedly.
9. If a call times out or Photoshop seems stuck, use screenshot to see its windows and dialogs before trying again.`,
  blend_modes: Object.entries(BLEND_MODES).map(([name, id]) => `${name} = ${id}`).join("\n"),
};
