// @implements REQ-020f REQ-020f variant-no-page REQ-020m
import { afterAll, describe, it, expect } from "vitest";
import { deriveResearchVariants, parseEnvelope, compileResearchGroups, resolveResearchConcurrency } from "./research.js";
import { startStubProvider, writeHermeticConfig, type HermeticConfig, type HermeticProvider, type StubProvider } from "./lib/stub-provider.js";
import { withServer, type RpcMessage } from "./lib/mcp-stdio.js";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const flush = () => new Promise<void>((r) => setImmediate(r));

const okEnvelope = (variant: string) =>
  `[OK] ${JSON.stringify({
    status: "ok",
    provider: "stub",
    results: [{ title: variant, url: `https://example.com/${variant}`, snippet: variant }],
  })}`;

describe("resolveResearchConcurrency (REQ-020f)", () => {
  it("prefers the tier, falls back to config, then 4, and floors at 1", () => {
    expect(resolveResearchConcurrency(undefined, 7)).toBe(7);
    expect(resolveResearchConcurrency(3, 7)).toBe(3);
    expect(resolveResearchConcurrency(undefined, undefined)).toBe(4);
    expect(resolveResearchConcurrency(0, 7)).toBe(1);
  });
});

describe("deriveResearchVariants (REQ-020f)", () => {
  it("includes the original query and caps the variant count", () => {
    const variants = deriveResearchVariants("machine learning survey", 3);
    expect(variants[0]).toBe("machine learning survey");
    expect(variants.length).toBeLessThanOrEqual(3);
  });

  it("derives more than one variant from an ordinary multi-token query", () => {
    const variants = deriveResearchVariants("quantum computing", 3);
    expect(variants.length).toBeGreaterThan(1);
    expect(variants[0]).toBe("quantum computing");
  });

  it("uses provider suggestions when they are supplied", () => {
    const variants = deriveResearchVariants("quantum computing", 3, [
      "quantum computing applications",
      "quantum error correction",
    ]);
    expect(variants).toContain("quantum computing applications");
  });

  it("keeps a single variant for a single-token query or max_variants of one", () => {
    expect(deriveResearchVariants("quantum", 3)).toHaveLength(1);
    expect(deriveResearchVariants("quantum computing", 1)).toHaveLength(1);
  });
});

describe("parseEnvelope (REQ-020f)", () => {
  it("parses an [OK] and an [ERROR] envelope", () => {
    expect(parseEnvelope('[OK] {"status":"ok","provider":"x","results":[]}')).toMatchObject({ status: "ok", provider: "x" });
    expect(parseEnvelope('[ERROR] {"status":"error","provider":"y"}')).toMatchObject({ status: "error", provider: "y" });
  });

  it("falls back to an error envelope on unparseable text", () => {
    expect(parseEnvelope("not json")).toEqual({ status: "error", provider: "", results: [] });
  });
});

describe("compileResearchGroups (REQ-020f)", () => {
  it("groups a served variant with its results and pages_read", async () => {
    const { groups } = await compileResearchGroups(["v1"], async () =>
      '[OK] {"status":"ok","provider":"duckduckgo","results":[{"title":"t","url":"u","snippet":"s"}],"meta":{"pages_read":2}}'
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ variant: "v1", status: "ok", provider: "duckduckgo", pages_read: 2 });
    expect(groups[0].results).toHaveLength(1);
  });

  it("reports a variant with no fetchable page as its search results, not a failure", async () => {
    const { groups } = await compileResearchGroups(["v1"], async () =>
      '[OK] {"status":"ok","provider":"wiby","results":[{"title":"t","url":"u","snippet":"s"}]}'
    );
    expect(groups[0].status).toBe("ok");
    expect(groups[0].results).toHaveLength(1);
    expect(groups[0].pages_read).toBeUndefined();
  });

  it("keeps a failed variant in the output rather than throwing", async () => {
    const { groups } = await compileResearchGroups(["v1", "v2"], async (variant) =>
      variant === "v1" ? '[ERROR] {"status":"error","provider":"x"}' : "garbage"
    );
    expect(groups.map((g) => g.status)).toEqual(["error", "error"]);
    expect(groups.every((g) => g.results.length === 0)).toBe(true);
  });

  it("preserves input variant order under out-of-order completion", async () => {
    const variants = ["v0", "v1", "v2", "v3"];
    const gates = new Map(variants.map((variant) => [variant, deferred<void>()]));
    const pending = compileResearchGroups(
      variants,
      async (variant) => {
        await gates.get(variant)!.promise;
        return okEnvelope(variant);
      },
      { concurrency: 4 }
    );
    gates.get("v3")!.resolve();
    await flush();
    gates.get("v1")!.resolve();
    await flush();
    gates.get("v0")!.resolve();
    await flush();
    gates.get("v2")!.resolve();
    const { groups } = await pending;
    expect(groups.map((g) => g.variant)).toEqual(variants);
    expect(groups).toHaveLength(4);
    expect(groups.every((g) => g.status === "ok")).toBe(true);
  });

  // @implements REQ-020f variant-search-failed
  it("reports a variant search failed outcome without failing the compile", async () => {
    const { groups } = await compileResearchGroups(
      ["v0", "v1", "v2"],
      async (variant) => {
        if (variant === "v1") throw new Error("boom");
        return okEnvelope(variant);
      },
      { concurrency: 2 }
    );
    expect(groups.map((g) => g.status)).toEqual(["ok", "error", "ok"]);
    expect(groups).toHaveLength(3);
    expect(groups[1].variant).toBe("v1");
    expect(groups[1].results).toEqual([]);
  });

  it("runs every variant under a cap of 2", async () => {
    const variants = ["v0", "v1", "v2", "v3", "v4", "v5"];
    const gate = deferred<void>();
    let started = 0;
    let inFlight = 0;
    let maxObserved = 0;
    const pending = compileResearchGroups(
      variants,
      async (variant) => {
        started += 1;
        inFlight += 1;
        maxObserved = Math.max(maxObserved, inFlight);
        try {
          await gate.promise;
          return okEnvelope(variant);
        } finally {
          inFlight -= 1;
        }
      },
      { concurrency: 2 }
    );
    await flush();
    const startedBeforeRelease = started;
    gate.resolve();
    const result = await pending;
    expect(startedBeforeRelease).toBe(2);
    expect(started).toBe(6);
    expect(result.groups).toHaveLength(6);
    expect(result.groups.map((g) => g.variant)).toEqual(variants);
    expect(result.groups.every((g) => g.status === "ok")).toBe(true);
    expect(maxObserved).toBe(2);
    expect(result.max_in_flight).toBe(2);
    expect(result.max_in_flight).toBeGreaterThan(1);
  });

  it("overlaps two variant searches", async () => {
    const gates = [deferred<void>(), deferred<void>()];
    let started = 0;
    const pending = compileResearchGroups(
      ["v0", "v1"],
      async (variant) => {
        const index = variant === "v0" ? 0 : 1;
        started += 1;
        await gates[index]!.promise;
        return okEnvelope(variant);
      },
      { concurrency: 2 }
    );
    await flush();
    expect(started).toBe(2);
    gates[0]!.resolve();
    gates[1]!.resolve();
    const result = await pending;
    expect(result.max_in_flight).toBe(2);
  });

  it("serializes at a cap of 1", async () => {
    const variants = ["v0", "v1", "v2"];
    const gates = new Map(variants.map((variant) => [variant, deferred<void>()]));
    let started = 0;
    const pending = compileResearchGroups(
      variants,
      async (variant) => {
        started += 1;
        await gates.get(variant)!.promise;
        return okEnvelope(variant);
      },
      { concurrency: 1 }
    );
    await flush();
    expect(started).toBe(1);
    gates.get("v0")!.resolve();
    await flush();
    gates.get("v1")!.resolve();
    await flush();
    gates.get("v2")!.resolve();
    const result = await pending;
    expect(result.groups).toHaveLength(3);
    expect(result.max_in_flight).toBe(1);
  });

  it("returns a non-negative integer wall_ms", async () => {
    const result = await compileResearchGroups(["v0"], async () => okEnvelope("v0"), { concurrency: 1 });
    expect(Number.isInteger(result.wall_ms)).toBe(true);
    expect(result.wall_ms).toBeGreaterThanOrEqual(0);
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

function configWith(providers: HermeticProvider[]): HermeticConfig {
  return writeHermeticConfig(providers[0]?.url ?? "http://127.0.0.1:1", {
    providers,
    chains: { general_web: providers.map((entry) => entry.slug), content_fetch: ["native_fetch"] },
    output: { hedge_enabled: false },
    fetch: { allow_private_urls: true },
  });
}

async function search(call: (method: string, params: unknown) => Promise<RpcMessage>, args: Record<string, unknown>): Promise<SearchPayload> {
  const msg = await call("tools/call", { name: "infobroker_search_web", arguments: args });
  const text = (msg.result as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? "";
  const prefix = text.startsWith("[OK] ") ? "[OK] " : text.startsWith("[ERROR] ") ? "[ERROR] " : "";
  expect(prefix).not.toBe("");
  return JSON.parse(text.slice(prefix.length)) as SearchPayload;
}

describe("search_web research plan (REQ-020m)", () => {
  it("delegates the comparison to one variant per option", () => {
    expect(deriveResearchVariants("postgres vs mysql for analytics", 3)).toEqual([
      "postgres vs mysql for analytics",
      "postgres analytics",
      "mysql analytics",
    ]);
  });

  it("returns meta.plan with per-variant origins and replaces it on caller sub_questions", async () => {
    const a = await stub({ mode: "ok", servePages: true, results: 1 });
    const cfg = configWith([provider("research_stub", a.url)]);
    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, {
        query: "postgres vs mysql for analytics",
        research: true,
        effort: "standard",
        task_type: "general_web",
      });
      const plan = payload.meta?.plan as {
        shape: string;
        variants: Array<{ query: string; origin: string }>;
      };
      expect(plan.shape).toBe("comparison");
      expect(plan.variants.map((variant) => variant.origin)).toEqual(["original", "comparison", "comparison"]);
      expect(((payload.meta?.groups ?? []) as unknown[]).length).toBe(3);

      const overridden = await search(call, {
        query: "postgres vs mysql for analytics",
        research: true,
        effort: "standard",
        task_type: "general_web",
        sub_questions: ["postgres analytics", "mysql analytics"],
      });
      const callerPlan = overridden.meta?.plan as { variants: Array<{ query: string; origin: string }> };
      expect(callerPlan.variants).toEqual([
        { query: "postgres analytics", origin: "caller" },
        { query: "mysql analytics", origin: "caller" },
      ]);
      expect(((overridden.meta?.groups ?? []) as unknown[]).length).toBe(2);
    });
  });
});

// @implements REQ-031 all-empty-explained
describe("research variant attempt trails", () => {
  it("copies meta.attempts and error.details.attempts onto the group", async () => {
    const { groups } = await compileResearchGroups(["v1", "v2"], async (variant) =>
      variant === "v1"
        ? '[OK] {"status":"ok","provider":"stub","results":[],"meta":{"attempts":[{"provider":"stub","outcome":"empty"}]}}'
        : '[ERROR] {"status":"error","provider":"none","error":{"code":"all_providers_exhausted","message":"x","details":{"attempts":[{"provider":"stub","outcome":"cancelled","reason":"quality_deadline"}]}}}'
    );
    expect(groups[0]?.attempts).toEqual([{ provider: "stub", outcome: "empty" }]);
    expect(groups[1]?.attempts).toEqual([{ provider: "stub", outcome: "cancelled", reason: "quality_deadline" }]);
  });
});
