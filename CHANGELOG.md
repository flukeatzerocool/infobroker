# Changelog

## 2026.12.27 — Provider resilience, search and fetch contracts, article workflow

- A user layer that repeats a shipped array verbatim no longer raises a `config_override_array` notice; replaced `dispatch`/`reserve` arrays remain action-required and benign replacements stay informational. (REQ-142a)
- Article word count now measures body prose only (headings, code, and link URLs excluded), documented in the article template and gated by `validate-spec`; fixtures are recalibrated and the `validate-article` CLI has dedicated exit-code tests. (REQ-150)
- Search diagnostics are now attributed to the serving provider only, and report receipt verification splits claim-source (`unverifiable_reasons`) from linked-source (`report_sources.unverifiable_reasons`) reasons while reporting a missing report via `report: "unverifiable"`/`report_unverifiable` without inflating source counts. (REQ-141, REQ-110, REQ-134)
- Provider-state transactions retry SQLite busy/locked errors briefly then fall back to memory with an audit record; circuit success preserves in-flight and pacing fields, config reload clears removed rate limits, and quota consumption reports the truthful final-slot exhaustion (dead debounce path removed). (REQ-038a, REQ-030, REQ-033)
- Half-open provider circuits now grant one probe lease across processes; concurrent search, fetch, citation, and verification attempts skip dispatch without spending quota, and the lease releases on success, failure, cancellation, or timeout. (REQ-038a)
- Batch merges now use the configured source-quality weight and per-query semantic relevance for search while fetch batches preserve input order; source-quality tier and score share one precedence (`who.int` resolves primary), and domain authority overrides align trusted (≥ 0.9) and low-quality (≤ 0.2) lists. (REQ-020i, REQ-020h, REQ-021k)
- Provider concurrency slots now accept an abort signal and stop waiting or reject with a cancellation error when a hedge loses or a timeout fires; provider timeouts abort the in-flight request and any slot wait across search, fetch, citation, and verification paths. (REQ-030, REQ-035)
- `fetch_page` no longer advertises a fixed 50,000-character `max_length` default; omitting it follows `fetch.default_max_chars` (20,000 shipped), and array fetches now keep completed results, report top-level `errors` for fields that failed, and abort unfinished URLs at a shared 150 ms-guarded batch deadline. (REQ-021, REQ-021k, REQ-137)
- Contradictions now force `contested` only when the disagreeing side clears `corroboration.contradiction_min_weight`, and that weight is validated as a finite 0..1 number. (REQ-026f)
- Aligned documentation and descriptors with shipped defaults: rerank is enabled by default, verification defaults to 3 iterations/15 HTTP calls, DuckDuckGo jitter is 1500 ms, the news chain starts with SearXNG, the source-quality example uses weight 0.35 and `.int`, and defaults-register scalar rows are now parity-checked against `config.json`. (REQ-020n, REQ-026, REQ-030)
- Added an independent 12-case reranker holdout fixture and reporting block; the holdout confirms default-on (`search.rerank.enabled: true`) with lexical nDCG@10 0.4180 → 0.9047 (+0.4867) and precision@5 0.2000 → 0.6000 (+0.4000). (REQ-020n)
- Add an Article / Editorial persona and harness scenario covering the article workflow and record two follow-up roadmap items (editorial corrections metadata and automated link-liveness). (REQ-149)
- Expand the editorial writing and review skill standards with fallback voice, terminology, news/analysis/opinion labelling, plain-language readability, quote context, primary source and date checks, link-liveness, findings table, correction note, and audit ownership. (REQ-149)
- Broaden article style warnings to negative parallelism, filler phrases, vague intensifiers, and em-dash density, and document the heuristic metrics in the article template. (REQ-149, REQ-150)
- Harden the article manifest contract: add the general audience value across the shared audience list, report template, and search direction, and reject off-list audiences, malformed fields, invalid dates or claim statuses, and invalid or duplicate source ids. (REQ-149, REQ-150, REQ-131a)
- Closeout surfaces `provider_state_path` in health/spec, marks dangerous user array replacements (empty reserve or dropped dispatch chains) as action-required, and adds per-source `unverifiable_reason` plus aggregate counts to KB receipt verification while preserving state semantics; documentation and roadmap closeout finish the performance plan. (REQ-024c, REQ-142a, REQ-110)
- Added the deterministic article-manifest validator (`validate-article`, REQ-150), extended `check-report-fixtures` over good and defect article fixtures, and documented the article quality gate and warnings. (REQ-150)
- Added the separate Article / Editorial workflow shape with `editorial-writing` and `editorial-review` skills (three-pass independent review with rerun requirement), an `article-manifest` template, and REQ-149 gate checks. (REQ-149, REQ-052)
- Verification now weights contradictions by source authority (social/UGC low, major outlets high; `corroboration.contradiction_min_weight` 0.35) so weak noise cannot flip a strong confirmed finding, defaults to a tighter 3-iteration/15-call budget with archive snapshots off, and compact output caps snippets while omitting optional snapshot/provenance arrays. (REQ-026a, REQ-026f, REQ-026, REQ-132)
- Fetch batches now carry top-level per-URL `errors` beside successful results, share one request deadline, and default to `fetch.default_max_chars` (20000); extraction strips cookie/ad chrome, compact passage output drops duplicate aliases, and archive fallback checks Wayback availability before fetching with Retry-After support. (REQ-021, REQ-021k, REQ-021b, REQ-021h, REQ-137)
- Search results now rank trusted and primary sources over social/UGC content, annotate a `source_quality` tier retained in compact output, cap snippets at `output.snippet_max_chars` (600), preserve each batch result's originating query and query index with query-local ordering, and enable the measured lexical reranker after a benchmark improvement. (REQ-020h, REQ-020i, REQ-079, REQ-020n)
- DuckDuckGo uses browser-like headers, detects challenge bodies, falls back to the Lite surface, and treats empty 200s honestly; SearXNG parses engine diagnostics, reports all-unresponsive failures, and health probes for DuckDuckGo, SearXNG, Wiby, and GDELT are result-aware while cooling providers are reported rather than live-probed. SearXNG joins the shipped `general_web` and `news` chains behind its disabled default, with a documented settings template. (REQ-011, REQ-024b, REQ-038)
- Rate-limit responses no longer retry immediately: the chain advances, cooldown honors a bounded `Retry-After`, cooling or quota-exhausted providers are filtered before first-pass selection, and interactive timeouts/request budgets are lower with retries off on scrape-sensitive providers. (REQ-032, REQ-035, REQ-038)
- Per-provider throttling now supports shared per-minute budgets and concurrency caps across processes, with provider-specific limits for DuckDuckGo, SearXNG, and GDELT and slots released on completion or failure. (REQ-030)
- Provider cooldowns, failure streaks, and half-open probe leases now share a local SQLite runtime store across server processes with an in-memory fallback, and quota consumption is atomically reserved under an adjacent cross-process lock before dispatch so failed and empty attempts count and concurrent processes cannot exceed a cap. (REQ-038a, REQ-033, REQ-034)
- Circuit calibration now benches CAPTCHA challenges on their own minutes ladder separate from authentication failures, coalesces concurrent failures while a circuit is open without advancing escalation, and reports anti-bot challenges as rate-limited attempts. (REQ-038, REQ-038a)
- Restored the baseline dependency audit and version gates: updated Vitest coverage tooling to 4.1.12, added fixed-release overrides for transitively vulnerable packages, and replaced cheerio with the patched htmlparser2/css-select/domutils stack for HTML extraction. (REQ-101)

## 2026.12.21 — Release 2026.12.21

- Release pipeline now runs a cheap static preflight before AI edits and one
  full final gate on the tree to ship, with targeted repair checks instead of
  repeated full suites; AI-modified trees require confirmation before commit
  (`--accept-ai-diff` for unattended runs); version-only sync changes skip the
  code review; the README guard ignores version/date stamp lines while catching
  prose changes; the configuration schema joins the deterministic reference
  refresh; and each AI step runs in an isolated fresh session.

- Release tags are annotated (signed when git is configured to sign), release
  commits carry provenance trailers, every successful run archives its record
  outside the temporary log directory, and `npm run verify-release` checks the
  published npm package and MCP registry version, with opt-in `--verify-publish`
  in the pipeline.

- The spec gate now catches recurring authoring defects (decimal score recipes,
  HTML tag catalogues, lifecycle deferral phrases, transaction mechanics, and
  §D group-note/Primary-REQ mismatches) and accepts en-dash or hyphen heading
  separators in security REQs.

- The readiness report shows advisory lines for open roadmap sections, changed
  fixture/benchmark paths, changed docs/decision files, and local plan records
  not ending `LOOP PAUSED`.

- Deprecated `--parallel` and `--single-commit` flags are removed, `--no-ai`
  documentation matches its actual scope, and release docs reflect the final
  behavior.

## 2026.12.20 — Search responsiveness and fallback transparency

- The release pipeline now recovers a failed mirror push on re-run, anchors
  change-set checks to the last published release base, bumps the version
  deterministically with a crash-safe journal, serializes runs with a kernel
  lock while refusing detached HEAD and moved branch tips, promotes unreleased
  changelog notes with release-header validation, gates completion tokens, and
  fails closed when deterministic scans crash; recovery guidance, commit
  summaries, run-id validation, dry-run tree checks, split-review shard
  tracking, and pre-flight divergence detection are corrected.

- Bundled skill guidance now requires caller hygiene: reading and reporting
  `meta.kb_recall`, `meta.collection`, `meta.relevance.band`, direction and
  attempt diagnostics, `notices`, and error bodies; running a `verify_claims`
  batch before receipt verdicts; and reading the full `verify_report` result
  and receipt grade/verification rather than `digest_match` alone. Reference
  docs and README document the new locks, metadata, and caller-hygiene fields.

- HTML extraction now strips navigation, header, footer, form, dialog, and
  other structural boilerplate outside `<main>`/`<article>` while preserving
  every descendant of those landmarks, and drops embedded script, style,
  noscript, template, svg, iframe, head, and comments everywhere; the Internet
  Archive fallback receives its single-attempt cap through the handler callback
  and is skipped while cooling down or quota-exhausted. (REQ-021, REQ-021h)

- Successful `search_web` responses with non-empty top-level results now carry
  an advisory `meta.relevance` band, coverage, and weak-result count without
  dropping results or changing outbound calls; batch items report it
  individually and lift it only when all agree. Fixture benchmark results were
  re-recorded while reranking stays off by default. (REQ-141)

- Report receipts preserve optional per-claim `modality`, `attribution`, and
  `support_span` fields (omitting absent keys so existing manifests keep
  identical digests), and report ingest and `verify_report` now return the
  stored report grade plus a verification summary counting verdict-bearing
  claims, ledger matches, and unbacked claims without gating ingest, where a
  ledger match maps report verdict labels and confidence bands onto the claim
  ledger's values.
  (REQ-110, REQ-114, REQ-134, REQ-060b, REQ-060i)

- Report receipt optional `modality`, `attribution`, and `support_span`
  validation now shares one helper that keeps the fixed field order, treats
  blank values as absent, and uses error wording that no longer contradicts
  blank-ignored behavior. (REQ-110)

- Added `AGENTS.md` test-and-contract discipline rules: coverage through the
  real handler boundary, one shared vocabulary, additive fixture matching, and
  requirements bound to producer schemas with realistic-value tests.

- Knowledge-base collection scoping is unified: `collection: "*"` searches all
  collections while keeping any `source_type` filter, a report-filtered search
  without a collection defaults to `reports`, ordinary `search_web` recall,
  `manage_kb` search, and `verify_claims` recall share the configured default
  collection (with verification recall resolving that active default at the
  boundary), and responses report `meta.collection` (lifted across batches only
  when all items agree).
  (REQ-065, REQ-060a, REQ-083, REQ-020, REQ-020i, REQ-026e)

- Knowledge-base store lock state is now reported in state health (storage
  format, marker, supported format, and lock) and as a prepended
  `kb_store_locked` action-required notice on successful responses; the
  read-only pre-handshake probe detects newer-format, unrecognized, corrupt,
  probe-failure, and missing-key locks, initialization instructions and startup
  diagnostics carry the notices (remediation included), probe failures report
  locked rather than a stale healthy snapshot, and locked stores skip KB recall
  and cache reads with `unavailable` states. (REQ-111, REQ-076a, REQ-020i,
  REQ-021g)

- Search now treats an author-year surname pair as an academic citation only
  with explicit citation context (a scholarly cue token or a by/as/
  according-to lead-in) or the et-al form, so entity-year, month-year, and
  session-banner queries stay on `general_web`. (REQ-020a)

- The specification now describes search routing, relevance diagnostics, and
  page extraction by their observable outcomes rather than parser heuristics,
  numeric scoring recipes, or HTML tag lists, keeping the contract
  authoritative while runtime behavior is unchanged. (REQ-020a, REQ-021,
  REQ-141)

- Documented configuration override, path resolution, migration preview,
  backup cleanup, deprecation window, and compatibility-gate guidance in
  `docs/upgrade.md` and the README, and removed the shipped roadmap item.
  (REQ-054, REQ-105, REQ-143, REQ-144, REQ-148)

- Added a read-only backup inventory in state health reporting config and
  knowledge-base backup counts, total bytes, locations, oldest/newest
  timestamps, and bounded names without deleting backups or following symlinks.
  (REQ-148)

- Added simulated-update compatibility fixtures covering override shadow and
  array-replacement notices, clean-layer default adoption, removed-provider
  migration, nested drift without rewriting, and baseline survival across
  package replacement. (REQ-043, REQ-142, REQ-142a, REQ-143)

- Added `check-config-compat`: a read-only gate that fails incompatible
  removals and unpaired configuration schema bumps while reporting changed
  defaults informationally. (REQ-147)

- Startup recovery now uses a conservative safe fallback that preserves valid
  stricter content-policy mode, lower threshold, blocklist, and pattern
  settings from an invalid user layer without enabling private-network fetching
  or writing the file, and reports preserved keys in state health. (REQ-113,
  REQ-145)

- Added shared configuration path resolution with user-layer/shipped base
  directories, install/repository containment checks, read-only permission and
  parent-writability notices, and routed KB, audit, call-log, report, and spec
  consumers through the resolver. (REQ-144)

- Added static nested configuration drift reporting with full dot paths and a
  generated `config.schema.json` artifact checked by a new `check-config-schema`
  gate; nested unknown keys remain reporting-only by operator decision, and
  the deferred nested-enforcement roadmap item is removed. (REQ-143)

- Added effective configuration provenance and array-replacement notices with
  redaction, home/repo path scrubbing, a 50-entry exposed bound, and bounded
  state-health counts and paths. (REQ-142a)

- Added owner-only hash-only shipped-config baselines and masked-override
  diagnostics: state health reports changed shipped defaults hidden by user
  overrides and emits a bounded `config_override_shadowed` notice. (REQ-142)

- `reload_config` now supports a read-only `dry_run` preview of user-layer
  migrations and patches, and validates the merged configuration and provider
  activation before taking one backup and writing once; failure restores the
  prior bytes and active configuration. (REQ-146)

- Added a deterministic cross-tool latency regression lane covering citation
  fan-out concurrency, batch claim verification under the shared call budget,
  fetch date-detection overlap/cancellation/shared budget, and search snowball
  and blend overlap while KB-first ordering stays sequential. (REQ-027a,
  REQ-026g, REQ-021c, REQ-020f, REQ-076a)

- Citation fan-out concurrency is now configurable via
  `output.citation_fanout_concurrency` (shipped default 7, validated 1–16,
  patchable via the output allow-list) while preserving deterministic provider
  order, dedupe, throttling, and cooldown skips. (REQ-027a)

- Measured event-loop drift above the 250 ms trigger (cold 1,542 ms; warm
  heavy 13,370 ms; p95 478 ms) and added paged yielding KB search
  (`kbSearchAsync`, 256-row keyset pages with an 8 MiB payload cap) used by
  search, `manage_kb`, and corroboration KB recall, preserving exact sync
  result parity and the bounded 64 MiB heap. (REQ-060a, REQ-108)

- Adopted the measured 16 MiB SQLite page cache default (`cache_size=-16384`)
  after three-run benchmarks showed warm mean p50 improving 5.48% with RSS
  within the 16 MiB allowance; benchmark pragma overrides still win.
  (REQ-060a, REQ-108)

- `fetch_page` now starts date detection concurrently with the renderer fetch,
  runs the header HEAD and metadata GET concurrently under the shared 5-second
  signal, caps the metadata read at 200 KB, and cancels date detection on fetch
  failure or content refusal while preserving date evidence fields.
  (REQ-021c)

- Knowledge-base maintenance expiry cleanup now keeps the live lexical
  prefilter assigned and schedules a background compaction only after a large
  removal, preserving exact search parity while avoiding full rebuilds on small
  expiries. (REQ-108, REQ-060a)

- The lexical prefilter now latches overflow after hitting its capacity cap
  instead of rescheduling failing warm-ups on every write, and resets the latch
  on init, full delete, and maintenance removals so a below-cap store can
  rebuild. (REQ-108, REQ-060a)

- Resilience defaults now bench parse failures for 15 minutes after two
  consecutive failures (`parse_after_failures` configurable), classify 403 on
  the rate-limit ladder and 401 on the auth ladder, treat other numeric 4xx
  responses as non-benching client failures, and apply the shared default
  circuit policy consistently in search, citations, corroboration, and fetch
  when config omits `output.circuit`. (REQ-038, REQ-038a)

- Provider configuration now exposes the `retry_on_timeout` opt-in (shipped
  `defaults.retry_on_timeout: false`), validated as a boolean, inheritable via
  defaults, and patchable per provider; old layers without the key load with the
  default false. (REQ-032)

- Citation and corroboration success paths now record provider success history
  alongside circuit reset, clearing failure streaks, appending to the bounded
  outcome window, raising success rate, and closing a half-open circuit.
  (REQ-038, REQ-038a)

- Added the upgrade and restore guide (`docs/upgrade.md`), wired the protocol
  pointer into `AGENTS.md` and README, added the `npm run test:upgrade` lane,
  and added compatibility coverage for existing `config_version: 2` user
  layers. (REQ-085, REQ-105)

- Knowledge-base upgrades now keep one pre-format restore backup instead of a
  redundant post-migration copy (genuine v2 source-index rebuilds still take a
  pre-rollback backup), and preflight free disk space before the backup with a
  clear remediation when space is insufficient. (REQ-085)

- Format v2 migration now checkpoints the WAL after committing the marker so
  the main file header carries `user_version = 2` while the connection is
  still open, with bounded retries and a recorded event when checkpointing is
  busy; an older build refuses a newer-header copy untouched. (REQ-085)

- Added a previous-release upgrade fixture suite covering rich plaintext and
  encrypted v1 stores, legacy JSON, empty stores, stale v2 source indexes, and
  old config layers, asserting preserved chunks, search parity, claims,
  receipts, events, keys, backups, restore copies, and untouched state files.
  (REQ-084, REQ-085, REQ-060a, REQ-105, REQ-110)

- Knowledge-base search now computes the query vector norm once and uses a
  pre-normed cosine helper for every candidate, preserving exact scores while
  removing redundant query-vector work; post-C5 measurements kept worker/thread
  and deep-cache changes deferred with recorded revisit triggers. (REQ-103,
  REQ-108)

- Academic `search_web` now starts citation/reference snowballing concurrently
  with provider fanout, and `fresh: "blend"` overlaps KB recall with external
  dispatch while default KB-first ordering is unchanged. (REQ-020f, REQ-076a)

- URL ingest through `manage_kb` now reuses the fetch renderer chain with
  auto-index suppressed, so one fetch produces one explicit write instead of a
  duplicate background job; report receipt build/verify memoize duplicate
  source URL reads per operation. (REQ-060b, REQ-110)

- Provider-only `reload_config`/SIGHUP reloads now skip knowledge-base
  reinitialization when the effective `kb` configuration is unchanged, keeping
  the open store and warm prefilter intact while KB changes still reload
  normally. (REQ-040)

- `verify_claims` batch claims now overlap within each provider wave under the
  same atomic shared `max_http_calls` reservation, reconciling in caller order
  so findings and attempt metadata stay deterministic. (REQ-026g)

- The lexical prefilter now stays warm across ordinary KB writes: new chunk
  signatures are added incrementally, stale removed ids are tolerated as
  harmless false positives, and a debounced background rebuild compacts them
  once additions reach the stale threshold or capacity cap while the live
  filter continues serving searches. (REQ-108, REQ-060a)

- Auto-indexing now skips unchanged stored content and coalesces identical
  pending jobs by URL/scope, and the per-job synchronous WAL-truncate flush is
  removed from the drain so SQLite auto-checkpointing and C4 delta compaction
  handle durability. (REQ-064, REQ-108)

- `fetch_page` date detection now runs its HEAD and metadata-follow redirect
  walk under one shared five-second abortable budget, and `fetchFollowRedirects`
  accepts an AbortSignal so a hanging target cannot stall a completed page
  fetch for minutes. Target 4xx responses no longer count as renderer failures
  for the shared circuit policy. (REQ-021c, REQ-038)

- `get_citations` now fans out the eligible academic providers concurrently
  with a bounded in-flight count while preserving per-provider throttling,
  cooldown skips, deterministic provider/attempt order, and DOI/title
  deduplication. (REQ-027a)

- Search, `get_citations`, `verify_claims`, and `fetch_page` now share one
  provider failure classifier and escalating circuit/cooldown policy;
  corroboration skips cooling providers and records their failures, and
  citations use the circuit ladder. Provider timeouts no longer retry a full
  attempt by default and instead advance to hedge/fallback (opt-in
  `retry_on_timeout` remains for measured budgets). (REQ-032, REQ-035,
  REQ-038, REQ-038a)

- The knowledge-base benchmark adds an internal keyword-profiling seam
  (`kbSearchProfile` and `--profile-keyword`) and repeatable internal pragma
  overrides (`--pragma`, cache_size/mmap_size only; synchronous is rejected
  without separate authorization). Measured keyword share was 0.1022 so the
  regex-to-indexOf rewrite was deferred; no pragma combination met both the
  >10% warm improvement and ≤64 MiB peak-RSS bounds, so storage defaults are
  unchanged. The shipped roadmap section for this remediation was removed on
  close. (REQ-060a, REQ-108)

- Knowledge-base metadata writes now persist an incremental sealed IDF delta
  (absolute overrides plus null tombstones) instead of rewriting the full word
  map on every save; deltas fold into the full map atomically at 4,096 merged
  terms and on flush, full writers clear the delta, and corrupt delta metadata
  follows the existing backup-and-rebuild path. Expiry maintenance queries
  indexed freshness/source-type keys and decodes only matched rows (zero
  decode when nothing expired), and collection/source-type-scoped searches
  read only matching chunks in global `(ingested_at, rowid)` order through a
  single `json_each` query with a temp-table fallback past 400 ids. (REQ-060a,
  REQ-066, REQ-072, REQ-085, REQ-108)

- The knowledge-base store format is now version 2: search vectors live in a
  compact binary sparse codec (6-byte header plus 10-byte float64 entries)
  instead of decimal JSON in the row payload, and chunks gain keyed
  collection/source-type/freshness columns with matching indexes. A v1→v2
  upgrade first preserves a verified backup (`vector-store.pre-format-*`,
  sealed when encryption applies), streams 200-row in-place batches inside one
  transaction, recomputes keyed columns, holds one rebuild lock, and resumes a
  post-VACUUM source-index rebuild after a crash. Encryption transitions
  re-seal payload and vector columns together in streaming batches, and a
  later encryption enable converts plaintext pre-format backups to sealed
  `.sqlite.enc` copies before the sweep. Background warm-up consumes sparse
  vector pages. (REQ-060a, REQ-084, REQ-085, REQ-086, REQ-108)

- Knowledge-base writes now reuse prepared SQLite statements, derive replaced
  source summaries from the new rows instead of reading them back, and stage
  automatic indexing into bounded transaction groups (up to four results or
  100 ms of write callbacks per group, yielding between groups). Metadata is
  written once per group, inner failures roll back only their own savepoint,
  and nested transactions share one outer generation bump with stale checks
  at the outer boundary. (REQ-064, REQ-072, REQ-085, REQ-108)

- Knowledge-base lexical prefilter headroom now covers 131,072 chunks (32 MiB
  of fixed-slot signatures plus an entry cap) with in-place overwrite and
  retained-capacity clearing; exceeding either cap disables the filter and
  falls back to an exact full scan. Background warm-up reads 32-row pages
  while keeping yields, stale-build discard, and unref'd debounce behavior.
  (REQ-108, REQ-060a)

- The knowledge-base benchmark now snapshots a live SQLite store with
  `VACUUM INTO` into a disposable temp directory, validates that the copy
  probes ok with an identical chunk count, and reports schema-version-2
  measurements for open, cold search, warm-up, warm queries, list/stats/get,
  manual save/replace/delete, maintenance, auto-index (with drift), storage
  size/freelist, and peak memory. Legacy seed mode remains available for
  corpus runs. (REQ-108, REQ-060a)
- `manage_kb` search/list/claims and `inspect_providers` list now name why a
  successful empty response is empty in `meta.no_results_reason`
  (`empty_store`, `no_matches`, or `no_active_providers`), routed through the
  shared empty-result helper; every remaining empty path uses that helper. A
  cross-tool compact/verbose MCP contract suite exercises all seven tools and
  their diagnostic retention. (REQ-024a, REQ-060a, REQ-060e, REQ-060h, REQ-141)

- `get_citations` and `verify_claims` now derive bounded, sanitized provider
  attempt trails through the shared diagnostic vocabulary, preserve legacy
  citation provider/error details and corroboration fields, expose citation and
  claim-checking `no_results_reason`, and retain diagnostics under compact
  output. (REQ-026, REQ-027a, REQ-141)

- `fetch_page` now pins an explicit `renderer` across the ordinary fetch and
  DOI or archive fallback, discloses attempted renderers and cancelled losers
  in `meta.attempts` on success and `error.details.attempts` on failure, and
  renames the crawl page counter to `meta.page_attempts`; a crawl that yields
  no page reports `no_results_reason: "crawl_empty"`. (REQ-021, REQ-021d,
  REQ-021h)

- Successful empty search responses now name why they are empty in
  `meta.no_results_reason` and include the provider attempt trail when
  providers were tried; batches carry the reason per query, and research
  variants carry their attempt trails on each group. Report-receipt validation
  errors now name the offending field and its expected shape with a specific
  remediation. (REQ-002, REQ-031, REQ-110)

- An explicitly requested search provider is now pinned at the head of
  dispatch and never hedged: it gets its configured attempt first, and another
  provider is tried sequentially only on failure, emptiness, timeout,
  cooldown, exhausted quota, or an unusable provider. Fallback, cancellation,
  and unusable outcomes are disclosed in `meta.attempts`,
  `error.details.attempts`, and per-query batch metadata; cancelled attempts
  name their reason (hedge loss, quality deadline, caller) without counting as
  failures. (REQ-020a, REQ-031b, REQ-038a)

- Knowledge-base automatic saving no longer blocks the next tool call.
  Auto-indexing now drains queued results in bounded background slices, yields
  between items, and saves each result without scanning the whole store.
  Deduplication, source replacement, and deletion read a new keyed source
  index (`source_documents` and `source_chunks`) updated in the same
  transaction as every chunk write; fitted embedding models keep their basis
  and only refit on startup, model change, config change, or reload. An
  older store is backed up and its index rebuilt before serving on first
  open; rebuilds restart after interruption and encrypted stores re-seal the
  index with their key. (REQ-064, REQ-072, REQ-084, REQ-085, REQ-087,
  REQ-108)

- Knowledge-base `list`, `get`, and `stats` now read the keyed source index
  instead of scanning every chunk. Versioned source summaries carry chunk
  count, last-ingest time, and freshness tier; an older summary version is
  backed up and rebuilt on open, and encrypted stores reseal the upgraded
  summaries through rekey and encryption transitions. (REQ-060c, REQ-060e,
  REQ-060f, REQ-084, REQ-086, REQ-108)

- Provider and empty-result diagnostics now share one vocabulary and helpers,
  survive compact verbosity, and batch responses own their top-level metadata
  explicitly: per-item varying fields stay per query and lift only when every
  item agrees. (REQ-079, REQ-020i, REQ-021k, REQ-141)

- Knowledge-base lexical search warms its in-memory prefilter in a debounced
  background pass over paged chunks instead of building it synchronously on
  the first search. Warm-up yields between small batches, discards stale
  builds when the store generation or knowledge-base epoch changes, and
  leaves early searches on the existing full-scan fallback until the prefilter
  is ready. (REQ-108, REQ-060a)

## 2026.12.17 — Spec wording clarifications

- Clarified the specification for provider error classification and
  auto-indexing failure isolation, and removed a non-contract deferral note
  from configuration drift reporting; behavior is unchanged. (REQ-038,
  REQ-038a, REQ-064, REQ-143, REQ-145)

## 2026.12.9 — Distribution contract admits the published package

- The specification no longer says the server is distributed only as a source
  repository. It now states that users can obtain it from the public repository
  or from the published npm package, that a clone updates by applying
  repository updates, and that an installed package updates by package upgrade.
  This removes a claim the tree already contradicted: the build publishes the
  package and registers it with the MCP registry, and the README's quick start
  installs from npm. (REQ-042, REQ-091)

## 2026.12.8 — Correctness fixes for citations, entities, and Wikipedia fetch

- `src/index.ts` is now a 37-line composition root. Tool registration lives in
  `src/tools/` (one module per tool plus a `registerAllTools` barrel) and
  startup wiring lives in `src/startup.ts`; the spec, README, and defaults
  gates read the concatenated tool source (D-172). (REQ-089, REQ-090, REQ-092)

- `get_citations` now keys each BibTeX entry by the first author's surname for
  both the "Jane Doe" and "Doe, Jane" forms, so the same author no longer keys
  as `jane2024` in one style and `doe2024` in the other. (REQ-027)
- `search_web` entity extraction no longer joins a proper noun across a
  sentence terminator or a line break, while ampersands, hyphens, and
  multi-word names such as `AT&T`, `Hewlett-Packard`, and `The New York Times`
  stay intact. The remaining heuristic limits are recorded as D-170.
  (REQ-127)
- `fetch_page`'s Wikipedia renderer now queries the language edition named by
  a `https://<lang>.wikipedia.org/...` URL instead of always calling the
  English API; a bare title, a malformed URL, `www`, and nested subdomains
  still fall back to English. (REQ-021, REQ-128)
- The published package no longer ships the test-only `stub-provider`,
  `test-isolation`, and `test-tmp` helpers. The production build excludes them,
  `check-pack` fails if their compiled output reappears, and that increment
  alone dropped nine entries and 12,559 bytes (469 → 460 files). The release
  tarball remains under the 2 MB cap; `check-pack` prints its current entry
  count and size on every run.
- The REQ-080 tool-defaults reconciliation now resolves any named `z.object`
  schema, with or without `.passthrough()`, and stops at that schema's own
  closing brace instead of running into a later declaration, so the tool
  boundary can be typed with named schemas without changing any declared
  default. (REQ-080)

### Structural cleanup and gates

The old-layer remediation programme ran as seven increments, all in this
release:

1. Correctness fixes for citation keys, entity extraction, and the Wikipedia
   renderer (bullets above).
2. Test-only helpers excluded from the published tarball (bullet above).
3. A typed tool boundary and shared response helpers over the handler surface.
4. The `search_web` handler extraction.
5. The `fetch_page` and provider extraction.
6. The configuration validator split into section validators.
7. A Biome 2.6.10 correctness/suspicious lint gate with formatting off, and a
   v8 coverage ratchet at statements 79%, branches 71%, functions 85%, and
   lines 81%; both run as fast gates in `check` and `check:fast`. Policy and
   measured numbers are recorded as D-171.

`src/index.ts` fell from 3,560 lines at the start of the programme to 1,259
after the extraction increments, and the composition-root split took it to 37
(D-172).

## 2026.12.4 — Routing contract and calibration accuracy

- A query that only resembles a book, clinical-trial, quotation, or
  primary-source topic is now explicitly kept on the general web chain: the
  routing requirement names all ten specialised chains that a semantic-only
  match may not select, so the specification no longer under-describes what
  the classifier already enforces. (REQ-020a)
- Documentation only: the confidence arithmetic now works its example from the
  lowest shipped source weight, so the published threshold margin and damping
  ceiling match the shipped weight table instead of citing the old web-only
  case. No confidence value changes. (REQ-026a)

## 2026.12.2 — Licence compliance, provider cleanup, and resilient dispatch

### Knowledge base integrity

- `manage_kb search` now admits a chunk only when its relevance clears the
  configured `kb.search_min_relevance` floor (0.22, measured), so a query no
  longer returns chunks that share a single word. The floor is caller-scoped:
  KB-first recall and sufficiency keep their existing zero floor. (REQ-060a)
- `verify_claims` caps knowledge-base recall sources at
  `corroboration.max_kb_recall_sources` (default 3) before reconciliation, so
  cached recall cannot crowd out live evidence. (REQ-026e)
- Knowledge-base deduplication now treats the URL-derived origin identity as
  the primary signal: different URL paths on one publisher stay distinct, while
  tracking and feed variants of the same path still update in place. Documents
  without a URL identity keep meaning-based recognition. (REQ-072)
- A store write from a handle that fell behind another instance is refused with
  a typed `kb_stale_write` conflict instead of silently overwriting metadata;
  writes run under `BEGIN IMMEDIATE` with a busy timeout, and a re-opened handle
  writes normally. (REQ-085)

### Providers and attribution

- Results now carry optional attribution, licence, and licence-URL fields, and
  the shared User-Agent includes a contact URL, so data providers can see who
  is calling and receive the credit their terms require. (REQ-003, REQ-071)
- OpenAIRE and DOAJ join the academic chain after Crossref, adding a keyless
  research graph and open-access journal coverage with DOI, author, and venue
  metadata. (REQ-027a)
- Marginalia, CORE, Mojeek, Exa, and Yep are removed: compliant access to
  Mojeek, Exa, and Yep is paid-only, CORE's terms conflict with the tool's use,
  and Marginalia's value no longer justified its licence ambiguity. General web
  is DuckDuckGo then Wiby, semantic is DuckDuckGo with the in-process ranker,
  synthesis is Tavily then DuckDuckGo, and privacy routing is SearXNG then
  DuckDuckGo. (REQ-015, REQ-020a, REQ-070)
- A user-layer migration prunes the removed provider slugs from dispatch
  chains and reserve lists and deletes their config blocks, so an older
  `config.local.json` keeps working after the upgrade. (REQ-105)
- Provider and dependency licences are documented in the repository, with a
  gate that fails when a provider row is missing or stale. (REQ-129)
- OpenCitations joins as a keyless CC0 citation source for DOI snowball
  enrichment; its citations and references merge with Semantic Scholar,
  deduplicated by URL. (REQ-070, REQ-129)
- Open Library joins as a keyless book source with a metadata-only `books`
  chain: Open Library then DuckDuckGo. The register marks commercial use
  conditional and excludes bulk use. (REQ-070, REQ-129)
- ClinicalTrials.gov joins as a keyless trial-registry source with a
  `clinical_trials` chain, summary records, and the attribution/currency
  conditions. (REQ-003, REQ-070, REQ-129)
- Wikiquote joins as a keyless quotation provider with a `quotations` chain:
  Wikiquote then DuckDuckGo. The adapter reads only the MediaWiki search
  endpoint, returns a page title, search snippet, URL, and attribution, and
  its register row marks commercial reuse conditional because individual
  quotations may be copyrighted. (REQ-003, REQ-070, REQ-129)
- Wikisource joins as a keyless primary-text provider with a `primary_text`
  chain: Wikisource then DuckDuckGo. All hosted works are public domain or
  free-licensed and each page states its own licence; the adapter returns
  search metadata only and never page text. (REQ-003, REQ-070, REQ-129)

### Search behaviour

