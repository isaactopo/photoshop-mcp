#!/usr/bin/env node
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { Photoshop } from "./bridge/engine.js";
import { createServer } from "./server.js";

// stdout carries the protocol, so every log goes to stderr.
const ps = new Photoshop();
await ps.start();
const handle = serveStdio(() => createServer(ps), { onerror: (error) => console.error(error.message) });

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  await Promise.allSettled([handle.close(), ps.close()]);
  process.exit(0);
}
process.stdin.on("end", shutdown).on("close", shutdown);
process.on("SIGINT", shutdown).on("SIGTERM", shutdown);
