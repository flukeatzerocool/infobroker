// @implements REQ-001 REQ-002 REQ-027a REQ-031a REQ-079 REQ-080
// tool-registration.ts — the shared tool instrumentation wrapper: response
// envelope finalization, request budgets, metrics, notices, and the per-tool
// meta required under compact verbosity.

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AnySchema, SchemaOutput } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { getConfig } from "./config.js";
import { recordTool } from "./call-log.js";
import { toolErrorEnvelope } from "./tool-wrapper.js";
import { compactMode, CITATION_REQUIRED_META_KEYS } from "./verbosity.js";
import { finalizeToolResult } from "./structured-output.js";
import { maybeTruncate } from "./truncate.js";
import { withTimeout } from "./lib/timeout.js";
import { collectNotices, injectNotices } from "./state-health.js";
import type { ToolMetrics } from "./tool-metrics.js";

export interface ToolConfig {
  title: string;
  description: string;
  inputSchema: AnySchema;
  outputSchema: AnySchema;
  annotations: ToolAnnotations;
}

export interface TypedToolConfig<S extends AnySchema> extends ToolConfig {
  inputSchema: S;
}

// REQ-031a/REQ-021: the three tools whose provider fan-out can run for
// minutes carry a wall-clock budget; KB and configuration calls are local.
const BUDGETED_TOOLS = new Set(["infobroker_search_web", "infobroker_fetch_page", "infobroker_verify_claims"]);

// REQ-027a: get_citations must keep these meta fields under compact verbosity,
// where every other tool keeps only the global required set.
const TOOL_REQUIRED_META: Record<string, readonly string[]> = {
  infobroker_get_citations: CITATION_REQUIRED_META_KEYS,
};

export function createInstrumentTool(server: McpServer, toolMetrics: ToolMetrics) {
  return <S extends AnySchema>(
    name: string,
    config: TypedToolConfig<S>,
    handler: (
      params: SchemaOutput<S>,
      context?: { signal: AbortSignal; deadlineMs: number },
    ) => CallToolResult | Promise<CallToolResult>
  ) =>
    server.registerTool(name, config as ToolConfig, async (args: unknown, extra?: { signal?: AbortSignal }) => {
      const start = Date.now();
      const controller = new AbortController();
      try {
        const budget = getConfig().output.request_budget_ms;
        const signal = extra?.signal ? AbortSignal.any([extra.signal, controller.signal]) : controller.signal;
        const context = {
          signal,
          deadlineMs: start + (typeof budget === "number" && budget > 0 ? budget : 300_000),
        };
        const work = Promise.resolve(handler(args as SchemaOutput<S>, context));
        const result = BUDGETED_TOOLS.has(name)
          ? await withTimeout(work, budget, () => {
              controller.abort();
              return `${name} exceeded its ${budget}ms request budget`;
            })
          : await work;
        const elapsed = Date.now() - start;
        toolMetrics.record(name, elapsed, true);
        recordTool(name, true, elapsed);
        const notices = collectNotices();
        return finalizeToolResult(injectNotices(result, notices), notices, compactMode(getConfig()), (text) => {
          const bounded = maybeTruncate(text, getConfig().output.response_max_chars ?? getConfig().output.max_chars);
          return { text: bounded.text, truncated: bounded.truncated, ...(bounded.outputPath ? { outputPath: bounded.outputPath } : {}) };
        }, TOOL_REQUIRED_META[name], name);
      } catch (error) {
        controller.abort();
        // REQ-001/REQ-002: a handler throw still returns the documented envelope.
        const elapsed = Date.now() - start;
        toolMetrics.record(name, elapsed, false);
        recordTool(name, false, elapsed);
        const text = toolErrorEnvelope(name, error);
        return finalizeToolResult(
          { content: [{ type: "text" as const, text }] },
          [],
          compactMode(getConfig()),
          (inner) => ({ text: inner, truncated: false }),
          TOOL_REQUIRED_META[name],
          name
        );
      } finally {
        controller.abort();
      }
    });
}

export type InstrumentTool = ReturnType<typeof createInstrumentTool>;

export interface ToolContext {
  server: McpServer;
  instrumentTool: InstrumentTool;
  toolMetrics: ToolMetrics;
  startedAt: number;
  specReviewTime: number;
  buildVersion: string;
}
