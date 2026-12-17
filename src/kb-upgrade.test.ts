// @implements REQ-084 REQ-085 REQ-060a REQ-105 REQ-110
import { describe, it, expect, afterEach } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  flushKbWrites,
  getKbLockError,
  initKb,
  kbClaims,
  kbGet,
  kbSearch,
  kbStats,
  kbStoreFormat,
  kbVerifyReport,
  verifyStoreKey,
} from "./kb.js";
import { SqliteStore, probeStoreFile, SQLITE_FORMAT_VERSION } from "./kb-sqlite.js";
import { SOURCE_SUMMARY_VERSION } from "./kb-source-index.js";
import { deriveRowKey, newRowSalt, sealRow } from "./kb-row-crypto.js";
import { resolveKeySource, sealEnvelope, type ResolvedKey } from "./kb-crypto.js";
import { buildReceiptManifest, sha256Hex } from "./kb-receipt.js";
import { createModel } from "./embed.js";
import type { KbChunk, KbConfig } from "./types.js";

const dirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function baseConfig(dir: string, encryption?: KbConfig["encryption"]): KbConfig {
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
    ...(encryption ? { encryption } : {}),
    freshness: {
      tiers: { stable: { decay_hours: 720, expiry_hours: 0 } },
      auto_classify: false,
      default_tier: "stable",
    },
  };
}

function keyFile(dir: string, name = "upgrade.key"): { path: string; key: ResolvedKey; bytes: Buffer } {
  const path = join(dir, name);
  const bytes = Buffer.from(`${randomBytes(32).toString("base64")}\n`, "utf-8");
  writeFileSync(path, bytes, { mode: 0o600 });
  const key = resolveKeySource(path);
  if (!key) throw new Error("test key did not resolve");
  return { path, key, bytes };
}

function modelChunk(
  id: string,
  text: string,
  sourceUrl: string,
  overrides: Partial<KbChunk> = {}
): KbChunk {
  const embedding = createModel("signed-hash-tfidf")!.embed(text);
  return {
    id,
    text,
    embedding,
    source_url: sourceUrl,
    chunk_index: 0,
    title: id,
    provider: "test",
    collection: "default",
    source_type: "web_search",
    freshness_tier: "stable",
    ingested_at: 1000,
    ...overrides,
  };
}

function hashKey(value: string, rowKey: Buffer | null): string {
  return rowKey
    ? createHmac("sha256", rowKey).update(value, "utf-8").digest("hex")
    : createHash("sha256").update(value, "utf-8").digest("hex");
}

function hashClaim(text: string, rowKey: Buffer | null): string {
  const normalized = text.trim().replace(/\s+/g, " ").toLowerCase().replace(/[.!?;,]+$/g, "").trim();
  return hashKey(normalized, rowKey);
}

interface V1FixtureOptions {
  key?: ResolvedKey;
  events?: string[];
  claim?: { claim: string; verdict: "confirmed" | "contested" | "unverified"; confidence: number; sources: Array<{ url: string; title: string; retrieved_at: string }> };
  receipt?: { reportId: string; reportText: string; sourceText: string; sourceUrl: string };
  userVersion?: number;
}

