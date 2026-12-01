// @implements REQ-020 REQ-020a REQ-128
import type { SearchResult, Provider, SearchOptions } from "../types.js";
import { normalize } from "../normalizer.js";
import { RetryableError } from "../retry.js";
import { getSearxngUrls } from "../config.js";
import { infobrokerFetch } from "../http.js";
import { normalizeLanguageTag } from "../language.js";

interface SearxngPayload {
  results?: Array<{ title: string; url: string; content?: string; publishedDate?: string }>;
}

function queryUrl(baseUrl: string, query: string, language?: string): string {
  const params = new URLSearchParams({ q: query, format: "json" });
  const tag = normalizeLanguageTag(language);
  if (tag) params.set("language", tag);
  return `${baseUrl}/search?${params.toString()}`;
}

/**
 * REQ-020a: try each configured instance in order and serve the first success.
 * A failing instance is skipped without failing the search; the last failure
 * is reported when every instance is down.
 */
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
      if (!resp.ok) throw new RetryableError(`SearXNG returned HTTP ${resp.status}`, resp.status);
      const data = (await resp.json()) as SearxngPayload;
      const raw = (data.results || []).slice(0, 10).map((item) => ({
        title: item.title,
        url: item.url,
        snippet: item.content || "",
        published_date: item.publishedDate,
        source_type: "web_search",
      }));
      return normalize(raw, "searxng");
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new RetryableError("all SearXNG instances failed", 503);
}

async function health(): Promise<{ status: string; avgLatencyMs: number }> {
  const instances = getSearxngUrls();
  if (instances.length === 0) return { status: "inactive", avgLatencyMs: 0 };

  const start = Date.now();
  try {
    const resp = await infobrokerFetch(`${instances[0]}/search?q=test&format=json`, { providerSlug: "searxng" });
    const elapsed = Date.now() - start;
    if (resp.ok) return { status: "active", avgLatencyMs: elapsed };
    return { status: "degraded", avgLatencyMs: elapsed };
  } catch {
    return { status: "inactive", avgLatencyMs: Date.now() - start };
  }
}

export const provider: Provider = {
  slug: "searxng",
  tier: "self_hosted_http",
  capabilities: ["web_search"],
  search,
  health,
};