- A tool-description A/B harness (`npm run ab-descriptions`) now runs seven
  fixed tool-selection tasks through the Lab with the shipped descriptions and
  with a hoisted `USE WHEN:` / `DO NOT USE WHEN:` candidate, reporting
  selection accuracy, turns, and completion. On the first run the baseline
  selected the expected tool on 7/7 tasks and the candidate on 5/7, so the
  candidate was held and no description changed (D-158). The harness is
  advisory and outside every gate.
- `search_web` gains an opt-in second-stage reranker on the `priority: quality`
  fusion path. With `search.rerank.enabled` set, it reorders only the fused
  top-`top_n` results (default 10) with the in-process relevance model and
  leaves the tail in fused order; `mode` selects `lexical` or `embedding`. The
  stage is off by default, so the default response is unchanged. On the 9
  fusion fixtures `lexical` moved nDCG@10 from 0.552 to 0.934 (+0.383) and
  precision@5 from 0.289 to 0.311 (+0.022) at 0.388 ms p95, while the 50-case
  answer lane stayed neutral at 1.000/1.000/1.000/1.000/0.000, which clears the
  programme's ship gate. (REQ-020n)

- `search_web` research now decomposes the question into an explicit query plan:
  it classifies the shape (definition, comparison, causal, enumeration, or
  temporal), emits one variant per sub-question or compared option, expands
  entities and hyphen/space aliases from the query text, and caps the plan by
  the `effort` tier. A caller list of `sub_questions` (max 8) replaces the
  derived variants, and `meta.plan` echoes the shape, entities, and each
  variant's origin. The answer lane measured a neutral 0.000 delta and
  precision@5 held at 0.451. (REQ-020, REQ-020m)
- `search_web` gains an `effort` dial — `quick`, `standard`, or `deep` — that
  sets the provider fan-out, research variant count, deep-read page count, and
  read concurrency; `standard` keeps the previous effective budgets, and
  `priority` routing is unchanged. (REQ-020, REQ-020l)
- `search_web` research now searches its derived variants concurrently,
  bounded by the resolved effort tier's read concurrency (falling back to
  `research.concurrency`); the response reports `wall_ms` and
  `max_in_flight`, and each provider's rate limit still serializes its calls.
  (REQ-020f)
- Requesting the `quality` priority now fuses the leading providers' rankings,
  so a page several sources agree on outranks one only a single source
  returned. (REQ-020c, REQ-139)
- Query operators are translated into each provider's dialect; unsupported
  constraints fall back to ordinary text and are reported as ignored, while
  unknown parameters and server-applied filters appear in the ignored/applied
  metadata instead of being silently dropped. (REQ-020d, REQ-124, REQ-140)
- Fusion scores are stretched across the relevance range before the diversity
  blend, so consensus decides the order instead of a term that never varied;
  the benchmark records the measured result. (REQ-130, REQ-139)
- A research result returned inside a batch search keeps its grouped payload in
  that element's metadata instead of being lost. (REQ-020i)
- The retrieval benchmark measures news recency, covers every task type, and
  scores an opt-in fusion path; it stays offline and deterministic. (REQ-130)
- An offline answer-level benchmark separates retrieval failure from answer
  failure: it checks answer recall, extractive accuracy, citation support, and
  abstention against a committed baseline. (REQ-130a)

### Verification and reports

- Corroboration now gates attribution and verdicts on measured evidence: a
  source must cover at least a third of a claim's content words to be
  attributed, a supporting span needs at least three content words to count,
  `contested` is reserved for genuinely conflicting propositions, directional
  words are no longer read as negation, and every finding carries a
  `verdict_reason`. (REQ-026b, REQ-026f, REQ-026j)
- Confidence now treats an unrecognized source type as unknown rather than
  fully authoritative: the `unknown` weight (0.6) sits below generic web (0.7),
  a family holding any unrecognized member keeps it, and a per-domain override
  table takes precedence. A recency-sensitive request applies a bounded
  freshness multiplier (floor 0.75) and reports `freshness_applied` and each
  dated source's `source_age_days`; a historical request is unchanged.
  (REQ-026a, REQ-026k)
- `verify_claims` now labels every corroborating source `support` as
  `entails`, `insufficient`, or `contradicts` beside its span. A span must
  agree on numbers, named entities, and negation polarity to entail; an
  insufficient source does not count toward confirmation, and a contradicting
  source is surfaced as a perspective. The label is deterministic and adds no
  network call. (REQ-026j)
- A report-manifest claim may carry `support_span`, the verbatim entailing
  sentence copied from `verify_claims`; the report validator now fails a True
  or Mostly True claim without one, and a negative fixture proves the
  rejection. An optional `corroboration.support_judge` pass ships off by
  default, sends only the claim and span, and never changes confidence or
  verdict. (REQ-114, REQ-116, REQ-026j)

### Fetch and knowledge base

- Fetched pages can bypass the knowledge-base cache with `fresh`, and upstream
  error pages are never stored as content. (REQ-021g)
- Question-mode results expose ranked passages under both the envelope and
  each result, so clients can read either shape. (REQ-021b)
- Content detected as non-text is refused at ingest and filtered from search,
  so PDF bytes and other binaries no longer pollute retrieval. (REQ-060b,
  REQ-064, REQ-076b)

### Endpoint resilience

- Providers addressed by a configurable endpoint now accept a comma-separated
  instance list and try each in order, serving the first success for search,
  page fetch, DOI lookup, health checks, and citation snowballing; a cancelled
  request is never retried against another instance. (REQ-011)
- Circuit benchmarks now bind their configured jitter, reading provider status
  no longer consumes half-open state, and the reserve tier engages from the
  configured primary's quota state rather than waiting for the whole chain to
  open. (REQ-020a, REQ-038, REQ-038a)
- Key pools support round-robin, sticky, and drain selection with escalating
  benches, and a rejected key no longer pins the session. (REQ-104)
- Each provider attempt produces one call record, and the session summary
  reports per-provider calls, errors, latency, cooldown, and circuit state.
  (REQ-111a, REQ-111b)

### Tool surface

- `inspect_providers` gained pool, probe, and reset actions, and `provider` is
  required for both health and probe. Its read-only and idempotent annotations
  now match the facts that reset clears circuit state and probe writes an audit
  entry. (REQ-024, REQ-089, REQ-106)
- An offline provider-route replay scores each provider's top results for
  authoritative sources, duplicates, freshness, and latency, so routing changes
  are measured rather than assumed. (REQ-111b)
- Configuration now validates circuit ladders, quality-fusion settings, and
  reserve slugs on load and reload, and three deadline races no longer leave a
  timer behind. (REQ-035, REQ-037)

### Specification

- Multi-instance endpoints, quality fusion, query dialects, circuit states with
  panic dispatch, provider-pool diagnostics, the reserve tier, and probe's
  provider requirement and audit effect are now stated contracts. (REQ-011,
  REQ-020c, REQ-024, REQ-038a, REQ-111b, REQ-139, REQ-140)
- Result attribution, the ranked-passage alias, cache bypass and error-page
  exclusion, non-text knowledge-base rejection, and batch research metadata
  are restated alongside their implementations. (REQ-003, REQ-020i, REQ-021b,
  REQ-021g, REQ-060b, REQ-064, REQ-076b)
- Reserve selection, cooldown and circuit lifecycle, key-pool strategy,
  dialect-routed operators, and recency benchmark coverage are restated.
  (REQ-020a, REQ-020d, REQ-038, REQ-104, REQ-111a, REQ-124, REQ-130)

### Report and status contracts

- `verify_report` now reports an additive `state_reason` beside its unchanged
  `state`: `digest_mismatch`, `report_drift`, `source_drift`,
  `report_unverifiable`, `sources_unverifiable`, or `none`. (REQ-060i)
- `inspect_providers` reports a provider in a rate-limit cooldown as `degraded`
  with the `cooling_down` cause and the remaining cooldown instead of `active`;
  a successful probe still overrides it and quota exhaustion still outranks it.
  (REQ-013, REQ-024a, REQ-024b)
- The repo-root `reports/` directory is ignored for local report drafts while
  the tracked `test-fixtures/reports/` corpus stays visible, and the
  contributor guide states the policy. (REQ-042)
- The report template states the observation-appendix selection rule, and the
  validator emits an advisory `appendix-selection` warning for a one-row
  appendix with no `Selection:` line; it fires zero times over the committed
  fixtures. (REQ-116)
- The retrieval benchmark carries the two observed search misroutes as judged
  fixtures and moves to 42 cases; the shared KB-sufficiency labels, assertions,
  and measured goal-evidence numbers move with it. (REQ-130, REQ-076b)

## 2026.11.16 — Routing and reconciliation stated as contracts

- Fact-checking has always accepted a `speed` routing intent, but the
  specification defined only privacy, quality and free-only, so a caller
  choosing speed had no promise behind it. The contract now states the
  ordering: providers with a recent measurement come first by latency, and a
  provider that has never answered falls in behind them in its existing order,
  so an unmeasured newcomer cannot displace one with a track record. A test now
  pins that ordering. (REQ-026i)

- The corroboration vocabulary now matches what the tool returns. A finding
  with no attributed source is a gap — left out of the agreement map and
  reported as unverified — while the map's red bucket holds findings that do
  have a source but score below the floor. The verdict list no longer offers a
  "gap" outcome, so a reader is not left hunting for a value the response never
  carries. (REQ-026)

- Two reconciliation rules are now stated as observable contracts instead of
  as instructions for how to compute them. Document identity says which
  origins count as the same document — same host ignoring letter case, query
  string, fragment, and trailing section or feed marker — and which name no
  document at all, so the rule is testable without prescribing an
  implementation. The snippet-collapse floor is stated as eight words rather
  than in the reconciler's internal units. Neither restatement changes what
  ships: the same pairs collapse. (REQ-020j, REQ-020k)

## 2026.11.14 — Corroboration routing and provenance fidelity

- Results that name the same document now collapse before similarity runs.
  Reconciliation compared titles and snippets, so a feed or AMP variant of one
  story survived as a second result, and the boilerplate that made those
  variants look different is exactly what defeats similarity. Two results that
  share a derived document identity now collapse with their providers and
  original source preserved (REQ-020k), while two articles from one publisher
  and two case-different paths stay apart (D-146). Processing holds 1.000
  recall and precision over 8 cases and the retrieval baseline does not move.

- `original_source` now has a contract and a derived identity. Three paths
  populate the field and none promised a document, so reconciliation could not
  group on it. A committed inventory names every producer, declaration, and
  reference, and a test fails when a source file mentions the field without
  being listed, so the inventory cannot rot (REQ-020k). `originIdentity`
  accepts only an http(s) URL with a non-root path, case-folds the host, keeps
  the path verbatim, and strips tracking query strings, fragments, and section
  or feed suffixes; a site root is a publisher and yields no identity. The
  inventory finds a document-identifying origin at the Yep provider, so
  grouping in the reconciler proceeds (D-145).

- Retrieved text is now marked as data. The security model named a residual
  risk: fetched page text reached the client indistinguishable from the server's
  own output, so an agent had nothing to tell a page body from an instruction
  (LLM01). Every response that carries external text now leads with a
  `content_trust` block naming the trust class (REQ-138), added at the one
  envelope seam before compaction and truncation. The marker is additive by
  rule — no retrieved byte changes, because report receipts hash those bodies —
  and a plain-text raw fetch keeps its body verbatim (D-144).

- The KB-first relevance floor stays at 0.3, and the measurement says why. The
  sufficiency benchmark can now separate "a cross-topic chunk rode along" from
  "unrelated content satisfied sufficiency", and at both chunk scales the second
  count is zero: the single cross-topic admission sits beside a relevant top
  result. Zeroing it would need a floor of 0.34, measured at a recall cost of
  3.8 points at snippet scale and 19 points at page scale, so the shipped value
  is unchanged and a test pins the measured outcome rather than the number
  (D-143). The roadmap item closes as measured, not met.

- KB-first sufficiency is now measured. Retrieved chunks were ranked by a
  score that divides matched occurrences by text length, and a threshold of 0.3
  was hand-set with no evidence about what it admitted. A benchmark seeds a temp
  store from the committed retrieval corpus, runs the production predicate at
  snippet and page chunk scale, and separates judged-irrelevant admissions from
  unjudged ones (REQ-076b). Its first run admits a cross-topic chunk in 4.8% of
  snippet-scale admissions and none at page scale, and no admission rests on a
  single query token; that measurement is the input to the relevance-floor
  increment (D-142).

- A reheadlined syndication now collapses. Cross-provider reconciliation compared
  title plus snippet, so the headline vetoed byte-identical content and the
  processing benchmark recorded 0.667 recall. A snippet comparison is now a second
  basis (REQ-020j), guarded by identical identifying values and an eight-token
  floor so shared boilerplate cannot merge distinct documents; the full-text branch
  is unchanged, and origin grouping is deferred to the roadmap because
  `original_source` has no producer that promises a document-identifying URL
  (D-139). Processing measures 1.000 recall over 8 cases, and precision keeps its
  0.05 margin.

- Two measurements that could not fail now can. The retrieval corpus gained six
  wide cases so recall@5 falls when ranking degrades (reconciled 1.000, raw
  0.923, asserted in the suite), and a processing benchmark measures
  deduplication against a committed corpus (REQ-136). Its first run found a real
  gap: reheadlined syndication is not collapsed, so dedup recall is 0.667 and the
  floor records it.

- The calibration caveat is reframed rather than deferred. A Brier score over
  documented truth reports whether the confidence ladder is ordered against
  settled fact — a real metric — and no longer claims not to be one; an
  `observed` label remains the precondition for the stronger claim (D-138).

- `search_web` now defers a search when two task types clear the floor with equal
  support and reach different providers, returning both candidate requirements
  with an empty result list instead of picking a winner. REQ-020a yields to
  REQ-131, which defines the trigger and the deferred shape (D-135). A new
  `include_domains` parameter restricts or prefers listed domains on top of the
  configured blocklist, and reports the matched and excluded counts.

- Search and single-URL fetch responses carry a `processing` block: per result,
  whether content was cached or live, truncated, how many duplicates it stands
  in for, and its freshness (REQ-133). Processing finally has a §D home of its
  own, and §1's Evidence column is checked instead of decorative.

- A report ingested into the knowledge base now requires a receipt, and the
  stored receipt carries a deterministic grade — structural failures plus the
  share of claims backed by a stored document (REQ-110, REQ-134, D-136). A
  report with no stored sources is ungraded rather than ungrounded.

- The retrieval-quality corpus grew to twenty cases with non-degenerate
  ordering, and a requirement-quality benchmark scores the direction function
  against a committed corpus (REQ-135, D-137). The G3 clause detector now
  recognizes `WHEN … SHALL <offer|ask|skip|defer|decline>` branches, and
  `check-roadmap` fails on a heading hidden inside an HTML comment.

- A scenario may now declare `invoke` to have the harness load a skill, and N4
  uses it for `analysis-loop`. The line is appended after the user request and
  labelled harness-owned; `results.json` records `invoked` and the observed
  `skills_loaded`. N4 thereby becomes a single-turn contract test for the
  zero-source path rather than an unreliable routing test (D-134).

- Research-suite runs are now observable and their tail is shorter. Each
  scenario prints its PASS/FAIL line as it finishes, every run writes
  `timings.json` (server start, per-turn, evaluate, citation), and citation
  sampling runs at most four URLs in flight instead of one at a time. The
  values are diagnostics; no scenario gate changed.

- The infobroker skill's routing surfaces now agree that a named gated request
  selects Gated Analysis: Phase 0, "When to Escalate", the decision-tree's
  first question, and the journeys row all carry the marker, and
  `validate-spec` asserts it under REQ-052 (D-132). This removes the internal
  contradiction the reference tie-breaker already resolved; a repo-mode N4 run
  that loaded the skill still answered as Research & Write, so the routing
  outcome is not yet demonstrated and the roadmap item stays open.

- Repo-mode runs can no longer be corroborated by the operator's knowledge
  base. Both repo-mode entry points build their run layer through
  `scripts/lib/repo-mode.ts`, which pins a run-scoped `kb.storage_path` and
  `kb.reports_dir`; `mcp-target.txt` records both. A repo-mode N4 run had
  recalled the operator's populated store and earlier `report://nebulagrid-*`
  artifacts as evidence for an unannounced service (D-131). The `constrained`
  Lab profile keeps its `kb: null` and reads no store at all.

- A repo-mode Lab run now loads this working tree's skills. The run project
  declares `<repo>/skills` and the profile is refused when its captured
  `opencode debug config` does not list that directory, using the same
  `assert-skills.ts` gate as the research suite; `mcp-target.txt` records
  `skills:<repo>/skills` beside the MCP command. Previously the MCP was
  repo-scoped while the skill layer stayed ambient, so an installed copy could
  answer for this tree (D-130).

- A research-suite turn that times out is that scenario's failure, not the
  suite's. The turn's exit status is captured; `timeout` (124) or another
  non-zero exit becomes a complete failure record and the next scenario runs.
  Previously the 124 exit hit `set -e` and ended the run, so every later
  scenario was silently never evaluated.

- The routed shape now owns the completion token. Phase 0 lists every shape's
  token once, and the Research & Write and Fact-Check pipelines no longer print
  their own literal. A repo-mode S6 run had produced vetting content —
  self-described, red-flag register, per-source grades — and still signed off
  `research complete.`, because the default pipeline's literal sat inline at
  the point of sign-off while the cross-shape imperative sat 65 lines below.
  Phase 0 also names the report block each shape writes, qualified for Gated
  Analysis, whose contract lives in `analysis-loop`. `validate-spec` fails when
  a Phase 0 line is missing or a token literal appears twice, so the list
  cannot drift from `references/workflows.md`.

- Phase 0 now ranks the three signals that were silently competing for the
  route: the shape a request names, what its content resembles once read, and
  the escalation rubric. A named shape decides; the content read and the rubric
  decide rigor only. The two repo-mode failures in the next bullet were exactly
  this conflict pulling in opposite directions — a vetting request escalated to
  gated analysis, and a gated request downshifted to a fact-check — so the
  surfaces now agree instead of leaving the model to improvise. The rule lives
  in `SKILL.md` Phase 0, `references/decision-tree.md` §1.0 (with three new
  tie-breakers), the shape triggers in `references/workflows.md`, and the
  intent table in `references/journeys.md`; `validate-spec` asserts it on all
  four and fails when the rule is deleted. REQ-051's escalation clause is
  narrowed to "requests that name no workflow shape" so the spec matches the
  behavior — 790 of its 800 allowed characters, decided as D-128. No waiver:
  the behavior ships.

- The research suite cannot currently validate a skill change: `--mcp=repo`
  overrides the MCP server but the run inherits the operator's global `skills`
  list, which points at the deployed copy, so the working tree's skill text is
  never loaded. The run that exposed this also filed two neighbouring suite
  defects — a gated token set that assumes a single-turn answer, and a per-turn
  timeout that aborts the remaining scenarios. All three are scheduled on
  `ROADMAP.md`; none changed the conclusion that the routing fix is correct,
  which a run with this tree's skills loaded confirmed.

- Repo-mode runs now prove which skills they loaded. The run project declares
  `skills: [<repo>/skills]`, and a new `assert-skills` check reads the captured
  `opencode debug config`, finds the project layer by path, and refuses the run
  (exit 1, named diagnostic) when that layer does not carry the working tree.
  The suite prints the target and records it in `mcp-target.txt`. Verified live:
  an S2 run passed with `project layer declares /home/fluke/Infobroker/skills`,
  and a repo-only probe skill loaded in the retained run project and answered
  `PROBE-7F3A` — the deployed copy does not have it. The assertion proves
  configuration, not cross-layer precedence when two roots define the same skill
  name (D-129). Contributor-facing only: `--mcp=repo` is not a user feature and
  `scripts/` is excluded from the published package.

- The research-suite matrix has been run in repo mode: 13 scenarios across
  every workflow shape, 11 pass, 2 shape-selection divergences recorded rather
  than chased green. `docs/research-evidence-2026-11-15.md` carries the method
  and one row per scenario (persona, shape, verdict, what the answer actually
  did), and `docs/goal-evidence-matrix.md` now names a recorded repo-mode run
  in every §1 function row. Running it surfaced and fixed two harness defects
  first — the suite aborted silently after one scenario, and the engagement
  audit missed Code Mode calls — which is why the matrix had never been
  completed. Both failures are the same class: a vetting request that
  escalated to gated analysis, and a gated request over a false premise that
  answered as a fact-check. That class is filed as the `ROADMAP.md` item
  "Shape selection under conflicting signals".

- `npm run test-research` no longer ends its run after the first scenario, and
  its routing audit no longer misfires. Two harness defects surfaced when the
  repo-mode matrix was first run in batches. The session id was read with
  `grep … | head -1`; under `set -o pipefail`, a `grep` that keeps writing after
  `head` exits takes SIGPIPE, the pipeline returns 141, and `set -e` ends the
  run silently — with the transcript written but no evaluation row. It now
  reads the id with `node`, so no pipeline can take SIGPIPE. Separately, the
  `uses_infobroker` audit accepted only the client-qualified
  `infobroker_infobroker_*` tool name while current headless opencode emits
  `infobroker.infobroker_*`, so a run that called `search_web` and `fetch_page`
  throughout was still scored as never engaging the MCP. Both namings now
  resolve to the same slug in `scripts/lib/event-stream.mjs`, and the Lab
  evaluator reads the normalized slug too. A third pass found the deeper
  cause: Code Mode routes MCP calls through the `execute` tool, so the names
  appear in the embedded `tools.infobroker.<tool>` code rather than in direct
  tool events. The research evaluator now reads that signal
  (`extractMcpToolCalls`) as well as direct calls; re-evaluating the captured
  S1 transcript with the fix turns a routing failure into a pass.

- The confidence and sourcing vocabulary now cites the directives it was
  written against. `even chance` becomes `roughly even chance`, the term ICD 203
  §D.5.e.(2)(a) uses for the 45–55% band — a bare "even chance" is in neither of
  its rows — in the manifest schema, the tool description, the report template
  and `confidence.md`. The bands were already the directive's. REQ-115 now
  carries the §D.5.e.(2)(b) separation rule (no sentence combines a confidence
  level with a likelihood of the judged event), and REQ-118 cites ICD 206
  §D.3.a.(6) for the Source Register elements it already carried, naming the
  originator explicitly. `docs/icd-alignment-notes.md` records each provision
  with the copy read and a short quotation; the Admiralty `A–F`/`1–6` pair is
  recorded as a deliberate divergence, since ICD 206 defines no such scale.
  ICD 203 was read from the DNI-hosted PDF extracted locally, which is what the
  earlier attempt could not do; ICD 206's DNI PDF is malformed, so the FAS-hosted
  copy of the same directive was used (D-127).

- The Arena's config-behavior matrix covers the two settings the Lab profiles
  already relied on but never observed. `output.fallback_depth` is proved
  against a two-provider chain: depth 1 stops at the first provider's empty
  answer, depth 2 advances and serves from the second. `preservation.archive`
  is proved through `verify_claims`: corroborated sources carry `archived_url`
  when archiving is on and carry none when it is off. Both cases are
  mutation-proved — they fail when the setting stops being honored — and the
  matrix (case, config path, asserted observable) is documented in
  `debate-club/README.md`.

- A losing hedged `search_web` provider is now cancelled instead of being left
  to finish. The fetch renderers already aborted their losers; the search
  dispatch passed neither a per-provider `AbortController` nor its `signals` to
  the race, so a slow provider kept consuming quota and recording attempt
  statistics after the answer had been served. `SearchOptions` carries the
  signal, every provider forwards it into its outbound request, the search
  `attempt` treats a cancelled call as no attempt at all (no error record, no
  cooldown, no statistic), and a provider waiting in the throttle queue or in
  retry backoff is stopped before it dispatches. REQ-031b states the contract
  (REQ-031 was at its §Appendix B limits): a win cancels the in-flight losers,
  and an exhausting dispatch cancels nothing before it settles, so the
  exhaustion error is still the one REQ-031 defines.

- Every suite that drives the real server over stdio now shares one client,
  `src/lib/mcp-stdio.ts`. Eleven suites carried their own copy of the same
  spawn / JSON-RPC / timeout block, and they had drifted: 20 s vs 30 s per-call
  timeouts, one initialized in `beforeAll`, one needed a heap flag and a
  `SIGKILL`, one drove the handshake by hand. The module exposes
  `withServer({ env }, fn)` for the scoped case and `startMcpServer()` for suites
  that keep several servers, restart one, or signal one and wait for it. A new
  check (`src/lib/mcp-stdio-callers.test.ts`) fails when a suite reintroduces a
  local client, so the extraction cannot silently regress.

- §1 names the model's origin: the intelligence cycle formalized in 1948 by
  Davidson and Glass at the US Army Command and General Staff College, closed by
  feedback and revised requirements, and stated as an idealization — which is why
  the five functions are re-entrant contracts rather than phases. Aligning
  REQ-115/REQ-118 with ICD 203 and ICD 206 is on `ROADMAP.md` rather than in this
  change: the DNI-hosted PDF could not be read (binary payload), so no provision
  is cited and nothing was paraphrased.

- The evaluation harness now speaks the same vocabulary as the spec.
  `debate-club/personas.json` replaces its free-text `audience` field — which
  held *intents* ("literature review", "fact-check") under an audience name —
  with an `audience` drawn from the report quality standard's seven values, an
  optional `intent` drawn from the nine declared workflow shapes, and a
  `stage_span` over the five §1 functions. `check-user-surface` gains three
  checks (unknown audience, unknown intent, unknown stage) and a coverage rule:
  a workflow shape declared in `workflows.md` with no scenario in either harness
  now fails the gate. Fixture shape names normalize through one documented alias
  table, so `monitoring` and `monitoring-delta` cannot drift apart unnoticed.

- `verify_claims` now completes the analysis stage. Every judgment carries
  `alternatives` (the competing assertions of a contested claim) and `gaps` (the
  named conditions limiting confidence: no attributed source, fewer than two
  independent families, confidence under the threshold), present and empty rather
  than omitted so a caller can tell "none found" from "not reported" (REQ-132).
  Likelihood stays where REQ-115 put it — a report-manifest field distinct from
  this judgment's confidence — because a per-claim likelihood would either
  duplicate confidence or assert a forecast the tool does not make.

- §D repartitions to ten groups: "Direction & Retrieval", "Corroboration &
  Analysis", "State, Resilience & Operations", "Dissemination & Report Contract"
  (server-side report contract), and the new "Client Skills" group. Analysis
  REQs (REQ-020f, REQ-127, REQ-088) move to the analysis home and the whole of
  §4.4 resilience moves together, so "harden core retrieval" no longer means
  "half a rate limiter". The report manifest's methodology, assumptions,
  alternatives and gaps fields become mandatory for every report, and the change
  record notes why this does not reopen D-109. (REQ-114; REQ-078.)

- `search_web` now discloses the requirement it executed. A `direction` block in
  every successful response — including knowledge-base recall and empty results —
  reports the task type and whether it was supplied or inferred, the reading
  depth, the result bound, the providers considered, and the audience and
  language when supplied. A new `audience` parameter accepts only the report
  quality standard's seven values and rejects anything else at the edge, so the
  server stops maintaining a second audience vocabulary (REQ-131, REQ-131a).
  Previously the response named only the task type and serving provider, so a
  caller could not tell which part of the requirement the server had chosen.

