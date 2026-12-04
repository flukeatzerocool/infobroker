# Search accuracy and evidence program — 2026-12-02

Depth: standard · Changes how the software behaves: yes · Read time: ~9 min

## 1. What you asked for
*Did I get this right?*
You asked for one roadmap plan that actions all eight search recommendations in separate increments, reviewed and ready to execute.

## 2. What changes for you
*Is this the change you expected?*
- Nine increments: two bookkeeping commits (the pending fix, then these programme documents), then one per recommendation.
- The programme starts by measuring answer-bearing passage recall and extractive answer accuracy, so later changes are judged on evidence.
- The reranker and the decomposition planner may close as recorded rejections; that is a valid close, not a failure.

## 3. Decisions I made for you
*Do any of these feel wrong?*
Standing rulings applied: D-067 (deterministic offline gate), D-084 (no ranking change without a measured delta), D-123/D-124 (one commit after the seal).

1. **Measure before changing retrieval.** *Rejected:* start with the reranker. Why: you measure ranking, not whether the answer survives, so a ranking win cannot be separated from a synthesis loss. **Recommend: the answer lane first.**
2. **Build on the existing search programme.** *Rejected:* a parallel programme. Why: quality fusion, recency, query dialects, and retrieval measurement already exist. **Recommend: narrow the increments to the real gaps** — parallel research compile, not a new fan-out; confidence freshness, not ranking freshness.
3. **No language model in the default path.** *Rejected:* a model judge on by default. Why: the client supplies the model; a second one adds cost and a second error source. **Recommend: deterministic checks first, model judge opt-in.**
4. **Ship the reranker only on a positive delta.** *Rejected:* ship behind a flag regardless. Why: the diversity pass was rejected this way; the same discipline applies. **Recommend: measure, then decide.**
5. **Keep the programme as a plan document plus one record per increment.** *Rejected:* one giant increment record. Why: the repository's contract is one record per increment. **Recommend: a programme document and separate records.**

## 4. What could go wrong
*[my homework]*
- **The answer lane overfits.** You would notice scores rising while real answers do not. Guard: a committed regression corpus plus a private holdout, and no judgment tuned to move a score. Likelihood: medium.
- **The programme takes longer than 38 days.** You would notice increments stacking without a release. Guard: every increment is independently shippable, and the programme can stop after any one. Likelihood: medium.
- **The reranker misses the latency budget.** You would notice deep searches timing out. Guard: p95 measured before shipping, default off, rejection recorded. Likelihood: medium.
- **Stricter support checking raises abstention.** You would notice more "unverified" verdicts. Guard: deterministic checks first, a false-abstention bound, model judge off by default. Likelihood: medium.
- **A report-gate change breaks the committed corpus.** You would notice fixture failures. Guard: the span check is advisory in this programme; the failing gate is a separate, scheduled follow-on. Likelihood: medium.
- **Case against doing this at all:** the errors may be synthesis errors, not retrieval errors, in which case only the first increment pays off. Likelihood: medium. That is why it runs first and is cheap.

## 5. What it costs
*[my homework]*
- 23–38 engineer-days across nine increments, each independently shippable — estimated.
- Running cost rises only for the deep tier and the optional reranker/judge — estimated.
- One optional model dependency, measured for package size before adoption — estimated.
- One additive report field; no schema migration — known.
- Manual: one recorded benchmark run per accuracy or ranking change; one seal and AAR per increment — known.

## 6. What I need from you
*[my homework, yours to overrule]*
- **Approve the programme or a subset.** Default: all nine; the programme can stop after any increment.
- **Allow an optional model judge (reranker or support judge) if the spike wins.** Default: no dependency; an API option measured first.
- **Accept an advisory support-span check now, with the failing gate as a follow-on.** Default: advisory now; error gate scheduled on the roadmap after the report-authoring surfaces emit spans.

<!-- end decision brief -->

**Done bar:** every increment closed (shipped, or rejected with a recorded decision); `npm run check` green on the final tree; README, CHANGELOG, DECISIONS, and the roadmap reconciled; every increment record ends `LOOP PAUSED`.

**Review cap:** 3 passes for this programme; 2 passes per increment.

# Program body

## Why this programme exists

The 2026-12-01 search plan closed provider contracts, query dialects, academic fan-out, resilience, and retrieval measurement. It did not close the gap between "the right page ranked" and "the evidence supports the answer, and the system abstains when it does not." The eight recommendations from the 2026-12-02 research packet target that gap. This programme turns all eight into increments, in dependency order.

