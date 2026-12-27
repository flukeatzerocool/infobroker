// @implements REQ-020
import type { SearchResult, Provider, SearchOptions } from "../types.js";
import { normalize } from "../normalizer.js";
import { RetryableError } from "../retry.js";
import { retryAfterFromResponse } from "../lib/retry-after.js";
import { getEnvVar } from "../config.js";
import { endpointInstances, probeEndpointInstances, withEndpointInstances } from "../endpoint-instances.js";
import { infobrokerFetch } from "../http.js";

export const SS_DEFAULT_BASE = "https://api.semanticscholar.org/graph/v1";

/**
 * REQ-011: the endpoint of a URL-based provider is a deployment concern.
 * `INFOBROKER_SEMANTIC_SCHOLAR_URL` moves the whole API base (health, and the
 * snowball expansion, which uses the first instance); search tries a
 * comma-separated instance list in order,
 * so a self-hosted or loopback mirror is reached by the same value. An unset,
 * empty or whitespace value keeps the shipped origin; trailing slashes are
 * trimmed so the paths compose cleanly.
 * Returns the primary (first) configured instance.
 */
export function semanticScholarBaseUrl(): string {
  return endpointInstances("semantic_scholar", SS_DEFAULT_BASE)[0]!;
}

let _ssApiKey: string | undefined;
function ssApiKey(): string | undefined {
  if (_ssApiKey === undefined) _ssApiKey = getEnvVar("semantic_scholar", "_API_KEY");
  return _ssApiKey;
}

async function searchAt(base: string, query: string, options?: SearchOptions): Promise<SearchResult[]> {
  const limit = options?.max_results ?? 10;
  const page = options?.page ?? 1;
  const params = new URLSearchParams({
    query,
    limit: String(limit),
    offset: String((page - 1) * limit),
    fields: "title,authors,year,venue,externalIds,url,abstract,citationCount",
  });

  const headers: Record<string, string> = {};
  const key = ssApiKey();
  if (key) headers["x-api-key"] = key;

  const resp = await infobrokerFetch(`${base}/paper/search?${params.toString()}`, {
    providerSlug: "semantic_scholar",
    signal: options?.signal,
    headers,
  });

  if (!resp.ok) throw new RetryableError(`Semantic Scholar returned HTTP ${resp.status}`, resp.status, retryAfterFromResponse(resp));

  const data = (await resp.json()) as {
    data?: Array<{
      title: string;
      paperId: string;
      abstract?: string;
      year?: number;
      venue?: string;
      url?: string;
      citationCount?: number;
      authors?: Array<{ name?: string }>;
      externalIds?: { DOI?: string };
    }>;
  };

  const raw = (data.data || []).map((item) => ({
    title: item.title,
    url: item.url || `https://api.semanticscholar.org/${item.paperId}`,
    snippet: item.abstract || "",
    published_date: item.year ? String(item.year) : undefined,
    source_type: "academic",
    authors: (item.authors || []).map((a) => a.name || "").filter(Boolean),
    ...(item.venue ? { venue: item.venue } : {}),
    ...(item.externalIds?.DOI ? { doi: item.externalIds.DOI } : {}),
    ...(item.abstract ? { abstract: item.abstract.slice(0, 500) } : {}),
    ...(typeof item.citationCount === "number" ? { citation_count: item.citationCount } : {}),
    attribution: "Semantic Scholar",
    license: "S2 Data License (CC BY-NC / ODC-BY)",
    license_url: "https://www.semanticscholar.org/product/api/license",
  }));

  return normalize(raw, "semantic_scholar");
}

async function health(): Promise<{ status: string; avgLatencyMs: number }> {
  return probeEndpointInstances("semantic_scholar", SS_DEFAULT_BASE, async (base) => {
    const resp = await infobrokerFetch(`${base}/paper/search?query=test&limit=1`, { providerSlug: "semantic_scholar" });
    return resp.ok;
  });
}

async function search(query: string, options?: SearchOptions): Promise<SearchResult[]> {
  return withEndpointInstances("semantic_scholar", SS_DEFAULT_BASE, (base) => searchAt(base, query, options));
}

export const provider: Provider = {
  slug: "semantic_scholar",
  tier: "free_http",
  capabilities: ["academic"],
  search,
  health,
};
