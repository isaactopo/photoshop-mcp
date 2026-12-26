import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { WebSocket } from "ws";
import { ExtendScriptEngine, jsLiteral, spillRawData } from "../src/bridge/extendscript.js";
import { Photoshop } from "../src/bridge/engine.js";
import { UxpEngine, loadToken } from "../src/bridge/uxp.js";
import { createHost } from "./helpers.js";

const wait = async (ok) => { for (let i = 0; i < 100; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 30)); } throw new Error("timed out"); };

test("ExtendScript round-trips every descriptor type", async () => {
  let seen;
  const host = createHost({ execute: (event, d) => { seen = d; return d; } });
  const es = new ExtendScriptEngine({ runner: host.runner });
  const command = {
    _obj: "make", _target: [{ _ref: "layer", _id: 3 }, { _ref: "document", _index: 1 }], text: 'áé "x" \\ \u2028 日本', on: true, whole: 4, part: 0.5,
    size: { _unit: "pixelsUnit", _value: 10 }, mode: { _enum: "blendMode", _value: "multiply" }, kind: { _class: "RGBColorMode" }, list: [1, 2.5, { _obj: "color", red: 1 }],
    using: { _obj: "layer", name: "n" }, to: { _ref: "layer", _enum: "ordinal", _value: "front" }, file: { _path: "/tmp/ñ.psd", _write: true }, $Ex12: 1.5, refs: [{ _ref: [{ _ref: "layerEffects", _index: 1 }, { _ref: "layer", _id: 3 }] }],
  };
  const { results, failed } = await es.call("batch", { commands: [command] });
  assert.equal(failed, null);
  const { _target, file, to, refs, ...rest } = command;
  assert.deepEqual(results[0].null, _target);
  assert.equal(results[0].file._path, "/tmp/ñ.psd");
  assert.deepEqual(results[0].to, [to]);
  assert.deepEqual(results[0].refs, refs.map((r) => r._ref)); // a list of references, not one reference
  for (const [k, v] of Object.entries(rest)) if (k !== "_obj") assert.deepEqual(results[0][k], v, k);
  assert.equal(seen._obj, "make");
});

test("ExtendScript stops at the first failure and restores preferences", async () => {
  const host = createHost({ execute: (event) => { if (event === "bad") throw new Error("not available"); return {}; } });
  const es = new ExtendScriptEngine({ runner: host.runner });
  const r = await es.call("batch", { commands: [{ _obj: "ok" }, { _obj: "bad" }, { _obj: "never" }] });
  assert.equal(r.results.length, 2);
  assert.deepEqual(r.failed, { index: 1, message: "not available" });
  assert.equal(host.context.app.preferences.rulerUnits, "cm");
  assert.equal(host.context.app.displayDialogs, "ALL");
  await assert.rejects(es.call("nope"), /Photoshop/);
});

test("ExtendScript eval returns plain data", async () => {
  const es = new ExtendScriptEngine({ runner: createHost().runner });
  assert.deepEqual(await es.call("eval", { code: "return {a: args.n + 1, s: '\u00f1'};", args: { n: 1 } }), { a: 2, s: "ñ" });
});

test("script literals are pure ASCII", () => assert.match(jsLiteral({ a: "ñ\u2028" }), /^[\x20-\x7e]+$/));

test("the token is private and stable", () => {
  const dir = mkdtempSync(join(tmpdir(), "tok-"));
  const token = loadToken(dir);
  assert.equal(loadToken(dir), token);
  assert.equal(statSync(join(dir, "token")).mode & 0o777, 0o600);
  assert.equal(readFileSync(join(dir, "token"), "utf8"), token);
});

const plugin = (port, token, answer) => {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  socket.on("open", () => socket.send(JSON.stringify({ type: "hello", role: "plugin", token, info: { version: "27.0" } })));
  socket.on("message", (d) => { const m = JSON.parse(d); const v = answer(m); if (v !== undefined) socket.send(JSON.stringify({ type: "reply", id: m.id, ...v })); });
  socket.on("error", () => {});
  return socket;
};

test("bridge: auth, relaying through a second server, failover and errors", async () => {
  const port = 40000 + Math.floor(Math.random() * 9000), token = "secret";
  const a = new UxpEngine({ port, token }), b = new UxpEngine({ port, token });
  await a.start(); await b.start();
  assert.deepEqual([a.role, b.role], ["host", "relay"]);

  const intruder = plugin(port, "wrong", () => undefined);
  const code = await new Promise((r) => intruder.on("close", r));
  assert.equal(code, 4001);
  assert.equal(a.available(), false);

  const answer = (m) => (m.op === "fail" ? { ok: false, error: "boom" } : m.op === "hang" ? undefined : { ok: true, value: { op: m.op, ...m.args } });
  let p = plugin(port, token, answer);
  await wait(() => a.available() && b.available());
  assert.deepEqual(await a.call("x", { n: 1 }), { op: "x", n: 1 });
  assert.deepEqual(await b.call("y", { n: 2 }), { op: "y", n: 2 });
  await assert.rejects(b.call("fail"), /boom/);
  await assert.rejects(a.call("hang", {}, { timeout: 50 }), /did not answer/);

  const pending = a.call("hang");
  p.close();
  await assert.rejects(pending, /disconnected/);
  await wait(() => !b.available());

  await a.close();
  await wait(() => b.role === "host");
  p = plugin(port, token, answer);
  await wait(() => b.available());
  assert.equal((await b.call("z")).op, "z");
  await b.close();
});

test("engine choice falls back to ExtendScript and explains plugin-only features", async () => {
  const uxp = { available: () => false }, es = { available: () => true, call: async (op) => op };
  const ps = new Photoshop({ uxp, es, prefer: "auto" });
  assert.equal(await ps.call("docs"), "docs");
  assert.throws(() => ps.pick("record"), /plugin/);
  uxp.available = () => true;
  assert.equal(ps.pick("docs"), uxp);
  assert.equal(ps.pick("docs", "extendscript"), es);
});

test("binary values reach ExtendScript as files with the exact bytes", () => {
  const dir = mkdtempSync(join(tmpdir(), "ps-raw-"));
  const { a: [value] } = spillRawData({ a: [{ _rawData: "base64", _data: Buffer.from([0, 10, 13, 255]).toString("base64") }] }, dir);
  assert.equal(value._rawData, "file");
  assert.deepEqual([...readFileSync(value._data)], [0, 10, 13, 255]);
});
