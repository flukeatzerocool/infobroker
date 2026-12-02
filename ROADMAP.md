# Roadmap

<!--
  Admission rule: a `## <title>` section is a scheduled work item. It needs an
  action a maintainer can take, 1–3 bullet lines, and a `**Trigger:**` line
  naming what starts the work or what closes it. Priority order, P0 first;
  remove a section when the work ships (it moves to CHANGELOG.md).

  Standing facts are not roadmap items: accepted dependency advisories and
  by-design limitations are recorded in DECISIONS.md, and a review cites the
  decision rather than filing a roadmap entry. `npm run check-roadmap`
  enforces this rule; `## Non-goals` is exempt from it because
  `npm run check-non-goals` verifies that section as a pointer to the
  `## Scope Non-goals` block in DECISIONS.md.
-->

## Search accuracy and evidence programme

- Execute the approved nine-increment programme in `docs/search-accuracy-program-2026-12-02.md`: answer-level measurement, effort tiers, parallel research compile, query decomposition, a measured reranker, support spans, authority and freshness, and a description A/B.
- Each increment is independently shippable and closes with a recorded decision; the reranker and the planner may close as rejections rather than ships.

**Trigger:** starts when Increment 0 begins; closes when all nine increments land or are rejected with a record, `npm run check` is green, and the increment records return `LOOP PAUSED`.

## Session-findings remediation and provider resilience

- Fix the three integrity defects: batch-safe research compile, KB binary-content rejection and filtering, and fetch-cache/request-contract handling (error pages never cached, a `fresh` bypass, unknown parameters reported).
- Add the resilience core: circuit state with panic and per-attempt provenance, a `general_web` cross-task escape, then a reserve tier (Yep behind the auth filter, multi-instance SearXNG).
- Harden key pools (strategies and escalating benches), add opt-in reciprocal-rank fusion, and ship the offline provider-route benchmark plus `inspect_providers` pool/probe/reset.

**Trigger:** starts when Increment 1 of the approved plan begins; closes when all eight commits land, `npm run check` is green, the live KB has zero `%PDF-` chunks, and the deployed build reports the final version.

## Corroboration, KB integrity, and report-contract remediation

- Fix claim attribution and verdicts: a minimum overlap and evidence length, `contested` reserved for genuine conflict, and a `verdict_reason` on every finding (R1–R4).
- Restore knowledge-base integrity: a caller-scoped search admission floor measured before it is set, a recall-source cap, URL-derived dedup identity, and a stale-write conflict check (R5, R6, R8, R11).
- Fix the report and status contracts: the `findings-uncited` false positive, receipt `state_reason`, cooling-provider status, the `reports/` policy, the appendix selection rule, and the two search-misroute fixtures (R7, R9, R10, R12, R13, R16).

**Trigger:** starts when the nine-increment plan is approved; closes when all nine increments land, `npm run check` is green, and the increment record's AAR returns `LOOP PAUSED`.

## SearXNG evaluation

- Evaluate a self-hosted SearXNG as the primary general-web provider and DuckDuckGo fallback.
- Cover deployment shape, upstream engine terms, and autocomplete support.

**Trigger:** starts when the user asks to revisit general-web redundancy; closes when a decision is recorded.

## Licence-compliant academic and vertical pilots

- Pilot OpenCitations (citation enrichment), Open Library (books), OpenFDA (health), ClinicalTrials.gov (medical), and Wikiquote/Wikisource (reference).
- Add one adapter per pilot, each with a licence row in the third-party register; DataCite and Unpaywall only after their terms are verified.

**Trigger:** starts after the licence-compliance increments land; closes when each pilot is adopted or rejected in the register.

## Abstract policy

- Decide whether to stop returning abstracts by default for arXiv, Crossref, Semantic Scholar, and OpenAIRE, and whether to add a config opt-in.

**Trigger:** starts when the register review marks abstract reproduction as a live risk; closes with a decision in `DECISIONS.md`.

## Non-goals

Open-web scope boundary; the authoritative list lives in `DECISIONS.md`
under `## Scope Non-goals`.
