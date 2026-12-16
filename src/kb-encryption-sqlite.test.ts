// @implements REQ-084 REQ-108 REQ-085
import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  initKb,
  kbIngest,
  kbSearch,
  kbStoreFormat,
  verifyStoreKey,
  getKbLockError,
  rekeyStoreTo,
} from "./kb.js";
import { SqliteStore } from "./kb-sqlite.js";
import { SOURCE_SUMMARY_VERSION } from "./kb-source-index.js";
import { resolveKeySource, rawKeyFromString } from "./kb-crypto.js";
import { deriveRowKey, openRow, sealRow } from "./kb-row-crypto.js";
import type { KbChunk, KbConfig } from "./types.js";

function config(dir: string, keyFile: string, enabled: boolean): KbConfig {
  return {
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
    encryption: { enabled, key_file: keyFile },
    freshness: {
      tiers: { stable: { decay_hours: 720, expiry_hours: 0 } },
      auto_classify: false,
      default_tier: "stable",
    },
  };
}

function keyFile(dir: string, name: string): string {
  const path = join(dir, name);
  writeFileSync(path, `${randomBytes(32).toString("base64")}\n`, { mode: 0o600 });
  return path;
}

describe("SQLite at-rest encryption (REQ-084)", () => {
  it("enables encryption, verifies the key, and disables it", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-enc-sqlite-"));
    try {
      const good = keyFile(dir, "good.key");
      writeFileSync(join(dir, "vector-store.json.migrated-123"), "plaintext archive");
      writeFileSync(join(dir, "vector-store.corrupt-123.json"), "plaintext backup");
      initKb(config(dir, good, true));
      expect(existsSync(join(dir, "vector-store.json.migrated-123"))).toBe(false);
      expect(existsSync(join(dir, "vector-store.corrupt-123.json"))).toBe(false);
      kbIngest("encrypted alpha content", "alpha", "https://example.com/alpha", "test");
      expect(kbStoreFormat()).toBe("encrypted");
      expect(verifyStoreKey()).toBe(true);
      expect(kbSearch("alpha content", 5).length).toBeGreaterThan(0);

      initKb(config(dir, good, false));
      expect(kbStoreFormat()).toBe("plaintext");
      expect(kbSearch("alpha content", 5).length).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rekeys without loss of content", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-rekey-"));
    try {
      const good = keyFile(dir, "good.key");
      initKb(config(dir, good, true));
      kbIngest("rekey content", "rekey", "https://example.com/rekey", "test");
      const oldKey = resolveKeySource(good)!;
      const next = { kind: "raw" as const, dek: randomBytes(32) };
      expect(rekeyStoreTo(null, next)).toBe("knowledge base re-keyed");
      expect(verifyStoreKey(next)).toBe(true);
      expect(verifyStoreKey(oldKey)).toBe(false);
      expect(kbSearch("rekey content", 5).length).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps lexical search results identical with the in-memory prefilter", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-enc-prefilter-"));
    try {
      const key = keyFile(dir, "prefilter.key");
      initKb(config(dir, key, true));
      for (let i = 0; i < 25; i++) {
        kbIngest(
          `encrypted alpha beta document ${i} with shared terms`,
          `enc ${i}`,
          `https://example.com/encrypted-${i}`,
          "test"
        );
      }
      const first = kbSearch("encrypted alpha beta", 10);
      expect(first.length).toBeGreaterThan(0);
      const second = kbSearch("encrypted alpha beta", 10);
      const rank = (rows: typeof first) => rows.map((r) => ({ url: r.source_url, score: r.score, title: r.title }));
      expect(rank(second)).toEqual(rank(first));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("locks an encrypted store opened with the wrong key", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-enc-wrong-"));
    try {
      const good = keyFile(dir, "good.key");
      writeFileSync(join(dir, "vector-store.json.migrated-123"), "plaintext archive");
      writeFileSync(join(dir, "vector-store.corrupt-123.json"), "plaintext backup");
      initKb(config(dir, good, true));
      expect(existsSync(join(dir, "vector-store.json.migrated-123"))).toBe(false);
      expect(existsSync(join(dir, "vector-store.corrupt-123.json"))).toBe(false);
      kbIngest("secret content", "secret", "https://example.com/secret", "test");

      const wrong = keyFile(dir, "wrong.key");
      initKb(config(dir, wrong, true));
      expect(getKbLockError()?.code).toBe("config_error");
      expect(kbStoreFormat()).toBe("encrypted");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function rawMetaValue(path: string, key: string): string | null {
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

function expectKeyedSummary(store: SqliteStore): void {
  const summary = store.readSourceDocument("https://example.com/keyed-doc", "default", "web_search");
  expect(summary?.version).toBe(SOURCE_SUMMARY_VERSION);
  expect(summary?.title).toBe("Keyed title");
  expect(summary?.chunk_count).toBe(1);
  expect(summary?.last_ingested_at).toBe(100);
  expect(summary?.freshness_tier).toBe("stable");
}

function keyedChunk(): KbChunk {
  return {
    id: "keyed-1",
    text: "Keyed title: secret indexed body content",
    embedding: [1, 0, 0],
    source_url: "https://example.com/keyed-doc",
    chunk_index: 0,
    title: "Keyed title",
    provider: "test",
    collection: "default",
    source_type: "web_search",
    freshness_tier: "stable",
    ingested_at: 100,
  };
}

describe("source-index encryption transitions (REQ-084, REQ-086)", () => {
  it("rekeys, disables, and re-enables a ready indexed store without losing summaries", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-source-enc-"));
    try {
      const keyA = { kind: "raw" as const, dek: randomBytes(32) };
      const keyB = { kind: "raw" as const, dek: randomBytes(32) };
      const store = new SqliteStore(dir, { secret: keyA, encryptionEnabled: true, journalMode: "DELETE" });
      store.init();
      store.insertChunks([keyedChunk()]);
      expectKeyedSummary(store);
      expect(rawMetaValue(join(dir, "vector-store.sqlite"), "source_index_summary_version")).toBe(
        String(SOURCE_SUMMARY_VERSION)
      );
      store.rekey(keyA, keyB);
      expectKeyedSummary(store);
      expect(rawMetaValue(join(dir, "vector-store.sqlite"), "source_index_summary_version")).toBe(
        String(SOURCE_SUMMARY_VERSION)
      );
      expect(
        store.querySourceDocuments({
          collection: "default",
          sourceType: "web_search",
          originIdentity: "example.com/keyed-doc",
          excludeSourceUrl: "",
        })
      ).toHaveLength(1);
      store.close();

      const reopened = new SqliteStore(dir, { secret: keyB, journalMode: "DELETE" });
      reopened.init();
      expectKeyedSummary(reopened);
      expect(rawMetaValue(join(dir, "vector-store.sqlite"), "source_index_summary_version")).toBe(
        String(SOURCE_SUMMARY_VERSION)
      );
      reopened.disableEncryption(keyB);
      expectKeyedSummary(reopened);
      expect(rawMetaValue(join(dir, "vector-store.sqlite"), "source_index_summary_version")).toBe(
        String(SOURCE_SUMMARY_VERSION)
      );
      expect(
        reopened.querySourceDocuments({
          collection: "default",
          sourceType: "web_search",
          originIdentity: null,
          excludeSourceUrl: "",
        })
      ).toHaveLength(1);
      reopened.close();

      const plain = new SqliteStore(dir, { journalMode: "DELETE" });
      plain.init();
      expectKeyedSummary(plain);
      expect(rawMetaValue(join(dir, "vector-store.sqlite"), "source_index_summary_version")).toBe(
        String(SOURCE_SUMMARY_VERSION)
      );
      plain.close();
      expect(readdirSync(dir).filter((name) => name.includes("pre-rollback"))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("skips stale derived tables during a transition and leaves the marker stale", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-source-stale-"));
    const path = join(dir, "vector-store.sqlite");
    try {
      const key = { kind: "raw" as const, dek: randomBytes(32) };
      const store = new SqliteStore(dir, { journalMode: "DELETE" });
      store.init();
      store.insertChunks([keyedChunk()]);
      const raw = new DatabaseSync(path);
      raw.prepare("UPDATE meta SET value = '0' WHERE key = 'source_index_generation'").run();
      raw.prepare("UPDATE source_documents SET payload = ?").run(Buffer.from("corrupt stale summary", "utf-8"));
      raw.close();
      // The stale marker makes sourceIndexSynced false; padding tables are
      // skipped rather than decoded, so the transition succeeds and the marker
      // remains stale for the later rebuild.
      store.enableEncryption(key);
      expect(store.format()).toBe("encrypted");
      const check = new DatabaseSync(path, { readOnly: true });
      try {
        const marker = check.prepare("SELECT value FROM meta WHERE key = 'source_index_generation'").get() as
          | { value: string }
          | undefined;
        expect(marker?.value).toBe("0");
        const payload = check.prepare("SELECT payload FROM source_documents").get() as
          | { payload: Uint8Array }
          | undefined;
        expect(Buffer.from(payload!.payload).toString("utf-8")).toBe("corrupt stale summary");
      } finally {
        check.close();
      }
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("skips stale-version derived tables during a transition and leaves the marker/version stale", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-source-stale-version-"));
    const path = join(dir, "vector-store.sqlite");
    try {
      const key = { kind: "raw" as const, dek: randomBytes(32) };
      const store = new SqliteStore(dir, { journalMode: "DELETE" });
      store.init();
      store.insertChunks([keyedChunk()]);
      const raw = new DatabaseSync(path);
      raw.prepare("UPDATE meta SET value = '1' WHERE key = 'source_index_summary_version'").run();
      raw.prepare("UPDATE source_documents SET payload = ?").run(Buffer.from("old unversioned summary", "utf-8"));
      raw.close();
      // The stale version marker makes sourceIndexSynced false; derived tables
      // are skipped rather than decoded, so the transition succeeds and the
      // marker remains stale for the later rebuild.
      store.enableEncryption(key);
      expect(store.format()).toBe("encrypted");
      const check = new DatabaseSync(path, { readOnly: true });
      try {
        const version = check
          .prepare("SELECT value FROM meta WHERE key = 'source_index_summary_version'")
          .get() as { value: string } | undefined;
        expect(version?.value).toBe("1");
        const payload = check.prepare("SELECT payload FROM source_documents").get() as
          | { payload: Uint8Array }
          | undefined;
        expect(Buffer.from(payload!.payload).toString("utf-8")).toBe("old unversioned summary");
      } finally {
        check.close();
      }
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("backs up and rebuilds an older-version encrypted store without plaintext summary bytes", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-source-enc-version-"));
    const path = join(dir, "vector-store.sqlite");
    try {
      const key = { kind: "raw" as const, dek: randomBytes(32) };
      const seed = new SqliteStore(dir, {
        secret: key,
        encryptionEnabled: true,
        journalMode: "DELETE",
      });
      seed.init();
      seed.insertChunks([keyedChunk()]);
      seed.close();

      const salt = rawMetaValue(path, "salt");
      expect(salt).not.toBeNull();
      const rowKey = deriveRowKey(key, Buffer.from(salt!, "base64"));
      const oldPayload = {
        source_url: "https://example.com/keyed-doc",
        collection: "default",
        source_type: "web_search",
        title: "Keyed title",
        chunk_text_prefix: "Keyed title: secret indexed body content",
        body_prefix: "secret indexed body content",
      };
      const raw = new DatabaseSync(path);
      raw
        .prepare("UPDATE source_documents SET payload = ?")
        .run(sealRow(rowKey, Buffer.from(JSON.stringify(oldPayload), "utf-8")));
      raw.prepare("UPDATE meta SET value = '1' WHERE key = 'source_index_summary_version'").run();
      raw.close();

      const rebuilt = new SqliteStore(dir, { secret: key, journalMode: "DELETE" });
      rebuilt.init();
      try {
        expect(rebuilt.format()).toBe("encrypted");
        expectKeyedSummary(rebuilt);
        const events = rebuilt.events();
        expect(events.some((event) => event.startsWith("Source index backup at "))).toBe(true);
        expect(
          events.some((event) => /Source index rebuild completed at .*: 1 documents indexed/.test(event))
        ).toBe(true);
      } finally {
        rebuilt.close();
      }

      const backups = readdirSync(dir).filter((name) =>
        /^vector-store\.pre-rollback-\d+\.sqlite\.enc$/.test(name)
      );
      expect(backups).toHaveLength(1);
      expect(statSync(join(dir, backups[0]!)).mode & 0o777).toBe(0o600);
      expect(rawMetaValue(path, "source_index_summary_version")).toBe(String(SOURCE_SUMMARY_VERSION));
      for (const file of [path, join(dir, backups[0]!)]) {
        const bytes = readFileSync(file);
        expect(bytes.includes(Buffer.from("Keyed title"))).toBe(false);
        expect(bytes.includes(Buffer.from("https://example.com/keyed-doc"))).toBe(false);
        expect(bytes.includes(Buffer.from("chunk_text_prefix"))).toBe(false);
      }

      const check = new DatabaseSync(path, { readOnly: true });
      try {
        const row = check.prepare("SELECT payload FROM source_documents").get() as {
          payload: Uint8Array;
        };
        expect(Buffer.from(row.payload).includes(Buffer.from("Keyed title"))).toBe(false);
      } finally {
        check.close();
      }

      const reopened = new SqliteStore(dir, { secret: key, journalMode: "DELETE" });
      reopened.init();
      try {
        expectKeyedSummary(reopened);
        expect(readdirSync(dir).filter((name) => name.includes("pre-rollback"))).toHaveLength(1);
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("enables encryption on a stale plaintext store without leaving plaintext summaries in the DB or backup", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-source-enable-"));
    const path = join(dir, "vector-store.sqlite");
    try {
      const key = { kind: "raw" as const, dek: randomBytes(32) };
      const seed = new SqliteStore(dir, { journalMode: "DELETE" });
      seed.init();
      seed.insertChunks([keyedChunk()]);
      seed.close();
      const raw = new DatabaseSync(path);
      raw.prepare("DELETE FROM meta WHERE key IN ('source_index_state','source_index_generation')").run();
      raw.close();

      const encrypted = new SqliteStore(dir, {
        secret: key,
        encryptionEnabled: true,
        journalMode: "DELETE",
      });
      encrypted.init();
      expect(encrypted.format()).toBe("encrypted");
      expect(encrypted.readSourceDocument("https://example.com/keyed-doc", "default", "web_search")?.title).toBe(
        "Keyed title"
      );
      expect(encrypted.events().some((event) => event.startsWith("Source index backup at "))).toBe(true);
      expect(
        encrypted.events().some((event) => /Source index rebuild completed at .*: 1 documents indexed/.test(event))
      ).toBe(true);
      encrypted.close();

      const backups = readdirSync(dir).filter((name) => /^vector-store\.pre-rollback-\d+\.sqlite\.enc$/.test(name));
      expect(backups).toHaveLength(1);
      expect(statSync(join(dir, backups[0]!)).mode & 0o777).toBe(0o600);
      expect(existsSync(join(dir, backups[0]!))).toBe(true);
      for (const file of [path, join(dir, backups[0]!)]) {
        const bytes = readFileSync(file);
        expect(bytes.includes(Buffer.from("Keyed title"))).toBe(false);
        expect(bytes.includes(Buffer.from("https://example.com/keyed-doc"))).toBe(false);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});

describe("event history across key transitions (REQ-084, REQ-086)", () => {
  it("never renders an encrypted row as text in a plaintext store", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-events-mixed-"));
    const path = join(dir, "vector-store.sqlite");
    try {
      const store = new SqliteStore(dir, { journalMode: "DELETE" });
      store.init();
      store.appendEvent("visible event");
      store.close();

      const raw = new DatabaseSync(path);
      raw
        .prepare("INSERT INTO events (at, encrypted, message) VALUES (?, ?, ?)")
        .run(new Date().toISOString(), 1, sealRow(randomBytes(32), Buffer.from("hidden event")));
      raw.close();

      const plain = new SqliteStore(dir, { journalMode: "DELETE" });
      plain.init();
      expect(plain.events()).toEqual(["visible event"]);
      expect(plain.events().some((event) => event.startsWith("INFOKB1"))).toBe(false);
      plain.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const keyA = rawKeyFromString("a".repeat(64))!;
  const keyB = rawKeyFromString("b".repeat(64))!;
  const BOTH = ["first event", "second event"];

  it("reseals event history on rekey and renders it as plaintext after disable", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-events-"));
    try {
      const store = new SqliteStore(dir, { secret: keyA, encryptionEnabled: true, journalMode: "DELETE" });
      store.init();
      store.appendEvent("first event");
      store.appendEvent("second event");
      expect(store.events()).toEqual(BOTH);

      store.rekey(keyA, keyB);
      expect(store.events()).toEqual(BOTH);
      store.close();

      const reopened = new SqliteStore(dir, { secret: keyB, journalMode: "DELETE" });
      reopened.init();
      expect(reopened.events()).toEqual(BOTH);

      reopened.disableEncryption(keyB);
      expect(reopened.events()).toEqual(BOTH);
      expect(reopened.events().some((event) => event.startsWith("INFOKB1"))).toBe(false);
      reopened.close();

      const plain = new SqliteStore(dir, { journalMode: "DELETE" });
      plain.init();
      expect(plain.events()).toEqual(BOTH);
      plain.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preserves an unreadable event row and still completes a rekey", () => {
    const dir = mkdtempSync(join(tmpdir(), "infobroker-kb-events-legacy-"));
    const path = join(dir, "vector-store.sqlite");
    try {
      const store = new SqliteStore(dir, { secret: keyA, encryptionEnabled: true, journalMode: "DELETE" });
      store.init();
      store.appendEvent("readable before");
      store.close();

      const raw = new DatabaseSync(path);
      raw
        .prepare("INSERT INTO events (at, encrypted, message) VALUES (?, ?, ?)")
        .run(new Date().toISOString(), 1, randomBytes(48));
      const before = raw.prepare("SELECT message FROM events ORDER BY id DESC LIMIT 1").get() as { message: Uint8Array };
      raw.close();

      const reopened = new SqliteStore(dir, { secret: keyA, journalMode: "DELETE" });
      reopened.init();
      expect(reopened.events()).toEqual(["readable before"]);
      reopened.rekey(keyA, keyB);
      expect(reopened.events()).toEqual(["readable before"]);
      // Disabling leaves the preserved row marked encrypted while the in-memory
      // key becomes empty; events() must skip it rather than decode ciphertext.
      reopened.disableEncryption(keyB);
      expect(reopened.events()).toEqual(["readable before"]);
      reopened.close();

      const raw2 = new DatabaseSync(path);
      const after = raw2.prepare("SELECT message FROM events ORDER BY id DESC LIMIT 1").get() as { message: Uint8Array };
      raw2.close();
      expect(Buffer.from(after.message)).toEqual(Buffer.from(before.message));
      expect(() => openRow(keyB.kind === "raw" ? keyB.dek : Buffer.alloc(32), Buffer.from(after.message))).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
