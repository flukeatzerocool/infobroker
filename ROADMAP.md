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

## Jensen Huang session remediation

- Execute the approved eight-increment plan (`2026-12-20-jensen-session-remediation`, plan artifact `.opencode/plans/2026-12-20-jensen-session-remediation/plan.md`): citation-context author-year routing, KB lock/cache visibility, collection scoping and report recall, receipt grade and verification summary, search relevance band, fetch extraction and archive fallback, skill guidance, and the final verification close.
- Land increments 1–7 as local commits with targeted tests, spec/README updates, and per-increment gates; keep existing search, KB, receipt, notice, and reranking contracts intact; do not push.
- Complete the final verification close with a `LOOP PAUSED` AAR, `npm run check`, `check-loop-artifacts`, and `session:close`, and remove this roadmap section when the plan ships.

**Trigger:** starts on operator approval (accepted 2026-12-20); closes when increments 1–7 and the verification close pass their gates, the AAR ends `LOOP PAUSED`, and this roadmap section is removed.

## Non-goals

Open-web scope boundary; the authoritative list lives in `DECISIONS.md`
under `## Scope Non-goals`.
