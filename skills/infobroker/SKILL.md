---
name: infobroker
description: >
  Use this skill for any of the following research intents: research a
  topic, fact-check claims, find information from multiple sources, compare
  or evaluate options, do a literature review or state-of-the-art survey,
  monitor or track a topic over time, red-team or stress-test a plan, vet or
  run due diligence on a person or organization, or produce written output
  backed by web research. Load it and follow it BEFORE invoking tools
  directly. Routes the request to the matching workflow shape, then
  orchestrates Infobroker MCP tools → summarization → technical-writing →
  proofreading → translation. For high-stakes questions requiring gated
  analytic rigor, escalate to analysis-loop.
---

# Infobroker — Research & Writing Professional

## When to Use

- User asks to research a topic and produce a written report, article, or analysis
- User asks to fact-check claims with web sources and cross-reference
- User asks to find and synthesize information from multiple sources
- User asks to verify technical claims with authoritative sources
- User asks to find code solutions or evaluate technical answers from the web
- User asks to compare or evaluate options, tools, vendors, or approaches
- User asks for a literature review, state-of-the-art survey, or related work
- User asks to monitor, track, or watch a topic and report what changed
- User asks to red-team or stress-test a plan, product, or conclusion
- User asks to vet or run due diligence on a person, organization, or product
- User asks to translate findings or produce multilingual output
- User asks a complex question that benefits from multi-provider web search

## When NOT to Use

- Simple factual lookup (single Wikipedia visit) — use `search_web` directly
- Purely conversational questions with no research component
- Tasks that require only the AI's internal knowledge, no web lookup

The writing pipeline runs only in a client that loads bundled skills. In a
client without skill loading, Infobroker tools still retrieve and verify
evidence, but no report manifest, validator, or writing pipeline runs; say so
rather than claiming a finished report.

## Phase 0: Classify

Map the request to one workflow shape before any search. Consult
`references/workflows.md` for the full definition of the chosen shape and
`references/decision-tree.md` for the ordered disambiguation questions, the
tool-selection conditions, and the escalation rubric. `references/glossary.md`
defines the shared terminology these references use, and
`references/response-shapes.md` documents ranked passages and the `fresh`
parameter.

| Intent marker | Workflow shape |
|---------------|----------------|
| "research/write a report", general | Research & Write |
| "article/feature/essay/newsletter/editorial" | Article / Editorial |
| "fact-check / verify / is it true" | Fact-Check |
| "deep dive / comprehensive / thesis" | Deep-Dive |
| "compare / evaluate / which is best / X vs Y" | Competitive Evaluation |
| "literature review / state of the art / related work" | Literature Review |
| "what changed / monitor / track / brief me since" | Monitoring / Delta |
| "red-team / stress-test / what could go wrong" | Adversarial / Red-Team |
| "vet / background check / due diligence / is it legit" | Vetting |
| "gated research / gated analysis / confidence-scored research"; high-stakes, decision-driving, needs rigor | Gated Analysis (route to `analysis-loop`) |

**Precedence when signals conflict.** Phase 0 reads three signals: the shape
the request names through its intent markers, what its content resembles once
read, and — for a high-stakes request — the escalation rubric in
`references/decision-tree.md` §3. A named shape decides the route; the content
read and the rubric decide only when no shape is named, and they then add
rigor to the chosen shape rather than switching it. Do not switch either way
on a conflict: each shape already carries the property a switch would chase —
Vetting grades each item's source reliability and states unverifiable items,
and Gated Analysis carries an Uncertainty Register that reports zero usable
sources as a finding. Record the shape, the rubric total, and the deciding
signal in the report's methodology.

The default is Research & Write. Escalate to `analysis-loop` when the
question is high-stakes and requires source-reliability grading and
structured analytic techniques — score it with the rubric in
`references/decision-tree.md` §3 rather than judging by feel.

**Completion token and report block.** The routed shape selects both. End every
reply with this shape's token, verbatim, as the final line — the token follows
the route, never the pipeline you happened to run:

