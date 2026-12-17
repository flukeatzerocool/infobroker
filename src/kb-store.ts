// @implements REQ-108 REQ-060 REQ-060a REQ-060b REQ-060c REQ-060d REQ-060e REQ-060f REQ-085 REQ-109 REQ-110
// Storage seam for the knowledge base. A backend owns persistence and chunk
// iteration; the chunking, freshness, policy, and tool-response logic stays in
// kb.ts. The SQLite backend streams rows so the whole store is never resident;
// a legacy vector-store.json is migrated into it, never served directly.
import type {
  ClaimLedgerQuery,
  ClaimLedgerResult,
  ClaimRecord,
  KbChunk,
  ReportReceiptManifest,
  ReportReceiptRecord,
} from "./types.js";
import type { KbChunkRow, SourceDocumentSummary } from "./kb-source-index.js";

export const LIVE_SQLITE_STORE = "vector-store.sqlite";
export const LEGACY_JSON_STORE = "vector-store.json";

// REQ-122: document snapshots and snippet snapshots share the KB but must stay
// distinguishable, so a receipt never treats an excerpt as document-grade.
export const SNAPSHOT_COLLECTION = "sources";
export const SNAPSHOT_SOURCE_TYPE = "snapshot";
export const SNIPPET_SOURCE_TYPE = "snippet_snapshot";

/**
 * REQ-085: a write from a handle whose observed store generation is behind the
 * generation now on disk. Reloading the store and retrying is the recovery.
 */
export class KbStaleWriteError extends Error {
  readonly code = "kb_stale_write";
  readonly expected: number;
  readonly actual: number;
  constructor(expected: number, actual: number) {
    super(
      `stale knowledge-base write: handle observed generation ${expected}, store is at ${actual}; reload the store and retry the ingest`,
    );
    this.name = "KbStaleWriteError";
    this.expected = expected;
    this.actual = actual;
  }
}

export interface KbMeta {
  idf: Record<string, number>;
  docCount: number;
  model?: string;
  embed_state?: Record<string, unknown>;
}

/**
 * Incremental metadata update for one ingest/delete: docCount is the absolute
 * new value, idf maps each changed term to its absolute new document frequency
 * or null for a tombstone meaning the term is now absent. model/embed_state
 * replace the stored values when present.
 */
export interface KbMetaDelta {
  docCount: number;
  idf: Record<string, number | null>;
  model?: string;
  embed_state?: Record<string, unknown>;
}

/** Persisted delta entries above this bound are folded into the full IDF map. */
export const IDF_DELTA_COMPACT_TERMS = 4096;

export interface PreflightResult {
  rawEncryption: string | null;
  rawSalt: string | null;
  generation: number;
  state: string | null;
  sourceIndexGeneration: string | null;
  summaryVersion: string | null;
  chunkCount: number;
  hasMeta: boolean;
  hasChunks: boolean;
  hasSourceDocuments: boolean;
  hasSourceChunks: boolean;
  sourceDocumentsRows: number;
  sourceChunksRows: number;
}

/** REQ-108: lightweight sparse chunk fields for background prefilter warm-up. */
export interface PrefilterPageItem {
  id: string;
  dims: number;
  indices: Uint16Array;
}

/** REQ-108: one rowid-ordered page of prefilter chunk fields. */
export interface PrefilterPage {
  items: PrefilterPageItem[];
  nextRowid: number | null;
}

/** REQ-060a: keyset cursor for paged knowledge-base search rows. */
export interface SearchChunkCursor {
  ingestedAt: number;
  rowid: number;
}

/** REQ-060a: one globally ordered page of searchable chunks. */
export interface SearchChunkPage {
  rows: Array<{ chunk: KbChunk; ingestedAt: number; rowid: number }>;
  next: SearchChunkCursor | null;
}

export class KbBackupError extends Error {
  readonly code = "kb_backup_failed" as const;
  readonly phase: "pre_schema" | "post_transition";
  constructor(message: string, phase: "pre_schema" | "post_transition", options?: { cause?: unknown }) {
    super(message, options);
    this.name = "KbBackupError";
    this.phase = phase;
  }
}

export class KbIndexLockError extends Error {
  readonly code = "kb_index_locked" as const;
  constructor(message = "knowledge-base index rebuild is in progress") {
    super(message);
    this.name = "KbIndexLockError";
  }
}

