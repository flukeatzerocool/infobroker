# Search measurement and ranking polish

Depth: standard · Changes how the software behaves: yes · Read time: ~7 min

## 1. What you asked for
*Did I get this right?*
You asked for a plan that closes the roadmap item "Search measurement and ranking polish": per-task measurement coverage plus an advisory live lane, a second attempt at embedding-based diversity with a measured result, a recency decay for news, and a real abort at the quality latency ceiling.

## 2. What changes for you
*Is this the change you expected?*
- The retrieval benchmark reports and enforces coverage per task type, so a task whose ranking is unmeasured is visible as a gap instead of passing silently.
- A separate live run can measure real providers on demand; it never gates the build.
- News results get an age-weighted ranking, quality mode stops waiting at its ceiling instead of only reporting it, and embedding-based diversity either ships with a measured gain or is recorded as rejected with the numbers.

## 3. Decisions I made for you
*Do any of these feel wrong?*
Standing rulings applied: D-067 (the gate is deterministic and offline), D-084 (no reorder without a recorded benchmark delta), and quality fusion stays opt-in per REQ-139.
1. **Task types come from the resolved dispatch table, not a hand-written list.** *Rejected:* a fixture-authored list. Why: a new chain, including one appended in configuration, would otherwise be unmeasured until someone remembers to add it. **Recommend: derive from configuration.**
2. **The live lane is a separate informational script outside the gate.** *Rejected:* an advisory job inside the fast gate. Why: network time and provider flakiness would still slow every session. **Recommend: separate script.**
3. **Recency weight is a true half-life measured from the newest dated result.** *Rejected:* absolute age from the current clock. Why: fixtures and tests would drift daily and the gate would go red without a code change. **Recommend: relative half-life.**
4. **The quality ceiling cancels the remaining fan-out and returns what already answered; when nothing answered by the ceiling it returns an error naming the ceiling.** *Rejected:* always returning partial success, which would make an empty answer look like a real one. **Recommend: partial success, error only when empty.**
5. **Embedding diversity is judged on the fusion subset with precision at five, against the same corpus under the current rule.** *Rejected:* shipping it behind a flag without a delta, and comparing against a number recorded on a different metric. Why: the first attempt lost precision and the rejection was recorded; repeating it needs a like-for-like comparison. **Recommend: measured acceptance.**

## 4. What could go wrong
*[my homework]*
- **The expanded corpus overfits to authored judgments.** You would notice scores that improve while real searches do not. Guard: author cases for realism, keep the case notes, and never tune a judgment to move a score. Likelihood: medium.
- **The recency decay drops older authoritative pages.** You would notice news answers favouring fresh but thin sources. Guard: the decay is a bounded multiplier with a fixed floor, not a filter, and the benchmark delta must be non-negative before it ships. Likelihood: medium.
- **The quality abort truncates a fan-out that would have answered quickly.** You would notice quality queries erroring when no provider answers inside the ceiling. Guard: the ceiling is configurable, already-answered providers still produce a response, and only the empty case errors. Likelihood: medium.
- **A provider ignores cancellation and holds its socket.** You would notice a slow quality request outliving the ceiling. Guard: the response is released by a deadline race, not by waiting for every provider to settle. Likelihood: low.
- **The live lane is mistaken for a gate.** You would notice a slow or red run being treated as a build failure. Guard: it is absent from the gate manifest, checked by a test, and exits 0 on partial data. Likelihood: low.
- **Case against doing this at all:** the corpus nearly doubles for a ranking feature with modest adoption, and the diversity retry may be rejected again. Likelihood: medium.

## 5. What it costs
*[my homework]*
- Up to six commits, roughly 2–3 weeks — estimated.
- Manual: one recorded benchmark run per ranking change, and one live run when providers are reachable — known.
- No new dependency; embeddings use the existing local model — known.

