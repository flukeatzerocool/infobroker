// @implements REQ-060 REQ-060a REQ-060b REQ-060c REQ-060d REQ-060e REQ-060f REQ-060g REQ-060h REQ-064 REQ-065 REQ-066 REQ-067 REQ-072 REQ-074 REQ-075 REQ-076 REQ-082 REQ-083 REQ-084 REQ-085 REQ-086 REQ-087 REQ-097 REQ-098 REQ-099 REQ-109 REQ-110 REQ-060i
import { randomUUID, randomBytes } from "node:crypto";
import {
  writeSync,
  existsSync,
  mkdirSync,
  renameSync,
  copyFileSync,
  openSync,
  closeSync,
  fsyncSync,
  unlinkSync,
  readdirSync,
  statSync,
  chmodSync,
} from "node:fs";
import { join, dirname, basename, relative, isAbsolute } from "node:path";
// path helpers above are used by key-file and report storage routines
import { homedir, tmpdir } from "node:os";
import { getConfigPath, resolveConfiguredPath } from "./config.js";
import { expandConfiguredPath } from "./lib/path-config.js";
import type {
  KbConfig,
  KbChunk,
  KbSearchResult,
  KbListEntry,
  KbStats,
  ClaimLedgerQuery,
  ClaimLedgerResult,
  ClaimRecord,
  ReportReceiptInput,
  ReportReceiptRecord,
  ReportReceiptSource,
  ReportVerificationResult,
} from "./types.js";
import {
  buildReceiptManifest,
  normalizeReceiptInput,
  sha256Hex,
  verificationSummary,
  verifyReceipt,
  type ReceiptInputError,
} from "./kb-receipt.js";
import {
  sealEnvelope,
  openEnvelope,
  resolveKeySource,
  rawKeyFromString,
  passphraseKey,
  readKeyFile,
  type ResolvedKey,
} from "./kb-crypto.js";
import { checkContent } from "./content-policy.js";
import { isLikelyBinary } from "./content-sniff.js";
import { audit } from "./audit-log.js";
import {
  createModel,
  cosineSimilarityWithNorm,
  vectorNorm,
  pairwiseSimilarity,
  tokenize,
  identityTokens,
  DEFAULT_MODEL,
  KNOWN_MODELS,
  type EmbeddingModel,
} from "./embed.js";
import {
  KbStoreCorruptError,
  KbStoreFormatError,
  SQLITE_FORMAT_VERSION,
  SqliteStore,
  probeStoreFile,
  sqliteStoreFormat,
  type StorePragmas,
} from "./kb-sqlite.js";
import { migrateLegacyJson } from "./kb-migrate.js";
import {
  KbBackupError,
  KbIndexLockError,
  LIVE_SQLITE_STORE,
  SNIPPET_SOURCE_TYPE,
  type KbMeta,
  type KbMetaDelta,
  type SearchChunkCursor,
} from "./kb-store.js";
import { originIdentity } from "./origin-identity.js";
import {
  KbPrefilter,
  PREFILTER_WARMUP_BATCH_SIZE,
  PREFILTER_WARMUP_DEBOUNCE_MS,
  buildPrefilterInPages,
} from "./kb-prefilter.js";
import { BoundedRank } from "./lib/bounded-rank.js";
import type { KbChunkRow, SourceDocumentSummary } from "./kb-source-index.js";

let sqliteStore: SqliteStore | null = null;
let kbConfig: KbConfig | null = null;
let storagePath: string | null = null;
let maintenanceTimer: ReturnType<typeof setInterval> | null = null;

type AutoIndexJob = {
  provider: string;
  collection?: string;
  sourceType?: string;
  query?: string;
  timeRange?: string;
  epoch: number;
  results: Array<{ title: string; url: string; snippet: string; source_updated_at?: string }>;
};
let autoIndexQueue: AutoIndexJob[] = [];
let autoIndexDrainScheduled = false;
let autoIndexDrainSeq = 0;
let autoIndexBacklogNotified = false;
let autoIndexIdleWaiters: Array<() => void> = [];
let kbEpoch = 0;

function resolveAndClearIdleWaiters(): void {
  const waiters = autoIndexIdleWaiters;
  autoIndexIdleWaiters = [];
  for (const resolve of waiters) resolve();
}

function resetAutoIndexQueue(): void {
  kbEpoch++;
  autoIndexDrainSeq++;
  autoIndexQueue = [];
  autoIndexDrainScheduled = false;
  autoIndexBacklogNotified = false;
  resolveAndClearIdleWaiters();
}

/** REQ-066: clear the periodic maintenance interval so shutdown can complete. */
export function stopKbMaintenance(): void {
  stopPrefilterWarmup(true);
  prefilter = null;
  prefilterAddedSinceBuild = 0;
  prefilterOverflowed = false;
  if (maintenanceTimer) {
    clearInterval(maintenanceTimer);
    maintenanceTimer = null;
  }
  resetAutoIndexQueue();
}
type KbLockInfo = { code: string; message: string; remediation: string };
type KbStoreFormatCode = "kb_store_newer_format" | "kb_store_unrecognized_format";
type InternalKbLockError = KbLockInfo & { formatCode?: KbStoreFormatCode };

function publicLock(lock: InternalKbLockError | null): KbLockInfo | null {
  if (!lock) return null;
  return { code: lock.code, message: lock.message, remediation: lock.remediation };
}

let resolvedKey: ResolvedKey | null = null;
let lockError: InternalKbLockError | null = null;

export interface KbStoreStatus {
  state: "ready" | "locked" | "none" | "unknown";
  storage_format: "plaintext" | "encrypted" | "none" | "unknown";
  format_marker: number | null;
  supported_format: number;
  lock: KbLockInfo | null;
}

let kbStoreStatus: KbStoreStatus = {
  state: "none",
  storage_format: "none",
  format_marker: null,
  supported_format: SQLITE_FORMAT_VERSION,
  lock: null,
};
let lastProbeFailureAudited: string | null = null;
/**
 * In-memory, capacity-bounded candidate filter for lexical search (REQ-108).
 * Warm-up builds it in a debounced background pass from stored embeddings;
 * normal KB writes add new chunk signatures incrementally so the filter stays
 * warm, while a debounced background rebuild compacts stale ids. Never
 * persisted, so encrypted stores get the same behavior.
 */
let prefilter: KbPrefilter | null = null;
let prefilterWarmupTimer: ReturnType<typeof setTimeout> | null = null;
let prefilterWarmupSeq = 0;
let prefilterWarmupInFlight = 0;
let prefilterWarmupWaiters: Array<() => void> = [];
let prefilterAddedSinceBuild = 0;
/** REQ-108: the filter hit its capacity; do not churn rebuilds until reset. */
let prefilterOverflowed = false;
const PREFILTER_COMPACT_MIN_STALE = 64;
const PREFILTER_COMPACT_RATIO = 0.2;
const CONFIG_ERROR_CODE = "config_error";
const TRUNC_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function resolvePath(p: string): string {
  return expandConfiguredPath(p, dirname(getConfigPath()));
}

// Resolve a configured key source without throwing: a missing or malformed key
// file must lock the store and report a remediation (REQ-084, REQ-085), never
// crash the server at startup.
function safeResolveKeySource(keyFile?: string): { key: ResolvedKey | null; error: string | null } {
  try {
    const resolved = keyFile ? resolveConfiguredPath("kb.encryption.key_file", keyFile) : undefined;
    return { key: resolveKeySource(resolved), error: null };
  } catch (e) {
    return { key: null, error: e instanceof Error ? e.message : String(e) };
  }
}

// Resolve the KB encryption key with the configured precedence: the explicit
// key file, then INFOBROKER_KB_KEY, then INFOBROKER_KB_PASSPHRASE. Shared by
// startup initialization and the read-only pre-handshake status probe so the
// two cannot disagree about key availability.
function resolveKbKey(config: KbConfig): { key: ResolvedKey | null; error: string | null } {
  const keyResult = config.encryption?.key_file
    ? safeResolveKeySource(config.encryption.key_file)
    : { key: null, error: null };
  let secret = keyResult.key;
  let error = keyResult.error;
  if (!secret && config.encryption?.enabled) {
    try {
      const configuredKeyFile = config.encryption.key_file
        ? resolveConfiguredPath("kb.encryption.key_file", config.encryption.key_file)
        : undefined;
      secret = resolveKeySource(configuredKeyFile);
      error = null;
    } catch (e) {
      secret = null;
      error = e instanceof Error ? e.message : String(e);
    }
  }
  return { key: secret, error };
}

// REQ-083: the caller's save destination selects the stores. "disk" writes a
// report file instead of indexing it; "kb" indexes; "both" does both.
export function ingestDestinations(saveTo: string): { kb: boolean; disk: boolean } {
  return { kb: saveTo !== "disk", disk: saveTo === "disk" || saveTo === "both" };
}

// The active in-process embedding model (REQ-103). It is selected from
// `kb.embedding_model` at init; an unknown reference is reported as
// unavailable (F9) while retrieval falls back to the built-in model so the
// server keeps operating. Model state is loaded from the persisted store
// before each use so queries project into the same basis as stored chunks.
let activeModel: EmbeddingModel = createModel(DEFAULT_MODEL)!;
let modelConfiguredName: string = DEFAULT_MODEL;
let modelAvailable = true;
let modelBasisReady = false;

function lexicalPrefilterEligible(): boolean {
  return activeModel.name === "signed-hash-tfidf" && !activeModel.requiresFit;
}

function resolvePrefilterWarmupWaiters(): void {
  const waiters = prefilterWarmupWaiters;
  prefilterWarmupWaiters = [];
  for (const resolve of waiters) resolve();
}

export function prefilterWarmupIdle(): Promise<void> {
  if (prefilterWarmupTimer === null && prefilterWarmupInFlight === 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    prefilterWarmupWaiters.push(resolve);
  });
}

export function prefilterWarmupStateForTests(): {
  ready: boolean;
  size: number;
  scheduled: boolean;
  building: boolean;
} {
  return {
    ready: prefilter !== null,
    size: prefilter?.size ?? 0,
    scheduled: prefilterWarmupTimer !== null,
    building: prefilterWarmupInFlight > 0,
  };
}

function stopPrefilterWarmup(resolveWaiters: boolean): void {
  prefilterWarmupSeq++;
  if (prefilterWarmupTimer !== null) {
    clearTimeout(prefilterWarmupTimer);
    prefilterWarmupTimer = null;
  }
  if (resolveWaiters) resolvePrefilterWarmupWaiters();
}

async function runPrefilterWarmup(seq: number, epoch: number, store: SqliteStore): Promise<void> {
  if (seq !== prefilterWarmupSeq || epoch !== kbEpoch || sqliteStore !== store || !lexicalPrefilterEligible()) return;
  const generation = store.generation();
  const isStale = (): boolean =>
    seq !== prefilterWarmupSeq ||
    epoch !== kbEpoch ||
    sqliteStore !== store ||
    !lexicalPrefilterEligible() ||
    store.generation() !== generation;
  try {
    const built = await buildPrefilterInPages({
      batchSize: PREFILTER_WARMUP_BATCH_SIZE,
      fetchPage: (cursor, limit) => store.chunkPrefilterPage(cursor, limit),
      isStale,
      yieldControl: () => new Promise<void>((resolve) => setImmediate(resolve)),
    });
    if (built !== null && !isStale()) {
      if (built.isDisabled) {
        prefilter = null;
        prefilterAddedSinceBuild = 0;
        prefilterOverflowed = true;
      } else {
        prefilter = built;
        prefilterAddedSinceBuild = 0;
        prefilterOverflowed = false;
      }
    }
  } catch {
    // A failed warm-up leaves the prefilter unassigned; sqliteSearch keeps
    // using the full-scan fallback, which returns identical results.
  }
}

