// @implements REQ-031 REQ-031a REQ-034 REQ-038 REQ-015 REQ-027a REQ-111a
// @implements REQ-031b win-cancel
// @implements REQ-031b exhaustion
// @implements REQ-038a panic
// @implements REQ-038a provenance
// Dispatch orchestration is asserted through the spawned server against
// loopback providers, so the hedge switch, cross-task fallback, empty-vs-error
// distinction, exhaustion skip, and cooldown skip are measured on the real
// handler instead of a copy of it.
import { afterAll, describe, expect, test } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  startStubProvider,
  writeHermeticConfig,
  type HermeticConfig,
  type HermeticConfigOptions,
  type HermeticProvider,
  type StubMode,
  type StubProvider,
  type StubProviderOptions,
} from "./lib/stub-provider.js";
import { withServer, type RpcMessage } from "./lib/mcp-stdio.js";
import { flushKbWrites, initKb, kbIngest } from "./kb.js";
import type { KbConfig } from "./types.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterAll(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

interface ToolPayload {
  status: string;
  provider: string;
  results: Array<Record<string, unknown>>;
  meta?: Record<string, unknown>;
  notices?: Array<{ code: string; severity?: string; message: string; details?: Record<string, unknown> }>;
  error?: { code: string; message: string; details?: Record<string, unknown> };
}

function parse(text: string): ToolPayload {
  const prefix = text.startsWith("[OK] ") ? "[OK] " : text.startsWith("[ERROR] ") ? "[ERROR] " : "";
  expect(prefix).not.toBe("");
  return JSON.parse(text.slice(prefix.length)) as ToolPayload;
}

async function search(call: (method: string, params: unknown) => Promise<RpcMessage>, args: Record<string, unknown>): Promise<ToolPayload> {
  const msg = await call("tools/call", { name: "infobroker_search_web", arguments: args });
  const text = (msg.result as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? "";
  return parse(text);
}

async function setup(
  providers: HermeticProvider[],
  options: Omit<HermeticConfigOptions, "providers"> = {},
): Promise<{ cfg: HermeticConfig; env: NodeJS.ProcessEnv }> {
  const cfg = writeHermeticConfig(providers[0]?.url ?? "http://127.0.0.1:1", {
    providers,
    ...options,
  });
  return { cfg, env: cfg.env };
}

async function stub(mode: StubMode | StubProviderOptions, delayMs?: number) {
  const server = await startStubProvider(
    typeof mode === "string" ? (delayMs === undefined ? mode : { mode, delayMs }) : mode,
  );
  cleanups.push(() => server.close());
  return server;
}

/** Wait until the stub has seen `count` aborts, so the assertion is not racy. */
async function waitForAborts(server: StubProvider, count: number, timeoutMs = 3_000): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (server.aborts >= count) return server.aborts;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return server.aborts;
}

function seedQuota(root: string, slug: string, dailyCount: number): void {
  const future = new Date(Date.now() + 3_600_000).toISOString();
  writeFileSync(
    join(root, "quota.json"),
    JSON.stringify({
      providers: {
        [slug]: {
          daily: { count: dailyCount, resetAt: future },
          monthly: { count: 0, resetAt: future },
        },
      },
    }),
    { mode: 0o600 },
  );
}

const provider = (slug: string, url: string, extra: Partial<HermeticProvider> = {}): HermeticProvider => ({
  slug,
  authEnv: `INFOBROKER_${slug.toUpperCase()}_API_KEY`,
  authOptional: true,
  url,
  ...extra,
});

describe("quota exhaustion and chain shape (REQ-031, REQ-034)", () => {
  test("a fully quota-exhausted chain returns an exhaustion error carrying quota_exhausted", async () => {
    const a = await stub("ok");
    const { cfg } = await setup([provider("stub_a", a.url, { rateLimit: { per_day: 1 } })]);
    seedQuota(cfg.root, "stub_a", 1);

    await withServer({ env: cfg.env }, async (call) => {
      const before = a.requests;
      const payload = await search(call, { query: "quota probe" });
      expect(payload.status).toBe("error");
      expect(payload.error?.code).toBe("all_providers_exhausted");
      const exhausted = payload.error?.details?.quota_exhausted as Array<{ slug: string }> | undefined;
      expect(exhausted?.map((row) => row.slug)).toContain("stub_a");
      // The startup probe is not a search; the spent provider must not be searched.
      expect(a.requests - before).toBe(0);
    });
  });

  test("an exhausted provider plus an empty provider is an error, not an empty success", async () => {
    const a = await stub("ok");
    const b = await stub("empty");
    const { cfg } = await setup([
      provider("stub_a", a.url, { rateLimit: { per_day: 1 } }),
      provider("stub_b", b.url),
    ]);
    seedQuota(cfg.root, "stub_a", 1);

    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: "mixed probe" });
      expect(payload.status).toBe("error");
      expect(payload.error?.code).toBe("all_providers_exhausted");
    });
  });

  test("an all-empty chain stays a successful zero-result answer", async () => {
    const a = await stub("empty");
    const b = await stub("empty");
    const { cfg } = await setup([provider("stub_a", a.url), provider("stub_b", b.url)]);

    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: "empty probe" });
      expect(payload.status).toBe("ok");
      expect(payload.results).toEqual([]);
      expect(payload.meta?.no_results).toBe(true);
    });
  });

  test("a provider at 100% receives zero outbound calls while a healthy chain-mate serves", async () => {
    const a = await stub("ok");
    const b = await stub("ok");
    const { cfg } = await setup([
      provider("stub_a", a.url, { rateLimit: { per_day: 1 } }),
      provider("stub_b", b.url),
    ]);
    seedQuota(cfg.root, "stub_a", 1);

    await withServer({ env: cfg.env }, async (call) => {
      const aBefore = a.requests;
      const bBefore = b.requests;
      const payload = await search(call, { query: "skip probe" });
      expect(payload.status).toBe("ok");
      expect(payload.provider).toBe("stub_b");
      expect(a.requests - aBefore).toBe(0);
      expect(b.requests - bBefore).toBe(1);
    });
  });
});

