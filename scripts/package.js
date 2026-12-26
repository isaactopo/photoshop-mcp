#!/usr/bin/env node
/** Builds dist/photoshop.mcpb (Claude extension) and dist/mcp-bridge.ccx (Photoshop plugin). Both are ZIP files. */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const dist = join(root, "dist");
mkdirSync(dist, { recursive: true });

function zip(folder, target) {
  const files = {};
  const add = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) add(p);
      else if (e.isFile()) files[relative(folder, p).replaceAll("\\", "/")] = readFileSync(p);
    }
  };
  add(folder);
  writeFileSync(target, zipSync(files, { level: 9 }));
}

const stage = mkdtempSync(join(tmpdir(), "psmcp-pack-"));
try {
  for (const item of ["src", "jsx", "icon.png", "package.json", "package-lock.json", "LICENSE"]) cpSync(join(root, item), join(stage, item), { recursive: true });
  // `npm run` passes the user's allow-scripts setting down, which `npm ci` refuses. No scripts run here anyway.
  const { npm_config_allow_scripts, ...env } = process.env;
  execFileSync("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-bin-links", "--no-audit", "--no-fund"], { cwd: stage, env, stdio: ["ignore", "ignore", "inherit"] });
  writeFileSync(join(stage, "manifest.json"), JSON.stringify({
    manifest_version: "0.3", name: "photoshop", display_name: "Photoshop", version: pkg.version, description: "Controla Adobe Photoshop de escritorio: capas, texto, máscaras, ajustes, filtros, IA generativa y lotes.",
    author: { name: "isaactopo" }, license: pkg.license, icon: "icon.png",
    server: { type: "node", entry_point: "src/index.js", mcp_config: { command: "node", args: ["${__dirname}/src/index.js"], env: {} } },
    compatibility: { platforms: ["darwin"], runtimes: { node: ">=20.0.0" } }, tools_generated: true,
  }, null, 2));
  zip(stage, join(dist, "photoshop.mcpb"));
} finally {
  rmSync(stage, { recursive: true, force: true });
}
zip(join(root, "plugin"), join(dist, "mcp-bridge.ccx"));
console.log(`Built ${join(dist, "photoshop.mcpb")} and ${join(dist, "mcp-bridge.ccx")}`);
