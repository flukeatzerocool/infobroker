# Decision Tree — Shape, Tool, and Escalation Selection

Companion to the `infobroker` `SKILL.md` Phase 0 classify gate and the tool
selection guide. Answer the questions in order; the first affirmative answer
points to the choice. When nothing matches, use the default at the end of each
section. Cross-reference `workflows.md` for each shape's pipeline and
`journeys.md` for the per-intent routing.

## 1.0 Precedence: named shape vs. content read vs. escalation rubric

Three signals compete, and they are not equal. The shape the request names
through its intent markers decides the route; what the content resembles once
read and the §3 escalation score decide rigor only, and only when no shape is
named. On a conflict, keep the named shape and carry the other signal's
obligation as an explicit added step — never switch shapes, because each shape
already carries the property a switch would chase (Vetting grades every item's
source, Gated Analysis reports zero usable sources in its Uncertainty
Register). When no shape is named, §3 still escalates at 3 or more.

## 1. Choose the workflow shape

Ask, in order:

1. Does the request explicitly ask for gated or confidence-scored research
   ("gated research", "gated analysis", "structured analysis")? → **Gated
   Analysis** (route to `analysis-loop`). See §3 to record the rubric total.
2. Is this high-stakes or decision-driving, does it need source-reliability
   grading plus a structured analytic technique, **and does the request not
   name a shape of its own (§1.0)?** → **Gated Analysis**
   (escalate to `analysis-loop`). See §3 for the escalation rubric.