describe("hedge, cross-task fallback and cooldown (REQ-031, REQ-031a, REQ-038)", () => {
  test("hedging selects the fast secondary over a slow primary", async () => {
    const slow = await stub("ok", 400);
    const fast = await stub("ok");
    const { cfg } = await setup(
      [provider("stub_a", slow.url), provider("stub_b", fast.url)],
      { output: { hedge_enabled: true, hedge_min_delay_ms: 50, hedge_max_delay_ms: 60 } },
    );

    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: "hedge on" });
      expect(payload.status).toBe("ok");
      expect(payload.provider).toBe("stub_b");
    });
  });

  // REQ-031b: a losing provider is cancelled while its request is in flight.
  test("a hedged loss aborts the losing provider instead of letting it finish", async () => {
    const slow = await stub("ok", 800);
    const fast = await stub("ok");
    const { cfg } = await setup(
      [provider("stub_a", slow.url), provider("stub_b", fast.url)],
      { output: { hedge_enabled: true, hedge_min_delay_ms: 50, hedge_max_delay_ms: 60 } },
    );

    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: "hedge cancel" });
      expect(payload.status).toBe("ok");
      expect(payload.provider).toBe("stub_b");
      expect(await waitForAborts(slow, 1)).toBe(1);
    });
  });

  // REQ-031b: the builtin searxng module forwards the cancellation signal too.
  test("the builtin provider shape aborts its losing request as well", async () => {
    const slow = await stub("ok", 800);
    const fast = await stub("ok");
    const cfg = writeHermeticConfig(slow.url, {
      providers: [provider("stub_b", fast.url)],
      enable: ["searxng"],
      chains: { general_web: ["searxng", "stub_b"] },
      output: { hedge_enabled: true, hedge_min_delay_ms: 50, hedge_max_delay_ms: 60 },
    });

    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: "hedge cancel builtin" });
      expect(payload.status).toBe("ok");
      expect(payload.provider).toBe("stub_b");
      expect(await waitForAborts(slow, 1)).toBe(1);
    });
  });

  // REQ-031b: on exhaustion nothing is cancelled early — every provider settles.
  test("an exhausting hedge cancels nothing and reports exhaustion", async () => {
    const a = await stub("error", 120);
    const b = await stub("error", 120);
    const { cfg } = await setup([provider("stub_a", a.url), provider("stub_b", b.url)], {
      chains: { general_web: ["stub_a", "stub_b"] },
      output: { hedge_enabled: true, hedge_min_delay_ms: 20, hedge_max_delay_ms: 30 },
    });

    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: "hedge exhausted" });
      expect(payload.status).toBe("error");
      expect(payload.error?.code).toBe("all_providers_exhausted");
      expect(a.aborts).toBe(0);
      expect(b.aborts).toBe(0);
    });
  });

  // REQ-031b: a retry waiting in backoff must not re-dispatch after the loss.
  test("a losing provider in retry backoff does not dispatch again", async () => {
    const failing = await stub({ mode: "error", delayMs: 10 });
    const fast = await stub("ok");
    const { cfg } = await setup(
      [
        provider("stub_a", failing.url, { retryCount: 2, retryBackoffMs: 400 }),
        provider("stub_b", fast.url),
      ],
      {
        chains: { general_web: ["stub_a", "stub_b"] },
        output: { hedge_enabled: true, hedge_min_delay_ms: 20, hedge_max_delay_ms: 30 },
      },
    );

    await withServer({ env: cfg.env }, async (call) => {
      // The startup probe may already have touched the provider once.
      const before = failing.requests;
      const payload = await search(call, { query: "hedge retry cancel" });
      expect(payload.status).toBe("ok");
      expect(payload.provider).toBe("stub_b");
      // Give the retry loop time to wake up; the abort must stop it re-dispatching.
      await new Promise((resolve) => setTimeout(resolve, 900));
      expect(failing.requests - before).toBe(1);
    });
  });

  test("disabling the hedge serves from the primary", async () => {    const slow = await stub("ok", 300);
    const fast = await stub("ok");
    const { cfg } = await setup(
      [provider("stub_a", slow.url), provider("stub_b", fast.url)],
      { output: { hedge_enabled: false } },
    );

    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: "hedge off" });
      expect(payload.status).toBe("ok");
      expect(payload.provider).toBe("stub_a");
    });
  });

  test("a failed specialized chain falls back to the general_web chain in order", async () => {
    const failing = await stub("error");
    const healthy = await stub("ok");
    const { cfg } = await setup(
      [provider("stub_a", failing.url), provider("stub_b", healthy.url)],
      {
        chains: {
          academic: ["stub_a"],
          general_web: ["stub_b"],
        },
      },
    );

    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: "cross task", task_type: "academic" });
      expect(payload.status).toBe("ok");
      expect(payload.provider).toBe("stub_b");
      expect(payload.meta?.task_type).toBe("academic");
    });
  });

  test("all providers failing returns all_providers_exhausted", async () => {
    const a = await stub("error");
    const b = await stub("error");
    const { cfg } = await setup([provider("stub_a", a.url), provider("stub_b", b.url)], {
      chains: { general_web: ["stub_a", "stub_b"] },
    });

    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: "all error" });
      expect(payload.status).toBe("error");
      expect(payload.error?.code).toBe("all_providers_exhausted");
    });
  });

  test("forced cooldown serves from a healthy peer", async () => {
    const a = await stub("rate_limited");
    const b = await stub("ok");
    const { cfg } = await setup([provider("stub_a", a.url), provider("stub_b", b.url)], {
      chains: { general_web: ["stub_a", "stub_b"] },
    });

    await withServer({ env: cfg.env }, async (call) => {
      const first = await search(call, { query: "forced cooldown one" });
      expect(first.status).toBe("ok");
      expect(first.provider).toBe("stub_b");
      const afterFirst = a.requests;

      const second = await search(call, { query: "forced cooldown two" });
      expect(second.status).toBe("ok");
      expect(second.provider).toBe("stub_b");
      // The cooled-down peer is skipped without another outbound call.
      expect(a.requests).toBe(afterFirst);
    });
  });

  test("a degraded error names every attempt", async () => {
    const a = await stub("error");
    const b = await stub("error");
    const { cfg } = await setup([provider("stub_a", a.url), provider("stub_b", b.url)], {
      chains: { general_web: ["stub_a", "stub_b"] },
    });

    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: "all attempts" });
      expect(payload.status).toBe("error");
      const attempts = (payload.error?.details as { attempts?: Array<{ provider: string; outcome: string }> })?.attempts ?? [];
      expect(attempts.map((entry) => entry.provider)).toEqual(expect.arrayContaining(["stub_a", "stub_b"]));
      expect(attempts.every((entry) => entry.outcome.length > 0)).toBe(true);
    });
  });

  test("a provider in cooldown is skipped without a new outbound call", async () => {
    const a = await stub("rate_limited");
    const { cfg } = await setup([provider("stub_a", a.url)]);

    await withServer({ env: cfg.env }, async (call) => {
      const before = a.requests;
      const first = await search(call, { query: "cooldown first" });
      expect(first.status).toBe("error");
      expect(first.error?.code).toBe("rate_limited");
      expect(a.requests - before).toBe(1);

      const second = await search(call, { query: "cooldown second" });
      expect(second.status).toBe("error");
      expect(second.error?.code).toBe("rate_limited");
      // The cooldown skip makes no new outbound call.
      expect(a.requests - before).toBe(1);
    });
  });
});

