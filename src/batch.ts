// @implements REQ-020 REQ-021 REQ-021k REQ-076a
import { canonicalAttemptSequence } from "./diagnostic-contract.js";
import { matchQuality, type MatchQuality } from "./rerank.js";
import { canonicalUrl } from "./source-family.js";
import { semanticRelevanceScores } from "./dedup.js";
import { DEFAULT_SOURCE_QUALITY_WEIGHT } from "./source-quality.js";
import type { ResearchGroup } from "./research.js";
import type { SearchRelevance } from "./search-relevance.js";
import type { AttemptEntry, NoResultsReason, SearchResult } from "./types.js";
export const MAX_BATCH_INPUTS = 5;

/**
 * REQ-076a: blend keeps cached KB rows beside the fresh external results.
 * An external row wins a URL duplicate because it is fresher; the displaced
 * cached rows are counted rather than silently discarded.
 */
export function mergeKnowledgeBaseResults(
  external: SearchResult[],
  cached: SearchResult[],
): { results: SearchResult[]; duplicates: number } {
  if (cached.length === 0) return { results: external, duplicates: 0 };
  const externalUrls = new Set(external.map((r) => canonicalUrl(r.url)));
  const kept = cached.filter((r) => !externalUrls.has(canonicalUrl(r.url)));
  return { results: [...external, ...kept], duplicates: cached.length - kept.length };
}

export type KbRecallState = "hit" | "miss" | "blended" | "skipped" | "not_applicable" | "unavailable";

/**
 * REQ-076a: the response reports the recall state and the blended result count.
 * A blend that kept no cached row still reports "blended" with a count of zero,
 * so a caller can tell "blend ran and found nothing cached" from "blend did not
 * run"; every other recall state carries no count.
 */
export function blendResponseMeta(args: {
  kbRecall: KbRecallState;
  externalCount: number;
  finalCount: number;
  duplicates: number;
}): Record<string, unknown> {
  if (args.kbRecall !== "blended") return { kb_recall: args.kbRecall };
  return {
    kb_recall: args.kbRecall,
    kb_results: args.finalCount - args.externalCount,
    kb_duplicates: args.duplicates,
  };
}

/** REQ-021k: a batch input that is an HTTP(S) URL is echoed as `url`. */
const HTTP_URL_RE = /^https?:\/\//i;

/**
 * REQ-020i/REQ-021k: request-level metadata a batch copies from its first
 * successful item. Every other field is aggregated, lifted only when every
 * successful item agrees, or kept per query; unknown keys are never inherited
 * by spreading one item's meta.
 */
const FIRST_SUCCESS_META_KEYS = [
  "fallback_used",
  "direction",
  "processing",
  "effort",
  "quota_remaining",
  "server_filters",
  "include_domains",
  "content_policy",
  "language_unsupported",
  "rescued_providers",
] as const;

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function capInputs(items: string[]): string[] {
  return items.slice(0, MAX_BATCH_INPUTS);
}

export interface CoerceOptions {
  // When true, a string that looks like a JSON array but does not parse is an
  // error. URLs never start with "[" legitimately, so callers that take URLs
  // pass true; free-text queries may start with "[" and pass false.
  strictArraySyntax?: boolean;
}

export interface CoercedStringArray {
  values?: string[];
  error?: { message: string; remediation: string };
}

// Accepts a plain string, a real array, or the JSON-encoded array string that
// clients sometimes send for a union-typed input (observed in session logs).
export function coerceStringArray(value: unknown, options: CoerceOptions = {}): CoercedStringArray {
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return { error: { message: "empty array input", remediation: "Pass at least one string value" } };
    }
    if (value.some((v) => typeof v !== "string" || v.trim() === "")) {
      return { error: { message: "array input contains a non-string or empty value", remediation: "Pass an array of non-empty strings" } };
    }
    return { values: capInputs(value.map((v) => (v as string).trim())) };
  }

  if (typeof value !== "string") {
    return { error: { message: "input must be a string or an array of strings", remediation: "Pass a string or an array of up to five strings" } };
  }

  const trimmed = value.trim();
  const looksLikeArray = trimmed.startsWith("[") && trimmed.endsWith("]");
  if (looksLikeArray) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return coerceStringArray(parsed, options);
      }
    } catch {
      if (options.strictArraySyntax) {
        return { error: { message: "malformed JSON array input", remediation: "Pass a valid JSON array of strings, or a single string" } };
      }
    }
    if (options.strictArraySyntax) {
      return { error: { message: "input is not a JSON array of strings", remediation: "Pass a valid JSON array of strings, or a single string" } };
    }
  }

  if (trimmed === "") {
    return { error: { message: "empty input", remediation: "Pass a non-empty string" } };
  }
  return { values: [trimmed] };
}

