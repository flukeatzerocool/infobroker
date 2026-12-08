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

## Increment 1 — Correctness defects (citation surname, entity boundary, Wikipedia language)

- Key `get_citations` by the author's surname for both "Jane Doe" and
  "Doe, Jane"; stop entity extraction joining a proper noun across a sentence
  boundary while keeping `AT&T`, `Hewlett-Packard`, and multi-word names
  intact; fetch the language edition named by a `*.wikipedia.org` URL instead
  of always querying English.
- Record the remaining capitalized-run heuristic limits as a `DECISIONS.md`
  entry citing REQ-127, and add the three reader-facing CHANGELOG bullets.

**Trigger:** starts the programme; closes when the focused tests,
`version-sync`, and `validate-spec` pass and the increment is committed.

## Increment 2 — Stop shipping test helpers

- Exclude `stub-provider`, `test-isolation`, and `test-tmp` from the build and
  assert their absence in `check-pack`, keeping the entry allowlist and the
  2 MB tarball cap.

**Trigger:** starts after Increment 1; closes when a clean build emits none of
the three helpers and `check-pack` passes.

## Increment 3 — Type the tool boundary

- Replace the seven `params: any` handlers and `instrumentTool`'s `any`
  parameters with `z.infer` types and the SDK's own parameter types, keeping
  every tool schema in `src/index.ts` so REQ-080 defaults still reconcile.

**Trigger:** starts after Increment 2; closes when
`grep -nE '^[^/]*: any\b' src/index.ts` prints nothing and the contract gates
pass.

## Increment 4 — Extract shared responses and the search handler

- Add `src/tool-responses.ts` (`ok`, `json`, `slugify`) and
  `src/search-handler.ts` (`doWebSearch`, `collectSuggestions`), leaving
  registration, startup, and `main` in `src/index.ts`.

**Trigger:** starts after Increment 3; closes when the suite and the
debate-club Arena pass and `git diff -M` reads as move-only.

## Increment 5 — Extract fetch and provider tools

- Add `src/fetch-handler.ts` and `src/provider-tools.ts` for the fetch and
  provider handlers, leaving `src/index.ts` with registration, startup, and
  `main` only.

**Trigger:** starts after Increment 4; closes when the suite and Arena pass and
`src/index.ts` is under 1,000 lines, or the stop-and-report clause is recorded.

## Increment 6 — Split the configuration validator

- Split the 893-line `validateConfig` into one validator per section in
  `src/config-validation.ts`, keeping the call order and every message literal
  verbatim.

**Trigger:** starts after Increment 5; closes when `src/config.test.ts` and
`check:fast` pass with no message literal changed.

## Increment 7 — Lint and coverage gates

- Add a Biome correctness/suspicious lint gate with formatting off, and a v8
  coverage ratchet at the measured baseline; regenerate the gate table and move
  the shipped increments into the CHANGELOG.

**Trigger:** starts after Increment 6; closes when `lint:ts`, `coverage`,
`check:fast`, `audit`, and `check-gate-table` pass and the CHANGELOG records
all seven increments.

## Non-goals

Open-web scope boundary; the authoritative list lives in `DECISIONS.md`
under `## Scope Non-goals`.
