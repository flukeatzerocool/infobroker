// @implements REQ-139
// Opt-in quality fusion (REQ-139): reciprocal-rank fusion over several
// independent provider result lists, canonical-URL dedupe, MMR diversity, and
// consensus provenance. Deterministic and offline; no network here.
import type { SearchResult } from "./types.js";
import { canonicalUrl } from "./source-family.js";

export interface FusionGroup {
  provider: string;
  results: SearchResult[];
}

export interface FusedResult extends SearchResult {
  /** Every provider whose list carried this document, in first-seen order. */
  found_by: string[];
  /** Reciprocal-rank fusion score; higher is better. */
  fusion_score: number;
}

export interface FusionOptions {
  /** RRF constant; 60 is the standard value. */
  k?: number;
  /** Maximum results to return. */
  maxResults?: number;
  /** MMR trade-off: 1 is pure relevance, 0 is pure diversity. */
  lambda?: number;
}

function tokens(text: string | undefined): Set<string> {
  return new Set(
    (text ?? "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length > 2),
  );
}

function similarity(a: SearchResult, b: SearchResult): number {
  const left = tokens(`${a.title} ${a.snippet}`);
  const right = tokens(`${b.title} ${b.snippet}`);
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared++;
  return shared / (left.size + right.size - shared);
}

/**
 * REQ-139: place a set of fused scores on a common 0..1 scale. Reciprocal-rank
 * scores cluster within a few percent of each other, so dividing by the maximum
 * would leave the relevance term almost constant and make `lambda` ineffective.
 * Min-max spreads the candidate set across the interval; a degenerate set (all
 * scores equal, or no scores) yields 0 for every candidate, so diversity alone
 * decides the order.
 */
function relevanceWeights(results: ReadonlyArray<FusedResult>): (result: FusedResult) => number {
  if (results.length === 0) return () => 0;
  let max = Number.NEGATIVE_INFINITY;
  let min = Number.POSITIVE_INFINITY;
  for (const result of results) {
    const score = Math.max(0, result.fusion_score);
    if (score > max) max = score;
    if (score < min) min = score;
  }
  const span = max - min;
  if (!Number.isFinite(span) || span <= 0) return () => 0;
  return (result: FusedResult): number => Math.min(Math.max(0, (result.fusion_score - min) / span), 1);
}

/**
 * REQ-139: fuse ranked lists by reciprocal rank. A document found by two
 * providers accumulates both contributions, so consensus rises above a
 * single provider's top hit. Canonical URLs collapse duplicates while keeping
 * every contributing provider in `found_by`.
 */
export function reciprocalRankFusion(groups: FusionGroup[], k = 60): FusedResult[] {
  const byKey = new Map<string, FusedResult>();
  for (const group of groups) {
    group.results.forEach((result, index) => {
      const key = canonicalUrl(result.url) || result.url || `${group.provider}:${index}`;
      const existing = byKey.get(key);
      const score = 1 / (k + index + 1);
      if (existing) {
        existing.fusion_score += score;
        if (!existing.found_by.includes(group.provider)) existing.found_by.push(group.provider);
        return;
      }
      byKey.set(key, {
        ...result,
        provider: result.provider ?? group.provider,
        found_by: [group.provider],
        fusion_score: score,
      });
    });
  }
  return [...byKey.values()].sort(
    (a, b) => b.fusion_score - a.fusion_score || String(a.url).localeCompare(String(b.url)),
  );
}

/**
 * REQ-139: maximal marginal relevance selection. Each pick maximizes
 * `lambda * relevance - (1 - lambda) * max similarity to an already picked
 * result`, so near-duplicate near-neighbours do not fill the response.
 */
export function mmrSelect(results: FusedResult[], maxResults: number, lambda = 0.7): FusedResult[] {
  if (results.length <= maxResults) return results;
  const pool = [...results];
  const relevanceOf = relevanceWeights(pool);
  const picked: FusedResult[] = [];
  while (pool.length > 0 && picked.length < maxResults) {
    let bestIndex = 0;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < pool.length; i++) {
      const candidate = pool[i]!;
      const maxSimilarity = picked.reduce((max, prior) => Math.max(max, similarity(candidate, prior)), 0);
      const score = lambda * relevanceOf(candidate) - (1 - lambda) * maxSimilarity;
      if (score > bestScore) {
        bestScore = score;
        bestIndex = i;
      }
    }
    picked.push(pool.splice(bestIndex, 1)[0]!);
  }
  return picked;
}

/** REQ-139: fuse groups, then bound with MMR diversity. */
export function fuseResults(groups: FusionGroup[], options: FusionOptions = {}): FusedResult[] {
  const fused = reciprocalRankFusion(groups, options.k ?? 60);
  return mmrSelect(fused, options.maxResults ?? fused.length, options.lambda ?? 0.7);
}
