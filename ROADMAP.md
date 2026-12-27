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

## Harden Article / Editorial skills

- Execute the approved four-increment plan `.opencode/plans/2026-12-27-editorial-skills-hardening/plan.md` (approved sha256 `08c65d03b67a1a9d40761761c3e1a057bf9de2779bfdb78de0e972ba1d36956c`): shared audience vocabulary and manifest validation, broader style warnings, editorial skill and template standards, and Article / Editorial persona/scenario coverage with roadmap follow-ups.
- Land Increments 1–4 locally with their targeted tests, `typecheck`, and `validate-spec`; close with the full `npm run check`, a `LOOP PAUSED` AAR, and remove this roadmap section when the plan ships.

**Trigger:** the approved plan starts execution in a fresh AIP session; closes when Increments 1–4 land and `npm run check` passes.

## Non-goals

Open-web scope boundary; the authoritative list lives in `DECISIONS.md`
under `## Scope Non-goals`.
