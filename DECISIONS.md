# DECISIONS.md — Infobroker Implementation Decisions

## Active Decisions

### D-229: Article Word Count Counts Body Prose Only (CR-15; 2026-12-27)

Article word count and sentence statistics use cleaned body prose with
headings, fenced and inline code, markup, and Markdown link URLs excluded, so
decorative syntax no longer inflates the target-length check. The definition
is stated in the article template and asserted by `validate-spec`; defect
fixtures are recalibrated to their prose counts while the deliberate
word-count defect stays far off target.

### D-228: Receipt Reasons and Diagnostics Belong to Their Producer (CR-10, CR-12; 2026-12-27)

`meta.provider_diagnostics` is attributed per provider and only the serving
provider's diagnostics reach the response (for fused results, only an
unambiguous single-provider fusion may carry them). Report verification splits
reason counts: claim-source reasons (`snippet_basis`, `not_cached`) sum to
`sources.unverifiable`, linked-source reasons live under
`report_sources.unverifiable_reasons`, and a missing report is reported by
`report: "unverifiable"` plus `state_reason: "report_unverifiable"` without
inflating any source tally; `sources.details` entries name their matching
reason.

### D-227: Bounded State-File Retry, Memory Fallback, and Truthful Quota Reports (CR-13, CR-14, CR-17, CR-18; 2026-12-27)

Provider-state transactions retry SQLite busy/locked errors up to three total
tries with 25 ms and 50 ms synchronous backoffs, then close the handle, audit
`provider_state_fallback`, and execute the operation against the in-memory
rows; a write or commit store failure takes the same fallback once. Circuit
success resets circuit fields while preserving in-flight, pacing, and
last-call fields, and the unused owner export is gone. Reloading configuration
deletes rate-limit entries for disabled, removed, or unconstrained providers.
Quota consumption reports the true post-consumption report, including
`exhausted: true` with zero remaining on the last allowed slot, and the dead
debounce/flush path is removed because writes are synchronous.

### D-226: Half-Open Probe Leases Gate Every Dispatch Path (CR-7; 2026-12-27)

A half-open circuit no longer admits concurrent probes. Every dispatch path —
search, fetch, citations, and corroboration — claims a probe lease before quota
or the outbound call: a closed circuit dispatches without a lease, an open one
is refused as cooling, and a half-open circuit admits one caller while
refusing concurrent callers without spending quota or issuing a request. The
lease releases on success, failure, cancellation, and timeout, and panic
dispatch keeps its deliberate bypass.

### D-225: One Authority Policy for Ranking and Contradiction (CR-5, CR-11; 2026-12-27)

Source-quality tier and score now share one precedence — blocked, low,
primary suffix, trusted, unknown — so a host such as `who.int` resolves
`primary` (1.0) rather than `trusted`. Batch merging accepts the caller's
ordering mode and quality weighting: search batches sort globally by own-query
semantic relevance plus configured `source_quality.weight`, while fetch
batches preserve input order. The shipped `corroboration.authority` overrides
cover every low-quality domain at <= 0.2 and every trusted domain at >= 0.9,
keeping both policies aligned.

### D-224: Authority Threshold Applies to Each Conflicting Side (CR-1, CR-6; 2026-12-27)

A contradiction now forces `contested` only when the disagreeing side has a
source whose resolved authority clears `corroboration.contradiction_min_weight`
(0.35); the agreeing cluster's credibility no longer supplies that check, and
the explicit `support: "contradicts"` member itself must clear the threshold.
Low-authority contradictions remain recorded in `sources` without vetoing a
credible agreeing cluster. The configuration value is validated as an optional
finite number in 0..1.

### D-223: Mechanical Docs/Defaults Drift Guards (CR-8, R-1; 2026-12-27)

Documentation drift recurred across the spec, README, defaults register, and
reference docs, so the defaults register gains scalar-row parity against
`config.json` (compound, prose, effort-shorthand, and wildcard cells are
skipped explicitly) and a docs-defaults test binds prose claims to shipped
config and tool-schema defaults. Effort-tier rows keep the section's documented
`providers/variants/pages/concurrency` shorthand; every other single-backticked
scalar or JSON literal must equal the config value.

### D-222: Held-Out Reranker Validation Confirms Default-On (R-2; 2026-12-27)

An independent 12-case holdout corpus spanning general web, news, academic,
code, and synthesis confirmed the reranker quality gain outside the tuning
corpus: control nDCG@10 0.4180 / precision@5 0.2000, lexical nDCG@10 0.9047
(delta +0.4867) / precision@5 0.6000 (delta +0.4000), and embedding nDCG@10
0.8994 / precision@5 0.6000 (reported only). The ship gate (nDCG@10 delta
>= 0.03 and precision@5 delta >= 0) passes, so `search.rerank.enabled`
remains `true` by default and the holdout block is reported beside the tuning
corpus.

### D-221: Editorial Skill Standards and Review Contract (2026-12-27)

The editorial writing and review skills gain fallback voice, terminology, news/analysis/opinion, plain-language, quote-in-context, primary-source, date, link-liveness, findings-table, correction-note, and ownership obligations, asserted verbatim by validate-spec. The review skill checks quotes in context and reports link-liveness; the review owns the source-span audit while the pipeline step adds verify_claims for contested claims.

### D-220: Shared Audience Vocabulary and Article Manifest Validation (2026-12-27)

The shared audience list gains a `general` value across the report template, the search direction description, and the article manifest, with one test reconciling all three surfaces. The article validator rejects off-list audiences, malformed field types, invalid dates or claim statuses, unresolved quote sources, and invalid or duplicate source ids, and the template documents the same rules.

### D-219: Config-Override Warnings, Receipt Reasons, and Closeout (2026-12-27)

A user layer that replaces a shipped dispatch chain or empties `reserve` can
silently remove configured search providers; `config_override_array` is now
action-required for reserve/dispatch replacements while benign arrays stay
informational. KB receipt verification keeps its state ladder and adds
per-source `unverifiable_reason` (`snippet_basis`, `not_cached`,
`report_missing`) with aggregate counts. Health/spec report the shared
provider-state path, and the scheduling roadmap section is removed at closeout.

### D-218: Deterministic Article Quality Gate (2026-12-27)

The final article, not a companion report dossier, is validated: a fenced
`article-manifest` block must precede the first section and declare the article
contract; word count, prompt leakage, verbatim quotes, linked sources, and
blocked brief-claim phrases are errors while repeated contrast constructions,
one-line paragraph ratio, and sentence-length statistics are warnings. The
`validate-article` CLI exposes `--article`, `--json`, `--report-only`, and
`--help`, and `check-report-fixtures` runs both report and article corpora so a
defect fixture cannot silently pass.

### D-217: Separate Article Workflow and Editorial Skills (2026-12-27)

Articles have a different structure, citation, and voice contract than the
report skeleton, so the Article / Editorial shape is separate: Brief →
Research → Draft → Lint → Independent Editorial Review → Fact/Quote Audit →
Render Check → Archive. `editorial-writing` owns voice calibration, the
claims ledger, reader-context rules, and anti-slop drafting;
`editorial-review` runs a fresh three-pass review and must rerun after
substantive edits. Both state completion tokens imperatively (REQ-149).

### D-216: Authority-Weighted Contradictions and Compact Verification (2026-12-27)

A single low-authority post could flip a claim confirmed by major outlets
because any contradicting cluster forced `contested`. Contradictions now count
toward `contested` only when the contradicting source's resolved authority
meets `corroboration.contradiction_min_weight` (0.35); lower-authority
contradictions remain in the evidence without vetoing the agreeing cluster.
Social/UGC content-farm domains carry low overrides and trusted outlets high
ones, verification defaults tighten to three iterations and fifteen HTTP calls
with `preservation.archive` off (snapshots stay enabled), and compact output
caps source snippets while dropping optional snapshot/provenance arrays.

### D-215: Lossless Fetch Batches and Shared Fetch Deadlines (2026-12-27)

An array fetch that partly failed produced only per-query metadata, so callers
could miss which URL failed, and independent per-URL budgets let a batch
outlive the configured request budget. Failed URLs now appear in a top-level
`errors` list beside successful `results`, one shared deadline bounds the
batch with per-URL timeout errors, and `fetch.default_max_chars` (20000) sets
the omitted-length default. HTML extraction drops cookie/ad chrome alongside
existing boilerplate, while compact passage responses omit duplicated aliases
without changing the normal contract.

### D-214: Source-Quality Tiers, Query Provenance, and Measured Reranker (2026-12-27)

Search ordering was semantic-only while the configured source-quality lists
were empty and batch merges lost which query produced each result. The shipped
quality weight rises to 0.35 with populated trusted and low-quality lists, each
result carries a `source_quality` tier retained in compact output, snippets are
bounded at 600 characters, and batch results keep `query`/`query_index` and
sort by relevance to their own query plus quality. The lexical reranker was
benchmarked on the fusion fixtures: nDCG@10 0.5516 → 0.9342 (+0.3825),
precision@5 0.2889 → 0.3111 (+0.0222), p95 0.435 ms; with no nDCG regression
`search.rerank.enabled` is now true.

This supersedes the default-off ruling in D-154.

### D-213: Result-Aware Health and SearXNG First in Search Chains (2026-12-27)

A 200 response from a scrape-based or meta-search provider can be a challenge,
an error body, or JSON with every engine suspended. Health probes now parse the
payload and only report active on a real result or an explicit no-results
marker; SearXNG surfaces unresponsive-engine diagnostics and fails instead of
silently returning empty, while DuckDuckGo uses browser-like headers, detects
challenge markers, and falls back to its Lite surface. SearXNG is placed first
in the shipped general-web and news chains while remaining disabled by default;
the shipped settings template enables Bing/Yahoo and documents the manual rollout.

### D-212: Retry-After, No Immediate 429 Retry, and Filtering Cooling Providers (2026-12-27)

Retrying a 429 inside the same provider multiplies load and hides the remote
delay. A 429 now advances to fallback immediately, while cooldown uses the
larger of the configured bench and a bounded `Retry-After` header. Known
unavailable providers (cooling, quota-exhausted, unusable) are removed before
chain selection so the first-pass budget is spent on providers that can answer;
an all-open chain still keeps one panic probe. Shorter interactive timeouts and
a smaller request budget bound latency without forcing a keyed provider.

### D-211: Shared Per-Minute Budgets and Concurrency Slots (2026-12-27)

An interval-only throttle lets parallel processes multiply the request rate.
The provider runtime store now carries the sliding-window minute counter and
in-flight lease, while per-provider `per_second` pacing keeps its jitter and
local queue. Providers without the new keys stay unthrottled by per-minute and
concurrency caps, so the change is additive. Slots are released in `finally`
and stale leases expire, so a failed or crashed call cannot block a provider.

### D-210: Shared Provider Runtime State and Atomic Quota Reservation (2026-12-27)

Per-process cooldown maps and a check-then-increment quota path let concurrent
MCP server processes each believe a provider was healthy and each spend the
last quota slot. Cooldowns, open counts, failure streaks, and half-open leases
now live in an additive SQLite store beside the state files, with a bounded
in-memory fallback and an audit notice when it cannot open. The existing
`quota.json` contract and path are preserved; an adjacent lock makes a single
read-modify-write reservation before dispatch atomic across processes, and the
reserved attempt counts even when the request fails or returns empty.

### D-209: Separate CAPTCHA Bench and Coalesced Open (2026-12-27)

A CAPTCHA challenge is not an authentication failure: it clears once the remote
bot check passes, so benching it on the multi-hour auth ladder locked a provider
out for most of a day after a single concurrent batch. CAPTCHA now has its own
minutes ladder while auth keeps the hours ladder. Concurrent failures reported
while a circuit is already open coalesce into the in-flight bench instead of
incrementing escalation, and search reports an anti-bot challenge as a
rate-limited outcome rather than a parse failure.

### D-208: Release Pipeline Process Improvements (2026-12-20)

The release pipeline runs one cheap static preflight before AI edits and a
single full final gate on the tree to ship; repair turns run targeted checks
and never invoke the full suite themselves, and every gate attempt records its
timing. AI-modified trees require explicit acceptance before commit: an
interactive run shows `git status --short` and `git diff HEAD --stat`, while an
unattended run needs `--accept-ai-diff` (deterministic `--no-ai` prepared
releases need no extra flag). The deterministic config-schema generator joins
the reference refresh, a version-only `src/index.ts` diff skips the sync code
review, and the README guard ignores stamp-only edits. Each AI step runs in its
own fresh session rather than a shared transcript, and the changelog prompt
requires a bullet for any added or modified REQ body.

Release tags are annotated and signed when git is configured to sign; release
commits (single and split-series) carry release-base, version, review-shard,
run-id, and repair trailers; and every successful non-dry completion archives
the run record under the release archive directory with `readiness.txt`.
Post-publish verification is opt-in (`--verify-publish` and
`npm run verify-release`), reporting npm package and MCP registry status with
published/pending/error exits rather than making every release wait. Release
hygiene advisories for open roadmap sections, fixture/benchmark changes, docs
changes, and open local plan records are advisory only and never block. Narrow
spec-authoring lint rules (score recipes, HTML tag catalogues, lifecycle
deferral, transaction mechanics, §D group-note mismatches) became blocking
errors only because they report zero findings on the live spec, and security
REQ headings accept em-dash, en-dash, or hyphen separators. Deprecated
`--parallel` and `--single-commit` flags are removed and `--no-ai`
documentation states the actual scope.

### D-206: Keep Nested Unknown Keys Reporting-Only (REQ-143; 2026-12-17)

Nested unknown configuration keys under static sections are reported as drift
with full dot paths and remain reporting-only by operator decision; the server
ignores and preserves them rather than rejecting the user layer, and never
rewrites the file. No `config_version` bump or future enforcement is scheduled.
The rejected alternative was rejecting the file at a future format version,
which would have left misspelled settings stuck in a layer that no longer
loads. The `config_key_unrecognized` notice keeps its shared `action_required`
severity and wording that says keys are retained and ignored without rejecting
the configuration. REQ-143, the §9.2 scenario, `docs/upgrade.md`, and the
changelog state reporting-only as settled, and the deferred nested-enforcement
item is removed from `ROADMAP.md`.

### D-207: Release Pipeline Reliability Guarantees (2026-12-20)

Release publication rests on seven invariants. One release base anchors every
change-set check: the highest numeric CalVer tag merged into HEAD and published
on origin, falling back to the highest local merged tag, `origin/main`, then
the root commit; REQ-body changes are detected by parsing REQ blocks so wrapped
bodies and case-only body edits count while narrative and header-only edits do
not. The version bump is deterministic inside the sync block with crash-safe
`version_bumping`/`version_bumped` journal flags; release identity is derived
once; and a staged commit whose version tag already exists on a participating
remote refuses before local HEAD advances. Publication is idempotent per
participating remote (`origin`, plus a configured mirror unless `--no-mirror`)
with `create`/`move`/`keep`/`refuse` tag decisions, per-remote stale refspec
plans, atomic pushes, post-push verification, and mirror-failure recovery.

Non-dry runs hold a kernel `flock` on `infobroker-pipeline.lock` in the git
common directory and refuse detached HEAD, a moved branch tip, or an
interleaved commit before staging, before commit, after commit, and before
tag/push. Changelog promotion is deterministic and range-gated, and the release
header requires one dated top heading with a non-empty title and no
`## Unreleased`. Promised completion tokens and deterministic scan summaries
fail closed, and README high-severity counts refuse the run. Recovery advice is
non-destructive, commit summaries derive only from passed steps, `--run-id` is
validated before any directory is created, dry runs verify the working tree is
unchanged, split-series reviews carry the shard cursor in the commit body, and
pre-flight divergence fetches origin before committing. D-085 (prep/release
split), D-092 (published tag immutability), and D-123/D-124 (increment record
and seal ordering) are preserved. The change landed as ten local commits with
no push.

### D-205: Document the Configuration Upgrade and Deprecation Window (REQ-054, REQ-105, REQ-143, REQ-144, REQ-148; 2026-12-17)

Operator guidance now lives in `docs/upgrade.md` and the README Operational
Visibility section: keep the user layer small, prefer `dispatch_append`,
review shadow/array notices after updates, use `config.schema.json`, preview
with `reload_config` `migrate` and `dry_run`, and clean backups manually.
Deprecation follows a three-release window (announce N, report through N+1,
remove at a `config_version` bump in N+2 or later) and default-changing
releases carry the REQ-cited CHANGELOG note template. The shipped
Configuration upgrade hardening roadmap item is removed; the deferred
nested-key enforcement item is retired by D-206 (reporting-only is settled).

### D-204: Keep Backups Manual and Report a Read-Only Inventory (REQ-148; 2026-12-17)

Configuration-layer backups are timestamped siblings of the resolved user
layer (`<user-layer>.bak-*`); knowledge-base migration and recovery backups use
the confirmed `vector-store.pre-format-*`, `pre-rollback-*`, `corrupt-*`, and
`json.migrated-*` prefixes. State health now reports count, total bytes,
location, oldest/newest mtime timestamps, and up to ten names per location by
scanning directories with `lstat` and skipping symlinks; missing or unreadable
directories yield zeros without failing a response. No backup is ever deleted,
read for contents, or pruned automatically; operators clean up manually with
the documented commands.

### D-203: Gate Shipped-Configuration Compatibility Against the Previous Release (REQ-147; 2026-12-17)

`check-config-compat` compares `config.json` with the latest `v*` tag (or
`--from <ref>`) recursively at leaf level. Removed leaves must be covered by a
registered `REMOVE_MIGRATIONS` entry or rename `from` that equals the leaf or is
a parent prefix; a `config_version` change requires both a change to
`src/config-migrations.ts` and at least one upgrade fixture change. Changed
scalar and array defaults are printed informationally. The gate is read-only
and offline, supports `--report` and `--help`, and is wired into the fast gate
suite with the AGENTS table regenerated from the manifest.

### D-202: Keep Stricter Safety Intent on Startup Fallback (REQ-113, REQ-145; 2026-12-17)

A broken user layer previously fell back to pure shipped defaults, silently
relaxing a stricter content-policy mode, lower threshold, blocklist, or
pattern categories. Recovery now builds a conservative safety layer from the
valid safety subset (strictest mode, lowest valid threshold, union of valid
blocklist and pattern arrays) and merges it over the shipped defaults when the
combined candidate validates; private-network fetching is never enabled by
fallback and malformed safety input is ignored. If the candidate fails
validation, recovery reverts to base-only defaults. State health reports the
preserved safety key names without raw values, and the user file is never
written. D-060's "shipped defaults" wording is amended accordingly.

### D-201: Resolve Relative Configuration Paths Against Their Owning File (REQ-144; 2026-12-17)

`INFOBROKER_CONFIG` and the user-layer path are absolutized once so a relative
environment value cannot depend on the process working directory. Each
configured path expands `~/` and resolves a relative value against the
directory of the file that sets it (the user layer for a user-supplied value,
the shipped config directory otherwise). Storage, keys, reports, and key-file
paths must stay outside both the install root and the repository root (found by
walking up to `.git`, falling back to the install root); a containment violation
throws through startup recovery, whose safe fallback is revalidated before use.
Validation is read-only and never creates directories: relative values, existing
group/world permission bits, and unwritable parents are reported as bounded
state-health notices, while consumers create sensitive directories with mode
0700 at first write. State health reports scrubbed resolved paths.

### D-200: Share One Static Schema Table for Drift Reporting and JSON Schema (REQ-143; 2026-12-17)

Nested unknown keys under static configuration sections are reported as drift
with full dot paths by walking the same static schema table that generates
`config.schema.json`; dynamic maps (provider slugs, dispatch task types,
`field_map`, authority weights/source types/domain overrides, pattern
categories, and freshness tiers) stay explicitly open. Deprecated and removed
paths are filtered out before nested detection so each reports once through its
own category. The generated schema describes the partial user-layer file with
closed static objects, omits required arrays, and documents cross-field rules
enforced at runtime; `check-config-schema` fails when the committed artifact
drifts from the tables. Nested unknown-key reporting is settled as
reporting-only by D-206: keys are reported without rejection or rewrite, and no
enforcement bump is scheduled.

### D-199: Report Effective Override Provenance with Redaction and Bounds (REQ-142a; 2026-12-17)

The effective merge now tracks the full dot path of every wholesale array
replacement and emits a bounded informational notice so a user-layer array
override cannot hide the fact that shipped updates will not apply. The
override report lists each user-layer leaf with its effective and shipped
values and whether it masks a changed default; credential-like path segments
are redacted, home and repository paths are scrubbed, and the list is capped at
50 with a truncated count. The full report is exposed only through
`inspect_providers` action `spec`; state health carries counts and at most 20
paths without values.

### D-198: Keep the Shipped-Default Baseline Outside the Repository as Hashes (REQ-142; 2026-12-17)

To tell a changed shipped default apart from a local override without storing
raw values, the server records per-leaf SHA-256 hashes of the shipped
`config.json` in `config-baselines.json` under the resolved state directory
(`INFOBROKER_STATE_DIR` override; platform defaults otherwise), keyed by the
resolved config path, capped at five entries, and written atomically at 0600.
Only a changed shipped config surfaces paths and masked status for the current
process; the current hashes are written after the in-memory report so the next
start is quiet, and a baseline read/write failure is stderr-only and never
fails a load. The state-health notice is informational and bounded, and drift
notices merge into one summary when five slots would otherwise drop it.

### D-197: Preview Configuration Updates and Validate Before One Write (REQ-146; 2026-12-17)

User-layer migrations and patches now share one planner that reads the fresh
layer, applies registered migrations before the patch, validates the merged
configuration, and runs provider-activation preflight before any write.
`reload_config` accepts `dry_run` to report the planned changes, per-path
before/after values, path, and validation status without writing, reloading, or
mutating provider state; a dry run with neither migration nor patch is rejected
first. An applied update takes one backup of the exact bytes read and writes
once; failure restores the previous bytes and activation sequence, covering
migration-only and combined updates as well as patches.

### D-196: Make Citation Fan-Out Concurrency Configurable (REQ-027a; 2026-12-17)

`get_citations` previously hard-coded seven in-flight academic providers.
`output.citation_fanout_concurrency` now defaults to 7, is validated as an
integer from 1 to 16, is patchable through the output allow-list, and is used
by `searchCitations` clamped to the chain length; absent in old user layers it
falls back to the shipped default. Provider/attempt ordering, DOI/title
deduplication, throttling, and cooldown skips remain deterministic.

### D-195: Yield During Knowledge-Base Search Scans (REQ-060a, REQ-108; 2026-12-17)

The extended benchmark harness sampled event-loop drift around cold search and
warm heavy queries on a fresh VACUUM INTO plaintext snapshot: cold search drift
was 1,541.7 ms and the warm heavy phase drift 13,370.2 ms (warm p95 478.1 ms),
both above the 250 ms trigger. `KbStore.searchChunksPage` now returns keyset
pages in global `(ingested_at, rowid)` order, honoring the candidate-id and
scope paths with an 8 MiB payload-byte budget so large chunks cannot break the
64 MiB heap ceiling; `kbSearchAsync` scans 256-row pages, yields with
`setImmediate` between pages, and shares the exact scoring collector with sync
`kbSearch` (same admission floor, freshness, prefilter candidates, and
BoundedRank tie ordering). Server call sites in search (KB-first and blend),
`manage_kb search`, and corroboration KB recall await the async path; sync
`kbSearch` stays available for compatibility and benchmarks. Measured raw
report is retained in the local increment record as `event-loop-before.json`.

### D-194: Adopt the Benchmarked 16 MiB SQLite Cache Default (REQ-060a, REQ-108; D-177 follow-up, 2026-12-17)

Re-ran the benchmark harness on fresh VACUUM INTO plaintext snapshots of the
live 64,035-chunk store (first 8 fixture queries, 10 iterations, 3 runs per
mode). Baseline median warm mean p50 was 161.657 ms with median peak RSS
448,552,960 bytes. `cache_size=-16384` (16 MiB) measured 152.791 ms (-5.48%,
meeting the >=5% threshold) with median peak RSS 457,519,104 bytes (+8.96 MB,
inside the +16 MiB allowance), so `openWritable` now applies `PRAGMA
cache_size = -16384` before any injected benchmark override. `cache_size=-32768`
measured 152.849 ms (-5.45%) with +28.95 MB RSS, above the allowance, and was
not adopted. Raw runs are retained in the local increment record under
`cache-bench/`.

### D-193: Overlap and Bound Fetch Date Detection (REQ-021c; 2026-12-17)

`fetch_page` used to wait for the renderer fetch and only then run date
detection, and date detection read the metadata page under the 20 MB provider
cap after a serial HEAD wait. `fetchFollowRedirects` now accepts an optional
byte cap, `detectPageDate` runs the HEAD request and the redirect-following
metadata GET concurrently under the shared 5-second signal while reading at
most 200,000 metadata bytes, and prefers header evidence over document
metadata. The ordinary renderer fetch starts date detection concurrently and
cancels it through an abort controller on fetch failure, error-page content, or
content-policy refusal; crawl and extract local extraction keep their no-extra
request path.

### D-192: Keep the Lexical Prefilter Warm Across Maintenance Removals (REQ-108, REQ-060a; 2026-12-17)

Maintenance expiry cleanup used to invalidate and rebuild the whole prefilter
even for a tiny removal. It now clears the filter only when the store becomes
empty; otherwise the live filter stays assigned (stale removed ids are sound
false positives), and the debounced background compaction runs only when the
removed count reaches `max(64, floor(prefilter.size * 0.2))`. The background
rebuild swaps in the replacement without nulling the live filter and resets
`prefilterAddedSinceBuild`, preserving exact search result parity before and
after compaction.

### D-191: Latch Prefilter Overflow Until Capacity Is Relieved (REQ-108, REQ-060a; 2026-12-17)

Once the bounded lexical prefilter exceeds its 131,072-entry/32 MiB cap it
disables itself to fall back to the exact full scan, but every later write or
maintenance cleanup could reschedule a full warm-up that would overflow and
disable again. A `prefilterOverflowed` latch now records a disabled live filter
or warm-up build, prevents `updatePrefilterForChunks` and
`ensurePrefilterWarmupScheduled` from scheduling rebuilds while set, and is
cleared on `initKb`, full delete/clear, and maintenance after removals so one
retry can rebuild a now-smaller store (re-latching if it is still over cap).

### D-190: Soften Parse Benching and Classify Client Failures (REQ-038, REQ-038a; 2026-12-17)

