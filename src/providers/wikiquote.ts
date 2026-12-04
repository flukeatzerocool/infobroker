// @implements REQ-003 REQ-011 REQ-020 REQ-031b REQ-070 REQ-071
// Wikiquote adapter: a keyless MediaWiki Action API search over quotation
// pages. Only the search surface is read — never page text — because much of
// Wikiquote's content is derivative and individual quotations may be
// copyrighted under fair use while the selection and arrangement is CC BY-SA.
// Every result carries the page URL plus the Wikiquote attribution and
// copyright-policy pointer so the caller can check the underlying quotation.
import type { SearchResult, SearchOptions, Provider } from "../types.js";
import { normalize } from "../normalizer.js";
import { RetryableError } from "../retry.js";
import { infobrokerFetch } from "../http.js";
import { stripHtml } from "../lib/html.js";
import { probeEndpointInstances, withEndpointInstances } from "../endpoint-instances.js";

export const WIKIQUOTE_DEFAULT_BASE = "https://en.wikiquote.org";
const SLUG = "wikiquote";

interface MediaWikiSearchItem {
  title?: string;
  snippet?: string;
  timestamp?: string;
}

interface MediaWikiSearchResponse {
  query?: {
    searchinfo?: { totalhits?: number };
    search?: MediaWikiSearchItem[];
  };
}

// REQ-011: an unset, empty, or whitespace override keeps the shipped origin; the
// language form builds the per-language subdomain only when nothing overrides.
function localizedOrigin(language: string | undefined): string {
  return `https://${language || "en"}.wikiquote.org`;
}

// Wikisource subpage titles carry a literal slash and MediaWiki treats it as a
// path separator, so split on "/" and encode each segment: the canonical URL
// keeps "/" while spaces become underscores and punctuation is escaped.
function pageUrl(base: string, title: string): string {
  const path = title
    .replace(/ /g, "_")
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `${base}/wiki/${path}`;
}

async function searchAt(base: string, query: string, options?: SearchOptions): Promise<SearchResult[]> {
  const limit = Math.min(Math.max(options?.max_results ?? 10, 1), 50);
  const params = new URLSearchParams({
    action: "query",
    list: "search",
    srsearch: query,
    srlimit: String(limit),
    format: "json",
    origin: "*",
  });
  const page = options?.page ?? 1;
  if (page > 1) params.set("sroffset", String((page - 1) * limit));

  const resp = await infobrokerFetch(`${base}/w/api.php?${params.toString()}`, {
    providerSlug: SLUG,
    signal: options?.signal,
  });
  if (!resp.ok) throw new RetryableError(`Wikiquote returned HTTP ${resp.status}`, resp.status);

  const data = (await resp.json()) as MediaWikiSearchResponse;
  const totalhits = data.query?.searchinfo?.totalhits ?? 0;

  const raw: Array<Record<string, unknown>> = [];
  for (const item of data.query?.search ?? []) {
    if (!item.title) continue;
    raw.push({
      title: item.title,
      url: pageUrl(base, item.title),
      snippet: stripHtml(item.snippet || ""),
      ...(item.timestamp ? { published_date: item.timestamp } : {}),
      source_type: "quotation",
      attribution: "Wikiquote",
      license: "CC BY-SA 4.0; quotations may be copyrighted",
      license_url: "https://en.wikiquote.org/wiki/Wikiquote:Copyrights",
    });
  }

  const results = normalize(raw, SLUG);
  // REQ-020: report the provider's total match count alongside its page.
  for (const result of results) result.total_results = totalhits;
  return results;
}

async function search(query: string, options?: SearchOptions): Promise<SearchResult[]> {
  return withEndpointInstances(SLUG, WIKIQUOTE_DEFAULT_BASE, (base) => {
    const origin = base === WIKIQUOTE_DEFAULT_BASE ? localizedOrigin(options?.language) : base;
    return searchAt(origin, query, options);
  });
}

async function health(): Promise<{ status: string; avgLatencyMs: number }> {
  return probeEndpointInstances(SLUG, WIKIQUOTE_DEFAULT_BASE, async (base) => {
    const origin = base === WIKIQUOTE_DEFAULT_BASE ? localizedOrigin("en") : base;
    const resp = await infobrokerFetch(
      `${origin}/w/api.php?action=query&list=search&srsearch=test&format=json&origin=*`,
      { providerSlug: SLUG }
    );
    return resp.ok;
  });
}

export const provider: Provider = {
  slug: SLUG,
  tier: "free_http",
  capabilities: ["quotations"],
  search,
  health,
};
