// @implements REQ-020 REQ-020b REQ-020e REQ-020f REQ-020i REQ-021 REQ-021a REQ-021c
import { getConfig, getDispatchChain, providerUsable } from "./config.js";
import { throttle } from "./rate-limiter.js";
import { increment, checkQuota } from "./quota.js";
import { PROVIDERS, resolveProvider } from "./providers/index.js";
import { retryWithBackoff, ParseError, RetryableError, BotChallengeError } from "./retry.js";
import { snapshotSource } from "./preservation.js";
import { ignoredParams, selectChain, demoteQuotaWarnings, crossTaskFallbackChain, preferLanguageCapable, languageUnsupportedProviders, rescueChain, orderByHealth, reserveTierFor } from "./chain.js";
import { ignoredOperators, parseQuery } from "./query.js";
import { compileQuery } from "./query-dialects.js";
import { academicFanoutSlugs, mergeAcademicGroups } from "./academic-merge.js";
import { snowballFromSeed } from "./snowball.js";
import { shouldCooldown, markCooldown, inCooldown, cooldownDurationMs, circuitState, circuitOpenCount, markCircuitSuccess, panicPick } from "./cooldown.js";
import { decideCircuit, DEFAULT_CIRCUIT_POLICY, type CircuitErrorClass, type CircuitPolicyConfig } from "./circuit-policy.js";
import { recordAttempt } from "./call-log.js";
import { sessionStats } from "./session-stats.js";
import { filterBlocked, isBlocked, qualityScore } from "./source-quality.js";
import { assertPublicUrlResolved, fetchFollowRedirects, SsrRefusalError, type FetchLike } from "./lib/url-guard.js";
import { isBotChallenge } from "./lib/bot-challenge.js";
import { withGuardedTarget } from "./lib/fetch-target.js";
import { isKbConfigured, kbSearch, autoIndex } from "./kb.js";
import { partitionBySufficiency, sufficiencyThresholds } from "./kb-sufficiency.js";
import { checkContent, disposition, policyMode, policyMeta } from "./content-policy.js";
import { audit } from "./audit-log.js";
import type { SearchResult, ToolErrorResponse, SearchOptions } from "./types.js";
import { recordProviderSuccess, recordProviderError, recordSearchYield, bumpFailureStreak, providerSuccessRate } from "./provider-history.js";
import { maybeTruncate } from "./truncate.js";
import { blendResponseMeta, capInputs, coerceStringArray, mergeItems, mergeKnowledgeBaseResults, type KbRecallState } from "./batch.js";
import { settleBatch } from "./batch-run.js";
import { err, chainExhaustion, providerRemediation } from "./error-envelope.js";
import { orderByRelevance, reconcileResults } from "./dedup.js";
import { rankDocs } from "./embed.js";
import { resolveTaskType, classifyTaskCandidates, MIN_SIGNAL_SCORE } from "./task-type.js";
import { ok, json, latency } from "./tool-responses.js";
import { newsRecencyMultipliers, DEFAULT_NEWS_HALF_LIFE_HOURS } from "./recency.js";
import { requestLimit } from "./normalizer.js";
import { compileResearchGroups, resolveResearchBudget, resolveResearchConcurrency } from "./research.js";
import { planQuery } from "./query-plan.js";
import { hasUsableKey } from "./key-pool.js";
import { rankPassages } from "./rerank.js";
import { rerankResults } from "./rerank-stage.js";
import { deepRead } from "./deep-search.js";
import type { DeepFetchResult } from "./deep-search.js";
import { effortMeta, resolveDeepBudget, resolveEffort, resolveProviderFanout, selectSearchShape } from "./effort.js";
import { analyzeResults } from "./analysis.js";
import { detectDocumentDate } from "./datetime.js";
import { deriveExpansions } from "./expand.js";
import { computeHedgeDelay, raceFirstSuccess } from "./hedge.js";
import { infobrokerFetch } from "./http.js";
import { htmlToText } from "./lib/html.js";
import { shouldAutoIndex } from "./fetch-cache.js";
import { sanitizeErrorMessage } from "./lib/sanitize-error.js";
import { withTimeout } from "./lib/timeout.js";
import { buildDirection, ambiguousRequirements } from "./lib/direction.js";
import { buildProcessing, processingEntry, processingForUrls } from "./processing.js";
import { fuseResults } from "./fusion.js";
import { raceWithDeadline } from "./deadline.js";
import { applyDomainPolicy, matchesPolicy, type DomainPolicy } from "./source-quality.js";
import { classifyFailure, isCancellation, type FetchFailure } from "./fetch-fallback.js";

// Server-side content-type classification by URL pattern. Providers cannot all
// honor a content_type filter natively, so Infobroker applies it as a
// post-filter over normalized URLs.
function classifyContentType(url: string): string {
  const u = url.toLowerCase();
  if (/(^|\/)(docs?\.|docs\/(.+))|developer|documentation/.test(u)) return "docs";
  if (/\/issues?\/|github\.com\/[^/]+\/[^/]+\/issues|\/pull\/\d+/.test(u)) return "issue";
  if (/changelog|release-notes|releases|what-?s-new/.test(u)) return "changelog";
  if (/(^|\.)blog\.|(^|\/)(blog|posts|articles)(\/|$)/.test(u)) return "blog";
  if (/\brfc\d+|\bspec\b|standard\b|w3\.org|ietf\.org/.test(u)) return "spec";
  return "all";
}

function filterByContentType(results: SearchResult[], contentType: string): SearchResult[] {
  if (!contentType || contentType === "all") return results;
  return results.filter((r) => classifyContentType(r.url) === contentType);
}

// REQ-020b/REQ-020e/REQ-020f: provider suggestions are shared by the suggest,
// expand, and research paths. An unavailable provider falls through to the
// next one; the callers supply their own query-derived fallback.
export async function collectSuggestions(query: string): Promise<string[]> {
  const config = getConfig();
  for (const [slug, provider] of Object.entries(PROVIDERS)) {
    if (!provider?.suggest) continue;
    if (config.providers[slug] && !config.providers[slug].enabled) continue;
    try {
      return await provider.suggest(query);
    } catch {
      // suggestion provider unavailable — try the next one
    }
  }
  return [];
}

