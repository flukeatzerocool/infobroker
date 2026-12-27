// @implements REQ-110 REQ-060i REQ-060b REQ-083 REQ-134 report-sources
// Report verification receipts (REQ-110) and the read-only offline
// `verify_report` action (REQ-060i). The receipt is a canonical manifest the
// server computes at ingest; verification rehashes the cached report and its
// cited sources without touching the network.
import { describe, it, expect, afterEach, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  initKb,
  flushKbWrites,
  kbIngest,
  kbGet,
  kbDelete,
  kbPutReportReceipt,
  kbVerifyReport,
  kbGetReportReceipt,
  kbGetReportSources,
  kbSupportsReportReceipts,
  getKbLockError,
  rekeyStoreTo,
  resolveReportIdentity,
  ingestDestinations,
  kbRecordClaims,
  kbFindClaimByText,
} from "./kb.js";
import { gradeReceipt, verificationSummary } from "./kb-receipt.js";
import { buildReceiptManifest, canonicalJson, receiptDigest, normalizeReceiptInput, verifyReceipt, RECEIPT_LIMITS } from "./kb-receipt.js";
import {
  CONFIDENCE_VALUES,
  VERDICT_VALUES,
  mapReportVerdictToLedger,
  receiptConfidenceMatchesLedger,
} from "./lib/report-manifest.js";
import { SqliteStore } from "./kb-sqlite.js";
import { SNIPPET_SOURCE_TYPE } from "./kb-store.js";
import { withServer } from "./lib/mcp-stdio.js";
import { makeIsolatedConfig } from "./lib/test-isolation.js";
import type { ClaimRecord, KbConfig, ReportReceiptClaim, ReportReceiptInput } from "./types.js";

const REPORT_TITLE = "Receipt verification report";
const REPORT_BODY =
  "The bridge inspection found the structure sound. The deck coating needs repair in 2026. " +
  "Inspectors recorded no load-rating change and recommended a two-year follow-up.";

function baseConfig(dir: string): KbConfig {
  return {
    storage_path: dir,
    embedding_model: "signed-hash-tfidf",
    chunk_size: 128,
    chunk_overlap: 16,
    auto_index: false,
    default_collection: "default",
    max_results: 50,
    maintenance_interval_minutes: 0,
    kb_first_relevance_threshold: 0.3,
    kb_first_confidence_threshold: 0.5,
    freshness: {
      tiers: { report: { decay_hours: 720, expiry_hours: 0 }, stable: { decay_hours: 720, expiry_hours: 0 } },
      auto_classify: false,
      default_tier: "stable",
    },
  };
}

const dirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function cleanEnv(): void {
  delete process.env["INFOBROKER_KB_KEY"];
  delete process.env["INFOBROKER_KB_PASSPHRASE"];
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try {
      flushKbWrites();
    } catch {
      // a locked store may refuse to flush; cleanup still proceeds
    }
    rmSync(dir, { recursive: true, force: true });
  }
  cleanEnv();
  vi.restoreAllMocks();
});

/** Ingest one report plus one cached source document; returns the report identity. */
function seedReport(body = REPORT_BODY): { dir: string; reportId: string; sourceUrl: string } {
  const dir = tempDir("ibk-receipt-");
  initKb(baseConfig(dir));
  const sourceUrl = "https://example.com/bridge-inspection";
  const reportId = resolveReportIdentity(REPORT_TITLE);
  kbIngest(body, REPORT_TITLE, reportId, "explicit", "reports", "report", "report");
  kbIngest("The bridge inspection found the structure sound after the 2026 review.", "Bridge inspection", sourceUrl, "fetch_page", undefined, "fetch_page", "stable");
  return { dir, reportId, sourceUrl };
}

function receipt(): ReportReceiptInput {
  return {
    claims: [
      {
        claim: "the bridge inspection found the structure sound",
        grade: "A",
        sources: [
          { url: "https://example.com/bridge-inspection", title: "Bridge inspection", retrieved_at: "2026-10-01T10:00:00.000Z" },
        ],
      },
    ],
  };
}

/** Ingest a report under an explicit identity (an empty identity is not stored). */
function ingestReport(dir: string, body: string, reportId = resolveReportIdentity(REPORT_TITLE)): string {
  initKb(baseConfig(dir));
  kbIngest(body, REPORT_TITLE, reportId, "explicit", "reports", "report", "report");
  return reportId;
}

function storeReceipt(body = REPORT_BODY) {
  const seeded = seedReport(body);
  const stored = kbPutReportReceipt(seeded.reportId, receipt());
  expect(stored.ok).toBe(true);
  if (!stored.ok) throw new Error("unreachable");
  return { ...seeded, record: stored.record };
}

function verify(reportId: string) {
  const verified = kbVerifyReport(reportId);
  expect(verified.ok).toBe(true);
  if (!verified.ok) throw new Error("unreachable");
  return verified.result;
}

function readRawReceipts(dbPath: string): {
  rows: Array<{ id: string; report_key: string; encrypted: number; payload: Uint8Array }>;
  bytes: string;
} {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db.prepare("SELECT id, report_key, encrypted, payload FROM report_receipts").all() as Array<{
      id: string;
      report_key: string;
      encrypted: number;
      payload: Uint8Array;
    }>;
    const bytes = Buffer.concat(rows.map((r) => Buffer.from(r.payload))).toString("latin1");
    return { rows, bytes };
  } finally {
    db.close();
  }
}

describe("report receipt storage (REQ-110)", () => {
  it("stores a receipt and verify_report returns verified with digest_match", () => {
    const { reportId, record } = storeReceipt();
    expect(kbSupportsReportReceipts()).toBe(true);
    expect(record.manifest.claims.length).toBe(1);
    expect(record.manifest.digest_sha256).toMatch(/^[0-9a-f]{64}$/);

    const result = verify(reportId);
    expect(result.state).toBe("verified");
    expect(result.digest_match).toBe(true);
    expect(result.digest_sha256).toBe(record.manifest.digest_sha256);
    expect(result.report).toBe("verified");
    expect(result.sources.verified).toBe(1);
    expect(result.sources.drift).toBe(0);
  });

  it("hashes the canonical stored document, not the pre-chunk input", () => {
    const { reportId, record } = storeReceipt();
    const doc = kbGet(reportId);
    expect(doc).not.toBeNull();
    // Chunking prefixes the title, so the stored text differs from REPORT_BODY.
    expect(doc!.text).not.toBe(REPORT_BODY);
    expect(record.manifest.content_sha256).toBe(createHash("sha256").update(doc!.text, "utf-8").digest("hex"));
  });

  it("produces a canonical digest that excludes itself and sorts keys", () => {
    const { record } = storeReceipt();
    const { digest_sha256: _stored, ...rest } = record.manifest;
    expect(receiptDigest(rest)).toBe(record.manifest.digest_sha256);
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe('{"a":[{"c":3,"d":2}],"b":1}');
  });

  it("ignores caller-supplied hashes and the digest (REQ-060i caller-digest)", () => {
    const seeded = seedReport();
    const forged = {
      content_sha256: "0".repeat(64),
      digest_sha256: "f".repeat(64),
      claims: [
        {
          claim: "the bridge inspection found the structure sound",
          source_sha256: "1".repeat(64),
          sources: [{ url: "https://example.com/bridge-inspection", source_sha256: "2".repeat(64) }],
        },
      ],
    } as unknown as ReportReceiptInput;
    const stored = kbPutReportReceipt(seeded.reportId, forged);
    expect(stored.ok).toBe(true);
    const result = verify(seeded.reportId);
    expect(result.digest_match).toBe(true);
    expect(result.state).toBe("verified");
  });

  it("memoizes duplicate source reads across receipt creation and verification", () => {
    const seeded = seedReport();
    const source = { url: seeded.sourceUrl, title: "Bridge inspection", retrieved_at: "2026-10-01T10:00:00.000Z" };
    const duplicateReceipt: ReportReceiptInput = {
      claims: [
        { claim: "first claim references bridge", grade: "A", sources: [source] },
        { claim: "second claim references bridge", grade: "B", sources: [source] },
      ],
      sources: [source, source],
    };
    const readSpy = vi.spyOn(SqliteStore.prototype, "chunksForSource");
    const stored = kbPutReportReceipt(seeded.reportId, duplicateReceipt);
    expect(stored.ok).toBe(true);
    expect(readSpy.mock.calls.filter((call) => call[0] === seeded.sourceUrl)).toHaveLength(1);
    readSpy.mockClear();
    expect(kbVerifyReport(seeded.reportId).ok).toBe(true);
    expect(readSpy.mock.calls.filter((call) => call[0] === seeded.sourceUrl)).toHaveLength(1);
    readSpy.mockRestore();
  });

  it("persists the receipt through a reopened store", () => {
    const { dir, reportId, record } = storeReceipt();
    flushKbWrites();
    initKb(baseConfig(dir));
    const reread = kbGetReportReceipt(reportId);
    expect(reread?.manifest.digest_sha256).toBe(record.manifest.digest_sha256);
    expect(verify(reportId).state).toBe("verified");
  });

  it("does not treat a snippet snapshot as a cached document (REQ-122)", () => {
    const seeded = seedReport();
    const url = seeded.sourceUrl;
    // Replace the document at the live URL with a snippet snapshot, as a
    // corroboration run does; the receipt must not call it document-grade.
    kbIngest(
      "The bridge inspection found the structure sound.",
      "Bridge inspection",
      url,
      "corroborate",
      "sources",
      SNIPPET_SOURCE_TYPE,
      "evergreen",
    );
    const stored = kbPutReportReceipt(seeded.reportId, {
      claims: [
        {
          claim: "the bridge inspection found the structure sound",
          sources: [{ url, title: "Bridge inspection", snippet: "The bridge inspection found the structure sound." }],
        },
      ],
    });
    expect(stored.ok).toBe(true);
    if (!stored.ok) return;
    expect(stored.record.manifest.claims[0]!.sources[0]!.hash_basis).toBe("snippet");
    const result = verify(seeded.reportId);
    expect(result.sources.unverifiable).toBe(1);
  });

  it("preserves the receipt when the report is re-ingested without one (drift)", () => {
    const { reportId } = storeReceipt();
    const before = kbGetReportReceipt(reportId);
    kbIngest(`${REPORT_BODY} A later revision adds a second inspection date.`, REPORT_TITLE, reportId, "explicit", "reports", "report", "report");
    const after = kbGetReportReceipt(reportId);
    expect(after?.manifest.digest_sha256).toBe(before?.manifest.digest_sha256);
    const result = verify(reportId);
    expect(result.report).toBe("drift");
    expect(result.digest_match).toBe(true);
    expect(result.state).toBe("drift");
  });
});

