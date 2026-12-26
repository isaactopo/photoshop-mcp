import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { TOPICS } from "./reference.js";
import adjust from "./tools/adjust.js";
import automation from "./tools/automation.js";
import content from "./tools/content.js";
import core from "./tools/core.js";
import documents from "./tools/documents.js";
import filters from "./tools/filters.js";
import generative from "./tools/generative.js";
import layers from "./tools/layers.js";
import select from "./tools/select.js";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

export function createServer(ps) {
  const server = new McpServer({ name: "photoshop", version }, { instructions: TOPICS.workflow });
  const tool = (name, description, shape, annotations, run) =>
    server.registerTool(name, { description, inputSchema: z.strictObject(shape), annotations }, async (input) => {
      try {
        return await run(input);
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: error.message }] };
      }
    });
  for (const register of [core, documents, layers, content, adjust, select, filters, generative, automation]) register(tool, ps);
  return server;
}
