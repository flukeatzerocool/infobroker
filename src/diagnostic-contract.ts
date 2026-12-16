// @implements REQ-141
// Shared diagnostic vocabulary for provider attempt trails and successful
// empty outcomes (REQ-141). One module owns the attempt/empty types, the
// canonical sequence used by batch responses, first-win per-scope attempt
// de-duplication, error-to-outcome classification, skip entries, and the
// empty-result metadata helper so every tool reports them the same way.
import { sanitizeErrorMessage } from "./lib/sanitize-error.js";
import { TimeoutError } from "./lib/timeout.js";
import { ParseError, RetryableError } from "./retry.js";

export type AttemptOutcome =
  | "ok"
  | "cooldown"
  | "quota_exhausted"
  | "empty"
  | "content_filtered"
  | "timeout"
  | "rate_limited"
  | "parse_error"
  | "provider_unavailable"
  | "unusable"
  | "cancelled";

export type AttemptReason =
  | "hedge_lost"
  | "quality_deadline"
  | "caller"
  | "unauthenticated"
  | "missing_url"
  | "disabled"
  | "unconfigured"
  | "no_search";

export interface AttemptEntry {
  provider: string;
  outcome: AttemptOutcome;
  ms?: number;
  reason?: AttemptReason;
  detail?: string;
  query?: string;
  claim_index?: number;
}

export const ATTEMPT_TRAIL_MAX_ENTRIES = 64;
export const ATTEMPT_TEXT_MAX_CHARS = 240;

function boundText(value: string): string {
  return value.length > ATTEMPT_TEXT_MAX_CHARS
    ? `${value.slice(0, ATTEMPT_TEXT_MAX_CHARS - 1)}…`
    : value;
}

/**
 * Bound and sanitize an attempt trail without mutating the input. Entries are
 * capped at 64 in insertion order, each detail is sanitized and trimmed
 * (dropped when empty), and detail plus query scope are capped at 240
 * characters with a trailing ellipsis. Every returned entry is a fresh copy.
 */
export function boundAttemptTrail(entries: readonly AttemptEntry[]): AttemptEntry[] {
  return entries.slice(0, ATTEMPT_TRAIL_MAX_ENTRIES).map((entry) => {
    const copy: AttemptEntry = { ...entry };
    if (copy.detail !== undefined) {
      const detail = boundText(sanitizeErrorMessage(copy.detail).trim());
      if (detail.length > 0) copy.detail = detail;
      else delete copy.detail;
    }
    if (copy.query !== undefined) copy.query = boundText(copy.query);
    return copy;
  });
}

export type NoResultsReason =
  | "all_providers_empty"
  | "ambiguous_requirements"
  | "filtered_empty"
  | "suggest_empty"
  | "expand_empty"
  | "research_empty"
  | "empty_store"
  | "no_matches"
  | "no_evidence"
  | "no_active_providers"
  | "crawl_empty";

/**
 * Canonical attempt sequence for shared disclosure and batch lifting: order is
 * preserved, `ms` and per-call scope are dropped, and `reason`/`detail` appear
 * only when defined.
 */
export function canonicalAttemptSequence(
  entries: readonly AttemptEntry[],
): Array<Pick<AttemptEntry, "provider" | "outcome" | "reason" | "detail">> {
  return entries.map((entry) => ({
    provider: entry.provider,
    outcome: entry.outcome,
    ...(entry.reason !== undefined ? { reason: entry.reason } : {}),
    ...(entry.detail !== undefined ? { detail: entry.detail } : {}),
  }));
}

/**
 * First-win attempt sink keyed by provider and optional scope. A later entry
 * for the same `[provider, query, claim_index]` key is ignored, so hedged or
 * repeated settlements cannot duplicate a provider's trail.
 */
export class AttemptSink {
  private readonly recorded = new Map<string, AttemptEntry>();

  record(entry: AttemptEntry): void {
    const key = JSON.stringify([entry.provider, entry.query ?? null, entry.claim_index ?? null]);
    if (this.recorded.has(key)) return;
    this.recorded.set(key, { ...entry });
  }

  entries(): AttemptEntry[] {
    return [...this.recorded.values()].map((entry) => ({ ...entry }));
  }
}

function statusOf(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : undefined;
}

function nameOf(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const name = (error as { name?: unknown }).name;
  return typeof name === "string" ? name : undefined;
}

function codeOf(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return error === null || error === undefined ? "" : String(error);
}

/**
 * Map a provider error to an attempt outcome. Cancellation maps to `cancelled`
 * with no reason: callers know whether it was `caller`, `hedge_lost`, or
 * `quality_deadline`. A sanitized non-empty message is carried as `detail`;
 * timing is never inferred here.
 */
export function classifyAttemptError(error: unknown, provider: string): AttemptEntry {
  const name = nameOf(error);
  const status = statusOf(error);
  const code = codeOf(error);
  const message = messageOf(error);
  const outcome: AttemptOutcome =
    error instanceof TimeoutError || name === "TimeoutError" || status === 408
      ? "timeout"
      : name === "AbortError" ||
          code === "ABORT_ERR" ||
          /\babort(?:ed)?\b|operation was aborted/i.test(message)
        ? "cancelled"
        : (error instanceof RetryableError && error.status === 429) ||
            status === 429 ||
            /\b429\b|rate.?limit|too many requests/i.test(message)
          ? "rate_limited"
          : error instanceof ParseError || name === "ParseError" || name === "BotChallengeError"
            ? "parse_error"
            : "provider_unavailable";
  const detail = sanitizeErrorMessage(message).trim();
  return {
    provider,
    outcome,
    ...(detail.length > 0 ? { detail } : {}),
  };
}

export function skipAttempt(
  provider: string,
  outcome: AttemptOutcome,
  reason?: AttemptReason,
): AttemptEntry {
  return { provider, outcome, ...(reason ? { reason } : {}) };
}

export function buildNoResultsMeta(args: {
  empty: boolean;
  reason?: NoResultsReason;
  attempts?: readonly AttemptEntry[];
}): { no_results_reason?: NoResultsReason; attempts?: AttemptEntry[] } {
  if (!args.empty) return {};
  const out: { no_results_reason?: NoResultsReason; attempts?: AttemptEntry[] } = {};
  if (args.reason !== undefined) out.no_results_reason = args.reason;
  if (args.attempts && args.attempts.length > 0) out.attempts = [...args.attempts];
  return out;
}
