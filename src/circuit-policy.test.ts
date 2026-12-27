// @implements REQ-038a panic-pick
// @implements REQ-038a escalation
import { describe, it, expect } from "vitest";
import {
  DEFAULT_CIRCUIT_POLICY,
  decideCircuit,
  jitterBench,
  pickPanicProvider,
} from "./circuit-policy.js";

describe("circuit policy (REQ-038/REQ-038a)", () => {
  it("escalates a rate-limit bench through the configured ladder", () => {
    expect(decideCircuit("rate_limit", 1, 0).bench_ms).toBe(60_000);
    expect(decideCircuit("rate_limit", 1, 1).bench_ms).toBe(300_000);
    expect(decideCircuit("rate_limit", 1, 2).bench_ms).toBe(900_000);
    expect(decideCircuit("rate_limit", 1, 9).bench_ms).toBe(900_000);
  });

  it("escalates auth on the hours ladder and CAPTCHA on its own minutes ladder", () => {
    expect(decideCircuit("auth", 1, 0).bench_ms).toBe(3_600_000);
    expect(decideCircuit("captcha", 1, 0).bench_ms).toBe(120_000);
    expect(decideCircuit("captcha", 1, 1).bench_ms).toBe(600_000);
    expect(decideCircuit("captcha", 1, 2).bench_ms).toBe(1_800_000);
    expect(decideCircuit("captcha", 1, 3).bench_ms).toBe(7_200_000);
    expect(decideCircuit("captcha", 1, 9).bench_ms).toBe(7_200_000);
  });

  it("benches a timeout or 5xx only after the configured streak", () => {
    expect(decideCircuit("server", 2, 0).action).toBe("none");
    expect(decideCircuit("server", 3, 0)).toEqual({ action: "bench", bench_ms: 30_000, error_class: "server" });
    expect(decideCircuit("timeout", 3, 0).bench_ms).toBe(DEFAULT_CIRCUIT_POLICY.server_bench_ms);
  });

  it("benches parse only after the configured streak", () => {
    expect(DEFAULT_CIRCUIT_POLICY.parse_bench_ms).toBe(900_000);
    expect(decideCircuit("parse", 1, 0)).toEqual({ action: "none", error_class: "parse" });
    expect(decideCircuit("parse", 2, 0)).toEqual({
      action: "bench",
      bench_ms: 900_000,
      error_class: "parse",
    });
    expect(
      decideCircuit("parse", 2, 0, { ...DEFAULT_CIRCUIT_POLICY, parse_after_failures: 3 }).action,
    ).toBe("none");
    expect(
      decideCircuit("parse", 3, 0, { ...DEFAULT_CIRCUIT_POLICY, parse_after_failures: 3 }).bench_ms,
    ).toBe(900_000);
    expect(decideCircuit("client", 4, 0)).toEqual({ action: "none", error_class: "client" });
  });

  it("demotes an empty answer without benching it", () => {
    expect(decideCircuit("empty", 0, 0).action).toBe("yield");
  });

  it("applies bounded jitter deterministically", () => {
    expect(jitterBench(1000, 0)).toBe(1000);
    expect(jitterBench(1000, 0.2, () => 1)).toBe(1200);
    expect(jitterBench(1000, 0.2, () => 0)).toBe(800);
  });

  it("all-cooling picks the panic provider", () => {
    expect(
      pickPanicProvider([
        { slug: "slow-steady", successRate: 0.8, p95Ms: 1200 },
        { slug: "fast-flaky", successRate: 0.5, p95Ms: 200 },
        { slug: "steady-fast", successRate: 0.8, p95Ms: 400 },
      ]),
    ).toBe("steady-fast");
  });

  it("returns no panic provider when the candidate set is empty", () => {
    expect(pickPanicProvider([])).toBeUndefined();
  });
});
