// @implements REQ-011
// Snowballing: for a DOI, arXiv ID or Semantic Scholar paper ID, expand the
// seed with its citations and references through the configured Semantic
// Scholar endpoint instances (REQ-011). Bounded to five each and reported as
// `meta.snowballed`.
import type { SearchResult } from "./types.js";
import { normalize } from "./normalizer.js";
import { RetryableError } from "./retry.js";
import { infobrokerFetch } from "./http.js";
import { withEndpointInstances } from "./endpoint-instances.js";
import { providerUsable } from "./config.js";
import { SS_DEFAULT_BASE } from "./providers/semantic_scholar.js";
import { citationList } from "./providers/opencitations.js";
const SNOWBALL_LIMIT = 5;
const FIELDS = "title,url,year,externalIds,abstract,authors,venue,citationCount";

export type SeedKind = "doi" | "arxiv" | "semantic_scholar";

export interface Seed {
  kind: SeedKind;
  id: string;
  paperId: string;
}

export function detectSeed(query: string): Seed | null {
  const text = query.trim();
  const doi = text.match(/\b(10\.\d{4,9}\/[-._;()/:a-z0-9]+)\b/i);
  if (doi) return { kind: "doi", id: doi[1]!, paperId: `DOI:${doi[1]!}` };
  const arxiv = text.match(/\barxiv[:/ ]\s*([0-9]{4}\.[0-9]{4,5}(?:v\d+)?)\b/i);
  if (arxiv) return { kind: "arxiv", id: arxiv[1]!, paperId: `ARXIV:${arxiv[1]!}` };
  const s2 = text.match(/^(?:s2:)?([0-9a-f]{40})$/i);
  if (s2) return { kind: "semantic_scholar", id: s2[1]!, paperId: s2[1]! };
  return null;
}

interface S2Paper {
  title?: string;
  url?: string;
  year?: number;
  venue?: string;
  abstract?: string;
  citationCount?: number;
  authors?: Array<{ name?: string }>;
  externalIds?: { DOI?: string };
}

interface S2ListResponse {
  data?: Array<{ citingPaper?: S2Paper; citedPaper?: S2Paper }>;
}

async function fetchListAt(
  base: string,
  paperId: string,
  relation: "citations" | "references",
  signal?: AbortSignal
): Promise<SearchResult[]> {
  const url = `${base}/paper/${encodeURIComponent(paperId)}/${relation}?fields=${FIELDS}&limit=${SNOWBALL_LIMIT}`;
  const resp = await infobrokerFetch(url, { providerSlug: "semantic_scholar", signal });
  if (!resp.ok) throw new RetryableError(`Semantic Scholar returned HTTP ${resp.status}`, resp.status);
  const data = (await resp.json()) as S2ListResponse;
  const papers = (data.data ?? [])
    .map((row) => (relation === "citations" ? row.citingPaper : row.citedPaper))
    .filter((paper): paper is S2Paper => Boolean(paper));
  const raw = papers.map((item) => ({
    title: item.title || "(untitled)",
    url: item.url || (item.externalIds?.DOI ? `https://doi.org/${item.externalIds.DOI}` : ""),
    snippet: item.abstract?.slice(0, 500) || [item.venue, item.year].filter(Boolean).join(" · "),
    published_date: item.year ? String(item.year) : undefined,
    source_type: "academic",
    ...(item.authors?.length ? { authors: item.authors.map((a) => a.name || "").filter(Boolean) } : {}),
    ...(item.venue ? { venue: item.venue } : {}),
    ...(item.externalIds?.DOI ? { doi: item.externalIds.DOI } : {}),
    ...(item.abstract ? { abstract: item.abstract.slice(0, 500) } : {}),
    ...(typeof item.citationCount === "number" ? { citation_count: item.citationCount } : {}),
  }));
  return normalize(raw, "semantic_scholar");
}

async function fetchList(
  paperId: string,
  relation: "citations" | "references",
  signal?: AbortSignal
): Promise<SearchResult[]> {
  return withEndpointInstances("semantic_scholar", SS_DEFAULT_BASE, (base) =>
    fetchListAt(base, paperId, relation, signal)
  );
}

export interface SnowballResult {
  results: SearchResult[];
  citations: number;
  references: number;
}

/** Keep the first result per URL so Semantic Scholar's richer record wins. */
function dedupeByUrl(results: SearchResult[]): SearchResult[] {
  const seen = new Set<string>();
  const merged: SearchResult[] = [];
  for (const result of results) {
    if (seen.has(result.url)) continue;
    seen.add(result.url);
    merged.push(result);
  }
  return merged;
}

export async function snowballFromSeed(query: string, signal?: AbortSignal): Promise<SnowballResult | null> {
  const seed = detectSeed(query);
  if (!seed) return null;

  // OpenCitations resolves a DOI, not a free-text or arXiv seed.
  const includeOpenCitations = seed.kind === "doi" && providerUsable("opencitations");
  const requests: Promise<SearchResult[]>[] = [
    fetchList(seed.paperId, "citations", signal),
    fetchList(seed.paperId, "references", signal),
  ];
  if (includeOpenCitations) {
    requests.push(citationList(seed.id, "citations", signal));
    requests.push(citationList(seed.id, "references", signal));
  }

  const settled = await Promise.allSettled(requests);
  const valueAt = (index: number): SearchResult[] =>
    settled[index]?.status === "fulfilled" ? settled[index].value : [];

  const citations = dedupeByUrl([...valueAt(0), ...(includeOpenCitations ? valueAt(2) : [])]).slice(0, SNOWBALL_LIMIT);
  const references = dedupeByUrl([...valueAt(1), ...(includeOpenCitations ? valueAt(3) : [])]).slice(0, SNOWBALL_LIMIT);
  return { results: [...citations, ...references], citations: citations.length, references: references.length };
}
