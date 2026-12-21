# Push Pipeline

The read-through reviews the change set since the release base plus every
REQ that references a changed tool, file, flag, or provider, then one rotating
spec shard as a drift pass. Six shards keyed to section anchors cover the whole
file every six releases; the cursor is the newest line-initial
`Push pipeline <date> (review S3/6)` marker in a commit subject or body, and
`(deep review)` resets it to S1. Split-series bucket commits carry the shared
marker in their body, so the newest commit supplies the cursor. `--deep-review` reads
the whole spec in one pass instead.

The release change set is the diff from the last published release base through
the working tree. `release_base_ref` resolves that base to a full commit SHA:
the highest numeric CalVer tag merged into HEAD and published on origin; when
the origin probe is disabled by `--no-push`, fails, or finds no published
merged tag, it falls back to the highest local merged tag (warning on probe
failure or local-only fallback; a local-only tag never outranks a published
one), then `origin/main`, then the root commit. The read-through scope, sync and changelog prompts, and the
semantic/README guards all diff from that base; untracked files are added
separately. REQ-body change detection parses `**REQ-...**` blocks and their body
paragraphs, so wrapped bodies and case-only body changes count while
header-only title edits and narrative edits do not.

`scripts/push-pipeline.sh` runs a cheap static preflight (typecheck, lint,
validate-spec, validate-readme, script discipline, version-sync — from
`static_audit_cmd`) before any AI edit, and one full `npm run check` gate on
the tree about to be committed. Repair turns do not invoke `npm run check`:
they run fast targeted checks for the files they touched, because the
pipeline re-runs the failed gate immediately and owns the final full gate.
The sync prompt runs only `validate-spec` and leaves tests, version-sync, and
typecheck to the single post-sync gate. The changelog prompt requires a bullet
for any added or modified REQ body even when behavior is unchanged;
`CHANGELOG NO CHANGE.` is allowed only when no REQ body changed and no `src/`
behavior changed (the pipeline also detects semantic `src/` and REQ-body edits
independently and retries a missing entry).

