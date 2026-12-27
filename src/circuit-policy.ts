// @implements REQ-031 REQ-038 REQ-038a
// Circuit policy: map a provider failure class to a bench duration and decide
// which provider to try when every provider is cooling down. Pure functions
// with an injectable clock so the escalating ladders are provable offline.

export type CircuitErrorClass =
  | "rate_limit"
  | "auth"
  | "captcha"
  | "timeout"
  | "server"
  | "parse"
  | "client"
  | "empty";

export interface CircuitPolicyConfig {
  /** Escalating benches for 429, in milliseconds. */
  rate_limit_bench_ms: number[];
  /** Escalating benches for auth failures, in milliseconds. */
  auth_bench_ms: number[];
  /** Escalating benches for anti-bot CAPTCHA challenges, in milliseconds. */
  captcha_bench_ms: number[];
  /** Consecutive timeout/5xx failures before the provider is benched. */
  server_after_failures: number;
  /** Bench for a timeout/5xx failure once the streak threshold is met. */
  server_bench_ms: number;
  /** Consecutive parse failures before the provider is benched. */
  parse_after_failures: number;
  /** Bench for a parse failure once the streak threshold is met. */
  parse_bench_ms: number;
  /** Fraction of the bench added or subtracted as jitter (0..1). */
  jitter_ratio: number;
}

export const DEFAULT_CIRCUIT_POLICY: CircuitPolicyConfig = {
  rate_limit_bench_ms: [60_000, 300_000, 900_000],
  auth_bench_ms: [3_600_000, 21_600_000, 86_400_000],
  captcha_bench_ms: [120_000, 600_000, 1_800_000, 7_200_000],
  server_after_failures: 3,
  server_bench_ms: 30_000,
  parse_after_failures: 2,
  parse_bench_ms: 900_000,
  jitter_ratio: 0.2,
};

export interface CircuitDecision {
  action: "bench" | "yield" | "none";
  /** Bench in milliseconds when `action` is bench. */
  bench_ms?: number;
  error_class: CircuitErrorClass;
}

function ladder(ladderMs: number[], escalation: number): number {
  const index = Math.min(Math.max(0, escalation), ladderMs.length - 1);
  return ladderMs[index] ?? ladderMs[ladderMs.length - 1] ?? 0;
}

/** Bench a failure class, escalating with the provider's open count. */
export function decideCircuit(
  errorClass: CircuitErrorClass,
  consecutiveFailures: number,
  escalation: number,
  config: CircuitPolicyConfig = DEFAULT_CIRCUIT_POLICY,
): CircuitDecision {
  switch (errorClass) {
    case "rate_limit":
      return { action: "bench", bench_ms: ladder(config.rate_limit_bench_ms, escalation), error_class: errorClass };
    case "auth":
      return { action: "bench", bench_ms: ladder(config.auth_bench_ms, escalation), error_class: errorClass };
    case "captcha":
      return { action: "bench", bench_ms: ladder(config.captcha_bench_ms, escalation), error_class: errorClass };
    case "server":
    case "timeout":
      if (consecutiveFailures >= config.server_after_failures) {
        return { action: "bench", bench_ms: config.server_bench_ms, error_class: errorClass };
      }
      return { action: "none", error_class: errorClass };
    case "parse":
      if (consecutiveFailures >= config.parse_after_failures) {
        return { action: "bench", bench_ms: config.parse_bench_ms, error_class: errorClass };
      }
      return { action: "none", error_class: errorClass };
    case "client":
      // A target 4xx response describes the resource, not a broken provider.
      return { action: "none", error_class: errorClass };
    case "empty":
      // An empty result set is a yield demotion: the provider is not broken,
      // it just answered nothing, so it moves back without a cooldown.
      return { action: "yield", error_class: errorClass };
  }
}

/** Apply bounded jitter to a bench so a fleet does not retry in lockstep. */
export function jitterBench(
  benchMs: number,
  ratio: number,
  random: () => number = Math.random,
): number {
  if (benchMs <= 0) return 0;
  const bounded = Math.min(Math.max(0, ratio), 1);
  if (bounded === 0) return benchMs;
  const factor = 1 + (random() * 2 - 1) * bounded;
  return Math.max(1, Math.round(benchMs * factor));
}

export interface PanicCandidate {
  slug: string;
  successRate: number;
  p95Ms: number;
}

/**
 * REQ-038a: when every provider is cooling down, proceed with the one most
 * likely to answer rather than fail the whole request. Highest success rate
 * wins; ties break on the lower p95, then slug for determinism.
 */
export function pickPanicProvider(candidates: PanicCandidate[]): string | undefined {
  if (candidates.length === 0) return undefined;
  return [...candidates].sort(
    (a, b) =>
      b.successRate - a.successRate ||
      a.p95Ms - b.p95Ms ||
      a.slug.localeCompare(b.slug),
  )[0]?.slug;
}
