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

## Nested configuration key enforcement

- Report nested unknown keys as configuration drift without rewriting the layer; enforcement is deferred to a future `config_version` bump with at least one release of advance notice.
- Announce in release N, report through release N+1, and allow removal only at a `config_version` bump in release N+2 or later while migration retains unknown entries (REQ-105, REQ-143).

**Trigger:** a future `config_version` bump with operator-reviewed enforcement evidence, or an operator decision to keep reporting-only behavior.

## Configuration upgrade hardening

- Execute the approved eleven-increment plan (R1–R8) for configuration upgrade safety: override-shadow and effective-config diagnostics, migration preview and validate-before-write ordering, static nested-schema drift with a generated `config.schema.json`, path resolution and containment, conservative safety fallback, shipped-config compatibility gate, backup inventory, and operator guidance.
- Keep REQ-043 preservation, REQ-105 opt-in migration/backup/atomicity, REQ-113 safe startup, REQ-040 patch allow-list, REQ-098 audit events, and REQ-111 bounded notices intact; land increments 1–10 as local commits with targeted tests and spec/README/gate updates, then close increment 11 with forward/backout rehearsal and `LOOP PAUSED`; do not push.
- Update `docs/upgrade.md` and `README.md` with override, path, preview, backup, and deprecation guidance, and remove this roadmap section when the plan ships.

**Trigger:** starts on operator approval (approved 2026-12-17); closes when increments 1–10 are committed, increment 11 records the forward and backout rehearsals with a `LOOP PAUSED` AAR, the final `npm run check` is green, and this roadmap section is removed.

## Non-goals

Open-web scope boundary; the authoritative list lives in `DECISIONS.md`
under `## Scope Non-goals`.
