// @implements REQ-020 REQ-024b
// Marginalia API v2 is the documented JSON surface; the HTML parser stays as a
// fallback. The public key is rate-limited and shared, so a 429/503 falls back.
import * as cheerio from "cheerio";
import type { SearchResult, Provider, SearchOptions } from "../types.js";
import { normalize } from "../normalizer.js";
import { RetryableError, BotChallengeError } from "../retry.js";
import { infobrokerFetch } from "../http.js";
import { getEnvVar } from "../config.js";

const MARGINALIA_URL = "https://marginalia-search.com/search";
const MARGINALIA_API = "https://api2.marginalia-search.com/search";

async function searchJson(query: string, options?: SearchOptions): Promise<SearchResult[] | null> {
  const params = new URLSearchParams({ query, count: String(options?.max_results ?? 10) });
  const key = getEnvVar("marginalia", "_API_KEY") || "public";
  const resp = await infobrokerFetch(`${MARGINALIA_API}?${params.toString()}`, {
    providerSlug: "marginalia",
    signal: options?.signal,
    headers: { "API-Key": key },
  });
  // REQ-038: a rate limit is a provider failure. Falling back to the HTML
  // surface would re-hit the same provider and leave it unbenched, so the error
  // goes to the attempt path that opens the circuit.
  if (resp.status === 429) {
    throw new RetryableError(`Marginalia returned HTTP ${resp.status}`, resp.status);
  }
  // A 5xx on the API host does not imply the separate site host is down, so the
  // HTML surface remains a fallback for it. Only the rate limit is decisive.
  if (!resp.ok) return null;
  let data: { results?: Array<{ url?: string; title?: string; description?: string }> };
  try {
    data = (await resp.json()) as typeof data;
  } catch {
    // Not JSON: the caller falls back to the HTML surface.
    return null;
  }
  if (!Array.isArray(data.results)) return null;
  const raw = data.results.slice(0, options?.max_results ?? 10).map((row) => ({
    title: row.title || "",
    url: row.url || "",
    snippet: row.description || "",
  }));
  return normalize(raw, "marginalia");
}

async function searchHtml(query: string, options?: SearchOptions): Promise<SearchResult[]> {
  const params = new URLSearchParams({ query, profile: "default" });

  const resp = await infobrokerFetch(`${MARGINALIA_URL}?${params.toString()}`, { providerSlug: "marginalia", signal: options?.signal });

  if (!resp.ok) throw new RetryableError(`Marginalia returned HTTP ${resp.status}`, resp.status);

  const html = await resp.text();
  const $ = cheerio.load(html);

  // Current Tailwind layout: no `.result` container. The title is an
  // `h2 > a[rel="noopener noreferrer"]`; the snippet is the first
  // `div.overflow-auto p` inside the result's `div.flex.flex-col.grow` column.
  const raw: Array<Record<string, unknown>> = [];
  $("h2 a[rel='noopener noreferrer']").each((_i, el) => {
    if (raw.length >= 10) return false;
    const title = $(el).text().trim();
    const link = $(el).attr("href") || "";
    if (!title || !/^https?:\/\//i.test(link)) return;
    const column = $(el).closest("div.flex.flex-col.grow");
    const snippet = column.find("div.overflow-auto p").first().text().trim();
    raw.push({ title, url: link, snippet });
  });

  // A bot-activity interstitial is HTTP 200 with no results. Reporting it as
  // "zero results" hides the cause and skips the cooldown, so treat it as a
  // challenge (REQ-021f) instead.
  if (raw.length === 0 && /aggressive bot activity|Please wait for \d+ second/i.test(html)) {
    throw new BotChallengeError("Marginalia returned a bot-activity interstitial");
  }

  return normalize(raw, "marginalia");
}

async function search(query: string, options?: SearchOptions): Promise<SearchResult[]> {
  try {
    const json = await searchJson(query, options);
    if (json !== null) return json;
  } catch (error) {
    // A benching failure must reach the caller; only an unusable JSON surface
    // falls through to the HTML parser.
    if (error instanceof RetryableError) throw error;
    // Any other failure is best-effort: the HTML parser remains the fallback.
  }
  return searchHtml(query, options);
}

async function health(): Promise<{ status: string; avgLatencyMs: number }> {
  const start = Date.now();
  try {
    const resp = await infobrokerFetch(`${MARGINALIA_URL}?query=test&profile=default`, { providerSlug: "marginalia" });
    const elapsed = Date.now() - start;
    if (resp.ok) return { status: "active", avgLatencyMs: elapsed };
    return { status: "degraded", avgLatencyMs: elapsed };
  } catch {
    return { status: "inactive", avgLatencyMs: Date.now() - start };
  }
}

export const provider: Provider = {
  slug: "marginalia",
  tier: "builtin",
  capabilities: ["web_search"],
  search,
  health,
};
