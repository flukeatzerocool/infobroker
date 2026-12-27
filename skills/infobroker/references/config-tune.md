# Configuration Tuning — Time, Tokens, and Recall

Each key's effect on cost (HTTP calls, latency, tokens) and recall. Edit
`config.json` (shipped defaults) or override in `config.local.json`, then
`reload_config`. Defaults are the shipped values; "tighter" trades recall for
fewer tokens/shorter runs, "looser" trades the reverse.

## Corroboration (`corroboration`)

| Key | Default | Effect |
|-----|---------|--------|
| `first_pass_max_providers` | 5 | How many providers the Phase-1 broad pass queries (highest priority first). Tighter = fewer calls and less latency; looser = broader first pass before refinement. The remaining pool still serves gap refinement. |
| `first_pass_max_results` | 5 | Results fetched per provider in Phase 1. Halving it roughly halves Phase-1 token volume. |
| `max_http_calls` | 15 | Ceiling on total HTTP calls per `verify_claims` run. Lower it to hard-cap cost; too low forces `corroboration: "partial"`. |
| `max_iterations` | 3 | Refinement rounds (capped at 10). Lower = cheaper, more gaps left open. |
| `max_batch_claims` | 10 | Claims accepted in one `verify_claims` batch call (integer 1–25; the tool rejects a larger request). Lower = smaller batches, more calls. |
| `modality_markers` | see `config.json` | Marker lexicon for `reported`/`speculative` attribution. Override either list; supplying an empty list disables that category (every source reads asserted). |
| `similarity_threshold` | 0.3 | Claim-clustering threshold. Higher = stricter agreement (more contested findings); lower = looser grouping. |
| `confidence_threshold` | 0.8 | Bar for `green`/confirmed. Lower = more findings confirmed earlier (earlier exit, fewer calls). |
| `authority` | — | Per-source-type weights with an explicit `unknown` (0.6, below web at 0.7), plus a per-domain override table (social/UGC low, major outlets high). Affects confidence, not call count. |
| `contradiction_min_weight` | 0.35 | Minimum authority for a contradiction to force `contested`; lower-authority contradictions remain recorded evidence. |
| `kb_recall` | true | Whether prior KB findings reconcile first. Keep on — it is the cheapest corroboration source. |

## Deep read (`deep`)

| Key | Default | Effect |
|-----|---------|--------|
| `max_pages` / `max_total_pages` | 5 / 8 | Pages fetched when `search_web` runs with `deep: true` (`standard` uses 3). Lower both to cut the most token-heavy mode. |
| `concurrency` | 6 | Parallel page fetches (`standard` uses 4). |
| `max_ms` | 8000 | Wall-time budget for the deep pass. |
| `early_exit_score` | 0.3 | Stop fetching when a passage already scores this well. Raise to exit sooner. |

## Research compile (`research`)

| Key | Default | Effect |
|-----|---------|--------|
| `max_variants` | 5 | Query variants fanned out (`standard` uses 3). |
| `max_pages_per_variant` | 2 | Pages deep-read per variant. `max_variants × max_pages_per_variant` is the compile's page cost. |
| `concurrency` | 4 | Concurrent variant searches; the resolved tier's read concurrency wins in `search_web`. |

## Fetch (`fetch`)

| Key | Default | Effect |
|-----|---------|--------|
| `passage_size` | 250 | Words per ranked passage (question mode). Smaller = fewer tokens per read. |
| `max_passages` | 6 | Passages returned per page in question mode. |
| `crawl_max_pages` / `crawl_max_depth` | 10 / 2 | Bounds for same-origin `crawl`. Lower to cap crawl cost. |
| `detect_date` | true | Extra date lookup per fetch. Disable for the cheapest path. |
| `default_max_chars` | 20000 | Content cap when `max_length` is omitted; arrays share `output.request_budget_ms`. |
| `cache.kb_read` | true | Read a fresh knowledge-base copy before an outbound fetch. |
| `cache.kb_max_age_hours` | 24 | Maximum KB age for a cache hit; older entries fall through to the network. |

## Expansion (`expand`)

