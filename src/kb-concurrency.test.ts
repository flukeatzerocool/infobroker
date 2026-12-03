// @implements REQ-085
// REQ-085 stale-write: two handles over one store file must not silently
// overwrite one another. A handle that fell behind the store generation is
// refused with a typed error, and a re-opened handle writes normally.
import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteStore } from "./kb-sqlite.js";
import { KbStaleWriteError } from "./kb-store.js";
import type { KbChunk } from "./types.js";

function chunk(id: string): KbChunk {
  return {
    id,
    text: `content for ${id}`,
    embedding: [1, 0, 0],
    source_url: `https://example.com/${id}`,
    chunk_index: 0,
    title: id,
    provider: "test",
    collection: "default",
    source_type: "web_search",
    freshness_tier: "stable",
    ingested_at: Date.now(),
  };
}

function chunkIds(store: SqliteStore): string[] {
  return [...store.iterateChunks()].map((row) => row.id);
}

describe("knowledge-base write concurrency (REQ-085)", () => {
  // @implements REQ-085 stale-write
  it("refuses a stale write from a handle that fell behind (REQ-085 stale-write)", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-concurrency-"));
    try {
      const a = new SqliteStore(dir);
      a.init();
      const b = new SqliteStore(dir);
      b.init();

      a.insertChunks([chunk("c1")]);
      a.setMeta({ idf: { alpha: 1 }, docCount: 1 });

      expect(() => b.assertFreshWrite()).toThrow(KbStaleWriteError);
      expect(() => b.insertChunks([chunk("c2")])).toThrow(KbStaleWriteError);
      expect(() => b.setMeta({ idf: { gamma: 1 }, docCount: 1 })).toThrow(KbStaleWriteError);

      a.close();
      b.close();

      const c = new SqliteStore(dir);
      c.init();
      expect(chunkIds(c)).toEqual(["c1"]);
      expect(c.meta()).toEqual({ idf: { alpha: 1 }, docCount: 1 });
      c.close();
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("lets a re-opened handle write after an earlier handle advanced the store", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-concurrency-reopen-"));
    try {
      const a = new SqliteStore(dir);
      a.init();
      const b = new SqliteStore(dir);
      b.init();
      a.insertChunks([chunk("c1")]);
      a.close();
      b.close();

      const c = new SqliteStore(dir);
      c.init();
      c.insertChunks([chunk("c3")]);
      c.close();

      const d = new SqliteStore(dir);
      d.init();
      expect(chunkIds(d)).toEqual(["c1", "c3"]);
      d.close();
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});
