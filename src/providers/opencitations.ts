// @implements REQ-003 REQ-011 REQ-020 REQ-031b REQ-070 REQ-071
// OpenCitations Index REST API v2: a keyless CC0 citation graph. The adapter
// resolves a DOI to its citing works and references. It is configured as a
// `citation` capability outside every dispatch chain, so a text query never
// selects it; the snowball expansion uses `citationList` for a DOI seed.
import type { SearchResult, Provider, SearchOptions } from "../types.js";
import { normalize } from "../normalizer.js";
import { RetryableError } from "../retry.js";
import { infobrokerFetch } from "../http.js";
import { probeEndpointInstances, withEndpointInstances } from "../endpoint-instances.js";

export const OC_DEFAULT_BASE = "https://api.opencitations.net/index/v2";
export type CitationRelation = "citations" | "references";

// The same seed shape `detectSeed` uses, declared locally to avoid importing
// snowball.ts (which imports this module) and creating a cycle.
const DOI_RE = /\b(10\.\d{4,9}\/[-._;()/:a-z0-9]+)\b/i;

interface OpenCitationsRow {
  citing?: string;
  cited?: string;
  creation?: string;
}

interface ResolvedIdentifier {
  url: string;
  doi?: string;
  pmid?: string;
}

/**
 * Each `citing`/`cited` value is a whitespace- or semicolon-separated list of
 * `omid:`/`doi:`/`pmid:` identifiers, each optionally prefixed with
 * `[index name] =>`. Strip the prefixes, then prefer the first DOI (resolvable
 * at doi.org), otherwise the first PMID (resolvable at PubMed). A row with
 * neither is skipped.
 */
function resolveIdentifier(value: string): ResolvedIdentifier | null {
  const tokens = value
    .replace(/\[[^\]]*\]\s*=>\s*/g, " ")
    .split(/[\s;]+/)
    .filter((token) => token.length > 0);

  const doi = tokens.find((token) => token.startsWith("doi:"))?.slice(4);
  if (doi) return { url: `https://doi.org/${doi}`, doi };

  const pmid = tokens.find((token) => token.startsWith("pmid:"))?.slice(5);
  if (pmid) return { url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`, pmid };

  return null;
}

function publishedDate(row: OpenCitationsRow): string | undefined {
  const created = row.creation;
  if (typeof created !== "string" || created.length === 0) return undefined;
  const date = created.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined;
}

async function citationListAt(
  base: string,
  doi: string,
  relation: CitationRelation,
  signal?: AbortSignal
): Promise<SearchResult[]> {
  // `encodeURI` keeps the DOI's slashes literal so the path matches the
  // documented `/citations/doi:<doi>` shape.
  const url = `${base}/${relation}/doi:${encodeURI(doi)}`;
  const resp = await infobrokerFetch(url, { providerSlug: "opencitations", signal });
  if (!resp.ok) throw new RetryableError(`OpenCitations returned HTTP ${resp.status}`, resp.status);

  const data = (await resp.json()) as unknown;
  const rows = Array.isArray(data) ? (data as OpenCitationsRow[]) : [];

  const raw: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const value = relation === "citations" ? row.citing : row.cited;
    if (typeof value !== "string") continue;
    const identifier = resolveIdentifier(value);
    if (!identifier) continue;

    const date = publishedDate(row);
    raw.push({
      title: "(untitled)",
      url: identifier.url,
      snippet: "OpenCitations citation record",
      source_type: "academic",
      ...(date ? { published_date: date } : {}),
      ...(identifier.doi ? { doi: identifier.doi } : {}),
      attribution: "OpenCitations",
      license: "CC0-1.0",
      license_url: "https://opencitations.net/",
    });
  }

  return normalize(raw, "opencitations");
}

/** Fetch one citation relation for a DOI through the configured instances. */
export async function citationList(
  doi: string,
  relation: CitationRelation,
  signal?: AbortSignal
): Promise<SearchResult[]> {
  return withEndpointInstances("opencitations", OC_DEFAULT_BASE, (base) =>
    citationListAt(base, doi, relation, signal)
  );
}

async function health(): Promise<{ status: string; avgLatencyMs: number }> {
  return probeEndpointInstances("opencitations", OC_DEFAULT_BASE, async (base) => {
    const resp = await infobrokerFetch(`${base}/citation-count/doi:10.1108/jd-12-2013-0166`, {
      providerSlug: "opencitations",
    });
    return resp.ok;
  });
}

async function search(query: string, options?: SearchOptions): Promise<SearchResult[]> {
  const match = query.trim().match(DOI_RE);
  if (!match) return [];
  const doi = match[1]!;

  const [citations, references] = await Promise.all([
    citationList(doi, "citations", options?.signal),
    citationList(doi, "references", options?.signal),
  ]);

  const seen = new Set<string>();
  const merged: SearchResult[] = [];
  for (const result of [...citations, ...references]) {
    if (seen.has(result.url)) continue;
    seen.add(result.url);
    merged.push(result);
  }
  return merged.slice(0, options?.max_results ?? 10);
}

export const provider: Provider = {
  slug: "opencitations",
  tier: "free_http",
  capabilities: ["citation"],
  search,
  health,
};