function schedulePrefilterWarmup(): void {
  if (prefilterOverflowed) return;
  if (!sqliteStore || !lexicalPrefilterEligible()) return;
  if (prefilterWarmupTimer !== null) {
    clearTimeout(prefilterWarmupTimer);
    prefilterWarmupTimer = null;
  }
  prefilterWarmupSeq++;
  const store = sqliteStore;
  const epoch = kbEpoch;
  const seq = prefilterWarmupSeq;
  prefilterWarmupTimer = setTimeout(() => {
    prefilterWarmupTimer = null;
    prefilterWarmupInFlight++;
    void runPrefilterWarmup(seq, epoch, store).finally(() => {
      prefilterWarmupInFlight--;
      if (prefilterWarmupTimer === null && prefilterWarmupInFlight === 0) {
        resolvePrefilterWarmupWaiters();
      }
    });
  }, PREFILTER_WARMUP_DEBOUNCE_MS);
  prefilterWarmupTimer.unref?.();
}

function invalidatePrefilter(): void {
  prefilter = null;
  prefilterAddedSinceBuild = 0;
  stopPrefilterWarmup(false);
  schedulePrefilterWarmup();
}

/**
 * Keep an existing lexical prefilter current across a normal KB write: add the
 * new chunk signatures immediately (stale removed ids are harmless false
 * positives), and schedule a debounced background rebuild to compact stale
 * slots once the addition ratio approaches the configured thresholds. Never
 * drops the live filter while rebuilding.
 */
function updatePrefilterForChunks(chunks: readonly KbChunk[]): void {
  if (chunks.length === 0 || !lexicalPrefilterEligible()) return;
  if (prefilterOverflowed) return;
  if (prefilter === null) {
    schedulePrefilterWarmup();
    return;
  }
  for (const chunk of chunks) {
    prefilter.add({ id: chunk.id, embedding: chunk.embedding });
    if (prefilter.isDisabled) break;
  }
  if (prefilter.isDisabled) {
    prefilterOverflowed = true;
    prefilter = null;
    prefilterAddedSinceBuild = 0;
    stopPrefilterWarmup(false);
    return;
  }
  prefilterAddedSinceBuild += chunks.length;
  const threshold = Math.max(
    PREFILTER_COMPACT_MIN_STALE,
    Math.floor(prefilter.size * PREFILTER_COMPACT_RATIO),
  );
  if (prefilterAddedSinceBuild >= threshold) {
    schedulePrefilterWarmup();
  }
}

function ensurePrefilterWarmupScheduled(): void {
  if (prefilterOverflowed) return;
  if (prefilter === null && prefilterWarmupTimer === null && prefilterWarmupInFlight === 0) {
    schedulePrefilterWarmup();
  }
}

function cloneMeta(meta: KbMeta): KbMeta {
  return {
    ...meta,
    idf: { ...meta.idf },
    ...(meta.embed_state ? { embed_state: structuredClone(meta.embed_state) } : {}),
  };
}

function configureModel(name: string | undefined): void {
  modelBasisReady = false;
  const requested = name && name.length > 0 ? name : DEFAULT_MODEL;
  modelConfiguredName = requested;
  const model = createModel(requested);
  if (!model) {
    modelAvailable = false;
    activeModel = createModel(DEFAULT_MODEL)!;
    sqliteStore?.appendEvent(
      `Embedding model "${requested}" is unavailable at ${new Date().toISOString()}; retrieval degraded to "${DEFAULT_MODEL}". ` +
        `Remediation: set kb.embedding_model to a supported reference (${KNOWN_MODELS.join(", ")}) in config.local.json, or install the requested model, then reload.`
    );
    return;
  }
  activeModel = model;
  modelAvailable = true;
}

// Mirror the persisted model state into the active model before embedding.
function syncModelState(): void {
  if (sqliteStore) {
    const meta = sqliteStore.meta();
    if (activeModel.name === "signed-hash-tfidf") {
      activeModel.load({ idf: meta.idf, docCount: meta.docCount });
    } else if (meta.embed_state) {
      activeModel.load(meta.embed_state);
    }
    modelBasisReady = activeModel.requiresFit && Boolean(meta.embed_state);
    return;
  }
  modelBasisReady = false;
}

/** Discard a fitted-model basis so the next ingest refits from its own chunks. */
function resetFittedBasis(): void {
  activeModel = createModel(modelConfiguredName) ?? createModel(DEFAULT_MODEL)!;
  modelBasisReady = false;
  invalidatePrefilter();
}

// Re-fit a fitted model (LSA) over all stored text and re-embed every chunk so
// stored and query vectors share one basis. Stateless models no-op. Returns the
// number of chunks re-embedded.
function refitFittedModel(): number {
  if (!sqliteStore) return 0;
  if (!activeModel.requiresFit) return 0;
  const chunks = [...sqliteStore.iterateChunks()];
  if (chunks.length === 0) {
    const nextMeta = cloneMeta(sqliteStore.meta());
    nextMeta.embed_state = undefined;
    sqliteStore.setMeta(nextMeta);
    activeModel = createModel(modelConfiguredName) ?? createModel(DEFAULT_MODEL)!;
    modelBasisReady = false;
    invalidatePrefilter();
    return 0;
  }
  const candidate = createModel(activeModel.name) ?? createModel(DEFAULT_MODEL)!;
  candidate.fit(chunks.map((c) => c.text));
  const nextChunks = chunks.map((c) => ({ ...c, embedding: candidate.embed(c.text) }));
  const nextMeta = cloneMeta(sqliteStore.meta());
  nextMeta.embed_state = candidate.serialize();
  nextMeta.model = candidate.name;
  sqliteStore.replaceAllChunks(nextChunks, nextMeta);
  activeModel = candidate;
  modelBasisReady = true;
  invalidatePrefilter();
  return chunks.length;
}

/**
 * REQ-082: stored chunks must remain comparable to queries after the embedding
 * model changes. The recorded model name, the stored vector width, and a
 * fitted-model basis all detect a mismatch; the store is then re-embedded and
 * the reconciliation is reported as a status event. A failure is reported, not
 * thrown, so startup always completes.
 */
function reconcileModel(): number {
  if (!sqliteStore) return 0;
  const meta = sqliteStore.meta();
  let storedDims = 0;
  let hasChunks = false;
  for (const chunk of sqliteStore.iterateChunks()) {
    hasChunks = true;
    storedDims = chunk.embedding.length;
    break;
  }
  const needs =
    (meta.model !== undefined && meta.model !== activeModel.name) ||
    (storedDims > 0 && storedDims !== activeModel.dims) ||
    (activeModel.requiresFit && !activeModel.isFitted);
  if (!needs) return 0;
  if (!hasChunks) {
    // Empty store: record the active model so the next open needs no repair.
    const nextMeta = cloneMeta(meta);
    nextMeta.model = activeModel.name;
    sqliteStore.setMeta(nextMeta);
    return 0;
  }
  const from = meta.model ?? "legacy";
  try {
    const count = activeModel.requiresFit
      ? refitFittedModel()
      : (() => {
          const n = sqliteStore!.reembedChunks((chunk) => activeModel.embed(chunk.text));
          const next = cloneMeta(sqliteStore!.meta());
          next.model = activeModel.name;
          sqliteStore!.setMeta(next);
          invalidatePrefilter();
          return n;
        })();
    sqliteStore.appendEvent(
      `Embedding model reconciled from "${from}" to "${activeModel.name}" (${count} chunks) at ${new Date().toISOString()}`
    );
    return count;
  } catch (e) {
    sqliteStore.appendEvent(
      `Embedding model reconciliation failed at ${new Date().toISOString()}: ${e instanceof Error ? e.message : String(e)}`
    );
    return 0;
  }
}

// REQ-076b: one pass yields both the keyword share and the number of distinct
// query tokens the chunk contains. The admission floor needs the second value,
// and deriving it here avoids re-tokenizing every scanned chunk.
function keywordEvidence(regexes: RegExp[], text: string): { score: number; matched: number } {
  const lower = text.toLowerCase();
  let hits = 0;
  let matched = 0;
  for (const re of regexes) {
    const matches = lower.match(re);
    if (matches) {
      hits += matches.length;
      matched++;
    }
  }
  return { score: hits / (text.length || 1), matched };
}