`scripts/push-pipeline.sh` runs its review-only AI steps (read-through,
changelog, scan, README) under the non-thinking `pipeline-fast` agent
(`.opencode/agents/pipeline-fast.md`); the server-sync step keeps the full
`build` agent. Config-derived references — provider auth, provider map, provider privacy,
and the configuration schema (`config.schema.json`) — are generated
deterministically before the read-through. Step 6 is
deterministic (`scripts/scan-refs.ts`,
`scripts/scan-git-refs.ts`); pass `--scan-ai` for the deep AI scan, which runs
its two prompts concurrently in isolated sessions. Each AI step runs in its
own fresh session via `pipeline_step_invocation` (unique title per invocation,
never `--session` or `--fork`); a retry starts another fresh session, and no
step shares a growing transcript. Every failing gate enters a
bounded auto-repair loop (`PIPELINE_FIX_ATTEMPTS`, default 2) driven by
`scripts/pipeline/prompts/fix-gate.md`; read-through high findings keep the
dedicated `fix-high.md` repair plus a fresh re-review. The server-sync step is
followed by an independent code review of its source diff in an isolated session
(`sync-review.md`), recorded in `sync-review.json`: it is skipped when the run
changed no source or config, and also skipped when the only source change is
version literals in `src/index.ts` (`sync_review_required` diffs HEAD and uses
the same `version_only_diff_text` filter as the release-base check); it halts
on a critical finding and repairs high findings within the same fix budget.
The README-sync guard uses `readme_content_changed`: README edits that only
touch `v<X.Y.Z>` tokens or the `Last updated: <date>.` line count as unchanged,
while any prose change counts as updated. Exhausting the budget
stops the run for human attention; it never loops unbounded. The default run
commits the prepared tree once, keeping the `(review SN/K)` shard marker in the
subject (split-series commits carry the marker in their shared body);
`--split-commits` opts into the convention series (spec → source →
tests → pipeline → docs → release, from the pure `planCommits` classifier in
`scripts/lib/release-policy.ts`), where each earlier commit is `typecheck`-
verified and the version stamps plus the new CHANGELOG entry are snapshotted,
rewound to the pre-run version, and restored before the final release commit.
Both paths print a readiness report and ask for push approval —
`--yes` pre-approves, `--no-push` commits locally and exits 0, and a
non-interactive run without `--yes` exits 1 rather than publishing. Before
staging, a run that changed files through AI steps goes through the AI-diff
acceptance gate (`ai_diff_gate_action`): an interactive terminal shows
`git status --short` and `git diff HEAD --stat` and asks for confirmation
(declining exits 0 without staging), while an unattended run requires
`--accept-ai-diff` and fails with review instructions otherwise. `--no-ai`
prepared releases and clean trees need no extra flag. Per-step
wall times are recorded under the run directory (`timings/`, one file per step,
so concurrent scans cannot clobber each other) and printed at the end; every
gate attempt, including the final gate and each repair-loop attempt, is
recorded as a `gate-*` entry (repeated attempts get a `#N` suffix); the
fixture-refresh cadence report is surfaced in the final summary. `--from=<step>`
/ `--to=<step>` run a bounded range for testing and are validated against the
step list (an unknown step is rejected before any work runs); a step range
does not commit or push unless `--commit` is given, and `--to` never publishes
because the tree it leaves is not a release. `--resume` continues the newest
run recorded for the current repo and branch and accepts the dirty tree an
interrupted run left behind, refusing only if HEAD or the branch moved.
`--run-id=<id>` (or a `PIPELINE_RUN_DIR` override) pins a specific run
directory and resumes from its journal when one exists, exactly like
`--resume`. `--dry-run` is
non-mutating (spec audit + deterministic scans only, working tree left clean;
run logs still land under TMPDIR);
`--no-commit` runs all steps including AI edits but stops before staging,
leaving the tree dirty for inspection. The release path is split in two:
`npm run prep` is that `--no-commit` run, so the AI diff is reviewed and
committed in the session loop; `npm run release` runs `--no-ai`, which skips
the read-through, sync, changelog, and README steps plus the AI scan and the
auth refresh (the prepared tree is verified by the final check instead),
requires a clean tree whose version and CHANGELOG already agree
(`npm run version-sync`), then runs the deterministic scan steps, the full
gate suite, the commit, the tag, and the push. A deterministic release
therefore publishes the tree that was prepared and reviewed and never needs
`opencode` or `curl`. The
entry point is `prep`, not `prepare`, because `prepare` is an npm lifecycle
hook that would run the pipeline on every `npm install`. Staging is whole-tree with a deny-list
and a fail-closed leftover check, so tracked paths the old allowlist omitted
(e.g. `test-fixtures/`, `DECISIONS.md`, `bin/`) can no longer be silently
dropped. Secret scanning reports `path:line` only and never logs the matched
value. Push, tag, and mirror operations target the current branch rather than
a hardcoded `main`. The version bump is deterministic: after the sync agent succeeds and before
its independent review, the pipeline runs `npm run version-bump` itself. The
run journal records `version_bumping` then `version_bumped`, so a crash between
the two re-runs the idempotent bump on resume while `version_bumped` skips a
second bump. `RELEASE_VERSION` and `TAG_NAME` are derived exactly once after
the sync block. Before a commit with staged changes (when `--no-push` is not
set), the pipeline probes every participating remote for `refs/tags/<tag>`;
any existing tag refuses the commit with
`v<version> is already published; a correction is a new version, never a moved tag`
before local HEAD advances, while a probe failure is fatal. `--no-push` skips
this guard and the release-base probe. `--no-ai` releases remain read-only,
skip the auth refresh, and keep the version-sync precheck. The deprecated
`--parallel` no-op and `--single-commit` alias have been removed; both are
rejected as unknown flags.

Changelog promotion is deterministic and range-gated. When the requested step
range includes `changelog` on a real AI run (not `--dry-run`, `--no-ai`, or the
harness stub), the pipeline moves the first `## Unreleased` section into the
seeded `## <version> — ` heading before the changelog step: an empty seeded
title takes the Unreleased title (or `Release <version>` when bare/empty), the
body is placed or appended under the heading with one blank line, and the
Unreleased section is removed from its original position. After the step it
validates the pipeline-only release invariant: the first `## ` heading is
`## <version> — <non-empty title>`, exactly one heading names that version, and
no `## Unreleased` heading remains. A `CHANGELOG NO CHANGE.` reply fails this
check if the title is empty or Unreleased remains. Ranges excluding
`changelog`, `--to`, `--dry-run`, `--no-ai`, and stub runs skip both promotion
and check. `Unreleased` stays valid outside a pipeline release and the
repository CHANGELOG is not retroactively rewritten.

