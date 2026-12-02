# Search Architecture Review: Infobroker Against the State of the Art

> Superseded by the 2026-12-02 licence-compliance plan; provider recommendations are historical.

```report-manifest
{
  "shape": "Deep-Dive",
  "audience": "engineer",
  "target_length": 3000,
  "language": "en",
  "as_of": "2026-12-01",
  "handling": "TLP:CLEAR",
  "methodology": "Read the working tree (v2026.11.16) for the search path, dispatch config, 26 provider adapters, ranking and evaluation; compared it with primary engine/API documentation and IR literature gathered in four parallel research streams. No live provider calls were made from this review.",
  "assumptions": [
    "The deployed provider set matches config.json (no config.local.json overrides).",
    "Vendor documentation pages describe the current API surface; undocumented behaviour was not relied on unless a live probe confirmed it.",
    "The 26 provider adapters are the intended search surface, not a temporary subset."
  ],
  "alternatives": [
    "Leave the architecture unchanged and treat the gaps as documentation debt.",
    "Fix only the demonstrated parameter defects without adding a query-translation layer.",
    "Make three-provider reciprocal-rank fusion the default for every task type.",
    "Add a declarative per-provider query-plan layer and make cheap fusion the default only where indexes are complementary."
  ],
  "gaps": [
    "No live measurement of per-provider precision, coverage or overlap was possible in this review.",
    "Google and Bing native HTML endpoints were not probed; their operator behaviour rests on vendor documentation.",
    "Semantic Scholar and Europe PMC primary documentation was partly blocked; API behaviour was verified against live endpoints in the research stream."
  ],
  "revision": 1,
  "claims": [
    {
      "claim": "Infobroker's default search path returns the first successful provider and does not fuse independent provider lists.",
      "verdict": "True",
      "confidence": "High",
      "sources": ["S1", "S3"]
    },
    {
      "claim": "Infobroker sends one unmodified query string to every provider regardless of that provider's query dialect.",
      "verdict": "True",
      "confidence": "High"
    },
    {
      "claim": "The page parameter has no implementation in any of the 26 provider adapters.",
      "verdict": "True",
      "confidence": "High"
    },
    {
      "claim": "The archive task type queries Wayback availability with the topic string, so it yields results only for URL-like queries.",
      "verdict": "True",
      "confidence": "High",
      "sources": ["S27"]
    },
    {
      "claim": "Google and Bing no longer offer generally available web-search APIs to new customers.",
      "verdict": "True",
      "confidence": "High",
      "sources": ["S6", "S7"]
    },
    {
      "claim": "Reciprocal rank fusion is a defensible default when labelled relevance judgments are unavailable, but it is not parameter-free.",
      "verdict": "Mostly True",
      "confidence": "High",
      "sources": ["S1", "S2"]
    },
    {
      "claim": "Infobroker's retrieval benchmark exercises only the reconciliation path over 27 synthetic cases.",
      "verdict": "True",
      "confidence": "High"
    },
    {
      "claim": "A query-plan layer that compiles intent and constraints into each provider's native dialect would improve academic and structured retrieval more than adding further providers.",
      "confidence": "Medium"
    }
  ]
}
```

## Executive Summary

Infobroker's search stack is architecturally sound and should not be rewritten: it has layered dispatch, capability reporting, semantic de-duplication, reciprocal-rank fusion with diversity selection, hedged dispatch, circuit breakers, quotas, and a retrieval benchmark. The defects are narrower and more concrete. The tool advertises `page` but no provider implements it (`src/chain.ts:10-37`), honours `time_range` on only two of 26 providers (`src/chain.ts:12-22`), and the `archive` task type asks Wayback for a snapshot of a topic phrase (`src/providers/internet_archive.ts:34-57`). More fundamentally, the server routes to specialised APIs but queries them all with one generic web string, so the fielded syntax that makes arXiv, OpenAlex, Semantic Scholar, GitHub and GDELT valuable goes unused [S17] [S19] [S28] [S30]. The strategic fix is one layer — a declarative query plan per provider — plus cheap fusion where indexes are genuinely complementary [S1] [S3]. Most of the remaining work is defect repair and evaluation, not redesign.

## Methodology & Scope

This review covers `infobroker_search_web` from argument parsing to response assembly, the dispatch configuration, all 26 provider adapters, ranking and fusion, and the offline evaluation harnesses. It excludes `fetch_page`, `verify_claims` and the knowledge base except where they share ranking code. Evidence is of two kinds: source-code evidence cited as `file:line`, and external evidence cited as `[S#]` against the Source Register.

Four research streams collected primary documentation for general web engines, neural search APIs, scholarly APIs, and structured/reference APIs, plus IR literature on fusion, expansion and evaluation. No outbound provider call was made from this review; the research streams used built-in fetch where the Infobroker MCP was not registered in their sessions. That means provider availability and live result quality are not measured here, and the report grades claims accordingly.

The working tree is version 2026.11.16, with 26 provider modules (`src/providers/*.ts`), 14 searchable task types (`src/task-type.ts:14-29`) and one `content_fetch` renderer chain (`config.json:464-467`).

## Key Findings

