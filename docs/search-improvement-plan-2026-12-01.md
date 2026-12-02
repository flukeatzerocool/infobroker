# Search architecture improvement plan — 2026-12-01

> Superseded by the 2026-12-02 licence-compliance plan; provider recommendations are historical.

Status: proposed. Roadmap entry: `ROADMAP.md` → Search architecture improvement plan.
Evidence base: `docs/search-architecture-review-2026-12-01.md`.

## Why this plan exists

The architecture review compared the search pipeline with the spec and with 44
graded sources. It found the dispatch, resilience and reconciliation layers
sound, and four clusters of work:

1. **Contract drift.** `search_web` assembles its response in each return path
   instead of once. The `priority: quality` branch returns before the response
   shaper, so it skips content policy (REQ-097), the blocklist and domain policy
   (REQ-020h), reconciliation (REQ-020g), KB blend (REQ-076a), auto-index
   (REQ-064), `processing` (REQ-133), `direction` (REQ-131) and
   `ignored_params` (REQ-020d). Research, KB-first, deferred and empty paths
   miss `processing`; research, suggest and expand miss `direction`.
2. **Query dialect gap.** Every adapter forwards the caller's string into its
   native parameter. `parseQuery` reports operators but does not translate or
   strip them, and the capability set marks Wiby and Yep as operator-capable
   although neither documents operators (REQ-124).
3. **Coverage.** The `archive` task degrades to a general web search; the
   academic chain is failover rather than coverage; `page` is advertised but
   implemented by no provider; `time_range` is honoured by two of 26 providers;
   `max_results` above 10 is silently short-delivered.
4. **Measurement.** The retrieval benchmark covers 27 synthetic cases, 19 of them
   with four or fewer candidates, and exercises only `reconcileResults` — not
   fusion, MMR, source quality or the provider path (REQ-130).

The plan is four increments plus a baseline repair. Each increment is
independently shippable, has its own done bar, and leaves `npm run check` green.

## Baseline

`npm run status` at plan time: 9 unpushed commits, oldest 6.0 h, version
2026.11.16, one open roadmap item.

`npm run check` fails at `audit`: one high (`minimatch@11.0.4` via
`markdownlint-cli`), four low (`katex` chain, accepted under D-080). Every gate
before `audit` passed; the three gates after it did not run. The high is
dev-only and not in the packed tarball, but the gate is red, so it is fixed
first as its own commit.

## Increment 0 — Baseline repair

**Slug:** `2026-12-01-baseline-audit`
**Estimate:** less than one day.

| Task | Detail |
|---|---|
| 0.1 | Run `npm audit fix` without `--force`; confirm it moves `minimatch` to `>=11.0.8` inside `markdownlint-cli`'s `~11.0.9` range and leaves the `katex` lows alone. |
| 0.2 | If `audit fix` proposes a semver-major (the `katex` chain), stop and schedule a decision instead of forcing. |
| 0.3 | Re-run `npm run check`; confirm all gates green. |

**Done bar:** `npm run audit` passes at high/critical, the lockfile diff contains
only the `minimatch` update, and `npm run check` is green.

**Rollback:** revert the lockfile commit; the finding is dev-only.

## Increment A — Search contract repair

**Slug:** `2026-12-01-search-contract-repair`
**Estimate:** 1.5–2 weeks, five commits.
**Depends on:** Increment 0.

### A1 — One response finalizer

Extract `finalizeSearchResponse()` from `buildSuccess` (`src/index.ts:793-970`).
It takes the surviving results, the serving provider, the request context and
the KB cache rows, and applies:

- content policy and auto-index (REQ-097, REQ-064);
- blocklist and `include_domains` policy (REQ-020h);
- optional content reconciliation (REQ-020g);
- KB blend (REQ-076a);
- `processing` (REQ-133);
- `direction` (REQ-131);
- `ignored_params`, `ignored_operators`, `language_unsupported`
  (REQ-020d, REQ-124, REQ-128);
- blocked, collapsed, policy and domain counts.

Call it from every successful path: suggest (`:327`), expand (`:344`), research
(`:369`), deferred (`:409`), KB-first (`:486`), quality (`:774`), no-results
(`:1091`) and the normal path. Quality mode keeps RRF order and `found_by`; the
finalizer runs the filter and report stages without reordering.

