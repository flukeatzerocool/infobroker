// @implements REQ-027 REQ-027a REQ-003
// @implements REQ-027a zero-result
// @implements REQ-027a all-providers-exhausted
import { describe, it, expect, vi, beforeEach } from "vitest";
import { searchCitations, type Searcher } from "./cite.js";
import type { SearchResult } from "./types.js";
import { ParseError, RetryableError } from "./retry.js";
import { throttle } from "./rate-limiter.js";
import { markCooldown } from "./cooldown.js";
import { TimeoutError } from "./lib/timeout.js";
import {
  bumpFailureStreak,
  providerHistory,
  providerSuccessRate,
  resetProviderHistoryForTests,
} from "./provider-history.js";

const h = vi.hoisted(() => ({
  config: {
    output: { fallback_depth: 5, rate_limit_cooldown_ms: 60000 },
    providers: {} as Record<string, { enabled: boolean; rate_limit: Record<string, number>; timeout: number }>,
  },
  quotaExhausted: false,
  cooldown: false,
  rejected: [] as string[],
}));

vi.mock("./config.js", () => ({
  getConfig: () => h.config,
  getDispatchChain: () => ["a", "b"],
}));
vi.mock("./quota.js", () => ({
  checkQuota: () => ({
    exhausted: h.quotaExhausted,
    warning: false,
    daily: { used: 0, remaining: 100 },
    monthly: { used: 0, remaining: 100 },
  }),
  consumeQuota: () => ({
    allowed: !h.quotaExhausted,
    exhausted: h.quotaExhausted,
    warning: false,
    daily: { used: 0, remaining: 100 },
    monthly: { used: 0, remaining: 100 },
  }),
  increment: vi.fn(),
}));
vi.mock("./cooldown.js", () => ({
  inCooldown: () => h.cooldown,
  markCooldown: vi.fn(),
  circuitOpenCount: () => 0,
  markCircuitSuccess: vi.fn(),
  shouldCooldown: () => false,
  cooldownDurationMs: () => 0,
  claimProbe: () => ({ allowed: true, leased: false }),
  releaseProbe: vi.fn(),
}));
vi.mock("./rate-limiter.js", () => ({ throttle: vi.fn(async () => {}), withProviderSlot: async (_slug: string, fn: () => Promise<unknown>) => fn() }));
vi.mock("./corroborate.js", () => ({
  providerOperational: (slug: string) => !h.rejected.includes(slug),
}));

function result(overrides: Partial<SearchResult> = {}): SearchResult {
  return {
    title: "Untitled",
    url: "https://example.com/1",
    snippet: "snippet",
    ...overrides,
  };
}

function searchers(map: Record<string, Searcher>): Record<string, Searcher> {
  return map;
}

beforeEach(() => {
  h.quotaExhausted = false;
  h.cooldown = false;
  h.rejected = [];
  vi.mocked(throttle).mockClear();
  h.config.providers = {
    a: { enabled: true, rate_limit: {}, timeout: 1000 },
    b: { enabled: true, rate_limit: {}, timeout: 1000 },
    c: { enabled: true, rate_limit: {}, timeout: 1000 },
    d: { enabled: true, rate_limit: {}, timeout: 1000 },
    e: { enabled: true, rate_limit: {}, timeout: 1000 },
  };
});

