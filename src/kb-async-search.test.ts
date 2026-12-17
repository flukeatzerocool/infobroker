// @implements REQ-060a REQ-108 REQ-075
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { testTmpDir } from "./lib/test-tmp.js";
import {
  initKb,
  kbSearch,
  kbSearchAsync,
  prefilterWarmupIdle,
  prefilterWarmupStateForTests,
  stopKbMaintenance,
} from "./kb.js";
import { SqliteStore } from "./kb-sqlite.js";
import { createModel } from "./embed.js";
import type { KbChunk, KbConfig, KbSearchResult } from "./types.js";

const root = testTmpDir("kb-async-search-");

function makeConfig(storage: string): KbConfig {
  return {
    storage_path: storage,
    embedding_model: "signed-hash-tfidf",
    chunk_size: 512,
    chunk_overlap: 64,
    auto_index: false,
    default_collection: "default",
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
  };
}

function seedCorpus(storage: string, total: number): void {
  const model = createModel("signed-hash-tfidf")!;
  const store = new SqliteStore(storage);
  store.init();
  try {
    const chunks: KbChunk[] = [];
    for (let i = 0; i < total; i++) {
      const collection = i % 3 === 0 ? "alpha" : i % 3 === 1 ? "beta" : "alpha";
      const sourceType = i % 2 === 0 ? "web_search" : "fetch_page";
      const text =
        i % 10 === 0
          ? "alpha beta shared identical tie document"
          : `alpha beta shared document ${i} collection ${collection} kind ${sourceType}`;
      chunks.push({
        id: `async-${i}`,
        text,
        embedding: model.embed(text),
        source_url: `https://example.com/async-${i}`,
        chunk_index: 0,
        title: `async ${i}`,
        provider: "test",
        collection,
        source_type: sourceType,
        freshness_tier: i % 5 === 0 ? "evergreen" : "stable",
        // Duplicate-text rows share a timestamp so tie ordering comes from rowid.
        ingested_at: i % 10 === 0 ? 1_000 : 1_000 + i,
      });
    }
    store.insertChunks(chunks);
    const meta = store.meta();
    meta.model = "signed-hash-tfidf";
    store.setMeta(meta);
    store.flush();
  } finally {
    store.close();
  }
}

const QUERIES: Array<{
  label: string;
  query: string;
  max: number;
  collection?: string;
  sourceType?: string;
  admissionFloor?: number;
}> = [
  { label: "unscoped", query: "alpha beta shared", max: 25 },
  { label: "collection", query: "alpha beta shared", max: 25, collection: "alpha" },
  { label: "sourceType", query: "alpha beta shared", max: 25, sourceType: "fetch_page" },
  {
    label: "collection+sourceType",
    query: "alpha beta shared",
    max: 25,
    collection: "beta",
    sourceType: "web_search",
  },
  {
    label: "admission-floor",
    query: "alpha beta shared",
    max: 25,
    admissionFloor: 0.35,
  },
  {
    label: "strict-floor",
    query: "alpha beta shared",
    max: 25,
    admissionFloor: 0.99,
  },
  { label: "ties", query: "identical tie document", max: 50 },
];

async function assertParity(): Promise<void> {
  for (const item of QUERIES) {
    const sync = kbSearch(item.query, item.max, item.collection, item.sourceType, {
      admissionFloor: item.admissionFloor ?? 0,
    });
    const asyncRows = await kbSearchAsync(
      item.query,
      item.max,
      item.collection,
      item.sourceType,
      { admissionFloor: item.admissionFloor ?? 0 }
    );
    expect(asyncRows, item.label).toEqual(sync);
  }
}

afterEach(() => {
  stopKbMaintenance();
  vi.restoreAllMocks();
});

afterAll(() => {
  stopKbMaintenance();
  rmSync(root, { recursive: true, force: true });
});

describe("paged yielding knowledge-base search (REQ-060a, REQ-108)", () => {
  it("matches sync search exactly across scopes, floors, prefilter states, ties, and the temp-table fallback", async () => {
    const storage = join(root, "parity");
    seedCorpus(storage, 600);
    const pageSpy = vi.spyOn(SqliteStore.prototype, "searchChunksPage");
    initKb(makeConfig(storage));
    // Prefilter off (warm-up still pending): full-scan path.
    expect(prefilterWarmupStateForTests().ready).toBe(false);
    pageSpy.mockClear();
    await assertParity();
    expect(pageSpy.mock.calls.length).toBeGreaterThan(QUERIES.length * 2);

    // Prefilter on: candidate path.
    await prefilterWarmupIdle();
    expect(prefilterWarmupStateForTests().ready).toBe(true);
    await assertParity();

    // Force the DB builds without JSON1 through the temp-table candidate path.
    const hasJsonEach = (
      SqliteStore.prototype as unknown as { hasJsonEach: () => boolean }
    ).hasJsonEach;
    const fallbackSpy = vi
      .spyOn(
        SqliteStore.prototype as unknown as { hasJsonEach: () => boolean },
        "hasJsonEach"
      )
      .mockReturnValue(false);
    try {
      await assertParity();
    } finally {
      fallbackSpy.mockRestore();
      expect(
        (SqliteStore.prototype as unknown as { hasJsonEach: () => boolean }).hasJsonEach
      ).toBe(hasJsonEach);
    }
  });

  it("yields between pages so a scheduled timer runs before the final page", async () => {
    const storage = join(root, "yields");
    seedCorpus(storage, 800);
    initKb(makeConfig(storage));
    const original = SqliteStore.prototype.searchChunksPage;
    let pages = 0;
    let timerFired = false;
    let timerFiredAtPage = 0;
    const spy = vi
      .spyOn(SqliteStore.prototype, "searchChunksPage")
      .mockImplementation(function (
        this: SqliteStore,
        candidates: readonly string[] | null | undefined,
        collection: string | undefined,
        sourceType: string | undefined,
        after: { ingestedAt: number; rowid: number } | null,
        limit: number
      ) {
        pages++;
        if (pages === 1) {
          setTimeout(() => {
            timerFired = true;
            timerFiredAtPage = pages;
          }, 0);
        }
        return original.call(this, candidates, collection, sourceType, after, limit);
      });
    const rows: KbSearchResult[] = await kbSearchAsync("alpha beta shared", 20);
    spy.mockRestore();
    expect(rows.length).toBeGreaterThan(0);
    expect(pages).toBeGreaterThanOrEqual(4);
    expect(timerFired).toBe(true);
    expect(timerFiredAtPage).toBeGreaterThan(0);
    expect(timerFiredAtPage).toBeLessThan(pages);
  });
});