Parse failures no longer bench a provider for six hours on the first failure:
the shipped policy benches parse after two consecutive failures for 15 minutes
(`parse_after_failures: 2`, `parse_bench_ms: 900000`), with the new threshold
optional in user circuit blocks and defaulting when absent. Error
classification now maps 403 to the rate-limit/WAF ladder and 401 to the auth
ladder, keeps 408/network/no-status failures on timeout and 5xx on server, and
adds a non-benching `client` class for other numeric 4xx responses (such as a
target page's 404); invalid-input and parse-classified errors keep their
existing classification. All four provider-using tools (search, citations,
corroboration, fetch) pass `useDefaultPolicy: true` so a config without an
`output.circuit` block still follows the shared default policy.

### D-189: Expose the Timeout-Retry Opt-In in Configuration (REQ-032; 2026-12-17)

`retryWithBackoff` already accepted `retry_on_timeout`, but the shipped config
never exposed it, so callers that passed a `ProviderConfig` could not opt into
retrying a timed-out attempt. `ProviderConfig` and `defaults` now carry an
optional boolean `retry_on_timeout`, validated as a boolean, copied from
`defaults` only when a provider omits it, patchable on
`providers.<slug>.retry_on_timeout`, and shipped as `false` so the default
behavior still advances a timeout to hedge/fallback. Existing user layers
without the key load unchanged and receive the shipped default.

### D-188: One Pre-Format Restore Backup and a Disk-Space Preflight (REQ-085; 2026-12-17)

A v1-to-v2 migration took a pre-format backup and then let `startup` take a
second `pre-rollback` copy for the derived source-index rebuild, doubling the
space cost on large stores. The post-migration startup now receives the
already-taken-backup flag so it skips the redundant copy; genuine v2
source-index rebuilds keep their pre-rollback backup and legacy metadata repair
keeps its corrupt-metadata backup. Before a format-migration backup, startup
requires `storeSize + max(64 MiB, floor(storeSize * 0.5))` free bytes through an
injectable probe (default `statfsSync` available bytes); insufficient space
aborts with `KbBackupError(pre_schema)` naming required/free bytes and
remediation without modifying the store. Rehearsal on fresh VACUUM INTO
snapshots of the prior 64,035-chunk store passed plaintext (first open 21.3 s,
one 0600 backup, probe ok, restore 64,035 chunks) and encrypted (29.5 s, sealed
backup open under the key, restore 64,035 chunks, peak temp disk ~1.46 GB).

### D-187: Flush the Migrated Format Marker for Downgrade Refusal (REQ-085; 2026-12-17)

A v1-to-v2 migration committed `PRAGMA user_version = 2` inside the SQLite
transaction while WAL mode was active, so the raw main-file header could still
read marker 0 until a later checkpoint; an older build's header-only probe
could then misread the store as v1 instead of refusing it untouched. The
migration now runs a bounded `PRAGMA wal_checkpoint(TRUNCATE)` with short
retries after the commit and appends an event if another connection keeps the
checkpoint busy. The existing close/startup flush remains the fallback, and the
frozen format marker stays v2.

### D-186: Measure-Led Search CPU Follow-Up (REQ-103, REQ-108; 2026-12-17)

The post-C3–C5 benchmark (D-177) put the deployed-store copy at 1,586 ms cold
search, 167 ms warm mean p50, and keyword share 0.1022 (below the 0.15 rewrite
threshold). The safe per-query win is adopted: `sqliteSearch` computes the query
vector norm once and scores candidates with `cosineSimilarityWithNorm` (same
cosine values, one fewer norm pass per candidate). Stored-vector normalization
was rejected because it would require rewriting vectors for no query-time gain
beyond the norm pass; a worker/chunked cold scan was deferred because the
64k-chunk cold case (1.59 s) is a startup-only one-shot path and the C3 sparse
payload already cut the scan; deep/research KB-cache reuse was rejected because
REQ-028 deep reading expects live page reads. Revisit triggers: a cold scan
blocking the event loop beyond 250 ms after a warm prefilter, or a query mix
where keywordEvidence again exceeds 15% of search time.

### D-185: Search Tail Overlaps and the Batch Rate-Limit Floor (REQ-020f, REQ-076a, REQ-030; 2026-12-17)

Academic search now starts `snowballFromSeed()` concurrently with the provider
fanout instead of awaiting it after the fanout settles. Blend searches start KB
recall on the next event-loop turn and await it at merge/failure time, so KB
scoring overlaps external provider dispatch while default KB-first searches
remain sequential per REQ-076. Multi-query batches still share one dispatch
chain per provider; per-provider throttling remains the intentional floor, and
provider-hopping across a batch is left as a future decision rather than
silently changing serving providers.

### D-184: URL Ingest Fetches Once and Receipts Memoize Source Reads (REQ-060b, REQ-110; 2026-12-17)

`manage_kb` URL ingest now calls an internal fetch-for-ingest seam that reuses
the normal renderer chain and date handling while suppressing `autoIndex`, so
the fetched content is written once by explicit ingest instead of also queuing
a duplicate auto-index job. Report receipt creation and verification now
memoize `cachedDocument` per URL within the operation, so duplicate URLs across
claims and the report-level Source Register are read and hashed from one
document load.

### D-183: Provider-Only Reloads Do Not Reopen the KB (REQ-040; 2026-12-17)

`reload_config` and SIGHUP now compare the effective resolved `kb` configuration
before and after reload with a stable structural serializer and call
`flushKbWrites()`/`initKb()` only when it changed. Provider-only patches avoid
closing the store, rerunning maintenance, and restarting prefilter warm-up;
KB changes still reinitialize exactly as before.

### D-182: Verify-Claims Batch Claims Overlap Under One Budget (REQ-026g; 2026-12-17)

`verify_claims` batch mode now runs each provider wave across all pending
claims concurrently, with every attempt still reserving its shared
`max_http_calls` slot synchronously before dispatch. Attempts are recorded and
reconciled in caller claim order after the wave settles, preserving finding and
attempt metadata determinism; a claim whose confidence bar is met stops taking
part in later waves. The D-122 preservation wave and synchronous ledger write
remain unchanged.

### D-181: Keep the Lexical Prefilter Warm Across Writes (REQ-108, REQ-060a; 2026-12-17)

Normal KB writes now add new chunk signatures to the live lexical prefilter
immediately (stale removed ids remain harmless false positives; the candidate
filter is a sound superset). A debounced background rebuild compacts stale
slots when additions reach max(64, 20% of the current size) or the filter hits
its capacity cap; the old filter stays usable while the replacement builds and
is swapped only when the build completes without a generation change. Hard
resets remain for model changes, delete-all, encryption transitions, and
maintenance removals; the filter is never persisted (D-068).

### D-180: Auto-Index No-Ops, Coalescing, and WAL Auto-Checkpoint (REQ-064, REQ-108; 2026-12-17)

A repeated auto-index result for the same source and scope is now compared
against the stored chunks before embedding or writing: chunk text, chunk
index, title, provider, collection, source type, freshness tier, and source
date must all match for the write to be skipped. Identical-scope pending jobs
with non-empty results coalesce in the queue (same URL replaced in place, new
URLs appended), while empty-result jobs keep their backlog accounting.

The per-job `flushKbWrites()` call was removed from the auto-index drain; it
issued synchronous `PRAGMA wal_checkpoint(TRUNCATE)` after every job. SQLite
auto-checkpointing (default 1000-page WAL) handles the write path, C4's IDF
delta compacts inside the merge transaction at its threshold, and explicit
flushes remain on reload/shutdown/maintenance. `secure_delete=OFF` remains
unadopted pending a benchmark + security disposition.

### D-179: Date Detection Shares One Abortable Budget (REQ-021c, REQ-038; 2026-12-17)

D-121 kept the plain-fetch date-evidence path as a HEAD followed by a
redirect-walk metadata GET, but the walk used raw `fetch` with no timeout: a
slow target could stall a completed page fetch for minutes (observed 237.7 s
against renderer work of <=5.75 s). `fetchFollowRedirects()` now accepts an
optional AbortSignal, and `detectPageDate()` creates one
`AbortSignal.timeout(DATE_DETECTION_TIMEOUT_MS = 5000)` shared by the HEAD and
the metadata GET, checking abort between steps while preserving per-hop SSRF
resolution. The date fields and confidence/evidence rules are unchanged. Fetch
target 4xx responses (404/403/401) do not contribute to the renderer circuit
streak; rate-limit, anti-bot, network, and 5xx failures still use the shared
policy.

### D-178: One Provider Resilience Policy and No Full-Budget Timeout Retries (REQ-032, REQ-035, REQ-038, REQ-038a; 2026-12-17)

Search, citations, corroboration, and fetch now share one failure classifier
and circuit/cooldown policy. `recordProviderFailure()` maps an error to the
`CircuitErrorClass`, bumps the provider failure streak, consults the configured
escalating bench ladder, honors key rotation for auth failures, and marks the
provider cooling down; `markCircuitSuccess()` clears the state on a successful
attempt. `corroborate` now skips cooling providers and records failures instead
of re-hammering them across claims, and `cite` uses the circuit ladder rather
than a fixed cooldown.

Separately, `retryWithBackoff()` no longer retries a `TimeoutError` with a
fresh full attempt budget by default. A timeout is a transient failure that
advances the request to hedge or fallback, so one dead 15–20 s provider cannot
multiply into a 45–60 s wait; callers with a measured remaining budget may opt
in with `retry_on_timeout: true`. REQ-032 now states the timeout-advance rule
and keeps the configurable retry count/backoff for rate-limit and server
errors.

### D-177: Measurement-Led Keyword and Pragma Tuning (REQ-060a, REQ-108; 2026-12-16)

Keyword profiling is exposed as an internal benchmark seam only:
`kbSearchProfile()` returns the normal results plus accumulated time around
`keywordEvidence()` calls, and `scripts/benchmark-kb-store.ts
--profile-keyword` measures the heavy set (the explicit query `SEC 10-K risk
factors disclosure` plus the three fixture queries with the highest baseline
per-query p50: the same SEC query, `半導体 供給不足`, and the RAG evaluation
query). On the migrated plaintext copy with 10 iterations per query the
per-query p50s were 567.2 / 565.1 / 191.6 / 185.2 ms with keyword shares
0.1069 / 0.1073 / 0.0708 / 0.1237 and `mean_share = 0.1022`. Because this is
below the 0.15 threshold, the regex-to-`indexOf` rewrite was deferred rather
than landed; keyword scoring remains unchanged.

The benchmark `--pragma <name>=<value>` flag feeds internal
`initKb(config, { storePragmas })` / `SqliteStoreOptions.pragmas` overrides
(cache_size, mmap_size; `synchronous=NORMAL` is rejected with exit 2 because
adopting a less durable sync mode requires separate authorization). On the
plaintext benchmark copy on a real filesystem (10 iterations, first 8 fixture
queries) the metric `phases.warm.mean_p50_ms` and peak RSS were:

- baseline: 166.716 ms warm, 499,220,480 B peak RSS;
- `cache_size=-16384`: 156.097 ms (6.4% faster), RSS 457,048,064 B;
- `cache_size=-32768`: 155.140 ms (6.9% faster), RSS 473,731,072 B;
- `mmap_size=268435456`: 160.645 ms (3.6% faster), RSS 656,502,784 B (+150 MiB, over budget);
- `cache_size=-16384 + mmap_size=268435456`: 148.716 ms (10.8% faster), RSS 675,356,672 B (+168 MiB, over the 64 MiB budget).

No combination met both the >10% warm improvement and ≤64 MiB peak-RSS
increase criteria (the only >10% candidate exceeded the RSS bound), so no
pragma is adopted and the shipped `openWritable` defaults stay UNCHANGED
(`journal_mode=WAL`, `busy_timeout=5000`, `secure_delete=ON`); the matrix
overrides remain benchmark/internal only with no config or REQ surface.
Full-sync commits stay the default per the decision brief's durability
ruling; a future durability tradeoff needs separate user authorization.

Approximate nearest-neighbor indexes and vector quantization remain rejected
for the local exact-search KB (exact sparse vectors are compact enough and
the deferred report keeps exact rankings); revisit only if the store reaches
hundreds of thousands of dense vectors or the warm latency target is unmet
after maintaining the exact path. The stored-word-lookup-list and plain-text
FTS rejections (D-068) also stand. Verification: final benchmark summary in
the local increment record (`final-benchmark.json`), `src/kb.test.ts`
(`kbSearchProfile` parity), and `src/kb-capacity-heap.test.ts` at 64 MB.
Rollback is `git revert` of the increment's commit; no stored or default
behavior depends on it.

### D-176: Incremental IDF Delta, Indexed Expiry, and Scoped Global Ordering (REQ-060a, REQ-066, REQ-072, REQ-085, REQ-108; 2026-12-16)

Full-IDF writes rewrote the 2.57 MB term map on every save. Saves, replaces,
and deletes now persist `meta(key='idf_delta')` (sealed with the existing meta
sealer when encryption is on) as a JSON object whose keys are changed terms:
numeric values are absolute new document-frequency counts and `null` is a
tombstone meaning the term is absent. Reads merge the base `idf` object with
the delta (delete tombstones, apply numeric overrides). New delta values
override existing delta keys; tombstones remain persisted until overridden or
compacted. Inside the merge transaction, when the merged persisted delta
reaches `IDF_DELTA_COMPACT_TERMS = 4096`, the server computes the merged full
map, writes it to `idf`, deletes `idf_delta`, and commits atomically; the same
compaction runs from `flushKbWrites` if a threshold-sized delta exists.
`meta()` validates both the base and delta objects (finite numbers or null for
delta) and flags corrupt values with the existing backup/rebuild path. Full
writers (`setMeta`, `replaceAllChunks`, `resealAll`, `rebuildIdf`, encryption
transitions) route through `writeFullIdf`, which clears the delta. `meta` and
`metaDelta` are mutually exclusive and throw when both are supplied; nested
writes apply the delta to `metaCache` only after commit and outer rollback
restores the prior cache.

Expiry maintenance queries chunks by keyed freshness tier and `ingested_at`
through `iterateExpiredIds`, excludes the report source-type key (REQ-083
indefinite retention), consumes ids in 400-row batches through
`deleteChunksByIds` with a delta builder, decodes only matched rows, and
performs no chunk decode or write transaction when nothing is expired.
Collection/source-type-scoped search now issues scoped SQL and reads
candidate or full-scan rows under one `WHERE id IN (SELECT value FROM
json_each(?)) [AND scope] ORDER BY ingested_at, rowid` query so more than 400
ids retain the full scan's global tie order; a temp-table fallback provides
the same query and order if JSON1 is unavailable.

The deployed v1 IDE map carried a legacy prototype-pollution artifact: a
`constructor` term with a string value produced by inherited `Object`
properties and `NaN` JSON serialization. The new strict validation flags that
base map once, `rebuildIdf()` repairs it with own-property counting, and later
opens use the repaired finite count without re-repairing.

Verification: `src/kb-sqlite.test.ts` (cumulative delta/tombstone/compaction,
corruption, cache rollback, manual save delta, scoped ordering over 450 ids
with both JSON1 and fallback paths, zero-decode maintenance and scoped decode
counts); `src/kb-auto-index.test.ts`; `src/kb-prefilter-warmup.test.ts`;
benchmark harness on the migrated plaintext copy. Rollback is `git revert` of
the increment's commit; C3's reader already merges `idf_delta`, and a full
write clears it. No external or approximate index is introduced.

### D-175: Compact Binary Embeddings and Format v2 Migration (REQ-060a, REQ-084, REQ-085, REQ-086, REQ-108; 2026-12-16)

Stored search vectors were 92.5% of the knowledge-base file as decimal JSON.
Format v2 moves them to `src/embedding-codec.ts`: a 6-byte header
(version=1, flags=0, dims uint16LE, count uint16LE) followed by count 10-byte
entries (index uint16LE, value float64LE) in strictly ascending index order.
Exact float64 values keep cosine scores and rankings bit-identical; decoding
parity on the deployed-store corpus measured a maximum score difference of 0
over the first eight fixture queries. Vectors are never stored as readable
text at rest: plaintext stores keep the compact codec buffer and encrypted
stores seal the same buffer with the row key, alongside the payload's
`encrypted` flag. Metadata-only reads never select or decrypt the embedding
column.

Format v2 also adds keyed collection, source-type, and freshness-tier columns
and their indexes to chunks. A v1→v2 upgrade acquires one rebuild lock, creates
a verified `vector-store.pre-format-<ms>.sqlite` backup (sealed `.sqlite.enc`
when encryption applies; plaintext stores enabling encryption transition the
intact v1 rows first and then seal the v1 backup), and streams 200-row
in-place updates inside one transaction that preserves rowids, backfills the
keyed columns, bumps `user_version=2`, and appends an event naming the backup.
VACUUM runs only when the freelist exceeds 1024 pages, followed by a source
index rebuild so chunk order matches post-VACUUM rowids; a crash between the
two resumes through the existing rebuild state. If encryption is enabled later
on a v2 plaintext store, plaintext pre-format backups are converted to sealed
`vector-store.pre-format-<ms>.sqlite.enc` copies before the archive sweep so
restore still works without leaving plaintext content behind. Legacy v1
JSON payloads in the deployed store contained 59 rows with `null` for NaN
vector entries; JSON parsing and arithmetic treated those as zero, so
migration sanitizes non-finite entries to zero and preserves every search
score.

Verification: `src/embedding-codec.test.ts`; `src/kb-sqlite.test.ts`;
`src/kb-encryption-sqlite.test.ts`; `src/kb-prefilter.test.ts`;
deployed-snapshot parity (`parity-v1.json`/`parity-v2.json`) and migration /
restore rehearsal on plaintext (12.1 s) and encrypted (18.9 s) snapshots in
the local increment record. Rollback restores a pre-format backup; an older
build refuses the v2 marker untouched (REQ-085). Rollback is `git revert` of
the increment's commit; the backup remains recoverable.

### D-174: Prefilter Headroom, Flat Signature Store, and 32-Row Warm-up Slices (REQ-108, REQ-060a; 2026-12-16)

The deployed store reached 63,767 chunks, within about 1.8k chunks of the old
16 MiB prefilter cap (65,536 × 256-byte signatures), so the next ingest would
have silently disabled candidate filtering and reverted lexical search to a
full scan. The prefilter now keeps a flat fixed-slot `Uint8Array` signature
buffer with parallel `ids` array and `indexById` map, capped at both 32 MiB of
signature bytes and 131,072 entries (the byte cap is exactly 131,072 × 256
bytes). Exceeding either cap disables the filter and clears its state so the
caller performs an exact full scan; overwrites replace a slot in place and
`clear()` resets entries while retaining allocated capacity. This supersedes
the 16 MiB cap in D-068; the rejection of persisted indexes, plaintext FTS,
and approximate lookups is unchanged.

Measured standalone worst case at the cap (`--expose-gc`, 131,072 unique
`chunk-000000`-style ids, 4,096-dim sparse embedding): 833 ms to build, a
33,554,432-byte signature buffer, ~9.3 MB heap for the ids array, strings, and
map, and ~72.2 MB RSS delta including allocator overhead. Background warm-up
now reads 32-row pages (up from 8) to cut page overhead while preserving the
setImmediate yield between pages, stale-generation discard, unref'd debounce
timer, and full-scan fallback until ready. Verification:
`src/kb-prefilter.test.ts`; `src/kb-prefilter-warmup.test.ts`;
`src/kb-capacity-heap.test.ts`; `scripts/benchmark-kb-store.ts`. Rollback is
`git revert` of the increment's commit; the on-disk store layout is unchanged.

### D-173: Two Accepted Limits of the Post-Split Drift Repair (2026-12-09)

The drift repair that followed the composition-root split closes most of its
review findings in text; two are recorded rather than changed, because each
fix would cost more than the exposure it removes.

- **Coverage re-runs the suite.** `npm run check` runs `test` and then
  `coverage`, so the vitest suite executes twice. The duplication is
  deliberate: a coverage ratchet that skipped its own tests would report a
  number for a suite that never ran, and merging the two would change the gate
  contract recorded in D-171. The measured cost is about thirty seconds per
  full check.
- **Edition detection is syntactic.** `apiOrigin` in the Wikipedia renderer
  treats any two-letter-or-longer host label before `.wikipedia.org` as a
  language edition, excluding only `www`. A non-edition subdomain of that shape
  is therefore tried as an edition and fails through the renderer chain instead
  of falling back to English. A language-code allowlist would close the gap but
  adds a maintained list for a case that only arises when a caller supplies a
  non-edition Wikipedia subdomain by hand.

Rollback is deleting this entry with the change; no runtime behavior depends on
it.

### D-172: The Entry Point Is a Composition Root (2026-12-08)

`src/index.ts` is a thin composition root: it reads the build version through
`bootstrap()`, assembles startup notices into the `McpServer` instructions,
calls `registerAllTools`, installs the SIGHUP handler, and starts the stdio
transport. Tool registration lives under `src/tools/` (one module per tool,
plus a `registerAllTools` barrel) and startup wiring lives in
`src/startup.ts`. The spec, README, and tool-defaults gates read the
concatenated source from `scripts/lib/tool-source.ts` (the entry point plus
every non-test module under `src/tools/`), so a new tool module is picked up
without another gate edit. This supersedes the "derived from `src/index.ts`"
source-location wording of D-017, D-020, D-027, and D-042; those historical
entries are not rewritten. Rollback is `git revert` of the split commits.

### D-171: Lint and Coverage Are Fast Ratchet Gates (2026-12-08)

Increment 7 of the old-layer remediation adds two gates. `npm run lint:ts` runs
Biome 2.6.10 with `preset: recommended` restricted to the `correctness` and
`suspicious` groups over `src/**/*.ts` and `scripts/**/*.ts`, with the
formatter disabled; the other rule groups are opinionated style and are left
out. The 42 errors the baseline surfaced were repaired in code rather than
suppressed, and the 30 warnings stay non-fatal because Biome exits non-zero on
errors only. A repo-wide reformat is out of scope and needs its own decision.

`npm run coverage` ratchets v8 coverage over `src/**/*.ts` (excluding tests) at
statements 79%, branches 71%, functions 85%, and lines 81%. The measured
baseline was 79.65/71.64/86.03/81.64 (percent); the floors are the integer
baseline, with the function floor one point lower to absorb the measured
86.03–86.08% run-to-run variance. A legitimate coverage drop is repaired with
tests, never by lowering a floor. Both gates need no network and no build
artifact, so they are `fast` and run in `check` and `check:fast`. Rollback is
`git revert` of the increment's commits.

### D-170: Entity Extraction Keeps a Bounded Capitalized-Run Heuristic (2026-12-08)

`search_web` entity extraction still derives proper-noun mentions from a
bounded capitalized-run regex rather than a named-entity model. The increment
that stopped a run crossing a sentence terminator or a line break (REQ-127)
leaves three known limits in place, because the filters that would remove them
also dropped real names in review:

- an ordinary capitalized run still groups (`Company Grew However Many`);
- a sentence-initial capitalized word before a name is included (`Then Doe`);
- an abbreviation before a new sentence splits (`U.S. Army`).

REQ-127 permits a bounded in-process heuristic and requires no additional
outbound request, so the limits are recorded rather than repaired. A future
change that adds a filter must keep the retention cases (`AT&T`,
`Hewlett-Packard`, `The New York Times`, `Will Smith`) green in
`src/analysis.test.ts`. Rollback is deleting this entry with the increment; no
runtime behavior depends on it.

### D-169: The Shipped Fallback Depth Reaches the Full Academic Chain (2026-12-04)

`output.fallback_depth` shipped as 5 while `dispatch.academic` lists seven
providers, so `selectChain` sliced OpenAIRE and DOAJ out of every `search_web`
academic search; only `get_citations` reached them. Live probes showed both
answer (OpenAIRE returned 3 results in 1.8 s, DOAJ returned 3 in 0.3 s), so the
default was hiding working sources rather than protecting spend.

The depth is raised to 7 — the longest configured chain. Every other shipped
chain is one to three entries, and a search stops at the first provider, so the
first-pass reachability change is academic only. The knob also bounds the
preferred-provider re-insert, the reserve append, the cross-task re-entry, and
the rescue chain; the reserve is the single disabled `searxng` and the rescue
path runs only after a failure, so a failed search may gain up to two rescue
attempts. REQ-031 leaves the default to configuration, so no requirement body
changes. Documenting the cap instead of raising it was rejected: the two tail
sources ship enabled, and a default that silently narrows the documented chain
is the defect. A shipped-config test holds the invariant (the depth is at
least every dispatch chain, and the academic chain is the longest at 7) and an
Arena case holds the observable `providers_considered` slice. Rollback is
`git revert` of the single commit, or `output.fallback_depth: 5` in
`config.local.json`.

### D-168: The Effort Tier Carries Four Budgets, Not Five (2026-12-04)

The effort tier shipped a `passes` value that no code path consumed: it was
stored, validated, echoed in `meta.effort`, and documented, but nothing read
it. The field was unreleased at decision time (no merge base reached
`origin/main` or the `v2026.12.2` tag), so it is removed rather than migrated:
the type, the shipped matrix, the config validation list, the three
`config.json` tiers, the metadata echo, the tests, and every documentation
claim change in one commit.

Wiring it into verification was rejected. The verification requirement
(REQ-026) is already 762 of its 800 allowed characters, so a new verification
option would need its own requirement, and no consumer had asked for a fifth
budget. The dial now advertises the four budgets it applies — provider
fan-out, research variant count, deep-read page count, and read concurrency —
and REQ-020l names only those. A user layer that still sets `passes` is inert:
the validator ignores the extra nested key, the resolver never reads it, and
no stored state depends on it. Rollback is `git revert` of the single commit.

### D-167: Wikiquote and Wikisource Are Adopted as Search-Only Reference Providers (2026-12-03)

Wikiquote and Wikisource join as keyless `free_http` providers whose only
capability is `quotations` and `primary_text` respectively. Each reads only the
MediaWiki search endpoint and returns the page title, a short search snippet,
the page URL, and the attribution and licence pointer; neither fetches or
redistributes page text. Two new task types route `quotations` to `wikiquote`
then `duckduckgo` and `primary_text` to `wikisource` then `duckduckgo`.
Wikisource is free content by policy: all hosted works are public domain or
free-licensed, fair use is prohibited, and each page states its own licence, so
commercial use is permitted subject to the per-work licence and attribution.
Wikiquote's selection and arrangement is CC BY-SA 4.0 / GFDL, but many
individual quotations are copyrighted and used under fair use, so its register
row is conditional for commercial reuse and the snippet-only read with the
attribution pointer is the licence-safe surface. `quotation` is weighted 0.9
(a curated selection, not primary evidence) and `primary_text` 1.0 (a primary
source). Both adapters send a compliant User-Agent and throttle to 1
request/second against Wikimedia's 200 req/min compliant-User-Agent limit. The
page URLs are path-unique `/wiki/<title>` forms: version and subpage titles
stay distinct ("Gettysburg Address (Bliss copy)", and Wikisource subpages keep
the literal slash), so the URL-identity rule fixed in D-160 and applied in
D-165 holds. The accepted `full text` → `primary_text` misroute for an academic
"full text PDF" query is recorded; a caller can override with `task_type:
academic` or `task_type: code`. Rollback is `git revert` of the single commit,
which removes both adapters, config entries, task types, fixtures, register
rows, generated references, and documentation together, or
`providers.wikiquote.enabled` / `providers.wikisource.enabled: false` in
`config.local.json`; no schema, stored KB, credential, or release surface
changes.

### D-166: ClinicalTrials.gov Is Adopted as a Summary-Only Trial Registry (2026-12-03)

The ClinicalTrials.gov medical pilot is adopted with conditions. The registry
joins as a keyless `free_http` provider whose only capability is
`clinical_trials` and whose only read is the v2 `/studies` summary endpoint. A
new `clinical_trials` task type routes to `clinical_trials` then `duckduckgo`;
literal trial signals and an `NCT########` accession select it, while the
polysemous "court trial" stays on general web. The NLM terms are conditions,
not a public-domain dedication: the user must attribute ClinicalTrials.gov,
keep the data current, clearly display the date the data were processed, and
state any modifications; must not assert proprietary rights in the database or
use extracted email addresses for marketing; and is warned that the data carry
an international copyright outside the United States and that some records may
be subject to third-party copyright. The adapter satisfies the terms with
summary metadata only, a live link to each `/study/NCT...` page, the record's
last-update date as the processing date, the attribution and terms pointer on
every result, and no bulk download. The study URL is fixed to
`clinicaltrials.gov/study/<NCT id>` even when the API base is overridden, so an
API mirror cannot change the canonical citation; the identifier is in the path,
so the URL-identity rule fixed in D-160 and applied in D-165 holds. Results
carry `source_type: "clinical_trial"`, weighted 1.0 with academic and
encyclopedia metadata. The API publishes no numeric rate limit, so the adapter
keeps a conservative one request per second and a 15-second timeout rather than
inventing a ceiling. Rollback: `git revert` the single commit removes the
adapter, config entry, task type, retrieval and KB-sufficiency cases, register
row, generated references, and documentation together; no schema, stored KB,
credential, or release surface changes, and
`providers.clinical_trials.enabled: false` in `config.local.json` disables it
without a revert.

### D-165: The OpenFDA Pilot Is Rejected on URL Identity (2026.12.03)

The OpenFDA health pilot was evaluated and rejected. Its canonical result URLs
are DailyMed label pages of the form
`dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=<id>`: every label shares a
host and path, and the identifier lives only in the query string. The
project's URL identity rule deliberately drops query strings as tracking or
navigation, so eight distinct labels collapse to one identity and the KB
sufficiency guard sees fewer stored chunks than documents. Adopting the pilot
would require a special-case identity rule or a query-aware exception that
weakens the rule fixed in R8; the health vertical does not justify that. The
pilot is recorded as rejected in the third-party register; revisit only if a
path-unique OpenFDA endpoint is adopted.

### D-164: Open Library Joins as a Metadata-Only Book Source (2026-12-03)

Open Library joins as a keyless `free_http` provider whose only capability is
`books` and whose only read is the Search API. A new `books` task type routes
to `open_library` then `duckduckgo`; literal book signals (author lists, ISBN,
first-edition phrasing, novel/fiction) select it, while the polysemous "book a
flight" stays on general web. The adapter returns catalogue metadata — work
URL, title, authors, first publish year, publisher, edition count, ISBN — on
`source_type: "book"` weighted at 1.0, and never reads work text, covers, or
full text. The licence position is conditional: the Internet Archive asserts
no new rights over the database but warns that existing rights may apply to
some contributions, so the register row marks commercial use conditional and
excludes bulk use. The adapter is throttled to one request per second (the
unidentified limit) with a 15-second timeout and an identifying shared
User-Agent. Rollback: `git revert` the single commit removes the adapter,
config entry, task type, retrieval and KB-sufficiency cases, register row,
generated references, and documentation together; no schema, stored KB,
credential, or release surface changes, and `providers.open_library.enabled:
false` in `config.local.json` disables it without a revert.

### D-163: OpenCitations Joins as a CC0 Citation Source (2026-12-03)

OpenCitations Index REST API v2 data is dedicated to the public domain (CC0
1.0) and may be reused for any purpose, including commercial use; the access
token is encouraged but optional, and the documented limit is 180
requests/minute per IP. OpenCitations joins as a `free_http` provider with a
`citation` capability outside every dispatch chain: a text query never selects
a citation-index endpoint, while a DOI seed's snowball expansion merges its
citations and references with Semantic Scholar, deduplicated by URL so the
richer record wins and each relation capped at five. The provider is throttled
at two requests/second (120/minute) and its startup health probe is covered by
the Arena fixture. Rollback: `git revert` the single commit removes the
adapter, config entry, register row, generated references, and documentation
together; no schema, stored KB, credential, or release surface changes.

### D-162: A True or Mostly True Claim Must Carry a Support Span (2026-12-03)

Card 69 flipped the report-manifest support-span check from advisory to an
error. `validateManifest` previously emitted `claim-support-span-missing` at
warning level for a True or Mostly True claim with no `support_span`, so a
report could ship an uncited verdict; the roadmap item "Failing support-span
gate" held the flip until every authoring surface emitted the field and the
committed fixtures were clean. The report template and the three pipeline
descriptions now name `support_span`, every committed fixture carries a span
where its verdict requires one, and the new `bad-missing-support-span.md`
fixture proves the rejection. REQ-114 names the span as the per-claim field a
verdict requires and REQ-116 records the failure. Rollback: `git revert` the
single commit; the warning branch, the old test, and the un-backfilled fixtures
return together, with no schema migration, stored KB content, credential, or
release surface touched.

### D-161: Report and Status Contracts — State Reason, Cooling Status, Report Policy, Appendix Rule, Misroute Fixtures (2026-12-03)

Card 63 audited the remaining report and status defects against base `bfaf086`
(R7 shipped in `cc687cf` and is not reopened). R9: `verify_report` collapsed a
digest mismatch, report drift, source drift, and unverifiability into `state`,
and no `state_reason` existed. The action now reports an additive `state_reason`
beside the unchanged four states, derived in the same precedence —
`digest_mismatch`, `report_drift`, `source_drift`, `report_unverifiable`,
`sources_unverifiable`, `none`. R10: a provider in a rate-limit cooldown was
listed `active` because the shared assessment never saw the cooldown;
`ProviderStatusInput.cooldownMs` now degrades an operational, unprobed provider
to `degraded` with `inactive_reason: "cooling_down"`, while a successful probe
still reports `active` and quota exhaustion still outranks it. Both type
declarations and REQ-013's degraded cause list name the cause; it is a
provider-level reason, so D-102's rejection of a credential-specific
`credentials_cooling_down` reason stands. R12: report drafts had no repository
policy; the repo-root `reports/` directory is ignored with an anchored
`/reports/` rule, the tracked `test-fixtures/reports/` corpus stays visible, and
`CONTRIBUTING.md` states the rule. R13: the report template now states the
observation-appendix selection rule, and `validateReport` emits an advisory
`appendix-selection` warning for an observation appendix with fewer than two
table rows and no `Selection:` line; measured over the 25 top-level committed
fixtures it fires zero times. R16: the two observed search misroutes (a news
query returning a mammogram analysis; an academic query returning a
breast-cancer paper) are now authored retrieval fixtures with a grade-0
judgment, taking the shared corpus from 40 to 42 cases and 212 to 222 results;
the matching KB-sufficiency labels and 42-case assertions move with it, the
refreshed baseline measures reconciled precision 0.453 / recall 0.964 / MRR
0.929 / nDCG 0.903 (raw 0.373 / 0.786 / 0.545 / 0.539), and no routing or
classifier change is made. Rollback: `git revert` the single commit; no schema
migration, stored KB content, provider configuration, or release surface is
touched.

### D-160: Knowledge-Base Integrity — Search Floor, Recall Cap, URL Identity, Write Fence (2026-12-03)

Card 62 audited the four roadmap knowledge-base defects (R5, R6, R8, R11)
against base `6467d51`. R5: the ranker admitted every chunk above zero, so
`manage_kb search` returned cross-topic noise. A 0.01 sweep over the committed
retrieval corpus (snippet scale, 8 rows) measured the cross-topic admission rate
and judged recall: pre-R8 64.5% → 9.8% at floor 0.22 with recall 0.975 → 0.925;
post-R8 64.2% → 9.7% with the same recall. The floor is the lowest cross-topic
rate that keeps recall at or above 90% of the zero-floor baseline (0.8775); 0.24
falls to 0.875. Decision: `kb.search_min_relevance = 0.22`, applied only to the
`manage_kb search` action so KB-first sufficiency (D-142/D-143) is untouched.
R6: `verify_claims` caps projected knowledge-base recall sources at
`corroboration.max_kb_recall_sources = 3`, before reconciliation, so cached
recall cannot crowd out live evidence. R8: dedup uses `originIdentity` (host +
path, with query strings and feed/AMP suffixes stripped) as the primary signal.
Different URL paths on one publisher are different documents; the same path with
a tracking/feed variant still updates in place; documents without a URL origin
(`report://`, `text://`) keep meaning-based recognition. Already-merged documents
are not repaired by this change; re-ingesting them is manual. R11: every store
write runs in `BEGIN IMMEDIATE` and compares the on-disk `generation` meta row
with the handle's observed value, refusing a stale write with `kb_stale_write`
(`KbStaleWriteError`) instead of overwriting metadata; the reproduced base loss
was `{"chunks":["c1","c2"],"idf":{"gamma":1},"docCount":1}`. The generation row
is optional metadata, so an existing store reads as generation 0 and no schema
migration runs. Rollback: `git revert` the single commit; already-merged pre-R8
documents are not restored.

### D-159: Corroboration Floors, Reserved Contest, and Verdict Reasons (2026-12-03)

Card 61 audited the four roadmap corroboration defects (R1–R4) against the
base tree. Measurement over the committed answer corpus
(`test-fixtures/answers/queries.json`: 50 cases, 40 answerable, each with one
`/primary` page and four `/alt-` distractors) gave: primaries n=40, claim-token
coverage min=1 max=1, supporting-span content tokens 4–9; distractors n=160,
coverage 0–0.25. Decision: a source is attributed to a claim only when
`claimCoverage` reaches `CLAIM_MIN_COVERAGE = 0.34` (above every distractor,
below every primary, and equal to the span locator's existing
`SPAN_MIN_OVERLAP`). A located span shorter than
`MIN_SPAN_CONTENT_TOKENS = 3` content words is labelled `insufficient` and
cannot corroborate, leaving a one-word margin under every primary span.
`contested` is reserved for sources that actually conflict: a non-conflicting
multi-cluster split is `unverified`, and `NEGATION_RE` now lists true negation
markers only — directional, antonym, and value words conflict through
`OPPOSITE_PAIRS` instead (with `increase`/`reduction` added). Every
`CorroborationFinding` carries a required `verdict_reason` (REQ-026f), so the
type system prevents an unexplained verdict. Rollback: revert the single
commit; the thresholds are module constants with no schema, migration, stored
state, or config key.

### D-158: The Description A/B Holds, the Harness Ships (2026.12.03)

Increment 8 of the search-accuracy programme measured whether hoisting each
tool description's existing "Use when" / "Do NOT use" sentences under explicit
`USE WHEN:` / `DO NOT USE WHEN:` labels improves tool selection. Seven fixed
tasks, one per tool, ran through the Lab once with the shipped descriptions and
once with the hoisted candidate. Baseline selected the expected tool on 7/7
tasks (accuracy 1.000); the candidate selected it on 5/7 (0.714). Turns were 1
and completion was 7/7 in both variants. The ship rule required a strict
selection-accuracy win with completion not lower, so the outcome is HOLD and no
shipped description changed.

The harness (`npm run ab-descriptions`) is advisory and out of every gate; its
reports and run directories are written under `$TMPDIR`, outside the
repository. `ab-tasks.json` declares no `tool_audit` key and is not registered
with `check-harness-expectations`, which reads only the Lab and research-suite
manifests. The measurement is one repeat over seven authored tasks, so it
resolves coarse placement effects, not a rewritten description; a future
candidate can reuse the same harness.

OpenCode resolves the ambient `infobroker` MCP from the global config; a
same-name server would shadow the repo-scoped preloaded one and make the
variant invisible. When the harness preload is set, `lab.sh` starts the serve
with a config directory that keeps every global setting but points
`infobroker` at this repo's preloaded server for the profile layer. The branch
is opt-in: unset leaves the existing Lab behavior unchanged.

### D-157: Unknown Authority and Recency-Gated Confidence (2026-12-03)

REQ-026a's neutral 1.0 fallback for an absent or unrecognized `source_type`
(D-022) let an unknown source score as a primary one, and the family
reduction's `Math.max` discarded an unrecognized member beside a recognized
one. Decision: `corroboration.authority.source_type` carries an explicit
`unknown` weight (0.6, below generic web at 0.7); a missing type or a type
absent from the table takes it, and a family holding any unrecognized member
takes it rather than the maximum. `corroboration.authority.domain_overrides`
takes precedence per hostname. `computeConfidence` applies a bounded freshness
multiplier (floor 0.75) to a family's authority only when the request is
recency-sensitive — classified as news or naming a recent window — and reports
`freshness_applied`, `source_age_days`, and `freshness_multiplier`; a historical
request is unchanged. This supersedes D-022's "absent/unknown `source_type` is
neutral 1.0" clause and its `authority_weights` key name; the old key remains a
deprecated alias merged under `source_type`.

### D-155: Support verification is deterministic and labels every source (2026.12.03)

Increment 6 of the search-accuracy programme found that `locateSupport` scores
lexical overlap only, so a source could be reported as corroborating while its
located sentence disagreed on the number, the named entity, or the negation
polarity. The server already attached the span; it did not judge it.

Decision: `verify_claims` labels every corroborating source `support` as
`entails`, `insufficient`, or `contradicts`. The label is deterministic — a
span entails only when `claimsConflict` is false and the claim's named
entities overlap the span's — so the default path adds no dependency and no
network call. `insufficient` sources do not count toward confirmation or
family count; `contradicts` sources are excluded from an agreeing cluster and
surface the finding as `contested` with perspectives. The span is retained.
A source whose snippet conflicts with the claim still surfaces that conflict
even when its span could not be located, so a demonstrated contradiction is
never reduced to a lone unverified source.

### D-156: The optional support judge is advisory and off by default (2026.12.03)

An NLI/API judge could sharpen the label, but it would send claim text off the
machine and add a second error source. The programme rejected a model judge as
the default gate. The deterministic check ships alone.

Decision: `corroboration.support_judge` ships with `enabled: false`. When an
operator enables it, the request carries only the claim and the located span
(never the URL or the full snippet), the pass is bounded to four requests in
flight, and any non-OK, timeout, or unparseable reply returns null so the
deterministic label survives. A returned label may overwrite the reported
`support` but never confidence or verdict; the gating decision has already
been made from the deterministic labels.

### D-154: The Second-Stage Reranker Ships, Off by Default (2026.12.02)

Increment 5 of the search-accuracy programme asked whether a second-stage
reranker earns its latency. Two candidates were timeboxed. Candidate A is a
local model: the shipped in-process relevance ranker (`rankDocs`, REQ-103)
over `title + snippet` of the fused top-N, which adds no dependency and sends
nothing off the machine. Candidate B is an optional API judge; it was rejected
before adoption because it forwards the query and result snippets to a third
party, needs a new credential and a terms review, and adds a per-call cost the
repository does not bound. Candidate A was measured with
`npm run benchmark-rerank` on the 9 committed fusion fixtures and the 50
Increment 1 answer cases.

Control: nDCG@10 0.552, precision@5 0.289. `lexical` mode: nDCG@10 0.934
(+0.383), precision@5 0.311 (+0.022), p95 0.388 ms. `embedding` mode: nDCG@10
0.891 (+0.340), precision@5 0.333 (+0.044), p95 0.341 ms. Both modes are far
inside the 4000 ms quality budget. The answer lane is saturated before and
after every mode (recall 1.000, extractive accuracy 1.000, citation support
1.000, abstention recall 1.000, false abstention 0.000), so it neither
confirms nor contradicts the ranking gain. The programme gate is nDCG@10
+0.03 absolute, precision@5 non-negative, and p95 inside the tier budget;
`lexical` passes all three and ships.

Decision: `search.rerank` ships with `enabled: false`, `top_n: 10`, and `mode:
"lexical"`; it runs only inside the opt-in `priority: quality` fusion branch,
reorders the fused top-N, and reports `meta.rerank` only when enabled, so the
default fast path and its response are unchanged. Packaging: no new runtime
dependency; a fresh build packs at 587.1 kB (2.4 MB unpacked, 469 files) against
570.5 kB before the increment series, and the source addition is the only
growth. Limitation: the fusion fixtures are lexically aligned, so the +0.383
nDCG@10 may not generalize to live queries; the stage stays default-off and the
next live-query measurement is the gate before anyone enables it. Reversal: set
`search.rerank.enabled` to `false`, or revert the commit; no stored state,
schema, or migration is involved.

Fixture re-record note (2026-12-20): Increment 5 of the Jensen session
remediation re-runs `npm run benchmark-rerank` and `npm run benchmark-answers`
to record the current fixture benchmark results alongside the advisory
relevance band. This re-records fixture benchmarks and does not satisfy
D-154's live-query gate; `search.rerank.enabled` remains `false`.

### D-153: Abstracts Stay, With Attribution (2026.12.02)

Scholarly results keep returning `abstract` by default. The field is optional
and provider-supplied; every scholarly source is already covered by a register
row that names its per-paper or API terms, and the shared attribution fields
carry the credit where a provider supplies one. A config switch to suppress
abstracts would add a knob without a demonstrated need, while the licence risk
sits with the source, not with the transport. Decision: no default change and
no new opt-in now; revisit only if the register review marks abstract
reproduction as a live risk.

### D-152: SearXNG Stays a Backstop, Not the Primary (2026.12.02)

The SearXNG evaluation closed against promoting it to the primary general-web
provider. Its deployment shape is documented (`provider-resilience.md` carries
the compose example and the multi-instance URL convention), but it is an
operator-run service whose upstream engine terms vary and whose results are
resold from upstream engines. The shipped provider implements `web_search` and
`privacy_critical` only; it does not implement suggestions, and the
suggestion path is already covered without it. Decision: keep SearXNG disabled
by default as the reserve and privacy backstop; general web stays DuckDuckGo
with Wiby as the free second source. Revisit only if a user deploys it and asks
for a measured promotion.

### D-151: Attribution Is a Field, Not a Footer (2026.12.02)

Results gain optional `attribution`, `license`, and `license_url` fields so a
consumer sees the credit and terms on the result it reuses instead of hunting a
README footer. The normalizer copies them only when a provider supplies them,
so a source without terms keeps its existing shape. Providers whose terms
require a credit or label (OpenStreetMap, Stack Exchange, Semantic Scholar,
GDELT, World Bank, OpenAlex, Crossref) populate them. The shared User-Agent
becomes a contact-bearing identifier
(`Infobroker (+https://github.com/flukeatzerocool/infobroker)`) with no
hardcoded version, so outboard requests stay identifiable without drifting
from `package.json`. A repository-only register and a two-way gate keep the
provider and runtime-dependency licence rows aligned with the configuration:
a missing row or a stale row fails `npm run check-third-party-register`, and
`THIRD_PARTY_NOTICES.md` ships the dependency summary. The register is the
review surface; the gate is the enforcement.

### D-150: Licence Compliance Beats Marginal Coverage (2026.12.02)

The shipped provider set mixed sources whose compliant access is paid-only
(Mojeek, Exa, Yep), whose terms conflict with the tool's use (CORE), or whose
value did not justify the licence ambiguity (Marginalia). Decision: remove all
five rather than keep them opt-in, because a dormant adapter still presents a
licence surface and the free replacements cover the same task types. No paid
provider is required. General web stays on DuckDuckGo with Wiby as the only
free second source; DuckDuckGo's access policy is an accepted interpretation
risk rather than a settled licence, and the self-hosted SearXNG proxy remains
a future evaluation. The academic chain prefers free sources whose licences
permit reuse. Semantic Scholar is retained as a named non-commercial exception
because its data licence can be CC BY-NC and it powers citation and snowball
lookups; the register and README mark it non-commercial and commercial users
can disable it. A removed provider is pruned from a user layer's dispatch and
reserve lists, and the shipped defaults are the source of truth.

### D-149: The News Recency Weight Is Measured at +0.125 MRR and Kept (2026.12.02)

The bounded recency multiplier (`0.75 + 0.25 · 0.5 ** (age/halfLife)`, floor
0.75, half-life `ranking.news_recency_half_life_hours` = 72) shipped on unit
tests only: the retrieval corpus carried no published dates, so the weight was
never compared with the same ordering without it. Decision: the benchmark now
scores the dated news subset twice with the same function on the same
reconciled array — control without multipliers, treatment with them — and
commits the numbers to `baseline.json` (version 3). Corpus: four dated news
cases. Control MRR 0.875, nDCG 0.891; with recency MRR 1.000, nDCG 0.983 —
a delta of +0.125 MRR and +0.092 nDCG. `news-freshness-overtakes` carries the
only non-zero delta by design: an older overview outranks a newer relevant
report on relevance by less than the 1/0.75 multiplier ratio, and the weight
flips the pair. The three existing news cases carry one shared date each, so
their order cannot move and the aggregate change is attributable to the new
case. A negative measurement would have retired the weight and the setting;
the measured non-negative delta keeps both.

### D-148: Fusion Suppresses Near-Duplicates Instead of Penalizing Similarity (2026.12.02)

Maximal marginal relevance shipped as fusion's diversity stage with a 0.7
weight on relevance. Its penalty term applies to any result that shares
vocabulary with a picked one, so a relevant page was demoted for being
*topically* similar to a page above it while unrelated pages kept their slots.
On the 8 fusion cases the fused MRR was 0.425 against 0.446 for consensus
alone; `code-rust-select-cancellation` and `news-cbdc-pilot` both fell from
0.333 to 0.250 because their grade-2 document moved from rank 3 to rank 4 for
a dissimilar, irrelevant result. A weight cannot fix this: any lambda strong
enough to suppress a duplicate also demotes a relevant neighbour. Decision:
fusion suppresses near-duplicates ahead of bounding — the same title-plus-
snippet Jaccard at 0.8 that the reconciler uses for content identity, with a
floor of 8 distinct words on each side — keeps the consensus order for
survivors, and merges a suppressed result's providers onto the survivor in
first-seen order. `quality.mmr_lambda` is removed, not left inert. On the
corpus (now 9 fusion cases, 39 total) fused MRR is 0.452 against 0.433 for
consensus alone and 0.361 for the first provider; the only corpus pair at or
above 0.8 is `ev-battery-range`, where the graded document ranks first and the
ungraded mirror fourth, so suppression removes only the copy.

### D-147: Yep Joins the Reserve Tier Behind the Auth Filter (2026.12.01)

The general-web chain had no keyed backstop: every provider was keyless, so
when the free tier was blocked from a host the whole search failed. Yep is the
remaining keyed general-search provider, and its terms do not prohibit
caching or storage the way some search APIs do — clause 5.4 puts
responsibility for third-party rights on the caller and clause 11.4 grants use
for the documented API purpose. The server stores the same snippets it stores
for every provider, under the same content-policy gate. Decision: `yep` is
enabled in `dispatch.general_web` and `dispatch.reserve`, and dispatch includes
it only when `INFOBROKER_YEP_API_KEY` is present. A keyless install is
unchanged; a keyed install has a backstop while the keyless chain is open.
SearXNG remains the self-hosted alternative, and its URL variable now accepts
a comma-separated instance list with in-order failover (REQ-020a).

> Superseded by D-150 (2026-12-02): its Yep decisions are withdrawn because
> Yep is removed for licence compliance. The historical text stays as history.

### D-126: The Intelligence Process Is the Organizing Model; §D Is the Maintenance Index (2026.11.15)

§1 listed six design goals that mixed three kinds of statement — constraints
("free first, privacy always"), mechanisms ("provider intelligence", "upgrade
path") and one outcome — and one of them, the "writing pipeline", described the
pre-report-contract world: it said the server provides raw material and skills
write. The report contract (REQ-114–126) has since given the server a manifest,
a quality gate, provenance grading, monitoring deltas and artifact export, so
the sentence misstated the product; it dated from 2026-09-14 and was never
revised. The cycle the North Star narrated was also missing its analysis stage:
direction → collection → processing → dissemination, where the standard model
(direction → collection → processing → analysis and production → dissemination,
closing on feedback) has five. Decision: §1 is organized by the five
intelligence-process functions with an Evidence column; functions are declared
re-entrant; the knowledge base is described as the loop's memory rather than a
derivative cache; and the North Star is marked framing, not contract. §D remains
the maintenance index — one home per REQ, gate column equal to the union of its
members' manifest gates — because stage-partitioning is not MECE over REQs
(throttling, outbound identification and audit serve every stage). Personas
stay harness fixtures in `debate-club/`; the normative audience vocabulary is the
report quality standard's enum. `check-user-surface` parses the §1 table and
drops the hardcoded six-goal count in favour of a structural check. Amends D-125.

### D-125: Audience and Defaults Evidence Is Static Where It Can Be, Agentic Where It Must Be (2026.11.15)

The post-EGM tree changed 260 files, but the harness still mapped five
personas to four scenarios and proved only that the server starts with no
config. Two failure classes were invisible: a new REQ could be fully cited
without any user-shaped request exercising it, and a Lab result could not be
attributed to shipped defaults because `lab.sh` injected the operator's real
`config.local.json`. Decision: `check-user-surface` gates the static surface
(persona↔§D group, persona↔scenario, defaults register↔config, §1 goal↔matrix);
Arena carries the behavioral default-path contracts; the Lab is advisory and
must run under a named config profile (`fresh`, `solo-override`, `constrained`,
`power`) with the profile and layer hash recorded in `run-meta.json`. The Lab
is never a `npm run check` gate because model output is nondeterministic. The
defaults register and goal matrix live in `docs/` because they change with the
config and the spec, not with a single decision.

### D-124: One Commit per Increment Is the Pipeline Default (2026.11.14)

The split-commit series produced 263 commits for 63 increments in five days;
120 were bookkeeping, and the series' benefits (bisectable buckets, per-commit
typecheck) do not pay for themselves in a solo repository whose tree is gated
end to end. Decision: `scripts/push-pipeline.sh` commits once by default and
`--split-commits` opts into the series; `--single-commit` remains a deprecated
alias. The subject stays `Push pipeline <date><review suffix>`, so the
rotating-shard cursor (`last_review_shard`) keeps rotating. The session routine
matches: one conventional commit per increment, split only above ~300 lines or
for release, credentials, or schema migration. Amends D-089, which still
governs the opt-in split path.

### D-123: Increment Records Are Local, and the Contract Is Gated Where They Live (2026.11.14)

The in-repo increment record was 321 tracked files (3.5 MB) and 63% of the
insertions in a five-day window; 40 commits were docs-only. Decision: records
live in the git-ignored `.opencode/plans/<YYYY-MM-DD>-<slug>/`
(`INFOBROKER_PLANS_DIR` overrides), and `check-loop-artifacts` reads that store.
A fresh checkout has no records and passes with zero increments, so the
contract is a session control, not a publication artifact. The durable why is
the commit body, `CHANGELOG.md`, and this file; the increment directory is
local detail. The terminal token is the last `LOOP PAUSED` / `LOOP OPEN`
occurrence in `aar.md` — a prose mention earlier in the file is not terminal.
Supersedes D-091, which chose the in-repo directory as the durable record.

### D-122: Preservation Is Bounded and Concurrent, and the Archive Reference Is Reported When It Lands (2026.11.14)

REQ-026c promised preservation was *non-blocking* **and** that
`verify_claims` reports the durable archive reference in the finding. Those
cannot both hold for a network save: a reference that is not awaited cannot be
reported. The roadmap offered two exits — defer with a pending state, or
re-disposition as a bounded inline budget. This takes the second, because the
alternative reports a snapshot the caller cannot yet retrieve, which is the same
provenance defect F-R5-C-4 fixed on the hash path.

- **One wave, one deadline.** `preserveCondensedSources` starts archiving and
  snapshotting concurrently under a single abortable budget
  (`ARCHIVE_TOTAL_BUDGET_MS`, 2 s). Archiving is the only unbounded network cost
  on the response path, and the shared signal aborts in-flight saves at the
  deadline, so the response waits for the slower wave, not the sum.
- **Snapshot coverage is not truncated.** The snippet snapshot is a
  synchronous local `kbIngest`, so it is stored before any network work. The
  optional document upgrade is bounded; when it does not finish, the source
  keeps its snippet snapshot and reports `basis: "snippet"` — truthful, never a
  document-grade hash for text that was not stored.
- **REQ-122 disposition.** A configured external content-policy assessor that
  does not answer inside the budget leaves that source ungraded. That is
  REQ-122's storage-failure path ("SHALL NOT alter confidence, verdict, or the
  response when storage fails"), not a new contract branch; policy mode is
  `off` by default, so the common path never reaches it.
- **Wording.** REQ-026c now says "bounded in time and concurrency, SHALL run
  concurrently with snapshot storage", and qualifies reporting with "when the
  attempt completes within the preservation budget".

Rejected: detaching both waves and returning a `pending` state (REQ-122 requires
the hash and tier in the same response); detaching only archiving (the
report-the-reference clause becomes unreachable and provenance silently
disappears); adding a time qualifier to REQ-122 as well (weakens a product
promise to cover an opt-in assessor that already carries an 8 s per-call
ceiling). The internal `archiveBudgetMs` option becomes
`preservationBudgetMs`, since it now bounds the shared wave.

### D-121: Crawl and Extract Dates Come From Document Metadata, Not Headers (2026.11.14)

`fetch_page`'s crawl and extract paths honour `detect_date` from the raw HTML
they already hold, so date detection there costs **no** extra request
(`src/index.ts`). They cannot report header evidence: `fetchPageContent`
returns `{slug, content, truncated, elapsed}` with no response headers, and
threading headers out of that seam would touch every renderer plus the hedge
and fallback consumers for one field. The alternative — a `detectPageDate`
call per crawled page — triples crawl egress, which is the cost F-R4-C-7
already accepted once per *single* fetch, multiplied by `crawl_max_pages`.
So on these two paths a page dated only by `Last-Modified` reports no date,
and document metadata is the accepted evidence. Stated in `README.md`, in the
REQ-021c scope sentences, in the release note, and in the worklist's
F-R4-C-4 row. The plain fetch path still reads header evidence first and
follows redirects (`fetchFollowRedirects`) when a HEAD yields none.

### D-120: Clause-Tag Binding Is Reported, Not Gated (2026.11.14)

The G3 clause-tag count cannot tell a tag on a driving test from a tag on an
unrelated one. The fix under consideration bound each tag to a test title: a
tag binds to the test block that follows it, the enclosing block when it sits
inside one, or any test in the file when it precedes every test, and the test's
title must name the branch slug (exact token, or a ≥4-character stem match).
Measured across the tree before the resolver's own tests existed: **176 of 249
`(REQ, slug)` pairs (70.7%) do not bind** — titles describe behavior in prose
("counts short republished snippets as one family") while slugs are
kebab-case shorthand ("short-republish-family"). At a 70.7% unbound rate the
rule would fail the gate on correct tests, so it ships **report-only**:
`validate-spec` prints the unbound count and the first five sites to stderr and
exits 0. Rejected: making it fatal (the measured rate exceeds the 10% bar by
7×), and requiring a `:: test-name` suffix on every tag (rewrites 194 tag lines
for a guarantee the prose titles still would not provide). The tag parser did
change: a run of slugs after a REQ ID now belongs to that REQ, recovering 17
slug instances that the one-token rule dropped. Revisit the binding rule only
with a measured rate below 10% after authoring conventions change.

### D-119: The Reader Endpoint Is a Deployment Variable, and the Guard's Protocol Branch Is the Hermetic Refusal (2026.11.14)

Two clauses lacked driving evidence. REQ-021f's "continue to the next renderer"
could not be driven because `src/providers/jina.ts` hardcoded the reader
endpoint; REQ-021d's per-hop guard could not be driven because a loopback hop is
never refused while `fetch.allow_private_urls` is true. The decision for the
first: the endpoint is a deployment surface, read through
`getEnvVar("jina", "_URL")` as `INFOBROKER_JINA_URL` — the same
`INFOBROKER_<NAME>_URL` convention `searxng` uses — normalized to a trailing
slash because the target URL is appended to it, with `https://r.jina.ai/` as the
unchanged default. Rejected: a `providers.jina.base_url` config key (a renderer
endpoint is a deployment concern, and the key would need a schema addition and a
hot-reload answer for no added capability), and a declared `url_env` (that field
marks the variable *required*, so `providerUsable` would report Jina unusable and
drop it from every shipped chain whenever the override is absent).

The decision for the second: no seam is added. A crawl hop whose redirect leaves
HTTP is refused by `assertPublicUrl`'s protocol branch
(`src/lib/url-guard.ts:94-96`) even when private targets are permitted, because
that test does not consult the flag; the refusal reaches the crawl's existing
`SsrRefusalError` branch, which audits the hop and continues. This is the
clause's own words — "at every hop including each redirect" — driven on the real
handler and offline. Rejected: threading an injected resolver into the crawl's
fetch call (the tests spawn the server, so it would need a test-only config or
env hook), a `.invalid` redirect (runner-dependent resolver latency), and
extracting the crawl loop (a larger refactor for no guarantee the redirect hop
does not already demonstrate).

Scope of the evidence, recorded so it is not overread: REQ-021a's body states the
address-class refusal and the per-redirect re-application, not a protocol rule.
The observed refusal is therefore the guard's protocol branch, which REQ-021h's
"an unsupported protocol SHALL NOT justify private targets" bounds; the
address-class branch is proven separately at the unit seam. The register row names
which branch drove the clause. REQ-021f's exhausted-chain half is not re-driven:
an exhausted `fetch_page` chain enters `resolveFetchFallback`, which contacts the
archive provider for any non-DOI URL, and that path cannot be made hermetic from
this increment, so it keeps its REQ-021h taxonomy coverage.

### D-118: A Migration Artifact Is Preserved Sealed, Not Preserved Plaintext or Discarded (2026.11.14)

When at-rest encryption is enabled at upgrade time, the legacy-JSON migration
had two mutually exclusive obligations: REQ-084 forbids persisting knowledge-base
content in plaintext, and the register's clause (b) of REQ-108 requires the prior
store to survive as a recoverable artifact. The shipped code satisfied the first
by unlinking the renamed source (`src/kb-migrate.ts`), so the upgrade destroyed
the only copy at the moment the store format changed. The decision is neither
"plaintext wins" nor "deletion wins": the artifact is written as a sealed
envelope under the migration key, named `vector-store.json.migrated-<ts>.enc`,
and the plaintext source is removed. Both obligations hold because the plaintext
bytes and the key are already in memory at that point.

The rejected alternatives were keeping the plaintext artifact (violates
REQ-084), keeping the deletion (violates REQ-108), and amending REQ-108 with an
encryption carve-out (cheapest, but it trades away recoverability for nothing
since the sealed write costs one call on bytes already in hand). REQ-108 gained
one sentence so the contract states the sealed requirement.

Three limits are accepted. The name must stay out of `ARCHIVE_RE` /
`isKbArchiveArtifact`, because that predicate drives the plaintext-archive sweep;
`isKbStoreArtifact` is only the shipped-KB gate's predicate and is not the
deletion mechanism. The artifact is bound to the key in effect at migration: a
later `rekey` does not reseal it, so it stops opening under the new secret and
retains its full size as dead weight. It is removed only by the operator — the
status event names its absolute path so that is possible — and no automatic
reclaim is scheduled, because a retention policy for backup artifacts is a
standing decision rather than a work item. If sealing or the artifact write
fails, the plaintext source is still removed and the event states the artifact
was discarded and why: the no-plaintext invariant outranks recoverability.

### D-117: The Review Cap Is a Plan Declaration, Not an Agent Judgement (2026.11.13)

The cold-pass cap lived only in the `independent-review` skill, which is user
configuration outside this repository, so the bound on a review was applied by
an agent that was also the author of the plan under review, and the record of
how many passes ran was optional prose. The increment contract now requires a
`**Review cap:**` line in `plan.md` and a recording of the passes used on the
same marker in `aar.md` for every increment dated on or after
`CAP_CONTRACT_FROM` (2026-11-14). Earlier increments — 54 of them, 12 already
stating a cap in prose and 3 already recording one — are grandfathered, so no
closed plan is edited to satisfy a rule that did not exist when it was written.

The rejected alternatives were to leave the cap to the skill (unversioned and
unrecorded) and to gate on a pass count the repository cannot observe. The
findings are errors rather than the `**Done bar:**` warning on purpose: the bar
is a planning-quality signal, while the cap is contract substance of the same
class as the terminal `LOOP PAUSED` token.

Three limits are accepted. The narrowing rule — narrow the increment at the
first blocker whose cause is confined to one finding's evidence — is
documentary, with no mechanical check. A false AAR record is possible, because
the gate reads a declaration rather than watching the reviewers. And the parser
reads the first line-initial marker only, so a second declaration or an amended
value is not detected.

### D-115: The TDQS Report Is Gate-Side, and Its Deterministic Proxies Fail the Gate (2026.11.13)

REQ-106 said "the server" reports each tool's parameter counts, description
coverage, invocation cost, and definition size, but no server response carried
those metrics — `inspect_providers spec` reports an aggregate token footprint
only. The REQ now names the conformance gate as the carrier. The rejected
alternative was a second, server-side report: the registered schemas are Zod
raw shapes, so a server-side `definitionBytes`/`paramCount` would not equal the
JSON-Schema numbers the gate computes, and one metric with two derivations is
drift waiting to happen. Every metric the REQ names is still reported, by the
gate that also fails on violations.

The annotation-contradiction branch now fails the gate, and the detector had to
change with it. It tested the whole description for a negation, but REQ-089
makes "Do NOT use" mandatory in every description, and that phrase contains
`not`, so no conformant surface could ever produce a candidate. The check is
now sentence-scoped and skips the usage-guidance sentence; the mutation-verb
list is deliberately unchanged, because widening it to "caches" would flag
`search_web`'s declared cache write — an annotation question, not a detector
fix.

Both deterministic checks are **proxies**: the contradiction rule proves a
read-only description names a mutation outside a negation, and the disclosure
matrix proves each tool states the classes it exercises. Neither proves the
prose is accurate. The matrix spans five classes across seven tools;
applicability is decided from tool behavior (never from the description under
test, so a silent tool cannot score itself `n/a`), and every `n/a` cell carries
a justification in `src/tool-surface.test.ts`. A marker hit is a lower bound on
disclosure, and a false positive is fixed by rewording the description, never
by widening the marker.

### D-116: Default Consistency Is Two-Layer and Appendix C Names Its Carriers (2026.11.13)

REQ-080's G3 check reconciled two defaults and scanned four hardcoded files.
It now reconciles every default §4 declares — numeric and literal, including
the six-flag "each default false" clause — against `src/index.ts`, and four
enumerated config-vs-tool limit pairs against the shipped `config.json`.
Declarations are enumerated, never inferred: a declaration entry may claim
several parameters, and an unclaimed `(default …)` or `(each default …)` in §4
fails the gate. Config pairs are enumerated too, because name-matching would
pair `corroboration.max_iterations` (a loop bound) with unrelated `max_*` keys.
A schema default with no spec declaration stays out of scope — the REQ governs
declared defaults — and a user `config.local.json` override is a deployment
choice, so the gate reads the shipped config only.

`tool_schema_bytes` now derives from the advertised JSON Schema for both input
and output schemas, through the SDK encoder the list handler uses, filtered by
`enabled`. The previous total serialized Zod internals and counted input only,
so it measured neither half of REQ-081's "advertised tool schemas".

Appendix C's preamble claimed every rule was G3-enforceable, but C.4, C.9, and
C.10 never had a G3 carrier; the push pipeline already enforces C.9 and C.10.
The preamble now names each rule's carrier (G3 for C.1/C.2/C.3/C.5/C.6, the
read-through and code review for C.4, the push pipeline and
`test-push-pipeline` for C.9, the changelog step guard for C.10), and §9.4 says
a violated Appendix C rule that names G3 as its carrier is an error. C.7 and
C.8 are review lenses, not gate claims.

