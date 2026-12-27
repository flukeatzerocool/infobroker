// @implements REQ-027a REQ-026g REQ-021c REQ-020f REQ-076a
// Deterministic cross-tool latency regression lane: injected providers and
// fetchers with deferred gates prove structural overlap (not wall-clock sums)
// for citations, batch verification, fetch date detection, and search.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SearchResult } from "./types.js";

const h = vi.hoisted(() => ({
  config: {} as Record<string, any>,
  providers: {} as Record<string, { search?: (query: string, opts?: any) => Promise<SearchResult[]>; fetchPage?: (url: string, signal?: AbortSignal) => Promise<string> }>,
  kbConfigured: false,
  kbSearchAsyncImpl: async (..._args: unknown[]): Promise<any[]> => [],
  snowballImpl: async (..._args: unknown[]): Promise<any> => null,
  contentFlagged: false,
  contentMode: "flag" as "off" | "flag" | "block",
}));

vi.mock("./config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./config.js")>();
  return {
    ...actual,
    getConfig: () => h.config,
    getDispatchChain: (taskType: string) => {
      const chain = h.config.dispatch?.[taskType];
      return Array.isArray(chain)
        ? chain.filter((slug: string) => h.config.providers?.[slug]?.enabled !== false)
        : [];
    },
    getActiveProviders: () =>
      Object.entries(h.config.providers ?? {}).filter(([, p]: [string, any]) => p.enabled !== false),
    providerUsable: (slug: string, config?: any) => {
      const p = (config ?? h.config).providers?.[slug];
      return Boolean(p && p.enabled !== false);
    },
    providerUnusableReason: () => null,
  };
});

vi.mock("./rate-limiter.js", () => ({ throttle: vi.fn(async () => {}), withProviderSlot: async (_slug: string, fn: () => Promise<unknown>) => fn() }));
vi.mock("./quota.js", () => ({
  checkQuota: vi.fn(() => ({
    exhausted: false,
    warning: false,
    daily: { used: 0, remaining: 100 },
    monthly: { used: 0, remaining: 100 },
  })),
  consumeQuota: vi.fn(() => ({
    allowed: true,
    exhausted: false,
    warning: false,
    daily: { used: 0, remaining: 100 },
    monthly: { used: 0, remaining: 100 },
  })),
  increment: vi.fn(),
}));
vi.mock("./retry.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./retry.js")>();
  return { ...actual, retryWithBackoff: vi.fn(async (fn: () => Promise<unknown>) => fn()) };
});
vi.mock("./kb.js", () => ({
  isKbConfigured: () => h.kbConfigured,
  kbGet: () => null,
  autoIndex: vi.fn(),
  kbIngest: vi.fn(),
  kbSearchAsync: (...args: unknown[]) => h.kbSearchAsyncImpl(...args),
  resolveCollection: () => "default",
  resolveCollectionScope: (explicit?: string) => {
    const requested = explicit && explicit.length > 0 ? explicit : "default";
    return requested === "*"
      ? { filter: undefined, reported: "*" }
      : { filter: requested, reported: requested };
  },
  getKbStoreStatus: () => ({ state: "ready" }),
}));
vi.mock("./providers/index.js", () => ({
  PROVIDERS: {},
  resolveProvider: (slug: string) => h.providers[slug],
}));
vi.mock("./snowball.js", () => ({
  snowballFromSeed: (...args: unknown[]) => h.snowballImpl(...args),
}));
vi.mock("./content-policy.js", () => ({
  checkContent: async () => ({ flagged: h.contentFlagged, reason: h.contentFlagged ? "flagged" : null }),
  disposition: () => (h.contentFlagged && h.contentMode === "block" ? "refuse" : "store"),
  policyMode: () => h.contentMode,
  policyMeta: () => ({}),
}));
vi.mock("./audit-log.js", () => ({ audit: vi.fn() }));
vi.mock("./call-log.js", () => ({ recordAttempt: vi.fn(), recordHttp: vi.fn() }));

import { searchCitations } from "./cite.js";
import { corroborate } from "./corroborate.js";
import { doFetchPage } from "./fetch-handler.js";
import { doWebSearch } from "./search-handler.js";
import { retryWithBackoff } from "./retry.js";