function createV1Store(dir: string, chunks: KbChunk[], options: V1FixtureOptions = {}): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, "vector-store.sqlite");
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
      CREATE TABLE events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        encrypted INTEGER NOT NULL DEFAULT 0,
        message BLOB NOT NULL
      );
      CREATE TABLE claims (
        id TEXT PRIMARY KEY,
        claim_key TEXT NOT NULL UNIQUE,
        first_seen_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        encrypted INTEGER NOT NULL DEFAULT 0,
        payload BLOB NOT NULL
      );
      CREATE TABLE claim_sources (
        claim_id TEXT NOT NULL,
        source_key TEXT NOT NULL,
        retrieved_at TEXT NOT NULL,
        encrypted INTEGER NOT NULL DEFAULT 0,
        payload BLOB NOT NULL,
        PRIMARY KEY (claim_id, source_key)
      );
      CREATE INDEX claim_sources_key ON claim_sources(source_key);
      CREATE TABLE report_receipts (
        id TEXT PRIMARY KEY,
        report_key TEXT NOT NULL,
        encrypted INTEGER NOT NULL DEFAULT 0,
        payload BLOB NOT NULL
      );
      CREATE INDEX report_receipts_key ON report_receipts(report_key);
    `);
    const putMeta = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
    let rowKey: Buffer | null = null;
    let encrypted = false;
    if (options.key) {
      const salt = newRowSalt();
      rowKey = deriveRowKey(options.key, salt);
      encrypted = true;
      putMeta.run("encryption", "1");
      putMeta.run("salt", salt.toString("base64"));
      putMeta.run("check", sealRow(rowKey, Buffer.from("ok")).toString("base64"));
    }
    const sealMeta = (value: string): string =>
      encrypted && rowKey ? sealRow(rowKey, Buffer.from(value, "utf-8")).toString("base64") : value;
    putMeta.run("generation", "0");
    putMeta.run("model", "signed-hash-tfidf");
    putMeta.run("idf", sealMeta(JSON.stringify({ alpha: 1 })));
    putMeta.run("docCount", String(chunks.length));

    const seal = (value: string): Buffer => {
      const clear = Buffer.from(value, "utf-8");
      return encrypted && rowKey ? sealRow(rowKey, clear) : clear;
    };
    const insertChunk = db.prepare(
      "INSERT INTO chunks (id, ingested_at, encrypted, payload) VALUES (?, ?, ?, ?)"
    );
    for (const chunk of chunks) {
      insertChunk.run(chunk.id, chunk.ingested_at, encrypted ? 1 : 0, seal(JSON.stringify(chunk)));
    }

    const insertEvent = db.prepare("INSERT INTO events (at, encrypted, message) VALUES (?, ?, ?)");
    for (const event of options.events ?? []) {
      insertEvent.run("2026-01-01T00:00:00.000Z", encrypted ? 1 : 0, seal(event));
    }

    if (options.claim) {
      const id = "claim-1";
      const now = "2026-01-01T00:00:00.000Z";
      db.prepare(
        "INSERT INTO claims (id, claim_key, first_seen_at, updated_at, encrypted, payload) VALUES (?, ?, ?, ?, ?, ?)"
      ).run(
        id,
        hashClaim(options.claim.claim, rowKey),
        now,
        now,
        encrypted ? 1 : 0,
        seal(JSON.stringify({ claim: options.claim.claim, verdict: options.claim.verdict, confidence: options.claim.confidence }))
      );
      const insertEdge = db.prepare(
        "INSERT OR REPLACE INTO claim_sources (claim_id, source_key, retrieved_at, encrypted, payload) VALUES (?, ?, ?, ?, ?)"
      );
      for (const source of options.claim.sources) {
        insertEdge.run(
          id,
          hashKey(source.url.trim(), rowKey),
          "",
          encrypted ? 1 : 0,
          seal(JSON.stringify(source))
        );
      }
    }

    if (options.receipt) {
      const reportId = options.receipt.reportId;
      const sourceUrl = options.receipt.sourceUrl;
      const manifest = buildReceiptManifest({
        reportId,
        contentSha256: sha256Hex(options.receipt.reportText),
        claims: [
          {
            claim: "the upgrade preserved the report receipt",
            grade: "A",
            sources: [{ url: sourceUrl, title: "Fixture source", retrieved_at: "2026-10-01T10:00:00.000Z" }],
          },
        ],
        cachedDocument: (url) =>
          url === sourceUrl
            ? { text: options.receipt!.sourceText, title: "Fixture source" }
            : null,
        ingestAt: "2026-10-01T11:00:00.000Z",
      });
      const payload = {
        report_id: reportId,
        created_at: "2026-10-01T11:00:00.000Z",
        updated_at: "2026-10-01T11:00:00.000Z",
        manifest,
      };
      db.prepare(
        "INSERT INTO report_receipts (id, report_key, encrypted, payload) VALUES (?, ?, ?, ?)"
      ).run(
        "receipt-1",
        hashKey(reportId.trim(), rowKey),
        encrypted ? 1 : 0,
        seal(JSON.stringify(payload))
      );
    }
    db.exec(`PRAGMA user_version = ${options.userVersion ?? 1}`);
  } finally {
    db.close();
  }
}

function fixtureCorpus(): {
  chunks: KbChunk[];
  reportId: string;
  reportText: string;
  sourceUrl: string;
  sourceText: string;
  claimSources: Array<{ url: string; title: string; retrieved_at: string }>;
} {
  const reportId = "report://upgrade-fixture";
  const reportText = "Upgrade Report: the bridge inspection found the structure sound after the 2026 review";
  const sourceUrl = "https://example.com/upgrade-source";
  const sourceText = "Fixture source: the bridge inspection found the structure sound";
  const chunkA = modelChunk("upgrade-a", "legacy alpha bridge inspection content", "https://example.com/upgrade-a");
  const chunkB = modelChunk(
    "upgrade-b",
    "legacy beta null vector content",
    "https://example.com/upgrade-b",
    { embedding: [] }
  );
  const legacyNull = modelChunk("upgrade-c", "legacy gamma null entry content", "https://example.com/upgrade-c");
  // Legacy JSON encoded a non-finite vector entry as null; migration maps it to 0.
  (legacyNull.embedding as unknown as Array<number | null>)[3] = null;
  const reportChunk = modelChunk("upgrade-report", reportText, reportId, {
    title: "Upgrade Report",
    collection: "reports",
    source_type: "report",
    freshness_tier: "report",
  });
  const sourceChunk = modelChunk("upgrade-source", sourceText, sourceUrl, {
    title: "Fixture source",
    collection: "sources",
    source_type: "fetch_page",
  });
  return {
    chunks: [chunkA, chunkB, legacyNull, reportChunk, sourceChunk],
    reportId,
    reportText,
    sourceUrl,
    sourceText,
    claimSources: [
      { url: sourceUrl, title: "Fixture source", retrieved_at: "2026-10-01T10:00:00.000Z" },
      { url: "https://example.com/upgrade-a", title: "Upgrade A", retrieved_at: "2026-10-01T10:01:00.000Z" },
    ],
  };
}

function expectedNormalizedChunks(chunks: KbChunk[]): KbChunk[] {
  return chunks.map((chunk) => ({
    ...chunk,
    embedding: chunk.embedding.map((value) =>
      typeof value === "number" && Number.isFinite(value) ? value : 0
    ),
  }));
}

function searchSignature(rows: ReturnType<typeof kbSearch>): Array<{ url: string; score: number; title: string }> {
  return rows.map((row) => ({ url: row.source_url, score: row.score, title: row.title }));
}

function baselineSearch(chunks: KbChunk[], queries: string[]): Array<Array<{ url: string; score: number; title: string }>> {
  const dir = tempDir("ibk-upgrade-baseline-");
  const store = new SqliteStore(dir);
  store.init();
  try {
    store.insertChunks(expectedNormalizedChunks(chunks), {
      idf: { alpha: 1 },
      docCount: chunks.length,
    });
  } finally {
    store.close();
  }
  initKb(baseConfig(dir));
  try {
    return queries.map((query) => searchSignature(kbSearch(query, 8)));
  } finally {
    flushKbWrites();
  }
}

function assertBackupOpenable(backupPath: string, key: ResolvedKey | null, expectedChunks: number): void {
  expect(statSync(backupPath).mode & 0o777).toBe(0o600);
  expect(probeStoreFile(backupPath).state).toBe("ok");
  const restoreDir = tempDir("ibk-upgrade-restore-");
  writeFileSync(join(restoreDir, "vector-store.sqlite"), readFileSync(backupPath));
  const store = new SqliteStore(restoreDir, { ...(key ? { secret: key } : {}), journalMode: "DELETE" });
  store.init();
  try {
    expect(store.chunkCount()).toBe(expectedChunks);
  } finally {
    store.close();
  }
}

function assertUpgradedData(
  fixture: ReturnType<typeof fixtureCorpus>,
  baseline: ReturnType<typeof baselineSearch>,
  queries: string[],
  expectEncrypted: boolean,
  expectedEvent: string
): void {
  expect(kbStats().chunk_count).toBe(fixture.chunks.length);
  const byUrl = new Map(fixture.chunks.map((chunk) => [chunk.source_url, chunk]));
  for (const [url, chunk] of byUrl) {
    const stored = kbGet(url);
    expect(stored?.text).toBe(chunk.text);
  }
  const actual = queries.map((query) => searchSignature(kbSearch(query, 8)));
  expect(actual.map((rows) => rows.map((row) => [row.url, row.title]))).toEqual(
    baseline.map((rows) => rows.map((row) => [row.url, row.title]))
  );
  for (let q = 0; q < actual.length; q++) {
    for (let i = 0; i < actual[q]!.length; i++) {
      expect(actual[q]![i]!.score).toBeCloseTo(baseline[q]![i]!.score, 12);
    }
  }
  const claims = kbClaims({ max_results: 10 });
  expect(claims?.claims).toHaveLength(1);
  expect(claims?.claims[0]?.claim).toBe("the bridge inspection found the structure sound");
  expect(claims?.claims[0]?.sources).toHaveLength(2);
  const verified = kbVerifyReport(fixture.reportId);
  expect(verified.ok).toBe(true);
  if (verified.ok) {
    expect(verified.result.state).toBe("verified");
    expect(verified.result.digest_match).toBe(true);
  }
  expect(kbStoreFormat()).toBe(expectEncrypted ? "encrypted" : "plaintext");
  const raw = new DatabaseSync(join(kbStorageDir(), "vector-store.sqlite"), { readOnly: true });
  try {
    const rows = raw.prepare("SELECT key, value FROM meta").all() as Array<{ key: string; value: string }>;
    const meta = new Map(rows.map((row) => [row.key, row.value]));
    expect(meta.get("source_index_state")).toBe("ready");
    expect(meta.get("source_index_summary_version")).toBe(String(SOURCE_SUMMARY_VERSION));
    const version = (raw.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    expect(version).toBe(SQLITE_FORMAT_VERSION);
    const events = kbStats().events;
    expect(events.some((event) => event.startsWith("Store format migrated from v1 to 2"))).toBe(true);
    expect(events.some((event) => event === expectedEvent)).toBe(true);
  } finally {
    raw.close();
  }
}

function kbStorageDir(): string {
  const dir = lastStoragePath;
  if (!dir) throw new Error("test did not record storage dir");
  return dir;
}
let lastStoragePath: string | null = null;

function trackedConfig(dir: string, encryption?: KbConfig["encryption"]): KbConfig {
  lastStoragePath = dir;
  return baseConfig(dir, encryption);
}

const queries = ["legacy alpha bridge inspection", "legacy beta null vector", "bridge inspection"];

afterEach(() => {
  try {
    flushKbWrites();
  } catch {
    // a locked store may refuse to flush; cleanup still proceeds
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  lastStoragePath = null;
});

describe("previous-release upgrade fixture suite (REQ-084, REQ-085, REQ-060a, REQ-110)", () => {
  it("upgrades a rich plaintext v1 store preserving every record and leaving state files untouched", () => {
    const dir = tempDir("ibk-upgrade-plain-");
    const fixture = fixtureCorpus();
    const baseline = baselineSearch(fixture.chunks, queries);
    createV1Store(dir, fixture.chunks, {
      events: ["v1 event one"],
      claim: {
        claim: "the bridge inspection found the structure sound",
        verdict: "confirmed",
        confidence: 0.9,
        sources: fixture.claimSources,
      },
      receipt: {
        reportId: fixture.reportId,
        reportText: fixture.reportText,
        sourceText: fixture.sourceText,
        sourceUrl: fixture.sourceUrl,
      },
    });
    const reportsDir = join(dir, "reports");
    mkdirSync(reportsDir, { recursive: true });
    const stateFiles = [
      join(reportsDir, "saved-report.md"),
      join(dir, "quota.json"),
      join(dir, "audit.log"),
      join(dir, "call-log.jsonl"),
    ];
    for (const file of stateFiles) writeFileSync(file, `do-not-touch:${file}\n`);
    const beforeState = stateFiles.map((file) => readFileSync(file));
    const quotaPath = join(dir, "quota-state.json");
    writeFileSync(quotaPath, "{\"providers\":{}}\n");
    const earlierQuota = process.env["INFOBROKER_QUOTA_STATE"];
    process.env["INFOBROKER_QUOTA_STATE"] = quotaPath;
    try {
      const cfg = trackedConfig(dir);
      initKb(cfg);
      assertUpgradedData(fixture, baseline, queries, false, "v1 event one");
      expect(getKbLockError()).toBeNull();
      expect(readFileSync(quotaPath, "utf-8")).toBe("{\"providers\":{}}\n");
    } finally {
      if (earlierQuota === undefined) delete process.env["INFOBROKER_QUOTA_STATE"];
      else process.env["INFOBROKER_QUOTA_STATE"] = earlierQuota;
    }
    for (let i = 0; i < stateFiles.length; i++) expect(readFileSync(stateFiles[i]!)).toEqual(beforeState[i]);
    const backups = readdirSync(dir).filter((name) => /^vector-store\.pre-format-\d+\.sqlite$/.test(name));
    expect(backups).toHaveLength(1);
    assertBackupOpenable(join(dir, backups[0]!), null, fixture.chunks.length);
  });

  it("upgrades an encrypted v1 store under the same key without plaintext leakage", () => {
    const dir = tempDir("ibk-upgrade-enc-");
    const fixture = fixtureCorpus();
    const baseline = baselineSearch(fixture.chunks, queries);
    const keyInfo = keyFile(dir);
    createV1Store(dir, fixture.chunks, {
      key: keyInfo.key,
      events: ["encrypted v1 event"],
      claim: {
        claim: "the bridge inspection found the structure sound",
        verdict: "confirmed",
        confidence: 0.9,
        sources: fixture.claimSources,
      },
      receipt: {
        reportId: fixture.reportId,
        reportText: fixture.reportText,
        sourceText: fixture.sourceText,
        sourceUrl: fixture.sourceUrl,
      },
    });
    const cfg = trackedConfig(dir, { enabled: true, key_file: keyInfo.path });
    initKb(cfg);
    assertUpgradedData(fixture, baseline, queries, true, "encrypted v1 event");
    expect(verifyStoreKey()).toBe(true);
    expect(readFileSync(keyInfo.path)).toEqual(keyInfo.bytes);
    const backups = readdirSync(dir).filter((name) => /^vector-store\.pre-format-\d+\.sqlite\.enc$/.test(name));
    expect(backups).toHaveLength(1);
    const backup = join(dir, backups[0]!);
    assertBackupOpenable(backup, keyInfo.key, fixture.chunks.length);
    for (const file of [join(dir, "vector-store.sqlite"), backup]) {
      const bytes = readFileSync(file);
      expect(bytes.includes(Buffer.from("legacy alpha bridge inspection content"))).toBe(false);
      expect(bytes.includes(Buffer.from("encrypted v1 event"))).toBe(false);
      expect(bytes.includes(Buffer.from("the bridge inspection found the structure sound"))).toBe(false);
    }
  });

  it("enables encryption on a plaintext v1 store during upgrade and seals the restore backup", () => {
    const dir = tempDir("ibk-upgrade-enable-");
    const fixture = fixtureCorpus();
    const baseline = baselineSearch(fixture.chunks, queries);
    createV1Store(dir, fixture.chunks, {
      events: ["v1 event before enable"],
      claim: {
        claim: "the bridge inspection found the structure sound",
        verdict: "confirmed",
        confidence: 0.9,
        sources: fixture.claimSources,
      },
      receipt: {
        reportId: fixture.reportId,
        reportText: fixture.reportText,
        sourceText: fixture.sourceText,
        sourceUrl: fixture.sourceUrl,
      },
    });
    const keyInfo = keyFile(dir);
    initKb(trackedConfig(dir, { enabled: true, key_file: keyInfo.path }));
    assertUpgradedData(fixture, baseline, queries, true, "v1 event before enable");
    expect(verifyStoreKey()).toBe(true);
    expect(readFileSync(keyInfo.path)).toEqual(keyInfo.bytes);
    const names = readdirSync(dir);
    expect(names.filter((name) => /^vector-store\.pre-format-\d+\.sqlite$/.test(name))).toHaveLength(0);
    const backups = names.filter((name) => /^vector-store\.pre-format-\d+\.sqlite\.enc$/.test(name));
    expect(backups).toHaveLength(1);
    assertBackupOpenable(join(dir, backups[0]!), keyInfo.key, fixture.chunks.length);
  });

  it("upgrades a realistic plaintext and encrypted legacy JSON store in place", () => {
    for (const encryptedSource of [false, true]) {
      const dir = tempDir(encryptedSource ? "ibk-upgrade-json-enc-" : "ibk-upgrade-json-plain-");
      const fixture = fixtureCorpus();
      const baseline = baselineSearch(fixture.chunks, queries);
      const legacy = JSON.stringify({
        chunks: expectedNormalizedChunks(fixture.chunks),
        idf: { alpha: 1 },
        docCount: 1,
        events: ["legacy json event"],
      });
      const keyInfo = keyFile(dir);
      const jsonPath = join(dir, "vector-store.json");
      if (encryptedSource) {
        writeFileSync(jsonPath, sealEnvelope(keyInfo.key, Buffer.from(legacy, "utf-8")));
        initKb(trackedConfig(dir, { enabled: true, key_file: keyInfo.path }));
      } else {
        writeFileSync(jsonPath, legacy);
        initKb(trackedConfig(dir));
      }
      expect(kbStats().chunk_count).toBe(fixture.chunks.length);
      expect(kbStoreFormat()).toBe(encryptedSource ? "encrypted" : "plaintext");
      expect(kbSearch(queries[0]!, 8).map((r) => r.source_url)).toEqual(baseline[0]!.map((r) => r.url));
      expect(kbStats().events.some((event) => event === "legacy json event")).toBe(true);
      expect(existsSync(jsonPath)).toBe(false);
      const artifacts = readdirSync(dir).filter((name) => name.startsWith("vector-store.json.migrated-"));
      expect(artifacts).toHaveLength(1);
      expect(artifacts[0]!.endsWith(".enc")).toBe(encryptedSource);
      expect(kbStats().events.some((event) => event.includes("migrated to vector-store.sqlite"))).toBe(true);
    }
  });

  it("migrates an empty v1 store and preserves a readable pre-format backup", () => {
    const dir = tempDir("ibk-upgrade-empty-");
    createV1Store(dir, [], { events: ["empty v1 event"] });
    initKb(trackedConfig(dir));
    expect(kbStats().chunk_count).toBe(0);
    expect(kbStats().events.some((event) => event === "empty v1 event")).toBe(true);
    expect(kbStats().events.some((event) => event.startsWith("Store format migrated from v1 to 2"))).toBe(true);
    const backups = readdirSync(dir).filter((name) => /^vector-store\.pre-format-\d+\.sqlite$/.test(name));
    expect(backups).toHaveLength(1);
    assertBackupOpenable(join(dir, backups[0]!), null, 0);
  });

  it("repairs a v2 store with stale or missing source-index summaries to the current version", () => {
    const dir = tempDir("ibk-upgrade-v2-stale-");
    const fixture = fixtureCorpus();
    const baseline = baselineSearch(fixture.chunks, queries);
    const store = new SqliteStore(dir);
    store.init();
    try {
      store.insertChunks(expectedNormalizedChunks(fixture.chunks), {
        idf: { alpha: 1 },
        docCount: fixture.chunks.length,
      });
    } finally {
      store.close();
    }
    const raw = new DatabaseSync(join(dir, "vector-store.sqlite"));
    try {
      raw.exec("DELETE FROM source_documents");
      raw.exec("DELETE FROM source_chunks");
      raw.prepare("UPDATE meta SET value = 'stale' WHERE key = 'source_index_summary_version'").run();
      raw.prepare("UPDATE meta SET value = 'rebuild' WHERE key = 'source_index_state'").run();
    } finally {
      raw.close();
    }
    trackedConfig(dir);
    initKb(baseConfig(dir));
    expect(kbStats().chunk_count).toBe(fixture.chunks.length);
    const repaired = queries.map((query) => searchSignature(kbSearch(query, 8)));
    expect(repaired.map((rows) => rows.map((row) => [row.url, row.title]))).toEqual(
      baseline.map((rows) => rows.map((row) => [row.url, row.title]))
    );
    const check = new DatabaseSync(join(dir, "vector-store.sqlite"), { readOnly: true });
    try {
      const rows = check.prepare("SELECT key, value FROM meta").all() as Array<{ key: string; value: string }>;
      const meta = new Map(rows.map((row) => [row.key, row.value]));
      expect(meta.get("source_index_state")).toBe("ready");
      expect(meta.get("source_index_summary_version")).toBe(String(SOURCE_SUMMARY_VERSION));
    } finally {
      check.close();
    }
    expect(readdirSync(dir).some((name) => /^vector-store\.pre-rollback-\d+\.sqlite$/.test(name))).toBe(true);
  });

  it("leaves a locked legacy JSON store untouched when the key is missing or wrong", () => {
    const dir = tempDir("ibk-upgrade-json-locked-");
    const keyInfo = keyFile(dir);
    const legacy = JSON.stringify({ chunks: [], idf: {}, docCount: 0, events: [] });
    const sealed = sealEnvelope(keyInfo.key, Buffer.from(legacy, "utf-8"));
    const jsonPath = join(dir, "vector-store.json");
    writeFileSync(jsonPath, sealed);
    const before = readFileSync(jsonPath);
    const wrongKey = keyFile(dir, "wrong.key");
    initKb(trackedConfig(dir, { enabled: true, key_file: wrongKey.path }));
    expect(getKbLockError()?.code).toBe("config_error");
    expect(existsSync(join(dir, "vector-store.sqlite"))).toBe(false);
    expect(readFileSync(jsonPath)).toEqual(before);
  });
});
