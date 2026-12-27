# Defaults register

Every user-facing configuration path in `config.json` has one row here. The
register answers four questions a new operator asks: what is the shipped
value, who is it for, when should I change it, and which evidence shows the
change took effect. `npm run check-user-surface` fails when a path appears in
one place and not the other, so a new knob cannot ship undocumented.

**Rule of thumb.** The shipped value is the no-think default. Change a value
only when a run shows a concrete need; record the reason in the commit body.

Audience key: **Reader** (uses the server through a client), **Researcher**
(runs research shapes), **Fact-checker** (runs verification), **Operator**
(deploys and tunes), **Developer** (integrates or extends).


## Search effort

Each row lists the tier's four budgets in order: provider fan-out, research
variants, deep-read pages, and read concurrency. The
`effort` parameter selects the tier per call, and `deep`/`research` select the
shape without changing it; `priority` is independent. `standard` reproduces
the previous effective budgets (`3/3/3/4`), and `research.max_pages_per_variant`
stays a per-variant ceiling of `2`, so the default research depth does not grow
with `deep`.

| Path | Default | Audience | Change when / evidence |
|---|---|---|---|
| `search.effort.quick` | `1/1/1/1` | Caller | Lowest budget: one provider, one variant, one page, one concurrent read. |
| `search.effort.standard` | `3/3/3/4` | Caller | The default tier; reproduces the previous effective budgets. |
| `search.effort.deep` | `5/5/5/6` | Caller | Widest fan-out; every bound is clamped by the configured ceiling for the shape. |

## Search reranking

The stage is enabled by default; set `search.rerank.enabled` to `false` to
disable. It reorders only the fused top-N results of the `priority: quality`
path; the tail keeps its fused order and the default fast path is untouched.
The measured fusion-fixture delta and the confirming 12-case holdout result are
recorded in `DECISIONS.md` (D-214 and D-222).

| Path | Default | Audience | Change when / evidence |
|---|---|---|---|
| `search.rerank.enabled` | `true` | Operator | Reorders fused top results; enabled after the 2026-12-27 benchmark measured nDCG@10 0.5516 → 0.9342 with precision 0.2889 → 0.3111 and the independent holdout confirmed nDCG@10 0.4180 → 0.9047 with precision 0.2000 → 0.6000. |
| `search.rerank.top_n` | `10` | Operator | How many fused results the stage reorders; the tail keeps its fused order. |
| `search.rerank.mode` | `lexical` | Operator | `lexical` measured the higher nDCG@10; `embedding` is the semantic alternative. |

## Fetch and extraction

| Path | Default | Audience | Change when / evidence |
|---|---|---|---|
| `fetch.allow_private_urls` | `false` | Operator | Keep `false`; set `true` only for an intentional local crawl. |
| `fetch.default_max_chars` | `20000` | Reader | Default content cap when `max_length` is omitted; lower to shrink fetched payloads. |
| `fetch.max_response_bytes` | `20971520` | Operator | The per-response byte ceiling; lower it on a constrained host. |
| `fetch.passage_size` | `250` | Reader | Raise for long documents; it grows the response payload. |
| `fetch.max_passages` | `6` | Reader | Raise to return more excerpts; bounded by the response cap. |
| `fetch.detect_date` | `true` | Reader | Set `false` when date metadata is not needed and latency matters. |
| `fetch.crawl_max_pages` | `10` | Reader | Raise for site surveys; each page costs a fetch. |
| `fetch.crawl_max_depth` | `2` | Reader | Raise only with a page budget; depth multiplies requests. |
| `fetch.cache` | object | Reader | `kb_read` reuses a fresh cached page; disable for privacy-sensitive runs. |

## Query expansion

| Path | Default | Audience | Change when / evidence |
|---|---|---|---|
| `expand.max_expansions` | `5` | Researcher | Raise for broader recall; each expansion is a query. |

## Research route

| Path | Default | Audience | Change when / evidence |
|---|---|---|---|
| `research.max_variants` | `5` | Researcher | Raise for broader coverage; each variant is a search. The `standard` tier uses 3. |
| `research.max_pages_per_variant` | `2` | Researcher | Raise to read more per angle; watch latency. |
| `research.concurrency` | `4` | Researcher | Fallback cap when no effort tier is resolved; the tier's read concurrency wins in `search_web`. |

## Deep route

| Path | Default | Audience | Change when / evidence |
|---|---|---|---|
| `deep.max_pages` | `5` | Researcher | Raise for depth; bounded by `max_total_pages`. The `standard` tier uses 3. |
| `deep.max_total_pages` | `8` | Researcher | The hard ceiling for a deep route; raise with a latency budget. |
| `deep.concurrency` | `6` | Operator | Raise on a fast link; lower on a metered or rate-limited link. The `standard` tier uses 4. |
| `deep.early_exit_score` | `0.3` | Researcher | Lower to stop earlier; raise to keep collecting. |
| `deep.max_ms` | `8000` | Operator | The wall-clock budget; raise for thorough runs. |
| `deep.detect_date` | `false` | Researcher | Enable when dates matter more than latency. |