function atomicWriteFile(fpath: string, bytes: Buffer): void {
  const dir = dirname(fpath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.${basename(fpath)}.tmp-${randomUUID()}`);
  try {
    const fd = openSync(tmp, "w", 0o600);
    try {
      writeSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    chmodSync(tmp, 0o600);
    renameSync(tmp, fpath);
    // Best-effort directory fsync for rename durability (POSIX); harmless where
    // unsupported (Windows, some FUSE filesystems).
    try {
      const dfd = openSync(dir, "r");
      try {
        fsyncSync(dfd);
      } finally {
        closeSync(dfd);
      }
    } catch {
      // ignore
    }
  } catch (e) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // ignore
    }
    throw e;
  }
}

export function chunkText(text: string, title: string): string[] {
  if (!kbConfig) return [text];
  // A non-finite or nonsensical size must not drop the document: fall through
  // to one titled chunk covering the whole text.
  const configuredSize = kbConfig.chunk_size;
  const chunkSize =
    Number.isFinite(configuredSize) && configuredSize >= 1 ? configuredSize : Math.max(text.length, 1);
  // Cap the effective overlap at half a chunk so an invalid (or direct-initKb)
  // configuration still advances by roughly half a chunk instead of one char.
  const configuredOverlap = kbConfig.chunk_overlap;
  const overlap =
    Number.isFinite(configuredOverlap) && configuredOverlap > 0
      ? Math.min(configuredOverlap, Math.floor((chunkSize - 1) / 2))
      : 0;
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = start + chunkSize;
    if (end >= text.length) {
      const c = text.slice(start).trim();
      if (c) chunks.push(title ? `${title}: ${c}` : c);
      break;
    }
    const slice = text.slice(start, end);
    const lastPeriod = slice.lastIndexOf(".");
    const lastNewline = slice.lastIndexOf("\n");
    const splitPoint = Math.max(lastPeriod, lastNewline);
    if (splitPoint > chunkSize * 0.5) {
      end = start + splitPoint + 1;
    }
    const c = text.slice(start, end).trim();
    if (c) chunks.push(title ? `${title}: ${c}` : c);
    // Final safety net: never let the window stall or move backwards.
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
}

/**
 * REQ-066/REQ-074: resolve a tier name to a tier the configuration defines.
 * An undefined name falls back to the configured default (validated to exist
 * whenever tiers are configured), so it still decays and expires. When no tier
 * is configured at all the name passes through and the callers' guards hold.
 */
function resolveTier(name?: string): string {
  const tiers = kbConfig?.freshness?.tiers;
  if (!tiers) return name ?? "stable";
  if (name && tiers[name]) return name;
  const fallback = kbConfig?.freshness?.default_tier;
  if (fallback && tiers[fallback]) return fallback;
  return name ?? "stable";
}

function classifyFreshness(query?: string, timeRange?: string, provider?: string, sourceType?: string): string {
  if (!kbConfig?.freshness?.auto_classify) {
    return resolveTier();
  }

  if (timeRange === "day") return resolveTier("ephemeral");
  if (timeRange === "week") return resolveTier("recent");

  if (provider === "wikipedia") return resolveTier("evergreen");
  if (sourceType === "corroborate") return resolveTier("stable");
  if (sourceType === "fetch_page") return resolveTier("stable");

  if (query) {
    const lower = query.toLowerCase();
    if (/\b(latest|current|today|breaking|live|now|just\s+in)\b/.test(lower)) return resolveTier("ephemeral");
    if (/\b(recent|update|this\s+week|this\s+month)\b/.test(lower)) return resolveTier("recent");
    if (/\b(202\d|this\s+year)\b/.test(lower)) return resolveTier("recent");
  }

  return resolveTier();
}

function computeFreshnessScore(tier: string, ingestedAt: number, now: number): number {
  const tiers = kbConfig?.freshness?.tiers;
  if (!tiers) return 1;
  const def = tiers[resolveTier(tier)];
  if (!def) return 1;
  if (!def.decay_hours || def.decay_hours === 0) return 1;
  const ageHours = (now - ingestedAt) / (1000 * 60 * 60);
  const factor = Math.max(0, 1 - ageHours / def.decay_hours);
  return factor;
}

export interface KbInitOverrides {
  storePragmas?: StorePragmas;
}

export function initKb(config: KbConfig, overrides: KbInitOverrides = {}): void {
  stopPrefilterWarmup(true);
  prefilter = null;
  prefilterAddedSinceBuild = 0;
  prefilterOverflowed = false;
  resetAutoIndexQueue();
  const raw = resolveConfiguredPath("kb.storage_path", config.storage_path);
  const previousPath = storagePath;

  sqliteStore?.close();
  sqliteStore = null;
  kbConfig = config;
  storagePath = raw;
  resolvedKey = null;
  lockError = null;
  if (maintenanceTimer) {
    clearInterval(maintenanceTimer);
    maintenanceTimer = null;
  }

  // REQ-085 / REQ-108: an unusable path or unreadable store must be reported
  // as a lock error, never crash the server. Everything that touches the
  // filesystem or the store lives inside this boundary.
  try {
    if (!existsSync(raw)) mkdirSync(raw, { recursive: true, mode: 0o700 });

    const keyResult = resolveKbKey(config);
    let secret = keyResult.key;
    if (config.encryption?.enabled && !secret) {
      lockError = {
        code: "config_error",
        message: "Knowledge base encryption is enabled but no key is available",
        remediation: "Set INFOBROKER_KB_KEY / INFOBROKER_KB_PASSPHRASE or kb.encryption.key_file, then reload.",
      };
    } else {
      const migration = migrateLegacyJson({
        storagePath: raw,
        encryptionEnabled: config.encryption?.enabled ?? false,
        ...(config.encryption?.key_file ? { keyFile: config.encryption.key_file } : {}),
      });
      if (migration.status === "locked" || migration.status === "error") {
        lockError = {
          code: "config_error",
          message: migration.message ?? "Knowledge base migration failed",
          remediation: migration.remediation ?? "Fix the reported error and restart.",
        };
      } else if (!secret && sqliteStoreFormat(raw) === "encrypted") {
        lockError = {
          code: "config_error",
          message: "Knowledge base is encrypted but no key is available",
          remediation:
            "Provide the key and reload. If the key is lost, restore it from your backup; without the key the store is unrecoverable by design.",
        };
      } else {
        try {
          sqliteStore = new SqliteStore(raw, {
            secret,
            encryptionEnabled: config.encryption?.enabled ?? false,
            allowRecovery: true,
            ...(overrides.storePragmas ? { pragmas: overrides.storePragmas } : {}),
          });
          sqliteStore.init();
          if (migration.event) sqliteStore.appendEvent(migration.event);
          if (previousPath !== null && previousPath !== raw) {
            const event =
              `Storage path changed at ${new Date().toISOString()}: ${previousPath} → ${raw}. ` +
              `Data at the previous path is not migrated; set kb.storage_path in config.local.json to restore it.`;
            console.warn(`[infobroker] ${event}`);
            sqliteStore.appendEvent(event);
          }
          if (!config.encryption?.enabled && sqliteStore.format() === "encrypted") {
            if (!secret) {
              lockError = {
                code: "config_error",
                message: "Knowledge base is encrypted but no key is available to disable encryption",
                remediation: "Provide the key, then reload. The store is untouched.",
              };
            } else {
              sqliteStore.disableEncryption(secret);
            }
          }
          resolvedKey = secret;
        } catch (e) {
          if (e instanceof KbStoreFormatError) {
            // REQ-085: an unrecognized or newer store is refused and left
            // untouched; the message names which rule applied.
            lockError = {
              code: "config_error",
              message: e.message,
              remediation:
                e.code === "kb_store_newer_format"
                  ? "Upgrade the server to a version that supports this store format; the store has not been modified."
                  : "Inspect the knowledge-base directory; the file is not a knowledge-base store written by this server, and it has not been modified.",
              formatCode: e.code,
            };
          } else if (e instanceof KbStoreCorruptError) {
            // REQ-108: recovery was attempted and did not complete, or it is
            // disabled for this caller; the store has been restored.
            lockError = {
              code: "config_error",
              message: e.message,
              remediation: "Restore the knowledge base from backup, or remove the reported corrupt file and reload to start empty.",
            };
          } else if (e instanceof KbBackupError) {
            lockError = {
              code: "config_error",
              message: e.message,
              remediation:
                e.phase === "pre_schema"
                  ? "Close other processes using the knowledge base, free disk space, and retry startup; no knowledge-base content or index rows were modified"
                  : "Retry startup to finish the index rebuild",
            };
          } else if (e instanceof KbIndexLockError) {
            lockError = {
              code: "config_error",
              message: e.message,
              remediation: "Another process is rebuilding the knowledge base index; retry startup",
            };
          } else {
            lockError = {
              code: "config_error",
              message: `Knowledge base could not be opened: ${e instanceof Error ? e.message : String(e)}`,
              remediation: "Inspect the knowledge-base directory and its permissions, or provide the correct key.",
            };
          }
          sqliteStore?.close();
          sqliteStore = null;
        }
      }
    }

    configureModel(config.embedding_model);
    runTruncSweep();
    if (sqliteStore) {
      const repaired = sqliteStore.takeMetaCorruption();
      if (repaired) {
        rebuildIdf();
        sqliteStore.appendEvent(
          `Knowledge base metadata '${repaired.key}' was corrupt at ${new Date().toISOString()}; index rebuilt` +
            (repaired.backup ? ` (backup: ${repaired.backup})` : "")
        );
      }
      syncModelState();
      reconcileModel();
    }
    runMaintenance();
    // REQ-066: a non-positive interval disables periodic maintenance rather than
    // scheduling a tight zero-delay loop.
    if (config.maintenance_interval_minutes > 0) {
      maintenanceTimer = setInterval(runMaintenance, config.maintenance_interval_minutes * 60 * 1000);
      // A maintenance timer must not keep the process alive after the client
      // closes stdin (REQ-066).
      maintenanceTimer.unref?.();
    }
    schedulePrefilterWarmup();
  } catch (e) {
    sqliteStore?.close();
    sqliteStore = null;
    stopPrefilterWarmup(true);
    prefilter = null;
    prefilterAddedSinceBuild = 0;
    prefilterOverflowed = false;
    if (maintenanceTimer) {
      clearInterval(maintenanceTimer);
      maintenanceTimer = null;
    }
    lockError = {
      code: "config_error",
      message: `Knowledge base could not be initialized: ${e instanceof Error ? e.message : String(e)}`,
      remediation: `Check that the knowledge base storage path (${raw}) exists and is writable, then reload.`,
    };
  }
  refreshKbStoreStatus(config);
}

export function flushKbWrites(): void {
  sqliteStore?.compactIdfDeltaIfNeeded();
  sqliteStore?.flush();
}

export function isKbConfigured(): boolean {
  return kbConfig !== null;
}

/** The lock state when the store could not be loaded (REQ-085), else null. */
export function getKbLockError(): { code: string; message: string; remediation: string } | null {
  return publicLock(lockError);
}

export function getKbStoreStatus(): KbStoreStatus {
  return {
    ...kbStoreStatus,
    lock: kbStoreStatus.lock ? { ...kbStoreStatus.lock } : null,
  };
}

function probeStoreStatus(path: string): KbStoreStatus {
  const base = {
    format_marker: null as number | null,
    supported_format: SQLITE_FORMAT_VERSION,
  };
  const probe = probeStoreFile(path);
  switch (probe.state) {
    case "new":
      return { ...base, state: "ready", storage_format: "none", lock: null };
    case "ok":
      return {
        ...base,
        state: "ready",
        storage_format: sqliteStoreFormat(path),
        format_marker: probe.marker ?? SQLITE_FORMAT_VERSION,
        lock: null,
      };
    case "newer":
      return {
        ...base,
        state: "locked",
        storage_format: "unknown",
        format_marker: probe.marker ?? null,
        lock: {
          code: "kb_store_newer_format",
          message: `knowledge base store was written by a newer version (format ${probe.marker}); this build supports up to ${SQLITE_FORMAT_VERSION}`,
          remediation: "Upgrade the server to a version that supports this store format; the store has not been modified.",
        },
      };
    case "unrecognized":
      return {
        ...base,
        state: "locked",
        storage_format: "unknown",
        lock: {
          code: "kb_store_unrecognized_format",
          message: `knowledge base store format is unrecognized: ${probe.detail ?? "unknown file layout"}`,
          remediation:
            "Inspect the knowledge-base directory; the file is not a knowledge-base store written by this server, and it has not been modified.",
        },
      };
    case "corrupt":
      return {
        ...base,
        state: "locked",
        storage_format: "unknown",
        format_marker: probe.marker ?? null,
        lock: {
          code: "config_error",
          message: probe.detail ?? "knowledge base store is corrupt",
          remediation: "Restore the knowledge base from backup, or remove the reported corrupt file and reload to start empty.",
        },
      };
    case "locked":
      return {
        ...base,
        state: "locked",
        storage_format: "unknown",
        format_marker: probe.marker ?? null,
        lock: {
          code: "config_error",
          message: probe.detail ?? "knowledge base store is unavailable",
          remediation: "Close other processes using the knowledge base, free disk space, and retry startup.",
        },
      };
  }
}

function deriveKbStoreStatus(
  config: KbConfig,
  probeStatus: KbStoreStatus,
  keyResolution: { key: ResolvedKey | null; error: string | null },
  initLockError: InternalKbLockError | null,
  openedFormat?: "encrypted" | "plaintext" | "none",
): KbStoreStatus {
  const probeLock = probeStatus.lock;
  const probeFormatCode: KbStoreFormatCode | null =
    probeStatus.state === "locked" &&
    (probeLock?.code === "kb_store_newer_format" || probeLock?.code === "kb_store_unrecognized_format")
      ? (probeLock.code as KbStoreFormatCode)
      : null;
  if (probeFormatCode && probeLock) {
    const useInit = initLockError?.formatCode === probeFormatCode;
    return {
      ...probeStatus,
      state: "locked",
      lock:
        useInit && initLockError
          ? { code: probeLock.code, message: initLockError.message, remediation: initLockError.remediation }
          : { code: probeLock.code, message: probeLock.message, remediation: probeLock.remediation },
    };
  }
  if (probeStatus.state === "locked") {
    return {
      ...probeStatus,
      state: "locked",
      lock: probeLock
        ? { code: probeLock.code, message: probeLock.message, remediation: probeLock.remediation }
        : {
            code: CONFIG_ERROR_CODE,
            message: "Knowledge base store is unavailable",
            remediation: "Inspect the knowledge-base directory and its permissions, then reload.",
          },
    };
  }
  if (config.encryption?.enabled && !keyResolution.key) {
    return {
      ...probeStatus,
      state: "locked",
      lock: {
        code: CONFIG_ERROR_CODE,
        message: "Knowledge base encryption is enabled but no key is available",
        remediation: "Set INFOBROKER_KB_KEY / INFOBROKER_KB_PASSPHRASE or kb.encryption.key_file, then reload.",
      },
    };
  }
  if (probeStatus.storage_format === "encrypted" && !keyResolution.key) {
    return {
      ...probeStatus,
      state: "locked",
      lock: {
        code: CONFIG_ERROR_CODE,
        message: "Knowledge base is encrypted but no key is available",
        remediation:
          "Provide the key and reload. If the key is lost, restore it from your backup; without the key the store is unrecoverable by design.",
      },
    };
  }
  if (initLockError) {
    return {
      ...probeStatus,
      state: "locked",
      lock: publicLock(initLockError),
    };
  }
  if (openedFormat !== undefined) {
    return {
      ...probeStatus,
      state: "ready",
      storage_format: openedFormat,
      format_marker: probeStatus.format_marker ?? SQLITE_FORMAT_VERSION,
      lock: null,
    };
  }
  return {
    ...probeStatus,
    lock: probeStatus.lock ? { ...probeStatus.lock } : null,
  };
}

export function refreshKbStoreStatus(kb: KbConfig | undefined): void {
  if (!kb) {
    kbStoreStatus = {
      state: "none",
      storage_format: "none",
      format_marker: null,
      supported_format: SQLITE_FORMAT_VERSION,
      lock: null,
    };
    lastProbeFailureAudited = null;
    return;
  }
  try {
    const raw = resolveConfiguredPath("kb.storage_path", kb.storage_path);
    const probeStatus = probeStoreStatus(join(raw, LIVE_SQLITE_STORE));
    const keyResolution = resolveKbKey(kb);
    const openedFormat: "encrypted" | "plaintext" | "none" | undefined = sqliteStore && raw === storagePath ? sqliteStore.format() : undefined;
    kbStoreStatus = deriveKbStoreStatus(kb, probeStatus, keyResolution, lockError, openedFormat);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (lastProbeFailureAudited !== message) {
      lastProbeFailureAudited = message;
      audit("kb_store_probe_failed", message);
    }
    kbStoreStatus = {
      state: "locked",
      storage_format: "unknown",
      format_marker: null,
      supported_format: SQLITE_FORMAT_VERSION,
      lock: {
        code: CONFIG_ERROR_CODE,
        message: `Knowledge base store probe failed: ${message}`,
        remediation: "Check the knowledge base storage path and its permissions, then reload.",
      },
    };
  }
}

export function getKbEncryptionState(): "enabled" | "disabled" | "locked" {
  if (lockError || kbStoreStatus.state === "locked") return "locked";
  if (sqliteStore) return sqliteStore.format() === "encrypted" ? "enabled" : "disabled";
  return "disabled";
}

/**
 * Sweep stale truncated-response spill files from $TMPDIR/infobroker. Content
 * that exceeds the output length limit is written there in plaintext; these
 * files are transient and never cleaned elsewhere, so age them out here without
 * ever touching quota.json or any other persistent state.
 */
export function runTruncSweep(ttlMs: number = TRUNC_TTL_MS): number {
  const dir = join(tmpdir(), "infobroker");
  let removed = 0;
  try {
    if (!existsSync(dir)) return 0;
    const now = Date.now();
    for (const name of readdirSync(dir)) {
      if (!name.startsWith("trunc-") || !name.endsWith(".txt")) continue;
      const fpath = join(dir, name);
      try {
        if (now - statSync(fpath).mtimeMs > ttlMs) {
          unlinkSync(fpath);
          removed++;
        }
      } catch {
        // best effort
      }
    }
  } catch {
    // best effort
  }
  return removed;
}

// REQ-065: resolve the active collection from the most-specific specifier —
// a tool-provided parameter, then INFOBROKER_KB_COLLECTION, then the
// configured default, then the literal "default".
export function resolveCollection(explicit?: string): string {
  if (explicit && explicit.length > 0) return explicit;
  const env = process.env["INFOBROKER_KB_COLLECTION"];
  if (env && env.length > 0) return env;
  if (kbConfig?.default_collection) return kbConfig.default_collection;
  return "default";
}

export interface ResolvedCollectionScope {
  /** Collection filter for the storage search layer; undefined means every collection. */
  filter: string | undefined;
  /** Value reported in `meta.collection`. */
  reported: string;
}

/**
 * REQ-065: resolve the collection scope once at the tool boundary. Any
 * wildcard specifier — explicit `"*"` or an env/config default equal to `"*"`
 * — becomes an absent filter reported as `"*"`. An explicit name scopes to
 * that collection, a report-filtered search without a collection uses
 * `reports`, and otherwise the configured default precedence applies.
 */
export function resolveCollectionScope(
  explicit?: string,
  options: { sourceType?: string } = {},
): ResolvedCollectionScope {
  const requested = explicit && explicit.length > 0 ? explicit : undefined;
  if (requested !== undefined) {
    return requested === "*"
      ? { filter: undefined, reported: "*" }
      : { filter: requested, reported: requested };
  }
  if (options.sourceType === "report") {
    return { filter: "reports", reported: "reports" };
  }
  const resolved = resolveCollection(undefined);
  return resolved === "*"
    ? { filter: undefined, reported: "*" }
    : { filter: resolved, reported: resolved };
}

/**
 * REQ-060b: how much of a stored chunk the recall path inspects for binary
 * content. The PDF magic sits at the head and binary density is uniform, so a
 * bounded prefix catches legacy rows without scanning every chunk in full.
 */
const RECALL_SNIFF_CHARS = 512;

/** REQ-060a: caller-scoped options for a `manage_kb search` query. */
export interface KbSearchOptions {
  admissionFloor?: number;
}

interface SearchCollector {
  ranker: BoundedRank<KbSearchResult>;
  collect: (chunk: KbChunk) => void;
  candidateIds: string[] | null;
}

/**
 * Shared scoring collector for sync and yielding search. The caller supplies
 * the chunks in (ingested_at, rowid) order; both paths feed the same ranker,
 * admission floor, freshness score, and prefilter candidates so results match
 * exactly.
 */
function createSearchCollector(
  query: string,
  maxResults: number,
  collection?: string,
  sourceType?: string,
  admissionFloor = 0,
  profile?: { keywordMs: number }
): SearchCollector {
  syncModelState();
  const queryTokens = tokenize(query);
  const queryVec = activeModel.embed(query);
  const queryNorm = vectorNorm(queryVec);
  const kwRegexes = queryTokens.map((t) => new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"));
  const actualMax = Math.min(maxResults, kbConfig?.max_results ?? maxResults);
  // F-R6-E-4: retain only the best `actualMax` matches as the scan runs, so a
  // broad query over an oversize store cannot accumulate one result per match.
  // `BoundedRank` takes an ascending comparator (the `Array.sort` convention),
  // so the freshness-adjusted score sorts greatest-first.
  const ranker = new BoundedRank<KbSearchResult>(
    actualMax,
    (a, b) => a.score * a.freshness_score - b.score * b.freshness_score,
  );
  const now = Date.now();
  const collect = (chunk: KbChunk): void => {
    if (collection && chunk.collection !== collection) return;
    if (sourceType && chunk.source_type !== sourceType) return;
    // REQ-060b: a chunk already stored before the ingest guard existed is still
    // non-text content and must not be returned to a caller. The recall path
    // scans a bounded head, because binary density is uniform and a large page
    // would otherwise turn every recall into a full-text character scan; the
    // full check runs at ingest.
    if (isLikelyBinary(chunk.text.slice(0, RECALL_SNIFF_CHARS))) return;
    const vecSimilarity = cosineSimilarityWithNorm(queryVec, queryNorm, chunk.embedding);
    // REQ-076b: evidence counts distinct query tokens present in the stored
    // chunk. The snippet below is truncated at 200 characters, so it cannot
    // stand in for the chunk when the admission floor asks what was matched.
    const keywordStarted = profile ? performance.now() : 0;
    const evidence = keywordEvidence(kwRegexes, chunk.text);
    if (profile) profile.keywordMs += performance.now() - keywordStarted;
    const combinedScore = vecSimilarity * 0.7 + evidence.score * 0.3;
    if (combinedScore <= 0 || combinedScore < admissionFloor) return;
    ranker.offer({
      score: combinedScore,
      matched_tokens: evidence.matched,
      freshness_score: computeFreshnessScore(chunk.freshness_tier, chunk.ingested_at, now),
      freshness_tier: chunk.freshness_tier,
      source_url: chunk.source_url,
      title: chunk.title,
      snippet: chunk.text.slice(0, 200),
      collection: chunk.collection,
      provider: chunk.provider,
      source_type: chunk.source_type,
      ingested_at: chunk.ingested_at,
      ...(chunk.source_updated_at ? { source_updated_at: chunk.source_updated_at } : {}),
    });
  };

  // The bucket-overlap filter is sound only for the sparse lexical model.
  // LSA vectors are dense, so pruning would drop semantic-only matches.
  const lexical = lexicalPrefilterEligible();
  if (lexical && !prefilter) ensurePrefilterWarmupScheduled();
  let candidateIds: string[] | null = null;
  if (lexical && prefilter) {
    const candidates = prefilter.candidates(queryVec);
    if (candidates) candidateIds = [...candidates];
  }
  return { ranker, collect, candidateIds };
}

function sqliteSearch(
  query: string,
  maxResults: number,
  collection?: string,
  sourceType?: string,
  admissionFloor = 0,
  profile?: { keywordMs: number }
): KbSearchResult[] {
  if (!sqliteStore) return [];
  const { ranker, collect, candidateIds } = createSearchCollector(
    query,
    maxResults,
    collection,
    sourceType,
    admissionFloor,
    profile,
  );
  const chunks = candidateIds
    ? sqliteStore.iterateChunksByIdsInScope(candidateIds, collection, sourceType)
    : sqliteStore.iterateChunksByScope(collection, sourceType);
  for (const chunk of chunks) collect(chunk);
  return ranker.values();
}

/**
 * REQ-060a: paged, yielding equivalent of `kbSearch`. Reads 256 rows per page
 * and yields between pages so a large scan does not block the event loop while
 * producing exactly the same ordered BoundedRank output as the sync path.
 */
export async function kbSearchAsync(
  query: string,
  maxResults: number = 10,
  collection?: string,
  sourceType?: string,
  options: KbSearchOptions = {}
): Promise<KbSearchResult[]> {
  if (!kbConfig) throw new Error(CONFIG_ERROR_CODE);
  if (!sqliteStore) return [];
  const { ranker, collect, candidateIds } = createSearchCollector(
    query,
    maxResults,
    collection,
    sourceType,
    options.admissionFloor ?? 0,
  );
  const SEARCH_PAGE_SIZE = 256;
  let after: SearchChunkCursor | null = null;
  for (;;) {
    const page = sqliteStore.searchChunksPage(
      candidateIds,
      collection,
      sourceType,
      after,
      SEARCH_PAGE_SIZE,
    );
    for (const row of page.rows) collect(row.chunk);
    if (!page.next) break;
    after = page.next;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return ranker.values();
}

/** REQ-072: the similarity at which two documents are treated as one document. */
const MEANING_SIMILARITY_THRESHOLD = 0.92;
/** A cheap token-overlap gate: only candidates above it pay for the similarity comparison. */
const MEANING_LEXICAL_GATE = 0.5;

function jaccard(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const term of left) if (right.has(term)) shared++;
  return shared / (left.size + right.size - shared);
}

function sameIdentity(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false;
  for (const term of left) if (!right.has(term)) return false;
  return true;
}

/**
 * REQ-072: resolve the identity a document should be stored under by meaning.
 * A document whose first-chunk text substantially matches one already stored in
 * the same collection and content class takes that document's identity, so the
 * ingest updates it in place. Candidates come from the source-document index
 * instead of scanning every chunk; the lexical gate keeps the similarity
 * comparison to the few candidates that could match.
 *
 * A similarity match alone is not enough: shared boilerplate makes distinct
 * documents score highly, so a match is accepted only when the two bodies carry
 * the same identifying names, dates, and numbers. When neither body carries an
 * identity token the guard abstains and similarity decides, and the collapse
 * records that basis.
 */
function resolveMeaningIdentity(
  title: string,
  text: string,
  collection: string,
  sourceType: string,
  incomingId: string
): { id: string; similarity: number; basis: "identity" | "similarity-only" } | undefined {
  if (!sqliteStore) return undefined;
  const incoming = `${title}: ${text.slice(0, 500)}`;
  const incomingTerms = new Set(tokenize(incoming));
  if (incomingTerms.size === 0) return undefined;
  // Identity is read from the same window the similarity comparison uses, on
  // both sides, so the two sets describe the same span of text.
  const incomingIdentity = identityTokens(text.slice(0, 500));
  // REQ-072: the URL-derived origin identity is the primary signal. Two paths
  // on one publisher are different documents; the same path with a tracking or
  // feed variant is the same document.
  const incomingOrigin = originIdentity(incomingId);
  const summaries = sqliteStore.querySourceDocuments({
    collection,
    sourceType,
    originIdentity: incomingOrigin,
    excludeSourceUrl: incomingId,
  });
  let best: { id: string; similarity: number; basis: "identity" | "similarity-only" } | undefined;
  for (const summary of summaries) {
    const id = summary.source_url;
    const candidateOrigin = summary.origin_identity;
    if (incomingOrigin !== null && candidateOrigin !== null) {
      if (incomingOrigin !== candidateOrigin) continue;
      best = { id, similarity: 1, basis: "identity" };
      continue;
    }
    const candidate = summary.chunk_text_prefix;
    if (jaccard(incomingTerms, new Set(tokenize(candidate))) < MEANING_LEXICAL_GATE) continue;
    const similarity = pairwiseSimilarity([incoming, candidate], "lsa")[0]?.[1] ?? 0;
    if (similarity < MEANING_SIMILARITY_THRESHOLD) continue;
    if (best && similarity <= best.similarity) continue;
    const candidateIdentity = identityTokens(summary.body_prefix);
    const guarded = incomingIdentity.size === 0 && candidateIdentity.size === 0;
    if (!guarded && !sameIdentity(incomingIdentity, candidateIdentity)) continue;
    best = { id, similarity, basis: guarded ? "similarity-only" : "identity" };
  }
  return best;
}

function ownIdfCount(idf: Record<string, number>, term: string): number {
  return Object.prototype.hasOwnProperty.call(idf, term) ? idf[term]! : 0;
}

export function applyChunkTermsToIdf(idf: Record<string, number>, chunkText: string, delta: 1 | -1): void {
  for (const term of new Set(tokenize(chunkText))) {
    const next = Math.max(0, ownIdfCount(idf, term) + delta);
    if (next === 0) delete idf[term];
    else idf[term] = next;
  }
}

function applyMetaDelta(meta: KbMeta, delta: KbMetaDelta): void {
  meta.docCount = delta.docCount;
  for (const [term, value] of Object.entries(delta.idf)) {
    if (value === null) delete meta.idf[term];
    else meta.idf[term] = value;
  }
  if (delta.model !== undefined) meta.model = delta.model;
  if (delta.embed_state !== undefined) meta.embed_state = delta.embed_state;
}

export const AUTO_INDEX_BATCH_MAX_RESULTS = 4;
export const AUTO_INDEX_BATCH_BUDGET_MS = 100;

interface AutoIndexEntry {
  title: string;
  text: string;
  sourceUrl: string;
  provider: string;
  collection?: string;
  sourceType: string;
  freshnessTier: string;
  sourceUpdatedAt?: string;
}

interface StagedIngest {
  chunks: KbChunk[];
  delta: KbMetaDelta;
  candidateModel?: EmbeddingModel;
}

/**
 * Compute the chunks, embedding, and metadata delta for one auto-index entry
 * without mutating the supplied working meta. Inside a batched write
 * transaction the caller applies the returned delta only after the inner
 * per-result savepoint commits.
 */
function stageIngest(
  entry: AutoIndexEntry,
  workingMeta: KbMeta,
  options: { skipUnchanged?: boolean } = {},
): StagedIngest {
  if (!sqliteStore) return { chunks: [], delta: { docCount: workingMeta.docCount, idf: {} } };
  const chunks = chunkText(entry.text, entry.title);
  if (chunks.length === 0) {
    sqliteStore.appendEvent(
      `Ingest skipped at ${new Date().toISOString()}: empty or unsplittable text (${entry.text.slice(0, 80)})`
    );
    return { chunks: [], delta: { docCount: workingMeta.docCount, idf: {} } };
  }
  const resolvedCollection = resolveCollection(entry.collection);
  const resolvedSourceType = entry.sourceType || "web_search";
  const resolvedTier = entry.freshnessTier ?? resolveTier();
  let sourceUrl = entry.sourceUrl;
  if (sourceUrl) {
    const match = resolveMeaningIdentity(
      entry.title,
      entry.text,
      resolvedCollection,
      resolvedSourceType,
      sourceUrl
    );
    if (match) {
      sqliteStore.appendEvent(
        `Dedup at ${new Date().toISOString()}: merged "${sourceUrl}" into "${match.id}" ` +
          `(similarity ${match.similarity.toFixed(3)}, basis ${match.basis})`
      );
      sourceUrl = match.id;
    }
  }
  const existing = sourceUrl ? sqliteStore.chunksForSource(sourceUrl) : [];
  const resolvedSourceUpdatedAt =
    entry.sourceUpdatedAt ?? existing.find((c) => c.source_updated_at)?.source_updated_at;
  if (
    options.skipUnchanged &&
    existing.length === chunks.length &&
    existing.every(
      (chunk, index) =>
        chunk.text === chunks[index] &&
        chunk.chunk_index === index &&
        chunk.title === entry.title &&
        chunk.provider === entry.provider &&
        chunk.collection === resolvedCollection &&
        chunk.source_type === resolvedSourceType &&
        chunk.freshness_tier === resolvedTier &&
        (chunk.source_updated_at ?? undefined) === (resolvedSourceUpdatedAt ?? undefined),
    )
  ) {
    return { chunks: [], delta: { docCount: workingMeta.docCount, idf: {} } };
  }

  const touchedTerms = new Map<string, number>();
  const bump = (text: string, change: 1 | -1): void => {
    for (const term of new Set(tokenize(text))) {
      touchedTerms.set(term, (touchedTerms.get(term) ?? 0) + change);
    }
  };
  for (const chunk of existing) bump(chunk.text, -1);
  for (const chunkTextValue of chunks) bump(chunkTextValue, 1);
  const delta: KbMetaDelta = {
    docCount: Math.max(0, workingMeta.docCount + chunks.length - existing.length),
    idf: {},
  };
  for (const [term, change] of touchedTerms) {
    if (change === 0) continue;
    const next = Math.max(0, ownIdfCount(workingMeta.idf, term) + change);
    delta.idf[term] = next === 0 ? null : next;
  }

  let candidateModel = activeModel;
  if (activeModel.requiresFit) {
    if (!modelBasisReady) {
      if (sqliteStore.chunkCount() > existing.length) {
        throw new Error("fitted basis missing for non-empty store");
      }
      candidateModel = createModel(activeModel.name)!;
      candidateModel.fit(chunks);
    }
    delta.model = candidateModel.name;
    delta.embed_state = candidateModel.serialize();
  } else {
    if (activeModel.name === "signed-hash-tfidf") {
      activeModel.load({ idf: workingMeta.idf, docCount: workingMeta.docCount });
    } else if (workingMeta.embed_state) {
      activeModel.load(workingMeta.embed_state);
    }
    delta.model = activeModel.name;
  }

  const now = Date.now();
  const newChunks: KbChunk[] = chunks.map((chunkTextValue, index) => ({
    id: randomUUID(),
    text: chunkTextValue,
    embedding: candidateModel.embed(chunkTextValue),
    source_url: sourceUrl,
    chunk_index: index,
    title: entry.title,
    provider: entry.provider,
    collection: resolvedCollection,
    source_type: resolvedSourceType,
    freshness_tier: resolvedTier,
    ingested_at: now,
    ...(resolvedSourceUpdatedAt ? { source_updated_at: resolvedSourceUpdatedAt } : {}),
  }));
  return { chunks: newChunks, delta, candidateModel };
}

function sqliteIngest(
  text: string,
  title: string,
  sourceUrl: string,
  provider: string,
  collection?: string,
  sourceType?: string,
  freshnessTier?: string,
  sourceUpdatedAt?: string
): number {
  if (!sqliteStore) return 0;
  // REQ-085: fail a stale handle before any write, so the common conflict is
  // reported instead of silently overwriting another instance's metadata.
  sqliteStore.assertFreshWrite();
  const resolvedTier = freshnessTier ?? resolveTier();
  const staged = stageIngest(
    {
      title,
      text,
      sourceUrl,
      provider,
      ...(collection !== undefined ? { collection } : {}),
      sourceType: sourceType ?? "",
      freshnessTier: resolvedTier,
      ...(sourceUpdatedAt ? { sourceUpdatedAt } : {}),
    },
    sqliteStore.meta()
  );
  if (staged.chunks.length === 0) return 0;
  const resolvedUrl = staged.chunks[0]?.source_url ?? sourceUrl;
  if (sourceUrl) {
    sqliteStore.replaceChunks(resolvedUrl, staged.chunks, undefined, staged.delta);
  } else {
    sqliteStore.insertChunks(staged.chunks, undefined, staged.delta);
  }
  updatePrefilterForChunks(staged.chunks);
  if (staged.candidateModel && staged.candidateModel !== activeModel) {
    activeModel = staged.candidateModel;
  }
  if (activeModel.requiresFit) modelBasisReady = true;
  return staged.chunks.length;
}

function sqliteStats(): KbStats {
  const collections: Record<string, number> = {};
  const tiers: Record<string, number> = {};
  let count = 0;
  let lastIngestion = 0;
  if (sqliteStore) {
    for (const summary of sqliteStore.iterateSourceDocuments()) {
      count += summary.chunk_count;
      collections[summary.collection] = (collections[summary.collection] || 0) + summary.chunk_count;
      const tier = summary.freshness_tier === "" ? "undefined" : summary.freshness_tier;
      tiers[tier] = (tiers[tier] || 0) + summary.chunk_count;
      if (summary.last_ingested_at > lastIngestion) lastIngestion = summary.last_ingested_at;
    }
    for (const row of sqliteStore.iterateEmptySourceChunks()) {
      const chunk = row.chunk;
      count++;
      collections[chunk.collection] = (collections[chunk.collection] || 0) + 1;
      tiers[chunk.freshness_tier] = (tiers[chunk.freshness_tier] || 0) + 1;
      if (chunk.ingested_at > lastIngestion) lastIngestion = chunk.ingested_at;
    }
  }
  let sizeBytes = 0;
  for (const name of [sqliteStore?.path ?? "", `${sqliteStore?.path ?? ""}-wal`, `${sqliteStore?.path ?? ""}-shm`]) {
    if (name && existsSync(name)) {
      try {
        sizeBytes += statSync(name).size;
      } catch {
        // sidecar disappeared between stat and open
      }
    }
  }
  return {
    chunk_count: count,
    collections,
    freshness_tiers: Object.keys(tiers).length > 0 ? tiers : undefined,
    storage_size_bytes: sizeBytes,
    last_ingestion: lastIngestion ? new Date(lastIngestion).toISOString() : null,
    model_available: modelAvailable,
    model_name: modelAvailable ? activeModel.name : modelConfiguredName,
    events: sqliteStore?.events() ?? [],
    encryption: getKbEncryptionState(),
  };
}

function sqliteList(collection?: string, sourceType?: string): KbListEntry[] {
  if (!sqliteStore) return [];
  type ListCandidate =
    | {
        kind: "summary";
        ingestedAt: number;
        rowid: number;
        summary: SourceDocumentSummary;
      }
    | { kind: "empty"; ingestedAt: number; rowid: number; row: KbChunkRow };
  const summaryIterator = sqliteStore
    .iterateSourceDocuments({ collection, sourceType })
    [Symbol.iterator]();
  const emptyIterator = sqliteStore
    .iterateEmptySourceChunks({ collection, sourceType })
    [Symbol.iterator]();
  const takeSummary = (): ListCandidate | null => {
    const next = summaryIterator.next();
    if (next.done) return null;
    const summary = next.value;
    return {
      kind: "summary",
      ingestedAt: summary.first_ingested_at,
      rowid: summary.first_chunk_order,
      summary,
    };
  };
  const takeEmpty = (): ListCandidate | null => {
    const next = emptyIterator.next();
    if (next.done) return null;
    const row = next.value;
    return {
      kind: "empty",
      ingestedAt: row.chunk.ingested_at,
      rowid: row.rowid,
      row,
    };
  };
  let nextSummary = takeSummary();
  let nextEmpty = takeEmpty();
  const bySource = new Map<string, KbListEntry>();
  while (nextSummary !== null || nextEmpty !== null) {
    let candidate: ListCandidate;
    if (
      nextEmpty === null ||
      (nextSummary !== null &&
        (nextSummary.ingestedAt < nextEmpty.ingestedAt ||
          (nextSummary.ingestedAt === nextEmpty.ingestedAt &&
            nextSummary.rowid <= nextEmpty.rowid)))
    ) {
      candidate = nextSummary!;
      nextSummary = takeSummary();
    } else {
      candidate = nextEmpty;
      nextEmpty = takeEmpty();
    }
    if (candidate.kind === "summary") {
      const summary = candidate.summary;
      const existing = bySource.get(summary.source_url);
      if (existing) {
        existing.chunk_count += summary.chunk_count;
        if (summary.last_ingested_at > existing.ingested_at) {
          existing.ingested_at = summary.last_ingested_at;
        }
      } else {
        bySource.set(summary.source_url, {
          source_url: summary.source_url,
          title: summary.title,
          collection: summary.collection,
          source_type: summary.source_type,
          freshness_tier:
            summary.freshness_tier === ""
              ? (undefined as unknown as string)
              : summary.freshness_tier,
          chunk_count: summary.chunk_count,
          ingested_at: summary.last_ingested_at,
          ...(summary.source_updated_at ? { source_updated_at: summary.source_updated_at } : {}),
        });
      }
    } else {
      const chunk = candidate.row.chunk;
      const key = `chunk:${chunk.id}`;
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
  }
  return [...bySource.values()].sort((a, b) => b.ingested_at - a.ingested_at);
}

function sqliteGet(sourceUrl: string): ReturnType<typeof kbGet> {
  if (!sqliteStore) return null;
  const matches = sqliteStore.chunksForSource(sourceUrl);
  if (matches.length === 0) return null;
  matches.sort((a, b) => (a.chunk_index ?? 0) - (b.chunk_index ?? 0));
  const first = matches[0];
  return {
    title: first.title,
    source_url: first.source_url,
    collection: first.collection,
    source_type: first.source_type,
    freshness_tier: first.freshness_tier,
    ingested_at: matches.reduce((m, c) => Math.max(m, c.ingested_at), 0),
    text: matches.map((c) => c.text).join("\n"),
    ...(first.source_updated_at ? { source_updated_at: first.source_updated_at } : {}),
  };
}

function metaDeltaAfterRemoval(meta: KbMeta, removed: readonly KbChunk[]): KbMetaDelta {
  const touched = new Map<string, number>();
  for (const chunk of removed) {
    for (const term of new Set(tokenize(chunk.text))) {
      touched.set(term, (touched.get(term) ?? 0) - 1);
    }
  }
  const idf: Record<string, number | null> = {};
  for (const [term, change] of touched) {
    if (change === 0) continue;
    const next = Math.max(0, ownIdfCount(meta.idf, term) + change);
    idf[term] = next === 0 ? null : next;
  }
  return {
    docCount: Math.max(0, meta.docCount - removed.length),
    idf,
  };
}

function sqliteDelete(collection?: string, sourceUrl?: string): number {
  if (!sqliteStore) return 0;
  if (!collection && !sourceUrl) throw new Error("invalid_input");
  const removedMap = new Map<string, KbChunk>();
  if (collection) {
    for (const chunk of sqliteStore.chunksForCollection(collection)) removedMap.set(chunk.id, chunk);
  }
  if (sourceUrl) {
    for (const chunk of sqliteStore.chunksForSource(sourceUrl)) removedMap.set(chunk.id, chunk);
  }
  const removed = [...removedMap.values()];
  if (removed.length === 0) return 0;
  const remainingCount = Math.max(0, sqliteStore.chunkCount() - removed.length);
  sqliteStore.deleteChunksByIds(
    removed.map((chunk) => chunk.id),
    undefined,
    {
      metaDeltaBuilder: (matched) =>
        metaDeltaAfterRemoval(sqliteStore!.meta(), matched),
    }
  );
  if (remainingCount === 0) {
    prefilterOverflowed = false;
    if (activeModel.requiresFit) {
      const nextMeta = cloneMeta(sqliteStore.meta());
      nextMeta.embed_state = undefined;
      sqliteStore.setMeta(nextMeta);
    }
    resetFittedBasis();
  }
  invalidatePrefilter();
  return removed.length;
}

export function kbSearch(
  query: string,
  maxResults: number = 10,
  collection?: string,
  sourceType?: string,
  options: KbSearchOptions = {}
): KbSearchResult[] {
  if (!kbConfig) throw new Error(CONFIG_ERROR_CODE);
  if (!sqliteStore) return [];
  return sqliteSearch(query, maxResults, collection, sourceType, options.admissionFloor ?? 0);
}

/**
 * Internal benchmark seam: one search plus the time accumulated around
 * keywordEvidence calls, so the keyword scorer's share can be measured.
 */
export function kbSearchProfile(
  query: string,
  maxResults: number = 10
): { results: KbSearchResult[]; totalMs: number; keywordMs: number } {
  if (!kbConfig) throw new Error(CONFIG_ERROR_CODE);
  if (!sqliteStore) return { results: [], totalMs: 0, keywordMs: 0 };
  const profile = { keywordMs: 0 };
  const started = performance.now();
  const results = sqliteSearch(query, maxResults, undefined, undefined, 0, profile);
  return {
    results,
    totalMs: performance.now() - started,
    keywordMs: profile.keywordMs,
  };
}

/**
 * REQ-076b: the client-facing projection of a KB search result. `matched_tokens`
 * is internal evidence for the admission decision and is stripped here rather
 * than at each call site, so a new consumer cannot leak it by spreading a row.
 */
export function publicSearchResults(
  rows: KbSearchResult[]
): Array<Omit<KbSearchResult, "matched_tokens">> {
  return rows.map(({ matched_tokens: _matched, ...rest }) => rest);
}

export function kbIngest(
  text: string,
  title: string,
  sourceUrl: string,
  provider: string,
  collection?: string,
  sourceType?: string,
  freshnessTier?: string,
  sourceUpdatedAt?: string
): number {
  if (!kbConfig) throw new Error(CONFIG_ERROR_CODE);
  if (!sqliteStore) return 0;
  // REQ-060b: non-text content never enters the store, so it can never be
  // returned by search later.
  if (isLikelyBinary(text)) {
    sqliteStore.appendEvent(`Ingest skipped at ${new Date().toISOString()}: non-text content (${title || sourceUrl || "untitled"})`);
    return 0;
  }
  return sqliteIngest(text, title, sourceUrl, provider, collection, sourceType, freshnessTier, sourceUpdatedAt);
}

export function kbStats(): KbStats {
  if (!kbConfig) {
    return {
      chunk_count: 0,
      collections: {},
      storage_size_bytes: 0,
      last_ingestion: null,
      model_available: false,
      model_name: "none",
      events: ["knowledge base not configured"],
    };
  }

  if (!sqliteStore) {
    return {
      chunk_count: 0,
      collections: {},
      storage_size_bytes: 0,
      last_ingestion: null,
      model_available: modelAvailable,
      model_name: modelAvailable ? activeModel.name : modelConfiguredName,
      events: ["knowledge base store unavailable"],
    };
  }
  return sqliteStats();
}

export function kbList(collection?: string, sourceType?: string): KbListEntry[] {
  if (!kbConfig) throw new Error(CONFIG_ERROR_CODE);
  if (!sqliteStore) return [];
  return sqliteList(collection, sourceType);
}

export function kbGet(sourceUrl: string): { title: string; source_url: string; collection: string; source_type: string; freshness_tier: string; ingested_at: number; text: string; source_updated_at?: string } | null {
  if (!kbConfig) throw new Error(CONFIG_ERROR_CODE);
  if (!sqliteStore) return null;
  return sqliteGet(sourceUrl);
}

function slugify(title: string, fallback = "report"): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || fallback;
}

export function resolveReportIdentity(title: string, providedUrl?: string): string {
  if (providedUrl) return providedUrl;
  return `report://${slugify(title)}`;
}

/**
 * REQ-060b: a text-only ingest with no caller-supplied identity still needs a
 * stable identity, so `list` groups its chunks as one document and `get`
 * addresses it. `text://` is never fetched; it is a stored identity only,
 * matching the `report://` convention. The `note` fallback keeps a
 * punctuation-only title out of the report namespace.
 */
export function resolveTextIdentity(title: string, providedUrl?: string): string {
  if (providedUrl) return providedUrl;
  return `text://${slugify(title, "note")}`;
}

/** True when the active backend persists the claim ledger (REQ-109). */
export function kbSupportsClaims(): boolean {
  return sqliteStore !== null;
}

/**
 * REQ-109: persist the claims from one verification run. Best-effort by
 * contract: the caller (verify_claims) must never fail because of this, so
 * every error is swallowed here and reported only as a false return.
 */
export function kbRecordClaims(
  claims: ReadonlyArray<{
    claim: string;
    verdict: ClaimRecord["verdict"];
    confidence: number;
    sources: ReadonlyArray<{ url: string; title: string; retrieved_at: string }>;
  }>
): boolean {
  try {
    if (!sqliteStore) return false;
    sqliteStore.upsertClaims(claims);
    return true;
  } catch {
    return false;
  }
}

/**
 * REQ-060h: read persisted claims newest-first from the SQLite ledger.
 */
export function kbClaims(query: ClaimLedgerQuery = {}): ClaimLedgerResult | null {
  if (!kbConfig) throw new Error(CONFIG_ERROR_CODE);
  if (!sqliteStore) return null;
  return sqliteStore.claims(query);
}

/** REQ-134: find one persisted claim by normalized claim text. */
export function kbFindClaimByText(text: string): ClaimRecord | null {
  if (!sqliteStore) return null;
  return sqliteStore.claimForText(text);
}

/** True when the active backend can persist report receipts (REQ-110). */
export function kbSupportsReportReceipts(): boolean {
  return sqliteStore !== null;
}

/** Read the cached document text for one identity, or null when absent. */
function cachedDocument(url: string): { text: string; title: string } | null {
  const doc = url === "" ? null : kbGet(url);
  // REQ-122: a snippet snapshot is an excerpt, not a document. Treating it as
  // a cached document would let a receipt report document-grade verification.
  if (doc === null || doc.source_type === SNIPPET_SOURCE_TYPE) return null;
  return { text: doc.text, title: doc.title };
}

/**
 * REQ-110: compute and store the receipt for a report. The caller has already
 * validated the structure; the identity and the content hash come from the
 * stored document, never from the caller.
 */
export function kbPutReportReceipt(
  reportId: string,
  receipt: ReportReceiptInput,
): { ok: true; record: ReportReceiptRecord } | { ok: false; error: ReceiptInputError } {
  const normalized = normalizeReceiptInput(receipt);
  if (!normalized.ok) return normalized;
  if (!sqliteStore) {
    return {
      ok: false,
      error: {
        code: "receipt_requires_kb",
        message: "report receipts require the SQLite knowledge-base store",
        remediation: `Enable the SQLite knowledge base and store with save_to: "kb" or "both"`,
      },
    };
  }
  const doc = kbGet(reportId);
  if (doc === null) {
    return {
      ok: false,
      error: {
        code: "invalid_input",
        message: "report is not stored in the knowledge base",
        remediation: `Ingest the report with source_type: "report" and save_to: "kb" before storing its receipt`,
      },
    };
  }
  // REQ-083: revision numbers are monotonic and a revision names a distinct
  // predecessor. The server validates; it never invents a revision, because a
  // same-identity re-ingest replaces the row and has no distinguishable
  // predecessor to name.
  const requested = normalized.value.report?.revision;
  const supersedes = normalized.value.report?.supersedes;
  const prior = sqliteStore.getReportReceipt?.(reportId) ?? null;
  const priorRevision = prior?.manifest.report?.revision;
  if (requested !== undefined && priorRevision !== undefined && requested <= priorRevision) {
    return {
      ok: false,
      error: {
        code: "invalid_input",
        message: `report revision ${requested} is not greater than the stored revision ${priorRevision}`,
        remediation: `Set receipt.report.revision to an integer greater than the stored revision ${priorRevision}`,
      },
    };
  }
  if (supersedes !== undefined && supersedes === reportId) {
    return {
      ok: false,
      error: {
        code: "invalid_input",
        message: "receipt.report.supersedes must name a different report than the one it revises",
        remediation: "Set receipt.report.supersedes to a different report identity than the report being stored",
      },
    };
  }
  if (supersedes !== undefined) {
    const predecessor = sqliteStore.getReportReceipt?.(supersedes) ?? null;
    const predecessorRevision = predecessor?.manifest.report?.revision ?? 1;
    if (predecessor !== null && requested !== undefined && predecessorRevision >= requested) {
      return {
        ok: false,
        error: {
          code: "invalid_input",
          message: `report revision ${requested} must be greater than the revision ${predecessorRevision} of "${supersedes}"`,
          remediation: `Set receipt.report.revision to an integer greater than the predecessor revision ${predecessorRevision}`,
        },
      };
    }
  }
  // The report hash covers the canonical stored document (kbGet text), which
  // differs from the pre-chunk input because chunking prefixes the title.
  // Memoize source reads per operation: duplicate URLs across claims and the
  // report-level Source Register must not re-read the same stored document.
  const receiptDocs = new Map<string, { text: string; title: string } | null>();
  const memoCachedDocument = (url: string): { text: string; title: string } | null => {
    if (!receiptDocs.has(url)) receiptDocs.set(url, cachedDocument(url));
    return receiptDocs.get(url) ?? null;
  };
  const manifest = buildReceiptManifest({
    reportId,
    contentSha256: sha256Hex(doc.text),
    claims: normalized.value.claims,
    ...(normalized.value.sources ? { sources: normalized.value.sources } : {}),
    ...(normalized.value.report ? { report: normalized.value.report } : {}),
    cachedDocument: memoCachedDocument,
    ingestAt: new Date().toISOString(),
  });
  const record = sqliteStore.putReportReceipt(reportId, manifest);
  return { ok: true, record };
}

/** Read a stored receipt without verifying it (tests and diagnostics). */
export function kbGetReportReceipt(reportId: string): ReportReceiptRecord | null {
  if (!sqliteStore?.getReportReceipt) return null;
  return sqliteStore.getReportReceipt(reportId);
}

/** REQ-110: the report's linked sources, empty when no receipt is stored. */
export function kbGetReportSources(reportId: string): ReportReceiptSource[] {
  return kbGetReportReceipt(reportId)?.manifest.sources ?? [];
}

/**
 * REQ-060i: revalidate a stored receipt offline. No network access is made;
 * the report and every cited source are compared against the cache only.
 */
export function kbVerifyReport(
  reportId: string,
): { ok: true; result: ReportVerificationResult } | { ok: false; error: { code: string; message: string } } {
  if (!kbConfig) throw new Error(CONFIG_ERROR_CODE);
  if (!sqliteStore) {
    return { ok: false, error: { code: "config_error", message: "knowledge base store is unavailable" } };
  }
  const record = sqliteStore.getReportReceipt(reportId);
  if (record === null) {
    return {
      ok: false,
      error: { code: "receipt_not_found", message: `No report receipt is stored for "${reportId}"` },
    };
  }
  const doc = kbGet(reportId);
  const profileDocs = new Map<string, string | null>();
  const memoCachedText = (url: string): string | null => {
    if (!profileDocs.has(url)) profileDocs.set(url, cachedDocument(url)?.text ?? null);
    return profileDocs.get(url) ?? null;
  };
  const result = verifyReceipt({
    manifest: record.manifest,
    reportText: doc === null ? null : doc.text,
    cachedDocument: memoCachedText,
  });
  const createdAtMs = Date.parse(record.created_at);
  const ageDays = Number.isFinite(createdAtMs) ? Math.floor((Date.now() - createdAtMs) / 86_400_000) : undefined;
  const tier = doc?.freshness_tier;
  const decayHours = tier ? kbConfig.freshness?.tiers?.[tier]?.decay_hours : undefined;
  const ageHours = Number.isFinite(createdAtMs) ? (Date.now() - createdAtMs) / 3_600_000 : undefined;
  const stale = decayHours !== undefined && decayHours > 0 && ageHours !== undefined ? ageHours > decayHours : undefined;
  return {
    ok: true,
    result: {
      ...result,
      ...(record.manifest.grade ? { grade: record.manifest.grade } : {}),
      verification: verificationSummary(record.manifest.claims, kbFindClaimByText),
      created_at: record.created_at,
      ...(ageDays !== undefined ? { age_days: ageDays } : {}),
      ...(tier ? { freshness_tier: tier } : {}),
      ...(stale !== undefined ? { stale } : {}),
    },
  };
}

export function kbDelete(collection?: string, sourceUrl?: string): number {
  if (!kbConfig) throw new Error(CONFIG_ERROR_CODE);
  if (!sqliteStore) return 0;
  return sqliteDelete(collection, sourceUrl);
}

function rebuildIdf(): void {
  if (sqliteStore) {
    const nextMeta = cloneMeta(sqliteStore.meta());
    nextMeta.idf = {};
    nextMeta.docCount = 0;
    for (const chunk of sqliteStore.iterateChunks()) {
      applyChunkTermsToIdf(nextMeta.idf, chunk.text, 1);
      nextMeta.docCount++;
    }
    sqliteStore.setMeta(nextMeta);
  }
}

function scheduleDrain(): void {
  const nextSeq = ++autoIndexDrainSeq;
  setImmediate(() => {
    void drainNextAutoIndexJob(nextSeq).catch(() => {});
  });
}

export function autoIndexIdle(): Promise<void> {
  if (!autoIndexDrainScheduled && autoIndexQueue.length === 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    autoIndexIdleWaiters.push(resolve);
  });
}

