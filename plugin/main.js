/* UXP side of the Photoshop MCP: dials the local server and runs the operations it asks for. */
const photoshop = require("photoshop");
const uxp = require("uxp");
const { app, action, core, constants } = photoshop;
const lfs = uxp.storage.localFileSystem;

const PORT = 47821;
const HOSTS = ["localhost", "127.0.0.1"];
let attempt = 0;
let manualToken = null;

// ---------- files ----------

/** UXP accepts file URLs, and builds differ on whether they must be percent-encoded. */
async function entryFor(path) {
  try {
    return await lfs.getEntryWithUrl("file:" + encodeURI(path).replace(/#/g, "%23").replace(/\?/g, "%3F"));
  } catch (error) {
    return lfs.getEntryWithUrl("file:" + path);
  }
}

/** Existing files are reused untouched, so a failed save never leaves an emptied file behind. */
async function entryForWriting(path) {
  try {
    return await entryFor(path);
  } catch (error) {
    const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    const folder = await entryFor(path.slice(0, cut) || "/");
    return folder.createFile(path.slice(cut + 1), { overwrite: false });
  }
}

/** Swaps plain {_path} values for the session tokens batchPlay requires. */
async function resolvePaths(value) {
  if (Array.isArray(value)) return Promise.all(value.map(resolvePaths));
  if (!value || typeof value !== "object") return value;
  if (typeof value._path === "string") {
    const entry = await (value._write ? entryForWriting(value._path) : entryFor(value._path));
    return { _path: lfs.createSessionToken(entry), _kind: "local" };
  }
  const out = {};
  for (const key of Object.keys(value)) out[key] = await resolvePaths(value[key]);
  return out;
}

// ---------- operations ----------

const modal = (name, fn, options = {}) => core.executeAsModal(fn, { commandName: name, timeOut: 15, ...options });

const docById = (id) => {
  const doc = id ? app.documents.find((d) => d.id === id) : app.activeDocument;
  if (!doc) throw new Error(id ? `No open document has id ${id}` : "No document is open");
  return doc;
};
const findLayer = (parent, id) => {
  for (const layer of parent.layers) {
    if (layer.id === id) return layer;
    const hit = layer.layers && findLayer(layer, id);
    if (hit) return hit;
  }
  return null;
};
const docInfo = (d) => ({
  id: d.id, name: d.name, path: d.path && /[\\/]/.test(d.path) ? d.path : null, saved: d.saved,
  width: d.width, height: d.height, resolution: d.resolution,
  mode: String(d.mode), bitsPerChannel: String(d.bitsPerChannel), profile: d.colorProfileName || null,
  active: d.id === app.activeDocument.id,
});

let recording = null;
const onEvent = (event, descriptor) => {
  if (recording) recording.push({ _obj: event, ...descriptor });
};

const ops = {
  status: () => ({
    app: "Adobe Photoshop", version: uxp.host.version, documents: app.documents.length, locale: uxp.host.uiLocale,
    uxp: uxp.versions.uxp, plugin: uxp.versions.plugin,
  }),

  docs: () => app.documents.map(docInfo),

  async batch({ commands, history, interactive, continueOnError }) {
    const results = [];
    let failed = null;
    let rolledBack = false;
    await modal(history || "MCP", async (context) => {
      const documentID = history && app.activeDocument ? app.activeDocument.id : null;
      const suspension = documentID ? await context.hostControl.suspendHistory({ documentID, name: history }) : null;
      try {
        for (let index = 0; index < commands.length; index++) {
          let result;
          try {
            const command = await resolvePaths(commands[index]);
            command._options = { dialogOptions: interactive ? "display" : "dontDisplay", ...command._options };
            [result] = await action.batchPlay([command], {});
          } catch (error) {
            result = { _obj: "error", message: error.message || String(error), result: error.number || -1 };
          }
          results.push(result || {});
          if (result && result._obj === "error" && !continueOnError) {
            failed = { index, message: result.message || `error ${result.result}` };
            break;
          }
        }
      } finally {
        if (suspension) {
          await context.hostControl.resumeHistory(suspension, !failed);
          rolledBack = Boolean(failed);
        }
      }
    }, { interactive: Boolean(interactive) });
    return { results, failed, rolledBack };
  },

  async tree({ documentId, keys }) {
    const doc = docById(documentId);
    if (!doc.layers.length) return { document: docInfo(doc), items: [] };
    const [reply] = await action.batchPlay([{
      _obj: "multiGet",
      _target: { _ref: [{ _ref: "document", _id: doc.id }] },
      extendedReference: [keys, { _obj: "layer", index: doc.backgroundLayer ? 0 : 1, count: -1 }],
      options: { failOnMissingProperty: false, failOnMissingElement: false },
    }], {});
    if (!reply || reply._obj === "error") throw new Error((reply && reply.message) || "Could not read the layers");
    return { document: docInfo(doc), items: reply.list };
  },

  async preview({ documentId, layerId, bounds, maxSize }) {
    const doc = docById(documentId);
    return modal("MCP preview", async () => {
      const layer = layerId ? findLayer(doc, layerId) : null;
      if (layerId && !layer) throw new Error(`No layer has id ${layerId}`);
      const box = bounds || (layer && layer.bounds) || { left: 0, top: 0, right: doc.width, bottom: doc.height };
      const area = { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
      const w = area.right - area.left, h = area.bottom - area.top;
      if (w <= 0 || h <= 0) throw new Error("That area is empty");
      const k = Math.min(1, maxSize / Math.max(w, h));
      const { imageData } = await photoshop.imaging.getPixels({
        documentID: doc.id, ...(layerId ? { layerID: layerId } : {}), sourceBounds: area,
        targetSize: w >= h ? { width: Math.max(1, Math.round(w * k)) } : { height: Math.max(1, Math.round(h * k)) },
        componentSize: 8, colorSpace: "RGB", applyAlpha: true,
      });
      try {
        const base64 = await photoshop.imaging.encodeImageData({ imageData, base64: true });
        return { base64, mimeType: "image/jpeg", width: imageData.width, height: imageData.height, sourceWidth: w, sourceHeight: h };
      } finally {
        imageData.dispose();
      }
    });
  },

  /** Exact colour statistics: average, range and a coarse grid of samples. */
  async pixels({ documentId, layerId, bounds, grid }) {
    const doc = docById(documentId);
    return modal("MCP pixels", async () => {
      const area = bounds || { left: 0, top: 0, right: doc.width, bottom: doc.height };
      const { imageData } = await photoshop.imaging.getPixels({
        documentID: doc.id, ...(layerId ? { layerID: layerId } : {}), sourceBounds: area,
        targetSize: { width: Math.max(1, Math.min(grid, area.right - area.left)), height: Math.max(1, Math.min(grid, area.bottom - area.top)) },
        componentSize: 8, colorSpace: "RGB",
      });
      try {
        const data = await imageData.getData({ chunky: true });
        const n = imageData.components, colors = [];
        for (let i = 0; i < data.length; i += n) colors.push(Array.from(data.slice(i, i + n)));
        return { width: imageData.width, height: imageData.height, components: n, colors };
      } finally {
        imageData.dispose();
      }
    });
  },

  async moveLayer({ documentId, layerId, relativeTo, placement }) {
    const doc = docById(documentId);
    const layer = findLayer(doc, layerId), target = findLayer(doc, relativeTo);
    if (!layer || !target) throw new Error("Layer not found: " + (layer ? relativeTo : layerId));
    await modal("Reorder layer", () => layer.move(target, constants.ElementPlacement[placement]));
    return { moved: true };
  },

  history({ documentId }) {
    const doc = docById(documentId), current = doc.activeHistoryState;
    return doc.historyStates.map((s, index) => ({ index, name: s.name, snapshot: s.snapshot, current: s.id === current.id }));
  },

  fonts: () => app.fonts.map((f) => ({ postScriptName: f.postScriptName, family: f.family, style: f.style })),

  actions: () => app.actionTree.map((set) => ({ set: set.name, actions: set.actions.map((a) => a.name) })),

  async menu({ list, commandId }) {
    if (commandId) return { performed: await core.performMenuCommand({ commandID: commandId }) };
    const found = [];
    const walk = (items, path) => {
      for (const item of items || []) {
        const title = [...path, item.title].filter(Boolean);
        if (item.submenu) walk(item.submenu, title);
        else if (item.command && title.join(" > ").toLowerCase().includes((list || "").toLowerCase()))
          found.push({ commandId: item.command, title: title.join(" > "), enabled: item.enabled });
      }
    };
    const [bar] = await action.batchPlay([{
      _obj: "get", _target: [{ _property: "menuBarInfo" }, { _ref: "application", _enum: "ordinal", _value: "targetEnum" }],
    }], {});
    walk(bar.menuBarInfo && bar.menuBarInfo.submenu, []);
    return { commands: found };
  },

  /** Captures what the person does by hand, as descriptors that `batch` can replay. */
  async record({ mode }) {
    if (mode === "start") {
      if (!recording) await action.addNotificationListener(["all"], onEvent);
      recording = [];
      return { recording: true };
    }
    const events = recording || [];
    if (mode === "stop" && recording) {
      await action.removeNotificationListener(["all"], onEvent);
      recording = null;
    }
    return { recording: Boolean(recording), events };
  },

  async eval({ code, args, modal: needsModal = true, history }) {
    const AsyncFunction = (async () => {}).constructor;
    const body = new AsyncFunction("photoshop", "app", "core", "action", "constants", "uxp", "args", "context", code);
    const run = (context) => body(photoshop, app, core, action, constants, uxp, args || {}, context);
    const value = needsModal ? await modal(history || "MCP script", run) : await run(null);
    return value === undefined ? null : value;
  },
};

// ---------- connection ----------

function show(connected, text) {
  const dot = document.getElementById("dot");
  if (!dot) return;
  dot.className = connected ? "on" : "";
  document.getElementById("state").textContent = text;
}
const showLast = (text) => {
  const el = document.getElementById("last");
  if (el) el.textContent = text;
};

async function readToken() {
  if (manualToken) return manualToken;
  const entry = await entryFor(require("os").homedir() + "/.photoshop-mcp/token");
  return (await entry.read()).trim();
}

async function connect() {
  let token;
  try {
    token = await readToken();
  } catch (error) {
    show(false, "Falta la clave: abre Claude con el MCP activado o pégala aquí.");
    const form = document.getElementById("manual");
    if (form) form.hidden = false;
    return retry();
  }
  const socket = new WebSocket(`ws://${HOSTS[attempt % HOSTS.length]}:${PORT}`);
  let done = false;
  const lost = () => {
    if (done) return;
    done = true;
    show(false, "Esperando al servidor MCP…");
    retry();
  };
  socket.onopen = () => {
    socket.send(JSON.stringify({ type: "hello", role: "plugin", token, info: { version: uxp.host.version, plugin: uxp.versions.plugin } }));
    attempt = 0;
    show(true, `Conectado · Photoshop ${uxp.host.version}`);
  };
  socket.onclose = lost;
  socket.onerror = lost;
  socket.onmessage = async ({ data }) => {
    const { type, id, op, args } = JSON.parse(data);
    if (type !== "call") return;
    let reply;
    try {
      if (!ops[op]) throw new Error(`This plugin version does not know "${op}"`);
      reply = { type: "reply", id, ok: true, value: await ops[op](args || {}) };
      showLast(`Última operación: ${op}`);
    } catch (error) {
      reply = { type: "reply", id, ok: false, error: (error && error.message) || String(error) };
      showLast(`Error en ${op}: ${reply.error}`);
    }
    socket.send(JSON.stringify(reply));
  };
}

function retry() {
  attempt++;
  setTimeout(connect, Math.min(1000 + attempt * 500, 5000));
}

document.addEventListener("DOMContentLoaded", () => {
  const save = document.getElementById("save");
  if (save) save.addEventListener("click", () => {
    manualToken = document.getElementById("token").value.trim() || null;
    document.getElementById("manual").hidden = true;
  });
});
connect();