## 6. What I need from you
*[my homework, yours to overrule]*
- **Corpus size.** Default: one wide case per search task type (14 types). Six already exist; up to eight new cases are authored.
- **Recency knob.** Default: one config value, a half-life in hours, shipped at 72, with a fixed 25% maximum penalty.
- **If embedding diversity regresses again.** Default: record it as not taken with the numbers and leave the current diversity rule in place.

<!-- end decision brief -->

This is the plan doc. On approval it is copied to
`.opencode/plans/2026-12-01-search-measurement-ranking/plan.md` and `tasks.md`;
the AAR and its review-cap record are written there at close.

## Baseline

| Check | Result |
|---|---|
| `test-fixtures/retrieval` | 27 cases, k=5, baseline v1; six wide cases (8–9 results): `heat-pump-cold-climate`, `coral-restoration-costs`, `grid-storage-arbitrage`, `vaccine-cold-chain`, `school-air-quality`, `microplastics-drinking-water`; no case carries a task type |
| Dispatch table | 15 keys in `config.json`; `content_fetch` is a fetch chain, leaving 14 search task types; `getConfig().dispatch` is the resolved table the test reads, so a new shipped chain is covered by derivation (`dispatch_append` can add providers to an existing chain, which the coverage set already holds) |
| Retrieval report | `mean_precision` 0.498 reconciled / 0.463 raw; no per-task breakdown; `runBenchmark` reconciles only and never calls the fusion path |
| Quality ceiling | `config.quality.max_latency_ms` 4000; `src/index.ts:981-989` reports `within_latency` and never aborts |
| Cancellation | `src/index.ts:898-901` returns null for an aborted attempt with no circuit penalty, so a ceiling abort cannot bench a provider |
| Diversity | `src/fusion.ts:38-45` Jaccard similarity; `:83-102` MMR; `src/embed.ts` exposes `pairwiseSimilarity` and a deterministic local model |
| Recency | no age weighting in the ranking path; `published_date` survives normalization |
| Prior attempt | `2026-12-01-search-resilience/aar.md` D-F2: embedding MMR measured 0.456 precision against 0.462 and was reverted; the metric was fused precision, not the benchmark's `mean_precision` |
| `npm run check` | PASS, 23 gates, 214.1 s on the session tree at `60f317b` |

## Blast radius

| File | Change | Size | Gate |
|---|---|---|---|
| `src/retrieval-benchmark.ts` | optional `task_type` and `groups` on a case; per-task aggregate; `runFusionBenchmark` over cases with groups (fused lists scored against the same judgments); coverage helper reading the resolved dispatch table | M | typecheck, test |
| `test-fixtures/retrieval/queries.json` | task type on every case; up to eight wide cases so each search task type has one with 8–10 candidates; `groups` on a fusion subset with more than five candidates | L | test |
| `test-fixtures/retrieval/baseline.json` | version 2 with per-task and fusion aggregates and a `reason` field | M | test |
| `test-fixtures/retrieval/README.md` | coverage rule, fusion subset, refresh protocol | S | — |
| `src/retrieval-benchmark.test.ts` | coverage over `getConfig().dispatch`, per-task determinism, fusion aggregate beating provider order, a mutation check | M | test |
| `scripts/benchmark-retrieval.ts` | version 2 writer; `--update-baseline` requires `--reason <text>` and writes it | S | `check-script-discipline` |
| `scripts/benchmark-retrieval-live.ts` (new) | informational live lane: shebang, role header, `--help`, `--json`, exit 0/1/2; spawns the server through `src/lib/mcp-stdio.ts`, searches each corpus query live, scores returned URLs per task type | M | `check-script-discipline` |
| `scripts/lib/gate-manifest.test.ts` (new) | assertion that the live lane is not in the gate manifest | S | test |
| `package.json` | `benchmark-retrieval-live` script | S | `check-script-discipline` |
| `src/lib/stub-provider.ts` | `ignoreAbort` option: the stub keeps the response open and resolves at its delay even after the client disconnects, so the deadline race is exercised by a non-cooperative provider | S | typecheck, test |
| `src/recency.ts` (new) | relative half-life factor `0.5 ** (ageHours / halfLifeHours)`, bounded by a fixed floor; undated results unscaled; stable ties | M | test |
| `src/dedup.ts` | `orderByRelevance` gains an optional recency factor applied inside the ordering weight (the row has no score field to multiply afterwards) | M | test |
| `src/index.ts` | pass the news recency option into `orderByRelevance` (`finalizeResults`) only when `taskType === "news"` and reorder is on; quality fan-out abort controller, collect-as-you-settle groups, deadline race, `aborted`/`incomplete` reporting, `quality_latency_exceeded` error when no group completed | M | test |
| `src/config.ts`, `config.json`, `docs/defaults-register.md` | `ranking.news_recency_half_life_hours` default 72 with validation; `quality.max_latency_ms` row reworded from "reported" to "enforced" | M | `check-user-surface`, test |
| `src/fusion.ts` | injectable similarity for MMR; embedding-backed implementation alongside Jaccard | M | test |
| `src/quality-abort.test.ts` (new) | hermetic: cooperative fast stub plus a stub that ignores the abort and resolves at 2 s, ceiling 100 ms; response `aborted` under 1 s; the ignoring stub's abort counter increments; both-slow case returns `quality_latency_exceeded` under 1 s | M | test, `check-gate-coverage` |
| `src/recency.test.ts` (new) | half-life math, the 25% floor, undated results, ties, no wall clock | S | test |
| `infobroker.md` | REQ-130 per-task reporting and coverage; REQ-139 abort, partial delivery and the empty-ceiling error | M | `validate-spec` |
| `README.md` | measurement and quality-ceiling promises reconciled | S | `validate-readme` |
| `CHANGELOG.md` | behaviour changes recorded | S | pipeline |

