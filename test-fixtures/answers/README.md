# Answer-level accuracy fixtures (REQ-130a)

Authored, offline corpus for the answer-level lane. Nothing here is fetched at
run time (`trust: repo`); the pages are written by hand and the runner only
reads them.

## Shape

- `queries.json` — `{ version, k, support_threshold, cases }`. 50 cases:
  40 answerable and 10 must-abstain, spread evenly across the five §7.1 task
  types (`general_web`, `academic`, `news`, `code`, `structured_fact`):
  8 answerable + 2 must-abstain per type.
  - An answerable case carries `answer` (the gold phrase) and 5 candidate
    results: the answer page plus four distractors.
  - A must-abstain case carries 2–3 results whose pages share no token with the
    query, so the scripted answerer abstains.
- `pages.json` — `{ version, pages }`, the authored page text keyed by the exact
  result URL. The runner fetches only from this map.
- `baseline.json` — the committed floor, written by
  `npm run benchmark-answers -- --update-baseline --reason <text>`. The default
  run exits 1 when a metric regresses by more than 0.02 (a rise in
  `false_abstention` is the regression direction).

## Metrics

- `answer_recall_at_k` — an answer-bearing passage is returned at rank ≤ k.
- `extractive_answer_accuracy` — the best query-overlapping sentence of the
  top-ranked passage contains the answer.
- `citation_support_precision` — the emitted span contains the answer under a
  padded deterministic normalized match.
- `abstention_recall` — must-abstain cases where the answerer abstained.
- `false_abstention` — answerable cases where the answerer abstained; lower is
  better.

## Overfitting and the holdout

The committed corpus is a regression floor, not a tuning target. A private
holdout corpus lives outside this repository and is run for release checks; it
is never committed. Do not edit a page to move a score — fix a genuine fixture
defect (wrong URL mapping, missing query overlap, an answer the text does not
contain) and record the reason.

## Caps

Each case stays under 4,000 bytes and each JSON file under 250,000 bytes; the
fixture-bound test enforces both.