function baseConfig(): Record<string, any> {
  return {
    providers: {},
    dispatch: { academic: [], general_web: [], content_fetch: [], privacy_critical: [] },
    corroboration: {
      max_iterations: 1,
      max_http_calls: 2,
      confidence_threshold: 0.8,
      first_pass_max_results: 3,
      first_pass_max_providers: 5,
      similarity_threshold: 0.3,
      kb_recall: false,
    },
    preservation: { enabled: false },
    output: {
      max_chars: 50000,
      response_max_chars: 50000,
      request_budget_ms: 300000,
      latency_window_size: 100,
      latency_window_strategy: "both",
      latency_window_ms: 900000,
      verbose: true,
      fallback_depth: 7,
      max_redirect_hops: 2,
      degraded_latency_ms: 2000,
      hedge_enabled: false,
      hedge_min_delay_ms: 200,
      hedge_max_delay_ms: 1500,
      hedge_grace_ms: 300,
      rate_limit_cooldown_ms: 0,
      citation_fanout_concurrency: 7,
      call_log: "off",
      call_log_path: "/tmp/opencode/network-latency-test-call-log.jsonl",
      call_log_max_bytes: 2000000,
      audit_log_path: "/tmp/opencode/network-latency-test-audit.log",
    },
    fetch: {
      allow_private_urls: true,
      max_response_bytes: 20 * 1024 * 1024,
      passage_size: 250,
      max_passages: 6,
      detect_date: true,
      crawl_max_pages: 10,
      crawl_max_depth: 2,
      cache: { kb_read: false },
    },
    content_policy: { mode: "flag" },
    source_quality: { enabled: false },
    analysis: { enabled: false },
    ranking: {},
    quality: { enabled: false },
    search: {},
    deep: { max_pages: 3, max_total_pages: 8, concurrency: 4, early_exit_score: 0.3, max_ms: 8000, detect_date: false },
  };
}

function provider(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    enabled: true,
    tier: "free_http",
    capabilities: ["web_search", "academic"],
    rate_limit: {},
    priority: 10,
    timeout: 10000,
    ...extra,
  };
}

