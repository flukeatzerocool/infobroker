// @implements REQ-032 REQ-038 REQ-038a
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  classifyProviderError,
  recordProviderFailure,
} from "./provider-resilience.js";
import {
  configureCircuit,
  circuitOpenCount,
  circuitState,
  resetCircuit,
} from "./cooldown.js";
import { resetProviderHistoryForTests } from "./provider-history.js";
import { BotChallengeError, ParseError, RetryableError } from "./retry.js";
import { TimeoutError } from "./lib/timeout.js";
import { HttpStatusError } from "./lib/url-guard.js";
import { DEFAULT_CIRCUIT_POLICY, decideCircuit } from "./circuit-policy.js";

beforeEach(() => {
  resetCircuit();
  resetProviderHistoryForTests();
  configureCircuit({ jitter_ratio: 0 });
});

describe("provider error classification (REQ-038, REQ-038a)", () => {
  it("classifies every failure class deterministically", () => {
    expect(classifyProviderError(new RetryableError("rate", 429))).toBe("rate_limit");
    expect(classifyProviderError(new RetryableError("forbidden", 403))).toBe("rate_limit");
    expect(classifyProviderError(new HttpStatusError("HTTP 403", 403))).toBe("rate_limit");
    expect(classifyProviderError(new HttpStatusError("HTTP 401", 401))).toBe("auth");
    expect(classifyProviderError(new RetryableError("auth", 401))).toBe("auth");
    expect(classifyProviderError(new HttpStatusError("HTTP 408", 408))).toBe("timeout");
    expect(classifyProviderError(new HttpStatusError("HTTP 404", 404))).toBe("client");
    expect(classifyProviderError(new HttpStatusError("HTTP 400", 400))).toBe("client");
    expect(classifyProviderError(new HttpStatusError("HTTP 422", 422))).toBe("client");
    expect(classifyProviderError(new HttpStatusError("HTTP 500", 500))).toBe("server");
    expect(classifyProviderError(new HttpStatusError("HTTP 503", 503))).toBe("server");
    expect(classifyProviderError(new BotChallengeError("challenge"))).toBe("captcha");
    expect(classifyProviderError(new ParseError("bad json"))).toBe("parse");
    expect(classifyProviderError(new TimeoutError("timed out"))).toBe("timeout");
    expect(classifyProviderError(new Error("socket hang up"))).toBe("timeout");
  });

  it("maps 403 to the rate-limit ladder and 401 to the auth ladder", () => {
    const forbidden = recordProviderFailure(
      "provider-a",
      new HttpStatusError("HTTP 403", 403),
      { output: {} },
      { useDefaultPolicy: true },
    );
    expect(forbidden.errorClass).toBe("rate_limit");
    expect(forbidden.decision).toMatchObject({ action: "bench", bench_ms: 60_000 });
    const unauthorized = recordProviderFailure(
      "provider-b",
      new HttpStatusError("HTTP 401", 401),
      { output: {} },
      { useDefaultPolicy: true },
    );
    expect(unauthorized.errorClass).toBe("auth");
    expect(unauthorized.decision).toMatchObject({ action: "bench", bench_ms: 3_600_000 });
  });

  it("honors Retry-After above the decided bench, bounded to 15 minutes", () => {
    const fromHeader = recordProviderFailure(
      "retry-after-provider",
      new RetryableError("rate limited", 429, 600_000),
      { output: {} },
      { useDefaultPolicy: true },
    );
    expect(fromHeader.decision).toMatchObject({ action: "bench", bench_ms: 600_000 });
    expect(fromHeader.benchSource).toBe("retry_after");
    const capped = recordProviderFailure(
      "retry-after-cap-provider",
      new RetryableError("rate limited", 429, 3_600_000),
      { output: {} },
      { useDefaultPolicy: true },
    );
    expect(capped.decision).toMatchObject({ action: "bench", bench_ms: 900_000 });
    expect(capped.benchSource).toBe("retry_after");
  });

  it("benches CAPTCHA on the captcha ladder rather than the auth ladder", () => {
    const result = recordProviderFailure(
      "captcha-provider",
      new BotChallengeError("challenge"),
      { output: {} },
      { useDefaultPolicy: true },
    );
    expect(result.errorClass).toBe("captcha");
    expect(result.decision).toMatchObject({ action: "bench", bench_ms: 120_000 });
    expect(circuitState("captcha-provider")).toBe("open");
  });

  it("coalesces five concurrent failures while open into one rung", () => {
    for (let i = 0; i < 5; i++) {
      recordProviderFailure(
        "burst",
        new BotChallengeError("challenge"),
        { output: {} },
        { useDefaultPolicy: true },
      );
    }
    expect(circuitOpenCount("burst")).toBe(1);
    expect(circuitState("burst")).toBe("open");
  });

  it("never benches the client class for other 4xx responses", () => {
    for (const status of [400, 404, 410, 422, 451]) {
      const result = recordProviderFailure(
        `client-${status}`,
        new HttpStatusError(`HTTP ${status}`, status),
        { output: {} },
        { useDefaultPolicy: true },
      );
      expect(result.errorClass, `status ${status}`).toBe("client");
      expect(result.decision.action).toBe("none");
      expect(circuitState(`client-${status}`)).toBe("closed");
    }
    expect(decideCircuit("client", 1, 5).action).toBe("none");
  });

  it("benches parse only after the configured streak with a 15-minute default", () => {
    expect(DEFAULT_CIRCUIT_POLICY.parse_bench_ms).toBe(900_000);
    expect(DEFAULT_CIRCUIT_POLICY.parse_after_failures).toBe(2);
    expect(decideCircuit("parse", 1, 0)).toEqual({ action: "none", error_class: "parse" });
    expect(decideCircuit("parse", 2, 0)).toEqual({
      action: "bench",
      bench_ms: 900_000,
      error_class: "parse",
    });
    expect(
      decideCircuit("parse", 2, 0, {
        ...DEFAULT_CIRCUIT_POLICY,
        parse_after_failures: 3,
        parse_bench_ms: 1234,
      }).action,
    ).toBe("none");
    expect(
      decideCircuit("parse", 3, 0, {
        ...DEFAULT_CIRCUIT_POLICY,
        parse_after_failures: 3,
        parse_bench_ms: 1234,
      }).bench_ms,
    ).toBe(1234);
  });

  it("falls back to the default parse streak when a user policy omits the key", () => {
    const oldPolicy = {
      rate_limit_bench_ms: [60_000],
      auth_bench_ms: [3_600_000],
      server_after_failures: 3,
      server_bench_ms: 30_000,
      parse_bench_ms: 7777,
      jitter_ratio: 0.2,
    };
    const first = recordProviderFailure(
      "old-layer",
      new ParseError("bad json"),
      { output: { circuit: oldPolicy } },
      { useDefaultPolicy: true },
    );
    expect(first.decision.action).toBe("none");
    const second = recordProviderFailure(
      "old-layer",
      new ParseError("bad json"),
      { output: { circuit: oldPolicy } },
      { useDefaultPolicy: true },
    );
    expect(second.decision).toEqual({ action: "bench", bench_ms: 7777, error_class: "parse" });
  });

  it("uses the shared default policy when configured circuit is missing and opt-in is set", () => {
    const first = recordProviderFailure(
      "default-policy",
      new ParseError("bad json"),
      { output: {} },
      { useDefaultPolicy: true },
    );
    expect(first.decision.action).toBe("none");
    expect(circuitState("default-policy")).toBe("closed");
    const second = recordProviderFailure(
      "default-policy",
      new ParseError("bad json"),
      { output: {} },
      { useDefaultPolicy: true },
    );
    expect(second.decision).toMatchObject({ action: "bench", bench_ms: 900_000 });
    expect(circuitState("default-policy")).toBe("open");
  });

  it("keeps the old simple behavior when no config policy and no default-policy opt-in", () => {
    const first = recordProviderFailure("legacy", new ParseError("bad json"), { output: {} });
    expect(first.decision.action).toBe("none");
    expect(circuitState("legacy")).toBe("closed");
  });

  it("passes useDefaultPolicy consistently from all four tools", () => {
    for (const file of ["cite.ts", "corroborate.ts", "fetch-handler.ts", "search-handler.ts"]) {
      const source = readFileSync(join(import.meta.dirname, file), "utf-8");
      const calls = [...source.matchAll(/recordProviderFailure\([^;]*?\)/gs)].map((m) => m[0]);
      expect(calls.length, file).toBeGreaterThan(0);
      for (const call of calls) {
        expect(call, `${file}: ${call}`).toMatch(/useDefaultPolicy:\s*true/);
      }
    }
  });
});