describe("report drift detection (REQ-060i)", () => {
  // @implements REQ-060i state-reason
  it("reports a state reason beside the state (REQ-060i state-reason)", () => {
    const { reportId } = storeReceipt();
    expect(verify(reportId).state_reason).toBe("none");

    expect(kbDelete(undefined, reportId)).toBeGreaterThan(0);
    const missing = verify(reportId);
    expect(missing.report).toBe("unverifiable");
    expect(missing.state).toBe("unverifiable");
    expect(missing.state_reason).toBe("report_unverifiable");

    kbIngest(
      `${REPORT_BODY} Corrected: the deck coating needs repair in 2027.`,
      REPORT_TITLE,
      reportId,
      "explicit",
      "reports",
      "report",
      "report"
    );
    expect(verify(reportId).state_reason).toBe("report_drift");
  });

  it("reports report content drift", () => {
    const { reportId } = storeReceipt();
    kbIngest(`${REPORT_BODY} Corrected: the deck coating needs repair in 2027.`, REPORT_TITLE, reportId, "explicit", "reports", "report", "report");
    const result = verify(reportId);
    expect(result.report).toBe("drift");
    expect(result.state).toBe("drift");
  });

  it("reports cited-source drift", () => {
    const { reportId, sourceUrl } = storeReceipt();
    kbIngest("The bridge inspection found the structure unsound after the 2026 review.", "Bridge inspection", sourceUrl, "fetch_page", undefined, "fetch_page", "stable");
    const result = verify(reportId);
    expect(result.report).toBe("verified");
    expect(result.sources.drift).toBe(1);
    expect(result.sources.details[0]).toMatchObject({
      url: sourceUrl,
      state: "drift",
      hash_basis: "document",
    });
    expect(result.state).toBe("drift");
    expect(result.state_reason).toBe("source_drift");
  });

  it("reports an uncached source as unverifiable with hash_basis snippet, not drift", () => {
    const dir = tempDir("ibk-receipt-snippet-");
    const reportId = ingestReport(dir, REPORT_BODY);
    const stored = kbPutReportReceipt(reportId, {
      claims: [
        {
          claim: "the deck coating needs repair",
          sources: [{ url: "https://example.com/not-cached", snippet: "the deck coating needs repair", retrieved_at: "2026-10-02T09:00:00.000Z" }],
        },
      ],
    });
    expect(stored.ok).toBe(true);
    const result = verify(reportId);
    expect(result.sources.unverifiable).toBe(1);
    expect(result.sources.drift).toBe(0);
    expect(result.sources.details[0]).toMatchObject({
      state: "unverifiable",
      hash_basis: "snippet",
    });
    expect(result.report).toBe("verified");
    expect(result.state).toBe("unverifiable");
    expect(result.state_reason).toBe("sources_unverifiable");
  });

  it("stamps a retrieval time on a snippet-basis source with no caller timestamp", () => {
    const dir = tempDir("ibk-receipt-stamp-");
    const reportId = ingestReport(dir, REPORT_BODY);
    const before = Date.now();
    const stored = kbPutReportReceipt(reportId, {
      claims: [
        {
          claim: "the deck coating needs repair",
          sources: [{ url: "https://example.com/not-cached", snippet: "the deck coating needs repair" }],
        },
      ],
    });
    expect(stored.ok).toBe(true);
    if (!stored.ok) return;
    const source = stored.record.manifest.claims[0].sources[0];
    // REQ-110: the manifest always carries a retrieval time; the provenance
    // stays visible through hash_basis rather than a fabricated document basis.
    expect(source.hash_basis).toBe("snippet");
    expect(typeof source.retrieved_at).toBe("string");
    const stamped = Date.parse(source.retrieved_at!);
    expect(Number.isNaN(stamped)).toBe(false);
    expect(stamped).toBeGreaterThanOrEqual(before - 1000);
  });

  it("reports a document-basis source absent from the cache as unverifiable (REQ-060i)", () => {
    const { reportId, sourceUrl, record } = storeReceipt();
    expect(record.manifest.claims[0]!.sources[0]!.hash_basis).toBe("document");
    expect(kbDelete(undefined, sourceUrl)).toBeGreaterThan(0);

    const result = verify(reportId);
    expect(result.report).toBe("verified");
    expect(result.sources.unverifiable).toBe(1);
    expect(result.sources.drift).toBe(0);
    expect(result.sources.details[0]).toMatchObject({
      url: sourceUrl,
      state: "unverifiable",
      hash_basis: "document",
    });
    expect(result.state).toBe("unverifiable");
    expect(result.state_reason).toBe("sources_unverifiable");
  });

  it("reports a report older than its decay window as stale while remaining verifiable (REQ-060i)", () => {
    const { reportId } = storeReceipt();
    const spy = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 800 * 3_600_000);
    try {
      const result = verify(reportId);
      expect(result.state).toBe("verified");
      expect(result.stale).toBe(true);
      expect(result.age_days).toBeGreaterThanOrEqual(33);
    } finally {
      spy.mockRestore();
    }
  });

  it("makes no network call during verification (REQ-060i offline)", () => {
    const { reportId } = storeReceipt();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const result = verify(reportId);
    expect(result.state).toBe("verified");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("detects a tampered payload as a digest mismatch (incomplete)", () => {
    const { dir, reportId } = storeReceipt();
    flushKbWrites();
    const dbPath = join(dir, "vector-store.sqlite");
    const db = new DatabaseSync(dbPath);
    try {
      const row = db.prepare("SELECT id, payload FROM report_receipts").get() as { id: string; payload: Uint8Array };
      const body = JSON.parse(Buffer.from(row.payload).toString("utf-8")) as {
        manifest: { claims: Array<{ claim: string }> };
      };
      body.manifest.claims[0]!.claim = "the bridge inspection found the structure unsound";
      db.prepare("UPDATE report_receipts SET payload = ? WHERE id = ?").run(
        Buffer.from(JSON.stringify(body), "utf-8"),
        row.id
      );
    } finally {
      db.close();
    }
    initKb(baseConfig(dir));
    const result = verify(reportId);
    expect(result.digest_match).toBe(false);
    expect(result.state).toBe("incomplete");
    expect(result.state_reason).toBe("digest_mismatch");
  });

  it("returns receipt_not_found for a report without a receipt", () => {
    const { reportId } = storeReceipt();
    const missing = kbVerifyReport("report://no-such-report");
    expect(missing.ok).toBe(false);
    if (missing.ok) throw new Error("unreachable");
    expect(missing.error.code).toBe("receipt_not_found");
    expect(kbVerifyReport(reportId).ok).toBe(true);
  });
});

describe("receipt bounds (REQ-110)", () => {
  it("rejects oversize input with invalid_input instead of truncating", () => {
    const { reportId } = storeReceipt();
    const tooMany = kbPutReportReceipt(reportId, {
      claims: Array.from({ length: 101 }, (_, i) => ({ claim: `claim ${i}`, sources: [] })),
    });
    expect(tooMany.ok).toBe(false);
    if (tooMany.ok) throw new Error("unreachable");
    expect(tooMany.error.code).toBe("invalid_input");

    const tooLong = kbPutReportReceipt(reportId, { claims: [{ claim: "x".repeat(2001), sources: [] }] });
    expect(tooLong.ok === false && tooLong.error.code).toBe("invalid_input");

    const tooManySources = kbPutReportReceipt(reportId, {
      claims: [
        {
          claim: "one claim",
          sources: Array.from({ length: 26 }, (_, i) => ({ url: `https://example.com/${i}` })),
        },
      ],
    });
    expect(tooManySources.ok === false && tooManySources.error.code).toBe("invalid_input");

    const longUrl = kbPutReportReceipt(reportId, {
      claims: [{ claim: "one claim", sources: [{ url: `https://example.com/${"a".repeat(2048)}` }] }],
    });
    expect(longUrl.ok === false && longUrl.error.code).toBe("invalid_input");
  });

  it("rejects an invalid or oversized receipt before storing anything", () => {
    // The tool layer validates with this normalizer before kbIngest, so a
    // rejected receipt can never leave a stored report behind. A new report
    // identity stays absent when the receipt is refused.
    const dir = tempDir("ibk-receipt-prevalidate-");
    initKb(baseConfig(dir));
    const reportId = resolveReportIdentity("A report that must not be stored");
    expect(kbGet(reportId)).toBeNull();

    const invalid = normalizeReceiptInput({ claims: [] });
    expect(invalid.ok).toBe(false);
    if (invalid.ok) throw new Error("unreachable");
    expect(invalid.error.code).toBe("invalid_input");

    const oversized = normalizeReceiptInput({
      claims: [{ claim: "one claim", sources: [{ url: "https://example.com/x", snippet: "s".repeat(RECEIPT_LIMITS.snippetChars + 1) }] }],
    });
    expect(oversized.ok).toBe(false);
    if (oversized.ok) throw new Error("unreachable");
    expect(oversized.error.code).toBe("invalid_input");

    // Nothing was written: the report identity is still absent and no receipt
    // exists for it.
    expect(kbGet(reportId)).toBeNull();
    expect(kbGetReportReceipt(reportId)).toBeNull();
  });

  it("rejects a source snippet over the 2,000-character bound before hashing", () => {
    const atLimit = normalizeReceiptInput({
      claims: [{ claim: "one claim", sources: [{ url: "https://example.com/x", snippet: "s".repeat(RECEIPT_LIMITS.snippetChars) }] }],
    });
    expect(atLimit.ok).toBe(true);

    const overLimit = normalizeReceiptInput({
      claims: [{ claim: "one claim", sources: [{ url: "https://example.com/x", snippet: "s".repeat(RECEIPT_LIMITS.snippetChars + 1) }] }],
    });
    expect(overLimit.ok).toBe(false);
    if (overLimit.ok) throw new Error("unreachable");
    expect(overLimit.error.code).toBe("invalid_input");
    expect(RECEIPT_LIMITS.snippetChars).toBe(2000);
  });

  it("rejects an empty claim list and a non-array receipt", () => {
    const { reportId } = storeReceipt();
    expect(kbPutReportReceipt(reportId, { claims: [] }).ok).toBe(false);
    expect(kbPutReportReceipt(reportId, null as unknown as ReportReceiptInput).ok).toBe(false);
  });

  it("accepts the maximum claim count and source count", () => {
    const { reportId } = storeReceipt();
    const atLimit = kbPutReportReceipt(reportId, {
      claims: Array.from({ length: 100 }, (_, i) => ({
        claim: `claim ${i}`,
        sources: Array.from({ length: 25 }, (_, j) => ({ url: `https://example.com/${i}/${j}`, snippet: "s" })),
      })),
    });
    expect(atLimit.ok).toBe(true);
  });
});

describe("receipt encryption transitions (REQ-110)", () => {
  it("seals the receipt at rest and keeps reads working", () => {
    const { dir, reportId } = storeReceipt();
    flushKbWrites();
    const dbPath = join(dir, "vector-store.sqlite");
    const clear = readRawReceipts(dbPath);
    expect(clear.bytes).toContain("https://example.com/bridge-inspection");

    const secret = { kind: "raw" as const, dek: randomBytes(32) };
    const store = new SqliteStore(dir);
    store.init();
    store.enableEncryption(secret);
    store.close();

    const sealed = readRawReceipts(dbPath);
    expect(sealed.rows.length).toBe(1);
    expect(sealed.rows[0]!.encrypted).toBe(1);
    expect(sealed.bytes).not.toContain("bridge-inspection");
    expect(sealed.bytes).not.toContain(reportId);
    expect(sealed.bytes).not.toContain("the bridge inspection found the structure sound");
    expect(sealed.rows[0]!.report_key).not.toContain("report://");

    // Reads decrypt after a fresh open with the key.
    process.env["INFOBROKER_KB_KEY"] = secret.dek.toString("base64");
    initKb({ ...baseConfig(dir), encryption: { enabled: true } });
    expect(verify(reportId).state).toBe("verified");
  });

  it("reseals on enable, disable, and rekey after a receipt exists", () => {
    const dir = tempDir("ibk-receipt-transitions-");
    initKb(baseConfig(dir));
    const reportId = resolveReportIdentity(REPORT_TITLE);
    kbIngest(REPORT_BODY, REPORT_TITLE, reportId, "explicit", "reports", "report", "report");
    // The cited source is cached, so the receipt is fully verifiable.
    kbIngest("The bridge inspection found the structure sound after the 2026 review.", "Bridge inspection", "https://example.com/bridge-inspection", "fetch_page", undefined, "fetch_page", "stable");
    expect(kbPutReportReceipt(reportId, receipt()).ok).toBe(true);
    flushKbWrites();

    // Enable: the transition reseals the receipt.
    const first = { kind: "raw" as const, dek: randomBytes(32) };
    const enable = new SqliteStore(dir);
    enable.init();
    enable.enableEncryption(first);
    enable.close();

    process.env["INFOBROKER_KB_KEY"] = first.dek.toString("base64");
    initKb({ ...baseConfig(dir), encryption: { enabled: true } });
    expect(verify(reportId).state).toBe("verified");
    flushKbWrites();

    // Rekey: the report_key and payload are recomputed under the new key.
    const second = { kind: "raw" as const, dek: randomBytes(32) };
    expect(rekeyStoreTo(first, second)).not.toBeNull();
    process.env["INFOBROKER_KB_KEY"] = second.dek.toString("base64");
    initKb({ ...baseConfig(dir), encryption: { enabled: true } });
    expect(verify(reportId).state).toBe("verified");
    flushKbWrites();

    // Disable: the transition decrypts the receipt and verification still works.
    const disable = new SqliteStore(dir, { secret: second, encryptionEnabled: true });
    disable.init();
    disable.disableEncryption(second);
    disable.close();
    cleanEnv();
    initKb(baseConfig(dir));
    expect(verify(reportId).state).toBe("verified");
    const plain = readRawReceipts(join(dir, "vector-store.sqlite"));
    expect(plain.rows[0]!.encrypted).toBe(0);
    expect(plain.bytes).toContain("bridge-inspection");
  });

  it("reports the store lock instead of a false verdict", () => {
    const { dir } = storeReceipt();
    flushKbWrites();
    const secret = { kind: "raw" as const, dek: randomBytes(32) };
    const store = new SqliteStore(dir);
    store.init();
    store.enableEncryption(secret);
    store.close();

    cleanEnv();
    initKb({ ...baseConfig(dir), encryption: { enabled: true } });
    expect(getKbLockError()?.code).toBe("config_error");
  });
});

describe("receipt ingest destination (REQ-060b)", () => {
  it("maps save destinations to knowledge-base and disk writes", () => {
    expect(ingestDestinations("disk")).toEqual({ kb: false, disk: true });
    expect(ingestDestinations("both")).toEqual({ kb: true, disk: true });
    expect(ingestDestinations("kb")).toEqual({ kb: true, disk: false });
  });
});

describe("report manifest metadata (REQ-114, REQ-110)", () => {
  it("round-trips report metadata and per-claim grading fields", () => {
    const seeded = seedReport();
    const withMeta: ReportReceiptInput = {
      ...receipt(),
      report: {
        shape: "Deep-Dive",
        audience: "analyst",
        methodology: "Two independent fetches plus corroboration.",
        assumptions: ["The cached page reflects the live source."],
        alternatives: ["The inspection record may be superseded."],
        gaps: ["No load-rating baseline was available."],
        supersedes: "report://previous",
        revision: 2,
      },
    };
    withMeta.claims[0]!.verdict = "Mostly True";
    withMeta.claims[0]!.confidence = "Medium";
    withMeta.claims[0]!.likelihood = "likely";
    const stored = kbPutReportReceipt(seeded.reportId, withMeta);
    expect(stored.ok).toBe(true);
    if (!stored.ok) throw new Error("unreachable");
    expect(stored.record.manifest.report?.audience).toBe("analyst");
    expect(stored.record.manifest.claims[0]!.confidence).toBe("Medium");

    const result = verify(seeded.reportId);
    expect(result.state).toBe("verified");
    expect(result.report_meta?.shape).toBe("Deep-Dive");
    expect(result.revision).toBe(2);
    expect(result.supersedes).toBe("report://previous");
    expect(result.created_at).toBeDefined();
    expect(result.age_days).toBeGreaterThanOrEqual(0);
    expect(result.freshness_tier).toBe("report");
    expect(result.stale).toBe(false);
  });

  it("verifies a version-1 manifest that predates the report block", () => {
    const seeded = seedReport();
    const doc = kbGet(seeded.reportId);
    expect(doc).not.toBeNull();
    const base = {
      version: 1 as const,
      report_id: seeded.reportId,
      content_sha256: createHash("sha256").update(doc!.text).digest("hex"),
      claims: [],
    };
    const manifest = { ...base, digest_sha256: receiptDigest(base) };
    const result = verifyReceipt({
      manifest,
      reportText: doc!.text,
      cachedDocument: () => null,
    });
    expect(result.digest_match).toBe(true);
    expect(result.report).toBe("verified");
    expect(result.report_meta).toBeUndefined();
  });

  it("rejects an invalid confidence value and leaves the report writable", () => {
    const bad = normalizeReceiptInput({
      claims: [{ claim: "x", confidence: "Certain", sources: [] }],
    });
    expect(bad.ok).toBe(false);
    if (bad.ok) throw new Error("unreachable");
    expect(bad.error.code).toBe("invalid_input");

    const good = normalizeReceiptInput({
      claims: [{ claim: "x", confidence: "High", verdict: "True", sources: [] }],
      report: { shape: "Fact-Check", assumptions: ["one"] },
    });
    expect(good.ok).toBe(true);
    if (!good.ok) throw new Error("unreachable");
    expect(good.value.report?.shape).toBe("Fact-Check");
    expect(good.value.claims[0]!.confidence).toBe("High");
  });
});

// @implements REQ-110 report-sources
describe("report-to-source link (REQ-110)", () => {
  it("stores the deduplicated, URL-sorted union of report-level and claim sources", () => {
    const seeded = seedReport();
    const stored = kbPutReportReceipt(seeded.reportId, {
      claims: receipt().claims,
      sources: [
        { url: "https://example.com/z-source", title: "Z" },
        { url: "https://example.com/bridge-inspection", title: "duplicate claim source" },
        { url: "https://example.com/a-source", title: "A" },
      ],
    });
    expect(stored.ok).toBe(true);
    if (!stored.ok) return;
    const urls = stored.record.manifest.sources!.map((s) => s.url);
    expect(urls).toEqual([...urls].sort());
    expect(new Set(urls).size).toBe(urls.length);
    expect(urls).toContain("https://example.com/bridge-inspection");
    expect(urls).toContain("https://example.com/z-source");
    expect(urls).toContain("https://example.com/a-source");
    expect(kbGetReportSources(seeded.reportId).map((s) => s.url)).toEqual(urls);
  });

  it("verifies linked sources separately from per-claim source edges", () => {
    const seeded = seedReport();
    const stored = kbPutReportReceipt(seeded.reportId, {
      claims: receipt().claims,
      sources: [{ url: "https://example.com/uncached-register", title: "Uncached register row" }],
    });
    expect(stored.ok).toBe(true);
    const result = kbVerifyReport(seeded.reportId);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.result.sources.total).toBe(1);
    expect(result.result.report_sources?.total).toBe(2);
    expect(result.result.report_sources?.verified).toBe(1);
    expect(result.result.report_sources?.unverifiable).toBe(1);
  });

  it("keeps a manifest written without linked sources backward compatible", () => {
    const body = "A legacy report written before report-level source links existed.";
    const reportId = "report://legacy-report";
    const base = {
      version: 1 as const,
      report_id: reportId,
      content_sha256: createHash("sha256").update(body).digest("hex"),
      claims: [],
    };
    const manifest = { ...base, digest_sha256: receiptDigest(base) };
    const result = verifyReceipt({ manifest, reportText: body, cachedDocument: () => null });
    expect(result.state).toBe("verified");
    expect(result.report_sources).toBeUndefined();
  });

  it("rejects an oversized report-level source list", () => {
    const bad = normalizeReceiptInput({
      claims: [{ claim: "x", sources: [] }],
      sources: Array.from({ length: RECEIPT_LIMITS.reportSources + 1 }, (_, i) => ({ url: `https://example.com/${i}` })),
    });
    expect(bad.ok).toBe(false);
    if (bad.ok) throw new Error("unreachable");
    expect(bad.error.code).toBe("invalid_input");
  });
});

