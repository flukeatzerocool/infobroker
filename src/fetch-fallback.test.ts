// @implements REQ-021h doi-metadata open-access wayback classified-failure paywall access-restricted not-found rate-limited
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  classifyFailure,
  classifyStatus,
  extractDoi,
  failureTaxonomy,
  isCancellation,
  resolveFetchFallback,
} from "./fetch-fallback.js";
import { HttpStatusError, UnsupportedProtocolError } from "./lib/url-guard.js";
import { BotChallengeError, RetryableError } from "./retry.js";

const { lookupDoi, openalexLookup, inCooldownMock, checkQuotaMock, recordAttemptMock } = vi.hoisted(() => ({
  lookupDoi: vi.fn(),
  openalexLookup: vi.fn(),
  inCooldownMock: vi.fn((_slug: string) => false),
  checkQuotaMock: vi.fn((_slug: string, _limits?: unknown) => ({ exhausted: false })),
  recordAttemptMock: vi.fn(),
}));

vi.mock("./providers/index.js", () => ({
  PROVIDERS: {
    crossref: { lookupDoi },
    openalex: { lookupDoi: openalexLookup },
  },
}));
vi.mock("./rate-limiter.js", () => ({ throttle: async () => {} }));
vi.mock("./cooldown.js", () => ({ inCooldown: inCooldownMock, cooldownRemainingMs: () => 0 }));
vi.mock("./quota.js", () => ({ checkQuota: checkQuotaMock }));
vi.mock("./call-log.js", () => ({ recordAttempt: recordAttemptMock }));
vi.mock("./config.js", () => ({
  getConfig: () => ({
    providers: { internet_archive: { rate_limit: { per_day: 100 } } },
  }),
}));

beforeEach(() => {
  inCooldownMock.mockReset();
  inCooldownMock.mockReturnValue(false);
  checkQuotaMock.mockReset();
  checkQuotaMock.mockReturnValue({ exhausted: false });
  recordAttemptMock.mockReset();
});

const fetched = (content: string, slug = "jina") => ({
  slug,
  content,
  truncated: { text: content, truncated: false },
  elapsed: 10,
});

