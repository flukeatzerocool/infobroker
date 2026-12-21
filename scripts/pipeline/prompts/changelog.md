Load and apply the changelog-before-commit skill. Read CHANGELOG.md,
including the embedded CHANGELOG WRITING STYLE comment — honor every rule in
it (human-readable description first, REQ reference in parentheses as a
traceability anchor, no internal diffs, group by user/operator impact).

Inspect what changed since the last release:
1. `git diff <BASE_REF> -- infobroker.md README.md src/` — identify every REQ
   that was added or modified, and every behavior change to src/.
2. The spec requires provenance: any modified or new REQ SHALL have a
   CHANGELOG entry citing the REQ ID and the nature of the change.
3. The pipeline promoted the accumulated unreleased notes into the seeded
   heading `## <VERSION> — ` before this step. After promotion there is
   exactly one dated top heading:
   - Keep that heading and never create a second version heading.
   - If its title is empty, fill it with a short honest human title (even for
     maintenance or docs-only changes); record that title change as an update.
   - Add or merge bullets under that heading for the release change set,
     grouped by impact area. Each bullet opens with what changed and why it
     matters in plain English, then the REQ reference in parentheses.
   - Never leave an `## Unreleased` heading in the file.
4. Require a bullet for any added or modified REQ body, even when behavior is
   unchanged. `CHANGELOG NO CHANGE.` is allowed only when no REQ body changed
   and no `src/` behavior changed. If the top heading already has a non-empty
   title and no bullet is needed, leave CHANGELOG.md exactly as it is and
   report `CHANGELOG NO CHANGE.`. Whenever the file changed (including filling
   an empty title), report `CHANGELOG UPDATED.`.

Do NOT commit. End your reply with exactly one line:
- `CHANGELOG UPDATED.` if you changed CHANGELOG.md (including filling an empty
  title), or
- `CHANGELOG NO CHANGE.` only when the top heading already had a non-empty
  title and no bullet was needed.