### Finding 1 — The default path is single-winner racing, not metasearch

**Finding:** The default search path is a failover chain with hedging: a slow primary is raced by the next provider and the first success wins (`src/index.ts:981-1015`). Reciprocal-rank fusion runs only when `priority` is `quality`, over the first three providers (`src/index.ts:759-788`), and the spec states fusion "SHALL NOT be used by the default fast path". This is a deliberate design choice, not an oversight, but it means the default experience is one index plus latency hedging rather than the consensus ranking that defines metasearch [S1] [S3].
**Confidence:** High
**Likelihood:** almost certain
**Sources:** A1 (Cormack et al., RRF) + A1 (SearXNG source), independent
**Contradictions:** none found; REQ-139 documents the opt-in choice explicitly.
**Gaps:** No measurement exists of how often the hedge fires, or of the quality delta between the fast path and quality mode.

### Finding 2 — One query string is sent to 26 different dialects

**Finding:** Every adapter passes the caller's raw query into its native parameter — arXiv `search_query`, OpenAlex `search`, Semantic Scholar `query`, Wikipedia `srsearch`, GitHub `q`, GDELT `query` (`src/providers/*.ts`). `parseQuery` detects `site:`, `filetype:`, quoted phrases and exclusions but uses the result only to report `ignored_operators` (`src/query.ts:30-55`); the operator-bearing string is still transmitted to providers that cannot interpret it. The hardcoded operator-capability set also misstates engines: it marks Wiby and Yep as operator-capable although neither documents operators, and it treats Marginalia's quotes as phrase search when they match titles only [S12] [S14] [S15] [S16].
**Confidence:** High
**Likelihood:** almost certain
**Sources:** A1 (engine docs) + A1 (code), independent
**Contradictions:** SearXNG documents the same failure mode for the same reason — it forwards the query verbatim and warns that upstream syntax support is per-engine [S4].
**Gaps:** No test asserts that a non-capable provider receives an operator-free query, which is why this survives.

### Finding 3 — The free general-web tier is thinner than the provider count implies

**Finding:** Of the five `general_web` providers, DuckDuckGo's traditional links are largely sourced from Bing [S9], and Mojeek, Marginalia and Wiby are small independent indexes; Yep is keyed. Google's Custom Search JSON API is closed to new customers and sunsets on 2027-01-01 [S6], and all Bing Search APIs were retired on 2025-08-11 [S7]. Four of the five adapters scrape HTML with CSS selectors (`src/providers/duckduckgo.ts:46-73`, `marginalia.ts:31-47`, `mojeek.ts:21`, `wiby.ts:22-31`) even though Wiby publishes a JSON endpoint for metasearch and Marginalia publishes API v2 [S14] [S15]. The Marginalia adapter's own comment records a previous markup break.
**Confidence:** High
**Likelihood:** likely
**Sources:** A1 (vendor docs) + A1 (code)
**Contradictions:** Brave publishes an independent index and an operator-rich API, but at $5 per 1,000 requests it is not part of the keyless tier [S10] [S11].
**Gaps:** No independent crawl audit confirms the index-independence claims; no overlap measurement between the four free indexes exists.

### Finding 4 — The parameter contract over-promises

**Finding:** `page` is accepted and advertised (`src/index.ts:2294`) but no adapter reads `options.page`, and `SUPPORTED_OPTIONS` sets `page` for none of them, so every provider reports it ignored (`src/chain.ts:10-37`). `time_range` is honoured only by DuckDuckGo and Yep (`src/chain.ts:12-22`), though OpenAlex, Crossref, Europe PMC, arXiv, GitHub, Hacker News, GDELT and SEC all expose native date filters [S17] [S19] [S20] [S21] [S30] [S31]. `max_results` is capped at 10 in most adapters, so a request for 30 silently returns 10 (`src/providers/exa.ts:20`, `tavily.ts:19`, `github.ts:27`).
**Confidence:** High
**Likelihood:** almost certain
**Sources:** A1 (API docs) + A1 (code)
**Contradictions:** none found.
**Gaps:** No response field reports the shortfall when fewer than `max_results` are available.

### Finding 5 — The archive task type cannot answer a topic query

**Finding:** `internet_archive.search()` calls `wayback/available?url=<query>` and treats the query as a URL (`src/providers/internet_archive.ts:34-57`). A topical query returns no snapshot; the task type is functional only when the query is already an address. Archive.org offers `advancedsearch.php` with a Solr query language and a Scrape API with explicit bounds, neither of which is used [S27].
**Confidence:** High
**Likelihood:** almost certain
**Sources:** A1 (Archive.org docs) + A1 (code)
**Contradictions:** none found.
**Gaps:** The intended behaviour of the `archive` task type is not stated beyond "historical web pages, past versions" (spec §7.1).

### Finding 6 — Fusion mechanics are sound but inconsistently tuned