describe("report revision chain (REQ-083)", () => {
  it("treats a receipt with no revision as an in-place update", () => {
    const seeded = seedReport();
    expect(kbPutReportReceipt(seeded.reportId, receipt()).ok).toBe(true);
    const updated = kbPutReportReceipt(seeded.reportId, receipt());
    expect(updated.ok).toBe(true);
    if (!updated.ok) throw new Error("unreachable");
    expect(updated.record.manifest.report?.revision).toBeUndefined();
  });

  it("rejects a revision that is not greater than the stored one", () => {
    const seeded = seedReport();
    const later: ReportReceiptInput = { ...receipt(), report: { revision: 2, supersedes: "report://previous" } };
    expect(kbPutReportReceipt(seeded.reportId, later).ok).toBe(true);
    const repeat = kbPutReportReceipt(seeded.reportId, later);
    expect(repeat.ok).toBe(false);
    if (repeat.ok) throw new Error("unreachable");
    expect(repeat.error.message).toMatch(/not greater than the stored revision 2/);
  });

  it("rejects a revision that supersedes the report itself", () => {
    const seeded = seedReport();
    const selfSuperseding: ReportReceiptInput = {
      ...receipt(),
      report: { revision: 2, supersedes: seeded.reportId },
    };
    const stored = kbPutReportReceipt(seeded.reportId, selfSuperseding);
    expect(stored.ok).toBe(false);
    if (stored.ok) throw new Error("unreachable");
    expect(stored.error.message).toMatch(/different report/);
  });

  it("rejects a revision that is not greater than its named predecessor", () => {
    const dir = tempDir("ibk-receipt-chain-");
    const olderId = ingestReport(dir, "A harbour survey found the eastern wall intact and the western wall bowed.");
    expect(
      kbPutReportReceipt(olderId, { ...receipt(), report: { revision: 3, supersedes: "report://harbour-origin" } }).ok
    ).toBe(true);

    const newerId = "report://tram-depot";
    initKb(baseConfig(dir));
    kbIngest(
      "A tram depot inspection found the overhead wiring worn and the sheds dry.",
      "Tram depot report",
      newerId,
      "explicit",
      "reports",
      "report",
      "report"
    );
    const stored = kbPutReportReceipt(newerId, { ...receipt(), report: { revision: 2, supersedes: olderId } });
    expect(stored.ok).toBe(false);
    if (stored.ok) throw new Error("unreachable");
    expect(stored.error.message).toMatch(/must be greater than the revision 3/);
  });

  it("records a supersedes link to a report that is not stored", () => {
    const seeded = seedReport();
    const stored = kbPutReportReceipt(seeded.reportId, {
      ...receipt(),
      report: { revision: 2, supersedes: "report://never-stored" },
    });
    expect(stored.ok).toBe(true);
    if (!stored.ok) throw new Error("unreachable");
    expect(stored.record.manifest.report?.supersedes).toBe("report://never-stored");
    expect(stored.record.manifest.report?.revision).toBe(2);
  });

  it("rejects a later revision that names no predecessor", () => {
    const seeded = seedReport();
    const stored = kbPutReportReceipt(seeded.reportId, { ...receipt(), report: { revision: 2 } });
    expect(stored.ok).toBe(false);
    if (stored.ok) throw new Error("unreachable");
    expect(stored.error.message).toMatch(/must name the report it supersedes/);
  });
});