async function drainNextAutoIndexJob(seq: number): Promise<void> {
  if (seq !== autoIndexDrainSeq || !autoIndexDrainScheduled || autoIndexQueue.length === 0) return;
  if (autoIndexQueue.length > 100 && !autoIndexBacklogNotified) {
    autoIndexBacklogNotified = true;
    try {
      sqliteStore?.appendEvent(
        `Auto-index backlog at ${new Date().toISOString()}: ${autoIndexQueue.length} pending jobs`
      );
    } catch {
      // ignore event-write failure
    }
  }
  const job = autoIndexQueue.shift()!;
  try {
    if (job.epoch !== kbEpoch || seq !== autoIndexDrainSeq) return;
    let totalChunks = 0;
    let flagged = 0;
    let binarySkipped = 0;
    const tier = classifyFreshness(job.query, job.timeRange, job.provider, job.sourceType || job.provider);
    const sourceType = job.sourceType || job.provider;
    const accepted: AutoIndexEntry[] = [];
    // Phase 1: policy/binary checks in result order, yielding after each.
    for (const r of job.results) {
      if (job.epoch !== kbEpoch || seq !== autoIndexDrainSeq) return;
      try {
        if (r.snippet || r.title) {
          const text = r.snippet || r.title;
          // REQ-064: a rendered page or snippet carrying raw bytes is not content.
          if (isLikelyBinary(text)) {
            binarySkipped++;
          } else {
            if (job.epoch !== kbEpoch || seq !== autoIndexDrainSeq) return;
            const sourceUrl = r.url || "";
            // REQ-097: content the policy flags is never stored, in every mode.
            const policy = await checkContent(`${r.title}\n${text}`, sourceUrl);
            if (job.epoch !== kbEpoch || seq !== autoIndexDrainSeq) return;
            if (policy.flagged) {
              flagged++;
            } else {
              accepted.push({
                title: r.title,
                text,
                sourceUrl,
                provider: job.provider,
                ...(job.collection !== undefined ? { collection: job.collection } : {}),
                sourceType,
                freshnessTier: tier,
                ...(r.source_updated_at ? { sourceUpdatedAt: r.source_updated_at } : {}),
              });
            }
          }
        }
      } catch {
        try {
          sqliteStore?.appendEvent(`Auto-index error at ${new Date().toISOString()}`);
        } catch {
          // ignore event-write failure
        }
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (job.epoch !== kbEpoch || seq !== autoIndexDrainSeq) return;
    }
    if (job.epoch !== kbEpoch || seq !== autoIndexDrainSeq) return;

    // Phase 2: write accepted entries in bounded groups (at most four results
    // or 100 ms of write callbacks, always at least one result per group).
    let acceptedIndex = 0;
    while (acceptedIndex < accepted.length) {
      if (job.epoch !== kbEpoch || seq !== autoIndexDrainSeq) return;
      let groupChanged = false;
      let groupCount = 0;
      const changedChunks: KbChunk[] = [];
      sqliteStore!.withWriteTransaction(() => {
        const workingMeta = cloneMeta(sqliteStore!.meta());
        let elapsed = 0;
        while (
          acceptedIndex < accepted.length &&
          groupCount < AUTO_INDEX_BATCH_MAX_RESULTS &&
          (groupCount === 0 || elapsed < AUTO_INDEX_BATCH_BUDGET_MS)
        ) {
          const entry = accepted[acceptedIndex]!;
          const writeStarted = performance.now();
          try {
            const staged = stageIngest(entry, workingMeta, { skipUnchanged: true });
            if (staged.chunks.length > 0) {
              if (entry.sourceUrl) {
                const resolvedUrl =
                  staged.chunks[0]?.source_url || entry.sourceUrl;
                sqliteStore!.replaceChunks(
                  resolvedUrl,
                  staged.chunks,
                  undefined,
                  staged.delta
                );
              } else {
                sqliteStore!.insertChunks(
                  staged.chunks,
                  undefined,
                  staged.delta
                );
              }
              applyMetaDelta(workingMeta, staged.delta);
              if (
                staged.candidateModel &&
                staged.candidateModel !== activeModel
              ) {
                activeModel = staged.candidateModel;
              }
              if (activeModel.requiresFit) modelBasisReady = true;
              totalChunks += staged.chunks.length;
              changedChunks.push(...staged.chunks);
              groupChanged = true;
            }
          } catch {
            try {
              sqliteStore?.appendEvent(
                `Auto-index error at ${new Date().toISOString()}`
              );
            } catch {
              // ignore event-write failure
            }
          }
          elapsed += performance.now() - writeStarted;
          acceptedIndex++;
          groupCount++;
        }
      });
      if (groupChanged) updatePrefilterForChunks(changedChunks);
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (job.epoch !== kbEpoch || seq !== autoIndexDrainSeq) return;
    }
    if (job.epoch !== kbEpoch || seq !== autoIndexDrainSeq) return;
    if (flagged > 0) {
      try {
        sqliteStore?.appendEvent(`Auto-index skipped ${flagged} flagged item(s) at ${new Date().toISOString()}`);
      } catch {
        // ignore event-write failure
      }
    }
    if (binarySkipped > 0) {
      try {
        sqliteStore?.appendEvent(`Auto-index skipped ${binarySkipped} non-text item(s) at ${new Date().toISOString()}`);
      } catch {
        // ignore event-write failure
      }
    }
  } catch {
    try {
      sqliteStore?.appendEvent(`Auto-index error at ${new Date().toISOString()}`);
    } catch {
      // ignore event-write failure
    }
  } finally {
    if (seq === autoIndexDrainSeq && job.epoch === kbEpoch) {
      if (autoIndexQueue.length > 0) {
        scheduleDrain();
      } else {
        autoIndexDrainScheduled = false;
        autoIndexBacklogNotified = false;
        resolveAndClearIdleWaiters();
      }
    }
  }
}

export function autoIndex(
  results: Array<{ title: string; url: string; snippet: string; source_updated_at?: string }>,
  provider: string,
  collection?: string,
  sourceType?: string,
  query?: string,
  timeRange?: string
): void {
  if (!kbConfig || !kbConfig.auto_index) return;
  if (!sqliteStore) return;
  // Coalesce a pending job with identical scope metadata when both carry
  // results: replace a same-URL entry in place and append new URLs, so a burst
  // of repeated searches does not queue duplicate writes. Empty-result jobs
  // keep their own backlog accounting.
  const existing =
    results.length > 0
      ? autoIndexQueue.find(
          (job) =>
            job.epoch === kbEpoch &&
            job.results.length > 0 &&
            job.provider === provider &&
            job.collection === collection &&
            job.sourceType === sourceType &&
            job.query === query &&
            job.timeRange === timeRange,
        )
      : undefined;
  if (existing) {
    for (const result of results) {
      const index = existing.results.findIndex(
        (prev) => (prev.url || "") === (result.url || ""),
      );
      if (index >= 0) existing.results[index] = result;
      else existing.results.push(result);
    }
    return;
  }
  autoIndexQueue.push({
    provider,
    ...(collection !== undefined ? { collection } : {}),
    ...(sourceType !== undefined ? { sourceType } : {}),
    ...(query !== undefined ? { query } : {}),
    ...(timeRange !== undefined ? { timeRange } : {}),
    epoch: kbEpoch,
    results: [...results],
  });
  if (!autoIndexDrainScheduled) {
    autoIndexDrainScheduled = true;
    const seq = ++autoIndexDrainSeq;
    setImmediate(() => {
      void drainNextAutoIndexJob(seq).catch(() => {});
    });
  }
}

/**
 * REQ-099: the directory within which tool-surface key-material file
 * operations are confined. Defaults to a `keys` sibling of the storage path
 * when not configured; always resolves `~` to the home directory.
 */
function resolveKeysDir(): string {
  const configured = kbConfig?.keys_dir;
  if (configured) return resolveConfiguredPath("kb.keys_dir", configured);
  if (storagePath) return join(resolvePath(storagePath), "..", "keys");
  return join(homedir(), ".local", "share", "infobroker", "keys");
}

/**
 * REQ-099: resolve a caller-supplied key path and refuse it when it escapes
 * the keys directory. Returns the resolved absolute path on success.
 */
export function resolveKeyFile(path: string): string {
  const dir = resolveKeysDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const resolved = resolvePath(path);
  const rel = relative(dir, resolved);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`Key file path "${path}" is outside the keys directory (${dir})`);
  }
  return resolved;
}

