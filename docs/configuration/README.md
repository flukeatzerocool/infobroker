# Configuration reference

The README's [Configuration](../../README.md#configuration) section covers the
everyday settings: environment variables, the user layer, content policy,
source quality, and per-provider status. The deep reference lives here:

- [Knowledge base encryption](encryption.md) — at-rest encryption, key
  management, and recovery.
- [Bring your own endpoint](byo-endpoint.md) — declare a `generic_http`
  provider and append it to a dispatch chain.
- [Hedged fallback and cooldowns](fallback.md) — tune the hedge window and
  per-provider rate-limit cooldowns.