describe("searchCitations aggregation (REQ-027a)", () => {
  it("aggregates in chain order and reports ok/empty per provider", async () => {
    const report = await searchCitations("q", 8, {
      chain: ["a", "b", "c"],
      searchers: searchers({
        a: async () => [result({ title: "A", url: "https://example.com/a", doi: "10.1/a" })],
        b: async () => [],
        c: async () => [result({ title: "C", url: "https://example.com/c", doi: "10.1/c" })],
      }),
    });

    expect(report.providers.map((p) => [p.slug, p.status])).toEqual([
      ["a", "ok"],
      ["b", "empty"],
      ["c", "ok"],
    ]);
    expect(report.citations.map((c) => c.title)).toEqual(["A", "C"]);
    expect(report.allFailed).toBe(false);
  });

  it("records a provider error without aborting the rest of the chain", async () => {
    const report = await searchCitations("q", 8, {
      chain: ["a", "b"],
      searchers: searchers({
        a: async () => {
          throw new Error("boom");
        },
        b: async () => [result({ title: "B", url: "https://example.com/b" })],
      }),
    });

    expect(report.providers[0]).toMatchObject({ slug: "a", status: "error", references: 0 });
    expect(report.providers[0].reason).toContain("boom");
    expect(report.providers[1]).toMatchObject({ slug: "b", status: "ok", references: 1 });
    expect(report.citations).toHaveLength(1);
    expect(report.allFailed).toBe(false);
  });

  it("dedupes by DOI across resolver-prefix and case variants, merging fields", async () => {
    const report = await searchCitations("q", 8, {
      chain: ["a", "b"],
      searchers: searchers({
        a: async () =>
          [result({
            title: "Paper A",
            url: "https://example.com/a",
            doi: "https://doi.org/10.1/X",
            authors: ["Ada Lovelace"],
            published_date: "2020",
          })],
        b: async () =>
          [result({
            title: "Paper A (preprint)",
            url: "https://example.com/b",
            doi: "10.1/x",
            authors: ["Ada Lovelace", "Alan Turing"],
            venue: "Journal of Things",
            published_date: "2020",
          })],
      }),
    });

    expect(report.citations).toHaveLength(1);
    expect(report.deduped).toBe(1);
    expect(report.citations[0].authors).toEqual(["Ada Lovelace", "Alan Turing"]);
    expect(report.citations[0].venue).toBe("Journal of Things");
    expect(report.citations[0].bibtex).toContain("@article{");
  });

  it("falls back to title identity when no DOI is supplied", async () => {
    const report = await searchCitations("q", 8, {
      chain: ["a", "b"],
      searchers: searchers({
        a: async () => [result({ title: "Same Title", url: "https://example.com/a", published_date: "2021-03-01" })],
        b: async () => [result({ title: "same title!", url: "https://example.com/b", published_date: "2021" })],
      }),
    });

    expect(report.citations).toHaveLength(1);
    expect(report.deduped).toBe(1);
  });

  // @implements REQ-027a full-chain
  it("walks the whole academic chain regardless of output.fallback_depth", async () => {
    h.config.output.fallback_depth = 1;
    try {
      const report = await searchCitations("q", 8, {
        chain: ["a", "b", "c"],
        searchers: searchers({
          a: async () => [result({ title: "A", url: "https://example.com/a", doi: "10.1/a" })],
          b: async () => [result({ title: "B", url: "https://example.com/b", doi: "10.1/b" })],
          c: async () => [result({ title: "C", url: "https://example.com/c", doi: "10.1/c" })],
        }),
      });

      expect(report.providers.map((p) => p.slug)).toEqual(["a", "b", "c"]);
      expect(report.providers.map((p) => p.status)).toEqual(["ok", "ok", "ok"]);
      expect(report.citations.map((c) => c.title)).toEqual(["A", "B", "C"]);
    } finally {
      h.config.output.fallback_depth = 5;
    }
  });

  // @implements REQ-027a cross-namespace-merge
  it("merges a DOI-bearing reference with a later title-only twin", async () => {
    const report = await searchCitations("q", 8, {
      chain: ["a", "b"],
      searchers: searchers({
        a: async () => [
          result({ title: "Shared Work", url: "https://example.com/a", doi: "10.1/shared", published_date: "2022" }),
        ],
        b: async () => [
          result({ title: "shared work", url: "https://example.com/b", authors: ["Ada Lovelace"] }),
        ],
      }),
    });

    expect(report.citations).toHaveLength(1);
    expect(report.deduped).toBe(1);
    expect(report.citations[0].doi).toBe("10.1/shared");
    expect(report.citations[0].authors).toEqual(["Ada Lovelace"]);
    expect(report.citations[0].url).toBe("https://example.com/a");
  });

  // @implements REQ-027a cross-namespace-merge
  it("adopts the DOI when the title-only reference arrives first", async () => {
    const report = await searchCitations("q", 8, {
      chain: ["a", "b"],
      searchers: searchers({
        a: async () => [
          result({ title: "Shared Work", url: "https://example.com/a", authors: ["Ada Lovelace"] }),
        ],
        b: async () => [
          result({ title: "Shared Work", url: "https://example.com/b", doi: "10.1/shared", published_date: "2022" }),
        ],
      }),
    });

    expect(report.citations).toHaveLength(1);
    expect(report.deduped).toBe(1);
    // The first-seen representative stays; it is enriched, not replaced.
    expect(report.citations[0].url).toBe("https://example.com/a");
    expect(report.citations[0].doi).toBe("10.1/shared");
    expect(report.citations[0].year).toBe("2022");
  });

  it("does not merge same-title works with different known years", async () => {
    const report = await searchCitations("q", 8, {
      chain: ["a", "b"],
      searchers: searchers({
        a: async () => [result({ title: "Editorial", url: "https://example.com/a", doi: "10.1/one", published_date: "2020" })],
        b: async () => [result({ title: "Editorial", url: "https://example.com/b", doi: "10.1/two", published_date: "2021" })],
      }),
    });

    expect(report.citations).toHaveLength(2);
    expect(report.deduped).toBe(0);
  });

  it("does not merge two distinct DOIs that share a title and year", async () => {
    const report = await searchCitations("q", 8, {
      chain: ["a", "b"],
      searchers: searchers({
        a: async () => [result({ title: "Editorial", url: "https://example.com/a", doi: "10.1/one", published_date: "2020" })],
        b: async () => [result({ title: "Editorial", url: "https://example.com/b", doi: "10.1/two", published_date: "2020" })],
      }),
    });

    expect(report.citations).toHaveLength(2);
  });

  it("merges a title-only reference whose year is absent", async () => {
    const report = await searchCitations("q", 8, {
      chain: ["a", "b"],
      searchers: searchers({
        a: async () => [result({ title: "Yearless", url: "https://example.com/a", doi: "10.1/yearless", published_date: "2019" })],
        b: async () => [result({ title: "Yearless", url: "https://example.com/b" })],
      }),
    });

    expect(report.citations).toHaveLength(1);
    expect(report.citations[0].doi).toBe("10.1/yearless");
  });

  it("keeps distinct works separate", async () => {
    const report = await searchCitations("q", 8, {
      chain: ["a", "b"],
      searchers: searchers({
        a: async () => [result({ title: "One", url: "https://example.com/a", doi: "10.1/one" })],
        b: async () => [result({ title: "Two", url: "https://example.com/b", doi: "10.1/two" })],
      }),
    });

    expect(report.citations).toHaveLength(2);
    expect(report.deduped).toBe(0);
  });

  it("slices to max_results while counting dedupe before truncation", async () => {
    const report = await searchCitations("q", 2, {
      chain: ["a"],
      searchers: searchers({
        a: async () => [
          result({ title: "One", url: "https://example.com/1", doi: "10.1/one" }),
          result({ title: "Two", url: "https://example.com/2", doi: "10.1/two" }),
          result({ title: "Three", url: "https://example.com/3", doi: "10.1/three" }),
        ],
      }),
    });

    expect(report.citations).toHaveLength(2);
    expect(report.deduped).toBe(0);
  });

  it("reports an all-empty chain as a non-failing zero-result answer", async () => {
    const report = await searchCitations("q", 8, {
      chain: ["a", "b"],
      searchers: searchers({ a: async () => [], b: async () => [] }),
    });

    expect(report.citations).toEqual([]);
    expect(report.allFailed).toBe(false);
    expect(report.providers.map((p) => p.status)).toEqual(["empty", "empty"]);
  });

  it("sets allFailed when every provider errors", async () => {
    const report = await searchCitations("q", 8, {
      chain: ["a", "b"],
      searchers: searchers({
        a: async () => {
          throw new Error("down");
        },
        b: async () => {
          throw new Error("also down");
        },
      }),
    });

    expect(report.citations).toEqual([]);
    expect(report.allFailed).toBe(true);
  });

  it("sets allFailed when every provider is skipped", async () => {
    const report = await searchCitations("q", 8, {
      chain: ["a", "b"],
      eligibility: () => "quota_exhausted",
      searchers: searchers({ a: async () => [result()], b: async () => [result()] }),
    });

    expect(report.citations).toEqual([]);
    expect(report.allFailed).toBe(true);
    expect(report.providers.map((p) => [p.status, p.reason])).toEqual([
      ["skipped", "quota_exhausted"],
      ["skipped", "quota_exhausted"],
    ]);
  });

  it("skips providers through default eligibility when quota is exhausted", async () => {
    h.quotaExhausted = true;
    const report = await searchCitations("q", 8, {
      searchers: searchers({ a: async () => [result()], b: async () => [result()] }),
    });

    expect(report.providers.map((p) => p.reason)).toEqual(["quota_exhausted", "quota_exhausted"]);
    expect(report.allFailed).toBe(true);
  });

  it("formats a reference without authors as a misc entry (REQ-027)", async () => {
    const report = await searchCitations("q", 8, {
      chain: ["a"],
      searchers: searchers({
        a: async () => [result({ title: "Anonymous", url: "https://example.com/an", published_date: "2024-01-01T00:00:00Z" })],
      }),
    });

    expect(report.citations[0].year).toBe("2024");
    expect(report.citations[0].bibtex).toContain("@misc{");
  });
});

