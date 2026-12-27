// @implements REQ-020 REQ-020b REQ-024b
import { loadHtml, USER_AGENT } from "../lib/html.js";
import type { SearchResult, SearchOptions, Provider } from "../types.js";
import { normalize } from "../normalizer.js";
import { RetryableError, BotChallengeError, ParseError } from "../retry.js";
import { retryAfterFromResponse } from "../lib/retry-after.js";
import { infobrokerFetch } from "../http.js";

const DDG_URL = "https://html.duckduckgo.com/html/";
const DDG_LITE_URL = "https://lite.duckduckgo.com/lite/";
const SUGGEST_URL = "https://duckduckgo.com/ac/";

const BROWSER_HEADERS = {
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Cache-Control": "no-cache",
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "none",
  "Upgrade-Insecure-Requests": "1",
  "User-Agent": USER_AGENT,
};

const CHALLENGE_RE = /anomaly-modal|challenge-form|bots use duckduckgo too|if this persists/i;
const NO_RESULTS_RE = /no results found|no results\./i;

function parseMainResults(html: string, maxResults: number): SearchResult[] {
  const $ = loadHtml(html);
  const raw: Array<Record<string, unknown>> = [];
  $(".result").each((_i, el) => {
    if (raw.length >= maxResults) return false;
    const titleEl = $(el).find(".result__title a.result__a");
    const snippetEl = $(el).find(".result__snippet");
    const urlEl = $(el).find(".result__url");
    const title = titleEl.text().trim();
    const href = titleEl.attr("href") || "";
    let resultUrl = urlEl.text().trim();
    if (!resultUrl && href) {
      try {
        const parsed = new URL(href, "https://duckduckgo.com");
        resultUrl = parsed.searchParams.get("uddg") || href;
      } catch {
        resultUrl = href;
      }
    }
    if (resultUrl.startsWith("//")) resultUrl = "https:" + resultUrl;
    const snippet = snippetEl.text().trim();
    if (title && resultUrl) raw.push({ title, url: resultUrl, snippet });
  });
  return normalize(raw, "duckduckgo");
}

function parseLiteResults(html: string, maxResults: number): SearchResult[] {
  const $ = loadHtml(html);
  const raw: Array<Record<string, unknown>> = [];
  $("a.result-link").each((_i, el) => {
    if (raw.length >= maxResults) return false;
    const title = $(el).text().trim();
    let href = $(el).attr("href") || "";
    if (href.startsWith("//")) href = "https:" + href;
    const row = $(el).closest("tr");
    const snippet = row.find(".result-snippet").text().trim();
    if (title && href) raw.push({ title, url: href, snippet });
  });
  return normalize(raw, "duckduckgo");
}

async function fetchHtml(url: string, options?: SearchOptions): Promise<{ html: string; status: number }> {
  const resp = await infobrokerFetch(url, {
    providerSlug: "duckduckgo",
    headers: BROWSER_HEADERS,
    signal: options?.signal,
  });
  if (resp.status === 202) {
    throw new BotChallengeError("DuckDuckGo returned an anti-bot challenge (HTTP 202)");
  }
  if (!resp.ok) {
    throw new RetryableError(`DuckDuckGo returned HTTP ${resp.status}`, resp.status, retryAfterFromResponse(resp));
  }
  return { html: await resp.text(), status: resp.status };
}

async function search(query: string, options?: SearchOptions): Promise<SearchResult[]> {
  const maxResults = options?.max_results ?? 10;
  const safeSearch = options?.safe_search === "strict" ? "3" : options?.safe_search === "off" ? "0" : "1";
  const region = options?.region ?? "us-en";
  const timeRange = options?.time_range ? `&df=${mapTimeRange(options.time_range)}` : "";
  const params = new URLSearchParams({ q: query, kl: region, kp: safeSearch });
  const mainUrl = `${DDG_URL}?${params.toString()}${timeRange}`;
  const liteParams = new URLSearchParams({ q: query, kl: region, kp: safeSearch });
  const liteUrl = `${DDG_LITE_URL}?${liteParams.toString()}${timeRange}`;

  try {
    const { html } = await fetchHtml(mainUrl, options);
    if (CHALLENGE_RE.test(html)) {
      throw new BotChallengeError("DuckDuckGo returned an anti-bot challenge page");
    }
    const parsed = parseMainResults(html, maxResults);
    if (parsed.length > 0) return parsed;
    if (NO_RESULTS_RE.test(html)) return [];
    throw new ParseError("DuckDuckGo returned no parseable results or explicit no-results marker");
  } catch (error) {
    if (error instanceof RetryableError) throw error;
    if (!(error instanceof BotChallengeError) && !(error instanceof ParseError)) throw error;
    const { html } = await fetchHtml(liteUrl, options);
    if (CHALLENGE_RE.test(html)) {
      throw new BotChallengeError("DuckDuckGo Lite returned an anti-bot challenge page");
    }
    const parsed = parseLiteResults(html, maxResults);
    if (parsed.length > 0) return parsed;
    if (NO_RESULTS_RE.test(html)) return [];
    throw new ParseError("DuckDuckGo Lite returned no parseable results or explicit no-results marker");
  }
}

async function suggest(query: string): Promise<string[]> {
  const resp = await infobrokerFetch(`${SUGGEST_URL}?q=${encodeURIComponent(query)}&type=list`, {
    providerSlug: "duckduckgo",
    headers: BROWSER_HEADERS,
  });
  if (!resp.ok) return [];
  const data = (await resp.json()) as [string, string[]];
  return Array.isArray(data) && Array.isArray(data[1]) ? data[1] : [];
}

async function health(): Promise<{ status: string; avgLatencyMs: number }> {
  const start = Date.now();
  try {
    const resp = await infobrokerFetch(`${DDG_URL}?q=test`, {
      providerSlug: "duckduckgo",
      headers: BROWSER_HEADERS,
    });
    const elapsed = Date.now() - start;
    if (resp.status === 202) return { status: "degraded", avgLatencyMs: elapsed };
    if (!resp.ok) return { status: "degraded", avgLatencyMs: elapsed };
    const html = await resp.text();
    if (CHALLENGE_RE.test(html)) return { status: "degraded", avgLatencyMs: elapsed };
    const parsed = parseMainResults(html, 1);
    if (parsed.length > 0 || NO_RESULTS_RE.test(html)) {
      return { status: "active", avgLatencyMs: elapsed };
    }
    return { status: "degraded", avgLatencyMs: elapsed };
  } catch {
    return { status: "inactive", avgLatencyMs: Date.now() - start };
  }
}

function mapTimeRange(range: string): string {
  const map: Record<string, string> = { day: "d", week: "w", month: "m", year: "y" };
  return map[range] || "";
}

export const provider: Provider = {
  slug: "duckduckgo",
  tier: "builtin",
  capabilities: ["web_search"],
  search,
  suggest,
  health,
};
