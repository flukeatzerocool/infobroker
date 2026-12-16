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

## Increment 4 — Attempt trails and empty reasons for citations and claim checking

- Derive citation and corroboration attempt trails through the shared
  vocabulary, preserve legacy fields, expose empty and error reasons, bound and
  sanitize entries, and add handler tests plus spec, README, and CHANGELOG
  updates.

**Trigger:** starts after Increment 3; closes when Increment 4 is committed and
targeted cite/corroborate/handler tests, typecheck, validate-spec,
validate-readme, and check-intent-citations pass.

## Increment 5 — Remaining empty-result contract and cross-tool contract suite

- Add empty-result reasons to manage_kb search/list/claims and
  inspect_providers list, consolidate every path on the shared helper, add the
  cross-tool compact and verbose MCP contract suite, and update the spec
  manifest, feature maps, README, and CHANGELOG.

**Trigger:** starts after Increment 4; closes when Increment 5 is committed and
targeted empty-contract/provider/KB tests, typecheck, validate-spec,
validate-readme, check-intent-citations, check-gate-coverage, and
check-user-surface pass.

## Increment 6 — Background lexical prefilter warm-up

- Add paged chunk access and a debounced background lexical prefilter warm-up
  that yields between batches, discards stale builds on generation/epoch
  changes, lets early searches use the existing fallback without assigning the
  prefilter, and add warm-up and heap tests plus README and CHANGELOG updates.

**Trigger:** starts after Increment 5; closes when Increment 6 is committed,
targeted prefilter/KB tests and typecheck pass, README updates, and the final
tree check is green before the increment record closes LOOP PAUSED.

## Non-goals

Open-web scope boundary; the authoritative list lives in `DECISIONS.md`
under `## Scope Non-goals`.
