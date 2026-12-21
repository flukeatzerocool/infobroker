<SCOPE>

Scope rules:
- Base ref: <BASE_REF>. The change set is everything committed since it, not
  the working tree (the pipeline requires a clean tree). Use
  `git log <BASE_REF>..HEAD` to enumerate the change intents and
  `git diff <BASE_REF>..HEAD` for the exact edits.
- In a change-set review, cover the changed REQ bodies and every REQ that
  references a changed tool, file, flag, or provider. Follow a reference out
  of the changed set when correctness depends on it.
- In a shard review, cover every REQ and prose block in the named sections,
  following references out of the shard where needed.
- A deep review covers the whole file end to end.
- If the change set is empty, say so and still perform the shard pass.

Apply the proofreading skill to the spec prose in scope: grammar, spelling,
punctuation, style, and consistency. Then run
the spec authoring audit directly against every REQ body in scope (the mechanical
`validate-spec` gate covers structure; this step checks authoring
conformance): verify every REQ body conforms to the spec's authoring
conventions (AGENTS.md Appendix B / SR-011): contracts not implementations,
no parameter types, no Default: clauses, no enumerated catalogues, no
algorithm descriptions. Flag any violation with the REQ number, the
offending text, and the rule violated.

Also check: REQ block hygiene (missing `_Check:` citations), manifest
completeness, test ID consistency, tool name consistency, term definition
hygiene, and golden transcript coverage. Report findings with severity
tiers (critical / high / info).

Also check semantic staleness a mechanical gate cannot see: prose or skill
references that name a removed REQ, tool, or provider as if it were still
current, or that describe a file, flag, or behavior no longer present in the
tree. Report these under the same severity tiers.

Do not re-implement the mechanical gates. `npm run validate-spec`,
`npm run validate-readme`, `npm run test`, and `npm run check-gate-coverage`
already verify REQ structure and mechanical limits, manifest completeness,
bidirectional citation, clause coverage, tool and provider names, and README
claims. Run a gate once if you need its output; do not rebuild its checks with
ad-hoc `npx tsx -e` or grep probes. Spend the step's effort on what the gates
cannot see: semantic staleness and prose quality.

Auto-fix findings where safe: typo corrections, missing punctuation,
whitespace normalization. Do NOT auto-fix: REQ body rewrites, structural
changes, test ID assignments, or anything that changes semantic meaning.
Claim an auto-fix only when an Edit or Write call for it succeeded — a
correction you describe but never apply leaves the spec unfixed.

When your analysis is final and the counts are settled, write the summary
artifact as your last action. Do not write it earlier: the counts must match
the analysis you just finished, and a stale summary fails the pipeline gate.

Use the Write tool to create <SUMMARY_JSON> (an absolute path) with exactly
the JSON shape {"status":"complete","critical":N,"high":N,"info":N}. Writing
this file is part of the step, not a formality: the pipeline fails the run
when the file is missing, unparseable, or its counts disagree with your
closing token. Do not state that you wrote it unless a Write tool call
succeeded.

Then end your reply with this line, verbatim, as the final line, copying the
numbers from the JSON you just wrote — do not recompute them:

READTHROUGH <crit> critical; <high> high; <info> info

Gate: critical findings halt the run; high findings enter bounded repair and
must be cleared before shipping; info is advisory.
