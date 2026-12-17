// @implements REQ-108 REQ-060a REQ-060b REQ-060c REQ-060d REQ-060e REQ-060f REQ-072 REQ-087 REQ-086
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { mkdtempSync, rmSync, existsSync, writeFileSync, readdirSync, readFileSync, openSync, readSync, writeSync, closeSync, statSync, mkdirSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testTmpDir } from "./lib/test-tmp.js";
import { DatabaseSync } from "node:sqlite";
import { KbStoreFormatError, SQLITE_FORMAT_VERSION, SqliteStore, probeStoreFile } from "./kb-sqlite.js";
import { SOURCE_SUMMARY_VERSION } from "./kb-source-index.js";
import { IDF_DELTA_COMPACT_TERMS, KbBackupError, KbIndexLockError } from "./kb-store.js";
import { decodeEmbedding } from "./embedding-codec.js";
import type { KbChunk } from "./types.js";
import {
  initKb,
  kbIngest,
  kbSearch,
  kbStats,
  kbList,
  kbGet,
  kbDelete,
  flushKbWrites,
  runMaintenance,
} from "./kb.js";
import type { KbConfig } from "./types.js";
import { isKbArchiveArtifact, isKbStoreArtifact } from "./kb-store.js";

const dir = testTmpDir("kb-sqlite-");

