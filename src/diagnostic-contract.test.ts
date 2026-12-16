// @implements REQ-141
import { describe, expect, it } from "vitest";
import { BotChallengeError, ParseError, RetryableError } from "./retry.js";
import { TimeoutError } from "./lib/timeout.js";
import {
  AttemptSink,
  buildNoResultsMeta,
  canonicalAttemptSequence,
  classifyAttemptError,
  skipAttempt,
  type AttemptEntry,
} from "./diagnostic-contract.js";

describe("canonicalAttemptSequence (REQ-141)", () => {
  it("preserves order, keeps reason and detail, and drops timing and scope", () => {
    const entries: AttemptEntry[] = [
      { provider: "stub_a", outcome: "timeout", ms: 12, reason: "quality_deadline", detail: "slow", query: "q1", claim_index: 2 },
      { provider: "stub_b", outcome: "ok" },
    ];
    expect(canonicalAttemptSequence(entries)).toEqual([
      { provider: "stub_a", outcome: "timeout", reason: "quality_deadline", detail: "slow" },
      { provider: "stub_b", outcome: "ok" },
    ]);
    const [first] = canonicalAttemptSequence(entries);
    expect(first).not.toHaveProperty("ms");
    expect(first).not.toHaveProperty("query");
    expect(first).not.toHaveProperty("claim_index");
    expect(canonicalAttemptSequence([{ provider: "p", outcome: "empty" }])).toEqual([{ provider: "p", outcome: "empty" }]);
  });
});

describe("AttemptSink (REQ-141)", () => {
  it("keeps the first entry per provider, query, and claim_index key in insertion order", () => {
    const sink = new AttemptSink();
    sink.record({ provider: "stub_a", outcome: "ok", ms: 4, detail: "first" });
    sink.record({ provider: "stub_a", outcome: "timeout", ms: 99, detail: "later" });
    sink.record({ provider: "stub_a", outcome: "empty", query: "q1" });
    sink.record({ provider: "stub_a", outcome: "ok", query: "q1", detail: "duplicate" });
    sink.record({ provider: "stub_a", outcome: "empty", claim_index: 0 });
    sink.record({ provider: "stub_a", outcome: "ok", claim_index: 0 });
    sink.record({ provider: "stub_b", outcome: "ok" });

    expect(sink.entries()).toEqual([
      { provider: "stub_a", outcome: "ok", ms: 4, detail: "first" },
      { provider: "stub_a", outcome: "empty", query: "q1" },
      { provider: "stub_a", outcome: "empty", claim_index: 0 },
      { provider: "stub_b", outcome: "ok" },
    ]);
  });

  it("returns a fresh array copy of its entries", () => {
    const sink = new AttemptSink();
    sink.record({ provider: "stub_a", outcome: "ok", detail: "original" });
    const first = sink.entries();
    expect(first).not.toBe(sink.entries());
    first[0]!.detail = "mutated";
    first.length = 0;
    expect(sink.entries()).toEqual([{ provider: "stub_a", outcome: "ok", detail: "original" }]);
  });
});

