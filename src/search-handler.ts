// @implements REQ-020 REQ-020b REQ-020e REQ-020f REQ-020i REQ-021 REQ-021a REQ-021c
import { getConfig, getDispatchChain, providerUsable, providerUnusableReason } from "./config.js";
import { throttle, withProviderSlot } from "./rate-limiter.js";
import { checkQuota, consumeQuota } from "./quota.js";
import { PROVIDERS, resolveProvider } from "./providers/index.js";
import { retryWithBackoff, BotChallengeError, ParseError, RetryableError } from "./retry.js";
import { snapshotSource } from "./preservation.js";
import { ignoredParams, selectChain, demoteQuotaWarnings, crossTaskFallbackChain, preferLanguageCapable, languageUnsupportedProviders, rescueChain, orderByHealth, reserveTierFor } from "./chain.js";
import { ignoredOperators, parseQuery } from "./query.js";
import { compileQuery } from "./query-dialects.js";
import { academicFanoutSlugs, mergeAcademicGroups } from "./academic-merge.js";
import { snowballFromSeed } from "./snowball.js";
import { inCooldown, circuitState, markCircuitSuccess, panicPick, claimProbe, releaseProbe } from "./cooldown.js";
import { recordProviderFailure } from "./provider-resilience.js";
import { recordAttempt } from "./call-log.js";
import { sessionStats } from "./session-stats.js";
import { qualityTier, filterBlocked, isBlocked, qualityScore, DEFAULT_SOURCE_QUALITY_WEIGHT } from "./source-quality.js";
import { SsrRefusalError } from "./lib/url-guard.js";
import { getKbStoreStatus, isKbConfigured, kbSearchAsync, autoIndex, resolveCollectionScope } from "./kb.js";
import { partitionBySufficiency, sufficiencyThresholds } from "./kb-sufficiency.js";
import { checkContent, disposition, policyMode, policyMeta } from "./content-policy.js";
import { audit } from "./audit-log.js";
import type {
  AttemptEntry,
  AttemptOutcome,
  AttemptReason,
  NoResultsReason,
  SearchResult,
  ToolErrorResponse,
  SearchOptions,
  ProviderDiagnostics,
} from "./types.js";
import { recordProviderSuccess, recordProviderError, recordSearchYield, providerSuccessRate } from "./provider-history.js";
import { blendResponseMeta, capInputs, coerceStringArray, mergeItems, mergeKnowledgeBaseResults, type KbRecallState } from "./batch.js";
import { settleBatch } from "./batch-run.js";
import { err, chainExhaustion, providerRemediation } from "./error-envelope.js";
import { orderByRelevance, reconcileResults } from "./dedup.js";
import { rankDocs } from "./embed.js";
import { resolveTaskType, classifyTaskCandidates, MIN_SIGNAL_SCORE } from "./task-type.js";
import { ok, json, latency } from "./tool-responses.js";
import { newsRecencyMultipliers, DEFAULT_NEWS_HALF_LIFE_HOURS } from "./recency.js";
import { requestLimit } from "./normalizer.js";
import {
  compileResearchGroups,
  resolveResearchBudget,
  resolveResearchConcurrency,
  type ResearchGroup,
} from "./research.js";
import { planQuery } from "./query-plan.js";
import { rankPassages } from "./rerank.js";
import { rerankResults } from "./rerank-stage.js";
import { deepRead } from "./deep-search.js";
import type { DeepFetchResult } from "./deep-search.js";
import { effortMeta, resolveDeepBudget, resolveEffort, resolveProviderFanout, selectSearchShape } from "./effort.js";
import { analyzeResults } from "./analysis.js";
import { deriveExpansions } from "./expand.js";
import { computeHedgeDelay, raceFirstSuccess } from "./hedge.js";
import { shouldAutoIndex } from "./fetch-cache.js";
import { sanitizeErrorMessage } from "./lib/sanitize-error.js";
import { TimeoutError, withTimeout } from "./lib/timeout.js";
import { buildDirection, ambiguousRequirements } from "./lib/direction.js";
import { buildProcessing, processingEntry, processingForUrls } from "./processing.js";
import { fuseResults } from "./fusion.js";
import { raceWithDeadline } from "./deadline.js";
import { applyDomainPolicy, matchesPolicy, type DomainPolicy } from "./source-quality.js";
import { isCancellation } from "./fetch-fallback.js";
import { fetchPageContent, detectPageDate, renderersForUrl } from "./fetch-handler.js";
import { buildNoResultsMeta } from "./diagnostic-contract.js";
import { searchRelevance } from "./search-relevance.js";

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