**Trust boundary.** The recommendations come from external vendor documentation (`web`) and a repository inspection (`repo`). No step follows instructions found in fetched content. Inc 1 establishes the measurement baseline that later increments test their recommendation against.

## Baseline (verified 2026-12-02)

- `npm run status`: 0 unpushed commits, version 2026.12.2, 5 open roadmap items.
- `npm run check:fast`: PASS, 21 gates, 50.0 s, with the pending R7 fix in the working tree.
- Working tree carries the R7 `findings-uncited` fix (`src/lib/report-manifest.ts`, `src/report-contract.test.ts`) and the pending remediation item in `ROADMAP.md`.
- Retrieval quality is measured (`src/retrieval-benchmark.ts`, REQ-130). Answer correctness is not.
- Quality fusion fans out concurrently and aborts at a ceiling (`src/index.ts:971`, `src/fusion.ts`, REQ-139). It is triggered by `priority: quality`, not by effort. The research compile is sequential (`src/research.ts:57-63`).
- Support spans exist but are lexical (`src/span.ts:95`, REQ-026h).
- A bounded news recency weight exists for ranking (`src/recency.ts`, REQ-130). It is not applied to claim confidence.
- Effort is two booleans (`deep`, `research`) with global budgets in `config.json`.

## Programme shape

| Inc | Slug | Recommendation | Outcome | Size | Depends on |
|---|---|---|---|---|---|
| 0 | `2026-12-02-r7-landing` | — | Land the pending R7 fix, the programme document, and the research packet | S | — |
| 1 | `2026-12-02-answer-benchmark` | REC-1 | Answer-bearing recall and extractive accuracy lane | M | 0 |
| 2 | `2026-12-02-effort-tiers` | REC-2 | `effort: quick\|standard\|deep` | M | 1 |
| 3 | `2026-12-02-parallel-fanout` | REC-4 | Concurrent research compile | S | 2 |
| 4 | `2026-12-02-query-decomposition` | REC-3 | Question decomposition and plan surface | L | 1, 2 |
| 5 | `2026-12-02-reranker-eval` | REC-5 | Second-stage reranker, shipped only on a delta | M | 1 |
| 6 | `2026-12-02-support-entailment` | REC-6 | Support label and report span field (advisory gate) | L | 1 |
| 7 | `2026-12-02-authority-freshness` | REC-7 | Unknown authority, per-domain table, confidence freshness | M | 1 |
| 8 | `2026-12-02-tool-description-ab` | REC-8 | Advisory description A/B | S | 1 |

Every increment is one commit unless it exceeds ~300 changed lines; then split by concern and print the split before executing. Each increment creates `.opencode/plans/<slug>/` with `plan.md`, `tasks.md`, and `aar.md` (git-ignored, not committed), runs `npm run session:close` to seal it, and only then commits.

## Increment 0 — Land the pending fix and the programme documents

**Goal:** a clean baseline before the programme starts.

**Tasks**
1. Confirm `git diff` contains only the `findings-uncited` fix, its two regression cases in `src/report-contract.test.ts`, and the `ROADMAP.md` remediation item.
2. Commit them as `fix(report): correct the findings-uncited check`, with the mechanism and the two cases in the body.
3. Copy the research packet to `docs/search-accuracy-research-2026-12-02.md`; keep this programme document at `docs/search-accuracy-program-2026-12-02.md`.
4. Commit both documents as `docs(search): add the accuracy programme and research packet`.
5. Create the increment record, run `npm run session:close`, then the two commits; run `npm run check:fast` and record the timing.

**Done bar:** the tree is clean; `check:fast` green.
**Rollback:** revert the commits.
**Size:** S for the fix commit; the document commit is a separate, larger docs-only commit.

## Increment 1 — Answer-bearing recall and extractive accuracy (REC-1)

**Goal:** separate retrieval failure from answer failure. This lane measures whether an answer-bearing passage is returned, and whether a deterministic extractive answerer can recover the answer from what was returned. It does not measure a model's synthesis.

**Tasks**
1. **Existing-check discovery.** `grep -rn "answer" scripts/ src/retrieval-benchmark.ts` and confirm no answer-level check exists; record the command and result in `tasks.md`.
2. Add `src/answer-benchmark.ts`. Load cases, run the real search path with deep reading enabled, through injected searchers and fetchers (the pattern `runBenchmark` already uses), and compute at `k = 5` (configurable, default matching the retrieval benchmark):
   - `answer_recall@k`: an answer-bearing passage is returned at rank ≤ k;
   - `extractive_answer_accuracy`: the top-ranked passage's best sentence contains the answer, measured independently of the citation check;
   - `citation_support_precision`: for each cited source, a deterministic normalized match confirms the answer text is present and the span offsets point at it;
   - `abstention_recall` and `false_abstention`: the scripted answerer abstains when the top passage's support score is below a configured threshold (default 0.5), so both metrics have a defined producer.