export interface KbStore {
  readonly backend: "sqlite";
  readonly path: string;
  /** REQ-109: the backend persists the claim ledger. */
  readonly supportsClaims: boolean;
  init(): void;
  close(): void;
  flush(): void;
  /** Stream every chunk in insertion order. Never materialize the full set. */
  iterateChunks(): Iterable<KbChunk>;
  /** Stream every chunk with its SQLite rowid, ordered by (ingested_at, rowid). */
  iterateChunksWithRowid(): Iterable<KbChunkRow>;
  /** Stream only the given chunk ids, in global insertion order. */
  iterateChunksByIds(ids: Iterable<string>): Iterable<KbChunk>;
  /** Stream chunks matching an optional collection/source-type scope in insertion order. */
  iterateChunksByScope(collection?: string, sourceType?: string): Iterable<KbChunk>;
  /** Stream the given ids limited to an optional scope in global insertion order. */
  iterateChunksByIdsInScope(
    ids: Iterable<string>,
    collection?: string,
    sourceType?: string
  ): Iterable<KbChunk>;
  /** Stream ids of chunks whose freshness tier has expired, excluding the report class. */
  iterateExpiredIds(
    nowMs: number,
    expiryHoursByTier: Record<string, number>,
    defaultExpiryHours: number | null,
    reportSourceType: string
  ): Iterable<string>;
  /**
   * REQ-108: return lightweight id/embedding rows in rowid order for
   * background prefilter warm-up; nextRowid is null on the final page.
   */
  chunkPrefilterPage(afterRowid: number | null, limit: number): PrefilterPage;
  /**
   * REQ-060a: one keyset page of chunks in (ingested_at, rowid) order,
   * optionally restricted to candidate ids and a collection/source-type scope.
   */
  searchChunksPage(
    candidates: readonly string[] | null | undefined,
    collection: string | undefined,
    sourceType: string | undefined,
    after: SearchChunkCursor | null,
    limit: number
  ): SearchChunkPage;
  /** Stream indexed source summaries ordered by first occurrence, optionally filtered. */
  iterateSourceDocuments(filter?: { collection?: string; sourceType?: string }): Iterable<SourceDocumentSummary>;
  /** Stream empty-URL chunks through the index, ordered by (ingested_at, rowid). */
  iterateEmptySourceChunks(filter?: { collection?: string; sourceType?: string }): Iterable<KbChunkRow>;
  readSourceDocument(sourceUrl: string, collection: string, sourceType: string): SourceDocumentSummary | null;
  querySourceDocuments(input: {
    collection: string;
    sourceType: string;
    originIdentity: string | null;
    excludeSourceUrl: string;
  }): SourceDocumentSummary[];
  sourceChunkIds(sourceUrl: string): string[];
  chunksForSource(sourceUrl: string): KbChunk[];
  chunksForCollection(collection: string): KbChunk[];
  chunkCount(): number;
  /** Run one outer write transaction; nested calls use savepoints. */
  withWriteTransaction(fn: () => void): void;
  insertChunks(
    chunks: readonly KbChunk[],
    meta?: KbMeta,
    metaDelta?: KbMetaDelta
  ): void;
  /** Replace all chunks belonging to a source URL in one transaction; returns the removed chunks. */
  replaceChunks(
    sourceUrl: string,
    chunks: readonly KbChunk[],
    meta?: KbMeta,
    metaDelta?: KbMetaDelta
  ): KbChunk[];
  deleteChunksByIds(
    ids: readonly string[],
    meta?: KbMeta,
    opts?: { metaDeltaBuilder?: (removed: KbChunk[]) => KbMetaDelta | undefined }
  ): KbChunk[];
  /** Compact the persisted IDF delta into the full map when it reaches the threshold. */
  compactIdfDeltaIfNeeded(): void;
  deleteWhere(
    predicate: (chunk: KbChunk) => boolean,
    metaBuilder?: (removed: KbChunk[], remainingCount: number) => KbMeta | undefined
  ): { removed: number; remainingCount: number };
  /** Drop and rewrite every chunk (used by model reconciliation). */
  replaceAllChunks(chunks: readonly KbChunk[], meta?: KbMeta): void;
  /** Recompute and persist every chunk embedding in place (REQ-082). */
  reembedChunks(embed: (chunk: KbChunk) => readonly number[]): number;
  meta(): KbMeta;
  setMeta(meta: KbMeta): void;
  /** REQ-085: the store generation this handle last observed. */
  generation(): number;
  /** REQ-085: throw KbStaleWriteError when another handle advanced the store. */
  assertFreshWrite(): void;
  appendEvent(message: string): void;
  events(): string[];
  format(): "encrypted" | "plaintext" | "none";
  /** REQ-109: persist one verification run's claims. */
  upsertClaims?(claims: ReadonlyArray<{
    claim: string;
    verdict: ClaimRecord["verdict"];
    confidence: number;
    sources: ReadonlyArray<{ url: string; title: string; retrieved_at: string }>;
  }>): number;
  /** REQ-060h: read persisted claims, newest first. */
  claims?(query?: ClaimLedgerQuery): ClaimLedgerResult;
  /** REQ-110: the backend stores report verification receipts. */
  readonly supportsReportReceipts: boolean;
  /** REQ-110: store or replace a report's receipt. */
  putReportReceipt?(reportId: string, manifest: ReportReceiptManifest): ReportReceiptRecord;
  /** REQ-060i: read a report's receipt, or null when none is stored. */
  getReportReceipt?(reportId: string): ReportReceiptRecord | null;
}

// --- Canonical artifact names (D3a) -----------------------------------------
//
// Migration, corruption, and rollback archives are never the live store.
// isKbArchiveArtifact drives encryption-enable deletion; isKbStoreArtifact
// also matches the live stores and sidecars and drives the shipped-KB gate.

const ARCHIVE_RE =
  /^(vector-store\.json\.migrated-\d+|vector-store\.corrupt-\d+\.(json|sqlite)(-(wal|shm))?|vector-store\.corrupt\.\d+\.json|vector-store\.pre-rollback-\d+\.sqlite(-(wal|shm))?|vector-store\.pre-format-\d+\.sqlite(-(wal|shm))?)$/;

const LIVE_RE =
  /^(vector-store\.json|vector-store\.sqlite(-(wal|shm))?|config\.local\.json|\S*\.vector-store\.json)$/;

/** True for a migration, corruption, or rollback archive. */
export function isKbArchiveArtifact(name: string): boolean {
  return ARCHIVE_RE.test(name);
}

/** True for a live store/sidecar, a legacy name, or any archive. */
export function isKbStoreArtifact(name: string): boolean {
  return LIVE_RE.test(name) || isKbArchiveArtifact(name);
}