// @implements REQ-104 REQ-030
describe("credential eligibility and per-attempt throttling (REQ-104, REQ-030)", () => {
  it("skips a provider the credential predicate rejects, without calling it", async () => {
    h.rejected = ["a"];
    let called = false;
    const report = await searchCitations("q", 8, {
      chain: ["a"],
      searchers: {
        a: async () => {
          called = true;
          return [result()];
        },
      },
    });

    expect(report.providers[0]).toMatchObject({ slug: "a", status: "skipped", reason: "no_auth" });
    expect(called).toBe(false);
  });

  it("derives shared attempt entries for ok, empty, and sanitized error rows while preserving legacy providers", async () => {
    const report = await searchCitations("q", 8, {
      chain: ["a", "b", "c"],
      searchers: searchers({
        a: async () => [result({ title: "A", url: "https://example.com/a" })],
        b: async () => [],
        c: async () => {
          throw new Error("failed /home/alice/private/config.json with key sk-abcdefghijklmnop");
        },
      }),
    });

    expect(report.attempts).toEqual([
      { provider: "a", outcome: "ok", ms: expect.any(Number) },
      { provider: "b", outcome: "empty", ms: expect.any(Number) },
      {
        provider: "c",
        outcome: "provider_unavailable",
        detail: "failed <path> with key <redacted>",
        ms: expect.any(Number),
      },
    ]);
    expect(report.providers.map(({ slug, status, references }) => ({ slug, status, references }))).toEqual([
      { slug: "a", status: "ok", references: 1 },
      { slug: "b", status: "empty", references: 0 },
      { slug: "c", status: "error", references: 0 },
    ]);
    expect(report.providers[2]!.reason).toBe("failed <path> with key <redacted>");
  });

  it("maps eligibility skips and missing searchers to shared attempt outcomes and reasons", async () => {
    const skipReasons: Record<string, string> = {
      a: "quota_exhausted",
      b: "no_auth",
      c: "cooldown",
      d: "disabled",
      e: "unconfigured",
    };
    const skipped = await searchCitations("q", 8, {
      chain: ["a", "b", "c", "d", "e"],
      eligibility: (slug) => skipReasons[slug] ?? null,
      searchers: searchers({
        a: async () => [result()],
        b: async () => [result()],
        c: async () => [result()],
        d: async () => [result()],
        e: async () => [result()],
      }),
    });

    expect(skipped.attempts).toEqual([
      { provider: "a", outcome: "quota_exhausted" },
      { provider: "b", outcome: "unusable", reason: "unauthenticated" },
      { provider: "c", outcome: "cooldown" },
      { provider: "d", outcome: "unusable", reason: "disabled" },
      { provider: "e", outcome: "unusable", reason: "unconfigured" },
    ]);
    expect(skipped.providers.map((p) => [p.status, p.reason])).toEqual([
      ["skipped", "quota_exhausted"],
      ["skipped", "no_auth"],
      ["skipped", "cooldown"],
      ["skipped", "disabled"],
      ["skipped", "unconfigured"],
    ]);

    const missingSearcher = await searchCitations("q", 8, {
      chain: ["a", "missing"],
      eligibility: () => null,
      searchers: searchers({ a: async () => [result()] }),
    });
    expect(missingSearcher.attempts).toEqual([
      { provider: "a", outcome: "ok", ms: expect.any(Number) },
      { provider: "missing", outcome: "unusable", reason: "no_search" },
    ]);
    expect(missingSearcher.providers[1]).toMatchObject({
      slug: "missing",
      status: "skipped",
      reason: "no_search",
    });
  });

  it("classifies timeout, rate-limit, and parse errors through the shared vocabulary", async () => {
    for (const slug of ["a", "b", "c"]) {
      Object.assign(h.config.providers[slug], { retry_count: 0 });
    }
    const report = await searchCitations("q", 8, {
      chain: ["a", "b", "c"],
      searchers: searchers({
        a: async () => {
          throw new TimeoutError("timed out");
        },
        b: async () => {
          throw new RetryableError("slow down", 429);
        },
        c: async () => {
          throw new ParseError("bad json");
        },
      }),
    });

    expect(report.attempts.map((entry) => [entry.provider, entry.outcome, entry.detail])).toEqual([
      ["a", "timeout", "timed out"],
      ["b", "rate_limited", "slow down"],
      ["c", "parse_error", "bad json"],
    ]);
    expect(report.attempts.every((entry) => typeof entry.ms === "number")).toBe(true);
    expect(report.providers.map((p) => p.status)).toEqual(["error", "error", "error"]);
  });

  it("bounds a 70-provider custom chain to 64 attempt entries", async () => {
    const chain = Array.from({ length: 70 }, (_, i) => `provider_${i}`);
    const report = await searchCitations("q", 8, {
      chain,
      eligibility: () => null,
      searchers: searchers(
        Object.fromEntries(
          chain.map((slug) => [
            slug,
            async () => [result({ title: slug, url: `https://example.com/${slug}` })],
          ]),
        ),
      ),
    });

    expect(report.providers).toHaveLength(70);
    expect(report.attempts).toHaveLength(64);
    expect(report.attempts[0]?.provider).toBe("provider_0");
    expect(report.attempts[63]?.provider).toBe("provider_63");
  });

  it("throttles every attempt, including a retry", async () => {
    Object.assign(h.config.providers.a, { retry_count: 1, retry_backoff_ms: 1 });
    let attempts = 0;
    const report = await searchCitations("q", 8, {
      chain: ["a"],
      searchers: {
        a: async () => {
          attempts++;
          if (attempts === 1) throw new RetryableError("upstream failure", 503);
          return [result()];
        },
      },
    });

    expect(report.providers[0].status).toBe("ok");
    expect(attempts).toBe(2);
    expect(vi.mocked(throttle)).toHaveBeenCalledTimes(2);
  });

  it("fans eligible providers out concurrently while keeping chain order", async () => {
    let started = 0;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const waiting = (name: string) => async () => {
      started++;
      if (started === 2) release();
      await Promise.race([
        barrier,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("providers did not overlap")), 100),
        ),
      ]);
      return [result({ title: name, url: `https://example.com/${name}` })];
    };
    const report = await searchCitations("q", 8, {
      chain: ["a", "b"],
      searchers: { a: waiting("A"), b: waiting("B") },
    });
    expect(report.providers.map((p) => [p.slug, p.status])).toEqual([
      ["a", "ok"],
      ["b", "ok"],
    ]);
    expect(report.citations.map((c) => c.title)).toEqual(["A", "B"]);
    expect(report.attempts.map((a) => a.provider)).toEqual(["a", "b"]);
  });

  it("uses the shared default policy when config lacks output.circuit", async () => {
    resetProviderHistoryForTests();
    vi.mocked(markCooldown).mockClear();
    Object.assign(h.config.providers.a, { retry_count: 0 });
    const failing = async () => {
      throw new ParseError("bad json");
    };
    await searchCitations("q", 8, { chain: ["a"], searchers: { a: failing } });
    expect(vi.mocked(markCooldown)).not.toHaveBeenCalled();
    await searchCitations("q", 8, { chain: ["a"], searchers: { a: failing } });
    expect(vi.mocked(markCooldown)).toHaveBeenCalledWith("a", 900_000, expect.any(Number), "parse");
  });

  it("uses default fan-out 7 and honors a configured concurrency while preserving order, dedupe, and throttling", async () => {
    const chain = Array.from({ length: 10 }, (_, i) => `fanout_${i}`);
    const ran = async (configured?: number) => {
      h.config.output = {
        fallback_depth: 5,
        rate_limit_cooldown_ms: 60000,
        ...(configured === undefined ? {} : { citation_fanout_concurrency: configured }),
      } as typeof h.config.output;
      h.config.providers = Object.fromEntries(
        chain.map((slug) => [slug, { enabled: true, rate_limit: {}, timeout: 1000 }])
      );
      vi.mocked(throttle).mockClear();
      let active = 0;
      let maxActive = 0;
      const searchers = Object.fromEntries(
        chain.map((slug) => [
          slug,
          async () => {
            active++;
            maxActive = Math.max(maxActive, active);
            await new Promise<void>((resolve) => setImmediate(resolve));
            active--;
            return [
              result({
                title: `Title ${slug}`,
                url: `https://example.com/${slug}`,
                doi: "10.1/shared",
              }),
            ];
          },
        ])
      );
      const report = await searchCitations("q", 8, {
        chain,
        searchers,
        eligibility: () => null,
      });
      return { report, maxActive };
    };
    const defaultRun = await ran();
    expect(defaultRun.maxActive).toBe(7);
    expect(defaultRun.report.providers.map((p) => p.slug)).toEqual(chain);
    expect(defaultRun.report.attempts.map((a) => a.provider)).toEqual(chain);
    expect(defaultRun.report.citations).toHaveLength(1);
    expect(defaultRun.report.deduped).toBe(9);
    expect(vi.mocked(throttle)).toHaveBeenCalledTimes(10);

    const narrow = await ran(3);
    expect(narrow.maxActive).toBe(3);
    expect(narrow.report.providers.map((p) => p.slug)).toEqual(chain);
    expect(narrow.report.attempts.map((a) => a.provider)).toEqual(chain);
    expect(narrow.report.citations).toHaveLength(1);
    expect(narrow.report.deduped).toBe(9);
    h.config.output = { fallback_depth: 5, rate_limit_cooldown_ms: 60000 };
  });

  it("records provider success history on citation success paths", async () => {
    resetProviderHistoryForTests();
    bumpFailureStreak("a");
    bumpFailureStreak("a");
    const report = await searchCitations("q", 8, {
      chain: ["a"],
      searchers: { a: async () => [result({ title: "A", url: "https://example.com/a" })] },
    });
    expect(report.providers[0]?.status).toBe("ok");
    const history = providerHistory("a");
    expect(history?.consecutiveFailures).toBe(0);
    expect(history?.outcomes?.at(-1)).toMatchObject({ ok: true });
    expect(providerSuccessRate("a")).toBeGreaterThan(0);
  });
});
