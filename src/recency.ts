// @implements REQ-130
// News recency weighting. The factor is bounded and relative: every age is
// measured from the newest dated result in the same batch, so a fixture never
// depends on the wall clock, and the multiplier floors at 0.75 — recency may
// reorder results but never removes one.
import type { SearchResult } from "./types.js";

export const DEFAULT_NEWS_HALF_LIFE_HOURS = 72;
/** The smallest multiplier a result can receive: a 25% maximum penalty. */
export const RECENCY_FLOOR = 0.75;

const HOUR_MS = 3_600_000;

function publishedMs(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * One multiplier per result, in input order:
 * `0.75 + 0.25 * 0.5 ** (ageHours / halfLifeHours)`.
 * Undated results take 1, so they are never penalised relative to each other;
 * ties keep the ordering weight's own stable order.
 */
export function newsRecencyMultipliers(
  results: SearchResult[],
  halfLifeHours: number = DEFAULT_NEWS_HALF_LIFE_HOURS,
): number[] {
  const ages = results.map((result) => publishedMs(result.published_date));
  const dated = ages.filter((value): value is number => value !== undefined);
  if (dated.length === 0 || !Number.isFinite(halfLifeHours) || halfLifeHours <= 0) {
    return results.map(() => 1);
  }
  const newest = Math.max(...dated);
  return ages.map((value) => {
    if (value === undefined) return 1;
    const ageHours = Math.max(0, newest - value) / HOUR_MS;
    const factor = 0.5 ** (ageHours / halfLifeHours);
    return RECENCY_FLOOR + (1 - RECENCY_FLOOR) * factor;
  });
}