**Test:** a path matrix asserting every successful `search_web` response carries
`processing` and `direction`; a quality fixture with a blocklisted host, a
restricted `include_domains`, a policy-flagged snippet and `time_range` supplied.

### A2 — Operator model

Correct `OPERATOR_CAPABLE` (`src/query.ts:17-24`): remove Wiby and Yep, scope
Marginalia to title phrases, record Mojeek's missing `filetype:`. Strip
unsupported operators before dispatch and keep reporting them. Amend REQ-124 to
say operators are passed only to providers that support them.

**Test:** every adapter's emitted query for `site:x "y" -z filetype:pdf`, and a
property test that a non-capable provider receives an operator-free query.

### A3 — Archive topic search

Add `advancedsearch.php` to `src/providers/internet_archive.ts` for `search()`:
Solr `q`, `fl[]`, `rows`, `page`, `output=json`; map identifiers to
`archive.org/details/<id>`; keep `wayback/available` for `fetchPage`. Report
`numFound` in the provider metadata.

**Test:** a fixture with a topic query and a non-zero `numFound`; a fixture with
zero hits returns empty and lets the chain advance.

### A4 — Pagination

Add offsets for Wikipedia (`sroffset`), Mojeek API (`s`), arXiv (`start`),
Semantic Scholar (`offset`), OpenAlex (`page`) and Crossref (`offset`); add
`page: true` to `SUPPORTED_OPTIONS` for those. Providers without an offset keep
reporting `page`.

**Test:** page 2 differs from page 1 on a fixture; `ignored_params` omits `page`
for capable providers and keeps it for the rest.

### A5 — `ignored_params` clarity

Stop reporting `content_type` as ignored when the server applied it
(`src/chain.ts:33`, `src/index.ts:693`); add a `server_filters` field or an
equivalent distinction and clarify REQ-020d.

**Test:** `content_type: "docs"` reports the filter as applied, not ignored.

### Increment A done bar

Every successful search path emits `processing` and `direction`; quality mode
honours content policy, blocklist, domain policy and auto-index; operator,
archive and page fixtures pass; `npm run check` green.

### Increment A risks

The finalizer can double-collapse or reorder in quality mode; the test matrix
must pin RRF order. `content_type` is asserted as ignored in `chain.test.ts`, so
A5 changes a test with the behaviour.

## Increment B — Provider query dialects

**Slug:** `2026-12-01-provider-query-plan`
**Estimate:** 2–3 weeks.
**Depends on:** Increment A (the path matrix and fixtures are reused).

### B1 — Declarative dialect table

Add `src/query-dialects.ts` with one record per provider: field prefixes,
boolean operators, phrase and exclusion encoding, date-filter form, domain-filter
form, result and offset parameters, and a `lossy` note. Unknown providers default
to passthrough. Extend `SearchOptions` with a compiled `constraints` object.

### B2 — Compiler and constraint translation

Compile quoted phrases, exclusions, `site:`, `filetype:` and `time_range` into
the target dialect. First slice: OpenAlex, Crossref, Europe PMC, arXiv, GitHub,
Hacker News, GDELT, SEC, Exa, Tavily, Yep.

Mapping examples:

| Constraint | Target |
|---|---|
| `time_range=month` | OpenAlex `from_publication_date`, Crossref `from-pub-date`, arXiv `submittedDate`, GitHub `created:>=`, HN `numericFilters`, GDELT `timespan`, SEC `startdt` |
| `site:example.com` | Exa `includeDomains`, Tavily `include_domains`, GitHub `repo:`, Wikipedia `site:` |
| `filetype:pdf` | provider-native type filters where they exist; otherwise strip and report |

### B3 — Fixtures

One fixture per dialect asserting the emitted URL or body, plus a property test
that an unknown provider receives the raw query and its operators are reported
as ignored.

### Increment B done bar

Every provider with a documented dialect has a fixture; unknown providers pass
through unchanged; a new REQ (for example REQ-140, "Provider query dialects")
passes `validate-spec`; `npm run check` green.

### Increment B risks

