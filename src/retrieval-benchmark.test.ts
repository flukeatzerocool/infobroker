// @implements REQ-130
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  coverageGaps,
  runBenchmark,
  runFusionBenchmark,
  scoreCase,
  ndcgAtK,
  normalizeUrl,
  type RetrievalCase,
} from "./retrieval-benchmark.js";

const ROOT = join(import.meta.dirname, "..");
const fixture = JSON.parse(
  readFileSync(join(ROOT, "test-fixtures", "retrieval", "queries.json"), "utf-8"),
) as { k: number; queries: RetrievalCase[] };
const baseline = JSON.parse(
  readFileSync(join(ROOT, "test-fixtures", "retrieval", "baseline.json"), "utf-8"),
) as ReturnType<typeof runBenchmark> & { version: number; corpus: number; reason?: string };

describe("retrieval metric math (REQ-130)", () => {
  const judgments = [
    { url: "https://a.example/1", grade: 2 },
    { url: "https://b.example/2", grade: 1 },
    { url: "https://c.example/3", grade: 0 },
  ];

  it("normalizes trailing slashes and case", () => {
    expect(normalizeUrl("HTTPS://A.example/1/")).toBe("https://a.example/1");
  });

  it("scores precision, recall, MRR, and nDCG for a ranked list", () => {
    const m = scoreCase(["https://b.example/2", "https://c.example/3", "https://a.example/1"], judgments, 3);
    expect(m.precision_at_k).toBeCloseTo(2 / 3, 5);
    expect(m.recall_at_k).toBe(1);
    expect(m.mrr).toBeCloseTo(1, 5);
    expect(m.ndcg_at_k).toBeLessThan(1);
    expect(m.ndcg_at_k).toBeGreaterThan(0);
  });

  it("rewards an ideal ordering with an nDCG of 1", () => {
    expect(ndcgAtK(["https://a.example/1", "https://b.example/2"], judgments, 2)).toBeCloseTo(1, 5);
  });

  it("returns zero for an empty judgment set", () => {
    const m = scoreCase(["https://a.example/1"], [], 5);
    expect(m.recall_at_k).toBe(0);
    expect(m.mrr).toBe(0);
    expect(m.ndcg_at_k).toBe(0);
  });
});

describe("retrieval benchmark floor (REQ-130)", () => {
  const report = runBenchmark(fixture.queries, fixture.k);

  it("runs deterministically over the committed corpus", () => {
    expect(report.corpus).toBe(baseline.corpus);
    expect(runBenchmark(fixture.queries, fixture.k)).toEqual(report);
  });

  it("does not regress below the recorded baseline", () => {
    expect(report.reconciled.mean_precision).toBeGreaterThanOrEqual(baseline.reconciled.mean_precision - 0.001);
    expect(report.reconciled.mean_recall).toBeGreaterThanOrEqual(baseline.reconciled.mean_recall - 0.001);
    expect(report.reconciled.mrr).toBeGreaterThanOrEqual(baseline.reconciled.mrr - 0.001);
    expect(report.reconciled.ndcg).toBeGreaterThanOrEqual(baseline.reconciled.ndcg - 0.001);
  });
});

// @implements REQ-130 baseline-binding
describe("retrieval baseline binding (F-R5-F-2)", () => {  const report = runBenchmark(fixture.queries, fixture.k);

  it("binds the recorded baseline to the corpus, k, and case set it measured", () => {
    expect(baseline.version).toBe(3);
    expect(baseline.reason).toBeTruthy();
    expect(baseline.k).toBe(fixture.k);
    expect(baseline.corpus).toBe(fixture.queries.length);
    expect(baseline.cases).toHaveLength(fixture.queries.length);
    expect(baseline.cases.map((c) => c.id)).toEqual(fixture.queries.map((c) => c.id));
  });

  it("records the raw (unreconciled) aggregates the floor is compared against", () => {
    expect(baseline.raw).toEqual(report.raw);
  });

  it("records the per-task aggregates and the fusion control it measured", () => {
    expect(baseline.by_task_type).toEqual(report.by_task_type);
    expect(baseline.fusion).toEqual(report.fusion);
    expect(baseline.recency).toEqual(report.recency);
  });

  // REQ-130 falsifiability: recall@k can fall, and reconciliation is what lifts
  // it. Comparing the report's own aggregates proves the metric moves without
  // degrading the corpus to manufacture a failure.
  it("proves recall can fall by comparing raw order against reconciliation", () => {
    expect(report.raw.mean_recall).toBeLessThan(report.reconciled.mean_recall);
    expect(report.reconciled.mean_recall).toBeGreaterThanOrEqual(baseline.reconciled.mean_recall - 0.001);
  });
});

