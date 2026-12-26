/** Turns Photoshop's flat layer list into a readable tree, top layer first. */
export const TREE_KEYS = ["name", "layerID", "itemIndex", "visible", "opacity", "fillOpacity", "mode", "layerKind", "layerSection", "group", "background", "hasUserMask", "hasVectorMask", "layerLocking", "bounds", "parentLayerID", "artboardEnabled"];

const KINDS = { 0: "any", 1: "pixel", 2: "adjustment", 3: "text", 4: "shape", 5: "smart_object", 6: "video", 7: "group", 8: "3d", 9: "gradient_fill", 10: "pattern_fill", 11: "solid_fill", 12: "background", 13: "hidden_group_end" };
const plain = (v) => (v && typeof v === "object" && "_value" in v ? v._value : v);
const tenth = (v) => (v === undefined ? undefined : Math.round((v / 255) * 1000) / 10);

export function describe(raw) {
  const section = plain(raw.layerSection);
  const isGroup = section === "layerSectionStart";
  const layer = { id: raw.layerID, name: raw.name, kind: raw.artboardEnabled ? "artboard" : isGroup ? "group" : raw.background ? "background" : (KINDS[raw.layerKind] ?? "pixel") };
  if (raw.visible === false) layer.visible = false;
  if (raw.opacity !== undefined && raw.opacity !== 255) layer.opacity = tenth(raw.opacity);
  if (raw.fillOpacity !== undefined && raw.fillOpacity !== 255) layer.fill = tenth(raw.fillOpacity);
  const mode = plain(raw.mode);
  if (mode && mode !== "normal" && !(isGroup && mode === "passThrough")) layer.blend = mode;
  if (raw.group) layer.clipped = true;
  if (raw.hasUserMask) layer.mask = true;
  if (raw.hasVectorMask) layer.vectorMask = true;
  if (raw.layerLocking?.protectAll) layer.locked = true;
  const b = raw.bounds && Object.fromEntries(["left", "top", "right", "bottom"].map((k) => [k, plain(raw.bounds[k])]));
  if (b && b.right > b.left) layer.box = { x: b.left, y: b.top, width: b.right - b.left, height: b.bottom - b.top };
  return layer;
}

export function buildTree(items) {
  const root = [];
  const stack = [root];
  // Photoshop numbers layers from the bottom, and closes each group with a hidden marker below it.
  for (const raw of [...items].sort((a, b) => b.itemIndex - a.itemIndex)) {
    const section = plain(raw.layerSection);
    if (section === "layerSectionEnd") { if (stack.length > 1) stack.pop(); continue; }
    const layer = describe(raw);
    stack.at(-1).push(layer);
    if (section === "layerSectionStart") stack.push((layer.layers = []));
  }
  return root;
}

export function* walk(layers) {
  for (const layer of layers) {
    yield layer;
    if (layer.layers) yield* walk(layer.layers);
  }
}

export async function readTree(ps, documentId) {
  const { document, items } = await ps.call("tree", { documentId, keys: TREE_KEYS });
  return { document, layers: buildTree(items) };
}

export async function findLayer(ps, documentId, wanted) {
  const { document, layers } = await readTree(ps, documentId);
  const all = [...walk(layers)];
  const found = typeof wanted === "number" ? all.find((l) => l.id === wanted) : all.find((l) => l.name === wanted);
  if (!found) throw new Error(`Layer not found: ${wanted}`);
  return { document, layer: found };
}
