// @implements REQ-020n
// Second-stage reranking (REQ-020n): reorders only the fused top-N, preserves
// the tail and every result, is deterministic, and is a no-op when the mode is
// unavailable. The falsifiability check proves the measurement can detect a
// worse ordering, so a passing benchmark is evidence rather than arithmetic.
import { describe, expect, test } from "vitest";
import { rerankResults } from "./rerank-stage.js";
import { ndcgAtK, type RetrievalJudgment } from "./retrieval-benchmark.js";
import type { SearchResult } from "./types.js";

const QUERY = "tokio async runtime rust";

const RESULTS: SearchResult[] = [
  { title: "Gardening for beginners", url: "https://example.test/1", snippet: "how to plant tomatoes in spring soil" },
  { title: "Baking sourdough at home", url: "https://example.test/2", snippet: "flour water salt and a long proof" },
  {
    title: "Tokio: the async runtime for Rust",
    url: "https://example.test/3",
    snippet: "tokio is an asynchronous runtime for the rust programming language with async io and a task scheduler",
  },
  {
    title: "The Rust async book",
    url: "https://example.test/4",
    snippet: "asynchronous programming in rust using futures and the async await runtime",
  },
  { title: "Marathon training plan", url: "https://example.test/5", snippet: "weekly mileage and long runs" },
  {
    title: "Tokio task scheduler internals",
    url: "https://example.test/6",
    snippet: "the tokio runtime scheduler drives async tasks on a multi threaded executor in rust",
  },
  { title: "A history of the bicycle", url: "https://example.test/7", snippet: "wheels frames and the penny farthing" },
  {
    title: "Async Rust I/O",
    url: "https://example.test/8",
    snippet: "async io in rust built on the tokio runtime",
  },
  { title: "Weather patterns of the Pacific", url: "https://example.test/9", snippet: "el nino and trade winds" },
  { title: "Cooking with cast iron", url: "https://example.test/10", snippet: "seasoning and heat retention" },
];

const JUDGMENTS: RetrievalJudgment[] = [
  { url: "https://example.test/3", grade: 3 },
  { url: "https://example.test/4", grade: 2 },
  { url: "https://example.test/6", grade: 2 },
  { url: "https://example.test/8", grade: 1 },
];

const urls = (results: SearchResult[]): string[] => results.map((r) => r.url);

describe("rerankResults", () => {
  // @implements REQ-020n mode-lexical
  test("lexical mode reorders the fused top-n", () => {
    const out = rerankResults(QUERY, RESULTS, { top_n: 10, mode: "lexical" });
    expect(urls(out)).not.toEqual(urls(RESULTS));
    expect(JUDGMENTS.map((j) => j.url)).toContain(out[0].url);
    // Reordering is an improvement on the committed judgments, not a shuffle.
    expect(ndcgAtK(urls(out), JUDGMENTS, 10)).toBeGreaterThan(ndcgAtK(urls(RESULTS), JUDGMENTS, 10));
  });

  // @implements REQ-020n mode-embedding
  test("embedding mode reorders the fused top-n", () => {
    const out = rerankResults(QUERY, RESULTS, { top_n: 10, mode: "embedding" });
    expect(urls(out)).not.toEqual(urls(RESULTS));
    expect(ndcgAtK(urls(out), JUDGMENTS, 10)).toBeGreaterThan(ndcgAtK(urls(RESULTS), JUDGMENTS, 10));
  });

  // @implements REQ-020n mode-unavailable
  test("unavailable mode leaves the fused order unchanged", () => {
    const out = rerankResults(QUERY, RESULTS, { top_n: 10, mode: "cross-encoder" as never });
    expect(urls(out)).toEqual(urls(RESULTS));
    expect(out).toBe(RESULTS);
  });

  test("keeps every input result exactly once", () => {
    for (const mode of ["lexical", "embedding"] as const) {
      const out = rerankResults(QUERY, RESULTS, { top_n: 4, mode });
      expect(out).toHaveLength(RESULTS.length);
      expect(new Set(urls(out)).size).toBe(RESULTS.length);
      expect([...urls(out)].sort()).toEqual([...urls(RESULTS)].sort());
    }
  });

  test("preserves the tail outside the window", () => {
    const out = rerankResults(QUERY, RESULTS, { top_n: 4, mode: "lexical" });
    expect(urls(out.slice(4))).toEqual(urls(RESULTS.slice(4)));
    expect(urls(out.slice(0, 4)).slice().sort()).toEqual(urls(RESULTS.slice(0, 4)).slice().sort());
  });

  test("top_n 2 touches only the first two results", () => {
    const out = rerankResults(QUERY, RESULTS, { top_n: 2, mode: "lexical" });
    expect(urls(out.slice(2))).toEqual(urls(RESULTS.slice(2)));
    expect(urls(out.slice(0, 2)).slice().sort()).toEqual(urls(RESULTS.slice(0, 2)).slice().sort());
  });

  test("is deterministic across repeated calls", () => {
    const a = rerankResults(QUERY, RESULTS, { top_n: 10, mode: "lexical" });
    const b = rerankResults(QUERY, RESULTS, { top_n: 10, mode: "lexical" });
    expect(urls(a)).toEqual(urls(b));
  });

  test("a reversed reranked head scores lower, so the measurement is falsifiable", () => {
    const reranked = rerankResults(QUERY, RESULTS, { top_n: 10, mode: "lexical" });
    const reversed = [...reranked].reverse();
    expect(ndcgAtK(urls(reversed), JUDGMENTS, 10)).toBeLessThan(ndcgAtK(urls(reranked), JUDGMENTS, 10));
  });
});
