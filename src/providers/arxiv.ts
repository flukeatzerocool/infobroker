// @implements REQ-020 REQ-021
import type { SearchResult, Provider, SearchOptions } from "../types.js";
import { normalize } from "../normalizer.js";
import { RetryableError } from "../retry.js";
import { infobrokerFetch } from "../http.js";
import { endpointInstances, probeEndpointInstances, withEndpointInstances } from "../endpoint-instances.js";
import { applyConstraintParams } from "../query-dialects.js";

const ARXIV_DEFAULT_BASE = "https://export.arxiv.org";

/**
 * REQ-011: the arXiv endpoint is a deployment concern. The override moves the
 * whole API base (page fetch and health); search tries a comma-separated
 * instance list in order. An unset, empty or whitespace value keeps the shipped
 * origin.
 * Returns the primary (first) configured instance.
 */
export function arxivBaseUrl(): string {
  return endpointInstances("arxiv", ARXIV_DEFAULT_BASE)[0]!;
}

async function searchAt(base: string, query: string, options?: SearchOptions): Promise<SearchResult[]> {
  const page = options?.page ?? 1;
  const maxResults = options?.max_results ?? 10;
  const params = new URLSearchParams({
    search_query: query,
    max_results: String(maxResults),
    start: String((page - 1) * maxResults),
  });
  applyConstraintParams(params, options?.constraints);

  const resp = await infobrokerFetch(`${base}/api/query?${params.toString()}`, { providerSlug: "arxiv", signal: options?.signal });

  if (!resp.ok) throw new RetryableError(`arXiv returned HTTP ${resp.status}`, resp.status);

  const xml = await resp.text();
  const raw: Array<Record<string, unknown>> = [];
  const entryRe = /<entry>([\s\S]*?)<\/entry>/g;
  for (let entryMatch = entryRe.exec(xml); entryMatch !== null; entryMatch = entryRe.exec(xml)) {
    const entryXml = entryMatch[1];
    const title = tagContent(entryXml, "title");
    const id = tagContent(entryXml, "id");
    const summary = tagContent(entryXml, "summary");
    const published = tagContent(entryXml, "published");
    const authors = [...entryXml.matchAll(/<author\b[^>]*>([\s\S]*?)<\/author>/g)]
      .map((a) => tagContent(a[1], "name"))
      .filter(Boolean);
    const doiMatch = entryXml.match(/<arxiv:doi[^>]*>([\s\S]*?)<\/arxiv:doi>/i);
    const doi = doiMatch ? doiMatch[1].trim() : undefined;
    if (title && id) {
      raw.push({
        title: title.replace(/\s+/g, " ").trim(),
        url: id,
        snippet: summary.replace(/\s+/g, " ").trim().slice(0, 500),
        published_date: published,
        source_type: "academic",
        authors,
        ...(doi ? { doi } : {}),
      });
    }
  }

  return normalize(raw, "arxiv");
}

async function fetchAt(base: string, id: string, signal?: AbortSignal): Promise<string> {
  const params = new URLSearchParams({ id_list: id });
  const resp = await infobrokerFetch(`${base}/api/query?${params.toString()}`, { providerSlug: "arxiv", signal });

  if (!resp.ok) throw new RetryableError(`arXiv returned HTTP ${resp.status}`, resp.status);

  const xml = await resp.text();
  const summary = tagContent(xml, "summary");
  const title = tagContent(xml, "title");
  return title ? `${title}\n\n${summary.replace(/\s+/g, " ").trim()}` : summary.replace(/\s+/g, " ").trim();
}

async function fetchPage(url: string, signal?: AbortSignal): Promise<string> {
  const id = extractId(url);
  if (!id) throw new Error("Could not extract arXiv ID from URL");
  return withEndpointInstances("arxiv", ARXIV_DEFAULT_BASE, (base) => fetchAt(base, id, signal));
}

async function health(): Promise<{ status: string; avgLatencyMs: number }> {
  return probeEndpointInstances("arxiv", ARXIV_DEFAULT_BASE, async (base) => {
    const resp = await infobrokerFetch(`${base}/api/query?search_query=test&max_results=1`, { providerSlug: "arxiv" });
    return resp.ok;
  });
}

function tagContent(xml: string, tag: string): string {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i");
  const m = xml.match(re);
  return m ? (m[1] || "").replace(/<[^>]*>/g, "").trim() : "";
}

function extractId(url: string): string | null {
  const match = url.match(/arxiv\.org\/(?:abs|pdf)\/([^?#]+)/);
  return match ? match[1] : null;
}

async function search(query: string, options?: SearchOptions): Promise<SearchResult[]> {
  return withEndpointInstances("arxiv", ARXIV_DEFAULT_BASE, (base) => searchAt(base, query, options));
}

export const provider: Provider = {
  slug: "arxiv",
  tier: "free_http",
  capabilities: ["academic", "content_fetch"],
  search,
  fetchPage,
  health,
};
