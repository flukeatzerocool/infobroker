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

## Search architecture improvement plan

- Execute the four increments in `docs/search-improvement-plan-2026-12-01.md`: search contract repair, provider query dialects, academic coverage and opportunistic fusion, resilience and measurement.
- Land Increment 0 first: the `minimatch` audit finding is a lockfile-only fix, and each feature increment starts only after the baseline is green.
- Each increment carries its own done bar and gate run; the opportunistic-fusion step may be rejected by its own benchmark and recorded as not taken.

**Trigger:** starts when Increment 0's audit fix lands; closes when the baseline repair and all four feature increments are complete or explicitly dropped, and `npm run check` is green.

## Academic fan-out handler coverage

- Add a hermetic test seam so a registered scholarly slug can point at a loopback provider, then assert the spawned server's academic fan-out merge, order and provider provenance.
- Cover `meta.snowballed` and the fan-out latency bound through that seam.

**Trigger:** starts when the test seam is available; closes when the handler-level fan-out test passes in `npm run check`.

## Search measurement and ranking polish

- Grow the replay corpus to at least one wide case (8–10 candidates) per task type and add an advisory live lane outside `npm run check`.
- Re-try embedding-based MMR with a positive baseline delta; the first attempt regressed precision (0.456 vs 0.462) and was not shipped.
- Add a rescaled recency decay for news and enforce the quality latency ceiling with an abort.

**Trigger:** starts when a wide per-task corpus exists; closes when a ranking change carries a non-negative recorded delta and the quality abort has a deterministic test.

## Non-goals

Open-web scope boundary; the authoritative list lives in `DECISIONS.md`
under `## Scope Non-goals`.