interface EnvelopeOk {
  status: "ok";
  provider: string;
  /** REQ-020i: a research envelope carries its payload in `groups` and has no top-level `results`. */
  results?: Array<{ url?: string; provider?: string; [k: string]: unknown }>;
  /** REQ-020f/REQ-020i: grouped research payload, one entry per query variant. */
  groups?: ResearchGroup[];
  meta?: Record<string, unknown>;
  /** REQ-021b: the question a question-mode item was ranked against. */
  question?: string;
  /** REQ-021b: passage content or full content for a question-mode item. */
  extraction_mode?: string;
  /** REQ-021b: ranked passages, each with a relevance score. */
  snippets?: Array<{ text: string; score: number; index: number; start?: number; end?: number }>;
  /** REQ-021b: best passage score for a question-mode item. */
  top_score?: number;
  /** REQ-021b: no-match note when no passage addressed the question. */
  note?: string;
  truncated?: boolean;
  output_path?: string;
}

interface EnvelopeError {
  status: "error";
  provider: string;
  error?: {
    code: string;
    message: string;
    remediation?: string;
    details?: { attempts?: AttemptEntry[] } & Record<string, unknown>;
  };
  /** REQ-020i: per-input metadata, carried on the all-fail envelope too. */
  meta?: { per_query?: PerInputMeta[] } & Record<string, unknown>;
}

type Envelope = EnvelopeOk | EnvelopeError;

export function parseEnvelope(text: string): Envelope {
  const t = text.trim();
  if (t.startsWith("[OK]")) {
    return JSON.parse(t.slice(4)) as EnvelopeOk;
  }
  if (t.startsWith("[ERROR]")) {
    return JSON.parse(t.slice(7)) as EnvelopeError;
  }
  throw new Error("unrecognized envelope prefix");
}

export interface PerInputMeta {
  query: string;
  /** REQ-021k: the input echoed when it is an HTTP(S) URL. */
  url?: string;
  provider: string;
  status: "ok" | "error";
  result_count: number;
  truncated?: boolean;
  output_path?: string;
  /** REQ-020h: results excluded by the source-quality blocklist for this query. */
  blocked_count?: number;
  /** REQ-021b: extraction mode for a question-mode item. */
  extraction_mode?: string;
  /** REQ-021b: number of ranked passages returned for this item. */
  passages_returned?: number;
  /** REQ-021k: retained ranked passages for this item. */
  passages?: Array<{ text: string; score: number; index: number; start?: number; end?: number }>;
  /** REQ-021b: best passage score for this item. */
  top_score?: number;
  /** REQ-021b: deterministic match-quality band for this item. */
  match_quality?: MatchQuality;
  /** REQ-021b: no-match note for this item. */
  note?: string;
  /** REQ-002: the error for a failed item in a partially successful batch. */
  error?: {
    code: string;
    message: string;
    remediation?: string;
    details?: { attempts?: AttemptEntry[] } & Record<string, unknown>;
  };
  /** Per-query attempt trail carried from the item's response metadata. */
  attempts?: AttemptEntry[];
  /** Why a successful zero-result item is empty. */
  no_results_reason?: NoResultsReason;
  /** REQ-020i: a research element's grouped payload. */
  groups?: ResearchGroup[];
  /** Per-query task type reported by the item's response metadata. */
  task_type?: string;
  /** Per-query resolved knowledge-base collection. */
  collection?: string;
  /** REQ-141: per-query relevance band summary. */
  relevance?: SearchRelevance;
  /** Per-query knowledge-base recall state. */
  kb_recall?: string;
  /** Per-query knowledge-base result count. */
  kb_results?: number;
  /** Per-query knowledge-base duplicate count. */
  kb_duplicates?: number;
  /** Per-query parameters the provider ignored. */
  ignored_params?: string[];
  /** Per-query query operators the provider ignored. */
  ignored_operators?: string[];
}

export interface BatchItem {
  query: string;
  envelope: string;
}

function dedupeByUrl(results: Array<{ url?: string; [k: string]: unknown }>): Array<{ url?: string; [k: string]: unknown }> {
  const seen = new Set<string>();
  const out: Array<{ url?: string; [k: string]: unknown }> = [];
  for (const r of results) {
    const key = r.url || "";
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    out.push(r);
  }
  return out;
}

