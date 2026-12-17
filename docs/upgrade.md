# Upgrading and restoring the knowledge base

This guide covers the one-time store upgrade when Infobroker opens a knowledge
base written by an older release, how to keep or restore a backup, and why an
older build refuses a newer store.

## For users

### Before updating

1. Close every running Infobroker instance that uses the knowledge base
   (`~/.local/share/infobroker/knowledge-base` by default, or the directory in
   `kb.storage_path`).
2. Make sure the disk holding that directory has free space: the upgrade takes
   a pre-format backup and needs roughly the store size plus half of it, with a
   64 MiB minimum, free while migrating.
3. Update Infobroker and start one instance. Do not start two instances against
   the same store while the upgrade is running.

### What happens on first open

The first open of an older store performs a one-time, non-destructive format
migration. On a large store this can take time and temporary disk space while
chunks are rewritten and the derived source index is rebuilt. Chunks, claims,
report receipts, event history, keys, reports, quota state, and audit/call logs
are preserved. If the disk-space preflight fails, the store is left untouched
and the error names the required and available bytes; free disk space or close
other processes, then retry.

Before migrating, the server writes one pre-format restore backup beside the
live store:

- `vector-store.pre-format-<timestamp>.sqlite` for a plaintext store
- `vector-store.pre-format-<timestamp>.sqlite.enc` for an encrypted store

Backups are mode `0600`. A genuine source-index rebuild of an already-current
store writes a `vector-store.pre-rollback-<timestamp>.sqlite` (or `.enc`)
backup, and repair of corrupt metadata writes a `vector-store.corrupt-...`
backup. The legacy JSON migration keeps `vector-store.json.migrated-...`
(sealed as `.enc` when encryption is enabled). Keep the pre-format backup until
you have verified the upgraded store.

### Restoring a backup

1. Close all Infobroker instances using the store.
2. Move the current `vector-store.sqlite` (and any `-wal`/`-shm` sidecars)
   aside so it cannot be opened by mistake.
3. Copy the chosen backup into place as `vector-store.sqlite`:
   - plaintext backup: `vector-store.pre-format-*.sqlite` → `vector-store.sqlite`
   - encrypted backup: `vector-store.pre-format-*.sqlite.enc` → `vector-store.sqlite`
     (keep the same key file or `INFOBROKER_KB_KEY`/passphrase configured for
     that store)
4. Restart Infobroker. A pre-format v1 backup opens normally and migrates
   again to the current format; a v2 backup opens directly.

Encrypted backups remain sealed and open only under the matching key. Never
share a backup or key file; the server does not delete backups automatically.

### Downgrade refusal

A newer store carries a format marker in its SQLite header. An older build
checks that marker before writing and refuses a store written by a newer
format with `kb_store_newer_format`, leaving every file untouched. To go back
to an older release, restore the matching pre-format backup rather than editing
the marker.

## For maintainers

### Upgrade checklist

Before a release that changes any of the following, complete the checklist:

- [ ] **Format marker or schema change:** bump `SQLITE_FORMAT_VERSION` in
      `src/kb-sqlite.ts` (currently `2`) and/or `SOURCE_SUMMARY_VERSION` in
      `src/kb-source-index.ts` (currently `2`), add an explicit migration path,
      and keep the previous marker readable by the new build.
- [ ] **Migration fixture coverage:** add or extend the previous-release
      fixture suite in `src/kb-upgrade.test.ts`, including rich plaintext and
      encrypted stores, legacy JSON, empty stores, stale summaries, and config
      layers.
- [ ] **Backup, restore, and downgrade tests:** assert the single pre-format
      backup is mode `0600`, probes `ok`, opens under the key (or migrates
      cleanly as a v1 restore copy), restore copies open with equal counts, a
      newer-header copy is refused untouched, and state files stay byte-equal.
- [ ] **Free-space preflight:** keep the injected `freeSpaceBytes` failure test
      proving the store is not modified when space is insufficient.
- [ ] **Rehearsal:** run a migration/restore rehearsal on fresh `VACUUM INTO`
      temp snapshots (plaintext and encrypted) and record first-open time,
      counts, backup probe/open, restore counts, and peak disk use in the local
      increment record. Never open the live store writable.
- [ ] **Config compatibility:** when adding optional config keys, verify an
      existing `config_version: 2` user layer without the new keys loads
      unchanged with defaults applied, and old removed/deprecated keys still
      report drift without being rewritten until an explicit migration.
- [ ] **User communication:** update `CHANGELOG.md` and any in-product notice,
      and update this guide if the backup names, restore steps, or marker
      constants change.

### Upgrade test lane

Run the dedicated previous-release upgrade suite with:

```
npm run test:upgrade
```

