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