export async function doWebSearch(
  query: string | string[],
  preferredProvider?: string,
  maxResults = 8,
  safeSearch: "on" | "off" | "strict" = "on",
  timeRange?: string,
  page = 1,
  priority?: string,
  suggest = false,
  contentType?: string,
  region?: string,
  language?: string,
  expand = false,
  deep = false,
  research = false,
  fresh: boolean | "blend" = false,
  analyze = false,
  deepBudget?: { remaining: number },
  taskTypeOverride?: string,
  collection?: string,
  audience?: string,
  domainPolicy?: DomainPolicy,
  effort?: string,
  subQuestions?: string[]
): Promise<string> {
  // REQ-020: a union-typed input can arrive as a JSON-encoded array string.
  // Coerce before dispatch so a stringified batch is searched as a batch
  // rather than as one literal query.
  const coercedQuery = coerceStringArray(query);
  if (coercedQuery.error) {
    return `[ERROR] ${json(err("system", "invalid_input", coercedQuery.error.message, coercedQuery.error.remediation))}`;
  }
  if (coercedQuery.values!.length > 1) {
    query = coercedQuery.values!;
  } else {
    query = coercedQuery.values![0];
  }
  if (Array.isArray(query)) {
    const queries = capInputs([...new Set(query)]);
    // A shared fetch budget bounds total page reads across the whole batch
    // (REQ-028): a 5-query deep search must not multiply the page budget.
    const deepBudget = deep ? { remaining: getConfig().deep?.max_total_pages ?? 8 } : undefined;
    // REQ-020i: a failed or thrown element is reported per query; it never
    // fails the batch when another element succeeded.
    const envelopes = await settleBatch(
      queries,
      (q) =>
        doWebSearch(q, preferredProvider, maxResults, safeSearch, timeRange, page, priority, suggest, contentType, region, language, expand, deep, research, fresh, analyze, deepBudget, taskTypeOverride, collection, audience, domainPolicy, effort, subQuestions),
      (_q, e) =>
        `[ERROR] ${json(err("none", "internal_error", sanitizeErrorMessage(e instanceof Error ? e.message : String(e)), providerRemediation("Retry the query individually to isolate the failure")))}`,
    );
    const merged = mergeItems(queries.map((q, i) => ({ query: q, envelope: envelopes[i] })));
    // REQ-127: analysis describes the merged result set, not the first query.
    if (analyze && merged.status === "ok" && (merged.results?.length ?? 0) > 0) {
      merged.meta = { ...(merged.meta ?? {}), analysis: analyzeResults(merged.results as unknown as SearchResult[], getConfig().analysis) };
    }
    // REQ-020l: a batch echoes the same resolved tier as a single request.
    const batchEffort = effortMeta(resolveEffort(selectSearchShape({ effort, deep, research }).tier, getConfig()));
    if (merged.status === "ok") {
      merged.meta = { ...(merged.meta ?? {}), effort: batchEffort };
    }
    return merged.status === "ok" ? `[OK] ${json(merged)}` : `[ERROR] ${json(merged)}`;
  }

  const config = getConfig();
  // REQ-020l: `effort` sets the budget tier; `deep`/`research` select the
  // shape and never override an explicit tier.
  const selection = selectSearchShape({ effort, deep, research });
  const resolvedEffort = resolveEffort(selection.tier, config);

  // Task-type resolution and query parsing run before the mode branches and KB
  // recall so every successful path reports the same request metadata
  // (REQ-020a, REQ-020d, REQ-124, REQ-131).
  const resolvedTaskType = resolveTaskType(query, taskTypeOverride);
  if (resolvedTaskType.error) {
    return `[ERROR] ${json(err("none", "invalid_input", resolvedTaskType.error.message, resolvedTaskType.error.remediation))}`;
  }
  const taskType = resolvedTaskType.taskType;
  const direction = (providers: string[]) =>
    buildDirection({ taskType, taskTypeOverride, audience, language, maxResults, deep, research, providers });
  const parsedQuery = parseQuery(Array.isArray(query) ? query[0] ?? "" : String(query));

  // REQ-076a: blend keeps the KB rows as a seed for the external response
  // instead of replacing it. `kbRecall` reports which path the request took.
  let kbCached: SearchResult[] = [];
  let kbRecall: KbRecallState = deep ? "not_applicable" : "unavailable";
  let chain: string[] = [];
  let primarySlug = "";
  const attemptTrail: Array<{ provider: string; outcome: string; ms?: number }> = [];

  // REQ-020g/REQ-020h/REQ-064/REQ-076a/REQ-097/REQ-124/REQ-133: one filter
  // stage and one response stage. Every successful search path funnels through
  // them, so no path can skip content policy, the blocklist, domain policy, the
  // KB blend, processing provenance, direction, or ignored-parameter reporting.
  interface FinalizedResults {
    results: SearchResult[];
    blockedCount: number;
    domainPolicyResult: { kept: SearchResult[]; excluded: number; matched: number };
    collapsedCount: number;
    kbMeta: Record<string, unknown>;
    policyNote?: Record<string, unknown>;
  }

  const finalizeResults = async (
    slug: string,
    input: SearchResult[],
    options: { reorder?: boolean; blend?: boolean; policy?: boolean; kb?: boolean } = {},
  ): Promise<FinalizedResults> => {
    let filtered = input;
    let policyNote: Record<string, unknown> | undefined;
    if (options.policy !== false) {
      // REQ-097: search results are assessed before storage; in the strictest
      // mode flagged results are also withheld from the response.
      let policyFlags = 0;
      if (policyMode() !== "off") {
        const partitioned = await Promise.all(
          filtered.map(async (r) => ({ r, policy: await checkContent(`${r.title}\n${r.snippet}`, r.url) }))
        );
        policyFlags = partitioned.filter((p) => p.policy.flagged).length;
        const storable = partitioned.filter((p) => disposition(p.policy.flagged) !== "refuse");
        const refused = partitioned.filter((p) => disposition(p.policy.flagged) === "refuse").map((p) => p.r);
        if (refused.length > 0) {
          filtered = filtered.filter((r) => !refused.includes(r));
        }
        autoIndex(storable.map((p) => p.r), slug, undefined, undefined, query, timeRange);
      } else {
        autoIndex(filtered, slug, undefined, undefined, query, timeRange);
      }
      policyNote = policyMeta(policyFlags, policyMode());
    }

    // REQ-020h: remove blocklisted hosts before ordering, and report the count.
    const sourceQuality = config.source_quality;
    const blocked = filterBlocked(filtered, sourceQuality);
    filtered = blocked.kept;
    const blockedCount = blocked.blocked;

    // REQ-020h: the caller's domain policy sits on top of the configured
    // blocklist. Restrict filters; prefer boosts and leaves every result.
    const domainPolicyResult = applyDomainPolicy(filtered, domainPolicy);
    filtered = domainPolicyResult.kept;

    const reorder = options.reorder !== false;
    let collapsedCount = 0;
    let kbMeta: Record<string, unknown> = options.kb === false ? {} : blendResponseMeta({
      kbRecall,
      externalCount: filtered.length,
      finalCount: filtered.length,
      duplicates: 0,
    });
    if (reorder) {
      // REQ-020g/REQ-020h: collapse results expressing the same content across
      // providers and order survivors by semantic relevance adjusted by source
      // quality. The quality path passes reorder:false to keep RRF order.
      const beforeReconcile = filtered.length;
      filtered = reconcileResults(filtered, query, undefined, {
        qualityWeight: sourceQuality?.enabled === false ? 0 : (sourceQuality?.weight ?? 0.15),
        qualityScore: (result) =>
          qualityScore(result.url, sourceQuality) +
          (domainPolicy?.mode === "prefer" && matchesPolicy(result.url, domainPolicy) ? 0.5 : 0),
      });
      collapsedCount = Math.max(0, beforeReconcile - filtered.length);

      // REQ-076a: blend appends the cached KB rows the external tier did not
      // return. An external row wins a URL duplicate because it is fresher.
      const blended = options.blend === false
        ? { results: filtered, duplicates: 0 }
        : mergeKnowledgeBaseResults(filtered, kbCached);
      // REQ-020g: collapse consumes the provider headroom before the caller's
      // maximum is applied, and the blend is ordered without collapsing across
      // tiers. REQ-020h: the quality weights apply to cached rows too.
      const ordered = orderByRelevance(blended.results, query, {
        qualityWeight: sourceQuality?.enabled === false ? 0 : (sourceQuality?.weight ?? 0.15),
        qualityScore: (result) => qualityScore(result.url, sourceQuality),
        // REQ-130: news ordering carries a bounded recency weight, computed
        // over the exact array being ordered so a collapse cannot misalign it.
        ...(taskType === "news"
          ? {
              recencyMultipliers: newsRecencyMultipliers(
                blended.results,
                config.ranking?.news_recency_half_life_hours ?? DEFAULT_NEWS_HALF_LIFE_HOURS,
              ),
            }
          : {}),
      });
      filtered = ordered.slice(0, maxResults);
      const kbInFinal = filtered.filter((result) => result.provider === "knowledge_base").length;
      if (!(options.kb === false)) {
        kbMeta = blendResponseMeta({
          kbRecall,
          externalCount: filtered.length - kbInFinal,
          finalCount: filtered.length,
          duplicates: blended.duplicates,
        });
      }
    } else {
      filtered = filtered.slice(0, maxResults);
    }

    return { results: filtered, blockedCount, domainPolicyResult, collapsedCount, kbMeta, policyNote };
  };

  const finalizeResponse = (args: {
    slug: string;
    results: SearchResult[];
    elapsed: number;
    finalized: FinalizedResults;
    directionBlock: ReturnType<typeof buildDirection>;
    processing?: ReturnType<typeof processingForUrls>;
    ignoredSlug?: string;
    ignoredParamsOverride?: string[];
    languageChain?: string[];
    rescued?: string[];
    showAttempts?: boolean;
    fallbackUsed?: boolean;
    includeProviderMeta?: boolean;
    extraMeta?: Record<string, unknown>;
  }): string => {
    const finalized = args.finalized;
    const processing = args.processing ?? processingForUrls(args.results.map((result) => result.url), finalized.collapsedCount);
    const languageUnsupported = languageUnsupportedProviders(args.languageChain ?? [], args.slug, language);
    const meta: Record<string, unknown> = {
      query_time_ms: args.elapsed,
      fallback_used: args.fallbackUsed ?? args.slug !== primarySlug,
      direction: args.directionBlock,
      processing,
      effort: effortMeta(resolvedEffort),
      // REQ-020d: a filter the server applied itself is reported as applied,
      // not as a provider-ignored parameter.
      ...(contentType && contentType !== "all" ? { server_filters: { content_type: contentType } } : {}),
      ...finalized.kbMeta,
      ...(config.source_quality?.enabled !== false ? { blocked_count: finalized.blockedCount } : {}),
      ...(finalized.policyNote ?? {}),
      ...(finalized.domainPolicyResult && (finalized.domainPolicyResult.excluded > 0 || finalized.domainPolicyResult.matched > 0)
        ? { include_domains: { mode: domainPolicy?.mode ?? "restrict", matched: finalized.domainPolicyResult.matched, excluded: finalized.domainPolicyResult.excluded } }
        : {}),
      ...(languageUnsupported.length > 0 ? { language_unsupported: languageUnsupported } : {}),
      ...(args.rescued && args.rescued.length > 0 ? { rescued_providers: args.rescued } : {}),
      ...(args.showAttempts && attemptTrail.length > 0 ? { attempts: attemptTrail } : {}),
      ...(args.extraMeta ?? {}),
      ...(analyze && args.results.length > 0 ? { analysis: analyzeResults(args.results, config.analysis) } : {}),
    };
    if (args.includeProviderMeta !== false) {
      meta.task_type = taskType;
      meta.quota_remaining = checkQuota(args.slug, config.providers[args.slug]?.rate_limit).daily.remaining;
      meta.ignored_params = args.ignoredParamsOverride ?? [
        ...ignoredParams(args.ignoredSlug ?? args.slug, { safe_search: safeSearch, time_range: timeRange, page, content_type: contentType, region, language }),
        ...(fresh === true && collection ? ["collection"] : []),
      ];
      meta.ignored_operators = ignoredOperators(args.ignoredSlug ?? args.slug, parsedQuery);
    } else if (args.ignoredParamsOverride) {
      meta.ignored_params = args.ignoredParamsOverride;
      meta.ignored_operators = [];
    }
    return `[OK] ${json(ok(args.slug, args.results, meta))}`;
  };

  if (suggest) {
    let lastErr: string | null = null;
    for (const [slug, provider] of Object.entries(PROVIDERS)) {
      if (!provider?.suggest) continue;
      if (config.providers[slug] && !config.providers[slug].enabled) continue;
      try {
        const suggestions = await provider.suggest(query);
        // REQ-020b: order suggestions by semantic relatedness to the query;
        // preserve provider order when no embedding capability is available.
        const ranked = suggestions.length > 1 ? rankDocs(query, suggestions) : [];
        const rankedIndexes = new Set(ranked.map((r) => r.index));
        const ordered = ranked.length > 0
          ? [...ranked.map((r) => suggestions[r.index]), ...suggestions.filter((_, i) => !rankedIndexes.has(i))]
          : suggestions;
        const results: SearchResult[] = ordered.map((s) => ({ title: s, url: "", snippet: s }));
        const finalized = await finalizeResults(slug, results, { policy: false, reorder: false, kb: false });
        return finalizeResponse({
          slug,
          results: finalized.results,
          elapsed: 0,
          finalized,
          directionBlock: direction(getDispatchChain(taskType)),
          processing: processingForUrls([], 0),
          ignoredParamsOverride: [],
          fallbackUsed: false,
          includeProviderMeta: false,
        });
      } catch (e) {
        lastErr = e instanceof Error ? e.message : String(e);
      }
    }
    return `[ERROR] ${json(err("duckduckgo", "provider_unavailable", lastErr ?? "No suggestion-capable provider available", providerRemediation("Retry later")))}`;
  }

  if (expand) {
    const suggestions = await collectSuggestions(query);
    const maxExpansions = config.expand?.max_expansions;
    const expansions = deriveExpansions(query, suggestions, maxExpansions);
    const results: SearchResult[] = expansions.map((s) => ({ title: s, url: "", snippet: s }));
    const finalized = await finalizeResults("duckduckgo", results, { policy: false, reorder: false, kb: false });
    return finalizeResponse({
      slug: "duckduckgo",
      results: finalized.results,
      elapsed: 0,
      finalized,
      directionBlock: direction(getDispatchChain(taskType)),
      processing: processingForUrls([], 0),
      ignoredParamsOverride: [],
      fallbackUsed: false,
      includeProviderMeta: false,
    });
  }

  // REQ-020f: research compile — one call fans out to N derived variants,
  // deep-reads each variant's top pages (bounded per variant), and returns
  // the ranked passages grouped by variant with provenance. Opt-in and
  // token-bounded; report synthesis stays in the client skills.
  if (research) {
    const researchBudget = resolveResearchBudget(resolvedEffort, config.research ?? {});
    const maxVariants = researchBudget.variants;
    const perVariantPages = researchBudget.pagesPerVariant;
    const suggestions = await collectSuggestions(query);
    const plan = planQuery(query, maxVariants, { suggestions, subQuestions });
    const variants = plan.variants.map((variant) => variant.query);
    const researchConcurrency = resolveResearchConcurrency(resolvedEffort.concurrency, config.research?.concurrency);
    const { groups, wall_ms, max_in_flight } = await compileResearchGroups(variants, (variant) => {
      const budget = { remaining: perVariantPages };
      return doWebSearch(
        variant, preferredProvider, maxResults, safeSearch, timeRange, page,
        priority, false, contentType, region, language, false, true, false, false, false, budget,
        taskTypeOverride, collection, undefined, domainPolicy, effort, undefined
      );
    }, { concurrency: researchConcurrency });
    const finalized = await finalizeResults("research", [], { policy: false, reorder: false, kb: false });
    return finalizeResponse({
      slug: "research",
      results: [],
      elapsed: wall_ms,
      finalized,
      directionBlock: direction(getDispatchChain(taskType)),
      processing: processingForUrls([], 0),
      ignoredParamsOverride: [],
      fallbackUsed: false,
      includeProviderMeta: false,
      extraMeta: {
        query,
        // REQ-020i: a research envelope has no top-level results; the grouped
        // payload is `groups`. The empty array keeps a batch element mergeable.
        groups,
        plan,
        research: true,
        kb_recall: "not_applicable",
        variants: groups.length,
        wall_ms,
        max_in_flight,
        ...(analyze && groups.some((group) => group.results.length > 0)
          ? { analysis: analyzeResults(groups.flatMap((group) => group.results), config.analysis) }
          : {}),
      },
    });
  }

  // REQ-131: two equally supported requirements that reach different sources are
  // a choice, not a search. The response names both, performs no outbound call,
  // and a caller proceeds by re-issuing the query with `task_type`.
  if (resolvedTaskType.source === "auto" && !deep && !Array.isArray(query)) {
    const candidates = ambiguousRequirements(classifyTaskCandidates(String(query)), getDispatchChain, MIN_SIGNAL_SCORE);
    if (candidates) {
      const pool = [...new Set(candidates.flatMap((candidate) => candidate.providers))];
      const deferred = await finalizeResults("none", [], { policy: false, reorder: false, kb: false });
      return finalizeResponse({
        slug: "none",
        results: [],
        elapsed: 0,
        finalized: deferred,
        directionBlock: buildDirection({
          taskType: "undetermined",
          taskTypeOverride,
          audience,
          language,
          maxResults,
          deep,
          research,
          providers: pool,
          ambiguousCandidates: candidates,
        }),
        processing: processingForUrls([], 0),
        ignoredParamsOverride: [],
        fallbackUsed: false,
        includeProviderMeta: false,
        extraMeta: { no_results: true, deferred_choice: true, task_type: "undetermined" },
      });
    }
  }

  if (isKbConfigured()) {
    if (deep || research) {
      kbRecall = "not_applicable";
    } else if (fresh === true) {
      kbRecall = "skipped";
    } else {
      try {
        const kbResults = kbSearch(query, maxResults, collection);
        // REQ-076a: a blend reports "blended" even when the cache contributed no
        // row; the count is reported as zero rather than omitted.
        kbRecall = fresh === "blend" ? "blended" : "miss";
        if (kbResults.length > 0) {
          // REQ-076: the admission predicate lives in src/kb-sufficiency.ts so the
          // sufficiency benchmark measures the same code the server runs.
          const sufficientResults = partitionBySufficiency(
            kbResults,
            sufficiencyThresholds(config)
          ).sufficient;
          // REQ-076a: a blend returns both result sets, so the sufficiency
          // thresholds gate KB-first mode only and never drop cached rows a
          // caller explicitly asked to keep.
          const cachedRows = fresh === "blend" ? kbResults : sufficientResults;
          // REQ-028: a deep or research request must still read pages. The KB
          // shortcut returns stored snippets and would otherwise silently skip
          // enrichment, so it applies only to plain searches.
          const kbMapped = cachedRows.map((r) => ({
            title: r.title,
            url: r.source_url,
            snippet: r.snippet,
            source_type: r.source_type,
            provider: "knowledge_base",
          }));
          // REQ-020h: the blocklist applies to stored results too, so a cached
          // page from an excluded domain cannot bypass the policy.
          const kbKept = kbMapped.filter((r) => !isBlocked(r.url, config.source_quality));
          if (kbKept.length > 0) {
            kbRecall = fresh === "blend" ? "blended" : "hit";
            if (fresh === false) {
              const kbProvider = "knowledge_base";
              // REQ-020h: stored hits take the same source-quality ordering as
              // external results, and the block-maximum slice applies after it.
              // REQ-133: cached rows report as served from the cache.
              const finalized = await finalizeResults(kbProvider, kbMapped, { policy: false, blend: false, kb: false });
              const processing = buildProcessing(
                finalized.results.map((result) => processingEntry({ url: result.url, served: "cache", freshness: "stable" })),
                finalized.collapsedCount,
              );
              return finalizeResponse({
                slug: kbProvider,
                results: finalized.results,
                elapsed: 0,
                finalized,
                directionBlock: direction(getDispatchChain(taskType)),
                processing,
                fallbackUsed: false,
                includeProviderMeta: false,
                extraMeta: {
                  task_type: taskType,
                  kb_recall: kbRecall,
                  kb_results: finalized.results.length,
                  ignored_params: ignoredParams(kbProvider, { safe_search: safeSearch, time_range: timeRange, page, content_type: contentType, region, language }),
                  ignored_operators: ignoredOperators(kbProvider, parsedQuery),
                },
              });
            }
            kbCached = kbKept;
          }
        }
      } catch {
        // KB search failed — proceed to external providers
        kbRecall = "unavailable";
      }
    }
  }

  if (preferredProvider && !config.providers[preferredProvider]?.enabled) {
    // REQ-015: a disabled or undeclared provider is removed from dispatch and
    // SHALL be skipped by all provider-selection logic, even when explicitly
    // requested — never call it.
    return `[ERROR] ${json(err(preferredProvider, "invalid_input", `Provider "${preferredProvider}" is disabled or not configured`, "Choose an enabled provider or omit the provider parameter"))}`;
  } else if (preferredProvider) {
    // REQ-020a: an explicit provider is served first only when it is usable. An
    // unauthenticated one is excluded from selection and the chain serves, with
    // `fallback_used` reporting the substitution.
    chain = providerUsable(preferredProvider, config)
      ? [preferredProvider, ...getDispatchChain(taskType).filter((p) => p !== preferredProvider)]
      : getDispatchChain(taskType);
  } else {
    chain = getDispatchChain(taskType);
  }
  if (chain.length === 0) {
    chain = getDispatchChain("general_web");
  }

  chain = selectChain(chain, priority, latency.avg);
  // REQ-020a / §7.4: an explicit provider keeps precedence over the priority
  // chain. Re-inserted before the language and quota reorderings, so neither
  // policy is overridden by the caller's choice.
  if (preferredProvider && providerUsable(preferredProvider, config)) {
    chain = [preferredProvider, ...chain.filter((slug) => slug !== preferredProvider)]
      .slice(0, config.output.fallback_depth);
  }
  // REQ-128: prefer providers that honor a caller-supplied language.
  chain = preferLanguageCapable(chain, language);

  // REQ-020a: demote providers at quota warning below non-warning providers.
  chain = demoteQuotaWarnings(chain, (slug) =>
    checkQuota(slug, config.providers[slug]?.rate_limit).warning
  );

  // REQ-038: move a half-open provider behind healthy ones and an open
  // provider last, then append the configured reserve tier when the primary is
  // not healthy. The reserve is gated on primary health, not tried always.
  const circuitPolicy: CircuitPolicyConfig = config.output.circuit ?? DEFAULT_CIRCUIT_POLICY;
  // REQ-020a: the reserve tier is decided on the chain's configured primary
  // before health reordering replaces the head. The reserve providers are then
  // subject to the same ordering, so an open reserve provider lands last.
  chain = reserveTierFor(
    chain,
    config.reserve ?? [],
    (slug) => checkQuota(slug, config.providers[slug]?.rate_limit),
    (slug) => providerUsable(slug, config),
    config.output.fallback_depth,
  );
  chain = orderByHealth(chain, (slug) => {
    const state = circuitState(slug);
    return state === "closed" ? "healthy" : state;
  });

  if (chain.length === 0) {
    return `[ERROR] ${json(err("none", "config_error", "No active search providers configured", "Check config.json"))}`;
  }

  const opts: SearchOptions = { max_results: maxResults, safe_search: safeSearch, time_range: timeRange as SearchOptions["time_range"], page, region, content_type: contentType, language };
  let lastError: ToolErrorResponse | null = null;
  // REQ-002: any rate-limit-attributable failure in the chain makes the final
  // error `rate_limited` in preference to a generic provider-unavailable code.
  let rateLimited = false;
  const quotaExhausted: Record<string, number> = {};
  // Audit quota exhaustion once per provider per session, not on every attempt.
  const quotaAudited = new Set<string>();

  primarySlug = chain[0] ?? "";
  // REQ-038a: when every provider is open, proceed with the most likely to
  // answer instead of failing the whole request. Its open state is bypassed
  // for this one panic probe.
  const panicSlug = chain.length > 1 && chain.every((slug) => circuitState(slug) === "open")
    ? panicPick(
        chain.map((slug) => ({
          slug,
          successRate: providerSuccessRate(slug),
          p95Ms: latency.p95(slug),
        })),
      )
    : undefined;
  if (panicSlug) chain = [panicSlug, ...chain.filter((slug) => slug !== panicSlug)];
  const hedgeConf = config.output;
  const hedgeEnabled = hedgeConf.hedge_enabled !== false;
  const hedgeMinMs = hedgeConf.hedge_min_delay_ms ?? 200;
  const hedgeMaxMs = hedgeConf.hedge_max_delay_ms ?? 1500;

  // Attempt one provider: throttles, times, retries, applies the content-type
  // filter, and records quota/latency/error bookkeeping. Returns a non-empty
  // success payload, or null to advance the chain (empty results, filter
  // removal, or failure). Bookkeeping is done here so the shared
  // all_providers_exhausted path below stays identical to the sequential chain.
  const attempt = async (
    slug: string,
    signal?: AbortSignal,
  ): Promise<{ slug: string; filtered: SearchResult[]; elapsed: number } | null> => {
    // REQ-031b: a provider cancelled before it starts records nothing — no
    // cooldown, no error, no attempt statistic.
    if (signal?.aborted) return null;
    // REQ-038: a provider in cooldown is skipped without a new outbound call,
    // even when it is the chain primary. The skip is recorded as a rate-limit
    // failure so a fully-cooled chain reports exhaustion rather than empty.
    if (inCooldown(slug) && slug !== panicSlug) {
      rateLimited = true;
      lastError = err(slug, "rate_limited", "Provider is cooling down", providerRemediation("Retry after the cooldown window"));
      sessionStats.recordAttempt(slug, "cooldown");
      recordAttempt(slug, "cooldown");
      attemptTrail.push({ provider: slug, outcome: "cooldown" });
      return null;
    }
    let start = 0;
    try {
      const quota = checkQuota(slug, config.providers[slug]?.rate_limit);
      if (quota.exhausted) {
        quotaExhausted[slug] = quota.daily.remaining;
        // REQ-031: a quota refusal is a provider-attributable failure, not an
        // empty result, so the chain must end in exhaustion rather than an
        // empty success. The shared tail renders `quota_exhausted`.
        lastError = err(
          slug,
          "all_providers_exhausted",
          `Provider ${slug} has exhausted its quota`,
          providerRemediation("Retry after the quota resets"),
          { quota_exhausted: true },
        );
        sessionStats.recordAttempt(slug, "quota");
        recordAttempt(slug, "quota");
        // REQ-098: quota exhaustion is a security-relevant event for the audit
        // trail, recorded once per provider per session.
        if (!quotaAudited.has(slug)) {
          quotaAudited.add(slug);
          audit("quota_exhausted", slug);
        }
        return null;
      }

      const provider = resolveProvider(slug);
      if (!provider?.search) {
        throw new Error(`Provider ${slug} has no search function`);
      }

      // REQ-073: ask for headroom so normalized-out rows do not consume the
      // caller's requested maximum; slice after the provider has normalized.
      // REQ-124/REQ-140: compile the raw query into the provider's dialect. A
      // provider receives only the syntax and structured constraints it can
      // honor; the response still reports the stripped operators.
      const compiled = compileQuery(String(query), slug, timeRange);
      const providerQuery = compiled.query;
      const providerOpts: SearchOptions = {
        ...opts,
        max_results: requestLimit(maxResults),
        signal,
        constraints: compiled.constraints,
        task_type: taskType,
      };
      const doCall = async (): Promise<SearchResult[]> => provider.search(providerQuery, providerOpts);

      const timeoutMs = config.providers[slug]?.timeout;
      // REQ-030: every outbound request is throttled, retries included, and the
      // wait stays outside the timeout race so an interval cannot fake a timeout.
      const timedCall = async (): Promise<SearchResult[]> => {
        await throttle(slug);
        // REQ-031b: a provider cancelled while waiting in the throttle queue
        // must not dispatch — the wait can outlast the race.
        signal?.throwIfAborted();
        start = Date.now();
        return withTimeout(doCall(), timeoutMs, () => `Provider ${slug} timed out after ${timeoutMs}ms`);
      };
      // REQ-032: retry backoff and count are configurable per provider.
      // REQ-020g/REQ-073: keep the provider headroom until after collapse; the
      // caller's maximum is applied once the result set is final.
      const results = (await retryWithBackoff(timedCall, config.providers[slug])).slice(0, requestLimit(maxResults));

      const elapsed = Date.now() - start;
      // REQ-034: a transport-level success counts against quota and latency even
      // when the answer is empty, so those two are recorded before the yield
      // decision.
      increment(slug, config.providers[slug]?.rate_limit);
      latency.track(slug, elapsed);

      // REQ-031: an empty result set is a failure for chain advancement, not a
      // successful answer. Fall through to the next provider — but keep a
      // provider's empty as distinct from a total failure so the final
      // all-empty case is reported as a legitimate zero-result answer.
      // REQ-111b: one call record per attempt, so the outcome is decided once.
      if (results.length === 0) {
        recordProviderError(slug, "empty result set");
        sessionStats.recordAttempt(slug, "empty");
        recordAttempt(slug, "empty", elapsed);
        attemptTrail.push({ provider: slug, outcome: "empty", ms: elapsed });
        return null;
      }

      const filtered = contentType ? filterByContentType(results, contentType) : results;
      if (filtered.length === 0) {
        recordProviderError(slug, "content_type filter removed all results");
        sessionStats.recordAttempt(slug, "empty");
        recordAttempt(slug, "empty", elapsed);
        attemptTrail.push({ provider: slug, outcome: "empty", ms: elapsed });
        return null;
      }

      recordProviderSuccess(slug, Date.now(), elapsed);
      recordSearchYield(slug, results.length);
      markCircuitSuccess(slug);
      sessionStats.recordAttempt(slug, "ok");
      recordAttempt(slug, "ok", elapsed);
      attemptTrail.push({ provider: slug, outcome: "ok", ms: elapsed });

      for (const result of filtered) result.provider = result.provider ?? slug;
      return { slug, filtered, elapsed };
    } catch (e) {
      // REQ-031b: a cancelled loser is not a provider failure — no error
      // record, no cooldown, no attempt statistic.
      if (signal?.aborted || isCancellation(e)) return null;
      const msg = e instanceof Error ? e.message : String(e);
      recordProviderError(slug, msg);
      // REQ-038: a rate-limit or bot-challenge failure puts the provider in
      // cooldown so a burst of requests stops re-hammering it.
      // REQ-038/REQ-038a: classify the failure and bench it on the configured
      // ladder; the open count escalates the bench on repeated failures.
      const status = (e as { status?: unknown }).status;
      const errorClass: CircuitErrorClass =
        e instanceof RetryableError && e.status === 429
          ? "rate_limit"
          : status === 401 || status === 403
            ? "auth"
            : e instanceof BotChallengeError
              ? "captcha"
              : e instanceof ParseError
                ? "parse"
                : status === 408
                  ? "timeout"
                  : typeof status === "number" && status >= 500
                    ? "server"
                    : "timeout";
      const decision = decideCircuit(errorClass, bumpFailureStreak(slug), circuitOpenCount(slug), circuitPolicy);
      // A keyed provider with another usable key rotates credentials instead of
      // benching the whole provider on one key's auth failure.
      const rotateOnly = errorClass === "auth" && hasUsableKey(slug);
      if (!rotateOnly && decision.action === "bench" && decision.bench_ms !== undefined) {
        markCooldown(slug, decision.bench_ms);
      }
      if (e instanceof RetryableError && e.status === 429) {
        rateLimited = true;
        lastError = err(slug, "rate_limited", msg, providerRemediation("Retry after the cooldown window"));
      } else if (e instanceof ParseError) {
        lastError = err(slug, "parse_error", msg, providerRemediation("Trying next provider in fallback chain"));
      } else {
        lastError = err(slug, "provider_unavailable", msg, providerRemediation("Trying next provider in fallback chain"));
      }
      const code =
        e instanceof RetryableError && e.status === 429
          ? "rate_limited"
          : e instanceof ParseError
            ? "parse_error"
            : "provider_unavailable";
      sessionStats.recordAttempt(slug, "error", code);
      recordAttempt(slug, "error", start > 0 ? Date.now() - start : 0, code);
      attemptTrail.push({ provider: slug, outcome: code, ms: start > 0 ? Date.now() - start : 0 });
      return null;
    }
  };

  // REQ-139: opt-in quality mode fans out to independent providers, fuses
  // their lists by reciprocal rank, and reports consensus via `found_by`.
  if (priority === "quality" && !preferredProvider && config.quality?.enabled !== false) {
    const started = Date.now();
    const maxLatency = config.quality?.max_latency_ms ?? 4000;
    const fanout = chain.slice(0, resolveProviderFanout(resolvedEffort, config.quality?.fuse_providers));
    // REQ-139: the ceiling is enforced, not just reported. A deadline race
    // releases the response even when a provider ignores the abort signal, and
    // groups are collected as they settle so a partial fused answer is usable.
    const controller = new AbortController();
    const collected: Array<{ slug: string; filtered: SearchResult[]; elapsed: number }> = [];
    const outcome = await raceWithDeadline(
      Promise.all(
        fanout.map(async (slug) => {
          const entry = await attempt(slug, controller.signal);
          if (entry) collected.push(entry);
        }),
      ),
      maxLatency,
      () => controller.abort(),
    );
    // Cancel any straggler that outlived the ceiling, whether or not the
    // deadline itself elapsed.
    controller.abort();
    const aborted = !outcome.settled;
    const groups = fanout
      .map((slug) => collected.find((entry) => entry.slug === slug))
      .filter((entry): entry is { slug: string; filtered: SearchResult[]; elapsed: number } => entry !== undefined)
      .map((entry) => ({ provider: entry.slug, results: entry.filtered }));
    if (groups.length === 0 && aborted) {
      return `[ERROR] ${json(err(
        "fusion",
        "quality_latency_exceeded",
        `Quality fusion reached its ${maxLatency}ms ceiling before any provider answered`,
        `Retry without the quality intent, or raise quality.max_latency_ms`,
      ))}`;
    }
    if (groups.length > 0) {
      const fused = fuseResults(groups, {
        k: config.quality?.rrf_k ?? 60,
        maxResults,
      });
      // REQ-020n: opt-in second-stage reranking reorders only the fused top-N;
      // the tail keeps its fused order and the default response is unchanged.
      const rerankConfig = config.search?.rerank;
      const reranked = rerankConfig?.enabled
        ? rerankResults(String(query), fused, {
            top_n: rerankConfig.top_n ?? 10,
            mode: rerankConfig.mode ?? "lexical",
          })
        : fused;
      const elapsed = Date.now() - started;
      for (const result of reranked) result.provider = result.provider ?? "fusion";
      // REQ-020g/REQ-020h/REQ-097: quality keeps RRF order and `found_by`, but
      // still runs the filter and report stages (policy, blocklist, domain
      // policy, auto-index) without reordering.
      const finalized = await finalizeResults("fusion", reranked, { reorder: false, blend: false, kb: false });
      return finalizeResponse({
        slug: "fusion",
        results: finalized.results,
        elapsed,
        finalized,
        directionBlock: direction(chain),
        processing: processingForUrls(finalized.results.map((result) => result.url), finalized.collapsedCount),
        ignoredSlug: groups[0]!.provider,
        fallbackUsed: groups.length > 1,
        showAttempts: true,
        extraMeta: {
          quality: {
            mode: "quality",
            providers: groups.map((group) => group.provider),
            max_latency_ms: maxLatency,
            aborted,
            // REQ-139: an aborted fan-out hit the ceiling by definition, so it
            // never reports a met ceiling.
            within_latency: aborted ? false : elapsed <= maxLatency,
          },
          ...(rerankConfig?.enabled
            ? {
                rerank: {
                  enabled: true,
                  mode: rerankConfig.mode ?? "lexical",
                  window: Math.min(rerankConfig.top_n ?? 10, fused.length),
                },
              }
            : {}),
        },
      });
    }
  }

  // Shape the winner's results into the response. `fallback_used` now means
  // "the serving provider was not the chain's first-choice provider" (the
  // hedge raced ahead of the primary), not merely "a provider errored".
  const buildSuccess = async (slug: string, filtered: SearchResult[], elapsed: number, rescued: string[] = []): Promise<string> => {
    for (const result of filtered) {
      result.provider = result.provider ?? slug;
    }
    // REQ-020g/020h/064/076a/097: one filter stage for the normal and deep
    // paths; the response stage below adds the shared provenance metadata.
    const finalized = await finalizeResults(slug, filtered);

    if (deep) {
      const deepConf = config.deep ?? { max_pages: 3, max_total_pages: 8, concurrency: 4, early_exit_score: 0.3, max_ms: 8000, detect_date: false };
      const resolvedDeep = resolveDeepBudget(resolvedEffort, deepConf);
      const maxPages = Math.min(resolvedDeep.pages, deepBudget ? deepBudget.remaining : resolvedDeep.pages);
      const allowPrivateDeep = config.fetch?.allow_private_urls === true;
      const renderers = getDispatchChain("content_fetch");
      const deepMeta = await deepRead(
        query,
        finalized.results,
        deepConf,
        config.fetch?.passage_size ?? 250,
        config.fetch?.max_passages ?? 6,
        maxPages,
        async (url) => {
          let fetched;
          try {
            fetched = await fetchPageContent(url, renderersForUrl(url, renderers), config.output.max_chars, allowPrivateDeep, true);
          } catch (e) {
            // REQ-021a: a refused page falls back to its snippet (REQ-028);
            // REQ-098: the refusal is recorded in the audit trail.
            if (e instanceof SsrRefusalError) {
              audit("network_target_refused", url);
              return null;
            }
            throw e;
          }
          if (!fetched) return null;
          // REQ-097: the strictest mode refuses flagged pages to the caller.
          const policy = await checkContent(fetched.content, url);
          if (disposition(policy.flagged) === "refuse") return null;
          // REQ-122: deep reading reports the snapshot hash and freshness tier
          // alongside the live URL, so the result is kept rather than discarded.
          let snapshot: DeepFetchResult["snapshot"];
          if (config.preservation?.enabled !== false) {
            const snap = snapshotSource({
              url,
              title: url,
              text: fetched.content,
              provider: fetched.slug,
              maxBytes: config.preservation?.max_bytes,
            });
            if (snap) {
              snapshot = {
                snapshot_sha256: snap.snapshot_sha256,
                snapshot_tier: snap.snapshot_tier,
                hash_basis: snap.hash_basis,
                snapshot_url: snap.snapshot_url,
                truncated: snap.truncated,
              };
            }
          }
          return { content: fetched.content, slug: fetched.slug, ...(snapshot ? { snapshot } : {}) };
        },
        {
          detectDate: deepConf.detect_date ? (u: string) => detectPageDate(u, allowPrivateDeep) : undefined,
          rank: rankPassages,
          autoIndex: (r, content, provider) => {
            if (!shouldAutoIndex(content)) return;
            autoIndex([{ title: r.title, url: r.url, snippet: content, ...(r.last_updated ? { source_updated_at: r.last_updated } : {}) }], provider, undefined, "deep");
          },
        },
        { concurrency: resolvedDeep.concurrency }
      );
      if (deepBudget) deepBudget.remaining -= deepMeta.pages_read;
      return finalizeResponse({
        slug,
        results: deepMeta.results,
        elapsed,
        finalized,
        directionBlock: direction(chain),
        languageChain: chain,
        processing: processingForUrls(deepMeta.results.map((result) => result.url), finalized.collapsedCount),
        rescued,
        showAttempts: slug !== primarySlug,
        extraMeta: { deep: true, pages_read: deepMeta.pages_read },
      });
    }

    return finalizeResponse({
      slug,
      results: finalized.results,
      elapsed,
      finalized,
      directionBlock: direction(chain),
      languageChain: chain,
      rescued,
      showAttempts: slug !== primarySlug,
    });
  };

  // REQ-020a / D-072: an academic query fans out to the bounded scholarly trio
  // in parallel and merges by identifier before the shared filter stage. A
  // seed query also snowballs into its citations and references.
  if (taskType === "academic" && !preferredProvider && !deep) {
    const fanout = academicFanoutSlugs(chain).filter((slug) => providerUsable(slug, config));
    if (fanout.length > 1) {
      const started = Date.now();
      const settled = await Promise.all(fanout.map((slug) => attempt(slug)));
      const groups = settled
        .filter((entry): entry is { slug: string; filtered: SearchResult[]; elapsed: number } => entry !== null)
        .map((entry) => ({ provider: entry.slug, results: entry.filtered }));
      const snowball = await snowballFromSeed(String(query)).catch(() => null);
      if (snowball && snowball.results.length > 0) {
        groups.push({ provider: "semantic_scholar_snowball", results: snowball.results });
      }
      if (groups.length > 0) {
        const merged = mergeAcademicGroups(String(query), groups);
        const finalized = await finalizeResults(groups[0]!.provider, merged);
        return finalizeResponse({
          slug: "academic",
          results: finalized.results,
          elapsed: Date.now() - started,
          finalized,
          directionBlock: direction(chain),
          languageChain: chain,
          ignoredSlug: groups[0]!.provider,
          extraMeta: {
            academic_fanout: { providers: groups.map((group) => group.provider), merged: merged.length },
            ...(snowball ? { snowballed: { citations: snowball.citations, references: snowball.references } } : {}),
          },
        });
      }
    }
  }

  if (hedgeEnabled && chain.length > 1) {
    // REQ-031 (hedged dispatch): run the primary alone for its hedge window;
    // if it has not answered by then (or fails), race the remaining providers
    // and take the first non-empty success, bounding worst-case latency.
    const hedgeDelay = computeHedgeDelay(latency.avg(primarySlug), { minMs: hedgeMinMs, maxMs: hedgeMaxMs });

    // REQ-031b: one cancellation handle per provider, so the race aborts the
    // losers the moment it settles.
    const controllers = new Map(chain.map((slug) => [slug, new AbortController()]));
    const signalFor = (slug: string): AbortSignal => controllers.get(slug)!.signal;

    const primaryPromise = attempt(primarySlug, signalFor(primarySlug));
    const primaryOutcome = await raceWithDeadline(primaryPromise, hedgeDelay);

    if (primaryOutcome.settled && primaryOutcome.value !== null) {
      return buildSuccess(primaryOutcome.value.slug, primaryOutcome.value.filtered, primaryOutcome.value.elapsed);
    }

    try {
      const winner = await raceFirstSuccess<{ slug: string; filtered: SearchResult[]; elapsed: number }>(
        [
          { slug: primarySlug, run: () => primaryPromise },
          ...chain.slice(1).map((slug) => ({ slug, run: () => attempt(slug, signalFor(slug)) })),
        ],
        { signals: chain.map((slug) => ({ slug, controller: controllers.get(slug)! })) },
      );
      return buildSuccess(winner.value.slug, winner.value.filtered, winner.value.elapsed);
    } catch {
      // every provider failed — fall through to the shared handling below
    }
  } else {
    for (const slug of chain) {
      const result = await attempt(slug);
      if (result !== null) {
        return buildSuccess(result.slug, result.filtered, result.elapsed);
      }
    }
  }

  // REQ-031: a search-capable provider that was never attempted can rescue the
  // chain — whether it ended on errors or on empty results. A keyed provider is
  // the common case when every keyless provider is blocked from this host.
  let crossTaskAttempted: string[] = [];
  if (lastError !== null) {
    // REQ-031a: before failing a non-general_web task, retry the general_web
    // chain (minus providers already attempted) so a narrow specialized chain
    // does not fail while a broader web chain could still answer.
    const crossTaskChain = crossTaskFallbackChain(taskType, chain, selectChain(getDispatchChain("general_web"), undefined, latency.avg));
    for (const slug of crossTaskChain) {
      crossTaskAttempted.push(slug);
      const result = await attempt(slug);
      if (result !== null) {
        return buildSuccess(result.slug, result.filtered, result.elapsed);
      }
    }
  }

  const attemptedBeforeRescue = [...chain, ...crossTaskAttempted];
  const hadErrorBeforeRescue = lastError !== null;
  const rescue = rescueChain(
    attemptedBeforeRescue,
    config.providers,
    (slug) => providerUsable(slug, config),
    config.output.fallback_depth
  );
  const rescued: string[] = [];
  for (const slug of rescue) {
    rescued.push(slug);
    const result = await attempt(slug);
    if (result !== null) {
      return buildSuccess(result.slug, result.filtered, result.elapsed, rescued);
    }
  }
  // REQ-031: a rescue attempt must not turn an all-empty chain into an error.
  // Only a chain that was already erroring ends in exhaustion.
  if (!hadErrorBeforeRescue) lastError = null;

  // A chain that ended on provider errors is a failure; a chain whose
  // providers all returned empty is a legitimate zero-result answer.
  if (lastError !== null) {
    // REQ-076a: a blend whose external tier failed still returns the cached
    // work instead of degrading a useful answer into an error.
    if (kbCached.length > 0) {
      // REQ-020h: the failure path serves the same cached rows, so it takes the
      // same source-quality ordering before the response bound applies.
      const finalized = await finalizeResults("knowledge_base", kbCached, { policy: false, blend: false, kb: false });
      const processing = buildProcessing(
        finalized.results.map((result) => processingEntry({ url: result.url, served: "cache", freshness: "stable" })),
        finalized.collapsedCount,
      );
      return finalizeResponse({
        slug: "knowledge_base",
        results: finalized.results,
        elapsed: 0,
        finalized,
        directionBlock: direction(chain),
        processing,
        fallbackUsed: true,
        includeProviderMeta: false,
        extraMeta: {
          task_type: taskType,
          kb_recall: "blended",
          kb_results: finalized.results.length,
          kb_duplicates: 0,
        },
      });
    }

    // REQ-031 / REQ-038: report the attempted chain, each quota-exhausted
    // provider's remaining daily quota, and the real cooldown-derived
    // retry_after_ms (also when the cooldown came from a bot challenge).
    return `[ERROR] ${json(
      chainExhaustion(chain, {
        rateLimited,
        quotaExhausted,
        attempted: [...attemptedBeforeRescue, ...rescued],
        attempts: attemptTrail,
      })
    )}`;
  }
  const empty = await finalizeResults("none", [], { policy: false, reorder: false, kb: false });
  return finalizeResponse({
    slug: "none",
    results: [],
    elapsed: 0,
    finalized: empty,
    directionBlock: direction(chain),
    processing: processingForUrls([], 0),
    ignoredParamsOverride: [],
    fallbackUsed: true,
    includeProviderMeta: false,
    extraMeta: { task_type: taskType, no_results: true },
  });
}

