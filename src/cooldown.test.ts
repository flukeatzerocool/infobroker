// @implements REQ-038 rate-limit
// @implements REQ-038 anti-bot
import { describe, it, expect, vi, afterEach } from "vitest";
import { RetryableError, BotChallengeError } from "./retry.js";
import {
  shouldCooldown,
  markCooldown,
  inCooldown,
  cooldownRemainingMs,
  cooldownDurationMs,
  circuitState,
  circuitOpenCount,
  markCircuitSuccess,
  activeCooldowns,
  configureCircuit,
  resetCircuit,
} from "./cooldown.js";
import { decideCircuit } from "./circuit-policy.js";

describe("cooldown (REQ-038)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("places a provider in cooldown for the configured duration", () => {
    vi.useFakeTimers();
    markCooldown("duckduckgo", 30000);
    expect(inCooldown("duckduckgo")).toBe(true);
    expect(cooldownRemainingMs("duckduckgo")).toBe(30000);
  });

  it("expires automatically without a restart", () => {
    vi.useFakeTimers();
    markCooldown("duckduckgo", 30000);
    vi.advanceTimersByTime(30000);
    expect(inCooldown("duckduckgo")).toBe(false);
    expect(cooldownRemainingMs("duckduckgo")).toBe(0);
  });

  it("cooldowns on a rate-limit response (429)", () => {
    expect(shouldCooldown(new RetryableError("HTTP 429", 429))).toBe(true);
  });

  it("cooldowns on an anti-bot challenge", () => {
    expect(shouldCooldown(new BotChallengeError("anti-bot challenge (HTTP 202)"))).toBe(true);
  });

  it("does not cooldown on a transient 503 or a generic error", () => {
    expect(shouldCooldown(new RetryableError("HTTP 503", 503))).toBe(false);
    expect(shouldCooldown(new Error("boom"))).toBe(false);
  });

  it("treats an absent or negative duration as disabled", () => {
    expect(cooldownDurationMs(undefined)).toBe(0);
    expect(cooldownDurationMs(-1)).toBe(0);
    expect(cooldownDurationMs(30000)).toBe(30000);
  });
});

// @implements REQ-038a ladder
describe("bench ladder and jitter (REQ-038a)", () => {
  afterEach(() => {
    resetCircuit();
    configureCircuit({ jitter_ratio: 0 });
    vi.useRealTimers();
  });

  it("escalates the bench as the circuit opens again", () => {
    const now = 1_000_000;
    // Production reads the open count before marking, so the first failure is
    // rung 0 and the second is rung 1.
    expect(decideCircuit("rate_limit", 1, circuitOpenCount("arxiv")).bench_ms).toBe(60_000);
    markCooldown("arxiv", 60_000, now);
    expect(circuitOpenCount("arxiv")).toBe(1);

    expect(decideCircuit("rate_limit", 1, circuitOpenCount("arxiv")).bench_ms).toBe(300_000);
    markCooldown("arxiv", 300_000, now + 60_001);
    expect(circuitOpenCount("arxiv")).toBe(2);
  });

  it("applies the configured jitter ratio to the wired bench", () => {
    const now = 5_000_000;

    configureCircuit({ jitter_ratio: 0 }, () => 0.5);
    markCooldown("searxng", 60_000, now);
    expect(cooldownRemainingMs("searxng", now)).toBe(60_000);

    configureCircuit({ jitter_ratio: 0.2 }, () => 1);
    markCooldown("wiby", 60_000, now);
    expect(cooldownRemainingMs("wiby", now)).toBe(72_000);

    configureCircuit({ jitter_ratio: 0.2 }, () => 0);
    resetCircuit("wiby-2");
    markCooldown("wiby-2", 60_000, now);
    expect(cooldownRemainingMs("wiby-2", now)).toBe(48_000);
  });

  it("coalesces concurrent opens while open and escalates after half-open", () => {
    const now = 21_000_000;
    configureCircuit({ jitter_ratio: 0 });
    markCooldown("coalesce", 60_000, now);
    markCooldown("coalesce", 300_000, now + 1);
    markCooldown("coalesce", 900_000, now + 59_999);
    expect(circuitOpenCount("coalesce")).toBe(1);
    expect(cooldownRemainingMs("coalesce", now + 1)).toBe(59_999);
    // At expiry the circuit is half-open, so a new failure opens the next rung.
    markCooldown("coalesce", 300_000, now + 60_000);
    expect(circuitOpenCount("coalesce")).toBe(2);
    expect(cooldownRemainingMs("coalesce", now + 60_000)).toBe(300_000);
  });

  it("keeps half-open and the open count across a status read", () => {
    const now = 9_000_000;
    configureCircuit({ jitter_ratio: 0 });
    markCooldown("wikipedia", 1_000, now);
    expect(activeCooldowns(now)).toHaveLength(1);

    const later = now + 1_000;
    expect(activeCooldowns(later)).toEqual([]);
    expect(circuitState("wikipedia", later)).toBe("half-open");
    expect(circuitOpenCount("wikipedia")).toBe(1);

    // A second read must not clear the state either.
    activeCooldowns(later);
    expect(circuitState("wikipedia", later)).toBe("half-open");
    expect(circuitOpenCount("wikipedia")).toBe(1);
  });
});

// @implements REQ-038a half-open
describe("circuit states (REQ-038a)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("moves open to half-open on expiry and closes on success", () => {
    vi.useFakeTimers();
    markCooldown("searxng", 1000);
    expect(circuitState("searxng")).toBe("open");
    expect(circuitOpenCount("searxng")).toBe(1);
    vi.advanceTimersByTime(1000);
    expect(circuitState("searxng")).toBe("half-open");
    expect(inCooldown("searxng")).toBe(false);
    markCircuitSuccess("searxng");
    expect(circuitState("searxng")).toBe("closed");
    expect(circuitOpenCount("searxng")).toBe(0);
  });
});
