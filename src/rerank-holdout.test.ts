// @implements REQ-020n
// Held-out validation of the second-stage reranker (R-2). The fixture is
// independent of the fusion corpus used to tune the reranker, with different
// queries and judgments across general web, news, academic, code, and
// synthesis. The branch-consistent assertion keeps the shipped default honest:
// enabled requires the ship gate to pass on the holdout; disabled requires the
// holdout to have failed at least one gate threshold.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { fuseResults, type FusionGroup } from "./fusion.js";
import { rerankResults, type RerankMode } from "./rerank-stage.js";
import { ndcgAtK, scoreCase, type RetrievalCase } from "./retrieval-benchmark.js";
import type { SearchResult } from "./types.js";

const ROOT = join(import.meta.dirname, "..");
const HOLDOUT = join(ROOT, "test-fixtures", "retrieval", "rerank-holdout.json");
const CONFIG = join(ROOT, "config.json");

interface HoldoutFixture {
  version: number;
  k: number;
  queries: RetrievalCase[];
}

const holdout = JSON.parse(readFileSync(HOLDOUT, "utf-8")) as HoldoutFixture;
const config = JSON.parse(readFileSync(CONFIG, "utf-8")) as {
  search?: { rerank?: { enabled?: boolean; top_n?: number; mode?: RerankMode } };
};

const TOP_N = config.search?.rerank?.top_n ?? 10;
const NDCG_K = 10;
const PRECISION_K = 5;
const SHIP_NDCG_DELTA = 0.03;

const mean = (values: number[]): number =>
  values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;

function fuse(entry: RetrievalCase): SearchResult[] {
  return fuseResults((entry.groups ?? []) as FusionGroup[], { k: 60, maxResults: Math.max(TOP_N, 10) });
}

function measure(mode: RerankMode, entries: RetrievalCase[]): { ndcg: number; precision: number } {
  const ndcg: number[] = [];
  const precision: number[] = [];
  for (const entry of entries) {
    const fused = fuse(entry);
    const reranked = rerankResults(entry.query, fused, { top_n: TOP_N, mode });
    const urls = reranked.map((result) => result.url);
    ndcg.push(ndcgAtK(urls, entry.judgments, NDCG_K));
    precision.push(scoreCase(urls, entry.judgments, PRECISION_K).precision_at_k);
  }
  return { ndcg: mean(ndcg), precision: mean(precision) };
}

describe("rerank holdout", () => {
  const entries = holdout.queries.filter((entry) => Array.isArray(entry.groups) && entry.groups.length > 0);

  test("fixture carries at least 12 independent fusion cases across task types", () => {
    expect(entries.length).toBeGreaterThanOrEqual(12);
    const types = new Set(entries.map((entry) => entry.task_type));
    for (const expected of ["general_web", "news", "academic", "code", "synthesis"]) {
      expect(types.has(expected)).toBe(true);
    }
  });

  test("shipped reranker default matches the holdout decision rule", () => {
    const controlNdcg: number[] = [];
    const controlPrecision: number[] = [];
    for (const entry of entries) {
      const urls = fuse(entry).map((result) => result.url);
      controlNdcg.push(ndcgAtK(urls, entry.judgments, NDCG_K));
      controlPrecision.push(scoreCase(urls, entry.judgments, PRECISION_K).precision_at_k);
    }
    const control = { ndcg: mean(controlNdcg), precision: mean(controlPrecision) };
    const lexical = measure("lexical", entries);
    const embedding = measure("embedding", entries);
    const lexicalNdcgDelta = lexical.ndcg - control.ndcg;
    const lexicalPrecisionDelta = lexical.precision - control.precision;
    // eslint-disable-next-line no-console
    console.log(
      `holdout metrics: control nDCG@10=${control.ndcg.toFixed(4)} P@5=${control.precision.toFixed(4)}; ` +
        `lexical nDCG@10=${lexical.ndcg.toFixed(4)} (delta ${lexicalNdcgDelta.toFixed(4)}) ` +
        `P@5=${lexical.precision.toFixed(4)} (delta ${lexicalPrecisionDelta.toFixed(4)}); ` +
        `embedding nDCG@10=${embedding.ndcg.toFixed(4)} P@5=${embedding.precision.toFixed(4)}`,
    );

    const enabled = config.search?.rerank?.enabled === true;
    const gatePassed = lexicalNdcgDelta >= SHIP_NDCG_DELTA && lexicalPrecisionDelta >= 0;
    if (enabled) {
      expect(lexicalNdcgDelta).toBeGreaterThanOrEqual(SHIP_NDCG_DELTA);
      expect(lexicalPrecisionDelta).toBeGreaterThanOrEqual(0);
    } else {
      expect(gatePassed).toBe(false);
    }
  });
});
