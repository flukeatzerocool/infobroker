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

## Review follow-up remediation

- Execute the accepted seven-increment plan at `plans/2026-12-20-review-remediation/plan.md` to fix archive fallback wiring and embedded HTML boilerplate, map receipt verdicts and confidence to the claim ledger, make knowledge-base lock status truthful, harden request-path tests and baseline fixtures, normalize collection scope at the tool boundary, share receipt field validation, and record the four test-and-contract habits.
- Land the increments as local commits with targeted tests, typecheck, spec validation, and the named documentation gates per increment; finish with a green full `npm run check`, a `LOOP PAUSED` AAR, and no push.

**Trigger:** the review follow-up plan lands as local commits, `npm run check` passes, and the increment AAR ends `LOOP PAUSED`; remove this section when it ships.

## Non-goals

Open-web scope boundary; the authoritative list lives in `DECISIONS.md`
under `## Scope Non-goals`.
