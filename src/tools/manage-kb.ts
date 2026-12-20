// @implements REQ-060 REQ-060b REQ-060h REQ-060i REQ-083 REQ-110
// manage-kb.ts — the infobroker_manage_kb registration: input schema,
// description, annotations, handler, and the report disk writer.
import { writeFileSync, mkdirSync, existsSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { getConfig, resolveConfiguredPath } from "../config.js";
import { json, slugify } from "../tool-responses.js";
import { err } from "../error-envelope.js";
import { fetchPageForIngest } from "../fetch-handler.js";
import { isKbConfigured, kbSearchAsync, publicSearchResults, kbIngest, kbStats, kbDelete, kbList, kbGet, kbGetReportSources, resolveReportIdentity, resolveTextIdentity, resolveCollection, ingestDestinations, kbPutReportReceipt, kbVerifyReport, kbClaims, kbFindClaimByText, getKbLockError, sealReportBytes, generateKeyFile, verifyStoreKey, backupKeyFile, kbEncryptionStatus, rekeyStoreTo, resolveKeyFile } from "../kb.js";
import { verificationSummary } from "../kb-receipt.js";
import { KbStaleWriteError } from "../kb-store.js";
import { readKeyFile, type ResolvedKey } from "../kb-crypto.js";
import { normalizeReceiptInput, RECEIPT_LIMITS } from "../kb-receipt.js";
import { sanitizeErrorMessage } from "../lib/sanitize-error.js";
import { envelopeOutputSchema } from "../output-schema.js";
import { buildNoResultsMeta } from "../diagnostic-contract.js";
import type { ToolContext } from "../tool-registration.js";
const MANAGE_KB_INPUT = z.object({
      action: z.enum(["search", "ingest", "list", "get", "stats", "delete", "encryption", "claims", "verify_report"]).describe("Operation to perform"),
      operation: z.enum(["status", "generate_key", "verify", "backup", "rekey"]).optional().describe("Sub-operation for the 'encryption' action"),
      key_file: z.string().optional().describe("Path to a key file (generate_key writes here and refuses an existing path; rekey reads the target key from here). Never pass the secret itself — only a file path."),
      query: z.string().optional().describe("Search query (search action) or claim-text filter (claims action)"),
      text: z.string().optional().describe("Raw text to index (for ingest action)"),
      url: z.string().optional().describe("URL to fetch and index (for ingest action)"),
      title: z.string().optional().describe("Document/report title"),
      collection: z.string().optional().describe("Collection name; on search \"*\" scans all collections while keeping any source_type filter"),
      source_type: z.string().optional().describe("Source type (tag on ingest; filter on search/list)"),
      freshness_tier: z.string().optional().describe("Freshness tier tag on ingest (e.g. 'report', 'evergreen')"),
      last_updated: z.string().optional().describe("Source last-updated date to store (e.g. '2026-08-24'); auto-detected from fetched URLs when omitted"),
      save_to: z.enum(["kb", "disk", "both"]).optional().describe("Where to save (ingest action): kb, disk, or both. Default kb"),
      format: z.enum(["markdown", "text", "json"]).optional().default("markdown").describe("File format for disk save"),
      source_url: z.string().optional().describe("Source URL filter (get/delete/claims action), the report identity for verify_report, or identity for ingest"),
      max_results: z.number().min(1).max(50).optional().default(8).describe("Maximum results to return (search/claims action; 1-50, default 8)"),
      receipt: z
        .object({
          claims: z
            .array(
              z.object({
                claim: z.string(),
                grade: z.string().optional(),
                verdict: z.string().optional().describe("Fact-check verdict for this claim (for example True, Mostly True, Half True, Mostly False, False, Misleading, Unverifiable)"),
                confidence: z.enum(["High", "Medium", "Low"]).optional().describe("Report-level confidence for this claim"),
                likelihood: z.string().optional().describe("Calibrated likelihood term (for example almost certain, likely, roughly even chance, unlikely)"),
                modality: z.enum(["asserted", "reported", "speculative"]).optional().describe("Claim modality: asserted, reported, or speculative"),
                attribution: z.string().optional().describe("Attribution phrase for a non-asserted claim (trimmed, non-empty, at most 200 characters)"),
                support_span: z.string().optional().describe("Entailing source span copied from verify_claims (trimmed, non-empty, at most 2,000 characters)"),
                sources: z
                  .array(
                    z.object({
                      url: z.string(),
                      title: z.string().optional(),
                      retrieved_at: z.string().optional(),
                      snippet: z.string().max(RECEIPT_LIMITS.snippetChars).optional(),
                    })
                  )
                  .optional(),
              })
            )
            .optional(),
          sources: z
            .array(
              z.object({
                url: z.string(),
                title: z.string().optional(),
                retrieved_at: z.string().optional(),
                snippet: z.string().max(RECEIPT_LIMITS.snippetChars).optional(),
              })
            )
            .max(RECEIPT_LIMITS.reportSources)
            .optional()
            .describe("Report-level Source Register URLs, linked to the stored report (REQ-110)"),
          report: z
            .object({
              shape: z.string().optional().describe("Workflow shape that produced the report"),
              audience: z.string().optional().describe("Target audience profile"),
              methodology: z.string().optional().describe("Methodology and scope summary"),
              assumptions: z.array(z.string()).optional().describe("Key assumptions stated separately from evidence"),
              alternatives: z.array(z.string()).optional().describe("Alternative hypotheses or options considered"),
              gaps: z.array(z.string()).optional().describe("Questions left open"),
              supersedes: z.string().optional().describe("Report identity this revision supersedes"),
              revision: z.number().int().min(1).optional().describe("Report revision number"),
            })
            .optional()
            .describe("Optional report-level manifest metadata (REQ-114), stored with the receipt"),
        })
        .optional()
        .describe(
          "Optional verification receipt for a report ingest (REQ-110): claims with cited sources, report-level Source Register URLs, and optional report metadata (REQ-114). The server computes the report hash, per-source hashes, and the digest; any caller hashes or digest are ignored. Requires source_type 'report' and KB storage."
        ),
});

function kbStoreEmptyReason(): "empty_store" | "no_matches" {
  return kbStats().chunk_count === 0 ? "empty_store" : "no_matches";
}

function saveReportToDisk(title: string, text: string, format: string): string {
  const dir = resolveConfiguredPath(
    "kb.reports_dir",
    getConfig().kb?.reports_dir || "~/.local/share/infobroker/reports"
  );
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const ext = format === "json" ? "json" : "md";
  const date = new Date().toISOString().slice(0, 10);
  const fpath = join(dir, `${date}-${slugify(title)}.${ext}`);
  // Reports are the sensitive class: encrypt them at rest when encryption is
  // enabled (REQ-084), and always restrict permissions to the owner.
  const bytes = sealReportBytes(Buffer.from(text, "utf-8"));
  // REQ-084: the report body is the most sensitive output class; create it with
  // the restrictive mode rather than widening a default-umask file afterwards.
  writeFileSync(fpath, bytes, { mode: 0o600 });
  try {
    chmodSync(fpath, 0o600);
  } catch {
    // best effort
  }
  return fpath;
}

export function registerManageKb(ctx: ToolContext): void {
  ctx.instrumentTool(
    "infobroker_manage_kb",
    {
      title: "Knowledge Base",
      description: "Manage the local knowledge base: search cached content, ingest text or URLs, list/get/delete entries, view stats, read persisted claim records, and manage at-rest encryption. Use when you need to archive a generated report (ingest with source_type 'report' and save_to 'kb'), revisit stored content, or manage encryption keys. Do NOT use for fresh external search (use infobroker_search_web) or to fetch a new page (use infobroker_fetch_page). The delete action is destructive and cannot be undone; a lost encryption key makes the store unrecoverable by design. URL ingest dispatches the fetch chain, so it consumes that chain's quota, rate limits, and configured API keys. Parameter semantics: `action` selects the operation; `query` for search, `text`/`url` plus `title` and `collection` for ingest, `source_url` for get/delete, and `operation` with `key_file` for the encryption sub-actions; `source_type` and `freshness_tier` tag an ingest and filter search/list; on search, `collection: '*'` searches all collections while keeping the source_type filter, and a `source_type: 'report'` search without a collection uses the `reports` collection; `save_to` defaults to 'kb', `format` to 'markdown', `max_results` to 8; `last_updated` is auto-detected from fetched URLs when omitted; `receipt` attaches a claim-to-source manifest to a report ingest and `verify_report` rechecks it offline. Responses carry an [OK] or [ERROR] envelope: search/list/get return entries, stats returns counts, delete reports the chunks removed.",
      inputSchema: MANAGE_KB_INPUT,
      annotations: {
        destructiveHint: true,
        readOnlyHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      outputSchema: envelopeOutputSchema,
    },
    async (params: z.infer<typeof MANAGE_KB_INPUT>) => {
      if (!isKbConfigured()) {
        return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("system", "config_error", "Knowledge base not configured", "Add a kb section to config.json"))}` }] };
      }
      const action = params.action as "search" | "ingest" | "list" | "get" | "stats" | "delete" | "encryption" | "claims" | "verify_report";
      // The encryption action is the recovery surface: it must remain reachable
      // even when the store is locked so the user can verify a key, restore a
      // backup, or re-key. All other actions honor the lock.
      if (action !== "encryption") {
        const lock = getKbLockError();
        if (lock) {
          return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", lock.code, lock.message, lock.remediation))}` }] };
        }
      }
      try {
        if (action === "encryption") {
          const op = (params.operation as string) || "status";
          const keyFile = params.key_file as string | undefined;

          if (op === "status") {
            const status = kbEncryptionStatus();
            return { content: [{ type: "text" as const, text: `[OK] ${json({ status: "ok", provider: "knowledge_base", results: [status] })}` }] };
          }

          if (op === "generate_key") {
            if (!keyFile) {
              return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", "invalid_input", "key_file path is required for generate_key", "Provide a writeable key file path"))}` }] };
            }
            let existing = false;
            try {
              existing = existsSync(resolveKeyFile(keyFile));
            } catch {
              // An out-of-directory path is reported by generateKeyFile itself.
              existing = false;
            }
            if (existing) {
              return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", "invalid_input", `A key file already exists at that path`, "Choose a new key path, or move the existing file after backing it up"))}` }] };
            }
            const path = generateKeyFile(keyFile);
            const msg = json({ status: "ok", provider: "knowledge_base", results: [{ title: "key generated", url: `file://${path}`, snippet: `Key written to ${path}. Back it up now — without it the store is unrecoverable.` }] });
            return { content: [{ type: "text" as const, text: `[OK] ${msg}` }] };
          }

          if (op === "verify") {
            const ok = verifyStoreKey();
            const msg = json({ status: "ok", provider: "knowledge_base", results: [{ title: ok ? "key verified" : "key mismatch", url: "", snippet: ok ? "The configured key opens the store." : "The configured key does not open the store (or no key is configured / store is not encrypted). The store has not been modified." }] });
            return { content: [{ type: "text" as const, text: `[OK] ${msg}` }] };
          }

          if (op === "backup") {
            if (!keyFile) {
              return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", "invalid_input", "key_file path is required for backup (destination)", "Provide a backup file path; the active key is copied there"))}` }] };
            }
            const path = backupKeyFile(keyFile);
            if (!path) {
              return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", "invalid_input", "No file-based key to back up", "The active key source is not kb.encryption.key_file, so nothing was copied. Back up INFOBROKER_KB_KEY / INFOBROKER_KB_PASSPHRASE manually."))}` }] };
            }
            const msg = json({ status: "ok", provider: "knowledge_base", results: [{ title: "key backed up", url: `file://${path}`, snippet: `Key copied to ${path}. Keep this file somewhere safe and separate from the store.` }] });
            return { content: [{ type: "text" as const, text: `[OK] ${msg}` }] };
          }

          if (op === "rekey") {
            if (!keyFile) {
              return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", "invalid_input", "key_file path is required for rekey (new target key file)", "Generate a new key file first (generate_key), then pass its path here"))}` }] };
            }
            let target: ResolvedKey | null = null;
            try {
              // REQ-099: the rekey target key file is confined to the keys directory.
              target = { kind: "raw", dek: readKeyFile(resolveKeyFile(keyFile)) };
            } catch {
              target = null;
            }
            if (!target) {
              return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", "invalid_input", "Could not read the target key file", "Ensure the key file exists and contains a valid key"))}` }] };
            }
            const result = rekeyStoreTo(null, target);
            if (!result) {
              return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", "invalid_input", "Store is not encrypted or no source key is loaded", "Re-key requires an encrypted store and an active key"))}` }] };
            }
            const msg = json({ status: "ok", provider: "knowledge_base", results: [{ title: "re-keyed", url: "", snippet: "Store re-keyed to the new key file. Update kb.encryption.key_file in config.local.json to point at the new key, then reload." }] });
            return { content: [{ type: "text" as const, text: `[OK] ${msg}` }] };
          }

          return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", "invalid_input", `Unknown encryption operation "${op}"`, "Use one of: status, generate_key, verify, backup, rekey"))}` }] };
        }

        if (action === "search") {
          // REQ-065: explicit collection wins (including "*" for all); a
          // report-filtered search without a collection uses stored reports;
          // otherwise the configured default-collection rule applies.
          const requestedCollection = params.collection as string | undefined;
          const sourceTypeFilter = params.source_type as string | undefined;
          const collection =
            requestedCollection && requestedCollection.length > 0
              ? requestedCollection
              : sourceTypeFilter === "report"
                ? "reports"
                : resolveCollection(requestedCollection);
          // REQ-076b: the internal evidence field never reaches a client payload.
          const results = publicSearchResults(
            await kbSearchAsync(
              String(params.query ?? ""),
              Number(params.max_results),
              collection,
              sourceTypeFilter,
              { admissionFloor: getConfig().kb?.search_min_relevance ?? 0.22 }
            )
          );
          const meta = {
            collection,
            ...buildNoResultsMeta({
              empty: results.length === 0,
              reason: results.length === 0 ? kbStoreEmptyReason() : undefined,
            }),
          };
          return {
            content: [{
              type: "text" as const,
              text: `[OK] ${json({
                status: "ok",
                provider: "knowledge_base",
                results,
                meta,
              })}`,
            }],
          };
        }
        if (action === "list") {
          const entries = kbList(
            resolveCollection(params.collection as string | undefined),
            params.source_type as string | undefined
          );
          const meta = buildNoResultsMeta({
            empty: entries.length === 0,
            reason: entries.length === 0 ? kbStoreEmptyReason() : undefined,
          });
          return {
            content: [{
              type: "text" as const,
              text: `[OK] ${json({
                status: "ok",
                provider: "knowledge_base",
                results: entries,
                ...(Object.keys(meta).length > 0 ? { meta } : {}),
              })}`,
            }],
          };
        }
        if (action === "get") {
          const sourceUrl = params.source_url as string | undefined;
          if (!sourceUrl) {
            return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", "invalid_input", "source_url is required for get action", "Provide source_url (see list action for identities)"))}` }] };
          }
          const doc = kbGet(sourceUrl);
          if (!doc) {
            return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", "internal_error", `No document with source_url "${sourceUrl}"`, "Use list action to enumerate stored documents"))}` }] };
          }
          // REQ-110: a stored report exposes its linked Source Register URLs.
          const linkedSources = doc.source_type === "report" ? kbGetReportSources(sourceUrl) : [];
          return {
            content: [{
              type: "text" as const,
              text: `[OK] ${json({
                status: "ok",
                provider: "knowledge_base",
                results: [doc],
                ...(linkedSources.length > 0 ? { sources: linkedSources } : {}),
              })}`,
            }],
          };
        }
        if (action === "ingest") {
          const text = params.text as string | undefined;
          const url = params.url as string | undefined;
          if (!text && !url) {
            return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", "invalid_input", "At least one of text or url must be provided", "Provide text or url parameter"))}` }] };
          }
          let content = text || "";
          let sourceUpdatedAt = (params.last_updated as string) || undefined;
          if (url && !text) {
            const fetched = await fetchPageForIngest(url);
            if (fetched.startsWith("[ERROR]")) {
              return { content: [{ type: "text" as const, text: fetched }] };
            }
            const parsed = JSON.parse(fetched.slice(5));
            // REQ-097: a fetched URL that the policy flagged in flag mode was
            // returned by the fetch but must not be persisted by the ingest. The
            // policy note lives under `meta.content_policy` in the fetch envelope.
            if (parsed.meta?.content_policy?.flagged) {
              return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", "content_policy_flagged", "Fetched content was flagged by the content policy and was not stored", "Configure the content policy or ingest different content"))}` }] };
            }
            content = parsed.results?.[0]?.snippet || "";
            if (!sourceUpdatedAt && parsed.last_updated) {
              sourceUpdatedAt = parsed.last_updated;
            }
          }

          const title = (params.title as string) || url || "untitled";
          const sourceType = (params.source_type as string) || "explicit";
          const isReport = sourceType === "report";
          const collection = (params.collection as string) || (isReport ? "reports" : undefined);
          const freshnessTier = (params.freshness_tier as string) || (isReport ? "report" : undefined);
          const saveTo = (params.save_to as string) || getConfig().kb?.default_save_destination || "kb";

          // REQ-110: a receipt is report-only and needs the knowledge base. A
          // disk-only ingest cannot hold one, so it is refused before writing.
          const receipt = params.receipt;
          // Validate before the write: a rejected receipt must not leave a stored
          // report behind. The normalized value is what the store receives.
          let normalizedReceipt: Extract<ReturnType<typeof normalizeReceiptInput>, { ok: true }>["value"] | null = null;
          if (receipt !== undefined && receipt !== null) {
            if (!isReport) {
              return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", "invalid_input", "A verification receipt is only supported for source_type \"report\"", "Ingest the report with source_type: \"report\" or omit the receipt"))}` }] };
            }
            if (!ingestDestinations(saveTo).kb) {
              return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", "receipt_requires_kb", "A verification receipt requires knowledge-base storage", "Use save_to: \"kb\" (or \"both\"); a disk-only ingest has no stored report to verify"))}` }] };
            }
            const validated = normalizeReceiptInput(receipt);
            if (!validated.ok) {
              return {
                content: [
                  {
                    type: "text" as const,
                    text: `[ERROR] ${json(
                      err(
                        "knowledge_base",
                        validated.error.code,
                        validated.error.message,
                        validated.error.remediation ??
                          `Check the receipt bounds (${RECEIPT_LIMITS.claims} claims, ${RECEIPT_LIMITS.sourcesPerClaim} sources per claim, ${RECEIPT_LIMITS.claimChars} characters per claim, ${RECEIPT_LIMITS.urlChars} per URL, ${RECEIPT_LIMITS.snippetChars} per snippet) and store with save_to: "kb"`
                      )
                    )}`,
                  },
                ],
              };
            }
            normalizedReceipt = validated.value;
          }

          const dest = ingestDestinations(saveTo);
          // REQ-110: a report that lands in the knowledge base carries a receipt.
          // A disk-only report is unchanged: there is no stored receipt to verify.
          if (isReport && dest.kb && normalizedReceipt === null) {
            return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", "receipt_required", "A report ingested into the knowledge base requires a receipt", "Supply `receipt` with the report's claims and sources, or use save_to: \"disk\" for a disk-only ingest"))}` }] };
          }
          // REQ-060b: a fetched URL wins, then a caller-supplied identity, then a
          // stable synthesized identity. Without this, text-only ingest dropped
          // `source_url` and an anonymous document stored an empty identity, so
          // `list` showed one entry per chunk.
          const suppliedIdentity = (params.source_url as string | undefined) || url || undefined;
          let finalUrl = isReport
            ? resolveReportIdentity(title, suppliedIdentity)
            : (suppliedIdentity ?? resolveTextIdentity(title));
          let diskPath: string | undefined;
          if (dest.disk) {
            diskPath = saveReportToDisk(title, content, String(params.format || "markdown"));
            finalUrl = `file://${diskPath}`;
          }

          // REQ-083: a "disk" destination writes the report to a local file
          // *instead of* the knowledge base; "kb" and "both" index it.
          const existed = dest.kb && finalUrl ? kbGet(finalUrl) !== null : false;
          let count = 0;
          if (dest.kb) {
            try {
              count = kbIngest(
                content,
                title,
                finalUrl,
                "explicit",
                collection,
                sourceType,
                freshnessTier,
                sourceUpdatedAt
              );
            } catch (error) {
              if (error instanceof KbStaleWriteError) {
                return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", "kb_stale_write", error.message, "Another process wrote the knowledge base; reload the store and retry the ingest"))}` }] };
              }
              throw error;
            }
          }
          const snippet = dest.disk && !dest.kb
            ? `saved to disk${diskPath ? `: ${diskPath}` : ""}`
            : `${count} chunks ingested`;
          // REQ-110: the receipt is stored after the content lands, so the
          // content hash covers the canonical stored document. It was validated
          // above, so this write cannot fail on receipt bounds.
          let receiptMeta: Record<string, unknown> = {};
          if (normalizedReceipt !== null) {
            const stored = kbPutReportReceipt(finalUrl, normalizedReceipt);
            if (!stored.ok) {
              return {
                content: [
                  {
                    type: "text" as const,
                    text: `[ERROR] ${json(
                      err(
                        "knowledge_base",
                        stored.error.code,
                        stored.error.message,
                        stored.error.remediation ??
                          `Check the receipt bounds (${RECEIPT_LIMITS.claims} claims, ${RECEIPT_LIMITS.sourcesPerClaim} sources per claim, ${RECEIPT_LIMITS.claimChars} characters per claim, ${RECEIPT_LIMITS.urlChars} per URL, ${RECEIPT_LIMITS.snippetChars} per snippet) and store with save_to: "kb"`
                      )
                    )}`,
                  },
                ],
              };
            }
            receiptMeta = {
              receipt: {
                report_id: stored.record.report_id,
                digest_sha256: stored.record.manifest.digest_sha256,
                content_sha256: stored.record.manifest.content_sha256,
                claims: stored.record.manifest.claims.length,
              },
              // REQ-110: the linked-source count is the deduplicated union the
              // manifest stored, not the caller's raw input length.
              report_sources: stored.record.manifest.sources?.length ?? 0,
              ...(stored.record.manifest.grade ? { grade: stored.record.manifest.grade } : {}),
              verification: verificationSummary(stored.record.manifest.claims, kbFindClaimByText),
            };
          }
          const msg = json({
            status: "ok",
            provider: "knowledge_base",
            results: [{ title: dest.kb ? "ingested" : "saved", url: finalUrl, snippet }],
            meta: {
              chunks_ingested: count,
              ingest_result: existed ? "replaced" : "created",
              source_type: sourceType,
              freshness_tier: freshnessTier,
              saved_to: saveTo,
              ...(collection ? { collection } : {}),
              ...(diskPath ? { disk_path: diskPath } : {}),
              ...(isReport && dest.kb && finalUrl ? { report_id: finalUrl } : {}),
              ...receiptMeta,
            },
          });
          return { content: [{ type: "text" as const, text: `[OK] ${msg}` }] };
        }
        if (action === "claims") {
          // REQ-060h: the ledger is read-only, SQLite-only, and newest-first.
          const ledger = kbClaims({
            ...(params.query ? { query: String(params.query) } : {}),
            ...(params.source_url ? { source_url: String(params.source_url) } : {}),
            max_results: Number(params.max_results ?? 8),
          });
          if (!ledger) {
            return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", "config_error", "The knowledge base store is unavailable", "Check the store lock and encryption state, then reload"))}` }] };
          }
          return {
            content: [{
              type: "text" as const,
              text: `[OK] ${json({
                status: "ok",
                provider: "knowledge_base",
                results: ledger.claims,
                meta: {
                  truncated: ledger.truncated,
                  scanned: ledger.scanned,
                  ...buildNoResultsMeta({
                    empty: ledger.claims.length === 0,
                    reason:
                      ledger.claims.length === 0
                        ? ledger.scanned === 0
                          ? "empty_store"
                          : "no_matches"
                        : undefined,
                  }),
                },
              })}`,
            }],
          };
        }
        if (action === "verify_report") {
          // REQ-060i: read-only and offline. The receipt is compared against
          // the cached report and its cached sources; no provider is called.
          const sourceUrl = params.source_url as string | undefined;
          if (!sourceUrl) {
            return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", "invalid_input", "source_url is required for verify_report action", "Pass the stored report identity (for example report://<slug>) as source_url"))}` }] };
          }
          const verified = kbVerifyReport(sourceUrl);
          if (!verified.ok) {
            const remediation = verified.error.code === "receipt_not_found"
              ? "Ingest the report again with a receipt, or list reports to find one that carries a receipt"
              : "Report receipts require the SQLite knowledge base store";
            return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", verified.error.code, verified.error.message, remediation))}` }] };
          }
          return {
            content: [{
              type: "text" as const,
              text: `[OK] ${json({ status: "ok", provider: "knowledge_base", results: [verified.result], meta: { network: false } })}`,
            }],
          };
        }
        if (action === "stats") {
          const stats = kbStats();
          return { content: [{ type: "text" as const, text: `[OK] ${json({ status: "ok", provider: "knowledge_base", results: [stats] })}` }] };
        }
        const collection = params.collection as string | undefined;
        const sourceUrl = params.source_url as string | undefined;
        if (!collection && !sourceUrl) {
          return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", "invalid_input", "At least one of collection or source_url must be provided", "Provide a filter parameter"))}` }] };
        }
        const count = kbDelete(collection, sourceUrl);
        const msg = json({ status: "ok", provider: "knowledge_base", results: [{ title: "deleted", url: "", snippet: `${count} chunks removed` }], meta: { chunks_removed: count } });
        return { content: [{ type: "text" as const, text: `[OK] ${msg}` }] };
      } catch (e) {
        return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", "internal_error", sanitizeErrorMessage(e instanceof Error ? e.message : String(e)), "Check knowledge base configuration"))}` }] };
      }
    }
  );
}
