// @implements REQ-020 REQ-021
import type { SearchResult, Provider, SearchOptions } from "../types.js";
import { normalize } from "../normalizer.js";
import { RetryableError } from "../retry.js";
import { retryAfterFromResponse } from "../lib/retry-after.js";
import { infobrokerFetch } from "../http.js";

const IA_API = "https://archive.org/wayback/available";
const IA_SEARCH_API = "https://archive.org/advancedsearch.php";

async function fetchPage(url: string, signal?: AbortSignal): Promise<string> {
  const checkResp = await infobrokerFetch(`${IA_API}?url=${encodeURIComponent(url)}`, { providerSlug: "internet_archive", signal });

  if (!checkResp.ok) {
    throw new RetryableError(`Internet Archive returned HTTP ${checkResp.status}`, checkResp.status, retryAfterFromResponse(checkResp));
  }

  const checkData = (await checkResp.json()) as {
    archived_snapshots?: { closest?: { timestamp: string; url: string } };
  };

  const snapshot = checkData.archived_snapshots?.closest;
  if (!snapshot) {
    throw new Error("No archived snapshot available");
  }

  const pageResp = await infobrokerFetch(snapshot.url, { providerSlug: "internet_archive", signal });

  if (!pageResp.ok) {
    throw new RetryableError(`Internet Archive page fetch returned HTTP ${pageResp.status}`, pageResp.status, retryAfterFromResponse(pageResp));
  }

  return pageResp.text();
}

async function search(query: string, options?: SearchOptions): Promise<SearchResult[]> {
  // REQ-020: an `archive` task searches the archive itself, not the Wayback
  // availability endpoint. The advanced-search API is a documented JSON
  // surface; `wayback/available` stays in `fetchPage` for snapshot retrieval.
  const params = new URLSearchParams({
    q: query,
    output: "json",
    rows: String(options?.max_results ?? 10),
    page: String(options?.page ?? 1),
  });
  for (const field of ["identifier", "title", "description", "year", "mediatype"]) {
    params.append("fl[]", field);
  }

  const resp = await infobrokerFetch(`${IA_SEARCH_API}?${params.toString()}`, {
    providerSlug: "internet_archive",
    signal: options?.signal,
  });

  if (!resp.ok) throw new RetryableError(`Internet Archive returned HTTP ${resp.status}`, resp.status);

  const data = (await resp.json()) as {
    response?: {
      numFound?: number;
      docs?: Array<{
        identifier?: string;
        title?: string;
        description?: string | string[];
        year?: number | string;
        mediatype?: string;
      }>;
    };
  };

  const numFound = data.response?.numFound ?? 0;
  const raw = (data.response?.docs ?? [])
    .filter((doc) => typeof doc.identifier === "string" && doc.identifier.length > 0)
    .map((doc) => {
      const description = Array.isArray(doc.description) ? doc.description.join(" ") : doc.description;
      return {
        title: doc.title || doc.identifier!,
        url: `https://archive.org/details/${doc.identifier}`,
        snippet: (description || "").replace(/\s+/g, " ").trim().slice(0, 500),
        published_date: doc.year !== undefined ? String(doc.year) : undefined,
        source_type: "archive",
      };
    });

  const results = normalize(raw, "internet_archive");
  // REQ-020: report the provider's total match count alongside its page.
  for (const result of results) result.total_results = numFound;
  return results;
}

async function health(): Promise<{ status: string; avgLatencyMs: number }> {
  const start = Date.now();
  try {
    const resp = await infobrokerFetch(`${IA_API}?url=https://example.com`, { providerSlug: "internet_archive" });
    const elapsed = Date.now() - start;
    if (resp.ok) return { status: "active", avgLatencyMs: elapsed };
    return { status: "degraded", avgLatencyMs: elapsed };
  } catch {
    return { status: "inactive", avgLatencyMs: Date.now() - start };
  }
}

export const provider: Provider = {
  slug: "internet_archive",
  tier: "free_http",
  capabilities: ["archive", "content_fetch"],
  search,
  fetchPage,
  health,
};