### D-114: The Taxonomy Gate Reads Rows, Not Mentions (2026.11.13)

REQ-078's "exactly one feature area" was checked by grepping the whole §D
appendix for each tool slug and REQ id, so a REQ named only in the Notes
satisfied it and a duplicate home was invisible; the Gate column was never
read. The gate now parses the table (`src/lib/feature-taxonomy.ts`) and asserts
one home per tool and per §4 REQ, no duplicated group, and Gate cell equality
with the canonical union (`G0 < G1 < G2 < G3`) of the row's REQs' §9.5 gates.

Two consequences are deliberate. The Gate column was **new normative content**,
not drift — REQ-078 previously said nothing about it — so the REQ body was
amended in the same commit, and every future §9.5 gate change now forces a §D
cell edit. And the all-tools groups (6 and 9) are cross-cutting: REQ-078
requires a non-name placeholder for a full-tool-set restatement, so only a
backticked name in the Tools cell is a home. The four drifted cells (groups 2,
5, 6, 7) were corrected to their real unions, and the §D intro's stale "also
governs" column reference was removed; there is no such column.

The clause guard's per-branch rule (F-R9-A-1) makes a prose heuristic's count
the tag quota. The measured population is four or-branch REQs, all already
above quota, so nothing else changed. If a future REQ trips the count on a
non-branch aside, the remedy is to narrow `OR_ENUM_RE`/`detectProseClassLists`
with a fixture — never to invent a tag slug for a branch the REQ does not have.