## In-process analysis

| Path | Default | Audience | Change when / evidence |
|---|---|---|---|
| `analysis.enabled` | `true` | Reader | Disable when the client does its own clustering. |
| `analysis.max_topics` | `10` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `analysis.max_entities` | `10` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `analysis.cluster_threshold` | `0.55` | Researcher | Lower to merge more topics; raise for tighter clusters. |
| `analysis.min_cluster_size` | `2` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `analysis.timeline` | `true` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |

## Corroboration

| Path | Default | Audience | Change when / evidence |
|---|---|---|---|
| `corroboration.max_iterations` | `3` | Fact-checker | Lower to bound cost; raise for contested claims. |
| `corroboration.max_http_calls` | `15` | Operator | The hard spend cap for one verification. |
| `corroboration.contradiction_min_weight` | `0.35` | Fact-checker | Minimum source authority for a contradiction to force `contested`. |
| `corroboration.max_batch_claims` | `10` | Fact-checker | Raise for large batches; split above the cap. |
| `corroboration.modality_markers` | object | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `corroboration.confidence_threshold` | `0.8` | Fact-checker | Raise to demand stronger agreement before a verdict. |
| `corroboration.first_pass_max_results` | `5` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `corroboration.first_pass_max_providers` | `5` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `corroboration.similarity_threshold` | `0.3` | Fact-checker | Raise to require closer wording before sources agree. |
| `corroboration.kb_recall` | `true` | Fact-checker | Set `false` when cached material must not influence a verdict. |
| `corroboration.max_kb_recall_sources` | `3` | Fact-checker | Lower to keep cached recall from crowding out live evidence; raise to show more cached sources. |
| `corroboration.family_similarity_threshold` | `0.9` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `corroboration.calibration` | object | Fact-checker | Leave enabled; it caps secondary-only confidence. |
| `corroboration.support_judge` | object (`enabled: false`) | Operator | Leave off; enabling forwards the claim and span to the configured endpoint and never changes the verdict. |
| `corroboration.authority` | object (`unknown: 0.6`, domain overrides) | Operator | Advanced tuning; the `unknown` weight sits below generic web and the domain-override table aligns trusted and low-quality domains with the source-quality lists (trusted ≥ 0.9, low ≤ 0.2). Leave at the shipped values unless a run shows a need. |

## Output and dispatch

| Path | Default | Audience | Change when / evidence |
|---|---|---|---|
| `output.max_chars` | `50000` | Reader | The response truncation cap; raise only with a client that can use it. |
| `output.snippet_max_chars` | `600` | Operator | Maximum snippet length in normal and compact responses. |
| `output.request_budget_ms` | `60000` | Operator | Wall-clock ceiling for search, fetch, and verification; lower it to bound spend. Provider timeouts default to 6–10 seconds for interactive search and 20 seconds for native fetch, with retries disabled on DuckDuckGo/GDELT/Semantic Scholar. |
| `output.response_max_chars` | `50000` | Reader | The shared finalizer cap; keep aligned with `max_chars`. |
| `output.latency_window_size` | `100` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `output.latency_window_strategy` | `both` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `output.latency_window_ms` | `900000` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `output.verbose` | `true` | Reader | Set `false` for machine consumers that do not want prose. |
| `output.fallback_depth` | `7` | Operator | Lower to bound provider spend; the shipped 7 covers the seven-provider academic chain. |
| `output.max_redirect_hops` | `5` | Operator | Lower for strict fetch hygiene; raise for redirect-heavy sites. |
| `output.degraded_latency_ms` | `2000` | Operator | Raise on a slow link to avoid false degraded status. |
| `output.hedge_enabled` | `true` | Operator | Disable on metered providers; hedging spends a second call. |
| `output.hedge_min_delay_ms` | `200` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `output.hedge_max_delay_ms` | `1500` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `output.hedge_grace_ms` | `300` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `output.rate_limit_cooldown_ms` | `30000` | Operator | Raise to protect quota; lower for faster retries. |
| `providers.*.rate_limit.per_minute` / `max_concurrency` | per provider (DuckDuckGo 6 / 1, SearXNG none / 2, GDELT 6 / 1) | Operator | Shared per-minute request budget and concurrent in-flight slot cap; every provider stays compatible when the keys are absent. |
| `output.audit_log_path` | `~/.local/share/infobroker/audit.log` | Operator | Point at a private path; the audit trail is operator-owned. |
| `output.call_log` | `stderr` | Developer | `stderr` keeps the call log off disk; switch to `file` to retain it. |
| `output.call_log_path` | `~/.local/share/infobroker/call-log.jsonl` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `output.call_log_max_bytes` | `2000000` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `output.citation_fanout_concurrency` | `7` | Operator | Maximum in-flight academic citation providers (1–16); lower to bound spend, raise on a wide chain, while provider/attempt order and dedupe stay deterministic. |
| `defaults.retry_on_timeout` | `false` | Operator | Leave off so a timed-out provider attempt advances to hedge/fallback; enable per provider only for a measured budget where a full retry is affordable. |
| `reserve` | `["searxng"]` | Operator | Ordered backstop tried when the primary provider is unhealthy; remove an entry to drop that tier. |
| `output.circuit` | ladder object (`parse_after_failures: 2`, `parse_bench_ms: 900000`, `captcha_bench_ms: [120000, 600000, 1800000, 7200000]`) | Operator | Escalating benches for rate-limit, auth, CAPTCHA, timeout, and parse failures; CAPTCHA uses its own minutes ladder, parse benches for 15 minutes after two failures, 403 follows the rate-limit ladder, concurrent failures while open coalesce, and other 4xx responses are non-benching client failures. |
| `quality.enabled` | `true` | Operator | `false` disables the opt-in quality fusion path without changing fast search. |
| `quality.fuse_providers` | `5` | Operator | Number of independent providers fanned out for fusion; lower to bound spend. The `standard` tier uses 3. |
| `quality.rrf_k` | `60` | Operator | Advanced tuning for reciprocal-rank fusion; leave at the shipped value. |
| `quality.max_latency_ms` | `4000` | Operator | Latency ceiling enforced for a fused response: the remaining fan-out is cancelled and a partial answer is returned; lower on a slow link. |
| `ranking.news_recency_half_life_hours` | `72` | Operator | How fast the news recency weight halves with age; the multiplier floors at 0.75, so it reorders but never removes a result. |

