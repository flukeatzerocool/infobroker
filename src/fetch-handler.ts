// @implements REQ-004 REQ-021 REQ-021a REQ-021b REQ-021c REQ-021d REQ-021e REQ-021f REQ-021g REQ-021h REQ-021j REQ-021k
import { getConfig, getDispatchChain } from "./config.js";
import { throttle, withProviderSlot } from "./rate-limiter.js";
import { consumeQuota } from "./quota.js";
import { resolveProvider } from "./providers/index.js";
import { retryWithBackoff, BotChallengeError } from "./retry.js";
import { markCircuitSuccess, claimProbe, releaseProbe } from "./cooldown.js";
import { recordProviderFailure } from "./provider-resilience.js";
import { recordAttempt } from "./call-log.js";
import { sessionStats } from "./session-stats.js";
import { assertPublicUrl, assertHttpUrlProtocol, assertPublicUrlResolved, fetchFollowRedirects, SsrRefusalError, UnresolvableHostError, UnsupportedProtocolError, type FetchLike } from "./lib/url-guard.js";
import { isBotChallenge } from "./lib/bot-challenge.js";
import { withGuardedTarget } from "./lib/fetch-target.js";
import { getKbStoreStatus, isKbConfigured, kbGet, autoIndex } from "./kb.js";
import { checkContent, disposition, policyMode, policyMeta } from "./content-policy.js";
import { audit } from "./audit-log.js";
import { recordProviderSuccess, recordProviderError } from "./provider-history.js";
import { maybeTruncate } from "./truncate.js";
import { capInputs, coerceStringArray, mergeItems } from "./batch.js";
import { err, providerRemediation } from "./error-envelope.js";
import { json, latency } from "./tool-responses.js";
import { rankPassages, matchQuality } from "./rerank.js";
import { detectDocumentDate } from "./datetime.js";
import { stripHtml, htmlToText } from "./lib/html.js";
import { cacheHitPayload, shouldAutoIndex, shouldUseKbCache } from "./fetch-cache.js";
import { sanitizeErrorMessage } from "./lib/sanitize-error.js";
import { withTimeout } from "./lib/timeout.js";
import { buildProcessing, processingEntry } from "./processing.js";
import { extractStructured, extractLinks, isSameOrigin } from "./extract.js";
import { failureTaxonomy, resolveFetchFallback, isCancellation, classifyFailure, type FetchFailure } from "./fetch-fallback.js";
import { computeHedgeDelay, raceFirstSuccess } from "./hedge.js";
import { raceWithDeadline } from "./deadline.js";
import { compactMode } from "./verbosity.js";
import { infobrokerFetch } from "./http.js";
import { AttemptSink, classifyAttemptError, skipAttempt, buildNoResultsMeta, type AttemptEntry } from "./diagnostic-contract.js";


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
  const compact = compactMode(getConfig());
  const passages = input.passages.map((p) => ({ text: p.text, score: p.score, index: p.index }));
  return {
    status: "ok",
    provider: input.provider,
    url: input.url,
    question: input.question,
    extraction_mode: "content",
    results: [{
      title: new URL(input.url).hostname,
      url: input.url,
      snippet: top.text,
      ...(compact ? {} : { passages: input.passages }),
      ...dateMeta,
    }],
    ...(compact ? {} : {
      snippets: passages,
      // REQ-021b: alias the envelope's passages so a caller that reads `passages`
      // (the deep-search shape) sees the same ranked text as `snippets`.
      passages,
    }),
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

export interface FetchContext {
  signal?: AbortSignal;
  deadlineMs?: number;
}

export async function doFetchPage(
  url: string | string[],
  renderer?: string,
  maxLength?: number,
  question?: string,
  passageSize?: number,
  maxPassages?: number,
  detectDate?: boolean,
  crawl = false,
  extract = false,
  fresh = false,
  suppressAutoIndex = false,
  context?: FetchContext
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
  const config = getConfig();
  if (Array.isArray(url)) {
    const urls = capInputs(url);
    const budget = config.output.request_budget_ms;
    const budgetMs = typeof budget === "number" && budget > 0 ? budget : 300_000;
    // REQ-021: leave a 150 ms completion guard so the batch can finalize and
    // report before the outer tool budget aborts it.
    const innerBudgetMs =
      context?.deadlineMs !== undefined
        ? Math.max(1, context.deadlineMs - Date.now() - 150)
        : budgetMs;
    const batchController = new AbortController();
    const batchSignal = context?.signal
      ? AbortSignal.any([context.signal, batchController.signal])
      : batchController.signal;
    const timeoutEnvelope = (u: string) =>
      `[ERROR] ${json(err("none", "internal_error", `Fetch for ${u} exceeded the shared request budget`, providerRemediation("Retry the URL individually or raise output.request_budget_ms")))}`;
    const onThrow = (e: unknown) =>
      `[ERROR] ${json(err("none", "internal_error", sanitizeErrorMessage(e instanceof Error ? e.message : String(e)), providerRemediation("Retry the URL individually to isolate the failure")))}`;
    // REQ-021: one failed or thrown URL is reported per input; it never
    // discards the sibling results. A single shared deadline bounds the batch:
    // already-settled envelopes are kept and only unfinished slots receive the
    // per-URL timeout envelope when the deadline fires.
    const envelopes: Array<string | undefined> = new Array(urls.length);
    const tasks = urls.map(async (u, index) => {
      try {
        envelopes[index] = await doFetchPage(
          u,
          renderer,
          maxLength,
          question,
          passageSize,
          maxPassages,
          detectDate,
          crawl,
          extract,
          fresh,
          suppressAutoIndex,
          { signal: batchSignal },
        );
      } catch (e) {
        envelopes[index] = onThrow(e);
      }
    });
    await raceWithDeadline(Promise.all(tasks), innerBudgetMs, () => batchController.abort());
    const finalEnvelopes = urls.map((u, i) => envelopes[i] ?? timeoutEnvelope(u));
    const merged = mergeItems(urls.map((u, i) => ({ query: u, envelope: finalEnvelopes[i] })), {
      order: "input",
    });
    if (merged.meta && Array.isArray(merged.meta.per_query)) {
      const errors = (merged.meta.per_query as Array<{ query?: unknown; status?: unknown; error?: unknown }>)
        .filter((row) => row.status === "error")
        .map((row) => ({ url: row.query, error: row.error }));
      if (errors.length > 0) (merged as unknown as Record<string, unknown>).errors = errors;
    }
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

  const renderers = renderer ? [renderer] : getDispatchChain("content_fetch");
  const attempts: AttemptEntry[] = [];
  const recordAttemptEntry = (entry: AttemptEntry) => attempts.push(entry);
  const configuredFetchMax = config.fetch?.default_max_chars;
  const effectiveMax = maxLength ?? (typeof configuredFetchMax === "number" ? configuredFetchMax : config.output.max_chars);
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
  let kbCacheUnavailable = false;
  if (!crawl && !extract && config.fetch?.cache?.kb_read !== false && isKbConfigured()) {
    if (getKbStoreStatus().state === "locked") {
      kbCacheUnavailable = true;
    } else {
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
    const crawlAttempts: AttemptEntry[] = [];
    let pageAttempts = 0;
    while (queue.length > 0 && pageAttempts < maxPages) {
      const cur = queue.shift()!;
      if (visited.has(cur.url) || cur.depth > maxDepth) continue;
      visited.add(cur.url);
      pageAttempts++;
      let fetched: Awaited<ReturnType<typeof fetchPageContent>>;
      try {
        // REQ-004: the renderer layer is left uncapped so the stripped page text
        // below is the only thing bounded — one clipped page, one full-text file.
        fetched = await fetchPageContent(
          cur.url,
          ["native_fetch"],
          Number.MAX_SAFE_INTEGER,
          allowPrivate,
          false,
          undefined,
          (entry) => crawlAttempts.push(entry),
          undefined,
          context?.signal
        );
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
      if (disp === "store" && !suppressAutoIndex) {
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
      meta: (() => {
        const meta: Record<string, unknown> = {
          query_time_ms: 0,
          fallback_used: false,
          pages: pages.length,
          page_attempts: pageAttempts,
          max_pages: maxPages,
          max_depth: maxDepth,
          ...(truncatedPages > 0 ? { truncated_pages: truncatedPages } : {}),
          ...(policyMeta(policyFlags, policyMode()) ?? {}),
          ...(crawlAttempts.length > 0 ? { attempts: crawlAttempts } : {}),
        };
        Object.assign(
          meta,
          buildNoResultsMeta({
            empty: pages.length === 0,
            reason: pages.length === 0 ? "crawl_empty" : undefined,
            attempts: crawlAttempts,
          })
        );
        return meta;
      })(),
    })}`;
  }

  // REQ-021e: structured-metadata extraction — returns JSON-LD, OpenGraph, and
  // microdata alongside the page content. Uses the raw native_fetch render so
  // the embedded metadata is still present.
  if (extract) {
    let fetched: Awaited<ReturnType<typeof fetchPageContent>>;
    const extractFailures: FetchFailure[] = [];
    try {
      fetched = await fetchPageContent(
        url,
        ["native_fetch"],
        Number.MAX_SAFE_INTEGER,
        allowPrivate,
        false,
        (f) => extractFailures.push(f),
        recordAttemptEntry,
        undefined,
        context?.signal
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
          ...(attempts.length > 0 ? { attempts } : {}),
          ...(taxonomy.cause ? { cause: taxonomy.cause } : {}),
          ...(taxonomy.retry_after_ms !== undefined ? { retry_after_ms: taxonomy.retry_after_ms } : {}),
        })
      )}`;
    }
    // REQ-097: the strictest mode refuses flagged content to the caller.
    const policy = await checkContent(fetched.content, url);
    if (disposition(policy.flagged) === "refuse") {
      return `[ERROR] ${json(err("none", "content_policy_flagged", `Content at ${url} was refused by the content policy (${policy.reason})`, "Configure the content policy or retry with a different source", {
        ...(attempts.length > 0 ? { attempts } : {}),
      }))}`;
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
        ...(attempts.length > 0 ? { attempts } : {}),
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

  let fetched: Awaited<ReturnType<typeof fetchPageContent>>;
  const failures: FetchFailure[] = [];
  const dateController = effectiveDetectDate ? new AbortController() : null;
  const dateSignal = dateController?.signal && context?.signal
    ? AbortSignal.any([context.signal, dateController.signal])
    : dateController?.signal ?? context?.signal;
  const datePromise = effectiveDetectDate
    ? detectPageDate(url, allowPrivate, dateSignal)
    : null;
  try {
    fetched = await fetchPageContent(
      url,
      renderersForUrl(url, renderers, renderer),
      effectiveMax,
      allowPrivate,
      true,
      (failure) => failures.push(failure),
      recordAttemptEntry,
      undefined,
      context?.signal
    );
  } catch (e) {
    dateController?.abort();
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
    dateController?.abort();
    // REQ-021h: a DOI/snapshot fallback is only meaningful for the ordinary
    // page/question path; crawl and structured-extraction keep their contract.
    const fallback =
      crawl || extract
        ? null
        : await resolveFetchFallback(
            url,
            async (target, targetRenderers, opts) => {
            // REQ-021a: the fallback target (an open-access or archived copy) is
            // not the URL the entry guard saw. A refusal here degrades to the
            // metadata branch instead of failing the request, because a
            // metadata-only fallback must still return the bibliographic record
            // (REQ-021h).
            try {
              return await fetchPageContent(
                target,
                targetRenderers,
                effectiveMax,
                allowPrivate,
                true,
                (failure) => failures.push(failure),
                recordAttemptEntry,
                opts,
                context?.signal
              );
            } catch (e) {
              if (e instanceof SsrRefusalError) {
                audit("network_target_refused", target);
                return null;
              }
              throw e;
            }
            },
            renderer ? { renderer } : undefined
          );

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
          ...(kbCacheUnavailable ? { cache: "unavailable" } : {}),
          doi: record.doi,
          ...(record.oa_url ? { oa_url: record.oa_url } : {}),
          ...(record.oa_status ? { oa_status: record.oa_status } : {}),
          ...(attempts.length > 0 ? { attempts } : {}),
        },
      })}`;
    }

    if (fallback?.kind === "content") {
      const fallbackContent = fallback.fetched.content;
      // REQ-097: fallback content still passes the content policy.
      const fallbackPolicy = await checkContent(fallbackContent, url);
      const fallbackDisp = disposition(fallbackPolicy.flagged);
      if (fallbackDisp === "refuse") {
        return `[ERROR] ${json(err("none", "content_policy_flagged", `Content at ${url} was refused by the content policy (${fallbackPolicy.reason})`, "Configure the content policy or retry with a different source", {
          ...(attempts.length > 0 ? { attempts } : {}),
        }))}`;
      }
      if (fallbackDisp === "store" && !suppressAutoIndex) {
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
              ...(kbCacheUnavailable ? { cache: "unavailable" } : {}),
              fallback_kind: fallback.fallback_kind,
              fallback_url: fallback.fetched_url,
              ...(attempts.length > 0 ? { attempts } : {}),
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
          ...(kbCacheUnavailable ? { cache: "unavailable" } : {}),
          fallback_kind: fallback.fallback_kind,
          fallback_url: fallback.fetched_url,
          ...(attempts.length > 0 ? { attempts } : {}),
          ...(policyMeta(fallbackPolicy.flagged ? 1 : 0, policyMode()) ?? {}),
        },
        truncated: truncatedFallback,
      }))}`;
    }

    const taxonomy = failureTaxonomy(failures);
    return `[ERROR] ${json(
      err("none", taxonomy.code, `${taxonomy.message}: ${url}`, taxonomy.remediation, {
        failures,
        ...(attempts.length > 0 ? { attempts } : {}),
        ...(taxonomy.cause ? { cause: taxonomy.cause } : {}),
        ...(taxonomy.retry_after_ms !== undefined ? { retry_after_ms: taxonomy.retry_after_ms } : {}),
      })
    )}`;
  }
  const { slug, content, truncated, elapsed } = fetched;

  // REQ-021g/REQ-021h: a reader body that is an upstream error page is not the
  // requested resource. It is never cached, and the caller gets a fetch error.
  if (!shouldAutoIndex(content)) {
    dateController?.abort();
    return `[ERROR] ${json(err(slug, "fetch_error_page", `The page at ${url} returned an error page instead of content`, "Retry later, or use a different source for this URL", {
      ...(attempts.length > 0 ? { attempts } : {}),
    }))}`;
  }

  // REQ-097: assess before storing; block mode refuses the caller, flag mode
  // returns the content but never stores it.
  const policy = await checkContent(content, url);
  const disp = disposition(policy.flagged);
  if (disp === "refuse") {
    dateController?.abort();
    return `[ERROR] ${json(err("none", "content_policy_flagged", `Content at ${url} was refused by the content policy (${policy.reason})`, "Configure the content policy or retry with a different source", {
      ...(attempts.length > 0 ? { attempts } : {}),
    }))}`;
  }
  const policyNote = policyMeta(policy.flagged ? 1 : 0, policyMode());

  const pageDate = datePromise ? await datePromise : undefined;
  // REQ-021c: a modification timestamp answers "when was this last updated"; a
  // publication timestamp does not, so it is reported as `published_date`
  // instead of being relabelled (F-R4-C-2).
  const dateMeta = dateMetaFrom(pageDate);

  if (disp === "store" && !suppressAutoIndex) {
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
          ...(kbCacheUnavailable ? { cache: "unavailable" } : {}),
          ...(attempts.length > 0 ? { attempts } : {}),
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
        ...(kbCacheUnavailable ? { cache: "unavailable" } : {}),
        ...(attempts.length > 0 ? { attempts } : {}),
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
      ...(kbCacheUnavailable ? { cache: "unavailable" } : {}),
      passages_returned: 0,
      match_quality: matchQuality(undefined, 0),
      processing: buildProcessing([processingEntry({ url, truncated: truncated.truncated })]),
      ...(attempts.length > 0 ? { attempts } : {}),
      ...(policyNote ?? {}),
    },
    ...(truncated.truncated ? { truncated: true, output_path: truncated.outputPath, truncation_hint: "Call fetch_page again with `question` to get the relevant passages instead of reading output_path." } : {}),
  })}`;
}

// REQ-021c: best-effort last-updated detection. Reads the last-modified header
// via a manual-redirect HEAD, then falls back to parsing HTML metadata via a
// manual-redirect GET. Manual redirects avoid following a hop to a new host,
// so the SSRF guard (already asserted for the requested URL) is not bypassed.
// Both requests share one short abortable budget so an unresponsive target
// cannot turn date evidence into a multi-minute response.
export const DATE_DETECTION_TIMEOUT_MS = 5000;

export const DATE_METADATA_MAX_BYTES = 200_000;

export async function detectPageDate(
  url: string,
  allowPrivate: boolean,
  externalSignal?: AbortSignal,
): Promise<{ date: string; source: string; confidence: string; kind: "modified" | "published" } | undefined> {
  const timeoutSignal = AbortSignal.timeout(DATE_DETECTION_TIMEOUT_MS);
  const signal = externalSignal
    ? AbortSignal.any([timeoutSignal, externalSignal])
    : timeoutSignal;
  try {
    // REQ-021a: the date-detection requests also resolve the target so a
    // rebinding hostname cannot reach a private address via this path.
    await assertPublicUrlResolved(url, allowPrivate);
    if (signal.aborted) return undefined;
    const headPromise = (async () => {
      const head = await infobrokerFetch(url, {
        method: "HEAD",
        redirect: "manual",
        providerSlug: "native_fetch",
        signal,
      });
      const headerData: Record<string, string | string[] | undefined> = {};
      head.headers.forEach((v, k) => {
        headerData[k] = v;
      });
      return detectDocumentDate("", headerData);
    })().catch(() => undefined);
    // F-R4-C-6: a manual-redirect HEAD answers 3xx with no body, so the metadata
    // read must follow the redirect chain rather than be skipped. The walk
    // re-applies the SSRF guard at each hop, is bounded by the configured hop
    // cap, and reads at most the metadata prefix rather than the whole page.
    const metadataPromise = fetchFollowRedirects(
      url,
      allowPrivate,
      fetch,
      getConfig().output.max_redirect_hops,
      undefined,
      undefined,
      signal,
      DATE_METADATA_MAX_BYTES,
    )
      .then((html) => detectDocumentDate(html))
      .catch(() => undefined);
    const [headResult, metadataResult] = await Promise.all([headPromise, metadataPromise]);
    // Header evidence is authoritative when present; document metadata is the
    // fallback. Both requests ran concurrently under the shared 5s signal.
    return headResult ?? metadataResult ?? undefined;
  } catch {
    // An unreachable, refused, aborted, or non-HTML target leaves the date undetermined.
    return undefined;
  }
}

// Shared fetch path for fetch_page and search_web deep reading. Walks the
// content_fetch renderer chain, applying throttle, timeout, retry, and
// truncation, and returns the first successful render. Returns null when every
// renderer is exhausted. Date detection, auto-indexing, and response shaping
// remain the caller's responsibility.
// REQ-021a: resolve the target and refuse a private/internal address before any
// renderer receives it. The native path re-guards every redirect hop inside
// fetchFollowRedirects, but every other renderer would dereference the URL on
// our behalf after only the string-level check, so the resolved-address guard
// runs once here, ahead of cooldown checks, throttling, hedging, and dispatch.
export async function fetchPageContent(
  url: string,
  renderers: string[],
  maxChars: number,
  allowPrivate: boolean,
  cleanHtml = false,
  onFailure?: (failure: FetchFailure) => void,
  onAttempt?: (entry: AttemptEntry) => void,
  opts?: { maxAttempts?: number },
  signal?: AbortSignal,
): Promise<{ slug: string; content: string; truncated: ReturnType<typeof maybeTruncate>; elapsed: number } | null> {
  return withGuardedTarget(url, allowPrivate, () =>
    fetchPageContentInner(url, renderers, maxChars, allowPrivate, cleanHtml, onFailure, onAttempt, opts, signal)
  );
}

async function fetchPageContentInner(
  url: string,
  renderers: string[],
  maxChars: number,
  allowPrivate: boolean,
  cleanHtml = false,
  onFailure?: (failure: FetchFailure) => void,
  onAttempt?: (entry: AttemptEntry) => void,
  opts?: { maxAttempts?: number },
  signal?: AbortSignal,
): Promise<{ slug: string; content: string; truncated: ReturnType<typeof maybeTruncate>; elapsed: number } | null> {
  const sink = new AttemptSink();
  const record = (entry: AttemptEntry) => sink.record(entry);
  try {
    return await runFetchAttempts(url, renderers, maxChars, allowPrivate, cleanHtml, onFailure, record, opts, signal);
  } finally {
    for (const entry of sink.entries()) onAttempt?.(entry);
  }
}

async function runFetchAttempts(
  url: string,
  renderers: string[],
  maxChars: number,
  allowPrivate: boolean,
  cleanHtml = false,
  onFailure?: (failure: FetchFailure) => void,
  record?: (entry: AttemptEntry) => void,
  opts?: { maxAttempts?: number },
  externalSignal?: AbortSignal,
): Promise<{ slug: string; content: string; truncated: ReturnType<typeof maybeTruncate>; elapsed: number } | null> {
  const config = getConfig();
  const attempt = async (slug: string, signal?: AbortSignal) => {
    // REQ-021: a renderer cancelled before it starts records nothing — not even
    // a cooldown attempt.
    if (signal?.aborted) {
      record?.(skipAttempt(slug, "cancelled", "hedge_lost"));
      return null;
    }
    // REQ-038: a throttled renderer in cooldown is skipped without a new call.
    // A half-open circuit admits one probe lease; concurrent attempts are refused.
    const probe = claimProbe(slug);
    if (!probe.allowed) {
      sessionStats.recordAttempt(slug, "cooldown");
      recordAttempt(slug, "cooldown");
      record?.(skipAttempt(slug, "cooldown"));
      return null;
    }
    const probeLeased = probe.leased;
    // REQ-033: the fetch path honours the same per-provider quota as search.
    const quota = consumeQuota(slug, config.providers[slug]?.rate_limit);
    if (!quota.allowed) {
      if (probeLeased) releaseProbe(slug);
      sessionStats.recordAttempt(slug, "quota");
      recordAttempt(slug, "quota");
      recordProviderError(slug, "quota exhausted");
      record?.(skipAttempt(slug, "quota_exhausted"));
      return null;
    }
    const attemptController = new AbortController();
    const attemptSignal = signal
      ? AbortSignal.any([signal, attemptController.signal])
      : attemptController.signal;
    let start = 0;
    try {
      const doCall = async (): Promise<string> =>
        withProviderSlot(slug, async () => {
          if (slug === "native_fetch") {
            // REQ-021a: follow redirects hop-by-hop, re-applying the SSRF guard.
            // REQ-021: the cancellation signal rides on every hop, so a losing
            // renderer stops at the next request instead of finishing its walk.
            const boundFetch: FetchLike = (target, init) => fetch(target, { ...init, signal: attemptSignal });
            return fetchFollowRedirects(url, allowPrivate, boundFetch, config.output.max_redirect_hops, undefined, undefined, attemptSignal);
          }
          const provider = resolveProvider(slug);
          if (!provider?.fetchPage) {
            throw new Error(`Provider ${slug} has no fetchPage function`);
          }
          return await provider.fetchPage(url, attemptSignal);
        }, attemptSignal);

      const timeoutMs = config.providers[slug]?.timeout;
      // REQ-030: each attempt is throttled, and the wait stays outside the
      // timeout race so a minimum interval cannot manufacture a timeout.
      const timedCall = async (): Promise<string> => {
        await throttle(slug);
        // REQ-021: a renderer cancelled while waiting for its throttle slot
        // never dispatches.
        attemptSignal.throwIfAborted();
        start = Date.now();
        return withTimeout(doCall(), timeoutMs, () => {
          attemptController.abort();
          return `Provider ${slug} timed out after ${timeoutMs}ms`;
        });
      };
      // REQ-032: retry backoff and count are configurable per provider; a
      // bounded single attempt bypasses retry for archive fallback.
      const raw =
        opts?.maxAttempts === 1
          ? await timedCall()
          : await retryWithBackoff(timedCall, config.providers[slug]);
      // REQ-021: a call that lost the race while its body was being read is
      // discarded without spending quota or recording a serving attempt.
      if (attemptSignal.aborted) {
        record?.(skipAttempt(slug, "cancelled", "hedge_lost"));
        return null;
      }

      // REQ-021f: a renderer that returns an anti-bot challenge rather than the
      // target page is treated as failed, so the chain falls through to the
      // next renderer instead of serving the verification page as content.
      if (isBotChallenge(raw)) {
        // REQ-021h: keep the challenge distinct from a provider failure so the
        // caller can report access_blocked with cause anti_bot.
        onFailure?.({ renderer: slug, kind: "anti_bot", message: "anti-bot challenge" });
        sessionStats.recordAttempt(slug, "error", "anti_bot");
        recordAttempt(slug, "error", Date.now() - start, "anti_bot");
        record?.(classifyAttemptError(new BotChallengeError("anti-bot challenge"), slug));
        return null;
      }

      // native_fetch returns the raw body. Convert HTML to text before it
      // reaches the caller, the passage ranker, or the truncation file.
      const content = cleanHtml && slug === "native_fetch" ? htmlToText(raw) : raw;

      const elapsed = Date.now() - start;
      latency.track(slug, elapsed);
      recordProviderSuccess(slug);
      markCircuitSuccess(slug);
      sessionStats.recordAttempt(slug, "ok");
      recordAttempt(slug, "ok", elapsed);
      record?.({ provider: slug, outcome: "ok", ms: elapsed });
      return { slug, content, truncated: maybeTruncate(content, maxChars), elapsed };
    } catch (e) {
      // REQ-021a: a safety refusal must surface with its distinct code, not
      // as a generic provider failure.
      if (e instanceof SsrRefusalError) throw e;
      // REQ-021: a cancelled renderer is not a provider failure — no cooldown,
      // no error record, no failure classification. A timeout abort is ours,
      // not a cancellation, so it still classifies as a provider failure.
      if (signal?.aborted || (!attemptController.signal.aborted && isCancellation(e))) {
        record?.(skipAttempt(slug, "cancelled", "hedge_lost"));
        return null;
      }
      // REQ-021h: keep each renderer's failure reason so the caller can
      // distinguish a paywall from an anti-bot gate from a network failure.
      const failure = classifyFailure(e, slug);
      onFailure?.(failure);
      record?.({ ...classifyAttemptError(e, slug), ...(start > 0 ? { ms: Date.now() - start } : {}) });
      recordProviderError(slug, e instanceof Error ? e.message : String(e));
      // REQ-038/REQ-038a: one shared circuit policy across fetch, search,
      // citations and corroboration. A target 4xx (404/403/401) describes the
      // page, not a broken renderer, so it does not bench the renderer.
      const providerAttributable =
        failure.kind === "rate_limited" ||
        failure.kind === "anti_bot" ||
        failure.status === undefined ||
        failure.status >= 500;
      if (providerAttributable) recordProviderFailure(slug, e, config, { useDefaultPolicy: true });
      sessionStats.recordAttempt(slug, "error", failure.kind);
      recordAttempt(slug, "error", start > 0 ? Date.now() - start : 0, failure.kind);
      return null;
    } finally {
      if (probeLeased) releaseProbe(slug);
    }
  };

  const hedgeConf = config.output;
  const hedgeEnabled = hedgeConf.hedge_enabled !== false;

  if (hedgeEnabled && renderers.length > 1) {
    // REQ-021 (hedged renderer dispatch): prefer the primary renderer. Hedge a
    // fallback after the primary's latency window and race, giving the primary
    // a short grace window so a marginally-slow primary still serves rather
    // than a lower-quality fallback.
    const primarySlug = renderers[0];
    const hedgeMinMs = hedgeConf.hedge_min_delay_ms ?? 200;
    const hedgeMaxMs = hedgeConf.hedge_max_delay_ms ?? 1500;
    const hedgeGraceMs = hedgeConf.hedge_grace_ms ?? 300;
    const hedgeDelay = computeHedgeDelay(latency.avg(primarySlug), { minMs: hedgeMinMs, maxMs: hedgeMaxMs });

    // REQ-021: one cancellation handle per renderer, so the race can abort the
    // losers the moment it settles.
    const controllers = new Map(renderers.map((slug) => [slug, new AbortController()]));
    const signalFor = (slug: string): AbortSignal => {
      const local = controllers.get(slug)!.signal;
      return externalSignal ? AbortSignal.any([externalSignal, local]) : local;
    };

    const primaryPromise = attempt(primarySlug, signalFor(primarySlug));
    const primaryOutcome = await raceWithDeadline(primaryPromise, hedgeDelay);

    if (primaryOutcome.settled && primaryOutcome.value !== null) {
      return primaryOutcome.value;
    }

    try {
      const winner = await raceFirstSuccess([
        { slug: primarySlug, run: () => primaryPromise },
        ...renderers.slice(1).map((slug) => ({ slug, run: () => attempt(slug, signalFor(slug)) })),
      ], {
        prefer: primarySlug,
        graceMs: hedgeGraceMs,
        signals: renderers.map((slug) => ({ slug, controller: controllers.get(slug)! })),
      });
      for (const slug of renderers) {
        if (slug !== winner.slug) record?.(skipAttempt(slug, "cancelled", "hedge_lost"));
      }
      return winner.value;
    } catch {
      for (const slug of renderers) record?.(skipAttempt(slug, "cancelled", "hedge_lost"));
      return null;
    }
  }

  for (const slug of renderers) {
    const result = await attempt(slug, externalSignal);
    if (result !== null) return result;
  }
  return null;
}

/**
 * Internal fetch seam for manage_kb URL ingest: reuse the normal renderer
 * chain and date detection without scheduling a second auto-index write.
 */
export async function fetchPageForIngest(url: string): Promise<string> {
  return doFetchPage(url, undefined, undefined, undefined, undefined, undefined, undefined, false, false, false, true);
}

// REQ-021: route well-known hosts to their structured renderer before the
// generic Jina/native chain, so Wikipedia/arXiv/Archive/Stack Exchange pages
// do not depend on scraping the rendered HTML.
export function renderersForUrl(url: string, fallback: string[], pinned?: string): string[] {
  // REQ-021: an explicit renderer pin is never displaced by host-specific
  // routing.
  if (pinned !== undefined) return [pinned];
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return fallback;
  }
  const special =
    host === "wikipedia.org" || host.endsWith(".wikipedia.org")
      ? "wikipedia"
      : host === "arxiv.org" || host.endsWith(".arxiv.org")
        ? "arxiv"
        : host === "archive.org" || host.endsWith(".archive.org")
          ? "internet_archive"
          : host.endsWith("stackexchange.com") || host.endsWith("stackoverflow.com")
            ? "stack_exchange"
            : undefined;
  if (!special) return fallback;
  return [special, ...fallback.filter((r) => r !== special)];
}
