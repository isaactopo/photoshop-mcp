import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { WebSocket, WebSocketServer } from "ws";

export const DEFAULT_PORT = 47821;

/** Shared secret that keeps web pages and other users off the local socket. */
export function loadToken(dir = join(homedir(), ".photoshop-mcp")) {
  const file = join(dir, "token");
  try {
    const token = readFileSync(file, "utf8").trim();
    if (token) return token;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const token = randomBytes(24).toString("hex");
  try {
    writeFileSync(file, token, { mode: 0o600, flag: "wx" });
    return token;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    return readFileSync(file, "utf8").trim(); // another server process created it first
  }
}

const same = (a, b) => {
  const x = Buffer.from(String(a ?? "")), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * Talks to the UXP plugin. Every MCP client starts its own server process but the plugin
 * dials one port, so the first process hosts the socket and later ones relay through it.
 * When the host exits, a relay takes the port over and the plugin reconnects to it.
 */
export class UxpEngine {
  name = "uxp";
  #pending = new Map();
  #plugin = null;
  #pluginInfo = null;
  #server = null;
  #upstream = null;
  #closed = false;
  #retry = null;

  constructor({ port = Number(process.env.PHOTOSHOP_MCP_PORT) || DEFAULT_PORT, token = loadToken(), log = () => {} } = {}) {
    Object.assign(this, { port, token, log });
  }

  get role() {
    return this.#server ? "host" : this.#upstream ? "relay" : "offline";
  }
  get info() {
    return this.#pluginInfo;
  }
  available() {
    return Boolean(this.#pluginInfo);
  }

  /** Resolves once this process is hosting or relaying. */
  start() {
    if (this.#closed) return Promise.resolve();
    return new Promise((resolve) => {
      const server = new WebSocketServer({ host: "127.0.0.1", port: this.port, maxPayload: 256 * 1024 * 1024 });
      server.once("listening", () => {
        this.#server = server;
        server.on("connection", (socket) => this.#accept(socket));
        resolve();
      });
      server.once("error", (error) => {
        if (error.code === "EADDRINUSE") return this.#join().then(resolve);
        this.log(`UXP bridge unavailable: ${error.message}`);
        resolve();
      });
      server.on("error", () => {});
    });
  }

  #accept(socket) {
    let role = null;
    const deadline = setTimeout(() => socket.terminate(), 5_000);
    socket.on("error", () => {});
    socket.on("message", (data) => {
      let msg;
      try { msg = JSON.parse(data); } catch { return socket.close(1003); }
      if (!role) {
        clearTimeout(deadline);
        if (msg.type !== "hello" || !same(msg.token, this.token)) return socket.close(4001, "bad token");
        role = msg.role === "plugin" ? "plugin" : "relay";
        socket.role = role;
        if (role === "plugin") {
          this.#plugin?.close(4002, "replaced");
          this.#plugin = socket;
          this.#setInfo(msg.info ?? {});
        } else socket.send(JSON.stringify({ type: "plugin", info: this.#pluginInfo }));
        return;
      }
      if (role === "plugin" && msg.type === "reply") this.#settle(msg);
      if (role === "relay" && msg.type === "call") {
        this.call(msg.op, msg.args, { timeout: msg.timeout }).then(
          (value) => socket.send(JSON.stringify({ type: "reply", id: msg.id, ok: true, value })),
          (error) => socket.send(JSON.stringify({ type: "reply", id: msg.id, ok: false, error: error.message })),
        );
      }
    });
    socket.on("close", () => {
      clearTimeout(deadline);
      if (socket !== this.#plugin) return;
      this.#plugin = null;
      this.#setInfo(null);
      this.#failAll("The Photoshop plugin disconnected before answering");
    });
  }

  #setInfo(info) {
    this.#pluginInfo = info;
    for (const client of this.#server?.clients ?? []) {
      if (client.role === "relay") client.send(JSON.stringify({ type: "plugin", info }));
    }
  }

  #join() {
    return new Promise((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${this.port}`, { maxPayload: 256 * 1024 * 1024 });
      socket.on("open", () => {
        this.#upstream = socket;
        socket.send(JSON.stringify({ type: "hello", role: "relay", token: this.token }));
      });
      socket.on("message", (data) => {
        const msg = JSON.parse(data);
        if (msg.type === "plugin") { this.#pluginInfo = msg.info; resolve(); }
        if (msg.type === "reply") this.#settle(msg);
      });
      socket.on("error", (error) => this.log(`UXP relay: ${error.message}`));
      socket.on("close", () => {
        this.#upstream = null;
        this.#pluginInfo = null;
        this.#failAll("The process hosting the Photoshop connection closed");
        resolve();
        if (!this.#closed) this.#retry = setTimeout(() => this.start(), 300 + Math.random() * 700);
      });
    });
  }

  #settle({ id, ok, value, error }) {
    const job = this.#pending.get(id);
    if (!job) return;
    this.#pending.delete(id);
    clearTimeout(job.timer);
    ok ? job.resolve(value) : job.reject(new Error(error));
  }
  #failAll(reason) {
    for (const id of [...this.#pending.keys()]) this.#settle({ id, ok: false, error: reason });
  }

  call(op, args = {}, { timeout = 120_000 } = {}) {
    const socket = this.#plugin ?? this.#upstream;
    if (!socket || !this.#pluginInfo) return Promise.reject(new Error("The Photoshop plugin is not connected"));
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(
        () => this.#settle({ id, ok: false, error: `Photoshop did not answer within ${Math.round(timeout / 1000)} s. It may be busy or showing a dialog: use screenshot to see its windows.` }),
        timeout,
      );
      this.#pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ type: "call", id, op, args, timeout }));
    });
  }

  async close() {
    this.#closed = true;
    clearTimeout(this.#retry);
    this.#upstream?.close();
    if (!this.#server) return;
    for (const client of this.#server.clients) client.terminate();
    await new Promise((resolve) => this.#server.close(resolve));
  }
}
