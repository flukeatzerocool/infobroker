// @implements REQ-032
import { describe, it, expect, vi } from "vitest";
import { retryWithBackoff, RetryableError } from "./retry.js";
import { parseRetryAfterMs, MAX_RETRY_AFTER_MS } from "./lib/retry-after.js";
import { TimeoutError } from "./lib/timeout.js";

describe("retryWithBackoff per-provider config (REQ-032)", () => {
  it("honors the configured retry count", async () => {
    const fn = vi.fn(async () => {
      throw new RetryableError("upstream failure", 502);
    });
    await expect(retryWithBackoff(fn, { retry_count: 1, retry_backoff_ms: 1 })).rejects.toThrow(/upstream failure/);
    // 1 retry after the first attempt
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("never retries HTTP 429 immediately so fallback and cooldown handle it", async () => {
    const fn = vi.fn(async () => {
      throw new RetryableError("rate limited", 429);
    });
    await expect(retryWithBackoff(fn, { retry_count: 3, retry_backoff_ms: 1 })).rejects.toThrow(/rate limited/);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("honors a zero retry count (no retry)", async () => {
    const fn = vi.fn(async () => {
      throw new RetryableError("rate limited", 429);
    });
    await expect(retryWithBackoff(fn, { retry_count: 0, retry_backoff_ms: 1 })).rejects.toThrow();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("does not retry a non-retryable error", async () => {
    const fn = vi.fn(async () => {
      throw new Error("selector drift");
    });
    await expect(retryWithBackoff(fn, { retry_count: 3, retry_backoff_ms: 1 })).rejects.toThrow(/selector drift/);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("returns the value without invoking the retry path on success", async () => {
    const fn = vi.fn(async () => "ok");
    await expect(retryWithBackoff(fn, { retry_count: 3, retry_backoff_ms: 1 })).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("retries a 5xx response", async () => {
    const fn = vi.fn(async () => {
      throw new RetryableError("upstream failure", 502);
    });
    await expect(retryWithBackoff(fn, { retry_count: 1, retry_backoff_ms: 1 })).rejects.toThrow(/upstream failure/);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("does not retry a 4xx response other than 429", async () => {
    const fn = vi.fn(async () => {
      throw new RetryableError("not found", 404);
    });
    await expect(retryWithBackoff(fn, { retry_count: 2, retry_backoff_ms: 1 })).rejects.toThrow(/not found/);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  // REQ-032/REQ-035: an exceeded timeout advances to hedge/fallback instead of
  // consuming another full attempt; retrying a timeout is opt-in.
  it("does not retry a timeout unless explicitly enabled", async () => {
    const fn = vi.fn(async () => {
      throw new TimeoutError("Provider timed out after 10ms");
    });
    await expect(retryWithBackoff(fn, { retry_count: 2, retry_backoff_ms: 1 })).rejects.toBeInstanceOf(TimeoutError);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("does not retry a timeout when retry_on_timeout is explicitly false", async () => {
    const fn = vi.fn(async () => {
      throw new TimeoutError("Provider timed out after 10ms");
    });
    await expect(
      retryWithBackoff(fn, { retry_count: 2, retry_backoff_ms: 1, retry_on_timeout: false }),
    ).rejects.toBeInstanceOf(TimeoutError);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("retries a timeout when retry_on_timeout is enabled", async () => {
    const fn = vi.fn(async () => {
      throw new TimeoutError("Provider timed out after 10ms");
    });
    await expect(
      retryWithBackoff(fn, { retry_count: 2, retry_backoff_ms: 1, retry_on_timeout: true }),
    ).rejects.toBeInstanceOf(TimeoutError);
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("keeps the timeout message on the final rejection", async () => {
    const fn = vi.fn(async () => {
      throw new TimeoutError("Provider timed out after 10ms");
    });
    await expect(retryWithBackoff(fn, { retry_count: 1, retry_backoff_ms: 1 })).rejects.toThrow(
      /Provider timed out after 10ms/,
    );
  });
});

describe("Retry-After parsing (REQ-032)", () => {
  it("parses delta-seconds and HTTP dates and caps at 15 minutes", () => {
    expect(parseRetryAfterMs("30")).toBe(30_000);
    const now = 1_700_000_000_000;
    expect(parseRetryAfterMs(new Date(now + 45_000).toUTCString(), now)).toBe(45_000);
    expect(parseRetryAfterMs("999999")).toBe(MAX_RETRY_AFTER_MS);
    expect(parseRetryAfterMs("not-a-date")).toBeUndefined();
    expect(parseRetryAfterMs("-5")).toBeUndefined();
    expect(new RetryableError("limited", 429, 12_345).retryAfterMs).toBe(12_345);
  });
});