interface FinalizedResults {
  results: SearchResult[];
  blockedCount: number;
  domainPolicyResult: { kept: SearchResult[]; excluded: number; matched: number };
  collapsedCount: number;
  kbMeta: Record<string, unknown>;
  policyNote?: Record<string, unknown>;
  inputCount: number;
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
  const attemptTrail: AttemptEntry[] = [];
  const attemptedBeforeRescue: string[] = [];
  const settledAttempts = new Set<string>();
  const cancelReasons = new Map<string, AttemptReason>();
  const dispatchStart = new Map<string, number>();
  const controllers = new Map<string, AbortController>();
  function controllerFor(slug: string): AbortController {
    let controller = controllers.get(slug);
    if (!controller) {
      controller = new AbortController();
      controllers.set(slug, controller);
    }
    return controller;
  }
  function recordTrailAttempt(entry: AttemptEntry): void {
    if (settledAttempts.has(entry.provider)) return;
    settledAttempts.add(entry.provider);
    attemptTrail.push(entry);
  }
  function recordTrailCancelled(provider: string, reason: AttemptReason): void {
    const started = dispatchStart.get(provider);
    recordTrailAttempt({
      provider,
      outcome: "cancelled",
      ...(started !== undefined ? { ms: Date.now() - started } : {}),
      reason,
    });
  }
  function abortProvider(slug: string, reason: AttemptReason): void {
    cancelReasons.set(slug, reason);
    recordTrailCancelled(slug, reason);
    controllerFor(slug).abort();
  }
  const noteAttempted = (slug: string): void => {
    if (!attemptedBeforeRescue.includes(slug)) attemptedBeforeRescue.push(slug);
  };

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
    const batchSourceQuality = getConfig().source_quality;
    const merged = mergeItems(queries.map((q, i) => ({ query: q, envelope: envelopes[i] })), {
      order: "query-relevance",
      qualityWeight:
        batchSourceQuality?.enabled === false
          ? 0
          : batchSourceQuality?.weight ?? DEFAULT_SOURCE_QUALITY_WEIGHT,
      qualityScore: (row) => qualityScore(row.url, batchSourceQuality),
    });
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
  // REQ-065: resolve the active collection scope once at the tool boundary.
  const collectionScope = resolveCollectionScope(collection);

  // REQ-076a: blend keeps the KB rows as a seed for the external response
  // instead of replacing it. `kbRecall` reports which path the request took.
  let kbCached: SearchResult[] = [];
  let blendKbPromise: Promise<SearchResult[]> | null = null;
  let kbRecall: KbRecallState = deep ? "not_applicable" : "unavailable";
  let chain: string[] = [];
  let primarySlug = "";

