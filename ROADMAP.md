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

## Release pipeline process improvements

- Execute the twelve-increment plan `.opencode/plans/2026-12-20-pipeline-process-improvements/plan.md` covering duplicate-gate removal, timing, diff guards, schema refresh, deprecated-flag cleanup, AI-diff approval, spec lint, provenance, post-publish verification, hygiene advisories, and isolated AI sessions.
- Land each increment as a tested local commit with the full gate and hermetic push-pipeline harness passing before the next release.

**Trigger:** Remove this section when the release pipeline process-improvements plan is sealed with all twelve increments landed and `npm run check` passing.

## Non-goals

Open-web scope boundary; the authoritative list lives in `DECISIONS.md`
under `## Scope Non-goals`.
