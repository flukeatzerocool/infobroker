// @implements REQ-130a
// Answer-level measurement over committed fixtures. The runner drives the real
// reconciliation and deep-reading path with injected search and fetch
// dependencies, so it exercises pipeline behavior rather than a frozen output.
// A deterministic extractive answerer selects the best query-overlapping
// sentence of the top-ranked passage and cites its span; the lane separates
// retrieval failure (no answer-bearing passage) from answer failure (the
// extractor misses it). Distinct from the REQ-130 retrieval benchmark and the
// REQ-123 confidence-calibration gold set.
import type { DeepConfig, SearchResult } from "./types.js";
import type { DeepEnrichedResult, DeepFetchResult } from "./deep-search.js";
import { deepRead } from "./deep-search.js";
import { reconcileResults } from "./dedup.js";
import { rankPassages, type RankedPassage } from "./rerank.js";

/** The reconciler seam shared with the retrieval benchmark. */
export type Reconciler = (results: SearchResult[], query: string) => SearchResult[];

/** Default measurement depth; the card fixes k = 5. */
export const DEFAULT_K = 5;
/** Default support threshold below which the scripted answerer abstains. */
export const DEFAULT_SUPPORT_THRESHOLD = 0.5;
/** A metric may not drop by more than this against the committed baseline. */
export const TOLERANCE = 0.02;
/** Float guard so a drop of exactly the tolerance is not a breach. */
const TOLERANCE_EPSILON = 1e-9;

const DEFAULT_PASSAGE_SIZE = 250;
const DEFAULT_MAX_PASSAGES = 6;

export interface AnswerCase {
  id: string;
  query: string;
  /** The §7.1 task type this case measures. */
  task_type?: string;
  /** False for the must-abstain half of the corpus. */
  answerable: boolean;
  /** The gold answer; required when `answerable` is true. */
  answer?: string;
  /** Committed candidate results, as the search path would return them. */
  results: SearchResult[];
}

export interface AnswerCitation {
  url: string;
  /** Offset into the fetched page content. */
  start: number;
  /** Exclusive end offset into the fetched page content. */
  end: number;
}

export interface AnswerCaseMetrics {
  id: string;
  task_type?: string;
  answerable: boolean;
  /** 1 when any passage in the first k deep results contains the answer. */
  answer_recall_at_k: number;
  /** 1 when the best sentence of the top passage contains the answer. */
  extractive_answer_accuracy: number;
  /** Supported citations over emitted citations; 0 when none were emitted. */
  citation_support_precision: number;
  citations_emitted: number;
  supported_citations: number;
  /** The scripted answerer abstained (no passage or support below threshold). */
  abstained: boolean;
  top_score: number;
}

export interface AnswerAggregate {
  answer_recall_at_k: number;
  extractive_answer_accuracy: number;
  citation_support_precision: number;
  abstention_recall: number;
  false_abstention: number;
}

export interface AnswerReport {
  k: number;
  support_threshold: number;
  corpus: number;
  answerable: number;
  must_abstain: number;
  metrics: AnswerAggregate;
  cases: AnswerCaseMetrics[];
}

export interface AnswerBaseline {
  version: number;
  reason?: string;
  k: number;
  support_threshold: number;
  corpus: number;
  case_ids: string[];
  metrics: AnswerAggregate;
}

export interface BaselineViolation {
  metric: string;
  baseline: number;
  observed: number;
  /** Signed change; a positive drop is a regression for every metric but false abstention. */
  delta: number;
}

export interface AnswerDeps {
  /** Overrides the committed candidate list for a case (tests, live wiring). */
  search?: (entry: AnswerCase) => SearchResult[] | Promise<SearchResult[]>;
  fetch: (url: string) => Promise<DeepFetchResult | null>;
  reconcile?: Reconciler;
}

export interface AnswerOptions {
  supportThreshold?: number;
  deep?: Partial<DeepConfig>;
  passageSize?: number;
  maxPassages?: number;
}

export interface BestSentence {
  text: string;
  /** Offset within the passage text. */
  start: number;
  end: number;
  /** Number of distinct query tokens present. */
  score: number;
}