describe("classifyAttemptError (REQ-141)", () => {
  it("maps timeout before abort and never infers timing", () => {
    expect(classifyAttemptError(new TimeoutError("request was aborted after timeout"), "stub_a")).toEqual({
      provider: "stub_a",
      outcome: "timeout",
      detail: "request was aborted after timeout",
    });
    expect(classifyAttemptError({ name: "TimeoutError", message: "aborted" }, "stub_a")).toEqual({
      provider: "stub_a",
      outcome: "timeout",
      detail: "aborted",
    });
    expect(classifyAttemptError({ status: 408, message: "operation was aborted" }, "stub_a").outcome).toBe("timeout");
  });

  // @implements REQ-141 cancellation-non-failure
  it("cancellation non-failure: maps aborts to cancelled with no reason", () => {
    for (const error of [
      { name: "AbortError", message: "aborted" },
      { code: "ABORT_ERR", message: "" },
      new Error("The operation was aborted"),
      new Error("request aborted"),
    ]) {
      const entry = classifyAttemptError(error, "stub_a");
      expect(entry.outcome).toBe("cancelled");
      expect(entry.reason).toBeUndefined();
      expect(entry.ms).toBeUndefined();
    }
    expect(classifyAttemptError({ code: "ABORT_ERR", message: "" }, "stub_a")).toEqual({
      provider: "stub_a",
      outcome: "cancelled",
    });
  });

  it("maps rate limits from RetryableError, numeric status, and message", () => {
    expect(classifyAttemptError(new RetryableError("slow down", 429), "stub_a")).toEqual({
      provider: "stub_a",
      outcome: "rate_limited",
      detail: "slow down",
    });
    expect(classifyAttemptError({ status: 429, message: "try later" }, "stub_a").outcome).toBe("rate_limited");
    expect(classifyAttemptError(new Error("HTTP 429 too many requests"), "stub_a").outcome).toBe("rate_limited");
    expect(classifyAttemptError(new Error("rate-limit hit"), "stub_a").outcome).toBe("rate_limited");
    expect(classifyAttemptError(new RetryableError("unavailable", 503), "stub_a").outcome).toBe("provider_unavailable");
  });

  it("maps parse failures including bot challenges", () => {
    expect(classifyAttemptError(new ParseError("bad json"), "stub_a")).toEqual({
      provider: "stub_a",
      outcome: "parse_error",
      detail: "bad json",
    });
    expect(classifyAttemptError(new BotChallengeError("captcha"), "stub_a").outcome).toBe("parse_error");
    expect(classifyAttemptError({ name: "BotChallengeError", message: "challenge" }, "stub_a").outcome).toBe("parse_error");
    expect(classifyAttemptError({ name: "ParseError", message: "drift" }, "stub_a").outcome).toBe("parse_error");
  });

  it("maps everything else to provider_unavailable and sanitizes detail", () => {
    const entry = classifyAttemptError(
      new Error("failed to read /home/alice/private/config.json with key sk-abcdefghijklmnop"),
      "stub_a",
    );
    expect(entry.provider).toBe("stub_a");
    expect(entry.outcome).toBe("provider_unavailable");
    expect(entry.ms).toBeUndefined();
    expect(entry.detail).toContain("<path>");
    expect(entry.detail).toContain("<redacted>");
    expect(entry.detail).not.toContain("/home/alice");
    expect(entry.detail).not.toContain("sk-abcdefghijklmnop");
    expect(classifyAttemptError(new Error("   "), "stub_a")).toEqual({ provider: "stub_a", outcome: "provider_unavailable" });
  });
});

describe("skipAttempt (REQ-141)", () => {
  it("builds skipped and unusable entries with an optional reason", () => {
    expect(skipAttempt("stub_a", "unusable", "disabled")).toEqual({
      provider: "stub_a",
      outcome: "unusable",
      reason: "disabled",
    });
    expect(skipAttempt("stub_a", "unusable", "unconfigured").reason).toBe("unconfigured");
    expect(skipAttempt("stub_a", "unusable", "no_search").reason).toBe("no_search");
    expect(skipAttempt("stub_a", "unusable")).toEqual({ provider: "stub_a", outcome: "unusable" });
  });
});

describe("buildNoResultsMeta (REQ-141)", () => {
  // @implements REQ-141 empty-reason
  it("empty-reason: emits metadata only for an empty result with a defined reason and attempts", () => {
    const attempts: AttemptEntry[] = [{ provider: "stub_a", outcome: "empty", ms: 5 }];
    expect(buildNoResultsMeta({ empty: false, reason: "all_providers_empty", attempts })).toEqual({});

    const withReason = buildNoResultsMeta({ empty: true, reason: "filtered_empty" });
    expect(withReason).toEqual({ no_results_reason: "filtered_empty" });
    expect(withReason).not.toHaveProperty("attempts");

    const withAttempts = buildNoResultsMeta({ empty: true, reason: "all_providers_empty", attempts });
    expect(withAttempts).toEqual({
      no_results_reason: "all_providers_empty",
      attempts: [{ provider: "stub_a", outcome: "empty", ms: 5 }],
    });
    expect(withAttempts.attempts).not.toBe(attempts);

    expect(buildNoResultsMeta({ empty: true, attempts: [] })).toEqual({});
    expect(buildNoResultsMeta({ empty: true, reason: "no_matches" })).toEqual({ no_results_reason: "no_matches" });
  });
});
