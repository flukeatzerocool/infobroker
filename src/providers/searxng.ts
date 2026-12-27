// @implements REQ-020 REQ-011 REQ-128 REQ-141
import type { SearchResult, Provider, SearchOptions, ProviderDiagnostics } from "../types.js";
import { normalize } from "../normalizer.js";
import { RetryableError } from "../retry.js";
import { getSearxngUrls } from "../config.js";
import { probeInstances } from "../endpoint-instances.js";
import { infobrokerFetch } from "../http.js";
import { normalizeLanguageTag } from "../language.js";
import { retryAfterFromResponse } from "../lib/retry-after.js";

interface SearxngPayload {
  results?: Array<{ title: string; url: string; content?: string; publishedDate?: string }>;
  unresponsive_engines?: unknown;
}

function queryUrl(baseUrl: string, query: string, language?: string): string {
  const params = new URLSearchParams({ q: query, format: "json" });
  const tag = normalizeLanguageTag(language);
  if (tag) params.set("language", tag);
  return `${baseUrl}/search?${params.toString()}`;
}

function unresponsiveEngines(payload: SearxngPayload): string[] {
  const raw = payload.unresponsive_engines;
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => (Array.isArray(entry) ? entry.map(String).join(": ") : String(entry)));
}

function diagnosticsFor(payload: SearxngPayload, results: number): ProviderDiagnostics {
  const unresponsive = unresponsiveEngines(payload);
  return {
    provider: "searxng",
    result_count: results,
    unresponsive_engines: unresponsive,
    unresponsive_count: unresponsive.length,
  };
}

async function search(query: string, options?: SearchOptions): Promise<SearchResult[]> {
  const instances = getSearxngUrls();
  if (instances.length === 0) throw new Error("INFOBROKER_SEARXNG_URL not set");

  let lastError: unknown;
  for (const baseUrl of instances) {
    try {
      const resp = await infobrokerFetch(queryUrl(baseUrl, query, options?.language), {
        providerSlug: "searxng",
        signal: options?.signal,
      });
      if (!resp.ok) {
        throw new RetryableError(`SearXNG returned HTTP ${resp.status}`, resp.status, retryAfterFromResponse(resp));
      }
      const data = (await resp.json()) as SearxngPayload;
      const unresponsive = unresponsiveEngines(data);
      const resultRows = Array.isArray(data.results) ? data.results : [];
      options?.onDiagnostics?.(diagnosticsFor(data, resultRows.length));
      if (resultRows.length === 0 && unresponsive.length > 0) {
        throw new RetryableError(
          `SearXNG returned no results: unresponsive engines (${unresponsive.join(", ")})`,
          503,
        );
      }
      const raw = resultRows.slice(0, 10).map((item) => ({
        title: item.title,
        url: item.url,
        snippet: item.content || "",
        published_date: item.publishedDate,
        source_type: "web_search",
      }));
      return normalize(raw, "searxng");
    } catch (error) {
      if ((error as { name?: unknown } | null)?.name === "AbortError") throw error;
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new RetryableError("all SearXNG instances failed", 503);
}

async function health(): Promise<{ status: string; avgLatencyMs: number }> {
  return probeInstances(getSearxngUrls(), async (baseUrl) => {
    const resp = await infobrokerFetch(`${baseUrl}/search?q=test&format=json`, { providerSlug: "searxng" });
    if (!resp.ok) return false;
    try {
      const data = (await resp.json()) as SearxngPayload;
      const results = Array.isArray(data.results) ? data.results.length : 0;
      const unresponsive = unresponsiveEngines(data);
      if (results === 0 && unresponsive.length > 0) return false;
      return true;
    } catch {
      return false;
    }
  });
}

export const provider: Provider = {
  slug: "searxng",
  tier: "self_hosted_http",
  capabilities: ["web_search"],
  search,
  health,
};
