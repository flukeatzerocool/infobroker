// @implements REQ-139 rrf-consensus
// @implements REQ-139 canonical-dedupe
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

  it("MMR keeps a diverse second result over a near duplicate", () => {
    const near = { ...result("https://x/dup"), title: "same words here", snippet: "same words here" };
    const diverse = { ...result("https://x/other"), title: "different topic entirely", snippet: "different topic entirely" };
    const fused = fuseResults(
      [{ provider: "a", results: [result("https://x/top", "same words here"), near, diverse] }],
      { maxResults: 2, lambda: 0.5 },
    );
    expect(fused.map((entry) => entry.url)).toContain("https://x/other");
  });

  it("keeps a relevant but slightly similar result over an irrelevant one", () => {
    // REQ-139: at the shipped 0.7 setting, relevance must still dominate. The
    // three ranks give fused scores 1/61, 1/62 and 1/63, and the relevant result
    // shares three of four tokens with the top pick.
    const top = result("https://x/top", "heat pump efficiency");
    const relevant = result("https://x/relevant", "heat pump efficiency ratings");
    const irrelevant = result("https://x/irrelevant", "unrelated topic words");
    const fused = fuseResults([{ provider: "a", results: [top, relevant, irrelevant] }], {
      maxResults: 2,
      lambda: 0.7,
    });
    expect(fused.map((entry) => entry.url)).toEqual(["https://x/top", "https://x/relevant"]);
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