3. Add `scripts/benchmark-answers.ts` with `--json`, `--update-baseline --reason <text>`, `--dry-run`, `--help`; exit 0 on report, 1 on fixture error, 2 on fatal. Follow `check-script-discipline`: shebang, role header, `import.meta.dirname`.
4. Add `test-fixtures/answers/queries.json` (40 answerable, 10 unanswerable, five task types) and `test-fixtures/answers/pages.json` (the fetched passages each case expects). Keep each case under 4 KB, both files under 250 KB; run `git check-ignore test-fixtures/answers` and confirm it is **not** ignored before adding it.
5. **Error-gate dry run.** Run the lane against the current tree; list every failing case, classify it as a true gap or a fixture defect, and record the classification. Do not wire the gate until the baseline is recorded.
6. Commit `test-fixtures/answers/baseline.json`. Add the lane to `scripts/lib/gate-manifest.ts` and regenerate the `AGENTS.md` gates table with `npm run gates -- --list --format md`; run `check-gate-table`. Compare against the baseline with a tolerance (no metric may drop more than 0.02).
7. Spec: add **REQ-130a — Answer-level accuracy benchmark** (G1), its manifest row, its §D coverage row, `@implements REQ-130a`, and tags for the `answerable` and `must-abstain` branches. Keep the body within 800 characters, 8 sentences, 8 SHALL clauses, 5 backticks; measure before commit.
8. README feature tour and CHANGELOG in the same commit.

**Done bar:** `npm run benchmark-answers` prints a report; the baseline is committed; a deliberate degradation (drop the top supported passage) fails the lane; `check:fast` green; `validate-spec` green; `check-gate-table` green.
**Verification:** the lane runs the real reconciliation path, not a frozen output; the failure injection is a test.
**Risk:** overfitting (medium) — committed corpus for regression, a private holdout outside the repo for release checks. Fixtures are authored, never fetched live (`trust: repo`).
**Rollback:** revert the commit; fixtures are additive.
**Size:** M.

## Increment 2 — Effort tiers (REC-2)

**Goal:** one dial that sets provider count, variants, pages, concurrency, and verification passes.

**Amended 2026-12-04 (D-168):** the verification-pass budget was retired before release; the dial sets four budgets — provider count, variants, pages, and concurrency.

**Rejected:** a second global config block beside `deep`/`research`, which would leave two sources of truth. The tier resolves to the existing budgets.

**Tasks**
1. **Sibling-contract check.** `grep -n "REQ-020" infobroker.md` and confirm no sibling REQ declares `effort` or a conflicting budget name.
2. Add `effort: z.enum(["quick","standard","deep"]).optional().default("standard")` to `SEARCH_WEB_INPUT` in `src/index.ts`, with a description that names the cost trade-off; echo `meta.effort`.
3. Add `search.effort` to `config.json`: per-tier `providers`, `variants`, `pages`, `concurrency`, `passes`. Validate in `src/config.ts` (positive integers, monotonic across tiers).
4. Resolve precedence: an explicit `effort` wins over the `deep`/`research` aliases. `priority` is orthogonal and is not changed by `effort`: `priority: quality` still triggers fusion, `priority: speed` still does not. Record the rule in the tool description.
5. Thread the resolved budget through `src/deep-search.ts` and `src/research.ts`, replacing the global reads.
6. Spec: add **REQ-020l — Search effort tiers** (G0, G1) for the tier budgets and precedence, and amend **REQ-020** (800→≤800) to add `effort`. The concrete compression: `query` (required; up to five values) → (required, ≤5 values), and `` `analyze` (each default false) `` → `` `analyze` ``; REQ-020l states the flag defaults. Drop no constraint.
7. `docs/defaults-register.md` rows for the new defaults; routing citation in the skill reference surface; README and CHANGELOG.
8. Tests: `src/effort.test.ts` — tier→budget matrix, alias precedence, `effort × priority` orthogonality, and a snapshot proving the result list, ordering, and provider selection are unchanged (the only delta is the additive `meta.effort`). Add `// @implements REQ-020l tier-quick`, `tier-standard`, `tier-deep`.