The suite also runs as part of `npm run test` and `npm run check`. Format marker
constants live in `src/kb-sqlite.ts` (`SQLITE_FORMAT_VERSION`) and
`src/kb-source-index.ts` (`SOURCE_SUMMARY_VERSION`); the backup and restore
archive naming rules live in `src/kb-store.ts` and `src/kb-sqlite.ts`.

## Configuration schema and nested drift

`config.schema.json` is generated from the shared static configuration schema
tables and can be used by editors to validate `config.local.json`. Static
objects are closed so a misspelled nested setting is reported as
configuration drift in state health without rewriting the user layer; dynamic
maps (provider slugs, dispatch task types, field mappings, authority weights
and overrides, pattern categories, and freshness tiers) remain open. Nested
unknown-key enforcement is deferred: a nested unknown key is announced in
release N, reported through release N+1, and removal is allowed only at a
`config_version` bump in release N+2 or later while migration retains unknown
entries (REQ-105, REQ-143).

## Configuration paths

Relative paths in `config.local.json` resolve against the directory containing
that layer; relative shipped paths resolve against the shipped `config.json`
directory, and a leading `~/` expands to the home directory. Knowledge-base
storage, keys, reports, and key files must resolve outside the install and
repository trees; a containment violation fails validation and startup falls
back safely. Validation never creates directories, and state health reports
relative paths, loose existing permissions, and unwritable parents as bounded
notices. Run `chmod 700` on sensitive directories and `chmod 600` on key files.

## Invalid user layer fallback

When the merged configuration is invalid, startup uses a safe fallback: the
shipped defaults plus any valid stricter safety settings from the broken user
layer (strictest content-policy mode, lowest valid threshold, valid pattern
categories, and valid source-quality blocklist entries). Malformed safety
values are ignored, private-network fetching is never enabled by the fallback,
and the user file is left untouched. State health names the preserved safety
keys without exposing values; fix the reported file and run `reload_config`.

## Compatibility gate

`npm run check-config-compat` compares the shipped `config.json` with the
previous release tag (or `--from <git-ref>`). Removed leaves must be covered by
a registered migration or rename; a `config_version` bump requires changes to
the migration module and an upgrade fixture. Changed scalar and array defaults
are reported informationally, and the gate writes nothing. Run it as part of
preparing a configuration-changing release.

## What operators review after updates

After applying an update, check `inspect_providers` action `spec` state health
and the top-level notices: review any `config_override_shadowed` notice because
a user override can mask a changed shipped default, and review
`config_override_array` when the user layer replaces a shipped array. Inspect
`config.schema.json` in your editor for nested typos, review deprecated or
removed keys before a schema version bump, and run `npm run check-config-compat`
when preparing a release that changes defaults. Backups are never deleted
automatically; see the backup inventory metadata in state health before manual
cleanup.

## Backup inventory and manual cleanup

State health reports configuration-layer backups (`<user-layer>.bak-*`) and
knowledge-base backups (`vector-store.pre-format-*`, `pre-rollback-*`,
`corrupt-*`, `json.migrated-*`) with count, total bytes, location, oldest and
newest timestamps, and at most ten names per location. Nothing is pruned
automatically; review the inventory and remove old backups manually when you
have confirmed a successful upgrade, for example:

```
ls -lt ~/.config/infobroker/config.local.json.bak-* ~/.local/share/infobroker/knowledge-base/vector-store.*
# after verifying the store and configuration, remove the specific old backup files you no longer need
```

Symlinked entries are skipped by the inventory and missing directories report
zeros. Keep at least one verified backup until the updated server runs cleanly.

## Previewing configuration migrations

Before applying a user-layer migration or patch, preview it without writing:

```
reload_config with migrate: true and dry_run: true
# or pass patch with dry_run: true
```

The response is `[OK]` with `migration_preview` carrying planned changes,
per-path before/after values, the layer path, validation status, and that no
backup was taken. Nothing is written, reloaded, or activated. An applied
migration or patch validates and activation-preflights first, takes one backup
of the exact bytes read, writes once, and on activation failure restores the
previous bytes and active configuration. A dry run without `migrate` or
`patch` is rejected.

## Deprecation policy and CHANGELOG note template

- Announce a deprecated key or shape in release N; report it in state health
  and drift diagnostics through release N+1 without rewriting the user file.
- Remove support only at a `config_version` bump in release N+2 or later, with
  a registered migration or rename so `npm run check-config-compat` passes.
- Releases that change shipped defaults include a CHANGELOG entry citing the
  affected REQ IDs and the operator action:

```
- Changed <config.path> default from <old> to <new> (REQ-NNN). Review
  config.local.json if you override this path; run inspect_providers action=spec
  after updating to check for config_override_shadowed notices.
```
