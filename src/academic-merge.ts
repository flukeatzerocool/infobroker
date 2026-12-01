// @implements REQ-020a
// Academic fan-out (D-072): query the scholarly chain in parallel and merge by
// DOI, then arXiv ID, then title plus year before the shared reconciler runs.
import { reconcileResults } from "./dedup.js";
import type { SearchResult } from "./types.js";

export interface AcademicGroup {
  provider: string;
  results: SearchResult[];
}

function doiKey(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const match = value.match(/10\.\d{4,9}\/[-._;()/:a-z0-9]+/i);
  return match ? match[0].toLowerCase() : undefined;
}

function arxivKey(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const match = value.match(/arxiv\.org\/(?:abs|pdf)\/([^?#\s]+)/i) ?? value.match(/^arxiv:([^?#\s]+)/i);
  return match ? match[1]!.replace(/\.pdf$/i, "").toLowerCase() : undefined;
}

function titleYearKey(result: SearchResult): string | undefined {
  const title = result.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (title.length < 8) return undefined;
  const year = (result.published_date ?? "").match(/\b(\d{4})\b/)?.[1];
  return year ? `${title}|${year}` : undefined;
}

function keysOf(result: SearchResult): string[] {
  const keys: string[] = [];
  const doi = doiKey(result.doi) ?? doiKey(result.url);
  if (doi) keys.push(`doi:${doi}`);
  const arxiv = arxivKey(result.url) ?? arxivKey(result.doi);
  if (arxiv) keys.push(`arxiv:${arxiv}`);
  const titleYear = titleYearKey(result);
  if (titleYear) keys.push(`title:${titleYear}`);
  return keys;
}

function mergeInto(target: SearchResult, source: SearchResult): void {
  target.providers = [...new Set([...(target.providers ?? []), ...(source.providers ?? []), source.provider].filter((p): p is string => Boolean(p)))];
  for (const field of ["doi", "authors", "venue", "abstract", "citation_count"] as const) {
    if (target[field] === undefined && source[field] !== undefined) {
      // The fields share a union type only at assignment; the cast is local.
      (target as unknown as Record<string, unknown>)[field] = source[field];
    }
  }
}

// Merge the fan-out groups into one representative per work. The output is
// passed through the shared reconciler so snippet-level duplicates still
// collapse and the final order is the normal relevance order.
export function mergeAcademicGroups(query: string, groups: AcademicGroup[]): SearchResult[] {
  const byKey = new Map<string, SearchResult>();
  const ordered: SearchResult[] = [];

  for (const group of groups) {
    for (const result of group.results) {
      const keys = keysOf(result);
      const existing = keys.map((key) => byKey.get(key)).find((entry): entry is SearchResult => entry !== undefined);
      if (existing) {
        mergeInto(existing, { ...result, provider: group.provider });
        for (const key of keys) byKey.set(key, existing);
        continue;
      }
      const representative: SearchResult = {
        ...result,
        provider: result.provider ?? group.provider,
        providers: [...new Set([result.provider, group.provider].filter((p): p is string => Boolean(p)))],
      };
      ordered.push(representative);
      for (const key of keys) byKey.set(key, representative);
    }
  }

  return reconcileResults(ordered, query);
}

/** The bounded fan-out set: Semantic Scholar, OpenAlex and arXiv. */
export const ACADEMIC_FANOUT = ["semantic_scholar", "openalex", "arxiv"] as const;

export function academicFanoutSlugs(chain: string[]): string[] {
  return ACADEMIC_FANOUT.filter((slug) => chain.includes(slug));
}
