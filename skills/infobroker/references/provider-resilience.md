# Provider Resilience

How `search_web` degrades instead of failing when a provider is slow, blocked,
or out of quota. Requirement citations live in `infobroker.md`.

## The ladder

1. **Configured chain** — the task type's `dispatch` list, ordered by priority,
   with exhausted, disabled, and unauthenticated providers excluded.
2. **Health ordering** — a healthy provider keeps its position, a half-open
   provider moves behind every healthy one, and an open (cooling-down)
   provider moves last (REQ-038).
3. **Reserve tier** — when the primary is at its quota warning threshold, the
   top-level `reserve` list is appended behind the chain. `searxng` joins it as
   a self-hosted backstop (REQ-020a).
4. **Cross-task escape** — a specialized chain that exhausts retries the
   `general_web` chain before failing (REQ-031a).
5. **Rescue** — a usable search-capable provider outside the chain is tried,
   bounded by the fallback depth (REQ-031).
6. **Panic** — when every provider is open, one provider is probed, chosen by
   recent success rate and p95 latency (REQ-038a).
7. **Exhaustion** — the error names every attempt (`provider`, `outcome`,
   `ms`) so a degraded request is diagnosable without server logs.

## Escalating benches

| Class | First bench | Escalation |
|---|---|---|
| HTTP 429 | 1 min | 5 min, then 15 min |
| Auth failure | 1 h | 6 h, then 24 h |
| CAPTCHA / anti-bot | 2 min | 10 min, 30 min, then 2 h |
| Timeout or 5xx | 30 s after three in a row | resets on success |
| Parse failure | 15 min after two in a row | resets on success |
| Empty answer | no bench | yield demotion behind the chain |

Cooldown, open-count, failure-streak, half-open lease, pacing-window, and
concurrency-slot state lives in the
shared provider-state SQLite store under the state directory, so separate
server processes see one circuit; if it cannot open, runtime state falls back
to memory and an audit record is written. A 429 advances to the next provider immediately; its bench is the larger of the
ladder rung and a bounded `Retry-After` header (up to 15 minutes). Providers
that are cooling, quota-exhausted, or unusable are filtered before chain
selection so they do not consume a first-pass slot. Each bench carries bounded jitter
(20% by default) so a fleet does not retry in lockstep. Concurrent failure reports while a circuit is already open
coalesce into the in-flight bench without advancing the ladder. A half-open
provider admits one probe across processes through a short lease; concurrent
attempts skip dispatch without spending quota, and success, failure,
cancellation, or timeout releases the lease. A success closes the circuit.

## Health probes

Health is result-aware: a 200 is not healthy by itself. DuckDuckGo checks for
an actual result or explicit no-results marker and never treats a 202 challenge
as active; SearXNG parses the JSON response and reports degraded when every
engine is unresponsive; Wiby and GDELT parse their JSON bodies. A provider in
open cooldown is reported with its cooldown instead of being live-probed.

## SearXNG (self-hosted)

Set one or more instances, comma-separated; the provider tries them in order
and serves the first success (REQ-011):

```sh
INFOBROKER_SEARXNG_URL="http://searx-1:8080,http://searx-2:8080"
```

A minimal Docker Compose deployment:

```yaml
services:
  searxng-a:
    image: searxng/searxng:latest
    ports: ["8080:8080"]
    environment:
      SEARXNG_BASE_URL: http://localhost:8080/
      SEARXNG_SECRET: change-me
    volumes: ["./searxng:/etc/searxng"]
  searxng-b:
    image: searxng/searxng:latest
    ports: ["8081:8080"]
    environment:
      SEARXNG_BASE_URL: http://localhost:8081/
      SEARXNG_SECRET: change-me
    volumes: ["./searxng-b:/etc/searxng"]
```

Enable JSON output in both instances' `settings.yml` (`search.formats:
[html, json]`) so the provider can read results. Copy
`docs/searxng-settings.example.yml` as a template (Bing and Yahoo enabled,
DuckDuckGo and Google CSE disabled inside SearXNG), probe each engine with
`!bing` / `!yahoo`, then restart the container. Put the URLs in
`INFOBROKER_SEARXNG_URL`; the second instance serves when the first fails.

Verification uses tighter bounds by default (`max_http_calls: 15`,
`max_iterations: 3`), skips cooling/quota-exhausted providers before the first
pass, and keeps ambiguous low-authority contradictions as evidence without
flipping a strongly confirmed finding.
