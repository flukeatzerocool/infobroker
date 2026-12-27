// @implements REQ-024b
// Provider operational history: the most recent success and the most recent
// error per provider, recorded by search/fetch traffic and read by the
// `inspect_providers` health action. Extracted from src/index.ts so the read
// side is unit-testable and a test can start from a known-empty history.
//
// The display fields (last success/error, yield, outcomes) are process-local
// observability. The failure streak is shared through provider-state so the
// circuit threshold sees every process's failures.
import { bumpFailureStreakShared, resetFailureStreakShared } from "./provider-state.js";

export interface ProviderHistoryEntry {
  lastError?: { message: string; timestamp: number };
  lastSuccess?: number;
  /** REQ-024b: result count of the most recent successful search attempt. */
  lastResultCount?: number;
  /** REQ-024b: consecutive successful attempts that returned zero results. */
  zeroResultStreak?: number;
  /** REQ-038: consecutive 5xx/timeout failures, reset by a success. */
  consecutiveFailures?: number;
  /** REQ-038a: bounded recent outcomes, newest last, for the panic pick. */
  outcomes?: Array<{ ok: boolean; ms?: number }>;
}

/** REQ-038a: outcomes retained per provider. */
export const OUTCOME_WINDOW = 20;

const history = new Map<string, ProviderHistoryEntry>();

function entryFor(slug: string): ProviderHistoryEntry {
  let entry = history.get(slug);
  if (!entry) {
    entry = {};
    history.set(slug, entry);
  }
  return entry;
}

/** Record a provider request that returned usable results. */
export function recordProviderSuccess(slug: string, timestamp: number = Date.now(), ms?: number): void {
  const entry = entryFor(slug);
  entry.lastSuccess = timestamp;
  entry.consecutiveFailures = 0;
  resetFailureStreakShared(slug);
  recordOutcome(slug, true, ms);
}

/** REQ-038a: append one bounded outcome; the window is the panic-pick basis. */
export function recordOutcome(slug: string, ok: boolean, ms?: number): void {
  const entry = entryFor(slug);
  const outcomes = entry.outcomes ?? [];
  outcomes.push(ms === undefined ? { ok } : { ok, ms });
  if (outcomes.length > OUTCOME_WINDOW) outcomes.splice(0, outcomes.length - OUTCOME_WINDOW);
  entry.outcomes = outcomes;
}

/** REQ-038a: success share over the bounded window; 0 when unmeasured. */
export function providerSuccessRate(slug: string): number {
  const outcomes = history.get(slug)?.outcomes;
  if (!outcomes || outcomes.length === 0) return 0;
  return outcomes.filter((outcome) => outcome.ok).length / outcomes.length;
}

/** REQ-038: count a persistent failure; returns the new consecutive count. */
export function bumpFailureStreak(slug: string): number {
  const count = bumpFailureStreakShared(slug);
  entryFor(slug).consecutiveFailures = count;
  return count;
}

/**
 * REQ-024b: record the result count of a successful search attempt, including
 * zero. A zero-result attempt is still a success for history purposes — the
 * yield fields are how a silently drifting parser becomes visible.
 */
export function recordSearchYield(slug: string, resultCount: number, timestamp: number = Date.now()): void {
  const entry = entryFor(slug);
  entry.lastResultCount = resultCount;
  entry.lastSuccess = timestamp;
  entry.zeroResultStreak = resultCount === 0 ? (entry.zeroResultStreak ?? 0) + 1 : 0;
}

/** Record a provider request that failed, with its message (never key material). */
export function recordProviderError(slug: string, message: string, timestamp: number = Date.now()): void {
  entryFor(slug).lastError = { message, timestamp };
  recordOutcome(slug, false);
}

/** Read the recorded history for one provider, if any. */
export function providerHistory(slug: string): ProviderHistoryEntry | undefined {
  return history.get(slug);
}

/** Test seam: start from an empty history. */
export function resetProviderHistoryForTests(): void {
  history.clear();
}