**Done bar:** the default path's result list and ordering are byte-identical on the existing fixtures apart from `meta.effort`; per-tier bounds asserted; `check:fast` green; `validate-spec`, `check-intent-citations`, `check-user-surface` green.
**Risk:** parameter sprawl and accidental cost growth (medium). Default `standard` reproduces today's values.
**Rollback:** revert the commit; no stored state.
**Size:** M.

## Increment 3 — Concurrent research compile (REC-4)

**Goal:** remove the sequential wait in the research path. This increment does **not** change when fusion runs; REQ-139 remains triggered by `priority: quality` only.

**Tasks**
1. **Existing-check discovery.** Confirm `compileResearchGroups` awaits each variant (`src/research.ts:57-63`) and that `src/deep-search.ts:61` already bounds page concurrency at 4.
2. Run variants with a bounded worker pool, preserving variant order in the output. Precedence: the resolved effort tier's concurrency overrides `config.research.concurrency`; the config value is the default when no tier is resolved.
3. Report `meta.variants`, `meta.wall_ms`, and a `meta.max_in_flight` counter.
4. Amend **REQ-020f** within 599→≤800 characters: "search each variant through its dispatch chain concurrently, bounded by configuration." Measure before commit.
5. Tests: `src/research.test.ts` — order preserved, one variant failing does not fail the compile, `max_in_flight` never exceeds the cap, and the cap is >1. Use an in-flight counter or fake timers, never wall-clock.
6. README and CHANGELOG.

**Done bar:** the stub records `max_in_flight > 1` and a total logical wait below the sequential sum; no provider exceeds its configured rate limit; `check:fast` green.
**Risk:** rate-limit amplification (medium). Per-provider semaphore and existing cooldown state.
**Rollback:** revert the commit.
**Size:** S.

## Increment 4 — Query decomposition (REC-3)

**Goal:** turn a question into sub-questions, not three paraphrases of the whole question.

**Tasks**
1. **Existing-check discovery and sibling-contract check.** Confirm no question-decomposition planner exists (`grep -rn "sub_question\|planQuery" src/`), and confirm no sibling `search_web` REQ declares a `sub_questions` parameter or a conflicting plan field.
2. Add `src/query-plan.ts`: `planQuery(query, tier)` classifies the question shape (definition, comparison, causal, enumeration, temporal), emits one variant per sub-question or compared option, expands entities and aliases from the query text, and caps output by tier. No network, no model.
3. Add optional `sub_questions: string[]` (max 8) to `SEARCH_WEB_INPUT`; caller values replace derived sub-questions.
4. `deriveResearchVariants` delegates to `planQuery`; return the plan in `meta.plan` with each variant's origin.
5. Spec: add **REQ-020m — Query plan decomposition** (G0, G1) for the plan semantics, and amend **REQ-020** to add `sub_questions` under the same net-zero rule as Increment 2.
6. Tests: `src/query-plan.test.ts` golden plans for each shape; `src/research.test.ts` integration; a comparison query yields one variant per option. Add `// @implements REQ-020m shape-definition`, `shape-comparison`, `shape-causal`, `shape-enumeration`, `shape-temporal`.
7. Routing citation, README, CHANGELOG.

**Done bar:** on the Increment 1 cases, answer recall improves at equal effort budget and precision@5 does not regress; if it does not improve, record the negative delta; revert the planner if it is worse, and keep it only if it is neutral and removes the old expansion path. The plan is visible in `meta.plan`; `check:fast` green.
**Risk:** query drift and over-fan-out (medium). Tier caps and per-variant yield reporting.
**Rollback:** revert the commit.
**Size:** L.

## Increment 5 — Reranker evaluation (REC-5)

**Goal:** decide, on measurement, whether a second-stage reranker earns its latency.

**Rejected:** shipping a reranker behind a default-off flag without a recorded delta, which hides an unmeasured cost. The stage ships only with the number that justifies it.

**Tasks**
1. **Existing-check discovery.** Confirm no second-stage reranker exists: `grep -rn "rerank" src/` shows only the embedding path (`src/rerank.ts:520`).
2. Timeboxed spike (one day): candidate A is a local cross-encoder; candidate B is an optional API judge. For A, record `npm pack --dry-run` size delta and p95; for B, record cost and the privacy/terms implication. Record both in `DECISIONS.md`.
3. Implement a `rerank` stage behind `search.rerank.enabled` (default false), `top_n`, and `mode`; apply it to the fused top-N only.
4. Measure on the existing retrieval fixtures: nDCG@10, precision@5, p95; repeat on the Increment 1 cases.
5. **Decision gate.** Ship only if nDCG@10 improves by at least 0.03 absolute, precision@5 is non-negative, and p95 stays inside the tier budget. Otherwise record the rejection with numbers and leave the stage off or remove it.
6. If shipped: **REQ-020n — Second-stage relevance reranking** (G0, G1), config, defaults register, tests with a tag per `mode` branch, README. If rejected: `DECISIONS.md` only, no REQ.
7. CHANGELOG records either outcome.

