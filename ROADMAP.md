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

## Session-findings remediation and provider resilience

- Fix the three integrity defects: batch-safe research compile, KB binary-content rejection and filtering, and fetch-cache/request-contract handling (error pages never cached, a `fresh` bypass, unknown parameters reported).
- Add the resilience core: circuit state with panic and per-attempt provenance, a `general_web` cross-task escape, then a reserve tier (Yep behind the auth filter, multi-instance SearXNG).
- Harden key pools (strategies and escalating benches), add opt-in reciprocal-rank fusion, and ship the offline provider-route benchmark plus `inspect_providers` pool/probe/reset.

**Trigger:** starts when Increment 1 of the approved plan begins; closes when all eight commits land, `npm run check` is green, the live KB has zero `%PDF-` chunks, and the deployed build reports the final version.

## Fusion diversity without rank loss

- Replace the linear diversity penalty with a near-duplicate suppression step
  ahead of ordering, so a rank-2 duplicate cannot displace a relevant result.
- Re-measure on the fusion corpus: at `mmr_lambda` 0.7 the fused MRR is 0.425
  against 0.446 for consensus alone, and 0.85 reaches 0.473 but stops
  suppressing rank-2 duplicates — so the fix is a rule, not a knob.

**Trigger:** starts when the fusion corpus is next revised; closes when the
fused MRR is at least the consensus-only MRR while a test still shows duplicate
suppression.

## News recency measurement

- Add dated results to the news corpus cases and record a measured delta for `ranking.news_recency_half_life_hours`, so the weight is benchmarked rather than only unit-tested.
- Keep the live lane advisory; the gate stays deterministic.

**Trigger:** starts when the news cases carry published dates; closes when the recency weight has a recorded non-negative delta or is retired.

## Non-goals

Open-web scope boundary; the authoritative list lives in `DECISIONS.md`
under `## Scope Non-goals`.
