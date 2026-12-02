// @implements REQ-020 REQ-070 REQ-071
import type { SearchResult, Provider, SearchOptions } from "../types.js";
import { normalize } from "../normalizer.js";
import { RetryableError, ParseError } from "../retry.js";
import { infobrokerFetch } from "../http.js";
import { getEnvVar } from "../config.js";

const DOAJ_DEFAULT_BASE = "https://doaj.org/api/v4";

/**
 * REQ-011: the DOAJ endpoint is a deployment concern. The override moves the
 * whole API base (search and health) with one value; an unset, empty or
 * whitespace value keeps the shipped origin.
 */
export function doajBaseUrl(): string {
  const override = getEnvVar("doaj", "_URL")?.trim();
  if (!override) return DOAJ_DEFAULT_BASE;
  return override.replace(/\/+$/, "");
}

// Elasticsearch query-string reserved characters. Escape them on the raw query
// before the escaped string is percent-encoded into the path segment.
function escapeDoajQuery(query: string): string {
  return query.replace(/[\\"\[\]{}()~^:]/g, (char) => `\\${char}`);
}

interface DoajBibjson {
  title?: string;
  year?: string | number;
  abstract?: string;
  author?: Array<{ name?: string }>;
  journal?: { title?: string };
  identifier?: Array<{ type?: string; id?: string }>;
  link?: Array<{ url?: string }>;
}

async function search(query: string, options?: SearchOptions): Promise<SearchResult[]> {
  const perPage = Math.min(Math.max(options?.max_results ?? 10, 1), 50);
  const escaped = escapeDoajQuery(query);
  const params = new URLSearchParams({
    page: String(options?.page ?? 1),
    pageSize: String(perPage),
  });

  const url = `${doajBaseUrl()}/search/articles/${encodeURIComponent(escaped)}?${params.toString()}`;
  const resp = await infobrokerFetch(url, {
    providerSlug: "doaj",
    signal: options?.signal,
  });

  // A deterministic 400 is a parse failure, not a transient one: record it as
  // parse so the circuit does not bench the provider as a timeout.
  if (resp.status === 400) {
    throw new ParseError("DOAJ rejected the query syntax (HTTP 400)");
  }
  if (!resp.ok) throw new RetryableError(`DOAJ returned HTTP ${resp.status}`, resp.status);

  const data = (await resp.json()) as {
    total?: number;
    results?: Array<{ bibjson?: DoajBibjson }>;
  };

  const total = data.total ?? 0;
  const raw: Array<Record<string, unknown>> = [];
  for (const entry of data.results ?? []) {
    const item = entry.bibjson;
    if (!item) continue;

    const doi = (item.identifier ?? []).find(
      (identifier) => identifier.type === "doi" && typeof identifier.id === "string" && identifier.id.trim()
    )?.id?.trim();
    const link = (item.link ?? []).map((l) => l.url).find((u): u is string => typeof u === "string" && u.length > 0);
    const url = link ?? (doi ? `https://doi.org/${doi}` : undefined);
    if (!url) continue;

    const authors = (item.author ?? [])
      .map((author) => author?.name ?? "")
      .filter(Boolean);
    const venue = item.journal?.title;
    const year = item.year !== undefined ? String(item.year) : undefined;
    const snippet = [venue, year].filter(Boolean).join(" · ");

    raw.push({
      title: item.title || "(untitled)",
      url,
      snippet,
      published_date: year,
      source_type: "academic",
      ...(authors.length > 0 ? { authors } : {}),
      ...(venue ? { venue } : {}),
      ...(doi ? { doi } : {}),
    });
  }

  const results = normalize(raw, "doaj");
  // REQ-020: report the provider's total match count alongside its page.
  for (const result of results) result.total_results = total;
  return results;
}

async function health(): Promise<{ status: string; avgLatencyMs: number }> {
  const start = Date.now();
  try {
    const resp = await infobrokerFetch(`${doajBaseUrl()}/search/articles/test?pageSize=1`, {
      providerSlug: "doaj",
    });
    const elapsed = Date.now() - start;
    if (resp.ok) return { status: "active", avgLatencyMs: elapsed };
    return { status: "degraded", avgLatencyMs: elapsed };
  } catch {
    return { status: "inactive", avgLatencyMs: Date.now() - start };
  }
}

export const provider: Provider = {
  slug: "doaj",
  tier: "free_http",
  capabilities: ["academic"],
  search,
  health,
};