The release version and tag name are derived once from `package.json` after
the sync block, so a mid-run version bump cannot relabel an old tag onto new
code.

Publication is idempotent per participating remote. The participating remote
set is defined once: `origin`, plus `github` when that remote is configured
and `--no-mirror` is not set. Each remote is probed once before the tag
decision and publish plan, and the same snapshot feeds both. A tag present on
any participating remote at a commit other than HEAD is refused — a correction
is a new version (D-092), and `--force-tag` no longer exists. When every
present remote target equals HEAD the tag is satisfied (`keep`): the local tag
is created or aligned to HEAD if needed, and no remote tag is ever moved. With
no present remote target, `create` tags HEAD, while `move` applies only to an
interrupted publish's local-only tag that still carries the release version and
is an ancestor of HEAD. Release tags are created annotated (`git tag -a -m` with `release_tag_message`:
`v<version> — <title>` from the CHANGELOG heading, or `Release v<version>` when
bare); git's `tag.gpgSign` remains authoritative for signing. Annotated tags
are compared by their peeled commit SHA. Release commits (single and
split-series alike) carry trailers after the summary: `Release-Base`,
`Release-Version`, `Review-Shard`, `Run-Id`, and `Repairs`. Every successful
non-dry completion, including `--no-push`, archives the run record under
`${INFOBROKER_RELEASE_ARCHIVE:-${XDG_STATE_HOME:-$HOME/.local/state}/infobroker/releases}/run-<version>-<timestamp>`
with `state.json`, `publish-snapshot.tsv`, `readthrough.json`, `sync-review.json`,
`scan-refs.json`, `scan-git-refs.json`, `fixture-freshness.txt`, `timings/`,
and `readiness.txt`, and prints the archive path.

The publish plan emits only the stale refspecs per remote (branch first, then
tag) and pushes them with `--atomic` in one push per remote, so a rejected tag
cannot leave the branch published without it. After every push each
participating remote is re-probed and must report both branch and tag at HEAD;
success is claimed only then. If origin succeeds and the mirror push fails,
the message states that origin is published while the mirror and its CI
publish are pending, and a re-run (or `--resume`) completes only the missing
copy. `--no-push` exits after the readiness report and performs no remote
probe, tag, or push. `--no-mirror` skips mirror probing, pushing, and
verification and reports the deliberate mirror lag. A full `npm run check`
on the tree to ship runs before staging; its success writes the tree-keyed run
record that lets `.githooks/pre-push` skip its own duplicate suite for exactly
that commit when the tree is clean and CI is unset. An unexpected command
failure exits 2; gate failures and required human approval exit 1.

Runs are serialized with a kernel lock: `flock` is a pre-flight dependency for
non-dry runs, and the lock is held on `infobroker-pipeline.lock` inside the git
common directory for the whole run. A live holder refuses with its recorded PID
and the lock path; a crashed or completed run releases the kernel lock
automatically (the file is never unlinked, and stale PID text is harmless).
`--dry-run` takes no lock. Detached HEAD is refused before lock acquisition.
After the lock and clean-tree check the pipeline captures the start commit and
branch: each staging step and the commit re-verify they are unchanged, a
single commit must have `HEAD^` equal to the start commit (each split-series
commit checks its own parent and rolls back on mismatch), and tag/push
re-verify the validated post-commit HEAD and branch. Non-committing concurrent
edits by another process are not detected by this guard; it protects against
a moved branch tip or an interleaved commit, not working-tree edits.

Promised completion tokens are gated fail-closed (a missing or malformed token
fails the step):

- Read-through: `^READTHROUGH [0-9]+ critical; [0-9]+ high; [0-9]+ info$`.
- Server sync: exactly `SYNC COMPLETE.` (complete) or
  `SYNC COMPLETE (no REQ changes).` (no-req); the last whole-line match wins
  and anything else fails the step.
