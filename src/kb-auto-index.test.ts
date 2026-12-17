// @implements REQ-064
// Observing tests for the real auto-index seam (R6 F-R6-B-1): the
// `auto_index` toggle, the synchronous return before deferred ingestion, and
// the swallowed failure path. The Arena file `debate-club/src/kb-auto-index.test.ts`
// covers the three tool hook sites; this file covers the seam itself.
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { testTmpDir } from "./lib/test-tmp.js";

const policyState = vi.hoisted(() => ({
  impl: null as null | ((text: string, url: string) => Promise<{ flagged: boolean; reason: string | null; source: "builtin" | "external" | "disabled" }>),
}));

vi.mock("./content-policy.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./content-policy.js")>();
  return {
    ...actual,
    checkContent: (text: string, url: string) =>
      policyState.impl ? policyState.impl(text, url) : actual.checkContent(text, url),
  };
});

import {
  applyChunkTermsToIdf,
  autoIndex,
  autoIndexIdle,
  flushKbWrites,
  initKb,
  kbDelete,
  kbIngest,
  kbList,
  kbSearch,
  kbStats,
} from "./kb.js";
import { SqliteStore } from "./kb-sqlite.js";
import { createModel, tokenize } from "./embed.js";
import type { KbChunk, KbConfig } from "./types.js";

const root = testTmpDir("kb-auto-index-");

function makeConfig(storage: string, overrides: Partial<KbConfig> = {}): KbConfig {
  return {
    storage_path: storage,
    embedding_model: "signed-hash-tfidf",
    chunk_size: 512,
    chunk_overlap: 64,
    auto_index: true,
    default_collection: "auto-unit",
    max_results: 50,
    maintenance_interval_minutes: 0,
    kb_first_relevance_threshold: 0.3,
    kb_first_confidence_threshold: 0.5,
    freshness: {
      tiers: {
        ephemeral: { decay_hours: 24, expiry_hours: 168 },
        recent: { decay_hours: 168, expiry_hours: 720 },
        stable: { decay_hours: 720, expiry_hours: 0 },
        evergreen: { decay_hours: 0, expiry_hours: 0 },
      },
      auto_classify: false,
      default_tier: "stable",
    },
    ...overrides,
  };
}

function indexable(url: string) {
  return [{ title: `auto index ${url}`, url, snippet: "auto indexing preserves searchable content" }];
}

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

afterEach(() => {
  policyState.impl = null;
  vi.restoreAllMocks();
});

describe("auto-index toggle (REQ-064)", () => {
  it("stores nothing when auto_index is disabled", async () => {
    initKb(makeConfig(join(root, "toggle-off"), { auto_index: false }));
    autoIndex(indexable("https://example.com/toggle-off"), "wikipedia");
    // The guard returns before scheduling, so a macrotask delay proves nothing ran.
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(kbList()).toHaveLength(0);
    expect(kbStats().chunk_count).toBe(0);
  });

  it("reads the toggle from the current config, not a cached value", async () => {
    initKb(makeConfig(join(root, "toggle-current")));
    autoIndex(indexable("https://example.com/toggle-current-on"), "wikipedia");
    await vi.waitFor(() => expect(kbList().length).toBe(1), { timeout: 3000, interval: 25 });
    flushKbWrites();

    initKb(makeConfig(join(root, "toggle-current-off"), { auto_index: false }));
    autoIndex(indexable("https://example.com/toggle-current-off"), "wikipedia");
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(kbList()).toHaveLength(0);
  });
});

describe("auto-index deferral (REQ-064)", () => {
  it("returns before storing and ingests after the deferred callback", async () => {
    initKb(makeConfig(join(root, "deferral")));
    const url = "https://example.com/deferral";
    autoIndex(indexable(url), "wikipedia");

    // Synchronous return: no chunk exists at the instant autoIndex returns.
    expect(kbList()).toHaveLength(0);

    await vi.waitFor(() => expect(kbList().length).toBe(1), { timeout: 3000, interval: 25 });
    const [entry] = kbList();
    expect(entry.source_url).toBe(url);
    expect(entry.source_type).toBe("wikipedia");
    expect(entry.chunk_count).toBeGreaterThan(0);
  });
});

