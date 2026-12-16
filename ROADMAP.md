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

## Increment 1 — Shared diagnostics foundation, compact retention, batch metadata ownership

- Add the shared diagnostic vocabulary and helpers, keep them in compact output,
  migrate search empty metadata and explicit batch metadata assembly, and update
  the spec with REQ-141, tests, README, and CHANGELOG.

**Trigger:** starts on plan approval; closes when Increment 1 is committed and
its targeted tests, typecheck, validate-spec, validate-readme,
check-intent-citations, check-gate-coverage, and check-user-surface pass.

## Increment 2 — Fetch page renderer pinning and attempt disclosure

- Pin an explicit renderer across ordinary fetch and DOI/archive fallback,
  disclose attempt trails and cancellations on success and error, rename the
  crawl page counter to `page_attempts`, add a `crawl_empty` reason and tests,
  and update fetch spec, README, and CHANGELOG.

**Trigger:** starts after Increment 1; closes when Increment 2 is committed and
targeted fetch tests, typecheck, validate-spec, validate-readme, and
check-intent-citations pass.

## Increment 3 — Indexed knowledge-base read paths with a versioned source summary

- Version and extend source summaries, rebuild on marker mismatch with backup
  and encrypted rekey/reseal, then serve knowledge-base get/list/stats from the
  index with parity and heap tests plus a scratch-copy store rehearsal; update
  README and CHANGELOG.

**Trigger:** starts after Increment 2; closes when commits 3a and 3b pass
targeted KB tests, typecheck, check-shipped-kb-empty, and the ≤2×
startup/backup/restore rehearsal.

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
