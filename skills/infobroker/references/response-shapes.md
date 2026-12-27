# Response Shapes

Reference for the two response capabilities callers most often misread: ranked
passages and the `fresh` parameter. Cited requirements live in `infobroker.md`.

## Ranked passages

`fetch_page` with a `question` returns the matched passages in two places with
the same content:

- `snippets` — the envelope-level list, each `{ text, score, index }`.
- `passages` — the same list in normal verbosity, at the envelope level and on each result (compact output keeps the ranked snippet/metadata without duplicate aliases), so a
  caller that reads the deep-search shape sees the ranked text (REQ-021b).

`meta.passages_returned` and `meta.match_quality` describe the ranked set. A
page that matched no passage returns the full content with a note instead; it
still carries the same metadata fields (REQ-021b).

A batch item's passages stay on that item. Batch metadata reports
`passages_returned` per input, and a research element carries its grouped
payload in `meta.per_query[].groups` (REQ-020i), never in a top-level `results`
array it does not have.

## `fresh` is two different things

The same parameter name means different things on the two tools:

- `search_web` `fresh` is a **knowledge-base recall mode**: `false` keeps
  KB-first sufficiency, `true` skips KB recall and searches external providers,
  and `"blend"` keeps cached KB results beside fresh external results.
- `fetch_page` `fresh` is a **cache bypass**: `true` ignores a fresh
  knowledge-base copy of the URL and fetches live. The page is still
  auto-indexed afterward.

Never pass `fresh` from one tool expecting the other tool's behavior.

## Caching and error pages

`fetch_page` serves a knowledge-base copy before an outbound request when one is
within the configured age (REQ-021g). An upstream error page — a reader
`Target URL returned error NNN` notice, a maintenance page, or a
service-unavailable page — is never stored and is returned as a fetch error, so
a later request cannot be served the failure as the resource (REQ-021g).

## Caller hygiene and diagnostics

- `meta.kb_recall` reports the knowledge-base recall state: `hit`, `miss`,
  `blended`, `skipped`, `not_applicable`, or `unavailable` when the store is
  locked and recall is skipped.
- `meta.cache` is `hit` for a served cached page and `unavailable` when a
  locked store skips the `fetch_page` cache read; the network fetch still runs.
- `meta.collection` names the resolved knowledge-base collection or `"*"` for
  all collections; batch items carry it per input and lift it only when all
  agree.
- `meta.relevance` is an advisory `{ band, coverage, weak_count }` object on a
  non-empty single search response (including `deep`); band is `strong`,
  `moderate`, `weak`, or `none`. It is omitted from zero-result, `suggest`,
  `expand`, and `research` responses, and batch items lift it only when all
  agree. It never drops results.
- Report ingest returns `meta.grade` (`{ structural, grounding }`) and
  `meta.verification` (`{ verdict_claims, ledger_matches, unbacked_claims }`);
  `verify_report` returns `results[0].grade` and `results[0].verification`.
  Read the full `verify_report` result — `state`, `state_reason`,
  `results[0].sources.total/verified/drift/unverifiable`,
  `results[0].report_sources.total/verified/drift/unverifiable`,
  `results[0].grade`, and `results[0].verification` — rather than
  `digest_match` alone.
- Successful responses carry a bounded top-level `notices` array when state
  needs attention (including `kb_store_locked`); inspect `notices` and every
  `error.code`/`error.message`/`error.remediation` body, and print them when
  calling tools from code-mode scripts.

## Unknown parameters

`search_web` reports caller-supplied keys it does not declare in
`meta.ignored_params`, beside the provider-level entries for parameters the
serving provider does not support (REQ-020d). A key appearing there was not
applied.

## Result fields

Search results carry `source_quality` (`primary`, `trusted`, `unknown`, `low`, `blocked`) when source quality is enabled; compact output keeps that field, caps snippets at `output.snippet_max_chars`, and batch results preserve `query` and `query_index` provenance.


## Article responses

Articles carry an `article-manifest` block (see `article-template.md`) validated by `validate-article`; use `fetch_page` with `question` for ranked passages while researching and review the compact passage shape before drafting.
