// @implements REQ-130
// Retrieval-quality measurement over committed fixtures. Pure scoring helpers
// plus a runner that exercises the real reconciliation path, so the benchmark
// tests pipeline behavior rather than a frozen output. A reconciler failure
// propagates: a benchmark that silently scored raw order could not observe a
// broken reconciliation path. Distinct from the REQ-123 confidence-calibration
// gold set.
import type { SearchResult } from "./types.js";
import { orderByRelevance, reconcileResults } from "./dedup.js";
import { fuseResults, reciprocalRankFusion, type FusionGroup } from "./fusion.js";
import { DEFAULT_NEWS_HALF_LIFE_HOURS, newsRecencyMultipliers } from "./recency.js";

export interface RetrievalJudgment {
  url: string;
  grade: number;
}

export interface RetrievalCase {
  id: string;
  query: string;
  language?: string;
  /** The §7.1 task type this case measures; coverage is enforced per type. */
  task_type?: string;
  judgments: RetrievalJudgment[];
  results: SearchResult[];
  /** Per-provider raw lists for the fusion benchmark. */
  groups?: FusionGroup[];
}

export interface RetrievalCaseMetrics {
  id: string;
  task_type?: string;
  precision_at_k: number;
  recall_at_k: number;
  mrr: number;
  ndcg_at_k: number;
  returned: number;
  relevant: number;
}

export interface RetrievalAggregate {
  mean_precision: number;
  mean_recall: number;
  mrr: number;
  ndcg: number;
}

export interface BenchmarkReport {
  k: number;
  corpus: number;
  reconciled: RetrievalAggregate;
  raw: RetrievalAggregate;
  /** One aggregate per task type present in the corpus. */
  by_task_type: Record<string, { corpus: number; reconciled: RetrievalAggregate; raw: RetrievalAggregate }>;
  /** Fused quality over the cases carrying per-provider groups. */
  fusion: FusionReport | null;
  /** News recency weight measured against the same ordering without it. */
  recency: RecencyReport | null;
  cases: RetrievalCaseMetrics[];
}

export interface RecencyReport {
  /** Cases carrying a published date on at least one result. */
  corpus: number;
  /** The reconciled order scored as-is: the control. */
  baseline: RetrievalAggregate;
  /** The same order with the bounded news recency multiplier applied. */
  with_recency: RetrievalAggregate;
}

export interface FusionReport {
  corpus: number;
  fused: RetrievalAggregate;
  /** The first provider's order, i.e. what the chain would return unfused. */
  first_provider: RetrievalAggregate;
  /** Reciprocal-rank fusion with diversity selection off: consensus alone. */
  consensus_only?: RetrievalAggregate;
}

/** A wide case carries 8–10 candidates, so recall can fall below 1. */
export function isWideCase(entry: RetrievalCase): boolean {
  return entry.results.length >= 8 && entry.results.length <= 10;
}

/**
 * REQ-130: the task types with no wide case. Coverage follows the resolved
 * dispatch table, so a new shipped chain is measured or the suite fails.
 */
export function coverageGaps(cases: RetrievalCase[], taskTypes: string[]): string[] {
  return taskTypes.filter((type) => !cases.some((entry) => entry.task_type === type && isWideCase(entry)));
}

function dcg(grades: number[]): number {
  return grades.reduce((sum, grade, i) => sum + (2 ** grade - 1) / Math.log2(i + 2), 0);
}

export function ndcgAtK(returned: string[], judgments: RetrievalJudgment[], k: number): number {
  const grades = new Map(judgments.map((j) => [normalizeUrl(j.url), j.grade]));
  const actual = returned.slice(0, k).map((url) => grades.get(normalizeUrl(url)) ?? 0);
  const ideal = [...judgments]
    .map((j) => j.grade)
    .sort((a, b) => b - a)
    .slice(0, k);
  const idealDcg = dcg(ideal);
  return idealDcg === 0 ? 0 : dcg(actual) / idealDcg;
}

export function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, "").toLowerCase();
}

export function scoreCase(returned: string[], judgments: RetrievalJudgment[], k: number): Omit<RetrievalCaseMetrics, "id"> {
  const relevant = new Set(judgments.filter((j) => j.grade > 0).map((j) => normalizeUrl(j.url)));
  const top = returned.slice(0, k).map(normalizeUrl);
  const hits = top.filter((url) => relevant.has(url)).length;
  const covered = new Set(top.filter((url) => relevant.has(url)));
  const firstRelevant = top.findIndex((url) => relevant.has(url));
  return {
    precision_at_k: top.length === 0 ? 0 : hits / top.length,
    recall_at_k: relevant.size === 0 ? 0 : covered.size / relevant.size,
    mrr: firstRelevant === -1 ? 0 : 1 / (firstRelevant + 1),
    ndcg_at_k: ndcgAtK(returned, judgments, k),
    returned: returned.length,
    relevant: relevant.size,
  };
}

function mean(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, v) => sum + v, 0) / values.length;
}