export function runMaintenance(): void {
  // REQ-100: spill files are swept on every maintenance tick, before the
  // freshness-tier guard, so a tier-less configuration still reaps them.
  runTruncSweep();
  if (!sqliteStore) return;
  const tiers = kbConfig?.freshness?.tiers;
  if (!tiers) return;
  const now = Date.now();
  const expiryHoursByTier: Record<string, number> = {};
  for (const [tier, def] of Object.entries(tiers)) {
    const hours = def?.expiry_hours;
    if (typeof hours === "number" && Number.isFinite(hours) && hours > 0) {
      expiryHoursByTier[tier] = hours;
    }
  }
  const defaultTier = resolveTier(kbConfig?.freshness?.default_tier);
  const defaultExpiryHours = expiryHoursByTier[defaultTier] ?? null;
  const totalBefore = sqliteStore.chunkCount();
  let removedTotal = 0;
  let batch: string[] = [];
  const flushBatch = (): void => {
    if (batch.length === 0) return;
    const ids = batch;
    batch = [];
    const removed = sqliteStore!.deleteChunksByIds(ids, undefined, {
      // REQ-083: reports are never matched by iterateExpiredIds; every other
      // expired id is decoded once inside the delete transaction.
      metaDeltaBuilder: (matched) =>
        metaDeltaAfterRemoval(sqliteStore!.meta(), matched),
    });
    removedTotal += removed.length;
  };
  for (const id of sqliteStore.iterateExpiredIds(
    now,
    expiryHoursByTier,
    defaultExpiryHours,
    "report"
  )) {
    batch.push(id);
    if (batch.length >= 400) flushBatch();
  }
  flushBatch();
  if (removedTotal > 0) {
    const remainingCount = Math.max(0, totalBefore - removedTotal);
    if (remainingCount === 0) {
      prefilterOverflowed = false;
      prefilter = null;
      prefilterAddedSinceBuild = 0;
      stopPrefilterWarmup(false);
      if (activeModel.requiresFit) {
        const nextMeta = cloneMeta(sqliteStore.meta());
        nextMeta.embed_state = undefined;
        sqliteStore.setMeta(nextMeta);
      }
      resetFittedBasis();
    } else {
      // A removal may bring the store back under the filter cap; allow one
      // rebuild retry and let an over-cap result re-latch in warm-up.
      const wasOverflowed = prefilterOverflowed;
      prefilterOverflowed = false;
      if (prefilter) {
        const staleThreshold = Math.max(
          PREFILTER_COMPACT_MIN_STALE,
          Math.floor(prefilter.size * PREFILTER_COMPACT_RATIO),
        );
        if (removedTotal >= staleThreshold || wasOverflowed) {
          schedulePrefilterWarmup();
        }
      } else {
        schedulePrefilterWarmup();
      }
    }
    sqliteStore.appendEvent(
      `Maintenance at ${new Date().toISOString()}: removed ${removedTotal} expired chunks`
    );
  }
}

