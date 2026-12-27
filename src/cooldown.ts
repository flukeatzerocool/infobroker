// @implements REQ-038 REQ-038a
// Per-provider circuit state (closed / open / half-open) with escalating
// benches and an optional panic pick. Pure state + predicates so the contract
// is unit-testable without network access. Open skips the provider; half-open
// allows one probe; a success closes the circuit.
import { RetryableError, BotChallengeError } from "./retry.js";
import {
  jitterBench,
  pickPanicProvider,
  type CircuitPolicyConfig,
  type PanicCandidate,
} from "./circuit-policy.js";

export type CircuitState = "closed" | "open" | "half-open";

interface CircuitEntry {
  openUntil: number;
  /** How many times this provider has been opened; drives the bench ladder. */
  opens: number;
}

const circuits = new Map<string, CircuitEntry>();
let jitterRatio = 0;
let jitterRandom: () => number = Math.random;

/**
 * REQ-038a: bind the configured circuit policy to this module. Called on load
 * and on every reload, so `output.circuit.jitter_ratio` is actually applied.
 * The random source exists so a test can prove the wired path offline;
 * production passes none.
 */
export function configureCircuit(
  policy: Partial<CircuitPolicyConfig> = {},
  random: () => number = Math.random,
): void {
  const ratio = policy.jitter_ratio;
  jitterRatio = typeof ratio === "number" && Number.isFinite(ratio) ? Math.min(Math.max(0, ratio), 1) : 0;
  jitterRandom = random;
}

/** Test seam: delegates to `configureCircuit` so there is one entry point. */
export function setCircuitJitterRatioForTests(ratio: number): void {
  configureCircuit({ jitter_ratio: ratio });
}

/** The bound jitter ratio; diagnostics and the config→behaviour test read it. */
export function circuitJitterRatio(): number {
  return jitterRatio;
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
  // A failure reported while the circuit is already open coalesces into the
  // in-flight bench: do not increment the ladder or shorten the open window.
  if (existing && now < existing.openUntil) return;
  circuits.set(slug, {
    openUntil: now + jitterBench(durationMs, jitterRatio, jitterRandom),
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

/**
 * REQ-111a: active holds, longest remaining first, for response notices. This
 * is a read: an expired entry is half-open, not deleted, so the escalation
 * ladder and the half-open probe survive a status read. Half-open state is
 * reported through `circuitState` (the pool action), not as a hold.
 */
export function activeCooldowns(now: number = Date.now()): ActiveCooldown[] {
  const out: ActiveCooldown[] = [];
  for (const [provider, entry] of circuits) {
    const remaining = Math.max(0, entry.openUntil - now);
    if (remaining === 0) continue;
    out.push({ provider, remaining_ms: remaining, state: "open" });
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
