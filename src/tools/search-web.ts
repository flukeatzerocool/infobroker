// @implements REQ-020 REQ-020d REQ-020e REQ-021i REQ-076a REQ-120a
// search-web.ts — the infobroker_search_web registration: input schema,
// description, annotations, handler, and the structured-fact enrichment.
import { z } from "zod";
import { SEARCHABLE_TASK_TYPES } from "../task-type.js";
import { REPORT_AUDIENCES } from "../lib/direction.js";
import { envelopeOutputSchema } from "../output-schema.js";
import { json } from "../tool-responses.js";
import { doWebSearch } from "../search-handler.js";
import { mergeIgnoredParams } from "../structured-output.js";
import { parseEnvelope } from "../batch.js";
import type { SearchResult } from "../types.js";
import { applyFactsToEnvelope, enrichStructuredFacts } from "../structured-fact.js";
import type { ToolContext } from "../tool-registration.js";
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
      collection: z.string().optional().describe("Knowledge-base collection to recall from; \"*\" searches all collections, and omitted uses the configured default (scopes KB recall only; ignored when fresh is true)"),
      content_type: z.enum(["docs", "issue", "changelog", "blog", "spec", "all"]).optional().default("all").describe("Source kind to search: docs, issue, changelog, blog, spec, or all (default all)"),
      region: z.string().optional().describe("ISO region/country code (e.g. 'us-en', 'DE')"),
      language: z.string().optional().describe("Preferred result language (ISO 639-1, e.g. 'de'). Providers that cannot honor it report it in meta.ignored_params"),
      include_domains: z.array(z.string()).max(300).optional().describe("Domains to restrict or prefer (max 300). Matching is case-insensitive and a domain matches its subdomains; an empty list is a no-op"),
      include_domains_mode: z.enum(["restrict", "prefer"]).optional().default("restrict").describe("How include_domains applies: restrict returns only matching hosts, prefer ranks them ahead without excluding any (default restrict)"),
      audience: z.enum(REPORT_AUDIENCES).optional().describe("Who will read the result — executive, analyst, engineer, policy, legal, journalist, investor, or general — recorded in the direction block; the report standard defines the manifest audience field and uses it to set depth and emphasis, never facts."),
}).passthrough();

export function registerSearchWeb(ctx: ToolContext): void {
  ctx.instrumentTool(
    "infobroker_search_web",
    {
      title: "Web Search",
      description: "Search the web, encyclopedia, academic, and code sources through one interface with automatic provider selection and a fallback chain. Use when you need broad or batched search, query autocomplete (suggest), query expansion (expand), ranked passages from the top pages (deep), or a multi-variant research compile that deep-reads each variant (research), and optional in-process analysis of the returned results (analyze: topics, entities, clusters, timeline). Do NOT use for a URL you already have (use infobroker_fetch_page), for high-stakes claim verification (use infobroker_verify_claims), for stored-report recall (use infobroker_manage_kb search), or for academic citations (use infobroker_get_citations). Caches results in the local knowledge base, enforces per-provider rate limits, and needs no API key for the free providers. `task_type` forces a dispatch chain (for example academic) when the automatic classification picks the wrong one. `fresh: false` keeps KB-first sufficiency, `fresh: true` skips KB recall and searches external providers, and `fresh: 'blend'` keeps cached KB results alongside fresh external results. `collection` scopes KB recall to a named collection, `'*'` searches every collection, and omission uses the configured default; the response reports the resolved value in `meta.collection`. `audience` records who will read the result and is echoed in `meta.direction` with the executed task type, reading depth, result bound and provider pool. When two task types are equally supported and would reach different providers, the tool returns both candidate requirements with an empty result list (`meta.direction.ambiguous`) instead of searching, so the caller can re-issue with `task_type`. `include_domains` restricts results to or prefers listed domains (`include_domains_mode`: restrict filters, prefer ranks them ahead), on top of the configured blocklist; the response reports the matched and excluded counts. An array `query` is searched in parallel and merged, and a failed element is reported in `meta.per_query` without failing the batch. A measurable attribute (attendance, population, area, elevation, percentage, date) returns a sourced `facts` entry before prose, with `meta.fact_status`. Returns a JSON envelope prefixed `[OK]` or `[ERROR]` with status, provider, results, and meta. `effort` selects the budget tier (quick, standard, or deep; standard by default) that sets provider fan-out, research variant count, deep-read page count, and read concurrency; it applies to the deep or research shape, which the flags select. `priority` is orthogonal: `quality` still triggers fusion and `speed` does not. For a research compile, `sub_questions` (max 8) replaces the derived variants and the plan is echoed in `meta.plan`.",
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
}
