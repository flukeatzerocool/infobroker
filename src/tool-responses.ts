// @implements REQ-001 REQ-036 REQ-079
import { getConfig } from "./config.js";
import { createLatencyTracker } from "./latency.js";
import { capSnippet, compactMode, compactResults, pickRequiredMeta } from "./verbosity.js";
import { medianOfWindow } from "./tool-footprint.js";
import type { SearchResult, ToolOkResponse } from "./types.js";

export const latency = createLatencyTracker(() => ({
  size: getConfig().output.latency_window_size,
  ms: getConfig().output.latency_window_ms,
  strategy: getConfig().output.latency_window_strategy ?? "both",
}));
const responseBytes: number[] = [];
const RESPONSE_WINDOW = 100;

export function ok(provider: string, results: SearchResult[], meta: Record<string, unknown> = {}): ToolOkResponse {
  const config = getConfig();
  const compact = compactMode(config);
  const configuredSnippetMax = config.output.snippet_max_chars;
  const snippetMax = typeof configuredSnippetMax === "number" ? configuredSnippetMax : 600;
  const capped = results.map((result) =>
    typeof result.snippet === "string"
      ? { ...result, snippet: capSnippet(result.snippet, snippetMax) }
      : result,
  );
  const base: ToolOkResponse = {
    status: "ok",
    provider,
    results: compact ? compactResults(capped) : capped,
  };
  if (!compact) {
    base.meta = {
      query_time_ms: 0,
      fallback_used: false,
      quota_remaining: undefined,
      ...meta,
    };
  } else {
    // REQ-079: compact responses omit optional metadata, but a field another
    // REQ makes required survives (REQ-020i per_query, REQ-128 language report).
    const required = pickRequiredMeta(meta);
    if (Object.keys(required).length > 0) base.meta = required as unknown as NonNullable<ToolOkResponse["meta"]>;
  }
  return base;
}

export function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "report";
}

export function json(data: unknown): string {
  const text = JSON.stringify(data, null, 2);
  responseBytes.push(text.length);
  if (responseBytes.length > RESPONSE_WINDOW) responseBytes.shift();
  return text;
}

export function medianResponseBytes(): number {
  return medianOfWindow(responseBytes, RESPONSE_WINDOW);
}