- README: `^README UPDATE COMPLETE\.$` plus a parseable
  `^VERIFY .* ([0-9]+) high-severity finding(\(s\)|s)?\.$` line. A missing or
  malformed count fails, and any count greater than 0 refuses the run naming
  the output path.
- AI scan: `^INFOBROKER SCAN COMPLETE\. [0-9]+ findings?\.$` and
  `^INFOBROKER GIT SCAN COMPLETE\. [0-9]+ findings?\.$`.

Deterministic scans fail closed: before running, the pipeline clears stale
`scan-*.json`/`scan-*.txt` artifacts, runs `scripts/scan-refs.ts` and
`scripts/scan-git-refs.ts` from the project directory, and fails the step if
either scanner exits non-zero or either expected summary (`scan-refs.json`,
`scan-git-refs.json`) is missing, malformed, or not `status: "complete"` with a
numeric or array `findings` field. Finding counts stay advisory in AI runs and
blocking under `--no-ai`; `check-fixtures` stays advisory.

Recovery and reporting details: `--no-commit` prints non-destructive guidance
anchored with `git -C <project-dir>` (inspect `status --short` and
`diff --cached --stat`; keep by committing; unstage all with a mixed `reset`;
restore only named paths with `checkout -- <path>`; remove untracked files only
after review; never `reset --hard` or `clean -fd`). Commit summaries are
composed from what actually ran: deterministic releases report
`Deterministic release.` (plus the numeric scan sentence when available), and
full runs report `Spec audited.`, `Server synced to spec.`, `Changelog updated.`,
the numeric `Dead-code scan: N findings.`, and `README and references refreshed.`
only for steps that passed, with skipped steps omitted. `--run-id` accepts only
letters, digits, `.`, `_`, and `-` and is validated before any run directory is
created. A dry run captures the porcelain status before work, skips the
redundant post-README validation block, and before exiting refuses with
`Dry run modified the working tree; inspect git status.` if the status changed
(otherwise it prints `working tree unchanged since run start.`).

Before any commit or tag (after the clean-tree check and `--no-ai` version
precheck, while the run lock is held), a non-dry, non-`--no-push` run fetches
origin's branch and compares `HEAD..FETCH_HEAD` without relying on `@{u}`.
When the local branch is behind origin without `--force-push`, the run exits 1
before committing with
`Local branch <branch> is behind origin by <N> commit(s); pull/rebase or pass --force-push.`
With `--force-push` it warns and proceeds; a failed pre-flight fetch warns with
`fetch-failed` and leaves the push-time checks authoritative.

Post-publish verification is opt-in. `npm run verify-release -- --version <v>`
checks the npm package (`npm view infobroker@<v> version`) and the MCP registry
version endpoint; `--wait <seconds>` polls both until published or timeout
(default 0 = one check), `--interval <seconds>` sets the poll interval (default
10), and `--json` prints machine-readable output. Exit codes are 0 published,
1 pending or not found, 2 fatal. `--verify-publish` on the pipeline runs it
after the push and remote check with `PIPELINE_VERIFY_PUBLISH_SECONDS`
(default 30), and fails naming the already-published git refs plus the pending
registry check. The default run prints `Verify after CI publish: npm run
verify-release -- --version <version> --wait 1800` unless `--no-mirror` is set.

Release hygiene advisories (`scripts/lib/release-hygiene.ts`) are written to
`release-hygiene.txt` after scan/fixture data is available and printed in the
readiness report under `Hygiene advisories:`. They list open roadmap sections
(excluding `Non-goals`), changed fixture/benchmark paths with a reminder to
re-record baselines and update fixture dates, changed docs/decision files for
claim review, and local plan records not ending `LOOP PAUSED`. They are
advisory only and never fail the run.

`npm run test-push-pipeline` exercises that control flow hermetically: a
disposable repository, a bare remote, the real pipeline scripts, and a
toolchain stub that is honored only when `INFOBROKER_PIPELINE_STUB=1` and
`INFOBROKER_PIPELINE_TEST_ROOT` resolves to the same project directory.
