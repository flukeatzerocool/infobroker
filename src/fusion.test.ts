// @implements REQ-139 rrf-consensus
// @implements REQ-139 canonical-dedupe
// @implements REQ-139 near-duplicate-suppression
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { reciprocalRankFusion, fuseResults } from "./fusion.js";
import { scoreCase } from "./retrieval-benchmark.js";
import type { SearchResult } from "./types.js";

const result = (url: string, title = url): SearchResult => ({
  title,
  url,
  snippet: title,
  provider: "stub",
});

describe("quality fusion (REQ-139)", () => {
  it("RRF promotes consensus", () => {
    const fused = reciprocalRankFusion([
      { provider: "a", results: [result("https://x/unique-a"), result("https://x/shared")] },
      { provider: "b", results: [result("https://x/unique-b"), result("https://x/shared")] },
    ]);
    expect(fused[0]?.url).toBe("https://x/shared");
    expect(fused[0]?.found_by).toEqual(["a", "b"]);
  });

  it("dedupes a canonical URL and keeps every provider", () => {
    const fused = reciprocalRankFusion([
      { provider: "a", results: [result("https://Example.com/story/")] },
      { provider: "b", results: [result("https://example.com/story")] },
    ]);
    expect(fused).toHaveLength(1);
    expect(fused[0]?.found_by).toEqual(["a", "b"]);
  });

  it("suppresses a near-duplicate ahead of a relevant result", () => {
    const body =
      "The expanded heat pump subsidy programme covers air source and ground source installations with grants rising to seven thousand pounds from April";
    const top = { ...result("https://x/top"), title: "Heat pump subsidy programme expanded", snippet: body };
    const duplicate = { ...result("https://x/copy"), title: "Heat pump subsidy programme widens", snippet: body };
    const relevant = {
      ...result("https://x/relevant"),
      title: "Subsidy eligibility rules",
      snippet: "Households must meet income and insulation standards to claim the grant this winter",
    };
    const fused = fuseResults([{ provider: "a", results: [top, duplicate, relevant] }], { maxResults: 2 });
    expect(fused.map((entry) => entry.url)).toEqual(["https://x/top", "https://x/relevant"]);
  });

  it("merges provenance from a suppressed duplicate", () => {
    const body =
      "The expanded heat pump subsidy programme covers air source and ground source installations with grants rising to seven thousand pounds from April";
    const fused = fuseResults([
      { provider: "a", results: [{ ...result("https://x/alpha"), title: "Heat pump subsidy programme expanded", snippet: body }] },
      { provider: "b", results: [{ ...result("https://x/zcopy"), title: "Heat pump subsidy programme widens", snippet: body }] },
    ]);
    expect(fused).toHaveLength(1);
    expect(fused[0]?.found_by).toEqual(["a", "b"]);
  });

  it("keeps a relevant but slightly similar result over an irrelevant one", () => {
    // REQ-139: similarity alone never demotes. The three ranks give fused
    // scores 1/61, 1/62 and 1/63; the relevant result shares three of four
    // tokens with the top pick but sits below the 0.8 duplicate rule.
    const top = result("https://x/top", "heat pump efficiency");
    const relevant = result("https://x/relevant", "heat pump efficiency ratings");
    const irrelevant = result("https://x/irrelevant", "unrelated topic words");
    const fused = fuseResults([{ provider: "a", results: [top, relevant, irrelevant] }], { maxResults: 2 });
    expect(fused.map((entry) => entry.url)).toEqual(["https://x/top", "https://x/relevant"]);
  });

  it("does not suppress below the substance floor", () => {
    const short = result("https://x/one", "short words here");
    const twin = result("https://x/two", "short words here");
    const fused = fuseResults([{ provider: "a", results: [short, twin] }], { maxResults: 2 });
    expect(fused.map((entry) => entry.url)).toEqual(["https://x/one", "https://x/two"]);
  });

  it("does not regress the retrieval fixture relative to the fast list", () => {
    const fixture = JSON.parse(
      readFileSync(join(import.meta.dirname, "..", "test-fixtures", "retrieval", "queries.json"), "utf8"),
    ) as {
      k: number;
      queries: Array<{ results: SearchResult[]; judgments: Array<{ url: string; grade: number }> }>;
    };
    const config = JSON.parse(
      readFileSync(join(import.meta.dirname, "..", "config.json"), "utf8"),
    ) as { quality: { max_latency_ms: number } };
    let fastP = 0;
    let fastR = 0;
    let fusedP = 0;
    let fusedR = 0;
    const latencies: number[] = [];
    for (const testCase of fixture.queries) {
      const fast = scoreCase(testCase.results.map((entry) => entry.url), testCase.judgments, fixture.k);
      const started = performance.now();
      const fusedRows = fuseResults(
        [
          { provider: "a", results: testCase.results },
          { provider: "b", results: testCase.results },
        ],
        { maxResults: fixture.k },
      );
      latencies.push(performance.now() - started);
      const quality = scoreCase(fusedRows.map((entry) => entry.url), testCase.judgments, fixture.k);
      fastP += fast.precision_at_k;
      fastR += fast.recall_at_k;
      fusedP += quality.precision_at_k;
      fusedR += quality.recall_at_k;
    }
    const count = fixture.queries.length;
    expect(fusedP / count).toBeGreaterThanOrEqual(fastP / count - 0.001);
    expect(fusedR / count).toBeGreaterThanOrEqual(fastR / count - 0.001);
    const sorted = [...latencies].sort((a, b) => a - b);
    const p95 = sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
    expect(p95).toBeLessThan(config.quality.max_latency_ms);
  });
});
