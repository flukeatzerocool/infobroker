# Article Template and Manifest

Articles use their own manifest and order: Brief → Research → Draft → Lint →
Independent Editorial Review → Fact/Quote Audit → Render Check → Archive.
Load `skills/editorial-writing/SKILL.md` to draft and
`skills/editorial-review/SKILL.md` to review independently.

## Article manifest

Place this fenced block before the first article section:

```article-manifest
{
  "title": "Exact article title",
  "dek": "One-sentence standfirst",
  "audience": "general",
  "voice": "plain, concrete, explanatory",
  "target_length": 1200,
  "tolerance": 0.15,
  "language": "en",
  "as_of": "2026-12-27",
  "brief_claims": [
    {"phrase": "blocked phrase", "status": "supported"}
  ],
  "quotes": [
    {"text": "exact quote from the article", "source": "S1"}
  ],
  "sources": [
    {"id": "S1", "url": "https://example.com/source"}
  ]
}
```

Use an audience value from the shared audience list: executive, analyst, engineer, policy, legal, journalist, investor, or general.

Required fields: `title`, `dek`, `audience`, `voice`, `target_length`,
`language`, `as_of`, `brief_claims`, `quotes`, `sources`. `tolerance` defaults
to 0.15. `brief_claims` status values are `supported`, `attributed`,
`disputed`, `unsupported`, `opinion`; a `disputed` or `unsupported` claim
whose phrase appears in the body fails validation. Every `quotes[].text` must
appear verbatim in the article body. Every source URL must cover a body link.
Style metrics (repeated "That's not X. That's Y." and negative-parallelism constructions, filler phrases, vague intensifiers, em-dash density, one-line paragraph ratio, sentence-length statistics) are warnings, not errors. Em-dash density counts body prose words with headings, code, and link URLs excluded. These style checks are heuristic warnings, not errors; a clean article may still be revised.
Article word count counts body prose words with headings, code, and link URLs excluded. Manifest integrity rules: string fields must be non-empty after trimming; as_of must be a valid YYYY-MM-DD date; brief_claims status must be supported, attributed, disputed, unsupported, or opinion; quotes[].source must match a sources[].id; source ids must be unique and URLs absolute http(s); target_length must be a finite number greater than zero; tolerance must be absent/null or a finite number in [0,1].

Validation rejects a missing or misplaced manifest block, off-list audience values, malformed fields or collections, invalid claim statuses or dates, word counts outside the target length and tolerance, prompt leakage, non-verbatim quotes or unmatched quote sources, unlinked or non-HTTP source URLs, duplicate source ids, and blocked brief-claim phrases. It warns on the style metrics above. `validate-article` accepts `--article`, `--json`, `--report-only`, and `--help`, exits non-zero on validation errors unless report-only is set, and gates good and defect article fixtures against their expected outcomes.

## Reader-context rules

No prompt leakage; define names and acronyms on first use; no forward
references; quote speakers with context; keep house voice consistent.
- Prefer primary sources and check each quote in context; record dates against as_of.

## Validation and archive

Run `npm run validate-article -- --article <file>` after drafting and after
every substantive edit. Run independent editorial review and fact/quote audit,
then archive with the article manifest receipt through
`manage_kb (action: ingest, source_type: "report")` and check `meta.report_id`.

Editorial review owns the source-span audit; Fact/Quote Audit runs verify_claims for contested claims; a substantive edit is any change to claims, quotes, structure, or manifest brief_claims/quotes/sources, and both the review skill and validate-article rerun after it; factual corrections carry a Correction note.