Maintenance: providers drift independently (Yep's endpoint, Bing's retirement,
Exa's schema). Mitigation: declarative table, passthrough default, fixtures
instead of live calls. Lossy mappings must be reported, not hidden.

## Increment C — Academic coverage and opportunistic fusion

**Slug:** `2026-12-01-academic-coverage`
**Estimate:** 2–3 weeks, benchmark-gated.
**Depends on:** Increment B.

### C1 — Academic fan-out

Query Semantic Scholar, OpenAlex and arXiv in parallel (bounded three), merge by
DOI, arXiv ID then title plus year, reusing `reconcileResults`. Apply the D-072
reasoning — aggregation across the academic chain — to `search_web`.

### C2 — Snowballing

Add citation and reference expansion for a known seed: Semantic Scholar
`/paper/{id}/citations|references`, OpenAlex `cites:`, capped and reported as
`meta.snowballed`.

### C3 — Europe PMC synonym expansion

Pass `synonym=true` and fielded `MESH:` when the task type is academic and the
query carries a medical term.

### C4 — Opportunistic fusion (optional)

When hedging or fallback already produced a second list within a grace window,
fuse it instead of discarding it. Amend REQ-139 to permit this on the fast path.
Gate on a benchmark comparing the fast path, two-list fusion and quality mode.
If the benchmark shows no gain, keep the fast path and record the decision.

### Increment C done bar

Academic coverage improves on the benchmark with no latency regression beyond
the configured ceiling; C4 either ships with a measured gain or is recorded as
not taken; `benchmark-retrieval` baseline is refreshed with a recorded reason.

### Increment C risks

Rate limits: Semantic Scholar 1 rps with a key, arXiv 3 s pacing, Europe PMC
about 10 rps. Quota consumption triples for academic queries; the fan-out must be
bounded and reported. Merging by DOI misses works with inconsistent identifiers;
title plus year is the fallback.

## Increment D — Resilience and measurement

**Slug:** `2026-12-01-search-resilience`
**Estimate:** 1–2 weeks, parallel with A–C.

### D1 — Documented surfaces

Replace CSS scraping where a documented JSON surface exists: Wiby `/json/`,
Marginalia API v2 (public key, rate-limited), Archive.org advanced search. Keep
the HTML parser as a fallback.

### D2 — Measurement

Grow the replay corpus to at least one wide case (8–10 candidates) per task type;
add a full-pipeline fixture that exercises RRF and MMR; add per-provider yield and
overlap from `recordSearchYield`; add an advisory live lane outside
`npm run check` (D-067 keeps the gate deterministic).

### D3 — Ranking polish

Use the shared embedding similarity in MMR instead of Jaccard; add a rescaled
recency decay for news; enforce the quality latency ceiling with an abort.

### Increment D done bar

The corpus has per-task coverage; a deliberately degraded reconciler or fusion
fails the benchmark; ranking changes carry a recorded baseline delta;
`npm run check` green.

### Increment D risks

Corpus authoring cost and overfitting to authored judgements. The advisory live
lane must never gate; D-067 is explicit.

## Sequence, spec, and review

**Sequence:** 0 → A → B → C, with D in parallel. A is a correctness cluster and
its path matrix is the harness B and C reuse.

**Spec binding:** every behavioural change updates its REQ in the same commit and
the README when the tool surface or promises change. A amends REQ-124 and
clarifies REQ-020d; B adds a REQ; C amends REQ-020a and REQ-139; D amends
REQ-130 and, if the method is named, REQ-139.

**Review:** one AAR per increment, review cap two passes. A red baseline is
fixed first, never folded into feature work. Each increment is one commit unless
it exceeds about 300 changed lines, in which case it splits by concern (A is
planned as five commits).

**Out of scope:** enabling three-provider fusion for every task type (REQ-139,
quotas); re-adding Brave (D-077); live network in the gate (D-067); reordering
the academic chain without a benchmark (D-084).

## Estimate

| Increment | Estimate | Cumulative |
|---|---|---|
| 0 | < 1 day | < 1 day |
| A | 1.5–2 weeks | ~2 weeks |
| B | 2–3 weeks | ~5 weeks |
| C | 2–3 weeks | ~7–8 weeks |
| D | 1–2 weeks | parallel |

Estimates are maintainer-days with the existing gate harness, not calendar
commitments.

## Decision points

1. Increment 0 proceeds as a lockfile-only fix; no `--force`.
2. Increment A's five commits are the default split.
3. Increment B's new REQ is written before the compiler.
4. Increment C's C4 is allowed to fail its benchmark and be recorded as not
   taken.
5. Increment D's live lane is advisory only.
