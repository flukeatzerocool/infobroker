# Hermetic handler coverage for the academic fan-out

Depth: standard · Changes how the software behaves: yes · Read time: ~6 min

## 1. What you asked for
*Did I get this right?*
You asked for a plan that closes the roadmap item "Academic fan-out handler coverage": a hermetic test that drives the real server's academic fan-out, so the merge, ordering, provenance, snowballing and parallel dispatch are proven end to end instead of only by unit tests on the merge helpers.

## 2. What changes for you
*Is this the change you expected?*
- The three scholarly built-ins (Semantic Scholar, OpenAlex, arXiv) start honouring the endpoint override the specification already promises for URL-based providers; unset, nothing changes.
- One new spawned-server test runs the real fan-out against three loopback servers and fails if the merge, the provider provenance, the snowball report, or the parallel dispatch regresses.

## 3. Decisions I made for you
*Do any of these feel wrong?*
Standing rulings applied: D-067 (the gate stays deterministic and offline), D-072 (a bounded scholarly trio fanned out in parallel, merged by identifier), D-084 (no scholarly reorder without a benchmark).
1. **Reuse the documented endpoint variable instead of a test-only hook.** *Rejected:* a test-only provider injection seam. Why: the spawned server is a separate process, and a production backdoor to fake a provider is a larger surface than the convention the spec already states. **Recommend: reuse the convention.**
2. **Put a base-origin override behind the existing variable, not a per-path override.** *Rejected:* one variable per endpoint. Why: a base plus the provider's own path keeps one value and makes the health probe and the search share a target. **Recommend: base origin.**
3. **Snowballing rides the Semantic Scholar override.** *Rejected:* a separate snowball variable. Why: it calls the same API host; two variables could disagree. **Recommend: one base.**
4. **Extend the shared stub harness rather than open ad-hoc servers in the test.** *Rejected:* three bare HTTP servers in the test file. Why: the harness already isolates the config, scrubs inherited credentials, tracks aborted connections and pins every chain to loopback. **Recommend: extend the harness.**
5. **Prove parallelism by overlapping request windows, not by a stopwatch.** *Rejected:* asserting a total elapsed bound. Why: a clock threshold is the kind of timing assertion the deterministic-gate ruling discourages, while three recorded request intervals that overlap can only happen under concurrent dispatch. **Recommend: structural overlap.**
6. **Make the endpoint contract explicit in the requirement that already names it.** *Rejected:* reading "URL-based providers" narrowly and leaving the three built-ins outside it. Why: the requirement's class is undefined, and a behaviour change needs a stated contract. **Recommend: one added clause.**

## 4. What could go wrong
*[my homework]*
- **The override silently redirects a production install.** You would notice searches answered by the wrong host. Guard: the variable is unset by default, a unit test pins the shipped base, and the test harness scrubs every inherited endpoint variable before setting its own. Likelihood: low.
- **The fan-out test passes on duplicate collapse rather than real merge.** You would notice a green test that no longer distinguishes merge from dedupe. Guard: assert the literal merged count, each merged document's contributing providers, and the order. Likelihood: medium.
- **The overlap assertion flakes on a loaded machine.** You would notice an intermittent red gate. Guard: the assertion covers only the three search requests (identified by a per-case sentinel query), not the startup health probes, and three 400 ms stubs overlap by construction while a serial fan-out cannot overlap them at all. Likelihood: low.
- **Shipped rate limits delay a provider inside the test.** You would notice a slow case rather than a wrong one. Guard: the harness gains a per-provider rate-limit override, and each case gets its own spawned server so no throttle queue survives between cases. Likelihood: medium.
- **A provider's response shape changes and the stub drifts.** You would notice the test failing on parse, not on behaviour. Guard: the stub payloads mirror each parser's own fixture shapes. Likelihood: low.
- **Case against doing this at all:** the merge helpers already have unit tests, so the new test adds harness surface for a branch that is type-checked and gate-exercised. Likelihood: medium.

## 5. What it costs
*[my homework]*
- One increment, roughly 1–2 days — estimated.
- No new dependency, no new required service; the test is loopback-only — known.
- Manual: none beyond the normal gate run — known.

## 6. What I need from you
*[my homework, yours to overrule]*
- **Override scope.** Default: the three scholarly built-ins and the snowball path.
- **Commit shape.** Default: one commit under the ~300-line bound; split seams and test if it exceeds it.