- §1 now describes the server by **intelligence-process function** — direction,
  collection, processing and exploitation, analysis and production,
  dissemination — instead of six mixed-kind design goals, with an Evidence
  column binding each function to its requirement family and the North Star
  retold in the same terms. The former goal 5 ("the server provides raw research
  materials") had been stale since the report contract landed: the server emits
  manifest-bearing, quality-gated artifacts, and the cycle it narrated was
  missing its analysis stage. `check-user-surface` parses the table and drops
  the hardcoded six-goal count, replacing it with a structural check (a table
  with an Evidence column and at least five rows). D-126.

- The release pipeline regenerates all three config-derived references
  (provider auth, provider map, provider privacy) before its spec audit and
  stages them, so a stale generated file no longer costs an AI repair turn.
  A dry run now fails closed with a clear message instead of trying to launch
  a repair with no backend, and tag publication also probes the GitHub mirror,
  refusing a mirror-only published tag before anything reaches origin. The
  recovery hints name `npm run prep`, and both help synopses list every flag.

- The `verify_claims` `priority` parameter now routes within the caller's
  provider list instead of replacing it: `privacy` restricts the pool to
  providers that do not forward queries, `quality` orders it by configured
  provider priority, and a list that satisfies no intent is used unchanged
  (REQ-026i). Previously `privacy` swapped in the `privacy_critical` chain —
  re-admitting providers the caller had excluded and providers the
  operational filter had just dropped — and `quality` did nothing.
- A source that arrives with a `content_sha256` but no freshness tier is now
  snapshot-graded instead of skipped for having a hash, so a reported hash
  always carries the basis and truncation fields REQ-122 requires.
- The corroboration provenance record reports source-type contribution per
  finding (`provenance.findings[]`) and tags every recorded source with the
  finding it supports (`provenance.sources[].finding_index`), so a batch's
  sources are attributable rather than one global tally (REQ-026d).
- `F-R5-A-3`, `F-R5-C-4`, and `F-R5-C-6` move to `Resolved`; the register
  census is re-derived at 179 resolved / 4 scheduled.
- The calibration gold set is re-derived to `version: 2`: 18 rows, each
  stating a claim whose truth a cited source settles, so a label no longer
  depends on the score it measures (REQ-123). Two rows whose rung disagreed
  with their family count are corrected, six rows are added, and every
  reliability band now holds at least two entries with both outcomes in the
  `0.9-1.0` band. `parseGoldSet` validates the format, and the calibration
  test locks the re-derived Brier score and reconciles the hardcoded weights
  against `config.json`.
- §8.2 records the measured cost of the truncated-republication trade: a
  43-word article and a 14-word excerpt of it, same headline, score `0.3721`
  and split into two families, raising a two-result `web_search` finding from
  `0.2775` to `0.6475`. Both roadmap limbs of the calibration gold-set refresh
  are met and the roadmap section is retired.
- Process cost: increment records now live in a git-ignored `.opencode/plans/`
  instead of the repository, and the push pipeline commits once per increment
  by default (`--split-commits` keeps the convention series). The loop-state
  reader now takes the terminal `LOOP PAUSED` / `LOOP OPEN` line rather than
  the first mention, so an AAR that quotes the token in its findings table is
  no longer reported open. `AGENTS.md` carries the record contract and a
  trimmed push-pipeline reference.
- Test and gate temp roots have a lifecycle: a full `npm run test` leaves no
  new root in `$TMPDIR`, including the error-path suites whose inline cleanup
  a throwing assertion skipped and the gate scripts that call the isolation
  helpers outside vitest. `npm run clean:tmp` reaps roots a killed run left
  behind (60-minute bound by default, `--all` to ignore it, `--dry-run` to
  list), and the gate runner warns when the temp filesystem passes 80% inodes
  without failing the run. The roadmap's temp-directory item is retired: the
  run that closes it reaps 2,328 roots (1.4 GB) and returns `/tmp` from 18% to
  2% inodes.

- Audience and default-path evidence is now a first-class surface.
  `npm run check-user-surface` fails when a persona names a §D group that does
  not exist, an audience-facing group has no persona, a persona has no
  scenario, the defaults register and `config.json` disagree, or a §1 goal has
  no row in the goal-evidence matrix. The register (`docs/defaults-register.md`)
  documents every user-facing config path with its shipped value and the
  condition that justifies changing it; the matrix
  (`docs/goal-evidence-matrix.md`) carries the six §1 goals and the new-REQ
  user-impact checklist.
- The Arena now drives the shipped default path: a no-key server answers a
  search and exposes all seven tools, an invalid `config.local.json` starts on
  shipped defaults with one bounded `config_invalid_startup` notice and is left
  byte-identical, `fetch.crawl_max_pages` caps a crawl, `output.verbose: false`
  compacts results, and a 429 marks the provider as cooling down (REQ-038).
- The Lab attributes every scenario to a config profile. `fresh`,
  `solo-override`, `constrained`, and `power` layers are generated per profile
  group, `run-meta.json` records the profile and layer hash, and scenarios
  L5–L9 cover the developer, reload/state, fresh-scholar, constrained
  fact-check, and skills-user audiences. `report.mjs` rolls results up by
  persona and profile and emits `profile_delta`; `recommend.mjs` raises a P1
  when a shape passes under one profile and fails under another. The critic
  reads an audience lens supplied by the scenario.
- `npm run test-research -- --mcp=repo` points the research suite at this
  working tree with a run-local empty config layer; the default remains the
  configured deployment.

- Keyless general search works again. Wiby's result anchors and Marginalia's
  host and markup both drifted, so each returned zero results from an HTTP 200
  and the `general_web` chain had nothing left. The parsers follow the current
  pages, a bot interstitial is reported as a challenge rather than a zero, and
  `inspect_providers` carries the last result count, a result-yield marker, and
  the zero-result streak, so the next drift is visible. A network-only
  `smoke:providers` gate reports yield per provider. (REQ-020, REQ-024b)

- Consumer queries no longer fall into the academic chain on a semantic score
  alone: academic is literal-signal-only, like location and structured_fact.
  When the serving chain ends in errors or empties, a usable search-capable
  provider that was never attempted is tried, so a configured key can serve
  when every keyless provider is blocked. (REQ-020a, REQ-031)

- A configuration patch is now a default-deny allow-list of operational keys.
  It cannot add or repoint a provider, relax the private-network guard, or move
  a resource bound; removal of a provider-only key remains allowed. Validation
  and provider activation run before the write, and a failed activation
  restores the backup or deletes the layer it created. (REQ-040, REQ-021a)

- A handler throw returns the documented `[ERROR]` envelope with a sanitized
  message instead of raw SDK text, and nested `details` are sanitized too.
  (REQ-001, REQ-002, REQ-102)

- Every provider and renderer body is read under a configurable byte cap
  (REQ-137); text truncates and marks, a truncated structured body fails that
  provider. The server exits when its client closes stdin, and search, fetch,
  and verification carry a configurable wall-clock budget.

- `fetch_page` reports Jina's target-error page as a missing page, and an
  unresolvable host as a connectivity error with typo-vs-transient remediation,
  rather than a private-target refusal; the fetch path honours provider quota.
  (REQ-021a, REQ-021h, REQ-033)

- A provider that fails three times in a row with a 5xx or timeout is cooled
  down. Reports are created owner-only, and truncation spill files use `wx`
  with a random suffix and are swept on every maintenance tick. (REQ-038,
  REQ-100)

## 2026.11.11 — Register reconciliation and clause-tag run registration

- The full-review register's disposition census is re-derived from the file
  rather than adjusted by delta: 276 rows / 276 distinct IDs, 176 `Resolved`,
  93 `Closed-P3`, 7 `Scheduled-roadmap`. Every surviving row names a live
  `ROADMAP.md` section, and the two stale M1 census cells plus `F-M1-2`'s
  "deferred" note now agree with the tree.
- Fetch and extraction fidelity (REQ-021c, REQ-021g, REQ-021j, REQ-021i,
  REQ-021e): `detect_date` now reaches the crawl and extract paths, which read
  the date from raw HTML already fetched and add no outbound request — header
  evidence is unavailable there and is recorded as D-121; a redirected page
  still yields document-metadata evidence because the metadata read follows the
  chain through the guarded redirect walk; a `question` is served from a fresh
  knowledge-base copy with passages ranked from the cached text; a stringified
  URL array is refused in raw mode instead of running as a batch; a nested
  microdata item's properties are no longer attributed to its parent; and a
  wikipedia fact reports `source_representation` (`infobox` or `table`). Rows
  `F-R4-C-4`, `C-5`, `C-6`, `C-11`, `D-4`, and `E-2` are resolved; the roadmap
  section is retired.
- Three rows closed with proof: `F-R4-A-2` (every renderer path resolves the
  target through `withGuardedTarget`), `F-R5-B-6` (the calibration tool reads
  `calibration.enabled` and `secondary_only_cap` instead of hardcoding them),
  and `F-R5-C-5` (`snapshot_tier` now appears in `provenance.sources[]`, per
  REQ-122).
- `clauseTagsFromPayload` registers the whole slug run after a REQ ID instead
  of one token, recovering 17 tag instances; the tag-to-test binding is
  measured and reported (70.7% unbound) rather than gated (D-120).

## 2026.11.11 — AAR close gate: `LOOP OPEN` blocks the seal

- The session seal now refuses an increment whose after-action report ends
  `LOOP OPEN`. A finding with no terminal disposition must be fixed, scheduled
  on `ROADMAP.md`, registered, or explicitly closed before the session seals.
- The two tokens now have one definition, in `docs/plans/README.md`: `LOOP
  PAUSED` means every finding has a terminal disposition and the gate suite is
  green; `LOOP OPEN` means at least one does not. `AGENTS.md` points at it
  rather than restating it.
- The history is unaffected: increments that ended `LOOP OPEN` before this
  change keep passing the standalone artifact check, so a past session cannot
  retroactively block the next one.
- Commits made after the seal, under the split-commit series, are not
  re-checked against the token. The seal is the checkpoint.

## 2026.11.11 — Heap-bounded retrieval evidence for the knowledge base

- REQ-108 clause (a) now has a gate-asserted test. `src/kb-capacity-heap.test.ts`
  stores 146.6 MiB of chunk data (288 chunks of 512 KiB plus eight small
  documents) and drives the real server over stdio at
  `--max-old-space-size=64`, asserting complete `search`, `list`, `get`, and
  `stats` results plus one process issuing all four in sequence. Closes
  `F-R6-E-3`.
- The suite seeds the store directly through `SqliteStore.insertChunks`. That
  removes the previous blocker instead of accommodating it: ingesting the same
  volume took 17–25 s because each document re-scanned the whole store to
  resolve dedup identity, while direct insertion builds the payload in 2.76 s.
- The one `get` crash recorded in the 2026-11-14 probe did not reproduce at the
  new heap (48 MB floor + 16 MB margin, over a store twice that size): 20/20
  `get` runs, 15/15 inspection actions, and 8/8 sequential children passed. The
  probe-6 hang was a harness race — `once(child, "exit")` attached after
  `SIGKILL` — not a server stall.
- The `search` case covers both read paths: the cold first call builds the
  candidate prefilter and collects from a full scan, and a second call in the
  same process reads only the candidates by id. Disabling the by-id read fails
  the second pass, and materializing the store inside `list` fails with a V8
  heap abort, so neither assertion passes vacuously.

## 2026.11.11 — Hermetic fetch seams for the renderer chain and the crawl guard

- The Jina reader endpoint can be pointed at a self-hosted Jina-compatible
  reader through `INFOBROKER_JINA_URL` (the `INFOBROKER_<NAME>_URL` convention,
  normalized to a trailing slash). The shipped default stays
  `https://r.jina.ai/`, and a wrong endpoint cannot break fetching: a reader
  that fails or answers a challenge is skipped by the chain (REQ-021).
- REQ-021f's renderer fall-through is now driven on the real handler: against a
  loopback reader that returns a verification page, `fetch_page` falls through
  to `native_fetch` and returns the page, with hedging off so the challenge must
  actually be classified. Closes `F-R4-B-3` (REQ-021f).
- REQ-021d's per-hop guard is driven without adding a seam: with
  `allow_private_urls: true`, a crawl hop whose redirect leaves HTTP is refused
  by the guard's protocol branch, audited, and skipped while the crawl
  continues. Closes the last `F-R4-C-3` clause (REQ-021d, REQ-021h).

## 2026.11.11 — Handler-level evidence for verify_claims and the locked KB

- `verify_claims`' four call-shape gates — both a query and a claim list,
  neither, an empty list, and a batch above the configured cap — are now
  asserted through the spawned server, with one named clause tag per case
  (REQ-026g).
- A locked knowledge base is refused at the `manage_kb` handler while the
  encryption action stays reachable with its state, on-disk format, and
  recovery directive; a configured key file opens the store with no
  environment key, and an unreadable key file never falls back to one. The
  store is left byte-identical (REQ-084, REQ-085, REQ-086, REQ-060h).
- The REQ-108 clause (a) reduced-heap probe is recorded as blocked, not
  approximated: a 48 MB boot floor, 17–25 s to build a 99–129 MB payload, and
  one non-deterministic `get` crash at 48 MB. The row stays scheduled with its
  measurements (REQ-108).
- The fetch-renderer fall-through and the crawl's per-hop guard moved to a
  named seam section: neither can be driven hermetically without a production
  seam, so they are no longer counted as test-only debt (REQ-021d, REQ-021f).

## 2026.11.11 — KB migration artifact preservation

- An encryption-enabled migration of the legacy JSON store no longer destroys
  the prior store. It is preserved as a sealed artifact
  (`vector-store.json.migrated-<timestamp>.enc`) under the migration key,
  written atomically, and the status event names its absolute path; the
  plaintext source is still removed, so nothing is persisted in the clear
  (REQ-084, REQ-108).
- A sealed artifact is never mistaken for a benchmark corpus seed: the seed
  selector skips `*.enc` migration archives, so the plaintext benchmark lane
  cannot migrate ciphertext and measure an empty store (REQ-108).
- Knowledge-base search results are ranked by freshness-adjusted score again;
  the bounded ranker introduced in 2026.11.14 inverted the comparator and
  returned the weakest match first (REQ-075). The full-review evidence pass
  also added driving tests for the crawl caps, the fetch redirect-hop cap, the
  `fetch_page` parameter contract, the agreement map, KB recall bounds,
  calibration disableability, retrieval baseline binding, and confidence decay
  (REQ-021a/d/e/f/g/i, REQ-026, REQ-027a, REQ-075, REQ-121, REQ-122, REQ-123,
  REQ-130).

## 2026.11.11 — Fetch and KB resource bounds

- `fetch_page`'s crawl page cap now counts outbound attempts rather than
  returned pages. A refused hop, a 404, and a policy-refused page each consume
  budget, so a page linking to many dead URLs can no longer multiply requests;
  the response reports `meta.attempts` beside `meta.pages`, and `pages` is
  always ≤ `attempts` ≤ `max_pages` (REQ-021d).
- A hedged renderer that loses the race is cancelled. Each renderer attempt
  carries an `AbortSignal` through `infobrokerFetch` and the provider
  `fetchPage` seam, the race aborts every loser when it settles, and a
  cancelled attempt records no quota, latency sample, cooldown, or serving
  attempt (REQ-021).
- `sqliteSearch` retains only the best `max_results` matches in a bounded
  ranker instead of accumulating one result per matching chunk and sorting
  them all. The returned ranking is unchanged, including on tied scores, so a
  broad query over an oversize store is now heap-bounded (REQ-075).
- `kb.freshness.default_tier` must name a defined tier, and it is required
  whenever tiers are configured. A chunk stored under a tier the configuration
  no longer defines resolves to the default tier, so it decays and expires
  instead of scoring 1 forever (REQ-066, REQ-074).

## 2026.11.11 — Corroboration confidence contract

- `verify_claims` now reports a confidence that agrees with §8.2. Source
  authority adjusts the independence rung instead of multiplying it
  (`base × (1 − 0.25 × (1 − mean family weight))`), so a two-family web-only
  finding reports `0.6475` rather than `0.49` and three web families reach
  `0.8325` before the secondary-only cap, which still pins them at `0.7`. The
  three-family mixed case moves from `0.81` to `0.8775`; its verdict is
  unchanged. REQ-026a's weighted path now covers the one-source case
  (`0.3 → 0.2775`), and a finding with no attributed source reports the
  ladder's `0.0` instead of the single-source `0.3`.
- A source family holding mismatched types resolves by its highest weight
  instead of whichever provider settled first, so the reported number no longer
  depends on batch order. Weights above `1.0` are clamped, and a non-finite
  weight folds to neutral.
- `textSimilarity` divides by the larger shingle set, so a snippet contained in
  a long article no longer counts as a republication of it (REQ-121). The
  trade — a heavily truncated republication may now split — is recorded in
  §8.2 and on the roadmap.
- §8.1/§8.2 now state the ladder, the adjustment formula and its constant, the
  secondary-only cap, the agreement-map bands (`green ≥ threshold`,
  `yellow ∈ [0.5, threshold)`, `red < 0.5`, unsourced omitted), and the
  contested-confidence rule, so every shipped-default number is derivable.
- `scripts/calibrate-confidence.ts` measures the adjusted value through
  `buildCalibrationReport`, reporting each entry's raw rung beside it. The
  shipped gold run moves from Brier `0.1892` to `0.1865`.

## 2026.11.11 — Renderer-path target resolution

- `fetch_page` now resolves the target and refuses a loopback, private,
  link-local, or metadata address before any renderer receives it. Previously
  only the native path re-guarded each hop, so a hostname that passed the
  string-level check was handed to Jina (or any configured renderer) unchanged;
  REQ-021a applies to every path, and `fetch.allow_private_urls` remains the
  escape hatch for intentionally private targets.
- A hostname that cannot be resolved is refused rather than attempted.
- A refused fallback target degrades to the metadata branch instead of failing
  the request, so a DOI whose open-access copy resolves privately still returns
  the bibliographic record (REQ-021h).

## 2026.11.11 — Hermetic option forwarding

- The hermetic harness merges `preservation` and `source_quality` overrides like
  the existing `fetch` and `kb` hooks, and `writeHermeticConfig` throws on an
  option it does not understand instead of dropping it, so a fixture can no
  longer keep running against a shipped default while the test author believes
  an override is set.
- `src/dispatch-orchestration.test.ts` `setup()` now forwards every declared
  harness option; the suite's four `config.local.json` workarounds are ordinary
  options again.

## 2026.11.11 — Review cap contract

- `check-loop-artifacts` now requires every increment dated 2026-11-14 or later
  to declare a review cap on a line-initial `**Review cap:**` line in
  `plan.md` and to record the passes used on the same marker in `aar.md`. A
  missing or malformed cap line is an error; increments before the cutoff,
  including those using the older `## Review-loop cap` heading form, are
  grandfathered, so no closed plan is edited.
- The increment contract states the cap as the plan's own declaration rather
  than an agent judgement, requires a recorded user authorization to exceed it,
  and adds the narrowing rule: the first blocker whose cause is confined to one
  finding's evidence narrows the increment instead of triggering another
  revision of the combined scope (D-117).

## 2026.11.11 — R9 Appendix C carrier map

- Appendix C no longer claims every rule is enforceable by G3. The preamble
  names each rule's carrier: G3 for C.1/C.2/C.3/C.5/C.6, the read-through and
  code review C.4 requires for C.4, the push pipeline and
  `test-push-pipeline` for C.9, and the changelog step guard for C.10. C.7 and
  C.8 are review lenses.
- §9.4 now says a violated Appendix C rule that names G3 as its carrier is an
  error, instead of treating all of Appendix C as G3-checked (D-116).

## 2026.11.11 — R9 token footprint derivation

- `inspect_providers` `token_footprint.tool_schema_bytes` now measures the
  tool schemas a client actually receives: input **and** output schemas,
  encoded by the SDK encoder the list handler uses, filtered by `enabled`.
  The previous total serialized Zod internals and counted input only, so it
  measured neither half of REQ-081's "advertised tool schemas" (D-116).
- The Arena contract test asserts byte equality against the schemas returned by
  `tools/list` — the byte total, not just its presence — and a fresh-server
  test asserts `median_response_bytes` equals the median of the response
  bodies it observed, with both token fields equal to `ceil(bytes / 4)`. A
  hardcoded number can no longer pass.

## 2026.11.11 — R9 default consistency gate

- REQ-080's G3 check now reconciles every default §4 declares — the six numeric
  parameters and the literal declarations (`safe_search`, `content_type`, and
  the six-flag "each default false" clause) — against the registered schema,
  instead of two defaults over four hardcoded files. The declaration table
  lives in `scripts/lib/tool-defaults.ts`; a declaration no entry claims fails
  the gate, so a new default cannot ship unreconciled.
- Four config-vs-tool limit pairs are reconciled against the shipped
  `config.json`: `output.max_chars` ↔ `fetch_page.max_length`,
  `kb.max_results` ↔ `manage_kb.max_results` maximum, and the two
  `corroboration` values ↔ their `verify_claims` defaults. Pairs are
  enumerated, never inferred by name (D-116).
- The numeric-fallback scan (block A) now walks every `src/**/*.ts` file rather
  than a four-file list; the current tree has no matches, so no behavior
  change beyond the wider net.
- REQ-021 states the `fetch_page` truncation default as `(default 50000)` so
  the declaration is machine-readable, and the README names the same default.

## 2026.11.11 — R9 tool-quality reporting and evidence

- `scripts/check-tdqs.ts` now reports `paramCount` and `requiredParamCount` for
  every tool beside description coverage, invocation cost, and definition size,
  so the report states all four metrics REQ-106 names; the report payload is
  built once by `buildQualityReport` in `src/tdqs.ts`, and `violations` folds in
  the contradiction entries (the separate `annotationContradictionCandidates`
  key is gone).
- The annotation-contradiction branch now **fails the gate**. The old detector
  could never fire on a conformant surface: it tested the whole description for
  a negation, and every description must contain "Do NOT use" (REQ-089), whose
  `not` suppressed detection. The check is now sentence-scoped and skips the
  usage-guidance sentence; the mutation-verb list is unchanged.
- REQ-106 names the conformance gate as the report carrier instead of "the
  server", which had no per-tool report to point at (D-115).
- A live assertion now covers REQ-089's behavioral-consequence clause: every
  tool definition must disclose the five classes it actually exercises
  (stored state, external calls, rate limits, authentication, destructive
  operations) against a declared matrix, and `verify_claims` and `manage_kb`
  gained the sentences that close their gaps.

## 2026.11.11 — R9 traceability and taxonomy gates strengthened

- `src/clause-coverage.ts` now requires **one clause tag per detected branch**
  instead of "any two tags": a three-branch REQ with two tags fails, and the
  gate message names the branch count. The live tree needed no tag changes
  (four multi-branch REQs, all already above quota), so the fail-before
  evidence is the 3-branch/2-tag and 4-branch/3-tag cases in
  `src/clause-coverage.test.ts`, which return `null` on the old threshold.
- The §D taxonomy check replaces presence-grep with row parsing
  (`src/lib/feature-taxonomy.ts`): exactly one home per tool and per §4 REQ, no
  duplicated group, and each row's Gate cell must equal the canonical union of
  its REQs' §9.5 manifest gates. `scripts/validate-spec.ts` drives it from live
  tool registration and the §4 body; `deriveFeatureAreas` becomes a projection
  of the same parser so the README reconciliation is unchanged.
- REQ-078 is amended because the gate-column rule was new normative content,
  not drift: each area's gate must equal the union of its primary REQs' manifest
  gates, the primary REQ **set** replaces "range", and a group that restates the
  full tool set must use a non-name placeholder rather than claiming a home.
  Groups 2, 5, 6, and 7 now declare their real unions; the §D intro no longer
  promises an "also governs" column that does not exist; the README states the
  rule. The dry run against the saved pre-edit spec reported exactly the four
  drifted rows, and the gate is green after the edit.
- No runtime, config, schema, dependency, provider, or tool-surface change
  (REQ-055, REQ-078; F-R9-A-1, F-R9-C-1; D-114).

## 2026.11.11 — R8 state hardening: ownership refusal and keys-directory creation

- `src/key-pool.ts` now refuses to **read** persisted state from a directory the
  process does not own, mirroring the save-path guard that already existed; it
  audits `key_pool_state_read_refused` and continues with reset in-memory state.
  This is the increment's one behaviour change.
- The ownership refusal is asserted by substituting `process.getuid` rather than
  requiring root: `src/key-pool.test.ts` proves a foreign-owned directory
  refuses both the write (no state file, no temp file) and the read (a persisted
  rejection is ignored, then honoured once the uid is restored), and
  `src/quota.test.ts` proves the same for the quota store's read path. Each
  guard mutation fails the test that covers it. The quota write path is a named
  residual.
- `src/kb-encryption-tools.test.ts` asserts REQ-099's creation branch: an absent
  `keys_dir` is created with owner-only permissions, a second call is
  idempotent, and confinement still refuses an outside path. The previously
  green malformed-state test now reads the file (fresh module instance) instead
  of passing without exercising the sanitizer.
- `ROADMAP.md` § R8 state-hardening evidence is retired; the sweep register rows
  now read `Resolved 2026-11-13`. No REQ body, config, schema, dependency, or
  tool-surface change (REQ-099, REQ-100; F-R8-F-1, F-R8-F-2; D-113).

## 2026.11.11 — R8 notice and REQ-096 gate-traceability evidence

- `src/dispatch-orchestration.test.ts` drives a real provider cooldown through
  the tool boundary: a loopback 429 cools the primary, the fallback serves, and
  the successful response carries one bounded `provider_cooldown` notice naming
  the provider and its remaining window. A pre-cooldown control call and a stub
  request delta keep the causal claim honest, and a following
  `inspect_providers` call proves the notice follows the cooldown onto a tool
  that neither searched nor caused the 429.
- The §E security-model check moved to `scripts/lib/security-model.ts` with one
  negative fixture per branch. It now fails when an OWASP category row is
  missing or unmapped, when a row names a code outside the standard, or when a
  §4.11 security REQ has no §9.5 row or no gate. The scope is the §4.11 body
  headings and the gates are the §9.5 manifest — the only gate-read declaration
  — so neither is a second hand-kept list. The §9.2 cooldown bullet now names
  the response-level notice.
- `ROADMAP.md` § R8 notice and gate-traceability evidence is retired; the sweep
  register rows now read `Resolved 2026-11-13`. No production handler, REQ
  body, config, schema, or dependency change (REQ-096, REQ-111a; F-R8-C-1,
  F-R8-D-1; D-112).

## 2026.11.11 — R8 update preservation: simulated-update G1 evidence

- `src/update-preservation.test.ts` simulates an update in a hermetic temp
  world: it writes the user configuration layer, a KB document, and quota
  counters through the real modules, replaces the package root with a newer
  shipped `config.json`, then re-imports and asserts six properties — the new
  default is active while the user value still wins, the layer is still found
  with `hasDrift === false`, its bytes are unchanged, the KB text still reads,
  the counters still count, and no user state lives under the package tree.
- The test closes REQ-043's evidence gap and makes §2 F11's "G1
  update-preservation tests guard the guarantee" sentence true; mutation checks
  fail the KB and layer assertions, and `HOME` is pinned inside the temp root so
  even a fallback to shipped defaults cannot touch real user state.
- `ROADMAP.md` § R8 update-preservation evidence is retired; the sweep register
  rows now read `Resolved 2026-11-12`, including the stale `infobroker.md:74`
  anchor (corrected to `:76`). No production code, REQ body, config, schema, or
  gate change (REQ-043; F-R8-A-1; D-111).

## 2026.11.11 — R7 export: library validation, explicit skip, determinism

- The library exports `reportToJson`, `reportToSourcesCsv`, and
  `reportToClaimsCsv` now validate by default and throw `ReportExportError`
  (error-level findings, no report text) for an invalid report; the explicit
  `skipValidation` option is the only bypass, and `render-report --no-validate`
  forwards it (REQ-126; F-R7-F-2; D-110).
- `render-report` maps an export refusal to its documented validation exit
  code (1) instead of the catch-all exit 2, so the CLI contract stays coherent
  if its pre-check and the library check ever diverge (REQ-126).
- Export determinism is now asserted by a repeat-and-compare test: JSON and
  both CSVs are byte-identical across repeated calls, claim order follows the
  manifest, and no clock or path field leaks into the payload (REQ-126;
  F-R7-F-1).
- A CLI integration test covers the invalid-report exit 1, the
  `--no-validate` exit 0, and the valid-report path (REQ-126).

## 2026.11.11 — R7 client artifacts: failing content gates, translation tail, unverified claims

- `validate-spec` now fails, rather than warns, when the instruction file is
  missing or drops knowledge-base-first recall, the external fallback, or the
  reserved `manage_kb` search; and when the orchestrator skill drops either
  pipeline, a pipeline's KB phase, the Phase-0 escalation, the report manifest,
  the quality gate, the archive receipt, or revalidation before reuse
  (REQ-050; REQ-051; F-R7-A-1; F-R7-A-2). The imperative-token message now
  names its carrier (`REQ-051/REQ-052, §9.4`) instead of implying a REQ body
  states it.
- The pipeline diagram's shared tail and the Fact-Check chain carry TRANSLATE,
  and every shape `**Pipeline:**` paragraph must carry the full report tail,
  including translation (REQ-120; F-R7-D-1).
- Both REDRAFT-CHECK instructions now say a claim the evidence does not support
  is removed or marked unverified, never rescued by attribution or softening to
  the source's modality (REQ-120; F-R7-D-4).
- `validate-report --expect-language <tag>` (and
  `validateReport(text, { expectLanguage })`) rejects a missing or stale
  manifest language, so a translated report cannot keep an earlier value; the
  check is caller-declared by design (REQ-120; F-R7-D-3; D-109).

## 2026.11.11 — R7 routing citations: derived surface, renamed bare tools, README user layer

- The routing citation gate now derives its surface from every file in
  `skills/infobroker/references/`, plus `SKILL.md` and the instruction file,
  instead of a hand-maintained five-file list. A new reference file is covered
  without registration, and a missing or empty reference directory exits 2
  rather than passing vacuously (REQ-107; F-R7-G-1).
- A renamed bare tool is caught when its name is within edit distance 2 of a
  registered slug, uses a registered slug as a prefix or suffix, or carries
  `action:`/`operation:` arguments; reordered prose such as `web_search` stays
  prose. The gate reports `unknown_tool`, and the corpus stays at 0 findings
  (REQ-107; F-R7-G-2; D-108).
- The README provider-enable instruction now names the user layer
  (`config.local.json` / `INFOBROKER_CONFIG_LOCAL`) instead of the shipped
  `config.json`, matching the deployment section (REQ-054; F-R7-G-3).

## 2026.11.11 — R7 confidence and technique: one scale, declared families

- The gated-analysis skill now uses the canonical confidence model. Its
  analysis step names exactly `High`, `Medium`, and `Low`, cites
  `skills/infobroker/references/confidence.md` instead of restating band
  definitions, and routes a claim with no reliable source to the finding's
  `**Gaps:**` field and the `## Uncertainty Register` rather than inventing a
  fourth label (REQ-115; `skills/analysis-loop/SKILL.md`).
- Every structured analytic technique in the catalog declares one family, and a
  new `## Families` index is the authoritative claim. The prose no longer claims
  a "cause and effect" family that has no curated method; the catalog states the
  five families it actually covers, recorded as D-107 (REQ-088;
  `skills/analysis-loop/references/techniques.md`).
- `validate-spec` now asserts both contracts: the confidence-scoring block's
  label set must equal the canonical three and cite the canonical file, and the
  family index must agree with each technique's declaration in both directions,
  with single-family membership, no empty cells, at least three families, and at
  least six techniques (`scripts/validate-spec.ts`).

## 2026.11.11 — R7 monitoring: receipt-backed delta, source drift, and runner lifecycle

- `monitor-delta` can now revalidate a stored baseline before comparing it. With
  `--receipt <report-id>` the tool calls `manage_kb action=verify_report`, refuses
  an error envelope, a digest mismatch, an unverified report, or a claim count
  that disagrees with the baseline file, and records a deterministic verification
  block (state, receipt revision, supersession, drift URLs, unverifiable URLs,
  report-level counts) on the delta. Without a receipt the run is stamped
  `baseline_verified: false` with a warning instead of claiming a verified
  baseline, and the entry point gained the `import.meta.url` guard its tests need
  (REQ-117; `scripts/monitor-delta.ts`; `scripts/monitor-delta.test.ts`).
- The delta reports same-id source drift. `ReportSnapshot` keeps the register's
  URL, reliability, and credibility per source id, `changed_sources` lists the
  fields that moved, and the delta carries `baseline_revision`,
  `current_revision`, and `current_supersedes`; the new `successionIssues`
  rejects a changed report whose revision did not increase and a supersession
  that names a different baseline (REQ-117; `src/lib/report-delta.ts`;
  `src/monitor-delta.test.ts`; `test-fixtures/reports/delta/current-drift.md`).
- The watchlist runner's control flow moved into `src/lib/watchlist-run.ts` with
  an injected tool call and clock, so a dry run selects topics without calling a
  provider or creating an output directory, one failing topic no longer hides the
  next, and each record separates the claims found this run from the prior set
  retained across a failed or empty result (with `suspected_empty` marking an
  empty success), while a genuine removal inside a non-empty result is still
  reported (REQ-125; `src/lib/watchlist-run.ts`; `src/lib/watchlist-run.test.ts`).
- A completed attempt now writes its `last_run` back to the watchlist file
  atomically, so a second invocation selects only the topics that are due; the
  runner owns that field alone and cron/CI still owns the schedule (REQ-125;
  `src/lib/watchlist.ts`; `scripts/monitor-watchlist.ts`).

## 2026.11.11 — R7 report contract: verdict-table enforcement and register evidence

- The report quality gate now rejects a `Fact-Check` report that omits its
  declared shape block: `SHAPE_BLOCKS["Fact-Check"]` requires a `Claim Verdicts`
  section carrying the six-column verdict table, and a heading without the table
  fails with the new `shape-table` code. The bundled
  `skills/infobroker/references/report-template.md` names the same heading inside
  its Fact-Check snippet, so the template and the validator carry one contract
  (REQ-119; `src/lib/report-manifest.ts`; `src/report-contract.test.ts`;
  `test-fixtures/reports/missing-shape-table.md`).
- The register and manifest rejection branches now have committed evidence:
  a non-http Source Register URL (`register-url`, with the malformed row uncited
  so it cannot cascade into citation failures), empty source name/type/interests
  (`register-source`, `register-type`, `register-interests`), a guessed
  publication date versus the accepted `undeterminable`, and manifest likelihood
  and verdict values outside the standard (`manifest-likelihood`,
  `manifest-verdict`) (REQ-114, REQ-116, REQ-118; `src/report-contract.test.ts`;
  `test-fixtures/reports/`). `scripts/check-report-fixtures.ts` now covers 25
  fixtures with zero expectation violations.

## 2026.11.11 — R4 fetch-page extraction: date evidence and response metadata

- `get_citations` keeps its per-provider status and its zero-result diagnostic
  under compact verbosity, so the metadata REQ-027a requires unconditionally no
  longer disappears when `output.verbose` is `false`. The compact shaper now
  accepts a tool-scoped required-key set in addition to the global one, and
  `get_citations` declares `providers`, `no_results`, and `diagnostic`; every
  other tool keeps the previous compact shape (REQ-027a, REQ-079;
  `src/verbosity.ts`, `src/structured-output.ts`, `src/index.ts`;
  `src/verbosity.test.ts`, `src/structured-output.test.ts`,
  `src/dispatch-orchestration.test.ts`).
- `verify_claims` archiving now follows source preservation instead of the
  removed `corroboration.archive_sources` flag, so the shipped
  `preservation.enabled: true` default attempts a Wayback reference for each
  corroborating source and reports `archived_url`; `preservation.archive: false`
  disables archiving while keeping snapshots, and an operator who had set
  `archive_sources: false` should set that key instead (REQ-026c;
  `src/corroborate.ts`, `src/types.ts`, `src/config.ts`, `config.json`;
  `src/corroborate.test.ts`). The archive wave now runs under one abortable
  budget (2 s, `corroborate` option `archiveBudgetMs` for tests) that aborts
  in-flight saves at the deadline while a 4 s per-request ceiling still applies
  beneath it, so default-on archiving cannot add a full request timeout to every
  corroboration; failures stay non-fatal and change no verdict, confidence, or
  source count.
- Deep reading reports the snapshot it stores instead of discarding it: each
  fetched page result carries `snapshot_sha256`, `snapshot_tier`,
  `snapshot_basis`, `snapshot_url`, and `snapshot_truncated` in verbose output,
  and omits all five when preservation is off or storage fails (REQ-122;
  `src/deep-search.ts`, `src/index.ts`; `src/deep-search.test.ts`,
  `src/dispatch-orchestration.test.ts`).
- Short republished snippets now count as one source family: the 20-token gate
  that suppressed every short-text comparison is replaced by a five-content-token,
  two-shingle floor, so a republished wire sentence on two domains reports
  `family_count: 1` while a single shared shingle or a shared title still does
  not merge (REQ-121; `src/source-family.ts`; `src/source-family.test.ts`,
  `src/corroborate.test.ts`).

- `verify_claims` reports the ingest provider of a knowledge-base-recalled
  source in the corroboration provenance record instead of dropping it, so
  REQ-026d's per-source `provider` field is populated for recalled sources; a
  recalled source with no recorded provider omits the field rather than
  reporting a placeholder (REQ-026d; `src/corroborate.ts`;
  `src/corroborate.test.ts`).

- `verify_claims` no longer attributes a result to a claim through stopword
  overlap: attribution judges overlap on content tokens only, so a shared
  "the"/"was" cannot manufacture support (REQ-026b; `src/corroborate.ts`;
  `src/corroborate.test.ts`). Confirmation is now gated by the effective
  `confidence_threshold` — configuration value or caller override — instead of
  the fixed 0.5 cutoff, and a below-threshold finding keeps its computed
  confidence and reports `unverified` rather than falling through to `contested`
  (REQ-026; `src/corroborate.ts`; `src/corroborate.test.ts`). A finding is never
  `confirmed` from knowledge-base recall alone: recalled sources carry a
  `retrieval_origin` marker, at least one agreeing source must come from a live
  provider, and a live result for the same URL clears the marker (REQ-026e;
  `src/types.ts`, `src/corroborate.ts`; `src/corroborate.test.ts`).
- `verify_claims`' threshold and external-source conditions are now stated in
  REQ-026, §8.1, §8.2, and the README (REQ-026, REQ-026e; `infobroker.md`,
  `README.md`).

- `fetch_page` no longer discards a page whose title merely contains "CAPTCHA":
  the marker is now a weak signal that counts only when the page has almost no
  visible text, while the strong title, body, and challenge-script markers are
  unchanged (REQ-021f; `bot-challenge.test.ts`).
- `search_web` classifies area and elevation queries as `structured_fact`
  (`area of`, `surface area`, `total area`, `land area`, and the elevation
  forms), so REQ-021i's resolver is reached for two attributes it previously
  never saw; the search tool description and README name the new examples.
- The G3 clause guard (`validate-spec`) now detects unparenthesized class lists
  of a narrow shape inside `WHEN` clauses — `a loopback, private, link-local, or
  metadata address` — and REQ-021a's and REQ-021f's branches carry named clause
  tags (REQ-055, REQ-021a, REQ-021f; `clause-coverage.test.ts`).

- A page's publication date is no longer reported as its `last_updated` date.
  Date evidence is split into modification (the `last-modified` header,
  `article:modified_time`, `og:updated_time`, JSON-LD `dateModified`) and
  publication (`article:published_time`, `meta[name=date]`, `dc.date`,
  `citation_date`, JSON-LD `datePublished`, and an ambiguous `<time datetime>`).
  Only modification evidence produces `last_updated`; publication evidence
  produces `published_date` with its source and confidence, a modification date
  wins when a page carries both, and only modification evidence is stored as a
  knowledge-base source date (REQ-021c, REQ-060; `src/datetime.ts`,
  `src/index.ts`; `src/datetime.test.ts`, `src/fetch-page-extraction.test.ts`).

- A `fetch_page` question that matches no passage now reports the same
  extraction metadata as one that matches: `extraction_mode: "full_content"`,
  `meta.passages_returned: 0`, `meta.match_quality: "none"`, and the note, from
  one shared builder on both the ordinary and the fallback-content path; a
  plain fetch reports `url`, `extraction_mode`, and a zero passage count, so a
  `raw` response's `structuredContent` carries every field REQ-021j names; and
  batch per-input metadata believes an envelope's reported passage count and
  band instead of re-deriving them from snippets it never carried (REQ-021b,
  REQ-021j, REQ-021k; `src/index.ts`, `src/batch.ts`;
  `src/fetch-page-extraction.test.ts`, `src/batch.test.ts`).

- Crawl and extract responses are bounded by `maybeTruncate` instead of a raw
  slice: a clipped crawl page carries its own `truncated` flag and
  `output_path`, the crawl envelope reports `truncated` and
  `meta.truncated_pages`, and a clipped extract response carries the same
  `truncated`/`output_path`/hint trio as a plain fetch. The renderer layer is
  left uncapped on those two paths, so one clipped page maps to one full-text
  file (REQ-004, REQ-021d, REQ-021e; `src/index.ts`;
  `src/fetch-page-extraction.test.ts`).

- `fetch_page` no longer advertises a renderer default the schema does not
  declare: the schema description, tool description, REQ-021, §6.4, the tool
  table, the migration table, and the README now state that omitting `renderer`
  runs the configured `content_fetch` chain (Jina Reader primary, native HTTP
  fallback) and that a named value pins one renderer. REQ-021's parameter
  enumeration gains the advertised `raw` parameter, and §6.4 now names the
  hedge and the throttle/error and anti-bot fall-through instead of a single
  429/error condition (REQ-021, REQ-021f, REQ-021j; `src/index.ts`,
  `infobroker.md`, `README.md`, `AGENTS.md`; `src/tool-surface.test.ts`).

## 2026.11.11 — R3 search reconciliation: selection, provenance, and response bounds

- An explicit `provider` now keeps precedence over a `priority` chain:
  selection runs first and the usable provider is re-inserted before the
  language and quota reorderings, so it can no longer be discarded by
  `privacy`/`free_only` (§7.4, REQ-020a; `src/index.ts`;
  `src/dispatch-orchestration.test.ts`). The `speed` comparator is
  antisymmetric and two unmeasured providers keep configuration order
  (REQ-020c; `src/chain.ts`; `src/chain.test.ts`).

- A KB-first hit reports the same request metadata as a cache miss
  (`task_type`, `ignored_params`, `ignored_operators`), and knowledge-base
  rows take the blocklist and source-quality ordering on the KB-first, blend,
  and external-failure paths (REQ-020d, REQ-020h; `src/index.ts`;
  `src/dispatch-orchestration.test.ts`). A language-restricted chain reports
  `meta.language_unsupported` for every non-serving provider that cannot honor
  it, retained under compact verbosity (REQ-128, REQ-079; `src/chain.ts`,
  `src/verbosity.ts`).

- Collapsed representatives carry a `providers` array naming every
  contributing provider, and the reconciler falls back to a deterministic
  lexical ranking when no embedding capability is available (REQ-020g;
  `src/dedup.ts`, `src/types.ts`; `src/dedup.test.ts`,
  `src/dedup-fallback.test.ts`). Provider headroom is now kept until after
  collapse, so duplicates cannot reduce the result count below the caller's
  maximum (REQ-020g, REQ-073; `src/index.ts`).

- An all-fail batch returns `meta.per_query` with each failed element's error,
  deep elements report `passages_returned`, and batch analysis is recomputed
  over the merged set instead of inheriting one query's analysis (REQ-020i,
  REQ-127; `src/batch.ts`, `src/index.ts`; `src/batch.test.ts`). Analysis is
  omitted whenever that site's result set is empty (REQ-127).

- `deep: true` now fetches and ranks pages under compact verbosity instead of
  silently returning a plain search; compact shaping still trims the payload
  per REQ-079 (REQ-028; `src/index.ts`). Research derives multiple variants
  from provider suggestions, or from content-keyword relaxation when none are
  available (REQ-020f; `src/research.ts`; `src/research.test.ts`).

- Tool responses are bounded by the new optional `output.response_max_chars`
  (default 50000) at the shared finalizer, after the compact rewrite, with
  `truncated`/`output_path` written into `structuredContent` and REQ-004's
  in-band note in the text (REQ-004; `src/structured-output.ts`, `src/config.ts`,
  `config.json`; `src/structured-output.test.ts`).

## 2026.11.11 — R2e review: financial source and prose reconciliation