// REQ-021c: best-effort last-updated detection. Reads the last-modified header
// via a manual-redirect HEAD, then falls back to parsing HTML metadata via a
// manual-redirect GET. Manual redirects avoid following a hop to a new host,
// so the SSRF guard (already asserted for the requested URL) is not bypassed.
export async function detectPageDate(url: string, allowPrivate: boolean): Promise<{ date: string; source: string; confidence: string; kind: "modified" | "published" } | undefined> {
  try {
    // REQ-021a: the date-detection requests also resolve the target so a
    // rebinding hostname cannot reach a private address via this path.
    await assertPublicUrlResolved(url, allowPrivate);
    const head = await infobrokerFetch(url, { method: "HEAD", redirect: "manual", providerSlug: "native_fetch" });
    const headerData: Record<string, string | string[] | undefined> = {};
    head.headers.forEach((v, k) => (headerData[k] = v));
    let detected = detectDocumentDate("", headerData);
    if (detected) return detected;

    // F-R4-C-6: a manual-redirect HEAD answers 3xx with no body, so the metadata
    // read must follow the redirect chain rather than be skipped. The walk
    // re-applies the SSRF guard at each hop and is bounded by the configured
    // cap, so document metadata is reachable for redirected pages without
    // opening an unguarded hop.
    const html = (
      await fetchFollowRedirects(url, allowPrivate, fetch, getConfig().output.max_redirect_hops)
    ).slice(0, 200000);
    detected = detectDocumentDate(html);
    if (detected) return detected;
    return undefined;
  } catch {
    // An unreachable, refused, or non-HTML target leaves the date undetermined.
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
): Promise<{ slug: string; content: string; truncated: ReturnType<typeof maybeTruncate>; elapsed: number } | null> {
  return withGuardedTarget(url, allowPrivate, () =>
    fetchPageContentInner(url, renderers, maxChars, allowPrivate, cleanHtml, onFailure)
  );
}

async function fetchPageContentInner(
  url: string,
  renderers: string[],
  maxChars: number,
  allowPrivate: boolean,
  cleanHtml = false,
  onFailure?: (failure: FetchFailure) => void,
): Promise<{ slug: string; content: string; truncated: ReturnType<typeof maybeTruncate>; elapsed: number } | null> {
  const config = getConfig();
  const attempt = async (slug: string, signal?: AbortSignal) => {
    // REQ-021: a renderer cancelled before it starts records nothing — not even
    // a cooldown attempt.
    if (signal?.aborted) return null;
    // REQ-038: a throttled renderer in cooldown is skipped without a new call.
    if (inCooldown(slug)) {
      sessionStats.recordAttempt(slug, "cooldown");
      recordAttempt(slug, "cooldown");
      return null;
    }
    // REQ-033: the fetch path honours the same per-provider quota as search.
    if (checkQuota(slug, config.providers[slug]?.rate_limit).exhausted) {
      sessionStats.recordAttempt(slug, "quota");
      recordAttempt(slug, "quota");
      recordProviderError(slug, "quota exhausted");
      return null;
    }
    let start = 0;
    try {
      const doCall = async (): Promise<string> => {
        if (slug === "native_fetch") {
          // REQ-021a: follow redirects hop-by-hop, re-applying the SSRF guard.
          // REQ-021: the cancellation signal rides on every hop, so a losing
          // renderer stops at the next request instead of finishing its walk.
          const boundFetch: FetchLike = (target, init) => fetch(target, { ...init, signal });
          return fetchFollowRedirects(url, allowPrivate, boundFetch, config.output.max_redirect_hops);
        }
        const provider = resolveProvider(slug);
        if (!provider?.fetchPage) {
          throw new Error(`Provider ${slug} has no fetchPage function`);
        }
        return await provider.fetchPage(url, signal);
      };

      const timeoutMs = config.providers[slug]?.timeout;
      // REQ-030: each attempt is throttled, and the wait stays outside the
      // timeout race so a minimum interval cannot manufacture a timeout.
      const timedCall = async (): Promise<string> => {
        await throttle(slug);
        // REQ-021: a renderer cancelled while waiting for its throttle slot
        // never dispatches.
        signal?.throwIfAborted();
        start = Date.now();
        return withTimeout(doCall(), timeoutMs, () => `Provider ${slug} timed out after ${timeoutMs}ms`);
      };
      // REQ-032: retry backoff and count are configurable per provider.
      const raw = await retryWithBackoff(timedCall, config.providers[slug]);
      // REQ-021: a call that lost the race while its body was being read is
      // discarded without spending quota or recording a serving attempt.
      if (signal?.aborted) return null;

      // REQ-021f: a renderer that returns an anti-bot challenge rather than the
      // target page is treated as failed, so the chain falls through to the
      // next renderer instead of serving the verification page as content.
      if (isBotChallenge(raw)) {
        // REQ-021h: keep the challenge distinct from a provider failure so the
        // caller can report access_blocked with cause anti_bot.
        onFailure?.({ renderer: slug, kind: "anti_bot", message: "anti-bot challenge" });
        sessionStats.recordAttempt(slug, "error", "anti_bot");
        recordAttempt(slug, "error", Date.now() - start, "anti_bot");
        return null;
      }

      // native_fetch returns the raw body. Convert HTML to text before it
      // reaches the caller, the passage ranker, or the truncation file.
      const content = cleanHtml && slug === "native_fetch" ? htmlToText(raw) : raw;

      const elapsed = Date.now() - start;
      increment(slug, config.providers[slug]?.rate_limit);
      latency.track(slug, elapsed);
      recordProviderSuccess(slug);
      sessionStats.recordAttempt(slug, "ok");
      recordAttempt(slug, "ok", elapsed);
      return { slug, content, truncated: maybeTruncate(content, maxChars), elapsed };
    } catch (e) {
      // REQ-021a: a safety refusal must surface with its distinct code, not
      // as a generic provider failure.
      if (e instanceof SsrRefusalError) throw e;
      // REQ-021: a cancelled renderer is not a provider failure — no cooldown,
      // no error record, no failure classification.
      if (signal?.aborted || isCancellation(e)) return null;
      // REQ-021h: keep each renderer's failure reason so the caller can
      // distinguish a paywall from an anti-bot gate from a network failure.
      const failure = classifyFailure(e, slug);
      onFailure?.(failure);
      recordProviderError(slug, e instanceof Error ? e.message : String(e));
      // REQ-038: a persistent 5xx/timeout is cooled down like a 429, so a
      // permanently broken provider is not re-hammered on every request.
      const status = (e as { status?: unknown }).status;
      if (typeof status !== "number" || status >= 500) {
        if (bumpFailureStreak(slug) >= 3) {
          markCooldown(slug, cooldownDurationMs(config.output.rate_limit_cooldown_ms));
        }
      }
      if (shouldCooldown(e)) {
        markCooldown(slug, cooldownDurationMs(config.output.rate_limit_cooldown_ms));
      }
      sessionStats.recordAttempt(slug, "error", failure.kind);
      recordAttempt(slug, "error", start > 0 ? Date.now() - start : 0, failure.kind);
      return null;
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
    const signalFor = (slug: string): AbortSignal => controllers.get(slug)!.signal;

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
      return winner.value;
    } catch {
      return null;
    }
  }

  for (const slug of renderers) {
    const result = await attempt(slug);
    if (result !== null) return result;
  }
  return null;
}

// REQ-021: route well-known hosts to their structured renderer before the
// generic Jina/native chain, so Wikipedia/arXiv/Archive/Stack Exchange pages
// do not depend on scraping the rendered HTML.
export function renderersForUrl(url: string, fallback: string[]): string[] {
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
