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


## Split `src/index.ts` below 1,000 lines

- Registration, startup, and notices remain in `src/index.ts` after increments
  4–5; extract them into dedicated modules.
- Keep the tool registration surface, startup wiring, and notice assembly
  separate so the entry point stays a thin composition root.

**Trigger:** the entry point measures 1,259 lines after the old-layer
remediation; the remaining split is scheduled here.

## Non-goals

Open-web scope boundary; the authoritative list lives in `DECISIONS.md`
under `## Scope Non-goals`.
