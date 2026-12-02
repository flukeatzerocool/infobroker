// @implements REQ-020 REQ-070 REQ-071
import type { SearchResult, Provider, SearchOptions } from "../types.js";
import { normalize } from "../normalizer.js";
import { RetryableError } from "../retry.js";
import { infobrokerFetch } from "../http.js";
import { endpointInstances, probeEndpointInstances, withEndpointInstances } from "../endpoint-instances.js";

const OPENAIRE_DEFAULT_BASE = "https://api.openaire.eu/graph/v4";

/**
 * REQ-011: the OpenAIRE endpoint is a deployment concern. The override moves
 * the whole API base (health); search tries a comma-separated instance list in
 * order. An unset, empty or whitespace value keeps the shipped origin.
 * Returns the primary (first) configured instance.
 */
export function openaireBaseUrl(): string {
  return endpointInstances("openaire", OPENAIRE_DEFAULT_BASE)[0]!;
}

interface OpenaireInstance {
  urls?: Array<string | { url?: string }>;
  pids?: Array<{ scheme?: string; value?: string }>;
}

interface OpenaireProduct {
  mainTitle?: string;
  publicationDate?: string;
  publisher?: string;
  authors?: Array<{ fullName?: string }>;
  container?: { name?: string };
  instances?: OpenaireInstance[];
}

function firstHttpUrl(instances: OpenaireInstance[] | undefined): string | undefined {
  for (const instance of instances ?? []) {
    for (const entry of instance.urls ?? []) {
      const url = typeof entry === "string" ? entry : entry?.url;
      if (typeof url === "string" && /^https?:\/\//i.test(url)) return url;
    }
  }
  return undefined;
}

function doiOf(instances: OpenaireInstance[] | undefined): string | undefined {
  for (const instance of instances ?? []) {
    for (const pid of instance.pids ?? []) {
      if (pid?.scheme === "doi" && typeof pid.value === "string" && pid.value.trim()) {
        return pid.value.trim().replace(/^https?:\/\/doi\.org\//i, "");
      }
    }
  }
  return undefined;
}

async function searchAt(base: string, query: string, options?: SearchOptions): Promise<SearchResult[]> {
  const perPage = Math.min(Math.max(options?.max_results ?? 10, 1), 50);
  const params = new URLSearchParams({
    search: query,
    page: String(options?.page ?? 1),
    pageSize: String(perPage),
  });

  const resp = await infobrokerFetch(`${base}/research-products?${params.toString()}`, {
    providerSlug: "openaire",
    signal: options?.signal,
  });

  if (!resp.ok) throw new RetryableError(`OpenAIRE returned HTTP ${resp.status}`, resp.status);

  const data = (await resp.json()) as {
    header?: { numFound?: number };
    results?: OpenaireProduct[];
  };

  const numFound = data.header?.numFound ?? 0;
  const raw: Array<Record<string, unknown>> = [];
  for (const item of data.results ?? []) {
    const doi = doiOf(item.instances);
    // Never fall back to OpenAIRE's opaque `id`; normalizeUrl would turn it into
    // an unresolvable https:// address. Drop a record with no usable URL.
    const url = firstHttpUrl(item.instances) ?? (doi ? `https://doi.org/${doi}` : undefined);
    if (!url) continue;

    const authors = (item.authors ?? [])
      .map((author) => author?.fullName ?? "")
      .filter(Boolean);
    const venue = item.container?.name;
    const snippet =
      [item.publisher, item.publicationDate].filter(Boolean).join(" · ") || "";

    raw.push({
      title: item.mainTitle || "(untitled)",
      url,
      snippet,
      published_date: item.publicationDate,
      source_type: "academic",
      ...(authors.length > 0 ? { authors } : {}),
      ...(venue ? { venue } : {}),
      ...(doi ? { doi } : {}),
    });
  }

  const results = normalize(raw, "openaire");
  // REQ-020: report the provider's total match count alongside its page.
  for (const result of results) result.total_results = numFound;
  return results;
}

async function health(): Promise<{ status: string; avgLatencyMs: number }> {
  return probeEndpointInstances("openaire", OPENAIRE_DEFAULT_BASE, async (base) => {
    const resp = await infobrokerFetch(`${base}/research-products?search=test&pageSize=1`, { providerSlug: "openaire" });
    return resp.ok;
  });
}

async function search(query: string, options?: SearchOptions): Promise<SearchResult[]> {
  return withEndpointInstances("openaire", OPENAIRE_DEFAULT_BASE, (base) => searchAt(base, query, options));
}

export const provider: Provider = {
  slug: "openaire",
  tier: "free_http",
  capabilities: ["academic"],
  search,
  health,
};
