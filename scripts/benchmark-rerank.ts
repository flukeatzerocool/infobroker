#!/usr/bin/env npx tsx
// benchmark-rerank.ts — informational: measure the second-stage reranker
// (REQ-020n) against the committed fusion fixtures and the Increment 1 answer
// lane. Reports control, `lexical`, and `embedding` nDCG@10 / precision@5 with
// the stage's p95 latency, and the five answer metrics before and after the
// stage. `--decide` applies the programme gate (nDCG@10 delta >= 0.03,
// precision@5 delta >= 0, p95 inside quality.max_latency_ms) and exits 1 on a
// reject. Report-only otherwise.
//
// Exit codes: 0 = report printed (or --decide SHIP); 1 = fixture error or
// --decide REJECT; 2 = fatal (unknown flag, unexpected failure).

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { handleHelp } from "./lib/args.js";
import { fuseResults, type FusionGroup } from "../src/fusion.js";
import { ndcgAtK, scoreCase, type RetrievalCase } from "../src/retrieval-benchmark.js";
import { runAnswerBenchmark, type AnswerAggregate, type AnswerCase, type AnswerDeps } from "../src/answer-benchmark.js";
import { reconcileResults } from "../src/dedup.js";
import { rerankResults, type RerankMode } from "../src/rerank-stage.js";
import type { SearchResult } from "../src/types.js";

const ROOT = join(import.meta.dirname, "..");
const RETRIEVAL_QUERIES = join(ROOT, "test-fixtures", "retrieval", "queries.json");
const RETRIEVAL_HOLDOUT = join(ROOT, "test-fixtures", "retrieval", "rerank-holdout.json");
const ANSWER_DIR = join(ROOT, "test-fixtures", "answers");
const ANSWER_QUERIES = join(ANSWER_DIR, "queries.json");
const ANSWER_PAGES = join(ANSWER_DIR, "pages.json");
const CONFIG_PATH = join(ROOT, "config.json");

const TOP_N = 10;
const NDCG_K = 10;
const PRECISION_K = 5;
const ITERATIONS = 200;

const USAGE = `benchmark-rerank — second-stage reranker measurement (REQ-020n)

Usage:
  benchmark-rerank [--json] [--mode lexical|embedding] [--decide]

Options:
  --json       Print the measurement as JSON.
  --mode <m>   Mode the --decide gate evaluates (default: lexical).
  --decide     Apply the ship gate; print SHIP|REJECT; exit 1 on REJECT.
  --help, -h   Show this message (exit 0).

Gate: nDCG@10 delta >= 0.03 absolute, precision@5 delta >= 0, and the stage's
p95 <= quality.max_latency_ms from config.json.

Exit codes: 0 = report printed or SHIP; 1 = fixture error or REJECT; 2 = fatal.
`;

interface RetrievalFixture {
  version: number;
  k: number;
  queries: RetrievalCase[];
}

interface AnswerFixture {
  version: number;
  k: number;
  support_threshold: number;
  cases: AnswerCase[];
}

interface PagesFixture {
  version: number;
  pages: Record<string, string>;
}

interface ShippedConfig {
  quality?: { max_latency_ms?: number };
  fetch?: { passage_size?: number; max_passages?: number };
  deep?: Record<string, unknown>;
  search?: { rerank?: { top_n?: number; mode?: RerankMode } };
}

interface ModeMetrics {
  ndcg_10: number;
  precision_5: number;
  ndcg_delta: number;
  precision_delta: number;
  p95_ms: number;
}

interface AnswersBlock {
  baseline: AnswerAggregate;
  lexical: AnswerAggregate;
  embedding: AnswerAggregate;
}

interface CorpusMeasurement {
  corpus: number;
  control: { ndcg_10: number; precision_5: number };
  modes: Record<RerankMode, ModeMetrics>;
}

interface Measurement extends CorpusMeasurement {
  top_n: number;
  budget_ms: number;
  answers: AnswersBlock;
  /** Report-only measurement over the independent holdout corpus when present. */
  holdout: CorpusMeasurement | null;
}

const argv = process.argv.slice(2);
handleHelp(argv, USAGE);
const json = argv.includes("--json");
const decide = argv.includes("--decide");
const known = new Set(["--json", "--decide", "--mode", "--help", "-h"]);
let mode: RerankMode = "lexical";
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]!;
  if (arg === "--mode") {
    const value = argv[++i];
    if (value !== "lexical" && value !== "embedding") {
      console.error(`benchmark-rerank: --mode must be lexical or embedding (got ${value ?? "nothing"})`);
      process.exit(2);
    }
    mode = value;
    continue;
  }
  if (!known.has(arg)) {
    console.error(`benchmark-rerank: unknown flag ${arg}`);
    process.exit(2);
  }
}