## Source quality

| Path | Default | Audience | Change when / evidence |
|---|---|---|---|
| `source_quality.enabled` | `true` | Researcher | Disable only when every source is already vetted. |
| `source_quality.weight` | `0.35` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `source_quality.primary_source_suffixes` | `[4 entries]` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `source_quality.trusted_domains` | `[16 major outlets and research domains]` | Researcher | Add a domain to raise its authority; keep the list short and align its authority override at ≥ 0.9. |
| `source_quality.low_quality_domains` | `[social, UGC, and content-farm domains]` | Operator | Advanced tuning; keep each domain's authority override at ≤ 0.2 so it cannot force `contested`. |
| `source_quality.blocklist` | `[]` | Researcher | Add a domain to refuse it from results. |

## Content policy

| Path | Default | Audience | Change when / evidence |
|---|---|---|---|
| `content_policy.mode` | `flag` | Operator | `flag` is non-blocking; `block` refuses storage of flagged content. |
| `content_policy.threshold` | `0.2` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `content_policy.patterns` | object | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |

## State

| Path | Default | Audience | Change when / evidence |
|---|---|---|---|
| `state.auto_migrate_config` | `false` | Operator | `true` accepts automatic config rewrites; keep `false` to review first. |
| `state.update_check` | `false` | Operator | `true` opts into the cached npm version check. |

## Knowledge base

| Path | Default | Audience | Change when / evidence |
|---|---|---|---|
| `kb.storage_path` | `~/.local/share/infobroker/knowledge-base` | Operator | Must resolve outside the repository tree. |
| `kb.embedding_model` | `signed-hash-tfidf` | Operator | `signed-hash-tfidf` is local and needs no model download. |
| `kb.chunk_size` | `1024` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `kb.chunk_overlap` | `64` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `kb.auto_index` | `true` | Reader | Set `false` when only explicit ingests should populate the KB. |
| `kb.default_collection` | `default` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `kb.max_results` | `50` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `kb.search_min_relevance` | `0.22` | Reader | Lower to return more marginal chunks; raise to filter more cross-topic noise from `manage_kb search`. |
| `kb.reports_dir` | `~/.local/share/infobroker/reports` | Operator | Advanced tuning; leave at the shipped value unless a run shows a need. |
| `kb.default_save_destination` | `kb` | Reader | `kb`, `file`, or both where the handler supports it. |
| `kb.freshness` | object | Operator | Per-tier decay and expiry; reports ignore expiry and decay in confidence. |
| `kb.kb_first_relevance_threshold` | `0.3` | Reader | Raise to demand a closer cached match before skipping search. |
| `kb.kb_first_confidence_threshold` | `0.5` | Reader | Raise to demand a more confident cached answer. |
| `kb.maintenance_interval_minutes` | `60` | Operator | Lower for aggressive expiry; raise to reduce background work. |
| `kb.keys_dir` | `~/.local/share/infobroker/keys` | Operator | Owner-only directory for KB encryption keys. |

## Preservation

| Path | Default | Audience | Change when / evidence |
|---|---|---|---|
| `preservation.enabled` | `true` | Fact-checker | Disable to skip archived-source preservation entirely. |
| `preservation.archive` | `false` | Fact-checker | `false` skips archive fetches while snapshots remain enabled; set `true` only when archive copies are required. |
| `preservation.max_sources_per_finding` | `3` | Fact-checker | Raise to preserve more evidence per finding. |
| `preservation.max_bytes` | `2000000` | Operator | The preserved-payload cap; raise only with storage headroom. |