### D-113: Ownership Refusal Is Asserted by Substituting the UID (2026.11.13)

REQ-100's "refuse to read or write state in a directory it does not own" and
REQ-099's "designated directory SHALL be created with owner-only permissions
when absent" had no asserting test. The refusal is now exercised by stubbing
`process.getuid` to `(uid + 1) >>> 0`, which both guards read at call time
(`src/key-pool.ts`, `src/quota.ts`), so an owned temp directory looks foreign
without root, without `chown`, and without a skipped test. The evidence is
behavioural — no state file is written, and a previously persisted rejection is
not read — not the audit line, so the state test files need no
`INFOBROKER_CONFIG` override.

Reading the code changed the premise: the write guard existed in both stores,
but the key-pool `loadState()` had no read guard, while the quota store already
checked before reading. The read guard was added (~12 lines, mirroring quota)
and audits `key_pool_state_read_refused`. This is the increment's one behaviour
change. `src/key-pool.test.ts`'s shared `resetKeyPoolStateForTests()` seeds an
empty in-memory state and so cannot force a re-read; the read tests therefore
take a fresh module instance (`vi.resetModules()` + dynamic import), and the
pre-existing malformed-state test was moved onto that path because it had been
green without ever reading the file.

Scope is recorded honestly: key-pool is asserted for read and write; quota for
read only. The quota write path routes through the same `ensureDir()` whose
throw the read test exercises, and triggering it needs the 30 s debounce, so it
is a named residual rather than a claimed assertion. REQ-099's creation branch
is asserted in `src/kb-encryption-tools.test.ts` (mode, idempotence, and that
confinement still refuses an outside path) because the code lives in
`resolveKeyFile` in `kb.ts`, not `kb-crypto.ts` — the finding's anchor was
stale. No REQ body change: the contracts were correct and the evidence was
missing.

### D-112: The Cooldown Notice and the Security-Model Gate Are Asserted, Not Restated (2026.11.13)

REQ-111a's response-level cooldown notice and REQ-096's gate-traceability
clause were implemented but only partially observed: the notice was unit-tested
at `collectNotices()` and the security model was checked for reference presence.
The notice is now asserted through the spawned-server harness in
`src/dispatch-orchestration.test.ts`: a loopback 429 cools a provider, the
fallback serves, and the successful response carries one bounded
`provider_cooldown` notice naming the provider and its remaining window; a
pre-cooldown control call and a stub request delta keep the causal claim
honest, and a second `inspect_providers` call proves the notice follows the
cooldown onto a tool that neither searched nor caused the 429. The
security-model checks moved to `scripts/lib/security-model.ts` with one
negative fixture per branch: §E presence, both OWASP headings, a §E reference
for every §4.11 REQ, all twenty category rows mapped (non-empty controlling
cell), no out-of-standard category code, and a §9.5 row carrying a gate for
every §4.11 REQ. The scope is the §4.11 body headings and the gates are the
§9.5 manifest — the only gate-read declaration, since `validate-spec` does not
cross-check a REQ's `_Check:_` field — so neither is a second hand-kept list.
Category-row *presence* is asserted; controller correctness belongs to the
open R9 taxonomy roadmap item. No REQ body change: both contracts were correct
and the evidence was missing.

### D-111: Update-Preservation Evidence Is a Temp-Root Simulation (2026.11.12)

REQ-043 requires that applying an update SHALL NOT remove, reset, or overwrite
the user configuration layer, indexed KB content, or accumulated quota state,
and that the server SHALL operate on preserved state afterwards without
reconfiguration; §2 F11 claims "G1 update-preservation tests guard the
guarantee". The guarantee's carrier is now `src/update-preservation.test.ts`, a
G1 scenario in `npm run test`, not a packaging test. It builds a temp world with
a replaceable `install/` root, an `$XDG_CONFIG_HOME` layer, and a data directory
holding the SQLite KB and `quota.json`, writes all three through the real
modules, deletes and re-creates `install/` from a newer shipped `config.json`,
then re-imports and asserts six properties (new default active, layer still
found and drift-free, layer bytes unchanged, KB text readable, counters intact,
no user state under the tree). Packaging parity stays with `check-pack` and
`check-shipped-kb-empty`; a `npm pack` + reinstall test was rejected as network-
or install-dependent for a deterministic G1 gate. The release delta is a value
(`output.max_chars`), not a schema key, so REQ-105 drift is correctly absent and
a schema-advancing release remains that REQ's surface. `HOME` is pinned inside
the temp root so even a fallback to shipped `~/.local/share` defaults cannot
touch real user state during the mutation checks. No REQ body change: the spec
was correct and the evidence was missing.

### D-110: Report Exports Validate by Default and Refuse With a Typed Error (2026.11.12)

REQ-126 requires export to validate the report "unless the caller explicitly
skips validation", but only the `render-report` CLI enforced it; the three
library exports returned data for an invalid report (F-R7-F-2). Decision: the
check lives in the library, not only the CLI. Each export takes
`ExportOptions { skipValidation?: boolean }`, validates by default, and throws
`ReportExportError` carrying the error-level findings; the message names codes
only, never report text. `--no-validate` maps to `skipValidation: true`, so the
existing opt-out becomes the library's explicit skip instead of a CLI-only
branch. A discriminated-union return was rejected: it duplicates the union
`validateReport` already returns and forces every call site into result
handling, while the repo's libraries already throw on invalid input
(`report-delta.ts`, `watchlist.ts`). A single `exportReport` wrapper was
rejected because the CLI needs the individual functions (`--claims-out` writes a
second format). The CLI's pre-check and the exports' check run the same pure
validator twice when the flag is absent; that is deliberate defence in depth —
the pre-check owns the multi-error listing and the HTML path, the exports own
the library guarantee — and `ReportExportError` maps to the documented exit 1 so
the contract stays coherent if the two ever diverge. No REQ body change: the
spec was correct and the code was behind it. Determinism (F-R7-F-1) is asserted
by repeat-and-compare and was already true; the finding was coverage, not a
defect.

### D-109: The Manifest-Language Staleness Check Is Caller-Declared (2026.11.12)

REQ-120 requires a translated report to record its language in the manifest, but
`report-manifest.language` is optional (REQ-114 "MAY declare") and a
deterministic validator cannot detect the body's language. Decision: the check
is conditional on the caller's declared intent. `validate-report
--expect-language <tag>` (and `validateReport(text, { expectLanguage })`) makes
a missing value `manifest-language-required` and a differing value
`manifest-language-mismatch`, so a translated report that still says
`"language": "en"` fails its own REVALIDATE. Making the field unconditionally
required was rejected: it would change a REQ-114 MAY into a MUST for untranslated
reports. Auto-detection was rejected: a language heuristic in a gate is a new
failure source. Two residuals are recorded, not discharged: a translated report
whose pipeline omits the flag is unchecked, and a report whose manifest names
the target language while the body remains untranslated is undetectable. The
enforcement point is the skill instruction that passes the flag; the fix for a
miss is to pass it, never to guess.

### D-108: The Reference Directory Is the Citation Surface, and Bare-Tool Detection Is Bounded (2026.11.12)

REQ-107 requires every tool reference in the client routing surface to resolve
and a renamed tool to fail the gate. Decision: the surface is the instruction
file, `SKILL.md`, and **every** file in `skills/infobroker/references/`, derived
by the gate rather than registered by hand. That is a modest superset of the
routing tables named in `infobroker.md:172`; the superset is intentional because
a reference file is where a reader is sent to act. An unknown bare token is
treated as a citation only when it carries `action:`/`operation:` arguments, is
within edit distance 2 of a registered slug, or uses a registered slug as a
prefix or suffix. The durable false-positive budget is the gate's **0 findings**
over the corpus (172 citations at adoption); the 599-token classification
(165 known, 183 non-name shapes, 251 prose) is a one-off observation, not a
committed artifact. A reordered or unrelated bare rename (`web_search`,
`lookup`) remains indistinguishable from prose and is a recorded by-design
limit, not a discharged part of REQ-107. Other skill reference directories are
outside the contract because they cite no tool today; widening the surface there
is a new decision. A hit is fixed by rephrasing the prose or registering the
tool, never by loosening the rule silently.

### D-107: The Technique Catalog Claims Five Families, Not Six (2026.11.12)

REQ-088 requires at least six techniques across at least three tradecraft
families, and the analysis-loop catalog claimed six families while assigning no
technique to any of them — "assessment of cause and effect" had no curated
method at all. Decision: every technique in
`skills/analysis-loop/references/techniques.md` declares exactly one family,
the `## Families` index is the authoritative claim in both directions, and the
catalog claims five families: hypothesis generation and testing (ACH), challenge
analysis (Key Assumptions Check, Devil's Advocacy, Premortem Analysis,
Structured Self-Critique), scenarios and indicators (Indicators), diagnostics
(Quality-of-Information Check), and decision support (Decision Matrix). The
cause-and-effect family is deliberately unclaimed until a curated technique
fills it, rather than padding the catalog to preserve a count. `validate-spec`
enforces the mapping, the index cross-check, single-family membership, and the
three-family floor. This narrows the prose claim under the roadmap's stated
alternative (`ROADMAP.md:20`) and does not change REQ-088.

### D-106: Preservation Governs Archiving, With an Archiving-Only Opt-Out (2026.11.12)

REQ-026c keys the durable archive reference to "source preservation … enabled",
but the implementation read `corroboration.archive_sources`, which shipped
`false` while `preservation.enabled` shipped `true` — so the shipped default
never archived, and a user could not tell which switch was authoritative.
Decision: `preservation.enabled` governs both snapshots and archiving, and a new
`preservation.archive` boolean (default `true`) disables archiving without
disabling snapshots. This supersedes D-026. D-026's objection — default-on
would send every cited URL to a third party and add Save-Page-Now latency to
every corroboration — is met rather than ignored: the archive wave runs under one
abortable budget (`ARCHIVE_TOTAL_BUDGET_MS`, default 2 s) that aborts in-flight
saves at the deadline, a per-request 4 s ceiling still applies underneath it,
concurrency stays at 4, and every failure is swallowed so confidence, verdict,
and the response are unchanged. The request is a `GET` to
`web.archive.org/save/`, not a POST. Migration: an operator who had set
`archive_sources: false` and wants archiving off sets `preservation.archive:
false`; `archive_sources` is ignored, and the local config layer is never
rewritten. Accepted residual: archiving is on by default, so a
`verify_claims` run sends corroborating URLs to the Wayback Machine without a
per-call prompt unless the operator opts out.

### D-102: A Single Unavailable Credential Is Visible on the Provider Row (2026.11.11)

`keyPoolStatus` reports per-key availability, but `inspect_providers` emitted
the `key_pool` row only when a provider had more than one credential, so a
single rejected or cooling key produced an `inactive` row with no explanation
at all. Decision: the row is emitted when the pool has more than one key **or**
when any single key is unavailable; the entry shape (`index`, `available`,
`reason`) does not change. The alternative — a second `credentials_cooling_down`
reason value — was rejected: a transient key cooldown is already described by
the per-key `reason` and, for a provider-level block, by the row's
`cooldown_remaining_ms`. Accepted residual: a provider with exactly one key in
key-level cooldown and no provider-level cooldown shows
`inactive_reason: credentials_unavailable` plus a one-entry `key_pool` row whose
`reason` is `cooldown`; no dedicated reason value distinguishes it.

### D-103: A Disabled Provider Is Reported, Not Refused, by the Health Action (2026.11.11)

The health action probed a config-disabled provider and could report it
`active`; the probe gate was a single boolean with no test and no stated
reason. Decision: the action skips the probe for a non-operational provider and
returns the normal `[OK]` envelope with `inactive` and
`inactive_reason: "disabled"`, using the same assessment the list and spec
actions report. The alternative — a REQ-002 error envelope — was rejected:
REQ-002 errors mean the server could not serve the request, while health is a
diagnostic surface, and `search_web`'s `invalid_input` refusal exists because it
cannot serve a query at all. Quota precedence is preserved: an exhausted quota
still reports `exhausted` with its own reason, even for a disabled provider.
Accepted residual: a provider disabled after exhausting its quota names the
quota cause, not the configuration cause.

### D-104: Provider Operational History Is Process-Scoped (2026.11.11)

REQ-024b's "timestamps of the most recent error and success" were held in two
module-level maps that no test could reach. Decision: the history moves to
`src/provider-history.ts` with unchanged in-memory semantics, a read API, and a
test reset seam, and REQ-024b states that the timestamps are recorded since
server start. The health probe never records a success, so `last_success`
reflects real provider traffic. Persisting the history to disk was rejected: it
is a state-format change needing migration and REQ-024b does not require
durability.

### D-105: `total_requests_served` Counts Tool Requests (2026.11.11)

REQ-024c's "cumulative request count" was reported as
`latency.total()` — the number of provider latency samples — so a server that
served tool calls without provider traffic reported zero. Decision: the field
is `toolMetrics.totalCalls()`, cumulative across tools and inclusive of failed
calls, and REQ-024c states it as the count of tool requests handled since server
start. Instrumentation records after a handler returns, so the in-flight spec
call never counts itself. Rejected: a second counter in `src/index.ts` (two
sources drift), and counting only successful calls (a failed request was still
handled by the server).

### D-101: An Optional Credential Does Not Require an Account, and Neither Does It Change Usability (2026.11.11)