- The World Bank provider now serves economic-indicator series: a query naming
  a known indicator (`gdp`, `gdp growth`, `inflation`, `unemployment`,
  `population`, and related terms) resolves a country from the World Bank
  country list and returns one normalized structured fact per non-null year
  from the Indicators API, while an unrecognized query still uses the document
  index (REQ-095; `src/providers/world_bank.ts`;
  `src/providers/new-providers.test.ts`).

- §5.3 and the §1 glossary now describe the provider interface the code has:
  `capabilities` is a string list, `health()` reports a string connectivity
  status, rate limits live in configuration and are enforced by the shared
  throttle, `search` takes optional options, and `lookupDoi` is declared;
  dispatch is stated as configuration-driven rather than derived from the
  `web_search` capability (`infobroker.md`).

- §A.5, §A.2, and §6.3 now match the shipped requests: SearXNG is called with
  GET and a self-hosted instance forwards queries to its configured upstream
  engines, World Bank is described by its Indicators endpoint with the
  document index as fallback, and the README and the bundled tuning reference
  repeat the corrected SearXNG description instead of claiming queries stay
  local (`infobroker.md`, `README.md`,
  `skills/infobroker/references/config-tune.md`).

## 2026.11.7 — R2d review: retry, latency, quota and chain shape

- A `search_web` chain whose providers are quota-exhausted now returns
  `all_providers_exhausted` with `quota_exhausted` instead of an empty
  `no_results` success, and a chain mixing an exhausted provider with
  empty-result providers fails the same way; an all-empty chain still returns
  the successful zero-result answer (REQ-031, REQ-034; `src/index.ts`;
  `src/dispatch-orchestration.test.ts`).

- Quota counters are flushed on `SIGTERM` and `SIGINT` before the process
  stops, and the reset is exact at `resetAt` instead of allowing an
  undocumented 30-second grace, so a spent provider no longer stays skipped
  past its stated reset (REQ-033; `src/quota.ts`; `src/quota.test.ts`).

- The provider latency window is configurable: `output.latency_window_strategy`
  (`count`, `time`, or `both`, default `both`) and `output.latency_window_ms`
  (default 900000) bound the samples, and age eviction now runs on the read
  path too, so an idle provider reports no history instead of a stale average
  (REQ-036; `src/latency.ts`, `src/config.ts`, `src/types.ts`, `config.json`;
  `src/latency.test.ts`, `src/config.test.ts`).

- A rate-limited `fetch_page` reports `retry_after_ms` derived from the live
  cooldown registry, on the standard and `extract` paths alike (REQ-038;
  `src/fetch-fallback.ts`; `src/fetch-fallback.test.ts`). The dispatch
  orchestration — hedge on/off, cross-task fallback order, all-error vs
  all-empty, and the cooldown skip with zero new outbound calls — is asserted
  end-to-end through loopback providers, and a config-disabled provider is
  never dispatched or called (REQ-015, REQ-031, REQ-031a, REQ-038;
  `src/dispatch-orchestration.test.ts`).

## 2026.11.7 — R2a review: credential pools and dispatch-state filtering

- `inspect_providers` `action=health` no longer probes a config-disabled
  provider: it reports `inactive` with `inactive_reason: "disabled"` through the
  same assessment the list and spec actions use, and the report gains
  `inactive_reason` only when configuration or quota states the cause. The
  action's recorded `last_error`/`last_success` timestamps now come from an
  extracted, unit-tested provider history and are asserted end-to-end, and
  REQ-024b says they are recorded since server start. `action=spec`'s
  `total_requests_served` counts tool requests the server handled rather than
  provider latency samples (REQ-013, REQ-024b, REQ-024c, D-103, D-104, D-105).

- `inspect_providers` now reports a declared-but-unusable credential pool as
  `inactive_reason: "credentials_unavailable"` instead of claiming no key is
  configured, and the per-key `key_pool` row appears when a single configured
  key is rejected or cooling down. `action=list` with `status: "active"`
  selects exactly the rows it reports `active`, so a degraded provider no longer
  appears in an "active" list. The generated provider-privacy reference derives
  `requires_account` from the declared credential rather than the provider tier,
  so CORE is documented as requiring an account while optional-key providers
  stay account-free. REQ-013's `degraded` status names the provider-reported leg
  in place of an unproduced "partial results" leg, and its five branches carry
  one named clause tag each (REQ-013, REQ-024a, REQ-129, D-100, D-101, D-102).

- `reload_config`'s `patch` now merges over the user layer as it exists on disk
  at call time, so an edit made while the server was running is no longer
  overwritten, and every config write backs up the exact bytes it read instead
  of copying the file at backup time (REQ-040, REQ-105, D-099). A `null` value
  in a patch removes that key from the layer — the config-level way to clear a
  declared provider `auth_env`, `url_env`, or `auth_optional` that the shipped
  config does not also declare; a shipped declaration is restored by removal,
  and `auth_optional: true` covers a keyless use. An unreadable user layer is
  refused rather than overwritten. The fresh-read, backup, and removal cases
  are in `src/config-patch.test.ts` and `src/config-migrations.test.ts`.

- Configuration validation now rejects a declared provider `auth_env` or
  `url_env` that is not a non-empty string, and a declared `auth_optional` that
  is not a boolean. A falsy value was not neutral: `providerUsable` reads those
  fields by truthiness, so `auth_env: null` silently turned a keyed provider
  into a keyless one and it failed later with a 401 instead of being filtered
  as `no_api_key`. `null` is therefore rejected as well, and the rejection
  message names the provider slug and the field, never the value. A layer that
  carries a malformed field now starts on the shipped configuration with the
  REQ-113 startup report instead of loading cleanly and throwing in dispatch
  (REQ-037, D-098). The twelve rejection cases, the recovery and reload cases,
  and the no-leak assertions (startup issue, warning log, thrown message) are
  in `src/config.test.ts` and `src/config-patch.test.ts`.

- A credential-requiring provider now honors the ordered credential pool of
  REQ-104 wherever it is dispatched, not only in the three keyed providers.
  CORE read `INFOBROKER_CORE_API_KEY` once and cached it for the process, so a
  pool was ignored and a rejected first key pinned the session; every
  `generic_http` provider read only its single declared variable. Both now take
  the next usable credential per request and record a 401/403/429 against the
  credential that produced it. A provider that declares a custom `auth_env`
  uses `<auth_env>_POOL` (a name ending in `_API_KEY` keeps the documented
  plural), and the rule is recorded in `DECISIONS.md` (REQ-104).
- One usability predicate now governs dispatch, the corroboration pool, the
  citation chain, and `inspect_providers`. The three copies had drifted: a
  keyless CORE was reported inactive and excluded from `verify_claims` but was
  still dispatched by `search_web`, and a provider whose every credential was
  rejected was reported active. A provider is usable when it is enabled, its
  URL variable is present, and it has at least one credential that is neither
  rejected nor cooling down; an optional-key provider needs none (REQ-011,
  REQ-020a, REQ-104). Consequence: a keyless CORE is no longer dispatched, and
  a citation chain skips a provider whose pool is exhausted instead of querying
  it (REQ-027).
- An explicit `provider` is now subject to the same rule as the chain. A
  disabled one is still `invalid_input` (REQ-015); an unauthenticated one is
  excluded from the prepended position and the selected type's chain serves,
  as REQ-020a's explicit-provider fall-through requires, with `fallback_used`
  reporting the substitution. An explicit `verify_claims.providers` list is
  filtered the same way, and a list with no usable entry is rejected as
  `invalid_input` rather than reported as an empty corroboration (REQ-015).
- An exceeded provider timeout is now a transient failure: `withTimeout`
  raises `TimeoutError` and the retry policy recognizes it, so a slow attempt
  is retried within the provider's configured count before the chain advances
  (REQ-032, REQ-035). Consequence: a timed-out call can cost up to
  `retry_count + 1` attempts; the count is per-provider configuration.
- Every retry attempt now passes the per-provider throttle. `throttle` sat
  outside `retryWithBackoff` at five sites (`search_web` search and fetch, both
  `verify_claims` passes, and `get_citations`), so retries were extra outbound
  requests spaced below REQ-030's minimum interval. The wait stays outside the
  timeout race, so a legitimate interval cannot manufacture a timeout, and the
  measured latency still excludes it (REQ-030).

## 2026.11.7 — R6 review: dedup false-positive bound

- Meaning-equivalence deduplication no longer merges two templated documents
  that differ in an identifying name, date, or number. Similarity alone decided
  the match before, and shared boilerplate made distinct documents score above
  the threshold; a match now also requires the two bodies to carry the same
  identity tokens, read from the document body and never from the title
  (REQ-072). The 200-document bound suite records the change: the templated
  segment stored 131 of 200 documents before and stores all 200 now, with
  duplicate recall and the negative pairs asserted separately
  (`src/kb-dedup-bound.test.ts`).
- A collapse event names its basis — `identity` when the two bodies agreed on
  identifying content, `similarity-only` when neither carried an identity token
  and similarity alone decided. The second case is the documented residual:
  documents whose only difference is ordinary lowercase wording are still
  merged, and the event stream shows where that happened.
- Identity is read from the same 500-character window the similarity
  comparison uses, on both sides, so a name or number past that window is not
  compared. Identity tokens also require capitalization, so a script without
  case distinction contributes only its numbers.

## 2026.11.7 — R6 review: claim ledger and receipt remediation

- `verify_claims` now persists every finding, including a batch claim no
  provider could corroborate: it becomes a claim record with no source edges
  instead of being dropped (`src/index.ts`).
- A claim source's retrieval time is sealed at rest with the rest of the edge:
  it travels inside the encrypted payload and the clear column keeps an empty
  placeholder. A key transition carries the value forward and blanks any value
  left by an earlier build (D-096).
- A report receipt source with no caller retrieval time is stamped with the
  ingest instant, so the canonical manifest always carries a retrieval time;
  the source's provenance stays visible through `hash_basis: "snippet"`.

## 2026.11.7 — R6 review: event reseal, store-format marker, corrupt-store recovery

- A knowledge-base key change no longer loses event history: `rekey` and
  `disableEncryption` decode and re-seal the `events` table inside the same
  transition, and a row that was already unreadable under the old key is
  preserved byte-for-byte instead of aborting the transition or being dropped
  (REQ-084, REQ-086).
- `events()` never renders ciphertext as text. A row marked encrypted is opened
  only when a non-empty key is present and decryption succeeds; otherwise it is
  skipped, so a store left with encrypted rows by an earlier disable no longer
  surfaces `INFOKB1…` garbage in `manage_kb stats` (REQ-084, REQ-103).
- The store format is now persisted and checked before anything opens the file
  read-write. The marker lives in the SQLite header (`user_version`), a store
  written by a newer build is refused with every file byte unchanged, and a
  non-SQLite file is refused as an unrecognized format — both without creating
  sidecar files (REQ-085).
- A recognized SQLite store with corrupt content now takes the REQ-108 recovery
  path: the damaged file (and its sidecars) is renamed to a
  `vector-store.corrupt-<timestamp>` backup, an empty store is created and
  verified, and the recovery is reported as a status event carrying the backup
  path. A failure at any step restores the archive, and a missing key, a busy
  store, or an I/O fault still reports the lock error with the store untouched
  (REQ-108, REQ-085).
- REQ-085 now states that a recognized store with corrupt content is recovered
  per REQ-108, so the preservation clause and the recovery clause no longer
  contradict each other.

## 2026.11.7 — R6 review: recall state and embedding degradation

- `search_web` now reports recall truthfully for non-recall request shapes: a
  research compile and a deep read report `kb_recall: "not_applicable"`, deep
  takes precedence over `fresh: true`, and a deep request with no knowledge base
  reports the same state instead of `unavailable` (REQ-076a).
- A `fresh: "blend"` search no longer applies the KB-first sufficiency
  thresholds to cached rows, so a stored result below the relevance or freshness
  threshold is still returned beside the external set, including when every
  external provider fails. The default mode still gates on both thresholds
  (REQ-076a, REQ-076).
- An unavailable embedding model now records a remediation in the knowledge
  base event: the configured reference, the supported references, the built-in
  fallback, and the `kb.embedding_model` reload action. `manage_kb stats`
  reports `model_available: false` with the configured name (REQ-103, REQ-060c).

## 2026.11.7 — R6 review: dedup by meaning, report retention, and revision validation

- `manage_kb` ingest now recognizes a duplicate by meaning in every content
  class, not only `report://` identities, scoped to the same collection and
  source type; the best match wins and each collapse is recorded as a knowledge
  base event (REQ-072). A web or text document re-ingested under a different
  URL updates the original instead of adding a second copy, and a report that
  matches one in another collection is no longer collapsed across collections.
- Report retention no longer depends on the freshness tier: tier expiry keeps
  `source_type: "report"` content while its confidence still decays with age
  (REQ-083, REQ-066). REQ-066 gained the precedence clause that lets a content
  class declare indefinite retention.
- A report receipt's revision is validated, never invented: a revision not
  greater than the stored one, a revision above 1 with no `supersedes`, and a
  revision that supersedes its own report are rejected with remediation
  (REQ-083).
- REQ-067 now names the effective knowledge-base configuration: an absent
  effective section errors, while an invalid user layer follows REQ-113's
  shipped-defaults fallback. A new test drives the real `reload_config` path and
  a unit test proves the re-initialized knowledge base reads the new default
  collection and tier (REQ-067, REQ-040).

## 2026.11.7 — R6 review: `manage_kb` keeps the ingest source identity

- `manage_kb` ingest no longer discards a caller-supplied `source_url` for
  text-only content, and an anonymous text ingest now stores a stable
  `text://<slug>` identity, so `list` reports one document instead of one entry
  per chunk (REQ-060b). A report keeps its supplied identity and its receipt
  verifies under it. Covered by new Arena contract tests.
- The `manage_kb` action contract is now pinned by tests: the advertised
  `max_results` default 8 / max 50 and its behavior, the unconfigured and
  unopenable-store `config_error` responses, and the receipt and
  at-least-one-input refusals (REQ-060, REQ-060a, REQ-060b, REQ-060g).

## 2026.11.7 — R7 review: a failed watchlist topic is recorded as an error

- `monitor-watchlist` now classifies a `verify_claims` response by its status
  prefix: an `[ERROR]` body or an unreadable body is a failed run, recorded
  `status:"error"` with its message, instead of a successful run with empty
  claims (REQ-125). Covered by a new regression test over the parser.

## 2026.11.7 — R5 `verify_claims` review: snapshot basis follows the stored text

- A citation-grade snapshot now reports `snippet` as its hash basis when the
  document fetch fails or returns nothing, instead of recording `document` for
  a copy that is only the supplied snippet (REQ-122). Covered by a new
  regression test that throws from the fetch and asserts the basis.

## 2026.11.7 — R4 `fetch_page` review: bounded crawl recurses again

- `fetch_page` with `crawl: true` now fetches the raw HTML for same-origin
  link discovery instead of the HTML-to-text rendering, so the crawl actually
  follows links; it previously returned only the start page
  (REQ-021d). Covered by a new Arena crawl contract test.

## 2026.11.7 — R2 review: malformed user layer no longer crashes startup

- A user configuration layer that sets `providers` to a non-object value is
  now rejected as a structural defect and the server recovers onto shipped
  defaults with an `invalid_merged_user_layer` startup issue, instead of
  crashing with a raw `TypeError` before validation (REQ-037, REQ-113).

## 2026.11.7 — R1 contract remediation

- Compact verbosity now applies to every tool, not only `search_web`:
  `finalizeToolResult` compacts the text envelope and `structuredContent`
  together, keeps action-required notices and required `per_query` /
  `fact_status` meta, and leaves finding-shaped results intact (REQ-079).
- A truncated knowledge-base cache hit writes the full page, appends the
  in-band truncation note, and reports `output_path` instead of silently
  slicing the text (REQ-004).
- Search providers are asked for bounded headroom so invalid rows discarded
  during normalization no longer consume the caller's `max_results` (REQ-073).

## 2026.11.7 — Gate retirement and a weekly report

- `npm run gate-cost` reports per-gate cost, clean streaks, and retirement
  candidates from the local timing record. The policy requires 20 consecutive
  clean runs; "no findings" is read as "no failing run", because the record
  carries pass/fail only. Eligibility recommends, it does not act.
- `npm run gate-cost -- --retire <gate> --note "why"` records one advisory
  decision in the committed `scripts/gate-ledger.json`; `--restore <gate>`
  removes it. The runner still runs and times an advisory gate, prints
  `ADVISORY FAIL <gate>`, and does not fail the suite. Deleting a gate stays a
  manual manifest edit and a bulk apply is deliberately absent: the current
  record makes 16 gates eligible at once.
- `check-non-goals` is the first advisory gate (24 clean runs). Its subject is
  a documentation pointer and list with no product contract, so it has the
  smallest blast radius if it ever misses drift.
- `npm run weekly` combines the gate-cost, loop-health, and delivery reports
  in one local artifact (`$TMPDIR/infobroker/weekly-<repoKey>-<date>.json`).
  It does not run the gate suite; the routine stays `npm run check`, then
  `npm run weekly`.
- `run-gates --list` marks advisory gates in its plain output; the generated
  `AGENTS.md` table is unchanged.

## 2026.11.7 — Code review is recorded and gated

- The sync step's code review is no longer an unverifiable instruction. A forked
  session reviews the source diff, writes `sync-review.json`, and ends with a
  `SYNC REVIEW` token; the pipeline validates the artifact and halts on a
  critical finding.
- High findings are repaired within `PIPELINE_FIX_ATTEMPTS` and re-reviewed in a
  fresh session; a reviewer turn that writes nothing fails the gate instead of
  passing on the previous attempt's counts.
- The review is skipped when the run changed no source or config, so a docs-only
  change set spends no model turn on an empty diff.

## 2026.11.7 — Gate retirement is opt-in

- A gate becomes advisory only when `scripts/lib/gate-manifest.ts` marks it
  `retirable`; a clean streak alone is a candidate signal, not a decision.
  Unknown and unmarked gates are refused, so a gate added later is protected by
  default.
- `readLedger` ignores a ledger entry naming an unmarked gate and warns, so a
  hand-edited `scripts/gate-ledger.json` cannot make a protected gate advisory.
  `check-non-goals` is the only retirable gate today; its existing entry stays
  valid.
- `npm run gate-cost` reports a `protected` state and count, and `--retire`
  against a protected gate exits 1 with the reason.

## 2026.11.7 — CalVer is valid SemVer

- `today()` and the bump path emit `YYYY.M.D` with no leading zeros, so the
  package, the tag (which carries the conventional `v` prefix), and the
  npm-published version all carry the same version number; the
  `normalizeSemver` transform and the matching transforms in `validate-spec`
  and `publish.yml` are removed (D-094, superseding D-086).
- `version-sync` compares exact strings and rejects a padded root version;
  the REQ-091 registry check and the `server.json` manifest test assert exact
  equality instead of stripping zeros.
- CHANGELOG history keeps its original spelling; heading dates are compared
  numerically, and the README `Last updated` date stays ISO-padded.

## 2026.11.07 — Immutable release tags and a hermetic pipeline harness

- A tag that exists on the push remote is never moved (D-092, spec C.9). The
  correction is a new version; `--force-tag` is removed. The only move left is
  the retry of an interrupted publish: a local-only tag that carries the release
  version and is an ancestor of HEAD. Branch and tag are pushed with `--atomic`,
  so a rejected tag cannot leave the branch published without it.
- `npm run test-push-pipeline` exercises the publication control flow
  hermetically: seven cases over a disposable repository and bare remote
  (happy path, `--no-push`, preflight rejection, published-tag refusal,
  interrupted-publish retry, resume after a failed push, dry-run). The toolchain
  stub is double-keyed to the scratch root (D-093). It runs in `check:fast` and
  `check`.
- `npm run loop-audit` now reports delivery metrics, git-hook invocations, and
  per-gate cost from the local timing record; `npm run metrics` shares the same
  computation. Both hooks append a local hook-event line, and `resume` now
  accepts the commit its own interrupted run created.

## 2026.11.07 — One gate manifest and a tracked session loop

- The gate suite is one manifest, `scripts/lib/gate-manifest.ts`, instead of an
  18-command `&&` chain. `npm run check` runs it in order and `npm run
  check:fast` runs the subset that needs no network or build artifact, so the
  session loop has a gate it can afford to run. The AGENTS.md table is generated
  from the manifest and compared byte for byte, so a shipped gate cannot go
  undocumented and a deleted one cannot stay listed.
- The pre-push hook no longer trusts an exported commit SHA: a full run records
  a pass keyed on HEAD's tree object plus a clean working tree, and a fast run
  never satisfies it. Record state lives under `$TMPDIR/infobroker/`, keyed by
  repository, because the shipped-KB gate correctly rejects an `.infobroker/`
  directory inside the tree. `npm run typecheck` also covers `scripts/` now,
  with a `typecheck:scripts` gate and the seven pre-existing errors fixed.
- Session increments are tracked: `docs/plans/<date>-<slug>/` carries a plan
  with a Done bar, tasks, and an AAR ending in a terminal LOOP token.
  `check-loop-artifacts` gates the contract, and `session:close` validates the
  increment, runs the fast suite, records the run, and prints the push cadence.
  It does not commit — the split-commit series owns commits. (D-091)
- `npm run loop-audit` reports increment health and CHANGELOG-heading date
  drift. On the current history it finds ten commits whose heading date and
  commit date disagree. `docs/workflow-cadence.md` states the session, weekly,
  and monthly cadence using only commands that exist.

## 2026.11.07 — Scope non-goals are gate-checked

- The open-web scope boundary now lives in a machine-read `## Scope Non-goals`
  block in `DECISIONS.md`, and `npm run check-non-goals` fails when the block is
  missing or empty, an entry cites a decision that is not a heading, a category
  repeats, or `ROADMAP.md` stops being a short pointer to it. The roadmap section
  was previously exempt from every check, so a deleted entry or a pasted copy
  passed silently. (D-061, D-090)
- The roadmap's `## Non-goals` section is now two lines naming `DECISIONS.md`
  and the block, instead of restating the category list, so the scope decision
  has a single surface that can go stale. (D-090)

## 2026.11.07 — Fetch fallback ordering clarified

- A DOI link now documents the fallback order it already follows: DOI metadata
  first, then an open-access copy, and an archived snapshot only when no
  metadata record exists at all. The old wording was ambiguous enough to read
  as "archive everything that fails," which would have promised an archived
  copy for links that in fact return a bibliographic record. (REQ-021h)
- The maintainer notes on state notices now list a cooling-down provider
  alongside configuration drift, pending migrations, and update notices,
  matching what the server already sends; a builder following the notes would
  otherwise omit the cooldown notice entirely. (REQ-111a)

## 2026.11.07 — Split commits in the pipeline

- The push pipeline now commits one concern per commit — spec, source, tests,
  pipeline, docs, release — by default, using the deterministic `planCommits`
  classifier; `--single-commit` keeps the old bulk behavior for a genuinely
  atomic change.
- Version stamps and the new CHANGELOG entry are snapshotted, rewound to the
  pre-run version, and restored before the release commit, so every commit in
  the series stays internally consistent and the `version-sync` pre-commit hook
  passes at each one.
- `scripts/version.ts` gained `set <version>` and now also stamps the spec
  version and the README reference, so a rewind covers every site the sync and
  README steps write.

## 2026.11.07 — Response contract clarity

- A plain-text response mode is now part of the response contract: a tool may
  return the requested text directly — a fetched page, for example — while the
  machine-readable envelope travels beside it, so a caller that only wants the
  content no longer has to unwrap JSON. (REQ-001)
- Structured-fact extraction is recorded against `search_web`, the tool that
  actually returns the sourced `facts` entry ahead of the prose, so an
  implementer is no longer pointed at the page fetcher. (REQ-021i)

## 2026.11.06 — Spec contract conformance

- Three retrieval contracts now state outcomes instead of implementation
  steps, so a deployment can satisfy them with a different provider stack:
  `fetch_page` promises DOI metadata, then an open-access copy, then an
  archived snapshot; structured facts promise source-class precedence; and
  source-quality ordering promises configured preferences rather than a
  weighting formula. (REQ-021h, REQ-021i, REQ-020h)
- Task-type selection now says what a caller observes — a scholarly identifier
  or citation classifies as `academic`, an ambiguous query stays on
  `general_web`, and a weak semantic match cannot select a narrow chain —
  rather than prescribing the matcher's internals. (REQ-020a)
- Title-only suggestion and expansion entries are explicitly exempt from the
  URL-required result rule, so the discard contract no longer contradicts
  autocomplete responses. (REQ-073)
- The specification's agreement map now describes the confidence bands the
  server actually applies — green at or above the threshold, yellow below it,
  red under the corroboration floor or for an unresolved gap — instead of
  labelling yellow as "contested".

## 2026.11.05 — Batch metadata and gate hygiene

- An array request reports the aggregate time its items took, not the first
  successful item's elapsed time. (CR-16)
- Per-input metadata states the ranked passage count and truncation only when
  those fields apply, matching the response shape. (SR-4, REQ-020i, REQ-021k)
- An existing call log is tightened to owner-only permissions, not only a log
  created by the current process. (CR-17, REQ-111a)
- The modality gate reads the redraft step's own block, so a mention in an
  unrelated section no longer satisfies it, and a missing block fails closed.
  (CR-20, SR-10, REQ-026h)
- A blend reports its recall state and blended count even when the cache kept no
  row. (SR-8, REQ-076a)
- The spec names the classifier with the `structured_fact` token; the hyphenated
  adjective stays in prose. (SR-7, REQ-021i)

## 2026.11.05 — Fetch failure taxonomy

- `fetch_page` raw mode returns the error text (message plus remediation) when
  the fetch failed, instead of an empty string; the structured object still
  carries the full error envelope. (CR-10, REQ-021j)
- A payment-required response (402) is reported as `access_blocked` with cause
  `paywall`, while a 401/403/407/451 is an access restriction with cause
  `access_restricted`; a 429-only failure reports `rate_limited`, and a
  404/410-only failure reports a `not_found` cause. (CR-11, REQ-021h)
- REQ-021h and REQ-002 now name the observed causes and no longer promise a
  distinct code per cause; the code vocabulary stays within REQ-002. (SR-3,
  REQ-021h, REQ-002)

## 2026.11.05 — Structured-fact fidelity

- Area and elevation facts carry a unit: a Wikidata unit QID is mapped to its
  short label (km², m², ha, m, ft), and a Wikipedia value takes the unit written
  beside its first number. An unmapped unit is omitted rather than guessed.
  (CR-4, REQ-021i)
- A header-plus-data `table.wikitable` now yields key/value rows by zipping its
  header with each data row; per-row `<th>` tables still work, a rowspan or
  colspan misalignment is skipped, and a table with several distinct values
  reports `ambiguous` instead of an empty result. (CR-5, REQ-021i)
- Birth and death questions resolve from Wikidata P569/P570 first and from the
  "Born"/"Died" infobox keys, so a point-in-time claim cannot answer a birth
  query; "Birth place" and "death toll" are not read as dates. (CR-12, REQ-021i)
- The entity lookup drops a leading preposition (and an article before one), so
  "population of Austin" searches for "Austin" while "population of The Hague"
  keeps "The Hague". (CR-14, SR-9, REQ-021i)

## 2026.11.05 — Provider rate limits and privacy defaults

- Stack Exchange is bounded by its documented daily quota (`per_day: 300`) with
  ordinary 1 s spacing instead of `per_second: 0.003`, which serialized a second
  `code` query behind ~333 s; a `per_day`-only limit installs no throttle, and a
  shipped-config test bounds every implied interval at 60 s so the stall cannot
  return. (CF-1, REQ-030, REQ-033)
- The `privacy_critical` chain runs SearXNG, Mojeek, then DuckDuckGo: the
  self-hosted instance and the independent index precede the reselling engine,
  and a disabled or unconfigured SearXNG is still dropped before dispatch.
  (CF-2, REQ-031)
- The academic and news chain orders are documented in `config-tune.md` with the
  rationale recorded in D-084, so the ordering is reviewable rather than
  implicit. (CF-9, CF-10)

## 2026.11.05 — Config safety and discoverability

- `validateConfig` reports `dispatch must be an object of task-type arrays`
  instead of crashing when a user layer sets `dispatch` to `null`, and also
  rejects an array dispatch or a non-array chain; `getDispatchChain` returns an
  empty chain for a malformed table. (CR-9)
- A `generic_http` provider can authenticate against non-Bearer APIs: optional
  `auth_header` (default `Authorization`) and `auth_scheme` (default `Bearer`,
  empty for a raw key) are validated as header material and default to the
  existing behavior. (CF-6, REQ-014)
- `config.json` ships the `corroboration.modality_markers` lexicon, pinned to
  `DEFAULT_MODALITY_MARKERS` by a parity test, and `config-tune.md` documents
  `max_batch_claims` and the marker override. (CF-5, CF-4, REQ-026h)
- The README and troubleshooting reference state that provider keys are strict
  (one unknown key invalidates the whole layer and falls back to shipped
  defaults), that the call log writes one record per tool call plus one per
  outbound request, and that the domain blocklist scopes to `search_web`
  including KB recall. (CR-19, CF-3, CF-7, SR-1; D-082, D-083, REQ-020h)

## 2026.11.05 — Corroboration source reading

- The modality lexicon no longer reads the month "May" as speculation: a marker
  that is also a month name matches lowercase only, so "opened in May 1974" is
  asserted while "may close" still reports speculative. (CR-6, REQ-026h)
- A support span keeps a decimal number intact: a `.` between two digits is no
  longer a sentence boundary, so a span for "2.5 million people" slices back to
  the full sentence instead of starting at "5 million". (CR-7, REQ-026h)
- Every per-provider timeout race clears its timer when the call succeeds, and
  the timer no longer holds the process open; the four race sites share one
  `withTimeout` helper. (CR-13, REQ-035)
- The report-body attribution clause lives only in REQ-116 (the report
  contract); REQ-026h no longer duplicates it, and its reported, speculative,
  month-name, decimal-span, and configurable-lexicon branches carry named test
  tags. (SR-5, SR-6, REQ-026h, REQ-116)

## 2026.11.05 — Task-type routing

- `search_web` no longer reads a lowercase word before a year as an
  author–year citation, so "election results 2024" stays on the `general_web`
  chain instead of routing to the academic providers. (CR-3, REQ-020a)
- A multi-word capitalized title before a year is not an author–year citation
  either, so "The Great Gatsby 1925" and "Berlin Wall 1989" leave the academic
  chain, while the attendance signal still wins for "Survivor Series 1997
  attendance". (CR-3, REQ-020a)
- The duplicated scholarly-evidence branch in the classifier collapses to one
  path with identical scoring. (CR-15, REQ-020a)

## 2026.11.05 — Corroboration correctness

- `verify_claims` reserves an HTTP-call slot synchronously before dispatch, so a
  failed attempt counts against `corroboration.max_http_calls` and a batch
  stops at the configured budget instead of overrunning it. (CR-1, REQ-026g)
- A source is attributed to a claim only when its text overlaps that claim, so a
  lone claim no longer inherits unrelated results and reports `unverified` with
  no sources. (CR-2, REQ-026b)
- A collapsed duplicate claim reports every input index it covers through
  `claim_indices` (with `claim_index` still the first occurrence), and is
  verified once rather than once per occurrence. (CR-8, SR-2, REQ-026g)

## 2026.11.05 — Roadmap hygiene and dependency advisories

- `ROADMAP.md` now holds scheduled work only: the "Dependency advisories" and
  "Knowledge base" notes were standing facts, not work, and moved to
  `DECISIONS.md` (D-080, D-081). The open-web non-goal list stays authoritative
  in D-061 and the roadmap carries a pointer instead of a copy. (DECISIONS
  D-081)
- `npm run check-roadmap` enforces the roadmap admission rule — one section per
  item, 1–3 bullets, a `**Trigger:**` line — so a standing fact cannot
  accumulate on the roadmap again. (DECISIONS D-081)
- `@hono/node-server` updates to 2.1.6, clearing the moderate `serveStatic`
  double-decode advisory; the four remaining low advisories are one
  upstream-blocked `markdownlint-cli` → `katex` chain, accepted with the
  rejected alternatives recorded. (DECISIONS D-080)

## 2026.11.05 — User-defined provider hardening

- A `generic_http` provider can no longer shadow a built-in slug: validation
  rejects the collision instead of silently running the built-in backend.
  Unknown keys inside a provider entry (a `result_path` typo, `headers`) are
  rejected, and generic capabilities are limited to `web_search` and real
  search task types. (REQ-014, REQ-037)
- `auth_env` now sends `Authorization: Bearer …` for `generic_http` (it was
  accepted and ignored), and optional `health_endpoint` provides a query-free
  liveness probe so `inspect_providers` health does not spend a metered
  search. (REQ-014, REQ-011)
- New `dispatch_append` adds provider slugs after a shipped dispatch chain
  without replacing it, so a custom engine no longer drops the default
  providers. (REQ-010)
- Generic results resolve relative URLs against the endpoint, report a
  non-JSON body as `parse_error`, honor `max_results` after unmappable rows,
  and map scholarly `field_map` keys (`authors`, `doi`, `venue`, `abstract`,
  `citation_count`). `inspect_providers` list shows a generic provider's
  endpoint host and results path, never the full URL. (REQ-014, REQ-037)
- Retry policy treats all 5xx responses as retryable, not only 503.

## 2026.11.05 — Knowledge-base memory

- `search_web` accepts `fresh: "blend"` and a `collection` name: blend returns
  cached knowledge-base results alongside a fresh external search (external
  wins a duplicate URL), and cached results survive total external failure;
  `collection` scopes recall to a named collection such as `essay-style`.
  The routing-citation checker recognizes a union-typed boolean flag as a flag,
  so `search_web (fresh)` stays a valid citation. (REQ-076a, REQ-020, REQ-065, REQ-107)
- A report ingest accepts `receipt.sources` (the Source Register URLs), stores
  the deduplicated, URL-sorted union of report-level and claim-level sources in
  the encrypted receipt, and returns `meta.report_id` plus `meta.report_sources`.
  `manage_kb` get returns the linked `sources`, and `verify_report` verifies
  them separately from the per-claim source edges. (REQ-110, REQ-060i)
- The Infobroker skill's ARCHIVE step is required for Research & Write and the
  Fact-Check pipeline: it ingests the finished deliverable (not only the style
  sheet), passes the Source Register URLs, and does not emit the completion
  token until the ingest returns `meta.report_id`; a KB-unavailable run reports
  `archive unavailable` instead. (REQ-120a)
- The ROADMAP "Knowledge-base memory" item is complete and removed.

## 2026.11.05 — Brave Search removed

- The Brave Search provider is removed from the reference server: its module,
  config entry, `general_web`/`news`/`semantic` dispatch entries, spec section,
  README references, and `server.json` env var are gone. The Brave Search API
  Terms of Use §2(i) forbid storing Search Results beyond transient storage,
  and Infobroker's knowledge base persists and re-serves them; shipping the
  provider as a default would ship a non-compliant default. (DECISIONS D-077)
- `general_web` and `news` now begin at DuckDuckGo; `semantic` begins at Exa.
  No keyed provider ships enabled, so a keyless install is unchanged.
- The REQ-031 keyed-activation test now uses a synthetic configuration fixture
  instead of the shipped Brave entry.

## 2026.11.05 — Structured response contract

- Every tool now declares a machine-readable output schema and returns its
  `[OK]`/`[ERROR]` envelope as `structuredContent` beside the text, so Code
  Mode reads objects instead of parsing prefixed strings. (REQ-001)
- `fetch_page` accepts `raw`, returning the page text directly with the
  envelope metadata in the structured object; an array, crawl, or extract
  request with `raw` is an invalid-input error. (REQ-021j)
- Question-mode fetch reports `passages_returned` and a deterministic
  `match_quality` band (strong, moderate, weak, none) derived from the top
  passage score. (REQ-021b)
- Batch responses now make each input self-describing with its URL, serving
  provider, status, retained passages, passage count, and truncation state.
  (REQ-021k, REQ-020i)
