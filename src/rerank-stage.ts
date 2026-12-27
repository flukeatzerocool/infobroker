// @implements REQ-020n
// Second-stage relevance reranking (REQ-020n). Enabled by default in config.
// Reorders only the fused top-N of a result list with the in-process
// relevance model (REQ-103); every result outside that window keeps its
// existing order and no result is ever dropped. Pure and synchronous: no
// network, no filesystem, no hidden state.
import type { RerankConfig, RerankMode, SearchResult } from "./types.js";
import { rankDocs } from "./embed.js";

export type { RerankConfig, RerankMode };

export interface RerankOptions {
  top_n: number;
  mode: RerankMode;
}

function isKnownMode(mode: string): mode is RerankMode {
  return mode === "lexical" || mode === "embedding";
}

/**
 * Reorder `results` in place-free fashion: score the head of length `top_n`
 * with the relevance model selected by `mode`, emit the scored documents in
 * descending score (ties by original index), append every document the model
 * dropped, then append the untouched tail. Returns `results` unchanged when
 * there is nothing to reorder or when the mode is unavailable.
 */
export function rerankResults(query: string, results: SearchResult[], options: RerankOptions): SearchResult[] {
  const { top_n: topN, mode } = options;
  if (results.length <= 1 || !Number.isFinite(topN) || topN <= 1) return results;
  if (!isKnownMode(mode)) return results;

  const window = Math.min(Math.floor(topN), results.length);
  const head = results.slice(0, window);
  const tail = results.slice(window);

  const ranked = rankDocs(
    query,
    head.map((r) => `${r.title ?? ""} ${r.snippet ?? ""}`),
    mode === "embedding" ? "lsa" : "signed-hash-tfidf",
  );

  const seen = new Set<number>();
  const ordered: SearchResult[] = [];
  for (const { index } of ranked) {
    if (index < 0 || index >= head.length || seen.has(index)) continue;
    seen.add(index);
    ordered.push(head[index]);
  }
  // The model filters non-positive scores; keep those documents in their
  // original order rather than losing them.
  for (let index = 0; index < head.length; index++) {
    if (!seen.has(index)) ordered.push(head[index]);
  }

  return [...ordered, ...tail];
}