REQ-129's `requires_account` was derived from the provider tier alone, so CORE
— a `free_http` provider with a required key — was documented as requiring no
account. Decision: the posture derives from the declared credential, with the
tier only as the fallback for a provider that declares none, so a required
credential makes an account necessary and an optional credential does not
(`auth_optional: true` means the provider operates anonymously). Separately,
usability is unchanged: the optional exemption applies only when *no* key is
configured. An optional credential whose configured keys are all rejected or
cooling remains `providerUsable === false`, exactly as before this change, and
its row now reports `inactive_reason: credentials_unavailable` rather than
`no_api_key` — a present-but-unusable credential is not an absent one.
Rejected: deriving the account requirement from key presence (it would document
`semantic_scholar`, `stack_exchange`, and `github` as account-required when they
are not) and extending the optional exemption to the all-keys-rejected case (a
behavior change to dispatch eligibility, outside this increment's contract).

### D-100: REQ-013's Degraded Status Names Its Real Producer (2026.11.11)

REQ-013 and the glossary defined `degraded` as latency above a threshold,
**partial results**, or quota at the warning threshold. The partial-results leg
had no producer: no provider reports partiality as a status, and a non-2xx
health probe is reported `degraded`, which is not the same thing — batch
partiality is a per-input outcome owned by REQ-020i/REQ-021k. Decision:
`degraded` names *a provider that reports itself degraded*, which the provider
`health()` contract already produces, and the five REQ-013 branches carry one
named clause tag each (`missing-key`, `unreachable`, `latency-threshold`,
`provider-degraded`, `quota-warning`). The `exhausted` tag is retained as an
assertion for the outer status even though it is not an or-branch. Rejected:
inventing a partial-results producer — a provider-level flag would have to be
fabricated from a probe result the spec already calls `degraded`.

### D-099: A Config Patch Merges the On-Disk Layer, Backs Up What It Read, and Removes with `null` (2026.11.11)

The `reload_config` patch merged over the in-memory snapshot taken at startup,
so an edit made to `config.local.json` while the server was running was
silently overwritten; the backup copied the file at backup time rather than the
content that was merged. Decision: the patch and the opt-in migration read the
layer from disk when they are called, and every config write backs up the exact
bytes it read (`backupBytes`), so the backup is recoverable evidence of what
changed. A `null` leaf in a patch removes that key from the user layer — the
config-level route to clear a declared `auth_env`, `url_env`, or
`auth_optional`, which D-098's validation rule leaves unavailable. Removal
restores the shipped declaration when the shipped `config.json` also declares
the field: that declaration is the provider's requirement, and masking it would
recreate the silent keyless-provider bypass D-098 removed. `auth_optional:
true` remains the route where a provider permits an optional credential.
D-098 governs a `null` stored in the layer (rejected); this decision governs a
`null` in a patch document (a removal). Accepted residual: the window between
the read and the atomic write is not closed by compare-and-swap and is not
simulated by a test, so a concurrent edit landing inside it can still be lost.
Rejected: `null`-as-unset in the stored layer, an `unset` array parameter, and
a sentinel value.

### D-098: A Declared Provider Auth Field Must Have a Usable Shape (2026.11.11)

A provider's `auth_env`, `url_env`, and `auth_optional` are read by truthiness
at dispatch (`providerUsable`), so a declared falsy value does not mean "no
requirement" — it silently converts "this provider needs a credential or an
endpoint" into "this provider needs nothing", admitting a keyed provider to
every chain and failing later with a 401 instead of being filtered as
`no_api_key`. Decision: validation rejects a declared `auth_env`/`url_env` that
is not a non-empty string, and a declared `auth_optional` that is not a boolean;
`null` is rejected rather than read as "unset". Rejected: treating `null` as an
explicit unset (it is indistinguishable from the silent bypass at dispatch, and
an unset path that changes dispatch semantics is a separate contract change).
Accepted consequence: there is no config-level way to clear a declared auth
field today; that capability is carried by the roadmap's user-layer write
ordering section. The rejection message names the provider slug and the field,
never the value, so a credential pasted into one of these fields cannot reach a
startup issue, an error envelope, or a log. (REQ-037)

### D-092: A Published Tag Is Immutable (2026.11.07)

A moved tag silently changes what every downstream pin resolves to, and the
2026-11-04 incident (v2026.10.28 moved onto 2026.11.04 code) showed that an
override flag is too easy to reach for. Decision: a tag that exists on the push
remote is never moved. A correction is a new version, never a relabelled tag.
The only permitted move is the retry of an interrupted publish — the tag is
local-only, carries the version being released, and is an ancestor of HEAD.
`git ls-remote` decides published-ness; a failed probe is fatal, because an
unknown remote must never be treated as unpublished. `--force-tag` is retired.
Rejected: a local-only rule (it refuses the legitimate retry after a failed
push) and a time-based rule (nondeterministic). Accepted consequence: a second
release on one calendar day reuses the CalVer and is refused; the operator
publishes a distinct version. Supersedes D-071's `--force-tag` override clause;
D-071's version-lookup and post-tag assertion rules still hold. Branch and tag
are pushed with `--atomic`, so a rejected tag cannot leave the branch published
alone. The decision lives in `scripts/lib/release-policy.ts` and is rehearsed
by `scripts/test-push-pipeline.ts`.

### D-093: The Pipeline Harness Stubs the Toolchain Behind Two Keys (2026.11.07)

Testing the publication pipeline used to mean publishing. Decision: a hermetic
harness builds a disposable repository with a bare remote, copies the real
`scripts/` tree into it, and stubs only the project toolchain (the full gate,
auth generation, deterministic scans, the `--no-ai` version precheck, and the
per-commit typecheck) through `INFOBROKER_PIPELINE_STUB=1`. The stub is honored
only when `INFOBROKER_PIPELINE_TEST_ROOT` resolves to the pipeline's own
project directory, so a leaked flag alone cannot skip a real gate; a routine
release sets neither. State, staging, the deny-list, the secret scan, commit,
the tag decision, the atomic push, and resume run for real. Rejected: copying a
fake project (the scans and version checks would then test the fake, not the
pipeline) and driving the shell from a TypeScript rewrite (a second
implementation to keep in sync). The harness runs as
`npm run test-push-pipeline` in both `check:fast` and `check`.

### D-094: CalVer Is Valid SemVer (2026.11.7)

D-086 recorded that npm strips the leading zero from each numeric segment, so
a repository version `2026.11.07` published as `2026.11.7` and no two
identities agreed. Decision: the version is always spelled `YYYY.M.D`, which
is valid SemVer 2.0.0; `today()` and the bump path emit it, and every stamp
site carries the same string. The three zero-stripping transforms retire —
`normalizeSemver` in `scripts/lib/version.ts`, the REQ-091 comparison in
`validate-spec`, and the `publish.yml` local-version transform — and the gate
now rejects a padded root version. CHANGELOG history keeps its original
spelling; heading dates are parsed numerically. The README `Last updated`
date stays ISO-padded as a display date. `set` still accepts a legacy padded
target so the split-commit rewind can restore a historical stamp. Accepted
consequence: `2026.11.7` was already on npm when this landed, so the release
that proves identity must be the first date on or after 2026-11-08; closure is
`npm view infobroker version` equal to `package.json` and
`npm view infobroker@<version> gitHead` equal to the tag. Supersedes D-086.

### D-091: The Increment Record Is a Gated In-Repo Artifact (2026.11.07)

The session loop's plan, findings, and disposition lived in
`.opencode/session.md`, which is git-ignored and deleted at close, so the only
durable trace was the commit body plus a decision line. Nothing could check
that a session had a plan, a done bar, or an AAR. Decision: the durable record
is `docs/plans/<YYYY-MM-DD>-<slug>/` carrying `plan.md` (with a
`**Done bar:**`), `tasks.md`, and `aar.md` ending in `LOOP PAUSED` or
`LOOP OPEN`; `check-loop-artifacts` gates the contract and `session:close`
validates it, runs `check:fast`, and records the run for this tree. The scratch
file stays as local working notes but is no longer the record. `session:close`
does not commit: the split-commit series (D-089) owns commits, and Holonovel's
subject derivation needs a dated CHANGELOG heading that this repository does
not have (its heading carries the CalVer version, which repeats across
entries). Rejected: keeping only the commit body (a commit subject cannot
carry a done bar or a loop token); having `session:close` commit the artifacts
(a second committer competing with the split series); a dated commit subject
(nothing to derive it from without rewriting the CHANGELOG heading format).

### D-095: Gate Retirement Requires a Manifest Opt-In (2026.11.07)

A gate may become advisory only when the manifest marks it `retirable`; a clean
streak alone is a candidate signal, not a decision. `decideRetirement` refuses
an unmarked gate and `readLedger` ignores a ledger entry that names one, so the
write and read paths enforce the same rule. Rationale: retiring a gate that
encodes a spec contract voids that contract silently — `audit` carries REQ-101's
mandatory dependency check (and is excluded from `check:fast`, so its clean
streak grows only on full runs), and `validate-spec` is C.6's drift detector,
which must exit zero before any commit. `check-non-goals` is the only retirable
gate today: its subject is a documentation pointer and list with no product
contract. Rejected: a hardcoded deny-list of protected gates, because it fails
open for every gate added later. Consequence: opting a gate in is a reviewed
manifest edit, and the committed ledger remains the record of each decision.

### D-097: A Declared Credential Variable Carries Its Own Pool Name (2026.11.10)

REQ-104's pooled credentials are named by the conventional slug variables:
`INFOBROKER_<PROVIDER>_API_KEYS` beside `INFOBROKER_<PROVIDER>_API_KEY`. A
`generic_http` provider declares an arbitrary `auth_env`, so the slug-derived
name cannot find its pool. The rule is mechanical: a declared name ending in
`_API_KEY` takes the plural (`<auth_env>S`), and any other name takes a
`_POOL` suffix. Rationale: the first form preserves the documented convention
for a provider that follows it, and the second gives a custom name one obvious
pool variable without inventing a second config key (REQ-014 requires a
generic provider to be added by configuration alone, and REQ-104 already
defines the pool as an environment variable). Rejected: requiring generic
providers to adopt the slug-derived name (breaks existing user configuration
and REQ-014's no-source-change promise); a per-provider `pool_env` config key
(a new validated field for a naming convention). The generated
`skills/infobroker/references/provider-auth.md` is derived from `config.json`
and carries no pool-name convention, so this decision, not that file, is the
record.

### D-096: Legacy Claim-Source Retrieval Times (2026.11.10)

A claim-source retrieval time now lives inside the sealed edge payload (REQ-109);
the clear `claim_sources.retrieved_at` column keeps an empty placeholder, so the
schema and the store format do not change. A store that was already encrypted by
an earlier build can still hold the old clear value for a claim until that claim
is re-verified or a key transition runs, because the transition is the only
rewrite path: `resealAll` deletes and re-inserts every edge row, carries the
legacy value into the payload, and blanks the column inside the event that
transition already reports. Rationale: an init-time rewrite would be an
unprompted store upgrade — REQ-108 requires such an upgrade to preserve a
recoverable artifact and report a status event — and it would need its own
marker to avoid re-running on every open, while the transition path already has
both properties. Remediation for an affected store:
`manage_kb (action: encryption, operation: rekey)` with a fresh key file, or
disable and re-enable encryption. Rejected: lazy re-sealing on read (REQ-060h
defines the claims action as read-only); a second sealed column (two copies of
one value diverge); dropping the column (a table rebuild and a format change).
Consequence: the finding is closed for new writes and for every transition, and
this decision is the record of the residual for a store that is never
transitioned.

### D-090: Scope Non-Goals Are Gate-Checked (2026.11.07)

The open-web scope boundary lived in D-061's prose with a paraphrase on
`ROADMAP.md`, and no gate read either: an empty section, a stale decision
reference, or a pasted copy all passed. The list now lives in a machine-read
`## Scope Non-goals` block in this file, following the `### D-135: Direction Yields to the Deferred Choice (2026-11-16)

REQ-020a mandated classification and REQ-131 mandated offering the choice when a
request was ambiguous. Both were normative and neither yielded, which is why the
branch was never built. REQ-020a now classifies "unless REQ-131 defers the
request for a choice", and REQ-131 owns the trigger: two task types above the
floor in an equal-support tie whose usable dispatch chains differ. A clear
winner, a tie between types on one chain, and an explicit `task_type` all
classify normally. The deferred response reports the task type as undetermined
and names no serving provider, because no search ran.

### D-136: A Report Ingest Carries a Receipt and a Grade (2026-11-16)

`receipt` was optional, so the knowledge base archived reports whose claims and
sources were never recorded and REQ-110 applied only to callers who opted in.
A report ingested into the knowledge base now requires a receipt; a disk-only
ingest is unchanged, since there is no stored receipt to verify. REQ-134 grades
the receipt deterministically: a structural result naming failed checks, and a
grounding score equal to the share of claims backed by a stored document rather
than a supplied snippet. A receipt with no stored source is *ungraded* (null),
not ungrounded (0), and the grade never gates the ingest.

### D-137: Requirement Quality Is Measured, Not Asserted (2026-11-16)

Two of the four §1 measurements could not fail: the retrieval corpus pinned MRR
and recall at 1, and direction had no corpus. Retrieval grows to twenty cases
with non-degenerate ordering, and REQ-135 adds an authored corpus of
underspecified queries scored through the live classifier and ambiguity rule.
The corpus is authored rather than fitted — a case expects an offer because the
query carries two requirements, not because the implementation ties — so a
disagreement is a finding, not a fixture to edit. The retrieval baseline refresh
and its reason live in the commit that changed it.

### D-139: A Headline Is Not Content, and a Snippet Is Not a Document (2026-11-16)

Cross-provider reconciliation judged a pair on title plus snippet, so a syndicated
copy with a reworded headline scored below the threshold and survived: the title
vetoed byte-identical content, and the processing benchmark measured 0.667 recall.
REQ-020j adds a second basis — the snippet comparison — and guards it twice. It
requires identical sets of identifying names, dates and numbers on both sides, the
rule REQ-072 already applies to ingest, with both-empty abstaining so similarity
alone decides; and it refuses a snippet shorter than eight tokens, because a
shared "Click to read the full story" is boilerplate, not content. The full-text
branch is left byte-for-byte unchanged. That keeps the change surgical and leaves
one pre-existing precision path open, recorded as a residual rather than claimed
closed. The sub-REQ route was chosen over extending REQ-020g because that body
already carries six SHALL clauses and one logical contract.

Precision keeps a 0.05 floor margin while recall and the collapse total are pinned
at the measured 1.000: the admitted residual class is a long shared boilerplate
body with no identifying values on either side, so pinning precision at 1.000
would make the first case that exercises it a gate failure rather than a measured
bound. Rejected: weighting the title (measured to lower duplicate similarity from
0.773 to 0.498 at double weight), lowering the threshold to 0.75 (reaches 1.000 on
the corpus but collapses the differing-figures pair, precision 0.917), snippet-only
similarity (loses title-only matches), and grouping on `original_source` — that
field has three producer paths, none promising a document-identifying URL, so a
feed or section URL would merge unrelated results. Origin grouping is scheduled on
`ROADMAP.md`.

### D-138: Three Measurement Gaps Closed by Measuring, Not Asserting (2026-11-16)

Recall@5 was arithmetically pinned at 1 because 19 of 20 retrieval cases
returned five results or fewer; the corpus now carries wide cases so the metric
can fall, and the suite asserts `raw.mean_recall < reconciled.mean_recall` rather
than manufacturing a failure in the fixture. REQ-123's caveat denied the metric
it implemented; the claim is now precise in the fixture note, its README, the
parity table and the REQ — documented truth measures whether the ladder is
ordered against settled fact, and an `observed` label remains the precondition
for the stronger claim. Processing gained REQ-136: a committed corpus scoring
dedup recall, dedup precision and the collapse total derived from the reconciler,
with the floor travelling with the corpus. Its first run measured 0.667 recall —
reheadlined syndication is not collapsed — which is a finding the corpus now
holds open rather than a defect hidden.

## Spec Waivers` pattern,
and `npm run check-non-goals` fails when the block is missing or empty, an entry
cites an ID that is not a `### D-NNN:` heading, a category repeats, or the
roadmap section stops being a pointer of at most two lines naming `DECISIONS.md`
and the block. The gate checks list integrity and pointer binding, not capability
absence: a forbidden capability built inside an allowed provider still passes,
which is a recorded residual. Rejected: keeping only a roadmap-shape check (it
never read the list, so a deleted entry stayed green), a provider-registry
category taxonomy (the 27 providers have no category field, so it needs new
metadata and 27 edits, and still cannot see a capability added inside an allowed
provider), and a token scan of provider and document surfaces (false-positives
on the report template's "Assumptions & Attack Surface" heading and `url-guard`'s
DNS discussion; deferred, not wired).

### D-089: Split Commit Series Rewinds Version Stamps (2026.11.07)

The pre-commit hook runs `version-sync`, which fails unless `package.json`,
`package-lock.json`, `server.json`, `src/index.ts`, `AGENTS.md`, the CHANGELOG
top entry, the spec version, and the README spec reference all agree. Every
pipeline run bumps the version, so those artifacts cannot be spread across
different commits: a path-bucket split without further work produces commits
the hook refuses. Decision: `split_commit_series` snapshots the stamps and the
new CHANGELOG entry, rewinds the working tree to the pre-run version, commits
one concern per commit, then restores and commits the release. Each commit is
therefore a fully consistent tree, not just the last one. Rejected:
`--no-verify` (also bypasses `commit-msg`), an env-var skip inside the hook
(leaves intermediate commits failing `validate-spec` and `validate-readme`),
and not splitting when a version bump occurred (every run bumps, so it would
never split).

### D-088: Diff-Scoped Review with Rotating Shards (2026.11.06)

The read-through read `infobroker.md` end to end on every run: 617 of the
pipeline's roughly 1,400 AI seconds, spent mostly re-reading unchanged prose.
Atomic commits now make the change set legible, so the default review is the
diff since the last release tag plus every REQ that references a changed tool,
file, flag, or provider, followed by one rotating spec shard as a drift pass.
Six shards keyed to section anchors cover the whole file every six releases.
The cursor is the newest `(review S3/6)` marker in a pipeline commit subject, so
no state file is needed, and `(deep review)` resets the rotation to the first
shard. `--deep-review` reads the whole spec in one pass and is rejected
together with `--no-ai`, which has no backend. Rejected: the whole-spec pass
every run (617s of re-reading), a periodic full pass (a ten-minute spike every
fifth release), parallel shards (several summaries must merge into the one
count gate), and automatic `--no-ai` (review stays on by default).

### D-086: CalVer Is Normalized on Publish (2026.11.06)

`npm view infobroker versions` returns `2026.11.4`, not the `2026.11.04` stored
in `package.json`: npm strips the leading zero from each numeric segment, the
same transform `normalizeSemver` already applies to `server.json`. The registry
accepts the version, so publishing is not blocked, but the published identity
never equals the repository identity and `v2026.11.04` names a tag whose
registry version is `2026.11.4`. Strict SemVer 2.0.0 forbids leading zeros, so
any tool comparing `package.json` to the registry sees a mismatch. Decision: do
not change versioning inside the release-routine plan, because it touches
`today()`, the CHANGELOG header regex, and every historical entry; schedule the
normalization on `ROADMAP.md` instead. Rejected: leaving it unrecorded (the
mismatch was previously invisible), and normalizing only `server.json` (already
done, which is why the mismatch looked handled).

### D-087: Release-Loop Baseline (2026.11.06)

The numbers the release-routine plan is measured against, before its restructure
lands: 0.46 pushes/day, commit-to-push lead time median 14.9h and p90 347h,
median 2 commits per push (max 97), 41 of 52 pipeline commits followed by another
within 48h, 32 commits unpushed, and roughly 30 percent of in-session time spent
on the pipeline and gates. `npm run metrics` reproduces the first four from the
origin reflog; `npm run status` reports the unpushed count and age. The next
review compares against this line rather than relying on recall.

### D-085: LLM Steps Never Publish (2026.11.06)

The push pipeline ran four LLM steps (read-through, sync, changelog, README)
that rewrote tracked files, then staged the whole tree and published it. What
shipped was therefore not the tree the deterministic gates had tested, and a
failing gate fed another LLM repair that rewrote more of it: 50 of 239 commits
touched the pipeline and 40 of those had a follow-up within 48 hours. The
release path is now split. `npm run prep` (`--no-commit`) runs the AI steps and
stops with a reviewable diff, which the session loop reviews and commits.
`npm run release` (`--no-ai`) skips all four AI steps and the AI scan, requires
a clean tree whose version and CHANGELOG already agree, then runs auth, the
deterministic scan, the full gate suite, the commit, the tag, and the push, with
no `opencode` dependency. A deterministic release publishes exactly the reviewed
tree. The entry point is `prep`, not `prepare`, because `prepare` is an npm
lifecycle hook that would run the pipeline on every `npm install`. Rejected:
keeping the AI steps in the publish path (unreviewable diffs and a self-repair
loop at release time); naming the command `prepare` (lifecycle hijack); dropping
the AI review entirely (it still catches what the deterministic gates cannot,
just not during publish).

### D-084: Provider Rate Limits and Privacy-Chain Ordering (CF-1, CF-2, CF-9, CF-10; 2026.11.06)

Stack Exchange's `per_second: 0.003` was a scraped "one call per five minutes"
guess, but the throttle is per-provider and serialized, so a second `code`
query queued ~333 s instead of advancing the chain. The shipped limit is now the
documented unauth allowance (`per_day: 300`, §A.3) plus ordinary 1 s spacing.
Throttling still reads only `per_second` and quota only `per_day`/`per_month`
(REQ-030, REQ-033), so a daily cap cannot become a stall, and
`src/shipped-config.test.ts` bounds every shipped implied interval at 60 s so the
failure cannot return silently. A keyed install gets 10,000 calls/day from the
API, so it raises `per_day` in `config.local.json` rather than overriding the
shipped baseline. Rejected: keeping the scraped interval (one provider stalls the
whole chain for minutes), deleting the limit (loses the spacing and the quota
signal the fallback path reads), and disabling the provider (drops the keyless
`code` primary).

`privacy_critical` now runs SearXNG → Mojeek → DuckDuckGo: a self-hosted
instance means only the operator sees the query, Mojeek runs an independent
index, and DuckDuckGo resells and forwards upstream. SearXNG stays disabled by
default and `getDispatchChain` drops it until `INFOBROKER_SEARXNG_URL` is set
(REQ-031), so an unconfigured install starts at Mojeek rather than failing on a
leading entry. Rejected: leaving DuckDuckGo first, the only shipped chain member
that resells.

The `academic` and `news` chains are unchanged; `config-tune.md` records their
rationale (CF-9, CF-10): academic leads with Semantic Scholar's cross-publisher
coverage and citation graph, then arXiv preprints, then the keyless metadata
indexes ordered broadest to most specialised; news leads with DuckDuckGo's fresh
index and snippets, then GDELT's lagged, headline-only global coverage, then
tech-scoped Hacker News. The roadmap item asks for the rationale rather than a
reorder; changing either order would be a separate, benchmark-backed decision.

### D-082: Strict Provider Keys (CF-3, CR-19; 2026.11.06)

Configuration validation rejects an unknown provider key instead of ignoring it,
and the README and troubleshooting reference state the consequence: one typo
invalidates the whole user layer, which then falls back to shipped defaults with
an error notice. Warn-and-ignore was rejected because a silently dropped key
yields a provider running on defaults the user did not choose (wrong priority,
rate limit, or mapping), which is harder to diagnose than a refused layer. The
error names the key, and the fix stays in `config.local.json`; the server never
rewrites the file.

### D-083: Domain Blocklist Scope (CF-7, SR-1; 2026.11.06)

The `source_quality.blocklist` applies to results returned by `search_web`,
including a knowledge-base recall used to answer a search — a cached copy must
not resurrect a blocked host — and does not apply to `fetch_page` or
`verify_claims`. The blocklist is a search-result policy, not a content-access
policy: a caller that names a URL explicitly or asks for a claim to be checked
may still need that source. REQ-020h states the scope, and README documents it.

### D-081: Roadmap Holds Scheduled Work; Standing Facts Are Decisions (2026.11.06)

`ROADMAP.md` holds scheduled work: a `## <title>` section needs an action a
maintainer can take and a `**Trigger:**` line naming what starts it or closes
it. Standing facts — accepted advisories, by-design limitations, and the
open-web non-goals — are decisions, not work, so they live here and a review
cites the decision instead of filing a roadmap item. The rule follows a review
that found two non-items ("Dependency advisories", "Knowledge base" streaming
LSA) plus a duplicate copy of the D-061 non-goal list occupying the file, which
meant the roadmap could never read as burned down. Alternatives rejected:
keeping informational notes on the roadmap behind a status label (the P1/P3
distinction stays unreadable to the next review); moving them to `README.md`
(the word budget and `validate-readme` make it a poor home for state that moves
with every `npm audit`); leaving the rule declarative (the drift already
happened twice, so `scripts/check-roadmap.ts` enforces the section shape and the
`**Trigger:**` line deterministically). D-061's non-goal list remains
authoritative; `ROADMAP.md` carries a one-line pointer to it.

### D-080: Dependency Advisories — Fix the Moderate, Accept the Four Low (2026.11.06)

`npm audit` reports five advisories. The moderate one (`@hono/node-server`
`serveStatic` double-decode, vulnerable `1.19.10 - 2.1.2`) is fixed by a
lockfile-only update to `2.1.6`, which stays inside the MCP SDK's
`^1.19.9 || ^2.0.5` range and needs no `package.json` change. The four low
advisories are one upstream chain — `markdownlint-cli` (`>=0.44.0`, including
the current `0.50.0`) → `markdownlint` → `micromark-extension-math` → `katex`
(`0.11.0 - 0.18.1`) — so no published `markdownlint-cli` is clean and no
maintainer action closes them; they are accepted, and the audit gate fails only
at high/critical so `npm run check` stays green. Alternatives rejected:
`npm audit fix --force`, which downgrades `markdownlint-cli` to `0.43.0` (a
semver-major downgrade of a lint tool to silence a low); an npm `overrides`
entry forcing `katex` `0.19.1`, a transitive major bump under a package that
pins `0.16` and is exercised by `npm run lint:md`; and keeping the item on
`ROADMAP.md`, where the note had also gone stale by claiming `markdownlint-cli`
was no longer flagged. Revisit when `markdownlint` ships a `katex`-clean
`micromark-extension-math`.

### D-079: User-Defined Provider Hardening (2026.11.06)

A `generic_http` entry that reuses a built-in provider slug is rejected rather
than preferred over the registered module: the registry identity would
otherwise be ambiguous, and a user re-pointing a built-in engine for privacy
was silently sending queries to the original backend. The registered slug list
lives in a dependency-free module so configuration validation can use it
without importing the provider modules, which import the config loader.

`auth_env` now sends its value as a bearer token for generic providers instead
of being accepted and ignored. `dispatch_append` was chosen over making
`dispatch` arrays merge by default: the existing wholesale-replace semantics
are documented and relied on by user layers, so appending is opt-in and
idempotent, placing user slugs after the shipped chain. Unknown provider keys
are rejected because a typo such as `result_path` previously produced an empty
provider at runtime with an opaque mapping error. Generic capabilities are
limited to `web_search` and search task types because the shared backend does
not implement `suggest` or `content_fetch`.

`health_endpoint` exists because the fallback health probe is a real search
query, which spends metered API credits. Scholarly `field_map` keys and
array/number leaves reuse the normalizer's existing additive metadata path.
`retry.ts` treats all 5xx as retryable; a generic provider previously threw a
`RetryableError` for them even though only 429/503 were retried. (REQ-010,
REQ-014, REQ-037)

### D-078: KB Blend, Collection Recall, and Report Source Links (2026.11.06)

The knowledge-base memory item resolves three session-observed failures.
`fresh` becomes a three-state mode: `false` keeps KB-first sufficiency, `true`
skips recall, and `"blend"` returns cached results beside a fresh external
search. On a URL duplicate the external result wins because it is fresher; the
displaced cached row is counted rather than silently dropped, and a blend
whose external tier fails still returns the cached work instead of an error.
`collection` scopes recall to a named collection and is ignored when recall is
skipped. Deep and research requests bypass recall as before, because they must
read pages.

Report-to-source links live in the existing encrypted receipt manifest rather
than a new table. A `report_sources` table would duplicate the encrypted
receipt and add a table to the reseal and migration surface; parsing the report
body would lose the document-versus-snippet hash basis. `manifest.sources` is
the deduplicated, URL-sorted union of report-level and claim-level sources, so
`get` can return the link and `verify_report` can verify it separately from
the per-claim edges. A manifest written before the field existed remains
verifiable. Report ingest now returns `meta.report_id`, which the skill's ARCHIVE
step gates the completion token on.

### D-077: Brave Search Removed from the Reference Server (2026.11.06)

D-075 shipped Brave enabled as the general-web redundancy target. That is
reversed: Brave is removed from the provider registry, `config.json`, the
dispatch chains, the spec, and the client references. The Brave Search API
Terms of Use (last updated 1 Sep 2026, §2 "Use Restrictions") forbid the
customer to "store, cache, or create a database of Search Results, in whole or
in part, other than transient storage required for operation." Infobroker's
knowledge base persists provider results in SQLite (`kb.auto_index: true`, the
`stable` freshness tier never expires) and re-serves them through KB-first
recall, which is a persistent database of Search Results rather than transient
storage; clause (xiii) also restricts using results to evaluate or benchmark AI
services, which the Lab and benchmark lanes do. Brave sells storage rights only
on its Data for AI plan. Rather than ship a default provider whose licensed use
depends on disabling the KB, the reference server drops Brave entirely; a
deployment that buys storage rights can add it back through the configuration
layer without a source change. `general_web` and `news` now begin at
DuckDuckGo, and `semantic` begins at Exa. No keyed provider ships enabled, so
the REQ-031 auth-filter test moved to a synthetic configuration fixture.

### D-076: Structured Tool Output with a Shared Envelope Schema (2026.11.06)

Every tool now registers a `z.looseObject` output schema (converted to JSON
Schema for `tools/list`) and returns the same `[OK]`/`[ERROR]` envelope as
`structuredContent` beside the text. The MCP SDK validates `structuredContent`
against the declared schema, so a plain JSON Schema object was rejected: the
SDK's `normalizeObjectSchema` only recognises Zod schemas, and a plain object
fails at validation time. One shared schema covers all seven tools rather than
seven bespoke schemas, because REQ-001 already defines the envelope as the
common contract; per-tool fields travel under the permissive object. Errors
stay non-`isError` text so clients keep branching on `status`/`code`, and the
schema marks `error` optional so both statuses validate. A finalizer parses the
text envelope and attaches it, so a handler that returns unexpected non-JSON
text still yields a minimal object instead of failing output validation.

Raw fetch mode is `raw: true`, not `format: "text"`, because `manage_kb`
already uses `format` for the disk file format; two meanings for one parameter
name invite confusion. Raw mode is limited to a single URL without crawl or
extract and returns `invalid_input` otherwise rather than silently ignoring
the flag. `match_quality` is a deterministic band over the existing top passage
score (strong >= 0.5, moderate >= 0.25, weak > 0, none otherwise), not an LLM
judgement, so it stays testable and cheap. Observed fixture top scores (0.04,
0.13, 0.18, 0.60, 0.69, 0.73) separate cleanly under those thresholds. Batch
per-input metadata gained `url` and `passages` beside the existing provider,
status, and truncation fields; `search_web` and `fetch_page` inherit the same
shape through the shared `mergeItems`.

Notice injection now pretty-prints the rewritten envelope instead of
serialising it compactly, which removes the long-single-line class the essay
session hit when a notice was present.

### D-075: Keyed General-Web Redundancy and Cooldown-Derived Retry Hints (2026.11.06)

Brave now ships `enabled: true` in `config.json`. D-005 required a keyed
provider to be both credentialed and manually enabled, which predates the
tier-aware auth filter in `getDispatchChain`: a `keyed_http` provider whose
`auth_env` is unset is already excluded from every chain. The `enabled: false`
default was therefore redundant for keyed providers, and it meant an operator
who followed the README and exported `INFOBROKER_BRAVE_API_KEY` still got
DuckDuckGo plus three small-web engines — one general index, not two. Brave is
the general-web redundancy target, so only Brave changes state; Exa, Tavily,
and Yep stay disabled because enabling them widens the news, semantic,
synthesis, and corroboration chains in one step, which is a separate decision.
Keyless installs see no behavioral change: the auth filter drops Brave before
any dispatch. The alternative — enabling Brave only in the user configuration
layer — fixes one install and leaves the defect for every keyed install; a new
keyless general engine was rejected because scraping another general index
carries the same anti-bot fragility already recorded as risk F2.

`retry_after_ms` is the server's own cooldown remaining, not a provider
`Retry-After` header. The value is derived from active cooldowns across the
attempted chain rather than from the `rateLimited` flag, so a bot-challenge
cooldown (which REQ-038 treats as cooldown-worthy but is not an HTTP 429)
still reports a non-zero value. It is omitted, never `0`, when nothing is
cooling down. Parsing provider headers was rejected: provider support is
inconsistent, and the cooldown is the state the server actually enforces.

Every provider-attributable error remediation now names
`inspect_providers action=health` through one helper, so the hint cannot drift
between call sites. The shared batch seam (`settleBatch`) converts a thrown
item into a per-input error envelope; `mergeItems` already merged partial
provider failures, and `Promise.all` was the remaining way for one element to
discard its siblings.

### D-073: Batch Claim Verification with Advisory Modality (2026.11.05)

`verify_claims` could only take one query string, which it split on
"and"/"but" — so a caller with several independent claims either got corrupted
claim text or had to make one call per claim, multiplying the per-invocation
HTTP budget the spec caps. The tool now accepts `claims` as a list, seeded
verbatim, and returns one finding per claim in caller order with `claim_index`.
A batch is one corroboration run: searches, iterations, and the
`max_http_calls` budget are shared, so per-invocation cost stays bounded.
A claim with no attributed source is retained as `unverified` in batch mode
(it is the row the draft checker needs) but still dropped in single-query mode,
which preserves every existing caller's output. The batch "claim list" is the
`findings` array itself rather than a second parallel structure: duplicating
claim/verdict/confidence/sources would double the payload and let REQ-004
truncation split a record.

Each attributed source now carries a `span` (`{start,end,text}`) locating the
sentence in the stored snippet that supports the claim, and an advisory
`modality` (`asserted`/`reported`/`speculative`) read from a pure lexicon
module. Modality is deliberately non-scoring: folding it into the confidence
ladder would contradict REQ-026a's authority weighting and change every
existing score. The report gate is mechanical instead of heuristic — a claim
that declares a non-asserted modality must carry an `attribution` phrase that
appears in the body, so a hedged source cannot be upgraded to flat assertion
without a visible failure. Span and modality are not persisted in the claim
ledger: they are derived, advisory data, and extending `ClaimSourceEdge` would
force a migration of the sealed record for no analytic gain.

The skill's existing `REDRAFT-CHECK` phase absorbed the FACT-CHECK DRAFT
procedure rather than gaining a new phase, because the canonical pipeline
order is order-enforced by `validate-spec` and REQ-120; a second phase would
break both for no benefit.

Alternatives rejected: one `corroborate()` call per claim (multiplies the
SR-008 budget by the batch size); `query: string | string[]` (weak schema and
a poor tool description for TDQS); always retaining unsourced claims (changes
single-claim output); an LLM/heuristic "reads too flat" report check
(false-positive prone, not verifiable as a G3 gate); persisting span/modality
in the ledger (schema migration for advisory data).

### D-074: Operational Records, Research Passages, and Source-Quality Ordering (2026.11.05)

Per-call observability is a diagnostic stream by default, not a file:
`output.call_log` accepts `stderr`, `file`, or `off`, and the shipped default
is `stderr`. The MCP server already writes startup and state diagnostics there,
clients capture it, and a default file sink would append on every call for
every install (and during tests). The file sink remains available and is
owner-only (0600) with a single-generation rotation at
`output.call_log_max_bytes`. Records are fixed-shape JSON lines with a
sanitized tool/provider name, an outcome, and elapsed milliseconds; they never
carry the query, URL, snippet, or credentials, so the log can be shared when
diagnosing a session. HTTP transport records (`kind: http`) and dispatch
outcome records (`kind: provider`) are separate: one attempt can make several
HTTP requests because of retries, and counting both as "calls" would hide that.
The session summary lives in `inspect_providers action=spec` rather than a new
action or tool, because that action already reports uptime, request count, and
tool metrics; adding a surface would churn TDQS, intent citations, and the
harness for no user gain.

Passage defaults move from 100/5 to 250/6 words globally rather than gaining a
separate research profile. The essay session used `fetch_page(question=…)`
directly, so a deep/research-only knob would have left the observed path
unchanged. The per-call `passage_size` and `max_passages` parameters still
override for Q&A. The 500-word option was rejected as too costly for ordinary
question mode.

DuckDuckGo moves to 0.25 requests/second with 800 ms of jitter. Jitter alone
does not lower the sustained rate that produced the six-query `rate_limited`
burst; a fixed 0.33/s cadence did. Lowering to 0.20/s was rejected because a
five-query batch would exceed the practical client wait before retries. The
tuning is a measured-once setting, not a guarantee: the build records whether
a live burst still trips the limit and lowers `per_second` if it does.

Source quality is a small, configurable ranking term plus a blocklist, not a
built-in reputation list. Defaults reward `.gov`/`.mil`/`.edu`/`.int` hosts;
trusted and low-quality domains ship empty so an operator supplies judgement
rather than inheriting a list that rots. The default weight (0.15) keeps
relevance dominant and `0` restores pure semantic order. Quality is folded
into the existing single `reconcileResults` embedding pass; a post-reconcile
re-sort would repeat the embedding work and could separate a representative
from its duplicate group. The blocklist is exempted in REQ-020g's count
guarantee by cross-reference, because removing a blocked host intentionally
reduces the count.

### D-072: Citation Aggregation Through the Provider Layer (2026.11.05)

`get_citations` had always called two bespoke clients (arXiv and Semantic
Scholar) and returned a bare array, so a failed chain looked identical to a
genuine zero-result answer and the scholarly providers already configured for
`search_web` were invisible to citations. The tool now walks the `academic`
dispatch chain and calls each provider's own `search()` implementation,
converting normalized results into citations. This keeps one HTTP/parse path
per provider, makes the OpenAlex enrichment required by the same roadmap item
shared by both tools, and produces per-provider status naturally.

Crossref was added as a keyless `free_http` academic provider at the tail of
the chain rather than as a citations-only fetch, because the roadmap named it
in the academic chain and `search_web` should answer scholarly queries without
a second direct call. The response envelope keeps `provider: "academic"` (a
chain, not a slug) and moves the real detail into `meta.providers`; the Arena
and existing clients already treat `"academic"` as the serving identity of an
aggregate. References dedupe by DOI (title plus year when absent), merging
missing fields onto the first, highest-priority provider's record.

Alternatives rejected: keeping bespoke per-source clients (duplicate parsers
that drift from the provider modules); stopping at the first provider with
enough references (defeats dedupe and cross-provider coverage); a
citations-only Crossref adapter (invisible to `search_web`, duplicate HTTP
path); changing `provider` to the first serving slug (breaks the published
contract and hides aggregation). Known limits: a work carrying a DOI on one
provider and no DOI on another dedupes only by title, and BibTeX keys can
still collide for distinct works sharing a first author and year.

### D-070: Push Requires Post-Commit Human Approval (2026.10.26)

The pipeline used to ask "Commit, push, and tag?" *before* any of those
happened, which conflated finishing the work with publishing it. The default
now runs every step, repairs bounded gate failures, commits locally, prints a
readiness report, and only then asks whether to publish. Declining keeps the
commit local and exits 0; `--yes` pre-approves for unattended runs; a
non-interactive run without `--yes` exits 1 rather than publishing or silently
skipping the push. Auto-repair is bounded (`PIPELINE_FIX_ATTEMPTS`, default 2)
because unbounded fixing can thrash the tree and would violate the review-loop
termination rule. The loop never resolves secrets, destructive git operations,
divergence forcing, or non-ancestor tags; those remain human decisions.
Bounded `--to` runs force both `--no-commit` and `--no-push` so a truncated
pipeline cannot publish; `--from` alone is also a testing run, and `--from`
with `--commit` may publish (D-071 covers the tag side). Alternatives
rejected: keeping the pre-commit confirmation (too early to review the
result), auto-pushing after a green run (no human gate on publication), and
unbounded repair (no termination guarantee). Verification:
`scripts/pipeline/pipeline-logic.test.ts`, `bash -n`, and the pipeline
rehearsal in a scratch clone.

### D-071: A Release Tag Never Changes Version (2026.11.04)

The 2026-11-04 release moved `v2026.10.28` onto a 2026.11.04 commit. The tag
block read a version snapshot taken before step 1, while the sync step bumps
the version mid-run, so the "stale tag" branch fired for a tag that belonged to
a different release. Three rules now hold. The release version is read from
`package.json` immediately before tagging, never from a start-of-run snapshot.
A tag is moved only when its own `package.json` reports the version being
released and it is an ancestor of HEAD; a tag carrying other code — or a tag
whose version cannot be read — is refused, and `--force-tag` is the explicit
human override. The tag's `package.json` is asserted against the release
version after creation, so a mislabelled tag fails the run instead of shipping.
Branch and tag travel in one push per remote. A mirror push failure is fatal
because npm and the MCP Registry publish from the mirror's CI. The decision
lives in `scripts/lib/release-policy.ts` so it is unit-tested; the pipeline
rehearses it against a scratch repo. Alternatives rejected: never moving a tag
(breaks same-CalVer multi-commit releases, where no version bump happens on a
non-behavior run) and always forcing (the defect this replaces).

### D-068: Encrypted-Compatible Knowledge Base Prefilter (REQ-108, REQ-060a; 2026.10.27)

The roadmap deferred a prefilter until SQLite search latency on the production
corpus exceeded 2× the legacy backend. `scripts/benchmark-kb-store.ts` measured
copies of the deployed corpus (50,806 chunks, 445 MB legacy JSON seed) with the
same chunk set in both backends. Median per-query p50 before the change:
JSON 367 ms, SQLite plaintext 2,748 ms (7.5×), SQLite encrypted 3,695 ms (10.1×).
The threshold was met, so the prefilter shipped: an in-process, capacity-bounded
Bloom signature over the nonzero buckets of each stored lexical embedding.
A shared bucket is necessary for a nonzero cosine dot, so a signature hit is a
sound candidate test for `signed-hash-tfidf`; LSA stays a full scan because its
vectors are dense. Signatures are never persisted, so encrypted stores need no
migration and no plaintext index. The signature map is capped at 16 MiB and
disables itself (full scan) above the cap.

After: SQLite plaintext 280 ms (9.9× faster than before), encrypted 345 ms
(10.8×), both below the legacy JSON p50 for the same queries, with identical
top-5 source/score signatures. Alternatives rejected: a plaintext FTS5 index
(leaks content at rest), persisted posting lists (data migration plus
content-proportional residency), and deterministic-encryption indexes (new
crypto construction and equality leakage). Verification:
`scripts/benchmark-kb-store.ts`; `src/kb-prefilter.test.ts`;
`src/kb-sqlite.test.ts`; `src/kb-encryption-sqlite.test.ts`.

While benchmarking, encrypted first-open migration was found to delete its own
legacy source before the archive rename: the temporary encrypted store removed
plaintext archives in the shared directory, so migration returned an error,
lost the recoverable archive, and reported "the legacy store is untouched."
`SqliteStoreOptions.protectedLegacyPath` now shields the migration source, the
migrated archive is removed explicitly once encryption is on, and encrypted
opens sweep any leftover plaintext archive. Covered by `src/kb-migrate.test.ts`
and `src/kb-sqlite.test.ts`.

### D-069: Remove the Legacy JSON Knowledge Base Backend (REQ-105, REQ-109, REQ-060h; 2026.10.27)

The one-release `kb.store_backend` escape hatch had served its purpose: the
default had been SQLite since 2026.10.20 and legacy stores migrate on first
open. Keeping the backend meant a second persistence path, a second encryption
format, JSON-format tests, and an `unsupported_backend` surface for claims and
receipts. The option, the in-memory store, the JSON read/write functions, and
the backend-specific tests are removed; `kb-migrate.ts` and
`scripts/migrate-kb.ts` stay so an existing `vector-store.json` still migrates
non-destructively, and the artifact predicates stay so a legacy store is still
recognized for the shipped-empty gate and for plaintext-archive cleanup.

The user layer is migrated explicitly: a registered removal drops
`kb.store_backend` with the usual backup, and state health reports
`config_key_removed` until it is applied. `config_version` moves to 2. There is
no backend rollback after this release: enabling encryption already removed
plaintext archives, and now no JSON backend exists to roll back to. Recovery is
the existing key backup, verify, and rekey path; a plaintext migration archive
is preserved only while encryption has never been enabled.

Alternatives rejected: keeping the JSON backend read-only (still two
serialization paths and a rollback claim), leaving the option as a silent no-op
(users would believe they were on JSON), and deleting the migration path (would
strand every pre-SQLite deployment). Verification: `npm run check`;
`src/kb-migrate.test.ts`, `src/kb-sqlite.test.ts`, `src/config-migrations.test.ts`,
and the config/state-health suites.

### D-067: Retrieval Benchmark Replays Committed Results (REQ-130; 2026.10.26)

The retrieval benchmark stores raw multi-provider results and grades, then runs
them through the real reconciliation path. Alternatives rejected: live network
runs (non-deterministic and outside `npm run check`) and a frozen output
snapshot (tautological — it would exercise no pipeline code). The floor is a
deterministic test over committed inputs, kept separate from the REQ-123
confidence-calibration gold set.

### D-066: Privacy Posture Is Generated, Not Prose (REQ-129; 2026.10.26)

Provider privacy posture is derived from tier, account requirements, and the
resale flag with explicit per-provider overrides, then generated into
`provider-privacy.md` and checked for staleness. Alternatives rejected:
hand-written prose (drifts from configuration) and runtime-only reporting (no
auditable artifact). Retention defaults to `unknown` rather than an implied
privacy guarantee.

### D-065: Unicode Tokenization Without a Model Bump (REQ-128; 2026.10.26)

The tokenizer normalizes to NFKC and keeps every Unicode letter/number, with
character bigrams for scripts that lack word separators. ASCII output is
character-for-character identical to the legacy tokenizer, so existing English
KB vectors stay comparable; non-Latin content improves on the next re-index.
Alternatives rejected: a new embedding model id (forces REQ-082 reconciliation
for no gain) and a third-party tokenizer (breaks the in-process, zero-dependency
invariant of REQ-103). Language-restricted searches prefer providers that
honor the language.

### D-064: Analysis Is a `search_web` Mode, Not a Tool (REQ-127; 2026.10.26)

Topic/entity extraction, result clustering, and timelines attach to
`search_web` under a boolean `analyze` mode, following the existing
`deep`/`research` pattern. Alternatives rejected: an eighth tool (forces TDQS,
intent-citation, README, §D, and AGENTS tool-table changes for a lightweight
feature) and a `manage_kb` action (wrong storage home). Analysis is computed
in-process from the results already returned.

### D-063: Monitoring and Export Stay Client-Side (REQ-125, REQ-126; 2026.10.26)

Monitoring is a bounded CLI run, not an in-server daemon: `monitor-watchlist`
selects due topics, calls the local MCP server over stdio, and writes one
claim-delta record per topic. Cron or CI owns the schedule. This keeps the MCP
server request-scoped and avoids a background process inside a client-managed
stdio transport. Report export is a deterministic post-processing step over a
validated Markdown report (HTML/JSON/CSV), not a second report format the
generator must maintain.

### D-061: Open-Web Scope Boundary (2026.10.26)

Infobroker remains an open-web search, analysis, and reporting tool. The
review that compared it with professional OSINT practice surfaced coverage
gaps (SOCMINT, infrastructure, corporate registries, sanctions/PEP, breach
data, media forensics), but the product does not compete there: dedicated
OSINT platforms do those jobs better. Those categories are recorded as
non-goals on `ROADMAP.md`, and the improvement work concentrates on trust in
what the server already collects — source independence, citation-grade
snapshots, calibration, and reporting. Alternatives rejected: build the
full-spectrum OSINT platform (scope and liability without a differentiation
advantage) and remove the intelligence-cycle framing entirely (loses the
analysis/reporting story the skills implement).

### D-062: Snapshots Reuse the Knowledge Base (REQ-122; 2026.10.26)

Citation-grade snapshots are stored as knowledge-base documents tagged
`source_type: "snapshot"` with an evergreen freshness tier, not in a new
SQLite table or a plaintext sidecar directory. The KB already provides
atomic writes, deduplication by source URL, optional at-rest encryption, and
the hashing `verify_report` uses, so a snapshot is immediately verifiable.
A sidecar would bypass encryption; a new table would add a schema migration
without adding capability. Snapshots remain bounded per finding and per
source and are skipped when the KB is unconfigured. Verification snapshots the
snippet it already holds; deep reading snapshots the page it already fetched.
This avoids adding an outbound request during corroboration and keeps the
tool's HTTP-call budget and offline contract fixtures intact.

Amendment 2026-10-28 (review remediation): the two snapshot kinds are kept
distinguishable rather than merged. A verification snippet is stored as
`source_type: "snippet_snapshot"` under the identity `<url>#snippet`, reports
`snapshot_basis: "snippet"`, and is gated by the content policy before storage;
a fetched document keeps the live URL, `source_type: "snapshot"`, and
`snapshot_basis: "document"`. `cachedDocument` ignores snippet snapshots so a
report receipt cannot upgrade an excerpt to document-grade verification. The
no-outbound-during-corroboration rule is unchanged: wiring a page fetch into
`verify_claims` was rejected as contradicting it. Snapshots are bounded by
UTF-8 bytes and report `snapshot_truncated` when clipped.

### D-060: State-Health Notices, Safe Startup, and Opt-In Update Discovery (REQ-079, REQ-105, REQ-111, REQ-112, REQ-113; 2026.10.22)

A stale user configuration was visible only on stderr at startup and in a
`reload_config` response, and an invalid merged layer made the server refuse
to start. External users could therefore miss a required migration or be
locked out after an update. The server now reports state health through
`inspect_providers` action `spec`, attaches a bounded top-level `notices`
array to successful responses only when something is actionable, and falls
back to shipped defaults without writing the user layer when that layer is
invalid. As amended by D-202 the fallback preserves valid stricter safety
settings over the shipped defaults rather than discarding all of them.
Automatic user-layer migration remains opt-in via
`state.auto_migrate_config`; it validates the merged result and writes a
backup before replacing the layer. An opt-in `state.update_check` compares the
build version with the published npm version, caches for a day, and never
downloads or applies an update. KB data needs no version marker here because
its schema changes are additive and the JSON store already migrates
automatically; a KB schema marker is deferred until a real KB migration
exists.

### D-059: Session-Log Findings — Claim-Seeded Corroboration and Fetch Cache (REQ-020, REQ-021g, REQ-026; 2026.10.22)

`verify_claims` previously keyed findings on the titles of whatever pages a
search returned, so the caller's proposition was never the unit of
verification and 48 of 50 findings across 13 logged calls were unverified at
confidence 0.3. Findings are now seeded from `extractClaims(query)` and each
source is attributed to its closest claim; result titles never become
findings. This preserves the response shape and the independence/authority
confidence rule while making "confirmed" mean the caller's claim was
corroborated. Alternatives rejected: renaming the tool (breaking, and hides
the defect) and ranking result titles against the query (still does not
verify the claim).

Search-result URLs are normalized to absolute http(s) at the normalizer
boundary. DuckDuckGo returns a scheme-less display URL, and deep reading
filtered on `^https?://`, so 27 logged deep calls read zero pages. The same
normalization repairs citations and KB URL keys.

`fetch_page` reads a fresh knowledge-base copy before an outbound call
(REQ-021g) because 64 same-session duplicate fetches were observed and the
tool only wrote to the KB. The cache is age-bounded and can be disabled;
stale entries fall through. `max_passages` defaults to 5 (was 1) because
question mode otherwise returned a single 100-word passage. Native-HTML
content is converted to text before ranking, fixing markup-polluted passages.

---

### D-058: Disk-Backed SQLite Knowledge Base (REQ-108; 2026.10.20)

The knowledge base parsed the entire `vector-store.json` (513 MB in the live
instance) into memory at startup, so heap use grew with stored chunk count and
repeated gate runs could exhaust a host. This moves the default store to
`node:sqlite` — built into Node 24, no dependency or native build — and streams
chunks for search/list/get/stats. Each row stores the chunk payload; when
encryption is enabled the payload, IDF/model state, and event messages are
sealed per row with AES-256-GCM, and a passphrase is stretched once at open
with a store salt. A legacy JSON store is migrated non-destructively on first
open and preserved as `vector-store.json.migrated-<timestamp>`; the JSON
backend remains as a one-release `store_backend` escape hatch. Migration is
non-destructive but `JSON.parse` of a 513 MB legacy store is a one-time ~1.5 GB
peak; OOM aborts before any write. Enabling encryption removes plaintext
archives, so rollback is available only if encryption has never been enabled.

Alternatives rejected: sharded JSON (search still loads all chunks);
`better-sqlite3`/SQLCipher (native dependency); memory-mapped binary (no built-in
mmap, high custom-format risk); keeping the single JSON store (does not fix the
finding). LSA remains an explicit exception: its SVD allocates O(n·v)/O(n·k),
so the bounded-heap contract covers the default signed-hash model; the roadmap
records a streaming LSA redesign.

---

### D-057: Routing Citation Integrity Gate (REQ-107; 2026.10.20)

The client routing surface had four hand-maintained intent/tool tables and no
gate tying them to the live schema; `validate-spec` checked only file presence.
This adds a citation gate that derives operations from the live `tools/list`
(action enums, boolean modes, and the `fetch_page (question)` string allowlist),
requires every operation to be cited at least once, and resolves every tool,
operation, and parameter citation. The four skill files use bare tool names;
`instructions/search-preferences.md` uses the `infobroker_*` prefix.

Alternatives rejected: an intent registry plus generated docs (too much surface
for seven tools and no demonstrated drift); a tool-name-only check (misses the
hidden operation surface); adding a grouping dimension to TDQS (the external
score stays untouched). The gate reports 114 citations with zero findings after
migration; the seeded-stale fixture proves it can fail.

Accepted risk: the deployed client exposes `infobroker_infobroker_*` and the
headless probe returned NO_SUCH_TOOL for `infobroker_search_web`. The user
explicitly authorized the single-prefix rewrite after seeing that evidence. The
gate validates the server's `tools/list`, not client namespace resolution.
Verification: `npm run check-intent-citations`, `npm run validate-spec`, and
`npm run check`.

### D-056: TDQS 1.2 Conformance Gate and Score-Improvement Pass (REQ-040, REQ-106; 2026.10.02)

The Glama TDQS audit (2026-09-30) scored the server A 4.8/5.0: `search_web` at
5.0 and the other six tools at 4.8, each losing only Conciseness (4/5) and
Parameter Semantics (4/5), plus a server-level Completeness of 4/5 ("config is
reloaded but never edited programmatically"). TDQS 1.2 is an LLM rubric, so
scores are not mechanically guaranteed (D-048); the prior remediation passes
were one-off editorial edits with no regression guard beyond REQ-092's static
check.

This pass does two things. First, it codifies the standard: REQ-106 requires
the deterministic layer of TDQS 1.2 (stages 1, 2, and 4 — context signals, hard
gates, and the shadow prefilter) and binds it to a new live-surface gate,
`scripts/check-tdqs.ts`, alongside the opt-in LLM rubric runner
`scripts/tdqs-rubric.ts`. `src/tdqs.ts` implements the spec's normative
required-subtree traversal, invocation cost, exact-integer `round1` arithmetic,
tier map, and server rollups. The gate fails on structural and
annotation-contradiction violations and reports shadow candidates and per-tool
signals; the six dimension scores remain LLM-judged and are deliberately out of
the deterministic gate.

Second, it acts on the feedback: the six 4.8 tools' descriptions were rewritten
to cut redundancy (Conciseness) and add parameter semantics, and `manage_kb`'s
orphaned `title`, `collection`, `source_type`, and `freshness_tier` parameters
were tied to their actions. `reload_config` gained a `patch` capability
(REQ-040) that deep-merges a partial configuration into the user layer with
unknown-key rejection, a recoverable backup, and validate-before-write — closing
the server Completeness gap while keeping the seven-tool surface (REQ-090/092).

Alternatives rejected: an in-repo LLM grader wired into `npm run check` (breaks
the offline/deterministic gate contract); a density byte-cap as a hard failure
(TDQS conciseness is relative to tool complexity, so a single cap would
false-positive on `manage_kb`'s 15 parameters — the signal is reported, not
gated); extracting all tool definitions into a shared module so the gate could
avoid spawning the server (a larger refactor of `index.ts` with no benefit over
the already-proven stdio surface); adding an eighth config-editing tool (breaks
the seven-tool surface). Score movement is LLM-judged: the deterministic gate
guarantees the preconditions, and Glama re-scores on its next sweep.

### D-055: Glama Maintenance-Grade Remediation — GitHub Releases and Community Profile (2026.09.16)

Glama's maintenance grade is a repository-health signal, not a code score: its
definition is commit activity, issue responsiveness, release frequency, and
community profile (the score table lists maintainers, response time, release
cycle, and releases over 12 months). The project scored C despite high commit
activity because the GitHub repository emitted none of the release signals:
zero GitHub Releases (CalVer git tags and npm versions do not count — every
A-rated peer has releases; every C-rated peer has none), zero issues and pull
requests ever, a single maintainer, and a 42% community profile. Glama also
returned no maintenance breakdown for the repository at all.

The remediation is distribution and governance, not server behavior: a
tag-triggered `release.yml` creates a GitHub Release for every `v*` tag pushed
to the mirror (idempotent, so a force-moved tag re-runs safely); the repository
gains `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, an issue-template chooser and bug
template, and a pull-request template; and the push pipeline now stages
`.github/`, which it previously omitted — it staged a fixed root-file list plus
four directories, so new workflow and template files would have been silently
dropped. Contributor-facing links point at the canonical git.gay repository,
since GitHub is a read-only mirror. No REQ is added: REQ-091 covers npm and
MCP-registry publication, and none of these files change the server contract.

Alternatives rejected: folding release creation into `publish.yml` (it runs
path-filtered on `main`, before the tag is pushed, so it cannot see the tag);
creating releases locally from `push-pipeline.sh` (adds a `gh` auth dependency
the pipeline deliberately avoids by delegating publication to CI); a
third-party release action (an extra action to pin and vet when `gh` is
preinstalled on runners); naming a personal Code of Conduct contact (the
maintainer declined to publish one, so the enforcement channel is the canonical
repository's private reporting route).

### D-054: Security Audit Remediation (REQ-021a, REQ-084, REQ-097, REQ-098, REQ-100, REQ-101, REQ-102; 2026.09.14)

A full-stack security audit (spec traceability, implementation controls,
adversarial probing, supply chain) found one demonstrated P0 and a cluster of
conformance gaps; all are fixed in-session.

- **SSRF deny-list completed** (REQ-021a). The guard missed the unspecified
  address (`0.0.0.0`, which connecting to reaches the local host on Linux),
  CGNAT, benchmarking, documentation, multicast, and reserved IPv4 ranges,
  and IPv4-mapped IPv6 (`::ffff:127.0.0.1`) — the latter reached a loopback
  server through `fetch_page`'s native path. The address predicate now
  delegates a mapped address's embedded IPv4 to the IPv4 check and blocks the
  IPv6 transition/documentation/discard forms. It remains a deny-list per
  D-047; the resolve-vs-connect residual is unchanged.
- **Encryption is an invariant, not a transition** (REQ-084). When encryption
  is enabled the store must never be plaintext: any start with no resolvable
  key now locks and refuses knowledge-base operations, not only the enabling
  transition, and `sealReportBytes` refuses rather than falling back to
  plaintext. Previously a reload with a plaintext store and a removed key
  wrote reports unencrypted while reporting the store "enabled".
- **Single-line, single-choke-point hardening**: audit detail has control
  characters collapsed (REQ-098); the content-policy matcher normalizes
  whitespace and zero-width characters (REQ-097); the error sanitizer redacts
  credential-shaped values (REQ-102).
- **The publish path carries the gate** (REQ-101): the workflow runs
  `npm run check` before publishing and pins its actions to commit SHAs; the
  local pre-push hook alone was bypassable. `vitest` and the transitive `hono`
  were updated to patched releases, taking `npm audit` to zero.

Alternatives rejected: an allow-list SSRF model (contradicts D-047 and needs a
maintained list), a new IP-range dependency (avoidable with node built-ins),
and a block-by-default content policy (breaks sensitive-topic research).

### D-053: Opt-In User-Config Migration with Drift Reporting (REQ-105; 2026.09.14)

The user configuration layer is deep-merged over the shipped default, so a
release that renames, moves, or removes a config key leaves the old entry in the
user's file, silently ignored. REQ-105 makes that drift observable and migratable
without the server ever rewriting user state on its own.

A top-level `config_version` stamps the shipped schema (`1` today). At load the
server compares the user layer against the shipped top-level key set and the
registered migration/deprecation registry and emits one stderr warning naming the
drift — it does not touch the file. Drift is also reported in every
`reload_config` response. The migration itself is opt-in: `reload_config` gains a
`migrate` parameter (default false) that copies the user layer to a timestamped
`*.bak-*` sibling at 0600, applies registered key relocations plus the version
stamp, and commits with an atomic temp+rename. Entries the schema does not
recognize are copied through untouched; the user layer version is validated
against the shipped version, and a layer newer than the server is rejected rather
than downgraded.

Alternatives rejected: **automatic migration at load** (writes a user-owned file
without consent and risks a half-migrated layer if the process dies), **a separate
migration tool** (grows the fixed seven-tool surface for a rare operation), and a
**sidecar overlay file** (a second user-state file to preserve and document, for
no gain). `applyConfigMigrations` is pure and tested with injected renames; the
registry ships with the live `kb.expiry` deprecation as its first entry, so the
transform path is exercised rather than dead. Lossy migrations (where the new
shape carries information the old one lacks) are reported for manual edit, never
auto-rewritten.

### D-052: Persistent Key-Pool Rotation (REQ-104; 2026.09.14)

Deferred from the competitive batch (D-043) because every keyed provider cached
its key at module scope. The pool is now env-only: `INFOBROKER_<PROVIDER>_API_KEYS`
(comma/whitespace separated) is preferred, falling back to the single
`INFOBROKER_<PROVIDER>_API_KEY` of REQ-011, so existing installs are unchanged.
`src/key-pool.ts` resolves the next available credential round-robin per call;
a 401/403 disables that credential for the session and a 429 cools it down
individually, so the next call rotates without an in-call retry loop (matching
REQ-104's "SHALL NOT retry that credential"). Selection state persists under
`$TMPDIR/infobroker/key-pool.json`, keyed by a non-reversible hash so no
credential material is written to disk; `inspect_providers` reports per-key
availability and reason only. The four keyed providers (Brave, Exa, Tavily,
Yep) dropped their module-scope caches in favour of per-call resolution.
Alternatives rejected: config-declared key lists (would change the config schema
and the generated auth reference for no user benefit — env pools cover the
free-tier multi-key case); in-call rotation loops (unnecessary given
session-disable semantics).

### D-051: Semantic Reconciliation with Explicit Contradiction Detection (REQ-026f, REQ-020g, REQ-020b/e; 2026.09.14)

The roadmap's semantic-retrieval items shipped on the REQ-103 embedding seam.
Corroboration groups paraphrased agreeing claims by embedding similarity
(replacing token Jaccard clustering, D-013) and cross-provider results collapse
by semantic near-duplication and order by relevance to the query (REQ-020g).
Critically, embedding similarity places a claim and its opposite close together
(they share topic), so agreement clustering alone would merge contradictions and
silently drop the `contested` verdict required by §8.1. An explicit conflict
check — negation polarity, a small antonym/direction pair table, and unequal
numeric/date values — keeps contradictory claims in separate perspectives
(REQ-026f). The lexical fallback still applies on tiny corpora, where LSA has no
co-occurrence to learn from.

### D-050: In-Process Embedding Seam, LSA, and the Rejected LSA Default (REQ-103; 2026.09.14)

REQ-103 is implemented with **no new dependencies**: `src/embed.ts` is a pure
TypeScript embedding seam holding two in-process models — `signed-hash-tfidf`
(the historical fixed-dimension lexical vectorizer, D-031) and `lsa` (latent
semantic analysis via a deterministic randomized SVD, which groups paraphrases
and synonyms through co-occurrence). `kb.embedding_model` selects the model and
is now read; an unknown reference degrades to the built-in model with an event
and `model_available: false` (F9), so non-KB operation is unaffected. Both the
knowledge base and passage retrieval route through the seam; the duplicated
hashed vectorizer in `rerank.ts` is gone. Transient consumers (passage ranking,
claim reconciliation, cross-provider collapse, query expansion, intent
classification) fit LSA per call over their small candidate set, where the cost
is bounded.

Setting LSA as the shipped KB default was rejected: on a populated store the KB
re-fits and re-embeds every chunk synchronously at startup, which blocked the
MCP `initialize` handshake past its timeout in the live tool-surface test
(measured, not hypothetical). The shipped default therefore remains
`signed-hash-tfidf`; `lsa` is opt-in, and the persisted model name triggers the
REQ-082 reconciliation on switch. A hosted embedding API remains rejected per
D-049 (content never leaves the process).

### D-049: Local In-Process Embedding Capability (REQ-103; 2026.09.14)

REQ-103 formalizes that knowledge-base and passage retrieval use an embedding
model that executes inside the server process, with content never transmitted
to a third party for embedding. The capability is now implemented: the
configured `embedding_model` selects the in-process model at knowledge-base
initialization, and an unavailable model reports degraded availability with a
remediation message (REQ-103).

A hosted embedding API was rejected: it would send knowledge-base content
off-box, contradicting the "privacy always" principle and the at-rest
encryption guarantee (REQ-084). The model posture is an English-first shipped
default with a configurable multilingual swap; the concrete model name is an
implementation detail recorded here rather than in REQ prose (SR-011).

This decision also recorded a gap that REQ-103 makes explicit: `embedding_model`
existed in the configuration schema without runtime wiring, and F9's
model-unavailable branch was unreachable (`modelAvailable` was a constant).
Both paths are now live: the knowledge base configures the model from
`embedding_model` at init, and model availability is tracked at runtime so the
F9 degraded branch fires.

### D-048: TDQS 5/5 Completion Pass (2026.09.11)

The 2026-09-09 Glama re-inspection (post v0.1.2) left three tools below 5/5
on the tool-definition quality audit (TDQS): `fetch_page` 4.0 (Behavior 1/5 —
its description said pages are "auto-indexed into the knowledge base" while
its `readOnlyHint` was `true`), `verify_claims` 4.3 (Conciseness 2/5, plus
unnamed KB write and vague response structure), and `get_citations` 4.9
(Conciseness 4/5 — a parameter clause restating the schema).

Three fixes close the gap. `fetch_page` now declares `readOnlyHint: false`,
because the tool does write state (the KB auto-index in `doFetchPage`); the
alternative of keeping `readOnlyHint: true` and rewording "auto-indexed" to
"cached" (mirroring `search_web`'s accepted phrasing) was rejected as
rubric-gaming that still left the annotation false. Its description also
gained the two edge cases the audit named as missing: anti-bot challenge
pages fall through to the next renderer, and unreachable URLs return an
`[ERROR]` envelope. `verify_claims` was rewritten compactly, made its KB
write explicit, and named its confirmed/contested/unverified response
structure and the `confidence_threshold` below-bar behavior. `get_citations`
dropped the schema-duplicated "(1–30, default 8)" clause while keeping the
cost coupling ("larger values take longer"). No REQ body changed: REQ-089/092
require declaring the four hints and disclosing consequences, and pinning a
hint's value would be an implementation detail, not a contract.

TDQS is an LLM-rubric audit, not a deterministic gate, so 5/5 is not
mechanically guaranteed; the pass aligns each description with the rubric's
stated dimensions and relies on Glama re-scoring after the next inspection.

### D-047: OWASP Security Baseline, Content Policy, and Spec-Quality Pass (2026.09.06)

A spec-review baseline (8 dimensions) and a threat-modeling pass surfaced two
demonstrated gaps: the server auto-ingests unfiltered web content into a
persistent KB that is later recalled into answers (a data-protection exposure
for professional/educational audiences), and security detail was thin at the
edges (no audit trail, no tool-surface file confinement, no persisted-state
integrity, no documented security model). OWASP is adopted as the baseline —
Top 10:2025 and LLM Top 10:2025 mapped in a new §E appendix, every category
to a controlling REQ or a named residual risk (REQ-096, G3-verified).

Design decisions:

- **Content policy default is `flag`, not `off` or `block`** (REQ-097).
  `flag` returns flagged content to the caller (legitimate research on
  sensitive topics still works) but never stores it; `block` is the
  opt-in strictest mode; `off` preserves legacy behavior. The built-in
  assessment is zero-dependency (pattern categories), with an optional
  external assessor whose failure falls back to the built-in. Assessment
  sits at the storage boundary (auto-index choke point) plus the return
  boundary of the content-returning tools.
- **Key confinement applies to the tool surface, not configuration**
  (REQ-099). `kb.encryption.key_file` is operator-owned and unrestricted;
  only caller-supplied `key_file` tool parameters are confined to the keys
  directory, so existing configs keep working while a compromised client
  cannot exfiltrate key material to an arbitrary path.
- **SSRF resolution is a deny-list refinement, not an allow-list** (REQ-021a
  alignment). Hostnames are resolved and every resolved address is validated
  per hop and per request; the residual resolve-vs-connect TOCTOU is a named
  residual risk in §E because the transport exposes no connected address.
- **REQ-096/101 are gate-level, not runtime, REQs**: 096 is a meta-REQ
  (like REQ-077/078), 101 is an artifact REQ (like REQ-091), so neither
  needs a source-file citation; the gate enforces both.

Alternatives rejected: ASVS 5.0 as a full L1 requirement manifest (heavy,
no demonstrated gap beyond the mapped categories); a block-by-default
content policy (breaks sensitive-topic research); DNS pinning (not possible
with the current transport).
Resolved findings: SR-1..SR-10 from the spec-review baseline.

Glama's tool-definition quality audit (TDQS) scored the server 4.6/5 with a
4.3 minimum (`get_citations`) after the D-038 rework. The remaining gaps
were one server-level dimension — naming consistency, where `web_search`
was the single tool breaking the verb-noun pattern — and description
dimensions across six tools: parameter semantics (baseline 3/5 when the
description restates schema facts), behavioral disclosure (error scenarios,
rate limits, live-probe side effects), conciseness (density), completeness
(response shape per action), and usage guidance (alternative tools named as
bare slugs instead of exact `infobroker_`-prefixed names).

`web_search` was renamed to `search_web`, completing verb-noun naming across
the surface; the capability token `web_search` (provider `capabilities`,
`duckduckgo_web_search`, authority weights) is a separate vocabulary and is
unchanged. Tool descriptions were rewritten to state parameter semantics
beyond the schema, disclose error/rate-limit behavior, name alternatives by
exact tool name, and (for `manage_kb`) specify the response shape per
action. The alternative-tool gates in `scripts/validate-spec.ts` and
`src/tool-surface.test.ts` now accept the prefixed form.

Alternatives rejected: keeping `web_search` (accepts a 4/5 naming-consistency
ceiling); keeping slug names in descriptions (the audit explicitly warned
that bare slugs "could cause an agent to look for a nonexistent tool").

### D-045: README Spec-Reconciliation Gate and Feature-Taxonomy Check (2026.09.05)

The README auto-update step relied solely on the model reading `infobroker.md`
and choosing to update `README.md`; nothing failed the pipeline when a spec
prose/REQ change left the README untouched, and `validate-readme` reconciled
tools and providers but not feature content. Two mechanical checks close the
gap. First, a push-pipeline guard: after the README step, a REQ-body change
this run (`spec_req_change`) with no non-whitespace `README.md` diff fails the
pipeline — a hard spec→README binding that forces the README step to do its
job, mirroring the C.10 changelog provenance requirement. Second,
`validate-readme` now reconciles the README §MCP Server feature tour against
the §D feature taxonomy via `src/lib/feature-taxonomy.ts`: group numbers and
names are derived from `infobroker.md` at validate time (single source of
truth), with a declared marketing-title→group mapping (`Unified Search→1`,
`Content Extraction→1`, `Citations→1`, `Provider Intelligence→2`,
`Multi-Source Verification→3`, `Knowledge Base→4`, `Operational Visibility→5`,
`Research Pipeline→7`). A README feature subsection with no §D group (invented
feature) or an uncovered user-facing §D group (1–5, 7) is a hard error.
Feature blurbs are matched at group granularity, not per-REQ, because the
README DESIGN non-goal forbids REQ citations in prose.

### D-044: Corroboration First-Pass Cap and Early Exit (2026.09.04)

The corroboration Phase-1 broad pass previously fanned out to every active
search-capable provider concurrently (`Promise.allSettled` over the full pool,
up to 21 providers in a zero-config install), each fetching
`first_pass_max_results` (10) results — ~170–210 snippets before refinement,
with wall time bound by the slowest provider. The first pass is now capped to
`corroboration.first_pass_max_providers` (default 5), ordered by config
`priority` descending (high-authority first: encyclopedia, structured fact,
academic before small-web scrapers), run in concurrency-limited batches of 4
with an early-exit once every finding clears the confidence bar. The full pool
remains available for gap refinement, so breadth is deferred, not lost.

Alternatives rejected: AbortController cancellation of in-flight calls
(per-searcher signature churn, minimal gain once the batch size is small);
reducing only `max_http_calls` (keeps the latency problem); keeping the
all-active first pass and only trimming results (still pays 17–21 round trips).
This supersedes the all-active first pass documented in D-036.

### D-043: Competitive Improvement Batch — Zero-Config Providers, Research Compile, Fetch Modes (REQ-020f, REQ-021d, REQ-021e, REQ-028, REQ-081, REQ-095; 2026.09.04)

The competitive feature report (Glama related-servers + directory + off-registry
servers) identified four competitor archetypes. Three gaps map to new
server-side capability and are implemented as *modes on existing tools*, not
new tools, preserving the seven-tool surface (REQ-090/092). (1) Six zero-config
providers — OpenAlex, Europe PMC, Hacker News, GDELT, SEC EDGAR, World Bank —
plus a `financial` task type (REQ-095); they register through the REQ-070
mapping, so no tool handler changed. (2) `web_search` gained a `research` mode
(REQ-020f): one call fans out to derived query variants and deep-reads each,
returning passages grouped by variant — token-bounded (`research.max_variants`
default 3, `research.max_pages_per_variant` default 2); report synthesis stays
in the client skills, matching the deep-search-as-mode decision (D-035). (3)
`fetch_page` gained opt-in `crawl` (REQ-021d, bounded same-origin, SSRF guard
per hop) and `extract` (REQ-021e, JSON-LD/OpenGraph/microdata) modes. Every new
mode is off by default, so the happy-path token cost of a plain search is
unchanged; the skill workflow reference gates `research: true` to the
Deep-Dive, Competitive Evaluation, and Gated Analysis shapes only. Deep-read
passages now surface `start`/`end` span anchors (REQ-028 amendment); REQ-026b
already carries per-source claim text, so corroboration needed no change.
REQ-081 now reports the token footprint in bytes *and* tokens, where the token
figure is a deterministic characters-per-token estimate — no new build gate,
because the REQ-090/092 bar already caps the surface at seven tools. Key-pool
rotation (the Search Toolkit gap) is deferred to the roadmap: every keyed
provider caches its key at module scope, so rotation requires touching each
keyed provider, which is not justified at "Could" priority (see ROADMAP).

### D-042: Tool-Definition Quality Bar Codified (REQ-092; 2026.09.03)

The Glama TDQS audit (D-038, D-040) fixed the tool definitions but left the
scoring criteria implicit in the REQ-089/090 prose, with enforcement weaker
than the prose: the gate checked only "Use when"/"Do NOT use", the return
contract, and at least one of three annotations, so a description could drop
an alternative, a coupling note, or a destructive annotation and still pass.
REQ-092 states the quality bar as a named contract — purpose, when-to/not plus
alternatives, behavioral consequences, response contract, parameter couplings,
and all three read-only/destructive/idempotent annotations — and binds it to
both G1 (the live stdio tool-surface test) and G3 (a static scan of
src/index.ts descriptions and annotations in validate-spec). All seven tools
now declare a `destructiveHint` (previously only `manage_kb` did). REQ-091 also
gained a G3 gate: validate-spec verifies server.json and glama.json presence
and that the registered version equals the npm-canonical package version.
On 2026.09.10 the bar was extended to a fourth hint: the M8ven directory audit
requires all four ToolAnnotations (read-only, destructive, idempotent,
open-world), and `inspect_providers`, `manage_kb`, `reload_config`, and
`get_citations` had never declared `openWorldHint`. REQ-089/092 now name the
open-world dimension and G1/G3 enforce all four hints.

### D-041: Rate-Limit Cooldown and Cross-Task Fallback (REQ-038, REQ-031a; 2026.09.03)

A Glama research session saturated the `general_web` chain (three HTML-scraping
engines) and the client fell back to its built-in tools. Root cause: (a) the
fallback chain is task-scoped and narrow, and (b) a rate-limited provider was
re-tried on every request in a burst — there was no cross-request memory. Two
contracts close it. REQ-038 gives each provider a per-provider cooldown on a
rate-limit (HTTP 429) or anti-bot challenge (DuckDuckGo 202), skipped during
fallback selection without a new outbound call; the duration is configurable
(`output.rate_limit_cooldown_ms`, default 30s) and reported via
`inspect_providers` without touching quota. REQ-031a gives a non-`general_web`
chain that exhausts by errors a final pass through the `general_web` chain.
DuckDuckGo's 202 now throws a `BotChallengeError` (a `ParseError` subclass) so
cooldown detection needs no message matching; the existing `ParseError`-typed
test still passes because of the subclass. The `rate_limited` error code named
in REQ-002 remains un-emitted (no clean observable path without a wider
error-semantics change) and is logged to the roadmap, not implemented here.

### D-040: Return-Contract and Parameter-Coupling Disclosure (REQ-089 extension, 2026.09.02)

Glama's TDQS per-tool audit criticized two smells the D-038 pass did not
close: no tool description stated what the tool returns ("missing return
description" is a named smell in the underlying research, arXiv 2602.18914),
and the multi-action tools (`inspect_providers`, `manage_kb`,
`verify_claims`) left parameter couplings undocumented. REQ-089 gained a
clause requiring every tool definition to state its response contract and
any non-obvious parameter couplings. All seven descriptions now state the
`[OK]`/`[ERROR]` JSON envelope, and the three multi-action tools name which
parameter each action needs. The stdio-surface test
(`src/tool-surface.test.ts`) now enforces both the return-contract clause
and the coupling notes, so the gain cannot silently regress. Kept compact
per the research's token-overhead warning (arXiv 2602.14878).

### D-039: Registry-Published Distribution (REQ-091) and Glama Metadata (2026.09.02)

The server was npm-published but never registered with the official MCP
registry, and the publish workflow carried two defects: `mcp-publisher
publish` was invoked without the `server.json` positional argument, and the
"already published?" guard compared the CalVer spelling (`2026.09.02`)
against npm's canonical form (`2026.9.2`), which never match, so every push
re-attempted publication. REQ-091 states the contract: the build SHALL
publish to npm and register with the MCP registry, and the registered version
SHALL equal the npm-canonical form of the package version over the stdio
transport. The workflow now passes `server.json` explicitly and normalizes
the local version before comparing. A `glama.json` declaring the maintainer
was added so Glama can attribute the listing.

### D-038: Tool-Surface Rename to verb_noun and Definition-Quality REQs (2026.09.02)

The tool surface mixed three naming patterns (verb_noun, bare verb, noun),
and the tool descriptions under-specified usage and behavior — Glama's
TDQS audit scored the server 2.9/5 with a 1.8 minimum on `web_search`, and
2/5 naming coherence. Two contracts were added: REQ-089 (every tool states
purpose, when-to/when-not with alternatives, and behavioral consequences;
every parameter is described; annotations declared) and REQ-090 (verb_noun
naming). Four tools were renamed — `corroborate` → `verify_claims`,
`kb` → `manage_kb`, `providers` → `inspect_providers`, `cite` →
`get_citations` — while `web_search`, `fetch_page`, and `reload_config`
already matched. The corroboration *concept* (glossary, §8 algorithm, the
internal `corroborate.ts` module and function) is unchanged; only the
advertised tool name changed. This is a breaking change for callers of the
four renamed tools; it was accepted as the cost of fixing the coherence
dimension, and every client-facing reference (README, skills, instructions,
fixtures) was updated in the same change. A stdio-surface test
(`src/tool-surface.test.ts`) now enforces both contracts.

### D-037: Hedged (Speculative) Fallback Dispatch for `web_search` and `fetch_page` (2026.08.24)

The fallback chain was sequential: provider N+1 was tried only after provider N
failed or timed out, so worst-case latency was chain-depth × timeout (up to 45s
for a slow `jina` followed by `native_fetch`). The roadmap called for concurrent
dispatch, but a naive all-providers-at-once race would multiply provider calls
(and quota cost) on every request even when the first provider succeeds.

- **Hedged dispatch** — run the primary alone for a latency-derived window
  (`clamp(avgLatency(primary), hedge_min_delay_ms, hedge_max_delay_ms)`; the
  floor when the primary has no recorded latency), then race the remaining
  providers and take the first non-empty success. The common path costs one
  call and preserves priority; the hedge only fires when the primary is slow
  or failing. `output.hedge_enabled: false` restores the sequential chain.
- **Quality-aware fetch hedge** — `fetch_page` renderers are not equivalent
  (`jina` returns Markdown, `native_fetch` returns HTML-to-text), so a pure
  first-success race would systematically downgrade content. `fetch_page`
  heeds a `hedge_grace_ms` preferred-primary window: a non-preferred winner is
  held briefly so a marginally-slow `jina` still serves. The serving renderer
  is always reported, so the downgrade is transparent when it does occur.
- **First-success semantics** — `meta.fallback_used` now means "the serving
  provider was not the chain's first-choice provider," not "a provider
  errored." A hedged fetch doubles requests to the target site (jina
  server-side plus one direct fetch), but `native_fetch` is quota-free and the
  tail-latency win is large; deep mode counts a hedged page as one page read.
- **Pure `src/hedge.ts`** — the race primitive (`raceFirstSuccess`) and the
  deadline computation (`computeHedgeDelay`) are extracted, unit-tested, and
  shared by both tools, mirroring the `batch.ts`/`truncate.ts`/`rerank.ts`
  convention. `corroborate` is deliberately untouched: it already races a
  broad pool and needs every provider's claims for cross-referencing.

### D-036: Corroborate Integration — All-Active Pool, Priority, Parallel Gaps, KB Recall (2026.08.24)

`corroborate` had drifted from its own contract: it filtered its provider pool
to `web_search`-capable providers while REQ-026 promised "all active," which
left REQ-026a's authority weighting a dead knob (encyclopedia/academic sources
were weighted highest yet never queried) and made the skill's "uses all active
providers" claim false. Four fixes land together:

- **All-active pool** — corroborate now defaults to every active provider that
  exposes a search function, skipping only those whose `auth_env`/`url_env` is
  unset (parity with `getDispatchChain`). Authority weighting becomes live.
- **Priority routing** — a `priority` parameter narrows the pool by intent
  (privacy → the privacy_critical chain; free_only → non-keyed/self-hosted),
  reusing the same intent vocabulary as `web_search` without its
  `fallback_depth` slice, which would gut cross-referencing.
- **Parallel gap refinement** — Phase 3 issues up to three gap queries
  concurrently within the remaining HTTP-call budget (the closed ROADMAP item).
- **KB recall** — new REQ-026e; prior KB findings reconcile as corroborating
  sources before external search, gated by `corroboration.kb_recall` (default
  true). The KB stays derivative (SR-001): absence or failure never blocks.

A per-provider timeout race wraps each searcher call, matching `web_search`.
`selectChain` was deliberately not reused for the pool because its
`fallback_depth` cap is a sequential-chain concept; corroboration needs the
broad set.

### D-035: Deep Search as a web_search Mode, Not a New Tool or a Corroborate Upgrade (2026.08.24)

Deep search — search, then read the top results and rank each page's passages
against the query — is implemented as a `deep: true` mode on `web_search`
(REQ-028) rather than a new tool or an extension of `corroborate`. Three
alternatives were weighed:

- **New `infobroker_deep_search` tool** — rejected. Deep search is a search
  *depth*, not a distinct job, and the tool surface is deliberately lean
  (13 → 6 tools in 2026.08.21). An eighth tool drags the full
  spec/README/validator/skill governance surface for a capability the existing
  tool already nearly provides.
- **Fold into `corroborate`** — rejected. `corroborate`'s contract (REQ-026) is
  verdicts from snippets; it never fetches page bodies, and reading bodies
  would change its identity, its confidence model, and its 30-call budget.
  Keeping read-depth (deep) and verification (corroborate) composable instead
  of entangled preserves both contracts.
- **`deep` mode on `web_search`** — chosen, mirroring how `suggest` (REQ-020b)
  and `expand` (REQ-020e) already live as modes on the same tool.

The passage-ranking reused comes from REQ-021b (`rerank.ts`), and passage-size
tuning reuses the `fetch` block rather than adding parallel knobs. The `deep`
block governs only fetch economics (page budget, total-page cap, concurrency,
early-exit score, and a hard time limit); date detection is off by default to
keep the critical path fast. Two related latency wins — parallel first-hop
fallback dispatch and concurrent `corroborate` gap refinement — were roadmapped
separately rather than bundled here; the latter shipped in D-036.

### D-034: Per-Provider Health Threshold and Reseller Provenance (2026.08.23)

Two latent REQ legs were closed without new REQ IDs. REQ-013's `degraded`
definition is an "or" of two triggers; the shipped server implemented only the
"partial results" branch (non-OK/timed-out health probe, quota warning) and had
no latency threshold. D-034 adds a per-provider `degraded_latency_ms` config key
with an `output.degraded_latency_ms` global fallback; `doProviderHealth` now
flips `active → degraded` when the bounded-window average latency exceeds the
effective threshold. The per-provider scope reuses the existing per-provider
config lookup, so it adds no new plumbing.

REQ-003 requires each result to carry an `original_source` "when the serving
provider or its configuration declares the result is aggregated or resold." The
normalizer already surfaced `original_source` and the generic tier already
mapped it via `field_map`, but no built-in provider declared the condition, so
the clause was dead code. D-034 adds a `resells: true` flag on the aggregator/
reseller providers (DuckDuckGo, Brave, Marginalia, Mojeek, Wiby, SearXNG, Yep,
Tavily, Exa) and populates `original_source` where the API exposes a distinct
origin — Brave (its `profile` name/`meta_url` host) and Yep (its `source`
object). Tavily, Exa, and the scraped providers serve their own index, so the
result URL is already the origin; forcing a DuckDuckGo redirect-chase was
rejected as fragile. First-party sources (Wikipedia, arXiv, etc.) correctly
leave `resells` unset.

### D-033: KB Encryption Transitions and Recovery Journey (2026.08.23)

D-032 added the encryption primitives (envelope, key source chain, lock
semantics) but left the user journey implicit: enabling required hand-rolled
`openssl` keygen plus a config edit, disabling was an undocumented deferred
side effect of the next write, and recovery was operator-shell-only (rekey via
`INFOBROKER_KB_REKEY_*` env vars plus a restart). D-033 (REQ-086) makes the
transitions explicit and reachable through the client-facing `kb` tool via an
`encryption` action (`status`, `generate_key`, `verify`, `backup`, `rekey`).

Three journey decisions:

- **Enable/disable are explicit, immediate transitions**, mirroring each
  other. Enable already eagerly re-encrypted the legacy plaintext store at
  init; disable now eagerly re-decrypts an encrypted store at init rather
  than deferring to the next write. Disabling while the store is still
  encrypted and the key is gone locks the store (never resets), matching
  D-032's "on-disk magic is authoritative" rule.
- **Secrets never cross tool parameters.** The tool accepts key *file paths*
  only; `generate_key` and `backup` return paths, never key material. This
  avoids writing secrets into client conversation logs while still giving
  agents a path to stage and back up keys.
- **The recover surface stays reachable while locked.** All other `kb`
  actions honor the lock; `encryption` does not, so an agent can inspect
  state, verify a candidate key, restore a backup, or re-key without first
  unlocking. Recovery remains bounded by REQ-085 (a lost key is
  unrecoverable by design), but the path to a backup or re-key is now a tool
  call rather than a shell ritual.

### D-032: KB At-Rest Encryption and Data-Preservation Invariants (2026.08.23)

The knowledge base stores user-generated reports alongside auto-indexed web
content in a single plaintext JSON file exposed to file-level exfiltration
(device theft without full-disk encryption, backup/cloud-sync leaks, other
local users). D-032 adds optional, off-by-default at-rest encryption
(REQ-084) and a set of data-preservation invariants (REQ-085). Encryption is
the `INFOKB1` versioned envelope: AES-256-GCM with the header bound as
associated data, a fresh random nonce per write, and a key resolved from an
ordered source chain — `kb.encryption.key_file` (the required primary source,
robust to MCP clients that do not propagate shell environment variables) →
`INFOBROKER_KB_KEY` (raw 32-byte key) → `INFOBROKER_KB_PASSPHRASE`
(scrypt N=2^17/r=8/p=1 wrapping a random 256-bit DEK, so a passphrase change
re-wraps the DEK without re-encrypting the store). Safe defaults and failure
semantics follow SQLCipher and the `age` tool: the on-disk magic header is
authoritative; a missing/wrong key, decryption failure, or a newer format is a
hard error that leaves the store byte-identical and locks the KB with a
REQ-002 error — never a backup-and-reset. All persistence is an atomic
temp+fsync+rename (which also fixes a latent torn-write bug in the plaintext
path), every encrypted write is self-verified by an encrypt→decrypt→compare
round-trip before rename, migrations and re-key use staged verify-before-commit,
and unknown/newer formats are never rewritten. Cross-process concurrent writes
are surfaced via a save-time fingerprint detect-and-warn rather than silently
merged. This defers OS-keychain integration (native dependency + headless
Linux libsecret/dbus absence) in favor of the key file, and leaves the
default-off cleartext mode as a documented, accepted risk.

### D-031: KB Retrieval Consistency and Stable Feature Space (2026.08.23)

The knowledge base's built-in vectorizer computed TF-IDF embeddings against
the live vocabulary, which grows with every ingest. Because chunk embeddings
were frozen at the pre-ingest vocabulary snapshot while each query was
vectorized against the current (larger) vocabulary, the two vectors no longer
shared a dimension; `cosineSimilarity` produced NaN and every chunk was
silently discarded, so `kb` search returned zero results on any populated
store. The fix replaces the vocabulary-indexed vectorizer with a
fixed-dimension signed feature-hashing model (`signed-hash-tfidf`, 4096 dims):
each token hashes to an index via FNV-1a and contributes `tf-idf` weighted by a
sign derived from a second hash. The dimension is constant regardless of
vocabulary growth, so cosine similarity is always well-defined and new content
is always vector-searchable. On load, when the store's recorded model differs
from the active model (including a legacy `tf-idf` store), every chunk is
re-embedded from its stored text and the reconciliation is recorded as a status
event — this satisfies the REQ-082 reconciliation contract on embedding-model
change. The now-unused `max_vocab_terms` config key is removed from the schema
(same commit series); the historical CHANGELOG entry noting its 10,000 default
remains as provenance. This amends D-023 (the built-in model is no longer
vocab-indexed TF-IDF) and D-011 (the retrieval approach is hashed TF-IDF +
cosine, still zero-dependency).

### D-030: Imperative Completion Tokens and Skill Auto-Selection (2026.08.22)

A researcher-style test run (18 scenarios exercising every workflow shape
through realistic, non-leading utterances) exposed two defects the
component suite could not. First, the workflow-shape completion tokens
(`research complete.`, `fact-check complete.`, `evaluation complete.`, and
the rest) fired zero times in natural use: they are declared as `Token:`
notes in `references/workflows.md` but no instruction in the orchestrator
tells the agent to emit them, so the agent completes the research and never
writes the token. Second, skill auto-selection is unreliable — roughly half
the scenarios satisfied the request with raw Infobroker tool calls and
never loaded the `infobroker` orchestrator, because `search-preferences.md`
routed to tools only, not skills. The fix makes the tokens imperative in
the orchestrator's pipeline steps (mirroring `analysis-loop`'s proven form)
and adds a skill-loading directive to `search-preferences.md` plus a
sharper orchestrator description. The completion token is now a permanent,
grep-able part of every research deliverable, not a test-only artifact.
The component suite (`test-skills`) is reframed as a contract-emission
check; the new `test-research` suite covers end-to-end routing and quality.

### D-029: Proofreading De-spec'd and Skill Test Harness (2026.08.22)

The `proofreading` skill is now a pure prose-polish skill. Its prior "spec
mode" detected structural problems in specification files (REQ block
hygiene, manifest completeness, test-ID consistency, term-definition
hygiene, golden-transcript coverage) and handed verdicts to `spec-review`
via a `proofread FAILED.` token. That split ownership blurred the skill's
identity and added a spec-specific surface that contradicted the rest of
the prose workflow, so it was removed: the frontmatter trigger, the Spec
Mode section, the structural-handoff output format, and the `proofread
FAILED.` form are gone. The skill now ends only with `proofread passed.
[scope] — N corrections`. The push pipeline's read-through step
(`scripts/pipeline/prompts/readthrough.md`) still performs the authoring
audit, but as direct prompt instructions alongside a prose pass — the
mechanical `validate-spec` gate (Step 1) remains the structural backstop.
Separately, an agentic test harness now exercises every bundled skill live:
a manifest-driven `npm run test-skills` runs each skill through headless
opencode against the real Infobroker MCP and asserts its completion token
in order, with an optional `--grade` rubric pass. This makes skill
regressions catchable without a human invoking each skill by hand.

### D-028: Orchestrator as Workflow Router and Skill Consolidation (2026.08.23)

The skill suite gained five research workflow capabilities without adding
skills. Instead of a new SKILL.md per capability, the orchestrator
(`skills/infobroker/SKILL.md`) now opens with a Phase 0 Classify gate that
maps intent to one of nine workflow shapes, and a new reference
`skills/infobroker/references/workflows.md` defines each shape compactly
(trigger, tool sequence, grepable output token, escalation). This mirrors
the existing `provider-map.md`/`pipeline-map.md` reference pattern: shape
definitions load only when routed, so the always-on cost is a single
broadened orchestrator description, not nine competing descriptions.
Deep-dive and fact-checking became workflow shapes rather than standalone
skills, folding their procedures (deep-research's scope→parallel-search→
triangulate→synthesize and fact-checking's verdict taxonomy) into the
shape layer and deleting the two SKILL.md files — the suite drops from
eight bundled skills to six plus the analysis-loop escalation, per REQ-052.
The four writing sub-skills (summarization, technical-writing,
proofreading, translation) stay standalone: merging them would save only
~80 always-on words while destroying MIT-licensed standalone utility. A
token-footprint trade: always-on ~325 → ~270 words, per-task cost down via
sectional shape reads.

### D-027: Tool Default Single-Source of Truth (2026.08.23)

The recurring efficiency sweep surfaced a persistent class of drift: tool
default values lived in three places — the zod `inputSchema` in
`src/index.ts`, handler `?? N` fallback literals, and `config.json` — and
disagreed (`web_search` `max_results` schema said 8 while the handler
carried a dead `?? 5`; `kb` inverted the pair). REQ-080 makes the contract
explicit: every tool default declared in §4.3 is the value the tool applies
when the parameter is omitted, config-sourced values resolve entirely from
the configuration, and no code path may carry a divergent numeric fallback.
The single source of truth per value is fixed by class — a tool parameter
default is declared in the §4.3 tool signature and applied by the zod
schema; a tunable (timeout, first-pass breadth, verbosity, KB thresholds) is
declared in `config.json`. `validate-spec` (G3) now enforces this: it errors
on any `config.<field> ?? <number>` shadow literal in the tool layer
(`index.ts`, `corroborate.ts`, `config.ts`, `kb.ts`) and on any divergence
between the spec-declared `max_results` default and the zod default.
Provider-internal over-fetch defaults (`?? 10` in duckduckgo, wikipedia,
generic-http, yep; hardcoded 10 in tavily/arxiv) are deliberate — the server
trims to the requested `max_results` — and are exempt, not shadowing a
config value.

### D-024: `converge` Renamed to `corroborate` (2026.08.23)

The multi-pass truth-finding tool was renamed from `converge` to
`corroborate` to match the discipline it serves. "Convergence" is the
algorithmic term for an iterative loop; the capability is cross-source
verification — the wording the README and REQ-026 already used. The
replacement is the OSINT/IC doctrine term (ATP 2-22.9's top validation tier
is "corroborated" OSINT; the named technique is "cross-source
corroboration"), and it is the single candidate understood natively across
all intended audiences (CTI, journalists, market researchers, academics,
engineers). "Triangulate" was the runner-up for its independence metaphor;
"verify" and "truth-find" were rejected (collides with fact-checking,
overclaims). The rename is a G0 tool-contract change taken pre-1.0 while the
surface is small. Internal identifiers (`CorroborationResult`,
`corroboration` config block, `corroboration_error`) follow the tool name
for consistency.

### D-025: Provider Additions and Startpage Rejection (2026.08.23)

Two providers were added from the audience-expansion research: **Yep**
(keyed_http) and **Wiby** (builtin scraper). Yep was confirmed a mature,
first-party, documented API (`platform.yep.com/api/search`) with a 1,000-request
free tier and native `content_type`/`location`/`language`/`safe_search`
filters on an AhrefsBot 100B-page index — it is a stronger addition than the
original "verify stability" hedge implied, and it natively serves the new
`content_type`/`region` web_search parameters. Wiby is a curated small-web
directory added to the `small_web` chain as a complement to Marginalia and
Mojeek. **Startpage was rejected**: no official API, and HTML scraping is
ToS-risky and actively CAPTCHA-blocked (F2 fragility with no fallback value
beyond indexes already covered by Brave and Yep). Presearch, Gigablast,
You.com, and Andi were likewise rejected (dormant, token-gated, or redundant
with Tavily/Exa).

### D-026: Corroboration Source Preservation Off by Default (2026.08.23)

**Superseded by D-106 (2026.11.12).** Archiving now follows
`preservation.enabled` and is default-on, with `preservation.archive: false` as
the archiving-only opt-out and an abortable wave budget bounding the latency
this entry cited. The reasoning below is retained as the record of the original
decision.

Corroboration source preservation (`archive_sources`) is implemented as a
best-effort, non-blocking Wayback save with bounded concurrency, but ships
disabled by default. It is doctrinally correct (ICS 206-01 "most stable and
permanent location"; the OSINT compendium's "archive relevant pages in real
time"), but default-on would POST every cited URL to a third party and add
Save-Page-Now latency to every corroboration. Enabling it is a deliberate
opt-in rather than a surprise.

### D-016: Feature Taxonomy as Verified Spec Artifact (2026.08.20)

REQ-078 mandates a feature taxonomy appendix (§D) that groups every tool
and every §4 REQ into eight thematic feature areas (Core Retrieval,
Provider Intelligence, Corroboration, Knowledge Base, State & Operations,
Tool Surface & Contracts, Client Artifacts, Spec Governance). The taxonomy
is the canonical map for planning improvement sprints — each area names a
self-contained REQ range and verification gate. It is enforced by
`validate-spec` (G3), which checks that every tool slug and every §4 REQ ID
appears in §D, and by `validate-readme`, which checks that the README links
to the taxonomy and documents a Knowledge Base feature section. The taxonomy
is a spec-integrity concern, so REQ-078 sits in §4.8 alongside REQ-055 and
REQ-077 and is treated as a meta-REQ (no source-file citation required).

### D-017: README Single Source of Truth and Self-Verifying Update (2026.08.21)

The README's tool and provider surface must reconcile with the live code
and config, not a hand-maintained list. `validate-readme` derives tool
names from `src/index.ts` registrations and provider slugs from
`config.json` at validate time (excluding the `native_fetch` fallback
renderer), and the tool list for the "names in prose" check is likewise
derived — the previous hardcoded list omitted the four `kb_*` tools. The
README auto-update prompt (`scripts/pipeline/prompts/readme.md`) is a
single prompt with two internal phases (Generate → Verify) rather than a
separate verifier agent, to minimize script surface: phase 2 re-checks
every claim against its source and reports `<N> high-severity finding(s)`,
gating on 0 before the README is considered complete. The mechanical
`validate-readme` gate still runs after the prompt as the hard stop.

### D-018: Self-Contained Skill Suite (2026.08.21)

The client-artifact skill suite is shipped self-contained in the
repository rather than relying on global OpenCode dependencies, so a
fresh install carries the full research-and-writing pipeline with no
outside skill prerequisite (REQ-052). Six pipeline skills are vendored
— deep-research, fact-checking, summarization, technical-writing,
proofreading, and translation. Two former pipeline skills (copywriting
and code-review) are dropped from the set and remain global-only; the
spec-authoring skills (spec-review, spec-engineering-loop) are likewise
not shipped in the repository. The CTI-modeled research workflow was
renamed from `research-engineering-loop` to `analysis-loop`, naming its
analytic-rigor focus rather than an engineering activity.

### D-019: Generic HTTP Provider Tier (2026.08.21, implemented 2026.08.23)

REQ-014 (Generic HTTP Provider Tier) and REQ-015 (Provider Removal by
Disable) define the user-facing capability — add a provider by
configuration without source changes, and remove one by disabling it in
the user layer. REQ-014 was implemented 2026.08.23: `src/providers/generic-http.ts`
provides a single shared factory (`createGenericProvider`) resolved through
the registration mapping (REQ-070) via `resolveProvider` in
`src/providers/index.ts`, honoring the design recorded when the requirement
was authored. A generic provider declares `endpoint`, `query_param`,
`results_path`, and `field_map` in the user config layer; dispatch and
corroboration resolve it at runtime, and config validation (REQ-037)
rejects a malformed entry on load and reload.

### D-020: Tool Consolidation and Output Economy (2026.08.21)

The 13-tool surface was consolidated to 6 tools to cut `tools/list` schema
bloat and round-trips: `web_search` (task-type auto-selection + suggestion
mode), `fetch_page`, `corroborate`, `providers` (list/health/spec), `kb`
(search/ingest/stats/delete), and `reload_config`. `search_suggestions` and
`choose_provider` folded into `web_search`; the four `kb_*` and three
ops/spec tools folded into `kb` and `providers` respectively, expressed via
sub-REQs (`020a`–`020b`, `024a`–`024c`, `060a`–`060d`). The validate-spec
tool list is derived from `src/index.ts` registrations instead of a
hardcoded array, matching the README validator's single-source-of-truth
pattern (D-017).

Output economy (REQ-079) adds a configurable compact verbosity that drops
`meta` and non-contracted fields, and `corroborate` caps corroborating sources
at three plus a synthesis statement. Keyed providers now ship `enabled:
false` in `config.json`, finally matching the long-standing D-005 intent;
free-HTTP providers with optional auth keys remain enabled because they
operate without a key. The redundant `type` field was removed from
`config.json` (tier is the single authority). A `defaults` block supplies
provider timeout/retry inheritance. Corroboration source independence now
collapses to the registrable domain (eTLD+1 heuristic) and accepts
configurable first-pass breadth and similarity threshold.

### D-021: Priority Routing and Parameter Transparency (2026.08.22)

The `web_search` `priority` parameter was previously accepted and ignored
(`void priority`). It is now implemented (REQ-020c) as an intent-first
selection: `privacy` routes to the `privacy_critical` chain, `free_only`
drops keyed and self-hosted providers, `speed` reorders by recent average
latency, and `quality` (or omission) preserves the task-type dispatch
chain; an explicit `provider` parameter overrides all of these. Chain
selection and ignored-parameter computation are extracted to `src/chain.ts`
as pure, unit-tested helpers. Parameter transparency (REQ-020d) reports
`meta.ignored_params` for `time_range`, `page`, and `safe_search` when the
serving provider does not honor them; `max_results` is never reported
because the server enforces it. The per-provider support map is seeded
from an audit of each provider's `search()` (DuckDuckGo honors
`time_range`+`safe_search`; Brave honors `time_range`; the remainder honor
none).

### D-022: Corroboration Authority Weighting, Claim Attribution, and Synthesis (2026.08.22)

Corroboration confidence now reflects source authority in addition to
independence (REQ-026a): each corroborating source contributes a
`corroboration.authority_weights` multiplier keyed by its `source_type`
(absent/unknown `source_type` is neutral 1.0, preserving the §8.2
domain-count baseline). Claim attribution (REQ-026b) adds a per-source
`claim` field (the source's snippet) so every corroborating source is bound
to its own claim text. The synthesis statement is now a deterministic
narrative over confirmed, contested, and unverified findings rather than a
count summary (REQ-026). Registrable-domain resolution moved from a
hardcoded multi-label TLD list to the `tldts` public-suffix library, which
adds one runtime dependency in exchange for correct domain independence
for arbitrary TLDs.

### D-023: Pluggable Embedding Model Interface (2026.08.22)

The knowledge base exposes an in-process `EmbeddingModel` interface whose
single built-in implementation is a zero-dependency TF-IDF vectorizer.
`kbStats` reports the active model's name. A richer local model can be
registered against the interface without changing call sites; REQ-067's
"embedding model reference" and REQ-060c's availability reporting already
bound the contract, so no new REQ was required (F9 covers unavailability).

### D-001: Response Envelope Format
The REQ-001 contract specifies JSON with `[OK]`/`[ERROR]` prefix.
Tools return `[OK] JSON_BODY` or `[ERROR] JSON_BODY` text content through
MCP's `{content: [{type: "text", text: ...}]}` format. The JSON body
follows the `ToolOkResponse` / `ToolErrorResponse` shapes.

### D-002: Provider Search Architecture

All providers export a `Provider` object matching the `Provider` interface
from `types.ts`. They are aggregated into a `PROVIDERS` registry in
`providers/index.ts` and dispatched by slug at runtime — no switch
statement or per-provider branching in tool handlers. Adding a new
provider requires one file (the provider module) and one line in the
registry. The prior switch-statement approach (2026.08.10 and earlier) was
replaced to satisfy REQ-070 (Provider Registration).

### D-003: Scraped Provider Rate Limits
Marginalia and Mojeek use conservative rate limits (0.2 req/sec = 5s
interval) because their rate limits are undocumented. DuckDuckGo uses
3s minimum as documented.

### D-004: Corroboration Algorithm

The corroboration loop executes Phase 1 (broad search) in parallel using
`Promise.allSettled` — per-provider throttles are independent so parallel
dispatch is safe. Phase 3 (gap refinement) remains sequential because it
depends on gap analysis from Phase 2. Claim reconciliation uses Jaccard
similarity to cluster agreeing and disagreeing sources (see D-013).

### D-005: Keyed Provider Auth Handling
Keyed providers (Brave, Exa, Tavily) are configured in config.json with
`enabled: false` by default. Users must set the corresponding
`INFOBROKER_<NAME>_API_KEY` env var and toggle `enabled: true`.
Health checks report `inactive` when keys are missing. The startup health
check logs `inactive (no_api_key)` for keyed providers without keys.

### D-006: Client-artifact REQ Exemptions
REQs 050-054 (client artifacts) are verified by file presence, not
source citations, per the validate-spec exemption. These files are
generated/maintained manually: `instructions/search-preferences.md`,
`skills/infobroker/SKILL.md`, `skills/infobroker/references/*.md`,
and `README.md`. Pipeline skills are shipped in the repository, not global OpenCode dependencies.

### D-010: Timeout, Latency Window, and Config Validation (2026.08.08 — implemented 2026.08.10)

REQ-035 (Request Timeout), REQ-036 (Latency Tracking Window), and
REQ-037 (Config Validation) were authored during the 2026.08.08
spec-engineering pass and implemented in the subsequent build cycle.
Per-provider request timeouts use `Promise.race` with configurable
timeout values. Latency metrics are computed over a bounded sliding
window configured via `output.latency_window_size`. Config validation
on load and reload rejects missing provider fields, invalid dispatch
chains, and negative rate-limit values; invalid configs on reload leave
the previous config active.

### D-007: Provider Interface Enforcement

Every provider exports a `const provider: Provider` object that satisfies
the `Provider` interface at the TypeScript type level. The `PROVIDERS`
registry in `providers/index.ts` is typed as `Record<string, Provider>`,
so an invalid provider entry (missing `slug`, wrong `health()` return shape,
etc.) is caught by `tsc --noEmit` at commit time. This replaces the
earlier convention-based approach (documented in the initial D-007) where
the `Provider` interface existed only for documentation and was not
enforced at build time.

### D-008: Retry Strategy

HTTP errors with status 429 or 503 are retried with exponential backoff.
Default: 2 retries with 1s base delay (1s, 2s). Providers throw
`RetryableError` with the HTTP status code. Non-retryable errors (4xx
auth, 5xx server errors) fail immediately and trigger fallback chain
advancement. Per-provider `retry_count` and `retry_backoff_ms` fields in
`config.json` override the defaults. (REQ-032)

### D-009: Quota Tracking Granularity
Quota counters track daily and monthly usage. Reset occurs at midnight
UTC for daily, month boundary for monthly. The 80% warning threshold
and 100% exhaustion are computed per-provider. Counters without explicit
limits (Infinity) never trigger warnings.

The state path is resolved lazily and honours `INFOBROKER_QUOTA_STATE`, a
test seam mirroring `INFOBROKER_KEYPOOL_STATE`. The quota test points it at a
per-run temporary directory, so it never depends on — or writes — the real
user state at `$TMPDIR/infobroker/quota.json`, and it does not rely on another
test having created that directory first.

### D-013: Corroboration Reconciliation Approach (2026.08.10)

Claim reconciliation in `corroborate` uses token-based Jaccard similarity
to detect agreement and disagreement between sources. This is a
lightweight approach that requires no LLM or embedding model. Sources
with Jaccard similarity ≥ 0.3 are grouped into agreement clusters.
When multiple clusters exist for a topic, the finding is marked
"contested" with `perspectives` populated from each cluster's
representative snippet. This satisfies REQ-026's reconciliation
requirements without external dependencies.

### D-014: Corroboration Provider Defaults (2026.08.10)

The `corroborate` tool's `providers` parameter defaults to all active
providers with `web_search` capability (as specified by REQ-026)
rather than the general_web dispatch chain. Gap refinement uses
round-robin provider selection to distribute follow-up queries
rather than repeatedly hitting a single backend.

### D-011: Knowledge Base Implementation (2026.08.09 — implemented 2026.08.10)

REQ-060 through REQ-067 (Knowledge Base) were authored during the
2026.08.09 spec-engineering pass and implemented with a TF-IDF + cosine
similarity hybrid search approach. The embedding model ("tf-idf") runs
in-process with zero external dependencies. The vector store persists to
a JSON file at the configured storage path. Auto-indexing fires via
`setImmediate` after successful `web_search`, `fetch_page`, and `corroborate`
calls — it never delays or errors the primary response. Content expiry
runs on startup and at the configured maintenance interval. Collection
scoping resolves from user-provided, env var, config default, then literal
"default". Storage corruption triggers backup and fresh store creation.

### D-015: User Configuration Overlay and Source Distribution (2026.08.19)
REQ-042 (Source Distribution) and REQ-043 (Update Preservation) were
authored to document the repository-based deployment (hosted at git.gay)
and guarantee that updates do not erase user-owned state. Distribution is
a git repository: users clone it and run the server locally with `tsx`;
updates arrive as repository fetches. There is no npm publication.

Configuration is layered per REQ-010: the tracked `config.json` holds the
shipped defaults, and a git-ignored `config.local.json` (or a path set via
`INFOBROKER_CONFIG_LOCAL`) holds user overrides. The server deep-merges the
user layer over the shipped default — user values take precedence, arrays
are replaced wholesale — before validation and reload. The knowledge base
(`~/.local/share/infobroker/knowledge-base`) and quota state
(`$TMPDIR/infobroker/quota.json`) live outside the repository, so they are
preserved across updates. API keys remain environment-variable-only
(REQ-011) and are therefore update-safe.

### D-127: ICD 203/206 Alignment Basis (2026-11-15)
REQ-115 and REQ-118 now cite the analytic standards they were written against.
The likelihood lexicon adopts the row-1 terms of ICD 203 §D.5.e.(2)(a) —
`even chance` becomes `roughly even chance`, because the directive's term for
the 45–55% band is "roughly even chance / roughly even odds" and a bare "even
chance" is in neither of its rows. The bands were already the directive's. The
confidence/likelihood separation in §D.5.e.(2)(b) is stated as a rule: no
sentence combines a confidence level with a likelihood of the judged event.
REQ-118 cites ICD 206 §D.3.a.(6) for the Source Register elements it already
carried — originator (the register's source name), an unambiguous durable
identifier, and the publication/access dates — and names the originator
explicitly.

Basis for the text: `docs/icd-alignment-notes.md` records, per provision, the
copy read and the quoted excerpt. ICD 203 was read from the DNI-hosted PDF
(signed 2015-01-02, carrying a 2022-01-21 technical amendment) extracted
locally; the DNI-hosted ICD 206 PDF is malformed and the FAS-hosted copy of the
same directive was used instead, which departs from the roadmap's "primary
text" wording and is recorded here rather than glossed. Its signature date is
not legible in the extraction and is not attributed.

Two ICD 206 elements are deliberately not adopted: portion marking and overall
document classification, which are classification-system machinery with no
meaning outside a classified product. The Admiralty `A–F` / `1–6` grade pair is
also a deliberate divergence: ICD 206 defines no such scale, and ICD 203
§D.5.e.(1) only asks that a product describe factors affecting source quality
and credibility. The pair satisfies that without being mandated by it.

The likelihood lexicon change is forward-only: a manifest archived with `even
chance` keeps its stored term (nothing re-validates an archived report on
read), while new reports must use the directive's term. A report exported from
an old archive after this change will fail validation at the likelihood field
and must be re-authored — accepted because the alternative is shipping a
reference that disagrees with the schema it documents.

### D-128: Named Shape Outranks Content Read and Escalation Rubric (2026-11-15)
Phase 0 now ranks three routing signals instead of treating two of them as
peers: the shape a request names through its intent markers decides the route,
while what its content resembles once read and the `decision-tree.md` §3
escalation score decide rigor only, and only when no shape is named. Two
repo-mode scenarios failed on the unranked conflict — a vetting request that
escalated to gated analysis (S6) and a gated request that downshifted to a
fact-check (N4) — recorded in `docs/research-evidence-2026-11-15.md`.

Switching shape on a conflict is never how rigor is added or removed, because
each shape already carries the property a switch would chase: Vetting grades
every item's source reliability and states unverifiable items
(`references/workflows.md` §Vetting), and Gated Analysis reports zero usable
sources in its Uncertainty Register (`skills/analysis-loop/SKILL.md`
§Uncertainty Register). A conflict therefore keeps the named shape and adds
the other signal's obligation as an explicit step.

REQ-051's escalation clause is narrowed to match — "escalate high-stakes
requests that name no workflow shape" — because the previous wording was
unconditional and the shipped skill would otherwise stop satisfying it. The
body measures 790/800 characters under the gate's `_Check:`-stripped prose
measure, 5 sentences, 6 SHALL clauses. No waiver is recorded: the behavior is
implemented, so a waiver would be a false record.

Rejected: reordering `decision-tree.md` §1 so named shapes are tested before
the rubric (removes the only defense for an unnamed high-stakes request);
adding the expected shape to the research-suite prompt (a prompt naming its
own grading target cannot test classification); fixing only `decision-tree.md`
(SKILL.md Phase 0 is what the agent reads first and what REQ-051 is checked
against); and leaving REQ-051 unchanged under a `## Spec Waivers` row.

### D-129: Repo Mode Asserts the Skills Layer, Not Its Precedence (2026-11-15)

`test-research.sh --mcp=repo` overrode the MCP server and the Infobroker config
layer but not the client's `skills` list, so a repo-mode run exercised whatever
the ambient config named — on the maintainer machine, the deployed copy — and a
skill change could pass or fail without ever being loaded. The run project now
declares `<repo>/skills`, and `scripts/test-research/assert-skills.ts` reads the
captured `opencode debug config`, identifies the project layer by path, and
refuses the run when that layer does not list the working tree. It is a
non-`lib/` script, so `check-script-discipline` requires the shebang and header;
it declares role **gate** although its invocation point is the research suite,
not a `package.json` script.

The check asserts configuration, not resolution. Which layer wins when two skill
roots define the same name is undocumented, `/api/skill` returned an empty list
without a session, and `OPENCODE_CONFIG` did not remove the global document
layer. A collision between an ambient skill and a bundled one is therefore
invisible to the assertion; the live probe (a repo-only skill answering
`PROBE-7F3A`) is what distinguishes "configured" from "loaded", and it stays
advisory. Rejected: shadowing the ambient layer through `OPENCODE_CONFIG` (it
does not remove the layer) and editing a user's global config (outside the
repository's surface).

Scope: the harness drives `opencode run --server`, so it is opencode-specific by
design; skills are client artifacts and no server response or other-client
contract changes. `package.json` `files` ships `dist`, `bin`, `config.json`,
`skills`, `instructions` and `check-pack` denies `scripts/`, so this has no
npm-user surface and does not affect a single installed copy.

### D-130: Lab Repo Mode Asserts the Skills Layer (2026-11-15)

`debate-club/scripts/lab.sh` repo mode scoped the MCP to this working tree but
left the client's `skills` list ambient, so a repo-mode Lab run could exercise
an installed copy of the skills — the same defect D-129 fixed for the research
suite. The run project now declares `<repo>/skills`, and the profile's captured
`opencode debug config` is checked by `scripts/test-research/assert-skills.ts`;
a profile that does not list the working tree is refused rather than run.
`mcp-target.txt` records `skills:<repo>/skills` beside the MCP command, so a
run is self-describing about both layers.

This is an extension of D-129, not a second mechanism: the same gate script and
the same assertion are reused, and D-129's caveat applies unchanged — the check
asserts configuration, not resolution, so a collision between an ambient skill
and a bundled one remains invisible to it. Rejected: a second skills parser
inside `lab.sh` (two parsers drift), and asserting only the MCP target (the
defect was the unasserted skill layer).

Scope: developer harness only (`scripts/` and `debate-club/` are not in
`package.json` `files`), no server or npm-user surface.

### D-131: Repo Mode Pins a Run-Scoped Knowledge Base (2026-11-15)

A repo-mode N4 run recalled the operator's populated KB and earlier
`report://nebulagrid-*` artifacts as evidence for an unannounced service —
the run-local layer isolated the MCP and skills but not `kb.storage_path` or
`kb.reports_dir`. Both repo-mode entry points now build their layer through
`scripts/lib/repo-mode.ts`, which pins `<run>/kb/knowledge-base` and
`<run>/kb/reports`; `mcp-target.txt` records both paths. The run is the
isolation unit: a re-run has a new timestamped root, while scenarios inside
one run may share a store.

The `constrained` profile keeps its explicit `kb: null` — pinning a store
would silently enable what the profile disables — so it reads no KB at all.
Its reports, if it saves any, still fall back to the default reports
directory; that write does not corroborate a recall and is accepted rather
than fixing the profile's intent.

Rejected: per-scenario stores (a run is what must not be corroborated; the
extra roots add cleanup without changing a result), and an env-var override
of the reports fallback (new server surface for a harness concern).

Scope: developer harness only, no server or npm-user surface.

### D-132: The Named Gated Marker Lives in Phase 0 (2026-11-15)

D-128 ranked the signals but left the gated row's first-column marker
conditional-only ("high-stakes, decision-driving, needs rigor"). A repo-mode
N4 request that said "run your rigorous gated research" therefore classified as
a fact-check even though `workflows.md` and the decision-tree tie-breaker
already said an explicit gated request selects Gated Analysis. Phase 0 now
names `gated research / gated analysis / confidence-scored research`, the
"When to Escalate" section names the same marker, and the decision tree's first
question routes a named gated request before the unnamed high-stakes branch.
`validate-spec` asserts the marker under REQ-052 (shape routing); REQ-051's
escalation clause is unchanged because it governs unnamed requests.

This is a scope note on D-128, not a second rule: the precedence and the
rejection of prompt-side grading remain as decided there.

Scope: client skill surface.

### D-133: A Scenario's Input Must Satisfy Its Expected Shape's Rubric (2026-11-15)

N4 expected `gated-analysis` from an unannounced-product question. Two phrasings
were tried and both failed, for different and instructive reasons:

- "Run your rigorous gated research …" (original) — routed Research & Write in
  three runs, one of them after the infobroker skill was loaded (D-132).
- "Our board is about to commit $40M … before we sign, clear this vendor" — a
  vendor-clearance framing, routed Vetting ("Vetting report", 15 URLs, 10 min),
  which the Vetting-vs-Gated tie-breaker (`decision-tree.md:55-58`) says is
  correct even when the stakes are high.

Rule: a scenario whose expected shape is reachable only by escalation must carry
inputs the §3 rubric scores; a scenario that names a shape must name it in the
user's own words; and a scenario that asks to clear a vendor is a Vetting
scenario, not a Gated Analysis one. Prompt wording cannot be used to pin a route
the policy assigns elsewhere — three realistic phrasings produced three
different correct classifications, none of them the expected one.

N4's expectation therefore needs a harness-level fix (explicit skill
invocation, with the scenario reframed as a contract test) or a re-scoped
expectation; more prompt wording is not a lever. The manifest is restored to
its original utterance.

Scope: developer harness only.

### D-134: An Invoked Scenario Is a Contract Test, Not a Routing Test (2026-11-15)

Routing N4 by prompt wording is not achievable: three realistic phrasings were
classified as Research & Write, Research & Write, and Vetting, each correct
under the policy (D-133). N4 now declares `invoke: ["analysis-loop"]`; the
harness appends a labelled load line after the user request, and the evaluator
records `invoked` and the observed `skills_loaded` (advisory).

The trade is explicit: N4 verifies `analysis-loop`'s single-turn zero-source
contract (Uncertainty Register, gaps, no-source statement, completion token) and
no longer exercises route selection. S9 keeps the multi-turn gated route and S6
the vetting route. A gate pass with an empty `skills_loaded` closes nothing; the
roadmap sections stay open until the load is observed.

Rejected: further prompt wording (D-133), a second skill's forced load (the
`infobroker` skill is not required for tool use and would be stricter than the
`test-skills` precedent), and gating on `skills_loaded` (client-version
dependent, so it stays advisory while the contract gates decide).

Scope: developer harness only.

## Spec Waivers

REQ IDs listed here are intentionally unimplemented. `validate-spec` accepts a
listed REQ for traceability and reports it as waived; any uncited REQ not
listed here is an error. Remove a line when its REQ is implemented and cited.

- (none)

## Scope Non-goals

Gate-checked by `npm run check-non-goals`. One category per line, each citing
the decision that defines it. Adding or removing a line is a scope change and
requires a decision. `ROADMAP.md` carries only a pointer to this block.

- SOCMINT platform collection — D-061
- Infrastructure enumeration (WHOIS/DNS/CT/attack-surface data) — D-061
- Corporate registries — D-061
- Sanctions/PEP screening — D-061
- Breach indexes — D-061
- Media forensics — D-061
- STIX/MISP link analysis — D-061
- Chain-of-custody — D-061
- Multi-user case management — D-061
- Enterprise scheduling — D-061

### D-140: A Client Patch Changes Operations, Not Identity or Bounds (2026-11-16)

`reload_config`'s `patch` is a convenience for operational tuning, not a second
configuration channel. The patch surface is therefore a default-deny allow-list:
provider enablement, priority, rate limit, timeout, retry count, credential
source name, a curated set of response-shaping keys, and the update check.
Transport identity (endpoint, health endpoint, URL env, query parameter, result
path, field map, tier, capabilities), the private-network switch, content-policy
mode, filesystem paths, and resource bounds are operator-only and must be set by
editing the user layer. Removing a provider-only key is allowed because removal
cannot introduce a target. Validation and provider activation run before the
write; a failed activation restores the backup, or deletes the layer the patch
created, and reports both errors if restore itself fails. This closes the
loopback-provider bypass the readiness audit demonstrated without breaking the
documented BYO-endpoint workflow, which edits the file.

### D-141: Academic Routing Requires a Literal Scholarly Signal; Keys Rescue (2026-11-16)

A shopping query ending in "review" scored academic 0.996 against 0.255 for the
runner-up, so a confidence margin cannot separate it from a scholarly query.
Academic joins the literal-signal-only chains (location, structured fact,
filing, definition, code), and the semantic fallback test uses a broad chain.
Separately, when the serving chain ends in errors or empties, the server tries
usable search-capable providers that were never attempted, ordered by priority
and bounded by the fallback depth. That rescue lives in REQ-031 rather than the
cross-task rule because `general_web` never triggers the cross-task fallback,
and because an all-empty chain is a legitimate end state that must be preceded
by the rescue attempt. Enabling an Exa or Tavily key is therefore enough to
serve general web search when the keyless providers are blocked.

### D-142: Measure KB-First Admission Before Lowering Its Floor (2026-11-16)

The KB-first relevance floor was a hand-set 0.3 and nothing measured what it
admitted. The score is `0.7·cosine + 0.3·(matchedOccurrences / textLength)`, so a
short chunk matched by one query token can clear it, and the snippet returned to
the admission check is only the first 200 characters of the stored chunk. The
roadmap therefore asked for measurement before any threshold change.

The measurement (`src/kb-sufficiency-benchmark.ts`, REQ-076b) seeds a temp store
from the committed retrieval corpus, searches it with the production path, and
applies the production predicate, which now lives in `src/kb-sufficiency.ts` so
the server and the benchmark cannot drift. Two deliberate choices about truth:
a result the retrieval fixture does not judge is reported as *unjudged* and is
never counted as irrelevant, which is why the corpus carries a committed label
file rather than inferring irrelevance from absence of a judgment; and a document
from another case's result set is a constructed cross-topic distractor. Page
scale is modelled by deterministic neutral padding to the configured chunk size,
because the fixture has no page text — this isolates the length denominator but
is not a model of real boilerplate, and the decision records it as a lower bound.
`matched_tokens` is carried on the internal result and stripped before any client
payload.

First run: 4.8% of snippet-scale admissions are cross-topic, 0% at page scale,
no admission rests on a single token, and sufficiency recall is 0.69 (snippet) /
0.50 (page). The item's trigger has fired at snippet scale, so the relevance-floor
increment proceeds against this baseline.

### D-143: The KB-First Floor Stays at 0.3 Because Unrelated Content Never Satisfies Sufficiency Alone (2026-11-16)

The measurement added in D-142 admits one cross-topic chunk at snippet scale
(4.76% of admitted instances, score 0.3396 against a relevant top at 0.4795) and
none at page scale. The question the roadmap asked is narrower than that number:
does a binary or unrelated chunk *satisfy* KB-first sufficiency? The benchmark now
answers it directly — a case counts only when every admitted chunk is cross-topic
or unjudged and none is relevant. That count is zero at both chunk scales.

A five-point sweep of the relevance floor shows what removing the incidental
admission would cost: 0.34 is the lowest threshold that zeroes the instance-level
rate, and it moves sufficiency recall from 0.692 to 0.654 at snippet scale and
from 0.500 to 0.308 at page scale. Paying 19 recall points at page scale to drop a
row that arrives beside a relevant result is the wrong trade, and the roadmap's
own trigger was the case-level condition, not the instance-level one.

The shipped floor therefore stays 0.3. The decision is pinned by a test rather than
by a comment: `src/kb-sufficiency-benchmark.test.ts` reads the shipped
`config.json` values, runs the measurement, and fails if any case becomes
sufficient on non-relevant chunks alone. A future floor change must show a
non-zero case-level count and record its recall cost.

### D-144: Mark Retrieved Text Without Touching It (2026-11-16)

The security model carried one accepted residual: retrieved content that passed
the content policy still reached the caller as prose indistinguishable from the
server's own message, so a client had no signal that a page body was data. The
roadmap asked for an in-band marker that is additive and stays out of the result
payload.

REQ-138 adds a top-level `content_trust` block at the single envelope seam. Two
design choices are worth recording. First, the block is placed before compaction
and truncation, so it leads the JSON text the caller reads and cannot be cut off
by the response bound; compact output already preserves unknown top-level keys, so
no verbosity exception was needed. Second, no retrieved body is fenced, prefixed,
or otherwise edited. The earlier plan proposed delimiters around `fetch_page`
content; implementing it showed the conflict — the response bound clips the
serialized text, so a closing delimiter cannot be guaranteed, and report receipts
hash retrieved bodies (REQ-116/REQ-134), so adding bytes would change a digest a
downstream consumer depends on. A declaration the client can read is the honest
control; a delimiter that survives only below the truncation bound is not. `raw`
mode therefore returns its body verbatim and carries the marker on the structured
side, per REQ-001's plain-text clause. The residual narrows to a client that
ignores the marker, which no server-side marker can fix.

### D-145: Identity Is Derived, Never Trusted (2026-11-16)

Grouping results by `original_source` was deferred because the field has three
producer paths and no contract (D-139). The inventory asked by the roadmap is now
committed: two extract sites, one of them the generic normalizer's
`original_source | origin | source` mapping, one the configured `field_map`, one
the Yep provider's `source.url | site | name`; two merge sites carry the value
forward. A test reads every source file, classifies each mention as producer,
declaration, or reference, and fails when a new mention appears unclassified.

The rule derived from that inventory is deliberately narrow. Accept only http(s);
require a non-empty, non-root path, because a site root names a publisher and
grouping two articles by their publisher would merge distinct documents; case-fold
the host but preserve the path, because two case-different paths can be two
documents; drop query strings, fragments, and section or feed suffixes
(`/feed`, `/amp`, `/print`, `/rss`, `.rss`, `atom.xml`) because they change how a
document is served, not which document it is. The Yep producer satisfies the
roadmap trigger, so the reconciler can group by identity in the next increment.

### D-146: Group by Identity Before Similarity, and Never by Publisher (2026-11-16)

A feed, AMP, or tracking-parameter variant of a story is the same document served
differently, but reconciliation compared titles and snippets, and the boilerplate
those variants add is what pushes similarity below the collapse threshold. The
reconciler now derives a document identity (D-145) and collapses a shared identity
first, before any content comparison, merging the contributing providers and
preserving the original source. The ordering is deliberate: identity is a stronger
signal than content similarity, and running similarity first would let a variant
survive on the very boilerplate that made the grouping necessary.

The negative half matters as much. A publisher root yields no identity, so two
articles from one outlet never merge; a path case difference is two documents; a
malformed or non-http value is a group of one. Grouping therefore never reduces
the count of genuinely distinct results, so REQ-020g's requested-maximum guarantee
is untouched. Processing measures 1.000 recall, 1.000 precision, and 1.000
collapsed-total accuracy over 8 cases; the retrieval baseline is unchanged.
