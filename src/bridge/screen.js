import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { findPhotoshop } from "./extendscript.js";

const run = async (file, args, timeout) => (await promisify(execFile)(file, args, { timeout })).stdout;

// Asks macOS, never Photoshop, so it answers even when Photoshop is hung. Runs in osascript's JavaScript.
const INSPECT = `ObjC.import("AppKit"); ObjC.import("CoreGraphics");
function run([path]) {
  const app = $.NSWorkspace.sharedWorkspace.runningApplications.js.find((a) => !a.bundleURL.isNil() && ObjC.unwrap(a.bundleURL.path) === path);
  if (!app) return JSON.stringify({ running: false });
  const pid = app.processIdentifier, out = { running: true, pid, hidden: app.isHidden };
  ObjC.bindFunction("CGPreflightScreenCaptureAccess", ["bool", []]);
  out.permission = $.CGPreflightScreenCaptureAccess();
  try { // private calls: extra detail only
    ObjC.bindFunction("responsibility_get_pid_responsible_for_pid", ["int", ["int"]]);
    out.askerPid = $.responsibility_get_pid_responsible_for_pid($.NSProcessInfo.processInfo.processIdentifier);
    ObjC.bindFunction("GetProcessForPID", ["int", ["int", "void *"]]);
    ObjC.bindFunction("CGSMainConnectionID", ["int", []]);
    ObjC.bindFunction("CGSEventIsAppUnresponsive", ["bool", ["int", "void *"]]);
    const psn = $.NSMutableData.dataWithLength(8);
    if ($.GetProcessForPID(pid, psn.mutableBytes) === 0) out.unresponsive = $.CGSEventIsAppUnresponsive($.CGSMainConnectionID(), psn.mutableBytes);
  } catch (e) {}
  const list = (option) => ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(option, 0))).filter((w) => w.kCGWindowOwnerPID === pid)
    .map((w) => ({ id: w.kCGWindowNumber, title: w.kCGWindowName || "", width: w.kCGWindowBounds.Width, height: w.kCGWindowBounds.Height, layer: w.kCGWindowLayer, alpha: w.kCGWindowAlpha }));
  out.onScreen = list(1); // front to back
  out.all = list(0);
  return JSON.stringify(out);
}`;
const MODAL_LAYER = 8;
const area = (w) => w.width * w.height;

/** Sees Photoshop's own windows from outside, without going through either engine. macOS only. */
export class PhotoshopScreen {
  constructor({ runner = run, app = findPhotoshop } = {}) {
    Object.assign(this, { runner, app });
  }

  async capture({ maxSize = 1400, maxImages = 3 } = {}) {
    if (process.platform !== "darwin") throw new Error("screenshot only works on macOS.");
    const app = this.app();
    if (!app) throw new Error("Photoshop was not found in /Applications. Set PHOTOSHOP_APP to the .app path.");
    const seen = JSON.parse(await this.runner("/usr/bin/osascript", ["-l", "JavaScript", "-e", INSPECT, app.replace(/\/+$/, "")], 10_000));
    if (!seen.running) throw new Error("Photoshop is not running. Open it with status and launch: true.");

    const rows = (await this.runner("/bin/ps", ["-o", "pid=,%cpu=,comm=", "-p", [seen.pid, seen.askerPid].filter(Boolean).join(",")], 5_000)).split("\n").map((l) => /^\s*(\d+)\s+([\d.,]+)\s+(.*)$/.exec(l)).filter(Boolean);
    const row = (pid) => rows.find((r) => Number(r[1]) === pid);
    const cpu = Math.round(Number(row(seen.pid)?.[2].replace(",", ".") ?? 0));
    const state = seen.unresponsive ? "not responding, according to macOS" : cpu >= 80 ? "busy: it is using a whole processor core" : "not busy: idle, or waiting for someone to answer a dialog";

    const real = (w) => w.width >= 60 && w.height >= 60 && w.alpha > 0.1 && w.layer <= MODAL_LAYER;
    let shown = seen.onScreen.filter(real), note;
    if (!shown.length) {
      // Photoshop keeps many invisible helper windows, so only the biggest one is worth showing.
      shown = seen.all.filter((w) => real(w) && w.layer === 0 && w.width >= 400 && w.height >= 300).sort((x, y) => area(y) - area(x)).slice(0, 1);
      note = seen.hidden ? "Photoshop is hidden." : "Photoshop has no window on this screen: it is minimised, in another Space, or has no window open.";
      if (!shown.length) throw new Error(`${note} There is nothing to capture. Process: ${state}.`);
    }
    const biggest = Math.max(...shown.map(area));
    const windows = shown.map((w) => ({ title: w.title, width: w.width, height: w.height, looks_like_dialog: w.layer === MODAL_LAYER || (w.layer === 0 && area(w) < biggest) }));
    const info = { state, cpu_percent: cpu, ...(note ? { note } : {}), windows };

    if (!seen.permission) {
      const path = /^(.*\/([^/]+)\.app)\//.exec(row(seen.askerPid)?.[3] ?? "");
      const who = path ? `"${path[2]}" (${path[1]})` : "the app that runs this server (Claude, or your terminal)";
      throw new Error(`macOS does not let this server capture windows. Allow ${who} in System Settings > Privacy & Security > Screen Recording (Ajustes del Sistema > Privacidad y seguridad > Grabación de pantalla), then restart that app. Without the image, this is what can be seen: ${JSON.stringify(info)}`);
    }

    const dir = await mkdtemp(join(tmpdir(), "psmcp-screen-"));
    try {
      const images = [];
      for (const [i, w] of shown.slice(0, maxImages).entries()) {
        const png = join(dir, `${i}.png`), jpg = join(dir, `${i}.jpg`);
        try {
          await this.runner("/usr/sbin/screencapture", ["-x", "-o", "-l", String(w.id), png], 10_000);
          await this.runner("/usr/bin/sips", ["-Z", String(Math.min(maxSize, 2 * Math.max(w.width, w.height))), "-s", "format", "jpeg", png, "--out", jpg], 10_000);
          images.push((await readFile(jpg)).toString("base64"));
          windows[i].image = images.length;
        } catch {
          windows[i].image = "could not be captured; it may have just closed";
        }
      }
      if (!images.length) throw new Error(`macOS could not capture Photoshop's windows. ${JSON.stringify(info)}`);
      return { info, images };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
