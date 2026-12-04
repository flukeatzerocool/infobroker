// @implements REQ-003 REQ-011 REQ-020 REQ-031b REQ-070 REQ-071
// Open Library Search API: a keyless, metadata-only book catalogue. Only the
// search surface is read — no work text, cover, or full-text endpoint — because
// the Internet Archive asserts no new rights over the database but warns that
// existing rights may apply to some contributions. The adapter preserves the
// work URL, the identifying attribution, and the licence pointer on every
// record.
import type { SearchResult, Provider, SearchOptions } from "../types.js";
import { normalize } from "../normalizer.js";
import { RetryableError } from "../retry.js";
import { infobrokerFetch } from "../http.js";
import { endpointInstances, probeEndpointInstances, withEndpointInstances } from "../endpoint-instances.js";

export const OPEN_LIBRARY_DEFAULT_BASE = "https://openlibrary.org";

// REQ-011: the whole API origin is a deployment concern. An unset, empty or
// whitespace override keeps the shipped origin; a comma-separated list tries
// each instance in order.
export function openLibraryBaseUrl(): string {
  return endpointInstances("open_library", OPEN_LIBRARY_DEFAULT_BASE)[0]!;
}

interface OpenLibraryDoc {
  key?: string;
  title?: string;
  author_name?: string[];
  first_publish_year?: number | string;
  edition_count?: number | string;
  publisher?: string[];
  isbn?: string[];
  language?: string[];
}

// A work key is either a returned path (`/works/OL...W`) or a bare identifier
// (`OL...W`). Anything else cannot be resolved to a work page and is dropped.
function workUrl(key: string | undefined, base: string): string | undefined {
  if (!key) return undefined;
  if (key.startsWith("/")) return `${base}${key}`;
  if (/^OL[0-9A-Z]+W$/.test(key)) return `${base}/works/${key}`;
  return undefined;
}

async function searchAt(base: string, query: string, options?: SearchOptions): Promise<SearchResult[]> {
  const limit = Math.min(Math.max(options?.max_results ?? 10, 1), 50);
  const params = new URLSearchParams({
    q: query,
    page: String(options?.page ?? 1),
    limit: String(limit),
    fields: "key,title,author_name,first_publish_year,edition_count,publisher,isbn,language",
  });
  if (options?.language) params.set("lang", options.language);

  const resp = await infobrokerFetch(`${base}/search.json?${params.toString()}`, {
    providerSlug: "open_library",
    signal: options?.signal,
  });
  if (!resp.ok) throw new RetryableError(`Open Library returned HTTP ${resp.status}`, resp.status);

  const data = (await resp.json()) as { numFound?: number; docs?: OpenLibraryDoc[] };
  const numFound = data.numFound ?? 0;

  const raw: Array<Record<string, unknown>> = [];
  for (const doc of data.docs ?? []) {
    const url = workUrl(doc.key, base);
    if (!url) continue;

    const authors = (doc.author_name ?? []).filter((name): name is string => typeof name === "string" && name.length > 0);
    const year = doc.first_publish_year !== undefined ? String(doc.first_publish_year) : undefined;
    const editions = doc.edition_count !== undefined ? `${doc.edition_count} editions` : undefined;
    const publisher = (doc.publisher ?? []).find((name): name is string => typeof name === "string" && name.length > 0);
    const isbn = (doc.isbn ?? []).find((value): value is string => typeof value === "string" && value.length > 0);

    const snippet = [
      authors.length > 0 ? `by ${authors.join(", ")}` : "",
      year ? `first published ${year}` : "",
      editions ?? "",
      publisher ?? "",
      isbn ? `ISBN ${isbn}` : "",
    ]
      .filter(Boolean)
      .join(" · ")
      .slice(0, 500);

    raw.push({
      title: doc.title || "(untitled)",
      url,
      snippet,
      ...(year ? { published_date: year } : {}),
      ...(authors.length > 0 ? { authors } : {}),
      ...(publisher ? { venue: publisher } : {}),
      source_type: "book",
      attribution: "Open Library",
      license: "Open Library data (see terms)",
      license_url: "https://openlibrary.org/developers/licensing",
    });
  }

  const results = normalize(raw, "open_library");
  // REQ-020: report the provider's total match count alongside its page.
  for (const result of results) result.total_results = numFound;
  return results;
}

async function search(query: string, options?: SearchOptions): Promise<SearchResult[]> {
  return withEndpointInstances("open_library", OPEN_LIBRARY_DEFAULT_BASE, (base) =>
    searchAt(base, query, options)
  );
}

async function health(): Promise<{ status: string; avgLatencyMs: number }> {
  return probeEndpointInstances("open_library", OPEN_LIBRARY_DEFAULT_BASE, async (base) => {
    const resp = await infobrokerFetch(`${base}/search.json?q=test&limit=1&fields=key`, {
      providerSlug: "open_library",
    });
    return resp.ok;
  });
}

export const provider: Provider = {
  slug: "open_library",
  tier: "free_http",
  capabilities: ["books"],
  search,
  health,
};