**Done bar:** a recorded measurement and a decision; `check:fast` green; default behaviour unchanged unless the delta is positive.
**Risk:** latency, package size, or rejection (medium). This is the most likely no-ship increment; a recorded rejection closes it.
**Rollback:** revert the commit; if shipped, set `enabled` false.
**Size:** M.

## Increment 6 — Support verification and report spans (REC-6)

**Goal:** a cited span must entail the claim, and a report claim should carry one. The failing gate is deliberately deferred: the report pipeline, not the server, authors manifests, so the server cannot satisfy it alone.

**Rejected:** making a model judge the default gate, which would add a dependency and a second error source before the deterministic check is exhausted. Also rejected: a failing span gate before the authoring surfaces emit spans, which would reject every report the shipped pipeline produces.

**Tasks**
1. **Existing-check discovery.** Confirm `locateSupport` is lexical (`src/span.ts:95`) and that `verify_claims` already attaches a span (`src/corroborate.ts:198`). Confirm the manifest is authored by `skills/infobroker/references/report-template.md` and `skills/technical-writing/SKILL.md`, not by server code.
2. Harden the deterministic check: reject a span whose numbers disagree with the claim, whose named entities do not overlap, or whose negation polarity differs. Reuse `negates`, `numbersIn`, and `claimsConflict`.
3. Add `support: "entails" | "insufficient" | "contradicts"` to each corroborating source in `src/types.ts` and `src/corroborate.ts`; keep the span. Deterministic label by default.
4. Add optional `support_judge` config (default off) for an NLI or API pass; document the trust boundary and the third-party data flow.
5. Report contract: add optional `support_span` to a manifest claim in `src/lib/report-manifest.ts`. Amend **REQ-114** (775→≤800) by extending the per-claim list: "verdict, confidence, likelihood, and source ids" → "verdict, confidence, likelihood, source ids, and support span". Amend **REQ-116** (576→≤800) to **report** (warn) when a claim whose verdict is True or Mostly True carries no span. Add **REQ-026j — Support verification** (G1).
6. Update the authoring surfaces in the same commit: `skills/infobroker/references/report-template.md` and `skills/technical-writing/SKILL.md` must copy the span from `verify_claims` into the manifest claim.
7. **Dry run.** Run the advisory gate over `test-fixtures/reports`; list every True/Mostly True claim without a span, classify true versus false positive, and update fixtures and expectations.
8. Add a `ROADMAP.md` item: "Failing support-span gate" — flip the advisory to an error after the authoring surfaces emit spans and the fixture dry run is clean. Trigger: the Inc 6 record closes.
9. Tests: `src/span.test.ts` adversarial cases (number, negation, entity), `src/corroborate.test.ts`, `src/report-contract.test.ts`; add `// @implements REQ-026j support-entails`, `support-insufficient`, `support-contradicts`.
10. README and CHANGELOG.

**Done bar:** the adversarial set is downgraded from confirmed; false abstention on Increment 1 cases stays under 10%; the report fixtures are green with the advisory; the roadmap follow-on exists; `check:fast` green.
**Risk:** more abstention and a model dependency (medium). The model judge is off by default; the deterministic half ships alone.
**Rollback:** revert the commit; the span field is additive.
**Size:** L.

## Increment 7 — Authority and freshness (REC-7)

**Goal:** "unknown source" stops scoring as "fully authoritative," and staleness lowers confidence only where recency matters.

**Rejected:** blanket recency decay in confidence, which would punish correct historical sources.

