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

## Dispatch contract repairs

- Wire the circuit bench jitter from `output.circuit.jitter_ratio`, keep the
  cooldown status reader read-only so half-open and the escalation ladder
  survive a status read, and stop announcing a half-open provider as cooling
  down.
- Gate the reserve tier on the REQ-034 quota signal for the configured primary,
  evaluated before health reordering, and place reserve providers in the chain
  tail within `fallback_depth`.
- Emit one call record per attempt, and validate `output.circuit`, `quality`
  and `reserve` on load and reload.

**Trigger:** starts now; closes when each of REQ-038a-jitter,
REQ-038-half-open, REQ-020a-reserve and REQ-111b-one-record carries a test that
exercises the wired behaviour and fails when the repair is reverted.

## Fusion diversity measurement

- Normalize the fusion relevance term into 0–1 before the diversity blend so
  `mmr_lambda` behaves as documented, with a test where a more relevant but
  slightly similar result beats an irrelevant dissimilar one.
- Add an MMR-off control to the fusion benchmark and expand its corpus to at
  least eight cases, so a reported gain is attributed to consensus rather than
  diversity.

**Trigger:** starts after the dispatch repairs land; closes when the retrieval
baseline is re-recorded with the normalized blend and the fusion delta names
which stage produced it.

## News recency measurement

- Add dated results to the news corpus cases and record a measured delta for `ranking.news_recency_half_life_hours`, so the weight is benchmarked rather than only unit-tested.
- Keep the live lane advisory; the gate stays deterministic.

**Trigger:** starts when the news cases carry published dates; closes when the recency weight has a recorded non-negative delta or is retired.

## Non-goals

Open-web scope boundary; the authoritative list lives in `DECISIONS.md`
under `## Scope Non-goals`.