- Notice-bearing responses keep pretty-printed JSON instead of collapsing to
  one line.
- The ROADMAP "Structured response contract" item is complete and removed.

## 2026.11.05 — Provider resilience

- Brave ships enabled, so a keyed install gains a second general-web index
  without hand-editing `config.json`; a keyless install is unchanged because
  the chain still drops keyed providers whose credential is absent. (REQ-031)
- Fallback-chain exhaustion now reports a real `retry_after_ms` derived from
  the active cooldown, including after a bot challenge, and names each
  cooling-down provider. When nothing is cooling down the field is omitted
  rather than reported as `0`. (REQ-038)
- Every provider-attributable error remediation names
  `inspect_providers action=health`, and structured-metadata extraction now
  distinguishes a paywall or anti-bot block from a connectivity failure
  instead of always blaming the network. (REQ-002, REQ-021h)
- A batch request now converts a thrown element into a per-input error and
  returns its successful siblings; only a batch where every element fails
  returns an error. (REQ-020i)
- The ROADMAP "Provider resilience" item is complete and removed.

## 2026.11.05 — Batch response fidelity

- `fetch_page` in array mode now preserves each item's ranked passages, top
  score, note, extraction mode, and truncation state, and every merged result
  names the renderer that served it. Per-query metadata now reports the top
  score, passage count, extraction mode, and the error for a failed URL.
  (REQ-021, REQ-021b)

## 2026.11.05 — Observability, config, and source quality

- Every tool invocation and outbound provider attempt now emits a fixed-shape
  operational record — name, outcome, elapsed time — to stderr by default, or
  to an owner-only rotating file when `output.call_log` is `file`. Records
  carry no query, URL, or content. (REQ-111a)
- `inspect_providers action=spec` reports a bounded session summary with
  per-provider HTTP calls, errors, average latency, attempt outcomes, and any
  active cooldowns; a successful response carries a `provider_cooldown` notice
  while a provider is held off after a rate limit. (REQ-111a)
- Research passage defaults increase to 250 words and six passages, so
  question-mode reads return usable research windows instead of one short
  snippet per URL. DuckDuckGo throttling adds an 800 ms jitter and a 0.25
  requests/second base rate to make the six-query burst failure less likely.
  (REQ-030)
- Search ordering gains a configurable source-quality term: primary-source
  suffixes and trusted domains rank higher, configured low-quality domains
  rank lower, and a domain blocklist removes matching hosts. The response
  reports `meta.blocked_count`, including the sum across a batch. (REQ-020h)
- The ROADMAP "Observability, config, and source quality" item is complete and
  removed.

## 2026.11.05 — Skill pipeline alignment

- Every workflow shape now ends with the full report tail — write,
  redraft-check, validate, polish, translate, revalidate, archive, cite — so
  Deep-Dive, Competitive Evaluation, Literature Review, Monitoring/Delta,
  Adversarial/Red-Team, and Vetting no longer stop at their analysis artifact
  and ship an unvalidated, unarchived report. (REQ-051, REQ-120)
- The main EXTRACT step names `search_web (deep)` for a one-call
  search-and-read and `search_web (research)` for the multi-variant fan-out,
  matching the shape definitions. (REQ-051)
- `corroboration.md` distinguishes discrete claims (verdict-checkable) from
  interpretive theses (decomposed into premises; the thesis is recorded as a
  manifest assumption), and states that rhetorical quantities are still
  discrete claims. (REQ-051, REQ-115)
- `validate-spec` now fails when a shape's own pipeline paragraph omits a tail
  phase or when the pipeline diagram drops the shared report-tail node, closing
  the gap where a shape could lose its validate/archive steps undetected.
  (REQ-120)
- The ROADMAP "Skill pipeline alignment" item is complete and removed. Its
  source-grade bullet was already satisfied by the Admiralty A–F / 1–6
  reliability and credibility grades in `confidence.md`, the Source Register
  columns, the validator, and the `bad-register-grades` fixture; no second
  scale was added (REQ-115).

## 2026.11.05 — Structured facts and fetch fallbacks

- Measurable-attribute queries (attendance, population, percentage, date) now
  classify as `structured_fact` even when a title-plus-year token also reads as
  an author–year citation, and `search_web` returns a sourced `facts` entry
  resolved from a Wikidata claim, then a Wikipedia infobox or table, before
  prose. A missing or ambiguous value is reported as such and is never
  computed. (REQ-021i)
- `fetch_page` classifies every renderer failure as a paywall, an anti-bot
  gate, a missing page, a rate limit, or a network failure, and reports
  `access_blocked` (with cause) or `network_error` instead of one generic
  exhaustion error. (REQ-002, REQ-021h)
- A failed page with a DOI falls back to Crossref metadata, then an open-access
  copy, then an Internet Archive snapshot; a metadata-only result says so and
  preserves the original URL. The response reports `meta.fallback_kind`.
  (REQ-021h)
- `fetch_page` on a `file://` or other non-http(s) URL now returns
  `invalid_input` naming the read tool instead of suggesting that the caller
  disable the private-network guard. (REQ-021h)
- The ROADMAP "Structured facts and fetch fallbacks" item is complete and
  removed.

## 2026.11.05 — Intent routing

- `search_web` classification now matches whole words instead of substrings, so
  `city`/`date`/`old` no longer fire inside unrelated words, and signals are
  scored with specificity instead of first-match-wins ordering (`research`
  inside "research paper" no longer shadows `academic`). (REQ-020a)
- Scholarly signals: a DOI, an author–year citation, a journal phrase, or a
  cited work title (a name followed by a multi-word quoted title) classify as
  `academic`; a confidence floor keeps one generic token on the `general_web`
  chain, and a semantic-only match can no longer select a place, fact, filing,
  definition, or code chain. The "Promoter's Chair" session's biography query
  that exhausted the location chain now routes `academic`. (REQ-020a)
- New `task_type` parameter on `search_web` forces a dispatch chain without
  reclassifying, and every success envelope reports `meta.task_type`. This
  replaces hard-coding a provider slug to reach the scholarly corpus.
  (REQ-020, REQ-020a)
- The ROADMAP "Intent routing" item is complete and removed.

## 2026.11.05 — Draft verification loop

- `verify_claims` now accepts a `claims` list beside the single `query`, seeds
  each claim verbatim (a claim containing "and" is no longer split), returns one
  finding per claim in caller order with `claim_index`, keeps an unsourced
  claim as an explicit `unverified` row instead of dropping it, collapses
  duplicates with a count, and shares one iteration limit and one HTTP-call
  budget across the batch, bounded by the new `corroboration.max_batch_claims`.
  Supplying both inputs is rejected as invalid input. (REQ-026, REQ-026g)
- Each corroborating source reports a `span` locating the sentence in its
  snippet that supports the claim and an advisory `modality` — `asserted`,
  `reported`, or `speculative` — with the matched marker. Modality never changes
  confidence, verdict, or family count. (REQ-026h)
- The report contract gains `modality` and `attribution` on a manifest claim;
  `validate-report` fails when a non-asserted claim declares no attribution or
  the attribution does not appear in the body, so a hedged source can no longer
  be graded to a flat assertion. Two modality fixtures prove the gate. (REQ-116)
- The skill's `REDRAFT-CHECK` phase is now the FACT-CHECK DRAFT step: extract
  the draft's claims, verify them in one batch call, fix what the evidence does
  not support, re-check once, and carry modality and attribution into the
  manifest. The G3 artifact check asserts the wording. (REQ-120)
- The ROADMAP "Draft verification loop" item is complete and removed.

## 2026.11.04 — Citation stack conformance

- `get_citations` now walks the configured `academic` dispatch chain instead of
  a hardcoded arXiv/Semantic Scholar pair, reports per-provider status in
  `meta.providers`, dedupes references by DOI with a title fallback, and
  returns `all_providers_exhausted` with per-provider detail (or a named
  zero-result diagnostic when providers answered empty) rather than a silent
  empty `[OK]`. (REQ-027, REQ-027a)
- Crossref ships as a keyless `free_http` academic provider on the academic
  chain, supplying DOI metadata and reference records for both citations and
  `search_web`. (REQ-020)
- Normalized scholarly results carry DOI, authors, venue, abstract, and
  citation count when the serving provider supplies them; OpenAlex rebuilds
  its inverted-index abstract and exposes citation counts, and Semantic
  Scholar, Europe PMC, and arXiv map authors, venue, and DOI. (REQ-003)
- The Arena now exercises the aggregated citation path with fixtures for
  Semantic Scholar, OpenAlex, Europe PMC, and Crossref, including a
  cross-provider DOI duplicate.

## 2026.11.04 — Optional keys and single-source contracts

- Providers with optional keys — Semantic Scholar, Stack Exchange, and GitHub —
  can be used without an API key and now stay in the claim-verification pool
  when no key is set; previously the corroboration loop dropped them silently
  while search still used them. CORE is documented as needing a free key rather
  than none, so setup instructions match what the server asks for. (REQ-011)
- Language-restricted searches route and report through one contract: operators
  are reported as ignored when unsupported, while language routing and its
  ignored-language notice are owned by the multilingual requirement, so the two
  behaviors cannot drift or double-report. (REQ-124, REQ-128)
- Knowledge-base collection scoping resolves from the tool argument, then the
  environment, then the configured default, with no separate literal fallback
  promised; the knowledge-base configuration contract also no longer asks for a
  storage-backend selector the server does not expose. (REQ-065, REQ-067)
- The corroboration confidence ladder now documents its top tier as five or more
  independent sources — what `verify_claims` computes — instead of adding a
  primary-source condition the server never tested. (REQ-026)
- Tool-definition quality requirements reference the single quality and naming
  contracts rather than restating them, so the bar and the naming rule cannot
  drift apart. (REQ-092)
- Report export (JSON and CSV alongside HTML) is listed with the other
  client-artifact requirements, so its documentation and verification gate
  agree. (REQ-126)
- The release pipeline derives the tag version from `package.json` after the
  sync step instead of a startup snapshot, so a mid-run version bump can no
  longer relabel an old tag onto new code (the 2026-11-04 run moved
  `v2026.10.28` onto a 2026.11.04 commit). A tag that is named for the current
  version but carries different code is refused rather than force-moved, and
  the readiness report prints the version actually being shipped.
- Pipeline timings survive a resume instead of overwriting the interrupted
  run's numbers, gate and push/commit time is recorded alongside the AI steps,
  and the summary reports wall time since the run started next to the sum of
  steps — the 2026-11-04 summary showed 677 s for a run that took 1580 s.
- A failed mirror push now fails the release instead of warning: npm and the
  MCP Registry publish from the mirror's CI, so the pipeline previously printed
  COMPLETE after a push that published nothing. Branch and tag travel in one
  push per remote, and a full `npm run check` on the shipping tree lets the
  pre-push hook skip its duplicate run for that exact commit (`--no-mirror`
  opts out of the mirror deliberately).
- The sync step runs its gate suite once instead of twice, and provider-auth
  regeneration is verified against the pre-read-through snapshot so the drift
  check can actually fire instead of always reporting "no drift".
- The read-through writes its summary after the counts are final, and a
  summary/token disagreement now gets one bounded reconcile turn instead of
  discarding the step (the 2026-11-04 run lost ~20 minutes that way). Repairs
  emit machine-readable dispositions and the follow-up review verifies only
  those findings rather than re-reading the whole specification; repair turns
  run on the light agent unless `PIPELINE_REPAIR_AGENT` overrides it.
- `--from=<step> --commit` can publish a repaired run without re-running the
  whole pipeline, while `--to` still never publishes. The pipeline's cleanup
  no longer kills unrelated jobs of the invoking shell, and a failed free-port
  probe is reported instead of silently borrowing port 4096.

## 2026.10.28 — Harnesses on opencode v2, and a gate for removed CLI flags

- The skill, research, and debate-club harnesses run on opencode v2 again. They
  connect with `--server` (v2 removed `run --attach`), start a backend whose
  password they generate and export, pick a free port per run, and only reuse
  an existing server when `OPENCODE_REUSE_SERVE=1` names one they can
  authenticate against. The skill evaluator no longer falls back to an
  arbitrary local server when grading.
- The Lab's tool-usage audit now sees Code Mode invocations: MCP calls made
  inside `execute` as `tools.<server>.<tool>` count toward `uses_infobroker`
  and coverage, so a run that used Infobroker no longer scores as untouched.
  Repo-mode runs also fail as an infrastructure error, rather than a scenario
  failure, when no Infobroker call was observed at all.
- The Lab records its MCP target from `opencode debug config` instead of
  `opencode mcp list`, which is daemon-backed and reported "No MCP servers
  configured" for directories whose runs did receive the server's tools.
- `check-script-discipline` rejects `opencode run --attach` in shell entry
  points and `scripts/**/*.mjs`, and its `bash -n` sweep now covers
  `debate-club/scripts/*.sh`. The rule is unit-tested rather than backed by a
  permanently-broken fixture.

## 2026.10.28 — KB resilience: startup, encryption transitions, model reconciliation

- A corrupt knowledge-base metadata value or an unusable storage path can no
  longer crash the server at startup. `initKb` is an error boundary that reports
  a lock error per REQ-085; a corrupt metadata index is preserved as a backup
  (ciphertext for an encrypted store) and rebuilt from the stored chunks, with a
  status event per REQ-108. (CR-1, CR-2)
- Encryption enable/disable/rekey now decode every row before writing anything,
  abort on an undecodable chunk instead of silently dropping it, restore the
  in-memory key state when a transition fails, and self-verify the new key before
  reporting success. (REQ-086, CR-5)
- Restored load-time embedding-model reconciliation (DECISIONS.md D-031/D-033):
  a store whose recorded model, vector width, or fitted basis does not match the
  configured model is re-embedded at init and the reconciliation is recorded as a
  status event. Re-embedding streams in bounded batches. (REQ-082, REQ-103, CR-3)
- Report deduplication now collects stored report identities in one pass instead
  of rescanning the whole store per report; a 2,000-chunk store's 60th report
  ingest drops from ~4.3 s to well under a second. (REQ-072, CR-4)
- Replacing a source URL now subtracts the removed chunks' contribution from the
  fitted-model statistics, so `docCount`/`idf` no longer drift upward on every
  re-ingest. (REQ-072, CR-7)
- `generate_key` refuses an existing key-file path instead of overwriting the only
  copy of a key, and the tool returns a structured `invalid_input` error. (REQ-060g,
  CR-6)
- Regression coverage: corrupt metadata/init recovery, reseal atomicity, model
  reconciliation (both directions and a legacy store), one-pass dedupe, idf drift,
  and key-file refusal.

## 2026.10.28 — Chunking and numeric config cannot crash the server

- The knowledge-base chunker can no longer loop forever or drop documents when
  `kb.chunk_overlap` is close to `kb.chunk_size`. The effective overlap is
  capped at half a chunk, the window is forced to advance, a non-finite
  `chunk_size` falls back to one full-document chunk, and configuration now
  rejects an overlap at or above half the chunk size with the exact corrected
  value in the message. (REQ-067, issue #1)
- Numeric configuration is now required to be finite. JSON can express
  `Infinity` through an overflowing literal such as `1e999`, and the previous
  lower-bound checks let it through: `providers.<slug>.timeout` collapsed to a
  1 ms timeout in Node, `retry_count` pre-allocated without bound, an unbounded
  redirect count looped, and the maintenance interval churned every
  millisecond. Timer-derived values also carry 32-bit-delay caps, and the
  previously unvalidated retry, corroboration, output-size, cache-age, and
  expiry fields are now validated. (REQ-010, REQ-067)
- An invalid user configuration layer now reports the user file's path in the
  REQ-113 startup remediation so the offending values can be fixed without
  guessing which file to edit.

## 2026.10.28 — Search contract pinned, config obligations stated

- The `search_web` parameter contract is now verified against the live tool
  schema, so a parameter or default that drifts from the specification fails
  the test suite instead of shipping unnoticed. The contract also names the
  `analyze` mode — already implemented, but missing from the specification's
  list of parameters, the same gap that previously let `expand`, `deep`, and
  `fresh` fall out of sync. (REQ-020)
- Provider configuration is now stated as an obligation throughout: the
  sentence covering each provider's tier, auth, rate limits, and priority uses
  the same normative language as its neighbours instead of an implied
  statement. (REQ-010)
- Specification prose swept for grammar, consistency, and traceability: one
  agreement error fixed in the terminology table, two requirement titles
  normalised to the title-case convention used elsewhere, and a stale
  parameter list brought back in line with the tool it describes.
- Quota-state tests now run against an isolated temporary file selected by
  `INFOBROKER_QUOTA_STATE`, the seam key-pool state already uses. The suite
  previously wrote to the fixed `$TMPDIR/infobroker/quota.json` without
  creating its directory, so it passed only when another test happened to
  create that directory first and failed on a clean CI runner. The state path
  is now resolved lazily and its directory is created on first use.

## 2026.10.28 — Review remediation

- Citation snapshots now report their basis: a `verify_claims` excerpt is
  stored as a snippet snapshot under `<url>#snippet` with
  `snapshot_basis: "snippet"`, while a fetched document keeps the live URL and
  document basis. Report receipts no longer treat a snippet as a cached
  document, and snapshot text is policy-gated before storage and bounded by
  UTF-8 bytes with a `snapshot_truncated` flag. (REQ-122)
- `--run-id` and a caller-supplied `PIPELINE_RUN_DIR` now resume from their
  journal exactly like `--resume`; previously they re-ran completed steps
  against an already-dirty tree.
- A dry run no longer prunes prior run logs, the readiness report reports the
  current commit only when this run committed, and the pipeline version is
  resolved from the project directory rather than the caller's working
  directory.
- Whole-tree staging gains a deny-list backstop for `config.local.json`,
  environment files, and key material.
- Obsolete user-config keys raise one `action_required` notice instead of two,
  and the startup drift warning now names them.
- A transient update-check failure is cached for one hour instead of a day.
- The watchlist runner rejects ids that could escape its output directory and
  drops the never-populated `changed` delta field.
- `markdownlint-cli` is bumped to 0.50.0, removing the moderate `smol-toml`
  advisories; four low-severity `katex` advisories remain below the audit gate.

## 2026.10.26 — Repository hygiene

- Ignore rules now cover build artifacts (`*.tsbuildinfo`, `coverage/`,
  `*.tgz`), editor/OS noise, environment files, and SQLite sidecars, so local
  runs no longer surface as untracked files.
- The opencode plugin dependency is pinned with a committed
  `.opencode/package.json` and lockfile, making contributor tooling
  reproducible.

## 2026.10.26 — Push pipeline: fix, report, then ask before publishing

- The default pipeline now finishes the work, repairs bounded gate failures,
  commits locally, prints a readiness report, and only then asks whether to
  push. `--yes` pre-approves for unattended runs; declining leaves the commit
  local and exits 0.
- A non-interactive run without `--yes` stops with exit 1 instead of
  publishing or silently skipping the push.
- Every failing gate goes through the same bounded repair loop
  (`PIPELINE_FIX_ATTEMPTS`, default 2) with `fix-gate.md`; read-through high
  findings use `fix-high.md` plus a re-review. Exhausted budgets stop for human
  attention, and destructive git fixes, secret matches, divergence, and
  non-ancestor tags are never auto-resolved.
- The readiness report lists per-step status, repair attempts, scan findings,
  fixture staleness, commit SHA, diff size, and the run directory.
- The completion banner is generated from recorded step status instead of
  unconditional claims.

## 2026.10.26 — Push-pipeline hardening

- The release pipeline stages the whole tree with a deny-list and a
  fail-closed leftover check. Tracked paths the old hardcoded allowlist
  omitted — `test-fixtures/`, `DECISIONS.md`, `ROADMAP.md`, `bin/`,
  `.githooks/` — can no longer be silently dropped from a release.
- `--resume` now continues the newest run recorded for the current repo and
  branch, accepts the dirty tree an interrupted run left behind, and refuses
  only when HEAD or the branch has moved. `--run-id` (or `PIPELINE_RUN_DIR`)
  pins a specific run directory. Old run directories are pruned.
- Push, tag, mirror, and divergence checks use the current branch instead of a
  hardcoded `main`.
- Secret scanning reports `path:line` with a pattern label and never prints or
  logs the matched value.
- Bounded `--from`/`--to` runs are testing-only: they force `--no-commit` and
  `--no-push`, so a partial pipeline cannot commit or publish.
- Pre-flight requires `git` and `npm`, and only requires `opencode`/`curl`
  when AI steps can run (not under `--dry-run`).
- Scan summaries accept an integer `findings` count or an array; a missing,
  malformed, or incomplete AI summary fails the step instead of degrading to
  `?`. Read-through re-checks gate-relevant paths, not only `infobroker.md`.
- `--parallel` is a deprecated no-op: provider auth is generated before the
  read-through, removing a working-tree race.
- Unexpected command failures exit 2; gate failures still exit 1.

## 2026.10.26 — Wave 3: analysis aids, multilingual collection, privacy posture, retrieval benchmark

- The npm package now ships `config.json`, `skills/`, and `instructions/`, and
  resolves its default configuration relative to the installed package, so
  `npx infobroker` starts without a config path. User overrides resolve from
  `INFOBROKER_CONFIG_LOCAL`, an existing sibling layer, or
  `$XDG_CONFIG_HOME/infobroker/config.local.json`. (REQ-010)
- `server.json` declares the keyed and self-hosted provider environment
  variables for registry clients, and a new `check-pack` gate packs the
  tarball and runs an MCP handshake from an empty directory. (REQ-011)

- `search_web (analyze)` now attaches in-process topics, entity mentions,
  semantic clusters, and a dated timeline derived from the returned results,
  with no extra outbound request. Empty result sets omit analysis rather than
  fabricating it. (REQ-127)
- Tokenization is Unicode-aware across Cyrillic, Arabic, Greek, Hebrew, and
  CJK; scripts without word separators use character bigrams. ASCII token
  output is unchanged, so existing English vectors remain comparable.
  `search_web` now prefers providers that honor a requested language, and
  Wikidata, GDELT, and SearXNG pass the language through. (REQ-128)
- Every provider now has a derived privacy posture (query forwarding,
  retention, account requirement, resale), exposed by `inspect_providers` and
  generated into `skills/infobroker/references/provider-privacy.md` with a
  staleness gate. Unestablished fields are reported as unknown. (REQ-129)
- A deterministic retrieval-quality benchmark runs committed raw results
  through the real reconciliation path and scores precision, recall, MRR, and
  nDCG against a recorded baseline, separately from the confidence-calibration
  gold set. (REQ-130)
- Knowledge-base search gained an in-memory, capacity-bounded prefilter over
  stored lexical embeddings. It is sound for the signed-hash model, needs no
  data migration, works on encrypted stores, and cut production search latency
  from 2.7 s to 0.28 s plaintext (10×) and 3.7 s to 0.35 s encrypted (11×).
  A read-only `benchmark-kb` script records the measurement. (REQ-108, REQ-060a)
- Removed the legacy JSON knowledge-base backend and the `kb.store_backend`
  option. A legacy `vector-store.json` still migrates automatically on first
  open; the config key is dropped by an explicit layer migration with a
  notice. There is no backend rollback; recover with a key backup or rekey.
  (REQ-105, REQ-109, REQ-060h)
- Fixed encrypted first-open migration deleting its own legacy source before
  the archive rename. The migration source is now protected until the database
  commit, encrypted opens sweep leftover plaintext archives, and the reported
  event matches what happened. (REQ-084, REQ-085)

## 2026.10.26 — Corroboration trust: source families, snapshots, calibration

- `verify_claims` now counts independent source families rather than
  registrable domains alone. Republished wire copy and mirrors collapse into
  one family, findings report `family_count`, and the similarity threshold is
  configurable. (REQ-121)
- Cited sources are copied into the knowledge base as retrievable, hashed
  snapshots with an evergreen freshness tier and a bounded per-finding count.
  Verification snapshots the text it already holds; deep reading snapshots the
  page it already fetched and records the content hash and retrieval time, so
  no extra outbound request is made. Snapshot failures never change
  confidence, verdict, or the response. (REQ-122)
- A configurable secondary-only confidence cap and an offline calibration
  harness (Brier score, reliability curve) make the confidence ladder
  measurable before any renumbering. (REQ-123)
- `validate-report` warns on Source Register rows that are never cited and on
  Key Findings sections with no resolved citation, without changing the
  existing error contract. (REQ-118)
- `monitor-watchlist` selects due topics, runs `verify_claims` through the
  local MCP server, and writes a per-topic claim delta; scheduling stays with
  cron/CI and `--dry-run` is offline. (REQ-125)
- `render-report` exports a validated report as JSON (manifest, sections,
  sources, claims) or CSV (Source Register, claims), with `--claims-out` for a
  claims sidecar; HTML remains the default. (REQ-126)
- `search_web` accepts `site:`, `filetype:`, quoted-phrase, and exclusion
  operators plus a preferred language; unsupported operators and languages are
  reported in `meta.ignored_operators`/`meta.ignored_params`. (REQ-124)
- The corroboration provenance record now names the effective configuration
  hash and each source's retrieval time, content hash, source family, and
  provider. (REQ-026d)

## 2026.10.26 — Report contract hardening

- Skill-audit results are keyed by manifest path, so two manifests that
  exercise the same skill no longer overwrite each other; the report-mode
  audit prompt moves to a reusable Markdown template. Appendix B adds the
  gate-observable condition convention.
- The report manifest now requires shape, claims, and an as-of date; the gate
  rejects catalog-external shape and audience values, a misplaced manifest,
  an invalid handling classification, and a later revision without
  `supersedes`. (REQ-114, REQ-118)
- Reports are shape-aware: each workflow shape's output block is gated, every
  finding carries a confidence label and a resolved citation, and the Source
  Register requires reliability, credibility, primacy, interests, publication
  and access dates, and a durable citation identifier when one exists.
  (REQ-118, REQ-119)
- One canonical pipeline order now governs the orchestrator, workflow
  references, and the pipeline map; drafting is followed by a redraft check,
  validation, polish, translation, and a final revalidation. (REQ-120)
- `validate-report` reports readability as an advisory warning and the
  confidence reference adds an informational GRADE mapping. (REQ-115)
- The skill audit harness can require a written output artifact and gate it
  through `validate-report`; a report-mode audit manifest now exercises the
  full writing path. (REQ-116, REQ-120)

## 2026.10.26 — Reporting and analysis uplift

- Report receipts accept optional report-level metadata (shape, audience,
  methodology, assumptions, alternatives, gaps) and per-claim verdict,
  confidence, and likelihood fields, stored in the canonical manifest and
  covered by its digest. Version-1 manifests without the new fields still
  verify. `verify_report` reports the metadata, revision chain, report age, and
  a staleness flag derived from the report's freshness tier. (REQ-110,
  REQ-060b, REQ-060i, REQ-083)
- Reports carry a `report-manifest` block and a graded Source Register. A
  shared `confidence.md` fixes one confidence scale, one calibrated likelihood
  lexicon, and independent Admiralty source grades; the report skeleton adds
  Assumptions and Analysis of Alternatives, and each shape gains manifest
  fields, PRISMA-style screening counts, audience profiles, and refined
  fact-check verdicts. (REQ-114, REQ-115, REQ-051, REQ-052, REQ-053, REQ-088)
- `scripts/validate-report.ts` checks required sections, manifest values,
  `[S#]` resolution, and Source Register URLs; `npm run check-report-fixtures`
  proves the validator against good and defect fixtures. (REQ-116)
- Monitoring runs baseline a receipt-bearing report, revalidate it with
  `verify_report` before comparing, and publish a delta revision that records
  `supersedes`. Drift and unverifiable sources are reported rather than folded
  into "unchanged". (REQ-117)
- `render-report` turns a validated report into a self-contained HTML
  document, and `monitor-delta` compares two report manifests offline into
  new, changed, and removed claims and sources. Scheduling remains client-side:
  a cron or CI job invokes the pipeline and archives each delta revision.

## 2026.10.22 — State-health notices, safe startup, and update discovery

- Successful tool responses now carry a bounded top-level `notices` array when
  actionable local state exists: user-config drift, pending migrations,
  backend-limited features, or an available update. Clean responses are
  byte-identical. `inspect_providers` action `spec` reports the same state as
  `state_health`, and startup diagnostics plus MCP initialization instructions
  carry the summary. (REQ-111, REQ-079)
- An invalid user configuration no longer prevents startup: the server runs on
  shipped defaults, leaves the layer untouched, and reports the validation
  error. `state.auto_migrate_config` can apply registered user-layer
  migrations at startup after validating the merged result and writing a
  backup. (REQ-113, REQ-105)
- `state.update_check` (off by default) enables a cached, non-blocking
  comparison against the latest published npm version. It reports
  available/current/unavailable and never downloads or applies an update.
  (REQ-112)

## 2026.10.22 — Report verification receipts

- Report ingest accepts an optional receipt: claims, sources, retrieval times,
  grades, and server-computed content and source hashes. `manage_kb` action
  `verify_report` rechecks a stored receipt against the cached report and its
  sources without network access and reports verified, drift, incomplete, or
  unverifiable. (REQ-110, REQ-060i, REQ-060b)
- Receipt rows are sealed at rest and re-sealed when encryption is enabled,
  disabled, or rekeyed. A disk-only report cannot carry a receipt.
- Report ingest validates a receipt before writing the report and rejects
  source snippets over 2,000 characters, so a rejected receipt leaves no
  partial report.

## 2026.10.22 — Claim ledger for verified claims

- `verify_claims` now persists each finding as a claim record linked to the
  sources that supported it, with the time each source was retrieved, so a
  re-verification updates the claim in place instead of repeating work.
  `manage_kb` action `claims` reads the ledger newest-first, filtered by claim
  text or source URL. (REQ-109, REQ-060h)
- Claim rows are sealed at rest and re-sealed when encryption is enabled,
  disabled, or rekeyed; the legacy JSON store reports the ledger as
  unsupported.
- Claim reads stream only up to the scan bound instead of materializing the
  whole ledger, and the tool parameter descriptions now name the claim and
  receipt filters.

## 2026.10.22 — Dependency gate: lockfile remediation

- Development and test installs now resolve `zod 4.6.7` and `undici 7.30.1`,
  clearing the three high advisories that failed the audit gate. The manifest
  is unchanged, so there is no API or runtime behavior change. (REQ-101)
- The remaining low and moderate advisories are in the `markdownlint-cli 0.49`
  dependency chain and stay deferred; clearing them requires the breaking
  `0.50` bump.

## 2026.10.22 — Session-log audit: input, URL, fetch, deep, and corroboration fixes

- Batch inputs that arrive as a JSON-encoded array string are coerced instead
  of being searched/fetched literally; malformed URL batches return
  `invalid_input` rather than a false `network_target_refused`.
  (`src/batch.ts`, `src/index.ts`)
- Search-result URLs are made absolute at the normalizer boundary, which
  repairs deep reading (it filtered on `^https?://`), citations, and KB URL
  keys. Wikipedia results no longer lose their `snippet` to the field override.
  (`src/normalizer.ts`, `src/providers/duckduckgo.ts`)
- `native_fetch` content is converted from HTML to text before ranking,
  auto-indexing, or truncation; known hosts route to their structured renderer
  first. `fetch_page` reads a fresh KB copy before an outbound call
  (REQ-021g) and `max_passages` defaults to 5.
  (`src/lib/html.ts`, `src/index.ts`, `src/fetch-cache.ts`, `config.json`)
- `deep`/`research` no longer silently skip enrichment when the KB-first
  shortcut fires; empty searches carry `meta.no_results`.
- `verify_claims` seeds one finding per caller claim and attributes sources to
  it; page titles no longer become findings. Concurrency is preserved and
  unreferenced claims are omitted. (`src/corroborate.ts`, §8.1)
- Throttling serializes a concurrent burst per provider instead of letting all
  callers read the same `lastCall`; rate-limit errors report `retry_after_ms`.
  (`src/rate-limiter.ts`, `src/index.ts`)
- Report ingest reports `created|replaced`; quota state comparison is
  key-order-insensitive; `inspect_providers spec` reports per-tool call counts.
  (`src/index.ts`, `src/quota.ts`)
- Added `scripts/audit-session-logs.ts` (informational) and wired the existing
  `version-sync` check into `npm run check`.
- Tool registrations pass through an instrumented seam (`instrumentTool`) so
  `inspect_providers spec` reports per-tool p50/p95 latencies; the spec and
  README surface parsers accept the instrumented registration form.
- GitHub uses its keyless repository search when no token is configured
  (`/search/code` requires auth); GitHub and Stack Exchange are marked
  `auth_optional`, so `inspect_providers` no longer reports them inactive.
  (`src/providers/github.ts`, `config.json`, `provider-auth.md`)
- Debate-club Arena now covers the stringified-array batch, Wikipedia
  snippets, native-HTML-to-text, and claim-seeded verification.
  (`debate-club/fixtures/index.json`, `debate-club/src/mcp-contract.test.ts`)
- Spec: REQ-020 gains `fresh`, new REQ-021g covers the fetch cache, and §8.1
  documents claim-seeded corroboration. (`infobroker.md`)
- Push pipeline: the read-through gate now requires a parseable
  `readthrough.json` whose counts agree with the closing `READTHROUGH` token;
  a missing, malformed, or contradictory summary fails the step instead of
  degrading to `?` and silently passing. (`scripts/push-pipeline.sh`,
  `scripts/pipeline/lib.sh`, `scripts/pipeline/prompts/readthrough.md`)
- Push pipeline: high-severity read-through findings now trigger one bounded
  repair pass under the full model followed by a fresh read-through; surviving
  high findings block the commit and push instead of warning and shipping.
  (`scripts/push-pipeline.sh`, `scripts/pipeline/prompts/fix-high.md`, AGENTS.md)
- Spec: define verbose output, state that hedging is configuration-gated
  (REQ-031), that the orchestrator escalates to gated analysis (REQ-051), and
  how a `renderer` value resolves (terminology). (`infobroker.md`)

## 2026.10.20 — KB: legacy retention, docs, and memory verification

- Retained the JSON backend as the one-release `kb.store_backend: "json"`
  escape hatch and recorded its removal, streaming LSA, and an
  encrypted-compatible prefilter on `ROADMAP.md`. D-058 records the engine,
  encryption, migration, and rollback decisions.
- Updated the AGENTS layer map, the shipped-KB gate (shared artifact
  predicates), `.gitignore`, and the README/spec store descriptions.
- Verification: a 470 MB synthetic store (6,000 chunks x 4,096 dims) served
  `search`, `list`, `get`, and `stats` under `--max-old-space-size=128`
  (20 MB heap used, 119 MB RSS, 3.5 s). A copy of the 513 MB legacy store
  migrated 50,806 chunks in 6.2 s with the original preserved. Search latency
  missed the 1 s target, so the encrypted-compatible prefilter is scheduled.

## 2026.10.20 — KB: SQLite default, automatic migration, row encryption

- `kb.store_backend` now defaults to `sqlite` (config.json). A legacy
  `vector-store.json` is migrated automatically and non-destructively; the
  original becomes `vector-store.json.migrated-<timestamp>`. Corruption uses
  the canonical `vector-store.corrupt-<timestamp>.json` backup and starts a
  fresh store (F10).
- Added per-row AES-256-GCM encryption for the SQLite store (one scrypt per
  open), with enable, disable, verify, and rekey. Enabling removes plaintext
  archives; rollback to the JSON backend is available only if encryption has
  never been enabled.
- Server-spawning gates and tests now run against an isolated temp config, so
  `npm run check` cannot open or migrate the user's real knowledge base.
- The runtime requirement is Node.js 24+ (`node:sqlite`).

## 2026.10.20 — KB: disk-backed SQLite backend (REQ-108)

- Added `src/kb-store.ts` (storage seam, canonical artifact predicates) and
  `src/kb-sqlite.ts` (row-per-chunk SQLite backend that streams search, list,
  get, and stats). The legacy JSON backend remains the default in this commit.
- Added optional `kb.store_backend` (`sqlite` | `json`) with config validation;
  existing KB tests are pinned to `json` so the later default flip is explicit.