/**
 * Encrypt report bytes for disk save when encryption is enabled. Returns the
 * sealed envelope bytes, or the plaintext bytes when encryption is disabled
 * (or no key is resolved).
 */
export function sealReportBytes(clear: Buffer): Buffer {
  if (kbConfig?.encryption?.enabled) {
    const configuredKeyFile = kbConfig.encryption.key_file
      ? resolveConfiguredPath("kb.encryption.key_file", kbConfig.encryption.key_file)
      : undefined;
    const key = resolvedKey ?? resolveKeySource(configuredKeyFile);
    // REQ-084: with encryption enabled there is no plaintext fallback. A
    // missing key is an error, never a silent plaintext report on disk.
    if (!key) {
      throw new Error("Knowledge base encryption is enabled but no key is available");
    }
    const sealed = sealEnvelope(key, clear);
    const rechecked = openEnvelope(key, sealed);
    if (!rechecked.equals(clear)) {
      throw new Error("report encryption self-verify failed");
    }
    return sealed;
  }
  return clear;
}

/**
 * Re-seal an on-disk encrypted store from one key to another without loss of
 * stored content (REQ-084 "change the secret"). Verifies the result before the
 * atomic commit. Returns a human-readable result, or null when the store is not
 * encrypted. Supports null `from` (use the currently-resolved/in-hand key) for
 * in-tool re-key where the source secret is already loaded.
 */
