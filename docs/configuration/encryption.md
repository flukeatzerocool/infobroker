# Knowledge base encryption

Research reports and cached pages can be sensitive, and the knowledge base
stores them in a SQLite database (plus `-wal`/`-shm` sidecars) in your home
directory. Enable optional at-rest encryption by adding a `kb.encryption`
block and supplying a key:

```json
{
  "kb": {
    "encryption": { "enabled": true, "key_file": "~/.config/infobroker/kb.key" }
  }
}
```

The key file (plain, 0600) is the most reliable source across MCP clients and
operating systems; `INFOBROKER_KB_KEY` (a 32-byte key) or
`INFOBROKER_KB_PASSPHRASE` (a passphrase) also work. Generate a key with
`openssl rand -base64 32`. Encryption protects the store and disk-saved reports
from anyone who obtains the files without the key — device theft, backup or
cloud-sync leaks, other local accounts. It does not protect against a malicious
MCP client on the same machine, or malware, which full-disk encryption covers.

Two rules keep this safe. First, encryption is your opt-in: if the key is
missing or wrong, the knowledge base locks and reports an error rather than
touching your data — so back up the key (a forgotten key or passphrase means
the store is unrecoverable by design). Second, the server never writes a
partial file: every save is atomic, and an unrecognized or newer store format
is never overwritten.

The `manage_kb` tool's `encryption` action is the day-to-day surface for this
journey, and it never echoes secret material — `generate_key` and `backup`
return file paths, and `rekey` reads a key file rather than a raw key.
`generate_key` refuses a key-file path that already exists, so it can never
overwrite the only copy of a key.

**Enable** by generating a key, backing it up, adding the `kb.encryption`
block, and reloading; the store is encrypted in place immediately.
**Disable** by removing the block and reloading; the store is decrypted to
plaintext immediately (keep the key available during the transition so the
server can read the store to decrypt it). **Recover** a locked store with
`status` to see the state, `verify` to confirm a candidate key before
committing it, `backup` to restore a copy of your key file, and `rekey` to
move to a new key without losing content. After re-keying, point
`kb.encryption.key_file` at the new key, reload, then run `verify` again to
confirm the new key opens the store.

```
infobroker_manage_kb action=encryption operation=generate_key key_file=~/.local/share/infobroker/keys/kb.key
infobroker_manage_kb action=encryption operation=backup    key_file=~/.local/share/infobroker/keys/kb.key.bak
infobroker_reload_config
```

Tool-surface key operations (`generate_key`, `backup`, `rekey`'s target) are
confined to the keys directory: `kb.keys_dir` when configured, else the `keys`
sibling of the knowledge base storage path (`~/.local/share/infobroker/keys`
by default). A path outside that directory is refused. The
`kb.encryption.key_file` *configuration* value is operator-owned and not
subject to the confinement.

Add the `kb.encryption` block to `config.local.json` before reloading to
enable, or remove it before reloading to disable. When the store is locked,
`status`, `verify`, and `rekey` remain reachable so you can recover without
first unlocking.

Back to [Configuration](../../README.md#configuration).