- Registered REQ-108 (Knowledge Base Capacity) and its G1 test/coverage entry.

## 2026.10.20 — Routing gate covers every tool; strict audit; intermediate tokens

- `check-intent-citations` now fails when a registered tool has no citation, not
  only when an operation is uncovered; REQ-107 and the §9.4 gate description
  were updated. The instruction file now states the single-prefix registration
  and how a client namespace variant resolves.
- Skill audits gained `--checks-gating`: non-advisory content checks now fail
  an `--audit` run, and `checks.advisory` records an unreliable check with a
  reason without making the gate red. The new `check-skill-harness` gate runs
  the pure check evaluator and event-stream tests.
- The skill evaluator can scan all assistant messages
  (`scan: "all-assistant"`), so phase tokens emitted in intermediate messages
  are visible; both analysis-loop manifests use it. User/system/tool echo text
  can never satisfy a token.

## 2026.10.20 — Skill audit expanded to the remaining four skills

- Added `test-fixtures/skills/audit/{technical-writing,translation,infobroker,analysis-loop}.json`
  and `test-fixtures/skills/inputs/translation-audit.txt`, using the advisory
  `checks` schema for structure, placeholders, facts, and source URLs.
- `evaluate.mjs` grades up to 16,000 characters as head + tail instead of
  truncating at 6,000, and its Markdown normalization no longer strips
  underscores inside `{{placeholders}}`.
- Results: technical-writing, translation, and infobroker pass deterministic
  checks 3/3; analysis-loop passes content checks 3/3, with one run emitting
  phase tokens across intermediate messages (a final-text evaluator
  limitation, not a skill defect). No skill files were edited in this change.

## 2026.10.20 — Routing citation integrity gate (REQ-107)

- Added `src/intent-citations.ts` and `scripts/check-intent-citations.ts`: the
  client routing surface (`SKILL.md`, `journeys.md`, `workflows.md`,
  `decision-tree.md`, `instructions/search-preferences.md`) is validated against
  the live tool schema. Every tool, operation, and parameter citation must
  resolve; every declared operation must be cited at least once; a seeded stale
  citation fails the gate.
- Migrated the routing docs to canonical citations and documented the three
  previously uncited operations: `fetch_page (crawl)`,
  `fetch_page (detect_date)`, and `reload_config (migrate)`.
- Rewrote the instruction file's double-prefixed tool names to the
  server-registered single prefix. Accepted risk: the deployed client currently
  exposes `infobroker_infobroker_*`; the gate validates the server schema, not
  client namespace resolution.
- Added REQ-107 and wired `npm run check-intent-citations` into `npm run check`.
  No tool or runtime behavior changed.

## 2026.10.02 — Shape-aware report writing: methodology, inline citations, Deep-Dive block

- `skills/technical-writing/SKILL.md`: a request routed through an Infobroker
  workflow shape is now written as a research report against the shared
  skeleton plus that shape's block, not as generic API-reference or tutorial
  documentation. Standalone documentation requests keep the existing workflow.
- `skills/infobroker/references/report-template.md`: the shared skeleton gains
  `Methodology & Scope` (scope, searches and date, inclusion/exclusion,
  technique and fit rationale, limits); every factual claim now carries an
  inline `[S#]` marker resolving to the Source Register row that carries the
  URL; Deep-Dive gains a subtopic coverage matrix, theme synthesis,
  cross-subtopic contradictions, and open questions.
- `skills/infobroker/references/workflows.md` and `skills/infobroker/SKILL.md`:
  WRITE passes the routed shape, audience, and target length; CITE adopts the
  `[S#]` convention; Deep-Dive documents its output block.
- `skills/analysis-loop/SKILL.md`: the synthesis now states Methodology &
  Scope, and the Phase 2 reflexion gate checks it.

## 2026.10.02 — Skill audit wedge: advisory task-quality checks, memory-safe runs

- `test-skills.sh` gains `--audit` (run `test-fixtures/skills/audit/*.json`)
  and `--grade-model=<m>` (independent rubric grader), and snapshots each
  input to `input.pre.txt` before the run.
- `evaluate.mjs` now evaluates optional manifest `checks` — file change,
  required/forbidden substrings, preserved trap spans, required facts, and
  required markers — and reports them as advisory evidence. Token ordering
  still alone decides `status` and the script's exit code. Fact matching
  strips Markdown emphasis so “**three** providers” matches “three providers”.
- Added `test-fixtures/skills/audit/{proofreading,summarization}.json` and
  audit inputs covering seeded errors, trap spans, a contradiction, and
  numeric/entity preservation.
- `opencode-utils.sh` now uses `http://127.0.0.1:<port>` and bounds each
  readiness probe with `curl --max-time 2`; `localhost` resolving to `::1`
  while the server binds IPv4 could hang the harness.
- `npm audit fix` cleared the critical/high advisories that were failing
  `npm run check` (12 → 6 low/moderate dev-only findings).
  (`package-lock.json`)
- Operational note: each MCP server start loads the entire
  `vector-store.json` (currently 512 MB) into memory. Repeated audit runs
  must use an isolated empty KB (`kb.storage_path` override) and reuse one
  `opencode serve`, or the server RSS reaches ~2 GB per instance.
- `skills/proofreading/SKILL.md`: the workflow now starts with a baseline scan
  (regional spelling, register, deliberate fragments) and states that a
  consistent regional convention is authoritative. Addresses the audit
  finding where one of three runs Americanized a British document and
  expanded the deliberate fragment “Not a bug.”

## 2026.10.02 — Client instruction file trimmed to routing

- `instructions/search-preferences.md` is cut from 68 to 22 lines: it now
  carries only the always-on routing rules (skill selection, Infobroker over
  built-in tools, knowledge-base-first recall, report archival, citation).
  The report-refresh procedure and the per-tool cheat sheet are removed —
  both are duplicated in `skills/infobroker/SKILL.md` and
  `skills/infobroker/references/` and only load when needed.
- The incorrect claim that ingest `save_to` defaults to `manage_kb` is gone;
  it defaults to `kb` and accepts `kb`, `disk`, or `both`.
  (`instructions/search-preferences.md`)

## 2026.10.02 — Session-log audit: REQ-055 modal normalization, spec tree, pipeline logging

- REQ-055 now uses SHALL for its two obligations (was lowercase "must"), per
  Appendix B ("REQ bodies use SHALL for all obligations"). `validate-spec` gains
  a warning for lowercase `shall`/`must`/`should` in REQ bodies, so modal drift
  is surfaced mechanically instead of only by the AI read-through step.
  (`infobroker.md`, `scripts/validate-spec.ts`)
- §10.1 project tree now lists all twelve `skills/infobroker/references/` files,
  including the spec-mandated `provider-auth.md`, instead of four.
  (`infobroker.md`)
- `push-pipeline.sh` now writes a run log to `pipeline.log` even when no AI step
  runs: a startup header, a marker per step, and a fatal-failure line from
  `die()`. Previously a `--dry-run` or early failure left the log empty.
  (`scripts/pipeline/lib.sh`, `scripts/push-pipeline.sh`)
- The read-through prompt now directs the step to trust the mechanical gates
  (`validate-spec`, `validate-readme`, `npm test`, `check-gate-coverage`) and
  spend its effort on semantic staleness and prose the gates cannot see, instead
  of re-implementing gate checks with ad-hoc scripts.
  (`scripts/pipeline/prompts/readthrough.md`)

## 2026.10.02 — Push-pipeline hardening: true dry-run, race-free timings, shell syntax gate

- `scripts/push-pipeline.sh --dry-run` is now genuinely non-mutating: it runs the
  spec audit plus the deterministic scans and leaves the working tree clean. The
  previous apply-everything-but-don't-commit behavior moved to a new
  `--no-commit` flag, which prints the dirty files and a reset hint.
- `--from=<step>` / `--to=<step>` are validated against the step list; an unknown
  or reversed step range is rejected before any work runs, instead of silently
  running the whole pipeline (including commit/push).
- Per-step wall times are written as one file each under `timings/` rather than
  merged into a shared `timings.json`, so the two concurrent `--scan-ai`
  subshells can no longer clobber each other's read-modify-write.
  (`scripts/pipeline/lib.sh`)
- Deterministic scan failures and unparseable summaries are now surfaced as
  warnings instead of silently yielding `?` findings; the fixture-refresh cadence
  report is parsed and shown in the final summary.
- `generate-auth` is no longer run twice under `--parallel` (the read-through
  prefetch is reused by the auth step); gate output is captured to the run
  directory and tailed on failure instead of discarded; `curl` is a pre-flight
  requirement; the opencode backend now binds an OS-assigned free port instead of
  a fixed 4096; ANSI color is emitted only to a TTY (honoring `NO_COLOR`).
- `scripts/check-script-discipline.ts` now syntax-checks the repo's shell entry
  points (`scripts/**/*.sh`, `.githooks/*`) with `bash -n`, making the AGENTS.md
  Shell-discipline claim a real gate. (`AGENTS.md`)

## 2026.10.02 — Enforcement: claim-to-gate parity for README, spec, skills, and G1 coverage

- Added `scripts/check-gate-coverage.ts` (wired into `npm run check`): every REQ
  whose §9.5 manifest gate includes G1 must carry a test-file `@implements`
  citation or a recorded exemption. The initial pass found 31 uncited G1 REQs;
  they are now tagged, tested, or exempted with a rationale and a `ROADMAP.md`
  follow-up.
- `validate-readme` now enforces the README design limits that were previously
  advertised but unchecked: numeric claims (tools/providers/zero-config/skills),
  Hero ≤200 and North Star ≤100 words, §3 feature h3 ≤350 words, the tagline
  refrain count, the exactly-two-tables rule, per-feature blockquote prompt
  counts, and the `Last updated` date. Fixed the `Citations` demo (one prompt → two).
- Spec version parity: `infobroker.md` carries a `**Spec version:**` stamp equal
  to the package version; `validate-spec` and `validate-readme` reconcile the
  spec and the README's cited version against it. (`infobroker.md`, `README.md`,
  `scripts/validate-spec.ts`, `scripts/validate-readme.ts`)
- `validate-spec` now checks the AGENTS.md Gates table against the actual
  `npm run check` pipeline (it had omitted `check-tdqs`), verifies the REQ-053
  skill reference files and the pipeline Mermaid diagram, and requires the
  orchestrator's completion token to be an imperative emit instruction (REQ-051/052).
- Fixture refresh cadence is now mechanical: `test-fixtures/fixtures-meta.json`
  records each fixture's last-verified date, and `scripts/check-fixture-freshness.ts`
  reports fixtures past the 90-day cadence from the push pipeline (informational;
  not in the deterministic gate suite).
- Fixed a latent waiver-parser bug in `validate-spec`: a backticked `## Spec Waivers`
  cross-reference earlier in `DECISIONS.md` was matched before the real heading,
  sweeping decision-body REQ IDs into the waiver set and silencing uncited-REQ errors.
- Added focused tests: `src/normalizer.test.ts`, `src/http.test.ts`,
  `src/providers/index.test.ts`; extended `src/kb.test.ts` (search/ingest/delete/
  dedup/freshness) and tagged existing coverage in `chain`, `corroborate`,
  `deep-search`, `key-pool`, `config`, and `kb-encryption` tests, plus the
  debate-club Arena contract suite (inspect list/spec/health, token footprint).
- Burned down the G1 coverage exemptions: extracted the index-internal
  orchestration helpers into importable modules — `src/task-type.ts` (REQ-020a),
  `src/latency.ts` (REQ-036), `src/verbosity.ts` (REQ-079), and
  `src/research.ts` (REQ-020f) — each with a focused test, and removed the four
  exemptions from `scripts/check-gate-coverage.ts` (only the REQ-091 release-step
  exemption remains). `ROADMAP.md` returns to empty.

## 2026.10.02 — debate-club Lab feedback integrity: evidence-aware critic, explicit status, durable runs

- The Lab critic is now evidence-aware: it receives the scenario rubric and a
  bounded tool-call digest alongside the final answer, so `UNSOURCED` means
  "uncited" rather than "the critic could not see the evidence". (`debate-club/scripts/lab.sh`,
  `debate-club/scripts/critic.md`, `scripts/lib/event-stream.mjs`)
- Each Lab scenario result carries an explicit `critic_status`
  (`ok`/`empty`/`malformed`/`not-run`), the parsed `critic_verdict`, and the
  normalized Infobroker `tools` it called; `report.mjs` rolls those into
  coverage and a run whose scenarios lack a verdict or coverage exits non-zero
  as incomplete. The `critic.txt` verdict block (which sits at the tail) is no
  longer truncated away. (`debate-club/scripts/evaluate-lab.mjs`,
  `debate-club/scripts/report.mjs`, `debate-club/scripts/recommend.mjs`)
- Lab runs are copied to a durable user-scoped directory (`DEBATE_RUNS_DIR`,
  keep last `DEBATE_KEEP_RUNS`) with a `run-meta.json` provenance record (repo
  version/HEAD and the MCP target path exercised), so an ephemeral `.runs/` or
  a `git clean -fdx` cannot lose a run. (`debate-club/scripts/lab.sh`)
- Added `debate-club/src/evaluate-lab.test.ts`, an offline contract test for
  critic status/verdict parsing and tool-coverage normalization, run by
  `npm run test-debate-club`.

## 2026.10.02 — Roadmap burn-down: dependency audit fixed, harness-expectation gate added

- Cleared the two high-severity dependency advisories (`brace-expansion`,
  `undici`) and three moderates via a non-breaking `npm audit fix`, so `npm run
  check`'s `audit` step is green again. The remaining moderate (`js-yaml` via
  `markdownlint-cli`) requires a breaking downgrade and is left in place.
  (`package-lock.json`)
- Added `check-harness-expectations`, a gate that verifies every harness
  `tool_audit` key is registered with the behavior it encodes and recognized by
  its evaluator, so a stale or silently-ignored expectation fails a gate instead
  of a live run. Wired into `npm run check`. (`scripts/check-harness-expectations.ts`,
  `package.json`, `AGENTS.md`)

## 2026.10.02 — inspect_providers counts clarified; Lab feedback loop completed

- `inspect_providers` now reports `enabled_provider_count` and a spec-correct
  `active_provider_count` (assessed status per REQ-013) alongside
  `provider_count`, all excluding inline renderer fallbacks; the list action
  marks `native_fetch` as an inline fallback so the two views reconcile.
  (`src/index.ts`, `infobroker.md`)
- The debate-club Lab now runs the advisory critic pass over each final answer,
  records the MCP target it exercises (`mcp-target.txt`), and rolls its results
  into `report.json`/`recommendations.json`, so the feedback loop covers the
  Lab as well as the Arena. (`debate-club/`)

## 2026.10.02 — Harness gate cleanup: stale kb_before_search check removed

- Removed the obsolete `kb_before_search` hard gate from the live research
  and Lab evaluation harnesses. It demanded an explicit `manage_kb` search
  before `search_web`, which contradicts the documented automatic KB-first
  recall, so correct runs were scored as failures. (`scripts/test-research/`,
  `test-fixtures/research/`, `debate-club/`)
- Roadmap: a gate to catch harness expectations drifting from the behavior
  they encode, and dependency-audit remediation. (`ROADMAP.md`)

## 2026.10.02 — TDQS conformance: deterministic gate, REQ-106, and score-improvement pass

- `verify_claims` now emits the REQ-001 `{status, provider, results}` envelope,
  with the corroboration fields (`findings`, `agreement_map`, `synthesis`, …)
  preserved alongside it, instead of a bare result object — matching the other
  six tools. (`src/index.ts`)
- Added `debate-club/`, an evaluation harness that drives the real MCP server
  over stdio with every outbound request served from committed fixtures: a
  deterministic Arena contract suite across all seven tools (negative paths
  included), a live record/replay lane, telemetry → report → rule-based
  recommendations, and an agentic persona Lab (advisory). The Arena is wired
  into `npm run check` as `npm run test-debate-club`, and the push pipeline
  now stages `debate-club/`. (`debate-club/`, `package.json`,
  `scripts/push-pipeline.sh`, `AGENTS.md`)
- Adopted TDQS 1.2 as a normative standard. New REQ-106 requires the advertised
  tool surface to satisfy the standard's deterministic layer — non-empty
  descriptions distinct from name/title, a description per parameter, all four
  annotations, and no description/annotation contradiction — and to report
  per-tool context signals and shadow-candidate pairs. (`infobroker.md`)
- Added `scripts/check-tdqs.ts`, a gate over the live `tools/list` surface that
  computes TDQS context signals (invocation cost, schema description coverage,
  definition size, input hash), applies the hard gates, reports shadow
  candidates and annotation-contradiction candidates, and fails on structural
  violations. Wired into `npm run check` as `npm run check-tdqs`.
- Added `src/tdqs.ts` (deterministic engine) and `src/tdqs.test.ts`; the engine
  implements the spec's required-subtree traversal, invocation cost, `round1`
  score arithmetic, tiers, shadow prefilter, and server rollups.
- Added `scripts/tdqs-rubric.ts`, an opt-in informational runner for the
  Appendix A/B LLM rubric (network and model endpoint; not part of `npm run
  check`).
- `reload_config` gained a `patch` parameter (REQ-040): a partial configuration
  deep-merged into the user layer, with unknown-key rejection, a recoverable
  backup, and validate-before-write. Its `destructiveHint` is now true, since
  it writes config. (`src/config.ts`, `src/index.ts`)
- Applied the Glama TDQS evaluation feedback (server scored A 4.8, 2026-09-30):
  tightened the six sub-5.0 tool descriptions for Conciseness, added parameter
  semantics, and tied `manage_kb`'s `title`, `collection`, `source_type`, and
  `freshness_tier` parameters to their actions. (D-056)

## 2026.09.16 — Glama maintenance grade: GitHub Releases and community profile

- Every `v*` tag pushed to the GitHub mirror now creates a GitHub Release
  (`.github/workflows/release.yml`), idempotently guarded by `gh release view`
  so a force-moved tag re-runs safely. The maintenance score reads GitHub
  Releases, not git tags: the project had zero releases despite CalVer tags and
  npm publishes. Existing tags are backfilled with releases.
- Added the community-profile files: `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`
  (Contributor Covenant v2.1, enforcement via the canonical repository's
  private channel — no personal contact), `.github/ISSUE_TEMPLATE/config.yml`
  and `bug_report.yml`, and `.github/PULL_REQUEST_TEMPLATE.md`. Contributor
  links point at the canonical git.gay repository; GitHub remains a read-only
  mirror.
- The push pipeline now stages `.github/` and the new root files. It previously
  staged a fixed root-file list plus four directories, so the new workflow and
  templates would have been silently dropped from a push.
  (`scripts/push-pipeline.sh`)
- Version references bumped to 2026.09.16; the 2026.09.15 pipeline-fast entry
  ships in this release. (D-055)
- The publish workflow no longer races npm's read-side propagation: it waits
  for npm to serve the new version before publishing to the MCP Registry, and
  retries the registry publish with backoff. The MCP Registry gate is now
  independent of the npm gate, so a partial failure (npm published, registry
  failed) is recoverable by re-running instead of being skipped once npm
  caught up. Added a `workflow_dispatch` trigger for that manual heal.
  (`.github/workflows/publish.yml`)
- Added a weekly reconciliation workflow as a safety net: it compares the npm
  latest version against the MCP Registry and re-dispatches `publish.yml` when
  the registry is behind, so a missed or partial publish heals without a human
  reading a failure notification. (`.github/workflows/publish-reconcile.yml`)

## 2026.09.15 — Hide the pipeline-fast agent from the agent picker

- `pipeline-fast` is now declared `hidden: true` while keeping `mode: primary`,
  so it no longer appears in the TUI agent picker/Tab cycle but is still
  selected by `opencode run --agent pipeline-fast` for the push pipeline's
  review steps. Demoting it to `mode: subagent` was rejected because
  `opencode run` refuses subagent-mode agents and silently falls back to the
  default agent, which would have dropped the cheap-model tier.
  (`.opencode/agents/pipeline-fast.md`)

## 2026.09.14 — Consolidate review-loop findings into the AAR and ROADMAP

- Removed `REVIEW-REGISTER.md`. The after-action report carries its own
  finding register and `ROADMAP.md` remains the tracking surface for
  scheduled work, so the standalone file was a third, redundant surface.
  (`AGENTS.md` §Review-Loop Governance, `infobroker.md` §10.1)
- The two informational findings it recorded needed no separate home: the
  exported-symbol report is a declaration-emit false positive already
  handled by `scripts/pipeline/prompts/scan-git.md`, and the REQ-089/092
  overlap is recorded as D-042.

## 2026.09.14 — Faster push pipeline: model tiering, deterministic scan, scoped sync

- Review-only pipeline steps (spec read-through, changelog, scan, README) now
  run under a dedicated non-thinking agent, `pipeline-fast`, instead of the
  full `build` agent; the server-sync step keeps the stronger agent. Each step's
  wall time is recorded and summarized at the end of a run, so regressions are
  visible. (`scripts/push-pipeline.sh`, `scripts/pipeline/lib.sh`,
  `.opencode/agents/pipeline-fast.md`)
- The scan step is deterministic and near-instant: `scripts/scan-refs.ts`
  reports orphaned reference files and broken documented paths, and
  `scripts/scan-git-refs.ts` reports merged branches and non-ancestor tags. The
  deep AI scan is now opt-in via `--scan-ai` and runs its two prompts
  concurrently in isolated sessions instead of sequentially in the shared one.
- Server sync is scoped to the REQs added or modified this run rather than
  re-auditing all 102 REQs, and runs its typecheck/test gates once instead of
  per batch. (`scripts/pipeline/prompts/sync.md`)
- Added `--to=<step>` to run a bounded step range for testing.

## 2026.09.14 — Spec-quality pass from the push-pipeline findings

- The dispatch table gains a `Fallback 4` column so `general_web`'s five-provider
  chain (brave → duckduckgo → marginalia → mojeek → wiby) is represented fully
  and every row has the same column count. (§7.2)
- The `degraded` provider status now names its third cause — quota at the warning
  threshold (REQ-034) — in both the §3 terminology table and REQ-013, with a
  matching clause tag. (REQ-013)
- REQ-020's parameter list now names the `expand` and `deep` modes, which were
  already implemented under REQ-020e and REQ-028 but absent from the tool
  signature. (REQ-020)
- REQ-055 states its traceability obligation with SHALL instead of a lowercase
  "must", and REQ-075 states the freshness adjustment as an outcome (the score
  falls as content ages) rather than a proportionality formula. (REQ-055,
  REQ-075)
- REQ-024 documents its `status` list filter; REQ-060a and REQ-026a state their
  ranking and authority behavior as contracts rather than mechanisms; REQ-083
  drops an embedded default; REQ-086 uses the tool's `rekey` token. The REQ
  manifest titles now match the REQ bodies, REQ-021a precedes its siblings, and
  §8.1 shows the three-source report cap that the implementation applies.
  (REQ-024, REQ-060a, REQ-026a, REQ-083, REQ-086)
- Stale references cleaned up: `ProviderHealth` → `inspect_providers` in the §2
  failure table, the undefined "Holonovel" comparison removed from §5.5, the
  §10.3 `manage_kb` action list completed, and "ability" → "capability" in
  §A.7. The orphaned skill references `glossary.md` and `troubleshooting.md` are
  now linked from `skills/infobroker/SKILL.md`.
- The dead-code scan prompt now excludes symbols required by `declaration: true`
  declaration emit, ending the recurring false-positive report.

## 2026.09.14 — Query-filter reporting, report destinations, and encryption recovery

- Providers now report which query filters they actually honor, so a caller
  is no longer told a region or time filter was applied when the serving
  provider ignores it, and Yep's supported filters are no longer falsely
  reported as dropped. (REQ-020d)
- Saving a report with `save_to: "disk"` now writes only the file instead of
  also indexing it into the knowledge base; `"kb"` and `"both"` still index
  as before. (REQ-083)
- `verify_claims` no longer marks a claim confirmed when a corroborated
  cluster sits alongside a contradicting claim; such findings are reported
  contested with both perspectives. (REQ-026f)
- A missing or malformed knowledge-base encryption key file now locks the
  store and reports a remediation, instead of crashing the server at startup,
  and the encryption status action remains available while the store is
  locked. (REQ-084, REQ-085, REQ-086)

## 2026.09.14 — Security audit remediation

- Fetching a URL whose host is an unspecified address (`0.0.0.0`), an
  IPv4-mapped IPv6 address (`::ffff:127.0.0.1`), or an address in the
  non-public CGNAT, benchmarking, documentation, multicast, or reserved
  ranges no longer bypasses the public-target guard; the guard now covers
  those IPv4 and IPv6 forms and is re-applied per redirect hop as before.
  (REQ-021a)
- The credential-pool state file is now written in an owner-only directory
  and its persisted state is validated and reset when malformed, matching
  the quota state. (REQ-100)
- With knowledge-base encryption enabled, the server now refuses
  knowledge-base operations when the key is unavailable instead of ever
  writing a report in plaintext, on every start rather than only the
  enabling transition. (REQ-084)
- Audit entries can no longer be forged through newline or control
  characters embedded in untrusted detail such as a refused URL. (REQ-098)
- The content policy now normalizes whitespace and zero-width characters
  before matching, so trivial obfuscation no longer evades the built-in
  assessment. (REQ-097)
- Tool error messages now redact credential-shaped values in addition to
  filesystem paths and stack frames. (REQ-102)
- The publish workflow now runs the full gate — including the
  dependency-vulnerability check — before publishing and pins its actions to
  commit SHAs, so the gate cannot be skipped by bypassing the local hook.
  (REQ-101)
- Updated `vitest` and the transitive `hono` dependency to patched versions;
  `npm audit` reports zero vulnerabilities.

## 2026.09.14 — Implementation sync with the specification

- Fetching a loopback, private, or metadata address now reports a dedicated
  safety-refusal code instead of a generic bad-input error, and every such
  refusal — at the initial URL, on a redirect hop, or during a bounded crawl —
  is recorded in the audit trail, so an operator can see attempted SSRF probes.
  (REQ-021a, REQ-098)
- Quota exhaustion is now written to the audit trail once per provider per
  session, giving operators a durable signal when a provider stops serving.
  (REQ-098)
- Archiving a fetched URL into the knowledge base now honors the content-policy
  decision, so a page the policy flagged can no longer be persisted through the
  ingest path. (REQ-097)
- Every tool error message now passes through the internal-error sanitizer, so
  stack frames, absolute paths, and environment details cannot leak through a
  tool response regardless of which code path raised the error. (REQ-102)
- Explicitly requesting a disabled or unknown provider is now refused rather
  than silently dispatched, so a configured disable list is honored even when a
  caller names the provider directly. (REQ-015)
- Provider inspection is more informative: the list action reports each
  provider's rate limits and the task types it serves, reports `degraded` when a
  provider is at its quota warning or above its latency threshold, and its
  active filter excludes exhausted providers. The health action recognizes
  credentials supplied as a key pool, not just a single key, and no longer
  overwrites a provider's recorded last-success time with the probe itself.
  (REQ-013, REQ-024a, REQ-024b, REQ-104)
- Query suggestions are now ordered by relevance to the query rather than by
  provider order, while still preserving provider order when no embedding model
  is available. (REQ-020b)
- Per-provider retry counts and backoff delays from the configuration are now
  applied to search and fetch calls, so the retry behavior the config declares
  is the behavior the server uses. (REQ-032)
- Editing a generic provider's endpoint or response mapping and reloading now
  takes effect, because generic providers are rebuilt from the new configuration
  on reload instead of serving a stale cached instance. (REQ-040)
- Invalid rate-limit configuration is now rejected on load and reload, including
  non-numeric and non-object values, so a malformed limit cannot silently
  disable throttling. (REQ-037)
- `verify_claims` now honors the `speed` priority by ordering its provider pool
  by recent average latency, matching how `search_web` routes that intent.
  (REQ-026)
- Ranked passages now carry a span anchor that locates the passage in the source
  page, so a deep-read result can be tied back to its position in the document
  rather than reporting a placeholder. (REQ-028)
- BibTeX citations for Semantic Scholar references now include the paper URL, so
  generated reference lists link back to the source. (REQ-027)
- A corrupt knowledge-base store's recovery event now appears in the stats
  output instead of being lost when the store is replaced, and a maintenance
  interval of zero disables the periodic cleanup rather than scheduling a tight
  loop. Knowledge-base directories are now created with owner-only permissions.
  (REQ-060c, REQ-066, REQ-100)

## 2026.09.14 — User-config migration and integration pass

- Implemented REQ-105 (User Configuration Layer Migration): the shipped config
  carries a `config_version`, and the server detects user-layer entries that no
  longer match the current schema, reporting the drift without modifying user
  state. `reload_config` gains an opt-in `migrate` parameter that backs up the
  user layer to a timestamped `*.bak-*` sibling (0600), applies registered key
  relocations and the version stamp, and commits atomically. Entries the schema
  does not recognize are retained; a user layer newer than the server is
  rejected rather than downgraded. The `kb.expiry` deprecation is now surfaced
  through the migration registry (D-053).
- Documented `kb.embedding_model` — the configurable in-process embedding model
  REQ-103 made live — in the README configuration section.
- Removed the untracked Docker build scaffolding and tidied the roadmap.

## 2026.09.11 — Semantic retrieval, key-pool rotation, and rate_limited

- Implemented REQ-103 (Local Embedding Execution) with no new dependencies:
  `src/embed.ts` is an in-process embedding seam with two models —
  `signed-hash-tfidf` (default) and `lsa` (latent semantic analysis via a
  deterministic randomized SVD). `kb.embedding_model` is now read and
  validated; an unknown reference degrades with a remediation and reports
  `model_available: false` (F9). Passage ranking (`rerank.ts`) and the
  duplicated hashed vectorizer were unified onto the seam, and the REQ-103
  waiver was removed (D-050).
- Semantic corroboration reconciliation (REQ-026f): paraphrased agreeing claims
  group by embedding similarity, while an explicit polarity/antonym/numeric
  conflict check keeps contradictory claims as separate perspectives so the
  `contested` verdict survives (D-051).
- Cross-provider result reconciliation (REQ-020g): near-duplicate results
  collapse to one representative preserving provenance, and results are ordered
  by semantic relevance to the query.
- Semantic query expansion and suggestion ordering (REQ-020b, REQ-020e); report
  near-duplicate detection on ingest (REQ-072); semantic KB-first relevance
  (REQ-076); semantic task-type classification fallback (§7.1).
- Persistent key-pool rotation (REQ-104): `INFOBROKER_<PROVIDER>_API_KEYS`
  supplies an ordered credential pool; rejected keys are disabled for the
  session, rate-limited keys cool down individually, selection state persists
  to `$TMPDIR/infobroker/key-pool.json` keyed by a hash (no key material on
  disk), and `inspect_providers` reports per-key availability. The four keyed
  providers no longer cache credentials at module scope (D-052).
- `rate_limited` conformance (REQ-002): a 429 or a cooldown skip is reported as
  `rate_limited` in preference to `provider_unavailable`, including on chain
  exhaustion.

## 2026.09.11 — Local embedding contract and spec-waiver gate

- Added REQ-103 (Local Embedding Execution): knowledge-base and passage
  retrieval must use an embedding model that runs inside the server, content
  is never sent to a third party for embedding, the model reference is
  configurable, and retrieval degrades rather than failing when no model is
  available. Implementation is deferred; the requirement is recorded as an
  intentional waiver (D-049).
- Implemented the DECISIONS.md `## Spec Waivers` mechanism in `validate-spec`:
  an uncited REQ with no waiver is now an error (previously a warning), and
  waived REQs are reported as intentionally unimplemented.
- Documented in the README that knowledge-base retrieval runs locally and
  content is never sent to a third party to be embedded.

## 2026.09.11 — Spec-sync conformance fixes

- Batch searches and fetches that fail end-to-end now return a complete error
  envelope, including a remediation hint for the operator, where previously
  the fallback error omitted it and produced a non-conforming response.
  (REQ-002)
- Requesting a knowledge base document that does not exist now reports the
  standard `internal_error` code rather than an undeclared `not_found` code,
  keeping every error on the documented taxonomy. (REQ-002)
- Compact output now trims per-result fields down to title, URL, and snippet
  as specified, so low-verbosity responses no longer carry optional metadata
  such as source type and original source. (REQ-079)

## 2026.09.11 — TDQS 5/5 completion pass (D-048)

- Closed the three remaining Glama TDQS tool-level gaps below 5/5. `fetch_page`
  now declares `readOnlyHint: false` — it auto-indexes fetched pages into the
  knowledge base, so the old read-only declaration contradicted its own
  description — and its description gained anti-bot fall-through and
  unreachable-URL error disclosure. `verify_claims` was rewritten compactly
  (was scored 2/5 conciseness) and now states its knowledge-base write, its
  confirmed/contested/unverified response structure, and the
  `confidence_threshold` below-bar behavior. `get_citations` dropped a
  schema-duplicated parameter clause while keeping the cost coupling.
  REQ-089/092 gate phrases and the `[OK]`/`[ERROR]`/alternative-tool tokens are
  preserved; no REQ body changed.

## 2026.09.10 — 

## 2026.09.06 — OWASP security model, content policy, and spec-quality pass

- Adopted OWASP as the security baseline (D-047): new §4.11 "Security and
  Content Safety" and §E "Security Model" map every OWASP Top 10:2025 and
  LLM Top 10:2025 category to a controlling REQ or a named residual risk,
  verified by a new G3 gate. REQ-096 (security model completeness), REQ-098
  (audit trail), REQ-099 (key-material confinement), REQ-100 (state-file
  hardening), REQ-101 (dependency vulnerability gate), REQ-102
  (exceptional-condition hygiene).
- Added a content policy (REQ-097) that assesses retrieved web content
  before knowledge-base storage: `flag` (default) returns but never stores
  flagged content, `block` refuses it to the caller, `off` disables
  assessment. Built-in heuristic categories (prompt injection, credential
  phishing, malware/exploit, adult content) plus an optional external
  assessment service with built-in fallback. Applied at every ingest path —
  search caching, `fetch_page`, crawl, deep reading, and `manage_kb`
  URL-ingest — with a distinct `content_policy_flagged` error code.
- `fetch_page` now resolves hostnames and validates every resolved address
  against the private/metadata blocklist before connecting, per hop and in
  date detection, closing the DNS-rebinding gap in REQ-021a; resolution
  failure fails closed, and refusals surface a distinct `invalid_input`
  safety code via a typed `SsrRefusalError`.
- Hardened persisted state (REQ-100): quota state is validated structurally
  and by numeric bounds and reset rather than trusted; the quota and
  truncation directories are owner-only (0700/0600); a foreign-owned state
  directory is refused.
- Confined tool-surface key operations to a designated keys directory
  (REQ-099): `generate_key`, `backup`, and `rekey` refuse paths outside
  `kb.keys_dir` (default: `keys` sibling of the storage path). Config-owned
  `kb.encryption.key_file` is unaffected.
- Added an owner-only, append-only audit trail (REQ-098) recording refused
  network targets, content-policy flags, config reloads, KB encryption
  transitions, key operations, and quota-state resets; failures never block
  the triggering operation.
- Error messages no longer leak absolute filesystem paths or stack-frame
  markers (REQ-102); config-reload errors are sanitized the same way.
- `npm run check` now runs `npm audit --audit-level=high` as a mandatory
  gate (REQ-101); `AGENTS.md` gates table updated.
- Spec-quality remediation closing the spec-review baseline findings:
  merged REQ-012 into REQ-011, re-pointed REQ-004/033 state paths at §10.1,
  refreshed the §3 SR-004 and §5.2 provider lists, defined "provenance" and
  "span anchor" in Terminology, tightened REQ-021/026c/026d acceptance
  language and §7.3 deprioritization wording, and added G1 catalogue items
  for resolution, content policy, audit, confinement, state validation, and
  error hygiene. REQ-021a, REQ-026d, REQ-004, REQ-033, REQ-011.
