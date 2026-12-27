---
name: editorial-writing
description: >
  Use to plan and draft publication-ready articles with house-style voice
  calibration, a claims ledger, reader-context rules, and anti-slop checks.
  Produces the article and its article-manifest for validation.
---

# Editorial Writing

Use for articles, features, essays, newsletters, and editorial explainers.
Not for structured research reports (use the `infobroker` report shape) or
plain copyediting (use `proofreading`).

## Workflow

1. **Brief and voice.** Capture title, dek, audience, voice, target length,
   tolerance, language, as-of date, and an exemplar or house-style notes.
   Calibrate sentence length, register, and structure from the exemplar.
2. **Claims ledger.** List every factual claim as
   `supported`, `attributed`, `disputed`, `unsupported`, or `opinion`.
   Supported claims carry a source URL; attributed claims quote the speaker
   and context; unsupported claims are removed or explicitly framed as opinion.
3. **Outline and draft.** Write to the target length within the manifest
   tolerance. Follow the article manifest contract in
   `skills/infobroker/references/article-template.md`; include the fenced
   `article-manifest` block before the first section.
4. **Reader context.** Never leak prompt or instruction text into the article;
   define names and acronyms on first use; avoid forward references; quote a
   speaker with enough context to stand alone.
5. **Anti-slop pass.** Remove repeated contrast constructions, filler hedges,
   generic transitions, and one-line paragraph padding. Prefer concrete detail.
6. **Handoff.** Draft is ready for `scripts/validate-article.ts` and the
   independent `editorial-review` skill. Re-run after every substantive edit.

## Output contract

End your reply with the completion token, verbatim, as the final line:

`editorial-writing complete.`