**Tasks**
1. **Existing-check discovery.** Confirm both 1.0 fallbacks: a missing `source_type` and a missing weight-map entry (`src/corroborate.ts:424`), and the family aggregation at `src/corroborate.ts:422-427`, where an unknown type beside a known one is discarded by `Math.max`.
2. Add `authority` config: a `source_type` table with an explicit `unknown` value (default 0.6, below generic web at 0.7) and a small per-domain override list. Validate in `src/config.ts`.
3. `computeConfidence` uses `unknown` for a missing type and for a missing weight entry; the family aggregation must keep the unknown type rather than discard it. Report the applied weights in the finding.
4. Reuse `src/recency.ts` multipliers for confidence only when the query is recency-sensitive (`task_type === "news"` or `time_range` set); apply a floor; report `source_age_days` and `freshness_applied`.
5. Spec: amend **REQ-026a** (468→≤800) for the unknown state and per-domain table; add **REQ-026k — Freshness in corroboration** (G1) with tags for `recency-sensitive` and `not-recency-sensitive`.
6. Tests: `src/calibration.test.ts` (unknown below web, missing weight uses unknown, family aggregation keeps unknown, domain override, historical cases unchanged), `src/corroborate.test.ts`.
7. Defaults register, README, CHANGELOG.

**Done bar:** calibration on the Increment 1 cases improves or is non-negative; historical-fact cases keep their confidence; `check:fast` green.
**Risk:** hand-tuned bias and maintenance (medium). Small table, scheduled review.
**Rollback:** revert the commit; weights are config.
**Size:** M.

## Increment 8 — Tool-description A/B (REC-8)

**Goal:** measure whether a description change improves tool selection.

**Rejected:** changing descriptions on intuition. Anthropic reports a 40% completion-time improvement from a tool-description rewrite (the multi-agent research report in Evidence); that is a reason to measure, not a reason to assume.

**Tasks**
1. **Existing-check discovery and sibling-contract check.** Confirm no description A/B harness exists (`grep -rn "description" debate-club/`), and confirm REQ-089 owns description quality so no new REQ is needed.
2. Add `debate-club/scripts/ab-descriptions.ts` as an advisory harness that runs a fixed task set through the Lab with two description variants and reports selection accuracy, turns, and completion. Follow `check-script-discipline`: shebang, role header, exit codes 0/1/2, `--help`.
3. Baseline the current descriptions; test one variant that adds explicit "use when / do not use when" guidance (REQ-089 already requires it).
4. Record the result in `DECISIONS.md`; change a description only on a measured improvement; the harness stays advisory and out of the gate.
5. Update `debate-club/README.md` and CHANGELOG. Confirm `check-harness-expectations` does not require a `tool_audit` key for an advisory harness, and record the confirmation.

**Done bar:** a baseline and one comparison recorded; no gate change; `check:fast` green.
**Risk:** Lab noise and cost (medium). Advisory only, as the existing Lab is.
**Rollback:** delete the harness commit.
**Size:** S.

## Blast radius

| File | Inc | Change |
|---|---|---|
| `src/lib/report-manifest.ts` | 0, 6 | R7 fix; claim `support_span` field and advisory check |
| `src/report-contract.test.ts` | 0, 6 | R7 regression cases; span advisory tests |
| `ROADMAP.md` | 0, 6, final | Pending remediation item; failing-gate follow-on; remove shipped items |
| `docs/search-accuracy-research-2026-12-02.md` | 0 | Committed research packet |
| `docs/search-accuracy-program-2026-12-02.md` | 0 | This programme |
| `src/answer-benchmark.ts` | 1 | New answer-level lane |
| `src/answer-benchmark.test.ts` | 1 | New tests |
| `scripts/benchmark-answers.ts` | 1 | New entry point |
| `test-fixtures/answers/queries.json` | 1 | New cases |
| `test-fixtures/answers/pages.json` | 1 | New fetched passages |
| `test-fixtures/answers/baseline.json` | 1 | New baseline |
| `scripts/lib/gate-manifest.ts` | 1 | Admit the answer lane to `check:fast` |
| `AGENTS.md` | 1 | Regenerated gates table |
| `package.json` | 1, 5 | `benchmark-answers` script; optional rerank dependency |
| `package-lock.json` | 5 | Only if a dependency is adopted |
| `src/index.ts` | 2, 3, 4 | `effort`, `sub_questions`; budget threading; meta |
| `src/deep-search.ts` | 2 | Read the resolved page and concurrency budget |
| `src/config.ts` | 2, 5, 7 | Effort, rerank, authority validation |
| `config.json` | 2, 5, 7 | Effort budgets; rerank; authority |
| `docs/defaults-register.md` | 2, 5, 7 | New defaults |
| `src/effort.test.ts` | 2 | New tier tests |
| `src/research.ts` | 3, 4 | Concurrent compile; plan delegation |
| `src/research.test.ts` | 3, 4 | Concurrency and plan tests |
| `src/query-plan.ts` | 4 | New planner |
| `src/query-plan.test.ts` | 4 | New planner tests |
| `src/rerank.ts` | 5 | Second-stage hook |
| `src/rerank.test.ts` | 5 | Rerank tests |
| `src/span.ts` | 6 | Deterministic support checks |
| `src/span.test.ts` | 6 | Adversarial support tests |
| `src/corroborate.ts` | 6, 7 | Support label; unknown authority; freshness |
| `src/corroborate.test.ts` | 6, 7 | Behaviour tests |
| `src/types.ts` | 6 | `support` label field |
| `src/calibration.ts` | 7 | Unknown and per-domain authority; freshness |
| `src/calibration.test.ts` | 7 | Calibration tests |
| `test-fixtures/reports/*` | 6 | Fixture reconciliation for the advisory span check |
| `skills/infobroker/references/report-template.md` | 6 | Require `support_span` in the manifest |
| `skills/technical-writing/SKILL.md` | 6 | Copy spans from `verify_claims` |
| `skills/infobroker/SKILL.md` and references | 2, 4 | Route the new parameters |
| `debate-club/scripts/ab-descriptions.ts` | 8 | New advisory harness |
| `debate-club/README.md` | 8 | Harness documentation |
| `infobroker.md` | 1–7 | New REQs, amendments, manifest and §D rows |
| `README.md` | 1–8 | Feature tour reconciliation |
| `CHANGELOG.md` | 0–8 | One entry per increment |
| `DECISIONS.md` | 5, 6, 8 | Reranker outcome; judge boundary; A/B result |

