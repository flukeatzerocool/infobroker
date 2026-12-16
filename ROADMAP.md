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

## Knowledge-base performance remediation

- Execute the approved six-commit plan (C0–C5) for the knowledge-base performance remediation: compact encrypted binary embeddings with a v1→v2 backup-first migration, indexed expiry and scoped search, incremental IDF delta, scaled prefilter and warm-up, batched write path, benchmark harness, and measured final tuning.
- Keep exact search semantics, at-rest encryption, bounded heap, and REQ-060a/064/066/072/076b/082/084/085/108 contracts intact; commit each increment locally with targeted tests, typecheck, spec/README updates, and migration/restore rehearsal where required.
- Close the increment record with tasks/AAR `LOOP PAUSED`, run the final `npm run check`, and remove this roadmap section when shipped.

**Trigger:** starts on plan approval (approved 2026-12-16); closes when commits C0–C5 pass their gates, the plaintext/encrypted migration and restore rehearsal passes, the final `npm run check` is green, and the AAR closes `LOOP PAUSED`.

## Non-goals

Open-web scope boundary; the authoritative list lives in `DECISIONS.md`
under `## Scope Non-goals`.
