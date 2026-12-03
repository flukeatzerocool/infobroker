#!/usr/bin/env node
// ab-descriptions-preload.mjs — harness-only description override for the
// tool-description A/B. Loaded with `node --import` before the MCP server so a
// candidate description can be advertised without editing the shipped tree.
//
// Env:
//   DEBATE_CLUB_DESCRIPTIONS  JSON object of tool name -> description
//
// When the variable is unset the preload does nothing and the shipped
// descriptions are served unchanged. When it is set, only the named tools take
// the replacement; every other registered tool keeps its config byte for byte.
// Invalid JSON throws so a broken variant fails the run instead of silently
// scoring as neutral.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const raw = process.env.DEBATE_CLUB_DESCRIPTIONS;
if (raw) {
  const descriptions = JSON.parse(raw);
  if (descriptions === null || typeof descriptions !== "object" || Array.isArray(descriptions)) {
    throw new Error("DEBATE_CLUB_DESCRIPTIONS must be a JSON object of tool name -> description");
  }

  const original = McpServer.prototype.registerTool;
  McpServer.prototype.registerTool = function registerTool(name, config, ...rest) {
    const replacement = descriptions[name];
    const effective =
      typeof replacement === "string" && config && typeof config === "object"
        ? { ...config, description: replacement }
        : config;
    return original.call(this, name, effective, ...rest);
  };
}