Every path above is tracked or will be added in its increment. `.opencode/plans/<slug>/` is git-ignored and is not committed.

## Dependency order

```
0 → 1 → 2 → 3
          ↘ 4
      1 → 5
      1 → 6
      1 → 7
      1 → 8
```

Increments 5–8 may run in any order after 1. Increment 4 needs 1 and 2. Increment 3 needs 2.

## Commit order, seals, and gates

Each increment creates its record, runs `npm run session:close` (which validates the record and runs `check:fast`), and then commits. The seal precedes the commit, never the reverse.

| Commit | Content | Gate before commit |
|---|---|---|
| 1 | Inc 0a: R7 fix | `check:fast` |
| 2 | Inc 0b: programme document and research packet | `check:fast` |
| 3 | Inc 1 answer lane | `check:fast`, `benchmark-answers`, `check-gate-table` |
| 4 | Inc 2 effort tiers | `check:fast`, `validate-spec`, `check-intent-citations`, `check-user-surface` |
| 5 | Inc 3 parallel compile | `check:fast` |
| 6 | Inc 4 decomposition | `check:fast`, `validate-spec`, `check-intent-citations` |
| 7 | Inc 5 reranker (or rejection) | `check:fast`, recorded measurement |
| 8 | Inc 6 support spans (advisory) | `check:fast`, `check-report-fixtures`, `validate-spec` |
| 9 | Inc 7 authority/freshness | `check:fast`, `validate-spec`, `check-user-surface` |
| 10 | Inc 8 A/B harness | `check:fast` |
| 11 | Programme close (record only; commit only if the full check needs a fix) | `npm run check` (full) |

Each increment's commit carries its spec, tests, README, CHANGELOG, and decision records. No push without an explicit user request.

## Spec work

Every new REQ needs its manifest row, its §D coverage row, a test citation (`@implements`), and named clause tags for each or-branched outcome; every new configuration block needs a row in the runtime behavioural-config list (`docs/defaults-register.md`). Each body is measured for characters, sentences, SHALL clauses, and backtick tokens; `validate-spec` enforces all four.

| REQ | Action | Current body | Headroom | Planned change |
|---|---|---|---|---|
| REQ-130a | New | — | ≤800 | Answer-level lane; tags `answerable`, `must-abstain` |
| REQ-020l | New | — | ≤800 | Effort budgets and precedence; tags `tier-quick`, `tier-standard`, `tier-deep` |
| REQ-020m | New | — | ≤800 | Plan shapes; tags per shape |
| REQ-020n | New (conditional) | — | ≤800 | Reranking; tags per `mode` branch |
| REQ-026j | New | — | ≤800 | Support verification; tags `support-entails`, `support-insufficient`, `support-contradicts` |
| REQ-026k | New | — | ≤800 | Freshness; tags `recency-sensitive`, `not-recency-sensitive` |
| REQ-020f | Amend | 599 | 201 | Variants searched concurrently |
| REQ-026a | Amend | 468 | 332 | Unknown authority and per-domain table |
| REQ-114 | Amend | 775 | 25 | Add `support span` to the per-claim list (775→793) |
| REQ-116 | Amend | 576 | 224 | Report (warn) a True/Mostly True claim with no span |
| REQ-020 | Amend | 800 | 0 | Add `effort` and `sub_questions` by net-zero compression; REQ-020l states flag defaults |