function readJson<T>(path: string, label: string): T {
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as T;
  } catch (error) {
    console.error(`benchmark-rerank: cannot read ${label} ${path}: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

const mean = (values: number[]): number => (values.length === 0 ? 0 : values.reduce((sum, v) => sum + v, 0) / values.length);

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[rank]!;
}

function measureMode(
  cases: RetrievalCase[],
  controlNdcg: number[],
  controlPrecision: number[],
  m: RerankMode,
): { metrics: ModeMetrics; ndcg: number[]; precision: number[] } {
  const ndcg: number[] = [];
  const precision: number[] = [];
  const samples: number[] = [];
  for (const entry of cases) {
    const fused = fuse(entry);
    const treatment = rerankResults(entry.query, fused, { top_n: TOP_N, mode: m });
    const urls = treatment.map((r) => r.url);
    ndcg.push(ndcgAtK(urls, entry.judgments, NDCG_K));
    precision.push(scoreCase(urls, entry.judgments, PRECISION_K).precision_at_k);
    for (let i = 0; i < ITERATIONS; i++) {
      const start = process.hrtime.bigint();
      rerankResults(entry.query, fused, { top_n: TOP_N, mode: m });
      samples.push(Number(process.hrtime.bigint() - start) / 1e6);
    }
  }
  return {
    metrics: {
      ndcg_10: mean(ndcg),
      precision_5: mean(precision),
      ndcg_delta: mean(ndcg) - mean(controlNdcg),
      precision_delta: mean(precision) - mean(controlPrecision),
      p95_ms: percentile(samples, 95),
    },
    ndcg,
    precision,
  };
}

function fuse(entry: RetrievalCase): SearchResult[] {
  const groups = (entry.groups ?? []) as FusionGroup[];
  return fuseResults(groups, { k: 60, maxResults: Math.max(TOP_N, 10) });
}

function measureCorpus(fusionCases: RetrievalCase[]): CorpusMeasurement {
  const controlNdcg: number[] = [];
  const controlPrecision: number[] = [];
  for (const entry of fusionCases) {
    const urls = fuse(entry).map((r) => r.url);
    controlNdcg.push(ndcgAtK(urls, entry.judgments, NDCG_K));
    controlPrecision.push(scoreCase(urls, entry.judgments, PRECISION_K).precision_at_k);
  }
  const lexical = measureMode(fusionCases, controlNdcg, controlPrecision, "lexical");
  const embedding = measureMode(fusionCases, controlNdcg, controlPrecision, "embedding");
  return {
    corpus: fusionCases.length,
    control: { ndcg_10: mean(controlNdcg), precision_5: mean(controlPrecision) },
    modes: { lexical: lexical.metrics, embedding: embedding.metrics },
  };
}

async function main(): Promise<Measurement> {
  const retrieval = readJson<RetrievalFixture>(RETRIEVAL_QUERIES, "retrieval fixture");
  const queries = readJson<AnswerFixture>(ANSWER_QUERIES, "answer queries");
  const pages = readJson<PagesFixture>(ANSWER_PAGES, "answer pages");
  const config: ShippedConfig = existsSync(CONFIG_PATH) ? readJson<ShippedConfig>(CONFIG_PATH, "config") : {};

  const fusionCases = retrieval.queries.filter((entry) => Array.isArray(entry.groups) && entry.groups.length > 0);
  if (fusionCases.length === 0) {
    console.error("benchmark-rerank: no fusion cases in the retrieval fixture");
    process.exit(1);
  }

  const measured = measureCorpus(fusionCases);
  const holdoutCases = existsSync(RETRIEVAL_HOLDOUT)
    ? readJson<RetrievalFixture>(RETRIEVAL_HOLDOUT, "rerank holdout fixture").queries.filter(
        (entry) => Array.isArray(entry.groups) && entry.groups.length > 0,
      )
    : [];
  const holdout = holdoutCases.length > 0 ? measureCorpus(holdoutCases) : null;

  const fetchPage: AnswerDeps["fetch"] = async (url) => {
    const content = pages.pages[url];
    return content === undefined ? null : { content, slug: url };
  };
  const answerOptions = {
    supportThreshold: queries.support_threshold,
    passageSize: config.fetch?.passage_size,
    maxPassages: config.fetch?.max_passages,
  } as const;

  const baselineReport = await runAnswerBenchmark(queries.cases, queries.k, { fetch: fetchPage }, answerOptions);
  const treatment = async (m: RerankMode): Promise<AnswerAggregate> => {
    const report = await runAnswerBenchmark(
      queries.cases,
      queries.k,
      {
        fetch: fetchPage,
        reconcile: (results, query) =>
          rerankResults(query, reconcileResults(results, query), { top_n: TOP_N, mode: m }) as typeof results,
      },
      answerOptions,
    );
    return report.metrics;
  };
  const answers: AnswersBlock = {
    baseline: baselineReport.metrics,
    lexical: await treatment("lexical"),
    embedding: await treatment("embedding"),
  };

  return {
    corpus: measured.corpus,
    top_n: TOP_N,
    budget_ms: config.quality?.max_latency_ms ?? 4000,
    control: measured.control,
    modes: measured.modes,
    answers,
    holdout,
  };
}

function printMetrics(label: string, m: ModeMetrics): void {
  console.log(
    `${label.padEnd(10)} nDCG@10 ${m.ndcg_10.toFixed(3)} (delta ${m.ndcg_delta >= 0 ? "+" : ""}${m.ndcg_delta.toFixed(3)})  ` +
      `P@5 ${m.precision_5.toFixed(3)} (delta ${m.precision_delta >= 0 ? "+" : ""}${m.precision_delta.toFixed(3)})  ` +
      `p95 ${m.p95_ms.toFixed(4)} ms`,
  );
}

function printReport(result: Measurement): void {
  console.log(`rerank benchmark — ${result.corpus} fusion cases, top_n=${result.top_n}, budget ${result.budget_ms} ms`);
  console.log(`control    nDCG@10 ${result.control.ndcg_10.toFixed(3)}  P@5 ${result.control.precision_5.toFixed(3)}`);
  printMetrics("lexical", result.modes.lexical);
  printMetrics("embedding", result.modes.embedding);
  console.log("");
  if (result.holdout) {
    console.log(`holdout — ${result.holdout.corpus} independent fusion cases`);
    console.log(`control    nDCG@10 ${result.holdout.control.ndcg_10.toFixed(3)}  P@5 ${result.holdout.control.precision_5.toFixed(3)}`);
    printMetrics("lexical", result.holdout.modes.lexical);
    printMetrics("embedding", result.holdout.modes.embedding);
    console.log("");
  }
  for (const [label, metrics] of Object.entries(result.answers)) {
    console.log(
      `answers ${label.padEnd(9)} recall ${metrics.answer_recall_at_k.toFixed(3)}  extract ${metrics.extractive_answer_accuracy.toFixed(3)}  ` +
        `citation ${metrics.citation_support_precision.toFixed(3)}  abstention ${metrics.abstention_recall.toFixed(3)}  false-abstain ${metrics.false_abstention.toFixed(3)}`,
    );
  }
  console.log("");
}

function decideMode(result: Measurement, m: RerankMode): boolean {
  const metrics = result.modes[m];
  const ndcgOk = metrics.ndcg_delta >= 0.03;
  const precisionOk = metrics.precision_delta >= 0;
  const p95Ok = metrics.p95_ms <= result.budget_ms;
  console.log(`mode ${m}`);
  console.log(`  nDCG@10 delta ${metrics.ndcg_delta.toFixed(3)} >= 0.03 : ${ndcgOk ? "PASS" : "FAIL"}`);
  console.log(`  precision@5 delta ${metrics.precision_delta.toFixed(3)} >= 0 : ${precisionOk ? "PASS" : "FAIL"}`);
  console.log(`  p95 ${metrics.p95_ms.toFixed(4)} ms <= ${result.budget_ms} ms : ${p95Ok ? "PASS" : "FAIL"}`);
  return ndcgOk && precisionOk && p95Ok;
}

try {
  const result = await main();
  if (json) process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  else printReport(result);

  if (decide) {
    const ship = decideMode(result, mode);
    console.log(`DECISION: ${ship ? "SHIP" : "REJECT"}`);
    process.exit(ship ? 0 : 1);
  }
  process.exit(0);
} catch (error) {
  console.error(`benchmark-rerank: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exit(2);
}