No new REQ, so the manifest row, the §D coverage map, and the runtime
behavioural-config list gain nothing; the two amended bodies stay inside the
Appendix B limits (each adds one clause). REQ-139 gains a third outcome
(aborted partial, aborted empty), so the test carries a clause tag per branch.

## Tasks

- **E1 — Corpus and coverage.** Add optional `task_type` and `groups` to `RetrievalCase`. Tag all 27 cases; assign the six existing wide cases where they belong and author up to eight more so every search task type in `getConfig().dispatch` (`content_fetch` excluded) has a case with 8–10 candidates. Add `groups` (per-provider raw lists) to a fusion subset whose cases carry more than five candidates so MMR actually selects.
- **E2 — Report and gate.** Aggregate per task type; add `runFusionBenchmark(cases, { maxResults: k, lambda: 0.7, k: 60 })` that fuses the `groups` and scores the fused order against the same judgments. Extend the test to assert (a) coverage of every resolved task type, (b) determinism, (c) the fusion aggregate beats the unfused baseline — defined as the first group's provider order, which is what the chain would have returned — (d) a mutation that drops RRF consensus (score only the first group) lowers the fusion aggregate. Regenerate `baseline.json` at version 2 through the script with a recorded reason.
- **E3 — Advisory live lane.** `scripts/benchmark-retrieval-live.ts` spawns the server through `src/lib/mcp-stdio.ts`, runs each corpus query against live providers, scores the returned URLs with the existing scorer, prints per-task precision/recall/MRR/nDCG plus a JSON mode, and exits 0 on partial data, 1 on unreadable fixtures, 2 on a fatal error. Add the npm script and a manifest test asserting absence.
- **E4 — Embedding diversity.** Add an injectable similarity to `mmrSelect`; implement the embedding-backed variant from `src/embed.ts`'s local model. Compare, on the fusion subset only: fused precision at 5 under Jaccard against the same under the embedding model, both deterministic. Ship only when the embedding mean precision is greater than or equal to the Jaccard mean; otherwise revert the variant and record both numbers and the per-case table in the AAR and the roadmap closure note.
- **E5 — News recency.** `rescaleRecency(results, { halfLifeHours })` returns a factor per result: `ageHours = newestDatedPublished - resultPublished`, `factor = 0.5 ** (ageHours / halfLifeHours)`, bounded to `0.75 + 0.25 * factor` so the maximum penalty is 25% and nothing is filtered. Undated results take factor 1; ties keep the prior order. `orderByRelevance` (`src/dedup.ts`) takes the factors as an optional ordering input and applies them inside its weight, because the ordered rows carry no score to multiply afterwards. `finalizeResults` supplies the factors only when `taskType === "news"` and reorder is on, so quality mode keeps RRF order. Add `ranking.news_recency_half_life_hours` (default 72) with validation, the register row, and the config test.
- **E6 — Quality abort.** Create an `AbortController`, arm `setTimeout(max_latency_ms)`, pass the signal to each `attempt`, and collect each group as it settles. Race the collected set against a deadline promise so a provider that ignores cancellation cannot hold the response; on deadline, abort the controller and use the groups collected so far. Always emit `meta.quality.aborted` (true on the abort path, false otherwise) and define `meta.quality.within_latency` as `aborted ? false : elapsed <= max_latency_ms`. When no group completed, return `[ERROR]` with code `quality_latency_exceeded` and a remediation naming the ceiling. Hermetic tests: cooperative fast stub plus a stub that sets `ignoreAbort` and resolves at 2 s (aborted partial under 1 s, the ignoring stub's abort counter incremented) and both-slow (error under 1 s). REQ-139's two new branches carry named clause tags in the test (`aborted-partial`, `aborted-empty`).
- **E7 — Deltas.** Run `benchmark-retrieval` before and after E4, E5 and E6 where they affect ranking; record each delta in the AAR. Refresh the baseline only after an accepted change, with the reason recorded.
- **Commit split.** E1+E2 one commit unless the fixture diff exceeds ~300 lines, in which case the corpus is split into two commits by task group; E3, E4, E5 and E6 one commit each. Six commits maximum, no AI steps, `npm run check:fast` green at each boundary.

## Verification

- Benchmark determinism: two runs over the final corpus produce identical reports (the test asserts equality).
- Coverage: the coverage test derives its required set from `getConfig().dispatch`, so a shipped chain key or `dispatch_append` entry without a wide case fails it; no manual probe is relied on.
- Abort: the hermetic tests are wall-clock bounded but generous (100 ms ceiling, 2 s stub, 1 s assertion).
- Recency: fixed dates only; no wall-clock read in the test.
- `npm run check` green; `check-script-discipline` and `check-gate-table` cover the new script and the manifest test.

## Risks and rollback

- Risk: corpus authorship dominates the increment. Mitigation: E1/E2 are one commit; the ranking work does not start until the corpus gate is green.
- Risk: the live lane leaks into CI. Mitigation: no manifest entry, and the manifest test fails if one appears.
- Risk: a provider ignores the abort. Mitigation: the deadline race bounds the response, and the hermetic test uses a stub that ignores the abort and still resolves at 2 s, so the race path is exercised rather than assumed.
- Risk: aborted requests hide a slow provider. Mitigation: accepted by design — a client-side cancellation is not a provider failure; `inspect_providers` health probes remain the signal.
- Rollback cost: 1 — each increment is reversible; the baseline is regenerated from the corpus, which is itself versioned.

**Done bar:** every search task type in the resolved dispatch table has at least one wide case (8–10 candidates); the benchmark reports per-task and fusion metrics, and the fusion aggregate beats the unfused first-provider order; the live lane exists, runs, and is absent from the gate by a test; embedding diversity either ships with a recorded non-negative precision-at-5 delta or is recorded as not taken with both numbers; news recency ships inside the ordering weight with a deterministic relative half-life test, the 25% floor, and a recorded delta; quality mode aborts at the ceiling, returns partial results, defines `within_latency` as false when aborted, and errors with `quality_latency_exceeded` when nothing answered, proven by a cooperative and a non-cooperative stub; REQ-130 and REQ-139 amended with branch clause tags, README reconciled, `npm run check` green; the roadmap item is removable.

**Review cap:** 2 passes