// @implements REQ-111b pool
describe("provider pool action (REQ-111b)", () => {
  test("reports circuit state and resets it", async () => {
    const a = await stub("rate_limited");
    const { cfg } = await setup([provider("stub_a", a.url)]);

    await withServer({ env: cfg.env }, async (call) => {
      const searchResult = await search(call, { query: "pool state" });
      expect(searchResult.status).toBe("error");
      const inspect = async (args: Record<string, unknown>): Promise<ToolPayload> => {
        const msg = await call("tools/call", { name: "infobroker_inspect_providers", arguments: args });
        const text = (msg.result as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? "";
        return parse(text);
      };

      const pool = await inspect({ action: "pool" });
      expect(pool.status).toBe("ok");
      const row = (pool.results as Array<{ provider: string; circuit: string; cooldown_remaining_ms: number; key_pool: unknown[] }>).find(
        (entry) => entry.provider === "stub_a",
      )!;
      expect(row.circuit).toBe("open");
      expect(row.cooldown_remaining_ms).toBeGreaterThan(0);
      expect(Array.isArray(row.key_pool)).toBe(true);

      const reset = await inspect({ action: "reset", provider: "stub_a" });
      expect(reset.status).toBe("ok");
      const after = await inspect({ action: "pool", provider: "stub_a" });
      expect((after.results as Array<{ circuit: string }>)[0]?.circuit).toBe("closed");
    });
  });
});

describe("cooldown notice on tool responses (REQ-111a)", () => {
  // The existing search() helper hardcodes infobroker_search_web; the notice
  // contract is about every tool response, so this local helper calls any tool
  // and parses the same [OK] / [ERROR] envelope.
  const toolPayload = async (
    call: (method: string, params: unknown) => Promise<RpcMessage>,
    name: string,
    args: Record<string, unknown>,
  ): Promise<ToolPayload> => {
    const msg = await call("tools/call", { name, arguments: args });
    const text = (msg.result as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? "";
    return parse(text);
  };

  test("a successful response carries the bounded cooldown notice", async () => {
    const a = await stub("rate_limited");
    const b = await stub("ok");
    const { cfg } = await setup([provider("stub_a", a.url), provider("stub_b", b.url)], {
      output: { hedge_enabled: false },
    });
    const window = (
      JSON.parse(readFileSync(join(cfg.root, "config.json"), "utf-8")) as {
        output?: {
          rate_limit_cooldown_ms?: number;
          circuit?: { rate_limit_bench_ms?: number[]; jitter_ratio?: number };
        };
      }
    ).output;
    const cooldownWindow = (window?.circuit?.rate_limit_bench_ms?.[0] ?? window?.rate_limit_cooldown_ms) as number;
    expect(typeof cooldownWindow).toBe("number");
    expect(cooldownWindow).toBeGreaterThan(0);
    // REQ-038a: the bench carries the configured jitter, so the notice may
    // report up to the ladder's first rung plus that ratio.
    const jitterRatio = window?.circuit?.jitter_ratio ?? 0;
    const cooldownCeiling = Math.round(cooldownWindow * (1 + jitterRatio)) + 1;

    await withServer({ env: cfg.env }, async (call) => {
      // Control: before any provider is cooled down, the same tool carries no
      // cooldown notice. This also proves its payload has no notices of its
      // own, which is the precondition injectNotices requires.
      const control = await toolPayload(call, "infobroker_inspect_providers", { action: "list" });
      expect(control.status).toBe("ok");
      expect((control.notices ?? []).filter((n) => n.code === "provider_cooldown")).toHaveLength(0);

      // The search itself must be what cools stub_a down.
      const before = a.requests;
      const first = await search(call, { query: "cooldown notice first" });
      expect(a.requests - before).toBe(1);
      expect(first.status).toBe("ok");
      expect(first.provider).toBe("stub_b");

      const notices = (first.notices ?? []).filter((n) => n.code === "provider_cooldown");
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({ severity: "info", details: { provider: "stub_a" } });
      expect(notices[0]!.message).toContain("stub_a");
      const remaining = notices[0]!.details?.["remaining_ms"];
      expect(typeof remaining).toBe("number");
      expect(remaining as number).toBeGreaterThan(0);
      expect(remaining as number).toBeLessThanOrEqual(cooldownCeiling);
      expect((first.notices ?? []).length).toBeLessThanOrEqual(5);

      // Every successful tool response, not only the search that triggered it.
      const second = await toolPayload(call, "infobroker_inspect_providers", { action: "list" });
      expect(second.status).toBe("ok");
      const repeated = (second.notices ?? []).filter((n) => n.code === "provider_cooldown");
      expect(repeated).toHaveLength(1);
      expect(repeated[0]!.details).toMatchObject({ provider: "stub_a" });
      // No second outbound call: the notice came from the existing cooldown.
      expect(a.requests - before).toBe(1);
    });
  });
});

describe("disabled provider exclusion (REQ-015)", () => {
  test("a disabled provider is never called and the enabled chain-mate serves", async () => {
    const disabled = await stub("ok");
    const healthy = await stub("ok");
    const { cfg } = await setup([
      provider("stub_a", disabled.url, { enabled: false }),
      provider("stub_b", healthy.url),
    ]);

    await withServer({ env: cfg.env }, async (call) => {
      const disabledBefore = disabled.requests;
      const healthyBefore = healthy.requests;
      const payload = await search(call, { query: "disabled probe" });
      expect(payload.status).toBe("ok");
      expect(payload.provider).toBe("stub_b");
      expect(disabled.requests - disabledBefore).toBe(0);
      expect(healthy.requests - healthyBefore).toBe(1);
    });
  });
});

// F-R3-1 / §7.4: an explicit provider keeps precedence over the priority chain.
describe("explicit provider precedence (REQ-020a)", () => {
  test("an explicit provider survives privacy and free_only selection", async () => {
    const a = await stub("ok");
    const b = await stub("ok");
    const { cfg } = await setup(
      [provider("stub_a", a.url), provider("stub_b", b.url)],
      {
        chains: { general_web: ["stub_a", "stub_b"], privacy_critical: ["stub_a"], free: ["stub_a", "stub_b"] },
        output: { hedge_enabled: false },
      },
    );

    await withServer({ env: cfg.env }, async (call) => {
      for (const priority of ["privacy", "free_only", "quality"] as const) {
        const payload = await search(call, { query: "precedence probe", provider: "stub_b", priority });
        expect(payload.status, priority).toBe("ok");
        expect(payload.provider, priority).toBe("stub_b");
      }
    });
  });

  test("an unusable explicit provider does not displace the selected chain", async () => {
    const a = await stub("ok");
    const { cfg } = await setup([provider("stub_a", a.url)], {
      chains: { general_web: ["stub_a"], privacy_critical: ["stub_a"] },
    });
    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: "precedence probe", provider: "stub_a", priority: "privacy" });
      expect(payload.status).toBe("ok");
      expect(payload.provider).toBe("stub_a");
    });
  });
});