export interface MergeOptions {
  /** Search batches order by own-query relevance; fetch batches keep input order. */
  order?: "query-relevance" | "input";
  qualityWeight?: number;
  qualityScore?: (row: { url?: string; [k: string]: unknown }) => number;
  relevanceScores?: (query: string, texts: string[]) => number[];
}

// Merge per-input envelopes into a single envelope. Results are flattened in
// input order and URL-deduplicated; per-input provenance is recorded in meta.
export function mergeItems(items: BatchItem[], options: MergeOptions = {}): Envelope {
  const perQuery: PerInputMeta[] = [];
  const okItems: Array<{ query: string; index: number; env: EnvelopeOk }> = [];
  let firstError: EnvelopeError | undefined;

  for (const [itemIndex, item] of items.entries()) {
    let env: Envelope;
    try {
      env = parseEnvelope(item.envelope);
    } catch {
      env = { status: "error", provider: "system", error: { code: "internal_error", message: "batch item failed to parse", remediation: "retry the query individually to isolate the failing provider" } };
    }
    if (env.status === "ok") {
      okItems.push({ query: item.query, index: itemIndex, env });
      // REQ-020i: a research element has no top-level `results`; its grouped
      // payload is carried in per-input metadata and must not crash the merge.
      const envResults = env.results ?? [];
      const blockedCount = env.meta?.["blocked_count"];
      // REQ-020i: `search_web` deep puts ranked passages on each result rather
      // than on the envelope, so both shapes count toward the element's total.
      const resultPassages = envResults.flatMap((result) =>
        Array.isArray((result as { passages?: unknown }).passages)
          ? ((result as { passages: NonNullable<PerInputMeta["passages"]> }).passages)
          : []
      );
      const passages = env.snippets ?? (resultPassages.length > 0 ? resultPassages : undefined);
      // REQ-021k / F-R4-D-1: an envelope that reports its own extraction
      // metadata (a no-match fetch reports zero passages and a "none" band) is
      // believed rather than re-derived from snippets it never carried.
      const reportedPassages =
        typeof env.meta?.["passages_returned"] === "number" ? (env.meta["passages_returned"] as number) : undefined;
      const passagesReturned = reportedPassages ?? passages?.length;
      const band: MatchQuality | undefined = passages
        ? matchQuality(env.top_score, passages.length)
        : typeof env.meta?.["match_quality"] === "string"
          ? (env.meta["match_quality"] as MatchQuality)
          : undefined;
      const itemAttempts = Array.isArray(env.meta?.["attempts"])
        ? (env.meta["attempts"] as AttemptEntry[])
        : undefined;
      const envTaskType = env.meta?.["task_type"];
      const envCollection = env.meta?.["collection"];
      const envRelevance = env.meta?.["relevance"];
      const envKbRecall = env.meta?.["kb_recall"];
      const envKbResults = env.meta?.["kb_results"];
      const envKbDuplicates = env.meta?.["kb_duplicates"];
      const envIgnoredParams = env.meta?.["ignored_params"];
      const envIgnoredOperators = env.meta?.["ignored_operators"];
      perQuery.push({
        query: item.query,
        ...(HTTP_URL_RE.test(item.query) ? { url: item.query } : {}),
        provider: env.provider,
        status: "ok",
        result_count: env.groups
          ? env.groups.reduce((sum, group) => sum + group.results.length, 0)
          : envResults.length,
        ...(env.groups ? { groups: env.groups } : {}),
        ...(itemAttempts ? { attempts: itemAttempts } : {}),
        ...(typeof env.meta?.["no_results_reason"] === "string"
          ? { no_results_reason: env.meta["no_results_reason"] as NoResultsReason }
          : {}),
        ...(typeof envTaskType === "string" ? { task_type: envTaskType } : {}),
        ...(typeof envCollection === "string" ? { collection: envCollection } : {}),
        ...(typeof envRelevance === "object" && envRelevance !== null && !Array.isArray(envRelevance)
          ? { relevance: envRelevance as SearchRelevance }
          : {}),
        ...(typeof envKbRecall === "string" ? { kb_recall: envKbRecall } : {}),
        ...(typeof envKbResults === "number" && Number.isFinite(envKbResults) ? { kb_results: envKbResults } : {}),
        ...(typeof envKbDuplicates === "number" && Number.isFinite(envKbDuplicates)
          ? { kb_duplicates: envKbDuplicates }
          : {}),
        ...(isStringArray(envIgnoredParams) ? { ignored_params: [...envIgnoredParams] } : {}),
        ...(isStringArray(envIgnoredOperators) ? { ignored_operators: [...envIgnoredOperators] } : {}),
        ...(env.truncated ? { truncated: true, output_path: env.output_path } : {}),
        ...(typeof blockedCount === "number" ? { blocked_count: blockedCount } : {}),
        ...(env.extraction_mode ? { extraction_mode: env.extraction_mode } : {}),
        ...(typeof env.top_score === "number" ? { top_score: env.top_score } : {}),
        ...(passagesReturned !== undefined ? { passages_returned: passagesReturned } : {}),
        ...(passages ? { passages } : {}),
        ...(env.note ? { note: env.note } : {}),
        ...(band ? { match_quality: band } : {}),
      });
    } else {
      if (!firstError) firstError = env;
      perQuery.push({
        query: item.query,
        ...(HTTP_URL_RE.test(item.query) ? { url: item.query } : {}),
        provider: env.provider,
        status: "error",
        result_count: 0,
        ...(env.error
          ? {
              error: {
                code: env.error.code,
                message: env.error.message,
                ...(env.error.remediation ? { remediation: env.error.remediation } : {}),
                ...(env.error.details ? { details: { ...env.error.details } } : {}),
              },
            }
          : {}),
      });
    }
  }

  if (okItems.length === 0) {
    if (firstError) return { ...firstError, meta: { per_query: perQuery } };
    return { status: "error", provider: "none", error: { code: "internal_error", message: "no results", remediation: "retry with a different query or provider" } };
  }

  const firstOk = okItems[0].env;
  // REQ-021: every merged result names the renderer that served it, and keeps
  // the item's own question-mode extraction fields. An existing per-result
  // provider (search_web) is preserved.
  const mergedRows = dedupeByUrl(
    okItems.flatMap((o) =>
      (o.env.results ?? []).map((r) => ({
        ...r,
        query: o.query,
        query_index: o.index,
        provider: r.provider ?? o.env.provider,
        ...(o.env.snippets ? { snippets: o.env.snippets } : {}),
        ...(typeof o.env.top_score === "number" ? { top_score: o.env.top_score } : {}),
        ...(o.env.extraction_mode ? { extraction_mode: o.env.extraction_mode } : {}),
        ...(o.env.note ? { note: o.env.note } : {}),
      }))
    )
  );
  let results: typeof mergedRows;
  if (options.order === "input") {
    results = mergedRows;
  } else {
    const qualityWeight = options.qualityWeight ?? DEFAULT_SOURCE_QUALITY_WEIGHT;
    const qualityOf = options.qualityScore ?? (() => 0);
    const relevanceOf = options.relevanceScores ?? semanticRelevanceScores;
    const textsFor = (row: Record<string, unknown>): string =>
      `${typeof row.title === "string" ? row.title : ""} ${typeof row.snippet === "string" ? row.snippet : ""}`;
    const groups = new Map<string, number[]>();
    mergedRows.forEach((row, index) => {
      const query = typeof row.query === "string" ? row.query : "";
      const bucket = groups.get(query);
      if (bucket) bucket.push(index);
      else groups.set(query, [index]);
    });
    const relevance = new Array<number>(mergedRows.length).fill(0);
    for (const [query, indexes] of groups) {
      const scores = relevanceOf(query, indexes.map((index) => textsFor(mergedRows[index]!)));
      indexes.forEach((index, position) => {
        relevance[index] = scores[position] ?? 0;
      });
    }
    const scored = mergedRows.map((row, order) => ({
      row,
      order,
      score: relevance[order]! + qualityWeight * qualityOf(row),
    }));
    results = scored
      .sort((a, b) => b.score - a.score || a.order - b.order)
      .map((entry) => entry.row);
  }
  // REQ-021b: a question is a batch-level input; lift it only when every item
  // agrees on it. Extraction mode and note stay per result because they differ
  // per page.
  const questions = new Set(
    okItems.map((o) => o.env.question).filter((q): q is string => typeof q === "string" && q.length > 0)
  );
  const sharedQuestion = questions.size === 1 ? [...questions][0] : undefined;
  const hasBlockedCount = okItems.some((o) => typeof o.env.meta?.["blocked_count"] === "number");
  const blockedTotal = okItems.reduce((sum, o) => {
    const count = o.env.meta?.["blocked_count"];
    return sum + (typeof count === "number" ? count : 0);
  }, 0);
  const topScores = okItems
    .map((o) => o.env.top_score)
    .filter((score): score is number => typeof score === "number" && Number.isFinite(score));
  const bestScore = topScores.length > 0 ? Math.max(...topScores) : undefined;
  const totalPassages = okItems.reduce((sum, o) => sum + (o.env.snippets?.length ?? 0), 0);
  // REQ-020i/REQ-021k: a batch reports the aggregate time its items took. The
  // items run concurrently and each reports its own elapsed time, so the batch
  // total is their sum — reporting the first item's time under-reports the work.
  const elapsedValues = okItems
    .map((o) => o.env.meta?.["query_time_ms"])
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  const totalElapsed = elapsedValues.length > 0 ? elapsedValues.reduce((sum, value) => sum + value, 0) : undefined;
  // REQ-127: analysis is computed over the merged set by the handler, so only
  // the explicit request-level allowlist is copied from the first success.
  const firstMeta = firstOk.meta ?? {};
  const inheritedMeta: Record<string, unknown> = {};
  for (const key of FIRST_SUCCESS_META_KEYS) {
    if (Object.hasOwn(firstMeta, key)) inheritedMeta[key] = firstMeta[key];
  }

  // A batch lifts attempts to the top level only when no item failed and every
  // successful item produced the same canonical sequence (ms and scope are
  // omitted from the shared sequence).
  const canonicalSequences = okItems.map(({ env }) => {
    const entries = Array.isArray(env.meta?.["attempts"]) ? (env.meta["attempts"] as AttemptEntry[]) : [];
    return canonicalAttemptSequence(entries);
  });
  const firstSequence = canonicalSequences[0] ?? [];
  const identicalAttempts =
    firstError === undefined &&
    firstSequence.length > 0 &&
    canonicalSequences.every(
      (sequence) =>
        sequence.length > 0 && JSON.stringify(sequence) === JSON.stringify(firstSequence)
    );

  const okRows = perQuery.filter((row) => row.status === "ok");
  const uniformValue = (key: keyof PerInputMeta): unknown => {
    if (firstError !== undefined || okRows.length === 0) return undefined;
    if (!okRows.every((row) => row[key] !== undefined)) return undefined;
    const first = okRows[0]![key];
    const expected = JSON.stringify(first);
    return okRows.every((row) => JSON.stringify(row[key]) === expected) ? first : undefined;
  };
  const sharedTaskType = uniformValue("task_type");
  const sharedCollection = uniformValue("collection");
  const sharedRelevance = uniformValue("relevance");
  const sharedKbRecall = uniformValue("kb_recall");
  const sharedKbResults = uniformValue("kb_results");
  const sharedKbDuplicates = uniformValue("kb_duplicates");
  const sharedIgnoredParams = uniformValue("ignored_params");
  const sharedIgnoredOperators = uniformValue("ignored_operators");

  const allOkEmpty = okRows.length > 0 && okRows.every((row) => row.result_count === 0);
  const emptyReasons = okRows
    .map((row) => row.no_results_reason)
    .filter((reason): reason is NoResultsReason => typeof reason === "string");
  const topNoResultsReason =
    firstError === undefined &&
    allOkEmpty &&
    emptyReasons.length === okRows.length &&
    new Set(emptyReasons).size === 1
      ? emptyReasons[0]
      : undefined;

  return {
    status: "ok",
    provider: firstOk.provider,
    ...(sharedQuestion ? { question: sharedQuestion } : {}),
    results,
    meta: {
      ...inheritedMeta,
      ...(totalElapsed !== undefined ? { query_time_ms: totalElapsed } : {}),
      ...(hasBlockedCount ? { blocked_count: blockedTotal } : {}),
      ...(bestScore !== undefined ? { top_score: bestScore } : {}),
      ...(identicalAttempts ? { attempts: firstSequence } : {}),
      ...(topNoResultsReason ? { no_results_reason: topNoResultsReason } : {}),
      ...(sharedTaskType !== undefined ? { task_type: sharedTaskType } : {}),
      ...(sharedCollection !== undefined ? { collection: sharedCollection } : {}),
      ...(sharedRelevance !== undefined ? { relevance: sharedRelevance } : {}),
      ...(sharedKbRecall !== undefined ? { kb_recall: sharedKbRecall } : {}),
      ...(sharedKbResults !== undefined ? { kb_results: sharedKbResults } : {}),
      ...(sharedKbDuplicates !== undefined ? { kb_duplicates: sharedKbDuplicates } : {}),
      ...(sharedIgnoredParams !== undefined ? { ignored_params: sharedIgnoredParams } : {}),
      ...(sharedIgnoredOperators !== undefined ? { ignored_operators: sharedIgnoredOperators } : {}),
      match_quality: matchQuality(bestScore, totalPassages),
      per_query: perQuery,
    },
  };
}
