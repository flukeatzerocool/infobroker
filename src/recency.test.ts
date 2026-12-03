// @implements REQ-130 news-recency
// The news recency weight is relative (newest dated result in the batch), so a
// fixture never depends on the wall clock, and bounded at a 25% penalty, so it
// can reorder results but never remove one.
import { describe, expect, it } from "vitest";
import {
  DEFAULT_NEWS_HALF_LIFE_HOURS,
  RECENCY_FLOOR,
  newsRecencyMultipliers,
  recencyMultiplierForAgeHours,
} from "./recency.js";
import type { SearchResult } from "./types.js";

function row(published_date?: string): SearchResult {
  return { title: "t", url: `https://example.org/${published_date ?? "undated"}`, snippet: "s", published_date };
}

describe("news recency multipliers (REQ-130)", () => {
  it("halves the decay term every half-life and floors the multiplier", () => {
    const multipliers = newsRecencyMultipliers(
      [row("2026-01-10T00:00:00Z"), row("2026-01-07T00:00:00Z"), row("2026-01-04T00:00:00Z")],
      72,
    );
    expect(multipliers[0]).toBe(1);
    expect(multipliers[1]).toBeCloseTo(RECENCY_FLOOR + (1 - RECENCY_FLOOR) * 0.5, 10);
    expect(multipliers[2]).toBeCloseTo(RECENCY_FLOOR + (1 - RECENCY_FLOOR) * 0.25, 10);
    expect(Math.min(...multipliers)).toBeGreaterThanOrEqual(RECENCY_FLOOR);
  });

  it("leaves undated results unscaled", () => {
    const multipliers = newsRecencyMultipliers([row("2026-01-10T00:00:00Z"), row(undefined)], 72);
    expect(multipliers[1]).toBe(1);
  });

  it("returns no penalty when nothing is dated", () => {
    expect(newsRecencyMultipliers([row(), row()], 72)).toEqual([1, 1]);
  });

  it("ignores an invalid half-life rather than dividing by zero", () => {
    const rows = [row("2026-01-10T00:00:00Z"), row("2026-01-01T00:00:00Z")];
    expect(newsRecencyMultipliers(rows, 0)).toEqual([1, 1]);
    expect(newsRecencyMultipliers(rows, Number.NaN)).toEqual([1, 1]);
  });

  it("uses the shipped default half-life and is stable across calls", () => {
    const rows = [row("2026-01-10T00:00:00Z"), row("2026-01-08T00:00:00Z")];
    expect(newsRecencyMultipliers(rows)).toEqual(newsRecencyMultipliers(rows, DEFAULT_NEWS_HALF_LIFE_HOURS));
    expect(newsRecencyMultipliers(rows)).toEqual(newsRecencyMultipliers(rows));
  });
});

// @implements REQ-026k recency-sensitive
describe("absolute-age freshness multiplier (REQ-026k)", () => {
  it("returns 1 at age zero and halves the decay term every half-life", () => {
    expect(recencyMultiplierForAgeHours(0)).toBe(1);
    expect(recencyMultiplierForAgeHours(72)).toBeCloseTo(0.875, 10);
    expect(recencyMultiplierForAgeHours(720)).toBeCloseTo(0.7502, 4);
  });

  it("returns no penalty for an invalid or non-positive half-life", () => {
    expect(recencyMultiplierForAgeHours(72, 0)).toBe(1);
    expect(recencyMultiplierForAgeHours(72, Number.NaN)).toBe(1);
    expect(recencyMultiplierForAgeHours(72, -1)).toBe(1);
  });

  it("clamps a negative age to zero rather than boosting freshness", () => {
    expect(recencyMultiplierForAgeHours(-5)).toBe(1);
  });
});