| Key | Default | Effect |
|-----|---------|--------|
| `max_expansions` | 5 | Query variants returned by `expand: true`. |

## Hedged fallback (`output`)

| Key | Default | Effect |
|-----|---------|--------|
| `hedge_enabled` | true | Hedge races fallback providers only when the primary is slow. Keep on — it shortens the common path. |
| `hedge_min_delay_ms` / `hedge_max_delay_ms` | 200 / 1500 | Hedge window bounds. |
| `fallback_depth` | 7 | Providers tried per sequential dispatch chain (search_web); the shipped 7 covers the full academic chain; citation aggregation walks the whole chain. |
| `rate_limit_cooldown_ms` | 30000 | Hold-off after a 429/anti-bot. |
| `call_log` | stderr | Operational call records: `stderr`, `file`, or `off`. No query or content is recorded; one line is written per tool call and per outbound provider request, so a batch or multi-query search multiplies the volume. |
| `call_log_path` / `call_log_max_bytes` | `~/.local/share/infobroker/call-log.jsonl` / 2000000 | File sink target and rotation bound. |
| `provider.rate_limit.jitter_ms` | 0 (DDG: 1500) | Added to the minimum interval so a burst is not fixed-cadence. |

## Quality fusion and reserve (`quality`, `reserve`)

| Key | Default | Effect |
|-----|---------|--------|
| `quality.enabled` | true | Fuse the leading providers when `priority: quality` is requested. Disable to keep single-chain ordering. |
| `quality.fuse_providers` | 5 | Providers fanned out for fusion (`standard` uses 3). Each one costs an HTTP call. |
| `quality.rrf_k` | 60 | Rank-constant smoothing; higher flattens the consensus bonus. |
| `quality.max_latency_ms` | 4000 | Fusion ceiling; results already collected are returned when it is reached. |
| `reserve` | `["searxng"]` | Providers appended behind a chain whose primary is at its quota warning threshold. |

## Provider pacing and concurrency (`rate_limit`)

| Key | Effect |
|---|---|
| `per_second` / `jitter_ms` | Shared minimum interval plus random jitter, enforced across processes. |
| `per_minute` | Shared per-minute request budget; excess calls wait for the next window. |
| `retry_count` / `retry_backoff_ms` | Per-provider retries for 5xx errors only; 429 advances to fallback and cooldown honors `Retry-After`. Default interactive timeouts are 6–10 s and native fetch 20 s. |
| `max_concurrency` | Maximum concurrent in-flight calls; a slot is released on completion, failure, or a short lease expiry. |

## Search providers

The shipped `general_web` chain is `searxng` (when configured), `duckduckgo`,
then `wiby`; `news` starts with `searxng` before `duckduckgo`, `gdelt`, and
`hacker_news`. SearXNG stays disabled in the shipped default until an operator
sets `INFOBROKER_SEARXNG_URL` and enables it in `config.local.json`; the
documented `docs/searxng-settings.example.yml` template enables Bing/Yahoo and
disables DuckDuckGo/Google CSE inside SearXNG.

## Shared runtime state

Provider cooldowns, failure streaks, and half-open probe leases are stored in
`provider-state.sqlite` beside the user state files; quota counters use
`quota.json` with an adjacent lock. Pacing windows and concurrency slots are
shared in `provider-state.sqlite` across processes, while per-provider
`per_second` intervals keep their local jitter queue.

## Circuit benches (`output.circuit`)

| Key | Default | Effect |
|-----|---------|--------|
| `jitter_ratio` | 0.2 | Random spread on each bench so open providers do not retry in lockstep. |
| `rate_limit_bench_ms` | 60s / 5m / 15m | Escalating bench after a 429. |
| `auth_bench_ms` | 1h / 6h / 24h | Escalating bench after an authentication failure. |
| `captcha_bench_ms` | 2m / 10m / 30m / 2h | Escalating bench after an anti-bot CAPTCHA challenge. |
| `server_after_failures` / `server_bench_ms` | 3 / 30s | Bench after consecutive timeouts or 5xx. |
| `parse_bench_ms` / `parse_after_failures` | 15m / 2 | Bench after consecutive parse failures. |

