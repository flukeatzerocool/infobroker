// @implements REQ-021 REQ-021h
// Wiring regression: the handler's fallback callback forwards `{ maxAttempts: 1 }`
// to the renderer chain so a rate-limited archive renderer is called once and
// recorded once, and the archive fallback stays skipped while cooling down or
// quota-exhausted.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpStatusError } from "./lib/url-guard.js";
import { RetryableError } from "./retry.js";

const h = vi.hoisted(() => ({
  config: {} as Record<string, any>,
  providers: {} as Record<string, { fetchPage?: (url: string, signal?: AbortSignal) => Promise<string> }>,
  inCooldown: vi.fn((_slug: string) => false),
  checkQuota: vi.fn((_slug: string, _limits?: unknown) => ({ exhausted: false })),
  recordAttempt: vi.fn(),
}));

vi.mock("./config.js", () => ({
  getConfig: () => h.config,
  getDispatchChain: () => ["jina"],
}));
vi.mock("./rate-limiter.js", () => ({ throttle: async () => {}, withProviderSlot: async (_slug: string, fn: () => Promise<unknown>) => fn() }));
vi.mock("./quota.js", () => ({
  checkQuota: (slug: string, limits?: unknown) => h.checkQuota(slug, limits),
  consumeQuota: (slug: string, limits?: unknown) => {
    const q = h.checkQuota(slug, limits);
    return { ...q, allowed: !q.exhausted, exhausted: false, warning: false, daily: { used: 0, remaining: 100 }, monthly: { used: 0, remaining: 100 } };
  },
  increment: vi.fn(),
}));
vi.mock("./cooldown.js", () => ({
  inCooldown: (slug: string) => h.inCooldown(slug),
  markCircuitSuccess: vi.fn(),
  cooldownRemainingMs: () => 0,
  claimProbe: () => ({ allowed: true, leased: false }),
  releaseProbe: vi.fn(),
}));
vi.mock("./provider-resilience.js", () => ({ recordProviderFailure: vi.fn() }));
vi.mock("./provider-history.js", () => ({ recordProviderSuccess: vi.fn(), recordProviderError: vi.fn() }));
vi.mock("./call-log.js", () => ({ recordAttempt: (...args: unknown[]) => h.recordAttempt(...args) }));
vi.mock("./providers/index.js", () => ({
  PROVIDERS: {},
  resolveProvider: (slug: string) => h.providers[slug],
}));
vi.mock("./kb.js", () => ({
  isKbConfigured: () => false,
  kbGet: () => null,
  autoIndex: vi.fn(),
  getKbStoreStatus: () => ({ state: "ready" }),
}));
vi.mock("./lib/fetch-target.js", () => ({
  withGuardedTarget: async (_url: string, _allowPrivate: boolean, dispatch: () => Promise<unknown>) => dispatch(),
}));
vi.mock("./content-policy.js", () => ({
  checkContent: async () => ({ flagged: false, reason: null }),
  disposition: () => "store",
  policyMode: () => "flag",
  policyMeta: () => ({}),
}));
vi.mock("./audit-log.js", () => ({ audit: vi.fn() }));
vi.mock("./session-stats.js", () => ({ sessionStats: { recordAttempt: vi.fn() } }));

import { doFetchPage } from "./fetch-handler.js";

function baseConfig(): Record<string, any> {
  return {
    providers: {
      jina: {
        enabled: true,
        tier: "free_http",
        timeout: 10000,
        retry_count: 0,
        retry_backoff_ms: 1,
        rate_limit: {},
      },
      internet_archive: {
        enabled: true,
        tier: "free_http",
        timeout: 10000,
        // One allowed retry so a missing handler-forwarded cap shows up as a
        // second archive call instead of passing by accident.
        retry_count: 1,
        retry_backoff_ms: 1,
        rate_limit: { per_day: 100 },
      },
    },
    dispatch: { content_fetch: ["jina"] },
    output: { max_chars: 50000, hedge_enabled: false, max_redirect_hops: 2, call_log: "off", rate_limit_cooldown_ms: 0 },
    fetch: { allow_private_urls: true, detect_date: false, cache: { kb_read: false } },
    content_policy: { mode: "flag" },
    ranking: {},
  };
}

function parseError(text: string): Record<string, any> {
  expect(text.startsWith("[ERROR] ")).toBe(true);
  return JSON.parse(text.slice("[ERROR] ".length)) as Record<string, any>;
}

beforeEach(() => {
  h.config = baseConfig();
  h.inCooldown.mockReset();
  h.inCooldown.mockReturnValue(false);
  h.checkQuota.mockReset();
  h.checkQuota.mockReturnValue({ exhausted: false });
  h.recordAttempt.mockReset();
  const archiveFetch = vi.fn(async () => {
    throw new RetryableError("rate limited", 429);
  });
  h.providers = {
    jina: {
      fetchPage: vi.fn(async () => {
        throw new HttpStatusError("HTTP 500", 500);
      }),
    },
    internet_archive: { fetchPage: archiveFetch },
  };
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("archive fallback handler wiring (REQ-021h)", () => {
  it("calls the archive provider once on a 429, records one rate-limited attempt, and reports the taxonomy", async () => {
    const archiveFetch = h.providers.internet_archive!.fetchPage!;
    const text = await doFetchPage("https://example.com/gone", undefined, undefined, undefined, undefined, undefined, false);
    const envelope = parseError(text);

    expect(archiveFetch).toHaveBeenCalledTimes(1);
    expect(envelope.error.code).toBe("rate_limited");
    const failures = envelope.error.details.failures as Array<Record<string, unknown>>;
    expect(failures).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ renderer: "internet_archive", kind: "rate_limited" }),
      ])
    );
    const archiveAttempts = h.recordAttempt.mock.calls.filter(([slug]) => slug === "internet_archive");
    expect(archiveAttempts).toHaveLength(1);
    expect(archiveAttempts[0][1]).toBe("error");
    expect(archiveAttempts[0][3]).toBe("rate_limited");
  });

  it("makes zero archive calls while internet_archive is cooling down", async () => {
    h.inCooldown.mockImplementation((slug: string) => slug === "internet_archive");
    const archiveFetch = h.providers.internet_archive!.fetchPage!;
    const text = await doFetchPage("https://example.com/gone", undefined, undefined, undefined, undefined, undefined, false);
    parseError(text);
    expect(archiveFetch).not.toHaveBeenCalled();
    expect(h.recordAttempt.mock.calls.filter(([slug]) => slug === "internet_archive")).toHaveLength(0);
  });

  it("makes zero archive calls when the internet_archive quota is exhausted", async () => {
    h.checkQuota.mockImplementation((slug: string) =>
      slug === "internet_archive" ? { exhausted: true } : { exhausted: false }
    );
    const archiveFetch = h.providers.internet_archive!.fetchPage!;
    const text = await doFetchPage("https://example.com/gone", undefined, undefined, undefined, undefined, undefined, false);
    parseError(text);
    expect(archiveFetch).not.toHaveBeenCalled();
    expect(h.recordAttempt.mock.calls.filter(([slug]) => slug === "internet_archive")).toHaveLength(0);
  });
});
