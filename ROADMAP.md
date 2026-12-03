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

## Failing support-span gate

- Flip the advisory report-manifest support-span check to an error once the authoring surfaces emit `support_span` and the fixture dry run is clean.
- Add a failing fixture and a regression case when the flip lands; until then the warning only.

**Trigger:** starts when the Increment 6 record closes; closes when the advisory check is an error and `check:fast` is green.

## Corroboration, KB integrity, and report-contract remediation

- Fix claim attribution and verdicts: a minimum overlap and evidence length, `contested` reserved for genuine conflict, and a `verdict_reason` on every finding (R1–R4).
- Restore knowledge-base integrity: a caller-scoped search admission floor measured before it is set, a recall-source cap, URL-derived dedup identity, and a stale-write conflict check (R5, R6, R8, R11).
- Fix the report and status contracts: the `findings-uncited` false positive, receipt `state_reason`, cooling-provider status, the `reports/` policy, the appendix selection rule, and the two search-misroute fixtures (R7, R9, R10, R12, R13, R16).

**Trigger:** starts when the nine-increment plan is approved; closes when all nine increments land, `npm run check` is green, and the increment record's AAR returns `LOOP PAUSED`.

## Licence-compliant academic and vertical pilots

- Pilot OpenCitations (citation enrichment), Open Library (books), OpenFDA (health), ClinicalTrials.gov (medical), and Wikiquote/Wikisource (reference).
- Add one adapter per pilot, each with a licence row in the third-party register; DataCite and Unpaywall only after their terms are verified.

**Trigger:** starts after the licence-compliance increments land; closes when each pilot is adopted or rejected in the register.

## Non-goals

Open-web scope boundary; the authoritative list lives in `DECISIONS.md`
under `## Scope Non-goals`.
