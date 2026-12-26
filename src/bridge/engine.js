import { ExtendScriptEngine } from "./extendscript.js";
import { PhotoshopScreen } from "./screen.js";
import { UxpEngine } from "./uxp.js";

const UXP_ONLY = new Set(["record", "menu", "pixels"]);

/** Picks the engine for each operation: the UXP plugin when connected, ExtendScript otherwise. */
export class Photoshop {
  constructor({ uxp = new UxpEngine({ log: console.error }), es = new ExtendScriptEngine(), screen = new PhotoshopScreen(), prefer = process.env.PHOTOSHOP_MCP_ENGINE || "auto" } = {}) {
    Object.assign(this, { uxp, es, screen, prefer });
  }

  start() {
    return this.prefer === "extendscript" ? Promise.resolve() : this.uxp.start();
  }
  close() {
    return this.uxp.close();
  }

  pick(op, wanted = this.prefer) {
    if (UXP_ONLY.has(op) || wanted === "uxp") {
      if (this.uxp.available()) return this.uxp;
      throw new Error("This needs the Photoshop MCP plugin, which is not connected. Open Photoshop and check the plugin panel (Plugins > MCP Bridge).");
    }
    if (wanted !== "extendscript" && this.uxp.available()) return this.uxp;
    if (this.es.available()) return this.es;
    throw new Error("Photoshop is not reachable: the plugin is not connected and ExtendScript control is only available on macOS with Photoshop installed.");
  }

  call(op, args, options = {}) {
    return this.pick(op, options.engine).call(op, args, options);
  }

  /** Runs descriptors in order. A failure rolls back when `history` names an undo step. */
  async batch(commands, { history, interactive = false, continueOnError = false, timeout, engine } = {}) {
    const reply = await this.call("batch", { commands, history, interactive, continueOnError }, { timeout, engine });
    if (reply.failed) {
      const { index, message } = reply.failed;
      const error = new Error(
        `Photoshop rejected step ${index + 1} of ${commands.length} ("${commands[index]?._obj}"): ${message}` +
          (reply.rolledBack ? " Earlier steps of this call were undone." : ""),
      );
      error.results = reply.results;
      throw error;
    }
    return reply.results;
  }
}