// F-R3-15 / REQ-020g: collapse consumes provider headroom before the caller's
// maximum is applied, so duplicate-heavy leading results cannot undershoot.
describe("collapse before the maximum slice (REQ-020g)", () => {
  test("returns the requested maximum after collapsing duplicates", async () => {
    const duplicate = "Quantum error correction breakthrough with logical qubits at scale";
    const contents = [
      duplicate,
      duplicate,
      "Sourdough baking guide for beginners at home",
      "Orbital mechanics for small satellite operators",
      "Medieval history of the Hanseatic League",
      "Photosynthesis in deep ocean algae",
      "Vintage motorcycle restoration checklist",
      "Modern poetry translation practices",
    ];
    const a = await stub({ mode: "ok", results: contents.length, contents });
    const { cfg } = await setup([provider("stub_a", a.url)], { output: { hedge_enabled: false } });

    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: "quantum error correction", max_results: 4 });
      expect(payload.status).toBe("ok");
      expect(payload.results).toHaveLength(4);
      const titles = payload.results.map((row) => String(row.title));
      expect(new Set(titles).size).toBe(4);
    });
  });
});

// F-R3-20 / REQ-128: every chain provider that cannot honor the language is
// reported, including under compact verbosity.
describe("chain-wide language reporting (REQ-128)", () => {
  test("reports the non-capable chain-mates and keeps the field in compact mode", async () => {
    const a = await stub("ok");
    const b = await stub("ok");
    for (const verbose of [true, false]) {
      const { cfg } = await setup(
        [provider("stub_a", a.url), provider("stub_b", b.url)],
        { output: { hedge_enabled: false, verbose } },
      );
      await withServer({ env: cfg.env }, async (call) => {
        const payload = await search(call, { query: "language probe", language: "fr" });
        expect(payload.status).toBe("ok");
        expect(payload.provider).toBe("stub_a");
        expect(payload.meta?.language_unsupported).toEqual(["stub_b"]);
      });
    }
  });
});

// F-R3-28 / REQ-127: analysis is omitted when the result set is empty after
// blocklist filtering.
describe("analysis omission (REQ-127)", () => {
  test("omits analysis when every result is blocklisted", async () => {
    const a = await stub("ok");
    const { cfg } = await setup([provider("stub_a", a.url)], {
      output: { hedge_enabled: false },
      source_quality: { enabled: true, weight: 0.15, blocklist: ["example.com"] },
    });

    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: "blocked probe", analyze: true });
      expect(payload.status).toBe("ok");
      expect(payload.results).toHaveLength(0);
      expect(payload.meta?.blocked_count).toBe(1);
      expect(payload.meta?.analysis).toBeUndefined();
    });
  });
});