export function rekeyStoreTo(from: ResolvedKey | null, to: ResolvedKey): string | null {
  if (!sqliteStore) return null;
  const src = from ?? resolvedKey;
  if (!src) return null;
  const result = sqliteStore.rekey(src, to);
  if (result) {
    resolvedKey = to;
    audit("key_rekeyed", sqliteStore.path);
  }
  return result;
}

/**
 * Re-key the store from one secret to another (REQ-084 "change the secret
 * without loss of stored content"). Reads the rekey source/target from the
 * environment; wraps rekeyStoreTo, which re-seals the store atomically and
 * records the operation in the store events. Returns a human-readable result,
 * or null when no rekey is requested or the store is not encrypted.
 */
export function rekeyStore(): string | null {
  const fromEnv = rawKeyFromString(process.env["INFOBROKER_KB_REKEY_FROM"])
    ?? passphraseKey(process.env["INFOBROKER_KB_REKEY_FROM_PASSPHRASE"]);
  const toFromKeyFile = process.env["INFOBROKER_KB_REKEY_TO_KEY_FILE"]
    ? { kind: "raw", dek: readKeyFile(process.env["INFOBROKER_KB_REKEY_TO_KEY_FILE"]) } as ResolvedKey
    : null;
  const to = rawKeyFromString(process.env["INFOBROKER_KB_REKEY_TO"])
    ?? passphraseKey(process.env["INFOBROKER_KB_REKEY_TO_PASSPHRASE"])
    ?? toFromKeyFile;

  if (!fromEnv || !to) return null;
  return rekeyStoreTo(fromEnv, to);
}