**Finding:** Ranking and diversity use different similarity models: reconciliation orders by LSA cosine when at least eight documents are present, else signed-hash TF-IDF (`src/embed.ts:494-496`, `src/dedup.ts:96-104`), while MMR measures redundancy with ASCII Jaccard over title and snippet (`src/fusion.ts:27-45`). RRF is rank-only with `k=60` and no per-provider weight or consensus multiplier, although SearXNG's production fusion multiplies by engine weight and by the number of engines returning a document [S3]. The quality branch reports a 4,000 ms latency ceiling but waits for every attempt (`src/index.ts:762`, `:783`), so the ceiling is descriptive, not enforced.
**Confidence:** Medium
**Likelihood:** likely
**Sources:** A1 (SearXNG source) + A1 (code), independent
**Contradictions:** RRF is robust to incomparable scores [S1] but is itself parameter-sensitive, and weighted convex fusion can beat it when labels exist [S2].
**Gaps:** No experiment compares the current RRF+Jaccard MMR against weighted RRF or score-aware fusion on Infobroker's own corpus.

### Finding 7 — The academic chain is failover, not coverage

**Finding:** The academic chain is `semantic_scholar → arxiv → openalex → europe_pmc → crossref`, so a successful first provider means the others are never consulted (`config.json:424-430`). Semantic Scholar's relevance endpoint accepts plain text only and rejects syntax [S18]; arXiv needs field prefixes and `submittedDate` ranges [S17]; OpenAlex exposes scoped search, Boolean filters, date filters and a semantic mode [S19]; Crossref's citation lookup field is `query.bibliographic` [S20]; Europe PMC supports `TITLE:`, `MESH:` and synonym expansion [S21]. None of these native surfaces is used, and there is no citation snowballing step (citations/references), which is the standard remedy for vocabulary mismatch in a literature review.
**Confidence:** High
**Likelihood:** likely
**Sources:** A1 (API docs) + A1 (config), independent
**Contradictions:** none found.
**Gaps:** No measurement of per-provider coverage on the same academic query.

### Finding 8 — Evaluation is narrow and reconciler-only

**Finding:** The retrieval benchmark scores precision, recall, MRR and nDCG over 27 committed cases, but 19 of them carry only two to four candidate results, so recall is arithmetic rather than informative; the harness runs `reconcileResults` only, with no provider fetch, fusion, MMR or source-quality ordering (`src/retrieval-benchmark.ts`, `test-fixtures/retrieval/queries.json`). It is not in the gate manifest; only a baseline assertion runs under `npm run test`. Graded judgments are author-written, so the pooling bias that affects unjudged systems is present by construction [S36] [S38].
**Confidence:** High
**Likelihood:** almost certain
**Sources:** A1 (code, fixtures) + A1 (evaluation literature)
**Contradictions:** none found.
**Gaps:** No per-provider yield, coverage or overlap metric; no full-pipeline nDCG.

### Finding 9 — Expansion is single-source and untested end to end

**Finding:** `deriveExpansions` combines the original query, DuckDuckGo autocomplete strings and one stop-word-stripped keyword phrase, deduplicates by LSA similarity at 0.9 and ranks by relatedness (`src/expand.ts:14-59`). Only DuckDuckGo implements `suggest` (`src/index.ts:240-252`), so a blocked autocomplete endpoint degrades expansion to the keyword phrase. Research-compile variants are searched and grouped but not fused (`src/research.ts:57-80`). Query expansion reliably helps sparse retrieval but can drift and hurt individual queries [S35]; multi-query fan-out gains are often neutralised after reranking and truncation [S40].
**Confidence:** Medium
**Likelihood:** likely
**Sources:** A1 (papers) + A1 (code)
**Contradictions:** Expansion gains are consistently reported on retrieval metrics and inconsistently on end-to-end answer quality.
**Gaps:** No end-to-end measurement of whether `expand` or `research` improves a report.

## Per-Engine Matrix

The table records each engine's documented native surface, what the adapter currently sends, and the delta. "Raw" means the caller's string is forwarded without translation.