- Fixed a dangling REQ-012 citation in §E.2 (OWASP A07 row now cites REQ-011
  alone), normalized EARS casing in REQ-031a/038, and added a `validate-spec`
  dangling-citation scan so any REQ token in the spec that fails to resolve
  to a manifest REQ fails the gate.
- All seven tools now declare `openWorldHint` in their annotations
  (`inspect_providers`, `manage_kb`, `reload_config`, and `get_citations`
  previously omitted it), so every tool declares all four
  read-only/destructive/idempotent/open-world hints with explicit booleans.
  REQ-089 and REQ-092 now name the open-world dimension, and the G1
  tool-surface gate (`src/tool-surface.test.ts`) plus the G3 static scan
  (`scripts/validate-spec.ts`) enforce the fourth hint (REQ-089, REQ-092).

## 2026.09.05 — Tool-description enrichment and `search_web` rename (TDQS 5/5 campaign)

- `infobroker_web_search` renamed to `infobroker_search_web`, completing the
  verb-noun pattern across the tool surface (Glama naming-consistency
  dimension). Capability tokens (`capabilities: ["web_search"]`,
  `duckduckgo_web_search`, authority weights) are unchanged. REQ-020/020a–f
  and REQ-028 titles and references updated; spec §5.2/§6.1/§7/§9/§10,
  README, AGENTS.md, skills, instructions, and test fixtures follow. D-046.
- Tool descriptions enriched to close the remaining Glama TDQS dimension
  gaps: `fetch_page`, `get_citations`, `inspect_providers`, `manage_kb`,
  `verify_claims`, and `reload_config` now state parameter semantics and
  interactions beyond the schema (question↔passage sizing, renderer fallback,
  action-enum meaning, per-action parameter maps and defaults, response shape
  per action), disclose error scenarios and rate limits, and reference
  sibling tools by their exact `infobroker_`-prefixed names. The
  alternative-tool gates in `validate-spec` and `tool-surface.test.ts`
  accept the prefixed form; REQ-089/090/092 gate phrases are preserved.

## 2026.09.05 — Anti-bot challenge fall-through for `fetch_page`

- `fetch_page` now treats a renderer whose content is an anti-bot challenge
  page (CAPTCHA or verification interstitial) as a failed render and falls
  through to the next renderer in the chain, instead of serving the challenge
  page as the fetched content. Detection is conservative (title and
  distinctive-body markers, plus challenge-widget script markers on
  near-empty pages). REQ-021f.
- The Infobroker skill and client search-preferences now document the browser
  handoff for bot-walled or JS-rendered pages (headless playwright-cli →
  `manage_kb` ingest) and note that stored reports are recalled with
  `collection: "reports"` since search/list default to the `default` collection.
- `.playwright-cli/` browser-session artifacts are now git-ignored so they never
  dirty the working tree.

## 2026.09.05 — README spec-reconciliation gate and feature-taxonomy check

- The push pipeline now fails when a REQ body changed this run but `README.md`
  was not updated (spec→README binding), closing the gap where the README
  step could silently skip reflecting a spec change. D-045.
- `validate-readme` now reconciles the README §MCP Server feature tour against
  the §D feature taxonomy (`src/lib/feature-taxonomy.ts`): every feature
  subsection must map to a real §D group and every user-facing §D group
  (1–5, 7) must be covered. D-045.

## 2026.09.04 — Corroboration first-pass cap, early exit, and research-reference docs

- `verify_claims` Phase-1 broad pass now caps to
  `corroboration.first_pass_max_providers` (default 5, highest priority
  first) instead of fanning out to every active search-capable provider, and
  runs in concurrency-limited batches that stop early once every finding
  clears the confidence bar. The remaining pool still serves gap refinement.
  `corroboration.first_pass_max_results` default 10 → 5. D-044.
- Added research references under `skills/infobroker/references/`:
  `decision-tree.md` (shape/tool/escalation selection), `corroboration.md`
  (how `verify_claims` reaches a verdict), `report-template.md` (canonical
  deliverable skeleton + per-shape blocks), `config-tune.md` (cost/recall
  tuning), `troubleshooting.md`, `glossary.md`, and `skill-authoring.md`
  (template for new workflow shapes). Wired into `SKILL.md` and
  `workflows.md`.

## 2026.09.04 — Spec-drift prevention: generated provider-map, AGENTS.md and reservation gates

- Fixed drift from the competitive batch: AGENTS.md version stamp and six
  provider rows (OpenAlex, Europe PMC, Hacker News, GDELT, SEC EDGAR,
  World Bank); provider-map.md task and capabilities tables.
- `skills/infobroker/references/provider-map.md` is now generated from
  `config.json` (`npm run generate-provider-map`); `validate-spec` fails when
  it is stale, mirroring the provider-auth staleness gate.
- `validate-spec` now reconciles the AGENTS.md provider-backend table against
  `config.json` (both directions) and verifies the AGENTS.md header version
  stamp equals the package.json version.
- `validate-spec` now reconciles the §1.6 block-reservation paragraph against
  the §9.5 REQ manifest (both directions), so a new sub-REQ cannot fall out
  of the reservation index.

## 2026.09.04 — Competitive improvement batch: zero-config providers, research compile, fetch modes

- Added six zero-config providers — OpenAlex, Europe PMC, Hacker News,
  GDELT, SEC EDGAR, World Bank — and a `financial` task type (REQ-095) routed
  through `sec_edgar` → `world_bank` → `duckduckgo`. The `academic` and
  `news` chains gained the new sources as fallbacks. Provider count is now 26
  (21 zero-config).
- Added `web_search` `research` mode (REQ-020f): one call derives query
  variants and deep-reads each, returning passages grouped by variant.
  Token-bounded by `research.max_variants` (default 3) and
  `research.max_pages_per_variant` (default 2); off by default.
- Added opt-in `fetch_page` modes: bounded same-origin `crawl` (REQ-021d,
  `fetch.crawl_max_pages`/`crawl_max_depth`) and structured `extract`
  (REQ-021e, JSON-LD/OpenGraph/microdata).
- Deep-read passages now carry `start`/`end` span anchors (REQ-028).
- `inspect_providers` spec action reports the token footprint in tokens as
  well as bytes (REQ-081).
- All new modes are off by default so plain search/fetch token cost is
  unchanged; the workflow reference gates `research: true` to Deep-Dive,
  Competitive Evaluation, and Gated Analysis shapes only.

## 2026.09.03 — Remove dead cooldown export and a REQ-012 worked example

- Removed the unused `clearCooldown` export from `src/cooldown.ts` (no callers
  in `src/`, `scripts/`, or tests).
- Removed the worked example from the REQ-012 body (Appendix B prohibits
  worked examples disguised as requirements).

## 2026.09.03 — Hardcode the Glama tool-definition quality bar

- Added REQ-092 (tool-definition quality bar): the advertised tool surface
  SHALL satisfy every scoring dimension the Glama TDQS audit surfaced —
  purpose, when-to/not plus alternatives, behavioral consequences, response
  contract, parameter couplings, and read-only/destructive/idempotent
  annotations — enforced by G1 and G3.
- Strengthened the tool-surface gate (`src/tool-surface.test.ts`) to enforce
  the clauses the prose already promised: each description must name an
  alternative tool, the verb must come from a known verb set, and all three
  behavioral hints must be declared (previously any one of three sufficed).
- Added a static REQ-092 scan to `validate-spec` (G3) that reads `src/index.ts`
  tool descriptions and annotations, so definition quality cannot regress
  without failing `npm run check`.
- All seven tools now declare a `destructiveHint` (previously only
  `manage_kb` did).
- Added a REQ-091 gate to `validate-spec` (G3): verifies `server.json` and
  `glama.json` presence and that the registered version equals the
  npm-canonical package version.

## 2026.09.03 — Rate-limit cooldown and broader fallback resilience

- Added a per-provider rate-limit/anti-bot cooldown (REQ-038): a provider
  that returns a rate-limit response or an anti-bot challenge is skipped
  during fallback selection for a configurable window
  (`output.rate_limit_cooldown_ms`, default 30000ms), so a burst of requests
  stops re-hammering a rate-limited primary. The cooldown is reported through
  `inspect_providers` and never consumes the provider's quota counters.
- Added cross-task fallback (REQ-031a): when a non-`general_web` chain is
  exhausted by errors, the server retries the `general_web` chain before
  returning `all_providers_exhausted`.
- Widened the `general_web` dispatch chain to include `wiby` and raised
  `output.fallback_depth` from 3 to 5.
- Fixed `throttle()` to record the post-sleep timestamp so consecutive calls
  each enforce the full minimum interval (REQ-030).
- DuckDuckGo's HTTP 202 anti-bot challenge now throws a distinct
  `BotChallengeError` (a `ParseError` subclass) so the cooldown path can
  detect it without string-matching.

## 2026.09.02 — Remove dead exports

- Removed four dead exports with no callers anywhere in the tree:
  `parseFlag` and `parseValueFlag` (scripts/lib/args.ts), `replaceInFile`
  (scripts/lib/version.ts), and the `ToolResponse` type (src/types.ts).

## 2026.09.02 — Knowledge-base search stops surfacing stale cached results

- When a knowledge-base lookup satisfies the KB-first relevance and
  freshness thresholds, the server now returns only the cached results
  that actually met those thresholds rather than the entire cached result
  set. This prevents stale or low-relevance cached pages from being served
  in place of fresh web sources; when nothing cached qualifies, external
  search proceeds as before. (REQ-076)

## 2026.09.02 — Spec authoring conformance and dead-code cleanup

- Tightened REQ-021 and REQ-079 prose to authoring-conformance rules:
  dropped the Jina Reader URL template (an implementation detail) and the
  repeated `jina` default from REQ-021 (SR-011a), and removed the
  "Default verbosity SHALL be verbose" default-value statement from
  REQ-079 (SR-011d) — the defaults live in the Parameters list and
  `config.json` (`output.verbose`), respectively.
- Removed three dead exports: `removeProvider` (rate-limiter.ts),
  `getCounter` (quota.ts), and `getKbConfig` (kb.ts) — each had a single
  definition site and no callers anywhere in the repo.
- Linked `skills/analysis-loop/references/framework-basis.md` from the
  analysis-loop SKILL.md technique-selection step, resolving the orphan
  reference file.
- Completed the §10.1 artifact tree: added `journeys.md` to the
  infobroker references and the analysis-loop `references/` subtree
  (`techniques.md`, `framework-basis.md`).

## 2026.09.02 — Tool-surface rename, definition-quality REQs, and registry distribution

- Renamed four tools to a verb_noun convention (REQ-090): `corroborate` →
  `verify_claims`, `kb` → `manage_kb`, `providers` → `inspect_providers`,
  `cite` → `get_citations`. Spec REQ titles, manifest, taxonomy, README,
  skills, and instructions updated in lockstep; the corroboration *concept*
  and internal function names are unchanged.
- Added REQ-089 (tool-definition quality): every tool now states its
  purpose, when-to/when-not usage with alternatives, and behavioral
  consequences; every parameter carries a description; every tool declares
  read-only, destructive, and idempotent annotations.
- Added REQ-091 (registry-published distribution). Fixed the publish
  workflow to pass `server.json` positionally to `mcp-publisher` and to
  compare npm-canonical versions; added `glama.json`.
- New `src/tool-surface.test.ts` verifies the advertised tool surface over
  stdio against REQ-089 and REQ-090.
- Extended REQ-089 to require every tool description to state its response
  contract and non-obvious parameter couplings. All seven descriptions now
  state the `[OK]`/`[ERROR]` JSON envelope, and `inspect_providers`,
  `manage_kb`, and `verify_claims` document which parameter each action
  needs; the tool-surface gate enforces both.
- Fixed REQ-026 parameter name: the `verify_claims` tool parameter is
  `providers`, not `inspect_providers`, matching the live tool schema.
- Dead-code cleanup: removed unused imports (`getEnvVar`, `Config` in
  `index.ts`, `stripHtml` in `duckduckgo.ts`), an unused const
  (`KB_UNINITIALIZED`), two dead function parameters (`citationKey.title`,
  `resolveDek.blob`), and two unused test imports. Enabled
  `noUnusedLocals`/`noUnusedParameters` in `tsconfig.json` so `npm run
  typecheck` now fails on dead code.

## 2026.08.31 — 

## 2026.08.30 — Spec terminology reconciliation

- `infobroker.md` terminology pass: REQ-013 now enumerates `exhausted` as a
  fourth provider status (alongside `active`/`inactive`/`degraded`), and the
  appendix tier labels align with the §3 tier taxonomy — Yep moved to Keyed
  HTTP, the scraped builtins (Marginalia, Mojeek, Wiby) relabeled Built-in,
  SearXNG is the sole Self-hosted entry, and Build Phase 3's
  "Registration-tier" label dropped.
- §7.1 gained the `content_fetch` task type and §7.2's dispatch table gained a
  Fallback 3 column so its rows match the shipped `config.json` dispatch; §5.3's
  capability union now lists the full config-derived token set and documents the
  `web_search`-capability ↔ `general_web`-task-type mapping.
- The §3 Terminology table was expanded with definitions for provider slug,
  dispatch chain, capability, provider status, source type, quota, throttling,
  finding, claim, verdict, agreement map, passage, workflow shape, and the two
  priority senses; Fallback chain, Content renderer, and Synthesis were amended
  to match actual usage. `source_type` formatting normalized across REQ bodies,
  and SR-007 retitled from "Rate limit state persists" to "Quota state persists."

## 2026.08.30 — Script discipline gate, review-loop governance, README TOC

- Added `scripts/check-script-discipline.ts`, wired into `npm run check`:
  every script under `scripts/` now carries a role header, a shebang where
  applicable, `import.meta.dirname` path resolution, and a 0/1/2 exit-code
  contract. Migrated the existing scripts off `fileURLToPath(import.meta.url)`
  and added a shared `scripts/lib/args.ts` flag parser.
- Documented the script-discipline conventions and a review-loop governance
  section (completion bar, P0–P3 triage, `LOOP PAUSED`/`LOOP OPEN` loop
  status) in `AGENTS.md`, alongside a new `REVIEW-REGISTER.md` artifact.
- Added a table of contents to `README.md` after the Hero, and a
  `checkTocSync` validator check so the TOC stays in lockstep with the
  canonical h2 sections.

## 2026.08.24 — Stale-tag handling in the push pipeline

- `scripts/push-pipeline.sh` no longer aborts when the version tag already
  exists and points to an earlier commit on the same line of work: a stale tag
  (an ancestor of HEAD, e.g. a prior commit within the same CalVer version) is
  moved onto the current head automatically and force-pushed to origin and the
  GitHub mirror. `--force-tag` is now required only when the existing tag is
  not an ancestor of HEAD — a genuinely conflicting tag.

## 2026.08.24 — Report directory moved outside the repository tree

- The knowledge base report storage directory now resolves outside the
  distributed repository by rule: REQ-067 states that the report storage
  directory, when set, SHALL resolve outside the repository tree, consistent
  with REQ-042. The shipped `kb.reports_dir`
  default moves from `~/Infobroker/reports` (inside the repo tree) to
  `~/.local/share/infobroker/reports`, and the code-level fallback follows
  suit so disk-saved reports never land in the deploy tree even when the repo
  is `~/Infobroker`. (REQ-067, REQ-042)
- The shipped-KB-empty gate now also rejects an in-repo `kb.reports_dir`, so
  a misconfigured report directory fails `npm run check` instead of silently
  writing user reports into the repository.

## 2026.08.24 — Skill-test harness scope control and diagnostics

- `scripts/test-skills.sh` now accepts a `--only=<skill>` flag (parity with
  `test-research.sh`) so a single skill can be re-tested in isolation without
  running the whole manifest, or reverted names it directly.
- `scripts/test-skills/evaluate.mjs` now reports out-of-order completion
  tokens as "out of order" rather than "missing", and validates tokens against
  the assistant's final reply only — a token echoed in the skill's own loaded
  content no longer counts as a pass.

## 2026.08.24 — Analysis technique selection and usage

- The `analysis-loop` skill now chooses its structured analytic technique by
  fit rather than by habit: a selection gate matches the analysis state to a
  technique's fit criterion, names the chosen technique with its rationale in
  the output, and runs it as its own discrete step — one technique per pass,
  not several blurred together. The skill's framing is broadened from the
  cyber-threat-intelligence lifecycle to the shared intelligence cycle it
  belongs to. (REQ-088)
- A new structured-analytic-technique catalog (`references/techniques.md`)
  documents eight techniques across the intelligence-tradecraft families,
  each with a fit criterion, method, and output, plus a question-based
  selection guide; a companion `references/framework-basis.md` records the
  analytic frameworks each audience draws on and maps each workflow shape to
  its audience-native method.
- Every workflow shape now names its analytic technique — from decision
  matrices in competitive evaluation to devil's advocacy in red-teaming and
  source-criticism in fact-checking — so the rigor extends beyond the gated
  path. Skill-test fixtures are strengthened to verify technique selection,
  discrete-step application, and source grading end to end.

## 2026.08.24 — 

- `web_search` fallback is now hedged rather than strictly sequential: the
  primary provider runs alone for a latency-derived window, then the remaining
  providers race and the first result wins — cutting worst-case latency from
  chain-depth × timeout to a single bounded window while keeping the common
  path to one provider call. `meta.fallback_used` now means the serving
  provider was not the chain's first choice. Tunable via new `output.hedge_*`
  settings (`hedge_enabled`, `hedge_min_delay_ms`, `hedge_max_delay_ms`,
  `hedge_grace_ms`). (REQ-031)
- `fetch_page` (and deep reading) gains the same hedged dispatch with a
  quality-aware twist: the renderer hedge prefers the primary renderer within
  a short grace window, so a marginally-slow `jina` still serves instead of a
  fallback downgrading to `native_fetch` HTML-to-text. (REQ-021)
- `corroborate` integrates with the rest of the tool surface: it now searches
  across all active providers — including encyclopedias and scholarly indexes —
  rather than only web_search-capable ones, honoring a new `priority` parameter
  and skipping providers whose credentials are unset. Its gap-refinement
  queries dispatch concurrently within the HTTP-call budget, and, when the
  knowledge base is configured, it recalls prior findings as corroborating
  sources before hitting the network. (REQ-026, REQ-026e)

- `web_search` gains a deep reading mode: pass `deep: true` to read the top
  search results and get each page's passages ranked against the query, reusing
  the question-grounded passage ranker so a deep search returns the specific
  text that answers the question instead of one-line snippets. Fetching is
  bounded and fast — a page budget, a concurrency pool, an early-exit score,
  and a hard time limit — with date detection off by default and tunable via a
  new `deep` config block. (REQ-028)
- The `kb` ingest action now stores a source's last-updated date — supplied
  directly or auto-detected from a fetched URL — and the `list`, `get`, and
  `search` actions report it, so an archived report carries its source dates
  and the refresh journey can compare stored versus live source dates instead
  of treating every snapshot as equally stale. (REQ-087)
- `fetch_page` supports question-grounded reading: pass a `question` to get the
  ranked passages that address it (scored, sentence-bounded), so reading a page
  to answer a specific question returns the relevant text instead of the whole
  document. (REQ-021b)
- `web_search` and `fetch_page` accept arrays of up to five queries or URLs,
  processed concurrently and merged into a single response with per-input
  provenance. (REQ-020, REQ-021)
- Truncated responses now include an in-band note naming the truncation limit
  and the full-content file path. (REQ-004)
- New `fetch` config block (`passage_size`, `max_passages`, `detect_date`) tunes
  question extraction and recency reporting; `truncate.ts`, `batch.ts`, and
  `rerank.ts` extract the truncation, batch-merge, and passage-ranking logic
  into testable modules.
- `fetch_page` reports a page's last-updated date when it can determine one
  (HTTP header or document metadata), with the evidence source and a confidence
  rating, on by default. (REQ-021c)
- New `cite` tool returns academic references as BibTeX citations from
  scholarly sources, working without an API key. (REQ-027)
- `web_search` supports query expansion via `expand`: it returns expansion
  variants derived from suggestions and query keywords. (REQ-020e)

## 2026-08-23 — Provider health threshold and result provenance

- The `providers` health action now marks a provider `degraded` when its
  recent bounded-window latency exceeds a per-provider `degraded_latency_ms`
  (with an `output.degraded_latency_ms` fallback), closing the latency leg of
  the `degraded` assessment. (REQ-013)
- Aggregator/reseller providers declare `resells: true` in `config.json`, and
  the keyed providers (Brave, Yep) now surface each result's `original_source`
  from the backing API's origin field, completing the provenance conditional of
  result normalization. Tavily/Exa and the scraped providers serve their own
  index, so their result URL is the origin and `original_source` stays empty.
  (REQ-003)

## 2026-08-23 — REQ-contract conformance fixes

- The `kb` tool's `encryption` action (status/generate_key/verify/backup/rekey)
  is now documented in the contract as sub-REQ `060g`, reconciling the live
  tool surface with REQ-060. (REQ-060, REQ-060g)
- `providers` health reports now carry a `quota_warning` flag when quota usage
  crosses 80%, and health action latency uses the bounded tracking window when
  it exists. (REQ-034, REQ-036)
- Knowledge-base collection scoping now honors the `INFOBROKER_KB_COLLECTION`
  environment variable, falling back through the configured default to the
  literal `"default"`, and applies the active collection to `kb` search and
  list when the caller omits it. (REQ-065)
- Providers at quota warning are demoted below non-warning providers in
  auto-selection. (REQ-020a)
- The `all_providers_exhausted` error now reports each exhausted provider's
  remaining daily quota rather than a hardcoded zero. (REQ-031)
- The `providers` spec action now reports the knowledge-base storage path and
  the truncation directory among persistent-state-file paths. (REQ-024c)
- `corroborate` findings now report a per-finding source-type contribution, and
  KB-first search results report their true `source_type` rather than their
  freshness tier. (REQ-026d, REQ-076)

## 2026-08-23 — User-journey coherence: recall, provider ops, suggest, recovery, errors

- KB recall is single-path: `web_search` performs KB-first retrieval itself,
  so the client instructions and workflow shapes now reserve a direct `kb`
  search for stored-content-only answers and inspection rather than issuing a
  redundant recall before every external query. (REQ-050, REQ-051)
- `providers` list entries report an `inactive_reason` (missing key, missing
  URL, disabled, or quota-exhausted) so the ops journey distinguishes *why* a
  provider is down. (REQ-024a)
- `suggest` degrades across suggestion-capable providers instead of erroring on
  the first failure. (REQ-020b)
- The `all_providers_exhausted` error now distinguishes quota exhaustion from
  provider failure and lists the exhausted chain and quota-exhausted providers.
  (REQ-031)
- New `skills/infobroker/references/journeys.md` maps intents to workflow
  shapes, tool journeys, and the encryption lifecycle; the recovery procedure
  now ends with a verify-after-reload confirmation. (REQ-053)

## 2026-08-23 — Encryption user journey: enable, disable, and recover

- The `kb` tool gains an `encryption` action with `status`, `generate_key`,
  `verify`, `backup`, and `rekey` operations, giving the encryption journey an
  in-tool surface instead of shell-only rituals. Key operations take key *file
  paths* and return paths, never secret material. (REQ-086)
- Enabling and disabling encryption are now explicit, immediate transitions:
  disabling an encrypted store decrypts it in place at once (the reverse of the
  existing eager migrate-on-enable) instead of deferring to the next write.
  (REQ-086)
- Recovery is reachable while locked: the `encryption` action bypasses the
  knowledge-base lock, so a locked store can still be inspected (`status`),
  have a candidate key verified without writing (`verify`), or be re-keyed to a
  new key without loss. Lock remediations now name these recovery options.
  (REQ-085, REQ-086)

## 2026-08-23 — Knowledge base at-rest encryption and data-preservation hardening

- The knowledge base and disk-saved reports now support optional, off-by-default
  at-rest encryption via `kb.encryption`. The key is resolved from an ordered
  source chain — `kb.encryption.key_file` (the reliable cross-client primary),
  `INFOBROKER_KB_KEY` (raw 32-byte key), or `INFOBROKER_KB_PASSPHRASE`
  (scrypt-wrapped). Enabling encryption migrates a legacy plaintext store in
  place; the `stats` action reports the encryption state. (REQ-084)
- Data-preservation invariants protect the store from destruction: a missing or
  wrong key, a decryption failure, or an unrecognized/newer format locks the
  knowledge base with a REQ-002 error and leaves the store byte-identical —
  never a backup-and-reset. All persistence is an atomic temp+fsync+rename
  (fixing a latent torn-write bug in the plaintext path), and every encrypted
  write self-verifies before commit. Cross-process concurrent writes surface a
  status event rather than silently overwriting. (REQ-085)
- Truncated-response spill files are now written 0600 and swept with a seven-day
  TTL at startup; disk-saved reports are written owner-only.

## 2026-08-23 — Reports archived in the knowledge base as a distinct content class

- The `kb` tool now stores and retrieves generated reports as a first-class
  content class rather than burying them as generic `explicit` chunks. Ingest
  accepts optional `source_type`, `freshness_tier`, `save_to`, and `format`
  parameters; saving a report (`source_type: "report"`) defaults to the
  `reports` collection and the new `report` freshness tier, which never
  expires but decays in confidence so an outdated report does not satisfy
  KB-first sufficiency for time-sensitive queries. (REQ-060b, REQ-083)
- Two new `kb` actions: `list` enumerates stored documents with title,
  source URL, collection, source type, freshness tier, chunk count, and
  ingest time (newest first); `get` retrieves a stored document in full,
  reassembling its chunks in order. Chunks now carry a `chunk_index` for
  stable reassembly, and search results expose `collection`, `provider`,
  `source_type`, and `ingested_at` so reports can be told apart from cached
  snippets. (REQ-060e, REQ-060f, REQ-060a)
- Report saves can also write to local disk instead of, or in addition to,
  the knowledge base via `save_to: "disk"`/`"both"` and `kb.reports_dir`
  (default `~/Infobroker/reports`); `kb.default_save_destination` defaults to
  `kb`. Reports ingested without a URL receive a stable `report://` identity
  derived from their title, so re-ingesting the same report updates it in
  place rather than duplicating. (REQ-067, REQ-072)
- `instructions/search-preferences.md` now directs clients to archive
  finished reports with `kb` ingest and revisit them with `list`/`get`,
  including a refresh cycle for updating outdated reports.

## 2026-08-23 — Knowledge base retrieval consistency fixed; stable feature space

- The knowledge base's TF-IDF vectorizer sized embeddings to the live
  vocabulary, which grows on every ingest, so stored embeddings and new
  queries no longer shared a dimension and `kb` search returned zero results
  on any populated store. The vectorizer is replaced by a fixed-dimension
  signed feature-hashing model (`signed-hash-tfidf`, 4096 dims) whose
  dimension is constant regardless of vocabulary growth; legacy stores are
  re-embedded from stored text on load and the reconciliation is recorded as a
  status event. `max_vocab_terms` is restored to its documented 10,000 default
  but is now legacy under the hashing model. (REQ-082, D-031)
- New REQ-082 (KB Retrieval Consistency): earlier-indexed content must remain
  discoverable as the store grows, previously indexed content must be
  reconciled when the embedding model changes, and unretrievable stored content
  must be surfaced as a status event rather than silently omitted. (D-031)

## 2026-08-23 — Skill completion tokens made imperative; researcher-style test suite

- A researcher-style integration suite (`npm run test-research`) exercises all
  eight workflow routes through the live orchestrator with realistic,
  non-leading user utterances, and gates on routing tokens, required
  sections, tool-audit, and citation integrity. It exposed two defects the
  component suite could not: the workflow-shape completion tokens fired zero
  times in natural use, and the orchestrator was bypassed in favor of raw
  tool calls roughly half the time. (D-030)
- The workflow-shape completion tokens are now *imperative*: the
  orchestrator's pipelines instruct the agent to end with the shape token
  verbatim, matching `analysis-loop`'s proven form. Tokens are a permanent,
  grep-able part of every deliverable.
- Skill auto-selection is strengthened: `search-preferences.md` now directs
  the client to load the `infobroker` skill for research intents before
  invoking tools, and the orchestrator description is more directive.
- `analysis-loop` Phase 3 now requires emitting the completion token before
  offering any follow-up; the orchestrator's TRANSLATE step was reworded to
  remove a "when output is not English" ambiguity that dropped translation.
- The component suite (`npm run test-skills`) is reframed as a
  contract-emission check (skill invoked by name, told to end with its
  token) rather than a claim that skills work in natural use.
- Two follow-on reliability gaps found by the integration run are closed:
  `analysis-loop` now asserts collection ran live (a reflexion gate checks
  that sources were fetched this session, not recalled), and the
  orchestrator's TRANSLATE step loads the `translation` skill and completes
  tail steps before emitting the shape token so a "research and translate"
  request produces the non-English output instead of dropping it.

## 2026-08-23 — Version-sync gate catches out-of-order changelog entries

- The version-sync check now also asserts that the top CHANGELOG entry is
  dated with the root version, not just that some entry somewhere matches.
  A stale entry accidentally written at the top of CHANGELOG.md is now
  caught instead of silently passing while out of reverse-chronological
  order.

## 2026-08-23 — Skills and instructions promoted in the README

- The bundled client skills now get their own top-level Skills section,
  documenting the six skills, the workflow shapes the orchestrator routes
  to, and analysis-loop as the escalation shape for high-stakes questions.
- The Quick Start `opencode.json` snippet now wires the `instructions` and
  `skills` paths alongside the MCP server, so a fresh install actually
  activates the skills instead of shipping them inert.
- The pipeline-map reference now records that the orchestrator routes to
  `analysis-loop` through its Phase 0 classify gate rather than treating it
  as a separate, unrouted sibling.

## 2026.08.23 — Dead-code scan broadened across project, git, and server source

- The push-pipeline dead-data scan (step 6) is now a dead-code scan across
  three surfaces: the whole project folder (formerly just `src/`), the git
  repository (stale branches/tags, deleted-but-referenced files, stale
  cross-ref identifiers across all refs), and the Infobroker MCP server
  source (tool-surface reconciliation, provider drift, dead exports, and
  hardcoded version/count drift). A new prompt
  `scripts/pipeline/prompts/scan-git.md` drives the git + server pass.
  Findings are aggregated across all per-directory summaries rather than
  last-write-wins, and the parallel-mode scan loop now substitutes each
  directory's own path (it previously scanned only the first directory).

## 2026.08.22 — Skill test harness and proofreading de-spec

- A live, agentic test harness (`npm run test-skills`) now runs every
  bundled skill through a headless opencode session against the real
  Infobroker MCP and gates each run on the skill's grep-able completion
  token. `test-fixtures/skills/<skill>.json` manifests define the test
  prompt, expected tokens (asserted in order), and an optional rubric for
  the `--grade` LLM pass. Six skills, six tokens, evaluated end to end.
- The three writing skills that lacked an output contract gained a
  grep-able completion line: `summarization complete.`, `technical-writing
  complete.`, and `translation complete.`. All six skills are now
  mechanically testable.
- The `proofreading` skill was de-spec'd: it is now a pure prose-polish
  skill. Spec-mode structural detection and its `proofread FAILED.` handoff
  token were removed, so structural spec assessment is no longer this
  skill's job. The push pipeline's read-through prompt was reworded to run
  the authoring audit as direct instructions alongside a prose pass rather
  than invoking a now-removed spec mode. (D-029)

## 2026.08.23 — Workflow routing and skill consolidation

- The orchestrator skill (`skills/infobroker/SKILL.md`) now opens with a
  Phase 0 Classify gate that maps intent to one of nine workflow shapes,
  and a new reference `skills/infobroker/references/workflows.md` defines
  each shape (trigger, tool sequence, grepable output token, escalation).
  Five workflow capabilities were added without adding skills: competitive
  evaluation, literature review, monitoring/delta, adversarial/red-team,
  and vetting/due-diligence. (REQ-051, REQ-052, REQ-053)
- `deep-research` and `fact-checking` were consolidated into workflow
  shapes rather than standalone skills: deep-dive and fact-check procedures
  moved into the shape layer, and the two SKILL.md files were deleted. The
  bundled suite drops from six to four pipeline skills (plus the
  analysis-loop escalation). REQ-052 updated to reference four skills by
  name; REQ-053 gained the workflows.md reference. (D-028)
- `instructions/search-preferences.md` folded the built-in fallback clause
  into its opening paragraph. The `pipeline-map.md` reference now diagrams
  the routing-first entry point. (REQ-050)

## 2026.08.23 — Build tooling and spec-gate hardening

- The version-bump tool now also updates `package-lock.json`, and the
  version-check gate asserts both lockfile version fields match the root
  version, so a version bump can no longer leave the dependency lockfile
  silently stale. The current lockfile drift is corrected. (REQ-042)
- The release gate now verifies the root version matches the latest dated
  CHANGELOG entry, catching a release whose changelog and version have
  drifted apart.
- The spec-validation gate (G3) now rejects three spec-defect classes that
  previously slipped through silently: malformed REQ IDs (a numeric part
  that is not three digits), empty REQ bodies, and REQ bodies whose opening
  clause was truncated (a leading lowercase letter). Each is a gate-blocking
  error.
- The fallback-chain depth and the maximum redirect hops are now
  configurable via the `output` block, with the prior values (3 and 5) as
  defaults, and validated on load. This removes the last hard-coded runtime
  limits from the tool layer, extending the single-source-of-truth rule to
  them. (REQ-031, REQ-021a, REQ-080)
- The `providers` spec action now reports a token-footprint record — the
  byte size of the advertised tool surface and the median recent response
  size — derived from live registration rather than static literals.
  (REQ-081)

## 2026.08.23 — Tool default consistency and drift gate

- New REQ-080 (Tool Default Consistency): a tool parameter default declared
  in §4.3 is the value the tool applies when the parameter is omitted;
  config-sourced values resolve entirely from the configuration; no code
  path may carry a divergent numeric fallback. Enforced by G3.
- Removed dead/divergent fallback literals from the tool layer:
  `web_search` `max_results ?? 5` (zod already defaults 8), `kb`
  `max_results ?? 8` (schema now defaults 8), corroborate `max_iterations`
  and `confidence_threshold` `?? 5`/`?? 0.8`, the per-provider timeout
  `?? 15000` (defaults inheritance already supplies 12000),
  `first_pass_max_results ?? 8` (config carries 10),
  `latency_window_size ?? 100`, and the KB-first thresholds `?? 0.3` /
  `?? 0.5`. Config types for these values are now required, so the merged
  config — not a code literal — is the single source.
- `kb` search `max_results` default 5 → 8, matching `web_search`, and the
  default is now declared in REQ-060a. `web_search` defaults (`8`, `safe_search
  on`, `page 1`, `suggest false`, `content_type all`) restored to the REQ-020
  tool signature. §8.1 pseudocode `first_pass_max_results` comment corrected
  to the shipped 10.
- `validate-spec` (G3) now errors on a numeric fallback on a config lookup
  in the tool layer and on any spec/schema `max_results` divergence, so the
  recurring efficiency sweep is caught mechanically (D-027).

## 2026.08.23 — Corroboration rename, generic HTTP tier, and audience-expansion capabilities

- Renamed the multi-pass truth-finding tool `converge` to `corroborate`
  (D-024): tool slug, config block `corroboration`, response field, error
  code `corroboration_error`, `CorroborationResult/Finding` types, and §8
  "Corroboration Loop". The name matches the OSINT/IC discipline term
  ("cross-source corroboration"; ATP 2-22.9 "corroborated" OSINT) and reads
  natively across CTI, journalism, market research, academic, and engineering
  audiences.
- Implemented REQ-014 (Generic HTTP Provider Tier): a `generic_http` provider
  is defined entirely in `config.local.json` (`endpoint`, `query_param`,
  `results_path`, `field_map`) and resolved at runtime through the
  registration mapping; config validation rejects a malformed entry on load
  and reload. REQ-015 receives its citation alongside.
- New REQ-021a (network-target safety): `fetch_page` refuses loopback,
  private, link-local, and metadata hosts by default, revalidating on
  redirect, with a `fetch.allow_private_urls` opt-out.
