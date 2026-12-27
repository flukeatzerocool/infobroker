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

## Remediate 2026-12-27 review findings
- Execute the approved thirteen-increment plan at `/home/fluke/.local/state/opencode/plans/3b34aea2bce9fb4da60d99c296e2000157a146aca988b48969a73d1a3d3aec94/2026-12-27T19-01-14-275Z-f09a9a25.md` (approved sha256 `f09a9a254de48a7a87f2c92d9f12dce7ac97df4d07c62c73f017b6ae848fd6bd`): correctness fixes, docs/defaults drift guards, cancellation and shared-state hardening, contract fixes, and boundary tests.
- Land Increments 1–13 locally with their targeted tests, `typecheck`, and `validate-spec`; close with the full `npm run check`, a `LOOP PAUSED` AAR, and remove this roadmap section when the plan ships.
**Trigger:** the approved plan starts execution in a fresh AIP session; closes when Increments 1–13 land and the full `npm run check` passes.

## Editorial corrections and revision metadata
- Add an optional corrections/revision field to `article-manifest` and propagate it through report receipts and verification.
- Document the update workflow for a published article that has been corrected.
**Trigger:** an article needs an in-place correction recorded in its archived receipt.

## Automated article link-liveness check
- Add a deterministic link-liveness check for article manifest source URLs, reporting reachability without gating on transient network failures.
- Cover live, blocked, dead, error, and unverified states with hermetic fixtures.
**Trigger:** manual link-liveness review repeatedly misses dead source links in published articles.

## Non-goals

Open-web scope boundary; the authoritative list lives in `DECISIONS.md`
under `## Scope Non-goals`.
