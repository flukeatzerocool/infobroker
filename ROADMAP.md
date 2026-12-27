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

## Infobroker search, verification, and editorial quality

- Execute the operator-approved twelve-commit plan `.opencode/plans/2026-12-27-infobroker-performance/plan.md` (approved artifact sha256 `ef82b166ac36e32ee61eac56a10110b15205d1b79d2eebc55e2b1277418b8f78`): dependency/version baseline, circuit and shared provider state, throttling and retry/timeout policy, SearXNG/DuckDuckGo/health hardening, source quality/provenance, fetch and verification fixes, and the article/editorial workflow with its validator.
- Land the baseline and eleven feature increments locally with their named per-increment gates, spec/README/changelog/decision updates, and the documented manual SearXNG rollout; do not push.
- Close with the full gate suite, rollout evidence, and a `LOOP PAUSED` AAR; remove this roadmap section when the plan ships.

**Trigger:** starts on operator approval (accepted 2026-12-27); closes when the baseline and eleven increments land with their per-increment gates, the manual rollout is recorded, the full `npm run check` passes, the AAR ends `LOOP PAUSED`, and this roadmap section is removed.

## Non-goals

Open-web scope boundary; the authoritative list lives in `DECISIONS.md`
under `## Scope Non-goals`.