- New REQ-026c (source preservation): `corroborate` best-effort archives
  corroborating source URLs via Wayback Save and reports `archived_url`
  alongside each live URL, off by default (D-026), non-blocking and bounded.
- New REQ-026d (provenance record): `corroborate` returns a `provenance`
  block (tool, version, iteration limit, threshold, per-source-type counts)
  in verbose output for downstream citation.
- New REQ-003 field: the normalized result shape gains an optional
  `original_source` when a provider declares the result is aggregated or
  resold (the generic-http `field_map` can map it), surfacing provenance for
  CAI-style transparency.
- `web_search` gains `content_type` (server-side URL-pattern post-filter) and
  `region` (passed to DuckDuckGo/Brave/Yep), and `safe_search` gains a
  `strict` value. Extended REQ-020/REQ-020d and `meta.ignored_params`
  transparency (REQ-020d).
- DuckDuckGo now treats an HTTP 202 anti-bot challenge and non-parseable
  responses as a `parse_error` failure rather than a silent empty, so the
  fallback chain advances (REQ-031). Empty result sets also advance the
  chain; a chain that ends on errors reports `all_providers_exhausted`, while
  an all-empty chain reports a valid empty result.
- Two new providers (D-025): **Yep** (keyed_http, Ahrefs first-party index,
  1,000 free requests, native `content_type`/`location` filters) and **Wiby**
  (builtin scraper, small-web directory, added to the `small_web` chain).
  Startpage was evaluated and rejected (ToS/CAPTCHA fragility). Provider
  count 18 → 20; fifteen now work with zero configuration.
- README: clarified that SearXNG is an optional self-hosted backend requiring
  nothing from the shipped server, and documented a "bring your own
  endpoint" generic-HTTP recipe.

## 2026.08.22 — fetch_page redirect safety fix

- `fetch_page`'s native HTTP fallback now follows redirects hop-by-hop,
  re-checking each resolved URL against the private-network guard, so a
  public page that bounces to an internal address (169.254.169.254,
  localhost, etc.) is refused rather than fetched. Previously the code
  checked the redirect target but then fetched the original URL again,
  so the redirect actually followed — and was fetched unguarded. (REQ-021a)

## 2026.08.22 — Research-native defaults, priority routing, and convergence authority

- New REQ-020c (`web_search` priority routing): the previously ignored
  `priority` parameter now routes queries by intent — `privacy` to the
  privacy-critical chain, `free_only` excluding keyed/self-hosted providers,
  `speed` by recent latency, `quality` (default) to the task-type chain.
  New REQ-020d (parameter transparency): the response reports in
  `meta.ignored_params` which of `time_range`, `page`, or `safe_search` the
  serving provider dropped. Chain selection and ignored-param logic are
  extracted to `src/chain.ts` and unit-tested.
- New REQ-026a (source authority): `converge` confidence now weighs
  corroborating sources by `source_type` via configurable
  `convergence.authority_weights`, so scholarly/encyclopedia/primary sources
  outrank generic web pages at equal source count. New REQ-026b (claim
  attribution): each finding binds every source to its own claim text.
  The `converge` synthesis statement is now a deterministic narrative over
  confirmed/contested/unverified findings rather than a count summary.
- Registrable-domain resolution moved from a hardcoded multi-label TLD list
  to the `tldts` public-suffix library (one runtime dependency), fixing
  domain-independence drift for arbitrary TLDs. The knowledge base now
  exposes an in-process `EmbeddingModel` interface (tf-idf remains the
  built-in) so a richer model can be dropped in without interface changes.
- Removed the fabricated `provider_confidence` block from the `providers`
  spec action, which reported an unspecified metric.
- Default tuning: `web_search` `max_results` default 5 → 8; `defaults.timeout`
  10000 → 12000 ms; `defaults.retry_count` 3 → 2 (backoff 1s/2s); convergence
  `first_pass_max_results` 8 → 10. §8.2 documents that the default confidence
  threshold of 0.8 gates `green` on the three-or-more-independent-sources tier.

## 2026.08.21 — Tool consolidation and output economy

- Consolidated the tool surface from 13 tools to 6. `web_search` absorbs
  `choose_provider` (task-type auto-selection, REQ-020a) and
  `search_suggestions` (suggestion mode, REQ-020b). `providers` unifies
  `list_providers`, `provider_health`, and `spec_health` (REQ-024, REQ-024a–c).
  `kb` unifies `kb_search`, `kb_ingest`, `kb_stats`, and `kb_delete`
  (REQ-060, REQ-060a–d). Removed REQ-022, REQ-023, REQ-025, REQ-041,
  REQ-061, REQ-062, REQ-063. The validate-spec tool list is now derived from
  `src/index.ts` registrations rather than hardcoded.
- New REQ-079 (Output Verbosity): configurable compact mode that omits
  optional metadata beyond title, URL, and snippet while retaining the
  REQ-001 envelope, defaulting to verbose. `web_search` and `kb` default
  `max_results` reduced and capped; `kb` search results carry only the
  contracted fields. `converge` caps corroborating sources at three per
  finding and adds a synthesis statement (REQ-026).
- REQ-031 fallback chains now exclude disabled or unauthenticated providers
  (tier-aware: keyed/self-hosted only) and allow concurrent first-hop
  dispatch; REQ-013 startup health no longer delays readiness.
- REQ-010 config gains a `defaults` block inherited by providers that do not
  override it; the redundant `type` field was removed from `config.json`;
  keyed providers (`brave`, `exa`, `tavily`) now ship `enabled: false` per
  DECISIONS.md D-005.
- Convergence quality: `first_pass_max_results` and `similarity_threshold`
  are configurable; source independence uses registrable domains rather than
  raw hostnames (§8.2). Recorded G1 fixtures refresh on a documented cadence
  (§9.2).

## 2026.08.21 — Generic HTTP provider tier (spec)

- New REQ-014 (Generic HTTP Provider Tier): a provider whose search behavior
  is defined by configuration rather than a provider module, addable without
  source changes via the user configuration layer. New REQ-015 (Provider
  Removal by Disable): disabling a provider removes it from dispatch without
  removing its entry or module, preserved across updates. (REQ-014, REQ-015)
- Supporting spec edits: terminology and §5.3 tier union gain the
  `generic_http` tier, a §A.7 recipe, an F12 failure mode, G1 test bullets,
  manifest rows, and taxonomy placement for the two new REQs. Recorded as
  forward-looking in DECISIONS.md D-019.

## 2026.08.21 — Self-contained skill suite

- The client-artifact skills now ship self-contained in the repository, so a
  fresh install carries the full research-and-writing pipeline with no
  outside skill dependency. Six pipeline skills are vendored — deep-research,
  fact-checking, summarization, technical-writing, proofreading, and
  translation. (REQ-052)
- Two former pipeline skills — copywriting and code-review — are dropped from
  the set and no longer referenced anywhere in the repository; they remain
  available as global skills where installed. The spec-authoring skills
  (spec-review, spec-engineering-loop) are likewise no longer shipped in the
  repository.
- The CTI-modeled research workflow was renamed from `research-engineering-loop`
  to `analysis-loop`, and wired into the orchestrator as the escalation path
  for high-stakes questions requiring gated analytic rigor.

## 2026.08.21 — Update-safety hardening for user data

- A knowledge-base storage-path change (e.g. an update altering the shipped
  default, or a user overlay no longer overriding it) is now detected and
  warned about instead of silently orphaning existing data. Pending writes
  flush to the previous path first, and the event is recorded in `kb_stats`.
  Data is never migrated or deleted. (REQ-010, REQ-067)
- Hot reload (`reload_config` and SIGHUP) now flushes pending knowledge-base
  writes before re-initializing, so an ingest still inside the write debounce
  window is no longer dropped on reload. (REQ-040)
- Config overlay merging now warns when a user layer replaces a non-empty
  shipped array (such as a `dispatch` chain) wholesale, surfacing that updates
  to that key's default will not apply. (REQ-010)

## 2026.08.21 — README update system hardening

- `validate-readme` now derives the tool surface from `src/index.ts` and the
  provider registry from `config.json` at validate time, so the README can
  never drift from the code or config. The previous hardcoded tool list
  omitted the four `kb_*` tools.
- The README DESIGN style guide gained a product principle, word budget,
  non-goals, refrain contract, and a 10-item binary style checklist for AI
  edits; the validator's prose scanner now skips HTML-comment content.
- The README auto-update prompt now runs a single Generate → Verify loop —
  phase 2 re-checks every claim against its source and reports high-severity
  findings before the mechanical gate.
- README prose now names the previously-omitted tools (`fetch_page`,
  `search_suggestions`, `kb_search`, `kb_ingest`, `kb_stats`, `kb_delete`,
  `spec_health`) in backticks, substantiating the "thirteen tools" claim.

## 2026.08.20 — Feature taxonomy and defect fixes

- A feature taxonomy appendix (§D) now groups every tool and every §4 REQ
  into eight thematic feature areas, each naming its primary REQ range and
  verification gate, to serve as the canonical map for improvement sprints.
  (REQ-078)
- The `validate-spec` script (G3) now enforces taxonomy exhaustiveness —
  every tool slug and every §4 REQ must appear in §D — and treats REQ-078 as
  a meta-REQ alongside REQ-055 and REQ-077.
- The README documents a Knowledge Base feature in §3 and links to the
  feature taxonomy; `validate-readme` checks both. (REQ-078)
- Defect fixes: `fetch_page` now honors its `max_length` parameter, the
  `converge` tool now accepts a `providers` parameter (REQ-026), `kb_search`
  now ranks by combined relevance and age (REQ-075), `list_providers`
  `active` filtering reflects operational status (REQ-024), `choose_provider`
  demotes providers at 80% quota (REQ-023), `spec_health` derives the build
  version from package metadata (REQ-041), and `fetch_page` auto-indexes
  full page content rather than the truncated snippet (REQ-064).

## 2026.08.20 — Spec format and style guide reform

- The REQ authoring conventions (Appendix B) now define a full format guide:
  mechanical limits on every REQ body (at most 800 characters, 8 sentences,
  8 SHALL clauses, one paragraph, and 5 backtick tokens outside the
  tool-signature and output/error-contract exemptions), RFC 2119 keyword
  semantics, optional EARS notation, a pre-commit authoring checklist, and
  proofreading/readability dimensions. The mechanical limits are now enforced
  as gate-blocking errors, not warnings.
- A REQ manifest (§9.5) lists every requirement with its section and
  verification gate, and the spec validator checks it against the §4 body for
  bidirectional coverage. (REQ-077)
- Section numbering in §4 was corrected to run sequentially, knowledge-base
  and output-contract REQ blocks were reordered numerically, and a table of
  contents was added. Appendix C now requires REQ provenance to the changelog
  and spec version. (C.10)

## 2026.08.20 — Build fingerprint determinism and hook staging

- The auto-generated build fingerprint block in `DECISIONS.md` no longer
  includes a `Generated:` timestamp, so re-running `npm run hash` on an
  unchanged tree produces no diff. The timestamp remains only in the
  gitignored `$TMPDIR/infobroker/fingerprints.txt`.
- The pre-commit hook now re-stages `DECISIONS.md` after `npm run hash`,
  so a spec-hash change lands in the same commit as the spec edit instead of
  surfacing as a post-commit dirty tree.
- Shell scripts remain gate-checked with `bash -n`; `shellcheck` is
  documented as recommended-but-optional (not a devDependency).

## 2026.08.20 — Push pipeline overhaul

- The `push-pipeline.sh` was restructured into a modular pipeline
  (`scripts/pipeline/lib.sh` + `scripts/pipeline/prompts/`) with the AI
  steps driven through a single persistent `opencode serve` session rather
  than four cold-start sessions, reducing per-run context reloads.
- Release-discipline guarantees were added: the pipeline now stages new
  files in the source tree (previously only already-tracked files were
  staged, so a sync that added a file shipped nothing), runs tests and
  version-consistency checks after the server sync, refuses to silently
  overwrite an existing version tag without `--force-tag`, and refuses to
  commit staged content matching secret patterns. (Appendix C.9)
- New flags: `--resume`, `--from=<step>`, `--parallel`, `--force-tag`,
  `--force-push`, `--allow-secrets`. Model tiering is configurable via
  `PIPELINE_MODEL` and `PIPELINE_LIGHT_MODEL`; dead-data scan scope via
  `SCAN_DIRS`.

## 2026.08.19 — Source distribution and update-preservation guarantees

- The specification now documents the actual deployment channel: Infobroker
  is distributed as a public source repository (hosted at git.gay) that users
  clone and run locally, with updates delivered as repository fetches. The
  prior "distributed via npm" claim was removed. (REQ-042)
- Applying an update now guarantees user-owned state is preserved: the user
  configuration layer, knowledge base content, and quota state all live
  outside the distributed tree and are never reset or overwritten by a pull.
  (REQ-043)
- Configuration is now layered: the tracked `config.json` holds shipped
  defaults, and a git-ignored `config.local.json` (or `INFOBROKER_CONFIG_LOCAL`)
  holds user overrides that take precedence and survive updates. (REQ-010)
- The client-integration snippet and project file tree were corrected to
  use repo-relative paths and to separate shipped files from user-owned
  state. A new failure mode documents update-clobbers-user-state mitigation.
  (F11)

## 2026-08-10 — Spec artifact drift remediation

- Vendor directory references removed from the specification, decisions
  document, and client integration snippet — the eight pipeline skills
  were moved to the global OpenCode skills directory during an earlier
  consolidation pass, but the spec and DECISIONS.md still pointed at the
  deleted `vendor/opencode-skills/` path. (REQ-052)
- README provider counts corrected from eight/en to ten/eight, matching
  the ten providers with "No" in the Key Required column of the adjacent
  table.
- The translation skill is now wired into the orchestrator as an explicit
  TRANSLATE phase in the Research Professional pipeline and a row in the
  Quick Guide table, closing the gap where it was listed in REQ-052 but
  absent from any pipeline.
- The `research-engineering-loop` skill (CTI-modeled research workflow)
  is now listed in the project file tree. It directly consumes Infobroker
  tools and was previously undocumented.
- Spec version reference bumped from v2026.08.06 to v2026.08.10.

## 2026-08-10 — Knowledge base freshness classification and consumer integration

- Content ingested into the knowledge base is now classified by freshness
  tier at ingest time — ephemeral, recent, stable, or evergreen — based on
  query intent, time range, and source provider. Each tier defines its own
  confidence decay rate and expiry interval, so news results age out quickly
  while encyclopedia content persists indefinitely. (REQ-074, REQ-075)
- Expiry is now determined by freshness tier rather than source type,
  resolving the problem where all web search results shared the same
  expiration window. (REQ-066)
- Web search now queries the knowledge base before hitting external
  providers. If the KB returns results that meet configurable relevance and
  freshness thresholds, those results replace external search entirely — no
  API calls wasted on previously researched questions. An empty or disabled
  KB does not prevent external search. (REQ-076)
- `choose_provider` now recommends knowledge base search as a first-resort
  option when the KB is configured and contains content. (REQ-023)
- `spec_health` now reports knowledge base status: total chunks, collection
  breakdown, freshness tier distribution, and last ingestion time. (REQ-041)
- The client search-preferences instruction file now directs AI clients to
  check the knowledge base before making external web requests. (REQ-050)
- The Infobroker skill pipelines now include a RECALL phase that searches
  the knowledge base before external web search, allowing cached results
  to skip the full research pipeline. (REQ-051)
- The `kb_search` tool description now signals its role as the
  first-resort search tool, describing its content as cached results from
  previous web_search, fetch_page, and converge calls with
  freshness-adjusted scores.
- Freshness tier configuration accepts the legacy `expiry` shape with a
  deprecation warning, so existing config files continue working without
  migration. (REQ-074)
- Spec validation now checks that the instruction and skill files contain
  knowledge base routing language. (REQ-050, REQ-051)

<!--
  CHANGELOG WRITING STYLE

  Every entry must be comprehensible to someone who hasn't read the spec
  in a month. The changelog is for human readers, not for spec traceability.

  Rules:

  1. Human-readable description first. Open every bullet with what changed
     and why it matters in plain English. The REQ reference follows in
     parentheses — it's a traceability anchor, not the subject.

     Yes: "Rate limiting is now enforced per-provider with configurable
          intervals, preventing any one provider from dominating shared
          quota pools. (REQ-030)"

     No:  "REQ-030: Added per-provider throttling..."

  2. No internal diffs. Don't list provider count changes, config entry
     additions, or file count updates. Those are maintenance records, not
     changelog content.

  3. Group by what a user or operator experiences. Organize bullets under
     each date heading by impact area, not by REQ number order.

  4. Reader test. Every bullet must pass: "Would someone who hasn't read
     the spec in a month understand what changed and why it matters?"
-->

## 2026.08.10 — Code and spec hardening via plan-review audit

- Quota counters are now written to disk at intervals rather than
  synchronously on every increment, eliminating a latency bottleneck
  under concurrent load. Durability on shutdown is preserved via a
  process-exit flush. Quota reports now expose daily and monthly
  counters separately rather than a single opaque maximum. (REQ-033)

- Retry backoff now includes random jitter, preventing thundering-herd
  retries when multiple callers hit the same transient error. Retry
  eligibility regex matching now uses word boundaries to avoid false
  positives from coincidental status-code substrings. The unused
  `slug` parameter was removed from the retry signature. (REQ-032)

- Rate-limiter no longer registers providers without an active
  per-second limit, and uses the pre-sleep timestamp for the elapsed
  interval rather than the post-sleep clock. (REQ-030)

- Normalized results with empty URLs are now discarded rather than
  passed to callers as junk. A provider-specific field-alias map
  handles edge-case provider formats without touching the generic
  normalization logic. The normalizer also handles one level of
  nested object fields (e.g., `{title: {rendered: "..."}}`) instead
  of silently dropping them. (REQ-003, REQ-073)

- Knowledge base ingestion is now deduplicated by source URL —
  re-ingesting the same URL updates existing chunks rather than
  creating duplicates. IDF weights are computed from the pre-ingestion
  vocabulary, eliminating the self-influence bias where a new
  document's own terms inflated its vector scores. KB writes are
  debounced at the same 30s interval as quota writes. A configurable
  vocabulary dimension cap (`max_vocab_terms`, default 10,000) bounds
  TF-IDF vector size for large stores. Keyword-match regexes are
  compiled once per query rather than once per chunk, and auto-index
  batches flush in one write rather than per-result. (REQ-060 through
  REQ-067, REQ-072)

- The `ProviderConfig` type dropped the vestigial `type` field (the
  `tier` field already serves this purpose) and the `"scraped"` enum
  value. The `ToolErrorResponse` error object no longer redundantly
  nests `provider` when it already appears at the top level.

- `converge` now accepts searchers via an optional `options.searchers`
  parameter, allowing tests to inject mock searchers through the API
  rather than monkey-patching module-level state. Added test coverage
  for error recovery (one provider throws, others continue), quota
  exhaustion mid-iteration, and the §8.2 confidence table mapping.

## 2026.08.10 — Vendor Skill Consolidation

- Vendored skill files (`code-review`, `deep-research`, `fact-checking`,
  `summarization`, `technical-writing`, `copywriting`, `proofreading`,
  `translation`) were moved from `vendor/opencode-skills/` into the global
  opencode skills directory, eliminating project-level duplication. The
  global skill stubs were previously empty; the vendored copies were the
  sole source of content. The vendor directory is removed and the
  project's `opencode.json` no longer references it.

## 2026.08.10 — Provider Backend Hardening

- Provider backends are now registered in a typed `PROVIDERS` registry instead
  of a manually maintained switch statement, so adding a new provider requires
  only the module file and one registry entry — no tool handler code changes.
  The `Provider` interface is enforced at build time by TypeScript. (REQ-070)

- Every outbound HTTP request now carries a consistent server identifier,
  enforced through a shared HTTP client used by all 18 providers. This replaces
  41 individually hardcoded User-Agent headers with a single source of truth.
  HTTP timeouts are applied uniformly from provider configuration. (REQ-071)

- `provider_health` now performs a live connectivity check against the
  provider during each invocation, replacing startup-only health probes.
  The reported status and latency reflect current conditions. (REQ-025)

- `fetch_page` now supports arXiv and Stack Exchange as content renderers,
  enabling retrieval of paper abstracts and top-voted answer bodies. (REQ-021)

- All 18 providers now accept `SearchOptions` (max_results, safe_search,
  time_range, page), with server-side `max_results` enforcement as a
  safety net for providers that ignore result-count parameters. The
  previously dead `page` parameter is wired through to provider search
  functions.

- Brave Search now accepts `time_range` for recency-filtered queries.

- Duplicate HTML-stripping code removed — `stripHtml` is now a single
  shared utility used by Wikipedia, Wiktionary, and Stack Exchange.


- The `converge` tool now accepts a `providers` parameter so users can
  scope multi-source verification to specific backends (REQ-026).

- Convergence no longer simply counts unique domains and deduplicates
  sources. It now compares what sources actually claim using token-based
  similarity, clustering agreeing sources and surfacing competing
  perspectives when sources disagree. This transforms convergence from
  federated search with deduplication into a truth-finding loop that
  detects agreement, contradiction, and gaps (REQ-026).

- Phase 1 broad search now dispatches to all providers in parallel using
  `Promise.allSettled`, cutting convergence latency significantly for
  typical configurations. Per-provider throttles remain independent and
  safe for concurrent dispatch.

- Gap refinement (Phase 3) now distributes follow-up queries across
  available providers using round-robin selection rather than repeatedly
  hitting a single backend, improving result diversity.

- Provider retry behavior is now configurable per-provider: each provider
  in `config.json` accepts `retry_count` and `retry_backoff_ms` fields
  that override the default exponential backoff (1s, 2s, 4s). Absent
  configuration preserves existing behavior (REQ-032).

- Convergence now has 26 automated tests covering topic extraction, claim
  similarity scoring, agreement detection, disagreement with perspectives,
  provider filtering, and iteration limits.

## 2026.08.10 — Spec Review Remediation

- The dispatch table in §7.2 was aligned to the canonical `config.json`:
  `general_web` now lists Brave as primary (matching the active dispatch
  chain), `academic` drops CORE as a fallback (not in the configured
  chain), and `privacy_critical` promotes DuckDuckGo to primary with
  SearXNG as fallback (reflecting SearXNG's default-disabled state).

- "KB" is now formally defined in the Terminology table (§3) and REQ-065
  and REQ-067 use the full "knowledge base" term in their bodies, removing
  an undefined abbreviation from normative language.

- REQ-065's collection resolution chain was rewritten from a 4-step
  procedural algorithm to a precedence-based contract, per SR-011(a)'s
  prohibition on algorithm descriptions in REQ bodies.

- REQ-003's inline type shape (`{title, url, ...}`) was replaced with
  plain-English prose. REQ-013's vague "slow/limited" qualifier was
  replaced with measurable conditions (latency exceeds configurable
  threshold, partial results). `togglable` was corrected to `toggleable`.

- SR-004's zero-config provider list was expanded to include all
  free-tier providers now enabled by default in `config.json`: Wikidata,
  OpenStreetMap, arXiv, Marginalia, Mojeek, Semantic Scholar, Stack
  Exchange, GitHub, and CORE.

- A REQ block reservation note now appears before §4, documenting the
  numbering scheme for new contributors. §4 gains an explicit "Out of
  scope" clause per Appendix C.8.

## 2026.08.10 — Knowledge Base Implementation + Repo Hygiene

- A new Knowledge Base subsystem is implemented: four MCP tools provide
  semantic and keyword hybrid search over locally indexed research results
  (`kb_search`), explicit text or URL ingestion (`kb_ingest`), operational
  metrics (`kb_stats`), and content removal (`kb_delete`). Vector embeddings
  use in-process TF-IDF with cosine similarity — zero external dependencies.
  (REQ-060 through REQ-067)

- Search results, fetched page content, and convergence findings are
  automatically indexed after each tool call via `setImmediate`, never
  delaying or erroring the primary response. Auto-indexing is togglable
  via the `kb.auto_index` config field. (REQ-064)

- Content expiry runs on startup and at a configurable maintenance interval,
  removing chunks whose source-type age exceeds the configured threshold.
  Collections are implicit namespaces resolved from tool parameters,
  environment variables, config defaults, or literal "default". Storage
  corruption triggers automatic backup and fresh store creation.
  (REQ-065, REQ-066)

- The KB configuration section lives in `config.json` alongside provider
  configuration and hot-reloads per `reload_config`. KB tools return a
  config error when the section is absent — the server operates normally
  without it. (REQ-067)

- A content-addressable build manifest (`scripts/hash-manifest.ts`)
  fingerprints every artifact category (spec, source, config, dependencies,
  artifacts) using SHA-256. Hashes are embedded in DECISIONS.md for
  git-trackable integrity and written to `$TMPDIR/infobroker/fingerprints.txt`
  for local comparisons. A new `npm run hash` script regenerates the
  manifest, and `npm run validate-spec` warns when the spec hash is stale.

- The stale `push` script reference in `package.json` was corrected to
  point at `push-pipeline.sh`. The `per_hour` field was removed from
  `ProviderConfig.rate_limit` (never consumed, removed from the spec's
  Provider interface in the 2026.08.08 pass). The pre-commit hook now
  runs `npm run hash` before other checks.

- DECISIONS.md D-010 was updated to reflect that REQ-035/036/037 are
  now implemented. D-011 was replaced with the KB implementation note.
  The README's zero-config provider count was corrected from 7 to 8.

## 2026.08.09 — Knowledge Base Spec Engineering

- A new Knowledge Base subsystem is specified: four MCP tools (`kb_search`,
  `kb_ingest`, `kb_stats`, `kb_delete`) provide semantic and keyword hybrid
  search over locally indexed research results, explicit document ingestion,
  operational metrics, and content removal. (REQ-060 through REQ-063)

- Search results, fetched page content, and convergence findings are
  automatically indexed after each tool call without delaying or erroring
  the primary response. Auto-indexing is togglable via configuration.
  (REQ-064)

- Collections act as implicit namespaces resolved from tool parameters,
  environment variables, or config defaults. Content expires per source
  type at configurable intervals, with cleanup on startup and periodic
  maintenance. (REQ-065, REQ-066)

- The knowledge base configuration section lives in the main config file
  alongside provider configuration and hot-reloads per the existing
  config reload mechanism. (REQ-067)

- The architectural invariant against local data sources (SR-001) is
  relaxed to acknowledge the knowledge base as a derivative cache —
  the server operates normally when the KB is uninitialized or disabled.

- New failure modes document embedding model unavailability (F9) and
  storage corruption recovery (F10).

- The specification health report (REQ-041) no longer enumerates return
  field names, eliminating a pre-existing catalogue violation warning.

- A new DECISIONS.md entry (D-011) documents REQ-060 through REQ-067 as
  forward-looking requirements from the spec-engineering pass, with
  intentional validate-spec warnings until implementation.

## 2026.08.08 — Push Pipeline

- The lightweight `scripts/push.ts` was replaced with a comprehensive
  `scripts/push-pipeline.sh` that runs a 9-step gate before pushing:
  pre-flight checks, spec audit, spec read-through with proofreading,
  server sync against the spec, provider auth doc regeneration, final
  typecheck gate, dead-data scan, and README/reference refresh before
  committing, tagging, and pushing.

## 2026.08.08 — Cross-cutting Infrastructure Spec Engineering

- A new requirement mandates config validation on load and reload:
  the server must reject configs with missing provider fields, dispatch
  chains referencing nonexistent providers, or invalid rate-limit values.
  Invalid configs on reload leave the previous config active. (REQ-037)

- Quota persistence timing is now explicit: counters are written to disk
  after every quota increment, matching the synchronous-per-request
  implementation strategy. (REQ-033)

- The unused `perHour` field was removed from the Provider interface in
  §5.3. It existed in the type definition but was never consumed by
  rate-limiting or quota-tracking code.

- A rate-limit field ownership note was added to §4.4: `per_second`
  governs throttling (REQ-030); `per_day` and `per_month` govern quota
  (REQ-033/034). Previously this split was discoverable only by reading
  the source.

- A new DECISIONS.md entry (D-010) documents REQ-035, REQ-036, and
  REQ-037 as forward-looking requirements from the spec-engineering pass,
  explaining the intentional validate-spec warnings.

## 2026.08.08 — Provider Backends Spec Engineering

- The failure-mode table (F2) now accurately describes scraped provider
  architecture: results are extracted via CSS selectors that break on
  upstream HTML changes, with fallback chain advancement per REQ-031
  providing recovery. The previous "parsed defensively" claim did not
  reflect the single-path selector implementation.

- The Provider interface in §5.3 now reflects the actual health-function
  return type (`{ status, avgLatencyMs }`) rather than the full
  `HealthReport` type, which is assembled in the skeleton layer. This
  resolves a documented spec-code mismatch.

- REQ-020 (web_search) now defines the contract for unsupported parameters:
  providers must accept all parameters silently, ignoring those they don't
  support. The server is responsible for enforcing `max_results` by
  post-filtering when the underlying provider ignores it.

- `native_fetch` was removed from the §5.2 Layer 2 provider list and
  documented as an inline implementation in the `fetch_page` tool handler.
  It had no provider file, no health check, and no rate limiting — the
  only "provider" that wasn't one.

## 2026.08.08 — MCP Skeleton Spec Engineering

- A new requirement mandates per-provider request timeouts: calls that
  exceed the timeout are treated as transient failures and advance the
  fallback chain. Previously, a hung provider could stall a tool call
  indefinitely. (REQ-035)

- Provider latency metrics must now be computed over a bounded,
  configurable time window rather than unbounded all-time accumulation —
  preventing stale averages from misleading health reports over long
  uptimes. (REQ-036)

- SR-005 was amended from "providers are plugins" to "providers are
  standalone modules" to match the current architecture (standalone
  functions wired via switch statement). This resolves a documented
  spec-code gap (see DECISIONS.md D-002, D-007).

- SR-010 was strengthened to define what "validated" means: structural
  checks (type, range, format, URL well-formedness) on every input field
  before any outbound request is dispatched.

## 2026.08.08 — Spec Hygiene: Code Review Remediation

- A stale REQ-006 citation was removed from `src/index.ts` — the SIGHUP
  reload behavior it referenced was absorbed into SR-006 and REQ-040.
  (SR-006, REQ-040)

- The `fetch_page` tool's `renderer` parameter now lists all four supported
  renderers (`jina`, `native_fetch`, `wikipedia`, `internet_archive`) and
  uses the correct `native_fetch` slug matching the zod schema. (REQ-021)

- SR-011 now explicitly exempts tool-parameter signatures from the
  "no parameter types or defaults" rule — parameter names, required/optional
  status, and default values define the tool's external contract and are
  part of the *what*, not the *how*. Algorithm descriptions and internal
  mechanics remain prohibited.

- Every REQ in §4 now ends with a `_Check:` citation referencing its
  verification gate (G0, G1, G3), in accordance with Appendix B's REQ
  anatomy convention. REQ-055's `_Check: T55` was updated to `_Check: G3`.

- A provider tier naming map was added after §5.3, documenting the mapping
  between human-readable tier names (Built-in, Free HTTP, etc.) and their
  code identifiers (`builtin`, `free_http`, etc.).

- Build Phase 3 was renamed from "Keyed Providers" to "Registration-tier
  & Keyed Providers" to accurately reflect that Semantic Scholar, Stack
  Exchange, GitHub, and CORE have free unauth tiers.

## 2026.08.06 — Auth Derivation from Config

- Provider auth requirements are now derived from `config.json` rather than
  duplicated across the spec's reference tables. The `Auth` column was
  removed from §6.3 and per-provider auth notes were stripped from §A
  (Appendix A). The spec now defines only the mechanism (REQ-011/012) while
  `config.json` is the canonical source for which providers require keys.

- A new build step (`npm run generate-auth`) reads `config.json` and
  produces `skills/infobroker/references/provider-auth.md` — a generated
  reference table mapping each provider to its tier, auth requirement, and
  env variable. The generated file is checked into version control and
  validated for staleness by `npm run validate-spec` at commit time.

- AGENTS.md's provider table no longer has an `Auth` column; it points to
  the generated reference instead. The §5.4 build phases now include the
  auth generation step.

## 2026.08.06 — Full Spec-Compliant Rebuild

- Rate limiting now actually works — all providers are now configured
  with their per-second intervals at startup, preventing quota exhaustion
  from runaway requests. (REQ-030)

- HTTP retries now detect transient errors by status code rather than
  string-matching, so rate-limit responses from Jina Reader, DuckDuckGo,
  and other providers are properly retried with exponential backoff.
  (REQ-032)

- Configuration can now be hot-reloaded by sending SIGHUP to the process
  in addition to the `reload_config` tool, matching the spec's dual-reload
  requirement. (SR-006, REQ-040)

- The fallback chain is now capped at three providers deep by default,
  preventing unbounded provider cascades. (REQ-031)

- Every provider now reports its status at startup, so you can see which
  backends are reachable before the first query. (REQ-013)

- All thirteen tools now return the standardized JSON envelope with status,
  provider, and results fields — `fetch_page`, `search_suggestions`,
  `choose_provider`, `list_providers`, `provider_health`, `spec_health`,
  and `reload_config` were previously returning plain text or ad-hoc
  formats instead of the contracted JSON shape. (REQ-001)

- Eleven new provider backends are now implemented and wired: arXiv,
  Semantic Scholar, Stack Exchange, GitHub, CORE, Marginalia, Mojeek,
  Brave Search, Exa, Tavily, and SearXNG. All 18 configured providers
  have dedicated source files with search and health-check functions.
  Keyed providers authenticate via their documented env-vars and report
  inactive when keys are missing.

- The convergence engine was rewritten to match the three-phase algorithm
  in the specification: broad search across active providers, claim
  extraction with cross-source reconciliation, and targeted gap refinement
  with derived queries. Confidence scoring now follows the independent
  domain-count table. (REQ-026)

- `choose_provider` now recognizes all 13 task types (including small_web,
  structured_fact, semantic, synthesis, and privacy_critical) and
  deprioritizes quota-exhausted providers in its recommendations. (REQ-023)

- A DECISIONS.md file documents all architectural choices, provider wiring
  conventions, and exemption waivers. The AGENTS.md provider table now
  lists all 18 backends.

## 2026.08.06 — Spec Authoring & Drift Prevention

- Requirements must now state contracts, not implementations — two new
  standing rules (SR-011, SR-012) mandate that every REQ describes *what*
  the server does, with red-team review for ambiguity and edge cases
  before finalization. Appendix B defines the full authoring conventions;
  Appendix C prescribes the development discipline for preventing
  spec-code drift. (REQ-055)

- Every source file now cites the requirements it implements via
  `@implements` header comments, enabling automated bidirectional
  spec-code traceability. A new G3 verification gate (`validate-spec`)
  enforces coverage at commit time. (REQ-055)

- Automated spec-code drift detection now available via `npm run
  validate-spec` and `npm run check`. The latter runs typecheck,
  spec validation, and README validation in sequence — all must pass
  before committing.

- AGENTS.md updated with spec authoring guidelines and the pre-commit
  gate workflow.

## 2026.08.06 — Initial Build

- MCP skeleton with stdio transport
- Zero-config providers: DuckDuckGo (HTML scraping), Jina Reader, Wikipedia, Wiktionary, Wikidata, OpenStreetMap, Internet Archive
- Keyed provider configuration: Brave, Exa, Tavily, SearXNG, Semantic Scholar, Stack Exchange, GitHub, CORE
- 13 tools: `web_search`, `fetch_page`, `search_suggestions`, `choose_provider`, `list_providers`, `provider_health`, `converge`, `reload_config`, `spec_health`, `kb_search`, `kb_ingest`, `kb_stats`, `kb_delete`
- Per-provider rate limiting and persistent quota tracking
- Fallback chain with configurable depth
- Convergence engine: multi-pass truth-finding with cross-source verification
- Client artifacts: `search-preferences.md`, skill pipeline, bundled skills
- Result normalization across all provider formats
- Hot-reloadable configuration
