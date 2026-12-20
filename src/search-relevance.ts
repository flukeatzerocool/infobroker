// @implements REQ-141 relevance-band
// Advisory relevance band for `search_web` results (REQ-141). Pure and local:
// it measures how many distinctive query tokens appear as whole words in the
// returned titles/snippets without reranking, dropping, or adding results.

export type RelevanceBand = "strong" | "moderate" | "weak" | "none";

export interface SearchRelevance {
  band: RelevanceBand;
  coverage: number;
  weak_count: number;
}

const RELEVANCE_STOPWORDS = new Set([
  "the", "a", "an", "of", "in", "on", "for", "to", "and", "or", "is", "are",
  "was", "were", "with", "by", "at", "from", "as", "that", "this", "these",
  "those", "it", "its",
]);

function tokens(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

function distinctiveTokens(query: string): Set<string> {
  const out = new Set<string>();
  for (const token of tokens(query)) {
    if (token.length < 3) continue;
    if (!/[a-z]/.test(token)) continue;
    if (RELEVANCE_STOPWORDS.has(token)) continue;
    out.add(token);
  }
  return out;
}

export function searchRelevance(
  query: string,
  results: ReadonlyArray<{ title?: string; snippet?: string }>,
): SearchRelevance {
  const distinctive = [...distinctiveTokens(query)];
  if (distinctive.length === 0) {
    return { band: "none", coverage: 0, weak_count: results.length };
  }
  const matched = new Set<string>();
  let weakCount = 0;
  for (const result of results) {
    const resultTokens = new Set(tokens(`${result.title ?? ""} ${result.snippet ?? ""}`));
    let resultMatched = 0;
    for (const token of distinctive) {
      if (!resultTokens.has(token)) continue;
      matched.add(token);
      resultMatched++;
    }
    if (resultMatched === 0) weakCount++;
  }
  const raw = matched.size / distinctive.length;
  const coverage = Math.round(raw * 10000) / 10000;
  const band: RelevanceBand =
    coverage >= 0.75 ? "strong" : coverage >= 0.5 ? "moderate" : coverage > 0 ? "weak" : "none";
  return { band, coverage, weak_count: weakCount };
}
