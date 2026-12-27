// @implements REQ-032 REQ-035 REQ-038 REQ-038a
// Shared provider failure classification and circuit/cooldown bookkeeping.
// Search, citations, corroboration and fetch all record failures through one
// policy so a provider benched by one tool is skipped with the same rule by
// the others.
import { BotChallengeError, ParseError, RetryableError } from "./retry.js";
import { TimeoutError } from "./lib/timeout.js";
import { bumpFailureStreak } from "./provider-history.js";
import { circuitOpenCount, inCooldown, markCooldown, shouldCooldown, cooldownDurationMs } from "./cooldown.js";
import {
  decideCircuit,
  DEFAULT_CIRCUIT_POLICY,
  type CircuitDecision,
  type CircuitErrorClass,
  type CircuitPolicyConfig,
} from "./circuit-policy.js";
import { hasUsableKey } from "./key-pool.js";
import { MAX_RETRY_AFTER_MS } from "./lib/retry-after.js";

export interface ProviderResilienceConfig {
  output?: {
    circuit?: Partial<CircuitPolicyConfig>;
    rate_limit_cooldown_ms?: number;
  };
}

export interface ProviderFailureResult {
  errorClass: CircuitErrorClass;
  decision: CircuitDecision;
  rotateOnly: boolean;
  benchSource?: "policy" | "retry_after";
}

function retryAfterMsOf(error: unknown): number | undefined {
  if (error === null || typeof error !== "object") return undefined;
  const candidate = (error as { retryAfterMs?: unknown }).retryAfterMs;
  if (typeof candidate !== "number" || !Number.isFinite(candidate)) return undefined;
  return Math.min(Math.max(0, candidate), MAX_RETRY_AFTER_MS);
}

function applyRetryAfter(
  errorClass: CircuitErrorClass,
  decision: CircuitDecision,
  error: unknown,
): { decision: CircuitDecision; benchSource: "policy" | "retry_after" } {
  if (errorClass !== "rate_limit" || decision.action !== "bench" || decision.bench_ms === undefined) {
    return { decision, benchSource: "policy" };
  }
  const retryAfterMs = retryAfterMsOf(error);
  if (retryAfterMs === undefined) return { decision, benchSource: "policy" };
  const bounded = Math.min(retryAfterMs, MAX_RETRY_AFTER_MS);
  if (bounded <= decision.bench_ms) return { decision, benchSource: "policy" };
  return { decision: { ...decision, bench_ms: bounded }, benchSource: "retry_after" };
}

export function classifyProviderError(error: unknown): CircuitErrorClass {
  const status =
    error !== null && typeof error === "object"
      ? (error as { status?: unknown }).status
      : undefined;
  const name =
    error !== null && typeof error === "object"
      ? (error as { name?: unknown }).name
      : undefined;
  if (error instanceof RetryableError && (error.status === 429 || error.status === 403)) {
    return "rate_limit";
  }
  if (status === 403 || status === 429) return "rate_limit";
  if (status === 401) return "auth";
  if (error instanceof BotChallengeError) return "captcha";
  if (error instanceof ParseError) return "parse";
  if (error instanceof TimeoutError || name === "TimeoutError" || status === 408) {
    return "timeout";
  }
  if (typeof status === "number" && status >= 500) return "server";
  if (typeof status === "number" && status >= 400 && status < 500) return "client";
  return "timeout";
}

/**
 * Record one provider failure and apply the configured circuit policy. The
 * caller remains responsible for its own attempt trail/session bookkeeping;
 * this function owns shared failure streak, circuit bench and key-rotation
 * decision so every tool applies the same escalation ladder.
 */
export function recordProviderFailure(
  slug: string,
  error: unknown,
  config: ProviderResilienceConfig | undefined,
  options: { useDefaultPolicy?: boolean } = {},
): ProviderFailureResult {
  const errorClass = classifyProviderError(error);
  const configuredPolicy = config?.output?.circuit;
  // A keyed provider with another usable key rotates credentials instead of
  // benching the whole provider on one key's auth failure.
  const rotateOnly = errorClass === "auth" && hasUsableKey(slug);
  if (!configuredPolicy && !options.useDefaultPolicy) {
    // Partial config fixtures (and older configs without a circuit block)
    // retain the simple 429/bot-challenge cooldown behavior.
    let decision: CircuitDecision = { action: "none", error_class: errorClass };
    let benchSource: "policy" | "retry_after" = "policy";
    if (!rotateOnly && shouldCooldown(error)) {
      const baseMs = cooldownDurationMs(config?.output?.rate_limit_cooldown_ms);
      const retryAfterMs = retryAfterMsOf(error);
      const ms = Math.max(baseMs, retryAfterMs ?? 0);
      if (ms > 0) {
        if (retryAfterMs !== undefined && retryAfterMs > baseMs) {
          decision = { action: "bench", bench_ms: ms, error_class: errorClass };
          benchSource = "retry_after";
        }
        markCooldown(slug, ms);
      }
    }
    return { errorClass, decision, rotateOnly, benchSource };
  }
  const policy: CircuitPolicyConfig = {
    ...DEFAULT_CIRCUIT_POLICY,
    ...(configuredPolicy ?? {}),
  };
  const baseDecision = decideCircuit(
    errorClass,
    bumpFailureStreak(slug),
    circuitOpenCount(slug),
    policy,
  );
  const { decision, benchSource } = applyRetryAfter(errorClass, baseDecision, error);
  if (!rotateOnly && decision.action === "bench" && decision.bench_ms !== undefined && !inCooldown(slug)) {
    markCooldown(slug, decision.bench_ms, Date.now(), decision.error_class);
  }
  return { errorClass, decision, rotateOnly, benchSource };
}
