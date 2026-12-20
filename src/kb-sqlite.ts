// @implements REQ-108 REQ-060 REQ-060a REQ-060b REQ-060c REQ-060d REQ-060e REQ-060f REQ-060h REQ-084 REQ-085 REQ-109 REQ-110 REQ-060i
// SQLite-backed knowledge base. Chunks stream from the database one row at a
// time, so search/list/get/stats do not require the full store in memory.
// When encryption is enabled the whole row payload, the model state, and event
// messages are sealed; the salt and encryption marker live in `meta`.
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { createHash, createHmac, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type {
  ClaimLedgerQuery,
  ClaimLedgerResult,
  ClaimRecord,
  ClaimSourceEdge,
  KbChunk,
  ReportReceiptManifest,
  ReportReceiptRecord,
} from "./types.js";
import {
  IDF_DELTA_COMPACT_TERMS,
  KbBackupError,
  KbIndexLockError,
  KbStaleWriteError,
  LEGACY_JSON_STORE,
  LIVE_SQLITE_STORE,
  isKbArchiveArtifact,
  type KbMeta,
  type KbMetaDelta,
  type KbStore,
  type PrefilterPage,
  type PrefilterPageItem,
  type PreflightResult,
  type SearchChunkCursor,
  type SearchChunkPage,
} from "./kb-store.js";

export { IDF_DELTA_COMPACT_TERMS } from "./kb-store.js";
import { deriveRowKey, newRowSalt, openRow, sealRow } from "./kb-row-crypto.js";
import type { ResolvedKey } from "./kb-crypto.js";
import {
  applyChunkToSummary,
  deriveSourceSummary,
  SOURCE_SUMMARY_VERSION,
  type KbChunkRow,
  type SourceDocumentSummary,
} from "./kb-source-index.js";
import { originIdentity } from "./origin-identity.js";
import { decodeEmbedding, decodeEmbeddingSparse, encodeEmbedding } from "./embedding-codec.js";

/** Row bound for one claim read (REQ-060h); hitting it reports truncated. */
export const CLAIM_SCAN_LIMIT = 5000;

/**
 * REQ-085/REQ-108: the store format this build writes and accepts. The value
 * lives in the SQLite header (`user_version`, offset 60), so the check needs no
 * database handle and creates no `-wal`/`-shm` sidecar.
 *
 * 0 is the reserved legacy marker: every store written before this marker
 * existed reports 0 and is read as version 1. Only a marker *above* this value
 * means "written by a newer build".
 */
/** File-name prefixes of knowledge-base migration/corruption backups. */
export const KB_BACKUP_FILE_PREFIXES: readonly string[] = [
  "vector-store.pre-format-",
  "vector-store.pre-rollback-",
  "vector-store.corrupt-",
  "vector-store.json.migrated-",
];

export const SQLITE_FORMAT_VERSION = 2;
const SQLITE_HEADER_MAGIC = Buffer.from("SQLite format 3\0", "binary");
const HEADER_READ_BYTES = 100;
const USER_VERSION_OFFSET = 60;

/** REQ-085: the store's format is unrecognized or newer than this build. */
export class KbStoreFormatError extends Error {
  readonly code: "kb_store_newer_format" | "kb_store_unrecognized_format";
  constructor(code: "kb_store_newer_format" | "kb_store_unrecognized_format", message: string) {
    super(message);
    this.name = "KbStoreFormatError";
    this.code = code;
  }
}

/** REQ-108: the store is a recognized SQLite file whose content is corrupt. */
export class KbStoreCorruptError extends Error {
  readonly code = "kb_store_corrupt" as const;
  readonly path: string;
  readonly sqliteCode: number | null;
  constructor(path: string, sqliteCode: number | null, message: string) {
    super(message);
    this.name = "KbStoreCorruptError";
    this.path = path;
    this.sqliteCode = sqliteCode;
  }
}

export type StoreProbeState = "new" | "ok" | "unrecognized" | "newer" | "corrupt" | "locked";

export interface StoreProbe {
  state: StoreProbeState;
  marker?: number;
  detail?: string;
  /** The underlying failure for `locked`, so `init()` can rethrow it unchanged. */
  error?: unknown;
}

export const SQLITE_SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chunks (
  id TEXT PRIMARY KEY,
  ingested_at INTEGER NOT NULL,
  encrypted INTEGER NOT NULL DEFAULT 0,
  payload BLOB NOT NULL,
  embedding BLOB,
  collection_key TEXT,
  source_type_key TEXT,
  freshness_tier_key TEXT
);
CREATE INDEX IF NOT EXISTS chunks_ingested ON chunks(ingested_at);
CREATE INDEX IF NOT EXISTS chunks_freshness ON chunks(freshness_tier_key, ingested_at);
CREATE INDEX IF NOT EXISTS chunks_scope ON chunks(collection_key, source_type_key, ingested_at);
CREATE INDEX IF NOT EXISTS chunks_source_type ON chunks(source_type_key, ingested_at);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  encrypted INTEGER NOT NULL DEFAULT 0,
  message BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS claims (
  id TEXT PRIMARY KEY,
  claim_key TEXT NOT NULL UNIQUE,
  first_seen_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  encrypted INTEGER NOT NULL DEFAULT 0,
  payload BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS claims_updated ON claims(updated_at);
CREATE TABLE IF NOT EXISTS claim_sources (
  claim_id TEXT NOT NULL,
  source_key TEXT NOT NULL,
  retrieved_at TEXT NOT NULL,
  encrypted INTEGER NOT NULL DEFAULT 0,
  payload BLOB NOT NULL,
  PRIMARY KEY (claim_id, source_key)
);
CREATE INDEX IF NOT EXISTS claim_sources_key ON claim_sources(source_key);
CREATE TABLE IF NOT EXISTS report_receipts (
  id TEXT PRIMARY KEY,
  report_key TEXT NOT NULL UNIQUE,
  encrypted INTEGER NOT NULL DEFAULT 0,
  payload BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS source_documents (
  source_key TEXT NOT NULL,
  collection_key TEXT NOT NULL,
  source_type_key TEXT NOT NULL,
  origin_key TEXT,
  encrypted INTEGER NOT NULL DEFAULT 0,
  payload BLOB NOT NULL,
  first_ingested_at INTEGER NOT NULL,
  first_chunk_order INTEGER NOT NULL,
  PRIMARY KEY (source_key, collection_key, source_type_key)
);
CREATE INDEX IF NOT EXISTS source_documents_scope_origin ON source_documents(collection_key, source_type_key, origin_key);
CREATE INDEX IF NOT EXISTS source_documents_origin ON source_documents(origin_key);
CREATE TABLE IF NOT EXISTS source_chunks (
  chunk_id TEXT PRIMARY KEY,
  source_key TEXT,
  collection_key TEXT NOT NULL,
  source_type_key TEXT NOT NULL,
  chunk_order INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS source_chunks_source ON source_chunks(source_key);
CREATE INDEX IF NOT EXISTS source_chunks_scope ON source_chunks(collection_key, source_type_key);
CREATE INDEX IF NOT EXISTS source_chunks_source_scope ON source_chunks(source_key, collection_key, source_type_key);
`;

export interface StorePragmas {
  /** Cache size in KiB; negative values are passed through as SQLite's KiB form. */
  cacheSizeKib?: number;
  mmapSizeBytes?: number;
}

export interface SqliteStoreOptions {
  secret?: ResolvedKey | null;
  encryptionEnabled?: boolean;
  fileName?: string;
  journalMode?: "WAL" | "DELETE";
  /** Internal benchmark override applied in openWritable after default pragmas. */
  pragmas?: StorePragmas;
  /**
   * REQ-108: recover a corrupt store instead of refusing it. The live store
   * passes `true`; scratch and migrated stores keep the default so a corrupt
   * temporary file is never silently replaced.
   */
  allowRecovery?: boolean;
  /** Header probe and recovery opener; injectable for tests. */
  openDatabase?: (path: string, options?: { readOnly?: boolean }) => DatabaseSync;
  /**
   * Migration guard: the legacy JSON store is the migration's own source and
   * must survive until the database commit and archive rename complete.
   */
  protectedLegacyPath?: string;
  /** Injectable sleep for index-lock tests (defaults to Atomics.wait). */
  lockSleep?: (ms: number) => void;
  /** Injectable backup writer for rebuild-backup failure tests. */
  backupWriter?: (db: DatabaseSync, sourcePath: string, destPath: string) => void;
  /** Injectable available-bytes probe for the pre-migration disk check. */
  freeSpaceBytes?: (dir: string) => number;
}

const defaultOpenDatabase = (path: string, options?: { readOnly?: boolean }): DatabaseSync =>
  options ? new DatabaseSync(path, options) : new DatabaseSync(path);

/**
 * REQ-085/REQ-108: classify a store file before anything opens it read-write.
 *
 * The magic and the marker come from the first 100 bytes, so no handle is
 * needed for the format decisions. Only a magic-bearing, marker-supported file
 * is opened (read-only) and checked with `PRAGMA quick_check`: an open plus a
 * schema read succeeds over a store with damaged pages, so the integrity read
 * is the only thing that detects latent corruption.
 *
 * Sidecars that the read-only open itself creates are removed when the result
 * is `locked` or `unrecognized`, so "the store was not touched" stays true for
 * those outcomes.
 */
export function probeStoreFile(
  path: string,
  open: (path: string, options?: { readOnly?: boolean }) => DatabaseSync = defaultOpenDatabase
): StoreProbe {
  if (!existsSync(path)) return { state: "new" };

  const header = Buffer.alloc(HEADER_READ_BYTES);
  let read = 0;
  {
    const fd = openSync(path, "r");
    try {
      read = readSync(fd, header, 0, HEADER_READ_BYTES, 0);
    } finally {
      closeSync(fd);
    }
  }
  if (read === 0) return { state: "new" }; // zero-byte file: SQLite treats it as a new database
  if (read < SQLITE_HEADER_MAGIC.length || !header.subarray(0, SQLITE_HEADER_MAGIC.length).equals(SQLITE_HEADER_MAGIC)) {
    return { state: "unrecognized", detail: "file does not start with the SQLite header" };
  }
  if (read < HEADER_READ_BYTES) {
    return { state: "corrupt", detail: "truncated SQLite header" };
  }
  const headerMarker = header.readUInt32BE(USER_VERSION_OFFSET);
  if (headerMarker > SQLITE_FORMAT_VERSION) {
    return { state: "newer", marker: headerMarker, detail: `store format ${headerMarker} is newer than supported ${SQLITE_FORMAT_VERSION}` };
  }

  const sidecars = [`${path}-wal`, `${path}-shm`];
  const preexisting = sidecars.filter((name) => existsSync(name));
  const cleanup = (): void => {
    for (const name of sidecars) {
      if (preexisting.includes(name)) continue;
      if (!existsSync(name)) continue;
      try {
        unlinkSync(name);
      } catch {
        // best effort: a sidecar that cannot be removed still belongs to the store
      }
    }
  };

  let db: DatabaseSync | null = null;
  let marker = headerMarker;
  try {
    db = open(path, { readOnly: true });
    // The raw main-file header can lag behind user_version committed through a
    // WAL; the read-only handle's PRAGMA sees the authoritative format marker.
    const versionRow = db.prepare("PRAGMA user_version").get() as
      | Record<string, unknown>
      | undefined;
    marker = Number(
      versionRow?.["user_version"] ?? Object.values(versionRow ?? {})[0] ?? headerMarker
    );
    if (marker > SQLITE_FORMAT_VERSION) {
      return { state: "newer", marker, detail: `store format ${marker} is newer than supported ${SQLITE_FORMAT_VERSION}` };
    }
    const rows = db.prepare("PRAGMA quick_check").all() as Array<Record<string, unknown>>;
    const values = rows.flatMap((row) => Object.values(row).map(String));
    if (values.length > 0 && values.every((value) => value.toLowerCase() === "ok")) {
      return { state: "ok", marker };
    }
    return { state: "corrupt", marker, detail: values.slice(0, 3).join("; ") };
  } catch (e) {
    const errcode = sqliteErrorCode(e);
    // A locked/busy/io/permission failure is not evidence of corruption: the
    // store may be healthy and merely unavailable right now.
    if (errcode === 11) return { state: "corrupt", marker, detail: errorMessage(e) };
    return { state: "locked", marker, detail: errorMessage(e), error: e };
  } finally {
    try {
      db?.close();
    } catch {
      // an unclosed read-only handle is released by the OS at process exit
    }
    cleanup();
  }
}

function sqliteErrorCode(error: unknown): number | null {
  const candidate = error as { errcode?: unknown; code?: unknown } | null;
  if (candidate && typeof candidate.errcode === "number") return candidate.errcode;
  return null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class SqliteStore implements KbStore {
  readonly backend = "sqlite" as const;
  readonly supportsClaims = true;
  readonly supportsReportReceipts = true;
  readonly path: string;
  private db: DatabaseSync | null = null;
  private metaCache: KbMeta | null = null;
  private opts: SqliteStoreOptions;
  private rowKey: Buffer | null = null;
  private encrypted = false;
  private salt: Buffer | null = null;
  /** REQ-085: the store generation this handle last observed. */
  private observedGeneration = 0;
  /** Set when a metadata value cannot be parsed during `meta()` (REQ-108). */
  private metaCorrupt: string | null = null;
  private corruptionBackup: string | null = null;
  /** Cached statements for the hot write/read paths; cleared on close/DDL. */
  private statements = new Map<string, StatementSync>();
  /** Nesting depth of write transactions (0 = no active outer transaction). */
  private transactionDepth = 0;
  /** On-disk chunk format version currently being read/written by this handle. */
  private storeFormatVersion = SQLITE_FORMAT_VERSION;
  /** Whether JSON1/json_each is usable on this connection (null = untested). */
  private jsonEachAvailable: boolean | null = null;
  /** Metadata deltas queued in an active write transaction until outer commit. */
  private pendingMetaDeltas: KbMetaDelta[] = [];

  constructor(storagePath: string, opts: SqliteStoreOptions = {}) {
    this.path = join(storagePath, opts.fileName ?? LIVE_SQLITE_STORE);
    this.opts = opts;
  }

  init(): void {
    const dir = dirname(this.path);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });

    const probe = probeStoreFile(this.path, this.openDatabase);
    switch (probe.state) {
      case "unrecognized":
        throw new KbStoreFormatError(
          "kb_store_unrecognized_format",
          `knowledge base store format is unrecognized: ${probe.detail ?? "unknown file layout"}`
        );
      case "newer":
        throw new KbStoreFormatError(
          "kb_store_newer_format",
          `knowledge base store was written by a newer version (format ${probe.marker}); this build supports up to ${SQLITE_FORMAT_VERSION}`
        );
      case "locked":
        throw probe.error instanceof Error ? probe.error : new Error(`knowledge base store is unavailable: ${probe.detail ?? "unknown error"}`);
      case "corrupt":
        if (!this.opts.allowRecovery) {
          throw new KbStoreCorruptError(this.path, null, `knowledge base store is corrupt: ${probe.detail ?? "integrity check failed"}`);
        }
        this.recoverCorruptStore();
        return;
      case "new":
        this.bootstrapFresh();
        return;
      case "ok": {
        const preflight = this.preflightExistingStore();
        this.bootstrapExisting(preflight, probe.marker ?? 0);
        return;
      }
    }
  }

  private get openDatabase(): (path: string, options?: { readOnly?: boolean }) => DatabaseSync {
    return this.opts.openDatabase ?? defaultOpenDatabase;
  }

  private openWritable(): void {
    this.statements.clear();
    this.transactionDepth = 0;
    this.jsonEachAvailable = null;
    this.pendingMetaDeltas = [];
    this.db = this.openDatabase(this.path);
    this.db.exec(`PRAGMA journal_mode = ${this.opts.journalMode ?? "WAL"}`);
    this.db.exec("PRAGMA busy_timeout = 5000");
    this.db.exec("PRAGMA secure_delete = ON");
    // Benchmark-adopted default (D-194): 16 MiB page cache improves warm p50
    // by 5.48% with a 8.6 MiB RSS increase, inside the 16 MiB allowance. The
    // internal benchmark override below still wins.
    this.db.exec("PRAGMA cache_size = -16384");
    const pragmas = this.opts.pragmas;
    if (pragmas?.cacheSizeKib !== undefined && Number.isFinite(pragmas.cacheSizeKib)) {
      const raw = Math.trunc(pragmas.cacheSizeKib);
      const value = raw > 0 ? -raw : raw;
      this.db.exec(`PRAGMA cache_size = ${value}`);
    }
    if (pragmas?.mmapSizeBytes !== undefined && Number.isFinite(pragmas.mmapSizeBytes)) {
      this.db.exec(`PRAGMA mmap_size = ${Math.max(0, Math.trunc(pragmas.mmapSizeBytes))}`);
    }
  }

  /** Prepare-once wrapper for statements on the cached hot paths. */
  private stmt(sql: string): StatementSync {
    if (!this.db) throw new Error("knowledge base store is not open");
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  private clearStatements(): void {
    this.statements.clear();
  }

  /** Execute the schema DDL and drop cached statements before reuse. */
  private execSchema(): void {
    if (!this.db) throw new Error("knowledge base store is not open");
    this.db.exec(SQLITE_SCHEMA);
    this.clearStatements();
  }

  /**
   * Read-only preflight for an existing store before anything opens it
   * writable. Verifies encryption state and reports the live index state so
   * bootstrap can choose the lock/backup/rebuild branch without writing.
   */
  private preflightExistingStore(): PreflightResult {
    const sidecars = [`${this.path}-wal`, `${this.path}-shm`];
    const preexisting = sidecars.filter((name) => existsSync(name));
    const cleanup = (): void => {
      for (const name of sidecars) {
        if (preexisting.includes(name)) continue;
        if (!existsSync(name)) continue;
        try {
          unlinkSync(name);
        } catch {
          // best effort: a sidecar that cannot be removed still belongs to the store
        }
      }
    };
    let db: DatabaseSync | null = null;
    try {
      db = this.openDatabase(this.path, { readOnly: true });
      const tables = new Set<string>();
      for (const row of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>) {
        tables.add(row.name);
      }
      const hasMeta = tables.has("meta");
      const hasChunks = tables.has("chunks");
      if (hasChunks !== hasMeta) {
        throw new KbStoreFormatError("kb_store_unrecognized_format", "knowledge base store is missing required tables");
      }
      const hasSourceDocuments = tables.has("source_documents");
      const hasSourceChunks = tables.has("source_chunks");
      const metaValue = (key: string): string | null => {
        if (!hasMeta) return null;
        const row = db!.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
        return row?.value ?? null;
      };
      const rawEncryption = metaValue("encryption");
      const rawSalt = metaValue("salt");
      const generationRaw = metaValue("generation");
      const generation = generationRaw === null ? 0 : Number(generationRaw) || 0;
      const state = metaValue("source_index_state");
      const sourceIndexGeneration = metaValue("source_index_generation");
      const summaryVersion = metaValue("source_index_summary_version");
      const count = (table: string, exists: boolean): number => {
        if (!exists) return 0;
        const row = db!.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number } | undefined;
        return row?.n ?? 0;
      };
      const chunkCount = count("chunks", hasChunks);
      const sourceDocumentsRows = count("source_documents", hasSourceDocuments);
      const sourceChunksRows = count("source_chunks", hasSourceChunks);
      if (rawEncryption === "1") {
        if (!this.opts.secret || !rawSalt) {
          throw new Error("knowledge base is encrypted but no key is available");
        }
        const key = deriveRowKey(this.opts.secret, Buffer.from(rawSalt, "base64"));
        const check = metaValue("check");
        let ok = false;
        try {
          ok = Boolean(check) && openRow(key, Buffer.from(check!, "base64")).toString("utf-8") === "ok";
        } catch {
          ok = false;
        }
        if (!ok) throw new Error("knowledge base key does not match the encrypted store");
      }
      return {
        rawEncryption,
        rawSalt,
        generation,
        state,
        sourceIndexGeneration,
        summaryVersion,
        chunkCount,
        hasMeta,
        hasChunks,
        hasSourceDocuments,
        hasSourceChunks,
        sourceDocumentsRows,
        sourceChunksRows,
      };
    } finally {
      try {
        db?.close();
      } catch {
        // an unclosed read-only handle is released by the OS at process exit
      }
      cleanup();
    }
  }

  /** Create and initialize a brand-new store, including the ready marker. */
  private bootstrapFresh(): void {
    try {
      this.openWritable();
      this.observedGeneration = 0;
      this.execSchema();
      this.db!.exec(`PRAGMA user_version = ${SQLITE_FORMAT_VERSION}`);
      this.writeRawMeta("generation", "0");
      this.writeRawMeta("source_index_state", "ready");
      this.writeRawMeta("source_index_generation", "0");
      this.writeRawMeta("source_index_summary_version", String(SOURCE_SUMMARY_VERSION));
      this.startup(false, false);
    } catch (e) {
      this.db?.close();
      this.db = null;
      throw e;
    }
  }

  private cleanEmptyExistingStore(preflight: PreflightResult): void {
    const cleanAndReady =
      preflight.state === "ready" &&
      preflight.sourceIndexGeneration === String(preflight.generation) &&
      preflight.summaryVersion === String(SOURCE_SUMMARY_VERSION) &&
      preflight.hasSourceDocuments &&
      preflight.hasSourceChunks &&
      preflight.sourceDocumentsRows === 0 &&
      preflight.sourceChunksRows === 0;
    if (!cleanAndReady) {
      this.transaction(() => {
        this.db!.exec("DELETE FROM source_documents");
        this.db!.exec("DELETE FROM source_chunks");
        this.writeRawMeta("source_index_state", "ready");
        this.writeRawMeta("source_index_generation", String(this.readGenerationRaw()));
        this.writeRawMeta("source_index_summary_version", String(SOURCE_SUMMARY_VERSION));
      });
    }
  }

  /** Open an existing store through the lock/backup/rebuild branch ordering. */
  private bootstrapExisting(preflight: PreflightResult, formatVersion: number): void {
    try {
      this.storeFormatVersion = formatVersion >= SQLITE_FORMAT_VERSION ? SQLITE_FORMAT_VERSION : 1;
      this.openWritable();
      this.observedGeneration = preflight.generation;
      this.encrypted = preflight.rawEncryption === "1";
      this.salt = preflight.rawSalt ? Buffer.from(preflight.rawSalt, "base64") : null;
      if (this.encrypted && this.opts.secret && this.salt) {
        this.rowKey = deriveRowKey(this.opts.secret, this.salt);
      } else {
        this.rowKey = null;
      }
      const willEnableEncryption =
        preflight.rawEncryption !== "1" && this.opts.encryptionEnabled === true && Boolean(this.opts.secret);
      const needsRebuild =
        preflight.chunkCount > 0 &&
        (preflight.state !== "ready" ||
          preflight.sourceIndexGeneration !== String(preflight.generation) ||
          preflight.summaryVersion !== String(SOURCE_SUMMARY_VERSION) ||
          !preflight.hasSourceDocuments ||
          !preflight.hasSourceChunks ||
          preflight.sourceChunksRows !== preflight.chunkCount);
      const needsMigration = this.storeFormatVersion < SQLITE_FORMAT_VERSION;

      if (needsMigration) {
        // One lock spans the backup, format migration, optional VACUUM/rebuild,
        // and startup so a concurrent opener cannot interleave v1/v2 writes.
        const release = this.acquireIndexRebuildLock();
        try {
          if (preflight.chunkCount === 0) {
            if (preflight.rawEncryption === "1") {
              const dest = this.formatMigrationBackupPath(true);
              this.backupStoreForFormatMigration(dest);
              this.migrateStoreToV2(dest);
            } else if (willEnableEncryption) {
              this.ensureLegacyAuxTables();
              this.enableEncryption(this.opts.secret!);
              const dest = this.formatMigrationBackupPath(true);
              this.backupStoreForFormatMigration(dest);
              this.migrateStoreToV2(dest);
            } else {
              const dest = this.formatMigrationBackupPath(false);
              this.backupStoreForFormatMigration(dest);
              this.migrateStoreToV2(dest);
            }
            this.execSchema();
            this.cleanEmptyExistingStore(preflight);
            this.startup(true, true);
            return;
          }

          if (preflight.rawEncryption === "1") {
            const dest = this.formatMigrationBackupPath(true);
            this.backupStoreForFormatMigration(dest);
            this.migrateStoreToV2(dest);
          } else if (willEnableEncryption) {
            this.ensureLegacyAuxTables();
            if (needsRebuild) {
              this.transaction(() => {
                if (preflight.hasSourceDocuments) this.db!.exec("DELETE FROM source_documents");
                if (preflight.hasSourceChunks) this.db!.exec("DELETE FROM source_chunks");
                this.writeRawMeta("source_index_state", "rebuild");
                this.writeRawMeta("source_index_generation", "0");
              });
            }
            this.enableEncryption(this.opts.secret!);
            const dest = this.formatMigrationBackupPath(true);
            this.backupStoreForFormatMigration(dest);
            this.migrateStoreToV2(dest);
          } else {
            const dest = this.formatMigrationBackupPath(false);
            this.backupStoreForFormatMigration(dest);
            this.migrateStoreToV2(dest);
          }
          this.migrateVacuumIfNeeded();
          this.execSchema();
          // The pre-format backup above already preserves the v1 store; the
          // derived source-index rebuild must not take a second full copy.
          this.startup(true, true);
        } finally {
          release();
        }
        return;
      }

      if (preflight.chunkCount === 0) {
        const release = this.acquireIndexRebuildLock();
        try {
          this.execSchema();
          this.cleanEmptyExistingStore(preflight);
          this.startup(true, true);
        } finally {
          release();
        }
        return;
      }

      if (needsRebuild && !willEnableEncryption) {
        const release = this.acquireIndexRebuildLock();
        try {
          const dest = join(
            dirname(this.path),
            `vector-store.pre-rollback-${Date.now()}.sqlite${preflight.rawEncryption === "1" ? ".enc" : ""}`
          );
          this.backupStoreForIndexRebuild(dest, "pre_schema");
          this.execSchema();
          this.startup(true, true);
        } finally {
          release();
        }
        return;
      }

      if (needsRebuild && willEnableEncryption) {
        const release = this.acquireIndexRebuildLock();
        try {
          const dest = join(dirname(this.path), `vector-store.pre-rollback-${Date.now()}.sqlite.enc`);
          this.transaction(() => {
            if (preflight.hasSourceDocuments) this.db!.exec("DELETE FROM source_documents");
            if (preflight.hasSourceChunks) this.db!.exec("DELETE FROM source_chunks");
            this.writeRawMeta("source_index_state", "rebuild");
            this.writeRawMeta("source_index_generation", "0");
          });
          this.enableEncryption(this.opts.secret!);
          this.backupStoreForIndexRebuild(dest, "post_transition");
          this.execSchema();
          this.startup(true, true);
        } finally {
          release();
        }
        return;
      }

      this.execSchema();
      this.startup(false, false);
    } catch (e) {
      this.db?.close();
      this.db = null;
      throw e;
    }
  }

  /** Make sure a v1 store has the auxiliary tables encryption reseal reads. */
  private ensureLegacyAuxTables(): void {
    if (!this.db) return;
    this.db.exec(`
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  encrypted INTEGER NOT NULL DEFAULT 0,
  message BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS claims (
  id TEXT PRIMARY KEY,
  claim_key TEXT NOT NULL UNIQUE,
  first_seen_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  encrypted INTEGER NOT NULL DEFAULT 0,
  payload BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS claim_sources (
  claim_id TEXT NOT NULL,
  source_key TEXT NOT NULL,
  retrieved_at TEXT NOT NULL,
  encrypted INTEGER NOT NULL DEFAULT 0,
  payload BLOB NOT NULL,
  PRIMARY KEY (claim_id, source_key)
);
CREATE TABLE IF NOT EXISTS report_receipts (
  id TEXT PRIMARY KEY,
  report_key TEXT NOT NULL UNIQUE,
  encrypted INTEGER NOT NULL DEFAULT 0,
  payload BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS source_documents (
  source_key TEXT NOT NULL,
  collection_key TEXT NOT NULL,
  source_type_key TEXT NOT NULL,
  origin_key TEXT,
  encrypted INTEGER NOT NULL DEFAULT 0,
  payload BLOB NOT NULL,
  first_ingested_at INTEGER NOT NULL,
  first_chunk_order INTEGER NOT NULL,
  PRIMARY KEY (source_key, collection_key, source_type_key)
);
CREATE TABLE IF NOT EXISTS source_chunks (
  chunk_id TEXT PRIMARY KEY,
  source_key TEXT,
  collection_key TEXT NOT NULL,
  source_type_key TEXT NOT NULL,
  chunk_order INTEGER NOT NULL
);
`);
  }

  private formatMigrationBackupPath(sealed: boolean): string {
    const suffix = sealed ? ".sqlite.enc" : ".sqlite";
    let ms = Date.now();
    while (true) {
      const dest = join(dirname(this.path), `vector-store.pre-format-${ms}${suffix}`);
      if (!existsSync(dest)) return dest;
      ms++;
    }
  }

  private availableFreeSpaceBytes(dir: string): number {
    if (this.opts.freeSpaceBytes) return this.opts.freeSpaceBytes(dir);
    try {
      const fsInfo = statfsSync(dir);
      return Number(fsInfo.bavail) * Number(fsInfo.bsize);
    } catch {
      // A filesystem that cannot report free space must not block upgrades;
      // the backup writer still surfaces a real disk-full failure.
      return Number.MAX_SAFE_INTEGER;
    }
  }

  private backupStoreForFormatMigration(destPath: string): void {
    const storeSize = existsSync(this.path) ? statSync(this.path).size : 0;
    const required = storeSize + Math.max(64 * 1024 * 1024, Math.floor(storeSize * 0.5));
    const free = this.availableFreeSpaceBytes(dirname(this.path));
    if (free < required) {
      throw new KbBackupError(
        `insufficient disk space for knowledge-base upgrade backup: required ${required} bytes, free ${free} bytes. Close other processes using the knowledge base, free disk space, and retry startup; the store has not been modified`,
        "pre_schema"
      );
    }
    this.writeVerifiedBackup(destPath, "pre_schema");
  }

  private migrateStoreToV2(backupPath: string): void {
    if (!this.db) throw new Error("knowledge base store is not open");
    this.transaction(() => {
      const cols = new Set(
        (this.db!.prepare("PRAGMA table_info(chunks)").all() as Array<{ name: string }>).map(
          (row) => row.name
        )
      );
      const additions: Array<[string, string]> = [
        ["embedding", "BLOB"],
        ["collection_key", "TEXT"],
        ["source_type_key", "TEXT"],
        ["freshness_tier_key", "TEXT"],
      ];
      for (const [name, type] of additions) {
        if (!cols.has(name)) this.db!.exec(`ALTER TABLE chunks ADD COLUMN ${name} ${type}`);
      }
      this.clearStatements();
      const hasEmbeddingColumn = cols.has("embedding");
      const selectBatch = this.db!.prepare(
        hasEmbeddingColumn
          ? "SELECT rowid AS rowid, id AS id, encrypted AS encrypted, payload AS payload, embedding AS embedding FROM chunks WHERE rowid > ? ORDER BY rowid LIMIT 200"
          : "SELECT rowid AS rowid, id AS id, encrypted AS encrypted, payload AS payload FROM chunks WHERE rowid > ? ORDER BY rowid LIMIT 200"
      );
      const update = this.db!.prepare(
        "UPDATE chunks SET payload = ?, embedding = ?, collection_key = ?, source_type_key = ?, freshness_tier_key = ?, encrypted = ? WHERE rowid = ?"
      );
      let lastRowid = 0;
      while (true) {
        const rows = selectBatch.all(lastRowid) as Array<{
          rowid: number;
          id: string;
          encrypted: number;
          payload: Uint8Array;
          embedding?: Uint8Array;
        }>;
        if (rows.length === 0) break;
        const decoded: Array<{ rowid: number; chunk: KbChunk }> = [];
        for (const row of rows) {
          lastRowid = Number(row.rowid);
          if (!(row.payload instanceof Uint8Array)) {
            throw new Error("chunk row could not be decoded during format migration");
          }
          const record = this.openPayloadJson(row.payload, Number(row.encrypted));
          if (!record) {
            throw new Error("chunk row could not be decoded during format migration");
          }
          let embedding = record["embedding"];
          if (Array.isArray(embedding)) {
            // Legacy JSON payloads encoded non-finite vector entries (NaN) as
            // null; arithmetic treated them as zero, so zero preserves scores.
            embedding = embedding.map((value) =>
              typeof value === "number" && Number.isFinite(value) ? value : 0
            );
          } else {
            if (!(row.embedding instanceof Uint8Array)) {
              throw new Error("chunk embedding could not be decoded during format migration");
            }
            const decodedEmbedding = this.decodeEmbeddingColumn(
              row.embedding,
              Number(row.encrypted)
            );
            if (!decodedEmbedding) {
              throw new Error("chunk embedding could not be decoded during format migration");
            }
            embedding = decodedEmbedding;
          }
          decoded.push({
            rowid: Number(row.rowid),
            chunk: { ...record, embedding } as unknown as KbChunk,
          });
        }
        for (const item of decoded) {
          const chunk = item.chunk;
          update.run(
            this.encodePayload(chunk),
            this.encodeEmbeddingColumn(chunk.embedding),
            this.keyedHash(chunk.collection),
            this.keyedHash(chunk.source_type),
            this.keyedHash(chunk.freshness_tier ?? ""),
            this.encrypted ? 1 : 0,
            item.rowid
          );
        }
      }
      this.execSchema();
      this.db!.exec(`PRAGMA user_version = ${SQLITE_FORMAT_VERSION}`);
      this.appendEvent(
        `Store format migrated from v1 to ${SQLITE_FORMAT_VERSION} at ${new Date().toISOString()}. Backup: ${basename(backupPath)}`
      );
    });
    this.checkpointFormatMarker();
    this.storeFormatVersion = SQLITE_FORMAT_VERSION;
  }

  /**
   * REQ-085: a downgrade check reads the raw main-file header at offset 60.
   * After a WAL-mode migration the committed user_version can still live only
   * in the -wal file, so checkpoint with a bounded retry and record an event
   * if another connection keeps the checkpoint busy.
   */
  private checkpointFormatMarker(): void {
    if (!this.db) return;
    const sleep =
      this.opts.lockSleep ??
      ((ms: number): void => {
        const buf = new Int32Array(new SharedArrayBuffer(4));
        Atomics.wait(buf, 0, 0, ms);
      });
    for (let attempt = 0; attempt < 5; attempt++) {
      let busy = true;
      try {
        const rows = this.db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").all() as Array<
          Record<string, unknown>
        >;
        busy = Number(rows[0]?.["busy"] ?? 0) !== 0;
      } catch {
        // A checkpoint failure is retried briefly below; the migration itself
        // has already committed and the close/startup flush remains a backup.
        busy = true;
      }
      if (!busy) return;
      if (attempt < 4) sleep(25 * (attempt + 1));
    }
    try {
      this.appendEvent(
        `Format marker checkpoint remained busy at ${new Date().toISOString()}; the next close/startup flush will write the marker.`
      );
    } catch {
      // event history is best effort when the checkpoint is already busy
    }
  }

  private migrateVacuumIfNeeded(): void {
    if (!this.db) return;
    const row = this.db.prepare("PRAGMA freelist_count").get() as
      | Record<string, unknown>
      | undefined;
    const freelist = Number(
      row?.["freelist_count"] ?? Object.values(row ?? {})[0] ?? 0
    );
    if (!(freelist > 1024)) return;
    this.transaction(() => {
      this.writeRawMeta("source_index_state", "rebuild");
      this.writeRawMeta("source_index_generation", "0");
    });
    this.db.exec("VACUUM");
    this.clearStatements();
    this.purgeAndRebuildSourceIndex();
  }

  private startup(alreadyLocked: boolean, backupAlreadyTaken: boolean): void {
    // REQ-085: remember the generation this handle opened at, so a later write
    // can detect another instance advancing the store in between.
    this.observedGeneration = this.readGenerationRaw();
    const marker = this.rawMeta("encryption");
    this.salt = this.rawMeta("salt") ? Buffer.from(this.rawMeta("salt")!, "base64") : null;
    if (marker === "1") {
      if (!this.opts.secret || !this.salt) {
        throw new Error("knowledge base is encrypted but no key is available");
      }
      this.rowKey = deriveRowKey(this.opts.secret, this.salt);
      this.encrypted = true;
      if (!this.verifyKey(this.opts.secret)) {
        throw new Error("knowledge base key does not match the encrypted store");
      }
      // REQ-084: opening an encrypted store must not leave a plaintext
      // migration/corruption archive behind (for example one created by the
      // migration that just completed, or by an interrupted earlier run).
      this.removePlaintextArchives();
    } else if (this.opts.encryptionEnabled) {
      if (!this.opts.secret) throw new Error("encryption is enabled but no key is available");
      this.enableEncryption(this.opts.secret);
    }

    let release: (() => void) | null = null;
    try {
      let needsRebuildNow = this.liveNeedsRebuild();
      if (needsRebuildNow) {
        if (!alreadyLocked) {
          release = this.acquireIndexRebuildLock();
          needsRebuildNow = this.liveNeedsRebuild();
        }
        if (needsRebuildNow) {
          if (!backupAlreadyTaken) {
            const rawEncryption = this.rawMeta("encryption");
            const dest = join(
              dirname(this.path),
              `vector-store.pre-rollback-${Date.now()}.sqlite${rawEncryption === "1" ? ".enc" : ""}`
            );
            this.backupStoreForIndexRebuild(dest, "post_transition");
          }
          this.purgeAndRebuildSourceIndex();
        }
      }
    } finally {
      release?.();
    }

    // REQ-108: a metadata value that cannot be parsed must not be fatal. Force
    // one parse so the guard runs, then preserve the pre-repair file before the
    // caller rebuilds the index.
    this.meta();
    if (this.metaCorrupt) {
      // An encrypted store's copy is ciphertext; use a non-archive suffix so the
      // plaintext-archive sweep does not reap it on the next open (REQ-084).
      const suffix = this.encrypted ? "sqlite.enc" : "sqlite";
      const backup = join(dirname(this.path), `vector-store.corrupt-${Date.now()}.${suffix}`);
      try {
        this.db?.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      } catch {
        // best effort: a busy checkpoint still leaves a usable main file
      }
      copyFileSync(this.path, backup);
      chmodSync(backup, 0o600);
      this.corruptionBackup = backup;
    }
    this.hardenPermissions();
  }

  /**
   * REQ-108: preserve a corrupt store as a backup, continue with an empty one,
   * and report the recovery as a status event.
   *
   * Order is backup → create → verify → report, and any failure restores the
   * archive: a recovery attempt must never leave the operator with neither the
   * original nor a working store.
   */
  private recoverCorruptStore(): void {
    const dir = dirname(this.path);
    const base = `vector-store.corrupt-${Date.now()}`;
    // The plaintext suffix stays an archive artifact (so the plaintext sweep can
    // reap it once encryption is on); the `.enc` suffix deliberately does not
    // match, so a possibly-ciphertext backup is never reaped (REQ-084).
    const suffix = this.opts.encryptionEnabled ? ".sqlite.enc" : ".sqlite";
    const archiveMain = join(dir, `${base}${suffix}`);
    if (existsSync(archiveMain)) {
      throw new Error(`corruption backup already exists: ${archiveMain}`);
    }

    const moved: Array<{ from: string; to: string }> = [];
    try {
      this.db?.close();
      this.db = null;
      const sources: Array<{ from: string; side: string }> = [
        { from: this.path, side: "" },
        { from: `${this.path}-wal`, side: "-wal" },
        { from: `${this.path}-shm`, side: "-shm" },
      ];
      for (const source of sources) {
        if (!existsSync(source.from)) continue;
        const to = join(dir, `${base}${suffix}${source.side}`);
        renameSync(source.from, to);
        chmodSync(to, 0o600);
        moved.push({ from: source.from, to });
      }
      // A sidecar recreated between the rename and the creation would otherwise
      // attach to the new store.
      for (const name of [`${this.path}-wal`, `${this.path}-shm`]) {
        if (existsSync(name)) unlinkSync(name);
      }
      this.bootstrapFresh();
      // Verify before reporting: a store that cannot answer a trivial query is
      // not a recovery.
      this.db!.prepare("SELECT count(*) AS n FROM chunks").get();
    } catch (e) {
      try {
        this.db?.close();
      } catch {
        // already closed
      }
      this.db = null;
      for (const name of [this.path, `${this.path}-wal`, `${this.path}-shm`]) {
        try {
          if (existsSync(name)) unlinkSync(name);
        } catch {
          // best effort; the restore below is the authority
        }
      }
      for (const item of moved.reverse()) {
        try {
          renameSync(item.to, item.from);
        } catch {
          // the original error is the one worth reporting
        }
      }
      throw e;
    }
    this.appendEvent(
      `Storage corruption detected at ${new Date().toISOString()}. Backup: ${archiveMain}. Starting with an empty knowledge base.`
    );
  }

  /**
   * REQ-108: report and clear a corrupt-metadata flag discovered during
   * `meta()`, together with the preserved backup path (null when none).
   */
  takeMetaCorruption(): { key: string; backup: string | null } | null {
    if (!this.metaCorrupt) return null;
    const result = { key: this.metaCorrupt, backup: this.corruptionBackup };
    this.metaCorrupt = null;
    this.corruptionBackup = null;
    return result;
  }

  private hardenPermissions(): void {
    for (const name of [this.path, `${this.path}-wal`, `${this.path}-shm`]) {
      if (existsSync(name)) {
        try {
          chmodSync(name, 0o600);
        } catch {
          // best effort; the directory is 0700
        }
      }
    }
  }

  private rawMeta(key: string): string | null {
    if (!this.db) return null;
    const row = this.stmt("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  private writeRawMeta(key: string, value: string): void {
    if (!this.db) throw new Error("knowledge base store is not open");
    this.stmt("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(key, value);
  }

  // --- Rebuild lock, backup, and restartable source-index rebuild -----------

  private acquireIndexRebuildLock(): () => void {
    const lockPath = join(dirname(this.path), `${basename(this.path)}.index-lock`);
    const startedAt = Date.now();
    const payload = JSON.stringify({ pid: process.pid, startedAt });
    const sleep =
      this.opts.lockSleep ??
      ((ms: number): void => {
        const buf = new Int32Array(new SharedArrayBuffer(4));
        Atomics.wait(buf, 0, 0, ms);
      });
    const readState = (): { valid: true; pid: number } | { valid: false } => {
      try {
        const parsed = JSON.parse(readFileSync(lockPath, "utf-8")) as { pid?: unknown };
        if (typeof parsed.pid === "number" && Number.isInteger(parsed.pid) && parsed.pid > 0) {
          return { valid: true, pid: parsed.pid };
        }
        return { valid: false };
      } catch {
        return { valid: false };
      }
    };
    const pidAlive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "ESRCH") return false;
        // EPERM and other errors mean the pid exists or cannot be probed.
        return true;
      }
    };
    const unlinkOrThrow = (): void => {
      try {
        unlinkSync(lockPath);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
        throw new KbIndexLockError(`index lock could not be cleared: ${errorMessage(e)}`);
      }
    };
    const tryCreate = (): boolean => {
      let fd: number;
      try {
        fd = openSync(lockPath, "wx", 0o600);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw e;
      }
      try {
        try {
          writeFileSync(fd, payload);
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
      } catch (e) {
        try {
          unlinkSync(lockPath);
        } catch {
          // best effort: remove the just-created lock after a failed write
        }
        throw e;
      }
      return true;
    };
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      try {
        const content = readFileSync(lockPath, "utf-8");
        const parsed = JSON.parse(content) as { pid?: unknown; startedAt?: unknown };
        if (parsed.pid === process.pid && parsed.startedAt === startedAt) {
          try {
            unlinkSync(lockPath);
          } catch {
            // best effort: the lock belongs to this process and is being released
          }
        }
      } catch {
        // unreadable or already removed: never unlink a lock we cannot verify
      }
    };

    if (tryCreate()) return release;
    let recovered = false;
    while (true) {
      let state = readState();
      if (!state.valid) {
        if (recovered) throw new KbIndexLockError("index lock file is unreadable");
        sleep(250);
        state = readState();
        if (!state.valid) {
          unlinkOrThrow();
          recovered = true;
          if (tryCreate()) return release;
          const after = readState();
          if (!after.valid) throw new KbIndexLockError("index lock file is unreadable");
          state = after;
        }
      }
      if (!pidAlive(state.pid)) {
        if (recovered) throw new KbIndexLockError("index lock is stale and could not be cleared");
        unlinkOrThrow();
        recovered = true;
        if (tryCreate()) return release;
        const after = readState();
        if (!after.valid) throw new KbIndexLockError("index lock file is unreadable");
        if (!pidAlive(after.pid)) throw new KbIndexLockError("index lock is stale and could not be cleared");
        state = after;
      }
      // A live holder: poll for up to 30 s (300 x 100 ms).
      for (let attempt = 0; attempt < 300; attempt++) {
        sleep(100);
        if (tryCreate()) return release;
      }
      throw new KbIndexLockError("knowledge-base index rebuild is in progress");
    }
  }

  private writeVerifiedBackup(
    destPath: string,
    phase: "pre_schema" | "post_transition"
  ): void {
    if (existsSync(destPath)) {
      throw new KbBackupError(`backup destination already exists: ${destPath}`, phase);
    }
    const cleanupPartial = (): void => {
      try {
        if (existsSync(destPath)) unlinkSync(destPath);
      } catch {
        // best effort: a partial backup must not be kept
      }
    };
    const defaultWriter = (db: DatabaseSync, sourcePath: string, dest: string): void => {
      let checkpointReady = false;
      try {
        const rows = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").all() as Array<Record<string, unknown>>;
        checkpointReady = Number(rows[0]?.["busy"] ?? 0) === 0;
      } catch {
        checkpointReady = false;
      }
      if (checkpointReady) {
        copyFileSync(sourcePath, dest);
        return;
      }
      try {
        db.exec("VACUUM INTO '" + dest.replaceAll("'", "''") + "'");
        return;
      } catch (e) {
        throw new KbBackupError(`backup failed: ${errorMessage(e)}`, phase);
      }
    };
    try {
      (this.opts.backupWriter ?? defaultWriter)(this.db!, this.path, destPath);
    } catch (e) {
      cleanupPartial();
      if (e instanceof KbBackupError) throw e;
      throw new KbBackupError(`backup failed: ${errorMessage(e)}`, phase);
    }
    try {
      if (statSync(destPath).size <= 0) {
        cleanupPartial();
        throw new KbBackupError("backup is empty", phase);
      }
      chmodSync(destPath, 0o600);
      const probe = probeStoreFile(destPath, this.openDatabase);
      if (probe.state !== "ok") {
        cleanupPartial();
        throw new KbBackupError("backup integrity check failed", phase);
      }
    } catch (e) {
      cleanupPartial();
      if (e instanceof KbBackupError) throw e;
      throw new KbBackupError(`backup failed: ${errorMessage(e)}`, phase);
    }
  }

  private backupStoreForIndexRebuild(destPath: string, phase: "pre_schema" | "post_transition"): void {
    this.writeVerifiedBackup(destPath, phase);
    const suffix = destPath.endsWith(".sqlite.enc") ? ".sqlite.enc" : ".sqlite";
    this.pruneIndexBackups(dirname(destPath), suffix, destPath);
    this.appendEvent(`Source index backup at ${new Date().toISOString()}: ${basename(destPath)}`);
  }

  private pruneIndexBackups(dir: string, suffix: ".sqlite" | ".sqlite.enc", keepPath: string): string[] {
    const keep = basename(keepPath);
    const matcher =
      suffix === ".sqlite.enc"
        ? /^vector-store\.pre-rollback-\d+\.sqlite\.enc$/
        : /^vector-store\.pre-rollback-\d+\.sqlite$/;
    const pruned: string[] = [];
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return pruned;
    }
    for (const name of names) {
      if (name === keep || !matcher.test(name)) continue;
      try {
        unlinkSync(join(dir, name));
        pruned.push(name);
      } catch {
        try {
          this.appendEvent(`Source index backup prune failed at ${new Date().toISOString()}: ${name}`);
        } catch {
          // event history is best effort during prune cleanup
        }
      }
    }
    return pruned;
  }

  private liveNeedsRebuild(): boolean {
    if (!this.db) return false;
    const chunkCount = this.chunkCount();
    if (chunkCount === 0) return false;
    const state = this.rawMeta("source_index_state");
    const marker = this.rawMeta("source_index_generation");
    const summaryVersion = this.rawMeta("source_index_summary_version");
    const hasTable = (name: string): boolean =>
      Boolean(
        this.db!.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)
      );
    const hasSourceDocuments = hasTable("source_documents");
    const hasSourceChunks = hasTable("source_chunks");
    if (
      state !== "ready" ||
      marker !== String(this.readGenerationRaw()) ||
      summaryVersion !== String(SOURCE_SUMMARY_VERSION) ||
      !hasSourceDocuments ||
      !hasSourceChunks
    ) {
      return true;
    }
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM source_chunks").get() as { n: number } | undefined;
    return (row?.n ?? 0) !== chunkCount;
  }

  /**
   * Restartable clear-and-rebuild of the derived source index from chunks.
   * Caller holds the rebuild lock. Each batch commits while state stays
   * `rebuild`; the final transaction flips the marker to `ready`.
   */
  private purgeAndRebuildSourceIndex(): void {
    if (!this.db) throw new Error("knowledge base store is not open");
    this.transaction(() => {
      this.db!.exec("DELETE FROM source_documents");
      this.db!.exec("DELETE FROM source_chunks");
      this.writeRawMeta("source_index_state", "rebuild");
      this.writeRawMeta("source_index_generation", "0");
    });
    let lastIngested: number | null = null;
    let lastRowid = 0;
    const batchSize = 500;
    const firstBatchStmt = this.db.prepare(
      "SELECT rowid AS rowid, ingested_at AS ingested_at, payload AS payload FROM chunks ORDER BY ingested_at, rowid LIMIT ?"
    );
    const nextBatchStmt = this.db.prepare(
      "SELECT rowid AS rowid, ingested_at AS ingested_at, payload AS payload FROM chunks WHERE (ingested_at, rowid) > (?, ?) ORDER BY ingested_at, rowid LIMIT ?"
    );
    const insertSourceChunk = this.db.prepare(
      "INSERT OR REPLACE INTO source_chunks (chunk_id, source_key, collection_key, source_type_key, chunk_order) VALUES (?, ?, ?, ?, ?)"
    );
    const insertSourceDocument = this.db.prepare(
      `INSERT OR REPLACE INTO source_documents
        (source_key, collection_key, source_type_key, origin_key, encrypted, payload, first_ingested_at, first_chunk_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const hashCache = new Map<string, string>();
    const hashOf = (value: string): string => {
      let hashed = hashCache.get(value);
      if (hashed === undefined) {
        hashed = this.keyedHash(value);
        hashCache.set(value, hashed);
      }
      return hashed;
    };
    const summaryCache = new Map<string, SourceDocumentSummary | null>();
    while (true) {
      const rows: Array<{ rowid: number; ingested_at: number; payload: Uint8Array }> =
        lastIngested === null
          ? (firstBatchStmt.all(batchSize) as Array<{
              rowid: number;
              ingested_at: number;
              payload: Uint8Array;
            }>)
          : (nextBatchStmt.all(lastIngested, lastRowid, batchSize) as Array<{
              rowid: number;
              ingested_at: number;
              payload: Uint8Array;
            }>);
      if (rows.length === 0) break;
      const chunkRows: KbChunkRow[] = [];
      for (const row of rows) {
        lastIngested = Number(row.ingested_at);
        lastRowid = Number(row.rowid);
        if (!(row.payload instanceof Uint8Array)) continue;
        const chunk = this.decodeChunkForSourceIndex(row.payload);
        if (chunk) chunkRows.push({ chunk, rowid: Number(row.rowid) });
      }
      const changed = new Map<string, SourceDocumentSummary>();
      this.transaction(() => {
        for (const row of chunkRows) {
          const { chunk, rowid } = row;
          const sourceKey = chunk.source_url === "" ? null : hashOf(chunk.source_url);
          const collectionKey = hashOf(chunk.collection);
          const sourceTypeKey = hashOf(chunk.source_type);
          insertSourceChunk.run(chunk.id, sourceKey, collectionKey, sourceTypeKey, rowid);
          if (sourceKey === null) continue;
          const scopeKey = this.scopeMapKey(sourceKey, collectionKey, sourceTypeKey);
          const existing = summaryCache.get(scopeKey) ?? null;
          const next = applyChunkToSummary(existing, row);
          summaryCache.set(scopeKey, next);
          if (next) changed.set(scopeKey, next);
        }
        for (const summary of changed.values()) {
          const sourceKey = hashOf(summary.source_url);
          const collectionKey = hashOf(summary.collection);
          const sourceTypeKey = hashOf(summary.source_type);
          const originKey = summary.origin_identity === null ? null : hashOf(summary.origin_identity);
          insertSourceDocument.run(
            sourceKey,
            collectionKey,
            sourceTypeKey,
            originKey,
            this.encrypted ? 1 : 0,
            this.encodeSourceSummary(summary),
            summary.first_ingested_at,
            summary.first_chunk_order
          );
        }
      });
    }
    this.transaction(() => {
      this.writeRawMeta("source_index_state", "ready");
      this.writeRawMeta("source_index_generation", String(this.readGenerationRaw()));
      this.writeRawMeta("source_index_summary_version", String(SOURCE_SUMMARY_VERSION));
    });
    const countRow = this.db.prepare("SELECT COUNT(*) AS n FROM source_documents").get() as { n: number } | undefined;
    const documents = countRow?.n ?? 0;
    this.appendEvent(`Source index rebuild completed at ${new Date().toISOString()}: ${documents} documents indexed`);
  }

  private encodePayload(chunk: KbChunk): Buffer {
    const payloadChunk: Partial<KbChunk> = { ...chunk };
    delete payloadChunk.embedding;
    const clear = Buffer.from(JSON.stringify(payloadChunk), "utf-8");
    return this.encrypted && this.rowKey ? sealRow(this.rowKey, clear) : clear;
  }

  private encodeLegacyPayload(chunk: KbChunk): Buffer {
    const clear = Buffer.from(JSON.stringify(chunk), "utf-8");
    return this.encrypted && this.rowKey ? sealRow(this.rowKey, clear) : clear;
  }

  private encodeEmbeddingColumn(embedding: readonly number[]): Buffer {
    const codec = encodeEmbedding(embedding);
    return this.encrypted && this.rowKey ? sealRow(this.rowKey, codec) : codec;
  }

  private openColumnBytes(bytes: Uint8Array, encryptedFlag?: number): Buffer {
    const encrypted = encryptedFlag === undefined ? this.encrypted : encryptedFlag === 1;
    if (encrypted && this.rowKey) return openRow(this.rowKey, Buffer.from(bytes));
    return Buffer.from(bytes);
  }

  private openPayloadJson(
    payload: Uint8Array,
    encryptedFlag?: number
  ): Record<string, unknown> | null {
    try {
      const clear = this.openColumnBytes(payload, encryptedFlag);
      const parsed = JSON.parse(clear.toString("utf-8")) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      return parsed as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  private decodePayload(payload: Uint8Array, encryptedFlag?: number): KbChunk | null {
    const parsed = this.openPayloadJson(payload, encryptedFlag);
    if (!parsed) return null;
    const embedding = parsed["embedding"];
    return {
      ...(parsed as unknown as KbChunk),
      embedding: Array.isArray(embedding) ? (embedding as number[]) : [],
    };
  }

  private decodeLegacyPayload(
    payload: Uint8Array,
    encryptedFlag?: number
  ): KbChunk | null {
    const parsed = this.openPayloadJson(payload, encryptedFlag);
    if (!parsed) return null;
    const embedding = parsed["embedding"];
    if (!Array.isArray(embedding)) return null;
    return { ...(parsed as unknown as KbChunk), embedding: embedding as number[] };
  }

  private decodeEmbeddingColumn(
    column: Uint8Array,
    encryptedFlag?: number
  ): number[] | null {
    try {
      const clear = this.openColumnBytes(column, encryptedFlag);
      return decodeEmbedding(clear);
    } catch {
      return null;
    }
  }

  private decodeChunkRow(
    payload: Uint8Array,
    embeddingColumn: Uint8Array | null | undefined,
    encryptedFlag?: number
  ): KbChunk | null {
    const base = this.decodePayload(payload, encryptedFlag);
    if (!base) return null;
    if (!(embeddingColumn instanceof Uint8Array)) return base;
    const embedding = this.decodeEmbeddingColumn(embeddingColumn, encryptedFlag);
    if (!embedding) return null;
    return { ...base, embedding };
  }

  private encodeSourceSummary(summary: SourceDocumentSummary): Buffer {
    const payload = {
      version: SOURCE_SUMMARY_VERSION,
      source_url: summary.source_url,
      collection: summary.collection,
      source_type: summary.source_type,
      title: summary.title,
      chunk_text_prefix: summary.chunk_text_prefix,
      body_prefix: summary.body_prefix,
      chunk_count: summary.chunk_count,
      last_ingested_at: summary.last_ingested_at,
      freshness_tier: summary.freshness_tier,
      ...(summary.source_updated_at ? { source_updated_at: summary.source_updated_at } : {}),
    };
    const clear = Buffer.from(JSON.stringify(payload), "utf-8");
    return this.encrypted && this.rowKey ? sealRow(this.rowKey, clear) : clear;
  }

  /**
   * Decode only the payload fields the source index needs. The v2 payload
   * omits the embedding, so rebuilding never selects or decrypts vectors.
   */
  private decodeChunkForSourceIndex(payload: Uint8Array, encryptedFlag?: number): KbChunk | null {
    return this.decodePayload(payload, encryptedFlag);
  }

  private decodeSourceSummary(
    payload: Uint8Array,
    firstIngestedAt: number,
    firstChunkOrder: number
  ): SourceDocumentSummary | null {
    try {
      const clear = this.encrypted && this.rowKey ? openRow(this.rowKey, Buffer.from(payload)) : Buffer.from(payload);
      const data = JSON.parse(clear.toString("utf-8")) as Record<string, unknown>;
      if (
        data["version"] !== SOURCE_SUMMARY_VERSION ||
        typeof data["source_url"] !== "string" ||
        typeof data["collection"] !== "string" ||
        typeof data["source_type"] !== "string" ||
        typeof data["title"] !== "string" ||
        typeof data["chunk_text_prefix"] !== "string" ||
        typeof data["body_prefix"] !== "string" ||
        typeof data["chunk_count"] !== "number" ||
        !Number.isFinite(data["chunk_count"]) ||
        typeof data["last_ingested_at"] !== "number" ||
        !Number.isFinite(data["last_ingested_at"]) ||
        typeof data["freshness_tier"] !== "string"
      ) {
        return null;
      }
      const sourceUpdatedAt = data["source_updated_at"];
      return {
        version: SOURCE_SUMMARY_VERSION,
        source_url: data["source_url"],
        collection: data["collection"],
        source_type: data["source_type"],
        origin_identity: originIdentity(data["source_url"]),
        title: data["title"],
        chunk_text_prefix: data["chunk_text_prefix"],
        body_prefix: data["body_prefix"],
        ...(typeof sourceUpdatedAt === "string" && sourceUpdatedAt.length > 0
          ? { source_updated_at: sourceUpdatedAt }
          : {}),
        first_ingested_at: firstIngestedAt,
        first_chunk_order: firstChunkOrder,
        chunk_count: data["chunk_count"],
        last_ingested_at: data["last_ingested_at"],
        freshness_tier: data["freshness_tier"],
      };
    } catch {
      return null;
    }
  }

  private scopeKeys(
    sourceUrl: string,
    collection: string,
    sourceType: string
  ): { sourceKey: string | null; collectionKey: string; sourceTypeKey: string } {
    return {
      sourceKey: sourceUrl === "" ? null : this.keyedHash(sourceUrl),
      collectionKey: this.keyedHash(collection),
      sourceTypeKey: this.keyedHash(sourceType),
    };
  }

  private scopeMapKey(sourceKey: string, collectionKey: string, sourceTypeKey: string): string {
    return `${sourceKey}\u0000${collectionKey}\u0000${sourceTypeKey}`;
  }

  private upsertSourceChunkRow(chunk: KbChunk, rowid: number): void {
    if (!this.db) throw new Error("knowledge base store is not open");
    const keys = this.scopeKeys(chunk.source_url, chunk.collection, chunk.source_type);
    this.stmt(
      "INSERT OR REPLACE INTO source_chunks (chunk_id, source_key, collection_key, source_type_key, chunk_order) VALUES (?, ?, ?, ?, ?)"
    ).run(chunk.id, keys.sourceKey, keys.collectionKey, keys.sourceTypeKey, rowid);
  }

  private upsertSourceSummary(summary: SourceDocumentSummary): void {
    if (!this.db) throw new Error("knowledge base store is not open");
    const keys = this.scopeKeys(summary.source_url, summary.collection, summary.source_type);
    if (!keys.sourceKey) return;
    const originKey = summary.origin_identity === null ? null : this.keyedHash(summary.origin_identity);
    this.stmt(
      `INSERT OR REPLACE INTO source_documents
          (source_key, collection_key, source_type_key, origin_key, encrypted, payload, first_ingested_at, first_chunk_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      keys.sourceKey,
      keys.collectionKey,
      keys.sourceTypeKey,
      originKey,
      this.encrypted ? 1 : 0,
      this.encodeSourceSummary(summary),
      summary.first_ingested_at,
      summary.first_chunk_order
    );
  }

  private readSourceDocumentKeys(
    sourceKey: string,
    collectionKey: string,
    sourceTypeKey: string
  ): SourceDocumentSummary | null {
    if (!this.db) return null;
    const row = this.stmt(
      "SELECT payload, first_ingested_at, first_chunk_order FROM source_documents WHERE source_key = ? AND collection_key = ? AND source_type_key = ?"
    ).get(sourceKey, collectionKey, sourceTypeKey) as
      | { payload: Uint8Array; first_ingested_at: number; first_chunk_order: number }
      | undefined;
    if (!row || !(row.payload instanceof Uint8Array)) return null;
    return this.decodeSourceSummary(row.payload, Number(row.first_ingested_at), Number(row.first_chunk_order));
  }

  private deleteSourceSummary(
    sourceKey: string,
    collectionKey: string,
    sourceTypeKey: string
  ): void {
    this.stmt(
      "DELETE FROM source_documents WHERE source_key = ? AND collection_key = ? AND source_type_key = ?"
    ).run(sourceKey, collectionKey, sourceTypeKey);
  }

  private sourceScopeRowCount(
    sourceKey: string,
    collectionKey: string,
    sourceTypeKey: string
  ): number {
    const row = this.stmt(
      "SELECT COUNT(*) AS n FROM source_chunks WHERE source_key = ? AND collection_key = ? AND source_type_key = ?"
    ).get(sourceKey, collectionKey, sourceTypeKey) as { n: number } | undefined;
    return row?.n ?? 0;
  }

  private refreshSourceSummary(
    sourceKey: string,
    collectionKey: string,
    sourceTypeKey: string,
    sourceUpdatedAtOverride?: string
  ): void {
    if (!this.db) throw new Error("knowledge base store is not open");
    const rows = this.stmt(
      `SELECT c.rowid AS rowid, c.payload AS payload
         FROM source_chunks sc JOIN chunks c ON c.id = sc.chunk_id
         WHERE sc.source_key = ? AND sc.collection_key = ? AND sc.source_type_key = ?
         ORDER BY c.ingested_at, c.rowid`
    ).all(sourceKey, collectionKey, sourceTypeKey) as Array<{ rowid: number; payload: Uint8Array }>;
    const chunkRows: KbChunkRow[] = [];
    for (const row of rows) {
      if (!(row.payload instanceof Uint8Array)) continue;
      const chunk = this.decodePayload(row.payload);
      if (chunk) chunkRows.push({ chunk, rowid: Number(row.rowid) });
    }
    let summary = deriveSourceSummary(chunkRows);
    if (summary && sourceUpdatedAtOverride) {
      summary = { ...summary, source_updated_at: sourceUpdatedAtOverride };
    }
    if (!summary) {
      this.deleteSourceSummary(sourceKey, collectionKey, sourceTypeKey);
      return;
    }
    this.upsertSourceSummary(summary);
  }

  private sourceScopeRowsForChunkIds(
    ids: readonly string[]
  ): Array<{ sourceKey: string; collectionKey: string; sourceTypeKey: string }> {
    if (!this.db || ids.length === 0) return [];
    const out: Array<{ sourceKey: string; collectionKey: string; sourceTypeKey: string }> = [];
    const batchSize = 400;
    for (let start = 0; start < ids.length; start += batchSize) {
      const batch = ids.slice(start, start + batchSize);
      const placeholders = batch.map(() => "?").join(",");
      const rows = this.db
        .prepare(
          `SELECT DISTINCT source_key, collection_key, source_type_key FROM source_chunks WHERE chunk_id IN (${placeholders})`
        )
        .all(...batch) as Array<{
        source_key: string | null;
        collection_key: string;
        source_type_key: string;
      }>;
      for (const row of rows) {
        if (row.source_key === null) continue;
        out.push({
          sourceKey: row.source_key,
          collectionKey: row.collection_key,
          sourceTypeKey: row.source_type_key,
        });
      }
    }
    return out;
  }

  private deleteChunkRows(ids: readonly string[]): void {
    if (!this.db || ids.length === 0) return;
    const delChunk = this.stmt("DELETE FROM chunks WHERE id = ?");
    const delSource = this.stmt("DELETE FROM source_chunks WHERE chunk_id = ?");
    for (const id of ids) {
      delChunk.run(id);
      delSource.run(id);
    }
  }

  private trackAffectedScope(
    affected: Map<string, { sourceKey: string; collectionKey: string; sourceTypeKey: string; override?: string }>,
    chunk: KbChunk
  ): void {
    if (chunk.source_url === "") return;
    const keys = this.scopeKeys(chunk.source_url, chunk.collection, chunk.source_type);
    if (!keys.sourceKey) return;
    const key = this.scopeMapKey(keys.sourceKey, keys.collectionKey, keys.sourceTypeKey);
    const existing = affected.get(key);
    if (existing) {
      if (!existing.override && chunk.source_updated_at) existing.override = chunk.source_updated_at;
    } else {
      affected.set(key, {
        sourceKey: keys.sourceKey,
        collectionKey: keys.collectionKey,
        sourceTypeKey: keys.sourceTypeKey,
        ...(chunk.source_updated_at ? { override: chunk.source_updated_at } : {}),
      });
    }
  }

  close(): void {
    this.statements.clear();
    this.transactionDepth = 0;
    this.jsonEachAvailable = null;
    this.pendingMetaDeltas = [];
    this.db?.close();
    this.db = null;
    this.metaCache = null;
  }

  flush(): void {
    if (!this.db) return;
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch {
      // a busy checkpoint is not fatal; rows are already committed
    }
    this.hardenPermissions();
  }

  *iterateChunksWithRowid(): Iterable<KbChunkRow> {
    if (!this.db) return;
    const stmt = this.db.prepare(
      "SELECT rowid AS rowid, payload, embedding, encrypted FROM chunks ORDER BY ingested_at, rowid"
    );
    for (const row of stmt.iterate() as Iterable<Record<string, unknown>>) {
      const payload = row["payload"];
      if (!(payload instanceof Uint8Array)) continue;
      const embedding = row["embedding"];
      const chunk = this.decodeChunkRow(
        payload,
        embedding instanceof Uint8Array ? embedding : null,
        Number(row["encrypted"] ?? (this.encrypted ? 1 : 0))
      );
      if (chunk) yield { chunk, rowid: Number(row["rowid"]) };
    }
  }

  *iterateChunks(): Iterable<KbChunk> {
    for (const row of this.iterateChunksWithRowid()) yield row.chunk;
  }

  private hasJsonEach(): boolean {
    if (!this.db) return false;
    if (this.jsonEachAvailable !== null) return this.jsonEachAvailable;
    try {
      this.db.prepare("SELECT value FROM json_each('[]')").all();
      this.jsonEachAvailable = true;
    } catch {
      this.jsonEachAvailable = false;
    }
    return this.jsonEachAvailable;
  }

  private decodeSelectedChunk(row: Record<string, unknown>): KbChunk | null {
    const payload = row["payload"];
    if (!(payload instanceof Uint8Array)) return null;
    const embedding = row["embedding"];
    return this.decodeChunkRow(
      payload,
      embedding instanceof Uint8Array ? embedding : null,
      Number(row["encrypted"] ?? (this.encrypted ? 1 : 0))
    );
  }

  private scopeConditions(
    collection?: string,
    sourceType?: string
  ): { conditions: string[]; params: string[] } {
    const conditions: string[] = [];
    const params: string[] = [];
    if (collection) {
      conditions.push("collection_key = ?");
      params.push(this.keyedHash(collection));
    }
    if (sourceType) {
      conditions.push("source_type_key = ?");
      params.push(this.keyedHash(sourceType));
    }
    return { conditions, params };
  }

  *iterateChunksByScope(collection?: string, sourceType?: string): Iterable<KbChunk> {
    if (!this.db) return;
    const scope = this.scopeConditions(collection, sourceType);
    const where = scope.conditions.length > 0 ? `WHERE ${scope.conditions.join(" AND ")}` : "";
    const stmt = this.stmt(
      `SELECT payload, embedding, encrypted FROM chunks ${where} ORDER BY ingested_at, rowid`
    );
    for (const row of stmt.iterate(...scope.params) as Iterable<Record<string, unknown>>) {
      const chunk = this.decodeSelectedChunk(row);
      if (chunk) yield chunk;
    }
  }

  *iterateChunksByIds(ids: Iterable<string>): Iterable<KbChunk> {
    yield* this.iterateChunksByIdsInScope(ids);
  }

  *iterateChunksByIdsInScope(
    ids: Iterable<string>,
    collection?: string,
    sourceType?: string
  ): Iterable<KbChunk> {
    if (!this.db) return;
    const list = [...ids];
    if (list.length === 0) return;
    const scope = this.scopeConditions(collection, sourceType);
    const scopeSql =
      scope.conditions.length > 0
        ? `AND ${scope.conditions.join(" AND ")}`
        : "";
    if (this.hasJsonEach()) {
      const stmt = this.stmt(
        `SELECT payload, embedding, encrypted FROM chunks
         WHERE id IN (SELECT value FROM json_each(?)) ${scopeSql}
         ORDER BY ingested_at, rowid`
      );
      for (const row of stmt.iterate(JSON.stringify(list), ...scope.params) as Iterable<
        Record<string, unknown>
      >) {
        const chunk = this.decodeSelectedChunk(row);
        if (chunk) yield chunk;
      }
      return;
    }
    // Fallback for builds without JSON1: seed a temp table once, then keep the
    // same single globally ordered query.
    this.db.exec("CREATE TEMP TABLE IF NOT EXISTS kb_candidate_ids (id TEXT PRIMARY KEY)");
    this.db.exec("DELETE FROM kb_candidate_ids");
    const insert = this.db.prepare(
      "INSERT OR IGNORE INTO kb_candidate_ids (id) VALUES (?)"
    );
    for (const id of list) insert.run(id);
    const stmt = this.stmt(
      `SELECT payload, embedding, encrypted FROM chunks
       WHERE id IN (SELECT id FROM kb_candidate_ids) ${scopeSql}
       ORDER BY ingested_at, rowid`
    );
    for (const row of stmt.iterate(...scope.params) as Iterable<Record<string, unknown>>) {
      const chunk = this.decodeSelectedChunk(row);
      if (chunk) yield chunk;
    }
  }

  searchChunksPage(
    candidates: readonly string[] | null | undefined,
    collection: string | undefined,
    sourceType: string | undefined,
    after: SearchChunkCursor | null,
    limit: number
  ): SearchChunkPage {
    if (!this.db) return { rows: [], next: null };
    const pageSize = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 256;
    let candidateList: string[] | null = null;
    if (candidates !== null && candidates !== undefined) {
      candidateList = Array.from(candidates);
      if (candidateList.length === 0) return { rows: [], next: null };
    }
    const scope = this.scopeConditions(collection, sourceType);
    const conditions = [...scope.conditions];
    const params: Array<string | number> = [...scope.params];
    if (candidateList !== null) {
      if (this.hasJsonEach()) {
        conditions.push("id IN (SELECT value FROM json_each(?))");
        params.push(JSON.stringify(candidateList));
      } else {
        this.db.exec("CREATE TEMP TABLE IF NOT EXISTS kb_candidate_ids (id TEXT PRIMARY KEY)");
        this.db.exec("DELETE FROM kb_candidate_ids");
        const insert = this.db.prepare(
          "INSERT OR IGNORE INTO kb_candidate_ids (id) VALUES (?)"
        );
        for (const id of candidateList) insert.run(id);
        conditions.push("id IN (SELECT id FROM kb_candidate_ids)");
      }
    }
    if (after) {
      // Row-value comparison uses the (ingested_at, rowid) index directly,
      // avoiding a repeated table scan for every async search page.
      conditions.push("(ingested_at, rowid) > (?, ?)");
      params.push(after.ingestedAt, after.rowid);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const stmt = this.db.prepare(
      `SELECT rowid AS rowid, ingested_at AS ingested_at, payload, embedding, encrypted, length(payload) AS payload_bytes
       FROM chunks ${where}
       ORDER BY ingested_at, rowid
       LIMIT ?`
    );
    // Keep the heap bounded under the 64 MiB ceiling even when a few rows carry
    // large chunk payloads: typical small rows still fill a 256-row page, while
    // oversized rows stop the page at a ~2 MiB payload budget.
    const SEARCH_PAGE_MAX_PAYLOAD_BYTES = 8 * 1024 * 1024;
    const rows: SearchChunkPage["rows"] = [];
    let lastIngested = 0;
    let lastRowid = 0;
    let rawCount = 0;
    let totalPayloadBytes = 0;
    let truncated = false;
    for (const raw of stmt.iterate(...params, pageSize) as Iterable<Record<string, unknown>>) {
      const payloadBytes = Number(raw["payload_bytes"] ?? 0);
      if (rawCount > 0 && totalPayloadBytes + payloadBytes > SEARCH_PAGE_MAX_PAYLOAD_BYTES) {
        truncated = true;
        break;
      }
      rawCount++;
      totalPayloadBytes += payloadBytes;
      lastIngested = Number(raw["ingested_at"]);
      lastRowid = Number(raw["rowid"]);
      const chunk = this.decodeSelectedChunk(raw);
      if (chunk) rows.push({ chunk, ingestedAt: lastIngested, rowid: lastRowid });
    }
    const next =
      (truncated || rawCount >= pageSize) && rawCount > 0
        ? { ingestedAt: lastIngested, rowid: lastRowid }
        : null;
    return { rows, next };
  }

  *iterateExpiredIds(
    nowMs: number,
    expiryHoursByTier: Record<string, number>,
    defaultExpiryHours: number | null,
    reportSourceType: string
  ): Iterable<string> {
    if (!this.db) return;
    const entries = Object.entries(expiryHoursByTier).filter(
      ([tier, hours]) => tier.length > 0 && Number.isFinite(hours) && hours > 0
    );
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    for (const [tier, hours] of entries) {
      clauses.push("(freshness_tier_key = ? AND ingested_at <= ?)");
      params.push(this.keyedHash(tier), nowMs - hours * 3_600_000);
    }
    if (
      defaultExpiryHours !== null &&
      Number.isFinite(defaultExpiryHours) &&
      defaultExpiryHours > 0
    ) {
      const tierKeys = entries.map(([tier]) => this.keyedHash(tier));
      if (tierKeys.length > 0) {
        clauses.push(
          `(freshness_tier_key NOT IN (${tierKeys.map(() => "?").join(",")}) AND ingested_at <= ?)`
        );
        params.push(...tierKeys, nowMs - defaultExpiryHours * 3_600_000);
      } else {
        clauses.push("(ingested_at <= ?)");
        params.push(nowMs - defaultExpiryHours * 3_600_000);
      }
    }
    if (clauses.length === 0) return;
    const reportKey = this.keyedHash(reportSourceType);
    const stmt = this.db.prepare(
      `SELECT rowid AS rowid, id AS id FROM chunks
       WHERE rowid > ? AND (${clauses.join(" OR ")}) AND source_type_key != ?
       ORDER BY rowid LIMIT 400`
    );
    let lastRowid = 0;
    while (true) {
      const rows = stmt.all(lastRowid, ...params, reportKey) as Array<{
        rowid: number;
        id: string;
      }>;
      if (rows.length === 0) break;
      lastRowid = Number(rows[rows.length - 1]!.rowid);
      for (const row of rows) yield String(row.id);
    }
  }

  chunkPrefilterPage(afterRowid: number | null, limit: number): PrefilterPage {
    if (!this.db) return { items: [], nextRowid: null };
    const pageSize = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 1;
    const stmt =
      afterRowid === null
        ? this.db.prepare(
            "SELECT rowid AS rowid, payload, embedding, encrypted FROM chunks ORDER BY rowid LIMIT ?"
          )
        : this.db.prepare(
            "SELECT rowid AS rowid, payload, embedding, encrypted FROM chunks WHERE rowid > ? ORDER BY rowid LIMIT ?"
          );
    const rows =
      afterRowid === null
        ? (stmt.iterate(pageSize) as Iterable<Record<string, unknown>>)
        : (stmt.iterate(afterRowid, pageSize) as Iterable<Record<string, unknown>>);
    const items: PrefilterPageItem[] = [];
    let rawRows = 0;
    let lastRowid = 0;
    for (const row of rows) {
      rawRows++;
      lastRowid = Number(row["rowid"]);
      const payload = row["payload"];
      if (!(payload instanceof Uint8Array)) continue;
      const encryptedFlag = Number(row["encrypted"] ?? (this.encrypted ? 1 : 0));
      const chunk = this.decodePayload(payload, encryptedFlag);
      if (!chunk) continue;
      const embeddingColumn = row["embedding"];
      if (!(embeddingColumn instanceof Uint8Array)) continue;
      try {
        const clear = this.openColumnBytes(embeddingColumn, encryptedFlag);
        const sparse = decodeEmbeddingSparse(clear);
        items.push({ id: chunk.id, dims: sparse.dims, indices: sparse.indices });
      } catch {
        continue;
      }
    }
    return { items, nextRowid: rawRows >= pageSize ? lastRowid : null };
  }

  *iterateSourceDocuments(
    filter: { collection?: string; sourceType?: string } = {}
  ): Iterable<SourceDocumentSummary> {
    if (!this.db) return;
    let sql = "SELECT payload, first_ingested_at, first_chunk_order FROM source_documents";
    const where: string[] = [];
    const params: string[] = [];
    if (filter.collection) {
      where.push("collection_key = ?");
      params.push(this.keyedHash(filter.collection));
    }
    if (filter.sourceType) {
      where.push("source_type_key = ?");
      params.push(this.keyedHash(filter.sourceType));
    }
    if (where.length > 0) sql += ` WHERE ${where.join(" AND ")}`;
    sql += " ORDER BY first_ingested_at, first_chunk_order";
    const stmt = this.db.prepare(sql);
    for (const row of stmt.iterate(...params) as Iterable<Record<string, unknown>>) {
      const payload = row["payload"];
      if (!(payload instanceof Uint8Array)) continue;
      const summary = this.decodeSourceSummary(
        payload,
        Number(row["first_ingested_at"]),
        Number(row["first_chunk_order"])
      );
      if (summary) yield summary;
    }
  }

  *iterateEmptySourceChunks(
    filter: { collection?: string; sourceType?: string } = {}
  ): Iterable<KbChunkRow> {
    if (!this.db) return;
    let sql =
      "SELECT c.rowid AS rowid, c.payload AS payload, c.embedding AS embedding, c.encrypted AS encrypted FROM source_chunks sc JOIN chunks c ON c.id = sc.chunk_id WHERE sc.source_key IS NULL";
    const params: string[] = [];
    if (filter.collection) {
      sql += " AND sc.collection_key = ?";
      params.push(this.keyedHash(filter.collection));
    }
    if (filter.sourceType) {
      sql += " AND sc.source_type_key = ?";
      params.push(this.keyedHash(filter.sourceType));
    }
    sql += " ORDER BY c.ingested_at, c.rowid";
    const stmt = this.db.prepare(sql);
    for (const row of stmt.iterate(...params) as Iterable<Record<string, unknown>>) {
      const payload = row["payload"];
      if (!(payload instanceof Uint8Array)) continue;
      const embedding = row["embedding"];
      const chunk = this.decodeChunkRow(
        payload,
        embedding instanceof Uint8Array ? embedding : null,
        Number(row["encrypted"] ?? (this.encrypted ? 1 : 0))
      );
      if (chunk) yield { chunk, rowid: Number(row["rowid"]) };
    }
  }

  readSourceDocument(sourceUrl: string, collection: string, sourceType: string): SourceDocumentSummary | null {
    if (!this.db || sourceUrl === "") return null;
    return this.readSourceDocumentKeys(
      this.keyedHash(sourceUrl),
      this.keyedHash(collection),
      this.keyedHash(sourceType)
    );
  }

  querySourceDocuments(input: {
    collection: string;
    sourceType: string;
    originIdentity: string | null;
    excludeSourceUrl: string;
  }): SourceDocumentSummary[] {
    if (!this.db) return [];
    const collectionKey = this.keyedHash(input.collection);
    const sourceTypeKey = this.keyedHash(input.sourceType);
    let sql =
      "SELECT payload, first_ingested_at, first_chunk_order FROM source_documents WHERE collection_key = ? AND source_type_key = ?";
    const params: string[] = [collectionKey, sourceTypeKey];
    if (input.originIdentity !== null) {
      sql += " AND (origin_key = ? OR origin_key IS NULL)";
      params.push(this.keyedHash(input.originIdentity));
    }
    sql += " ORDER BY first_ingested_at ASC, first_chunk_order ASC";
    const rows = this.db.prepare(sql).all(...params) as Array<{
      payload: Uint8Array;
      first_ingested_at: number;
      first_chunk_order: number;
    }>;
    const out: SourceDocumentSummary[] = [];
    for (const row of rows) {
      if (!(row.payload instanceof Uint8Array)) continue;
      const summary = this.decodeSourceSummary(
        row.payload,
        Number(row.first_ingested_at),
        Number(row.first_chunk_order)
      );
      if (!summary) continue;
      if (input.excludeSourceUrl !== "" && summary.source_url === input.excludeSourceUrl) continue;
      out.push(summary);
    }
    return out;
  }

  sourceChunkIds(sourceUrl: string): string[] {
    if (!this.db) return [];
    const rows =
      sourceUrl === ""
        ? (this.db
            .prepare("SELECT chunk_id FROM source_chunks WHERE source_key IS NULL ORDER BY chunk_order ASC")
            .all() as Array<{ chunk_id: string }>)
        : (this.db
            .prepare("SELECT chunk_id FROM source_chunks WHERE source_key = ? ORDER BY chunk_order ASC")
            .all(this.keyedHash(sourceUrl)) as Array<{ chunk_id: string }>);
    return rows.map((row) => row.chunk_id);
  }

  chunksForSource(sourceUrl: string): KbChunk[] {
    if (!this.db) return [];
    const rows =
      sourceUrl === ""
        ? (this.stmt(
            "SELECT c.payload AS payload, c.embedding AS embedding, c.encrypted AS encrypted FROM source_chunks sc JOIN chunks c ON c.id = sc.chunk_id WHERE sc.source_key IS NULL ORDER BY c.ingested_at, c.rowid"
          ).all() as Array<{ payload: Uint8Array; embedding: Uint8Array | null; encrypted: number }>)
        : (this.stmt(
            "SELECT c.payload AS payload, c.embedding AS embedding, c.encrypted AS encrypted FROM source_chunks sc JOIN chunks c ON c.id = sc.chunk_id WHERE sc.source_key = ? ORDER BY c.ingested_at, c.rowid"
          ).all(this.keyedHash(sourceUrl)) as Array<{ payload: Uint8Array; embedding: Uint8Array | null; encrypted: number }>);
    const out: KbChunk[] = [];
    for (const row of rows) {
      if (!(row.payload instanceof Uint8Array)) continue;
      const embedding = row.embedding;
      const chunk = this.decodeChunkRow(
        row.payload,
        embedding instanceof Uint8Array ? embedding : null,
        Number(row.encrypted ?? (this.encrypted ? 1 : 0))
      );
      if (chunk) out.push(chunk);
    }
    return out;
  }

  chunksForCollection(collection: string): KbChunk[] {
    if (!this.db) return [];
    const rows = this.stmt(
      "SELECT c.payload AS payload, c.embedding AS embedding, c.encrypted AS encrypted FROM source_chunks sc JOIN chunks c ON c.id = sc.chunk_id WHERE sc.collection_key = ? ORDER BY c.ingested_at, c.rowid"
    ).all(this.keyedHash(collection)) as Array<{ payload: Uint8Array; embedding: Uint8Array | null; encrypted: number }>;
    const out: KbChunk[] = [];
    for (const row of rows) {
      if (!(row.payload instanceof Uint8Array)) continue;
      const embedding = row.embedding;
      const chunk = this.decodeChunkRow(
        row.payload,
        embedding instanceof Uint8Array ? embedding : null,
        Number(row.encrypted ?? (this.encrypted ? 1 : 0))
      );
      if (chunk) out.push(chunk);
    }
    return out;
  }

  chunkCount(): number {
    if (!this.db) return 0;
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM chunks").get() as { n: number } | undefined;
    return row?.n ?? 0;
  }

  private insertOne(chunk: KbChunk): number {
    if (!this.db) throw new Error("knowledge base store is not open");
    const result = this.stmt(
      `INSERT OR REPLACE INTO chunks
        (id, ingested_at, encrypted, payload, embedding, collection_key, source_type_key, freshness_tier_key)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      chunk.id,
      chunk.ingested_at,
      this.encrypted ? 1 : 0,
      this.encodePayload(chunk),
      this.encodeEmbeddingColumn(chunk.embedding),
      this.keyedHash(chunk.collection),
      this.keyedHash(chunk.source_type),
      this.keyedHash(chunk.freshness_tier ?? "")
    );
    return Number(result.lastInsertRowid);
  }

  insertChunks(
    chunks: readonly KbChunk[],
    meta?: KbMeta,
    metaDelta?: KbMetaDelta
  ): void {
    if (meta && metaDelta) {
      throw new Error("meta and metaDelta are mutually exclusive");
    }
    this.transaction(() => {
      const affected = new Map<
        string,
        { sourceKey: string; collectionKey: string; sourceTypeKey: string; override?: string }
      >();
      for (const chunk of chunks) {
        const rowid = this.insertOne(chunk);
        this.upsertSourceChunkRow(chunk, rowid);
        this.trackAffectedScope(affected, chunk);
      }
      for (const scope of affected.values()) {
        this.refreshSourceSummary(scope.sourceKey, scope.collectionKey, scope.sourceTypeKey, scope.override);
      }
      if (meta) this.writeFullIdf(meta);
      else if (metaDelta) this.writeMetaDeltaInTransaction(metaDelta);
    });
    if (meta) this.metaCache = meta;
    this.hardenPermissions();
  }

  replaceChunks(
    sourceUrl: string,
    chunks: readonly KbChunk[],
    meta?: KbMeta,
    metaDelta?: KbMetaDelta
  ): KbChunk[] {
    if (meta && metaDelta) {
      throw new Error("meta and metaDelta are mutually exclusive");
    }
    const removed: KbChunk[] = [];
    this.transaction(() => {
      const oldIds = this.sourceChunkIds(sourceUrl);
      const oldScopes =
        oldIds.length > 0
          ? this.sourceScopeRowsForChunkIds(oldIds)
          : [];
      if (oldIds.length > 0) {
        for (const chunk of this.iterateChunksByIds(oldIds)) removed.push(chunk);
        this.deleteChunkRows(oldIds);
      }
      const newGroups = new Map<
        string,
        {
          sourceKey: string;
          collectionKey: string;
          sourceTypeKey: string;
          rows: KbChunkRow[];
        }
      >();
      for (const chunk of chunks) {
        const rowid = this.insertOne(chunk);
        this.upsertSourceChunkRow(chunk, rowid);
        if (chunk.source_url === "") continue;
        const keys = this.scopeKeys(chunk.source_url, chunk.collection, chunk.source_type);
        if (!keys.sourceKey) continue;
        const key = this.scopeMapKey(keys.sourceKey, keys.collectionKey, keys.sourceTypeKey);
        const group = newGroups.get(key);
        if (group) group.rows.push({ chunk, rowid });
        else {
          newGroups.set(key, {
            sourceKey: keys.sourceKey,
            collectionKey: keys.collectionKey,
            sourceTypeKey: keys.sourceTypeKey,
            rows: [{ chunk, rowid }],
          });
        }
      }
      const seenOld = new Set<string>();
      for (const scope of oldScopes) {
        const key = this.scopeMapKey(scope.sourceKey, scope.collectionKey, scope.sourceTypeKey);
        if (seenOld.has(key)) continue;
        seenOld.add(key);
        if (newGroups.has(key)) continue;
        const remaining = this.sourceScopeRowCount(
          scope.sourceKey,
          scope.collectionKey,
          scope.sourceTypeKey
        );
        if (remaining === 0) {
          this.deleteSourceSummary(scope.sourceKey, scope.collectionKey, scope.sourceTypeKey);
        } else {
          this.refreshSourceSummary(scope.sourceKey, scope.collectionKey, scope.sourceTypeKey);
        }
      }
      for (const group of newGroups.values()) {
        const summary = deriveSourceSummary(group.rows);
        if (summary) {
          this.upsertSourceSummary(summary);
        } else {
          this.deleteSourceSummary(
            group.sourceKey,
            group.collectionKey,
            group.sourceTypeKey
          );
        }
      }
      if (meta) this.writeFullIdf(meta);
      else if (metaDelta) this.writeMetaDeltaInTransaction(metaDelta);
    });
    if (meta) this.metaCache = meta;
    this.hardenPermissions();
    return removed;
  }

  deleteChunksByIds(
    ids: readonly string[],
    meta?: KbMeta,
    opts?: { metaDeltaBuilder?: (removed: KbChunk[]) => KbMetaDelta | undefined }
  ): KbChunk[] {
    if (!this.db) return [];
    const metaDeltaBuilder = opts?.metaDeltaBuilder;
    if (meta && metaDeltaBuilder) {
      throw new Error("meta and metaDelta are mutually exclusive");
    }
    const removed: KbChunk[] = [];
    this.transaction(() => {
      for (const chunk of this.iterateChunksByIds(ids)) removed.push(chunk);
      const scopes = this.sourceScopeRowsForChunkIds(ids);
      const delta = metaDeltaBuilder?.(removed);
      this.deleteChunkRows(ids);
      for (const scope of scopes) {
        this.refreshSourceSummary(scope.sourceKey, scope.collectionKey, scope.sourceTypeKey);
      }
      if (meta) this.writeFullIdf(meta);
      else if (delta) this.writeMetaDeltaInTransaction(delta);
    });
    if (meta) this.metaCache = meta;
    this.hardenPermissions();
    return removed;
  }

  /**
   * REQ-082: re-embed every stored chunk in place after a model change. Ids are
   * collected up front (small), then rows are rewritten in bounded batches so
   * the whole chunk payload is never resident (REQ-108).
   */
  reembedChunks(embed: (chunk: KbChunk) => readonly number[]): number {
    if (!this.db) return 0;
    const ids = (this.db.prepare("SELECT id FROM chunks ORDER BY ingested_at, rowid").all() as Array<{ id: string }>).map(
      (row) => row.id
    );
    const batchSize = 100;
    let updated = 0;
    for (let start = 0; start < ids.length; start += batchSize) {
      const batch = ids.slice(start, start + batchSize);
      this.transaction(() => {
        const update = this.db!.prepare(
          "UPDATE chunks SET payload = ?, embedding = ? WHERE id = ?"
        );
        for (const chunk of this.iterateChunksByIds(batch)) {
          const nextChunk = { ...chunk, embedding: [...embed(chunk)] };
          update.run(
            this.encodePayload(nextChunk),
            this.encodeEmbeddingColumn(nextChunk.embedding),
            chunk.id
          );
          updated++;
        }
      });
    }
    this.hardenPermissions();
    return updated;
  }

  deleteWhere(
    predicate: (chunk: KbChunk) => boolean,
    metaBuilder?: (removed: KbChunk[], remainingCount: number) => KbMeta | undefined
  ): { removed: number; remainingCount: number } {
    if (!this.db) return { removed: 0, remainingCount: 0 };
    const matched: KbChunk[] = [];
    for (const row of this.iterateChunksWithRowid()) {
      if (predicate(row.chunk)) matched.push(row.chunk);
    }
    if (matched.length === 0) return { removed: 0, remainingCount: this.chunkCount() };
    const remainingCount = Math.max(0, this.chunkCount() - matched.length);
    const ids = matched.map((chunk) => chunk.id);
    let meta: KbMeta | undefined;
    this.transaction(() => {
      const scopes = this.sourceScopeRowsForChunkIds(ids);
      meta = metaBuilder?.(matched, remainingCount);
      this.deleteChunkRows(ids);
      for (const scope of scopes) {
        this.refreshSourceSummary(scope.sourceKey, scope.collectionKey, scope.sourceTypeKey);
      }
      if (meta) this.writeFullIdf(meta);
    });
    if (meta) this.metaCache = meta;
    this.hardenPermissions();
    return { removed: matched.length, remainingCount };
  }

  replaceAllChunks(chunks: readonly KbChunk[], meta?: KbMeta): void {
    this.transaction(() => {
      this.db!.exec("DELETE FROM chunks");
      this.db!.exec("DELETE FROM source_chunks");
      this.db!.exec("DELETE FROM source_documents");
      const rows: KbChunkRow[] = [];
      for (const chunk of chunks) {
        const rowid = this.insertOne(chunk);
        this.upsertSourceChunkRow(chunk, rowid);
        rows.push({ chunk, rowid });
      }
      const groups = new Map<string, KbChunkRow[]>();
      for (const row of rows) {
        if (row.chunk.source_url === "") continue;
        const key = `${row.chunk.source_url}\u0000${row.chunk.collection}\u0000${row.chunk.source_type}`;
        const group = groups.get(key);
        if (group) group.push(row);
        else groups.set(key, [row]);
      }
      for (const groupRows of groups.values()) {
        const summary = deriveSourceSummary(groupRows);
        if (summary) this.upsertSourceSummary(summary);
      }
      if (meta) this.writeFullIdf(meta);
    });
    if (meta) this.metaCache = meta;
    this.hardenPermissions();
  }

  /**
   * Run one outer write transaction, or a savepoint when nested inside an
   * active outer transaction. The outer transaction checks the stale
   * generation once, opens with BEGIN IMMEDIATE, bumps the generation once at
   * commit, and rolls back both savepoint and outer state on failure.
   */
  private transaction(fn: () => void): void {
    if (!this.db) throw new Error("knowledge base store is not open");
    if (this.transactionDepth > 0) {
      const depth = this.transactionDepth;
      const name = `kb_sp_${depth}`;
      const previousMetaCache = this.metaCache;
      const pendingStart = this.pendingMetaDeltas.length;
      this.db.exec(`SAVEPOINT ${name}`);
      this.transactionDepth = depth + 1;
      try {
        fn();
        this.db.exec(`RELEASE SAVEPOINT ${name}`);
      } catch (e) {
        try {
          this.db.exec(`ROLLBACK TO SAVEPOINT ${name}`);
          this.db.exec(`RELEASE SAVEPOINT ${name}`);
        } catch {
          // the outer transaction will roll back if the savepoint is already gone
        }
        this.pendingMetaDeltas.length = pendingStart;
        this.metaCache = previousMetaCache;
        throw e;
      } finally {
        this.transactionDepth = depth;
      }
      return;
    }
    // REQ-085: serialize the freshness check with the write. IMMEDIATE takes
    // the write lock before the generation read, so a concurrent writer either
    // commits before us (and we see its generation) or waits behind us.
    const previousMetaCache = this.metaCache;
    const pendingStart = this.pendingMetaDeltas.length;
    this.db.exec("BEGIN IMMEDIATE");
    this.transactionDepth = 1;
    try {
      const current = this.readGenerationRaw();
      if (current !== this.observedGeneration) {
        throw new KbStaleWriteError(this.observedGeneration, current);
      }
      const wasSynced =
        this.rawMeta("source_index_state") === "ready" &&
        this.rawMeta("source_index_generation") === String(current) &&
        this.rawMeta("source_index_summary_version") === String(SOURCE_SUMMARY_VERSION);
      const next = current + 1;
      this.writeRawMeta("generation", String(next));
      fn();
      if (wasSynced && this.rawMeta("source_index_state") === "ready") {
        this.writeRawMeta("source_index_generation", String(next));
      }
      this.db.exec("COMMIT");
      this.applyQueuedMetaDeltasToCache();
      this.observedGeneration = next;
    } catch (e) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // the transaction may already be rolled back by SQLite
      }
      this.pendingMetaDeltas.length = pendingStart;
      this.metaCache = previousMetaCache;
      throw e;
    } finally {
      this.transactionDepth = 0;
    }
  }

  withWriteTransaction(fn: () => void): void {
    this.transaction(fn);
  }

  meta(): KbMeta {
    if (this.metaCache) return this.metaCache;
    const meta: KbMeta = { idf: {}, docCount: 0 };
    if (!this.db) return meta;
    const rows = new Map<string, string>();
    for (const row of this.db.prepare("SELECT key, value FROM meta").all() as Array<{ key: string; value: string }>) {
      rows.set(row.key, row.value);
    }
    if (rows.has("docCount")) meta.docCount = Number(rows.get("docCount")) || 0;
    if (rows.has("model")) meta.model = rows.get("model");
    const mergedIdf: Record<string, number> = {};
    const baseIdf = rows.has("idf") ? this.parseIdfRecord(rows.get("idf")!, false) : {};
    if (baseIdf) {
      for (const [term, value] of Object.entries(baseIdf)) {
        if (value !== null) mergedIdf[term] = value;
      }
    }
    if (rows.has("idf_delta")) {
      const delta = this.parseIdfRecord(rows.get("idf_delta")!, true);
      if (delta) {
        for (const [term, value] of Object.entries(delta)) {
          if (value === null) delete mergedIdf[term];
          else mergedIdf[term] = value;
        }
      }
    }
    meta.idf = mergedIdf;
    if (rows.has("embed_state")) {
      const state = this.parseMetaObject("embed_state", rows.get("embed_state")!);
      meta.embed_state =
        state === null ? undefined : (state as Record<string, unknown>);
    }
    this.metaCache = meta;
    return meta;
  }

  private parseMetaJson(key: string, value: string): unknown | null {
    try {
      return JSON.parse(this.openMetaValue(value)) as unknown;
    } catch {
      // REQ-108: a corrupt value must not crash the server. Flag it so init can
      // preserve a backup and rebuild the index, and continue with defaults.
      this.metaCorrupt = key;
      return null;
    }
  }

  private parseMetaObject(key: string, value: string): Record<string, unknown> | null {
    const parsed = this.parseMetaJson(key, value);
    if (parsed === null) return null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      this.metaCorrupt = key;
      return null;
    }
    return parsed as Record<string, unknown>;
  }

  private parseIdfRecord(
    value: string,
    allowTombstones: boolean
  ): Record<string, number | null> | null {
    const key = allowTombstones ? "idf_delta" : "idf";
    const parsed = this.parseMetaJson(key, value);
    if (parsed === null) return null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      this.metaCorrupt = key;
      return null;
    }
    const out: Record<string, number | null> = {};
    for (const [term, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (entry === null) {
        if (!allowTombstones) {
          this.metaCorrupt = key;
          return null;
        }
        out[term] = null;
        continue;
      }
      if (typeof entry !== "number" || !Number.isFinite(entry)) {
        this.metaCorrupt = key;
        return null;
      }
      out[term] = entry;
    }
    return out;
  }

  private openMetaValue(value: string): string {
    if (!this.encrypted || !this.rowKey) return value;
    return openRow(this.rowKey, Buffer.from(value, "base64")).toString("utf-8");
  }

  private sealMetaValue(value: string): string {
    if (!this.encrypted || !this.rowKey) return value;
    return sealRow(this.rowKey, Buffer.from(value, "utf-8")).toString("base64");
  }

  /**
   * Write a full IDF/meta snapshot inside the caller's transaction. Always
   * clears any incremental idf_delta; does not mutate the in-memory cache.
   */
  private writeFullIdf(meta: KbMeta): void {
    if (!this.db) throw new Error("knowledge base store is not open");
    this.writeRawMeta("docCount", String(meta.docCount));
    if (meta.model) this.writeRawMeta("model", meta.model);
    this.writeRawMeta("idf", this.sealMetaValue(JSON.stringify(meta.idf)));
    if (meta.embed_state) {
      this.writeRawMeta("embed_state", this.sealMetaValue(JSON.stringify(meta.embed_state)));
    } else {
      this.stmt("DELETE FROM meta WHERE key = 'embed_state'").run();
    }
    this.stmt("DELETE FROM meta WHERE key = 'idf_delta'").run();
  }

  private readPersistedDeltaForWrite(): Record<string, number | null> {
    const raw = this.rawMeta("idf_delta");
    if (raw === null) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(this.openMetaValue(raw)) as unknown;
    } catch {
      throw new Error("idf_delta metadata is corrupt");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("idf_delta metadata is corrupt");
    }
    const out: Record<string, number | null> = {};
    for (const [term, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (value === null) {
        out[term] = null;
      } else if (typeof value === "number" && Number.isFinite(value)) {
        out[term] = value;
      } else {
        throw new Error("idf_delta metadata is corrupt");
      }
    }
    return out;
  }

  private readBaseIdfForCompaction(): Record<string, number> {
    const raw = this.rawMeta("idf");
    if (raw === null) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(this.openMetaValue(raw)) as unknown;
    } catch {
      throw new Error("idf metadata is corrupt");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("idf metadata is corrupt");
    }
    const out: Record<string, number> = {};
    for (const [term, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new Error("idf metadata is corrupt");
      }
      out[term] = value;
    }
    return out;
  }

  private writeMergedIdfDelta(merged: Record<string, number | null>): void {
    const termCount = Object.keys(merged).length;
    if (termCount >= IDF_DELTA_COMPACT_TERMS) {
      const full = this.readBaseIdfForCompaction();
      for (const [term, value] of Object.entries(merged)) {
        if (value === null) delete full[term];
        else full[term] = value;
      }
      this.writeRawMeta("idf", this.sealMetaValue(JSON.stringify(full)));
      this.stmt("DELETE FROM meta WHERE key = 'idf_delta'").run();
      return;
    }
    if (termCount === 0) {
      this.stmt("DELETE FROM meta WHERE key = 'idf_delta'").run();
      return;
    }
    this.writeRawMeta("idf_delta", this.sealMetaValue(JSON.stringify(merged)));
  }

  private writeMetaDeltaInTransaction(delta: KbMetaDelta): void {
    if (!this.db) throw new Error("knowledge base store is not open");
    const merged: Record<string, number | null> = {
      ...this.readPersistedDeltaForWrite(),
      ...delta.idf,
    };
    this.writeRawMeta("docCount", String(delta.docCount));
    if (delta.model) this.writeRawMeta("model", delta.model);
    if (delta.embed_state) {
      this.writeRawMeta(
        "embed_state",
        this.sealMetaValue(JSON.stringify(delta.embed_state))
      );
    }
    // Keep an explicit base IDF row present so metadata corruption checks and
    // destructive base reads always have a concrete object to validate.
    if (!this.stmt("SELECT 1 AS x FROM meta WHERE key = ?").get("idf")) {
      this.writeRawMeta("idf", this.sealMetaValue("{}"));
    }
    this.writeMergedIdfDelta(merged);
    this.pendingMetaDeltas.push(delta);
  }

  private applyQueuedMetaDeltasToCache(): void {
    const deltas = this.pendingMetaDeltas;
    this.pendingMetaDeltas = [];
    if (!this.metaCache) return;
    const meta = this.metaCache;
    for (const delta of deltas) {
      meta.docCount = delta.docCount;
      for (const [term, value] of Object.entries(delta.idf)) {
        if (value === null) delete meta.idf[term];
        else meta.idf[term] = value;
      }
      if (delta.model) meta.model = delta.model;
      if (delta.embed_state) {
        meta.embed_state = structuredClone(delta.embed_state);
      }
    }
  }

  /**
   * Fold a persisted IDF delta that has reached the compaction threshold into
   * the full map atomically. Safe to call when no delta exists.
   */
  compactIdfDeltaIfNeeded(): void {
    if (!this.db) return;
    const raw = this.rawMeta("idf_delta");
    if (raw === null) return;
    let current: Record<string, number | null>;
    try {
      current = this.readPersistedDeltaForWrite();
    } catch {
      return;
    }
    if (Object.keys(current).length < IDF_DELTA_COMPACT_TERMS) return;
    this.transaction(() => {
      const inside = this.readPersistedDeltaForWrite();
      if (Object.keys(inside).length < IDF_DELTA_COMPACT_TERMS) return;
      const full = this.readBaseIdfForCompaction();
      for (const [term, value] of Object.entries(inside)) {
        if (value === null) delete full[term];
        else full[term] = value;
      }
      this.writeRawMeta("idf", this.sealMetaValue(JSON.stringify(full)));
      this.stmt("DELETE FROM meta WHERE key = 'idf_delta'").run();
    });
  }

  setMeta(meta: KbMeta): void {
    if (!this.db) throw new Error("knowledge base store is not open");
    this.transaction(() => this.writeFullIdf(meta));
    this.metaCache = meta;
  }

  // REQ-085: the current on-disk generation, and a check that this handle has
  // not fallen behind it.
  private readGenerationRaw(): number {
    const raw = this.rawMeta("generation");
    return raw === null ? 0 : Number(raw) || 0;
  }

  generation(): number {
    return this.readGenerationRaw();
  }

  assertFreshWrite(): void {
    // Inside an active outer write transaction the stale check already ran at
    // its boundary; nested writes must not compare against the pre-commit value.
    if (this.transactionDepth > 0) return;
    const current = this.readGenerationRaw();
    if (current !== this.observedGeneration) {
      throw new KbStaleWriteError(this.observedGeneration, current);
    }
  }

  appendEvent(message: string): void {
    if (!this.db) return;
    this.db.prepare("INSERT INTO events (at, encrypted, message) VALUES (?, ?, ?)").run(
      new Date().toISOString(),
      this.encrypted ? 1 : 0,
      this.encodeEvent(Buffer.from(message, "utf-8"))
    );
    this.db.exec("DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY id DESC LIMIT 100)");
  }

  /** Seal an event payload when encryption is on, else store it in the clear. */
  private encodeEvent(clear: Buffer): Buffer {
    return this.encrypted && this.rowKey && this.rowKey.length > 0 ? sealRow(this.rowKey, clear) : clear;
  }

  events(): string[] {
    if (!this.db) return [];
    const rows = this.db.prepare("SELECT encrypted, message FROM events ORDER BY id ASC").all() as Array<{
      encrypted: number;
      message: Uint8Array;
    }>;
    const out: string[] = [];
    for (const row of rows) {
      try {
        // A row marked encrypted needs a non-empty key and a successful open;
        // an empty key (a disabled store's residue) must be skipped, not used to
        // decode ciphertext into mojibake.
        const clear =
          row.encrypted === 1
            ? this.rowKey && this.rowKey.length > 0
              ? openRow(this.rowKey, Buffer.from(row.message))
              : null
            : Buffer.from(row.message);
        if (!clear) continue;
        out.push(clear.toString("utf-8"));
      } catch {
        // a single unreadable event is skipped
      }
    }
    return out;
  }

  format(): "encrypted" | "plaintext" | "none" {
    if (!existsSync(this.path)) return "none";
    return this.rawMeta("encryption") === "1" ? "encrypted" : "plaintext";
  }

  // --- Claim ledger (REQ-109, REQ-060h) -------------------------------------
  //
  // Claim rows mirror the chunk store's at-rest rule: only the identifiers
  // (claim_key, source_key) stay in clear columns; the claim text, verdict,
  // confidence, URL, title, and retrieval time live in the sealed payload.
  // The identifiers are keyed with the row key when encryption is on, so the raw
  // database cannot be dictionary-matched against candidate claims or URLs.

  /** Normalize claim text before keying: trim, collapse, lowercase, strip terminal punctuation. */
  static normalizeClaim(text: string): string {
    return text
      .trim()
      .replace(/\s+/g, " ")
      .toLowerCase()
      .replace(/[.!?;,]+$/g, "")
      .trim();
  }

  private keyedHash(value: string): string {
    if (this.encrypted && this.rowKey) {
      return createHmac("sha256", this.rowKey).update(value, "utf-8").digest("hex");
    }
    return createHash("sha256").update(value, "utf-8").digest("hex");
  }

  claimKey(claimText: string): string {
    return this.keyedHash(SqliteStore.normalizeClaim(claimText));
  }

  sourceKey(url: string): string {
    return this.keyedHash(url.trim());
  }

  private encodeClaim(claim: {
    claim: string;
    verdict: ClaimRecord["verdict"];
    confidence: number;
  }): Buffer {
    const clear = Buffer.from(
      JSON.stringify({ claim: claim.claim, verdict: claim.verdict, confidence: claim.confidence }),
      "utf-8"
    );
    return this.encrypted && this.rowKey ? sealRow(this.rowKey, clear) : clear;
  }

  private decodeClaim(payload: Uint8Array): { claim: string; verdict: ClaimRecord["verdict"]; confidence: number } | null {
    try {
      const clear = this.encrypted && this.rowKey ? openRow(this.rowKey, Buffer.from(payload)) : Buffer.from(payload);
      return JSON.parse(clear.toString("utf-8")) as { claim: string; verdict: ClaimRecord["verdict"]; confidence: number };
    } catch {
      return null;
    }
  }

  private encodeEdge(edge: Pick<ClaimSourceEdge, "url" | "title" | "retrieved_at">): Buffer {
    const clear = Buffer.from(JSON.stringify({ url: edge.url, title: edge.title, retrieved_at: edge.retrieved_at }), "utf-8");
    return this.encrypted && this.rowKey ? sealRow(this.rowKey, clear) : clear;
  }

  private decodeEdge(payload: Uint8Array): { url: string; title: string; retrieved_at?: string } | null {
    try {
      const clear = this.encrypted && this.rowKey ? openRow(this.rowKey, Buffer.from(payload)) : Buffer.from(payload);
      return JSON.parse(clear.toString("utf-8")) as { url: string; title: string; retrieved_at?: string };
    } catch {
      return null;
    }
  }

  /**
   * Persist the claims from one verification run. A claim upserts by key and
   * keeps its random id and first_seen_at; its source set is replaced in the
   * same transaction. Returns the number of claims written.
   */
  upsertClaims(
    claims: ReadonlyArray<{
      claim: string;
      verdict: ClaimRecord["verdict"];
      confidence: number;
      sources: ReadonlyArray<{ url: string; title: string; retrieved_at: string }>;
    }>
  ): number {
    if (!this.db || claims.length === 0) return 0;
    const now = new Date().toISOString();
    const findId = this.db.prepare("SELECT id FROM claims WHERE claim_key = ?");
    const insertClaim = this.db.prepare(
      "INSERT INTO claims (id, claim_key, first_seen_at, updated_at, encrypted, payload) VALUES (?, ?, ?, ?, ?, ?)"
    );
    const updateClaim = this.db.prepare(
      "UPDATE claims SET updated_at = ?, encrypted = ?, payload = ? WHERE id = ?"
    );
    const deleteEdges = this.db.prepare("DELETE FROM claim_sources WHERE claim_id = ?");
    const insertEdge = this.db.prepare(
      "INSERT OR REPLACE INTO claim_sources (claim_id, source_key, retrieved_at, encrypted, payload) VALUES (?, ?, ?, ?, ?)"
    );
    let written = 0;
    this.transaction(() => {
      for (const claim of claims) {
        const claimKey = this.claimKey(claim.claim);
        const existing = findId.get(claimKey) as { id: string } | undefined;
        const id = existing?.id ?? randomUUID();
        const payload = this.encodeClaim(claim);
        if (existing) {
          updateClaim.run(now, this.encrypted ? 1 : 0, payload, id);
        } else {
          insertClaim.run(id, claimKey, now, now, this.encrypted ? 1 : 0, payload);
        }
        // Each verification replaces the claim's source set (history deferred).
        // REQ-109: the retrieval time travels inside the sealed edge payload, so
        // the clear column keeps only an empty placeholder. A row written by an
        // older build still carries its time there and is read through the
        // fallback; a key transition rewrites it into the payload.
        deleteEdges.run(id);
        const seen = new Set<string>();
        for (const src of claim.sources) {
          if (!src.url || seen.has(src.url)) continue;
          seen.add(src.url);
          insertEdge.run(
            id,
            this.sourceKey(src.url),
            "",
            this.encrypted ? 1 : 0,
            this.encodeEdge({ url: src.url, title: src.title, retrieved_at: src.retrieved_at })
          );
        }
        written++;
      }
    });
    this.hardenPermissions();
    return written;
  }

  /** Number of claim rows, used by tests and stats without materializing payloads. */
  claimCount(): number {
    if (!this.db) return 0;
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM claims").get() as { n: number } | undefined;
    return row?.n ?? 0;
  }

  /** Look up one claim by normalized text through its unique claim_key. */
  claimForText(text: string): ClaimRecord | null {
    if (!this.db) return null;
    const row = this.db
      .prepare("SELECT id, claim_key, first_seen_at, updated_at, payload FROM claims WHERE claim_key = ?")
      .get(this.claimKey(text)) as
      | { id: string; claim_key: string; first_seen_at: string; updated_at: string; payload: Uint8Array }
      | undefined;
    if (!row) return null;
    const body = this.decodeClaim(row.payload);
    if (!body) return null;
    return {
      id: row.id,
      claim_key: row.claim_key,
      claim: body.claim,
      verdict: body.verdict,
      confidence: body.confidence,
      first_seen_at: row.first_seen_at,
      updated_at: row.updated_at,
      sources: this.claimSources(row.id),
    };
  }

  /**
   * Read claims newest-first. The scan is bounded by CLAIM_SCAN_LIMIT so a
   * large ledger cannot turn one read into an unbounded decrypt; hitting the
   * bound reports truncated. Filters run on decrypted payloads because the
   * claim text and URL are sealed.
   */
  claims(query: ClaimLedgerQuery = {}): ClaimLedgerResult {
    if (!this.db) return { claims: [], truncated: false, scanned: 0 };
    const max = Math.max(1, Math.min(50, query.max_results ?? 8));
    const needle = query.query ? SqliteStore.normalizeClaim(query.query) : null;
    const wantedUrl = query.source_url?.trim() || null;
    // Stream the rows so the scan bound stops the read before every payload is
    // decoded; `.all()` would materialize the whole ledger first.
    const rows = this.db
      .prepare("SELECT id, claim_key, first_seen_at, updated_at, payload FROM claims ORDER BY updated_at DESC")
      .iterate() as Iterable<{ id: string; claim_key: string; first_seen_at: string; updated_at: string; payload: Uint8Array }>;

    const out: ClaimRecord[] = [];
    let scanned = 0;
    let truncated = false;
    for (const row of rows) {
      if (scanned >= CLAIM_SCAN_LIMIT) {
        truncated = true;
        break;
      }
      scanned++;
      const body = this.decodeClaim(row.payload);
      if (!body) continue;
      if (needle && !body.claim.toLowerCase().includes(needle)) continue;
      const sources = this.claimSources(row.id);
      if (wantedUrl && !sources.some((s) => s.url === wantedUrl)) continue;
      out.push({
        id: row.id,
        claim_key: row.claim_key,
        claim: body.claim,
        verdict: body.verdict,
        confidence: body.confidence,
        first_seen_at: row.first_seen_at,
        updated_at: row.updated_at,
        sources,
      });
      if (out.length >= max) break;
    }
    return { claims: out, truncated, scanned };
  }

  // --- Report verification receipts (REQ-110, REQ-060i) ---------------------
  //
  // A receipt row keeps only the random id and the keyed `report_key` in clear
  // columns; the report identity, claims, URLs, and hashes live in the sealed
  // payload. The key is HMAC-SHA256 with the row key when encryption is on and
  // SHA-256 otherwise, so the raw database cannot be matched against a
  // candidate report identity.

  reportKey(reportId: string): string {
    return this.keyedHash(reportId.trim());
  }

  private encodeReceipt(receipt: Omit<ReportReceiptRecord, "id" | "report_key">): Buffer {
    const clear = Buffer.from(JSON.stringify(receipt), "utf-8");
    return this.encrypted && this.rowKey ? sealRow(this.rowKey, clear) : clear;
  }

  private decodeReceipt(payload: Uint8Array): Omit<ReportReceiptRecord, "id" | "report_key"> | null {
    try {
      const clear = this.encrypted && this.rowKey ? openRow(this.rowKey, Buffer.from(payload)) : Buffer.from(payload);
      return JSON.parse(clear.toString("utf-8")) as Omit<ReportReceiptRecord, "id" | "report_key">;
    } catch {
      return null;
    }
  }

  /**
   * Store or replace the receipt for a report identity. The row keeps its
   * random id and first `created_at`; the manifest is replaced.
   */
  putReportReceipt(
    reportId: string,
    manifest: ReportReceiptManifest,
    reportKey = this.reportKey(reportId)
  ): ReportReceiptRecord {
    if (!this.db) throw new Error("knowledge base store is not open");
    const now = new Date().toISOString();
    const existing = this.db
      .prepare("SELECT id, payload FROM report_receipts WHERE report_key = ?")
      .get(reportKey) as { id: string; payload: Uint8Array } | undefined;
    const prior = existing ? this.decodeReceipt(existing.payload) : null;
    const id = existing?.id ?? randomUUID();
    const createdAt = prior?.created_at ?? now;
    const body = { report_id: reportId, created_at: createdAt, updated_at: now, manifest };
    this.transaction(() => {
      this.db!
        .prepare(
          "INSERT OR REPLACE INTO report_receipts (id, report_key, encrypted, payload) VALUES (?, ?, ?, ?)"
        )
        .run(id, reportKey, this.encrypted ? 1 : 0, this.encodeReceipt(body));
    });
    this.hardenPermissions();
    return { id, report_key: reportKey, ...body };
  }

  getReportReceipt(reportId: string): ReportReceiptRecord | null {
    if (!this.db) return null;
    const row = this.db
      .prepare("SELECT id, report_key, payload FROM report_receipts WHERE report_key = ?")
      .get(this.reportKey(reportId)) as { id: string; report_key: string; payload: Uint8Array } | undefined;
    if (!row) return null;
    const body = this.decodeReceipt(row.payload);
    if (!body) return null;
    return { id: row.id, report_key: row.report_key, ...body };
  }

  reportReceiptCount(): number {
    if (!this.db) return 0;
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM report_receipts").get() as { n: number } | undefined;
    return row?.n ?? 0;
  }

  private claimSources(claimId: string): ClaimSourceEdge[] {
    if (!this.db) return [];
    const rows = this.db
      .prepare("SELECT source_key, retrieved_at, payload FROM claim_sources WHERE claim_id = ?")
      .all(claimId) as Array<{ source_key: string; retrieved_at: string; payload: Uint8Array }>;
    const out: ClaimSourceEdge[] = [];
    for (const row of rows) {
      const edge = this.decodeEdge(row.payload);
      if (!edge) continue;
      // REQ-109: the payload is authoritative. A row written before the
      // retrieval time moved into the payload still has it in the clear
      // column, so the read falls back rather than dropping the time.
      out.push({
        source_key: row.source_key,
        url: edge.url,
        title: edge.title,
        retrieved_at: edge.retrieved_at ?? row.retrieved_at,
      });
    }
    return out;
  }

  /**
   * Re-seal every row under a new key. Used by enable, disable, and rekey.
   * The caller supplies the new secret; the old key opens the current rows.
   *
   * REQ-086: the transition is atomic and lossless. Chunk, claim, edge, and
   * receipt payloads are decoded before the first write and any undecodable row
   * aborts the transition, and the in-memory key state is restored if the
   * transaction fails.
   *
   * Event history is part of the transition. A row that is marked encrypted but
   * no longer opens under the current key is preserved byte-for-byte and keeps
   * its flag instead of aborting: such a row was already unreadable before the
   * transition, and aborting would make it impossible to ever rekey or disable a
   * store that holds one. The row stays unreadable afterwards, which `events()`
   * handles by skipping it rather than rendering ciphertext.
   */
  private resealAll(next: { key: Buffer; encrypted: boolean; salt: Buffer | null }): void {
    if (!this.db) throw new Error("knowledge base store is not open");
    const meta = this.metaCache ?? this.meta();
    const legacy = this.storeFormatVersion < SQLITE_FORMAT_VERSION;
    // REQ-109: claim and edge payloads are sealed too. Decode them under the
    // current key before the switch, then re-encode under the next key.
    const claimRows = this.db
      .prepare("SELECT id, claim_key, payload FROM claims")
      .all() as Array<{ id: string; claim_key: string; payload: Uint8Array }>;
    const decodedClaims = claimRows.map((row) => ({ id: row.id, claim: this.decodeClaim(row.payload) }));
    if (decodedClaims.some((item) => item.claim === null)) {
      throw new Error("claim row could not be decoded during reseal");
    }
    const edgeRows = this.db
      .prepare("SELECT claim_id, source_key, retrieved_at, payload FROM claim_sources")
      .all() as Array<{ claim_id: string; source_key: string; retrieved_at: string; payload: Uint8Array }>;
    const decodedEdges = edgeRows.map((row) => ({ claim_id: row.claim_id, edge: this.decodeEdge(row.payload) }));
    if (decodedEdges.some((item) => item.edge === null)) {
      throw new Error("claim source row could not be decoded during reseal");
    }
    // REQ-110: receipt payloads are sealed too. Decode them under the current
    // key before the switch, then re-encode and re-key under the next key.
    const receiptRows = this.db
      .prepare("SELECT id, payload FROM report_receipts")
      .all() as Array<{ id: string; payload: Uint8Array }>;
    const decodedReceipts = receiptRows.map((row) => ({ id: row.id, body: this.decodeReceipt(row.payload) }));
    if (decodedReceipts.some((item) => item.body === null)) {
      throw new Error("report receipt row could not be decoded during reseal");
    }
    // REQ-084/REQ-086: event history reseals with the rest of the store. A row
    // that does not open under the current key is preserved unchanged (see the
    // method comment); readable rows are re-encoded under the next key.
    const eventRows = this.db
      .prepare("SELECT id, encrypted, message FROM events")
      .all() as Array<{ id: number; encrypted: number; message: Uint8Array }>;
    const decodedEvents = eventRows.map((row) => {
      const bytes = Buffer.from(row.message);
      if (row.encrypted !== 1) return { id: row.id, clear: bytes as Buffer | null };
      if (!this.rowKey || this.rowKey.length === 0) return { id: row.id, clear: null };
      try {
        return { id: row.id, clear: openRow(this.rowKey, bytes) };
      } catch {
        return { id: row.id, clear: null };
      }
    });

    const sourceIndexSynced =
      this.rawMeta("source_index_state") === "ready" &&
      this.rawMeta("source_index_generation") === String(this.readGenerationRaw()) &&
      this.rawMeta("source_index_summary_version") === String(SOURCE_SUMMARY_VERSION);
    let decodedSourceDocuments: Array<{ source: SourceDocumentSummary | null }> = [];
    if (sourceIndexSynced) {
      const docRows = this.db
        .prepare("SELECT payload, first_ingested_at, first_chunk_order FROM source_documents")
        .all() as Array<{ payload: Uint8Array; first_ingested_at: number; first_chunk_order: number }>;
      decodedSourceDocuments = docRows.map((row) => ({
        source:
          row.payload instanceof Uint8Array
            ? this.decodeSourceSummary(row.payload, Number(row.first_ingested_at), Number(row.first_chunk_order))
            : null,
      }));
      if (decodedSourceDocuments.some((item) => item.source === null)) {
        throw new Error("source document row could not be decoded during reseal");
      }
    }

    const previous = {
      rowKey: this.rowKey,
      encrypted: this.encrypted,
      salt: this.salt,
      metaCache: this.metaCache,
    };
    this.rowKey = next.key;
    this.encrypted = next.encrypted;
    this.salt = next.salt;
    try {
      this.transaction(() => {
        // Stream chunks in 200-row batches inside this transaction so no full
        // chunk materialization or full-store map is needed (REQ-108).
        const selectChunks = this.db!.prepare(
          legacy
            ? "SELECT rowid AS rowid, id AS id, encrypted AS encrypted, payload AS payload FROM chunks WHERE rowid > ? ORDER BY rowid LIMIT 200"
            : "SELECT rowid AS rowid, id AS id, encrypted AS encrypted, payload AS payload, embedding AS embedding FROM chunks WHERE rowid > ? ORDER BY rowid LIMIT 200"
        );
        const updateLegacy = legacy
          ? this.db!.prepare("UPDATE chunks SET encrypted = ?, payload = ? WHERE id = ?")
          : null;
        const updateV2 = legacy
          ? null
          : this.db!.prepare(
              `UPDATE chunks SET encrypted = ?, payload = ?, embedding = ?,
                 collection_key = ?, source_type_key = ?, freshness_tier_key = ?
               WHERE id = ?`
            );
        const updateSourceChunkKeys = this.db!.prepare(
          "UPDATE source_chunks SET source_key = ?, collection_key = ?, source_type_key = ? WHERE chunk_id = ?"
        );
        let lastRowid = 0;
        while (true) {
          // Decode each batch under the previous key state.
          this.rowKey = previous.rowKey;
          this.encrypted = previous.encrypted;
          this.salt = previous.salt;
          const rows = selectChunks.all(lastRowid) as Array<{
            rowid: number;
            id: string;
            encrypted: number;
            payload: Uint8Array;
            embedding?: Uint8Array;
          }>;
          if (rows.length === 0) break;
          const batch: Array<{ rowid: number; chunk: KbChunk }> = [];
          for (const row of rows) {
            lastRowid = Number(row.rowid);
            const rowEnc = Number(row.encrypted ?? (previous.encrypted ? 1 : 0));
            const base = legacy
              ? this.decodeLegacyPayload(row.payload, rowEnc)
              : this.decodePayload(row.payload, rowEnc);
            if (!base) throw new Error("chunk row could not be decoded during reseal");
            if (legacy) {
              batch.push({ rowid: Number(row.rowid), chunk: base });
            } else {
              const embeddingColumn = row.embedding;
              if (!(embeddingColumn instanceof Uint8Array)) {
                throw new Error("chunk row could not be decoded during reseal");
              }
              const embedding = this.decodeEmbeddingColumn(embeddingColumn, rowEnc);
              if (!embedding) throw new Error("chunk row could not be decoded during reseal");
              batch.push({
                rowid: Number(row.rowid),
                chunk: { ...base, embedding },
              });
            }
          }
          // Encode and key the batch under the next key state.
          this.rowKey = next.key;
          this.encrypted = next.encrypted;
          this.salt = next.salt;
          for (const item of batch) {
            const chunk = item.chunk;
            if (legacy) {
              updateLegacy!.run(
                next.encrypted ? 1 : 0,
                this.encodeLegacyPayload(chunk),
                chunk.id
              );
            } else {
              updateV2!.run(
                next.encrypted ? 1 : 0,
                this.encodePayload(chunk),
                this.encodeEmbeddingColumn(chunk.embedding),
                this.keyedHash(chunk.collection),
                this.keyedHash(chunk.source_type),
                this.keyedHash(chunk.freshness_tier ?? ""),
                chunk.id
              );
            }
            if (sourceIndexSynced) {
              const keys = this.scopeKeys(chunk.source_url, chunk.collection, chunk.source_type);
              updateSourceChunkKeys.run(
                keys.sourceKey,
                keys.collectionKey,
                keys.sourceTypeKey,
                chunk.id
              );
            }
          }
        }
        this.rowKey = next.key;
        this.encrypted = next.encrypted;
        this.salt = next.salt;
        if (sourceIndexSynced) {
          this.db!.exec("DELETE FROM source_documents");
          const insertDoc = this.db!.prepare(
            `INSERT INTO source_documents
              (source_key, collection_key, source_type_key, origin_key, encrypted, payload, first_ingested_at, first_chunk_order)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          );
          for (const item of decodedSourceDocuments) {
            const summary = item.source;
            if (!summary) continue; // unreachable: checked above
            const sourceKey = this.keyedHash(summary.source_url);
            const collectionKey = this.keyedHash(summary.collection);
            const sourceTypeKey = this.keyedHash(summary.source_type);
            const originKey = summary.origin_identity === null ? null : this.keyedHash(summary.origin_identity);
            insertDoc.run(
              sourceKey,
              collectionKey,
              sourceTypeKey,
              originKey,
              next.encrypted ? 1 : 0,
              this.encodeSourceSummary(summary),
              summary.first_ingested_at,
              summary.first_chunk_order
            );
          }
        }
        const updateClaim = this.db!.prepare(
          "UPDATE claims SET claim_key = ?, encrypted = ?, payload = ? WHERE id = ?"
        );
        for (const item of decodedClaims) {
          if (!item.claim) continue; // unreachable: checked above
          updateClaim.run(
            this.keyedHash(SqliteStore.normalizeClaim(item.claim.claim)),
            next.encrypted ? 1 : 0,
            this.encodeClaim(item.claim),
            item.id
          );
        }
        const clearEdges = this.db!.prepare("DELETE FROM claim_sources");
        const insertEdge = this.db!.prepare(
          "INSERT INTO claim_sources (claim_id, source_key, retrieved_at, encrypted, payload) VALUES (?, ?, ?, ?, ?)"
        );
        // Source keys change with the key, so re-key by position: the decoded
        // edges are in the same order as the rows they came from. The retrieval
        // time re-seals with the edge, and a row written before it moved into
        // the payload contributes its clear value once before the column is
        // blanked (REQ-109).
        clearEdges.run();
        decodedEdges.forEach((item, i) => {
          const row = edgeRows[i];
          if (!item.edge) return; // unreachable: checked above
          insertEdge.run(
            row.claim_id,
            this.sourceKey(item.edge.url),
            "",
            next.encrypted ? 1 : 0,
            this.encodeEdge({
              url: item.edge.url,
              title: item.edge.title,
              retrieved_at: item.edge.retrieved_at ?? row.retrieved_at,
            })
          );
        });
        const updateReceipt = this.db!.prepare(
          "UPDATE report_receipts SET report_key = ?, encrypted = ?, payload = ? WHERE id = ?"
        );
        for (const item of decodedReceipts) {
          if (!item.body) continue; // unreachable: checked above
          updateReceipt.run(
            this.keyedHash(item.body.report_id),
            next.encrypted ? 1 : 0,
            this.encodeReceipt(item.body),
            item.id
          );
        }
        const updateEvent = this.db!.prepare("UPDATE events SET encrypted = ?, message = ? WHERE id = ?");
        for (const item of decodedEvents) {
          if (!item.clear) continue; // unreadable under the current key: preserved unchanged
          updateEvent.run(next.encrypted ? 1 : 0, this.encodeEvent(item.clear), item.id);
        }
        this.metaCache = null;
        this.writeRawMeta("encryption", next.encrypted ? "1" : "0");
        if (next.salt) this.writeRawMeta("salt", next.salt.toString("base64"));
        this.writeFullIdf(meta);
        this.writeRawMeta("check", this.sealMetaValue("ok"));
      });
    } catch (e) {
      this.rowKey = previous.rowKey;
      this.encrypted = previous.encrypted;
      this.salt = previous.salt;
      this.metaCache = previous.metaCache;
      throw e;
    }
  }

  enableEncryption(secret: ResolvedKey): void {
    if (this.encrypted) return;
    const salt = newRowSalt();
    this.resealAll({ key: deriveRowKey(secret, salt), encrypted: true, salt });
    if (!this.verifyKey(secret)) {
      throw new Error("knowledge base encryption self-verify failed");
    }
    this.checkpoint();
    this.sealPlaintextPreFormatBackups(secret);
    this.removePlaintextArchives();
  }

  /**
   * REQ-084: before the plaintext-archive sweep removes a pre-format backup,
   * produce an encrypted copy of it under the active key so restore still
   * works after the plaintext file is deleted.
   */
  private sealPlaintextPreFormatBackups(secret: ResolvedKey): void {
    const dir = dirname(this.path);
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    const matcher = /^vector-store\.pre-format-\d+\.sqlite$/;
    for (const name of names) {
      if (!matcher.test(name)) continue;
      const source = join(dir, name);
      const dest = join(dir, `${name}.enc`);
      if (existsSync(dest)) {
        throw new Error(`sealed pre-format backup already exists: ${basename(dest)}`);
      }
      const tmpDir = mkdtempSync(join(tmpdir(), "infobroker-kb-seal-"));
      try {
        copyFileSync(source, join(tmpDir, LIVE_SQLITE_STORE));
        const tempStore = new SqliteStore(tmpDir, {
          secret,
          encryptionEnabled: true,
          journalMode: "DELETE",
        });
        tempStore.init();
        try {
          if (!tempStore.verifyKey(secret)) {
            throw new Error("sealed pre-format backup self-verify failed");
          }
          tempStore.flush();
        } finally {
          tempStore.close();
        }
        copyFileSync(join(tmpDir, LIVE_SQLITE_STORE), dest);
        chmodSync(dest, 0o600);
        const probe = probeStoreFile(dest, this.openDatabase);
        if (probe.state !== "ok") {
          throw new Error("sealed pre-format backup integrity check failed");
        }
      } catch (e) {
        try {
          if (existsSync(dest)) unlinkSync(dest);
        } catch {
          // best effort: a partial sealed copy must not be kept
        }
        throw e;
      } finally {
        rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    }
  }

  /**
   * REQ-084: once encryption is enabled, a plaintext migration/corruption/
   * rollback archive (or a leftover legacy JSON store) must not survive.
   * Failure is fatal to the transition; the caller must not report success.
   */
  private removePlaintextArchives(): void {
    const dir = dirname(this.path);
    for (const name of readdirSync(dir)) {
      if (name === LIVE_SQLITE_STORE || name.startsWith(`${LIVE_SQLITE_STORE}-`)) continue;
      if (!isKbArchiveArtifact(name) && name !== LEGACY_JSON_STORE) continue;
      const candidate = join(dir, name);
      if (this.opts.protectedLegacyPath && candidate === this.opts.protectedLegacyPath) continue;
      try {
        unlinkSync(candidate);
      } catch (e) {
        throw new Error(
          `plaintext archive "${name}" could not be removed after enabling encryption: ${e instanceof Error ? e.message : String(e)}`
        );
      }
    }
  }

  disableEncryption(secret: ResolvedKey): void {
    if (!this.encrypted) return;
    if (!this.salt) throw new Error("encrypted store has no salt");
    this.rowKey = deriveRowKey(secret, this.salt);
    this.resealAll({ key: Buffer.alloc(0), encrypted: false, salt: null });
    this.salt = null;
    if (this.db) {
      this.db.prepare("DELETE FROM meta WHERE key IN ('salt','encryption','check')").run();
    }
    this.checkpoint();
  }

  rekey(secret: ResolvedKey, to: ResolvedKey): string | null {
    if (!this.encrypted || !this.salt) return null;
    this.rowKey = deriveRowKey(secret, this.salt);
    const salt = newRowSalt();
    this.resealAll({ key: deriveRowKey(to, salt), encrypted: true, salt });
    if (!this.verifyKey(to)) {
      throw new Error("knowledge base re-key self-verify failed");
    }
    this.checkpoint();
    return "knowledge base re-keyed";
  }

  verifyKey(secret: ResolvedKey): boolean {
    if (!this.encrypted || !this.salt) return false;
    const check = this.rawMeta("check");
    if (!check) return false;
    try {
      const key = deriveRowKey(secret, this.salt);
      return openRow(key, Buffer.from(check, "base64")).toString("utf-8") === "ok";
    } catch {
      return false;
    }
  }

  private checkpoint(): void {
    if (!this.db) return;
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      this.db.exec("VACUUM");
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch {
      // checkpoint/VACUUM are best effort; rows are committed
    }
    this.clearStatements();
    this.metaCache = null;
    this.hardenPermissions();
  }
}

/** Read the on-disk format without opening the store for use (REQ-060g). */
export function sqliteStoreFormat(storagePath: string): "encrypted" | "plaintext" | "none" {
  const path = join(storagePath, LIVE_SQLITE_STORE);
  if (!existsSync(path)) return "none";
  try {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const row = db.prepare("SELECT value FROM meta WHERE key = 'encryption'").get() as { value: string } | undefined;
      return row?.value === "1" ? "encrypted" : "plaintext";
    } finally {
      db.close();
    }
  } catch {
    return "plaintext";
  }
}
