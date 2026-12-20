// @implements REQ-065 collection-scope
// @implements REQ-060a report-default
// @implements REQ-083 report-recall
// @implements REQ-020 collection-meta
import { afterAll, describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startStubProvider, writeHermeticConfig, type HermeticProvider, type HermeticConfig } from "./lib/stub-provider.js";
import { withServer, type RpcMessage } from "./lib/mcp-stdio.js";
import { flushKbWrites, initKb, kbIngest } from "./kb.js";
import { mergeItems } from "./batch.js";
import type { KbConfig } from "./types.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterAll(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

interface ToolPayload {
  status?: string;
  provider?: string;
  results?: Array<Record<string, unknown>>;
  meta?: Record<string, unknown>;
  [key: string]: unknown;
}

function parseOk(msg: RpcMessage): ToolPayload {
  const result = msg.result as { content?: Array<{ text?: string }> } | undefined;
  const text = result?.content?.[0]?.text ?? "";
  expect(text.startsWith("[OK] "), `expected [OK] envelope, got: ${text.slice(0, 140)}`).toBe(true);
  return JSON.parse(text.slice(5)) as ToolPayload;
}

async function callOk(
  call: (method: string, params: unknown) => Promise<RpcMessage>,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolPayload> {
  const msg = await call("tools/call", { name, arguments: args });
  expect(msg.error).toBeUndefined();
  return parseOk(msg);
}

function stubProvider(slug: string, url: string): HermeticProvider {
  return {
    slug,
    authEnv: `INFOBROKER_${slug.toUpperCase()}_API_KEY`,
    authOptional: true,
    url,
  };
}

async function seedScopeFixture(): Promise<HermeticConfig> {
  const stub = await startStubProvider("empty");
  cleanups.push(() => stub.close());
  const cfg = writeHermeticConfig(stub.url, {
    providers: [stubProvider("stub_a", stub.url)],
    output: { hedge_enabled: false },
    kb: { default_collection: "default", search_min_relevance: 0 },
  });
  const written = JSON.parse(readFileSync(join(cfg.root, "config.json"), "utf-8")) as { kb: KbConfig };
  initKb(written.kb);
  kbIngest(
    "quantum default entry alpha",
    "Default Doc",
    "https://example.com/default-doc",
    "test",
    "default",
    "web_search",
  );
  kbIngest(
    "quantum report findings beta",
    "Report Doc",
    "https://example.com/report-doc",
    "test",
    "reports",
    "report",
  );
  kbIngest(
    "quantum archived report gamma",
    "Archive Report",
    "https://example.com/archive-report",
    "test",
    "archive",
    "report",
  );
  kbIngest(
    "quantum other collection delta",
    "Other Doc",
    "https://example.com/other-doc",
    "test",
    "other",
    "web_search",
  );
  flushKbWrites();
  return cfg;
}

function urls(payload: ToolPayload): string[] {
  return (payload.results ?? []).map((result) => String(result.url ?? result.source_url ?? ""));
}

describe("manage_kb collection matrix (REQ-065, REQ-060a, REQ-083)", () => {
  test("omitted collection searches the default collection and reports it", async () => {
    const cfg = await seedScopeFixture();
    await withServer({ env: cfg.env }, async (call) => {
      const payload = await callOk(call, "infobroker_manage_kb", {
        action: "search",
        query: "quantum default entry alpha",
      });
      expect(payload.meta?.collection).toBe("default");
      expect(urls(payload)).toContain("https://example.com/default-doc");
    });
  });

  test("report source_type without a collection searches reports", async () => {
    const cfg = await seedScopeFixture();
    await withServer({ env: cfg.env }, async (call) => {
      const payload = await callOk(call, "infobroker_manage_kb", {
        action: "search",
        query: "quantum report",
        source_type: "report",
      });
      expect(payload.meta?.collection).toBe("reports");
      expect(urls(payload)).toContain("https://example.com/report-doc");
      expect(urls(payload)).not.toContain("https://example.com/archive-report");
    });
  });

  test("star with source_type report searches reports across collections", async () => {
    const cfg = await seedScopeFixture();
    await withServer({ env: cfg.env }, async (call) => {
      const payload = await callOk(call, "infobroker_manage_kb", {
        action: "search",
        query: "quantum report",
        source_type: "report",
        collection: "*",
      });
      expect(payload.meta?.collection).toBe("*");
      expect(urls(payload)).toEqual(
        expect.arrayContaining(["https://example.com/report-doc", "https://example.com/archive-report"]),
      );
      expect(urls(payload)).not.toContain("https://example.com/default-doc");
    });
  });

  test("an explicit collection scopes the search and is reported", async () => {
    const cfg = await seedScopeFixture();
    await withServer({ env: cfg.env }, async (call) => {
      const payload = await callOk(call, "infobroker_manage_kb", {
        action: "search",
        query: "quantum archived report gamma",
        collection: "archive",
      });
      expect(payload.meta?.collection).toBe("archive");
      expect(urls(payload)).toEqual(["https://example.com/archive-report"]);
    });
  });

  test("manage_kb search honors an env wildcard across collections and reports it", async () => {
    const cfg = await seedScopeFixture();
    cfg.env["INFOBROKER_KB_COLLECTION"] = "*";
    await withServer({ env: cfg.env }, async (call) => {
      const payload = await callOk(call, "infobroker_manage_kb", {
        action: "search",
        query: "quantum",
      });
      expect(payload.meta?.collection).toBe("*");
      expect(urls(payload)).toEqual(
        expect.arrayContaining([
          "https://example.com/default-doc",
          "https://example.com/report-doc",
          "https://example.com/archive-report",
          "https://example.com/other-doc",
        ]),
      );
    });
  });
});

describe("search_web collection matrix (REQ-020, REQ-020i)", () => {
  test("omitted collection recalls the default collection", async () => {
    const cfg = await seedScopeFixture();
    await withServer({ env: cfg.env }, async (call) => {
      const payload = await callOk(call, "infobroker_search_web", {
        query: "quantum default entry alpha",
      });
      expect(payload.meta?.collection).toBe("default");
      expect(urls(payload)).toContain("https://example.com/default-doc");
    });
  });

  test("star recalls all collections", async () => {
    const cfg = await seedScopeFixture();
    await withServer({ env: cfg.env }, async (call) => {
      const payload = await callOk(call, "infobroker_search_web", {
        query: "quantum",
        collection: "*",
      });
      expect(payload.meta?.collection).toBe("*");
    });
  });

  test("an explicit collection scopes recall and is reported", async () => {
    const cfg = await seedScopeFixture();
    await withServer({ env: cfg.env }, async (call) => {
      const payload = await callOk(call, "infobroker_search_web", {
        query: "quantum archived report gamma",
        collection: "archive",
      });
      expect(payload.meta?.collection).toBe("archive");
      expect(urls(payload)).toContain("https://example.com/archive-report");
    });
  });

  test("batch reports collection per item and lifts it when all items agree", async () => {
    const cfg = await seedScopeFixture();
    await withServer({ env: cfg.env }, async (call) => {
      const payload = await callOk(call, "infobroker_search_web", {
        query: ["quantum default entry alpha", "quantum archived report gamma"],
        collection: "default",
      });
      expect(payload.meta?.collection).toBe("default");
      const perQuery = payload.meta?.per_query as Array<{ collection?: string }> | undefined;
      expect(perQuery?.every((item) => item.collection === "default")).toBe(true);
    });
  });
});

describe("batch collection lift rule", () => {
  function envelope(collection: string): string {
    return `[OK] ${JSON.stringify({ status: "ok", provider: "stub", results: [], meta: { collection } })}`;
  }

  test("lifts collection when all items agree", () => {
    const merged = mergeItems([
      { query: "a", envelope: envelope("archive") },
      { query: "b", envelope: envelope("archive") },
    ]);
    expect(merged.meta?.collection).toBe("archive");
    const perQuery = merged.meta?.per_query as Array<{ collection?: string }> | undefined;
    expect(perQuery?.map((item) => item.collection)).toEqual(["archive", "archive"]);
  });

  test("omits top-level collection when items differ", () => {
    const merged = mergeItems([
      { query: "a", envelope: envelope("archive") },
      { query: "b", envelope: envelope("default") },
    ]);
    expect(merged.meta?.collection).toBeUndefined();
    const perQuery = merged.meta?.per_query as Array<{ collection?: string }> | undefined;
    expect(perQuery?.map((item) => item.collection)).toEqual(["archive", "default"]);
  });
});