- `Research & Write` → `research complete. <N> sources | <K> findings | <gap> gaps noted`
- `Fact-Check` → `fact-check complete. <N> claims | <T/M/H/MF/F/U> verdicts`
- `Deep-Dive` → `deep-dive complete. <N> subtopics | <K> themes | <C> contradictions`
- `Gated Analysis` → `analysis-loop complete.`
- `Competitive Evaluation` → `evaluation complete. <N> options | <M> criteria | winner: <x>`
- `Literature Review` → `lit-review complete. <N> works screened | <M> included | <G> gaps`
- `Monitoring / Delta` → `monitor complete. <N> new | <M> changed | <K> removed since <date>`
- `Adversarial / Red-Team` → `red-team complete. <N> assumptions | <M> weaknesses | <K> unbroken`
- `Vetting / Due-Diligence` → `vetting complete. <N> items | <V> verified | <R> red flags`
- `Article / Editorial` → `editorial complete. <N> words | <V> verified claims | <Q> quotes`

A non-default shape that defines a block in `references/report-template.md` or `references/article-template.md`
writes that block — open it before drafting. Gated Analysis defines none there
and follows `analysis-loop`'s report contract.

## Pipeline: Research & Write

Default shape for reports, articles, documentation, and analysis.

**Caller hygiene:**
- Inspect and report `meta.kb_recall`, `meta.collection`, `meta.relevance.band`,
  `meta.direction.task_type`, `meta.direction.providers_considered`,
  `meta.attempts`, `notices`, and `error.code/message/remediation`.
- When calling tools from code-mode scripts, print each response's `error`
  body and `notices`, not only status or results.
- Require a `verify_claims` batch before receipt verdicts; read `verify_report`
  in full — `state`, `state_reason`,
  `results[0].sources.total/verified/drift/unverifiable`,
  `results[0].report_sources.total/verified/drift/unverifiable`,
  `results[0].grade`, and `results[0].verification` (ingest:
  `meta.grade`/`meta.verification`) — not `digest_match` alone.