describe("report grade (REQ-134)", () => {
  const source = (url: string, basis: "document" | "snippet") => ({
    url,
    title: "",
    retrieved_at: "2026-11-15T00:00:00.000Z",
    hash_basis: basis,
    source_sha256: "0".repeat(64),
  });
  const claim = (text: string, sources: ReturnType<typeof source>[]) => ({ claim: text, sources });

  it("passes structurally and grounds a claim backed by a stored document", () => {
    const grade = gradeReceipt(
      [claim("A", [source("https://a.test/1", "document")])],
      [source("https://a.test/1", "document")],
    );
    expect(grade.structural).toEqual({ pass: true, failed: [] });
    expect(grade.grounding).toEqual({ score: 1, claims: 1, supported: 1 });
  });

  it("scores partial grounding and reports a claim with no source", () => {
    const grade = gradeReceipt(
      [
        claim("A", [source("https://a.test/1", "document")]),
        claim("B", [source("https://b.test/1", "snippet")]),
        claim("C", []),
      ],
      [],
    );
    expect(grade.structural.pass).toBe(false);
    expect(grade.structural.failed).toContain("1_claim(s)_without_source");
    expect(grade.grounding).toEqual({ score: 0.333, claims: 3, supported: 1 });
  });

  it("is ungraded rather than ungrounded when no claim has a stored document", () => {
    const grade = gradeReceipt([claim("A", [source("https://a.test/1", "snippet")])], []);
    expect(grade.grounding).toBeNull();
    expect(grade.structural.pass).toBe(true);
  });
});