// F-R3-24 / REQ-028: deep reading runs under compact verbosity instead of
// silently returning a plain search.
describe("deep reading under compact verbosity (REQ-028)", () => {
  test("fetches and ranks pages while compact shaping trims the payload", async () => {
    const a = await stub({ mode: "ok", servePages: true });
    const { cfg } = await setup([provider("stub_a", a.url)], {
      chains: { general_web: ["stub_a"], content_fetch: ["native_fetch"] },
      output: { hedge_enabled: false, verbose: false },
      fetch: { allow_private_urls: true },
    });

    await withServer({ env: cfg.env }, async (call) => {
      const before = a.requests;
      const payload = await search(call, { query: "deep compact probe", deep: true });
      expect(payload.status).toBe("ok");
      // The search hit the provider and the deep read fetched the page from the
      // same loopback stub; compact shaping keeps `deep`/`pages_read` out of meta.
      expect(a.requests - before).toBeGreaterThan(1);
      expect(payload.meta?.pages_read).toBeUndefined();
    });
  });
});

// F-R3-23 / REQ-004: an oversized response is truncated at the boundary with
// the flag and path preserved in the structured body.
describe("response truncation (REQ-004)", () => {
  test("bounds an oversized search response and keeps structuredContent intact", async () => {
    const a = await stub("ok");
    const { cfg } = await setup([provider("stub_a", a.url)], {
      output: { hedge_enabled: false, response_max_chars: 220 },
    });

    await withServer({ env: cfg.env }, async (call) => {
      const msg = await call("tools/call", { name: "infobroker_search_web", arguments: { query: "truncation probe" } });
      const result = msg.result as {
        content: Array<{ text: string }>;
        structuredContent?: Record<string, unknown>;
      };
      expect(result.content[0].text).toContain("[truncated at 220 chars");
      expect(result.structuredContent?.truncated).toBe(true);
      expect(typeof result.structuredContent?.output_path).toBe("string");
      expect(((result.structuredContent?.results ?? []) as unknown[]).length).toBeGreaterThan(0);
    });
  });
});

// F-R3-3 / F-R3-18: a KB-first hit reports the same request metadata as a
// cache miss and takes the same source-quality ordering. The store is seeded
// from this process before the server spawns, using the hermetic storage path.
describe("KB-first metadata and ordering (REQ-020d, REQ-020h)", () => {
  test("reports task type and ignored parameters on a cache hit", async () => {
    const a = await stub("ok");
    const { cfg } = await setup([provider("stub_a", a.url)], { output: { hedge_enabled: false } });
    const rawConfig = JSON.parse(readFileSync(join(cfg.root, "config.json"), "utf-8")) as { kb: KbConfig };
    initKb(rawConfig.kb);
    kbIngest(
      "Stored knowledge base note about catalogue archives and records",
      "Catalogue archive note",
      "https://archive.example/note",
      "knowledge_base",
      "default",
      "note",
      "stable",
    );
    kbIngest(
      "Sourdough baking guide covering flour water salt and starter",
      "Sourdough baking guide",
      "https://kitchen.example/bread",
      "knowledge_base",
      "default",
      "note",
      "stable",
    );
    flushKbWrites();

    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: "catalogue archive note", fresh: false });
      expect(payload.status).toBe("ok");
      expect(payload.provider).toBe("knowledge_base");
      expect(payload.meta?.kb_recall).toBe("hit");
      expect(payload.meta?.task_type).toBeDefined();
      expect(payload.meta?.ignored_params).toBeDefined();
      expect(payload.meta?.ignored_operators).toBeDefined();
      // REQ-020h: the stored rows are ordered by relevance, not insertion order.
      expect(payload.results[0]?.url).toBe("https://archive.example/note");
    });
  });
});

// F-R5-C-3 / REQ-122: deep reading reports the snapshot hash and freshness
// tier alongside the live URL, and omits them when preservation is off.
describe("deep-reading snapshot reporting (REQ-122)", () => {
  test("carries the snapshot hash and tier for each fetched page", async () => {
    const a = await stub({ mode: "ok", servePages: true });
    const { cfg } = await setup([provider("stub_a", a.url)], {
      chains: { general_web: ["stub_a"], content_fetch: ["native_fetch"] },
      output: { hedge_enabled: false },
      fetch: { allow_private_urls: true },
    });

    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: "deep snapshot probe", deep: true });
      expect(payload.status).toBe("ok");
      const read = (payload.results ?? []).filter((r) => typeof r.snapshot_sha256 === "string");
      expect(read.length).toBeGreaterThan(0);
      expect(read[0]!.snapshot_sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(read[0]!.snapshot_tier).toBe("evergreen");
      expect(read[0]!.snapshot_basis).toBe("document");
    });
  });

  test("omits the snapshot fields when preservation is disabled", async () => {
    const a = await stub({ mode: "ok", servePages: true });
    const { cfg } = await setup([provider("stub_a", a.url)], {
      chains: { general_web: ["stub_a"], content_fetch: ["native_fetch"] },
      output: { hedge_enabled: false },
      fetch: { allow_private_urls: true },
      preservation: { enabled: false },
    });

    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: "deep snapshot probe", deep: true });
      expect(payload.status).toBe("ok");
      expect((payload.results ?? []).every((r) => r.snapshot_sha256 === undefined)).toBe(true);
    });
  });
});

