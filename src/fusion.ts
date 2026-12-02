// @implements REQ-139
// Opt-in quality fusion (REQ-139): reciprocal-rank fusion over several
// independent provider result lists, canonical-URL dedupe, near-duplicate
// suppression, and consensus provenance. Deterministic and offline; no network
// here.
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
}

/** REQ-139: at or above this Jaccard similarity a later result is a duplicate. */
export const NEAR_DUPLICATE_THRESHOLD = 0.8;
/**
 * REQ-139: a result needs at least this many distinct words (longer than two
 * characters) on both sides before it can be treated as a duplicate. Shared
 * boilerplate in two short entries is not evidence of the same document.
 */
export const MIN_DUPLICATE_TOKENS = 8;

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
 * REQ-139: suppress near-duplicates ahead of bounding. The consensus order is
 * preserved for every surviving result; a later result that restates an
 * earlier one (same body under a different URL) is dropped and its providers
 * move onto the survivor. Removing duplicates rather than penalizing every
 * similar result keeps a relevant document from being displaced by an ordinary
 * vocabulary neighbour.
 */
export function suppressNearDuplicates(results: FusedResult[]): FusedResult[] {
  const kept: FusedResult[] = [];
  for (const candidate of results) {
    const candidateTokens = tokens(`${candidate.title} ${candidate.snippet}`);
    const duplicate = kept.find((prior) => {
      if (candidateTokens.size < MIN_DUPLICATE_TOKENS) return false;
      if (tokens(`${prior.title} ${prior.snippet}`).size < MIN_DUPLICATE_TOKENS) return false;
      return similarity(candidate, prior) >= NEAR_DUPLICATE_THRESHOLD;
    });
    if (duplicate) {
      for (const provider of candidate.found_by) {
        if (!duplicate.found_by.includes(provider)) duplicate.found_by.push(provider);
      }
      continue;
    }
    kept.push({ ...candidate, found_by: [...candidate.found_by] });
  }
  return kept;
}

/** REQ-139: fuse groups, suppress near-duplicates, then bound the response. */
export function fuseResults(groups: FusionGroup[], options: FusionOptions = {}): FusedResult[] {
  const fused = reciprocalRankFusion(groups, options.k ?? 60);
  return suppressNearDuplicates(fused).slice(0, options.maxResults ?? fused.length);
}