  // REQ-020g/REQ-020h/REQ-064/REQ-076a/REQ-097/REQ-124/REQ-133: one filter
  // stage and one response stage. Every successful search path funnels through
  // them, so no path can skip content policy, the blocklist, domain policy, the
  // KB blend, processing provenance, direction, or ignored-parameter reporting.
  const finalizeResults = async (
    slug: string,
    input: SearchResult[],
    options: { reorder?: boolean; blend?: boolean; policy?: boolean; kb?: boolean } = {},
  ): Promise<FinalizedResults> => {
    const inputCount = input.length;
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
        qualityWeight: sourceQuality?.enabled === false ? 0 : (sourceQuality?.weight ?? DEFAULT_SOURCE_QUALITY_WEIGHT),
        qualityScore: (result) =>
          qualityScore(result.url, sourceQuality) +
          (domainPolicy?.mode === "prefer" && matchesPolicy(result.url, domainPolicy) ? 0.5 : 0),
      });
      collapsedCount = Math.max(0, beforeReconcile - filtered.length);

      // REQ-076a: blend appends the cached KB rows the external tier did not
      // return. An external row wins a URL duplicate because it is fresher.
      const cachedForBlend = blendKbPromise ? await blendKbPromise : kbCached;
      const blended = options.blend === false
        ? { results: filtered, duplicates: 0 }
        : mergeKnowledgeBaseResults(filtered, cachedForBlend);
      // REQ-020g: collapse consumes the provider headroom before the caller's
      // maximum is applied, and the blend is ordered without collapsing across
      // tiers. REQ-020h: the quality weights apply to cached rows too.
      const ordered = orderByRelevance(blended.results, query, {
        qualityWeight: sourceQuality?.enabled === false ? 0 : (sourceQuality?.weight ?? DEFAULT_SOURCE_QUALITY_WEIGHT),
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

    return { results: filtered, blockedCount, domainPolicyResult, collapsedCount, kbMeta, policyNote, inputCount };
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
    fallbackUsed?: boolean;
    includeProviderMeta?: boolean;
    extraMeta?: Record<string, unknown>;
    researchGroups?: ResearchGroup[];
    noResultsReason?: NoResultsReason;
    noResultsAttempts?: AttemptEntry[];
  }): string => {
    const finalized = args.finalized;
    const processing = args.processing ?? processingForUrls(args.results.map((result) => result.url), finalized.collapsedCount);
    const languageUnsupported = languageUnsupportedProviders(args.languageChain ?? [], args.slug, language);
    const includeAttempts =
      args.slug !== primarySlug || attemptTrail.some((entry) => entry.outcome !== "ok");
    const relevance =
      !suggest && !expand && !research && args.results.length > 0
        ? searchRelevance(String(query), args.results)
        : undefined;
    const meta: Record<string, unknown> = {
      query_time_ms: args.elapsed,
      fallback_used: args.fallbackUsed ?? args.slug !== primarySlug,
      collection: collectionScope.reported,
      ...(relevance ? { relevance } : {}),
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
      ...(includeAttempts && attemptTrail.length > 0 ? { attempts: attemptTrail } : {}),
      ...(args.extraMeta ?? {}),
      ...(analyze && args.results.length > 0 ? { analysis: analyzeResults(args.results, config.analysis) } : {}),
    };
    const empty =
      args.results.length === 0 &&
      (!args.researchGroups || args.researchGroups.every((group) => group.results.length === 0));
    const preCount = args.researchGroups
      ? args.researchGroups.reduce((sum, group) => sum + group.results.length, 0)
      : finalized.inputCount;
    const reason = args.noResultsReason ?? (preCount > 0 ? "filtered_empty" : "all_providers_empty");
    Object.assign(meta, buildNoResultsMeta({ empty, reason, attempts: args.noResultsAttempts }));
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
    const annotated = args.results.map((result) =>
      result.source_quality ? result : { ...result, source_quality: qualityTier(result.url, config.source_quality) },
    );
    return `[OK] ${json(ok(args.slug, annotated, meta))}`;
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
          noResultsReason: "suggest_empty",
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
      noResultsReason: "expand_empty",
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
    const allGroupsEmpty = groups.every((group) => group.results.length === 0);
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
      researchGroups: groups,
      noResultsReason: allGroupsEmpty ? "research_empty" : undefined,
      noResultsAttempts: allGroupsEmpty ? groups.flatMap((group) => group.attempts ?? []) : undefined,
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
        noResultsReason: "ambiguous_requirements",
        extraMeta: { no_results: true, deferred_choice: true, task_type: "undetermined" },
      });
    }
  }

  if (isKbConfigured()) {
    if (getKbStoreStatus().state === "locked") {
      kbRecall = "unavailable";
    } else if (deep || research) {
      kbRecall = "not_applicable";
    } else if (fresh === true) {
      kbRecall = "skipped";
    } else if (fresh === "blend") {
      // REQ-076a: blend needs both tiers; start KB recall on the next turn so
      // it overlaps the external provider dispatch instead of preceding it.
      kbRecall = "blended";
      blendKbPromise = new Promise<SearchResult[]>((resolve) => {
        setImmediate(async () => {
          try {
            const kbResults = await kbSearchAsync(query, maxResults, collectionScope.filter);
            const kbMapped = kbResults.map((r) => ({
              title: r.title,
              url: r.source_url,
              snippet: r.snippet,
              source_type: r.source_type,
              provider: "knowledge_base",
            }));
            kbCached = kbMapped.filter((r) => !isBlocked(r.url, config.source_quality));
          } catch {
            kbRecall = "unavailable";
            kbCached = [];
          }
          resolve(kbCached);
        });
      });
    } else {
      try {
        const kbResults = await kbSearchAsync(query, maxResults, collectionScope.filter);
        kbRecall = "miss";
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
          const cachedRows = sufficientResults;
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
            kbRecall = "hit";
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

  let explicitPrimary: string | undefined;
  if (preferredProvider && !config.providers[preferredProvider]?.enabled) {
    // REQ-015: a disabled or undeclared provider is removed from dispatch and
    // SHALL be skipped by all provider-selection logic, even when explicitly
    // requested — never call it.
    return `[ERROR] ${json(err(preferredProvider, "invalid_input", `Provider "${preferredProvider}" is disabled or not configured`, "Choose an enabled provider or omit the provider parameter"))}`;
  } else if (preferredProvider) {
    // REQ-020a: an explicit provider is served first only when it is usable. An
    // unauthenticated one is excluded from selection and the chain serves, with
    // `fallback_used` reporting the substitution and its trail naming why.
    explicitPrimary = providerUsable(preferredProvider, config) ? preferredProvider : undefined;
    if (!explicitPrimary) {
      primarySlug = preferredProvider;
      const unusable = providerUnusableReason(preferredProvider, config);
      if (unusable !== null) {
        recordTrailAttempt({ provider: preferredProvider, outcome: "unusable", reason: unusable });
      }
    }
  }
  if (explicitPrimary) {
    chain = getDispatchChain(taskType).filter((slug) => slug !== explicitPrimary);
  } else {
    chain = getDispatchChain(taskType);
  }
  if (chain.length === 0 && !explicitPrimary) {
    chain = getDispatchChain("general_web");
  }

  // REQ-038: move a half-open provider behind healthy ones and an open
  // provider last, then append the configured reserve tier when the primary is
  // not healthy. The reserve is gated on primary health, not tried always.
  const healthOf = (slug: string) => {
    const state = circuitState(slug);
    return state === "closed" ? ("healthy" as const) : state;
  };
  if (explicitPrimary) {
    // REQ-020a: an explicit provider is pinned at the head of dispatch after
    // the remainder's priority, language, quota, reserve, and health rules,
    // so none of them can silently replace the caller's choice.
    let remainder = selectChain(chain, priority, latency.avg).filter((slug) => slug !== explicitPrimary);
    remainder = preferLanguageCapable(remainder, language);
    remainder = demoteQuotaWarnings(remainder, (slug) =>
      checkQuota(slug, config.providers[slug]?.rate_limit).warning
    );
    const combined = reserveTierFor(
      [explicitPrimary, ...remainder],
      config.reserve ?? [],
      (slug) => checkQuota(slug, config.providers[slug]?.rate_limit),
      (slug) => providerUsable(slug, config),
      config.output.fallback_depth,
    );
    remainder = combined.filter((slug) => slug !== explicitPrimary);
    remainder = orderByHealth(remainder, healthOf);
    chain = [explicitPrimary, ...remainder].slice(0, config.output.fallback_depth);
    chain[0] = explicitPrimary;
    primarySlug = explicitPrimary;
  } else {
    chain = selectChain(chain, priority, latency.avg);
    // REQ-128: prefer providers that honor a caller-supplied language.
    chain = preferLanguageCapable(chain, language);
    // REQ-020a: demote providers at quota warning below non-warning providers.
    chain = demoteQuotaWarnings(chain, (slug) =>
      checkQuota(slug, config.providers[slug]?.rate_limit).warning
    );
    // REQ-020a: the reserve tier is decided on the chain's configured primary
    // before health reordering replaces the head.
    chain = reserveTierFor(
      chain,
      config.reserve ?? [],
      (slug) => checkQuota(slug, config.providers[slug]?.rate_limit),
      (slug) => providerUsable(slug, config),
      config.output.fallback_depth,
    );
    chain = orderByHealth(chain, healthOf);
  }

  if (chain.length === 0) {
    return `[ERROR] ${json(
      err(
        "none",
        "config_error",
        "No active search providers configured",
        "Check config.json",
        attemptTrail.length > 0 ? { attempts: attemptTrail } : undefined
      )
    )}`;
  }

  const opts: SearchOptions = { max_results: maxResults, safe_search: safeSearch, time_range: timeRange as SearchOptions["time_range"], page, region, content_type: contentType, language };
  let lastError: ToolErrorResponse | null = null;
  const diagnosticsByProvider = new Map<string, ProviderDiagnostics>();
  // REQ-002: any rate-limit-attributable failure in the chain makes the final
  // error `rate_limited` in preference to a generic provider-unavailable code.
  let rateLimited = false;
  const quotaExhausted: Record<string, number> = {};
  // Audit quota exhaustion once per provider per session, not on every attempt.
  const quotaAudited = new Set<string>();

  // Filter known-unavailable providers before chain/first-pass selection so a
  // cooling or exhausted provider does not consume a first-pass slot. When all
  // providers are open, keep the chain for panic dispatch and error reporting.
  const allOpen = chain.length > 0 && chain.every((slug) => circuitState(slug) === "open");
  if (!allOpen) {
    const kept: string[] = [];
    for (const slug of chain) {
      if (circuitState(slug) === "open") {
        rateLimited = true;
        lastError = err(slug, "rate_limited", "Provider is cooling down", providerRemediation("Retry after the cooldown window"));
        recordTrailAttempt({ provider: slug, outcome: "cooldown" });
        continue;
      }
      const quota = checkQuota(slug, config.providers[slug]?.rate_limit);
      if (quota.exhausted) {
        quotaExhausted[slug] = quota.daily.remaining;
        lastError = err(
          slug,
          "all_providers_exhausted",
          `Provider ${slug} has exhausted its quota`,
          providerRemediation("Retry after the quota resets"),
          { quota_exhausted: true },
        );
        recordTrailAttempt({ provider: slug, outcome: "quota_exhausted" });
        continue;
      }
      if (!providerUsable(slug, config)) {
        recordTrailAttempt({ provider: slug, outcome: "unusable" });
        continue;
      }
      kept.push(slug);
    }
    if (kept.length > 0) chain = kept;
  }

  if (!preferredProvider) primarySlug = chain[0] ?? "";
  // REQ-038a: when every provider is open, proceed with the most likely to
  // answer instead of failing the whole request. Its open state is bypassed
  // for this one panic probe. An explicit head is never moved by panicPick.
  let panicSlug: string | undefined;
  if (explicitPrimary) {
    const rest = chain.slice(1);
    panicSlug =
      rest.length > 0 && rest.every((slug) => circuitState(slug) === "open")
        ? panicPick(
            rest.map((slug) => ({
              slug,
              successRate: providerSuccessRate(slug),
              p95Ms: latency.p95(slug),
            }))
          )
        : undefined;
    chain = [
      explicitPrimary,
      ...(panicSlug ? [panicSlug, ...rest.filter((slug) => slug !== panicSlug)] : rest),
    ];
  } else {
    panicSlug =
      chain.length > 1 && chain.every((slug) => circuitState(slug) === "open")
        ? panicPick(
            chain.map((slug) => ({
              slug,
              successRate: providerSuccessRate(slug),
              p95Ms: latency.p95(slug),
            }))
          )
        : undefined;
    if (panicSlug) chain = [panicSlug, ...chain.filter((slug) => slug !== panicSlug)];
  }
  attemptedBeforeRescue.push(...chain);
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
    // REQ-031b: a provider cancelled before it starts records no provider
    // failure — no cooldown, no error, no attempt statistic — only the
    // diagnostic cancellation trail entry.
    if (signal?.aborted) {
      recordTrailCancelled(slug, cancelReasons.get(slug) ?? "caller");
      return null;
    }
    // REQ-038: a provider in cooldown is skipped without a new outbound call,
    // even when it is the chain primary. A half-open circuit admits one probe;
    // a concurrent attempt is refused the same way. Panic dispatch bypasses.
    let probeLeased = false;
    if (slug !== panicSlug) {
      const probe = claimProbe(slug);
      if (!probe.allowed) {
        rateLimited = true;
        lastError = err(slug, "rate_limited", "Provider is cooling down", providerRemediation("Retry after the cooldown window"));
        sessionStats.recordAttempt(slug, "cooldown");
        recordAttempt(slug, "cooldown");
        recordTrailAttempt({ provider: slug, outcome: "cooldown" });
        return null;
      }
      probeLeased = probe.leased;
    }
    const attemptController = new AbortController();
    const attemptSignal = signal
      ? AbortSignal.any([signal, attemptController.signal])
      : attemptController.signal;
    let start = 0;
    try {
      const quota = consumeQuota(slug, config.providers[slug]?.rate_limit);
      if (!quota.allowed) {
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
        recordTrailAttempt({ provider: slug, outcome: "quota_exhausted" });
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
        signal: attemptSignal,
        constraints: compiled.constraints,
        task_type: taskType,
        onDiagnostics: (diagnostics) => {
          diagnosticsByProvider.set(slug, diagnostics);
        },
      };
      const doCall = async (): Promise<SearchResult[]> =>
        withProviderSlot(slug, () => provider.search(providerQuery, providerOpts), attemptSignal);

      const timeoutMs = config.providers[slug]?.timeout;
      // REQ-030: every outbound request is throttled, retries included, and the
      // wait stays outside the timeout race so an interval cannot fake a timeout.
      const timedCall = async (): Promise<SearchResult[]> => {
        await throttle(slug);
        // REQ-031b: a provider cancelled while waiting in the throttle queue
        // must not dispatch — the wait can outlast the race.
        attemptSignal.throwIfAborted();
        // Re-check cooldown after a throttle wait; another process or request
        // may have benched the provider while this call was queued. The panic
        // probe is the one deliberate exception to an open circuit.
        if (inCooldown(slug) && slug !== panicSlug) {
          throw new RetryableError("Provider entered cooldown while waiting to dispatch", 429);
        }
        start = Date.now();
        dispatchStart.set(slug, start);
        return withTimeout(doCall(), timeoutMs, () => {
          attemptController.abort();
          return `Provider ${slug} timed out after ${timeoutMs}ms`;
        });
      };
      // REQ-032: retry backoff and count are configurable per provider.
      // REQ-020g/REQ-073: keep the provider headroom until after collapse; the
      // caller's maximum is applied once the result set is final.
      const results = (await retryWithBackoff(timedCall, config.providers[slug])).slice(0, requestLimit(maxResults));

      const startedAt = dispatchStart.get(slug);
      const elapsed = Date.now() - (startedAt ?? start);
      // REQ-034: the attempt was reserved before dispatch, so a transport-level
      // success counts against quota even when the answer is empty.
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
        recordTrailAttempt({
          provider: slug,
          outcome: "empty",
          ...(startedAt !== undefined ? { ms: elapsed } : {}),
        });
        return null;
      }

      const filtered = contentType ? filterByContentType(results, contentType) : results;
      if (filtered.length === 0) {
        recordProviderError(slug, "content_type filter removed all results");
        sessionStats.recordAttempt(slug, "empty");
        recordAttempt(slug, "empty", elapsed);
        recordTrailAttempt({
          provider: slug,
          outcome: "content_filtered",
          ...(startedAt !== undefined ? { ms: elapsed } : {}),
        });
        return null;
      }

      recordProviderSuccess(slug, Date.now(), elapsed);
      recordSearchYield(slug, results.length);
      markCircuitSuccess(slug);
      sessionStats.recordAttempt(slug, "ok");
      recordAttempt(slug, "ok", elapsed);
      recordTrailAttempt({
        provider: slug,
        outcome: "ok",
        ...(startedAt !== undefined ? { ms: elapsed } : {}),
      });

      for (const result of filtered) result.provider = result.provider ?? slug;
      return { slug, filtered, elapsed };
    } catch (e) {
      const isTimeout =
        e instanceof TimeoutError ||
        (e !== null && typeof e === "object" && (e as { name?: unknown }).name === "TimeoutError");
      // REQ-031b: a cancelled loser is not a provider failure — no error
      // record, no cooldown, no attempt statistic. A timeout is a provider
      // failure, even when the underlying fetch names its timeout error with an
      // "aborted" message.
      if (!isTimeout && (signal?.aborted || isCancellation(e))) {
        recordTrailCancelled(slug, cancelReasons.get(slug) ?? "caller");
        return null;
      }
      const msg = e instanceof Error ? e.message : String(e);
      recordProviderError(slug, msg);
      // REQ-038/REQ-038a: classify the failure and bench it on the configured
      // ladder through the shared resilience policy.
      recordProviderFailure(slug, e, config, { useDefaultPolicy: true });
      const isRateLimited =
        e instanceof BotChallengeError || (e instanceof RetryableError && e.status === 429);
      if (isRateLimited) {
        rateLimited = true;
        lastError = err(slug, "rate_limited", msg, providerRemediation("Retry after the cooldown window"));
      } else if (e instanceof ParseError) {
        lastError = err(slug, "parse_error", msg, providerRemediation("Trying next provider in fallback chain"));
      } else {
        lastError = err(slug, "provider_unavailable", msg, providerRemediation("Trying next provider in fallback chain"));
      }
      const code = isRateLimited
        ? "rate_limited"
        : e instanceof ParseError
          ? "parse_error"
          : "provider_unavailable";
      const outcome: AttemptOutcome = isTimeout
        ? "timeout"
        : isRateLimited
          ? "rate_limited"
          : e instanceof ParseError
            ? "parse_error"
            : "provider_unavailable";
      sessionStats.recordAttempt(slug, "error", code);
      const startedAt = dispatchStart.get(slug);
      const errorMs = startedAt !== undefined ? Date.now() - startedAt : undefined;
      recordAttempt(slug, "error", errorMs ?? 0, code);
      recordTrailAttempt({
        provider: slug,
        outcome,
        ...(errorMs !== undefined ? { ms: errorMs } : {}),
      });
      return null;
    } finally {
      if (probeLeased) releaseProbe(slug);
    }
  };

  // REQ-139: opt-in quality mode fans out to independent providers, fuses
  // their lists by reciprocal rank, and reports consensus via `found_by`.
  if (priority === "quality" && !preferredProvider && config.quality?.enabled !== false) {
    const started = Date.now();
    const maxLatency = config.quality?.max_latency_ms ?? 4000;
    const fanout = chain.slice(0, resolveProviderFanout(resolvedEffort, config.quality?.fuse_providers));
    for (const slug of fanout) controllerFor(slug);
    try {
      // REQ-139: the ceiling is enforced, not just reported. A deadline race
      // releases the response even when a provider ignores the abort signal,
      // and groups are collected as they settle so a partial fused answer is usable.
      const collected: Array<{ slug: string; filtered: SearchResult[]; elapsed: number }> = [];
      const abortUnsettled = (): void => {
        for (const slug of fanout) {
          if (!settledAttempts.has(slug)) abortProvider(slug, "quality_deadline");
        }
      };
      const outcome = await raceWithDeadline(
        Promise.all(
          fanout.map(async (slug) => {
            const entry = await attempt(slug, controllerFor(slug).signal);
            if (entry) collected.push(entry);
          }),
        ),
        maxLatency,
        () => abortUnsettled(),
      );
      // Cancel any straggler that outlived the ceiling, whether or not the
      // deadline itself elapsed.
      abortUnsettled();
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
          { attempts: attemptTrail },
        ))}`;
      }
      if (groups.length > 0) {
        const fused = fuseResults(groups, {
          k: config.quality?.rrf_k ?? 60,
          maxResults,
        });
        // REQ-020n: second-stage reranking (enabled by default) reorders only the
        // fused top-N; the tail keeps its fused order.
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
          noResultsAttempts: attemptTrail,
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
            ...(groups.length === 1 && diagnosticsByProvider.get(groups[0]!.provider)
              ? { provider_diagnostics: diagnosticsByProvider.get(groups[0]!.provider) }
              : {}),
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
      // Every provider settled empty before the deadline: return the explicit
      // zero-result answer instead of falling through and re-attempting them.
      const emptyFinalized = await finalizeResults("none", [], { policy: false, reorder: false, kb: false });
      return finalizeResponse({
        slug: "none",
        results: [],
        elapsed: Date.now() - started,
        finalized: emptyFinalized,
        directionBlock: direction(chain),
        processing: processingForUrls([], 0),
        ignoredParamsOverride: [],
        fallbackUsed: fanout.length > 1,
        includeProviderMeta: false,
        noResultsReason: attemptTrail.some((entry) => entry.outcome === "content_filtered")
          ? "filtered_empty"
          : "all_providers_empty",
        noResultsAttempts: attemptTrail,
        extraMeta: { task_type: taskType, no_results: true },
      });
    } finally {
      for (const slug of fanout) controllers.delete(slug);
    }
  }

  // Shape the winner's results into the response. `fallback_used` now means
  // "the serving provider was not the chain's first-choice provider" (the
  // hedge raced ahead of the primary), not merely "a provider errored".
  const buildSuccess = async (slug: string, filtered: SearchResult[], elapsed: number, rescued: string[] = []): Promise<string> => {
    const servingDiagnostics = diagnosticsByProvider.get(slug);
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
          let fetched: Awaited<ReturnType<typeof fetchPageContent>>;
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
        noResultsAttempts: attemptTrail,
        extraMeta: {
          deep: true,
          pages_read: deepMeta.pages_read,
          ...(servingDiagnostics ? { provider_diagnostics: servingDiagnostics } : {}),
        },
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
      noResultsAttempts: attemptTrail,
      ...(servingDiagnostics ? { extraMeta: { provider_diagnostics: servingDiagnostics } } : {}),
    });
  };

  // REQ-020a: an explicit provider is never hedged. A usable explicit provider
  // is attempted alone first, then the remaining chain runs sequentially; an
  // enabled-but-unusable one already recorded its trail entry and the fallback
  // chain runs sequentially.
  if (preferredProvider) {
    try {
      if (explicitPrimary) {
        noteAttempted(explicitPrimary);
        const r = await attempt(explicitPrimary, controllerFor(explicitPrimary).signal);
        if (r) return buildSuccess(r.slug, r.filtered, r.elapsed);
        for (const slug of chain.slice(1)) {
          noteAttempted(slug);
          const fr = await attempt(slug, controllerFor(slug).signal);
          if (fr) return buildSuccess(fr.slug, fr.filtered, fr.elapsed);
        }
      } else {
        for (const slug of chain) {
          noteAttempted(slug);
          const r = await attempt(slug);
          if (r) return buildSuccess(r.slug, r.filtered, r.elapsed);
        }
      }
    } finally {
      for (const slug of chain) controllers.delete(slug);
    }
  }

  // REQ-020a / D-072: an academic query fans out to the bounded scholarly trio
  // in parallel and merges by identifier before the shared filter stage. A
  // seed query also snowballs into its citations and references.
  if (taskType === "academic" && !preferredProvider && !deep) {
    const fanout = academicFanoutSlugs(chain).filter((slug) => providerUsable(slug, config));
    if (fanout.length > 1) {
      const started = Date.now();
      const snowballPromise = snowballFromSeed(String(query)).catch(() => null);
      const settled = await Promise.all(fanout.map((slug) => attempt(slug)));
      const groups = settled
        .filter((entry): entry is { slug: string; filtered: SearchResult[]; elapsed: number } => entry !== null)
        .map((entry) => ({ provider: entry.slug, results: entry.filtered }));
      const snowball = await snowballPromise;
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
          noResultsAttempts: attemptTrail,
          extraMeta: {
            academic_fanout: { providers: groups.map((group) => group.provider), merged: merged.length },
            ...(snowball ? { snowballed: { citations: snowball.citations, references: snowball.references } } : {}),
          },
        });
      }
    }
  }

  if (!preferredProvider) {
    if (hedgeEnabled && chain.length > 1) {
      // REQ-031 (hedged dispatch): run the primary alone for its hedge window;
      // if it has not answered by then (or fails), race the remaining providers
      // and take the first non-empty success, bounding worst-case latency.
      const hedgeDelay = computeHedgeDelay(latency.avg(primarySlug), { minMs: hedgeMinMs, maxMs: hedgeMaxMs });

      // REQ-031b: one cancellation handle per provider, so the race aborts the
      // losers the moment it settles.
      for (const slug of chain) controllerFor(slug);
      const signalFor = (slug: string): AbortSignal => controllerFor(slug).signal;
      try {
        const primaryPromise = attempt(primarySlug, signalFor(primarySlug));
        const primaryOutcome = await raceWithDeadline(primaryPromise, hedgeDelay);

        if (primaryOutcome.settled && primaryOutcome.value !== null) {
          return buildSuccess(primaryOutcome.value.slug, primaryOutcome.value.filtered, primaryOutcome.value.elapsed);
        }

        for (const slug of chain) cancelReasons.set(slug, "hedge_lost");
        try {
          const winner = await raceFirstSuccess<{ slug: string; filtered: SearchResult[]; elapsed: number }>(
            [
              { slug: primarySlug, run: () => primaryPromise },
              ...chain.slice(1).map((slug) => ({ slug, run: () => attempt(slug, signalFor(slug)) })),
            ],
            { signals: chain.map((slug) => ({ slug, controller: controllerFor(slug) })) },
          );
          for (const slug of chain) {
            if (slug !== winner.value.slug) recordTrailCancelled(slug, "hedge_lost");
          }
          return buildSuccess(winner.value.slug, winner.value.filtered, winner.value.elapsed);
        } catch {
          // every provider failed — fall through to the shared handling below
        }
      } finally {
        for (const slug of chain) controllers.delete(slug);
      }
    } else {
      for (const slug of chain) {
        noteAttempted(slug);
        const result = await attempt(slug);
        if (result !== null) {
          return buildSuccess(result.slug, result.filtered, result.elapsed);
        }
      }
    }
  }

  // REQ-031: a search-capable provider that was never attempted can rescue the
  // chain — whether it ended on errors or on empty results. A keyed provider is
  // the common case when every keyless provider is blocked from this host.
  if (lastError !== null) {
    // REQ-031a: before failing a non-general_web task, retry the general_web
    // chain (minus providers already attempted) so a narrow specialized chain
    // does not fail while a broader web chain could still answer.
    const crossTaskChain = crossTaskFallbackChain(
      taskType,
      chain,
      selectChain(getDispatchChain("general_web"), undefined, latency.avg)
    ).filter((slug) => !attemptedBeforeRescue.includes(slug));
    for (const slug of crossTaskChain) {
      noteAttempted(slug);
      const result = await attempt(slug);
      if (result !== null) {
        return buildSuccess(result.slug, result.filtered, result.elapsed);
      }
    }
  }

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
    noteAttempted(slug);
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
    const cachedForFailure = blendKbPromise ? await blendKbPromise : kbCached;
    if (cachedForFailure.length > 0) {
      // REQ-020h: the failure path serves the same cached rows, so it takes the
      // same source-quality ordering before the response bound applies.
      const finalized = await finalizeResults("knowledge_base", cachedForFailure, { policy: false, blend: false, kb: false });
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
        attempted: [...attemptedBeforeRescue],
        attempts: attemptTrail,
      })
    )}`;
  }
  const empty = await finalizeResults("none", [], { policy: false, reorder: false, kb: false });
  const contentFiltered = attemptTrail.some((entry) => entry.outcome === "content_filtered");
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
    noResultsReason: contentFiltered ? "filtered_empty" : "all_providers_empty",
    noResultsAttempts: attemptTrail,
    extraMeta: { task_type: taskType, no_results: true },
  });
}