function aggregate(metrics: Array<Omit<RetrievalCaseMetrics, "id">>): RetrievalAggregate {
  return {
    mean_precision: round(mean(metrics.map((m) => m.precision_at_k))),
    mean_recall: round(mean(metrics.map((m) => m.recall_at_k))),
    mrr: round(mean(metrics.map((m) => m.mrr))),
    ndcg: round(mean(metrics.map((m) => m.ndcg_at_k))),
  };
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function rankedUrls(
  candidates: SearchResult[],
  query: string,
  reconcile: boolean,
  reconciler: Reconciler,
): string[] {
  // A reconciler failure is a benchmark failure: scoring the raw order here
  // would report a result the pipeline never produced (F-R5-F-1).
  const ranked = reconcile ? reconciler(candidates, query) : candidates;
  return ranked.map((r) => r.url);
}

export type Reconciler = (results: SearchResult[], query: string) => SearchResult[];

export function runBenchmark(
  cases: RetrievalCase[],
  k = 5,
  reconciler: Reconciler = reconcileResults,
  options: { recencyHalfLifeHours?: number } = {},
): BenchmarkReport {
  const reconciled: Array<Omit<RetrievalCaseMetrics, "id">> = [];
  const raw: Array<Omit<RetrievalCaseMetrics, "id">> = [];
  const perCase: RetrievalCaseMetrics[] = [];
  const byTask = new Map<string, { reconciled: Array<Omit<RetrievalCaseMetrics, "id">>; raw: Array<Omit<RetrievalCaseMetrics, "id">> }>();
  for (const entry of cases) {
    const reconciledOrder = reconciler(entry.results, entry.query);
    const recon = scoreCase(reconciledOrder.map((result) => result.url), entry.judgments, k);
    const base = scoreCase(rankedUrls(entry.results, entry.query, false, reconciler), entry.judgments, k);
    reconciled.push(recon);
    raw.push(base);
    perCase.push({ id: entry.id, task_type: entry.task_type, ...recon });
    if (entry.task_type) {
      const bucket = byTask.get(entry.task_type) ?? { reconciled: [], raw: [] };
      bucket.reconciled.push(recon);
      bucket.raw.push(base);
      byTask.set(entry.task_type, bucket);
    }
  }
  const by_task_type: BenchmarkReport["by_task_type"] = {};
  for (const [type, bucket] of [...byTask.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    by_task_type[type] = { corpus: bucket.reconciled.length, reconciled: aggregate(bucket.reconciled), raw: aggregate(bucket.raw) };
  }
  return {
    k,
    corpus: cases.length,
    reconciled: aggregate(reconciled),
    raw: aggregate(raw),
    by_task_type,
    fusion: runFusionBenchmark(cases, k),
    recency: runRecencyBenchmark(cases, k, options, reconciler),
    cases: perCase,
  };
}

/**
 * REQ-130: the bounded news recency weight, measured against the same ordering
 * with the weight switched off. Both sides call `orderByRelevance` on the same
 * reconciled array with no quality score, so the only difference is the
 * multiplier and a gain is attributable to recency rather than to a re-rank.
 */
export function runRecencyBenchmark(
  cases: RetrievalCase[],
  k = 5,
  options: { recencyHalfLifeHours?: number } = {},
  reconciler: Reconciler = reconcileResults,
): RecencyReport | null {
  const halfLife = options.recencyHalfLifeHours ?? DEFAULT_NEWS_HALF_LIFE_HOURS;
  const control: Array<Omit<RetrievalCaseMetrics, "id">> = [];
  const treated: Array<Omit<RetrievalCaseMetrics, "id">> = [];
  for (const entry of cases) {
    if (entry.task_type !== "news") continue;
    const reconciled = reconciler(entry.results, entry.query);
    if (!reconciled.some((result) => result.published_date)) continue;
    const baseline = orderByRelevance(reconciled, entry.query);
    const withRecency = orderByRelevance(reconciled, entry.query, {
      recencyMultipliers: newsRecencyMultipliers(reconciled, halfLife),
    });
    control.push(scoreCase(baseline.map((result) => result.url), entry.judgments, k));
    treated.push(scoreCase(withRecency.map((result) => result.url), entry.judgments, k));
  }
  if (control.length === 0) return null;
  return { corpus: control.length, baseline: aggregate(control), with_recency: aggregate(treated) };
}

/**
 * REQ-130: fused quality, when a case carries per-provider groups. The fused
 * list is scored against the same judgments, and the first provider's order is
 * the unfused control. Cases without groups are skipped.
 */
export function runFusionBenchmark(
  cases: RetrievalCase[],
  k = 5,
  options: { rrfK?: number; consensus?: boolean } = {},
): FusionReport | null {
  const eligible = cases.filter((entry) => entry.groups && entry.groups.length > 0);
  if (eligible.length === 0) return null;
  const fused: Array<Omit<RetrievalCaseMetrics, "id">> = [];
  const first: Array<Omit<RetrievalCaseMetrics, "id">> = [];
  const consensus: Array<Omit<RetrievalCaseMetrics, "id">> = [];
  for (const entry of eligible) {
    const groups = entry.groups!;
    // `consensus: false` is the deliberate mutation: score only the first
    // provider, i.e. drop reciprocal-rank agreement.
    const ranked = options.consensus === false
      ? groups[0]!.results
      : fuseResults(groups, { k: options.rrfK ?? 60, maxResults: k });
    fused.push(scoreCase(ranked.map((result) => result.url), entry.judgments, k));
    first.push(scoreCase(groups[0]!.results.map((result) => result.url), entry.judgments, k));
    // REQ-130: the MMR-off control isolates reciprocal-rank consensus from the
    // diversity selection, so a gain can be attributed to the stage that made it.
    const rankOnly = reciprocalRankFusion(groups, options.rrfK ?? 60).slice(0, k);
    consensus.push(scoreCase(rankOnly.map((result) => result.url), entry.judgments, k));
  }
  return {
    corpus: eligible.length,
    fused: aggregate(fused),
    first_provider: aggregate(first),
    consensus_only: aggregate(consensus),
  };
}