| Engine / API | Documented native strengths | What Infobroker sends | Delta |
|---|---|---|---|
| Google | Quotes, `-`, `site:`, `before:`, `after:`, `filetype:`; no API for new customers [S5] [S6] | Not a provider | Unavailable by policy, not by choice |
| Bing | Boolean with uppercase `NOT`/`OR`; only the first 10 terms are used [S41] | Reached indirectly via DuckDuckGo/SearXNG | No direct control of the 10-term cap |
| DuckDuckGo | Operator table published but admitted unreliable; `+`/`-` are soft weighting; results largely Bing-sourced [S8] [S9] | Raw query; `time_range`, `safe_search`, `region`; HTML scrape | Best-covered provider; `OR` unsupported |
| Brave | 14 operators including `lang:`, `loc:`, `inbody:`; 20 per page, ~200 cap; paid API [S10] [S11] | Not a provider | Candidate if a keyed tier is funded |
| Mojeek | `in*`/`all*`, `since:`, `before:`, `site:`; no `filetype:`; API domain lists and result caps [S12] [S13] | Raw query; HTML scrape; 10 results | Date/domain operators unused; operator claim overstated |
| Marginalia | Quotes match titles only; `site:`, `browse:`, `ip:`, `tld:`; API v2 with per-domain cap [S14] | Raw query; HTML scrape; 10 results | API unused; phrase semantics misreported |
| Wiby | Human-seeded index; JSON endpoint, 12 results; no documented operators [S15] | Raw query; HTML scrape; 10 results | JSON endpoint unused |
| Yep | AhrefsBot index; API filters for language, location, content type, dates; 50 results, no paging [S16] | Raw query plus `time_range`, `region`, `language`; marked operator-capable | No operators exist; filters partly used |
| SearXNG | Forwards the query verbatim; engine syntax depends on configured upstreams [S4] | Raw query; self-hosted JSON | Operator support depends on the instance's engines |
| Wikipedia | CirrusSearch `insource:`, `intitle:`, `incategory:`, `hastemplate:`, `deepcat:`; 500 results per request [S24] [S43] | Raw `srsearch`; `srlimit` | Rich syntax reachable only if the caller types it |
| Wikidata | `wbsearchentities` max 50; entity ambiguity is real; SPARQL for property queries [S25] [S44] | Raw search, limit 10 | No entity verification, no SPARQL path |
| arXiv | Field prefixes (`ti:`, `au:`, `abs:`, `cat:`), `AND`/`OR`/`ANDNOT`, `submittedDate` ranges, 3 s pacing [S17] | Raw `search_query`; `max_results` | Fielding, Boolean and dates unused |
| Semantic Scholar | Relevance endpoint is plain text only; bulk endpoint has syntax; year/venue/field filters [S18] | Raw query; `limit` | Hyphenated or operator queries can fail |
| OpenAlex | Field-scoped search, Boolean, proximity, `filter=`, date filters, semantic search, cursor paging [S19] | Raw `search=` only | Filters, dates and semantic mode unused |
| Crossref | `query.bibliographic`, field queries, inclusive date filters, 1,000 rows [S20] | Raw `query=` | Wrong field for citation lookup; no filters |
| Europe PMC | `TITLE:`, `ABSTRACT:`, `MESH:`; `synonym` off by default; cursor paging [S21] | Raw query; `pageSize` | Fielding and synonym expansion unused |
| Exa | `type` modes, `includeDomains` (1,200), `contents` views, 100 results [S22] | `query`, `numResults:10`, `useAutoprompt` | No `type` mode or contents views; `site:` should become `includeDomains` |
| Tavily | `search_depth`, `chunks_per_source` (≤3), `topic`, 20 results, date filters [S23] | `query`, `max_results:10`, no answer | Depth, chunks, topic and dates unused |
| Internet Archive | `advancedsearch.php` Solr syntax; Scrape API with explicit bounds [S27] | `wayback/available?url=<query>` | Topic search is non-functional |
| GitHub | Qualifier grammar (`in:`, `stars:`, `language:`, `created:`) [S28] | Raw `q`; code search only with a token | Qualifiers reachable only if typed |
| Stack Exchange | `tagged`, `nottagged`, `accepted`, `sort=relevance`, backoff [S42] | Raw `q` | Tag and acceptance filters unused |
| Hacker News | `tags`, `numericFilters`, ~1,000-hit window [S29] | `query`, `tags=story`, 10 hits | Filters unused |
| GDELT | `theme:`, `domain:`, `sourcecountry:`, `timespan`, up to 250 records [S30] | Raw query; 10 records | Themes, domains and time window unused |
| SEC EDGAR | Full text since 2001; forms and date range; wildcards trailing only [S31] | Raw `q`; fixed forms 10-K/10-Q/8-K | Date range unused; endpoint undocumented |
| World Bank | Indicator paths, `date=` ranges, `per_page` [S32] | Indicator alias path or `qterm`; 10 rows | Adequate for indicators |
| OSM Nominatim | 1 req/s, structured fields, `limit` ≤40 [S26] | Free-form `q`, limit 10 | Structured fields unused; rate respected |

## Assumptions

The review assumes the shipped `config.json` is the deployed configuration; a `config.local.json` layer could change chains, quotas or enablement. It assumes the provider adapters are the intended surface rather than a stub set, and that vendor documentation describes the API a caller receives today. It assumes no hidden proxy or gateway rewrites queries before they leave the process; the HTTP seam (`src/http.ts`) was not audited for that.

## Analysis of Alternatives

**A — Leave the architecture as is.** Rejected: `page`, `time_range`, `max_results` and the `archive` task are demonstrably wrong, and `archive` is not a quality gap but a broken route [S27].

**B — Fix only the parameter defects.** This restores the advertised contract and is cheap, but it leaves the core inefficiency: specialised APIs are queried as if they were general web engines, so the routing work buys less than it should.

**C — Make three-provider RRF the default everywhere.** Rejected: the spec deliberately keeps a fast path, quotas are per-provider and some providers are rate-limited to fractions of a request per second, and several chains (Wikipedia, OSM, SEC) have no complementary second index. Fan-out also triples quota consumption for a marginal gain when the second index is a syndication of the first [S2].

