# Provider Resilience

How `search_web` degrades instead of failing when a provider is slow, blocked,
or out of quota. Requirement citations live in `infobroker.md`.

## The ladder

1. **Configured chain** — the task type's `dispatch` list, ordered by priority,
   with exhausted, disabled, and unauthenticated providers excluded.
2. **Health ordering** — a healthy provider keeps its position, a half-open
   provider moves behind every healthy one, and an open (cooling-down)
   provider moves last (REQ-038).
3. **Reserve tier** — when the primary is not healthy, the `dispatch.reserve`
   list is appended behind the chain. `yep` joins it behind the auth filter
   (a keyed provider is included only when its key is present), and `searxng`
   joins it as a self-hosted backstop (REQ-020a).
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
| Auth failure / CAPTCHA | 1 h | 6 h, then 24 h |
| Timeout or 5xx | 30 s after three in a row | resets on success |
| Parse failure | 6 h | resets on success |
| Empty answer | no bench | yield demotion behind the chain |

Each bench carries bounded jitter (20% by default) so a fleet does not retry
in lockstep. A half-open provider is probed once; a success closes the
circuit.

## Yep

`yep` is a keyed general-search provider in `dispatch.reserve` and
`dispatch.general_web`, and dispatch skips it when `INFOBROKER_YEP_API_KEY` is
absent. Its terms place responsibility for storing third-party content on the
caller (clause 5.4) and grant use for the documented API purpose (clause
11.4); there is no cache or storage prohibition, unlike some search APIs. The
server stores only the snippets every other provider stores, under the same
content-policy gate.

## SearXNG (self-hosted)

Set one or more instances, comma-separated; the provider tries them in order
and serves the first success (REQ-020a):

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
[html, json]`) so the provider can read results. Put both URLs in
`INFOBROKER_SEARXNG_URL`; the second instance serves when the first fails.
