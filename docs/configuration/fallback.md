# Hedged fallback and cooldowns

`search_web` and `fetch_page` fall back with a hedge instead of waiting out a
slow provider's full timeout: the primary (first-choice) provider runs alone
for a latency-derived window, then the remaining providers race and the first
result wins. The common path uses one provider call; the hedge fires only when
the primary is slow or failing. `fetch_page` additionally prefers the primary
renderer in a short grace window so a marginally slow `jina` is not displaced
by a lower-quality `native_fetch`. A renderer whose content is an anti-bot
challenge page (a CAPTCHA or verification interstitial rather than the target
page) is treated as a failed render, so `fetch_page` falls through to the next
renderer instead of serving the challenge as content. When a `fetch_page`
renderer race settles, the losing renderer is cancelled, so it makes no further
request and spends no quota.

Tune the window with `output.hedge_enabled`, `hedge_min_delay_ms`,
`hedge_max_delay_ms`, and `hedge_grace_ms`; set `hedge_enabled` to `false` for
the sequential chain. A provider that returns a rate-limit or anti-bot response
is held in a per-provider cooldown (`output.rate_limit_cooldown_ms`) so a burst
of requests stops re-hammering it, and when a non-`general_web` chain exhausts,
the server retries the `general_web` chain before failing.

Back to [Configuration](../../README.md#configuration).
