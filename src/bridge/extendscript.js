import { execFile } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const RUNTIME = join(dirname(fileURLToPath(import.meta.url)), "../../jsx/runtime.jsx");

/** Pure-ASCII JS literal: ExtendScript guesses file encodings, and chokes on raw U+2028/9. */
export const jsLiteral = (value) =>
  JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));

const appleString = (s) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

export function findPhotoshop(root = "/Applications") {
  if (process.env.PHOTOSHOP_APP) return process.env.PHOTOSHOP_APP;
  if (!existsSync(root)) return null;
  const versions = readdirSync(root)
    .map((name) => /^Adobe Photoshop (\d{4})$/.exec(name))
    .filter(Boolean)
    .sort((a, b) => Number(b[1]) - Number(a[1]));
  for (const [name] of versions) {
    const app = join(root, name, `${name}.app`);
    if (existsSync(app)) return app;
  }
  return null;
}

export async function buildScript(op, args, outPath) {
  const runtime = await readFile(RUNTIME, "utf8");
  return `${runtime}\n__psmcp.run(${jsLiteral({ op, args })}, ${jsLiteral(outPath)});\n`;
}

/** Binary values travel as files: decoding a megabyte of base64 inside ExtendScript freezes Photoshop for minutes. */
export function spillRawData(args, dir) {
  let count = 0;
  return JSON.parse(JSON.stringify(args, (key, value) => {
    if (value?._rawData !== "base64") return value;
    const file = join(dir, `raw-${count++}.bin`);
    writeFileSync(file, Buffer.from(value._data, "base64"));
    return { _rawData: "file", _data: file };
  }));
}

/** Zero-install engine: sends JSX to Photoshop through Apple events. macOS only. */
export class ExtendScriptEngine {
  name = "extendscript";
  #queue = Promise.resolve();

  constructor({ runner } = {}) {
    this.runner = runner ?? runOsascript;
    this.custom = Boolean(runner);
  }

  available() {
    return this.custom || (process.platform === "darwin" && Boolean(findPhotoshop()));
  }

  /** Photoshop handles one script at a time, so calls are serialised. */
  call(op, args = {}, { timeout = 120_000 } = {}) {
    const job = this.#queue.then(() => this.#run(op, args, timeout));
    this.#queue = job.catch(() => {});
    return job;
  }

  async #run(op, args, timeout) {
    const dir = await mkdtemp(join(tmpdir(), "psmcp-"));
    try {
      const script = join(dir, "job.jsx");
      const out = join(dir, "out.json");
      if (op === "preview") args = { ...args, file: join(dir, "preview.jpg") };
      await writeFile(script, await buildScript(op, spillRawData(args, dir), out));
      await this.runner(script, timeout);
      const reply = JSON.parse(await readFile(out, "utf8"));
      if (!reply.ok) throw new Error(`Photoshop: ${reply.error}${reply.line ? ` (line ${reply.line})` : ""}`);
      if (op === "preview") {
        const { file, ...rest } = reply.value;
        return { ...rest, mimeType: "image/jpeg", base64: (await readFile(file)).toString("base64") };
      }
      return reply.value;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

async function runOsascript(script, timeout) {
  const app = findPhotoshop();
  if (!app) throw new Error("Photoshop was not found in /Applications. Set PHOTOSHOP_APP to the .app path.");
  const js = `$.evalFile(new File(${jsLiteral(script)}))`;
  const source = `with timeout of ${Math.ceil(timeout / 1000)} seconds
tell application ${appleString(app)} to do javascript ${appleString(js)}
end timeout`;
  try {
    await exec("/usr/bin/osascript", ["-e", source], { timeout: timeout + 5_000 });
  } catch (error) {
    const text = String(error.stderr || error.message);
    if (text.includes("-1743")) {
      throw new Error("macOS blocked control of Photoshop. Allow it in System Settings > Privacy & Security > Automation, then retry.");
    }
    if (text.includes("-1712") || error.killed) {
      throw new Error(`Photoshop did not answer within ${Math.round(timeout / 1000)} s. It may be busy or showing a dialog: use screenshot to see its windows.`);
    }
    throw new Error(`Photoshop script failed: ${text.trim()}`);
  }
}