/**
 * REQ-130a: normalize text for a deterministic containment check. NFKC folds
 * compatibility forms, case is dropped, non-alphanumerics become one space, and
 * the padded result stops a short answer matching inside a longer token.
 */
export function normalizeAnswer(text: string): string {
  const collapsed = (text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return ` ${collapsed} `;
}

/** REQ-130a: padded normalized substring test. */
export function containsAnswer(haystack: string, answer: string): boolean {
  const needle = normalizeAnswer(answer);
  if (needle.trim().length === 0) return false;
  return normalizeAnswer(haystack).includes(needle);
}

function answerTokens(query: string): string[] {
  return normalizeAnswer(query)
    .split(" ")
    .filter((token) => token.length >= 3);
}

/**
 * REQ-130a: the sentence of a passage with the most query-token overlap,
 * earliest offset on a tie.
 */
export function bestSentence(text: string, query: string): BestSentence | null {
  const wanted = new Set(answerTokens(query));
  let best: BestSentence | null = null;
  // Split at sentence punctuation followed by whitespace or end-of-text, so a
  // decimal point ("9.2", "365.25") does not cut a sentence in half.
  const ends: number[] = [];
  for (const match of text.matchAll(/[.!?。！？]+(?=\s|$)/g)) {
    ends.push((match.index ?? 0) + match[0].length);
  }
  const bounds: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  for (const end of ends) {
    bounds.push({ start: cursor, end });
    cursor = end;
  }
  if (cursor < text.length) bounds.push({ start: cursor, end: text.length });

  for (const { start, end } of bounds) {
    const raw = text.slice(start, end);
    const trimmed = raw.trim();
    if (trimmed.length === 0) continue;
    const sentenceStart = start + Math.max(0, raw.indexOf(trimmed));
    const sentenceEnd = sentenceStart + trimmed.length;
    const present = new Set(normalizeAnswer(trimmed).split(" ").filter(Boolean));
    let score = 0;
    for (const token of wanted) if (present.has(token)) score++;
    if (!best || score > best.score) best = { text: trimmed, start: sentenceStart, end: sentenceEnd, score };
  }
  return best;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function mean(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}

function passageSpanInPage(page: string, passage: RankedPassage, sentence: BestSentence): { start: number; end: number } {
  // The passage carries its span anchor in the source page, but passages are
  // cleaned before ranking, so recover the sentence by matching its text. The
  // arithmetic fallback keeps offsets inside the page when the text was
  // normalized away; the citation check then fails honestly if it is wrong.
  const from = Math.max(0, passage.start);
  let index = page.indexOf(sentence.text, from);
  if (index === -1) index = page.indexOf(sentence.text);
  if (index !== -1) return { start: index, end: index + sentence.text.length };
  const start = Math.min(page.length, Math.max(0, passage.start + sentence.start));
  const end = Math.min(page.length, start + sentence.text.length);
  return { start, end };
}

function topPassage(results: DeepEnrichedResult[]): RankedPassage | null {
  const first = results[0];
  const passage = first?.passages?.[0];
  if (!passage) return null;
  return passage;
}

/**
 * REQ-130a: run the answer-level lane. Every case goes through
 * `reconcileResults → deepRead → rankPassages` with measurement overrides that
 * let recall observe ranks up to k (`max_pages = k`, `early_exit_score = 1`).
 */
export async function runAnswerBenchmark(
  cases: AnswerCase[],
  k: number = DEFAULT_K,
  deps: AnswerDeps,
  options: AnswerOptions = {},
): Promise<AnswerReport> {
  const supportThreshold = options.supportThreshold ?? DEFAULT_SUPPORT_THRESHOLD;
  const passageSize = options.passageSize ?? DEFAULT_PASSAGE_SIZE;
  const maxPassages = options.maxPassages ?? DEFAULT_MAX_PASSAGES;
  const reconcile = deps.reconcile ?? reconcileResults;
  const deep: DeepConfig = {
    max_pages: k,
    max_total_pages: options.deep?.max_total_pages ?? 8,
    concurrency: options.deep?.concurrency ?? 4,
    early_exit_score: 1,
    max_ms: options.deep?.max_ms ?? 8000,
    detect_date: options.deep?.detect_date ?? false,
  };

  const rows: AnswerCaseMetrics[] = [];
  for (const entry of cases) {
    const candidates = deps.search ? await deps.search(entry) : entry.results;
    const reconciled = reconcile(candidates, entry.query);
    // Capture each fetched page once so the citation check reads the same
    // content the ranker saw rather than fetching a second time.
    const pages = new Map<string, string>();
    const captureFetch = async (url: string): Promise<DeepFetchResult | null> => {
      const page = await deps.fetch(url);
      if (page) pages.set(url, page.content);
      return page;
    };
    const read = await deepRead(entry.query, reconciled, deep, passageSize, maxPassages, k, captureFetch, {
      rank: rankPassages,
    });
    const results = read.results;
    const passage = topPassage(results);
    const topScore = results[0]?.top_score ?? 0;
    const abstained = passage === null || topScore < supportThreshold;
    const answer = entry.answer ?? "";
    const hasAnswer = entry.answerable && answer.trim().length > 0;

    const recalled = hasAnswer
      ? results.slice(0, k).some((result) =>
          (result.passages ?? []).some((candidate) => containsAnswer(candidate.text, answer)),
        )
      : false;

    let extractive = 0;
    let citationsEmitted = 0;
    let supported = 0;
    const sentence = passage ? bestSentence(passage.text, entry.query) : null;
    if (hasAnswer && passage && sentence) {
      extractive = containsAnswer(sentence.text, answer) ? 1 : 0;
      const sourceUrl = results[0]?.url ?? entry.results[0]?.url ?? "";
      const page = pages.get(sourceUrl);
      if (page !== undefined) {
        const span = passageSpanInPage(page, passage, sentence);
        citationsEmitted = 1;
        supported = containsAnswer(page.slice(span.start, span.end), answer) ? 1 : 0;
      }
    }

    rows.push({
      id: entry.id,
      task_type: entry.task_type,
      answerable: entry.answerable,
      answer_recall_at_k: recalled ? 1 : 0,
      extractive_answer_accuracy: extractive,
      citation_support_precision: citationsEmitted === 0 ? 0 : supported / citationsEmitted,
      citations_emitted: citationsEmitted,
      supported_citations: supported,
      abstained,
      top_score: round(topScore),
    });
  }

  const answerableRows = rows.filter((row) => row.answerable);
  const abstainRows = rows.filter((row) => !row.answerable);
  const metrics: AnswerAggregate = {
    answer_recall_at_k: round(mean(answerableRows.map((row) => row.answer_recall_at_k))),
    extractive_answer_accuracy: round(mean(answerableRows.map((row) => row.extractive_answer_accuracy))),
    citation_support_precision: round(mean(answerableRows.map((row) => row.citation_support_precision))),
    abstention_recall: round(mean(abstainRows.map((row) => (row.abstained ? 1 : 0)))),
    false_abstention: round(mean(answerableRows.map((row) => (row.abstained ? 1 : 0)))),
  };

  return {
    k,
    support_threshold: supportThreshold,
    corpus: rows.length,
    answerable: answerableRows.length,
    must_abstain: abstainRows.length,
    metrics,
    cases: rows,
  };
}

/**
 * REQ-130a: compare measured metrics to the committed baseline. In every
 * metric but false abstention a drop beyond the tolerance is a regression; for
 * false abstention a rise is the regression.
 */
export function compareToBaseline(
  baseline: AnswerBaseline,
  report: AnswerReport,
  tolerance: number = TOLERANCE,
): BaselineViolation[] {
  const violations: BaselineViolation[] = [];
  const keys: Array<keyof AnswerAggregate> = [
    "answer_recall_at_k",
    "extractive_answer_accuracy",
    "citation_support_precision",
    "abstention_recall",
    "false_abstention",
  ];
  for (const metric of keys) {
    const base = baseline.metrics[metric];
    const observed = report.metrics[metric];
    const delta = observed - base;
    const regressed =
      metric === "false_abstention"
        ? delta > tolerance + TOLERANCE_EPSILON
        : delta < -tolerance - TOLERANCE_EPSILON;
    if (regressed) violations.push({ metric, baseline: base, observed, delta: round(delta) });
  }
  return violations;
}