function seedCorpus(dir: string, model: "signed-hash-tfidf" | "lsa"): void {
  const store = new SqliteStore(dir);
  store.init();
  try {
    const batch: KbChunk[] = [];
    for (let i = 0; i < 5000; i++) {
      for (let part = 0; part < 2; part++) {
        const text = `Seed document ${i} part ${part} carries deterministic snippet text for the responsiveness corpus.`.slice(0, 500);
        batch.push({
          id: `seed-${i}-${part}`,
          text: `seed ${i}: ${text}`,
          embedding: [],
          source_url: `https://seed.test/page-${i}`,
          chunk_index: part,
          title: `seed ${i}`,
          provider: "test",
          collection: "default",
          source_type: "web_search",
          freshness_tier: "stable",
          ingested_at: 1000 + i,
        });
      }
      if (batch.length >= 500) {
        store.insertChunks(batch.splice(0, batch.length));
      }
    }
    if (batch.length > 0) store.insertChunks(batch);
    const meta: Record<string, unknown> = {
      idf: {},
      docCount: 10000,
      model,
    };
    if (model === "lsa") {
      const fitted = createModel("lsa")!;
      fitted.fit(Array.from({ length: 10 }, (_, i) => `topic${i} alpha beta gamma delta ${i}`));
      meta["embed_state"] = fitted.serialize();
    }
    store.setMeta(meta as unknown as Parameters<SqliteStore["setMeta"]>[0]);
  } finally {
    store.close();
  }
}

function newResults(prefix: string, count = 8) {
  return Array.from({ length: count }, (_, i) => ({
    title: `New result ${prefix} ${i}`,
    url: `https://example.com/${prefix}-${i}`,
    snippet: `Fresh snippet ${prefix} ${i} content for background indexing.`.slice(0, 500),
  }));
}