const cfg: KbConfig = {
  storage_path: dir,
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

beforeAll(() => initKb(cfg));

afterAll(() => {
  flushKbWrites();
  rmSync(dir, { recursive: true, force: true });
});

describe("KB artifact predicates (REQ-108)", () => {
  it("separates archives from live stores", () => {
    expect(isKbArchiveArtifact("vector-store.json.migrated-123")).toBe(true);
    expect(isKbArchiveArtifact("vector-store.corrupt-123.json")).toBe(true);
    expect(isKbArchiveArtifact("vector-store.pre-rollback-123.sqlite")).toBe(true);
    expect(isKbArchiveArtifact("vector-store.sqlite")).toBe(false);
    expect(isKbStoreArtifact("vector-store.sqlite")).toBe(true);
    expect(isKbStoreArtifact("vector-store.sqlite-wal")).toBe(true);
    expect(isKbStoreArtifact("vector-store.json")).toBe(true);
    expect(isKbStoreArtifact("unrelated.txt")).toBe(false);
  });

  it("keeps an encrypted corruption backup out of the plaintext-archive sweep", () => {
    // REQ-108 recovery names a possibly-ciphertext backup with the `.enc`
    // suffix; the plaintext sweep (REQ-084) must not reap it.
    expect(isKbArchiveArtifact("vector-store.corrupt-1234.sqlite")).toBe(true);
    expect(isKbArchiveArtifact("vector-store.corrupt-1234.sqlite-wal")).toBe(true);
    expect(isKbArchiveArtifact("vector-store.corrupt-1234.sqlite.enc")).toBe(false);
    expect(isKbArchiveArtifact("vector-store.corrupt-1234.sqlite.enc-wal")).toBe(false);
    expect(isKbArchiveArtifact("vector-store.pre-rollback-1234.sqlite.enc")).toBe(false);
    expect(isKbStoreArtifact("vector-store.pre-rollback-1234.sqlite.enc")).toBe(false);
    expect(isKbArchiveArtifact("vector-store.pre-rollback-1234.sqlite")).toBe(true);
    expect(isKbStoreArtifact("vector-store.pre-rollback-1234.sqlite")).toBe(true);
    // The timestamp is Date.now() digits so the plaintext form stays eligible.
    expect(/^vector-store\.corrupt-\d+\.sqlite$/.test(`vector-store.corrupt-${Date.now()}.sqlite`)).toBe(true);
  });
});

describe("SQLite knowledge base (REQ-108)", () => {
  it("ingests and retrieves chunks from the database", () => {
    kbIngest(
      "quantum computing error correction is a rapidly advancing field",
      "quantum",
      "https://example.com/quantum",
      "test"
    );
    expect(kbSearch("quantum error correction", 5)[0]?.source_url).toBe(
      "https://example.com/quantum"
    );
    expect(existsSync(join(dir, "vector-store.sqlite"))).toBe(true);
  });

  it("reports stats, list, and get from streamed rows", () => {
    kbIngest(
      "the history of ancient pottery in mesopotamia is long and varied",
      "pottery",
      "https://example.com/pottery",
      "test"
    );
    const stats = kbStats();
    expect(stats.chunk_count).toBeGreaterThanOrEqual(2);
    expect(stats.storage_size_bytes).toBeGreaterThan(0);
    const list = kbList();
    expect(list.map((e) => e.source_url)).toContain("https://example.com/pottery");
    expect(kbGet("https://example.com/pottery")?.title).toBe("pottery");
  });

  it("replaces a source without increasing the chunk count", () => {
    const before = kbStats().chunk_count;
    kbIngest("updated pottery text", "pottery", "https://example.com/pottery", "test");
    expect(kbStats().chunk_count).toBe(before);
    expect(kbGet("https://example.com/pottery")?.text).toContain("updated pottery");
  });

  it("returns identical results before and after the lexical prefilter is built", () => {
    for (let i = 0; i < 40; i++) {
      kbIngest(
        `alpha beta gamma document ${i} with shared lexical terms`,
        `doc ${i}`,
        `https://example.com/prefilter-${i}`,
        "test"
      );
    }
    const first = kbSearch("alpha beta", 10);
    expect(first.length).toBeGreaterThan(0);
    const second = kbSearch("alpha beta", 10);
    const rank = (rows: typeof first) => rows.map((r) => ({ url: r.source_url, score: r.score, title: r.title }));
    expect(rank(second)).toEqual(rank(first));
  });

  it("deletes by source and persists across re-init", () => {
    expect(kbDelete(undefined, "https://example.com/pottery")).toBeGreaterThan(0);
    initKb(cfg);
    expect(kbGet("https://example.com/pottery")).toBeNull();
    expect(kbSearch("quantum error correction", 5).length).toBeGreaterThan(0);
  });
});

describe("KB paged prefilter access (REQ-108)", () => {
  it("pages lightweight id/embedding rows in rowid order to a null cursor", () => {
    const pageDir = mkdtempSync(join(tmpdir(), "infobroker-kb-prefilter-page-"));
    const store = new SqliteStore(pageDir);
    try {
      store.init();
      const chunks: KbChunk[] = [];
      for (let i = 0; i < 11; i++) {
        chunks.push({
          ...fixtureChunk(`page-${i}`, `page content ${i}`),
          embedding: [i + 1, 0, 0],
        });
      }
      store.insertChunks(chunks);
      const expected = new Map(Array.from(store.iterateChunks(), (chunk) => [chunk.id, chunk.embedding]));
      const seen = new Set<string>();
      let afterRowid: number | null = null;
      let pages = 0;
      while (true) {
        const page = store.chunkPrefilterPage(afterRowid, 3);
        pages++;
        expect(page.items.length).toBeLessThanOrEqual(3);
        const pageIds = page.items.map((item) => item.id);
        expect(new Set(pageIds).size).toBe(pageIds.length);
        for (const item of page.items) {
          expect(seen.has(item.id)).toBe(false);
          seen.add(item.id);
          const dense = expected.get(item.id)!;
          expect(item.dims).toBe(dense.length);
          expect(Array.from(item.indices)).toEqual(
            dense.flatMap((value, index) => (value !== 0 ? [index] : []))
          );
          expect("text" in item).toBe(false);
        }
        if (page.nextRowid === null) break;
        if (afterRowid !== null) expect(page.nextRowid).toBeGreaterThan(afterRowid);
        afterRowid = page.nextRowid;
      }
      expect(pages).toBeGreaterThan(1);
      expect(seen).toEqual(new Set(expected.keys()));
    } finally {
      store.close();
      rmSync(pageDir, { recursive: true, force: true });
    }
  });

  it("skips a corrupt payload while advancing the cursor", () => {
    const pageDir = mkdtempSync(join(tmpdir(), "infobroker-kb-prefilter-corrupt-"));
    const store = new SqliteStore(pageDir);
    try {
      store.init();
      store.insertChunks([{ ...fixtureChunk("before", "before content"), embedding: [1, 0, 0] }]);
      store.flush();
      const raw = new DatabaseSync(store.path);
      try {
        raw
          .prepare("INSERT INTO chunks (id, ingested_at, encrypted, payload) VALUES (?, ?, ?, ?)")
          .run("corrupt-row", Date.now(), 0, Buffer.from("{not valid json"));
      } finally {
        raw.close();
      }
      store.insertChunks([{ ...fixtureChunk("after", "after content"), embedding: [3, 0, 0] }]);

      const first = store.chunkPrefilterPage(null, 2);
      expect(first.items.map((item) => item.id)).toEqual(["before"]);
      expect(first.nextRowid).not.toBeNull();
      const second = store.chunkPrefilterPage(first.nextRowid, 2);
      expect(second.items.map((item) => item.id)).toEqual(["after"]);
      expect(second.nextRowid).toBeNull();
    } finally {
      store.close();
      rmSync(pageDir, { recursive: true, force: true });
    }
  });
});

function readUserVersionAt(path: string): number {
  const header = Buffer.alloc(100);
  const fd = openSync(path, "r");
  try {
    readSync(fd, header, 0, 100, 0);
  } finally {
    closeSync(fd);
  }
  return header.readUInt32BE(60);
}

function fixtureChunk(id: string, text: string): KbChunk {
  return {
    id,
    text,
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

describe("SqliteStore nested write transactions (REQ-085, REQ-108)", () => {
  it("uses savepoints for nested writes and bumps generation once per outer transaction", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-savepoint-"));
    try {
      const store = new SqliteStore(dir);
      store.init();
      try {
        const startGeneration = store.generation();
        store.withWriteTransaction(() => {
          store.insertChunks([fixtureChunk("outer-1", "outer one")]);
          expect(() =>
            store.withWriteTransaction(() => {
              store.insertChunks([fixtureChunk("outer-2", "outer two")]);
              throw new Error("inner rollback");
            })
          ).toThrow("inner rollback");
          // The savepoint rolled back only the inner chunk; the outer write remains.
          store.assertFreshWrite();
          store.insertChunks([fixtureChunk("outer-3", "outer three")]);
        });
        expect(store.generation()).toBe(startGeneration + 1);
        const ids = [...store.iterateChunks()].map((chunk) => chunk.id).sort();
        expect(ids).toEqual(["outer-1", "outer-3"]);
        expect(store.readSourceDocument("https://example.com/outer-1", "default", "web_search")).not.toBeNull();
        expect(store.readSourceDocument("https://example.com/outer-2", "default", "web_search")).toBeNull();
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rolls back an outer transaction and preserves meta cache on failure", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-outer-rollback-"));
    try {
      const store = new SqliteStore(dir);
      store.init();
      try {
        const startGeneration = store.generation();
        const beforeMeta = store.meta();
        expect(() =>
          store.withWriteTransaction(() => {
            store.insertChunks([fixtureChunk("rolled-back", "must not persist")]);
            const next = { ...store.meta(), docCount: 999, idf: { ...store.meta().idf } };
            store.setMeta(next);
            throw new Error("outer rollback");
          })
        ).toThrow("outer rollback");
        expect(store.generation()).toBe(startGeneration);
        expect(store.meta()).toBe(beforeMeta);
        expect(store.chunkCount()).toBe(0);
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects a stale handle at the outer boundary and not inside its transaction", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-outer-stale-"));
    try {
      const first = new SqliteStore(dir);
      const second = new SqliteStore(dir);
      first.init();
      second.init();
      try {
        first.insertChunks([fixtureChunk("fresh-first", "first")]);
        expect(() => second.assertFreshWrite()).toThrow();
        expect(() =>
          second.withWriteTransaction(() => {
            second.insertChunks([fixtureChunk("stale-second", "second")]);
          })
        ).toThrow();
      } finally {
        first.close();
        second.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function createV1Store(
  target: string,
  chunks: KbChunk[],
  options: { userVersion?: number } = {}
): void {
  mkdirSync(target, { recursive: true, mode: 0o700 });
  const path = join(target, "vector-store.sqlite");
  if (existsSync(path)) rmSync(path);
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE chunks (
        id TEXT PRIMARY KEY,
        ingested_at INTEGER NOT NULL,
        encrypted INTEGER NOT NULL DEFAULT 0,
        payload BLOB NOT NULL
      );
      CREATE INDEX chunks_ingested ON chunks(ingested_at);
    `);
    db.prepare("INSERT INTO meta (key, value) VALUES ('generation', '0')").run();
    db.prepare(
      "INSERT INTO meta (key, value) VALUES ('model', 'signed-hash-tfidf')"
    ).run();
    const insert = db.prepare(
      "INSERT INTO chunks (id, ingested_at, encrypted, payload) VALUES (?, ?, 0, ?)"
    );
    for (const chunk of chunks) {
      insert.run(chunk.id, chunk.ingested_at, Buffer.from(JSON.stringify(chunk), "utf-8"));
    }
    db.exec(`PRAGMA user_version = ${options.userVersion ?? 1}`);
  } finally {
    db.close();
  }
}

describe("format v2 migration (REQ-108, REQ-085)", () => {
  it("migrates a plaintext v1 store with a pre-format backup and preserves exact vectors", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-migrate-plain-"));
    try {
      const chunks = [
        { ...fixtureChunk("v1-a", "legacy alpha"), embedding: [1.5, 0, -2.25] },
        { ...fixtureChunk("v1-b", "legacy beta"), embedding: [] },
      ];
      createV1Store(dir, chunks);
      writeFileSync(join(dir, "vector-store.pre-format-1.sqlite"), "older plaintext backup");
      writeFileSync(join(dir, "vector-store.pre-rollback-1.sqlite"), "older rollback");
      const store = new SqliteStore(dir, { journalMode: "DELETE" });
      store.init();
      try {
        expect(store.chunkCount()).toBe(2);
        const restored = [...store.iterateChunks()];
        const byId = new Map(restored.map((chunk) => [chunk.id, chunk]));
        expect(byId.get("v1-a")?.embedding).toEqual([1.5, 0, -2.25]);
        expect(byId.get("v1-b")?.embedding).toEqual([]);
        expect(store.events().some((event) => event.startsWith("Store format migrated from v1 to 2"))).toBe(true);
        expect(store.readSourceDocument("https://example.com/v1-a", "default", "web_search")?.chunk_count).toBe(1);
      } finally {
        store.close();
      }
      expect(readUserVersionAt(join(dir, "vector-store.sqlite"))).toBe(SQLITE_FORMAT_VERSION);
      const names = readdirSync(dir);
      const newBackups = names.filter(
        (name) => /^vector-store\.pre-format-\d+\.sqlite$/.test(name) && name !== "vector-store.pre-format-1.sqlite"
      );
      expect(newBackups).toHaveLength(1);
      expect(names).toContain("vector-store.pre-format-1.sqlite");
      const backupPath = join(dir, newBackups[0]!);
      expect(statSync(backupPath).mode & 0o777).toBe(0o600);
      expect(probeStoreFile(backupPath).state).toBe("ok");
      const check = new DatabaseSync(join(dir, "vector-store.sqlite"), { readOnly: true });
      try {
        const row = check.prepare("SELECT payload, embedding FROM chunks WHERE id = 'v1-a'").get() as {
          payload: Uint8Array;
          embedding: Uint8Array;
        };
        const payload = JSON.parse(Buffer.from(row.payload).toString("utf-8")) as Record<string, unknown>;
        expect("embedding" in payload).toBe(false);
        expect(decodeEmbedding(Buffer.from(row.embedding))).toEqual([1.5, 0, -2.25]);
      } finally {
        check.close();
      }
      // The pre-format backup itself migrates cleanly as a restore copy.
      const restoreDir = mkdtempSync(join(tmpdir(), "infobroker-kb-migrate-restore-"));
      try {
        mkdirSync(restoreDir, { recursive: true });
        writeFileSync(join(restoreDir, "vector-store.sqlite"), readFileSync(backupPath));
        const restored = new SqliteStore(restoreDir, { journalMode: "DELETE" });
        restored.init();
        expect(restored.chunkCount()).toBe(2);
        restored.close();
      } finally {
        rmSync(restoreDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("flushes the migrated format marker into the main header while the connection stays open in WAL mode", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-migrate-header-"));
    try {
      createV1Store(dir, [{ ...fixtureChunk("header-a", "header alpha"), embedding: [1, 0, 0] }]);
      const store = new SqliteStore(dir, { journalMode: "WAL" });
      store.init();
      try {
        const path = join(dir, "vector-store.sqlite");
        expect(readUserVersionAt(path)).toBe(SQLITE_FORMAT_VERSION);
        expect(store.events().some((event) => event.startsWith("Store format migrated from v1 to 2"))).toBe(true);
        // A copy carrying a newer header marker is refused by an old-style
        // header-only probe without modification.
        const copyDir = mkdtempSync(join(tmpdir(), "infobroker-kb-migrate-header-copy-"));
        try {
          const copy = join(copyDir, "vector-store.sqlite");
          writeFileSync(copy, readFileSync(path));
          const fd = openSync(copy, "r+");
          try {
            const marker = Buffer.alloc(4);
            marker.writeUInt32BE(SQLITE_FORMAT_VERSION + 1, 0);
            writeSync(fd, marker, 0, 4, 60);
          } finally {
            closeSync(fd);
          }
          const before = createHash("sha256").update(readFileSync(copy)).digest("hex");
          expect(readUserVersionAt(copy)).toBe(SQLITE_FORMAT_VERSION + 1);
          expect(probeStoreFile(copy)).toMatchObject({ state: "newer", marker: SQLITE_FORMAT_VERSION + 1 });
          expect(createHash("sha256").update(readFileSync(copy)).digest("hex")).toBe(before);
        } finally {
          rmSync(copyDir, { recursive: true, force: true });
        }
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("aborts before backup and store changes when free disk space is insufficient", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-migrate-space-fail-"));
    const path = join(dir, "vector-store.sqlite");
    try {
      createV1Store(dir, [{ ...fixtureChunk("space-v1", "space v1 content"), embedding: [1, 0, 0] }]);
      const store = new SqliteStore(dir, {
        journalMode: "DELETE",
        freeSpaceBytes: () => 1024,
      });
      let caught: unknown;
      try {
        store.init();
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(KbBackupError);
      expect((caught as KbBackupError).phase).toBe("pre_schema");
      expect((caught as Error).message).toMatch(/required \d+ bytes, free 1024 bytes/);
      expect(readdirSync(dir).filter((name) => /^vector-store\.pre-format-/.test(name))).toHaveLength(0);
      const check = new DatabaseSync(path, { readOnly: true });
      try {
        const cols = (check.prepare("PRAGMA table_info(chunks)").all() as Array<{ name: string }>).map(
          (row) => row.name
        );
        expect(cols).not.toContain("embedding");
        const version = check.prepare("PRAGMA user_version").get() as { user_version: number };
        expect(version.user_version).toBe(1);
        const rows = check.prepare("SELECT id, payload FROM chunks").all() as Array<{
          id: string;
          payload: Uint8Array;
        }>;
        expect(rows).toHaveLength(1);
        const payload = JSON.parse(Buffer.from(rows[0]!.payload).toString("utf-8")) as {
          text: string;
        };
        expect(payload.text).toBe("space v1 content");
      } finally {
        check.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("proceeds with migration when injected free space is sufficient and leaves one pre-format backup", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-migrate-space-ok-"));
    try {
      createV1Store(dir, [
        { ...fixtureChunk("space-ok-a", "space ok alpha"), embedding: [1, 0, 0] },
        { ...fixtureChunk("space-ok-b", "space ok beta"), embedding: [0, 1, 0] },
      ]);
      let seenDir: string | null = null;
      const store = new SqliteStore(dir, {
        journalMode: "WAL",
        freeSpaceBytes: (target) => {
          seenDir = target;
          return 1024 * 1024 * 1024;
        },
      });
      store.init();
      try {
        expect(seenDir).toBe(dir);
        expect(store.chunkCount()).toBe(2);
      } finally {
        store.close();
      }
      const names = readdirSync(dir);
      expect(names.filter((name) => /^vector-store\.pre-format-\d+\.sqlite$/.test(name))).toHaveLength(1);
      expect(names.filter((name) => /^vector-store\.pre-rollback-\d+\.sqlite$/.test(name))).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("migrates an empty v1 store with a backup", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-migrate-empty-"));
    try {
      createV1Store(dir, []);
      const store = new SqliteStore(dir, { journalMode: "DELETE" });
      store.init();
      try {
        expect(store.chunkCount()).toBe(0);
        expect(store.events().some((event) => event.startsWith("Store format migrated from v1 to 2"))).toBe(true);
      } finally {
        store.close();
      }
      expect(readUserVersionAt(join(dir, "vector-store.sqlite"))).toBe(SQLITE_FORMAT_VERSION);
      expect(readdirSync(dir).some((name) => /^vector-store\.pre-format-\d+\.sqlite$/.test(name))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("rolls back a failed migration intact and keeps the v1 schema and backup", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-migrate-fail-"));
    const path = join(dir, "vector-store.sqlite");
    try {
      createV1Store(dir, [{ ...fixtureChunk("good", "good content"), embedding: [1, 0, 0] }]);
      const raw = new DatabaseSync(path);
      raw.prepare("UPDATE chunks SET payload = ? WHERE id = 'good'").run(Buffer.from("not json", "utf-8"));
      raw.close();
      const store = new SqliteStore(dir, { journalMode: "DELETE" });
      expect(() => store.init()).toThrow(/could not be decoded during format migration/);
      const check = new DatabaseSync(path, { readOnly: true });
      try {
        const cols = (check.prepare("PRAGMA table_info(chunks)").all() as Array<{ name: string }>).map(
          (row) => row.name
        );
        expect(cols).not.toContain("embedding");
        const version = check.prepare("PRAGMA user_version").get() as { user_version: number };
        expect(version.user_version).toBe(1);
      } finally {
        check.close();
      }
      expect(existsSync(join(dir, "vector-store.sqlite.index-lock"))).toBe(false);
      const backups = readdirSync(dir).filter((name) => /^vector-store\.pre-format-\d+\.sqlite$/.test(name));
      expect(backups).toHaveLength(1);
      expect(probeStoreFile(join(dir, backups[0]!)).state).toBe("ok");
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("aborts migration on backup failure without changing the v1 store", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-migrate-backup-fail-"));
    const path = join(dir, "vector-store.sqlite");
    try {
      createV1Store(dir, [fixtureChunk("v1", "v1 content")]);
      const store = new SqliteStore(dir, {
        journalMode: "DELETE",
        backupWriter: () => {
          throw new Error("disk full");
        },
      });
      expect(() => store.init()).toThrow(KbBackupError);
      const check = new DatabaseSync(path, { readOnly: true });
      try {
        const cols = (check.prepare("PRAGMA table_info(chunks)").all() as Array<{ name: string }>).map(
          (row) => row.name
        );
        expect(cols).not.toContain("embedding");
        const version = check.prepare("PRAGMA user_version").get() as { user_version: number };
        expect(version.user_version).toBe(1);
      } finally {
        check.close();
      }
      expect(existsSync(join(dir, "vector-store.sqlite.index-lock"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});

describe("IDF delta, compaction, and transactional metadata (REQ-108, REQ-085)", () => {
  function rawMeta(path: string, key: string): string | null {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as
        | { value: string }
        | undefined;
      return row?.value ?? null;
    } finally {
      db.close();
    }
  }

  it("merges absolute delta overrides and tombstones and rejects both meta arguments", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-delta-"));
    try {
      const store = new SqliteStore(dir);
      store.init();
      try {
        expect(() =>
          store.insertChunks(
            [fixtureChunk("a", "alpha beta")],
            { idf: { alpha: 1 }, docCount: 1 },
            { docCount: 1, idf: { alpha: 1 } }
          )
        ).toThrow(/mutually exclusive/);
        store.insertChunks(
          [fixtureChunk("a", "alpha beta")],
          undefined,
          { docCount: 1, idf: { alpha: 1, beta: 1 } }
        );
        expect(store.meta()).toMatchObject({ docCount: 1, idf: { alpha: 1, beta: 1 } });
        expect(rawMeta(store.path, "idf")).toBe("{}");
        store.insertChunks(
          [fixtureChunk("b", "alpha gamma")],
          undefined,
          { docCount: 2, idf: { alpha: 2, beta: null, gamma: 1 } }
        );
        expect(store.meta().docCount).toBe(2);
        expect(store.meta().idf["alpha"]).toBe(2);
        expect(store.meta().idf["beta"]).toBeUndefined();
        expect(store.meta().idf["gamma"]).toBe(1);
        const persisted = JSON.parse(rawMeta(store.path, "idf_delta")!) as Record<
          string,
          number | null
        >;
        expect(persisted["alpha"]).toBe(2);
        expect(persisted["beta"]).toBeNull();
        expect(persisted["gamma"]).toBe(1);

        // A full writer folds everything into idf and clears the delta row.
        store.setMeta({ idf: { manual: 1 }, docCount: 9, model: "signed-hash-tfidf" });
        expect(rawMeta(store.path, "idf_delta")).toBeNull();
        expect(JSON.parse(rawMeta(store.path, "idf")!)).toEqual({ manual: 1 });
        expect(store.meta()).toEqual({ idf: { manual: 1 }, docCount: 9, model: "signed-hash-tfidf" });
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("compacts cumulatively at the threshold and compacts on flush", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-delta-compact-"));
    try {
      const store = new SqliteStore(dir);
      store.init();
      try {
        const first: Record<string, number> = {};
        for (let i = 0; i < IDF_DELTA_COMPACT_TERMS - 1; i++) first[`t${i}`] = 1;
        store.insertChunks([], undefined, { docCount: 1, idf: first });
        expect(rawMeta(store.path, "idf_delta")).not.toBeNull();
        expect(Object.keys(JSON.parse(rawMeta(store.path, "idf_delta")!) as object)).toHaveLength(
          IDF_DELTA_COMPACT_TERMS - 1
        );
        store.insertChunks([], undefined, {
          docCount: 2,
          idf: { extra: 1, t0: null },
        });
        expect(rawMeta(store.path, "idf_delta")).toBeNull();
        const full = JSON.parse(rawMeta(store.path, "idf")!) as Record<string, number>;
        expect(Object.keys(full)).toHaveLength(IDF_DELTA_COMPACT_TERMS - 1);
        expect(full["t0"]).toBeUndefined();
        expect(full["extra"]).toBe(1);
        expect(store.meta().idf["extra"]).toBe(1);

        const flushTerms: Record<string, number> = {};
        for (let i = 0; i < IDF_DELTA_COMPACT_TERMS; i++) flushTerms[`u${i}`] = 1;
        store.insertChunks([], undefined, { docCount: 3, idf: flushTerms });
        expect(rawMeta(store.path, "idf_delta")).toBeNull();
        expect(JSON.parse(rawMeta(store.path, "idf")!)["u0"]).toBe(1);
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("flags corrupt idf_delta metadata and repairs it with a full write", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-delta-corrupt-"));
    const path = join(dir, "vector-store.sqlite");
    try {
      const seed = new SqliteStore(dir);
      seed.init();
      seed.insertChunks([fixtureChunk("c", "content")], undefined, {
        docCount: 1,
        idf: { content: 1 },
      });
      seed.close();
      const raw = new DatabaseSync(path);
      raw.prepare("UPDATE meta SET value = ? WHERE key = 'idf_delta'").run('{"bad":"value"}');
      raw.close();
      const reopened = new SqliteStore(dir);
      reopened.init();
      try {
        expect(reopened.meta().idf["content"]).toBeUndefined();
        expect(reopened.takeMetaCorruption()?.key).toBe("idf_delta");
        reopened.setMeta({ idf: { content: 1 }, docCount: 1 });
        expect(rawMeta(path, "idf_delta")).toBeNull();
        expect(reopened.meta().idf).toEqual({ content: 1 });
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rolls back delta writes and meta cache when an outer transaction fails", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-delta-rollback-"));
    try {
      const store = new SqliteStore(dir);
      store.init();
      try {
        const before = store.meta();
        const generation = store.generation();
        expect(() =>
          store.withWriteTransaction(() => {
            store.insertChunks([fixtureChunk("rolled", "rolled content")], undefined, {
              docCount: 1,
              idf: { rolled: 1 },
            });
            throw new Error("outer rollback");
          })
        ).toThrow("outer rollback");
        expect(store.meta()).toEqual(before);
        expect(store.generation()).toBe(generation);
        expect(store.chunkCount()).toBe(0);
        expect(rawMeta(store.path, "idf_delta")).toBeNull();
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps delete delta atomic when the builder fails and applies it on success", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-delete-delta-"));
    try {
      const store = new SqliteStore(dir);
      store.init();
      try {
        store.insertChunks([fixtureChunk("d1", "delete alpha")], undefined, {
          docCount: 1,
          idf: { delete: 1, alpha: 1 },
        });
        const beforeMeta = structuredClone(store.meta());
        const beforeGeneration = store.generation();
        store.insertChunks([fixtureChunk("d2", "delete beta")], undefined, {
          docCount: 2,
          idf: { delete: 2, alpha: 1, beta: 1 },
        });
        const afterPrepMeta = structuredClone(store.meta());
        const afterPrepGeneration = store.generation();
        // Re-open the first state by deleting d2 atomically below; then prove
        // a throwing builder leaves chunks and metadata intact.
        expect(() =>
          store.deleteChunksByIds(["d1"], undefined, {
            metaDeltaBuilder: () => {
              throw new Error("builder failed");
            },
          })
        ).toThrow("builder failed");
        expect(store.chunkCount()).toBe(2);
        expect(store.meta()).toEqual(afterPrepMeta);
        expect(store.generation()).toBe(afterPrepGeneration);
        expect(beforeMeta.docCount).toBe(1);
        expect(beforeGeneration).toBe(1);
        const removed = store.deleteChunksByIds(["d1"], undefined, {
          metaDeltaBuilder: (matched) => ({
            docCount: store.meta().docCount - matched.length,
            idf: { delete: 1, alpha: null },
          }),
        });
        expect(removed.map((chunk) => chunk.id)).toEqual(["d1"]);
        expect(store.chunkCount()).toBe(1);
        expect(store.meta().docCount).toBe(1);
        expect(store.meta().idf["delete"]).toBe(1);
        expect(store.meta().idf["alpha"]).toBeUndefined();
        expect(store.meta().idf["beta"]).toBe(1);
        expect(() =>
          store.deleteChunksByIds(
            ["d2"],
            { idf: {}, docCount: 0 },
            { metaDeltaBuilder: () => ({ idf: {}, docCount: 0 }) }
          )
        ).toThrow(/mutually exclusive/);
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("writes manual ingest/replace/delete through delta rather than full setMeta", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-manual-delta-"));
    const localCfg: KbConfig = { ...cfg, storage_path: dir };
    try {
      initKb(localCfg);
      const setMetaSpy = vi.spyOn(SqliteStore.prototype, "setMeta");
      kbIngest("manual delta alpha content", "manual", "https://example.com/manual-delta", "test");
      kbIngest("manual delta beta replacement", "manual", "https://example.com/manual-delta", "test");
      expect(kbSearch("manual delta beta", 5)[0]?.source_url).toBe(
        "https://example.com/manual-delta"
      );
      expect(setMetaSpy).not.toHaveBeenCalled();
      expect(rawMeta(join(dir, "vector-store.sqlite"), "idf_delta")).not.toBeNull();
      expect(kbDelete(undefined, "https://example.com/manual-delta")).toBe(1);
      expect(setMetaSpy).not.toHaveBeenCalled();
      expect(kbStats().chunk_count).toBe(0);
      setMetaSpy.mockRestore();
    } finally {
      vi.restoreAllMocks();
      initKb(cfg);
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});

describe("Scoped chunk ordering and indexed maintenance (REQ-108, REQ-066)", () => {
  it("keeps global (ingested_at,rowid) order for >400 ids across json_each and temp-table fallback", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-order-"));
    try {
      const store = new SqliteStore(dir);
      store.init();
      try {
        const chunks: KbChunk[] = [];
        for (let i = 0; i < 450; i++) {
          chunks.push({
            ...fixtureChunk(`order-${i}`, `order content ${i}`),
            collection: i % 3 === 0 ? "col-a" : "col-b",
            source_type: i % 2 === 0 ? "type-a" : "type-b",
            ingested_at: 5000 - (i % 7),
          });
        }
        store.insertChunks(chunks);
        const all = [...store.iterateChunks()];
        const expectedOrder = all
          .filter((chunk) => chunk.collection === "col-a")
          .map((chunk) => chunk.id);
        const candidateIds = [...expectedOrder].reverse();
        const scoped = [...store.iterateChunksByIdsInScope(candidateIds, "col-a")].map(
          (chunk) => chunk.id
        );
        expect(scoped).toEqual(expectedOrder);
        const byIds = [...store.iterateChunksByIds(candidateIds)].map((chunk) => chunk.id);
        const idSet = new Set(candidateIds);
        expect(byIds).toEqual(all.filter((chunk) => idSet.has(chunk.id)).map((chunk) => chunk.id));
        expect([...store.iterateChunksByScope("col-a", "type-b")].map((chunk) => chunk.id)).toEqual(
          all
            .filter((chunk) => chunk.collection === "col-a" && chunk.source_type === "type-b")
            .map((chunk) => chunk.id)
        );
        // Force the temp-table fallback path and verify the same global order.
        (store as unknown as { jsonEachAvailable: boolean | null }).jsonEachAvailable = false;
        expect(
          [...store.iterateChunksByIdsInScope(candidateIds, "col-a")].map((chunk) => chunk.id)
        ).toEqual(expectedOrder);
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("serves scoped searches from scoped SQL and decodes only matching rows", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-scoped-search-"));
    const localCfg: KbConfig = { ...cfg, storage_path: dir };
    try {
      initKb(localCfg);
      for (let i = 0; i < 12; i++) {
        kbIngest(
          `scoped search alpha document ${i}`,
          `scoped ${i}`,
          `https://example.com/scope-${i}`,
          "test",
          i < 2 ? "wanted" : "other"
        );
      }
      const decodeSpy = vi.spyOn(
        SqliteStore.prototype as unknown as {
          decodeSelectedChunk: (row: Record<string, unknown>) => unknown;
        },
        "decodeSelectedChunk"
      );
      const rows = kbSearch("scoped search alpha", 10, "wanted");
      expect(rows.length).toBe(2);
      expect(rows.every((row) => row.collection === "wanted")).toBe(true);
      expect(decodeSpy.mock.calls.length).toBeLessThanOrEqual(2);
      decodeSpy.mockRestore();
    } finally {
      vi.restoreAllMocks();
      initKb(cfg);
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("runs indexed maintenance without decoding chunks when nothing is expired", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-maint-zero-"));
    const localCfg: KbConfig = { ...cfg, storage_path: dir };
    try {
      initKb(localCfg);
      kbIngest("maintenance alpha stable content", "maint", "https://example.com/maint", "test");
      const before = kbStats().chunk_count;
      const chunkDecode = vi.spyOn(
        SqliteStore.prototype as unknown as {
          decodeSelectedChunk: (row: Record<string, unknown>) => unknown;
        },
        "decodeSelectedChunk"
      );
      const fullScan = vi.spyOn(SqliteStore.prototype, "iterateChunksWithRowid");
      runMaintenance();
      expect(kbStats().chunk_count).toBe(before);
      expect(fullScan).not.toHaveBeenCalled();
      expect(chunkDecode).not.toHaveBeenCalled();
      chunkDecode.mockRestore();
      fullScan.mockRestore();
    } finally {
      vi.restoreAllMocks();
      initKb(cfg);
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});

describe("Encryption transition atomicity (REQ-086)", () => {
  it("aborts on an undecodable row and keeps the store unchanged", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-reseal-"));
    try {
      const seedStore = new SqliteStore(dir);
      seedStore.init();
      seedStore.insertChunks([fixtureChunk("c1", "content that must survive")]);
      seedStore.close();

      const path = join(dir, "vector-store.sqlite");
      const db = new DatabaseSync(path);
      db.prepare("UPDATE chunks SET payload = ? WHERE id = 'c1'").run(Buffer.from("not a sealed row", "utf-8"));
      db.close();

      const key = { kind: "raw" as const, dek: randomBytes(32) };
      const opened = new SqliteStore(dir);
      opened.init();
      expect(() => opened.enableEncryption(key)).toThrow(/could not be decoded/);
      expect(opened.format()).toBe("plaintext");
      opened.close();

      const check = new DatabaseSync(path, { readOnly: true });
      try {
        const row = check.prepare("SELECT COUNT(*) AS n FROM chunks").get() as { n: number };
        expect(row.n).toBe(1);
        const marker = check.prepare("SELECT value FROM meta WHERE key = 'encryption'").get() as
          | { value: string }
          | undefined;
        expect(marker?.value ?? "0").toBe("0");
      } finally {
        check.close();
      }

      // The store still opens; no key state drifted.
      const reopened = new SqliteStore(dir);
      reopened.init();
      expect(reopened.format()).toBe("plaintext");
      reopened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});

describe("Fitted-model statistics (REQ-072)", () => {
  it("does not drift when a source URL is replaced", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-idf-"));
    try {
      initKb({ ...cfg, storage_path: dir });
      kbIngest("alpha uniquetermone content", "drift", "https://example.com/drift", "test");
      kbIngest("beta uniquetermtwo content", "drift", "https://example.com/drift", "test");
      flushKbWrites();

      const store = new SqliteStore(dir);
      store.init();
      const meta = store.meta();
      expect(meta.docCount).toBe(1);
      expect(meta.idf["alpha"]).toBeUndefined();
      expect(meta.idf["beta"]).toBe(1);
      store.close();
    } finally {
      initKb(cfg);
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});

describe("encrypted archive cleanup (REQ-084, REQ-085)", () => {
  it("removes plaintext archives on encrypted open but spares a protected migration source", () => {
    const archiveDir = mkdtempSync(join(tmpdir(), "infobroker-kb-archive-"));
    try {
      const key = { kind: "raw" as const, dek: randomBytes(32) };
      const store = new SqliteStore(archiveDir);
      store.init();
      store.enableEncryption(key);
      store.close();

      writeFileSync(join(archiveDir, "vector-store.json.migrated-1"), "plaintext archive");
      const reopened = new SqliteStore(archiveDir, { secret: key });
      reopened.init();
      reopened.close();
      expect(existsSync(join(archiveDir, "vector-store.json.migrated-1"))).toBe(false);

      writeFileSync(join(archiveDir, "vector-store.json"), "migration source");
      writeFileSync(join(archiveDir, "vector-store.json.migrated-2"), "plaintext archive");
      const guarded = new SqliteStore(archiveDir, {
        secret: key,
        protectedLegacyPath: join(archiveDir, "vector-store.json"),
      });
      guarded.init();
      guarded.close();
      expect(existsSync(join(archiveDir, "vector-store.json"))).toBe(true);
      expect(existsSync(join(archiveDir, "vector-store.json.migrated-2"))).toBe(false);
    } finally {
      rmSync(archiveDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});

function makePreUpgradeStore(target: string): void {
  const store = new SqliteStore(target);
  store.init();
  store.insertChunks([fixtureChunk("old1", "old content that must gain an index")]);
  store.close();
  const db = new DatabaseSync(join(target, "vector-store.sqlite"));
  db.exec("DROP TABLE source_documents");
  db.exec("DROP TABLE source_chunks");
  db.prepare("DELETE FROM meta WHERE key IN ('source_index_state','source_index_generation')").run();
  db.close();
}

describe("source-index rebuild, backup, and locking (REQ-064, REQ-108)", () => {
  it("rebuilds a pre-upgrade store with a verified backup, retention, and events", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-rebuild-"));
    try {
      makePreUpgradeStore(dir);
      writeFileSync(join(dir, "vector-store.pre-rollback-1.sqlite"), "old backup one");
      writeFileSync(join(dir, "vector-store.pre-rollback-2.sqlite"), "old backup two");
      writeFileSync(join(dir, "vector-store.pre-rollback-3.sqlite.enc"), "sealed backup");
      const store = new SqliteStore(dir);
      store.init();
      try {
        const summary = store.readSourceDocument(
          "https://example.com/old1",
          "default",
          "web_search"
        );
        expect(summary?.title).toBe("old1");
        expect(store.chunkCount()).toBe(1);
        const events = store.events();
        expect(events.some((event) => event.startsWith("Source index backup at "))).toBe(true);
        expect(
          events.some((event) => /Source index rebuild completed at .*: 1 documents indexed/.test(event))
        ).toBe(true);
      } finally {
        store.close();
      }
      const names = readdirSync(dir).sort();
      expect(names.filter((name) => /^vector-store\.pre-rollback-\d+\.sqlite$/.test(name))).toHaveLength(1);
      expect(names).toContain("vector-store.pre-rollback-3.sqlite.enc");
      const backup = names.find((name) => /^vector-store\.pre-rollback-\d+\.sqlite$/.test(name))!;
      expect(statSync(join(dir, backup)).mode & 0o777).toBe(0o600);
      expect(probeStoreFile(join(dir, backup)).state).toBe("ok");
      // Reopening the rebuilt store does not rebuild or back up again.
      const reopened = new SqliteStore(dir);
      reopened.init();
      reopened.close();
      expect(readdirSync(dir).filter((name) => /^vector-store\.pre-rollback-\d+\.sqlite$/.test(name))).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("rebuilds when an older build advances the generation without the marker", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-generation-"));
    try {
      const store = new SqliteStore(dir, { journalMode: "DELETE" });
      store.init();
      store.insertChunks([fixtureChunk("gen1", "content from before an old-build write")]);
      store.close();
      const path = join(dir, "vector-store.sqlite");
      const raw = new DatabaseSync(path);
      const before = raw.prepare("SELECT value FROM meta WHERE key = 'generation'").get() as { value: string };
      raw.prepare("UPDATE meta SET value = ? WHERE key = 'generation'").run(String(Number(before.value) + 1));
      raw.close();
      const reopened = new SqliteStore(dir, { journalMode: "DELETE" });
      reopened.init();
      expect(reopened.readSourceDocument("https://example.com/gen1", "default", "web_search")?.title).toBe("gen1");
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        const gen = db.prepare("SELECT value FROM meta WHERE key = 'generation'").get() as { value: string };
        const marker = db.prepare("SELECT value FROM meta WHERE key = 'source_index_generation'").get() as { value: string };
        expect(marker.value).toBe(gen.value);
      } finally {
        db.close();
      }
      expect(reopened.events().some((event) => event.startsWith("Source index rebuild completed"))).toBe(true);
      reopened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("backs up and rebuilds when the summary version marker is missing or stale", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-summary-version-"));
    const path = join(dir, "vector-store.sqlite");
    try {
      const seeded = new SqliteStore(dir, { journalMode: "DELETE" });
      seeded.init();
      seeded.insertChunks([
        {
          ...fixtureChunk("old1", "old summary content one"),
          source_url: "https://example.com/old",
          chunk_index: 0,
          title: "Old Doc",
          ingested_at: 1000,
          freshness_tier: "recent",
        },
        {
          ...fixtureChunk("old2", "old summary content two"),
          source_url: "https://example.com/old",
          chunk_index: 1,
          title: "Old Doc",
          ingested_at: 2000,
          freshness_tier: "evergreen",
        },
      ]);
      seeded.close();

      const raw = new DatabaseSync(path);
      const oldPayload = {
        source_url: "https://example.com/old",
        collection: "default",
        source_type: "web_search",
        title: "Old Doc",
        chunk_text_prefix: "old summary content one",
        body_prefix: "old summary content one",
      };
      raw
        .prepare("UPDATE source_documents SET payload = ? WHERE source_key = ?")
        .run(
          Buffer.from(JSON.stringify(oldPayload), "utf-8"),
          createHash("sha256").update("https://example.com/old").digest("hex")
        );
      raw.prepare("DELETE FROM meta WHERE key = 'source_index_summary_version'").run();
      raw.close();

      const reopened = new SqliteStore(dir, { journalMode: "DELETE" });
      reopened.init();
      try {
        const summary = reopened.readSourceDocument(
          "https://example.com/old",
          "default",
          "web_search"
        )!;
        expect(summary.version).toBe(SOURCE_SUMMARY_VERSION);
        expect(summary.chunk_count).toBe(2);
        expect(summary.last_ingested_at).toBe(2000);
        expect(summary.freshness_tier).toBe("recent");
        expect(summary.title).toBe("Old Doc");
        expect(summary.first_ingested_at).toBe(1000);
        expect(summary.first_chunk_order).toBe(1);
        const events = reopened.events();
        expect(events.filter((event) => event.startsWith("Source index backup at "))).toHaveLength(1);
        expect(
          events.filter((event) => /Source index rebuild completed at .*: 1 documents indexed/.test(event))
        ).toHaveLength(1);

        const check = new DatabaseSync(path, { readOnly: true });
        try {
          const marker = check
            .prepare("SELECT value FROM meta WHERE key = 'source_index_summary_version'")
            .get() as { value: string };
          expect(marker.value).toBe(String(SOURCE_SUMMARY_VERSION));
        } finally {
          check.close();
        }

        const backupsBefore = readdirSync(dir).filter((name) =>
          /^vector-store\.pre-rollback-\d+\.sqlite$/.test(name)
        );
        expect(backupsBefore).toHaveLength(1);
        const backup = join(dir, backupsBefore[0]!);
        expect(statSync(backup).mode & 0o777).toBe(0o600);
        expect(probeStoreFile(backup).state).toBe("ok");
        reopened.close();

        const second = new SqliteStore(dir, { journalMode: "DELETE" });
        second.init();
        try {
          const secondEvents = second.events();
          expect(
            secondEvents.filter((event) => event.startsWith("Source index backup at "))
          ).toHaveLength(1);
          expect(
            secondEvents.filter((event) =>
              /Source index rebuild completed at .*: 1 documents indexed/.test(event)
            )
          ).toHaveLength(1);
          expect(
            readdirSync(dir).filter((name) => /^vector-store\.pre-rollback-\d+\.sqlite$/.test(name))
          ).toHaveLength(1);
        } finally {
          second.close();
        }
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("aborts pre-schema on backup failure without touching schema, markers, or the lock", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-backup-fail-"));
    try {
      makePreUpgradeStore(dir);
      const lockPath = join(dir, "vector-store.sqlite.index-lock");
      let lockHeld = false;
      const store = new SqliteStore(dir, {
        lockSleep: () => {},
        backupWriter: () => {
          lockHeld = existsSync(lockPath);
          throw new Error("disk full");
        },
      });
      let caught: unknown;
      try {
        store.init();
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(KbBackupError);
      expect((caught as KbBackupError).phase).toBe("pre_schema");
      expect((caught as KbBackupError).message).toBe("backup failed: disk full");
      expect(lockHeld).toBe(true);
      expect(existsSync(lockPath)).toBe(false);
      const db = new DatabaseSync(join(dir, "vector-store.sqlite"), { readOnly: true });
      try {
        const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((row) => row.name);
        expect(tables).not.toContain("source_documents");
        expect(tables).not.toContain("source_chunks");
        const state = db.prepare("SELECT value FROM meta WHERE key = 'source_index_state'").get() as { value: string } | undefined;
        expect(state).toBeUndefined();
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("reports empty, corrupt, and existing-destination backup failures", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-backup-modes-"));
    try {
      makePreUpgradeStore(dir);
      const empty = new SqliteStore(dir, {
        backupWriter: (_db, _src, dest) => writeFileSync(dest, Buffer.alloc(0)),
      });
      expect(() => empty.init()).toThrowError(/backup is empty/);

      makePreUpgradeStore(dir);
      const corrupt = new SqliteStore(dir, {
        backupWriter: (_db, _src, dest) => writeFileSync(dest, "not a sqlite database"),
      });
      let corruptError: unknown;
      try {
        corrupt.init();
      } catch (e) {
        corruptError = e;
      }
      expect(corruptError).toBeInstanceOf(KbBackupError);
      expect((corruptError as KbBackupError).message).toBe("backup integrity check failed");

      makePreUpgradeStore(dir);
      const fixedNow = 1234567890000;
      const nowSpy = vi.spyOn(Date, "now").mockReturnValue(fixedNow);
      try {
        writeFileSync(join(dir, `vector-store.pre-rollback-${fixedNow}.sqlite`), "occupied");
        const existing = new SqliteStore(dir);
        let existingError: unknown;
        try {
          existing.init();
        } catch (e) {
          existingError = e;
        }
        expect(existingError).toBeInstanceOf(KbBackupError);
        expect((existingError as KbBackupError).message).toContain("backup destination already exists:");
      } finally {
        nowSpy.mockRestore();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("waits out, times out, and recovers stale or invalid rebuild locks", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-lock-"));
    const lockPath = join(dir, "vector-store.sqlite.index-lock");
    try {
      const seed = new SqliteStore(dir);
      seed.init();
      seed.close();

      writeFileSync(lockPath, JSON.stringify({ pid: process.pid, startedAt: 1 }));
      const sleeps: number[] = [];
      const blocked = new SqliteStore(dir, {
        lockSleep: (ms) => sleeps.push(ms),
      });
      expect(() => blocked.init()).toThrow(KbIndexLockError);
      expect(sleeps.length).toBeGreaterThan(0);
      expect(existsSync(lockPath)).toBe(true);
      rmSync(lockPath);

      // Stale dead pid is taken over and released.
      writeFileSync(lockPath, JSON.stringify({ pid: 2147483647, startedAt: 1 }));
      const takeover = new SqliteStore(dir, { lockSleep: () => {} });
      takeover.init();
      takeover.close();
      expect(existsSync(lockPath)).toBe(false);

      // Invalid content is recovered once after the short sleep.
      writeFileSync(lockPath, "not-json");
      const invalid = new SqliteStore(dir, { lockSleep: () => {} });
      invalid.init();
      invalid.close();
      expect(existsSync(lockPath)).toBe(false);

      // Sequential startups still work after cleanup.
      const next = new SqliteStore(dir, { lockSleep: () => {} });
      next.init();
      next.close();
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("reports an unlink failure while clearing the index lock", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-lock-unlink-"));
    const lockPath = join(dir, "vector-store.sqlite.index-lock");
    try {
      const seed = new SqliteStore(dir);
      seed.init();
      seed.close();
      writeFileSync(join(dir, "keep.txt"), "x");
      // A directory at the lock path is unreadable as a lock and cannot be unlinked.
      mkdirSync(lockPath);
      const store = new SqliteStore(dir, { lockSleep: () => {} });
      expect(() => store.init()).toThrowError(/index lock could not be cleared/);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});

describe("store format marker and classification (REQ-085, REQ-108)", () => {
  function snapshotStoreDir(dir: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const name of readdirSync(dir).filter((entry) => entry.startsWith("vector-store.sqlite")).sort()) {
      out[name] = createHash("sha256").update(readFileSync(join(dir, name))).digest("hex");
    }
    return out;
  }

  function readUserVersion(path: string): number {
    const header = Buffer.alloc(100);
    const fd = openSync(path, "r");
    try {
      readSync(fd, header, 0, 100, 0);
    } finally {
      closeSync(fd);
    }
    return header.readUInt32BE(60);
  }

  it("applies the benchmarked 16 MiB cache default while honoring pragma overrides (D-177 follow-up)", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-cache-default-"));
    try {
      const store = new SqliteStore(dir);
      store.init();
      try {
        const db = (store as unknown as { db: DatabaseSync }).db;
        const row = db.prepare("PRAGMA cache_size").get() as Record<string, unknown>;
        expect(Number(row["cache_size"] ?? Object.values(row)[0])).toBe(-16384);
      } finally {
        store.close();
      }
      const override = new SqliteStore(dir, { pragmas: { cacheSizeKib: 32000 } });
      override.init();
      try {
        const db = (override as unknown as { db: DatabaseSync }).db;
        const row = db.prepare("PRAGMA cache_size").get() as Record<string, unknown>;
        expect(Number(row["cache_size"] ?? Object.values(row)[0])).toBe(-32000);
      } finally {
        override.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("classifies a missing and a zero-byte file as new", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-probe-new-"));
    try {
      expect(probeStoreFile(join(dir, "vector-store.sqlite")).state).toBe("new");
      writeFileSync(join(dir, "vector-store.sqlite"), "");
      expect(probeStoreFile(join(dir, "vector-store.sqlite")).state).toBe("new");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("writes the marker on creation and migrates a pre-marker store to the current format", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-marker-"));
    const path = join(dir, "vector-store.sqlite");
    try {
      const store = new SqliteStore(dir, { journalMode: "DELETE" });
      store.init();
      store.appendEvent("marked");
      store.close();
      expect(readUserVersion(path)).toBe(SQLITE_FORMAT_VERSION);

      const raw = new DatabaseSync(path);
      raw.exec("PRAGMA user_version = 0");
      raw.close();
      const reopened = new SqliteStore(dir, { journalMode: "DELETE" });
      reopened.init();
      const events = reopened.events();
      expect(events[0]).toBe("marked");
      expect(events.some((event) => event.startsWith("Store format migrated from v1 to 2"))).toBe(true);
      reopened.close();
      expect(readUserVersion(path)).toBe(SQLITE_FORMAT_VERSION);
      expect(
        readdirSync(dir).some((name) => /^vector-store\.pre-format-\d+\.sqlite$/.test(name))
      ).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a newer store without touching the directory", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-newer-"));
    const path = join(dir, "vector-store.sqlite");
    try {
      const store = new SqliteStore(dir, { journalMode: "DELETE" });
      store.init();
      store.close();
      const raw = new DatabaseSync(path);
      raw.exec(`PRAGMA user_version = ${SQLITE_FORMAT_VERSION + 1}`);
      raw.close();

      const before = snapshotStoreDir(dir);
      expect(() => new SqliteStore(dir).init()).toThrow(KbStoreFormatError);
      try {
        new SqliteStore(dir).init();
      } catch (e) {
        expect((e as KbStoreFormatError).code).toBe("kb_store_newer_format");
      }
      expect(snapshotStoreDir(dir)).toEqual(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("classifies a non-SQLite file as unrecognized and a truncated header as corrupt", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-probe-bad-"));
    const path = join(dir, "vector-store.sqlite");
    try {
      writeFileSync(path, "this is not a sqlite database at all");
      expect(probeStoreFile(path).state).toBe("unrecognized");
      writeFileSync(path, Buffer.concat([Buffer.from("SQLite format 3\0", "binary"), Buffer.alloc(20)]));
      expect(probeStoreFile(path).state).toBe("corrupt");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("removes a sidecar its own read-only probe created when the store is locked", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-probe-locked-"));
    const path = join(dir, "vector-store.sqlite");
    try {
      const store = new SqliteStore(dir, { journalMode: "WAL" });
      store.init();
      store.close();
      const before = readdirSync(dir).sort();
      const busy = Object.assign(new Error("database is locked"), { code: "ERR_SQLITE_ERROR", errcode: 5 });
      const probe = probeStoreFile(path, (target, options) => {
        expect(options?.readOnly).toBe(true);
        writeFileSync(`${target}-shm`, "simulated sidecar");
        throw busy;
      });
      expect(probe.state).toBe("locked");
      expect(readdirSync(dir).sort()).toEqual(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