describe("fetch failure classification (REQ-021h)", () => {
  it("maps status codes to failure kinds", () => {
    expect(classifyStatus(402)).toBe("paywall");
    expect(classifyStatus(401)).toBe("access_restricted");
    expect(classifyStatus(403)).toBe("access_restricted");
    expect(classifyStatus(407)).toBe("access_restricted");
    expect(classifyStatus(451)).toBe("access_restricted");
    expect(classifyStatus(404)).toBe("not_found");
    expect(classifyStatus(410)).toBe("not_found");
    expect(classifyStatus(429)).toBe("rate_limited");
    expect(classifyStatus(500)).toBe("unknown");
  });

  it("recognises typed renderer errors", () => {
    expect(classifyFailure(new HttpStatusError("HTTP 402", 402), "jina")).toMatchObject({
      renderer: "jina",
      kind: "paywall",
      status: 402,
    });
    expect(classifyFailure(new HttpStatusError("HTTP 403", 403), "jina")).toMatchObject({
      renderer: "jina",
      kind: "access_restricted",
      status: 403,
    });
    expect(classifyFailure(new BotChallengeError("challenge"), "jina")).toMatchObject({
      renderer: "jina",
      kind: "anti_bot",
    });
    expect(classifyFailure(new Error("getaddrinfo ENOTFOUND example.com"), "jina")).toMatchObject({
      renderer: "jina",
      kind: "network",
    });
    expect(classifyFailure(new Error("weird"), "jina").kind).toBe("unknown");
  });

  it("keeps the scheme error distinct from a network failure", () => {
    const failure = classifyFailure(new UnsupportedProtocolError("file:"), "native_fetch");
    expect(failure.kind).toBe("unknown");
  });

  it("maps collected failures to the REQ-002 taxonomy", () => {
    expect(failureTaxonomy([{ renderer: "jina", kind: "paywall" }])).toMatchObject({
      code: "access_blocked",
      cause: "paywall",
    });
    expect(failureTaxonomy([{ renderer: "jina", kind: "anti_bot" }]).cause).toBe("anti_bot");
    expect(failureTaxonomy([{ renderer: "jina", kind: "access_restricted" }])).toMatchObject({
      code: "access_blocked",
      cause: "access_restricted",
    });
    expect(failureTaxonomy([{ renderer: "jina", kind: "rate_limited" }]).code).toBe("rate_limited");
    expect(failureTaxonomy([{ renderer: "jina", kind: "not_found" }])).toMatchObject({
      code: "all_providers_exhausted",
      cause: "not_found",
    });
    expect(failureTaxonomy([{ renderer: "jina", kind: "network" }]).code).toBe("network_error");
    expect(
      failureTaxonomy([
        { renderer: "jina", kind: "network" },
        { renderer: "native_fetch", kind: "unknown" },
      ]).code
    ).toBe("all_providers_exhausted");
    expect(failureTaxonomy([]).cause).toBeUndefined();
  });

  // CR-11: a 403 is an access restriction, not a payment wall, and the most
  // specific access blocker wins when renderers fail differently.
  it("reports the most specific cause when renderers fail differently", () => {
    expect(
      failureTaxonomy([
        { renderer: "jina", kind: "access_restricted" },
        { renderer: "native_fetch", kind: "paywall" },
      ]).cause
    ).toBe("paywall");
    expect(
      failureTaxonomy([
        { renderer: "jina", kind: "access_restricted" },
        { renderer: "native_fetch", kind: "anti_bot" },
      ]).cause
    ).toBe("anti_bot");
    expect(
      failureTaxonomy([
        { renderer: "jina", kind: "network" },
        { renderer: "native_fetch", kind: "rate_limited" },
      ]).code
    ).toBe("rate_limited");
  });

  // REQ-038: a rate-limited response reports the remaining cooldown.
  it("reports retry_after_ms from the live cooldown registry", () => {
    const rateLimited = [{ renderer: "jina", kind: "rate_limited" as const }];
    expect(failureTaxonomy(rateLimited, { remainingMs: () => 29_000 }).retry_after_ms).toBe(29_000);
    // The longest remaining cooldown wins across rate-limited renderers.
    expect(
      failureTaxonomy(
        [
          { renderer: "jina", kind: "rate_limited" },
          { renderer: "native_fetch", kind: "rate_limited" },
        ],
        { remainingMs: (slug) => (slug === "native_fetch" ? 12_000 : 5_000) },
      ).retry_after_ms
    ).toBe(12_000);
  });

  it("omits retry_after_ms when no cooldown remains", () => {
    const branch = failureTaxonomy([{ renderer: "jina", kind: "rate_limited" }], { remainingMs: () => 0 });
    expect(branch.retry_after_ms).toBeUndefined();
    // A non-rate-limited branch never carries the field.
    expect(failureTaxonomy([{ renderer: "jina", kind: "paywall" }], { remainingMs: () => 9_000 }).retry_after_ms)
      .toBeUndefined();
  });

  // REQ-038: a provider-attributable remediation names the status surface,
  // including the access-restriction, rate-limit, and not-found branches.
  it("names the provider-status surface in every remediation", () => {
    const branches = [
      failureTaxonomy([{ renderer: "jina", kind: "paywall" }]),
      failureTaxonomy([{ renderer: "jina", kind: "anti_bot" }]),
      failureTaxonomy([{ renderer: "jina", kind: "access_restricted" }]),
      failureTaxonomy([{ renderer: "jina", kind: "rate_limited" }]),
      failureTaxonomy([{ renderer: "jina", kind: "not_found" }]),
      failureTaxonomy([{ renderer: "jina", kind: "network" }]),
      failureTaxonomy([]),
    ];
    for (const branch of branches) {
      expect(branch.remediation).toMatch(/inspect_providers action=health/);
    }
    // No doubled sentence when the branch already named it.
    expect(branches[6].remediation.match(/inspect_providers/g)).toHaveLength(1);
  });
});