// F-R5-E-3 / REQ-027a: compact verbosity must not drop the per-provider status
// or the zero-result provider list that REQ-027a requires unconditionally.
describe("compact get_citations metadata (REQ-027a)", () => {
  async function citations(
    call: (method: string, params: unknown) => Promise<RpcMessage>,
    args: Record<string, unknown>,
  ): Promise<ToolPayload> {
    const msg = await call("tools/call", { name: "infobroker_get_citations", arguments: args });
    const text = (msg.result as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? "";
    return parse(text);
  }

  test("retains per-provider status under compact verbosity", async () => {
    const a = await stub("ok");
    const { cfg } = await setup([provider("stub_a", a.url)], {
      chains: { academic: ["stub_a"] },
      output: { verbose: false },
    });

    await withServer({ env: cfg.env }, async (call) => {
      const payload = await citations(call, { query: "compact citation probe", max_results: 3 });
      expect(payload.status).toBe("ok");
      expect(payload.results.length).toBeGreaterThan(0);
      const providers = payload.meta?.providers as Array<{ slug: string; status: string }> | undefined;
      expect(Array.isArray(providers)).toBe(true);
      expect(providers?.some((p) => p.slug === "stub_a" && p.status === "ok")).toBe(true);
    });
  });

  test("retains the zero-result provider list and diagnostic under compact verbosity", async () => {
    const a = await stub("empty");
    const { cfg } = await setup([provider("stub_a", a.url)], {
      chains: { academic: ["stub_a"] },
      output: { verbose: false },
    });

    await withServer({ env: cfg.env }, async (call) => {
      const payload = await citations(call, { query: "empty citation probe", max_results: 3 });
      expect(payload.status).toBe("ok");
      expect(payload.results).toEqual([]);
      const providers = payload.meta?.providers as Array<{ slug: string; status: string }> | undefined;
      expect(providers?.some((p) => p.slug === "stub_a")).toBe(true);
      expect(payload.meta?.no_results).toBe(true);
      expect(String(payload.meta?.diagnostic)).toContain("stub_a");
    });
  });
});

// REQ-031: a search-capable provider outside the serving chain rescues the
// request before the empty-vs-error end state. The keyed-provider case is the
// one that matters when every keyless provider is blocked.
describe("keyed rescue (REQ-031)", () => {
  test("a usable provider outside the chain serves after an all-empty chain", async () => {
    const empty = await stub("empty");
    const rescue = await stub("ok");
    const { cfg } = await setup([
      provider("stub_empty", empty.url),
      provider("stub_rescue", rescue.url, { dispatch: false }),
    ]);

    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: "rescue probe", fresh: true, task_type: "general_web" });
      expect(payload.status).toBe("ok");
      expect(payload.provider).toBe("stub_rescue");
      expect(payload.results.length).toBeGreaterThan(0);
      expect(payload.meta?.rescued_providers).toContain("stub_rescue");
    });
  });

  test("a usable provider outside the chain serves after an all-error chain", async () => {
    const failing = await stub("error");
    const rescue = await stub("ok");
    const { cfg } = await setup([
      provider("stub_fail", failing.url),
      provider("stub_rescue", rescue.url, { dispatch: false }),
    ]);

    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: "rescue probe", fresh: true, task_type: "general_web" });
      expect(payload.status).toBe("ok");
      expect(payload.provider).toBe("stub_rescue");
    });
  });
});

// REQ-031: a failing rescue attempt must not turn an all-empty chain into an
// exhaustion error; the zero-result answer is still legitimate.
test("a failed rescue preserves the all-empty success", async () => {
  const empty = await stub("empty");
  const failing = await stub("error");
  const { cfg } = await setup([
    provider("stub_empty", empty.url),
    provider("stub_rescue", failing.url, { dispatch: false }),
  ]);

  await withServer({ env: cfg.env }, async (call) => {
    const payload = await search(call, { query: "empty rescue probe", fresh: true, task_type: "general_web" });
    expect(payload.status).toBe("ok");
    expect(payload.results).toEqual([]);
    expect(payload.meta?.no_results).toBe(true);
  });
});

// @implements REQ-111b one-record
describe("attempt records (REQ-111b)", () => {
  test("an empty answer produces one record, not a success and an empty", async () => {
    const empty = await stub("empty");
    const ok = await stub("ok");
    const { cfg } = await setup([provider("stub_empty", empty.url), provider("stub_ok", ok.url)], {
      output: { hedge_enabled: false },
    });

    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: "attempt record" });
      const attempts = (payload.meta?.["attempts"] ?? []) as Array<{ provider: string; outcome: string }>;
      const emptyAttempts = attempts.filter((a) => a.provider === "stub_empty");
      expect(emptyAttempts).toHaveLength(1);
      expect(emptyAttempts[0]?.outcome).toBe("empty");
      expect(attempts.filter((a) => a.provider === "stub_ok")).toHaveLength(1);
    });
  });
});

