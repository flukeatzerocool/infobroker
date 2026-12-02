# Retrieval-quality benchmark (REQ-130)

`queries.json` is a deterministic, offline retrieval benchmark. Each entry
carries a query, graded relevance judgments, and the raw multi-provider
results that a search would have returned. `scripts/benchmark-retrieval.ts`
runs those raw results through the real reconciliation path
(`reconcileResults`) and reports precision@k, recall@k, MRR, and nDCG, plus the
same metrics for unchanged provider order so the reconciliation effect is
visible.

`recall@k` is only meaningful when a case returns more than `k` results: with
five or fewer candidates every relevant document is inside the window by
arithmetic. The corpus therefore carries wide cases (8–10 results) where the
relevant document sits low in provider order, and the suite asserts
`raw.mean_recall < reconciled.mean_recall` — recall can fall, and reconciliation
is what lifts it. A case is authored for realism, never tuned until the score
looks right.

Coverage is per task type. Every search chain in the shipped `dispatch` table
(`content_fetch` excluded, because it reads pages rather than searching) needs
at least one wide case; the suite derives that set from `config.json`, so a new
chain fails the gate until a case measures it.

Some cases also carry `groups`, per-provider raw lists for the fusion control.
The suite scores the fused order against the same judgments and requires it to
beat the first provider's order; a mutation that drops reciprocal-rank consensus
must lower the score. Fusion suppresses near-duplicates (0.8 title-plus-snippet
Jaccard, 8-word floor) ahead of bounding, so a duplicate cannot take a slot from
a relevant document.

News cases carry `published_date` values. The report also scores the news subset
twice with the same ordering function: once as the reconciled order, and once
with the bounded recency multiplier from `ranking.news_recency_half_life_hours`
applied. The difference is the measured recency delta; the control and the
treatment share the array and the ranking function, so only the multiplier
differs. Dates are editorial inputs with a stated reason, not observed history.
`news-freshness-overtakes` is the case with a non-zero delta: an older overview
outranks the relevant report on relevance, and the weight lifts the report.

This is distinct from `test-fixtures/calibration/gold.json` (REQ-123), which
measures confidence calibration, not retrieval quality.

Run:

```sh
npm run benchmark-retrieval
npm run benchmark-retrieval -- --json
```

`baseline.json` records the committed floor used by
`src/retrieval-benchmark.test.ts`. Refresh it deliberately, with a recorded
reason, after a ranking change:

```sh
npm run benchmark-retrieval -- --update-baseline --reason "why the baseline moved"
```

The reason is required and is written into the baseline, so a refresh always
records what changed.

Keep fixtures small and offline. Add a query with judgments and raw results;
do not fetch live pages here.
