// @implements REQ-020 REQ-024b
// Wiby exposes a documented JSON surface at /json/; the HTML parser stays as a
// fallback for the older/degraded markup.
import { loadHtml } from "../lib/html.js";
import type { SearchResult, Provider, SearchOptions } from "../types.js";
import { normalize } from "../normalizer.js";
import { RetryableError } from "../retry.js";
import { retryAfterFromResponse } from "../lib/retry-after.js";
import { infobrokerFetch } from "../http.js";

const WIBY_URL = "https://wiby.me/";
const WIBY_JSON_URL = "https://wiby.me/json/";

interface WibyJsonRow {
  URL?: string;
  Title?: string;
  Snippet?: string;
  Description?: string;
}

async function searchJson(query: string, signal?: AbortSignal): Promise<SearchResult[] | null> {
  const resp = await infobrokerFetch(`${WIBY_JSON_URL}?q=${encodeURIComponent(query)}`, {
    providerSlug: "wiby",
    signal,
    headers: { Accept: "application/json" },
  });
  if (resp.status === 429 || resp.status >= 500) {
    // REQ-038: Wiby serves both surfaces from one host, so a rate limit or a
    // server error here would be repeated by the HTML fallback. Surface it and
    // let the attempt path bench or retry the provider.
    throw new RetryableError(`Wiby JSON returned HTTP ${resp.status}`, resp.status, retryAfterFromResponse(resp));
  }
  if (!resp.ok) return null;
  let rows: WibyJsonRow[];
  try {
    rows = (await resp.json()) as WibyJsonRow[];
  } catch {
    // Not JSON: the caller falls back to the HTML surface.
    return null;
  }
  if (!Array.isArray(rows)) return null;
  const raw = rows.slice(0, 10).map((row) => ({
    title: row.Title || "",
    url: row.URL || "",
    snippet: row.Snippet || row.Description || "",
  }));
  return normalize(raw, "wiby");
}

async function searchHtml(query: string, signal?: AbortSignal): Promise<SearchResult[]> {
  const resp = await infobrokerFetch(`${WIBY_URL}?q=${encodeURIComponent(query)}`, { providerSlug: "wiby", signal });

  if (!resp.ok) throw new RetryableError(`Wiby returned HTTP ${resp.status}`, resp.status, retryAfterFromResponse(resp));

  const html = await resp.text();
  const $ = loadHtml(html);

  // Current markup: each result is a <blockquote> holding `a.tlink` (the
  // title and href), `p.url` (the display URL), and one plain <p> snippet.
  // Older markup used `a[rel='noopener']`, which now matches nothing.
  const raw: Array<Record<string, unknown>> = [];
  $("blockquote a.tlink").each((_i, el) => {
    if (raw.length >= 10) return false;
    const link = $(el).attr("href") || "";
    const title = $(el).text().trim();
    const block = $(el).closest("blockquote");
    const displayUrl = block.find("p.url").first().text().trim();
    const snippet = block.find("p").not(".url").first().text().trim();
    if (title && link) {
      raw.push({ title, url: displayUrl || link, snippet });
    }
  });

  return normalize(raw, "wiby");
}

async function search(query: string, options?: SearchOptions): Promise<SearchResult[]> {
  try {
    const json = await searchJson(query, options?.signal);
    if (json !== null) return json;
  } catch (error) {
    // A benching failure must reach the caller; only an unusable JSON surface
    // falls through to the HTML parser.
    if (error instanceof RetryableError) throw error;
    // Any other failure is best-effort: the HTML parser remains the fallback.
  }
  return searchHtml(query, options?.signal);
}

async function health(): Promise<{ status: string; avgLatencyMs: number }> {
  const start = Date.now();
  try {
    const resp = await infobrokerFetch(`${WIBY_JSON_URL}?q=test`, { providerSlug: "wiby" });
    const elapsed = Date.now() - start;
    if (!resp.ok) return { status: "degraded", avgLatencyMs: elapsed };
    try {
      const rows = (await resp.json()) as unknown;
      return Array.isArray(rows) && rows.length > 0
        ? { status: "active", avgLatencyMs: elapsed }
        : { status: "degraded", avgLatencyMs: elapsed };
    } catch {
      return { status: "degraded", avgLatencyMs: elapsed };
    }
  } catch {
    return { status: "inactive", avgLatencyMs: Date.now() - start };
  }
}

export const provider: Provider = {
  slug: "wiby",
  tier: "builtin",
  capabilities: ["web_search"],
  search,
  health,
};
