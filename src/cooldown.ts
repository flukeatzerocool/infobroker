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
import {
  sharedActiveCooldowns,
  sharedCircuitOpenCount,
  sharedCircuitState,
  sharedCooldownRemainingMs,
  sharedInCooldown,
  sharedMarkCircuitSuccess,
  sharedResetCircuit,
  openProviderCircuit,
  claimHalfOpenLease,
  clearHalfOpenLease,
} from "./provider-state.js";

export type CircuitState = "closed" | "open" | "half-open";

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
export function markCooldown(
  slug: string,
  durationMs: number,
  now: number = Date.now(),
  errorClass?: string,
): void {
  if (durationMs <= 0) return;
  const openUntil = now + jitterBench(durationMs, jitterRatio, jitterRandom);
  // Coalesces atomically while the circuit is already open at `now`.
  openProviderCircuit(slug, openUntil, now, errorClass);
}

/** REQ-038a: current state; an expired open becomes half-open until probed. */
export function circuitState(slug: string, now: number = Date.now()): CircuitState {
  return sharedCircuitState(slug, now);
}

/** REQ-038: an open circuit is skipped without a new outbound call. */
export function inCooldown(slug: string, now: number = Date.now()): boolean {
  return sharedInCooldown(slug, now);
}

export function cooldownRemainingMs(slug: string, now: number = Date.now()): number {
  return sharedCooldownRemainingMs(slug, now);
}

/** How many times this provider has opened; the caller escalates the ladder. */
export function circuitOpenCount(slug: string): number {
  return sharedCircuitOpenCount(slug);
}

/** REQ-111b: clear one circuit, or every circuit when no slug is given. */
export function resetCircuit(slug?: string): void {
  sharedResetCircuit(slug);
}

export interface ProbeClaim {
  /** Whether the caller may dispatch to this provider now. */
  allowed: boolean;
  /** True when this caller holds the half-open probe lease to release later. */
  leased: boolean;
}

/**
 * REQ-038a: claim the single half-open probe before dispatch. A closed circuit
 * is allowed without a lease; an open circuit is refused; a half-open circuit
 * admits one caller and refuses concurrent ones until the probe releases or
 * the lease expires. Panic dispatch bypasses this claim.
 */
export function claimProbe(slug: string, now: number = Date.now()): ProbeClaim {
  const state = circuitState(slug, now);
  if (state === "closed") return { allowed: true, leased: false };
  if (state === "open") return { allowed: false, leased: false };
  const claimed = claimHalfOpenLease(slug, now);
  return claimed ? { allowed: true, leased: true } : { allowed: false, leased: false };
}

/** REQ-038a: release a half-open probe lease; idempotent. */
export function releaseProbe(slug: string): void {
  clearHalfOpenLease(slug);
}

/** A success closes the circuit and clears the escalation. */
export function markCircuitSuccess(slug: string): void {
  sharedMarkCircuitSuccess(slug);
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
  return sharedActiveCooldowns(now);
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
