// @implements REQ-108 REQ-060a
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { testTmpDir } from "./lib/test-tmp.js";
import {
  initKb,
  kbIngest,
  kbSearch,
  kbStats,
  prefilterWarmupIdle,
  prefilterWarmupStateForTests,
  stopKbMaintenance,
} from "./kb.js";
import { SqliteStore } from "./kb-sqlite.js";
import { createModel } from "./embed.js";
import type { KbChunk, KbConfig } from "./types.js";

const root = testTmpDir("kb-prefilter-warmup-");

function makeConfig(storage: string, overrides: Partial<KbConfig> = {}): KbConfig {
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
    ...overrides,
  };
}

function seedCorpus(
  storage: string,
  total: number,
  candidates: number,
  modelName: "signed-hash-tfidf" | "lsa" = "signed-hash-tfidf"
): void {
  const model = createModel(modelName)!;
  if (model.requiresFit) {
    model.fit(Array.from({ length: 8 }, (_, i) => `alpha beta gamma topic${i} document ${i}`));
  }
  const store = new SqliteStore(storage);
  store.init();
  try {
    const now = Date.now();
    const chunks: KbChunk[] = [];
    for (let i = 0; i < total; i++) {
      const text =
        i < candidates
          ? `alpha beta target document ${i} with shared lexical terms`
          : `gamma delta distractor document ${i} with other terms`;
      chunks.push({
        id: `warmup-${modelName}-${i}`,
        text,
        embedding: model.embed(text),
        source_url: `https://example.com/warmup-${modelName}-${i}`,
        chunk_index: 0,
        title: `warmup ${i}`,
        provider: "test",
        collection: "default",
        source_type: "web_search",
        freshness_tier: "stable",
        ingested_at: now - 10_000 + i,
      });
    }
    store.insertChunks(chunks);
    if (model.requiresFit) {
      const meta = store.meta();
      meta.model = modelName;
      meta.embed_state = model.serialize();
      meta.docCount = chunks.length;
      store.setMeta(meta);
    }
    store.flush();
  } finally {
    store.close();
  }
}

function rank(rows: ReturnType<typeof kbSearch>): Array<{ url: string; score: number; title: string }> {
  return rows.map((row) => ({ url: row.source_url, score: row.score, title: row.title }));
}

afterEach(() => {
  stopKbMaintenance();
  vi.restoreAllMocks();
});

afterAll(() => {
  stopKbMaintenance();
  rmSync(root, { recursive: true, force: true });
});

describe("KB background lexical prefilter warm-up (REQ-108, REQ-060a)", () => {
  it("keeps an early search on the full-scan fallback until debounced warm-up completes", async () => {
    const storage = join(root, "early-fallback");
    seedCorpus(storage, 16, 8);
    const pageSpy = vi.spyOn(SqliteStore.prototype, "chunkPrefilterPage");
    const scopeSpy = vi.spyOn(SqliteStore.prototype, "iterateChunksByScope");
    const byIdsSpy = vi.spyOn(SqliteStore.prototype, "iterateChunksByIdsInScope");

    initKb(makeConfig(storage));
    expect(prefilterWarmupStateForTests().ready).toBe(false);
    expect(prefilterWarmupStateForTests().scheduled).toBe(true);

    const first = kbSearch("alpha beta", 10);
    expect(first.length).toBeGreaterThan(0);
    expect(scopeSpy).toHaveBeenCalled();
    expect(byIdsSpy).not.toHaveBeenCalled();
    expect(prefilterWarmupStateForTests().ready).toBe(false);
    expect(pageSpy).not.toHaveBeenCalled();

    await prefilterWarmupIdle();
    const warm = prefilterWarmupStateForTests();
    expect(warm.ready).toBe(true);
    expect(warm.size).toBe(kbStats().chunk_count);
    expect(pageSpy).toHaveBeenCalled();
    expect(pageSpy.mock.calls.every((call) => call[1] === 32)).toBe(true);

    scopeSpy.mockClear();
    byIdsSpy.mockClear();
    const second = kbSearch("alpha beta", 10);
    expect(byIdsSpy).toHaveBeenCalled();
    expect(rank(second)).toEqual(rank(first));
  });

  it("keeps the prefilter warm across writes without rebuilding below the stale threshold", async () => {
    const storage = join(root, "write-rebuild");
    seedCorpus(storage, 12, 6);
    initKb(makeConfig(storage));
    await prefilterWarmupIdle();
    expect(prefilterWarmupStateForTests().ready).toBe(true);

    const pageSpy = vi.spyOn(SqliteStore.prototype, "chunkPrefilterPage");
    const scopeSpy = vi.spyOn(SqliteStore.prototype, "iterateChunksByScope");
    const byIdsSpy = vi.spyOn(SqliteStore.prototype, "iterateChunksByIdsInScope");
    kbIngest("alpha beta freshly ingested document", "fresh one", "https://example.com/fresh-1", "test");
    kbIngest("alpha beta second freshly ingested document", "fresh two", "https://example.com/fresh-2", "test");
    const during = prefilterWarmupStateForTests();
    expect(during.ready).toBe(true);
    expect(during.scheduled).toBe(false);
    expect(pageSpy).not.toHaveBeenCalled();
    expect(during.size).toBe(kbStats().chunk_count);

    const results = kbSearch("alpha beta", 10);
    expect(byIdsSpy).toHaveBeenCalled();
    expect(scopeSpy).not.toHaveBeenCalled();
    expect(results.length).toBeGreaterThan(0);
    expect(results.map((row) => row.source_url)).toContain("https://example.com/fresh-1");
    await prefilterWarmupIdle();
    expect(prefilterWarmupStateForTests().size).toBe(kbStats().chunk_count);
  });

  it("discards an in-flight build when the store generation changes", async () => {
    const storage = join(root, "generation-discard");
    seedCorpus(storage, 32, 16);
    const original = SqliteStore.prototype.chunkPrefilterPage;
    let injected = false;
    const pageSpy = vi
      .spyOn(SqliteStore.prototype, "chunkPrefilterPage")
      .mockImplementation(function (this: SqliteStore, afterRowid: number | null, limit: number) {
        const page = original.call(this, afterRowid, limit);
        if (!injected) {
          injected = true;
          setImmediate(() => {
            kbIngest("alpha beta fresh generation content", "gen", "https://example.com/gen", "test");
          });
        }
        return page;
      });

    initKb(makeConfig(storage));
    await prefilterWarmupIdle();
    expect(injected).toBe(true);
    expect(pageSpy).toHaveBeenCalled();
    const finalState = prefilterWarmupStateForTests();
    expect(finalState.ready).toBe(true);
    expect(finalState.size).toBe(kbStats().chunk_count);
    const results = kbSearch("alpha beta", 10);
    expect(results.length).toBeGreaterThan(0);
    expect(results.map((row) => row.source_url)).toContain("https://example.com/gen");
  });

  it("does not schedule warm-up for the fitted lsa model", async () => {
    const storage = join(root, "lsa-skip");
    seedCorpus(storage, 8, 4, "lsa");
    const pageSpy = vi.spyOn(SqliteStore.prototype, "chunkPrefilterPage");
    initKb(makeConfig(storage, { embedding_model: "lsa" }));
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(prefilterWarmupStateForTests()).toEqual({ ready: false, size: 0, scheduled: false, building: false });
    expect(pageSpy).not.toHaveBeenCalled();
    expect(kbSearch("alpha beta", 10).length).toBeGreaterThan(0);
    expect(pageSpy).not.toHaveBeenCalled();
  });
});