describe("DOI extraction (REQ-021h)", () => {
  it("extracts a DOI from doi.org and dx.doi.org", () => {
    expect(extractDoi("https://doi.org/10.1162/dram_c_00764")).toBe("10.1162/dram_c_00764");
    expect(extractDoi("https://dx.doi.org/10.1000/xyz?x=1")).toBe("10.1000/xyz");
    expect(extractDoi("https://example.com/article")).toBeNull();
  });
});

describe("fetch fallback order (REQ-021h)", () => {
  beforeEach(() => {
    lookupDoi.mockReset();
    openalexLookup.mockReset();
  });

  it("returns Crossref metadata when no open-access copy is available", async () => {
    lookupDoi.mockResolvedValue({
      doi: "10.1162/dram_c_00764",
      title: "Working Loose",
      url: "https://doi.org/10.1162/dram_c_00764",
      venue: "TDR/The Drama Review",
      year: "2018",
    });
    openalexLookup.mockResolvedValue(null);

    const result = await resolveFetchFallback("https://doi.org/10.1162/dram_c_00764", async () => null);
    expect(result?.kind).toBe("metadata");
    if (result?.kind === "metadata") {
      expect(result.record.title).toBe("Working Loose");
      expect(result.doi).toBe("10.1162/dram_c_00764");
    }
  });

  it("prefers an open-access copy before metadata", async () => {
    lookupDoi.mockResolvedValue({ doi: "10.1000/xyz", title: "Paper", url: "https://doi.org/10.1000/xyz" });
    openalexLookup.mockResolvedValue({ doi: "10.1000/xyz", title: "Paper", url: "https://doi.org/10.1000/xyz", oa_url: "https://repo.example/paper.pdf" });
    const calls: Array<{ url: string; renderers: string[] }> = [];
    const fetchContent = async (url: string, renderers: string[]) => {
      calls.push({ url, renderers });
      return fetched("open access text");
    };

    const result = await resolveFetchFallback("https://doi.org/10.1000/xyz", fetchContent);
    expect(result?.kind).toBe("content");
    if (result?.kind === "content") expect(result.fallback_kind).toBe("open_access");
    // A PDF is fetched through the reader only.
    expect(calls[0].renderers).toEqual(["jina"]);
  });

  it("falls back to an Internet Archive snapshot when there is no DOI", async () => {
    const calls: Array<{ url: string; renderers: string[] }> = [];
    const fetchContent = async (url: string, renderers: string[]) => {
      calls.push({ url, renderers });
      return fetched("<html><body><p>archived text</p></body></html>", "internet_archive");
    };

    const result = await resolveFetchFallback("https://example.com/gone", fetchContent);
    expect(result?.kind).toBe("content");
    if (result?.kind === "content") {
      expect(result.fallback_kind).toBe("wayback");
      expect(result.fetched.content).toContain("archived text");
      expect(result.fetched.content).not.toContain("<html>");
    }
    expect(calls[0].renderers).toEqual(["internet_archive"]);
  });

  it("falls back to an archived snapshot when a DOI URL has no metadata record", async () => {
    lookupDoi.mockResolvedValue(null);
    const calls: Array<{ url: string; renderers: string[] }> = [];
    const fetchContent = async (url: string, renderers: string[]) => {
      calls.push({ url, renderers });
      return fetched("<html><body><p>archived copy</p></body></html>", "internet_archive");
    };

    const result = await resolveFetchFallback("https://doi.org/10.1000/missing", fetchContent);
    expect(result?.kind).toBe("content");
    if (result?.kind === "content") expect(result.fallback_kind).toBe("wayback");
    expect(calls[0].renderers).toEqual(["internet_archive"]);
    expect(openalexLookup).not.toHaveBeenCalled();
  });

  it("returns null when every fallback fails", async () => {
    lookupDoi.mockResolvedValue(null);
    const result = await resolveFetchFallback("https://example.com/gone", async () => null);
    expect(result).toBeNull();
  });

  it("dispatches the archive fallback exactly once with maxAttempts 1", async () => {
    const calls: Array<{ url: string; renderers: string[]; opts?: { maxAttempts?: number } }> = [];
    const result = await resolveFetchFallback("https://example.com/gone", async (url, renderers, opts) => {
      calls.push({ url, renderers, opts });
      return null;
    });
    expect(result).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://example.com/gone");
    expect(calls[0]?.renderers).toEqual(["internet_archive"]);
    expect(calls[0]?.opts).toEqual({ maxAttempts: 1 });
  });

  it("records a rate-limited archive attempt and returns null on a 429 RetryableError", async () => {
    let calls = 0;
    const result = await resolveFetchFallback("https://example.com/gone", async () => {
      calls++;
      throw new RetryableError("rate limited", 429);
    });
    expect(result).toBeNull();
    expect(calls).toBe(1);
    expect(recordAttemptMock).toHaveBeenCalledWith("internet_archive", "error", 0, "rate_limited");
  });

  it("skips the archive fallback while internet_archive is cooling down", async () => {
    lookupDoi.mockResolvedValue(null);
    inCooldownMock.mockImplementation((slug: string) => slug === "internet_archive");
    const fetchContent = vi.fn(async () => null);
    const result = await resolveFetchFallback("https://example.com/gone", fetchContent);
    expect(result).toBeNull();
    expect(fetchContent).not.toHaveBeenCalled();
  });

  it("skips the archive fallback when the internet_archive quota is exhausted", async () => {
    lookupDoi.mockResolvedValue(null);
    checkQuotaMock.mockImplementation((slug: string) =>
      slug === "internet_archive" ? { exhausted: true } : { exhausted: false }
    );
    const fetchContent = vi.fn(async () => null);
    const result = await resolveFetchFallback("https://example.com/gone", fetchContent);
    expect(result).toBeNull();
    expect(fetchContent).not.toHaveBeenCalled();
  });

  // @implements REQ-021 renderer-pin
  it("pins an explicit renderer for the open-access copy", async () => {
    lookupDoi.mockResolvedValue({ doi: "10.1000/xyz", title: "Paper", url: "https://doi.org/10.1000/xyz" });
    openalexLookup.mockResolvedValue({ doi: "10.1000/xyz", title: "Paper", url: "https://doi.org/10.1000/xyz", oa_url: "https://repo.example/paper.pdf" });
    const calls: Array<{ url: string; renderers: string[] }> = [];
    const fetchContent = async (url: string, renderers: string[]) => {
      calls.push({ url, renderers });
      return fetched("open access text");
    };

    const result = await resolveFetchFallback("https://doi.org/10.1000/xyz", fetchContent, { renderer: "native_fetch" });
    expect(result?.kind).toBe("content");
    expect(calls[0].renderers).toEqual(["native_fetch"]);
  });

  it("pins an explicit renderer for the archive fallback", async () => {
    const calls: Array<{ url: string; renderers: string[] }> = [];
    const fetchContent = async (url: string, renderers: string[]) => {
      calls.push({ url, renderers });
      return fetched("<html><body><p>archived text</p></body></html>", "native_fetch");
    };

    const result = await resolveFetchFallback("https://example.com/gone", fetchContent, { renderer: "native_fetch" });
    expect(result?.kind).toBe("content");
    expect(calls[0].renderers).toEqual(["native_fetch"]);
  });
});

// @implements REQ-021 cancellation
describe("hedge cancellation classification (REQ-021)", () => {
  it("recognizes the AbortError a cancelled fetch raises", () => {
    const err = new Error("The operation was aborted");
    err.name = "AbortError";
    expect(isCancellation(err)).toBe(true);
  });

  it("recognizes a DOMException-style abort by name", () => {
    expect(isCancellation({ name: "AbortError" })).toBe(true);
    expect(isCancellation({ code: "ABORT_ERR" })).toBe(true);
  });

  it("does not treat an ordinary provider failure as a cancellation", () => {
    expect(isCancellation(new Error("Provider jina timed out after 30000ms"))).toBe(false);
    expect(isCancellation(new HttpStatusError("HTTP 503", 503))).toBe(false);
    expect(isCancellation(undefined)).toBe(false);
  });
});