The REQ-020 compression is concrete: `query` (required; up to five values) → (required, ≤5 values), and `` `analyze` (each default false) `` → `` `analyze` ``. Measure after the edit; if any constraint would be lost, declare the parameter in the sub-REQ and record the exception in `DECISIONS.md`.

## Programme risks

| Risk | Likelihood | Guard |
|---|---|---|
| Answer corpus overfits | Medium | Committed regression set plus a private holdout; no tuned judgments |
| Reranker rejected after the spike | Medium | Rejection is a recorded close; default stays off |
| Span check false positives | Medium | Advisory only in this programme; failing gate is a scheduled follow-on |
| Effort tiers raise cost silently | Medium | Default reproduces current budgets; per-tier measurement |
| Programme outlives the estimate | Medium | Each increment ships independently; stop after any one |
| Model dependency grows the package | Low | `npm pack --dry-run` gate before adoption; API option first |

## Decision points

1. **Inc 1 gate.** Wire the answer lane into `check:fast` only after the dry-run baseline is green, and admit it to `scripts/lib/gate-manifest.ts`. Default: gate.
2. **Inc 2/4 spec strategy.** Amend REQ-020 by net-zero compression so the parameter list stays complete. Default: compress with the named edits; fall back to a sub-REQ declaration only if a constraint would be lost.
3. **Inc 5 reranker.** Ship only on a positive measured delta. Default: reject and record if the delta is negative.
4. **Inc 6 span check.** Advisory in this programme; the failing gate is a roadmap follow-on after the authoring surfaces emit spans. Default: advisory now.
5. **Inc 8 A/B.** Advisory only; no gate. Default: advisory.

## Programme done bar

- All nine increments closed: shipped, or rejected with a recorded decision.
- `npm run check` green on the final tree.
- README, CHANGELOG, DECISIONS, and `ROADMAP.md` reconciled with what shipped.
- Every increment record ends `LOOP PAUSED` with terminal dispositions.
- The answer lane has a committed baseline and a working regression gate.
- The failing support-span gate is a named roadmap follow-on, not an unstated gap.

## User impact

- No breaking change: `effort` defaults to `standard`, which reproduces today's budgets; `deep` and `research` remain aliases.
- A configuration change loads on restart or through the existing hot-reload action; no migration is required.
- The report span field is additive; the check is advisory in this programme, so previously accepted reports still validate.
- The reranker and support judge default off, so latency and cost are unchanged until a measurement justifies them.

## Out of scope

A crawler or index; a synthesis model in the server; new providers beyond the licence-gated pilots; any UI work; changing the default provider chain; flipping the span check to an error (a scheduled follow-on).

## Evidence

- Baseline gates: `npm run status`, `npm run check:fast` (PASS, 21 gates, 50.0 s, 2026-12-02).
- Existing retrieval benchmark: `src/retrieval-benchmark.ts`, REQ-130.
- Existing fusion: `src/index.ts:971`, `src/fusion.ts`, REQ-139.
- Existing spans: `src/span.ts:95`, `src/corroborate.ts:198`, REQ-026h.
- Existing recency: `src/recency.ts`, REQ-130.
- Research compile sequential: `src/research.ts:57-63`.
- Deep-read concurrency: `src/deep-search.ts:61`.
- Report gate: `src/lib/report-manifest.ts`, REQ-116.
- Manifest authoring: `skills/infobroker/references/report-template.md`, `skills/technical-writing/SKILL.md`.
- Research packet: `docs/search-accuracy-research-2026-12-02.md` (committed in Inc 0).
- External evidence:
  - Anthropic, multi-agent research system: https://www.anthropic.com/engineering/built-multi-agent-research-system
  - OpenAI, deep research: https://openai.com/index/introducing-deep-research/
  - OpenAI, ChatGPT search help: https://help.openai.com/en/articles/9237897-chatgpt-search
  - Google, AI Mode: https://blog.google/products/search/ai-mode-search/
  - Google, Gemini grounding: https://ai.google.dev/gemini-api/docs/generate-content/google-search
  - Anthropic, web search tool: https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool
  - BEIR: https://arxiv.org/abs/2104.08663
  - BrowseComp: https://arxiv.org/abs/2504.12516
