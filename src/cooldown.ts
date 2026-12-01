// @implements REQ-038 REQ-038a
// Per-provider circuit state (closed / open / half-open) with escalating
// benches and an optional panic pick. Pure state + predicates so the contract
// is unit-testable without network access. Open skips the provider; half-open
// allows one probe; a success closes the circuit.
import { RetryableError, BotChallengeError } from "./retry.js";
import { jitterBench, pickPanicProvider, type PanicCandidate } from "./circuit-policy.js";

export type CircuitState = "closed" | "open" | "half-open";

interface CircuitEntry {
  openUntil: number;
  /** How many times this provider has been opened; drives the bench ladder. */
  opens: number;
}

const circuits = new Map<string, CircuitEntry>();
let jitterRatio = 0;

/** Test seam: pin jitter so a bench is exactly the configured duration. */
export function setCircuitJitterRatioForTests(ratio: number): void {
  jitterRatio = ratio;
}

export function cooldownDurationMs(duration: number | undefined): number {
  return typeof duration === "number" && duration >= 0 ? duration : 0;
}

/**
 * Open a provider's circuit. `durationMs` is the base bench; jitter is applied
 * only when a non-zero ratio is configured, so the default path is exact.
 */
export function markCooldown(slug: string, durationMs: number, now: number = Date.now()): void {
  if (durationMs <= 0) return;
  const existing = circuits.get(slug);
  circuits.set(slug, {
    openUntil: now + jitterBench(durationMs, jitterRatio),
    opens: (existing?.opens ?? 0) + 1,
  });
}

/** REQ-038a: current state; an expired open becomes half-open until probed. */
export function circuitState(slug: string, now: number = Date.now()): CircuitState {
  const entry = circuits.get(slug);
  if (!entry) return "closed";
  if (now < entry.openUntil) return "open";
  return entry.opens > 0 ? "half-open" : "closed";
}

/** REQ-038: an open circuit is skipped without a new outbound call. */
export function inCooldown(slug: string, now: number = Date.now()): boolean {
  return circuitState(slug, now) === "open";
}

export function cooldownRemainingMs(slug: string, now: number = Date.now()): number {
  const entry = circuits.get(slug);
  if (!entry) return 0;
  return Math.max(0, entry.openUntil - now);
}

/** How many times this provider has opened; the caller escalates the ladder. */
export function circuitOpenCount(slug: string): number {
  return circuits.get(slug)?.opens ?? 0;
}

/** REQ-111b: clear one circuit, or every circuit when no slug is given. */
export function resetCircuit(slug?: string): void {
  if (slug === undefined) circuits.clear();
  else circuits.delete(slug);
}

/** A success closes the circuit and clears the escalation. */
export function markCircuitSuccess(slug: string): void {
  circuits.delete(slug);
}

export interface ActiveCooldown {
  provider: string;
  remaining_ms: number;
  state: CircuitState;
}

/** REQ-111a: active circuits, longest remaining first, for response notices. */
export function activeCooldowns(now: number = Date.now()): ActiveCooldown[] {
  const out: ActiveCooldown[] = [];
  for (const [provider, entry] of circuits) {
    const remaining = Math.max(0, entry.openUntil - now);
    const state = remaining > 0 ? "open" : "half-open";
    out.push({ provider, remaining_ms: remaining, state });
    if (remaining === 0) circuits.delete(provider);
  }
  return out.sort((a, b) => b.remaining_ms - a.remaining_ms || a.provider.localeCompare(b.provider));
}

/** REQ-038a: panic pick over the candidates the caller found cooling down. */
export function panicPick(candidates: PanicCandidate[]): string | undefined {
  return pickPanicProvider(candidates);
}

// A failure that should put the provider in cooldown: a rate-limit response
// (HTTP 429) or a provider-declared bot challenge. Transient 503s are left to
// the retry policy and do not cool the provider down.
export function shouldCooldown(e: unknown): boolean {
  return e instanceof BotChallengeError || (e instanceof RetryableError && e.status === 429);
}