async function flush(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

function parseEnvelope(text: string): Record<string, any> {
  const prefix = text.startsWith("[OK] ") ? "[OK] " : text.startsWith("[ERROR] ") ? "[ERROR] " : "";
  expect(prefix).not.toBe("");
  return JSON.parse(text.slice(prefix.length)) as Record<string, any>;
}

beforeEach(() => {
  h.config = baseConfig();
  h.providers = {};
  h.kbConfigured = false;
  h.kbSearchAsyncImpl = async () => [];
  h.snowballImpl = async () => null;
  h.contentFlagged = false;
  h.contentMode = "flag";
  vi.mocked(retryWithBackoff).mockImplementation(async (fn: any) => fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("cross-tool latency regression lane", () => {
  it("get_citations overlaps providers within configured concurrency and preserves chain order", async () => {
    const slugs = ["cite_a", "cite_b", "cite_c", "cite_d"];
    h.config.output.citation_fanout_concurrency = 2;
    h.config.providers = Object.fromEntries(slugs.map((slug) => [slug, provider()]));
    let started = 0;
    let active = 0;
    let maxActive = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const searchers = Object.fromEntries(
      slugs.map((slug) => [
        slug,
        async () => {
          started++;
          active++;
          maxActive = Math.max(maxActive, active);
          await gate;
          active--;
          return [
            {
              title: `Work ${slug}`,
              url: `https://example.com/${slug}`,
              snippet: "citation",
              doi: `10.1/${slug}`,
            },
          ];
        },
      ])
    );
    const pending = searchCitations("q", 8, { chain: slugs, searchers });
    await flush();
    expect(started).toBe(2);
    expect(maxActive).toBe(2);
    release();
    const report = await pending;
    expect(maxActive).toBe(2);
    expect(report.providers.map((p) => p.slug)).toEqual(slugs);
    expect(report.attempts.map((a) => a.provider)).toEqual(slugs);
    expect(report.citations.map((c) => c.url)).toEqual(slugs.map((slug) => `https://example.com/${slug}`));
  });

  it("verify_claims batch claims overlap under the shared call reservation and reconcile in caller order", async () => {
    h.config.providers = { verify_p: provider() };
    h.config.corroboration.max_http_calls = 2;
    const claims = ["alpha claim one", "beta claim two"];
    let started = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = corroborate(claims, {
      max_iterations: 1,
      providers: ["verify_p"],
      searchers: {
        verify_p: async (query: string) => {
          started++;
          await gate;
          return [
            {
              title: `Source ${query}`,
              url: `https://example.com/${encodeURIComponent(query)}`,
              snippet: `${query} is supported by independent evidence.`,
            },
          ];
        },
      },
    });
    await flush();
    expect(started).toBe(2);
    release();
    const result = await pending;
    expect(started).toBe(2);
    expect(result.findings.map((f) => f.claim)).toEqual(claims);
    expect((result.attempts ?? []).map((a) => a.query)).toEqual(claims);
  });

  it("fetch_page overlaps date detection with the renderer, cancels on refusal, and shares the date budget", async () => {
    h.config.dispatch.content_fetch = ["renderer_a"];
    h.config.providers = { renderer_a: provider() };
    let dateCalls = 0;
    let releaseRenderer!: () => void;
    const rendererGate = new Promise<void>((resolve) => {
      releaseRenderer = resolve;
    });
    let rendererStarted = false;
    h.providers.renderer_a = {
      fetchPage: async () => {
        rendererStarted = true;
        await rendererGate;
        return "<html><body><p>Overlapped fetch page content.</p></body></html>";
      },
    };
    const fetchMock = vi.fn(async (_url: unknown, init?: { method?: string }) => {
      dateCalls++;
      if ((init?.method ?? "GET") === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: { "last-modified": "Wed, 12 Mar 2025 10:00:00 GMT" },
        });
      }
      return new Response("<html><body>date metadata</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const pending = doFetchPage(
      "http://127.0.0.1:9/overlap",
      "renderer_a",
      50000,
      undefined,
      undefined,
      undefined,
      true,
      false,
      false,
      false,
      true,
    );
    await flush();
    expect(rendererStarted).toBe(true);
    expect(dateCalls).toBeGreaterThanOrEqual(2);
    releaseRenderer();
    const okText = await pending;
    expect(okText.startsWith("[OK] ")).toBe(true);
    const okEnvelope = parseEnvelope(okText);
    expect(okEnvelope.last_updated).toBe("2025-03-12");

    // Refusal cancels a hanging date detection request.
    let aborted = false;
    let hangingStarted = 0;
    const hangingFetch = vi.fn(
      (_url: unknown, init?: { signal?: AbortSignal }) => {
        hangingStarted++;
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => {
              aborted = true;
              reject(new Error("aborted"));
            },
            { once: true },
          );
        });
      },
    );
    vi.stubGlobal("fetch", hangingFetch);
    h.providers.renderer_a = { fetchPage: async () => "Target URL returned error 404" };
    const refused = await doFetchPage(
      "http://127.0.0.1:9/refuse",
      "renderer_a",
      50000,
      undefined,
      undefined,
      undefined,
      true,
      false,
      false,
      false,
      true,
    );
    expect(refused.startsWith("[ERROR] ")).toBe(true);
    await flush(2);
    expect(hangingStarted).toBeGreaterThan(0);
    expect(aborted).toBe(true);

    // The shared date-timeout signal bounds a hanging metadata request.
    let budgetAborted = false;
    const budgetController = new AbortController();
    const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timeoutSpy = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((ms: number) =>
        ms === 5000 ? budgetController.signal : originalTimeout(ms)
      );
    const budgetFetch = vi.fn(
      (_url: unknown, init?: { signal?: AbortSignal }) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => {
              budgetAborted = true;
              reject(new Error("aborted"));
            },
            { once: true },
          );
        });
      },
    );
    vi.stubGlobal("fetch", budgetFetch);
    h.providers.renderer_a = { fetchPage: async () => "<html><body>quick page content</body></html>" };
    const budgetPending = doFetchPage(
      "http://127.0.0.1:9/budget",
      "renderer_a",
      50000,
      undefined,
      undefined,
      undefined,
      true,
      false,
      false,
      false,
      true,
    );
    await flush(2);
    budgetController.abort();
    const budgetText = await budgetPending;
    expect(budgetText.startsWith("[OK] ")).toBe(true);
    expect(budgetAborted).toBe(true);
    timeoutSpy.mockRestore();
  });

  it("search_web overlaps snowball with academic fan-out and blend KB recall with external dispatch, while KB-first stays sequential", async () => {
    h.config.providers = {
      arxiv: provider(),
      openalex: provider(),
      semantic_scholar: provider(),
      web_a: provider(),
    };
    h.config.dispatch.academic = ["arxiv", "openalex", "semantic_scholar"];
    h.config.dispatch.general_web = ["web_a"];

    // Academic fan-out and snowball start together.
    let snowballStarted = false;
    let releaseSnowball!: () => void;
    const snowballGate = new Promise<void>((resolve) => {
      releaseSnowball = resolve;
    });
    h.snowballImpl = async () => {
      snowballStarted = true;
      await snowballGate;
      return {
        citations: 1,
        references: 2,
        results: [
          { title: "Snowball", url: "https://example.com/snow", snippet: "snow", doi: "10.1/snow" },
        ],
      };
    };
    let fanStarted = 0;
    let releaseFan!: () => void;
    const fanGate = new Promise<void>((resolve) => {
      releaseFan = resolve;
    });
    for (const slug of ["arxiv", "openalex", "semantic_scholar"]) {
      h.providers[slug] = {
        search: async () => {
          fanStarted++;
          await fanGate;
          return [
            {
              title: `Work ${slug}`,
              url: `https://example.com/${slug}`,
              snippet: "scholarly result",
              doi: `10.1/${slug}`,
            },
          ];
        },
      };
    }
    const academicPending = doWebSearch(
      "quantum error correction",
      undefined,
      5,
      "on",
      undefined,
      1,
      undefined,
      false,
      undefined,
      undefined,
      undefined,
      false,
      false,
      false,
      false,
      false,
      undefined,
      "academic",
    );
    await flush(12);
    expect(snowballStarted).toBe(true);
    expect(fanStarted).toBe(3);
    releaseFan();
    releaseSnowball();
    const academicText = await academicPending;
    expect(academicText.startsWith("[OK] ")).toBe(true);
    const academicEnvelope = parseEnvelope(academicText);
    expect(academicEnvelope.meta?.snowballed).toEqual({ citations: 1, references: 2 });

    // Blend overlaps KB recall with external dispatch.
    h.kbConfigured = true;
    h.contentMode = "off";
    let kbStarted = false;
    let releaseKb!: () => void;
    const kbGate = new Promise<void>((resolve) => {
      releaseKb = resolve;
    });
    h.kbSearchAsyncImpl = async () => {
      kbStarted = true;
      await kbGate;
      return [
        {
          score: 1,
          freshness_score: 1,
          freshness_tier: "stable",
          source_url: "https://example.com/kb",
          title: "Cached",
          snippet: "cached result",
          collection: "default",
          provider: "test",
          source_type: "web_search",
          ingested_at: 1,
        },
      ];
    };
    let externalStarted = false;
    let releaseExternal!: () => void;
    const externalGate = new Promise<void>((resolve) => {
      releaseExternal = resolve;
    });
    h.providers.web_a = {
      search: async () => {
        externalStarted = true;
        await externalGate;
        return [
          { title: "External", url: "https://example.com/external", snippet: "fresh result" },
        ];
      },
    };
    const blendPending = doWebSearch(
      "simple query",
      undefined,
      5,
      "on",
      undefined,
      1,
      undefined,
      false,
      undefined,
      undefined,
      undefined,
      false,
      false,
      false,
      "blend",
      false,
      undefined,
      "general_web",
    );
    await flush(12);
    expect(kbStarted).toBe(true);
    expect(externalStarted).toBe(true);
    releaseKb();
    releaseExternal();
    const blendText = await blendPending;
    expect(blendText.startsWith("[OK] ")).toBe(true);
    const blendEnvelope = parseEnvelope(blendText);
    expect(blendEnvelope.meta?.kb_recall).toBe("blended");

    // Default KB-first ordering waits for KB recall before external dispatch.
    let kbFirstStarted = false;
    let releaseKbFirst!: () => void;
    const kbFirstGate = new Promise<void>((resolve) => {
      releaseKbFirst = resolve;
    });
    h.kbSearchAsyncImpl = async () => {
      kbFirstStarted = true;
      await kbFirstGate;
      return [];
    };
    let externalAfterKb = false;
    let releaseExternalFirst!: () => void;
    const externalFirstGate = new Promise<void>((resolve) => {
      releaseExternalFirst = resolve;
    });
    h.providers.web_a = {
      search: async () => {
        externalAfterKb = true;
        await externalFirstGate;
        return [
          { title: "External", url: "https://example.com/external-2", snippet: "fresh result" },
        ];
      },
    };
    const kbFirstPending = doWebSearch(
      "simple query",
      undefined,
      5,
      "on",
      undefined,
      1,
      undefined,
      false,
      undefined,
      undefined,
      undefined,
      false,
      false,
      false,
      false,
      false,
      undefined,
      "general_web",
    );
    await flush(8);
    expect(kbFirstStarted).toBe(true);
    expect(externalAfterKb).toBe(false);
    releaseKbFirst();
    await flush(8);
    expect(externalAfterKb).toBe(true);
    releaseExternalFirst();
    const kbFirstText = await kbFirstPending;
    expect(kbFirstText.startsWith("[OK] ")).toBe(true);
    expect(parseEnvelope(kbFirstText).meta?.kb_recall).toBe("miss");
  });
});