describe("explicit provider dispatch and attempt disclosure (REQ-020a, REQ-031b)", () => {
  interface AttemptRow {
    provider: string;
    outcome: string;
    ms?: number;
    reason?: string;
  }
  const attemptsOf = (payload: ToolPayload): AttemptRow[] =>
    (payload.meta?.["attempts"] ?? payload.error?.details?.attempts ?? []) as AttemptRow[];

  // @implements REQ-020a explicit-provider-first
  test("an explicit provider slow in the hedge window is served without hedging", async () => {
    const slow = await stub({ mode: "ok", delayMs: 250 });
    const fast = await stub("ok");
    const { cfg } = await setup(
      [provider("stub_a", slow.url), provider("stub_b", fast.url)],
      { chains: { general_web: ["stub_a", "stub_b"] }, output: { hedge_enabled: true, hedge_min_delay_ms: 20, hedge_max_delay_ms: 30 } },
    );
    await withServer({ env: cfg.env }, async (call) => {
      const bBefore = fast.requests;
      const started = Date.now();
      const payload = await search(call, { query: "explicit slow probe", provider: "stub_a" });
      expect(payload.status).toBe("ok");
      expect(payload.provider).toBe("stub_a");
      expect(fast.requests - bBefore).toBe(0);
      expect(Date.now() - started).toBeGreaterThanOrEqual(200);
      // Clean first-provider explicit success omits attempts.
      expect(payload.meta?.["attempts"]).toBeUndefined();
    });
  });

  // @implements REQ-020a explicit-provider-first
  test("an enabled but unusable explicit provider discloses why it was skipped", async () => {
    const a = await stub("ok");
    const b = await stub("ok");
    const { cfg } = await setup(
      [provider("stub_a", a.url), provider("stub_b", b.url, { authOptional: false })],
      { chains: { general_web: ["stub_a", "stub_b"] }, output: { hedge_enabled: false } },
    );
    await withServer({ env: cfg.env }, async (call) => {
      const bBefore = b.requests;
      const payload = await search(call, { query: "unusable explicit probe", provider: "stub_b" });
      expect(payload.status).toBe("ok");
      expect(payload.provider).toBe("stub_a");
      expect(payload.meta?.["fallback_used"]).toBe(true);
      expect(b.requests - bBefore).toBe(0);
      const trail = attemptsOf(payload);
      expect(trail).toContainEqual({ provider: "stub_b", outcome: "unusable", reason: "unauthenticated" });
      const unusable = trail.find((entry) => entry.provider === "stub_b");
      expect("ms" in unusable!).toBe(false);
    });
  });

  // @implements REQ-020a explicit-provider-first
  test("explicit fallback records error, empty, timeout, content-filtered, quota, and cooldown outcomes", async () => {
    const cases: Array<{
      name: string;
      mode: Parameters<typeof stub>[0];
      expected: string;
      setupExtra?: (cfg: HermeticConfig) => void;
      content?: { a?: string[]; b?: string[] };
      timeout?: boolean;
    }> = [
      { name: "error", mode: "error", expected: "provider_unavailable" },
      { name: "empty", mode: "empty", expected: "empty" },
      { name: "timeout", mode: { mode: "ok", delayMs: 250 }, expected: "timeout", timeout: true },
      {
        name: "content_filtered",
        mode: { mode: "ok", urls: ["https://example.com/blog/post"] },
        expected: "content_filtered",
        content: { b: ["https://example.com/docs/guide"] },
      },
      {
        name: "quota",
        mode: "ok",
        expected: "quota_exhausted",
        setupExtra: (cfg) => seedQuota(cfg.root, "stub_a", 1),
      },
    ];
    for (const scenario of cases) {
      const a = await stub(scenario.mode);
      const b = await stub({ mode: "ok", ...(scenario.content?.b ? { urls: scenario.content.b } : {}) });
      const aProvider = provider("stub_a", a.url, scenario.name === "quota" ? { rateLimit: { per_day: 1 } } : {});
      const { cfg } = await setup([aProvider, provider("stub_b", b.url)], {
        chains: { general_web: ["stub_a", "stub_b"] },
        output: { hedge_enabled: false },
      });
      scenario.setupExtra?.(cfg);
      if (scenario.timeout) {
        const configPath = cfg.env["INFOBROKER_CONFIG"]!;
        const raw = JSON.parse(readFileSync(configPath, "utf-8")) as {
          providers: Record<string, { timeout?: number }>;
        };
        raw.providers["stub_a"].timeout = 50;
        writeFileSync(configPath, JSON.stringify(raw));
      }
      await withServer({ env: cfg.env }, async (call) => {
        const payload = await search(call, {
          query: `explicit ${scenario.name} probe`,
          provider: "stub_a",
          ...(scenario.name === "content_filtered" ? { content_type: "docs" } : {}),
        });
        expect(payload.status, scenario.name).toBe("ok");
        expect(payload.provider, scenario.name).toBe("stub_b");
        const trail = attemptsOf(payload);
        expect(trail.find((entry) => entry.provider === "stub_a")?.outcome, scenario.name).toBe(scenario.expected);
        expect(trail.find((entry) => entry.provider === "stub_b")?.outcome, scenario.name).toBe("ok");
      });
    }
  });

  // @implements REQ-020a explicit-provider-first
  test("an explicit provider in cooldown falls back and records cooldown without a call", async () => {
    const limited = await stub("rate_limited");
    const ok = await stub("ok");
    const { cfg } = await setup([provider("stub_a", limited.url), provider("stub_b", ok.url)], {
      chains: { general_web: ["stub_a", "stub_b"] },
      output: { hedge_enabled: false },
    });
    await withServer({ env: cfg.env }, async (call) => {
      const first = await search(call, { query: "prime cooldown" });
      expect(first.status).toBe("ok");
      expect(first.provider).toBe("stub_b");
      const before = limited.requests;
      const second = await search(call, { query: "explicit cooldown", provider: "stub_a" });
      expect(second.status).toBe("ok");
      expect(second.provider).toBe("stub_b");
      expect(limited.requests).toBe(before);
      expect(attemptsOf(second)).toContainEqual({ provider: "stub_a", outcome: "cooldown" });
    });
  });

  // @implements REQ-020a explicit-provider-first
  test("parallel explicit requests are all served by the explicit provider", async () => {
    const a = await stub({ mode: "ok", delayMs: 20 });
    const b = await stub("ok");
    const { cfg } = await setup([provider("stub_a", a.url), provider("stub_b", b.url)], {
      chains: { general_web: ["stub_a", "stub_b"] },
      output: { hedge_enabled: true, hedge_min_delay_ms: 1, hedge_max_delay_ms: 2 },
    });
    await withServer({ env: cfg.env }, async (call) => {
      const bBefore = b.requests;
      const payloads = await Promise.all(
        [1, 2, 3].map((i) => search(call, { query: `parallel explicit ${i}`, provider: "stub_a" }))
      );
      expect(payloads.every((payload) => payload.status === "ok" && payload.provider === "stub_a")).toBe(true);
      expect(b.requests - bBefore).toBe(0);
    });
  });

  // @implements REQ-020a explicit-provider-first
  test("explicit head survives a fallback depth of one and a configured reserve tier", async () => {
    const a = await stub("ok");
    const b = await stub("ok");
    const r = await stub("ok");
    const { cfg } = await setup(
      [provider("stub_a", a.url), provider("stub_b", b.url), provider("stub_res", r.url, { dispatch: false })],
      { chains: { general_web: ["stub_a", "stub_b"] }, output: { fallback_depth: 1, hedge_enabled: false } },
    );
    const configPath = cfg.env["INFOBROKER_CONFIG"]!;
    const raw = JSON.parse(readFileSync(configPath, "utf-8")) as { reserve?: string[] };
    raw.reserve = ["stub_res"];
    writeFileSync(configPath, JSON.stringify(raw));
    await withServer({ env: cfg.env }, async (call) => {
      const aBefore = a.requests;
      const payload = await search(call, { query: "explicit depth probe", provider: "stub_b" });
      expect(payload.status).toBe("ok");
      expect(payload.provider).toBe("stub_b");
      expect(a.requests).toBe(aBefore);
    });
  });

  // @implements REQ-020a explicit-provider-first
  test("panic selection never moves an explicit open head", async () => {
    const a = await stub("rate_limited");
    const b = await stub("rate_limited");
    const { cfg } = await setup([provider("stub_a", a.url), provider("stub_b", b.url)], {
      chains: { general_web: ["stub_a", "stub_b"] },
      output: { hedge_enabled: false },
    });
    await withServer({ env: cfg.env }, async (call) => {
      const first = await search(call, { query: "open all circuits" });
      expect(first.status).toBe("error");
      const bBefore = b.requests;
      const aBefore = a.requests;
      const second = await search(call, { query: "explicit panic head", provider: "stub_b" });
      expect(second.status).toBe("error");
      expect(b.requests).toBe(bBefore);
      expect(a.requests).toBe(aBefore + 1);
      const trail = attemptsOf(second);
      expect(trail[0]).toMatchObject({ provider: "stub_b", outcome: "cooldown" });
      expect(trail.map((entry) => entry.provider)).toEqual(["stub_b", "stub_a"]);
    });
  });

  // @implements REQ-031b cancellation-disclosed
  test("hedge loser is disclosed as cancelled with hedge_lost without failing the response", async () => {
    const slow = await stub({ mode: "ok", delayMs: 800 });
    const fast = await stub("ok");
    const { cfg } = await setup([provider("stub_a", slow.url), provider("stub_b", fast.url)], {
      chains: { general_web: ["stub_a", "stub_b"] },
      output: { hedge_enabled: true, hedge_min_delay_ms: 30, hedge_max_delay_ms: 40 },
    });
    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: "hedge disclosure probe" });
      expect(payload.status).toBe("ok");
      expect(payload.provider).toBe("stub_b");
      expect(await waitForAborts(slow, 1)).toBe(1);
      const trail = attemptsOf(payload);
      expect(trail).toContainEqual(expect.objectContaining({ provider: "stub_b", outcome: "ok" }));
      const cancelled = trail.find((entry) => entry.provider === "stub_a");
      expect(cancelled).toMatchObject({ outcome: "cancelled", reason: "hedge_lost" });
      expect(typeof cancelled?.ms).toBe("number");
    });
  });

  // @implements REQ-031b cancellation-disclosed
  test("a cancelled attempt before dispatch omits ms and records no failure", async () => {
    const slow = await stub({ mode: "ok", delayMs: 80 });
    const throttled = await stub("ok");
    const { cfg } = await setup(
      [
        provider("stub_a", slow.url),
        provider("stub_b", throttled.url, { rateLimit: { per_second: 1 } }),
      ],
      {
        chains: { general_web: ["stub_a", "stub_b"] },
        output: { hedge_enabled: true, hedge_min_delay_ms: 10, hedge_max_delay_ms: 20 },
      },
    );
    await withServer({ env: cfg.env }, async (call) => {
      const prime = await search(call, { query: "prime throttle", provider: "stub_b" });
      expect(prime.status).toBe("ok");
      const before = throttled.requests;
      const payload = await search(call, { query: "cancelled before dispatch" });
      expect(payload.status).toBe("ok");
      expect(payload.provider).toBe("stub_a");
      expect(throttled.requests).toBe(before);
      const cancelled = attemptsOf(payload).find((entry) => entry.provider === "stub_b");
      expect(cancelled).toMatchObject({ outcome: "cancelled", reason: "hedge_lost" });
      expect("ms" in cancelled!).toBe(false);
    });
  });

  // @implements REQ-031b cancellation-disclosed
  test("quality deadline cancels unsettled providers and includes attempts in the error", async () => {
    const a = await stub({ mode: "ok", delayMs: 300 });
    const b = await stub({ mode: "ok", delayMs: 300 });
    const { cfg } = await setup([provider("stub_a", a.url), provider("stub_b", b.url)], {
      chains: { general_web: ["stub_a", "stub_b"] },
      quality: { enabled: true, max_latency_ms: 40, fuse_providers: 2 },
    });
    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: "quality deadline probe", priority: "quality" });
      expect(payload.status).toBe("error");
      expect(payload.error?.code).toBe("quality_latency_exceeded");
      const trail = attemptsOf(payload);
      expect(trail).toHaveLength(2);
      expect(trail.every((entry) => entry.outcome === "cancelled" && entry.reason === "quality_deadline")).toBe(true);
    });
  });
});