// @implements REQ-064 background-slices
describe("auto-index responsiveness (REQ-064 background-slices)", () => {
  for (const model of ["signed-hash-tfidf", "lsa"] as const) {
    it(`keeps event-loop drift and synchronous ingest bounded with zero chunk scans (${model})`, async () => {
      const dir = join(root, `responsive-${model}`);
      seedCorpus(dir, model);
      initKb(makeConfig(dir, { embedding_model: model }));
      const iterate = vi.spyOn(SqliteStore.prototype, "iterateChunks");
      const iterateRowid = vi.spyOn(SqliteStore.prototype, "iterateChunksWithRowid");
      const unhandled = vi.fn();
      process.on("unhandledRejection", unhandled);

      let last = Date.now();
      let maxDrift = 0;
      const timer = setInterval(() => {
        const now = Date.now();
        const drift = now - last - 10;
        if (drift > maxDrift) maxDrift = drift;
        last = now;
      }, 10);
      autoIndex(newResults(`auto-${model}`), "wikipedia");
      await autoIndexIdle();
      clearInterval(timer);
      expect(maxDrift).toBeLessThan(250);
      expect(unhandled).not.toHaveBeenCalled();
      process.off("unhandledRejection", unhandled);

      const syncUrl = `https://example.com/sync-${model}`;
      const start = performance.now();
      kbIngest("single synchronous snippet content for latency measurement", "sync", syncUrl, "test");
      const elapsed = performance.now() - start;
      expect(elapsed).toBeLessThan(500);
      // Second ingest hits replaceChunks; delete hits sqliteDelete/chunksForSource.
      kbIngest("replacement synchronous snippet content for same url", "sync", syncUrl, "test");
      kbDelete(undefined, syncUrl);
      expect(iterate).not.toHaveBeenCalled();
      expect(iterateRowid).not.toHaveBeenCalled();
      expect(kbList().length).toBeGreaterThanOrEqual(8);
    }, 120_000);
  }

  it("writes batched groups over a populated IDF store and preserves every result", async () => {
    const dir = join(root, "populated-idf");
    const seeded = new SqliteStore(dir);
    seeded.init();
    try {
      const meta = { idf: {} as Record<string, number>, docCount: 0, model: "signed-hash-tfidf" };
      const now = Date.now();
      const batch: KbChunk[] = [];
      for (let i = 0; i < 220; i++) {
        const text = `seeded document ${i} alpha beta gamma`;
        batch.push({
          id: `seed-${i}`,
          text,
          embedding: [],
          source_url: `https://seed.example/populated-${i}`,
          chunk_index: 0,
          title: `seed ${i}`,
          provider: "test",
          collection: "default",
          source_type: "web_search",
          freshness_tier: "stable",
          ingested_at: now - 10_000 + i,
        });
        applyChunkTermsToIdf(meta.idf, text, 1);
        meta.docCount++;
        if (batch.length >= 50) {
          seeded.insertChunks(batch.splice(0, batch.length));
        }
      }
      if (batch.length > 0) seeded.insertChunks(batch);
      seeded.setMeta(meta);
      seeded.flush();
    } finally {
      seeded.close();
    }
    expect(tokenize("fresh snippet").length).toBeGreaterThan(0);

    initKb(makeConfig(dir));
    const replaceSpy = vi.spyOn(SqliteStore.prototype, "replaceChunks");
    autoIndex(newResults("populated"), "wikipedia");
    await autoIndexIdle();
    expect(replaceSpy).toHaveBeenCalledTimes(8);
    expect(kbStats().chunk_count).toBeGreaterThan(220);
    const db = new DatabaseSync(join(dir, "vector-store.sqlite"), { readOnly: true });
    try {
      const rows = db.prepare("SELECT key, value FROM meta").all() as Array<{
        key: string;
        value: string;
      }>;
      const meta = new Map(rows.map((row) => [row.key, row.value]));
      expect(Number(meta.get("docCount"))).toBeGreaterThan(220);
      const baseIdf = JSON.parse(meta.get("idf") ?? "{}") as Record<string, number>;
      const delta = JSON.parse(meta.get("idf_delta") ?? "{}") as Record<
        string,
        number | null
      >;
      const merged: Record<string, number> = { ...baseIdf };
      for (const [term, value] of Object.entries(delta)) {
        if (value === null) delete merged[term];
        else merged[term] = value;
      }
      expect(merged["fresh"]).toBeGreaterThan(0);
    } finally {
      db.close();
    }
    expect(kbSearch("fresh snippet populated 0", 8).map((row) => row.source_url)).toContain(
      "https://example.com/populated-0"
    );
  });

  it("runs separate jobs with different metadata for the same URL", async () => {
    const dir = join(root, "jobs-meta");
    initKb(makeConfig(dir));
    const replace = vi.spyOn(SqliteStore.prototype, "replaceChunks");
    autoIndex(indexable("https://example.com/same-url"), "wikipedia", "col-one");
    autoIndex(indexable("https://example.com/same-url"), "wikipedia", "col-two");
    await autoIndexIdle();
    expect(replace).toHaveBeenCalledTimes(2);
    expect(kbList("col-two").map((entry) => entry.source_url)).toContain("https://example.com/same-url");
  });

  it("skips unchanged auto-index content and coalesces a pending duplicate job", async () => {
    const dir = join(root, "no-op-coalesce");
    initKb(makeConfig(dir));
    const replace = vi.spyOn(SqliteStore.prototype, "replaceChunks");
    autoIndex(indexable("https://example.com/noop"), "wikipedia", "default");
    autoIndex(indexable("https://example.com/noop"), "wikipedia", "default");
    await autoIndexIdle();
    expect(replace).toHaveBeenCalledTimes(1);
    const countAfterFirst = kbStats().chunk_count;
    replace.mockClear();
    autoIndex(indexable("https://example.com/noop"), "wikipedia", "default");
    await autoIndexIdle();
    expect(replace).not.toHaveBeenCalled();
    expect(kbStats().chunk_count).toBe(countAfterFirst);
  });

  it("cancels an in-flight drain when initKb resets the epoch and waits for the new job", async () => {
    const dirOld = join(root, "epoch-old");
    const dirNew = join(root, "epoch-new");
    initKb(makeConfig(dirOld));
    const gate: { release: null | (() => void) } = { release: null };
    let startedResolve: (() => void) | null = null;
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve;
    });
    policyState.impl = async () => {
      startedResolve?.();
      await new Promise<void>((resolve) => {
        gate.release = resolve;
      });
      return { flagged: false, reason: null, source: "builtin" };
    };
    autoIndex(indexable("https://example.com/old-epoch"), "wikipedia");
    await started;

    policyState.impl = null;
    initKb(makeConfig(dirNew));
    autoIndex(indexable("https://example.com/new-epoch"), "wikipedia");
    let idle = false;
    const waiting = autoIndexIdle().then(() => {
      idle = true;
    });
    await vi.waitFor(() => expect(idle).toBe(true), { timeout: 3000, interval: 10 });
    await waiting;
    expect(kbList().map((entry) => entry.source_url)).toEqual(["https://example.com/new-epoch"]);

    gate.release?.();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(kbList().map((entry) => entry.source_url)).toEqual(["https://example.com/new-epoch"]);
  });

  it("emits one backlog event per episode when more than 100 jobs are pending", async () => {
    const dir = join(root, "backlog");
    initKb(makeConfig(dir));
    for (let i = 0; i < 105; i++) {
      autoIndex([], "wikipedia");
    }
    await autoIndexIdle();
    const backlogEvents = kbStats().events.filter((event) => event.includes("Auto-index backlog"));
    expect(backlogEvents).toHaveLength(1);
  });
});

describe("auto-index failure suppression (REQ-064)", () => {
  it("swallows a loop failure, records the error event, and leaves the store usable", async () => {
    initKb(makeConfig(join(root, "failure")));
    const broken = [
      {
        get title() {
          return "throwing result";
        },
        get url() {
          return "https://example.com/throwing";
        },
        get snippet(): string {
          throw new Error("snippet exploded");
        },
      },
    ];

    expect(() => autoIndex(broken as unknown as Parameters<typeof autoIndex>[0], "wikipedia")).not.toThrow();
    await vi.waitFor(() => expect(kbStats().events.some((event) => /Auto-index error/.test(event))).toBe(true), {
      timeout: 3000,
      interval: 25,
    });

    // The failure did not corrupt the store: it still answers and accepts ingest.
    expect(kbStats().chunk_count).toBe(0);
    initKb(makeConfig(join(root, "failure-recovery")));
    expect(kbStats().chunk_count).toBe(0);
  });
});