## Source quality (`source_quality`)

| Key | Default | Effect |
|-----|---------|--------|
| `enabled` | true | Apply quality ordering and the blocklist. |
| `weight` | 0.35 | Relevance weight of a quality score. `0` preserves pure semantic order. |
| `primary_source_suffixes` | `.gov`, `.mil`, `.edu`, `.int` | Hosts ending in one of these score as primary sources. |
| `trusted_domains` / `low_quality_domains` | populated defaults | Raise or lower matching hosts (subdomains included). |
| `blocklist` | empty | Remove matching hosts; `*.domain` matches subdomains only. |

## Knowledge base (`kb`)

| Key | Default | Effect |
|-----|---------|--------|
| `freshness.tiers` | see config | Decay/expiry per tier; a cached hit avoids network calls entirely. Shorter expiries = fresher but more re-fetching. |
| `kb_first_relevance_threshold` | 0.3 | Minimum relevance for a KB answer to suppress external search. Raise to trust only close matches. |
| `kb_first_confidence_threshold` | 0.5 | Minimum confidence to answer from the KB alone. |
| `chunk_size` / `chunk_overlap` | 1024 / 64 | Retrieval granularity. |

## Dispatch chain ordering

The shipped `academic`, `books`, `clinical_trials`, `quotations`, `primary_text`, `news`, and `privacy_critical` chains are ordered by
source quality, not by cost. A `config.local.json` array replaces a chain
wholesale; `dispatch_append` adds slugs to the end of one.

| Chain | Shipped order | Why |
|-------|---------------|-----|
| `academic` | semantic_scholar, arxiv, openalex, europe_pmc, crossref, openaire, doaj | Semantic Scholar carries cross-publisher coverage and a citation graph; arXiv serves preprints; OpenAlex, Europe PMC, and Crossref are keyless metadata indexes ordered from broadest to most specialised (open metadata, biomedical, DOI registrations); OpenAIRE adds a research graph of publications and datasets, and DOAJ open-access journal articles. |
| `books` | open_library, duckduckgo | Open Library returns catalogue metadata for a book, edition, author, or ISBN; DuckDuckGo is the general-web fallback when the catalogue has no match. |
| `clinical_trials` | clinical_trials, duckduckgo | ClinicalTrials.gov returns summary registry records for a trial, recruiting study, or NCT identifier; DuckDuckGo is the general-web fallback when the registry has no match. |
| `quotations` | wikiquote, duckduckgo | Wikiquote returns quotation pages for a who-said lookup or a sourced quote; DuckDuckGo is the general-web fallback when no quotation page matches. |
| `primary_text` | wikisource, duckduckgo | Wikisource returns primary-text pages for a historical document, speech, statute, or constitution; DuckDuckGo is the general-web fallback when no primary text matches. |
| `news` | searxng, duckduckgo, gdelt, hacker_news | SearXNG joins the news chain first when configured; DuckDuckGo has the freshest index with snippets and time filters; GDELT adds global event coverage on a lag and headline-only records; Hacker News is tech-scoped discussion. |
| `privacy_critical` | searxng, duckduckgo | A self-hosted SearXNG receives each query first and forwards it to its configured upstream engines, so it keeps the search path on infrastructure you operate but does not keep queries local unless those engines are disabled; DuckDuckGo resells and forwards upstream. SearXNG is disabled by default and dropped from the chain until `INFOBROKER_SEARXNG_URL` is set, so an unconfigured install starts at DuckDuckGo. |

## Cheat sheet

- Fewer tokens now: lower `first_pass_max_results`, `first_pass_max_providers`,
  `deep.max_total_pages`, `research.max_pages_per_variant`, `fetch.passage_size`.
- Faster now: lower `first_pass_max_providers`, `max_http_calls`,
  `max_iterations`; keep `hedge_enabled` on.
- More recall: raise `first_pass_max_providers`, `first_pass_max_results`,
  `max_http_calls`; lower `confidence_threshold`.


## Article workflow

Article targets, tolerance (default 15%), and brief-claim blocking live in the article manifest, not server config; tune `fetch.passage_size` and `output.max_chars` for long-form research reads.