```
RECALL       Infobroker `search_web` KB-first (automatic); `manage_kb (action: search)` only for stored-only answers (report-filtered search with `source_type: "report"` and no collection recalls stored reports from `reports`; an explicit collection scopes it)
SEARCH       Infobroker `search_web`; `verify_claims` for contested claims
EXTRACT      Infobroker `fetch_page` on key URLs (Jina Reader for Markdown); when
             reading a page to answer a specific question, pass `question` to get
             the ranked passages that address it instead of the whole page;
             `search_web (deep)` reads the top results in one call, and
             `search_web (research)` is the multi-variant fan-out for Deep-Dive,
             Competitive Evaluation, and Gated Analysis
VERIFY       cross-reference, score confidence, flag contradictions
SUMMARIZE    `summarization` skill — condense findings before writing
WRITE        `technical-writing` skill — hand it the routed shape, audience, and
             target length; use the shared skeleton, the `report-manifest` block,
             and the shape's block in `references/report-template.md`
REDRAFT-CHECK  FACT-CHECK DRAFT: extract every claim in the draft and verify
             them in one `verify_claims (claims: [...])` batch call; a claim
             the evidence does not support is removed or marked unverified —
             never rescued by attribution or softening. Then re-run the batch
             once to confirm. Carry each remaining claim's `modality`,
             `attribution`, and `support_span` into the report manifest; never
             upgrade a hedged
             source ("reportedly") to a flat assertion.
             Decompose an interpretive thesis into its checkable premises and
             verify those; the thesis itself is recorded as a manifest
             assumption with its strongest counter-reading, never as a verdict
VALIDATE     `scripts/validate-report.ts --report <file>` — fix every error
             (missing section or shape block, uncited or unlabeled finding,
             unresolved [S#], register row missing a grade, date, or URL,
             invalid manifest value) before delivery
POLISH       `proofreading` skill — grammar, spelling, style, clarity, tone
TRANSLATE    load and apply the `translation` skill when the user asked for a
             non-English output; record the output language in the manifest
             `language` field; keep the canonical section headings
REVALIDATE   run `scripts/validate-report.ts --report <file> --expect-language
             <tag>` again on the final artifact after polish and translation
             (pass the tag whenever TRANSLATE ran); fix every error before
             delivering
ARCHIVE      (required) `manage_kb (action: ingest, source_type: "report")` with a
             `receipt` carrying the manifest claims (preserving `modality`,
             `attribution`, `support_span`) and `sources` (Source Register URLs);
             ingest the finished deliverable; wait for `meta.report_id`; check
             `meta.grade`/`meta.verification`; on recall run `verify_report`
             before reuse; if KB storage is unavailable, append `archive
             unavailable: <reason>` to the token line instead
CITE         an inline `[S#]` marker on every factual claim, resolving to the
             Source Register entry that carries the URL
```

Every shape uses the shared skeleton unless its block in `report-template.md`
explicitly says "skeleton omitted". The canonical order above is the only
pipeline order; `references/workflows.md` and `references/pipeline-map.md`
repeat it verbatim.

Run every pipeline step that applies to the request, in order, and complete
the tail steps (WRITE, POLISH, TRANSLATE, CITE) before emitting the token.
The completion token is the final line of your reply, emitted only after the
TRANSLATE step has produced the non-English output the user asked for — do
not emit the token and drop the translation. End your reply with the routed
shape's completion token from the Phase 0 list — never this pipeline's own —
verbatim, as the final line.

If ARCHIVE could not run because knowledge-base storage is unavailable, append
`| archive unavailable: <reason>` to the token line instead of claiming a
stored report.

Every report uses one confidence scale, one likelihood lexicon, and one set of
source grades from `references/confidence.md`. Do not invent a second scale.

## Pipeline: Fact-Check

Use when the user wants to verify specific claims.

**Caller hygiene:**
- Inspect and report `meta.kb_recall`, `meta.collection`, `meta.relevance.band`,
  `meta.direction.task_type`, `meta.direction.providers_considered`,
  `meta.attempts`, `notices`, and `error.code/message/remediation`.
- When calling tools from code-mode scripts, print each response's `error`
  body and `notices`, not only status or results.
- Require a `verify_claims` batch before receipt verdicts; read `verify_report`
  in full — `state`, `state_reason`,
  `results[0].sources.total/verified/drift/unverifiable`,
  `results[0].report_sources.total/verified/drift/unverifiable`,
  `results[0].grade`, and `results[0].verification` (ingest:
  `meta.grade`/`meta.verification`) — not `digest_match` alone.

```
RECALL       Infobroker `search_web` KB-first (automatic); `manage_kb (action: search)` only for stored-only answers (report-filtered search with `source_type: "report"` and no collection recalls stored reports from `reports`; an explicit collection scopes it)
EXTRACT      claims from the user's input
SEARCH       each claim with Infobroker `search_web` (per-claim queries)
CROSS-CHECK  Infobroker `verify_claims` for multi-source verification
VERDICT      assign True→Unverifiable + confidence + likelihood + justification
SUMMARIZE    `summarization` skill — executive summary
WRITE        `technical-writing` skill — the shared skeleton plus the Fact-Check verdict table
REDRAFT-CHECK  FACT-CHECK DRAFT: extract the draft's claims and re-verify them
             in one `verify_claims (claims: [...])` batch call; a claim the
             evidence does not support is removed or marked unverified, and
             each remaining claim's `modality`, `attribution`, and
             `support_span` are preserved
             in the manifest
VALIDATE     run `scripts/validate-report.ts --report <file>` before delivery
POLISH       `proofreading` skill
TRANSLATE    `translation` skill when the user asked for a non-English output;
             record the output language in the manifest `language` field
REVALIDATE   run the report validator again on the final artifact with
             `--expect-language <tag>` when TRANSLATE ran
ARCHIVE      (required) `manage_kb (action: ingest, source_type: "report")` with a
             `receipt` carrying the manifest claims (preserving `modality`,
             `attribution`, `support_span`) and `sources` (Source Register URLs);
             ingest the finished deliverable; wait for `meta.report_id`; check
             `meta.grade`/`meta.verification`; on recall run `verify_report`
             before reuse; if KB storage is unavailable, append `archive
             unavailable: <reason>` to the token line instead
CITE         source URLs with every verdict
```

Run every pipeline step that applies to the request before emitting the
token. End your reply with the routed shape's completion token from the
Phase 0 list — never this pipeline's own — verbatim, as the final line.

If ARCHIVE could not run because knowledge-base storage is unavailable, append
`| archive unavailable: <reason>` to the token line instead of claiming a
stored report.

## Other Workflow Shapes

Competitive Evaluation, Literature Review, Monitoring/Delta,
Adversarial/Red-Team, and Vetting/Due-Diligence are defined in
`references/workflows.md`. Route to the matching shape after Phase 0
classification; each shape composes the same primitives (recall → search →
extract → verify → write → redraft-check → validate → polish → translate →
revalidate → archive → cite) into its own sequence and ends with its own
output block in `references/report-template.md`. To add a shape of
your own, follow `references/skill-authoring.md`.

Always end your reply with the routed shape's completion token from the
Phase 0 list — the same literal `references/workflows.md` defines — verbatim,
as the final line. The token is a required part of the deliverable, not an
optional summary. Run every pipeline step the shape defines before emitting
the token — do not stop early.

## Tool Selection Quick Guide

| Intent | Tool | Provider hint |
|--------|------|--------------|
| Search web broadly | `search_web` | Auto-selected (default: DuckDuckGo) |
| Read/scrape a URL | `fetch_page` | Jina Reader (auto Markdown); use `fetch_page (question)` to extract ranked passages |
| Autocomplete a query | `search_web (suggest)` | DuckDuckGo |
| Topics, entities, clusters, timeline | `search_web (analyze)` | Derived in-process from returned results |
| "Which tool should I use?" | `search_web` | Auto-selection returns serving provider |
| Multi-source truth-finding | `verify_claims` | Uses all active providers |
| Academic citations | `get_citations` | BibTeX references from scholarly sources |
| Check provider status | `inspect_providers (action: list)` / `inspect_providers (action: health)` | N/A |
| Reload config at runtime | `reload_config` | N/A |
| Search local knowledge base | `manage_kb (action: search)` | Semantic + keyword hybrid |
| Ingest into knowledge base | `manage_kb (action: ingest)` | Text or URL |
| Knowledge base stats | `manage_kb (action: stats)` | Operational metrics |
| Persisted claim ledger | `manage_kb (action: claims)` | Claims recorded by `verify_claims`, newest first; filter by `query` or `source_url` |
| Verify a report receipt | `manage_kb (action: verify_report)` | Offline recheck of a stored report receipt against the cached report and its cited sources; reports drift, unverifiable, or receipt_not_found |
| Delete from knowledge base | `manage_kb (action: delete)` | By collection or source URL |
| Translate findings | `translation` skill | Multilingual output |

## When to Escalate

Use the `analysis-loop` skill instead of the standard pipeline when the
request explicitly asks for gated or confidence-scored research ("gated
research", "gated analysis"), or when the question is high-stakes or
decision-driving and requires gated analytic rigor: confidence-scored
findings, source-reliability grading, structured analytic techniques
(analysis of competing hypotheses, devil's advocacy), and explicit
refinement rounds. This skill runs the lighter research-and-write path;
`analysis-loop` runs the disciplined, gated path.

## Best Practices

- Always use `search_web` before `fetch_page` — verify the URL exists
- Use `verify_claims` for claims where the truth might be contested; use `search_web` for simple lookups
- When writing output, route through the full pipeline (search → verify → summarize → write → polish)
- Cite sources with URLs for every factual claim
- Fall back to built-in `websearch`/`webfetch` only when Infobroker tools error
- Check `inspect_providers (action: health)` if searches return empty or slow — a provider may be exhausted
- When a tool errors or the server will not start, follow the symptom → cause → fix entries in `references/troubleshooting.md`


## Pipeline: Article / Editorial

Use for articles, features, essays, newsletters, and editorial explainers.
Load `skills/editorial-writing/SKILL.md` for drafting and
`skills/editorial-review/SKILL.md` for the mandatory independent review.

**Caller hygiene:** Inspect `meta.kb_recall`, `meta.collection`,
`meta.attempts`, `notices`, and `error.code/message/remediation`; print them
from code-mode scripts.

```
BRIEF        capture manifest fields and house-style voice in
             `references/article-template.md`
RESEARCH     Infobroker `search_web` KB-first (automatic), `fetch_page`, and
             `verify_claims` for contested claims; `manage_kb (action: search)`
             only for stored-content-only answers
DRAFT        `editorial-writing` skill: claims ledger and reader-context rules
LINT         `scripts/validate-article.ts --article <file>` with the fenced
             `article-manifest` block; fix every error before review
INDEPENDENT EDITORIAL REVIEW  `editorial-review` skill, fresh reader with no
             source access, then fact/quote audit and style audit
FACT/QUOTE AUDIT  verify every quoted span against its source; run
             `verify_claims (claims: [...])` for contested claims
RENDER CHECK check Markdown links, manifest fields, word budget, and quotes
ARCHIVE      `manage_kb (action: ingest, source_type: "report")` with the
             article manifest receipt and sources; check `meta.report_id`;
             run `verify_report` before reuse; when storage is unavailable
             append `archive unavailable: <reason>`
```

The canonical Article order is Brief → Research → Draft → Lint → Independent
Editorial Review → Fact/Quote Audit → Render Check → Archive. End your reply
with the Article / Editorial shape's completion token from the Phase 0 list,
verbatim, as the final line — never this pipeline's own token.