/**
 * Write a fresh 32-byte raw key (base64) to `path` with 0600 permissions and
 * return the path. Never returns the secret material — the caller learns only
 * where the key lives and that it must be backed up.
 */
export function generateKeyFile(path: string): string {
  const resolved = resolveKeyFile(path);
  // REQ-060g: never overwrite key material. A generated key replaces the only
  // copy that can open the store, so an existing target is refused outright.
  if (existsSync(resolved)) {
    throw new Error(
      `Key file already exists at ${resolved}; choose a new path or move the existing file after backing it up`
    );
  }
  const key = randomBytes(32).toString("base64");
  const dir = dirname(resolved);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  atomicWriteFile(resolved, Buffer.from(`${key}\n`, "utf-8"));
  audit("key_generated", resolved);
  return resolved;
}

/**
 * Verify the currently-resolved (or explicitly provided) secret against the
 * on-disk store without writing anything. Returns true when the secret opens
 * the envelope to a valid store, false otherwise (missing store, plaintext
 * store, wrong key, or tampered store).
 */
export function verifyStoreKey(key?: ResolvedKey): boolean {
  if (!sqliteStore) return false;
  const candidate = key ?? resolvedKey;
  return candidate ? sqliteStore.verifyKey(candidate) : false;
}

/**
 * Copy the currently-resolved key file to a backup path (0600) so the user has
 * a recovery artifact. Returns the backup path. The secret itself is never
 * returned. If the active key source is not a file, returns null.
 */
export function backupKeyFile(backupPath: string): string | null {
  const keyFile = kbConfig?.encryption?.key_file;
  const resolved = safeResolveKeySource(keyFile).key;
  if (!keyFile || !resolved || resolved.kind !== "raw") return null;
  const src = resolveConfiguredPath("kb.encryption.key_file", keyFile);
  if (!existsSync(src)) return null;
  const dst = resolveKeyFile(backupPath);
  const dir = dirname(dst);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  copyFileSync(src, dst);
  chmodSync(dst, 0o600);
  sqliteStore?.appendEvent(`Encryption key backed up at ${new Date().toISOString()}: ${dst}`);
  audit("key_backed_up", dst);
  return dst;
}

/** On-disk format of the store at rest: "encrypted", "plaintext", or "none". */
export function kbStoreFormat(): "encrypted" | "plaintext" | "none" {
  if (sqliteStore) return sqliteStore.format();
  if (storagePath) return sqliteStoreFormat(storagePath);
  return "none";
}

/**
 * Structured encryption status for the client-facing `encryption` action:
 * current state, on-disk format, active key-source kind, whether the key
 * currently resolves, and (when locked) the lock error with its remediation.
 */
export function kbEncryptionStatus(): {
  state: "enabled" | "disabled" | "locked";
  on_disk_format: "encrypted" | "plaintext" | "none";
  key_source: "key_file" | "raw_env" | "passphrase" | "none";
  key_resolvable: boolean;
  lock: { code: string; message: string; remediation: string } | null;
} {
  const keyFile = kbConfig?.encryption?.key_file;
  const resolved = safeResolveKeySource(keyFile).key;
  let keySource: "key_file" | "raw_env" | "passphrase" | "none" = "none";
  if (keyFile) keySource = "key_file";
  else if (process.env["INFOBROKER_KB_KEY"]) keySource = "raw_env";
  else if (process.env["INFOBROKER_KB_PASSPHRASE"]) keySource = "passphrase";
  return {
    state: getKbEncryptionState(),
    on_disk_format: kbStoreFormat(),
    key_source: keySource,
    key_resolvable: resolved !== null,
    lock: lockError,
  };
}