describe("receipt validation messages (REQ-002, REQ-110)", () => {
  const claim = { claim: "a claim", sources: [] };
  const source = { url: "https://example.com/source" };

  function expectNormalizedError(raw: unknown, message: string, remediation: string): void {
    const result = normalizeReceiptInput(raw);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.error.message).toBe(message);
    expect(result.error.remediation).toBe(remediation);
  }

  it("names the field and remediation for every normalizeReceiptInput branch", () => {
    expectNormalizedError(
      null,
      "receipt must be an object",
      `Pass receipt as an object: { claims: [{ claim: "text", sources: [{ url: "https://..." }] }] }`
    );
    expectNormalizedError(
      { report: [] },
      "receipt.report must be an object with bounded string and list fields",
      `Set receipt.report to an object such as { shape: "Research & Write", revision: 1 }`
    );
    expectNormalizedError(
      { report: { revision: 0 } },
      "receipt.report.revision must be an integer from 1 to 1000000",
      "Set receipt.report.revision to an integer from 1 to 1000000"
    );
    expectNormalizedError(
      { claims: [claim], report: { revision: 2 } },
      "receipt.report.revision > 1 must name the report it supersedes",
      "When receipt.report.revision is greater than 1, set receipt.report.supersedes to the previous report identity"
    );
    expectNormalizedError(
      { claims: "not-an-array" },
      "receipt.claims must be an array",
      `Set receipt.claims to an array: [{ claim: "text", sources: [{ url: "https://..." }] }]`
    );
    expectNormalizedError(
      { claims: [] },
      "receipt.claims must not be empty",
      "Pass at least one { claim, sources? } entry in receipt.claims"
    );
    expectNormalizedError(
      { claims: Array.from({ length: 101 }, (_, i) => ({ claim: `c${i}`, sources: [] })) },
      "receipt.claims exceeds 100 entries",
      "Pass at most 100 entries in receipt.claims"
    );
    expectNormalizedError(
      { claims: [null] },
      "receipt.claims[0] must be an object",
      "Set receipt.claims[0] to an object with a non-empty string claim"
    );
    expectNormalizedError(
      { claims: [{ claim: "" }] },
      "receipt.claims[0].claim must be a non-empty string of at most 2000 characters",
      "Set receipt.claims[0].claim to a non-empty string of at most 2000 characters"
    );
    expectNormalizedError(
      { claims: [{ claim: "x".repeat(2001) }] },
      "receipt.claims[0].claim must be a non-empty string of at most 2000 characters",
      "Set receipt.claims[0].claim to a non-empty string of at most 2000 characters"
    );
    expectNormalizedError(
      { claims: [{ claim: "x", sources: {} }] },
      "receipt.claims[0].sources must be an array",
      "Set receipt.claims[0].sources to an array of { url, title?, retrieved_at?, snippet? } objects"
    );
    expectNormalizedError(
      { claims: [{ claim: "x", sources: Array.from({ length: 26 }, () => source) }] },
      "receipt.claims[0].sources exceeds 25 entries",
      "Pass at most 25 entries in receipt.claims[0].sources"
    );
    expectNormalizedError(
      { claims: [{ claim: "x", sources: [{ url: "" }] }] },
      "receipt.claims[0].sources entries need a url of at most 2048 characters and a snippet of at most 2000 characters",
      "Each source needs a non-empty url of at most 2048 characters and an optional snippet of at most 2000 characters"
    );
    expectNormalizedError(
      { claims: [{ claim: "x", sources: [{ url: "https://example.com", snippet: "s".repeat(2001) }] }] },
      "receipt.claims[0].sources entries need a url of at most 2048 characters and a snippet of at most 2000 characters",
      "Each source needs a non-empty url of at most 2048 characters and an optional snippet of at most 2000 characters"
    );
    expectNormalizedError(
      { claims: [{ claim: "x", confidence: "Maybe" }] },
      "receipt.claims[0].confidence must be High, Medium, or Low",
      `Set receipt.claims[0].confidence to "High", "Medium", or "Low"`
    );
    expectNormalizedError(
      { claims: [{ claim: "x", modality: "rumoured", sources: [] }] },
      "receipt.claims[0].modality must be asserted, reported, or speculative",
      `Set receipt.claims[0].modality to "asserted", "reported", or "speculative"`
    );
    expectNormalizedError(
      { claims: [{ claim: "x", attribution: 7, sources: [] }] },
      "receipt.claims[0].attribution must be a string of at most 200 characters; blank values are ignored",
      "Set receipt.claims[0].attribution to a string of at most 200 characters, or leave it blank to omit it"
    );
    expectNormalizedError(
      { claims: [{ claim: "x", support_span: "s".repeat(2001), sources: [] }] },
      "receipt.claims[0].support_span must be a string of at most 2000 characters; blank values are ignored",
      "Set receipt.claims[0].support_span to a string of at most 2000 characters, or leave it blank to omit it"
    );
    expectNormalizedError(
      { claims: [claim], sources: {} },
      "receipt.sources must be an array",
      "Set receipt.sources to an array of { url, title?, retrieved_at?, snippet? } objects"
    );
    expectNormalizedError(
      { claims: [claim], sources: Array.from({ length: 101 }, () => source) },
      "receipt.sources exceeds 100 entries",
      "Pass at most 100 entries in receipt.sources"
    );
    expectNormalizedError(
      { claims: [claim], sources: [{ url: "https://example.com", snippet: "s".repeat(2001) }] },
      "receipt.sources entries need a url of at most 2048 characters and a snippet of at most 2000 characters",
      "Each source needs a non-empty url of at most 2048 characters and an optional snippet of at most 2000 characters"
    );
  });

  it("names the storage-time kbPutReportReceipt failure and remediation", () => {
    const dir = tempDir("ibk-receipt-msgs-");
    initKb({ ...baseConfig(dir), encryption: { enabled: true } });
    const noStore = kbPutReportReceipt("report://absent", receipt());
    expect(noStore.ok).toBe(false);
    if (noStore.ok) throw new Error("unreachable");
    expect(noStore.error).toEqual({
      code: "receipt_requires_kb",
      message: "report receipts require the SQLite knowledge-base store",
      remediation: `Enable the SQLite knowledge base and store with save_to: "kb" or "both"`,
    });

    const seeded = seedReport();
    const missing = kbPutReportReceipt("report://not-stored", receipt());
    expect(missing.ok).toBe(false);
    if (missing.ok) throw new Error("unreachable");
    expect(missing.error).toEqual({
      code: "invalid_input",
      message: "report is not stored in the knowledge base",
      remediation: `Ingest the report with source_type: "report" and save_to: "kb" before storing its receipt`,
    });

    const later: ReportReceiptInput = { ...receipt(), report: { revision: 2, supersedes: "report://previous" } };
    expect(kbPutReportReceipt(seeded.reportId, later).ok).toBe(true);
    const repeat = kbPutReportReceipt(seeded.reportId, later);
    expect(repeat.ok).toBe(false);
    if (repeat.ok) throw new Error("unreachable");
    expect(repeat.error).toEqual({
      code: "invalid_input",
      message: "report revision 2 is not greater than the stored revision 2",
      remediation: "Set receipt.report.revision to an integer greater than the stored revision 2",
    });

    const self = kbPutReportReceipt(seeded.reportId, {
      ...receipt(),
      report: { revision: 3, supersedes: seeded.reportId },
    });
    expect(self.ok).toBe(false);
    if (self.ok) throw new Error("unreachable");
    expect(self.error).toEqual({
      code: "invalid_input",
      message: "receipt.report.supersedes must name a different report than the one it revises",
      remediation: "Set receipt.report.supersedes to a different report identity than the report being stored",
    });

    const olderId = "report://older-predecessor";
    kbIngest(
      "An older predecessor report body for the conflict check.",
      "Older predecessor",
      olderId,
      "explicit",
      "reports",
      "report",
      "report"
    );
    expect(
      kbPutReportReceipt(olderId, { ...receipt(), report: { revision: 3, supersedes: "report://origin" } }).ok
    ).toBe(true);
    const conflictId = "report://revision-conflict";
    kbIngest(
      "A fresh report identity used only to reach the predecessor revision check.",
      "Revision conflict report",
      conflictId,
      "explicit",
      "reports",
      "report",
      "report"
    );
    const conflict = kbPutReportReceipt(conflictId, {
      ...receipt(),
      report: { revision: 2, supersedes: olderId },
    });
    expect(conflict.ok).toBe(false);
    if (conflict.ok) throw new Error("unreachable");
    expect(conflict.error).toEqual({
      code: "invalid_input",
      message: `report revision 2 must be greater than the revision 3 of "${olderId}"`,
      remediation: "Set receipt.report.revision to an integer greater than the predecessor revision 3",
    });
  });
});