// @implements REQ-130 per-task-coverage
describe("retrieval corpus covers every search task type (REQ-130)", () => {
  const shipped = JSON.parse(readFileSync(join(ROOT, "config.json"), "utf-8")) as {
    dispatch: Record<string, string[]>;
  };
  // content_fetch is a page-reading chain, not a search task type.
  const taskTypes = Object.keys(shipped.dispatch).filter((type) => type !== "content_fetch");

  it("gives every search task type at least one wide case", () => {
    expect(taskTypes.length).toBe(14);
    expect(coverageGaps(fixture.queries, taskTypes)).toEqual([]);
  });

  it("reports an aggregate for every task type in the corpus", () => {
    const report = runBenchmark(fixture.queries, fixture.k);
    expect(Object.keys(report.by_task_type).sort()).toEqual([...taskTypes].sort());
  });
});

// @implements REQ-130 recency-measurement
describe("news recency measurement (REQ-130)", () => {
  const report = runBenchmark(fixture.queries, fixture.k);

  it("reports the dated news subset and a non-negative delta", () => {
    expect(report.recency).not.toBeNull();
    expect(report.recency!.corpus).toBeGreaterThan(0);
    const dated = fixture.queries.filter(
      (entry) => entry.task_type === "news" && entry.results.some((result) => result.published_date),
    );
    expect(report.recency!.corpus).toBe(dated.length);
    expect(report.recency!.with_recency.mrr).toBeGreaterThanOrEqual(report.recency!.baseline.mrr);
    expect(report.recency!.with_recency.ndcg).toBeGreaterThanOrEqual(report.recency!.baseline.ndcg - 0.001);
  });

  it("removes the effect when the half-life is degenerate", () => {
    const flat = runBenchmark(fixture.queries, fixture.k, undefined, { recencyHalfLifeHours: 876_000 });
    expect(flat.recency!.with_recency.mrr).toBe(flat.recency!.baseline.mrr);
  });
});

// @implements REQ-130 fusion-measurement
describe("fusion benchmark (REQ-130)", () => {
  const report = runBenchmark(fixture.queries, fixture.k);

  it("scores the fused order above the first provider's order", () => {
    expect(report.fusion).not.toBeNull();
    expect(report.fusion!.corpus).toBeGreaterThan(0);
    expect(report.fusion!.fused.mrr).toBeGreaterThan(report.fusion!.first_provider.mrr);
    expect(report.fusion!.fused.mrr).toBeGreaterThanOrEqual(report.fusion!.consensus_only!.mrr);
  });

  it("lowers the score when reciprocal-rank consensus is dropped", () => {
    const mutated = runFusionBenchmark(fixture.queries, fixture.k, { consensus: false });
    expect(mutated!.fused.mrr).toBe(report.fusion!.first_provider.mrr);
    expect(mutated!.fused.mrr).toBeLessThan(report.fusion!.fused.mrr);
  });
});

// @implements REQ-130 reconciler-failure
describe("retrieval benchmark fails on a broken reconciler (F-R5-F-1)", () => {
  it("propagates a reconciler error instead of scoring raw order", () => {
    expect(() =>
      runBenchmark(fixture.queries, fixture.k, () => {
        throw new Error("boom");
      }),
    ).toThrow("boom");
  });

  it("still scores the raw order through the boolean path, not the reconciler", () => {
    const report = runBenchmark(fixture.queries, fixture.k, () => []);
    // An empty reconciled ranking is scored as such; the raw aggregate keeps
    // the provider order and is unaffected by the injected reconciler.
    expect(report.reconciled.mean_precision).toBe(0);
    expect(report.raw).toEqual(runBenchmark(fixture.queries, fixture.k).raw);
  });
});

// @implements REQ-130 misroute-fixtures
describe("search misroute fixtures (REQ-130 misroute-fixtures)", () => {
  const byId = new Map(fixture.queries.map((c) => [c.id, c]));

  it("carries both observed misroutes as judged fixtures", () => {
    const news = byId.get("misroute-news-mammogram");
    const academic = byId.get("misroute-academic-perplexity");
    expect(news).toBeDefined();
    expect(academic).toBeDefined();
    expect(news!.task_type).toBe("news");
    expect(academic!.task_type).toBe("academic");
    expect(news!.results[0]!.url).toBe("https://imaging.example.com/mammogram-density-analysis");
    expect(academic!.results[0]!.url).toBe("https://oncology.example.com/breast-cancer-mutation-study");
    expect(news!.judgments).toContainEqual({
      url: "https://imaging.example.com/mammogram-density-analysis",
      grade: 0,
    });
    expect(academic!.judgments).toContainEqual({
      url: "https://oncology.example.com/breast-cancer-mutation-study",
      grade: 0,
    });
  });
});
