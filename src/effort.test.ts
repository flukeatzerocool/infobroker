// @implements REQ-020l tier-quick
// @implements REQ-020l tier-standard
// @implements REQ-020l tier-deep
// Effort-tier budgets: the shipped matrix, validation of its values, and the
// monotonic ordering across quick, standard, and deep.
import { afterAll, describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { validateConfig } from "./config.js";
import {
  EFFORT_TIERS,
  SHIPPED_EFFORT,
  isEffortTier,
  resolveDeepBudget,
  resolveEffort,
  resolveProviderFanout,
  selectSearchShape,
  type ResolvedEffort,
} from "./effort.js";
import { resolveResearchBudget } from "./research.js";
import { startStubProvider, writeHermeticConfig, type HermeticConfig, type HermeticProvider, type StubProvider } from "./lib/stub-provider.js";
import { withServer, type RpcMessage } from "./lib/mcp-stdio.js";
import type { Config } from "./types.js";

const REPO_ROOT = join(import.meta.dirname, "..");

function shippedConfig(): Config {
  return JSON.parse(readFileSync(join(REPO_ROOT, "config.json"), "utf-8")) as Config;
}

function clone(config: Config): Config {
  return structuredClone(config);
}

describe("search effort config (REQ-020l)", () => {
  test("the shipped block carries the tier matrix", () => {
    expect(shippedConfig().search?.effort).toEqual({
      quick: { providers: 1, variants: 1, pages: 1, concurrency: 1 },
      standard: { providers: 3, variants: 3, pages: 3, concurrency: 4 },
      deep: { providers: 5, variants: 5, pages: 5, concurrency: 6 },
    });
  });

  test("a non-positive tier value is rejected", () => {
    const config = clone(shippedConfig());
    config.search!.effort!.quick!.providers = 0;
    expect(() => validateConfig(config)).toThrow(/search\.effort\.quick\.providers/);
  });

  test("a tier above the next tier's bound is rejected", () => {
    const config = clone(shippedConfig());
    config.search!.effort!.quick!.pages = 9;
    expect(() => validateConfig(config)).toThrow(/search\.effort\.quick\.pages/);
  });
});

const FIELDS = ["providers", "variants", "pages", "concurrency"] as const;

describe("search effort tiers (REQ-020l)", () => {
  test("the tier matrix is quick < standard < deep", () => {
    expect(EFFORT_TIERS).toEqual(["quick", "standard", "deep"]);
    expect(SHIPPED_EFFORT.quick).toEqual({ providers: 1, variants: 1, pages: 1, concurrency: 1 });
    expect(SHIPPED_EFFORT.standard).toEqual({ providers: 3, variants: 3, pages: 3, concurrency: 4 });
    expect(SHIPPED_EFFORT.deep).toEqual({ providers: 5, variants: 5, pages: 5, concurrency: 6 });
  });

  test("the shipped config block agrees with SHIPPED_EFFORT", () => {
    expect(shippedConfig().search?.effort).toEqual(SHIPPED_EFFORT);
  });

  test("every tier budget is a positive integer and monotonic", () => {
    const resolved = EFFORT_TIERS.map((tier) => resolveEffort(tier, shippedConfig()));
    for (const budget of resolved) {
      for (const field of FIELDS) {
        expect(Number.isInteger(budget[field]), `${budget.tier}.${field}`).toBe(true);
        expect(budget[field], `${budget.tier}.${field}`).toBeGreaterThanOrEqual(1);
      }
    }
    for (let i = 1; i < resolved.length; i++) {
      for (const field of FIELDS) {
        expect(resolved[i][field], `${resolved[i].tier}.${field}`).toBeGreaterThanOrEqual(resolved[i - 1][field]);
      }
    }
  });

  test("isEffortTier accepts the three tiers only", () => {
    for (const tier of EFFORT_TIERS) expect(isEffortTier(tier)).toBe(true);
    expect(isEffortTier("turbo")).toBe(false);
    expect(isEffortTier(undefined)).toBe(false);
  });

  test("an explicit effort wins over the deep alias", () => {
    const shape = selectSearchShape({ effort: "quick", deep: true });
    expect(shape.tier).toBe("quick");
    expect(shape.deep).toBe(true);
  });

  test("standard is the default tier when no effort is supplied", () => {
    expect(selectSearchShape({}).tier).toBe("standard");
    expect(selectSearchShape({ research: true }).tier).toBe("standard");
  });

  test("ceiling resolution clamps the tier to the configured bound", () => {
    const standard: ResolvedEffort = resolveEffort("standard", shippedConfig());
    expect(resolveProviderFanout(standard, 5)).toBe(3);
    expect(resolveProviderFanout(standard, 1)).toBe(1);
    expect(resolveProviderFanout(standard, undefined)).toBe(3);
    expect(resolveDeepBudget(standard, { max_pages: 5, concurrency: 6 })).toEqual({ pages: 3, concurrency: 4 });
    expect(resolveDeepBudget(standard, {})).toEqual({ pages: 3, concurrency: 4 });
    expect(resolveDeepBudget(standard, { max_pages: 1, concurrency: 2 })).toEqual({ pages: 1, concurrency: 2 });
  });
});

interface SearchPayload {
  status: string;
  provider: string;
  results: Array<Record<string, unknown>>;
  meta?: Record<string, unknown>;
}

const cleanups: Array<() => Promise<void> | void> = [];

afterAll(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

async function stub(options: Parameters<typeof startStubProvider>[0]): Promise<StubProvider> {
  const server = await startStubProvider(options);
  cleanups.push(() => server.close());
  return server;
}

function provider(slug: string, url: string): HermeticProvider {
  return { slug, authEnv: `INFOBROKER_${slug.toUpperCase()}_API_KEY`, authOptional: true, url };
}

function configWith(providers: HermeticProvider[], options: Parameters<typeof writeHermeticConfig>[1] = {}): HermeticConfig {
  return writeHermeticConfig(providers[0]?.url ?? "http://127.0.0.1:1", { providers, ...options });
}

async function search(call: (method: string, params: unknown) => Promise<RpcMessage>, args: Record<string, unknown>): Promise<SearchPayload> {
  const msg = await call("tools/call", { name: "infobroker_search_web", arguments: args });
  const text = (msg.result as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? "";
  const prefix = text.startsWith("[OK] ") ? "[OK] " : text.startsWith("[ERROR] ") ? "[ERROR] " : "";
  expect(prefix).not.toBe("");
  return JSON.parse(text.slice(prefix.length)) as SearchPayload;
}

const STANDARD_META = {
  tier: "standard",
  budget: { providers: 3, variants: 3, pages: 3, concurrency: 4 },
};

function baselineFixture(): SearchPayload {
  return JSON.parse(
    readFileSync(join(REPO_ROOT, "test-fixtures", "effort", "standard-baseline.json"), "utf-8")
  ) as SearchPayload;
}

function expectBaselineSubset(actual: unknown, baseline: unknown, path = "payload"): void {
  if (Array.isArray(baseline)) {
    expect(Array.isArray(actual), `${path} should be an array`).toBe(true);
    const actualArray = actual as unknown[];
    expect(actualArray.length, `${path} length`).toBe(baseline.length);
    for (let index = 0; index < baseline.length; index++) {
      expectBaselineSubset(actualArray[index], baseline[index], `${path}[${index}]`);
    }
    return;
  }
  if (baseline !== null && typeof baseline === "object") {
    expect(actual !== null && typeof actual === "object" && !Array.isArray(actual), `${path} should be an object`).toBe(
      true
    );
    const actualObject = actual as Record<string, unknown>;
    const baselineObject = baseline as Record<string, unknown>;
    for (const key of Object.keys(baselineObject)) {
      expect(Object.hasOwn(actualObject, key), `${path}.${key} is required by the baseline`).toBe(true);
      expectBaselineSubset(actualObject[key], baselineObject[key], `${path}.${key}`);
    }
    return;
  }
  expect(actual, path).toBe(baseline);
}

describe("search_web effort response (REQ-020l)", () => {
  test("the default path is the captured baseline apart from meta.effort", async () => {
    const a = await stub({
      mode: "ok",
      urls: ["https://example.com/effort-a", "https://example.com/effort-b"],
      contents: ["alpha body", "beta body"],
    });
    const cfg = configWith([provider("effort_stub", a.url)], { output: { hedge_enabled: false } });
    const baseline = baselineFixture();
    await withServer({ env: cfg.env }, async (call) => {
      const responses = [
        await search(call, { query: "effort snapshot probe", task_type: "general_web" }),
        await search(call, { query: "effort snapshot probe", task_type: "general_web", effort: "standard" }),
      ];
      for (const payload of responses) {
        expect(payload.meta?.effort).toEqual(STANDARD_META);
        const meta = payload.meta ?? {};
        delete meta.query_time_ms;
        delete meta.quota_remaining;
        delete meta.effort;
        payload.meta = meta;
        expectBaselineSubset(payload, baseline);
        // Additive metadata is tolerated without hand-editing the fixture.
        payload.meta = { ...meta, future_field: "synthetic" };
        expectBaselineSubset(payload, baseline);
      }
    });
  });

  test("the baseline matcher rejects a changed meta.task_type or missing key and allows additive metadata", () => {
    const baseline = baselineFixture();
    const changed = structuredClone(baseline);
    changed.meta = { ...(changed.meta ?? {}), task_type: "academic" };
    expect(() => expectBaselineSubset(changed, baseline)).toThrow();

    const missing = structuredClone(baseline);
    delete missing.meta?.task_type;
    expect(() => expectBaselineSubset(missing, baseline)).toThrow();

    const additive = structuredClone(baseline);
    additive.meta = { ...(additive.meta ?? {}), future_field: "synthetic" };
    expect(() => expectBaselineSubset(additive, baseline)).not.toThrow();
  });

  test("the research ceiling keeps the per-variant page cap", () => {
    const standard = resolveEffort("standard", shippedConfig());
    expect(resolveResearchBudget(standard, { max_variants: 5, max_pages_per_variant: 2 })).toEqual({
      variants: 3,
      pagesPerVariant: 2,
    });
  });

  test("a batch echoes the resolved tier at the top level", async () => {
    const a = await stub("ok");
    const cfg = configWith([provider("effort_stub", a.url)], { output: { hedge_enabled: false } });
    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: ["effort batch one", "effort batch two"] });
      expect(payload.status).toBe("ok");
      expect(payload.meta?.effort).toEqual(STANDARD_META);
    });
  });

  test("an explicit effort wins over the deep alias", async () => {
    const a = await stub({
      mode: "ok",
      servePages: true,
      urls: ["https://example.com/effort-a", "https://example.com/effort-b"],
      contents: ["alpha body", "beta body"],
    });
    const cfg = configWith([provider("effort_stub", a.url)], {
      chains: { general_web: ["effort_stub"], content_fetch: ["native_fetch"] },
      output: { hedge_enabled: false },
      fetch: { allow_private_urls: true },
    });
    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, { query: "effort alias probe", deep: true, effort: "quick" });
      expect(payload.status).toBe("ok");
      expect(payload.meta?.effort).toEqual({
        tier: "quick",
        budget: { providers: 1, variants: 1, pages: 1, concurrency: 1 },
      });
      expect(Number(payload.meta?.pages_read)).toBeLessThanOrEqual(1);
    });
  });

  test("priority stays orthogonal to effort", async () => {
    const a = await stub("ok");
    const b = await stub("ok");
    const cfg = writeHermeticConfig(a.url, {
      providers: [provider("stub_a", a.url), provider("stub_b", b.url)],
      output: { hedge_enabled: false },
      quality: { enabled: true, fuse_providers: 2 },
    });
    await withServer({ env: cfg.env }, async (call) => {
      const quality = await search(call, { query: "effort orthogonality probe", effort: "quick", priority: "quality" });
      expect(quality.meta?.quality).toBeDefined();
      expect((quality.meta?.effort as { tier: string } | undefined)?.tier).toBe("quick");
      const speed = await search(call, { query: "effort orthogonality probe", effort: "quick", priority: "speed" });
      expect(speed.meta?.quality).toBeUndefined();
      expect((speed.meta?.effort as { tier: string } | undefined)?.tier).toBe("quick");
    });
  });
});
