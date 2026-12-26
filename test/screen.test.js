import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Photoshop } from "../src/bridge/engine.js";
import { ExtendScriptEngine } from "../src/bridge/extendscript.js";
import { PhotoshopScreen } from "../src/bridge/screen.js";
import { createServer } from "../src/server.js";

const skip = process.platform !== "darwin" && "macOS only";
const main = { id: 10, title: "Photoshop", width: 1800, height: 1130, layer: 0, alpha: 1 }, dialog = { id: 11, title: "Alert", width: 420, height: 124, layer: 8, alpha: 1 };
const tiny = { id: 12, title: "", width: 1, height: 29, layer: 0, alpha: 1 }, fading = { ...dialog, id: 13, alpha: 0.02 };
const running = { running: true, pid: 5, askerPid: 6, hidden: false, permission: true, unresponsive: false, onScreen: [dialog, main, tiny, fading], all: [main, tiny] };

/** A Mac with the given windows. Capturing writes the window id as the picture. */
function mac(seen, { cpu = "0.5", broken = [] } = {}) {
  const captured = [];
  const screen = new PhotoshopScreen({ app: () => "/Applications/PS.app", runner: async (file, args) => {
    if (file.endsWith("osascript")) return JSON.stringify(seen);
    if (file.endsWith("/ps")) return `    5   ${cpu} /Applications/PS.app/Contents/MacOS/PS\n    6   1.0 /Applications/Claude.app/Contents/MacOS/Claude\n`;
    if (file.endsWith("screencapture")) { const id = args[args.indexOf("-l") + 1]; if (broken.includes(id)) throw new Error("no image"); captured.push(id); writeFileSync(args.at(-1), id); }
    if (file.endsWith("sips")) writeFileSync(args.at(-1), "jpeg");
    return "";
  } });
  return { screen, captured };
}

test("screenshot shows only real windows, front first, and marks the dialog", { skip }, async () => {
  const { screen, captured } = mac(running);
  const { info, images } = await screen.capture();
  assert.deepEqual(captured, ["11", "10"]);
  assert.equal(images.length, 2);
  assert.deepEqual(info.windows.map((w) => [w.title, w.looks_like_dialog, w.image]), [["Alert", true, 1], ["Photoshop", false, 2]]);
  assert.match(info.state, /not busy/);
  assert.match((await mac(running, { cpu: "99,5" }).screen.capture()).info.state, /^busy/);
  assert.match((await mac({ ...running, unresponsive: true }).screen.capture()).info.state, /not responding/);
});

test("screenshot never passes a failed capture as good", { skip }, async () => {
  const { info, images } = await mac(running, { broken: ["11"] }).screen.capture();
  assert.equal(images.length, 1);
  assert.match(info.windows[0].image, /could not/);
  await assert.rejects(mac(running, { broken: ["10", "11"] }).screen.capture(), /could not capture/);
});

test("screenshot explains a missing permission, a closed Photoshop and a hidden one", { skip }, async () => {
  const denied = mac({ ...running, permission: false });
  await assert.rejects(denied.screen.capture(), /"Claude" \(\/Applications\/Claude\.app\).*Grabación de pantalla.*"looks_like_dialog":true/);
  assert.deepEqual(denied.captured, []);
  await assert.rejects(mac({ running: false }).screen.capture(), /not running/);
  await assert.rejects(mac({ ...running, onScreen: [], all: [tiny] }).screen.capture(), /minimised.*nothing to capture/);
  assert.match((await mac({ ...running, hidden: true, onScreen: [] }).screen.capture()).info.note, /hidden/);
});

test("a hung ExtendScript call does not block screenshot", { skip }, async () => {
  let release;
  const es = new ExtendScriptEngine({ runner: () => new Promise((_, reject) => { release = reject; }) });
  const ps = new Photoshop({ prefer: "extendscript", es, screen: mac(running).screen });
  const client = new Client({ name: "test", version: "1" }), [x, y] = InMemoryTransport.createLinkedPair();
  await Promise.all([createServer(ps).connect(x), client.connect(y)]);
  const stuck = client.callTool({ name: "list_documents", arguments: {} });
  while (!release) await new Promise((r) => setTimeout(r, 5));
  const r = await client.callTool({ name: "screenshot", arguments: {} });
  assert.equal(r.content.filter((c) => c.type === "image").length, 2);
  release(new Error("late"));
  assert.equal((await stuck).isError, true);
});
