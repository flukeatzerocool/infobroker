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

## Release pipeline reliability

- Execute the operator-approved ten-increment plan `2026-12-20-pipeline-reliability` (approved plan sha256 `37335913af1bd5611aca43985d2846009240c3450a9abc67b9b6816244173f63`): publication recovery across origin and mirror, release change base, deterministic version bump, run lock and branch-tip guard, deterministic changelog promotion, completion-token gates, fail-closed scans, recovery/summary/dry-run fixes, split-review cursor and pre-flight divergence, and the documentation close.
- Land increments 1–9 as local commits and Increment 10 as the documentation/close commit with the named per-increment gates; keep published tag immutability, the prep/release split, one commit per increment, and do not push.
- Close with a `LOOP PAUSED` AAR, full `npm run check`, `check-loop-artifacts`, and `session:close`; remove this roadmap section when the plan ships.

**Trigger:** starts on operator approval (accepted 2026-12-20); closes when all ten increments and the close gates pass, the AAR ends `LOOP PAUSED`, and this roadmap section is removed.

## Non-goals

Open-web scope boundary; the authoritative list lives in `DECISIONS.md`
under `## Scope Non-goals`.
