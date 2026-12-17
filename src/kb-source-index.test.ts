// @implements REQ-064 REQ-072
import { describe, it, expect, afterAll, vi } from "vitest";
import { rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { testTmpDir } from "./lib/test-tmp.js";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import {
  applyChunkToSummary,
  chunkBody,
  chunkBodyPrefix,
  chunkTextPrefix,
  deriveSourceSummary,
  SOURCE_SUMMARY_VERSION,
  type KbChunkRow,
} from "./kb-source-index.js";
import { SqliteStore } from "./kb-sqlite.js";
import { initKb, kbGet, kbList, kbStats } from "./kb.js";
import { createModel } from "./embed.js";
import type { KbChunk, KbConfig, KbListEntry, KbStats } from "./types.js";

const root = testTmpDir("kb-source-index-");
afterAll(() => rmSync(root, { recursive: true, force: true }));

function chunk(
  id: string,
  overrides: Partial<KbChunk> = {}
): KbChunk {
  return {
    id,
    text: `${id} body text`,
    embedding: [1, 0, 0],
    source_url: "https://example.com/a",
    chunk_index: 0,
    title: id,
    provider: "test",
    collection: "default",
    source_type: "web_search",
    freshness_tier: "stable",
    ingested_at: 100,
    ...overrides,
  };
}

describe("kb-source-index pure rules", () => {
  it("builds the 500-unit prefixes and strips the title rule", () => {
    expect(chunkTextPrefix("x".repeat(700))).toHaveLength(500);
    expect(chunkBody("Title", "Title: body")).toBe("body");
    expect(chunkBody("", "body")).toBe("body");
    expect(chunkBody("Title", "other")).toBe("other");
    expect(chunkBodyPrefix("Title", `Title: ${"y".repeat(700)}`)).toBe("y".repeat(500));
    expect(chunkBodyPrefix("", "z".repeat(700))).toBe("z".repeat(500));
  });

  it("derives summaries in (ingested_at, rowid) order with dates", () => {
    const rows: KbChunkRow[] = [
      {
        chunk: chunk("late", { ingested_at: 20, freshness_tier: "recent", source_updated_at: undefined }),
        rowid: 4,
      },
      {
        chunk: chunk("first", {
          ingested_at: 10,
          freshness_tier: "evergreen",
          text: "First: first body",
          title: "First",
          source_updated_at: "2024-02-01",
        }),
        rowid: 2,
      },
      { chunk: chunk("tie", { ingested_at: 10, text: "Tie body", title: "Tie" }), rowid: 1 },
    ];
    const summary = deriveSourceSummary(rows)!;
    expect(summary.version).toBe(SOURCE_SUMMARY_VERSION);
    expect(summary.title).toBe("Tie");
    expect(summary.chunk_text_prefix).toBe("Tie body");
    expect(summary.body_prefix).toBe("Tie body");
    expect(summary.source_updated_at).toBe("2024-02-01");
    expect(summary.first_ingested_at).toBe(10);
    expect(summary.first_chunk_order).toBe(1);
    expect(summary.chunk_count).toBe(3);
    expect(summary.last_ingested_at).toBe(20);
    expect(summary.freshness_tier).toBe("stable");
    expect(summary.origin_identity).toBe(originIdentity("https://example.com/a"));
  });

  it("returns null for empty and empty-URL rows and throws on mixed scope", () => {
    expect(deriveSourceSummary([])).toBeNull();
    expect(
      deriveSourceSummary([{ chunk: chunk("e", { source_url: "" }), rowid: 1 }])
    ).toBeNull();
    expect(() =>
      deriveSourceSummary([
        { chunk: chunk("a"), rowid: 1 },
        { chunk: chunk("b", { source_url: "" }), rowid: 2 },
      ])
    ).toThrow();
    expect(() =>
      deriveSourceSummary([
        { chunk: chunk("a"), rowid: 1 },
        { chunk: chunk("b", { collection: "other" }), rowid: 2 },
      ])
    ).toThrow();
  });

  it("normalizes a legacy chunk without a freshness tier", () => {
    const summary = applyChunkToSummary(null, {
      chunk: chunk("legacy", { freshness_tier: undefined as unknown as string }),
      rowid: 1,
    })!;
    expect(summary.freshness_tier).toBe("");
    const later = applyChunkToSummary(summary, {
      chunk: chunk("legacy", { freshness_tier: "recent", ingested_at: 200 }),
      rowid: 2,
    })!;
    expect(later.freshness_tier).toBe("");
    expect(later.chunk_count).toBe(2);
    expect(later.last_ingested_at).toBe(200);
  });

  it("applies chunks onto an existing summary without changing identity fields", () => {
    expect(applyChunkToSummary(null, { chunk: chunk("e", { source_url: "" }), rowid: 1 })).toBeNull();
    const first = applyChunkToSummary(null, {
      chunk: chunk("a", { source_updated_at: "2025-01-01" }),
      rowid: 2,
    })!;
    expect(first.version).toBe(SOURCE_SUMMARY_VERSION);
    expect(first.chunk_count).toBe(1);
    expect(first.last_ingested_at).toBe(100);
    expect(first.freshness_tier).toBe("stable");
    expect(first.source_updated_at).toBe("2025-01-01");
    const later = applyChunkToSummary(
      { ...first, source_updated_at: undefined },
      {
        chunk: chunk("a", {
          ingested_at: 300,
          freshness_tier: "recent",
          title: "Changed",
          source_updated_at: "2025-02-02",
        }),
        rowid: 3,
      }
    )!;
    expect(later.version).toBe(SOURCE_SUMMARY_VERSION);
    expect(later.title).toBe(first.title);
    expect(later.freshness_tier).toBe(first.freshness_tier);
    expect(later.first_chunk_order).toBe(2);
    expect(later.chunk_count).toBe(2);
    expect(later.last_ingested_at).toBe(300);
    expect(later.source_updated_at).toBe("2025-02-02");
    const older = applyChunkToSummary(later, {
      chunk: chunk("a", { ingested_at: 150, title: "Changed again" }),
      rowid: 4,
    })!;
    expect(older.chunk_count).toBe(3);
    expect(older.last_ingested_at).toBe(300);
    expect(older.title).toBe(first.title);
    expect(older.source_updated_at).toBe("2025-02-02");
    expect(() =>
      applyChunkToSummary(first, { chunk: chunk("a", { collection: "other" }), rowid: 3 })
    ).toThrow();
  });
});

function originIdentity(url: string): string | null {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname.toLowerCase()}${parsed.pathname.replace(/\/+$/, "")}` || null;
  } catch {
    return null;
  }
}

function seededStore(dir: string): SqliteStore {
  const store = new SqliteStore(dir);
  store.init();
  return store;
}

function make(
  id: string,
  sourceUrl: string,
  options: { collection?: string; sourceType?: string; ingestedAt?: number; title?: string; date?: string } = {}
): KbChunk {
  return chunk(id, {
    source_url: sourceUrl,
    collection: options.collection ?? "default",
    source_type: options.sourceType ?? "web_search",
    ingested_at: options.ingestedAt ?? 100,
    title: options.title ?? id,
    text: options.title ? `${options.title}: body ${id}` : `body ${id}`,
    ...(options.date ? { source_updated_at: options.date } : {}),
  });
}

describe("SqliteStore source index lifecycle", () => {
  it("maintains versioned summaries across insert, replace, partial delete, and delete-all", () => {
    const dir = join(root, "lifecycle");
    const store = seededStore(dir);
    try {
      store.insertChunks([
        make("c1", "https://example.com/doc", { ingestedAt: 10, title: "Doc", date: "2024-01-01" }),
        make("c2", "https://example.com/doc", { ingestedAt: 20, title: "Doc" }),
      ]);
      let summary = store.readSourceDocument("https://example.com/doc", "default", "web_search")!;
      expect(summary.version).toBe(SOURCE_SUMMARY_VERSION);
      expect(summary.chunk_count).toBe(2);
      expect(summary.last_ingested_at).toBe(20);
      expect(summary.freshness_tier).toBe("stable");
      expect(summary.first_ingested_at).toBe(10);
      expect(summary.chunk_text_prefix).toBe("Doc: body c1");
      expect(store.sourceChunkIds("https://example.com/doc")).toHaveLength(2);

      const removed = store.replaceChunks("https://example.com/doc", [
        make("c3", "https://example.com/doc", { ingestedAt: 30, title: "New", date: "2025-05-05" }),
      ]);
      expect(removed.map((row) => row.id).sort()).toEqual(["c1", "c2"]);
      summary = store.readSourceDocument("https://example.com/doc", "default", "web_search")!;
      expect(summary.version).toBe(SOURCE_SUMMARY_VERSION);
      expect(summary.title).toBe("New");
      expect(summary.chunk_count).toBe(1);
      expect(summary.last_ingested_at).toBe(30);
      expect(summary.source_updated_at).toBe("2025-05-05");
      expect(store.sourceChunkIds("https://example.com/doc")).toEqual(["c3"]);

      store.insertChunks([
        make("c4", "https://example.com/doc", { ingestedAt: 40, title: "Later" }),
      ]);
      // Partial delete: the surviving chunk carries the summary forward.
      const partial = store.deleteChunksByIds(["c3"]);
      expect(partial.map((row) => row.id)).toEqual(["c3"]);
      summary = store.readSourceDocument("https://example.com/doc", "default", "web_search")!;
      expect(summary.version).toBe(SOURCE_SUMMARY_VERSION);
      expect(summary.chunk_count).toBe(1);
      expect(summary.last_ingested_at).toBe(40);
      expect(summary.freshness_tier).toBe("stable");
      expect(summary.title).toBe("Later");

      const deleted = store.deleteChunksByIds(["c4"]);
      expect(deleted.map((row) => row.id)).toEqual(["c4"]);
      expect(store.readSourceDocument("https://example.com/doc", "default", "web_search")).toBeNull();
      expect(store.chunkCount()).toBe(0);
    } finally {
      store.close();
    }
  });

  it("moves a replaced source between collection and source-type scopes", () => {
    const dir = join(root, "scope-move");
    const store = seededStore(dir);
    try {
      store.insertChunks([
        make("m1", "https://example.com/move", { collection: "default", sourceType: "web_search" }),
      ]);
      expect(
        store.readSourceDocument("https://example.com/move", "default", "web_search")?.chunk_count
      ).toBe(1);

      const removed = store.replaceChunks("https://example.com/move", [
        make("m2", "https://example.com/move", { collection: "other", sourceType: "wikipedia" }),
      ]);
      expect(removed.map((row) => row.id)).toEqual(["m1"]);
      expect(store.readSourceDocument("https://example.com/move", "default", "web_search")).toBeNull();
      const moved = store.readSourceDocument("https://example.com/move", "other", "wikipedia")!;
      expect(moved.chunk_count).toBe(1);
      expect(moved.title).toBe("m2");
      expect(store.chunksForCollection("default")).toHaveLength(0);
      expect(store.sourceChunkIds("https://example.com/move")).toEqual(["m2"]);

      store.replaceChunks("https://example.com/move", [
        make("m3", "https://example.com/move", { collection: "third", sourceType: "fetch_page" }),
      ]);
      expect(store.readSourceDocument("https://example.com/move", "other", "wikipedia")).toBeNull();
      expect(
        store.readSourceDocument("https://example.com/move", "third", "fetch_page")?.chunk_count
      ).toBe(1);
    } finally {
      store.close();
    }
  });

  it("scopes queries by collection/type and applies origin and self-exclusion filters", () => {
    const dir = join(root, "queries");
    const store = seededStore(dir);
    try {
      store.insertChunks([
        make("a1", "https://example.com/a", { ingestedAt: 10 }),
        make("a2", "https://other.test/a", { ingestedAt: 20 }),
        make("b1", "https://example.com/b", { ingestedAt: 30 }),
        make("x1", "https://example.com/x", { collection: "other", ingestedAt: 40 }),
        make("root", "https://example.com/", { ingestedAt: 50 }),
        make("empty", "", { ingestedAt: 60 }),
      ]);
      expect(store.readSourceDocument("", "default", "web_search")).toBeNull();
      expect(store.querySourceDocuments({
        collection: "default",
        sourceType: "web_search",
        originIdentity: null,
        excludeSourceUrl: "",
      }).map((s) => s.source_url)).toEqual([
        "https://example.com/a",
        "https://other.test/a",
        "https://example.com/b",
        "https://example.com/",
      ]);
      expect(store.querySourceDocuments({
        collection: "default",
        sourceType: "web_search",
        originIdentity: "example.com/a",
        excludeSourceUrl: "https://example.com/a",
      }).map((s) => s.source_url)).toEqual(["https://example.com/"]);
      // Empty-URL rows still participate in source_chunks collection queries and have no summary.
      expect(store.chunksForCollection("default").map((c) => c.id)).toContain("empty");
      expect(store.sourceChunkIds("")).toEqual(["empty"]);
      expect(store.chunksForSource("").map((c) => c.id)).toEqual(["empty"]);
      expect(store.querySourceDocuments({
        collection: "default",
        sourceType: "web_search",
        originIdentity: null,
        excludeSourceUrl: "https://example.com/b",
      }).map((s) => s.source_url)).not.toContain("https://example.com/b");
    } finally {
      store.close();
    }
  });

  it("matches a full-scan reference on a deterministic corpus across scopes", () => {
    const dir = join(root, "parity");
    const store = seededStore(dir);
    try {
      for (let i = 0; i < 12; i++) {
        const collection = i % 3 === 0 ? "alt" : "default";
        const sourceUrl = i % 4 === 0 ? "" : `https://example.com/doc-${i % 6}`;
        const row = make(`p${i}`, sourceUrl, {
          collection,
          ingestedAt: 100 + i,
          title: i % 2 === 0 ? `Doc ${i % 6}` : "",
        });
        store.insertChunks([row]);
      }
      const byScope = new Map<string, KbChunkRow[]>();
      const rows: KbChunkRow[] = [];
      let rowid = 1;
      for (const c of [...store.iterateChunks()]) {
        const r = { chunk: c, rowid: rowid++ };
        rows.push(r);
        if (c.source_url === "") continue;
        const key = `${c.source_url}\u0000${c.collection}\u0000${c.source_type}`;
        const list = byScope.get(key);
        if (list) list.push(r);
        else byScope.set(key, [r]);
      }
      for (const [key, scopeRows] of byScope) {
        const [url, collection, sourceType] = key.split("\u0000");
        const expected = deriveSourceSummary(scopeRows)!;
        const actual = store.readSourceDocument(url!, collection!, sourceType!);
        expect(actual).toEqual(expected);
      }
      expect(store.chunkCount()).toBe(rows.length);
    } finally {
      store.close();
    }
  });

  it("has a zero-match deleteWhere contract that leaves metadata and generation untouched", () => {
    const dir = join(root, "zero-delete");
    const store = seededStore(dir);
    try {
      store.insertChunks([make("c1", "https://example.com/a")]);
      const beforeGen = store.generation();
      let called = false;
      const result = store.deleteWhere(
        () => false,
        () => {
          called = true;
          return undefined;
        }
      );
      expect(result).toEqual({ removed: 0, remainingCount: 1 });
      expect(called).toBe(false);
      expect(store.generation()).toBe(beforeGen);
      expect(store.readSourceDocument("https://example.com/a", "default", "web_search")).not.toBeNull();
    } finally {
      store.close();
    }
  });

  it("skips undecodable derived rows and corrupt chunks", () => {
    const dir = join(root, "corrupt");
    const path = join(dir, "vector-store.sqlite");
    const store = seededStore(dir);
    try {
      store.insertChunks([make("c1", "https://example.com/a"), make("c2", "https://example.com/b")]);
      store.close();
      const db = new DatabaseSync(path);
      db.prepare("UPDATE source_documents SET payload = ? WHERE source_key = ?").run(
        Buffer.from("not a summary", "utf-8"),
        createHash("sha256").update("https://example.com/a").digest("hex")
      );
      db.prepare("UPDATE chunks SET payload = ? WHERE id = 'c2'").run(Buffer.from("not a chunk", "utf-8"));
      db.close();
      const reopened = new SqliteStore(dir);
      reopened.init();
      expect(reopened.readSourceDocument("https://example.com/a", "default", "web_search")).toBeNull();
      expect(
        reopened.querySourceDocuments({
          collection: "default",
          sourceType: "web_search",
          originIdentity: null,
          excludeSourceUrl: "",
        }).map((s) => s.source_url)
      ).toEqual(["https://example.com/b"]);
      expect(reopened.chunksForSource("https://example.com/b")).toEqual([]);
      reopened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function referenceList(
  chunks: readonly KbChunk[],
  collection?: string,
  sourceType?: string
): KbListEntry[] {
  const bySource = new Map<string, KbListEntry>();
  for (const chunk of chunks) {
    if (collection && chunk.collection !== collection) continue;
    if (sourceType && chunk.source_type !== sourceType) continue;
    const key = chunk.source_url || `chunk:${chunk.id}`;
    const existing = bySource.get(key);
    if (existing) {
      existing.chunk_count++;
      if (chunk.ingested_at > existing.ingested_at) existing.ingested_at = chunk.ingested_at;
    } else {
      bySource.set(key, {
        source_url: chunk.source_url,
        title: chunk.title,
        collection: chunk.collection,
        source_type: chunk.source_type,
        freshness_tier: chunk.freshness_tier,
        chunk_count: 1,
        ingested_at: chunk.ingested_at,
        ...(chunk.source_updated_at ? { source_updated_at: chunk.source_updated_at } : {}),
      });
    }
  }
  return [...bySource.values()].sort((a, b) => b.ingested_at - a.ingested_at);
}

function referenceGet(chunks: readonly KbChunk[], sourceUrl: string): ReturnType<typeof kbGet> {
  const matches = chunks.filter((chunk) => chunk.source_url === sourceUrl);
  if (matches.length === 0) return null;
  matches.sort((a, b) => (a.chunk_index ?? 0) - (b.chunk_index ?? 0));
  const first = matches[0]!;
  return {
    title: first.title,
    source_url: first.source_url,
    collection: first.collection,
    source_type: first.source_type,
    freshness_tier: first.freshness_tier,
    ingested_at: matches.reduce((max, chunk) => Math.max(max, chunk.ingested_at), 0),
    text: matches.map((chunk) => chunk.text).join("\n"),
    ...(first.source_updated_at ? { source_updated_at: first.source_updated_at } : {}),
  };
}

function referenceStats(chunks: readonly KbChunk[]): Omit<KbStats, "storage_size_bytes"> {
  const collections: Record<string, number> = {};
  const tiers: Record<string, number> = {};
  let count = 0;
  let lastIngestion = 0;
  for (const chunk of chunks) {
    count++;
    collections[chunk.collection] = (collections[chunk.collection] || 0) + 1;
    tiers[chunk.freshness_tier] = (tiers[chunk.freshness_tier] || 0) + 1;
    if (chunk.ingested_at > lastIngestion) lastIngestion = chunk.ingested_at;
  }
  return {
    chunk_count: count,
    collections,
    freshness_tiers: Object.keys(tiers).length > 0 ? tiers : undefined,
    last_ingestion: lastIngestion ? new Date(lastIngestion).toISOString() : null,
    model_available: true,
    model_name: "signed-hash-tfidf",
    events: [],
    encryption: "disabled",
  };
}

describe("indexed knowledge-base read parity (REQ-060c, REQ-060e, REQ-060f)", () => {
  it("matches old full-scan list/get/stats without calling the full-scan iterators", () => {
    const dir = join(root, "indexed-parity");
    const model = createModel("signed-hash-tfidf")!;
    const BASE = 1_730_000_000_000;
    const specs: Array<{
      id: string;
      url: string;
      collection?: string;
      sourceType?: string;
      tier?: string;
      ingested: number;
      title: string;
      text: string;
      index?: number;
      date?: string;
      missingTier?: boolean;
    }> = [
      {
        id: "f1",
        url: "https://example.com/f",
        collection: "alt",
        sourceType: "fetch_page",
        tier: "evergreen",
        ingested: BASE + 50,
        title: "Doc F",
        text: "Doc F: early flight",
      },
      {
        id: "a1",
        url: "https://example.com/a",
        ingested: BASE + 100,
        tier: "fresh",
        title: "Doc A",
        text: "Doc A: first alpha",
        index: 0,
        date: "2024-05-01",
      },
      {
        id: "l1",
        url: "https://example.com/legacy",
        ingested: BASE + 120,
        missingTier: true,
        title: "Legacy Doc",
        text: "Legacy Doc: missing tier",
      },
      {
        id: "b1",
        url: "https://example.com/b",
        collection: "alt",
        sourceType: "report",
        tier: "recent",
        ingested: BASE + 150,
        title: "Doc B",
        text: "Doc B: report body",
        date: "2024-04-01",
      },
      {
        id: "s1",
        url: "https://example.com/shared",
        collection: "alt",
        sourceType: "web_search",
        tier: "evergreen",
        ingested: BASE + 180,
        title: "Shared Alt",
        text: "Shared Alt: alt body",
        date: "2024-06-01",
      },
      {
        id: "c3",
        url: "https://example.com/a",
        ingested: BASE + 200,
        tier: "fresh",
        title: "Doc A",
        text: "Doc A: third alpha",
        index: 2,
        date: "2024-05-01",
      },
      {
        id: "sd1",
        url: "https://example.com/shared",
        ingested: BASE + 220,
        tier: "stable",
        title: "Shared Default",
        text: "Shared Default: default one",
        index: 0,
        date: "2024-03-01",
      },
      {
        id: "a2",
        url: "https://example.com/a",
        ingested: BASE + 300,
        tier: "fresh",
        title: "Doc A",
        text: "Doc A: second alpha",
        index: 1,
        date: "2024-05-01",
      },
      {
        id: "e1",
        url: "",
        ingested: BASE + 350,
        tier: "fresh",
        title: "Empty One",
        text: "Empty One: unaddressed",
      },
      {
        id: "e2",
        url: "",
        ingested: BASE + 450,
        tier: "fresh",
        title: "Empty Two",
        text: "Empty Two: unaddressed too",
      },
      {
        id: "sd2",
        url: "https://example.com/shared",
        ingested: BASE + 520,
        tier: "stable",
        title: "Shared Default",
        text: "Shared Default: default two",
        index: 1,
        date: "2024-03-01",
      },
      {
        id: "h1",
        url: "https://example.com/h",
        sourceType: "fetch_page",
        tier: "stable",
        ingested: BASE + 600,
        title: "Doc H",
        text: "Doc H: tie first",
      },
      {
        id: "i1",
        url: "https://example.com/i",
        collection: "alt",
        sourceType: "fetch_page",
        tier: "stable",
        ingested: BASE + 600,
        title: "Doc I",
        text: "Doc I: tie second",
      },
    ];
    const seededChunks: KbChunk[] = specs.map((spec) => ({
      id: spec.id,
      text: spec.text,
      embedding: model.embed(spec.text),
      source_url: spec.url,
      chunk_index: spec.index ?? 0,
      title: spec.title,
      provider: "test",
      collection: spec.collection ?? "default",
      source_type: spec.sourceType ?? "web_search",
      freshness_tier: spec.missingTier ? (undefined as unknown as string) : spec.tier ?? "stable",
      ingested_at: spec.ingested,
      ...(spec.date ? { source_updated_at: spec.date } : {}),
    }));

    const seed = new SqliteStore(dir);
    seed.init();
    seed.insertChunks(seededChunks);
    const fullScan = [...seed.iterateChunks()];
    const expectedList = referenceList(fullScan);
    const expectedDefaultList = referenceList(fullScan, "default");
    const expectedAltWebList = referenceList(fullScan, "alt", "web_search");
    const getUrls = [
      "https://example.com/a",
      "https://example.com/legacy",
      "https://example.com/shared",
      "",
      "https://example.com/missing",
    ];
    const expectedGets = new Map(getUrls.map((url) => [url, referenceGet(fullScan, url)]));
    const expectedStats = referenceStats(fullScan);
    seed.close();

    const config: KbConfig = {
      storage_path: dir,
      embedding_model: "signed-hash-tfidf",
      chunk_size: 512,
      chunk_overlap: 64,
      auto_index: false,
      default_collection: "default",
      max_results: 50,
      kb_first_relevance_threshold: 0.3,
      kb_first_confidence_threshold: 0.5,
      maintenance_interval_minutes: 0,
      freshness: {
        tiers: {
          fresh: { decay_hours: 24, expiry_hours: 0 },
          recent: { decay_hours: 168, expiry_hours: 0 },
          stable: { decay_hours: 720, expiry_hours: 0 },
          evergreen: { decay_hours: 0, expiry_hours: 0 },
        },
        auto_classify: false,
        default_tier: "stable",
      },
    };
    initKb(config);
    const chunksSpy = vi.spyOn(SqliteStore.prototype, "iterateChunks");
    const rowidSpy = vi.spyOn(SqliteStore.prototype, "iterateChunksWithRowid");
    try {
      expect(kbList()).toEqual(expectedList);
      expect(kbList("default")).toEqual(expectedDefaultList);
      expect(kbList("alt", "web_search")).toEqual(expectedAltWebList);
      for (const url of getUrls) expect(kbGet(url)).toEqual(expectedGets.get(url));
      const stats = kbStats();
      const { storage_size_bytes: storageSize, ...statsRest } = stats;
      expect(statsRest).toEqual(expectedStats);
      expect(storageSize).toBeGreaterThan(0);
      expect(chunksSpy).not.toHaveBeenCalled();
      expect(rowidSpy).not.toHaveBeenCalled();
    } finally {
      chunksSpy.mockRestore();
      rowidSpy.mockRestore();
    }
  });
});