describe("manage_kb receipt validation through the tool handler (REQ-002, REQ-110)", () => {
  interface ManageError {
    status: string;
    provider?: string;
    error?: { code: string; message: string; remediation: string };
    content?: Array<{ text?: string }>;
  }
  async function manage(
    call: (method: string, params: unknown) => Promise<{ result?: unknown }>,
    args: Record<string, unknown>
  ): Promise<{ text: string; body: ManageError }> {
    const msg = await call("tools/call", { name: "infobroker_manage_kb", arguments: args });
    const text = ((msg.result as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? "");
    const body = JSON.parse(text.slice(text.indexOf(" "))) as ManageError;
    return { text, body };
  }

  it("reaches the server validator for schema-valid receipt payloads with exact messages", async () => {
    const iso = makeIsolatedConfig();
    await withServer({ env: iso.env }, async (call) => {
      const baseArgs = {
        action: "ingest",
        text: "A report body used only to validate receipt diagnostics.",
        title: "Validation report",
        source_type: "report",
        save_to: "kb",
      };
      const cases: Array<{ receipt: Record<string, unknown>; message: string; remediation: string }> = [
        {
          receipt: {},
          message: "receipt.claims must be an array",
          remediation: `Set receipt.claims to an array: [{ claim: "text", sources: [{ url: "https://..." }] }]`,
        },
        {
          receipt: { claims: [] },
          message: "receipt.claims must not be empty",
          remediation: "Pass at least one { claim, sources? } entry in receipt.claims",
        },
        {
          receipt: { claims: Array.from({ length: 101 }, (_, i) => ({ claim: `c${i}` })) },
          message: "receipt.claims exceeds 100 entries",
          remediation: "Pass at most 100 entries in receipt.claims",
        },
        {
          receipt: { claims: [{ claim: "x".repeat(2001) }] },
          message: "receipt.claims[0].claim must be a non-empty string of at most 2000 characters",
          remediation: "Set receipt.claims[0].claim to a non-empty string of at most 2000 characters",
        },
        {
          receipt: { claims: [{ claim: "x", sources: [{ url: "" }] }] },
          message:
            "receipt.claims[0].sources entries need a url of at most 2048 characters and a snippet of at most 2000 characters",
          remediation:
            "Each source needs a non-empty url of at most 2048 characters and an optional snippet of at most 2000 characters",
        },
        {
          receipt: { claims: [{ claim: "x", sources: [{ url: "https://example.com/" + "a".repeat(2040) }] }] },
          message:
            "receipt.claims[0].sources entries need a url of at most 2048 characters and a snippet of at most 2000 characters",
          remediation:
            "Each source needs a non-empty url of at most 2048 characters and an optional snippet of at most 2000 characters",
        },
        {
          receipt: { claims: [{ claim: "x", sources: Array.from({ length: 26 }, () => ({ url: "https://example.com/s" })) }] },
          message: "receipt.claims[0].sources exceeds 25 entries",
          remediation: "Pass at most 25 entries in receipt.claims[0].sources",
        },
        {
          receipt: { claims: [{ claim: "x" }], report: { revision: 1000001 } },
          message: "receipt.report.revision must be an integer from 1 to 1000000",
          remediation: "Set receipt.report.revision to an integer from 1 to 1000000",
        },
      ];
      for (const item of cases) {
        const { text, body } = await manage(call, { ...baseArgs, receipt: item.receipt });
        expect(text.startsWith("[ERROR] "), text).toBe(true);
        expect(body.error?.message, JSON.stringify(item.receipt).slice(0, 80)).toBe(item.message);
        expect(body.error?.remediation).toBe(item.remediation);
      }
    });
  });

  it("reports storage-time revision failures with exact server remediation", async () => {
    const iso = makeIsolatedConfig();
    await withServer({ env: iso.env }, async (call) => {
      const args = {
        action: "ingest",
        text: "A report body stored with an explicit identity for revision checks.",
        title: "Revision report",
        source_url: "report://tool-revision-report",
        source_type: "report",
        save_to: "kb",
        receipt: {
          claims: [{ claim: "a claim", sources: [{ url: "https://example.com/s" }] }],
          report: { revision: 1 },
        },
      };
      const first = await manage(call, args);
      expect(first.text.startsWith("[OK] "), first.text).toBe(true);
      const second = await manage(call, args);
      expect(second.text.startsWith("[ERROR] "), second.text).toBe(true);
      expect(second.body.error?.message).toBe(
        "report revision 1 is not greater than the stored revision 1"
      );
      expect(second.body.error?.remediation).toBe(
        "Set receipt.report.revision to an integer greater than the stored revision 1"
      );
    });
  });
});

describe("receipt claim context fields and digest compatibility (REQ-110, REQ-114)", () => {
  it("keeps the pre-edit manifest digest unchanged when optional context fields are absent", () => {
    const manifest = buildReceiptManifest({
      reportId: "report://legacy-fixture",
      contentSha256: "a".repeat(64),
      claims: [
        {
          claim: "legacy claim",
          grade: "A",
          verdict: "True",
          confidence: "High",
          sources: [
            {
              url: "https://example.com/src",
              title: "Source",
              retrieved_at: "2026-01-01T00:00:00.000Z",
              snippet: "legacy snippet",
            },
          ],
        },
      ],
      cachedDocument: () => null,
      ingestAt: "2026-01-01T00:00:00.000Z",
    });
    expect(manifest.claims[0]!.sources[0]!.source_sha256).toBe(
      "9d0ade6401b02d137e74784e0e09afb57c3cbf25214483be3d9669fa61c68ec6",
    );
    expect(manifest.digest_sha256).toBe("22175cd3129e948aa0ab06dd49eebfe3e2befc686404c56964cbcdb7261c5fc9");
    expect(manifest.claims[0]).not.toHaveProperty("modality");
    expect(manifest.claims[0]).not.toHaveProperty("attribution");
    expect(manifest.claims[0]).not.toHaveProperty("support_span");
  });

  it("normalizes absent values and round-trips modality, attribution, and support_span", () => {
    const absent = normalizeReceiptInput({
      claims: [{ claim: "x", modality: null, attribution: "   ", support_span: "", sources: [] }],
    });
    expect(absent.ok).toBe(true);
    if (!absent.ok) throw new Error("unreachable");
    expect(absent.value.claims[0]).not.toHaveProperty("modality");
    expect(absent.value.claims[0]).not.toHaveProperty("attribution");
    expect(absent.value.claims[0]).not.toHaveProperty("support_span");

    const seeded = seedReport();
    const stored = kbPutReportReceipt(seeded.reportId, {
      claims: [
        {
          claim: "the bridge inspection found the structure sound",
          verdict: "True",
          confidence: "High",
          modality: "reported",
          attribution: "  according to S1  ",
          support_span: "  the bridge inspection found the structure sound  ",
          sources: [
            {
              url: "https://example.com/bridge-inspection",
              title: "Bridge inspection",
              retrieved_at: "2026-10-01T10:00:00.000Z",
            },
          ],
        },
      ],
    });
    expect(stored.ok).toBe(true);
    if (!stored.ok) throw new Error("unreachable");
    const claim = stored.record.manifest.claims[0]!;
    expect(claim.modality).toBe("reported");
    expect(claim.attribution).toBe("according to S1");
    expect(claim.support_span).toBe("the bridge inspection found the structure sound");
    const reread = kbGetReportReceipt(seeded.reportId)!.manifest.claims[0]!;
    expect(reread.modality).toBe("reported");
    expect(reread.attribution).toBe("according to S1");
    expect(reread.support_span).toBe("the bridge inspection found the structure sound");
  });

  it("applies the shared optional-field helper rows for absent, blank, wrong-type, over-limit, and invalid-enum values", () => {
    const absent = normalizeReceiptInput({ claims: [{ claim: "x", sources: [] }] });
    expect(absent.ok).toBe(true);
    if (!absent.ok) throw new Error("unreachable");
    expect(absent.value.claims[0]).not.toHaveProperty("modality");
    expect(absent.value.claims[0]).not.toHaveProperty("attribution");
    expect(absent.value.claims[0]).not.toHaveProperty("support_span");

    const blank = normalizeReceiptInput({
      claims: [{ claim: "x", modality: "   ", attribution: "\t", support_span: " ", sources: [] }],
    });
    expect(blank.ok).toBe(true);
    if (!blank.ok) throw new Error("unreachable");
    expect(blank.value.claims[0]).not.toHaveProperty("modality");
    expect(blank.value.claims[0]).not.toHaveProperty("attribution");
    expect(blank.value.claims[0]).not.toHaveProperty("support_span");

    const wrongTypeRows: Array<[string, unknown, string]> = [
      ["modality", 1, "receipt.claims[0].modality"],
      ["attribution", [], "receipt.claims[0].attribution"],
      ["support_span", {}, "receipt.claims[0].support_span"],
    ];
    for (const [field, value, path] of wrongTypeRows) {
      const result = normalizeReceiptInput({ claims: [{ claim: "x", [field]: value, sources: [] }] });
      expect(result.ok, field).toBe(false);
      if (result.ok) throw new Error("unreachable");
      expect(result.error.code).toBe("invalid_input");
      expect(result.error.message).toContain(path);
    }

    const overLimitRows: Array<[string, number, number]> = [
      ["attribution", RECEIPT_LIMITS.attributionChars, 200],
      ["support_span", RECEIPT_LIMITS.supportSpanChars, 2000],
    ];
    for (const [field, limit, expectedLimit] of overLimitRows) {
      const result = normalizeReceiptInput({
        claims: [{ claim: "x", [field]: "a".repeat(limit + 1), sources: [] }],
      });
      expect(result.ok, field).toBe(false);
      if (result.ok) throw new Error("unreachable");
      expect(result.error.code).toBe("invalid_input");
      expect(result.error.message).toContain(`receipt.claims[0].${field}`);
      expect(result.error.message).toContain(String(expectedLimit));
    }

    const invalidEnum = normalizeReceiptInput({
      claims: [{ claim: "x", modality: "rumoured", sources: [] }],
    });
    expect(invalidEnum.ok).toBe(false);
    if (invalidEnum.ok) throw new Error("unreachable");
    expect(invalidEnum.error.code).toBe("invalid_input");
    expect(invalidEnum.error.message).toContain("receipt.claims[0].modality");
    expect(invalidEnum.error.message).toContain("asserted");
  });

  it("validates modality, attribution, and support_span in fixed order with exact fields", () => {
    const badModality = normalizeReceiptInput({
      claims: [
        {
          claim: "x",
          modality: "rumoured",
          attribution: "a".repeat(RECEIPT_LIMITS.attributionChars + 1),
          support_span: "s".repeat(RECEIPT_LIMITS.supportSpanChars + 1),
          sources: [],
        },
      ],
    });
    expect(badModality.ok).toBe(false);
    if (badModality.ok) throw new Error("unreachable");
    expect(badModality.error.message).toContain("receipt.claims[0].modality");
    expect(badModality.error.remediation).toContain("asserted");

    const badAttribution = normalizeReceiptInput({
      claims: [{ claim: "x", attribution: 7, support_span: [], sources: [] }],
    });
    expect(badAttribution.ok).toBe(false);
    if (badAttribution.ok) throw new Error("unreachable");
    expect(badAttribution.error.message).toContain("receipt.claims[0].attribution");
    expect(badAttribution.error.message).toContain("200");

    const longAttribution = normalizeReceiptInput({
      claims: [{ claim: "x", attribution: "a".repeat(RECEIPT_LIMITS.attributionChars + 1), sources: [] }],
    });
    expect(longAttribution.ok).toBe(false);

    const badSpan = normalizeReceiptInput({
      claims: [{ claim: "x", support_span: 9, sources: [] }],
    });
    expect(badSpan.ok).toBe(false);
    if (badSpan.ok) throw new Error("unreachable");
    expect(badSpan.error.message).toContain("receipt.claims[0].support_span");
    expect(badSpan.error.message).toContain("2000");

    const longSpan = normalizeReceiptInput({
      claims: [{ claim: "x", support_span: "s".repeat(RECEIPT_LIMITS.supportSpanChars + 1), sources: [] }],
    });
    expect(longSpan.ok).toBe(false);
    expect(RECEIPT_LIMITS.attributionChars).toBe(200);
    expect(RECEIPT_LIMITS.supportSpanChars).toBe(2000);
  });

  it("keeps the report template and skill aligned on preserved claim context fields", () => {
    const template = readFileSync(join(import.meta.dirname, "..", "skills", "infobroker", "references", "report-template.md"), "utf-8");
    const skill = readFileSync(join(import.meta.dirname, "..", "skills", "infobroker", "SKILL.md"), "utf-8");
    for (const field of ["modality", "attribution", "support_span"]) {
      expect(template).toContain(field);
      expect(skill).toContain(field);
    }
  });
});

// @implements REQ-134 verdict-mapping
// @implements REQ-134 confidence-bands
describe("receipt ledger vocabulary mapping (REQ-134)", () => {
  function claimRecord(claim: string, verdict: ClaimRecord["verdict"], confidence: number): ClaimRecord {
    return {
      id: `claim-${claim}`,
      claim_key: claim,
      claim,
      verdict,
      confidence,
      first_seen_at: "2026-10-01T10:00:00.000Z",
      updated_at: "2026-10-01T10:00:00.000Z",
      sources: [],
    };
  }

  function receiptClaim(
    claim: string,
    fields: { verdict?: string; confidence?: "High" | "Medium" | "Low" } = {},
  ): ReportReceiptClaim {
    return {
      claim,
      ...(fields.verdict !== undefined ? { verdict: fields.verdict } : {}),
      ...(fields.confidence !== undefined ? { confidence: fields.confidence } : {}),
      sources: [],
    };
  }

  it("maps every report verdict value to a ledger verdict", () => {
    const expected: Record<(typeof VERDICT_VALUES)[number], ClaimRecord["verdict"]> = {
      True: "confirmed",
      "Mostly True": "confirmed",
      "Half True": "contested",
      "Mostly False": "contested",
      False: "contested",
      Misleading: "contested",
      Mixture: "contested",
      Unverifiable: "unverified",
    };
    for (const verdict of VERDICT_VALUES) {
      expect(mapReportVerdictToLedger(verdict), verdict).toBe(expected[verdict]);
    }
    expect(mapReportVerdictToLedger("Confirmed")).toBe("confirmed");
    expect(mapReportVerdictToLedger(" CONTESTED ")).toBe("contested");
    expect(mapReportVerdictToLedger("unverified")).toBe("unverified");
    expect(mapReportVerdictToLedger("Probably")).toBeNull();
    expect(mapReportVerdictToLedger("")).toBeNull();
  });

  it("matches every confidence label across its band boundaries", () => {
    const table: Array<{ label: (typeof CONFIDENCE_VALUES)[number]; value: number; expected: boolean }> = [
      { label: "High", value: 1, expected: true },
      { label: "High", value: 0.9, expected: true },
      { label: "High", value: 0.8, expected: true },
      { label: "High", value: 0.799999, expected: false },
      { label: "High", value: 0.5, expected: false },
      { label: "Medium", value: 0.8, expected: false },
      { label: "Medium", value: 0.799999, expected: true },
      { label: "Medium", value: 0.5, expected: true },
      { label: "Medium", value: 0.499999, expected: false },
      { label: "Low", value: 0.499999, expected: true },
      { label: "Low", value: 0.5, expected: false },
      { label: "Low", value: 0, expected: true },
    ];
    for (const label of CONFIDENCE_VALUES) {
      expect(table.some((row) => row.label === label), label).toBe(true);
    }
    for (const row of table) {
      expect(receiptConfidenceMatchesLedger(row.label, row.value), `${row.label} ${row.value}`).toBe(row.expected);
    }
    for (const label of CONFIDENCE_VALUES) {
      for (const value of [1.01, -0.01, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(receiptConfidenceMatchesLedger(label, value), `${label} ${value}`).toBe(false);
      }
    }
    expect(
      receiptConfidenceMatchesLedger("Unknown" as "High" | "Medium" | "Low", 0.9),
    ).toBe(false);
  });

  it("counts mapped verdict and confidence matches and unknown or mismatched claims as unbacked", () => {
    const ledger = new Map<string, ClaimRecord>([
      ["matching claim", claimRecord("matching claim", "confirmed", 0.9)],
      ["high band", claimRecord("high band", "confirmed", 0.8)],
      ["medium band", claimRecord("medium band", "contested", 0.5)],
      ["low band", claimRecord("low band", "unverified", 0.495)],
      ["wrong verdict", claimRecord("wrong verdict", "confirmed", 0.9)],
      ["wrong band", claimRecord("wrong band", "confirmed", 0.9)],
      ["unknown verdict", claimRecord("unknown verdict", "confirmed", 0.9)],
    ]);
    const findClaim = (text: string): ClaimRecord | null => ledger.get(text) ?? null;
    const summary = verificationSummary(
      [
        receiptClaim("matching claim", { verdict: "True", confidence: "High" }),
        receiptClaim("high band", { verdict: "Mostly True", confidence: "High" }),
        receiptClaim("medium band", { verdict: "Half True", confidence: "Medium" }),
        receiptClaim("low band", { verdict: "Unverifiable", confidence: "Low" }),
        receiptClaim("wrong verdict", { verdict: "False" }),
        receiptClaim("wrong band", { confidence: "Low" }),
        receiptClaim("unknown verdict", { verdict: "Probably" }),
        receiptClaim("claim without ledger values"),
      ],
      findClaim,
    );
    expect(summary).toEqual({
      verdict_claims: 7,
      ledger_matches: 4,
      unbacked_claims: 3,
    });
  });
});

describe("receipt verification summary and response meta (REQ-134)", () => {
  it("counts verdict-bearing claims, ledger matches, and unbacked claims", () => {
    const seeded = seedReport();
    const claimText = "the bridge inspection found the structure sound";
    expect(
      kbRecordClaims([
        {
          claim: claimText,
          verdict: "confirmed",
          confidence: 0.9,
          sources: [
            { url: "https://example.com/bridge-inspection", title: "Bridge inspection", retrieved_at: "2026-10-01T10:00:00.000Z" },
          ],
        },
      ]),
    ).toBe(true);
    const source = { url: "https://example.com/bridge-inspection", title: "Bridge inspection" };
    const stored = kbPutReportReceipt(seeded.reportId, {
      claims: [
        { claim: claimText, verdict: "Confirmed", sources: [source] },
        { claim: claimText, verdict: "Confirmed", confidence: "High", sources: [source] },
        { claim: "unbacked claim", verdict: "False", sources: [source] },
        { claim: "claim without a verdict", sources: [source] },
      ],
    });
    expect(stored.ok).toBe(true);
    if (!stored.ok) throw new Error("unreachable");
    expect(stored.record.manifest.grade).toBeDefined();
    expect(kbFindClaimByText(claimText)?.verdict).toBe("confirmed");
    const verified = kbVerifyReport(seeded.reportId);
    expect(verified.ok).toBe(true);
    if (!verified.ok) throw new Error("unreachable");
    expect(verified.result.grade).toEqual(stored.record.manifest.grade);
    expect(verified.result.verification).toEqual({
      verdict_claims: 3,
      ledger_matches: 2,
      unbacked_claims: 1,
    });
  });

  it("returns grade and verification on ingest and verify_report responses", async () => {
    const iso = makeIsolatedConfig();
    await withServer({ env: iso.env }, async (call) => {
      const msg = await call("tools/call", {
        name: "infobroker_manage_kb",
        arguments: {
          action: "ingest",
          text: "A report body used to check the grade and verification summary.",
          title: "Verification summary report",
          source_url: "report://verification-summary-report",
          source_type: "report",
          save_to: "kb",
          receipt: {
            claims: [
              {
                claim: "a sourced claim",
                verdict: "True",
                confidence: "High",
                sources: [{ url: "https://example.com/source" }],
              },
              { claim: "an unbacked claim", verdict: "False", sources: [{ url: "https://example.com/source" }] },
            ],
          },
        },
      });
      const text = ((msg.result as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? "");
      expect(text.startsWith("[OK] "), text.slice(0, 160)).toBe(true);
      const body = JSON.parse(text.slice(5)) as {
        meta?: {
          report_id?: string;
          grade?: { structural: { pass: boolean; failed: string[] }; grounding: unknown };
          verification?: { verdict_claims: number; ledger_matches: number; unbacked_claims: number };
        };
      };
      expect(body.meta?.grade?.structural.pass).toBe(true);
      expect(body.meta?.grade?.grounding).toBeNull();
      expect(body.meta?.verification).toEqual({ verdict_claims: 2, ledger_matches: 0, unbacked_claims: 2 });
      expect(body.meta?.report_id).toBe("report://verification-summary-report");

      const verifyMsg = await call("tools/call", {
        name: "infobroker_manage_kb",
        arguments: {
          action: "verify_report",
          source_url: "report://verification-summary-report",
        },
      });
      const verifyText = ((verifyMsg.result as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? "");
      expect(verifyText.startsWith("[OK] "), verifyText.slice(0, 160)).toBe(true);
      const verifyBody = JSON.parse(verifyText.slice(5)) as {
        results?: Array<{
          grade?: { structural: { pass: boolean } };
          verification?: { verdict_claims: number; ledger_matches: number; unbacked_claims: number };
          sources?: {
            unverifiable: number;
            unverifiable_reasons?: Record<string, number>;
            details?: Array<{ unverifiable_reason?: string }>;
          };
        }>;
      };
      expect(verifyBody.results?.[0]?.grade?.structural.pass).toBe(true);
      expect(verifyBody.results?.[0]?.verification).toEqual({
        verdict_claims: 2,
        ledger_matches: 0,
        unbacked_claims: 2,
      });
      const reasons = verifyBody.results?.[0]?.sources?.unverifiable_reasons ?? {};
      const reasonSum = Object.values(reasons).reduce((sum, count) => sum + count, 0);
      expect(reasonSum).toBe(verifyBody.results?.[0]?.sources?.unverifiable ?? -1);
      expect(reasons).not.toHaveProperty("report_missing");
      for (const detail of verifyBody.results?.[0]?.sources?.details ?? []) {
        expect(reasons[detail.unverifiable_reason ?? ""]).toBeGreaterThan(0);
      }
    });
  });
});

// @implements REQ-060i reason-split
describe("receipt reason separation (CR-12)", () => {
  it("keeps claim-source, linked-source, and missing-report reasons separate", () => {
    const cached = (url: string) =>
      url === "https://doc-missing.example/a" || url === "https://report-doc-missing.example/b"
        ? { text: "cached document text", title: "Cached" }
        : null;
    const manifest = buildReceiptManifest({
      reportId: "report://reason-split",
      contentSha256: "a".repeat(64),
      ingestAt: "2026-12-27T00:00:00.000Z",
      cachedDocument: cached,
      claims: [
        {
          claim: "claim one",
          sources: [
            { url: "https://snippet.example/s", snippet: "snippet basis" },
            { url: "https://doc-missing.example/a", snippet: "doc basis" },
          ],
        },
      ],
      sources: [
        { url: "https://report-snippet.example/r", snippet: "report snippet" },
        { url: "https://report-doc-missing.example/b", snippet: "report doc" },
      ],
    });
    const result = verifyReceipt({
      manifest,
      reportText: null,
      cachedDocument: () => null,
    });
    expect(result.report).toBe("unverifiable");
    expect(result.state_reason).toBe("report_unverifiable");
    expect(result.sources.unverifiable).toBe(2);
    expect(result.sources.unverifiable_reasons).toEqual({ snippet_basis: 1, not_cached: 1 });
    const sourceReasonSum = Object.values(result.sources.unverifiable_reasons ?? {}).reduce((a, b) => a + b, 0);
    expect(sourceReasonSum).toBe(result.sources.unverifiable);
    expect(result.sources.details).toHaveLength(2);
    expect(result.sources.details[0]).toMatchObject({ unverifiable_reason: "snippet_basis" });
    expect(result.sources.details[1]).toMatchObject({ unverifiable_reason: "not_cached" });
    expect(result.report_sources?.unverifiable).toBe(4);
    expect(result.report_sources?.unverifiable_reasons).toEqual({ snippet_basis: 2, not_cached: 2 });
    const linkedReasonSum = Object.values(result.report_sources?.unverifiable_reasons ?? {}).reduce((a, b) => a + b, 0);
    expect(linkedReasonSum).toBe(result.report_sources?.unverifiable);
    expect(result.sources.unverifiable_reasons).not.toHaveProperty("report_missing");
  });
});