<!-- end decision brief -->

This is the plan doc. On approval it is copied to
`.opencode/plans/2026-12-01-academic-fanout-coverage/plan.md` and `tasks.md`;
the AAR and its review-cap record are written there at close.

## Baseline

| Check | Result |
|---|---|
| `npm run status` | version 2026.11.16, 12 unpushed commits, 3 open roadmap items after the item-2 closeout |
| `npm run check` | PASS, 23 gates, 214.1 s on the session tree at `60f317b` |
| C-F1 evidence | `2026-12-01-academic-coverage/aar.md`: "Academic fan-out has no hermetic handler-level test because the registered builtins shadow a generic loopback provider of the same slug." |
| `resolveProvider` | `src/providers/index.ts:69-80` returns the registered builtin before consulting config, so a loopback config provider named `semantic_scholar` is unreachable. |
| Endpoint convention | REQ-011 (`infobroker.md:242`) already requires `INFOBROKER_<PROVIDER>_URL` for URL-based providers; `src/providers/jina.ts:16-22` is the working precedent. The three scholarly providers hardcode their origin today. |
| Shipped limits | arXiv `per_second` 0.33, Semantic Scholar 1, OpenAlex 1 (`config.json`); a single fan-out call per provider does not wait on a fresh process, but consecutive calls do. |
| Health probes | `startupHealthCheck()` (`src/index.ts:186-220`) calls `p.health()` directly and is not awaited at module init (`:121`), so probes can overlap the first tool call. Health calls do not pass the rate limiter (`src/http.ts` has no throttle call), so they never delay a search. |
| Abort tracking | `src/lib/stub-provider.ts:57-75` records a connection closed before flush; this plan does not assert aborts. |

## Why the seam is the endpoint override

- The fan-out branch (`src/index.ts:1097-1127`) filters `academicFanoutSlugs(chain)` through `providerUsable`, so the test needs the three slugs enabled in an isolated config — the harness supports `enable` and `chains`.
- The blocker is name resolution: a config entry named `semantic_scholar` is shadowed by `PROVIDERS.semantic_scholar`. Only an environment target can move the builtin without changing resolution order.
- `getEnvVar(slug, "_URL")` is the existing mechanism (`src/config.ts:1233-1234`). Adding it to the scholarly providers also states the contract REQ-011 leaves implicit.

## Blast radius

| File | Change | Size | Gate |
|---|---|---|---|
| `infobroker.md` | REQ-011 gains one clause defining the URL-based class as a provider whose endpoint is one configurable origin and naming the built-ins | S | `validate-spec` |
| `src/providers/semantic_scholar.ts` | `semanticScholarBaseUrl()` from `INFOBROKER_SEMANTIC_SCHOLAR_URL` (default `https://api.semanticscholar.org/graph/v1`); search and health build on it; the result fallback at `:54` stays a public landing URL and is documented as such | M | typecheck, test |
| `src/providers/openalex.ts` | `openAlexBaseUrl()` (default `https://api.openalex.org`); search, `lookupDoi`, health build on it | M | typecheck, test |
| `src/providers/arxiv.ts` | `arxivBaseUrl()` (default `https://export.arxiv.org`); search, `fetchPage`, health build on it | M | typecheck, test |
| `src/snowball.ts` | import the Semantic Scholar base helper instead of its own constant | S | typecheck, test |
| `src/providers/scholar-endpoints.test.ts` (new) | shipped default with the variable unset; empty and whitespace values treated as unset; trailing slash normalized; search, `lookupDoi`, `fetchPage` and health each target the override | M | test |
| `src/lib/stub-provider.ts` | `ScholarlyStubKind` (`semantic_scholar`, `openalex`, `arxiv`) with path-routed payloads (JSON for the first two, Atom XML with `application/atom+xml` for arXiv); per-request start/finish windows; `rateLimits` added to `HERMETIC_OPTION_KEYS` and merged into per-shipped-provider `rate_limit`; `scrubCredentials` also deletes every `INFOBROKER_*_URL` | M | typecheck, test |
| `src/academic-fanout-handler.test.ts` (new) | one spawned server per case (four cases): merge/provenance/order, snowball report, overlapping dispatch, one-provider failure | L | test, `check-gate-coverage` |
| `README.md` | env-table line widened to scholarly endpoints | S | `validate-readme` |