**D — Add a declarative query-plan layer and fuse only complementary providers.** Recommended. A query plan parses intent and constraints once, then emits per-provider queries and filters; capability metadata lives in configuration, not code; fusion applies when at least two independent providers answered, which is cheap because they already ran or hedged. The strongest case against D is maintenance: every provider changes independently, and the record already shows drift (Yep's endpoint, Bing's retirement, Exa's schema) [S16] [S7] [S22]. The mitigation is to make the dialect table declarative, defaulting to passthrough when a provider is unknown, and to test each dialect with a fixture rather than live calls.

## Evidence & Sources

- Reciprocal rank fusion: rank-only combination, `k≈60`, outperformed Condorcet and CombMNZ on TREC [S1].
- RRF is not parameter-free, and tuned convex combination can beat it when labels exist [S2].
- SearXNG's production fusion weights each engine and multiplies by the number of engines returning a result [S3].
- SearXNG forwards the query verbatim and warns that upstream syntax support varies by engine [S4].
- Google documents six operators and no longer offers a general web API to new customers [S5] [S6].
- Bing Search APIs were retired on 2025-08-11 [S7], and Bing applies only the first 10 query terms [S41].
- DuckDuckGo publishes an operator table while admitting the syntax is unreliable, and sources traditional links largely from Bing [S8] [S9].
- Brave documents 14 operators and a paid API with a ~200-result horizon [S10] [S11].
- Mojeek supports `in*`, `since:`, `before:` and `site:` but not `filetype:` [S12] [S13].
- Marginalia's quotes match titles only; its API v2 exposes a per-domain cap [S14].
- Wiby provides a JSON endpoint with 12 results per page [S15].
- Yep exposes filters rather than operators and caps results at 50 without paging [S16].
- arXiv supports field prefixes, `ANDNOT`, `submittedDate` ranges and 3-second pacing [S17].
- Semantic Scholar's relevance endpoint is plain text only; the bulk endpoint carries the syntax [S18].
- OpenAlex supports scoped search, Boolean and proximity, date filters, semantic search and cursor paging [S19].
- Crossref's citation lookup field is `query.bibliographic`, with inclusive date filters [S20].
- Europe PMC supports `TITLE:`, `MESH:` and optional synonym expansion [S21].
- Exa exposes `type` modes and domain filters, and documents `category` as legacy [S22].
- Tavily exposes `search_depth`, `chunks_per_source`, `topic` and date filters [S23].
- Wikipedia's CirrusSearch exposes `insource:`, `intitle:`, `incategory:` and `deepcat:` [S24], with a 500-result request cap [S43].
- Wikidata's entity search caps at 50 and returns ambiguous entities first [S25] [S44].
- Nominatim permits 1 request per second and caps results at 40 [S26].
- Archive.org's advanced search is a Solr passthrough, and its Scrape API enforces a 100–10,000 count window [S27].
- GitHub documents qualifier grammar for repository and code search [S28].
- Stack Exchange exposes tag, acceptance and sort filters plus a backoff contract [S42].
- Hacker News' Algolia API caps the pagination window near 1,000 hits [S29].
- GDELT supports themes, domains, countries and a 250-record maximum [S30].
- SEC EDGAR full-text search covers filings since 2001 and restricts wildcards to trailing positions [S31].
- The World Bank API accepts date ranges and returns a two-element metadata-plus-rows array [S32].
- MMR's greedy relevance-versus-redundancy objective is the standard diversity pass [S33].
- Listwise LLM rerankers are highly sensitive to the initial candidate order [S34].
- Blind query expansion drifts, and refining the feedback set is the classical mitigation [S35].
- BM25 remains a strong zero-shot baseline against dense retrieval out of domain [S36].
- nDCG requires graded judgments and normalisation against the ideal ranking [S37].
- Incomplete pooling biases evaluation systematically, not randomly [S38].
- RRF's score scale differs from decay functions, so recency terms must be rescaled [S39].
- A 2026 enterprise deployment measured retrieval-fusion recall gains that were largely neutralised after reranking and truncation [S40].

## Contradictions

**RRF robustness.** Cormack et al. present RRF as simpler and more effective than score-based alternatives without score normalisation [S1]; Bruch et al. find RRF sensitive to its parameters and report that a tuned convex combination beats it in and out of domain [S2]. The two experiments differ: the first compares rank-only fusion against other rank-only methods, the second compares against tuned score fusion with labels. Both are usable; the reports should not cite RRF as "parameter-free".

**Expansion.** The expansion literature reports consistent retrieval gains [S35], while a 2026 enterprise deployment reports that multi-query fusion gains are largely neutralised after reranking and truncation [S40]. The measurement point differs, not the arithmetic.

**Operator documentation.** Google's official operator page lists a narrow set [S5], and the vendor publishes no negative list, so a widely repeated operator such as `intitle:` is undocumented rather than guaranteed. Capability metadata should record what the vendor documents, not what happens to work today.

**Exa surface.** Exa's reference still enumerates `category` while centring the request schema on `type` modes and `contents` views [S22]. The two are not the same surface, so an adapter should pin the one it targets rather than track the newest documentation page.

## Gaps

No live comparison of the 26 providers on a shared query set exists, so per-provider precision, coverage and overlap are unmeasured. The retrieval benchmark's judgments are author-written and its candidate sets are small, so its nDCG cannot be read as an estimate of live quality. Google and Bing HTML endpoints were not probed, and the SEC `efts.sec.gov` endpoint is undocumented, so those behaviours rest on documentation and secondary sources. Finally, the review did not measure how often hedged dispatch fires or how much quality mode actually gains, which are the two numbers that would settle the fusion-policy question.

## Source Register

| # | Source | Type | Primary/Secondary | Reliability | Credibility | Relevant interests | Published | Accessed | DOI | URL |
|---|--------|------|-------------------|-------------|-------------|--------------------|-----------|----------|-----|-----|
| S1 | Cormack, Clarke, Buettcher — Reciprocal Rank Fusion | Peer-reviewed paper | primary | A | 1 | none | 2009-07-19 | 2026-12-01 | 10.1145/1571941.1572114 | https://cormack.uwaterloo.ca/cormacksigir09-rrf.pdf |
| S2 | Bruch, Gai, Ingber — An Analysis of Fusion Functions for Hybrid Retrieval | Peer-reviewed paper | primary | A | 1 | none | 2022-10-21 | 2026-12-01 | | https://arxiv.org/pdf/2210.11934 |
| S3 | SearXNG — results.py score calculation | Source code | primary | A | 1 | open-source project | undeterminable | 2026-12-01 | | https://raw.githubusercontent.com/searxng/searxng/master/searx/results.py |
| S4 | SearXNG — Search API documentation | Official documentation | primary | A | 1 | open-source project | undeterminable | 2026-12-01 | | https://docs.searxng.org/dev/search_api.html |
| S5 | Google — Search operators | Official documentation | primary | A | 1 | search vendor | undeterminable | 2026-12-01 | | https://support.google.com/websearch/answer/2466433 |
| S6 | Google — Custom Search JSON API overview | Official documentation | primary | A | 1 | search vendor | undeterminable | 2026-12-01 | | https://developers.google.com/custom-search/v1/overview |
| S7 | Microsoft — Bing Search API retirement | Official documentation | primary | A | 1 | search vendor | 2025-08-11 | 2026-12-01 | | https://learn.microsoft.com/en-us/lifecycle/announcements/bing-search-api-retirement |
| S8 | DuckDuckGo — Search syntax | Official documentation | primary | A | 1 | search vendor | undeterminable | 2026-12-01 | | https://duckduckgo.com/duckduckgo-help-pages/results/syntax/ |
| S9 | DuckDuckGo — Where results come from | Official documentation | primary | A | 1 | search vendor | undeterminable | 2026-12-01 | | https://duckduckgo.com/duckduckgo-help-pages/results/sources |
| S10 | Brave — Search operators | Official documentation | primary | A | 1 | search vendor | undeterminable | 2026-12-01 | | https://search.brave.com/help/operators |
| S11 | Brave — Web Search API endpoint | Official documentation | primary | A | 1 | search vendor | undeterminable | 2026-12-01 | | https://api-dashboard.search.brave.com/documentation/endpoints/web-search |
| S12 | Mojeek — Search operators | Official documentation | primary | A | 1 | search vendor | undeterminable | 2026-12-01 | | https://www.mojeek.com/support/search-operators.html |
| S13 | Mojeek — API request parameters | Official documentation | primary | A | 1 | search vendor | undeterminable | 2026-12-01 | | https://www.mojeek.com/support/api/search/request_parameters.html |
| S14 | Marginalia — Search API v2 | Official documentation | primary | A | 1 | search vendor | 2025-12-08 | 2026-12-01 | | https://about.marginalia-search.com/article/api/ |
| S15 | Wiby — About and search guide | Official documentation | primary | B | 1 | search vendor | undeterminable | 2026-12-01 | | https://wiby.me/about/guide.html |
| S16 | Yep — Search API reference | Official documentation | primary | B | 1 | search vendor (Ahrefs) | undeterminable | 2026-12-01 | | https://yep.com/en/docs/reference/search/get-search |
| S17 | arXiv — API user manual | Official documentation | primary | A | 1 | scholarly platform | undeterminable | 2026-12-01 | | https://info.arxiv.org/help/api/user-manual.html |
| S18 | Semantic Scholar — API tutorial | Official documentation | primary | A | 1 | scholarly platform | undeterminable | 2026-12-01 | | https://www.semanticscholar.org/product/api/tutorial |
| S19 | OpenAlex — Searching works | Official documentation | primary | A | 1 | scholarly platform | 2026-12-01 | 2026-12-01 | | https://help.openalex.org/api/searching |
| S20 | Crossref — REST API tips | Official documentation | primary | A | 1 | scholarly platform | undeterminable | 2026-12-01 | | https://www.crossref.org/documentation/retrieve-metadata/rest-api/tips-for-using-the-crossref-rest-api/ |
| S21 | Europe PMC — REST search endpoint | API response | primary | A | 1 | scholarly platform | undeterminable | 2026-12-01 | | https://www.ebi.ac.uk/europepmc/webservices/rest/search |
| S22 | Exa — Search reference | Official documentation | primary | A | 1 | search vendor | undeterminable | 2026-12-01 | | https://docs.exa.ai/reference/search |
| S23 | Tavily — Search API reference | Official documentation | primary | A | 1 | search vendor | undeterminable | 2026-12-01 | | https://docs.tavily.com/documentation/api-reference/endpoint/search |
| S24 | MediaWiki — CirrusSearch | Official documentation | primary | A | 1 | platform operator | undeterminable | 2026-12-01 | | https://www.mediawiki.org/wiki/Help:CirrusSearch |
| S25 | MediaWiki — Wikidata Query Service manual | Official documentation | primary | A | 1 | platform operator | undeterminable | 2026-12-01 | | https://www.mediawiki.org/wiki/Wikidata_Query_Service/User_Manual |
| S26 | OSM Foundation — Nominatim usage policy | Official documentation | primary | A | 1 | platform operator | undeterminable | 2026-12-01 | | https://operations.osmfoundation.org/policies/nominatim/ |
| S27 | Internet Archive — Advanced search API | Official documentation | primary | A | 1 | platform operator | undeterminable | 2026-12-01 | | https://archive.org/advancedsearch.php |
| S28 | GitHub — Searching for repositories | Official documentation | primary | A | 1 | platform operator | undeterminable | 2026-12-01 | | https://docs.github.com/en/search-github/searching-on-github/searching-for-repositories |
| S29 | Hacker News — Algolia API | Official documentation | primary | B | 1 | platform operator | undeterminable | 2026-12-01 | | https://hn.algolia.com/api |
| S30 | GDELT — DOC 2.0 API debut | Official documentation | primary | A | 1 | platform operator | undeterminable | 2026-12-01 | | https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/ |
| S31 | SEC — EDGAR full-text search FAQ | Official documentation | primary | A | 1 | regulator | undeterminable | 2026-12-01 | | https://www.sec.gov/edgar/search/efts-faq.html |
| S32 | World Bank — API basic call structures | Official documentation | primary | A | 1 | platform operator | undeterminable | 2026-12-01 | | https://datahelpdesk.worldbank.org/knowledgebase/articles/898581-api-basic-call-structures |
| S33 | Carbonell, Goldstein — MMR | Peer-reviewed paper | primary | A | 1 | none | 1998-08-01 | 2026-12-01 | | https://www.cs.cmu.edu/~jgc/publication/The_Use_MMR_Diversity_Based_LTMIR_1998.pdf |
| S34 | Sun et al. — Is ChatGPT Good at Search? (RankGPT) | Peer-reviewed paper | primary | A | 1 | none | 2023-04-19 | 2026-12-01 | | https://arxiv.org/pdf/2304.09542 |
| S35 | Mitra, Singhal, Buckley — Improving automatic query expansion | Peer-reviewed paper | primary | A | 1 | none | 1998-08-01 | 2026-12-01 | 10.1145/290941.290995 | https://dl.acm.org/doi/pdf/10.1145/290941.290995 |
| S36 | Thakur et al. — BEIR | Peer-reviewed paper | primary | A | 1 | none | 2021-04-18 | 2026-12-01 | | https://arxiv.org/abs/2104.08663 |
| S37 | Järvelin, Kekäläinen — Cumulated gain | Peer-reviewed paper | primary | A | 1 | none | 2002-10-01 | 2026-12-01 | | https://faculty.cc.gatech.edu/~zha/CS8803WST/dcg.pdf |
| S38 | Buckley, Voorhees — Retrieval evaluation with incomplete information | Peer-reviewed paper | primary | A | 1 | none | 2004-07-25 | 2026-12-01 | | https://tsapps.nist.gov/publication/get_pdf.cfm?pub_id=150469 |
| S39 | Qdrant — Hybrid queries | Vendor documentation | primary | B | 1 | vector-database vendor | undeterminable | 2026-12-01 | | https://qdrant.tech/documentation/search/hybrid-queries/ |
| S40 | Retrieval fusion in an enterprise retrieval deployment | Preprint | primary | B | 2 | none | 2026-03-02 | 2026-12-01 | | https://arxiv.org/abs/2603.02153 |
| S41 | Microsoft — Advanced search options for Bing | Official documentation | primary | A | 1 | search vendor | undeterminable | 2026-12-01 | | https://support.microsoft.com/en-us/topic/advanced-search-options-b92e25f1-0085-4271-bdf9-14aaea720930 |
| S42 | Stack Exchange — Advanced search API | Official documentation | primary | A | 1 | platform operator | undeterminable | 2026-12-01 | | https://api.stackexchange.com/docs/advanced-search |
| S43 | MediaWiki — API:Search | Official documentation | primary | A | 1 | platform operator | undeterminable | 2026-12-01 | | https://www.mediawiki.org/wiki/API:Search |
| S44 | Wikidata — wbsearchentities parameter info | API response | primary | A | 1 | platform operator | undeterminable | 2026-12-01 | | https://www.wikidata.org/w/api.php?action=paraminfo&modules=wbsearchentities |

## Recommendations

**P0 — repair the contract (days).** (1) Make `archive` search Archive.org's advanced search instead of Wayback availability [S27]. (2) Implement pagination for providers that expose offsets — Wikipedia `sroffset`, Mojeek `s`, arXiv `start`, Semantic Scholar `offset`, OpenAlex `page`, Crossref `offset` — or remove `page` from the schema [S13] [S17] [S18] [S19] [S20] [S24]. (3) Strip operators for providers outside the capability set, and correct that set: Wiby and Yep do not support operators, Marginalia's quotes are title-only, Mojeek lacks `filetype:` [S12] [S14] [S15] [S16]. (4) Report `max_results` shortfall rather than returning fewer silently.

**P1 — add the missing layer (weeks).** (5) Introduce a declarative query plan: intent, quoted phrases, exclusions, site/filetype constraints and date range compile into each provider's dialect and filters; unknown providers get passthrough. (6) Translate `site:` and `filetype:` into native filters where they exist — Exa `includeDomains`, Tavily `include_domains`, GitHub qualifiers, OpenAlex `filter` [S19] [S22] [S23] [S28]. (7) Make cheap fusion the default when at least two independent providers have already answered, instead of discarding the loser's list; keep three-provider fan-out for `quality` [S1] [S3]. (8) Translate `time_range` into each API's date filter and add a rescaled recency term after fusion [S19] [S20] [S39].

**P2 — coverage and measurement (quarter).** (9) Fan out the academic chain across Semantic Scholar, OpenAlex and arXiv, then snowball by citations and references; add Europe PMC synonym expansion and consider PubMed E-utilities [S17] [S18] [S19] [S21]. (10) Grow the retrieval benchmark to judged live queries per task type and score the full pipeline, not just the reconciler; add per-provider yield and overlap metrics [S36] [S38]. (11) Replace HTML scraping with documented JSON surfaces where they exist — Wiby `/json/`, Marginalia API v2, Archive.org advanced search [S14] [S15] [S27]. (12) Apply semantic similarity in MMR and add an optional cross-encoder or LLM reranker behind a config flag, seeding it with per-engine rank order because listwise rerankers are order-sensitive [S33] [S34].

**Done bar for the recommended increment:** the P0 defects are covered by tests, a query-plan fixture suite asserts each provider's emitted query shape, and the retrieval benchmark gates full-pipeline nDCG on a corpus with at least one wide case per task type.

## Subtopic Coverage

| # | Subtopic (EEI) | Sources | Confidence | Status |
|---|----------------|---------|------------|--------|
| 1 | General IR practice: query understanding, expansion, fusion, reranking | S1, S2, S33–S39 | High | answered |
| 2 | General web engine syntax, limits and APIs | S5–S16 | High | answered |
| 3 | Neural and scholarly API dialects | S17–S23 | High | answered |
| 4 | Structured and reference API dialects | S24–S32 | High | answered |
| 5 | Infobroker's current pipeline and its gaps | code map + S1, S3 | High | answered |
| 6 | Live per-provider quality and overlap | none | Low | gap |

## Thematic Synthesis

**Theme 1 — routing is not retrieval.** Infobroker decides *where* to search well: task-type signals, health ordering, quota demotion, reserve tiers and circuit breakers are stronger than most metasearch projects. But the value of a specialised provider is its query surface, and the pipeline discards that surface at the adapter boundary. The gap is widest for academic and structured providers, where a fielded query is the difference between a precise hit and noise [S17] [S19] [S20].

**Theme 2 — the free web tier is a set of small indexes, not a mirror of the big two.** Google and Bing are no longer reachable through public APIs for new work [S6] [S7], so the practical independent coverage is Mojeek, Marginalia, Wiby and Yep, with DuckDuckGo largely syndicating Bing [S9]. That makes fan-out across the free tier more valuable than its provider count suggests, and it makes scraping fragility a first-order reliability risk rather than an implementation detail.

**Theme 3 — evaluation is the binding constraint on further tuning.** The benchmark proves the reconciler improves order on its own fixtures, but it cannot answer whether quality mode beats the fast path, whether expansion helps, or which provider deserves the first slot. Without judged queries that include the providers actually deployed, every proposed weight is a guess, and the literature warns that unjudged systems are penalised or flattered systematically depending on who contributed to the pool [S38].

## Cross-Subtopic Contradictions

The general-web stream found that Mojeek and Marginalia support date operators, while the structured stream found that most reference APIs expose date *parameters* instead; a query-plan layer must model both forms rather than assuming one operator grammar. The scholarly stream found that Semantic Scholar's relevance endpoint rejects syntax while its bulk endpoint accepts it, so "does this provider support operators?" is not a single boolean. And Exa's own documentation disagrees with itself on whether `category` is a supported feature or a legacy field, which argues for pinning the adapter to a documented version rather than tracking the newest page [S22].

## Open Questions

1. What is the measured quality delta between the fast path, a two-provider fusion, and three-provider quality mode on the same judged query set?
2. Which free general-web providers contribute non-overlapping results, and at what rate?
3. Does operator translation beat operator stripping for the structured APIs, or does it introduce more errors than it removes?
4. How often does the hedge fire, and does the loser's list ever contain results the winner lacks?
5. Would a small judged corpus per task type be enough to gate a ranking change, or is a continuous sampling pipeline required?
