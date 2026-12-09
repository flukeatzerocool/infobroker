// @implements REQ-001 REQ-002 REQ-004 REQ-013 REQ-015 REQ-020 REQ-020a REQ-020b REQ-020c REQ-020d REQ-020e REQ-020f REQ-020h REQ-020i REQ-020m REQ-076a REQ-120a REQ-021 REQ-021a REQ-021b REQ-021c REQ-021d REQ-021e REQ-021f REQ-024 REQ-024a REQ-024b REQ-024c REQ-026 REQ-027 REQ-028 REQ-030 REQ-031 REQ-032 REQ-034 REQ-035 REQ-036 REQ-040 REQ-060 REQ-060a REQ-060b REQ-060c REQ-060d REQ-060e REQ-060f REQ-060g REQ-064 REQ-065 REQ-066 REQ-067 REQ-070 REQ-074 REQ-075 REQ-076 REQ-079 REQ-081 REQ-083 REQ-086 REQ-097 REQ-098 REQ-099 REQ-102 REQ-105 REQ-060i REQ-110 REQ-111 REQ-111a REQ-111b REQ-112 REQ-113
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { AnySchema, SchemaOutput } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { writeFileSync, mkdirSync, existsSync, readFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { tmpdir, homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { loadConfig, reloadConfig, getConfig, getDispatchChain, providerUsable, isOperational, classifyCredential, getUserConfigDrift, migrateUserConfigLayer, patchUserConfigLayer, rollbackUserConfigLayer, getStartupConfigIssue, getStartupMigration } from "./config.js";
import { configureAllProviders } from "./rate-limiter.js";
import { checkQuota, loadQuotaState, getQuotaStatePath } from "./quota.js";
import { resolveProvider, resetGenericProviderCache } from "./providers/index.js";
import { corroborate, UnusableProviderError } from "./corroborate.js";
import { inCooldown, cooldownRemainingMs, activeCooldowns, circuitState, resetCircuit } from "./cooldown.js";
import { recordTool, callLogTarget } from "./call-log.js";
import { sessionStats } from "./session-stats.js";
import { assertPublicUrl, assertHttpUrlProtocol, SsrRefusalError, UnresolvableHostError, UnsupportedProtocolError } from "./lib/url-guard.js";
import { initKb, isKbConfigured, kbSearch, publicSearchResults, kbIngest, kbStats, kbDelete, kbList, kbGet, kbGetReportSources, resolveReportIdentity, resolveTextIdentity, resolveCollection, ingestDestinations, autoIndex, flushKbWrites, stopKbMaintenance, getKbLockError, getKbEncryptionState, sealReportBytes, generateKeyFile, verifyStoreKey, backupKeyFile, kbEncryptionStatus, rekeyStoreTo, resolveKeyFile, kbRecordClaims, kbClaims, kbPutReportReceipt, kbVerifyReport } from "./kb.js";
import { KbStaleWriteError } from "./kb-store.js";
import { readKeyFile, type ResolvedKey } from "./kb-crypto.js";
import { normalizeReceiptInput, RECEIPT_LIMITS } from "./kb-receipt.js";
import { checkContent, disposition, policyMode, policyMeta } from "./content-policy.js";
import { audit } from "./audit-log.js";
import type { ProviderConfig, SearchResult } from "./types.js";
import { assembleHealthReport } from "./provider-health.js";
import { recordProviderError, providerHistory, providerSuccessRate } from "./provider-history.js";
import { assessProvider, selectActiveRows, keyPoolRow, type ProviderStatusInput, type ProviderAssessment } from "./provider-status.js";
import { maybeTruncate } from "./truncate.js";
import { capInputs, coerceStringArray, mergeItems, parseEnvelope } from "./batch.js";
import { settleBatch } from "./batch-run.js";
import { err, providerRemediation } from "./error-envelope.js";
import { toolErrorEnvelope } from "./tool-wrapper.js";
import { SEARCHABLE_TASK_TYPES } from "./task-type.js";
import { json, slugify, medianResponseBytes, latency } from "./tool-responses.js";
import { doWebSearch, fetchPageContent, detectPageDate, renderersForUrl } from "./search-handler.js";
import { compactMode, CITATION_REQUIRED_META_KEYS } from "./verbosity.js";
import { keyPoolStatus } from "./key-pool.js";
import { matchQuality, rankPassages } from "./rerank.js";
import { envelopeOutputSchema } from "./output-schema.js";
import { finalizeToolResult, mergeIgnoredParams, parseEnvelopeObject, rawRequestError, rawTextFromEnvelope } from "./structured-output.js";
import { derivePrivacy } from "./privacy.js";
import { detectDocumentDate } from "./datetime.js";
import { searchCitations } from "./cite.js";
import { stripHtml } from "./lib/html.js";
import { cacheHitPayload, shouldAutoIndex, shouldUseKbCache } from "./fetch-cache.js";
import { createToolMetrics } from "./tool-metrics.js";
import { sanitizeErrorMessage } from "./lib/sanitize-error.js";
import { advertisedSchemaBytes, type RegisteredTool } from "./tool-footprint.js";
import { withTimeout } from "./lib/timeout.js";
import { REPORT_AUDIENCES } from "./lib/direction.js";
import { buildProcessing, processingEntry } from "./processing.js";
import { extractStructured, extractLinks, isSameOrigin } from "./extract.js";
import { applyFactsToEnvelope, enrichStructuredFacts } from "./structured-fact.js";
import { failureTaxonomy, resolveFetchFallback, type FetchFailure } from "./fetch-fallback.js";
import { collectNotices, computeStateHealth, injectNotices } from "./state-health.js";
import { configureUpdateCheck } from "./update-check.js";

export { renderersForUrl };

const START_TIME = Date.now();
const toolMetrics = createToolMetrics();
const SPEC_REVIEW_TIME = Date.now();
const BUILD_VERSION = readPackageVersion();
// REQ-031a/REQ-021: the three tools whose provider fan-out can run for
// minutes carry a wall-clock budget; KB and configuration calls are local.
const BUDGETED_TOOLS = new Set(["infobroker_search_web", "infobroker_fetch_page", "infobroker_verify_claims"]);

function readPackageVersion(): string {
  try {
    const pkgPath = join(fileURLToPath(import.meta.url), "..", "..", "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf-8"));
    return pkg.version ?? "unknown";
  } catch {
    return "unknown";
  }
}
loadConfig();
configureAllProviders(getConfig());
loadQuotaState();

// REQ-113/REQ-105: record a degraded start or an automatic user-config
// migration before serving requests.
const startupIssue = getStartupConfigIssue();
if (startupIssue) audit("config_invalid_startup", startupIssue.code);
const startupMigration = getStartupMigration();
if (startupMigration) {
  audit("config_auto_migrate", `${startupMigration.changes.length} change(s); backup: ${startupMigration.backup ?? "none"}`);
}

// REQ-112: the check is opt-in and never blocks startup.
configureUpdateCheck(getConfig().state?.update_check === true, BUILD_VERSION);

startupHealthCheck();

function saveReportToDisk(title: string, text: string, format: string): string {
  const base = getConfig().kb?.reports_dir || join(homedir(), ".local", "share", "infobroker", "reports");
  const dir = base.startsWith("~/") ? join(homedir(), base.slice(2)) : base;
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

async function startupHealthCheck(): Promise<void> {
  const config = getConfig();
  const checks: Promise<void>[] = [];

  for (const [slug, provider] of Object.entries(config.providers)) {
    if (!provider.enabled) continue;
    const keyEnv = provider.auth_env;
    if (keyEnv && !process.env[keyEnv] && provider.tier === "keyed_http" && !provider.auth_optional) {
      console.error(`[infobroker] ${slug}: inactive (no_api_key)`);
      continue;
    }
    const urlEnv = provider.url_env;
    if (urlEnv && !process.env[urlEnv]) {
      console.error(`[infobroker] ${slug}: inactive (no_url)`);
      continue;
    }
    const p = resolveProvider(slug);
    if (!p) {
      console.error(`[infobroker] ${slug}: active (no health check available)`);
      continue;
    }
    checks.push(
      (async () => {
        try {
          const h = await p.health();
          console.error(`[infobroker] ${slug}: ${h.status} (${h.avgLatencyMs}ms)`);
        } catch {
          console.error(`[infobroker] ${slug}: inactive (health check failed)`);
        }
      })()
    );
  }

  await Promise.allSettled(checks);
}

// REQ-021b: the matched-passage envelope, shared by the fresh fetch, the
// source fallback, and a knowledge-base cache hit so the three shapes cannot
// drift apart (F-R4-C-5).
function passageEnvelope(input: {
  provider: string;
  url: string;
  question: string;
  passages: Array<{ text: string; score: number; index: number }>;
  meta: Record<string, unknown>;
  dateMeta?: Record<string, unknown>;
}): Record<string, unknown> {
  const dateMeta = input.dateMeta ?? {};
  const top = input.passages[0];
  return {
    status: "ok",
    provider: input.provider,
    url: input.url,
    question: input.question,
    extraction_mode: "content",
    results: [{ title: new URL(input.url).hostname, url: input.url, snippet: top.text, passages: input.passages, ...dateMeta }],
    snippets: input.passages.map((p) => ({ text: p.text, score: p.score, index: p.index })),
    // REQ-021b: alias the envelope's passages so a caller that reads `passages`
    // (the deep-search shape) sees the same ranked text as `snippets`.
    passages: input.passages.map((p) => ({ text: p.text, score: p.score, index: p.index })),
    top_score: top.score,
    ...dateMeta,
    meta: {
      ...input.meta,
      passages_returned: input.passages.length,
      match_quality: matchQuality(top.score, input.passages.length),
    },
  };
}

// REQ-021c: one mapping from detected evidence to response fields, so a
// publication date is never relabelled `last_updated` on any path (F-R4-C-2).
function dateMetaFrom(detected?: { date: string; source: string; confidence: string; kind: "modified" | "published" }): Record<string, string> {
  if (!detected) return {};
  return detected.kind === "modified"
    ? { last_updated: detected.date, date_source: detected.source, date_confidence: detected.confidence }
    : { published_date: detected.date, date_source: detected.source, date_confidence: detected.confidence };
}

// REQ-021b / F-R4-D-1: a question that matched no passage returns the full
// content with the same extraction metadata contract as one that matched, so
// the two modes cannot be told apart by which fields are missing. Both no-match
// returns call this builder; `question` and the note are omitted when the
// request carried no question (the fallback path also serves a plain fetch).
function fullContentEnvelope(input: {
  provider: string;
  url: string;
  question?: string;
  snippet: string;
  meta: Record<string, unknown>;
  dateMeta?: Record<string, unknown>;
  truncated?: { truncated: boolean; outputPath?: string };
}): Record<string, unknown> {
  const dateMeta = input.dateMeta ?? {};
  return {
    status: "ok",
    provider: input.provider,
    url: input.url,
    ...(input.question ? { question: input.question } : {}),
    extraction_mode: "full_content",
    results: [{ title: new URL(input.url).hostname, url: input.url, snippet: input.snippet, ...dateMeta }],
    ...(input.question ? { note: "No passage addressed the question; returning the full content instead." } : {}),
    ...dateMeta,
    meta: {
      ...input.meta,
      passages_returned: 0,
      match_quality: matchQuality(undefined, 0),
    },
    ...(input.truncated?.truncated
      ? {
          truncated: true,
          output_path: input.truncated.outputPath,
          truncation_hint: "Call fetch_page again with `question` to get the relevant passages instead of reading output_path.",
        }
      : {}),
  };
}

async function doFetchPage(
  url: string | string[],
  renderer?: string,
  maxLength?: number,
  question?: string,
  passageSize?: number,
  maxPassages?: number,
  detectDate?: boolean,
  crawl = false,
  extract = false,
  fresh = false
): Promise<string> {
  // REQ-021: accept a JSON-encoded array string as well as a real array. A
  // malformed URL batch is an input error, not a network-target refusal.
  const coercedUrl = coerceStringArray(url, { strictArraySyntax: true });
  if (coercedUrl.error) {
    return `[ERROR] ${json(err("system", "invalid_input", coercedUrl.error.message, coercedUrl.error.remediation))}`;
  }
  if (coercedUrl.values!.length > 1) {
    url = coercedUrl.values!;
  } else {
    url = coercedUrl.values![0];
  }
  if (Array.isArray(url)) {
    const urls = capInputs(url);
    // REQ-021: one failed or thrown URL is reported per input; it never
    // discards the sibling results.
    const envelopes = await settleBatch(
      urls,
      (u) => doFetchPage(u, renderer, maxLength, question, passageSize, maxPassages, detectDate, crawl, extract, fresh),
      (_u, e) =>
        `[ERROR] ${json(err("none", "internal_error", sanitizeErrorMessage(e instanceof Error ? e.message : String(e)), providerRemediation("Retry the URL individually to isolate the failure")))}`,
    );
    const merged = mergeItems(urls.map((u, i) => ({ query: u, envelope: envelopes[i] })));
    return merged.status === "ok" ? `[OK] ${json(merged)}` : `[ERROR] ${json(merged)}`;
  }

  // REQ-021h: a non-http(s) scheme is caller input, not a network-target
  // refusal. Name the local-read alternative instead of suggesting that the
  // caller relax the private-network guard.
  try {
    assertHttpUrlProtocol(url);
  } catch (e) {
    if (e instanceof UnsupportedProtocolError) {
      return `[ERROR] ${json(err("none", "invalid_input", `fetch_page only fetches http(s) URLs (received "${e.protocol}")`, "For a local file, use the read tool; fetch_page is for web pages only."))}`;
    }
    throw e;
  }

  const config = getConfig();
  const renderers = renderer ? [renderer] : getDispatchChain("content_fetch");
  const effectiveMax = maxLength ?? config.output.max_chars;
  const effectivePassageSize = passageSize ?? config.fetch?.passage_size;
  const effectiveMaxPassages = maxPassages ?? config.fetch?.max_passages;
  const effectiveDetectDate = detectDate ?? config.fetch?.detect_date ?? true;

  const allowPrivate = config.fetch?.allow_private_urls === true;
  try {
    assertPublicUrl(url, allowPrivate);
  } catch (e) {
    // REQ-098: refused network targets are recorded in the audit trail.
    audit("network_target_refused", Array.isArray(url) ? url.join(", ") : url);
    // REQ-021a: a distinct code distinguishes the safety refusal from a
    // malformed-URL or general fetch failure.
    return `[ERROR] ${json(err("none", "network_target_refused", sanitizeErrorMessage(e instanceof Error ? e.message : String(e)), `Set fetch.allow_private_urls=true to permit private targets`))}`;
  }

  // REQ-021: read a fresh knowledge-base copy before making an outbound call.
  // This cuts duplicate fetches across a session; stale entries fall through.
  // F-R4-C-5: a question is a request for the same URL, so it is served from
  // the copy too — the passages are ranked from the cached text instead of
  // being dropped from the cache path.
  if (!crawl && !extract && config.fetch?.cache?.kb_read !== false && isKbConfigured()) {
    const cached = kbGet(url);
    const maxAgeMs = (config.fetch?.cache?.kb_max_age_hours ?? 24) * 3_600_000;
    if (cached && shouldUseKbCache(cached, maxAgeMs, Date.now(), fresh)) {
      const cacheMeta = {
        query_time_ms: 0,
        fallback_used: false,
        cache: "hit",
        cache_age_ms: Date.now() - cached.ingested_at,
        // REQ-133: the copy came from the store, so it is cached content at the
        // tier it was stored under, not live retrieval.
        processing: buildProcessing([
          processingEntry({ url, served: "cache", freshness: cached.freshness_tier }),
        ]),
      };
      // REQ-021c: only a stored source update date exists on a cached copy, and
      // that is a modification date.
      const cacheDateMeta = cached.source_updated_at
        ? { last_updated: cached.source_updated_at, date_source: "knowledge_base", date_confidence: "medium" }
        : {};
      if (question) {
        const passages = rankPassages(cached.text, question, effectivePassageSize ?? 250, effectiveMaxPassages ?? 6);
        if (passages.length > 0) {
          return `[OK] ${json(passageEnvelope({
            provider: "knowledge_base",
            url,
            question,
            passages,
            meta: cacheMeta,
            dateMeta: cacheDateMeta,
          }))}`;
        }
        // REQ-021b: no passage addressed the question; return the cached full
        // content with the same metadata a fresh no-match would report.
        const cacheFull = cacheHitPayload(cached.text, effectiveMax);
        return `[OK] ${json(fullContentEnvelope({
          provider: "knowledge_base",
          url,
          question,
          snippet: cacheFull.snippet,
          meta: cacheMeta,
          dateMeta: cacheDateMeta,
          truncated: cacheFull,
        }))}`;
      }
      // REQ-004: reuse the same truncation path as a fresh fetch so a clipped
      // cached page still writes the full text, notes it in-band, and reports
      // output_path; a raw slice would hide the rest of the document.
      const cacheTrunc = cacheHitPayload(cached.text, effectiveMax);
      const dateMeta = cacheDateMeta;
      return `[OK] ${json({
        status: "ok",
        provider: "knowledge_base",
        results: [{ title: new URL(url).hostname, url, snippet: cacheTrunc.snippet, ...dateMeta }],
        ...dateMeta,
        meta: cacheMeta,
        ...(cacheTrunc.truncated
          ? {
              truncated: true,
              output_path: cacheTrunc.outputPath,
              truncation_hint: "Call fetch_page again with `question` to get the relevant passages instead of reading output_path.",
            }
          : {}),
      })}`;
    }
  }

  // REQ-021d: bounded same-origin crawl. Fetches the start page raw, discovers
  // same-origin links, and recurses within page-count and depth caps, applying
  // the SSRF guard (REQ-021a) on every hop via the native_fetch path.
  if (crawl) {
    const maxPages = config.fetch?.crawl_max_pages ?? 10;
    const maxDepth = config.fetch?.crawl_max_depth ?? 2;
    const pages: Array<{
      url: string;
      depth: number;
      title: string;
      snippet: string;
      truncated?: boolean;
      output_path?: string;
      last_updated?: string;
      published_date?: string;
      date_source?: string;
      date_confidence?: string;
    }> = [];
    const visited = new Set<string>();
    const queue: Array<{ url: string; depth: number }> = [{ url, depth: 0 }];
    let policyFlags = 0;
    // REQ-021d: the page cap bounds outbound attempts, not returned pages. A
    // refused hop, a 404, or a policy refusal consumes budget, so a page full
    // of dead links cannot multiply requests.
    let attempts = 0;
    while (queue.length > 0 && attempts < maxPages) {
      const cur = queue.shift()!;
      if (visited.has(cur.url) || cur.depth > maxDepth) continue;
      visited.add(cur.url);
      attempts++;
      let fetched;
      try {
        // REQ-004: the renderer layer is left uncapped so the stripped page text
        // below is the only thing bounded — one clipped page, one full-text file.
        fetched = await fetchPageContent(cur.url, ["native_fetch"], Number.MAX_SAFE_INTEGER, allowPrivate, false);
      } catch (e) {
        // REQ-021a/021d: a refused crawl hop is skipped, not listed;
        // REQ-098: the refusal is recorded in the audit trail.
        if (e instanceof SsrRefusalError) {
          audit("network_target_refused", cur.url);
          continue;
        }
        throw e;
      }
      if (fetched === null) continue;
      const text = stripHtml(fetched.content);
      // REQ-097: crawled pages pass the content policy per hop.
      const policy = await checkContent(text, cur.url);
      const disp = disposition(policy.flagged);
      if (disp === "refuse") continue;
      if (policy.flagged) policyFlags++;
      // REQ-004: a clipped page reports its own truncation and full-text path.
      const pageText = maybeTruncate(text, effectiveMax);
      // REQ-021c crawl-date: the raw HTML is already in hand, so the page's
      // document date costs no extra request. Header evidence is unavailable on
      // this path because the renderer layer returns a body only (D-121).
      const pageDate = effectiveDetectDate ? detectDocumentDate(fetched.content.slice(0, 200000)) : undefined;
      pages.push({
        url: cur.url,
        depth: cur.depth,
        title: new URL(cur.url).hostname,
        snippet: pageText.text,
        ...dateMetaFrom(pageDate),
        ...(pageText.truncated ? { truncated: true, output_path: pageText.outputPath } : {}),
      });
      if (disp === "store") {
        autoIndex(
          [{
            title: new URL(cur.url).hostname,
            url: cur.url,
            snippet: text.slice(0, 4000),
            ...(pageDate && pageDate.kind === "modified" ? { source_updated_at: pageDate.date } : {}),
          }],
          "native_fetch",
          undefined,
          "crawl"
        );
      }
      if (cur.depth < maxDepth) {
        for (const link of extractLinks(fetched.content, cur.url)) {
          if (!visited.has(link) && isSameOrigin(link, url)) {
            queue.push({ url: link, depth: cur.depth + 1 });
          }
        }
      }
    }
    const truncatedPages = pages.filter((page) => page.truncated).length;
    return `[OK] ${json({
      status: "ok",
      provider: "native_fetch",
      results: pages,
      ...(truncatedPages > 0
        ? {
            truncated: true,
            truncation_hint:
              "One or more crawled pages were clipped; read the `output_path` on each clipped page for its full text.",
          }
        : {}),
      meta: {
        query_time_ms: 0,
        fallback_used: false,
        pages: pages.length,
        attempts,
        max_pages: maxPages,
        max_depth: maxDepth,
        ...(truncatedPages > 0 ? { truncated_pages: truncatedPages } : {}),
        ...(policyMeta(policyFlags, policyMode()) ?? {}),
      },
    })}`;
  }

  // REQ-021e: structured-metadata extraction — returns JSON-LD, OpenGraph, and
  // microdata alongside the page content. Uses the raw native_fetch render so
  // the embedded metadata is still present.
  if (extract) {
    let fetched;
    const extractFailures: FetchFailure[] = [];
    try {
      fetched = await fetchPageContent(url, ["native_fetch"], Number.MAX_SAFE_INTEGER, allowPrivate, false, (f) =>
        extractFailures.push(f)
      );
    } catch (e) {
      if (e instanceof SsrRefusalError) {
        audit("network_target_refused", url);
        return `[ERROR] ${json(err("none", "network_target_refused", sanitizeErrorMessage(e.message), `Set fetch.allow_private_urls=true to permit private targets`))}`;
      }
      throw e;
    }
    if (fetched === null) {
      // REQ-002 / REQ-021h: distinguish a paywall/anti-bot block from a
      // connectivity failure instead of always blaming the network.
      const taxonomy = failureTaxonomy(extractFailures);
      return `[ERROR] ${json(
        err("none", taxonomy.code, `${taxonomy.message}: ${url}`, providerRemediation(taxonomy.remediation), {
          failures: extractFailures,
          ...(taxonomy.cause ? { cause: taxonomy.cause } : {}),
          ...(taxonomy.retry_after_ms !== undefined ? { retry_after_ms: taxonomy.retry_after_ms } : {}),
        })
      )}`;
    }
    // REQ-097: the strictest mode refuses flagged content to the caller.
    const policy = await checkContent(fetched.content, url);
    if (disposition(policy.flagged) === "refuse") {
      return `[ERROR] ${json(err("none", "content_policy_flagged", `Content at ${url} was refused by the content policy (${policy.reason})`, "Configure the content policy or retry with a different source"))}`;
    }
    const structured = extractStructured(fetched.content);
    const hasData = structured.jsonld.length > 0 || structured.microdata.length > 0 || Object.keys(structured.open_graph).length > 0;
    // REQ-004: the returned text is bounded once, and a clipped page names its
    // full-text file.
    const extractText = maybeTruncate(stripHtml(fetched.content), effectiveMax);
    // REQ-021c extract-date: the raw HTML is already in hand, so the document
    // date costs no extra request (header evidence is unavailable here, D-121).
    const extractDate = effectiveDetectDate ? detectDocumentDate(fetched.content.slice(0, 200000)) : undefined;
    const extractDateMeta = dateMetaFrom(extractDate);
    return `[OK] ${json({
      status: "ok",
      provider: fetched.slug,
      url,
      extraction_mode: "structured",
      results: [{
        title: new URL(url).hostname,
        url,
        snippet: extractText.text,
        ...extractDateMeta,
      }],
      extracted: structured,
      ...extractDateMeta,
      ...(hasData ? {} : { note: "No structured metadata found on this page." }),
      meta: {
        query_time_ms: fetched.elapsed,
        fallback_used: false,
        ...(policyMeta(policy.flagged ? 1 : 0, policyMode()) ?? {}),
      },
      ...(extractText.truncated
        ? {
            truncated: true,
            output_path: extractText.outputPath,
            truncation_hint:
              "Call fetch_page again with `question` to get the relevant passages instead of reading output_path.",
          }
        : {}),
    })}`;
  }

  let fetched;
  const failures: FetchFailure[] = [];
  try {
    fetched = await fetchPageContent(url, renderersForUrl(url, renderers), effectiveMax, allowPrivate, true, (failure) =>
      failures.push(failure)
    );
  } catch (e) {
    if (e instanceof UnresolvableHostError) {
      audit("network_target_unresolved", url);
      return `[ERROR] ${json(err("none", "network_error", sanitizeErrorMessage(e.message), e.retryable ? "The resolver failed temporarily; retry shortly" : "Check the URL host for a typo, then retry"))}`;
    }
    if (e instanceof SsrRefusalError) {
      audit("network_target_refused", url);
      return `[ERROR] ${json(err("none", "network_target_refused", sanitizeErrorMessage(e.message), `Set fetch.allow_private_urls=true to permit private targets`))}`;
    }
    throw e;
  }
  if (fetched === null) {
    // REQ-021h: a DOI/snapshot fallback is only meaningful for the ordinary
    // page/question path; crawl and structured-extraction keep their contract.
    const fallback =
      crawl || extract
        ? null
        : await resolveFetchFallback(url, async (target, targetRenderers) => {
            // REQ-021a: the fallback target (an open-access or archived copy) is
            // not the URL the entry guard saw. A refusal here degrades to the
            // metadata branch instead of failing the request, because a
            // metadata-only fallback must still return the bibliographic record
            // (REQ-021h).
            try {
              return await fetchPageContent(target, targetRenderers, effectiveMax, allowPrivate, true, (failure) =>
                failures.push(failure)
              );
            } catch (e) {
              if (e instanceof SsrRefusalError) {
                audit("network_target_refused", target);
                return null;
              }
              throw e;
            }
          });

    if (fallback?.kind === "metadata") {
      const record = fallback.record;
      return `[OK] ${json({
        status: "ok",
        provider: "crossref",
        url,
        extraction_mode: "metadata",
        results: [
          {
            title: record.title,
            url,
            snippet:
              record.abstract ||
              [record.venue, record.year].filter(Boolean).join(" · ") ||
              record.doi,
            ...(record.authors ? { authors: record.authors } : {}),
            ...(record.venue ? { venue: record.venue } : {}),
            ...(record.year ? { published_date: record.year } : {}),
            doi: record.doi,
            ...(record.abstract ? { abstract: record.abstract } : {}),
          },
        ],
        note: "Full text unavailable (paywalled or access-restricted); returning bibliographic metadata.",
        meta: {
          fallback_used: true,
          fallback_kind: "metadata",
          doi: record.doi,
          ...(record.oa_url ? { oa_url: record.oa_url } : {}),
          ...(record.oa_status ? { oa_status: record.oa_status } : {}),
        },
      })}`;
    }

    if (fallback?.kind === "content") {
      const fallbackContent = fallback.fetched.content;
      // REQ-097: fallback content still passes the content policy.
      const fallbackPolicy = await checkContent(fallbackContent, url);
      const fallbackDisp = disposition(fallbackPolicy.flagged);
      if (fallbackDisp === "refuse") {
        return `[ERROR] ${json(err("none", "content_policy_flagged", `Content at ${url} was refused by the content policy (${fallbackPolicy.reason})`, "Configure the content policy or retry with a different source"))}`;
      }
      if (fallbackDisp === "store") {
        autoIndex(
          [{ title: new URL(url).hostname, url, snippet: fallbackContent }],
          fallback.fetched.slug,
          undefined,
          "fetch_page"
        );
      }
      if (question) {
        const passages = rankPassages(
          fallbackContent,
          question,
          effectivePassageSize ?? 250,
          effectiveMaxPassages ?? 6
        );
        if (passages.length > 0) {
          return `[OK] ${json(passageEnvelope({
            provider: fallback.fetched.slug,
            url,
            question,
            passages,
            meta: {
              query_time_ms: fallback.fetched.elapsed,
              fallback_used: true,
              fallback_kind: fallback.fallback_kind,
              fallback_url: fallback.fetched_url,
              ...(policyMeta(fallbackPolicy.flagged ? 1 : 0, policyMode()) ?? {}),
            },
          }))}`;
        }
      }
      const truncatedFallback = maybeTruncate(fallbackContent, effectiveMax);
      return `[OK] ${json(fullContentEnvelope({
        provider: fallback.fetched.slug,
        url,
        question,
        snippet: truncatedFallback.text,
        meta: {
          query_time_ms: fallback.fetched.elapsed,
          fallback_used: true,
          fallback_kind: fallback.fallback_kind,
          fallback_url: fallback.fetched_url,
          ...(policyMeta(fallbackPolicy.flagged ? 1 : 0, policyMode()) ?? {}),
        },
        truncated: truncatedFallback,
      }))}`;
    }

    const taxonomy = failureTaxonomy(failures);
    return `[ERROR] ${json(
      err("none", taxonomy.code, `${taxonomy.message}: ${url}`, taxonomy.remediation, {
        failures,
        ...(taxonomy.cause ? { cause: taxonomy.cause } : {}),
        ...(taxonomy.retry_after_ms !== undefined ? { retry_after_ms: taxonomy.retry_after_ms } : {}),
      })
    )}`;
  }
  const { slug, content, truncated, elapsed } = fetched;

  // REQ-021g/REQ-021h: a reader body that is an upstream error page is not the
  // requested resource. It is never cached, and the caller gets a fetch error.
  if (!shouldAutoIndex(content)) {
    return `[ERROR] ${json(err(slug, "fetch_error_page", `The page at ${url} returned an error page instead of content`, "Retry later, or use a different source for this URL"))}`;
  }

  // REQ-097: assess before storing; block mode refuses the caller, flag mode
  // returns the content but never stores it.
  const policy = await checkContent(content, url);
  const disp = disposition(policy.flagged);
  if (disp === "refuse") {
    return `[ERROR] ${json(err("none", "content_policy_flagged", `Content at ${url} was refused by the content policy (${policy.reason})`, "Configure the content policy or retry with a different source"))}`;
  }
  const policyNote = policyMeta(policy.flagged ? 1 : 0, policyMode());

  const pageDate = effectiveDetectDate ? await detectPageDate(url, allowPrivate) : undefined;
  // REQ-021c: a modification timestamp answers "when was this last updated"; a
  // publication timestamp does not, so it is reported as `published_date`
  // instead of being relabelled (F-R4-C-2).
  const dateMeta = dateMetaFrom(pageDate);

  if (disp === "store") {
    // REQ-060: only a modification date is a source "last updated" date; a
    // publication date is omitted rather than stored as one.
    autoIndex([{ title: new URL(url).hostname, url, snippet: content, ...(pageDate && pageDate.kind === "modified" ? { source_updated_at: pageDate.date } : {}) }], slug, undefined, "fetch_page");
  }

  if (question) {
    const passages = rankPassages(content, question, effectivePassageSize ?? 250, effectiveMaxPassages ?? 6);
    if (passages.length > 0) {
      return `[OK] ${json(passageEnvelope({
        provider: slug,
        url,
        question,
        passages,
        meta: {
          query_time_ms: elapsed,
          fallback_used: false,
          ...(policyNote ?? {}),
        },
        dateMeta,
      }))}`;
    }
    return `[OK] ${json(fullContentEnvelope({
      provider: slug,
      url,
      question,
      snippet: truncated.text,
      meta: {
        query_time_ms: elapsed,
        fallback_used: false,
        ...(policyNote ?? {}),
      },
      dateMeta,
      truncated,
    }))}`;
  }

  return `[OK] ${json({
    status: "ok",
    provider: slug,
    url,
    // REQ-021j: raw mode spreads this envelope into `structuredContent`, so a
    // plain fetch must already name its extraction mode and passage count.
    extraction_mode: "content",
    results: [{
      title: new URL(url).hostname,
      url,
      snippet: truncated.text,
      ...dateMeta,
    }],
    ...dateMeta,
    meta: {
      query_time_ms: elapsed,
      fallback_used: false,
      passages_returned: 0,
      match_quality: matchQuality(undefined, 0),
      processing: buildProcessing([processingEntry({ url, truncated: truncated.truncated })]),
      ...(policyNote ?? {}),
    },
    ...(truncated.truncated ? { truncated: true, output_path: truncated.outputPath, truncation_hint: "Call fetch_page again with `question` to get the relevant passages instead of reading output_path." } : {}),
  })}`;
}

// REQ-011/REQ-104/REQ-013/REQ-024a: one assessment, built from the same
// credential classification dispatch uses, so the list, the spec counts, and
// the active filter cannot disagree about a missing or exhausted credential.
function providerStatusInput(slug: string, p: ProviderConfig): ProviderStatusInput {
  const config = getConfig();
  const quota = checkQuota(slug, p.rate_limit);
  return {
    enabled: p.enabled,
    urlPresent: !p.url_env || Boolean(process.env[p.url_env]),
    credential: classifyCredential(slug, p),
    quotaExhausted: quota.exhausted,
    quotaWarning: quota.warning,
    avgLatencyMs: latency.avg(slug) || undefined,
    degradedLatencyMs: p.degraded_latency_ms ?? config.output.degraded_latency_ms,
    cooldownMs: inCooldown(slug) ? cooldownRemainingMs(slug) : undefined,
  };
}

function providerAssessment(slug: string, p: ProviderConfig): ProviderAssessment {
  return assessProvider(providerStatusInput(slug, p));
}

/** Non-secret host of a generic provider's endpoint, for diagnostics only. */
function endpointHost(endpoint?: string): string | undefined {
  if (!endpoint) return undefined;
  try {
    return new URL(endpoint).hostname;
  } catch {
    return undefined;
  }
}

function doListProviders(filter?: string): string {
  const config = getConfig();
  const entries = Object.entries(config.providers);

  // REQ-024a: supported task types per provider, derived from the dispatch table.
  const taskTypesBySlug: Record<string, string[]> = {};
  for (const [taskType, chain] of Object.entries(config.dispatch)) {
    for (const slug of chain) (taskTypesBySlug[slug] ??= []).push(taskType);
  }

  const rows = entries.map(([slug, p]) => {
    const quota = checkQuota(slug, p.rate_limit);
    const cooldownRemaining = inCooldown(slug) ? cooldownRemainingMs(slug) : undefined;
    // REQ-104: report pool health (index + availability), never key material.
    const keyPool = keyPoolRow(keyPoolStatus(slug));
    // REQ-013/REQ-024a: one assessment yields both the reported status and the
    // reason, so the active filter selects exactly the rows it reports active.
    const assessment = providerAssessment(slug, p);
    // REQ-024a: native_fetch is an inline tool-handler fallback, not a
    // standalone provider module — marked so it is excluded from provider counts.
    const inlineFallback = slug === "native_fetch";
    return {
      slug,
      tier: p.tier,
      capabilities: p.capabilities,
      task_types: taskTypesBySlug[slug] ?? [],
      ...(p.tier === "generic_http"
        ? {
            endpoint_host: endpointHost(p.endpoint),
            results_path: p.results_path ?? null,
          }
        : {}),
      rate_limit: p.rate_limit,
      enabled: p.enabled,
      status: assessment.status,
      ...(inlineFallback ? { inline_fallback: true } : {}),
      ...(assessment.inactive_reason ? { inactive_reason: assessment.inactive_reason } : {}),
      ...(cooldownRemaining !== undefined ? { cooldown_remaining_ms: cooldownRemaining } : {}),
      ...(keyPool ? { key_pool: keyPool } : {}),
      quota_used: quota.daily.used,
      quota_remaining: quota.daily.remaining,
      quota_warning: quota.warning,
      quota_exhausted: quota.exhausted,
      priority: p.priority,
      // REQ-129: report the derived privacy posture for every listed provider.
      privacy: derivePrivacy(p),
    };
  });

  return `[OK] ${json({
    status: "ok",
    provider: "system",
    results: filter === "active" ? selectActiveRows(rows) : rows,
  })}`;
}

// REQ-111b: the pool action reports circuit, latency, success, and credential
// state in one place. `probe` stays a live health check (quota-consuming) and
// `reset` clears circuit state; neither exposes credential material.
function doProviderPool(provider?: string): string {
  const config = getConfig();
  const slugs = provider ? [provider] : Object.keys(config.providers);
  const results = slugs
    .filter((slug) => config.providers[slug])
    .map((slug) => ({
      provider: slug,
      circuit: circuitState(slug),
      cooldown_remaining_ms: cooldownRemainingMs(slug),
      success_rate: Number(providerSuccessRate(slug).toFixed(3)),
      p95_ms: Math.round(latency.p95(slug)),
      key_pool: keyPoolRow(keyPoolStatus(slug)) ?? [],
    }));
  if (provider && results.length === 0) {
    return `[ERROR] ${json(err(provider, "invalid_input", `Provider "${provider}" not found in config`, "Use the list action to see providers"))}`;
  }
  return `[OK] ${json({ status: "ok", provider: "system", results })}`;
}

function doProviderReset(provider?: string): string {
  resetCircuit(provider);
  audit("provider_circuit_reset", provider ?? "all");
  return `[OK] ${json({
    status: "ok",
    provider: "system",
    results: [{ title: "circuit reset", url: "", snippet: provider ? `Cleared circuit state for ${provider}.` : "Cleared circuit state for every provider." }],
  })}`;
}

async function doProviderHealth(providerSlug: string): Promise<string> {
  const config = getConfig();
  const p = config.providers[providerSlug];
  if (!p) {
    return `[ERROR] ${json(err(providerSlug, "invalid_input", `Provider "${providerSlug}" not found in config`, "Use the providers tool (action list) to see available providers"))}`;
  }

  const quota = checkQuota(providerSlug, p.rate_limit);
  const registeredProvider = resolveProvider(providerSlug);
  // REQ-024b: probe eligibility is one decision — the provider can operate
  // (the same truth table dispatch and the list use) and has a probe target.
  // A disabled provider, or an inline fallback with no target, is never probed.
  const probeEligible = isOperational({
    enabled: p.enabled,
    urlPresent: !p.url_env || Boolean(process.env[p.url_env]),
    credential: classifyCredential(providerSlug, p),
  }) && Boolean(registeredProvider);

  let probeStatus: "active" | "degraded" | "inactive" | undefined;
  let probeLatencyMs: number | undefined;
  if (probeEligible && registeredProvider) {
    try {
      const h = await registeredProvider.health();
      probeStatus = h.status as "active" | "degraded" | "inactive";
      probeLatencyMs = h.avgLatencyMs;
      // REQ-024b: the live probe must not overwrite the recorded last-success
      // timestamp — last_success reflects operational history, not this probe.
    } catch (e) {
      recordProviderError(providerSlug, e instanceof Error ? e.message : String(e));
      probeStatus = "degraded";
    }
  }

  // REQ-036: report the server's bounded time-window latency when a local
  // history exists, falling back to the provider's own live measurement.
  const historyLatency = latency.avg(providerSlug);
  const avgLatencyMs = probeEligible ? (historyLatency || probeLatencyMs) : (historyLatency || 0);

  // REQ-013/REQ-024b: the health action reports through the same assessment the
  // list and spec actions use, supplying the probe result it just observed.
  const assessment = assessProvider({
    ...providerStatusInput(providerSlug, p),
    probeStatus,
    avgLatencyMs: probeEligible ? avgLatencyMs : latency.avg(providerSlug) || undefined,
  });

  const report = assembleHealthReport({
    slug: providerSlug,
    tier: p.tier,
    capabilities: p.capabilities,
    assessment,
    quota,
    avgLatencyMs,
    authOk: providerUsable(providerSlug, config),
    history: providerHistory(providerSlug),
    cooldownRemainingMs: inCooldown(providerSlug) ? cooldownRemainingMs(providerSlug) : undefined,
  });

  return `[OK] ${json({
    status: "ok",
    provider: providerSlug,
    results: [report],
  })}`;
}

function doSpecHealth(): string {
  const config = getConfig();
  // REQ-024c: provider counts exclude inline renderer fallbacks (REQ-024a), and
  // distinguish enabled providers from those whose assessed status is active.
  const providers = Object.entries(config.providers).filter(([slug]) => slug !== "native_fetch");
  const enabledCount = providers.filter(([, p]) => p.enabled).length;
  const activeCount = providers.filter(([slug, p]) => providerAssessment(slug, p).status === "active").length;
  const kbStatsData = isKbConfigured() ? kbStats() : null;

  const toolCount = Object.keys((server as any)._registeredTools).length;

  const registered = (server as any)._registeredTools as Record<string, RegisteredTool> | undefined;
  const toolSchemaBytes = advertisedSchemaBytes(registered);

  return `[OK] ${json({
    status: "ok",
    provider: "system",
    results: [{
      build_version: BUILD_VERSION,
      provider_count: providers.length,
      enabled_provider_count: enabledCount,
      active_provider_count: activeCount,
      tool_count: toolCount,
      token_footprint: {
        tool_schema_bytes: toolSchemaBytes,
        tool_schema_tokens: Math.ceil(toolSchemaBytes / 4),
        median_response_bytes: medianResponseBytes(),
        median_response_tokens: Math.ceil(medianResponseBytes() / 4),
      },
      kb: kbStatsData ? {
        chunk_count: kbStatsData.chunk_count,
        collections: kbStatsData.collections,
        freshness_tiers: kbStatsData.freshness_tiers,
        last_ingestion: kbStatsData.last_ingestion,
      } : undefined,
      uptime_seconds: Math.floor((Date.now() - START_TIME) / 1000),
      total_requests_served: toolMetrics.totalCalls(),
      tool_metrics: toolMetrics.snapshot(),
      session: {
        ...sessionStats.snapshot(),
        cooldowns_active: activeCooldowns(),
        call_log: callLogTarget(),
      },
      last_spec_review: new Date(SPEC_REVIEW_TIME).toISOString(),
      quota_state_path: getQuotaStatePath(),
      config_path: process.env["INFOBROKER_CONFIG"] || "./config.json",
      kb_storage_path: config.kb
        ? (config.kb.storage_path.startsWith("~/")
            ? join(homedir(), config.kb.storage_path.slice(2))
            : config.kb.storage_path)
        : undefined,
      truncation_dir: join(tmpdir(), "infobroker"),
      state_health: computeStateHealth(),
    }],
  })}`;
}

const startupNoticeList = collectNotices();
if (startupNoticeList.length > 0) {
  console.error(`[infobroker] state notice: ${startupNoticeList.map((notice) => notice.message).join(" ")}`);
}
const server = new McpServer({
  name: "infobroker",
  version: "2026.12.8",
  ...(startupNoticeList.length > 0
    ? { instructions: `Infobroker state needs attention: ${startupNoticeList.map((notice) => notice.message).join(" ")}` }
    : {}),
});

// REQ-021i: enrich a structured-fact search response with a sourced fact.
// Only a single-query, successful, structured_fact envelope is eligible; a
// batch keeps its per-query shape, and any lookup failure degrades to prose
// with fact_status rather than failing the search.
async function withStructuredFacts(content: string, query: string | string[]): Promise<string> {
  if (Array.isArray(query)) return content;
  let payload: Record<string, unknown>;
  try {
    const envelope = parseEnvelope(content);
    if (envelope.status !== "ok") return content;
    payload = envelope as unknown as Record<string, unknown>;
  } catch {
    return content;
  }
  const meta = (payload.meta ?? {}) as Record<string, unknown>;
  if (meta.task_type !== "structured_fact") return content;

  const enrichment = await enrichStructuredFacts(query, {
    results: Array.isArray(payload.results) ? (payload.results as SearchResult[]) : [],
  });
  if (!enrichment) return content;

  return `[OK] ${json(applyFactsToEnvelope(payload, enrichment))}`;
}

// REQ-027a: get_citations must keep these meta fields under compact verbosity,
// where every other tool keeps only the global required set.
const TOOL_REQUIRED_META: Record<string, readonly string[]> = {
  infobroker_get_citations: CITATION_REQUIRED_META_KEYS,
};

// --- search_web ---
interface ToolConfig {
  title: string;
  description: string;
  inputSchema: AnySchema;
  outputSchema: AnySchema;
  annotations: ToolAnnotations;
}

interface TypedToolConfig<S extends AnySchema> extends ToolConfig {
  inputSchema: S;
}

const instrumentTool = <S extends AnySchema>(
  name: string,
  config: TypedToolConfig<S>,
  handler: (params: SchemaOutput<S>) => CallToolResult | Promise<CallToolResult>
) =>
  server.registerTool(name, config as ToolConfig, async (args: unknown) => {
    const start = Date.now();
    try {
      const budget = getConfig().output.request_budget_ms;
      const work = Promise.resolve(handler(args as SchemaOutput<S>));
      const result = BUDGETED_TOOLS.has(name)
        ? await withTimeout(work, budget, () => `${name} exceeded its ${budget}ms request budget`)
        : await work;
      const elapsed = Date.now() - start;
      toolMetrics.record(name, elapsed, true);
      recordTool(name, true, elapsed);
      const notices = collectNotices();
      return finalizeToolResult(injectNotices(result, notices), notices, compactMode(getConfig()), (text) => {
        const bounded = maybeTruncate(text, getConfig().output.response_max_chars ?? getConfig().output.max_chars);
        return { text: bounded.text, truncated: bounded.truncated, ...(bounded.outputPath ? { outputPath: bounded.outputPath } : {}) };
      }, TOOL_REQUIRED_META[name], name);
    } catch (error) {
      // REQ-001/REQ-002: a handler throw still returns the documented envelope.
      const elapsed = Date.now() - start;
      toolMetrics.record(name, elapsed, false);
      recordTool(name, false, elapsed);
      const text = toolErrorEnvelope(name, error);
      return finalizeToolResult(
        { content: [{ type: "text" as const, text }] },
        [],
        compactMode(getConfig()),
        (inner) => ({ text: inner, truncated: false }),
        TOOL_REQUIRED_META[name],
        name
      );
    }
  });

// REQ-020d: the SDK builds its input schema from a raw Zod shape, which
// strips undeclared keys. A passthrough object schema keeps them visible so the
// handler can report them in `meta.ignored_params` instead of dropping them.
const SEARCH_WEB_INPUT = z.object({
      query: z.union([z.string().describe("Search query"), z.array(z.string()).max(5).describe("Multiple queries to search in parallel (max 5); a failed element is reported per input without failing the batch")]).describe("Search query: a single string, or up to five strings searched in parallel"),
      provider: z.string().optional().describe("Provider slug (auto-select if omitted)"),
      task_type: z.enum(SEARCHABLE_TASK_TYPES).optional().describe("Force a dispatch chain by task type (auto-classified when omitted)"),
      max_results: z.number().min(1).max(30).optional().default(8).describe("Number of results to return (1-30, default 8)"),
      safe_search: z.enum(["on", "off", "strict"]).optional().default("on").describe("Safe-search filtering: on, off, or strict (default on)"),
      time_range: z.enum(["day", "week", "month", "year"]).optional().describe("Restrict results to day, week, month, or year"),
      page: z.number().min(1).optional().default(1).describe("Results page number (default 1)"),
      priority: z.enum(["speed", "quality", "privacy", "free_only"]).optional().describe("Route by intent: speed, quality, privacy, or free_only"),
      effort: z.enum(["quick", "standard", "deep"]).optional().default("standard").describe("Search budget tier (quick, standard, or deep; default standard). It sets provider fan-out, research variant count, deep-read page count, and read concurrency: quick minimizes cost and deep raises every bound. An explicit tier sets the budget for the deep or research shape; those flags select the shape and priority stays independent."),
      sub_questions: z.array(z.string()).max(8).optional().describe("Caller-supplied sub-questions for a research compile (max 8); they replace the derived variants and are capped by the resolved effort tier. Include the original query in the list to search it too."),
      suggest: z.boolean().optional().default(false).describe("Return query-autocomplete strings instead of results (default false)"),
      expand: z.boolean().optional().default(false).describe("Return query-expansion strings instead of search results"),
      deep: z.boolean().optional().default(false).describe("Read the top results and return each page's ranked passages against the query"),
      research: z.boolean().optional().default(false).describe("Research compile: fan out to derived query variants and deep-read each, returning passages grouped by variant (default off)"),
      analyze: z.boolean().optional().default(false).describe("Attach in-process analysis to the response: topic terms, entity mentions, semantic result clusters, and a dated timeline. Derived from the returned results only; adds no outbound request (default false)"),
      fresh: z.union([z.boolean(), z.literal("blend")]).optional().default(false).describe("Knowledge-base recall mode: false keeps KB-first sufficiency, true skips recall and searches external providers, blend keeps KB results alongside fresh external results (default false)"),
      collection: z.string().optional().describe("Knowledge-base collection to recall from (scopes KB recall only; ignored when fresh is true)"),
      content_type: z.enum(["docs", "issue", "changelog", "blog", "spec", "all"]).optional().default("all").describe("Source kind to search: docs, issue, changelog, blog, spec, or all (default all)"),
      region: z.string().optional().describe("ISO region/country code (e.g. 'us-en', 'DE')"),
      language: z.string().optional().describe("Preferred result language (ISO 639-1, e.g. 'de'). Providers that cannot honor it report it in meta.ignored_params"),
      include_domains: z.array(z.string()).max(300).optional().describe("Domains to restrict or prefer (max 300). Matching is case-insensitive and a domain matches its subdomains; an empty list is a no-op"),
      include_domains_mode: z.enum(["restrict", "prefer"]).optional().default("restrict").describe("How include_domains applies: restrict returns only matching hosts, prefer ranks them ahead without excluding any (default restrict)"),
      audience: z.enum(REPORT_AUDIENCES).optional().describe("Who will read the result — executive, analyst, engineer, policy, legal, journalist, or investor — recorded in the direction block; the report standard defines the manifest audience field and uses it to set depth and emphasis, never facts."),
}).passthrough();

const FETCH_PAGE_INPUT = z.object({
      url: z.union([z.string().describe("URL to fetch"), z.array(z.string()).max(5).describe("Multiple URLs to fetch in parallel (max 5)")]).describe("URL to fetch: a single URL, or up to five URLs fetched in parallel"),
      renderer: z.enum(["jina", "native_fetch", "wikipedia", "internet_archive", "arxiv", "stack_exchange"]).optional().describe("Renderer: omit to run the configured content-fetch chain (`jina` primary, then native HTTP), or pin one of jina, native_fetch, wikipedia, internet_archive, arxiv, or stack_exchange"),
      max_length: z.number().optional().default(50000).describe("Maximum characters to return (default 50000)"),
      question: z.string().optional().describe("Question to extract ranked passages for, instead of returning the whole page"),
      passage_size: z.number().optional().describe("Target words per passage (default from config)"),
      max_passages: z.number().optional().describe("Number of passages to return (default from config)"),
      detect_date: z.boolean().optional().describe("Detect and report the page's date (default from config; applies to plain, crawl, and extract responses — crawl and extract read document metadata, not headers)"),
      crawl: z.boolean().optional().default(false).describe("Bounded same-origin crawl: recursively fetch same-origin pages up to config caps (default off)"),
      extract: z.boolean().optional().default(false).describe("Return structured metadata (JSON-LD, OpenGraph, microdata) alongside the content (default off)"),
      raw: z.boolean().optional().default(false).describe("Return the extracted page text directly instead of a JSON envelope (single URL; not with crawl or extract)"),
      fresh: z.boolean().optional().default(false).describe("Bypass the knowledge-base cache and fetch live (default false). This is a cache bypass; search_web's `fresh` is a KB-recall mode, not a cache control"),
});

const INSPECT_PROVIDERS_INPUT = z.object({
      action: z.enum(["list", "health", "spec", "pool", "probe", "reset"]).describe("Operation to perform: list, health, spec, pool, probe, or reset"),
      provider: z.string().optional().describe("Provider slug (required for health and probe)"),
      status: z.enum(["active", "all"]).optional().describe("Filter for list action"),
});

const VERIFY_CLAIMS_INPUT = z.object({
      query: z.string().optional().describe("One claim to verify; the server splits it into up to five sub-claims. Supply either query or claims, not both"),
      claims: z.array(z.string()).optional().describe("Independent claims to verify as a batch (bounded by corroboration.max_batch_claims, default 10); seeded verbatim and returned one finding per distinct claim in this order, with identical claims collapsed and every input index reported. Supply either query or claims, not both"),
      max_iterations: z.number().min(1).max(10).optional().default(5).describe("Maximum search-refinement passes (1-10, default 5)"),
      confidence_threshold: z.number().min(0).max(1).optional().default(0.8).describe("Minimum confidence to report a finding as confirmed (0-1, default 0.8)"),
      providers: z.array(z.string()).optional().describe("Optional array of provider slugs to limit the search to"),
      priority: z.enum(["speed", "quality", "privacy", "free_only"]).optional().describe("Route the corroboration pool by intent without leaving the provider list: privacy restricts it to non-forwarding providers, quality orders it by provider priority, free_only drops keyed and self-hosted tiers"),
});

const MANAGE_KB_INPUT = z.object({
      action: z.enum(["search", "ingest", "list", "get", "stats", "delete", "encryption", "claims", "verify_report"]).describe("Operation to perform"),
      operation: z.enum(["status", "generate_key", "verify", "backup", "rekey"]).optional().describe("Sub-operation for the 'encryption' action"),
      key_file: z.string().optional().describe("Path to a key file (generate_key writes here and refuses an existing path; rekey reads the target key from here). Never pass the secret itself — only a file path."),
      query: z.string().optional().describe("Search query (search action) or claim-text filter (claims action)"),
      text: z.string().optional().describe("Raw text to index (for ingest action)"),
      url: z.string().optional().describe("URL to fetch and index (for ingest action)"),
      title: z.string().optional().describe("Document/report title"),
      collection: z.string().optional().describe("Collection name"),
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

const RELOAD_CONFIG_INPUT = z.object({
      patch: z
        .record(z.string(), z.unknown())
        .optional()
        .describe("Partial configuration merged into the user layer (config.local.json) as it exists on disk before reloading; only operational keys are accepted (provider enablement/priority/rate limits/timeouts/retries, response shape, update check), `null` removes a key, and the exact bytes read are backed up"),
      migrate: z
        .boolean()
        .optional()
        .default(false)
        .describe("Back up and apply registered user-configuration-layer migrations before reloading (default false)"),
});

const GET_CITATIONS_INPUT = z.object({
      query: z.string().describe("Search query"),
      max_results: z.number().min(1).max(30).optional().default(8).describe("Maximum references to return (1-30, default 8)"),
});

instrumentTool(
  "infobroker_search_web",
  {
    title: "Web Search",
    description: "Search the web, encyclopedia, academic, and code sources through one interface with automatic provider selection and a fallback chain. Use when you need broad or batched search, query autocomplete (suggest), query expansion (expand), ranked passages from the top pages (deep), or a multi-variant research compile that deep-reads each variant (research), and optional in-process analysis of the returned results (analyze: topics, entities, clusters, timeline). Do NOT use for a URL you already have (use infobroker_fetch_page), for high-stakes claim verification (use infobroker_verify_claims), for stored-report recall (use infobroker_manage_kb search), or for academic citations (use infobroker_get_citations). Caches results in the local knowledge base, enforces per-provider rate limits, and needs no API key for the free providers. `task_type` forces a dispatch chain (for example academic) when the automatic classification picks the wrong one. `fresh: false` keeps KB-first sufficiency, `fresh: true` skips KB recall and searches external providers, and `fresh: 'blend'` keeps cached KB results alongside fresh external results. `collection` scopes KB recall to a named collection. `audience` records who will read the result and is echoed in `meta.direction` with the executed task type, reading depth, result bound and provider pool. When two task types are equally supported and would reach different providers, the tool returns both candidate requirements with an empty result list (`meta.direction.ambiguous`) instead of searching, so the caller can re-issue with `task_type`. `include_domains` restricts results to or prefers listed domains (`include_domains_mode`: restrict filters, prefer ranks them ahead), on top of the configured blocklist; the response reports the matched and excluded counts. An array `query` is searched in parallel and merged, and a failed element is reported in `meta.per_query` without failing the batch. A measurable attribute (attendance, population, area, elevation, percentage, date) returns a sourced `facts` entry before prose, with `meta.fact_status`. Returns a JSON envelope prefixed `[OK]` or `[ERROR]` with status, provider, results, and meta. `effort` selects the budget tier (quick, standard, or deep; standard by default) that sets provider fan-out, research variant count, deep-read page count, and read concurrency; it applies to the deep or research shape, which the flags select. `priority` is orthogonal: `quality` still triggers fusion and `speed` does not. For a research compile, `sub_questions` (max 8) replaces the derived variants and the plan is echoed in `meta.plan`.",
    inputSchema: SEARCH_WEB_INPUT,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    outputSchema: envelopeOutputSchema,
  },
  async (params: z.infer<typeof SEARCH_WEB_INPUT>) => {
    const declared = new Set(Object.keys(SEARCH_WEB_INPUT.shape));
    const extras = Object.keys(params).filter((key) => !declared.has(key));
    const content = await doWebSearch(
      params.query,
      params.provider as string | undefined,
      Number(params.max_results),
      (params.safe_search as "on" | "off" | "strict") ?? "on",
      params.time_range as string | undefined,
      Number(params.page),
      params.priority as string | undefined,
      Boolean(params.suggest),
      params.content_type as string | undefined,
      params.region as string | undefined,
      params.language as string | undefined,
      Boolean(params.expand),
      Boolean(params.deep),
      Boolean(params.research),
      (params.fresh as boolean | "blend" | undefined) ?? false,
      Boolean(params.analyze),
      undefined,
      params.task_type as string | undefined,
      params.collection as string | undefined,
      params.audience as string | undefined,
      Array.isArray(params.include_domains) && params.include_domains.length > 0
        ? {
            include: params.include_domains as string[],
            mode: (params.include_domains_mode as "restrict" | "prefer" | undefined) ?? "restrict",
          }
        : undefined,
      params.effort as string | undefined,
      params.sub_questions as string[] | undefined
    );
    // REQ-021i: a structured-fact query gets a sourced fact before prose.
    const text = mergeIgnoredParams(await withStructuredFacts(content, params.query), extras);
    return { content: [{ type: "text" as const, text }] };
  }
);

// --- fetch_page ---
instrumentTool(
  "infobroker_fetch_page",
  {
    title: "Fetch Page Content",
    description: "Fetch a URL and extract clean content through the configured renderer chain (Jina Reader primary, native-HTTP fallback; Wikipedia, Internet Archive, arXiv, and Stack Exchange alternatives). Use when you have a URL and need readable text, passages ranked against a question, or the page's last-updated date. Do NOT use for topic search (use infobroker_search_web) or cross-source claim verification (use infobroker_verify_claims). `question` returns passages ranked against it, sized by `passage_size` and capped by `max_passages`; `crawl` bounds the same-origin crawl to config caps; `extract` adds JSON-LD, OpenGraph, and microdata; `renderer` pins a single backend, and when it is omitted the configured chain runs with native_fetch as the keyless fallback when Jina is slow, throttled, errors, or serves an anti-bot challenge. `max_length` truncates the returned text only; a truncated page is written in full to a temp file. Makes external HTTP calls and needs no API key. A fresh knowledge-base copy is returned before an outbound fetch when available; set `fresh` to bypass that cache and fetch live (search_web's `fresh` is a KB-recall mode, while fetch_page's `fresh` is a cache bypass). Fetched pages auto-index into the knowledge base unless the content policy flags them (see infobroker_manage_kb): flag mode returns without storage, block mode refuses. Unreachable URLs return an [ERROR] envelope with remediation; when a DOI resolves, a blocked page falls back to Crossref metadata or an open-access copy, then to an Internet Archive snapshot, and reports `meta.fallback_kind`. Paywalls, access restrictions, and anti-bot blocks return `access_blocked`; connectivity failures return `network_error`; a non-http(s) URL returns `invalid_input` naming the read tool. Success returns an [OK] envelope with status, provider, results, and meta.",
    inputSchema: FETCH_PAGE_INPUT,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    outputSchema: envelopeOutputSchema,
  },
  async (params: z.infer<typeof FETCH_PAGE_INPUT>) => {
    const raw = Boolean(params.raw);
    const rawError = raw ? rawRequestError(params.url, params.crawl, params.extract) : undefined;
    if (rawError) {
      const text = `[ERROR] ${json(err("system", "invalid_input", rawError, "Call fetch_page with one URL and raw true, or omit raw for the standard envelope"))}`;
      return { content: [{ type: "text" as const, text }] };
    }
    const content = await doFetchPage(
      params.url,
      params.renderer as string | undefined,
      params.max_length !== undefined ? Number(params.max_length) : undefined,
      params.question as string | undefined,
      params.passage_size !== undefined ? Number(params.passage_size) : undefined,
      params.max_passages !== undefined ? Number(params.max_passages) : undefined,
      params.detect_date as boolean | undefined,
      Boolean(params.crawl),
      Boolean(params.extract),
      Boolean(params.fresh)
    );
    if (!raw) return { content: [{ type: "text" as const, text: content }] };
    const envelope = parseEnvelopeObject(content);
    if (!envelope) return { content: [{ type: "text" as const, text: content }] };
    // REQ-021j: raw text plus the envelope as structured metadata.
    return {
      content: [{ type: "text" as const, text: rawTextFromEnvelope(envelope) }],
      structuredContent: { ...envelope, raw: true },
    };
  }
);

// --- providers ---
instrumentTool(
  "infobroker_inspect_providers",
  {
    title: "Inspect Providers",
    description: "Inspect configured search providers: list their state, run a live health check, report provider-pool circuit/latency/credential state, reset a circuit, or report build and spec identity. Use when searches return empty or slow results and you want provider status, quota, or latency, or when choosing which backend to trust. Do NOT use to search (use infobroker_search_web) or to read a page (use infobroker_fetch_page). It never modifies configuration or provider definitions; `reset` clears circuit state and `probe` records a persisted audit entry. `list` snapshots provider state (including each provider's derived privacy posture) and `status` filters it; `health` runs a live outbound probe against `provider` (required for the `health` action, and for `probe`; subject to that provider's rate limits, so it can be slow; for a `generic_http` provider with no `health_endpoint` the probe is a real search query and may consume provider quota or credits); `spec` reports build and spec identity plus local state health (config drift, backend capabilities, update status) and session counters. Returns an [OK] or [ERROR] JSON envelope with status, provider, and results.",
    inputSchema: INSPECT_PROVIDERS_INPUT,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    outputSchema: envelopeOutputSchema,
  },
  async (params: z.infer<typeof INSPECT_PROVIDERS_INPUT>) => {
    const action = params.action as "list" | "health" | "spec" | "pool" | "probe" | "reset";
    let content: string;
    if (action === "list") {
      content = doListProviders(params.status as string | undefined);
    } else if (action === "health" || action === "probe") {
      if (!params.provider) {
        content = `[ERROR] ${json(err("system", "invalid_input", `provider is required for ${action} action`, "Provide a provider slug"))}`;
      } else {
        if (action === "probe") audit("provider_probe", String(params.provider));
        content = await doProviderHealth(String(params.provider));
      }
    } else if (action === "pool") {
      content = doProviderPool(params.provider as string | undefined);
    } else if (action === "reset") {
      content = doProviderReset(params.provider as string | undefined);
    } else {
      content = doSpecHealth();
    }
    return { content: [{ type: "text" as const, text: content }] };
  }
);

// --- verify_claims ---
instrumentTool(
  "infobroker_verify_claims",
  {
    title: "Verify Claims",
    description: "Verify one or more contested claims against independent sources and return confidence-scored findings. Use when a claim is high-stakes or contested and you need agreement, contradiction, and gaps surfaced with confidence scores, or when a finished draft needs a claim-by-claim fact-check in one call. Do NOT use for simple lookups or broad search (use infobroker_search_web) or citation formatting (use infobroker_get_citations). The loop recalls prior findings from the knowledge base, then searches providers and writes findings back; `max_iterations` bounds the refinement passes and per-provider rate limits apply, with one HTTP-call budget shared across a batch. Keyed providers need their configured API key; unkeyed tiers run without credentials. Supply exactly one of `query` (one claim, or a string the server splits into up to five) or `claims` (a list of independent claims seeded verbatim); a batch returns one finding per distinct claim in caller order, identical claims are collapsed and report every input index they cover, and a claim with no attributed source is reported unverified rather than dropped. `priority` routes the pool by intent (speed, quality, privacy, free_only); `providers` restricts the pool and omitting it uses the full dispatch chain; `confidence_threshold` sets the bar for confirmation, and findings below it are reported unverified. Each source carries a `span` locating its supporting sentence, a `support` label (entails, insufficient, contradicts) that gates whether it counts as corroboration, and an advisory `modality` (asserted, reported, speculative) that never changes confidence. Returns an [OK] or [ERROR] envelope listing confirmed, contested, and unverified findings with per-source claims, spans, and confidence scores. Every finding reports a `verdict_reason` naming why.",
    inputSchema: VERIFY_CLAIMS_INPUT,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    outputSchema: envelopeOutputSchema,
  },
  async (params: z.infer<typeof VERIFY_CLAIMS_INPUT>) => {
    const invalidInput = (message: string) => ({
      content: [
        {
          type: "text" as const,
          text: `[ERROR] ${json(err("none", "invalid_input", message, "Pass exactly one of query (string) or claims (array) and retry"))}`,
        },
      ],
    });
    try {
      // REQ-026g: exactly one of `query` or `claims` is accepted. The batch
      // cap is configuration, and the tool rejects (not clamps) an over-cap
      // request so a truncated batch can never look complete.
      const queryText =
        typeof params.query === "string" && params.query.trim().length > 0 ? params.query : undefined;
      const claimList = Array.isArray(params.claims)
        ? (params.claims as unknown[]).map((claim) => String(claim).trim())
        : undefined;
      const rawMaxBatch = Number(getConfig().corroboration.max_batch_claims ?? 10);
      const maxBatch = Number.isFinite(rawMaxBatch)
        ? Math.min(25, Math.max(1, Math.trunc(rawMaxBatch)))
        : 10;
      if (queryText !== undefined && claimList !== undefined) {
        return invalidInput("Provide either query or claims, not both");
      }
      if (queryText === undefined && claimList === undefined) {
        return invalidInput("Provide a query or a claims list");
      }
      if (claimList !== undefined) {
        if (claimList.length === 0) return invalidInput("claims must contain at least one claim");
        if (claimList.some((claim) => claim.length === 0)) {
          return invalidInput("claims must not contain empty entries");
        }
        if (claimList.length > maxBatch) {
          return invalidInput(`claims accepts at most ${maxBatch} entries`);
        }
      }
      const input = claimList ?? queryText!;
      const result = await corroborate(input, {
        max_iterations: Number(params.max_iterations),
        confidence_threshold: Number(params.confidence_threshold),
        providers: params.providers as string[] | undefined,
        priority: params.priority as "speed" | "quality" | "privacy" | "free_only" | undefined,
        latency: latency.avg,
      });
      const indexable = result.findings
        .filter((f) => Boolean(f.sources[0]?.url))
        .map((f) => ({ title: f.topic, url: f.sources[0]!.url, snippet: f.claim }));
      autoIndex(indexable, "corroborate", undefined, "corroborate");
      // REQ-109: persist the ledger best-effort. kbRecordClaims swallows every
      // error, so a ledger failure cannot fail or alter this response. Every
      // finding is persisted, including a batch claim no source could be
      // attributed to: it becomes a claim record with no source edges.
      kbRecordClaims(
        result.findings.map((f) => ({
          claim: f.claim || f.topic,
          verdict: f.verdict,
          confidence: f.confidence,
          sources: f.sources
            .filter((s) => Boolean(s.url))
            .map((s) => ({
              url: s.url,
              title: s.title,
              retrieved_at: s.retrieved_at ?? new Date().toISOString(),
            })),
        }))
      );
      if (compactMode(getConfig())) {
        delete result.provenance;
      }
      // REQ-001: every tool body carries status/provider/results. The
      // corroboration fields (findings, agreement_map, synthesis, ...) are
      // preserved alongside the envelope for back-compatibility.
      return {
        content: [
          {
            type: "text" as const,
            text: `[OK] ${json({ status: "ok", provider: "corroborate", results: result.findings, ...result })}`,
          },
        ],
      };
    } catch (e) {
      // REQ-015/REQ-104: a named provider that is disabled or has no usable
      // credential is invalid input, not a corroboration failure.
      if (e instanceof UnusableProviderError) return invalidInput(e.message);
      return {
        content: [
          {
            type: "text" as const,
            text: `[ERROR] ${json(err("none", "corroboration_error", e instanceof Error ? e.message : String(e), providerRemediation("Retry with a different query")))}`,
          },
        ],
      };
    }
  }
);

// --- kb ---
instrumentTool(
  "infobroker_manage_kb",
  {
    title: "Knowledge Base",
    description: "Manage the local knowledge base: search cached content, ingest text or URLs, list/get/delete entries, view stats, read persisted claim records, and manage at-rest encryption. Use when you need to archive a generated report (ingest with source_type 'report' and save_to 'kb'), revisit stored content, or manage encryption keys. Do NOT use for fresh external search (use infobroker_search_web) or to fetch a new page (use infobroker_fetch_page). The delete action is destructive and cannot be undone; a lost encryption key makes the store unrecoverable by design. URL ingest dispatches the fetch chain, so it consumes that chain's quota, rate limits, and configured API keys. Parameter semantics: `action` selects the operation; `query` for search, `text`/`url` plus `title` and `collection` for ingest, `source_url` for get/delete, and `operation` with `key_file` for the encryption sub-actions; `source_type` and `freshness_tier` tag an ingest and filter search/list; `save_to` defaults to 'kb', `format` to 'markdown', `max_results` to 8; `last_updated` is auto-detected from fetched URLs when omitted; `receipt` attaches a claim-to-source manifest to a report ingest and `verify_report` rechecks it offline. Responses carry an [OK] or [ERROR] envelope: search/list/get return entries, stats returns counts, delete reports the chunks removed.",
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
        // REQ-076b: the internal evidence field never reaches a client payload.
        const results = publicSearchResults(
          kbSearch(
            String(params.query ?? ""),
            Number(params.max_results),
            resolveCollection(params.collection as string | undefined),
            params.source_type as string | undefined,
            { admissionFloor: getConfig().kb?.search_min_relevance ?? 0.22 }
          )
        );
        return { content: [{ type: "text" as const, text: `[OK] ${json({ status: "ok", provider: "knowledge_base", results })}` }] };
      }
      if (action === "list") {
        const entries = kbList(
          resolveCollection(params.collection as string | undefined),
          params.source_type as string | undefined
        );
        return { content: [{ type: "text" as const, text: `[OK] ${json({ status: "ok", provider: "knowledge_base", results: entries })}` }] };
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
          const fetched = await doFetchPage(url);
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
            return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", validated.error.code, validated.error.message, `Check the receipt bounds (${RECEIPT_LIMITS.claims} claims, ${RECEIPT_LIMITS.sourcesPerClaim} sources per claim, ${RECEIPT_LIMITS.claimChars} characters per claim, ${RECEIPT_LIMITS.urlChars} per URL, ${RECEIPT_LIMITS.snippetChars} per snippet) and store with save_to: \"kb\"`))}` }] };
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
            return { content: [{ type: "text" as const, text: `[ERROR] ${json(err("knowledge_base", stored.error.code, stored.error.message, `Check the receipt bounds (${RECEIPT_LIMITS.claims} claims, ${RECEIPT_LIMITS.sourcesPerClaim} sources per claim, ${RECEIPT_LIMITS.claimChars} characters per claim, ${RECEIPT_LIMITS.urlChars} per URL, ${RECEIPT_LIMITS.snippetChars} per snippet) and store with save_to: \"kb\"`))}` }] };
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
              meta: { truncated: ledger.truncated, scanned: ledger.scanned },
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

// --- reload_config ---
instrumentTool(
  "infobroker_reload_config",
  {
    title: "Reload Configuration",
    description:
      "Re-read the configuration file and apply provider, rate-limit, and knowledge-base changes without restarting; active connections are preserved. Use when you have edited config.json or config.local.json, or when passing `patch` to change configuration programmatically. Do NOT use to inspect configuration or provider state (use infobroker_inspect_providers). `patch` merges a partial config into the user layer (config.local.json) as it exists on disk, accepting only an allow-listed set of operational keys (provider enablement, priority, rate limits, timeouts and retries; response shape; the update check) and rejecting transport, credential, safety, and resource-bound keys — edit the file directly for those. It validates and activates the merged result before writing, backs up the exact bytes read, and rolls the layer back if activation fails; a `null` value removes that key from the layer. `migrate` true backs up and applies registered user-layer migrations before reloading. The call re-reads the startup configuration source and reports any user-layer schema drift. If the new configuration is invalid, the previous configuration stays active and an error is returned. Returns an [OK] or [ERROR] JSON envelope.",
    inputSchema: RELOAD_CONFIG_INPUT,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    outputSchema: envelopeOutputSchema,
  },
  async (params: z.infer<typeof RELOAD_CONFIG_INPUT>) => {
    try {
      let patchResult: { path: string; backup: string | null; changed: string[] } | null = null;
      if (params.patch && Object.keys(params.patch as Record<string, unknown>).length > 0) {
        patchResult = patchUserConfigLayer(params.patch as Record<string, unknown>);
        // REQ-098: configuration writes are recorded in the audit trail.
        audit("config_patch", `success (${patchResult.changed.join(", ")})`);
      }
      let migration: { changes: string[]; backup: string | null } | null = null;
      if (params.migrate) {
        const result = migrateUserConfigLayer();
        if (result) migration = { changes: result.changes, backup: result.backup };
      }
      const newConfig = reloadConfig();
      try {
        configureAllProviders(newConfig);
      } catch (activationError) {
        if (!patchResult) throw activationError;
        // REQ-040: a patch that cannot activate must not leave the new layer
        // serving. Restore the backup, or delete the layer the patch created.
        const activationMessage = activationError instanceof Error ? activationError.message : String(activationError);
        try {
          rollbackUserConfigLayer(patchResult.path, patchResult.backup);
          const restored = reloadConfig();
          configureAllProviders(restored);
          audit("config_reload", "failed activation — patched layer rolled back");
          return {
            content: [
              {
                type: "text" as const,
                text: `[ERROR] ${json(err("system", "config_error", `Configuration patch failed to activate (${activationMessage}). Previous configuration restored.`, "Edit config.local.json directly, then call reload_config"))}`,
              },
            ],
          };
        } catch (restoreError) {
          const restoreMessage = restoreError instanceof Error ? restoreError.message : String(restoreError);
          audit("config_reload", "failed activation — rollback failed");
          return {
            content: [
              {
                type: "text" as const,
                text: `[ERROR] ${json(err("system", "config_error", `Configuration patch failed to activate (${activationMessage}) and rollback failed (${restoreMessage}). The previous configuration may not be active.`, "Fix config.local.json by hand and restart the server"))}`,
              },
            ],
          };
        }
      }
      configureUpdateCheck(newConfig.state?.update_check === true, BUILD_VERSION);
      // REQ-040: rebuild generic providers so reload applies endpoint/mapping changes.
      resetGenericProviderCache();
      if (newConfig.kb) {
        flushKbWrites();
        initKb(newConfig.kb);
        console.error("[infobroker] Knowledge base re-initialized");
      }
      // REQ-098: config reloads are recorded in the audit trail.
      audit(
        "config_reload",
        migration
          ? `success with user-config migration (${migration.changes.length} change(s))`
          : `success (${Object.keys(newConfig.providers).length} providers)`
      );
      const lock = getKbLockError();
      const state = getKbEncryptionState();
      const guidance =
        state === "enabled"
          ? " Enabling encryption makes the store unrecoverable without the key — back up your key now (kb 'encryption' action, 'backup')."
          : state === "disabled"
            ? " Encryption disabled. If the store was previously encrypted it is now decrypted on disk; remove the key material only after confirming (kb 'encryption' action, 'status')."
            : "";
      const drift = getUserConfigDrift();
      const driftSummary = drift && drift.hasDrift
        ? ` User config drift: ${[
            drift.outdatedVersion ? `schema v${drift.declaredVersion} → v${drift.currentVersion}` : "",
            ...drift.renames.map((r) => `rename "${r.from}" → "${r.to}"`),
            ...drift.deprecated.map((d) => `deprecated "${d.path}"`),
            ...drift.unrecognized.map((u) => `unrecognized "${u}"`),
          ]
            .filter(Boolean)
            .join("; ")}.`
        : "";
      const migrationSummary = migration
        ? ` Migrated user config layer: ${migration.changes.join("; ")}${migration.backup ? ` (backup: ${migration.backup})` : ""}.`
        : "";
      const patchSummary = patchResult
        ? ` Patched user config layer: ${patchResult.changed.join("; ")}${patchResult.backup ? ` (backup: ${patchResult.backup})` : ""}.`
        : "";
      const message =
        `Configuration reloaded. Knowledge base encryption: ${state}.${guidance}${driftSummary}${patchSummary}${migrationSummary}` +
        (lock ? ` Knowledge base LOCKED: ${lock.message}` : "");
      return {
        content: [
          {
            type: "text" as const,
            text: `[OK] ${json({
              status: "ok",
              provider: "system",
              results: [
                {
                  message,
                  provider_count: Object.keys(newConfig.providers).length,
                  config_drift: drift && drift.hasDrift ? drift : null,
                  patch: patchResult,
                  migration,
                },
              ],
            })}`,
          },
        ],
      };
    } catch (e) {
      audit("config_reload", "failed — previous config remains active");
      return {
        content: [
          {
            type: "text" as const,
            text: `[ERROR] ${json(err("system", "config_error", sanitizeErrorMessage((e instanceof Error ? e.message : String(e)) + ". Previous config remains active."), "Fix config.json and retry"))}`,
          },
        ],
      };
    }
  }
);

// --- cite ---
instrumentTool(
  "infobroker_get_citations",
  {
    title: "Get Citations",
    description: "Return academic references for a query as BibTeX citations with title, authors, year, venue, DOI, and URL. Use when scholarly writing needs a reference list. Do NOT use for general web search (use infobroker_search_web) or contested-claim verification (use infobroker_verify_claims). `query` is a natural-language topic; `max_results` sets the reference count, and larger values take longer and span more sources. References are gathered from every enabled academic provider, deduplicated by DOI (title when absent), and each provider's status is reported in `meta.providers`; a zero-result answer names the providers tried. Needs no API key when at least one scholarly source is reachable; if every source fails it returns an [ERROR] envelope with remediation, and queries respect per-provider rate limits. Returns an [OK] or [ERROR] JSON envelope.",
    inputSchema: GET_CITATIONS_INPUT,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    outputSchema: envelopeOutputSchema,
  },
  async (params: z.infer<typeof GET_CITATIONS_INPUT>) => {
    try {
      const report = await searchCitations(String(params.query), Number(params.max_results));
      const results = report.citations.map((c) => ({
        title: c.title,
        url: c.url,
        ...(c.doi ? { doi: c.doi } : {}),
        year: c.year,
        authors: c.authors,
        venue: c.venue,
        bibtex: c.bibtex,
      }));
      // REQ-027a: an exhausted chain is an error, while providers that answered
      // empty are a legitimate zero-result answer carrying a diagnostic.
      if (report.citations.length === 0 && report.allFailed) {
        const attempted = report.providers.map((p) => p.slug);
        const summary = report.providers
          .map((p) => `${p.slug} (${p.reason ?? p.status})`)
          .join(", ");
        return {
          content: [
            {
              type: "text" as const,
              text: `[ERROR] ${json(
                err(
                  "academic",
                  "all_providers_exhausted",
                  `Citation chain exhausted: ${summary}`,
                  "Retry later or check provider configuration; inspect_providers reports per-provider state",
                  { providers: report.providers, exhausted_chain: attempted }
                )
              )}`,
            },
          ],
        };
      }
      const meta = {
        query_time_ms: report.elapsedMs,
        deduped: report.deduped,
        providers: report.providers,
        ...(report.citations.length === 0
          ? {
              no_results: true,
              diagnostic: `No references matched: ${report.providers
                .map((p) => `${p.slug}=${p.status}`)
                .join(", ")}`,
            }
          : {}),
      };
      return {
        content: [
          {
            type: "text" as const,
            text: `[OK] ${json({
              status: "ok",
              provider: "academic",
              results,
              meta,
            })}`,
          },
        ],
      };
    } catch (e) {
      return {
        content: [
          {
            type: "text" as const,
            text: `[ERROR] ${json(err("academic", "provider_unavailable", e instanceof Error ? e.message : String(e), "Retry later; inspect_providers reports per-provider state"))}`,
          },
        ],
      };
    }
  }
);

process.on("SIGHUP", () => {
  try {
    const newConfig = reloadConfig();
    configureAllProviders(newConfig);
    configureUpdateCheck(newConfig.state?.update_check === true, BUILD_VERSION);
    if (newConfig.kb) {
      flushKbWrites();
      initKb(newConfig.kb);
    }
    console.error("[infobroker] Configuration reloaded via SIGHUP");
    audit("config_reload", "success via SIGHUP");
  } catch (e) {
    console.error("[infobroker] SIGHUP reload failed:", e instanceof Error ? e.message : String(e));
    audit("config_reload", "failed via SIGHUP — previous config remains active");
  }
});

async function main() {
  const transport = new StdioServerTransport();
  // REQ-066: a client disconnect (stdin close) ends the process. Without this
  // the KB maintenance interval keeps the event loop alive as an orphan.
  transport.onclose = () => {
    try {
      flushKbWrites();
    } catch {
      // best effort: the process is exiting
    }
    stopKbMaintenance();
  };
  const stopForSignal = () => {
    try {
      flushKbWrites();
    } catch {
      // best effort: the process is exiting
    }
    stopKbMaintenance();
  };
  // Run on the exit path rather than intercepting SIGINT/SIGTERM: a signal
  // listener would suppress the platform default and the process would not die.
  process.once("exit", stopForSignal);
  process.once("SIGTERM", () => {
    stopForSignal();
    process.removeAllListeners("SIGTERM");
    process.kill(process.pid, "SIGTERM");
  });
  await server.connect(transport);
  // Load the KB after the MCP handshake so a large vector store cannot block
  // the `initialize` request past a client's timeout window.
  const kbConfig = getConfig().kb;
  if (kbConfig) {
    initKb(kbConfig);
    console.error("[infobroker] Knowledge base initialized");
  } else {
    console.error("[infobroker] Knowledge base not configured — KB tools disabled");
  }
}

main().catch((e) => {
  console.error("Infobroker failed to start:", e);
  process.exit(1);
});
