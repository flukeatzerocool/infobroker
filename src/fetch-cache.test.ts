// @implements REQ-021g cache-hit
// @implements REQ-021g stale-fallthrough
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cacheHitPayload, shouldAutoIndex, shouldUseKbCache } from "./fetch-cache.js";

describe("fetch cache freshness (REQ-021g)", () => {
  const now = 1_000_000_000;

  it("uses a fresh entry", () => {
    expect(shouldUseKbCache({ ingested_at: now - 1000 }, 60_000, now)).toBe(true);
  });

  it("falls through when the entry is stale", () => {
    expect(shouldUseKbCache({ ingested_at: now - 120_000 }, 60_000, now)).toBe(false);
  });

  it("does not cache when no entry exists", () => {
    expect(shouldUseKbCache(null, 60_000, now)).toBe(false);
    expect(shouldUseKbCache(undefined, 60_000, now)).toBe(false);
  });

  it("rejects a malformed timestamp", () => {
    expect(shouldUseKbCache({ ingested_at: Number.NaN }, 60_000, now)).toBe(false);
  });
});

describe("cache-hit truncation (REQ-004)", () => {
  it("passes a short page through unchanged", () => {
    const out = cacheHitPayload("short", 100);
    expect(out).toEqual({ snippet: "short", truncated: false });
  });

  it("writes the full page and reports output_path when clipped", () => {
    const text = "a".repeat(1000);
    const out = cacheHitPayload(text, 100);
    expect(out.truncated).toBe(true);
    expect(out.outputPath).toBeTruthy();
    expect(readFileSync(out.outputPath!, "utf8")).toBe(text);
    expect(out.snippet).toContain("truncated at 100 chars");
  });
});

// @implements REQ-021g fresh-bypass
describe("requested cache bypass (REQ-021g)", () => {
  const now = 1_000_000_000;

  it("fresh bypasses the cache", () => {
    expect(shouldUseKbCache({ ingested_at: now - 1000 }, 60_000, now, true)).toBe(false);
  });
});

// @implements REQ-021g error-page-no-store
describe("error pages are not content (REQ-021g)", () => {
  const fixture = JSON.parse(
    readFileSync(join(import.meta.dirname, "..", "test-fixtures", "fetch", "error-503.json"), "utf8"),
  ) as { body: string };

  it("error page is not auto-indexed", () => {
    expect(shouldAutoIndex(fixture.body)).toBe(false);
  });

  it("ordinary page content stays indexable", () => {
    expect(shouldAutoIndex("Battery range for electric vehicles depends on capacity.")).toBe(true);
  });
});