No new REQ; REQ-011's body gains one sentence and stays inside the Appendix B
limits. The new tests cite REQ-011 and REQ-020a. README changes because a REQ
body changes.

## Tasks

- **T1 — Endpoint helpers.** Add `semanticScholarBaseUrl()`, `openAlexBaseUrl()`, `arxivBaseUrl()` from `getEnvVar(slug, "_URL")`; an unset, empty, or whitespace value falls back to the shipped origin; a trailing slash is trimmed. Route search, health, `lookupDoi` and `fetchPage` through them. Shipped defaults byte-identical.
- **T2 — Snowball base.** Replace `S2_PAPER_API` in `src/snowball.ts` with the helper plus `/paper`, keeping the existing paths and limits.
- **T3 — Unit tests.** `scholar-endpoints.test.ts`: default origins when unset and when set to an empty/whitespace string; override with and without a trailing slash; per provider, assert the search call, the health call, OpenAlex `lookupDoi` and arXiv `fetchPage` all target the override. No request leaves loopback.
- **T4 — Harness.** Extend `startStubProvider` with the three scholarly kinds and fixed payloads: each provider returns the common DOI work plus one provider-unique work (two results per provider; four distinct works when merged). arXiv answers Atom XML with `application/atom+xml`; the other two answer JSON. Record per-request start/finish timestamps and the request URL. Add a `rateLimits` option to `writeHermeticConfig` (registered in `HERMETIC_OPTION_KEYS`), extend `scrubCredentials` to delete `INFOBROKER_*_URL`, and let the test merge the three scholarly `_URL` values into `cfg.env` after the config is written.
- **T5 — Handler test.** One `withServer` per case so throttle, quota and circuit state cannot leak between cases; every case sets `rateLimits` for all three scholarly providers so consecutive calls never wait.
  - Merge: `task_type: "academic"` with a plain non-seed query (no DOI or arXiv identifier, so no snowball group); `meta.academic_fanout.providers` names exactly the three; `meta.academic_fanout.merged` equals 4; each stub served exactly one search request; the common work carries all three contributors in its provenance; order is identical across two runs.
  - Snowball: query is the common DOI; the S2 citation and reference paths answer; `meta.snowballed` reports the bounded counts. This is the only seed query.
  - Parallel dispatch: three 400 ms stubs and a per-case sentinel query string that no health probe sends. The startup health probes run unawaited at module init (`src/index.ts:121`) and can overlap the search, so the assertion filters the recorded windows to the ones whose URL carries the sentinel, requires exactly three such windows (one per stub), and asserts all three pairwise overlap — a serial fan-out cannot produce that.
  - Failure: one stub returns 500; the response is a success built from the other two, and the fan-out list names only the providers that answered.
- **T6 — Docs and gates.** README env-table line; run `typecheck`, the new tests, `check-gate-coverage`, `check-intent-citations`, `check:fast`, then the full `check`.

## Verification

- Every new test is loopback-only and deterministic; no network, no wall-clock threshold.
- The merge case is mutation-checked once: forcing `mergeAcademicGroups` to skip merging must fail the merged-count assertion.
- `npm run check` green on the final tree; the AAR records the gate run.
- Clause tags: if REQ-011's new clause and REQ-020a's fan-out clause are "or"-joined, the new tests carry one `@implements` tag per branch.

## Risks and rollback

- Risk: an override leaks into a shipped install. Mitigation: unset default pinned by T3, and the harness deletes inherited `_URL` variables.
- Risk: overlap assertion becomes flaky. Mitigation: 400 ms stubs give a wide window, the assertion is scoped to sentinel-bearing search requests so startup health probes cannot satisfy it, and if the harness proves noisy, raise to 500 ms — never add a stopwatch bound.
- Rollback cost: 1 — revert the provider files, the snowball import, the harness options and the new tests; no state, config or migration is touched.

**Done bar:** `npm run check` green; the spawned-server test asserts merge (four distinct of two results per provider), provenance, order, the snowball report, three pairwise-overlapping sentinel-bearing search windows and single-provider failure; the three scholarly providers accept `INFOBROKER_<SLUG>_URL` with unchanged defaults, and search, `lookupDoi`, `fetchPage` and health are each covered; the harness scrubs inherited endpoint variables and overrides shipped rate limits; REQ-011 carries the explicit class clause and the new tests cite REQ-011 and REQ-020a; README reconciled; the academic-fan-out roadmap item is removable.

**Review cap:** 2 passes