3. Is the user asking you to verify specific claims they supplied ("is it
   true", "fact-check", "verify")? → **Fact-Check**.
4. Is the user asking you to compare or choose among options ("which X is
   best", "X vs Y", "evaluate these")? → **Competitive Evaluation**.
5. Is the user asking for a scholarly synthesis ("state of the art",
   "related work", "literature review")? → **Literature Review**.
6. Is the user asking what changed since a prior point ("monitor", "track",
   "brief me since")? → **Monitoring / Delta**.
7. Is the user asking you to attack a plan or conclusion ("what could go
   wrong", "argue against", "red-team")? → **Adversarial / Red-Team**.
8. Is the user asking you to check a person, organization, or product
   ("vet", "background check", "is it legit")? → **Vetting / Due-Diligence**.
9. Is the request a systematic multi-subtopic investigation (several distinct
   sub-questions, each needing its own sources)? → **Deep-Dive**.
10. Otherwise → **Research & Write** (the default).

**Tie-breakers.** When two shapes plausibly fit:

- Fact-Check vs Research & Write — if the user supplied concrete claims with a
  truth question, fact-check; if they asked for a topic report, research & write.
- Vetting vs Research & Write — if the object is a person/organization/product
  to be cleared or flagged, vetting; if it is a topic to be described, research.
- Deep-Dive vs Research & Write — if the request has named sub-questions or
  "comprehensive" and needs per-subtopic sourcing, deep-dive; if it is a single
  through-line, research & write.
- Competitive Evaluation vs Deep-Dive — if the deliverable is a recommendation
  among named options, evaluation; if it is a survey without a decision, deep-dive.
- Vetting vs Gated Analysis — if the object is a person, organization, or
  product to be cleared or flagged, vetting — even when the framing is
  high-stakes and the contract is large; vetting already grades sources per
  item and states gaps.
- Gated Analysis vs Fact-Check — an explicit request for gated or
  confidence-scored research selects gated analysis even when the content is a
  single claim to verify; the Uncertainty Register carries the zero-source
  outcome, so the safe answer needs no downshift.
- Gated Analysis vs Competitive Evaluation — a decision about what to do under
  uncertainty ("should we move?", "is this worth it?") is gated analysis;
  competitive evaluation is a recommendation among named options scored
  against a matrix.

## 2. Choose the tool

Given a single step in the pipeline, pick by condition:

| Condition | Tool |
|-----------|------|
| Broad search; KB may already hold the answer | `search_web` (KB-first is automatic) |
| A book, edition, author catalog, or ISBN lookup | `search_web (task_type: books)` |
| A clinical trial, recruiting study, or NCT identifier | `search_web (task_type: clinical_trials)` |
| A quotation, who-said lookup, or sourced quote | `search_web (task_type: quotations)` |
| A primary text, historical document, speech, or statute | `search_web (task_type: primary_text)` |
| Answer entirely from stored content, or inspect/maintain the KB | `manage_kb (action: search)` / `manage_kb (action: list)` / `manage_kb (action: stats)` / `manage_kb (action: get)` |
| Previously verified claims were persisted and you want them back without re-searching | `manage_kb (action: claims)` |
| A stored report must be checked against its cited sources without going online | `manage_kb (action: verify_report)` |
| A claim's truth is contested and needs multi-source cross-reference | `verify_claims` |
| You have a URL and need readable content | `fetch_page` |
| You have a URL and a specific question about it | `fetch_page (question)` |
| A URL's content is a bot-wall or an empty JS-rendered shell | `playwright-cli` (headless open + find/eval), then `manage_kb (action: ingest)` the text |
| You need BibTeX references for scholarly writing | `get_citations` |
| You need query autocomplete | `search_web (suggest)` |
| You need ranked passages from the top results, not links | `search_web (deep)` |
| You need query variants before a deep search | `search_web (expand)` |
| Unsure which backend to trust | `inspect_providers (action: list)` / `inspect_providers (action: health)` |
| Config changed and must take effect now | `reload_config` |
| Archive a finished report | `manage_kb (action: ingest, source_type: report)` |

Rule of thumb: `search_web` for lookups and uncontested breadth;
`verify_claims` when agreement across independent sources decides the answer.

## 3. Escalate to `analysis-loop`?

Fill the form, then sum the points. Escalate at **3 or more**.

```
Stakes:          [ ] 0   [ ] 1  a wrong answer has real cost
Decision:        [ ] 0   [ ] 1  it directly drives a decision
Contest:         [ ] 0   [ ] 1  contested or partisan sources likely
Breadth:         [ ] 0   [ ] 1  multiple EEIs need graded sources
Reproducibility: [ ] 0   [ ] 1  needs a confidence-scored, graded audit trail
Total: __ / 5
```

Below 3, run the `infobroker` pipeline. At 3+, escalate to `analysis-loop`.
Record the total and the checked inputs in the report's methodology.

## 4. Edge-case recovery

| Symptom | Action |
|---------|--------|
| `search_web` returns empty or slow | `inspect_providers (action: health)` → a provider may be exhausted or in cooldown; rephrase the query |
| A provider is exhausted (quota 100%) | Let the fallback chain skip it; retry after reset, or `reload_config` to adjust limits |
| A provider returns 429/anti-bot | The server holds it in cooldown (`output.rate_limit_cooldown_ms`); retry later |
| `search_web` routed to the wrong provider kind (e.g. a scholarly query on general web) | Override the chain instead of hard-coding a provider: `search_web (task_type: academic)`; `meta.task_type` reports what was selected |
| Infobroker tool errors | Fall back to built-in `websearch`/`webfetch`, then report the degraded confidence |
| `fetch_page` returns an anti-bot challenge | The chain falls through to the next renderer (REQ-021f); if all renderers are blocked, use `playwright-cli` for the page |
| `fetch_page` returns an empty JS-rendered shell | Use `playwright-cli` (headless) → extract → `manage_kb (action: ingest)` |
| KB is locked (encryption) | `manage_kb (action: encryption, operation: status)` → `manage_kb (action: encryption, operation: verify)` candidate key → `manage_kb (action: encryption, operation: rekey)`; see `journeys.md` |
| No sources found for a finding | Report it as a gap; broaden query angles (see `workflows.md` Monitoring/Delta for baseline reuse) |
| Sources disagree | Report both sides with reliability grades; do not pick the loudest (see `corroboration.md`) |


## Article / Editorial

Route a publication-ready article, feature, essay, newsletter, or editorial explainer to **Article / Editorial** (`references/article-template.md`), not the report skeleton. Use `editorial-writing` for the draft and `editorial-review` for independent review, then validate with `scripts/validate-article.ts`.
