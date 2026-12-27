# Infobroker — Research & Writing Professional MCP Server

**Spec version:** 2026.12.27

## Contents

1. [§1 Mission and Capability Model](#1-mission-and-capability-model)
2. [§2 Failure Modes](#2-failure-modes)
3. [§3 Standing Rules and Terminology](#3-standing-rules-and-terminology)
4. [§4 Requirements](#4-requirements)
5. [§5 Build Process](#5-build-process)
6. [§6 Runtime Conventions](#6-runtime-conventions)
7. [§7 Provider Selection Dispatch](#7-provider-selection-dispatch)
8. [§8 Corroboration Loop](#8-corroboration-loop)
9. [§9 Verification](#9-verification)
10. [§10 Artifacts and Handoff](#10-artifacts-and-handoff)
11. [§A Appendix: Provider Catalog](#a-appendix-provider-catalog)
12. [§B Appendix: REQ Authoring Conventions](#b-appendix-req-authoring-conventions)
13. [§C Appendix: Spec-Driven Development Discipline](#c-appendix-spec-driven-development-discipline)
14. [§D Appendix: Feature Taxonomy](#d-appendix-feature-taxonomy)
15. [§E Appendix: Security Model](#e-appendix-security-model)

## §1 Mission and Capability Model

Infobroker implements the intelligence cycle as a tool: a configurable,
multi-provider MCP server that wraps public web search, reference data,
scholarly literature, code, question-and-answer, news, filings, and
macroeconomic APIs behind a unified tool surface. Every request traverses five
functions, and the knowledge base closes the circuit so a finished product
becomes the starting requirement of the next task. The functions are
re-entrant rather than sequential: a corroboration gap re-enters collection,
and a failed fetch re-enters direction.

| Function | Obligation | Evidence |
|---|---|---|
| **Direction** | Turn the consumer's need into an executable requirement — intent, sources, language, depth, shape, audience, and handling — disclose what was inferred, and offer the choice instead of searching when two materially different requirements are plausible. | §7 dispatch; REQ-020a, REQ-020b, REQ-020c, REQ-020e, REQ-124, REQ-128, REQ-131, REQ-131a |
| **Collection** | Reach the right sources across search, reference, scholarly, code, Q&A, news, filings, and macro data, and degrade rather than fail when a provider is unavailable. | §A provider catalog; REQ-020h, REQ-031, REQ-031a, REQ-031b |
| **Processing and exploitation** | Turn raw provider responses into citable evidence: source identity and modality, dates, snapshots, deduplication, truncation, and quota accounting. | REQ-003, REQ-004, REQ-021c, REQ-038, REQ-121, REQ-122 |
| **Analysis and production** | Corroborate, attribute, calibrate confidence and likelihood, and state alternatives and gaps — judgments and graded claims, not link lists. | REQ-026a, REQ-115, REQ-123, REQ-132 |
| **Dissemination** | Deliver manifest-bearing reports that pass the quality gate, archive with a receipt, and stay recallable and re-checkable. | REQ-114, REQ-116, REQ-119, REQ-110 |

The knowledge base is the loop's memory, not a side cache: a disseminated
product is stored with its claims and source hashes, the next direction step
recalls it before collecting anything new (KB-First Sufficiency, REQ-076), and
monitoring compares against it later (REQ-117, REQ-125). With no knowledge base,
the pipeline still runs end to end, statelessly; the knowledge base is an
accelerator and a memory, never a prerequisite.

Constraints hold across every function: zero-config operation answers without an
API key; one connection is one configuration; API keys never appear in tool
output, logs, or errors; and every tool input is validated server-side before any
outbound request (SR-001–SR-010).

The five-function model follows the intelligence cycle formalized in 1948 by
Davidson and Glass at the US Army Command and General Staff College —
requirements, collection, processing, analysis and production, dissemination —
closed by feedback and revised requirements. The model is an idealization, which
is why the functions above are stated as re-entrant contracts rather than phases.

### North Star

This subsection is framing, not contract; the normative statements live in §4.

Infobroker is the Bothan Spynet as a tool. Like the Spynet's decentralized
cells trading intelligence across the galaxy, Infobroker queries independent
provider backends — each with its own sources, specialties, and limits —
through a single, impartial interface. It doesn't collect secrets, cultivate
sources, or pick sides. It retrieves, normalizes, and delivers.

In intelligence-cycle terms: the requirement is direction; provider backends are
collection; the normalizer, rate limiter, and quota tracker are processing and
exploitation; corroboration and calibration are analysis and production; and the
report is dissemination. The knowledge base carries the feedback that closes the
circuit, so the next question starts from what the last answer established —
ask, and it finds out.

Infobroker is not a chatbot. It is a search backend. It complements (not replaces)
built-in client `websearch`/`webfetch` tools — the bundled client instructions
route to Infobroker first, falling back to built-ins only on error.

---

## §2 Failure Modes

| ID | Failure | Symptoms | Mitigation |
|----|---------|----------|------------|
| F1 | Provider API down | Timeout, HTTP 5xx | Fallback chain advances to next provider |
| F2 | DuckDuckGo HTML scraping breaks | Zero results, parse errors | Scraped providers extract results via CSS selectors targeting known HTML layouts. Upstream layout changes cause selector mismatch (zero results extracted), which advances the fallback chain per REQ-031. Provider restoration requires a build update with corrected selectors. |
| F3 | API key misconfiguration | HTTP 401 from a keyed provider | `inspect_providers` reports auth status; a 401 benches the provider on the authentication ladder (REQ-038a); a 403 follows the rate-limit ladder (REQ-038); providers with no configured credentials are skipped by fallback selection |
| F4 | Result format inconsistency | Null fields, unexpected types | The normalizer coerces all providers to a single JSON shape; unknown fields are dropped |
| F5 | MCP protocol errors | tools/list returns wrong schema | G0 conformance gate catches schema drift |
| F6 | Client instruction drift | AI uses built-in tools instead of Infobroker | `search-preferences.md` is a spec-required deliverable; README documents the `opencode.json` snippet |
| F7 | Quota exhaustion without fallback | Provider returns rate-limit error | `inspect_providers` tracks quota; exhausted providers are skipped by fallback chain; 80% warning threshold |
| F8 | Corroboration loop stalls | `verify_claims` produces no new claims after iteration N | Hard cap on `max_iterations`; the loop exits when no new sources are found |
| F9 | Embedding model unavailable | KB tools return errors, auto-indexing silently fails | KB tools report degraded status with a remediation naming the configured model reference and the built-in fallback; retrieval continues on the fallback model where possible, and non-knowledge-base operation is unaffected (REQ-103). |
| F10 | Knowledge base storage corruption | KB queries return unexpected results or fail | On detection, the server backs up the corrupt storage and creates a fresh store. The `manage_kb` stats action reports the event. |
| F11 | Update overwrites user state | User config layer, KB content, or quota state lost after applying an update | User-owned state lives outside the distributed tree; shipped defaults and the user config layer are separate (REQ-010, REQ-042, REQ-043). G1 update-preservation tests guard the guarantee. |
| F12 | Generic provider misconfiguration | Empty results or parse errors from a user-defined endpoint | Config validation rejects a malformed endpoint or result mapping (REQ-014); a provider whose mapping produces no results advances the fallback chain (REQ-031) |

---

## §3 Standing Rules and Terminology

### Architectural Invariants

- **SR-001 Outbound by design.** Infobroker's primary operation is outbound HTTP requests. A local knowledge base may cache and index prior research results for semantic retrieval. The knowledge base is derivative — the server must function correctly when the KB is uninitialized or disabled.
- **SR-002 Single user.** One connection = one config. No multi-tenancy.
- **SR-003 API keys never surfaced.** Keys from env vars are injected at startup and never appear in tool output, logs, errors, or `inspect_providers` health responses.
- **SR-004 Zero-config works.** DuckDuckGo and Wiby (in-process scraping) + Jina Reader, Wikipedia, Wiktionary, Wikiquote, Wikisource, Wikidata, OpenStreetMap, Internet Archive, Open Library, ClinicalTrials.gov, arXiv, Semantic Scholar, Stack Exchange, GitHub, OpenAlex, Europe PMC, Crossref, OpenAIRE, DOAJ, OpenCitations, Hacker News, GDELT, SEC EDGAR, World Bank (free HTTP, no API key required) provide a functional default.
- **SR-005 Providers are standalone modules.** Each search/content backend exports functions matching a common signature convention. Adding, removing, or swapping a provider requires updating the tool dispatch table but does not require modifying the tool surface — tool names, schemas, and response formats remain unchanged.
- **SR-006 Config hot-reloadable.** The config file is reloaded on `reload_config` invocation (or SIGHUP on the process) without dropping active connections.
- **SR-007 Quota state persists.** Quota counters survive restarts via a JSON state file.
- **SR-008 Corroboration is bounded.** `verify_claims` has a hard max on iterations (default 3) and total HTTP calls per invocation (default 15).
- **SR-009 Determinism not required.** Web search results are inherently non-deterministic. The only deterministic behavior is in tool schemas and error contracts.
- **SR-010 All tool input is validated server-side before any outbound call.** Validation includes structural checks (type, range, format, URL well-formedness) on every input field; no outbound request is dispatched until all validation passes.

- **SR-011 Contracts, not implementations.** Requirements state what the server
  must do. The verification gates (§9) enforce quality — do not prescribe how
  to achieve it. No output format catalogs, no tool-name enumerations outside
  §6.1, no specific architecture decisions outside §5.2, no worked examples
  disguised as requirements. If a verification gate catches a deviation, trust
  the gate.

  **Before adding a requirement, apply these tests:**
  (a) Does this REQ state *what* the server must do, or *how* to implement it?
  If it names a parameter type, default value, or algorithm — it's
  an implementation detail. Cut it. Exception: tool signatures in §4.3 define
  the server's external contract. Parameter names, required/optional status,
  and default values are part of *what* the tool must accept — an alternate
  implementation must accept the same parameters with the same defaults.
  Algorithm descriptions, internal sort orders, and internal state mechanics
  remain prohibited. Ordering the caller observes in a response — result
  ranking, recency order — is part of what the tool returns, not an internal
  sort order.
  (b) Can a verification gate (G0, G1, G2) catch a deviation from this REQ?
  If not, the REQ is either too vague or too prescriptive. Tighten or loosen
  accordingly.
  (c) Does this REQ duplicate content already present elsewhere in this spec?
  If so, cite it — don't restate it.
  (d) Does the REQ end with a "Default:" clause specifying a starting value?
  If so, remove it — defaults are the config file's domain (REQ-010).
  (e) Would the REQ still be valid if the builder chose a different library,
  data structure, algorithm, or file format? If not, it's locked to one
  implementation.

- **SR-012 Red-team every REQ.** Before finalizing a new or modified REQ, answer
  four questions: (a) How could an AI builder misinterpret this requirement?
  Read each sentence and list a plausible wrong reading. (b) What words in this
  REQ body are ambiguous or context-dependent? Flag every hedge, every undefined
  term, every provider-relative concept. (c) What edge case does this REQ not
  cover? Think across provider tiers — free_http without auth, keyed_http with
  quota exhaustion, self_hosted_http with user-controlled URLs. (d) What
  provider configuration would make this REQ inapplicable or contradictory?
  If any question produces a concrete gap, tighten the REQ or record the gap
  in Appendix B. This is a spec-authoring discipline — not a mechanical check
  — and is exercised by the author, not the builder. No _Check:_ citation
  attaches.

### Terminology

| Term | Definition |
|------|-----------|
| **Provider** | A search or content-extraction backend (DuckDuckGo, Wikipedia, Crossref, etc.) |
| **Provider tier** | Built-in (in-process, zero config) / Free HTTP (keyless or free registration) / Self-hosted HTTP (user runs) / Keyed HTTP (API key required) / Generic HTTP (user-defined endpoint, configuration-defined) |
| **Fallback chain** | The ordered provider list for a task type (§7.2) as exercised on failure: the first entry is primary and remaining entries are tried in sequence per REQ-031. The same object as the dispatch chain. |
| **Content renderer** | A backend that fetches and formats a URL's content (Jina Reader, native HTTP). A renderer is a provider (e.g. Jina, Wikipedia) or an inline tool-handler fallback (`native_fetch`, §5.2), and is not necessarily a standalone provider module. A `renderer` parameter value resolves to the provider with that slug when it implements content fetching, or to the inline fallback. Task type for dispatch: `content_fetch`. |
| **Task type** | A category of search task (general web, encyclopedia, academic, code, etc.) used by `search_web` auto-selection |
| **Corroboration** | The multi-pass truth-finding loop in `verify_claims` |
| **Synthesis** | The summary statement in a `verify_claims` response (§8.1), and a task type for queries needing a synthesized, citation-backed answer (§7.1). |
| **Collection** | A named namespace that scopes knowledge base content. Collections are implicit — they exist when first used. |
| **Chunk** | A segment of text stored with its embedding vector in the knowledge base. Each chunk retains the source URL, provider, and ingestion timestamp of the content it was derived from. |
| **Vector store** | The local database that indexes chunks by their embedding vectors and supports semantic (vector similarity) and keyword (full-text) retrieval. |
| **Embedding model** | The in-process component that converts text into the embedding vectors stored in the knowledge base and used for retrieval; it executes within the server instance (REQ-103). |
| **KB** | Abbreviation for "knowledge base." |
| **Freshness tier** | A classification assigned to knowledge base content at ingest time that determines how quickly its retrieval confidence decays and when it expires. Tiers range from volatile content that loses accuracy rapidly to stable content that remains accurate indefinitely. |
| **Provider slug** | The lowercase machine identifier for a provider, used in tool responses, configuration, and env-var names (e.g. `duckduckgo`, `openalex`). |
| **URL-based provider** | A provider whose endpoint is configured through `INFOBROKER_<PROVIDER>_URL` rather than a fixed host, including the built-in scholarly providers. |
| **Reserve tier** | The providers named by the top-level `reserve` configuration list, appended behind the selected chain when its primary is quota-warned (REQ-020a, REQ-034). |
| **Dispatch chain** | The ordered provider list for a task type (§7.2), primary first; used for auto-selection (REQ-020a) and, on failure, as the fallback chain (REQ-031). |
| **Capability** | A function a provider declares (e.g. `web_search`, `academic`, `content_fetch`). Capability tokens name the task types (§7.1) a provider serves plus `web_search`, `suggest`, `content_fetch`, and `citation`; they are declarative metadata, and chain membership comes from the `dispatch` configuration (§7.2). |
| **Provider status** | A configured provider's assessed state: `active`, `inactive` (missing key or unreachable), `degraded` (latency above a configurable threshold, a provider that reports itself degraded, an active cooldown, or quota at the warning threshold), or `exhausted` (quota consumed; REQ-013, REQ-034). |
| **Source type** | A label carried by a normalized result, a corroborating source, or a KB document. On results it is the provider-declared content kind (e.g. `academic`, `news`); in corroboration it denotes the source-authority class (REQ-026a); on KB documents it is a caller-assigned tag (e.g. `report`). |
| **Quota** | Per-provider daily and monthly usage counters, persisted across restarts (REQ-033). |
| **Throttling** | The per-provider minimum interval between requests (REQ-030); distinct from quota. |
| **Finding** | A corroboration output: a claim with a verdict, confidence, and corroborating sources (§8.1). |
| **Claim** | A statement attributed to one or more corroborating sources (§8.1). |
| **Verdict** | A finding's agreement outcome — `unverified` (no agreeing source yet), `confirmed`, or `contested` (§8.1). |
| **Agreement map** | The corroboration summary grouping findings by confidence: `green` at or above the effective confidence threshold, `yellow` from the corroboration floor up to it, and `red` below that floor, each bucket holding only findings with an attributed source; a finding with no attributed source is omitted from the map and remains `unverified` (§8.2). |
| **Passage** | A sentence-bounded segment of fetched content used in question-grounded extraction (REQ-021b). |
| **Workflow shape** | A client-side research routing category used by the bundled skills (REQ-052), distinct from the server's task types (§7.1). |
| **Report** | A delivered research artifact that carries the shared skeleton, a report manifest, and a Source Register, produced by a bundled writing skill. |
| **Report quality standard** | The bundled confidence, likelihood, verdict, audience, shape, and handling definitions that report artifacts and their gates cite rather than restate (REQ-114, REQ-115, REQ-118, REQ-119). |
| **Handling classification** | A report-level access marking (for example a TLP marking) recorded when the report's access is restricted. |
| **Durable citation identifier** | A persistent source identifier such as a DOI, ISBN, or archival permalink, recorded when the source provides one. |
| **Client routing surface** | The instruction file and skill reference files that map user intent to Infobroker tools: `instructions/search-preferences.md`, `SKILL.md`, and the skill reference tables (REQ-050, REQ-053, REQ-107). |
| **Provider priority** | A configuration value ordering providers within a dispatch chain (REQ-010). |
| **Routing priority** | The `priority` parameter selecting a routing intent (`privacy`, `free_only`, `speed`, `quality`) for `search_web` (REQ-020c) or for the `verify_claims` pool (REQ-026i). |
| **Provenance** | The recorded origin of a result or response — the serving provider, the source URL, and, for corroboration, the analytic settings and per-source contributions (REQ-020, REQ-026d). |
| **Verbose output** | The default response mode, set by `output.verbose`; optional fields such as the corroboration provenance record (REQ-026d) are present. Compact output omits optional fields. |
| **Span anchor** | An identifier locating a passage within its source page, used in ranked-passage responses (REQ-028). |
| **Content policy** | The configurable assessment applied to retrieved content before knowledge-base storage (REQ-097). |
| **Audit trail** | The persistent, owner-only record of security-relevant events (REQ-098). |
| **Keys directory** | The directory designated by the configuration within which tool-surface key-material file operations are confined (REQ-099). |

---

REQ IDs use block reservations: 001–004, 073, 079, 133, 141 (output/error contracts), 010–011, 013–015, 129, 104 (provider configuration), 020–021, 024, 026–028 and their sub-REQs `020a`–`020n`, `021a`–`021k`, `024a`–`024c`, `026a`–`026k`, `027a`, 121–124, 127–128, 130–132, `130a`, 135–137, 140, `131a`, `031a`, `031b` (core tools), 030–038 and `038a` (rate limiting and resilience), 040, 042–043, 091, 105, 111–113, 142, `142a`, 143, 144, 145, 146, 147, 148 and `111a`–`111b` (state, configuration, and distribution), 050–054, 088, 107, 114–120, 120a, 125–126, 134, 149–150 (client artifacts), 055, 077–078, 080–081, 089–090, 092, 106 (spec integrity and tool-definition quality), 060, 064–067, 072, 074–076, 076a–076b, 082–087, 103, 108–110 and sub-REQs `060a`–`060i` (knowledge base), 070–071, 095 (provider architecture), 096–102, 138, 139 (security and content safety).

**Out of scope.** §4 defines functional requirements and tool contracts. Output format catalogs, file format specifications, and code-level interfaces are defined in `src/types.ts`. Worked examples and tutorials belong in the README.

---

## §4 Requirements

### 4.1 Output and Error Contracts

**REQ-001 — Status Prefix Contract**
Every tool response SHALL carry a JSON envelope with at minimum: `status` (`"ok"` or `"error"`), `provider` (slug of the provider that serviced the request), `results` (array) or `error` (object). Client-facing envelope text in `content` fields MUST use `[OK]` / `[ERROR]` prefixes for human-readable output. Every tool SHALL declare an output schema and SHALL return the envelope as a machine-readable `structuredContent` object beside the human-readable text. A tool with an explicitly requested plain-text mode SHALL return the requested text in `content` without a status prefix, with the envelope still carried in the structured output object. _Check:_ G0.

**REQ-002 — Error Taxonomy**
Errors SHALL include: `code` (machine-readable slug: `provider_unavailable`, `rate_limited`, `invalid_input`, `config_error`, `parse_error`, `all_providers_exhausted`, `access_blocked`, `network_error`, `corroboration_error`), `message` (human-readable), `provider` (which provider errored), `remediation` (what to try: "retry with fallback", "check API key", "wait 60s"). A failure attributable to rate limiting — including a provider skipped for cooling down — SHALL be reported as `rate_limited` in preference to a generic provider-unavailable error. A fetch blocked by a paywall, access restriction, or anti-bot gate SHALL be reported as `access_blocked` with a cause, and a connectivity failure SHALL be reported as `network_error`. Errors with no defined code SHALL use `internal_error`. _Check:_ G0.

**REQ-003 — Result Format Normalization**
All providers SHALL return results in a common shape that includes a title, URL, and snippet, with optional fields for publication date, `source_type`, and the original source when the serving provider or its configuration declares the result is aggregated or resold. Provider-specific response formats SHALL be mapped to the common shape. Scholarly results SHALL additionally carry the DOI, author list, venue, abstract, and citation count when the provider supplies them. Results SHALL additionally carry optional `attribution`, `license`, and `license_url` fields when the provider supplies them or its terms require a credit. _Check:_ G1.

**REQ-004 — Truncation**
Tool outputs longer than the configured max length SHALL be truncated and written to the filesystem at the truncation location defined in §10.1. The tool response SHALL include a `truncated: true` flag and `output_path` pointing to the full file. The truncated text SHALL include an in-band note identifying that truncation occurred and where the full content was written. _Check:_ G1.

**REQ-133 — Processing Provenance**
Every search response and every single-URL fetch response SHALL report a `processing` block with one entry per returned result naming the result URL, whether its content was served from cache or the network, whether it was truncated, how many results it stands in for when duplicates were collapsed, and its freshness. The block SHALL report the truncated and collapsed totals. A result served from the knowledge base SHALL report as cached at its stored freshness tier, and a live result SHALL report as network at live freshness. A result that was neither truncated nor collapsed SHALL report zero rather than omit the field. _Check:_ G1.

**REQ-073 — Minimum Viable Result**
After normalization, any result whose URL is absent or empty SHALL be discarded. Discarded results SHALL NOT count toward the caller's requested maximum results count. Title-only suggestion and expansion entries are exempt from this discard. _Check:_ G1.

**REQ-079 — Output Verbosity**
The server SHALL support a configurable output verbosity that applies to all tool responses. In compact verbosity, responses SHALL omit optional metadata and per-result fields beyond title, URL, snippet, and `source_quality` while retaining the REQ-001 envelope and any required result fields. Search and result snippets SHALL be bounded by a configurable maximum applied in normal and compact modes. Action-required notices reported per REQ-111 SHALL be retained in compact verbosity. Diagnostic metadata for provider attempts and empty results SHALL be retained in compact verbosity. _Check:_ G1.

**REQ-141 — Diagnostic metadata**
Responses SHALL share a diagnostic vocabulary for provider `attempts` and empty outcomes: entries name provider, outcome, optional duration, reason, detail, and scope; cancelled attempts SHALL NOT count as failures or alter cooldown/quota; trails are bounded, sanitized, and survive compact verbosity; zero-result successes carry a fixed-vocabulary `no_results_reason`; batches carry per-item metadata, lifting fields only when all agree. Search MAY include `meta.provider_diagnostics`. WHEN a single search returns non-empty results outside suggest/expand/research, it SHALL include `meta.relevance` with an advisory band (strong, moderate, weak, or none), a query-token coverage share, and a count of unmatched results; batch items report relevance individually, lifting it when all agree. _Check:_ G1.

### 4.2 Provider Configuration

**REQ-010 — Config File**
Provider configuration SHALL reside in a JSON file. When `INFOBROKER_CONFIG` is unset, the server SHALL resolve the shipped default configuration relative to its installed package; the variable SHALL override that location when set. The configuration SHALL be composed of the shipped default and a user configuration layer resolved from `INFOBROKER_CONFIG_LOCAL` when set, otherwise from an existing layer beside the resolved default, otherwise from the user configuration directory. Values in the user layer SHALL take precedence over the shipped default, and the layer SHALL be preserved when the software is updated. The configuration SHALL declare each provider's tier, auth, rate limits, and priority, and SHALL support a defaults section inherited by providers that do not override them. _Check:_ G1.

**REQ-011 — API Key Safety**
API keys SHALL be accepted via environment variables: `INFOBROKER_<PROVIDER>_API_KEY`; for URL-based providers the endpoint SHALL be accepted via `INFOBROKER_<PROVIDER>_URL`. WHEN that endpoint variable names more than one instance, the provider SHALL try each instance in order and serve the first success, reporting the last failure when every instance fails. A health probe SHALL parse a result-bearing response rather than treating any HTTP 200 as active. Keys SHALL NOT appear in config file values, tool output, error messages, logs, or `inspect_providers` health responses. If a required key is missing, the provider is marked `inactive` with reason "no_api_key"; a provider whose key is optional remains operable without one. _Check:_ G1.

**REQ-013 — Provider Discovery**
The server SHALL assess each configured provider's status: `active`, `inactive` (missing key or unreachable), `degraded` (latency above a configurable threshold, a provider that reports itself degraded, an active cooldown, or quota at the warning threshold), or `exhausted` (quota consumed, REQ-034). The assessment SHALL be exposed via the `inspect_providers` tool, and startup SHALL NOT be delayed awaiting it. _Check:_ G1.

**REQ-014 — Generic HTTP Provider Tier**
The server SHALL support a provider tier whose search behavior is defined by configuration rather than by a provider module in the source tree. The configuration of a provider of this tier SHALL declare the HTTP endpoint it queries, how requests are constructed and authenticated, how its liveness is probed, and how responses map to the normalized result shape. A provider of this tier SHALL be added without source-code changes by placing its configuration entry in the user configuration layer and appending it to, or referencing it from, a dispatch chain. A provider of this tier SHALL be subject to the same configuration validation as all providers, and an invalid configuration SHALL be rejected on load and reload. _Check:_ G1.

**REQ-015 — Provider Removal by Disable**
A disabled provider SHALL be treated as removed from dispatch: it SHALL NOT appear in fallback chains or provider recommendations, and it SHALL be skipped by all provider-selection logic. Disabling a provider SHALL require only a configuration change in the user configuration layer, SHALL NOT remove its configuration entry or backend module, and SHALL NOT require source-code changes. The disabled state SHALL be preserved across software updates. _Check:_ G1.

**REQ-129 — Provider Privacy Posture**
Every configured provider SHALL have a documented privacy posture stating whether its queries are forwarded to a third party, whether it retains queries, whether it requires an account or key to operate, and whether it resells results. The posture SHALL be derived from provider configuration with explicit per-provider overrides taking precedence. `inspect_providers` SHALL report the posture for each provider it lists. The documentation SHALL be generated from configuration and a gate SHALL fail when the committed document is stale. A provider lacking an explicit posture SHALL be reported as unknown rather than assumed private. _Check:_ G1, G3.

**REQ-104 — Key-Pool Rotation**
Credential-requiring providers SHALL accept an ordered pool of credentials supplied per REQ-011, selected by a configurable strategy of round-robin, sticky, or drain. WHEN a provider rejects a credential for authentication, the server SHALL bench it on an escalating ladder; WHEN a credential is rate-limited, the server SHALL bench it while other credentials remain usable. A successful use SHALL clear the credential's escalation. Credential selection state SHALL persist across restarts. Credentials SHALL NOT appear in configuration values, tool output, logs, errors, or provider reports, and the pool report SHALL identify a credential only by a masked label. WHEN every credential in a pool is unavailable, the provider SHALL be treated as unavailable without blocking fallback. _Check:_ G1.

### 4.3 Core Tools

**REQ-020 — `search_web`**
`search_web` unifies web search. Parameters: `query` (required, ≤5), `provider`, `task_type`, `max_results` (default 8, max 30), `safe_search` (default on), `time_range`, `page` (default 1), `priority`, `effort`, `sub_questions` (max 8), `content_type` (default all), `region`, `language`, `collection` (default, or `*` for all on KB recall), `audience`, `include_domains`, `include_domains_mode`, and the flags `suggest`, `expand`, `research`, `fresh` (blend), `deep`, `analyze` (each default false). `suggest` SHALL return autocomplete strings. Otherwise it SHALL return normalized results with provenance, enforce `max_results`, fall back through its chain, and report `meta.collection`. Arrays SHALL be searched concurrently and merged. Unsupported parameters SHALL be ignored without error. _Check:_ G0, G1.

**REQ-020a — `search_web` task-type selection**
WHEN `task_type` is supplied, the tool SHALL use that chain without reclassifying. WHEN `provider` is supplied, the tool SHALL use it without hedging, then fall back sequentially. Otherwise the tool SHALL classify (§7.1) unless REQ-131 defers; scholarly identifiers, journal or cited titles, and explicit author–year citations naming an author SHALL route to `academic`, and a year alone or a capitalized title SHALL NOT qualify. Below the floor the tool SHALL keep `general_web`; semantic-only matches SHALL NOT pick narrow chains (place, fact, filing, definition, code, academic, books, trials, quotations, primary text). Selection SHALL exclude unusable providers, demote quota-warning ones, and try reserve for quota-warned primaries. _Check:_ G1.

**REQ-020b — `search_web` suggestion mode**
WHEN `suggest` is true, the tool SHALL return autocomplete suggestions for the query from a suggestion-capable provider, presenting each as a result with a title and no URL. Suggestions SHALL be ordered by semantic relatedness to the query; when no embedding capability is available, provider order SHALL be preserved. WHEN the primary suggestion provider fails, the tool SHALL attempt another suggestion-capable provider before returning an error; when none is available or all fail, the tool SHALL return an error per REQ-002. _Check:_ G0, G1.

**REQ-020c — `search_web` priority routing**
Parameters: the `search_web` tool accepts `priority` with values `privacy`, `free_only`, `speed`, and `quality`. WHEN a caller supplies `priority`, the tool SHALL route the query through a chain honoring that value: `privacy` SHALL prefer providers that do not forward queries to third parties, `free_only` SHALL exclude providers requiring an API key or self-hosted instance, `speed` SHALL prefer providers with the lowest recent latency, and `quality` SHALL use the default dispatch chain and fuse its leading providers when quality fusion is enabled per REQ-139. The response SHALL identify the serving provider. _Check:_ G1.

**REQ-020d — `search_web` parameter transparency**
Parameters: the `search_web` tool accepts `time_range`, `page`, `safe_search`, `content_type`, and `region`. WHEN the serving provider does not support a caller-supplied parameter, the response SHALL list that parameter in `meta.ignored_params`. A parameter the server applies itself, such as `content_type`, SHALL be reported as an applied server filter rather than as ignored. The ignored list SHALL be empty when every supplied parameter is either supported or server-applied. A caller-supplied parameter the tool does not declare SHALL be listed in the ignored field rather than dropped. _Check:_ G0, G1.

**REQ-020e — `search_web` query expansion**
WHEN `search_web` receives `expand` set to true, the tool SHALL return query-expansion strings instead of search results, derived from a suggestion-capable provider and the query, deduplicated and ordered by semantic relatedness to the query, presented as results with a title and no URL. WHEN no suggestion-capable provider is available, the tool SHALL derive expansions from the query alone rather than erroring. _Check:_ G0, G1.

**REQ-020f — `search_web` research compile**
WHEN `search_web` receives `research` set to true, the tool SHALL derive multiple search variants from the query and search each variant through its dispatch chain concurrently, bounded by configuration. The tool SHALL deep-read the top-ranked pages of each variant per REQ-028 and group the ranked passages by originating variant, each with a relevance score and provenance. The number of variants and the pages deep-read SHALL also be bounded by configuration. The response SHALL be subject to REQ-004 truncation. When a variant yields no fetchable page, the tool SHALL report that variant's search results rather than fail. When a variant's search fails, the tool SHALL report that variant's failure without failing the compile. _Check:_ G1.

**REQ-020g — Cross-provider result reconciliation**
WHEN `search_web` assembles results from more than one provider or query variant, the tool SHALL collapse results that express the same content into a single representative and SHALL order the returned results by semantic relevance to the query. The representative SHALL preserve the contributing providers and the original source. Collapsing SHALL NOT reduce the count of distinct retrieved results below the caller's requested maximum. Results excluded by the configured blocklist (REQ-020h) SHALL NOT count toward this guarantee. WHEN no embedding capability is available, the tool SHALL still return results ordered by its non-semantic ranking. _Check:_ G1.

**REQ-020h — Source-quality ordering and domain blocklist**
WHEN `search_web` returns results, it SHALL order them by semantic relevance with configured source-quality preferences, favoring trusted and primary domains; weight zero leaves semantic ordering unchanged. Each result SHALL carry a `source_quality` tier (primary, trusted, unknown, low, or blocked) retained in compact output. Blocklisted hosts are excluded and counted. `include_domains` restrict returns only matches; prefer ranks matches ahead without excluding; matched and excluded counts are reported. Domain matching is case-insensitive and subdomain-inclusive; invalid patterns are ignored. _Check:_ G1.

**REQ-020i — `search_web` batch partial results**
WHEN `search_web` receives an array of queries, a failing element SHALL NOT fail the batch. The response SHALL return each successful element's results with per-input metadata and each failed element's error there, reporting success when at least one succeeds and an error per REQ-002 only when every element fails. Per-input metadata SHALL name the input, serving provider, status, ranked passage count, truncation state, a research element's grouped payload (an absent results list is none), task type, recall state (including unavailable when the store is locked), ignored parameters and operators, attempt trail, and empty-result reason. Each merged result SHALL preserve its query and zero-based query index, ordered by relevance to that query plus source quality. _Check:_ G1.

**REQ-020j — Snippet-based reconciliation**
WHEN a comparison of titles and snippets does not establish that two results express the same content, the tool SHALL compare the result snippets as a second basis for collapse. A snippet-based collapse SHALL require identical sets of identifying values in the two snippets, and where neither snippet carries one, similarity alone SHALL decide. A snippet shorter than eight words SHALL NOT establish a collapse, where a word is a run of letters or digits. _Check:_ G1.

**REQ-020k — Document-origin identity**
`original_source` SHALL record the origin a provider declared, which may name a publisher, a section, a feed, or a document. Reconciliation SHALL treat two origins as naming the same document only when they differ solely in the letter case of the host, in a query string, in a fragment, or in a trailing section or feed marker, and SHALL treat an origin that is not an http or https address with a path beyond the site root as naming no document. WHEN two results share an origin naming the same document, reconciliation SHALL collapse them into one representative before comparing content, preserving the contributing providers and the original source. A value that names no document SHALL be treated as carrying none. _Check:_ G1.

**REQ-020l — Search effort tiers**
Parameters: `effort` selects a search budget tier (quick, standard, or deep), defaulting to standard. Each tier sets the provider fan-out, research variant count, deep-read page count, and read concurrency from configuration; those four are bounded by the configured cap for the shape they serve. An explicit effort tier supplies the budget for either the deep or research shape; those flags select the shape and do not override the tier. Priority is independent of effort: quality still triggers fusion and speed still does not. Each tier budget value SHALL be a positive integer, and budgets SHALL be monotonic from quick through deep. The response SHALL echo the resolved tier in `meta.effort`. _Check:_ G0, G1.

**REQ-020m — Query plan decomposition**
A research request SHALL derive a query plan from the question: one variant per sub-question or compared option, classified as definition, comparison, causal, enumeration, or temporal, with entity and alias variants drawn from the query text. The plan SHALL carry the original query, the classified shape, the entities, and the origin of every variant. The number of variants SHALL be bounded by the resolved effort tier, and a caller-supplied list of sub-questions SHALL replace the derived variants. A comparison SHALL yield one variant per compared option. The plan SHALL be returned in `meta.plan`. No plan step SHALL perform a network call or invoke a model. A question with no shape signal SHALL use keyword expansion. _Check:_ G0, G1.

**REQ-020n — Second-stage relevance reranking**
WHEN the quality intent fuses provider lists and second-stage reranking is enabled, the tool SHALL reorder only the fused top-N results before returning them and SHALL preserve every result outside that window in its existing order. The stage SHALL be enabled by default in configuration, SHALL run only on the quality path, and SHALL NOT run on the default fast path. Its window size and scoring mode SHALL come from configuration, and a mode that is unavailable SHALL leave the fused order unchanged rather than fail the request. The response SHALL report the applied mode and the count of results reordered. _Check:_ G0, G1.

**REQ-021 — `fetch_page`**
Fetch and extract URL content. Parameters: `url` (one URL or up to five), optional `renderer`, `max_length`, `question`, `passage_size`, `max_passages`, `detect_date`, `crawl`, `extract`, and `raw`; an explicit `renderer` SHALL pin it for the fetch and DOI/archive fallback. Omitted `max_length` SHALL use the configured fetch limit. A slow, throttled, or failing renderer SHALL fall back, racing another, preferring the primary in a grace window, returning first success and cancelling losers. HTML extraction SHALL keep main article content and omit boilerplate, cookie/ad chrome, and embedded markup. Array inputs SHALL run concurrently under one shared request deadline and merge with provenance, returning per-URL timeout errors and top-level `errors` beside successful results. _Check:_ G0, G1.

**REQ-021a — `fetch_page` network-target safety**
WHEN `fetch_page` receives a URL whose host resolves to a loopback, private, link-local, or metadata address, the tool SHALL refuse to fetch it and SHALL return an error per REQ-002 unless the configuration permits private-network targets. The guard SHALL be reapplied after each redirect hop, up to a maximum number of hops that SHALL be configurable in the configuration file. A refused target SHALL be reported with a code that distinguishes the safety refusal from a general fetch failure. A client-supplied configuration patch SHALL NOT alter a provider's network target. _Check:_ G1.

**REQ-021b — `fetch_page` question-grounded extraction**
WHEN `fetch_page` receives a `question`, it SHALL split the fetched content into sentence-bounded passages ranked by relevance to the question, each with a score, up to the configured count. The response SHALL identify the extraction mode: passage content on a match, or full content with a note when no passage matched or content was unreadable. A low top score SHALL report the page as not answering the question, not a ranking failure. Each array item SHALL retain its own passages, top score, mode, and note. The response SHALL report `passages_returned` and a `match_quality` band of strong, moderate, weak, or none. Ranked passages SHALL also appear as a per-result alias in normal verbosity; compact output SHALL omit duplicated aliases while keeping the ranked snippet and metadata. _Check:_ G1.

**REQ-021c — `fetch_page` date detection**
WHEN `fetch_page` receives a `detect_date` request, the tool SHALL report the page's last-updated date when determinable from HTTP headers or document metadata, together with the evidence source and a confidence rating. WHEN no date is determinable, the tool SHALL omit the date field rather than guess. The detected date SHALL be surfaced alongside the content in the same response. WHEN a crawl enables date detection, the detected date SHALL accompany each fetched page. WHEN an extract request enables date detection, the detected date SHALL accompany the extraction response. _Check:_ G1.

**REQ-021d — `fetch_page` bounded crawl**
WHEN `fetch_page` receives a crawl request, the tool SHALL fetch the given URL and then recursively fetch same-origin pages reachable from it, bounded by configurable page-count and depth caps. The REQ-021a safety guard SHALL be applied at every hop including each redirect. The response SHALL include each fetched page with its URL and depth, SHALL report the outbound attempt count as `page_attempts`, and SHALL stop without error when a cap is reached. WHEN the crawl returns no page, the response SHALL report `crawl_empty` as its empty-result reason. _Check:_ G1.

**REQ-021e — `fetch_page` structured extraction**
WHEN `fetch_page` receives an extract request, the tool SHALL parse the fetched document for structured metadata — schema.org, OpenGraph, and microdata — in addition to returning the page content. The response SHALL include the discovered structured objects in a distinct field, or state that none were found. Extraction SHALL NOT alter the returned content. _Check:_ G1.

**REQ-021f — `fetch_page` anti-bot challenge fall-through**
WHEN a `fetch_page` renderer returns content that indicates an anti-bot challenge — a verification, CAPTCHA, or challenge page rather than the target page — the tool SHALL treat that renderer as failed and SHALL continue to the next renderer in the chain. The response SHALL report the renderer that ultimately served content, or a failure per REQ-002 when every renderer is exhausted. _Check:_ G1.

**REQ-021g — `fetch_page` knowledge-base cache**
WHEN a fresh knowledge-base copy of the requested URL exists, the tool SHALL return that copy before making an outbound request, SHALL report the cache hit in the response metadata, and SHALL fall through to the network when the copy is stale. The maximum cache age SHALL be configurable. A response that is an upstream error page SHALL NOT be stored as content, and a caller-requested `fresh` fetch SHALL bypass the cached copy. WHEN the knowledge-base store is locked, the tool SHALL skip the cache read, report `meta.cache` as `unavailable`, and continue the network fetch. _Check:_ G1.

**REQ-021h — `fetch_page` source fallback**
WHEN renderers return no content, `fetch_page` SHALL classify failures by dominant cause as `paywall`, `access_restricted`, `anti_bot`, missing page, rate limit, connectivity, or unknown. Forbidden or legally restricted responses are access-restricted, not paywall. For a DOI it SHALL try metadata, then open-access content, or an archive snapshot. An archive snapshot SHALL query availability, reuse an available URL, try once, skip while cooling or quota-exhausted, and respect Retry-After. Fallback success SHALL identify itself, preserve the original URL, and disclose attempts; metadata-only SHALL note full text unavailable. Responses SHALL disclose attempts on success and failure, naming cancellations without counting failures. An unsupported protocol SHALL NOT justify private targets. _Check:_ G1.

**REQ-021i — `search_web` structured-fact extraction**
WHEN a query names a measurable attribute such as attendance, population, area, elevation, percentage, or date, `search_web` SHALL classify it as a `structured_fact` query and SHALL return a fact object with the value, unit when applicable, source, and originating property or field key. Facts SHALL be sourced from a structured knowledge record before encyclopedic page content and prose, reporting the source representation the fact resolved from. The response SHALL report a fact status of resolved, not found, ambiguous, or unavailable, and SHALL place resolved facts before prose results. WHEN no source yields a value, `search_web` SHALL NOT compute or infer one. A fact SHALL carry the source's as-of date when supplied. _Check:_ G1.

**REQ-021j — `fetch_page` raw-text response mode**
WHEN `fetch_page` receives `raw` set to true, the tool SHALL return the extracted page text as plain text content rather than a JSON envelope and SHALL expose the response metadata, including status, provider, URL, extraction mode, passage count, and truncation state, through the structured output object. Raw mode SHALL apply only to a single-URL request without crawl or extract; any other combination SHALL return a REQ-002 error. A question-mode raw response SHALL return the top-ranked passage. _Check:_ G1.

**REQ-021k — `fetch_page` batch item metadata**
WHEN `fetch_page` receives an array of URLs, each per-input metadata item SHALL name the input, the serving provider, and the status, and SHALL report the number of ranked passages retained and whether the item was truncated when those apply. WHEN the input is an HTTP or HTTPS URL, the metadata SHALL echo it under a `url` field. Per-input metadata SHALL accompany the merged results rather than replace them; failed URLs SHALL also appear in a top-level `errors` list beside successful results. Per-input metadata SHALL also carry the item's provider attempt trail and empty-result reason when present. _Check:_ G1.

**REQ-024 — `inspect_providers`**
`inspect_providers` reports provider operational state. Parameters: `action` (required: list, health, spec, pool, probe, reset), `provider` (optional slug; required for the health and probe actions), and `status` (optional; list action filter selecting only active providers). Each action SHALL behave per its sub-REQ. Responses SHALL follow the REQ-001 envelope. _Check:_ G0, G1.

**REQ-024a — `inspect_providers` list action**
WHEN action is list, the tool SHALL report every configured provider with its status, capabilities, rate limits, quota usage, and supported task types, with an optional `status` filter selecting only active providers. Inline renderer fallbacks SHALL be reported and marked as such. WHEN a provider is not active, the tool SHALL report the reason for its state, distinguishing a missing API key, a missing endpoint URL, a provider disabled by configuration, an unavailable credential pool, quota exhaustion, and an active cooldown. WHEN the list returns no provider, the response SHALL carry a `no_results_reason`. _Check:_ G0, G1.

**REQ-024b — `inspect_providers` health action**
WHEN action is health, the tool SHALL perform a live connectivity check against the named provider and report its status, average latency, current quota counters, and the timestamps of the most recent error and success recorded since server start. WHEN the provider has served a search attempt since start, the report SHALL also carry the most recent result count, a result-yield marker of `ok` or `zero`, and the consecutive zero-result streak; these fields SHALL be absent before any attempt. A probe SHALL NOT run during cooldown; the report SHALL state the cooldown and MAY carry provider diagnostics. A disabled provider SHALL NOT be probed and SHALL be reported inactive with that reason. WHEN the result is not active and configuration or quota supplies the cause, the report SHALL name it. _Check:_ G0, G1.

**REQ-024c — `inspect_providers` spec action**
WHEN action is spec, the tool SHALL report build identity, provider counts, uptime, the cumulative count of tool requests handled since server start, and paths to persistent state files; the provider counts SHALL distinguish configured providers, enabled providers, and providers whose assessed status is active, excluding inline renderer fallbacks. WHEN the knowledge base is configured, the report SHALL also include chunk count, per-collection counts, freshness tier distribution, and last ingestion timestamp. _Check:_ G0, G1.

**REQ-026 — `verify_claims`**
Multi-pass truth-finding search. Parameters: `query` or `claims` (exactly one is required; a claim list seeds each claim verbatim, a query is split heuristically), `max_iterations` (default 3, max 10), `confidence_threshold` (default 0.8), `providers` (optional array, defaults to all active), `priority` (optional, routes the corroboration pool by intent). It SHALL search across providers, reconcile claims into findings, and return each finding with a claim, verdict, confidence, and up to three corroborating sources. A finding SHALL be reported as confirmed only when its confidence meets the effective confidence threshold. The response SHALL include an agreement map and a synthesis statement. Provider attempts and a zero-result reason SHALL follow REQ-141. See §8 for the full algorithm. _Check:_ G0, G1.

**REQ-026a — corroboration source authority**
When `verify_claims` computes a finding's confidence, the confidence SHALL reflect the authority of the corroborating sources in addition to their independence. A source's authority SHALL reflect its `source_type`: scholarly, encyclopedia, and primary sources SHALL contribute more weight than generic web pages. A source with no recognized type, or a type absent from the table, SHALL take an explicit `unknown` weight below generic web rather than full authority. A source family holding any unrecognized member SHALL take that `unknown` weight rather than the maximum of its members' weights. A small per-domain override table SHALL take precedence over the source-type weight. The table and overrides SHALL be configurable, and a finding SHALL report the weight applied to each source family. _Check:_ G1.

**REQ-026b — corroboration claim attribution**
Each finding returned by `verify_claims` SHALL associate every corroborating source with the specific claim that source supports. A finding SHALL report, alongside its verdict and confidence, the per-source claim text. A source SHALL be attributed to a claim only when its text overlaps that claim's content by a minimum substantive margin and carries a minimum supporting length; unrelated or fragmentary results SHALL NOT be attributed. _Check:_ G1.

**REQ-026c — corroboration source preservation**
WHEN source preservation is enabled in the configuration, `verify_claims` SHALL attempt to capture a durable archive reference for each corroborating source URL and SHALL report that reference alongside the live URL in the finding when the attempt completes within the preservation budget. Preservation SHALL be bounded in time and concurrency, SHALL run concurrently with snapshot storage, and SHALL NOT affect confidence, verdict, or the response on archive failure. Archiving SHALL be disableable without disabling source snapshots. _Check:_ G1.

**REQ-026d — corroboration provenance record**
The `verify_claims` response SHALL include a provenance record naming the server version, the effective iteration limit, confidence threshold, the per-source-type contribution to each finding, the effective configuration hash, and for each source its retrieval time, content hash, source family, and provider. Each recorded source SHALL identify the finding it supports. The record SHALL be present in verbose output. _Check:_ G1.

**REQ-026e — corroboration knowledge-base recall**
WHEN the knowledge base is configured and recall is enabled, `verify_claims` SHALL query the knowledge base for prior findings before external search and SHALL reconcile any returned results as corroborating sources alongside fresh external results. Knowledge-base results SHALL be capped in number by a configured recall-source cap and SHALL carry their original source URLs. A knowledge base that is uninitialized, disabled, or failing SHALL NOT prevent external search, and a corroboration SHALL NOT be served from the knowledge base alone. _Check:_ G1.

**REQ-026f — Semantic claim reconciliation**
WHEN `verify_claims` reconciles claims, sources whose claims express the same proposition SHALL be grouped even when paraphrased, and sources whose claims conflict SHALL be reported as contested with their perspectives. Reconciliation SHALL distinguish agreement from contradiction rather than relying on textual overlap alone. A finding SHALL NOT be marked confirmed from sources that express conflicting propositions. A finding without a conflicting source SHALL NOT be reported as contested, and every finding SHALL report a `verdict_reason` naming why its verdict was chosen. A contradiction below the configured minimum authority weight is recorded as evidence but SHALL NOT force contested against a strong agreeing cluster. _Check:_ G1.

**REQ-026g — Batch claim verification**
WHEN `verify_claims` receives a claim list, it SHALL verify each distinct claim and return one finding per distinct claim in the caller's order, each carrying the claim, its verdict, its confidence, and its corroborating sources. Identical claims SHALL be collapsed, and a collapsed finding SHALL report every input index it covers alongside the collapsed count. A claim with no attributed source SHALL be returned unverified rather than dropped. A claim that cannot be verified SHALL NOT fail the batch. The batch SHALL be bounded by configuration and SHALL share one iteration limit and one HTTP-call budget; every dispatched attempt consumes one budget unit, successful or not. Supplying both a single query and a claim list SHALL be rejected as invalid input. _Check:_ G1.

**REQ-026h — Support span and source modality**
Every corroborating source returned by `verify_claims` SHALL report the modality of the claim it supports: asserted, reported, or speculative. A source whose claim is attributed or hedged SHALL be reported as reported, and one that states a possibility SHALL be reported as speculative. WHEN the source text contains a sentence supporting the claim, the source SHALL report a span locating that sentence within the source text; WHEN no supporting sentence can be located, the span SHALL be omitted rather than fabricated. The reported modality SHALL NOT change confidence, verdict, or source-family count. The marker lexicon SHALL be configurable. _Check:_ G1.

**REQ-026i — corroboration routing intent**
WHEN a `priority` is supplied, the tool SHALL route its corroboration pool by that intent within the caller's provider list. A caller-supplied list SHALL bound the pool and SHALL NOT be replaced by a dispatch chain. `privacy` SHALL restrict the pool to providers that do not forward queries to third parties. `quality` SHALL order the pool by configured provider priority. `speed` SHALL order the pool by recorded response latency, placing a provider with no recorded latency after those with a measurement and keeping their existing order. `free_only` SHALL exclude keyed and self-hosted tiers. WHEN no provider in the list satisfies the intent, the list SHALL be used unchanged. _Check:_ G1.

**REQ-026j — Support verification**
Every corroborating source returned by `verify_claims` SHALL report whether its span entails the claim, is insufficient, or contradicts it. A span SHALL entail the claim only when its numbers agree, its named entities overlap, its negation polarity matches, and it meets a minimum evidence length; a span below that length is labelled insufficient. A source whose span contradicts or is insufficient SHALL NOT count as corroboration, and a contradiction SHALL be surfaced as a perspective. The span SHALL be retained beside the label. The label SHALL be deterministic by default; an opt-in judge SHALL be off by default and SHALL NOT change confidence or verdict. _Check:_ G1.

**REQ-026k — Freshness in corroboration**
WHEN a `verify_claims` request is recency-sensitive, confidence SHALL apply a bounded freshness multiplier to each source family's authority weight, floored so staleness can lower but never remove a source. A request SHALL be recency-sensitive when its task type is news or it names a recent time window. The finding SHALL report whether freshness was applied and the age in days of each dated source. WHEN the request is not recency-sensitive, confidence SHALL NOT change with source age, so a historical source keeps its confidence. _Check:_ G1.

**REQ-121 — Corroboration source families**
Confidence counting for `verify_claims` SHALL count independent source families rather than registrable domains alone. Sources that share a canonical URL or republish substantially the same text SHALL be counted as one family, and sources on the same registrable domain SHALL remain one family. Each finding SHALL report its family count, and the family similarity threshold SHALL be configurable. _Check:_ G1.

**REQ-122 — Citation-grade source snapshots**
WHEN source preservation is enabled, `verify_claims` and deep reading SHALL store a retrievable snapshot of each cited source and report the snapshot hash and freshness tier alongside the live URL. Snapshots SHALL be bounded per finding and per source, SHALL use the knowledge base's storage and encryption guarantees, and SHALL NOT alter confidence, verdict, or the response when storage fails. Content rejected by the content policy SHALL NOT be stored. The reported snapshot SHALL identify whether its hash covers the retrieved document or only a supplied snippet, and SHALL report when the stored copy is truncated. _Check:_ G1.

**REQ-123 — Confidence calibration**
`verify_claims` SHALL expose a configurable calibration correction that caps confidence when every supporting source is secondary or aggregated. The server SHALL support measuring confidence calibration against a deterministic gold set, reporting a Brier score and a reliability curve. That score SHALL report whether the confidence ladder is ordered against the gold set's documented truth and SHALL NOT be presented as measuring truth the server itself established. The correction SHALL be disableable without changing the underlying confidence ladder. _Check:_ G1.

**REQ-130 — Retrieval-quality benchmark**
The server SHALL support measuring retrieval quality against a committed benchmark of queries and relevance judgments, reporting precision, recall, rank-based quality, the effect of result reconciliation, and the effect of the bounded news recency weight. The benchmark SHALL run deterministically over committed inputs without network access. A regression threshold SHALL fail the suite when measured retrieval quality falls below the recorded baseline. The benchmark SHALL be distinct from the confidence-calibration gold set and SHALL report its corpus size and per-query results. It SHALL cover every search task type in the dispatch table and SHALL measure an opt-in fusion path against a single-provider control. _Check:_ G1.

**REQ-130a — Answer-level accuracy benchmark**
The server SHALL measure answer-level accuracy over a committed corpus of answerable and unanswerable questions. It SHALL report answer recall at rank k, extractive answer accuracy, citation-support precision, abstention recall, and false abstention. The extractive answerer SHALL select the best sentence from the top-ranked passage and cite a span that a normalized match confirms contains the answer. WHEN a case is answerable, the lane SHALL expect a supporting passage within rank k. WHEN a case is unanswerable, the lane SHALL expect abstention below the configured support threshold. The lane SHALL run deterministically offline and SHALL fail when a measured metric falls below the committed baseline. It SHALL be distinct from the retrieval-quality and confidence-calibration benchmarks. _Check:_ G1.

**REQ-027 — `get_citations`**
The `get_citations` tool returns academic references for a query. Parameters: `query` (required), `max_results` (default 8, max 30). It SHALL return each reference with a formatted BibTeX citation and the fields needed to render it: title, authors, year, venue, and URL. It SHALL operate without an API key when at least one scholarly source is reachable. A reference without author data SHALL be formatted as a non-article entry rather than omitted. _Check:_ G0, G1.

**REQ-027a — `get_citations` source aggregation**
`get_citations` SHALL aggregate references from every eligible provider in the `academic` dispatch chain rather than a fixed pair of sources. The response SHALL report per-provider status: each provider attempted, whether it returned references, and the failure reason when it did not. References SHALL be deduplicated by DOI where present and by title where absent. WHEN providers answer but return no reference, the tool SHALL return a successful zero-result response naming the providers attempted; WHEN every attempted provider fails, it SHALL return an `all_providers_exhausted` error carrying per-provider detail. Provider attempts SHALL follow REQ-141, and a successful zero-result response SHALL carry `no_results_reason`. _Check:_ G1.

**REQ-124 — `search_web` query operators and language**
`search_web` SHALL accept common query operators (`site:`, `filetype:`, quoted phrases, exclusions) and a preferred result language. Operators SHALL be applied through the serving provider's dialect per REQ-140, and an operator the provider cannot honor SHALL be reported in the ignored-parameter metadata rather than silently dropped. Language routing and ignored-language reporting SHALL follow REQ-128. An unrecognized operator SHALL remain ordinary query text. _Check:_ G1.

**REQ-128 — Multilingual text handling and collection**
Text vectorization SHALL tokenize every Unicode script rather than dropping non-Latin characters, and SHALL preserve existing tokenization for Latin-script text so stored vectors remain comparable. Scripts without word separators SHALL be segmented into bounded character n-grams. `search_web` SHALL route a language-restricted query to providers that honor that language and SHALL report providers that cannot. The set of language-capable providers SHALL include the language editions of the encyclopedia and dictionary providers and any news or self-hosted provider that accepts a language. WHEN no eligible provider supports the requested language, the tool SHALL fall back to the default chain and SHALL report the ignored language. _Check:_ G1.

**REQ-127 — `search_web` analysis aids**
WHEN `search_web` receives an analysis request, the tool SHALL return topics, entity mentions, result clusters, and a dated timeline derived from the results. Topics and entities SHALL be bounded by configuration and ordered by relevance. Clusters SHALL group results that express the same topic without removing any result from the primary list. The timeline SHALL order dated results chronologically and SHALL report undated results separately rather than guessing a date. Analysis SHALL be computed in-process and SHALL NOT require an additional outbound request. WHEN no results are available, analysis SHALL be omitted rather than fabricated. _Check:_ G0, G1.

**REQ-131 — Direction**
`search_web` SHALL return a `direction` block reporting the requirement it executed: the task type and whether it was supplied or inferred, the reading depth, the result bound, the providers considered, and the audience and language when supplied. The block SHALL report only values the request used and SHALL list what the server chose. WHEN two task types clear the floor with equal support and their chains differ, the tool SHALL offer the choice instead of searching, returning both candidate types with their provider pools, reporting the task type as undetermined and no serving provider. A deferred request SHALL perform no outbound search. The block SHALL appear in every successful response, including knowledge-base recall, empty results and a deferred choice. _Check:_ G1.

**REQ-131a — Audience and Intent Vocabulary**
The server SHALL accept an audience only from the audience list defined by the report quality standard (REQ-114) and SHALL reject any other value with a corrective error naming the accepted values. An accepted audience SHALL be echoed in the direction block and SHALL be recorded unchanged in the report manifest when a report is produced. An omitted audience SHALL be reported as absent rather than defaulted. The server SHALL NOT maintain a second audience vocabulary. _Check:_ G1.

**REQ-132 — Analysis Output**
`verify_claims` SHALL return each judgment with its claim, verdict, confidence, supporting source spans, contradicting evidence, the alternatives it weighed, and the gaps that limit it. A field with nothing to report SHALL be present and empty rather than omitted, so a caller can distinguish "none found" from "not reported". Verdicts and confidence SHALL use the values defined by REQ-116 and REQ-115. Likelihood SHALL remain a report-manifest field (REQ-114, REQ-115) and SHALL NOT be emitted per judgment. Every gap SHALL name the condition that limits confidence. Compact output SHALL omit optional snapshot/provenance arrays and cap source snippets. _Check:_ G1.

**REQ-135 — Requirement-quality benchmark**
The server SHALL support measuring requirement quality against a committed corpus of underspecified queries, reporting the share of cases where a choice was offered correctly, the share where one was offered incorrectly, and the share of expected requirement attributes the direction block reported. The corpus SHALL run deterministically and offline. A regression threshold SHALL fail the suite when offer quality or attribute coverage falls below the recorded baseline. The benchmark SHALL be distinct from the retrieval-quality benchmark and the confidence-calibration gold set. _Check:_ G1.

**REQ-136 — Processing-quality benchmark**
A committed corpus SHALL measure deduplication quality offline and deterministically, reporting the share of known duplicate pairs that collapsed to one representative, the share of known distinct pairs that both survived, and the share of cases whose reported collapse total equals the reconciler's delta. A regression floor SHALL travel with the corpus and SHALL fail the suite when any of the three falls below it. The corpus SHALL be distinct from the retrieval, requirement and calibration measurements. _Check:_ G1.

**REQ-028 — `search_web` deep reading**
WHEN `search_web` receives `deep` set to true, the tool SHALL, after returning search results, fetch the top-ranked result pages and rank each page's passages against the query, reusing the passage ranking of REQ-021b. The response SHALL associate each fetched result with its ranked passages, each with a relevance score, up to the configured passage count. Each ranked passage SHALL include a span anchor identifying the passage's position in the source. A result whose page cannot be fetched SHALL be reported with its snippet rather than dropped. The number of pages fetched SHALL be bounded by configuration. _Check:_ G1.

**REQ-089 — Tool-definition quality**
Every advertised tool definition SHALL state the tool's purpose, when to use it, and when not to use it, naming the alternatives a caller could choose instead. Every tool definition SHALL disclose behavioral consequences: effects on stored state, external calls, rate limits, authentication requirements, and destructive operations. Every tool definition SHALL state what the tool returns — its response contract — and any non-obvious couplings between its parameters. Every parameter in a tool's input schema SHALL carry a description of its meaning and any non-obvious constraints or interactions. Tool definitions SHALL declare annotations for read-only, destructive, idempotent, and open-world behavior. _Check:_ G0, G1.

**REQ-090 — Tool naming convention**
Tool names SHALL follow a verb-noun pattern: a verb naming the operation followed by the noun naming the resource the operation acts on. A tool's name SHALL allow an agent to infer the operation and resource without reading the description. _Check:_ G0, G1.

**REQ-092 — Tool-definition quality bar**
The advertised tool surface SHALL satisfy the tool-definition quality bar (REQ-089) and the tool naming convention (REQ-090). A conformance gate over the live tool schema SHALL enforce that bar and SHALL fail when a tool definition departs from it. _Check:_ G1, G3.

**REQ-106 — Tool-definition quality score conformance**
The advertised tool surface SHALL conform to the deterministic layer of TDQS 1.2, the tool-definition quality standard published at tdqs.dev/spec. For every tool definition that layer SHALL be satisfied: a non-empty description distinct from the tool name and title; a description for every input parameter; all four behavioral annotations declared; and a description that does not contradict those annotations. The conformance gate SHALL report each tool's parameter counts, schema description coverage, invocation cost, and definition size. A conformance gate SHALL fail when any tool definition violates the standard and SHALL report any shadow-candidate pairs. _Check:_ G1, G3.

**REQ-139 — Opt-in quality fusion**
WHEN `search_web` receives the quality routing intent, the tool SHALL fan out to independent providers, combine their ranked lists so a result found by several providers outranks one found by fewer, and report each result's contributing providers. Canonical-URL duplicates SHALL collapse into one result that preserves every contributor. Fusion SHALL suppress near-duplicate results before bounding, so a duplicate cannot displace a relevant result, SHALL be opt-in, and SHALL NOT be used by the default fast path. The fused response SHALL report its providers and whether it met the configured latency ceiling. When the ceiling elapses, the tool SHALL cancel the remaining fan-out and return the results already fused, or an error when none arrived, and SHALL report that the ceiling was missed. _Check:_ G1.

**REQ-140 — Provider query dialects**
`search_web` SHALL translate query constraints into the serving provider's documented dialect before dispatch. A declared dialect SHALL apply the constraints it supports and SHALL reduce an unsupported constraint to ordinary query text, reporting it as ignored. A provider with no declared dialect SHALL receive the raw query unchanged, and its operators SHALL be reported as ignored. The response SHALL report every constraint it could not apply. _Check:_ G1.

### 4.4 Rate Limiting and Resilience

Rate limiting (REQ-030) and quota tracking (REQ-033, REQ-034) use separate
fields from the provider's `rate_limit` configuration. Throttling is governed by
`per_second`; quota is governed by `per_day` and `per_month`. These systems
operate independently.

**REQ-030 — Per-Provider Throttling**
Each provider SHALL enforce a configurable minimum interval and optional per-minute budget between requests, shared across server processes. The throttle SHALL be scoped per-provider, not global, and SHALL optionally cap concurrent in-flight requests; a held slot SHALL be released when its call finishes or is aborted. The minimum interval SHALL support a configurable non-negative jitter so successive requests are not spaced at a fixed cadence. _Check:_ G1.

**REQ-031 — Fallback Chain**
The chain SHALL be ordered by configured provider priority, excluding disabled or unauthenticated providers. When hedging is enabled, lower-priority providers SHALL be dispatched once the serving provider exceeds a configurable threshold, and the first success returned. On error, timeout, or empty results the next provider SHALL be tried, counting a blocked or non-parseable response as a failure. The maximum fallback depth SHALL be configurable. Before either end state, usable search-capable providers outside the chain SHALL be attempted, bounded by the same depth. Exhaustion by errors SHALL return `all_providers_exhausted`; an all-empty chain SHALL return a successful empty result naming why it is empty and, when providers were tried, which. _Check:_ G1.

**REQ-031a — Cross-task fallback**
WHEN every provider in the serving task's dispatch chain is exhausted by errors and the serving task is not `general_web`, the server SHALL attempt the `general_web` chain before returning the `all_providers_exhausted` error. A provider already attempted in the serving chain SHALL NOT be retried in the fallback chain. _Check:_ G1.

**REQ-031b — Hedged Dispatch Cancellation**
A hedged dispatch SHALL cancel the provider requests that lose the race once a provider returns a usable answer, so a losing provider stops consuming quota and stops recording attempt statistics. A cancelled provider SHALL NOT be recorded as a failure, SHALL NOT enter cooldown, and SHALL NOT be counted as an attempted link in the chain. Cancellation SHALL reach the request that is still in flight, and SHALL NOT alter a provider that had already answered. When the dispatch ends in exhaustion, no provider SHALL be cancelled before its own request settles, and the response SHALL be the exhaustion error defined by REQ-031. A cancelled attempt MAY be reported in response diagnostics without counting as a failure or an attempted link. _Check:_ G1.

**REQ-032 — Retry Policy**
Providers SHALL retry server errors before advancing to the next provider in the fallback chain. A rate-limit response SHALL NOT be retried immediately; fallback SHALL advance and cooldown SHALL honor a bounded `Retry-After` when present. A provider call that exceeds its timeout SHALL advance to hedge or fallback rather than retry a full attempt, unless the provider enables the `retry_on_timeout` opt-in. Retry backoff uses full jitter and SHALL be configurable per provider in `config.json`. _Check:_ G1.

**REQ-033 — Persistent Quota Tracking**
Daily and monthly quota counters SHALL persist to the quota state file defined in §10.1, such that concurrent server processes cannot exceed a cap and quota enforcement survives restarts. An attempt SHALL be reserved atomically before dispatch and SHALL count even when it fails or returns empty. Counters reset on schedule (daily at midnight UTC, monthly at month boundary). _Check:_ G1.

**REQ-034 — Quota Warning Threshold**
At 80% of quota usage, the `inspect_providers` health action SHALL report status `degraded` with a `quota_warning` field. At 100%, status becomes `exhausted`, a refused reservation SHALL report `quota_exhausted`, and the provider is skipped by fallback chains until reset. _Check:_ G1.

**REQ-035 — Request Timeout**
Each outbound provider call SHALL be bounded by a configurable timeout. A call
that exceeds the timeout SHALL be treated as a transient failure and SHALL
trigger fallback chain advancement. Providers that are cooling down, quota
exhausted, or unusable SHALL be filtered before chain selection so they do not
consume a first-pass slot; only an all-open chain retains panic dispatch. The
timeout is configurable per provider in `config.json`. _Check:_ G1.

**REQ-036 — Latency Tracking Window**
Provider latency metrics reported via the `inspect_providers` health action SHALL be computed over
a bounded time window. The window strategy is configurable. All-time unbounded
accumulation SHALL NOT be the sole computation strategy. _Check:_ G1.

**REQ-037 — Config Validation**
The server SHALL validate the configuration structure on load and reload.
Validation SHALL reject: missing required provider fields, unknown provider
keys, dispatch chains referencing providers not declared in the configuration,
dispatch appends naming an undeclared chain or provider, capabilities a generic
tier cannot honor, and invalid rate-limit values. Validation SHALL also reject
a declared provider `auth_env` or `url_env` that is not a non-empty string, and
a declared `auth_optional` that is not a boolean. On reload, an invalid
configuration SHALL leave the previous configuration active without
interruption. _Check:_ G1.

**REQ-038 — Rate-Limit Cooldown**
A rate-limit or anti-bot challenge response SHALL place the provider in a configurable cooldown. After a configurable connectivity or server-error streak, the server SHALL also place it in cooldown. WHILE a provider is in cooldown, the server SHALL skip it during fallback selection without a new outbound call, even as chain primary. Cooldown SHALL progress open to half-open to closed without consuming quota and SHALL be reported through `inspect_providers`. Concurrent failures while open SHALL coalesce into the in-flight bench. A rate-limited response SHALL report `retry_after_ms`, and every provider-attributable error's `remediation` SHALL name the provider-status surface. A 403 uses the rate-limit ladder and 401 auth; other numeric 4xx responses are non-benching client errors. _Check:_ G1.

**REQ-038a — Circuit states, escalation, and panic dispatch**
Provider circuits SHALL have open, half-open, and closed states, consistent across server processes. A failure SHALL be benched on an escalating ladder by class: rate limit, authentication, CAPTCHA (its own shorter ladder), timeout or server error after a configurable streak, and parse failure after a configurable streak. A bench SHALL carry bounded jitter. A half-open circuit MAY be probed once; a success SHALL close it. WHEN every provider is open the server SHALL proceed with one panic provider chosen by recent success rate and tail latency. The response SHALL name each attempt's provider, outcome, and elapsed time when the serving provider is not the chain's first choice. A non-benching client class SHALL NOT open a circuit. _Check:_ G1.

### 4.5 State and Configuration

**REQ-040 — Configuration Reload**
The `reload_config` tool SHALL re-read the config file without restarting and preserve active connections. If the new configuration is invalid or cannot activate, the previous configuration SHALL remain active and an error SHALL be returned. WHEN a configuration patch is supplied, it SHALL merge into the user layer as it exists on disk, accept only an allow-listed set of operational keys, reject a transport, credential, safety, or resource-bound key with the file-edit path named, preserve a recoverable backup of the exact bytes read, and validate and activate the merged result before committing. A `null` value SHALL remove that key from the layer. _Check:_ G1.

**REQ-144 — Configuration Path Resolution and Containment**
Configured filesystem paths SHALL resolve leading `~/` through the home directory and relative values against the directory of the configuration file that sets them. Storage, keys, reports, and key-file paths SHALL remain outside the install and repository trees; a containment violation SHALL fail configuration validation and startup recovery SHALL revalidate its fallback. Validation SHALL be read-only and SHALL report relative paths, existing group/world permission bits, and unwritable parents through bounded state-health notices without failing startup, and state health SHALL report resolved paths. _Check:_ G1.

**REQ-143 — Static Configuration Schema Drift and Schema Artifact**
The server SHALL report unknown nested configuration keys under static sections as drift with full dot paths while leaving dynamic maps open and never rewriting the user layer; deprecated and removed paths SHALL be reported once by their own drift categories. The build SHALL generate a published JSON Schema artifact for the partial user-layer file from the shared static schema tables, closing static objects and keeping dynamic maps open, and a gate SHALL fail when the committed artifact is stale. Nested unknown keys SHALL be reported without rejecting the user layer. _Check:_ G1, G3.

### 4.6 Provider Architecture

**REQ-070 — Provider Registration**
Adding a provider backend to the source tree SHALL NOT require modification
of any tool handler source code — the functions that respond to MCP
tool/call requests. The server SHALL resolve a provider slug to its search,
health, and content-fetch implementations through a single mapping
structure maintained independently of tool handler source. A provider
present in the source tree but disabled in configuration SHALL be
registered but skipped during dispatch. _Check:_ G1.

**REQ-071 — Outbound HTTP Identification**
Every outbound HTTP request from a provider backend SHALL include an
identifier that distinguishes the request as originating from this server.
The identifier SHALL be consistent across all providers regardless of
provider tier or transport. The identifier SHALL carry a contact URL so a
provider operator can reach the maintainer. _Check:_ G1.

**REQ-137 — Outbound Response Bounds**
Every provider and renderer response body SHALL be read under a configurable byte cap. A text body that exceeds the cap SHALL be truncated at the cap and reported as truncated, and the truncation SHALL NOT crash the caller. A structured body that exceeds the cap SHALL be treated as a provider failure rather than parsed partially. The cap SHALL count decompressed bytes, and a response that declares no length or a false length SHALL still be bounded. An array fetch SHALL be bounded by one shared request deadline. _Check:_ G1.

**REQ-095 — Financial Task Type**
The server SHALL support a `financial` task type serving queries for filings, market data, and economic indicators. Queries classified as `financial` SHALL route through the financial dispatch chain, whose providers SHALL be zero-config and SHALL include at least one primary-source filings source and one economic-indicator source. When every financial provider is exhausted or empty, the chain SHALL fall back per REQ-031. _Check:_ G1.

### 4.7 Client Artifacts

**REQ-050 — `search-preferences.md`**
The build SHALL produce an instruction file at `instructions/search-preferences.md` that maps user intent to Infobroker tools. The instruction file SHALL direct the client to prefer knowledge base search over external web search for content that may have been previously indexed, treating external providers as fallback when the knowledge base returns no relevant results. The instruction file SHALL direct the client to rely on the `search_web` tool's built-in knowledge-base-first retrieval for external queries and SHALL reserve a direct `manage_kb` search for answering from stored content alone or inspecting the knowledge base. This file is sourced by the MCP client's instruction loader. _Check:_ G3 (file presence, content verification).

**REQ-051 — Orchestrator Skill**
The build SHALL produce an OpenCode-compatible skill at `skills/infobroker/SKILL.md` that chains Infobroker tools with the bundled writing and research skills. The skill SHALL define a Research Professional pipeline and a Fact-Check Pipeline. Each pipeline SHALL include a knowledge-base retrieval phase before external web search that the `search_web` tool's built-in KB-first behavior satisfies, reserving a direct `manage_kb` search for stored-content-only answers and knowledge-base inspection. The skill SHALL also escalate high-stakes requests that name no workflow shape to the gated-analysis skill (REQ-088). The skill SHALL emit the report manifest and run the report quality gate before delivery, and SHALL archive finished reports with a receipt and revalidate them before reuse. _Check:_ G3 (file presence, content verification).

**REQ-052 — Bundled Skills**
The build SHALL produce an orchestrator skill (REQ-051) that references four pipeline skills — summarization, technical-writing, proofreading, and translation — plus the article editorial-writing and editorial-review skills by name, and that routes research and article requests to workflow shapes defined in `skills/infobroker/references/workflows.md`. These skills SHALL be shipped in the repository so the build is self-contained and requires no external skill dependency. _Check:_ G3 (content verification).

**REQ-053 — Pipeline Reference**
The build SHALL include `skills/infobroker/references/pipeline-map.md` with a Mermaid diagram of the skill pipeline, `skills/infobroker/references/provider-map.md` with the task→provider dispatch table, `skills/infobroker/references/workflows.md` with the workflow-shape definitions, `skills/infobroker/references/journeys.md` mapping user intents to the workflow shapes, tool sequence, and recovery procedures each journey follows, and `skills/infobroker/references/confidence.md` defining the shared confidence, likelihood, and source-grade scale. _Check:_ G3 (file presence).

**REQ-054 — User Documentation**
The build SHALL generate a `README.md` documenting: setup steps, provider configuration, `opencode.json` integration snippet, skill pipeline overview, and how to add new providers. _Check:_ G3 (file presence).

**REQ-107 — Routing citation integrity**
Every tool reference in the client routing surface SHALL resolve to a registered tool, and every operation reference SHALL resolve to an operation declared by the live tool schema. Every registered tool SHALL be cited at least once across the routing surface. Every declared operation SHALL be cited at least once across the routing surface. A gate SHALL fail when a citation is unresolved, when a tool or operation is uncovered, or when a seeded stale citation is not detected. *Acceptance criterion:* a renamed tool or operation fails the gate, and the seeded-stale fixture fails as expected. _Check:_ G3.

**REQ-088 — Gated-Analysis Technique Selection**
The build SHALL produce a gated-analysis skill at `skills/analysis-loop/SKILL.md` that provides a technique-selection mechanism. When the skill enters its analysis phase, it SHALL select one structured analytic technique by matching the analysis state to fit criteria in a bundled catalog at `skills/analysis-loop/references/techniques.md`, SHALL name the selected technique and its fit rationale in the output, and SHALL apply the technique as a discrete step whose result is reported. The skill SHALL record the assumptions behind each finding and at least one alternative considered. The catalog SHALL document at least six techniques across at least three families of the intelligence tradecraft canon, each with a fit criterion, a method, and an output. _Check:_ G3 (file presence, content verification).

**REQ-149 — Article workflow shape and editorial skills**
The build SHALL provide an Article / Editorial shape, an article template with an `article-manifest` block, and the `editorial-writing`/`editorial-review` skills. Articles SHALL be routed through Brief → Research → Draft → Lint → Editorial Review → Fact/Quote Audit → Render Check → Archive. Writing SHALL cover fallback voice, terminology, news/analysis/opinion labels, plain-language readability, quote context, primary sources, as-of dates, and manifest completeness. The review skill SHALL run casual-reader, fact/quote, and anti-slop/style passes; check dates, sources, quote context, link liveness, and labels; output a findings table and correction note; define fact/quote ownership and rerun; require rerun after substantive edits; both skills SHALL state completion tokens imperatively. _Check:_ G3.

**REQ-150 — Article manifest validator and gate**
A final article SHALL carry an `article-manifest` block conforming to the article template contract, which defines the required manifest fields, allowed values, integrity rules, tolerance default, and style metrics. Validation SHALL reject an article or manifest that violates that contract, including a missing or misplaced block, an unresolved content defect, or prompt leakage, and SHALL warn on the style metrics the template defines. It SHALL provide a `validate-article` command reporting findings in human-readable and machine-readable form with a non-failing report mode, and SHALL gate good and defect article fixtures against their expected outcomes. _Check:_ G1, G3.

**REQ-134 — Report Grade**
A report receipt SHALL carry a grade whose structural result names each failed check and, when any cited claim is backed by a stored document, a grounding score. The grounding score SHALL be the share of cited claims with at least one stored-document source, and SHALL be absent rather than zero when no claim is so backed. The structural result SHALL report a claim with no source and an empty source URL. The grade SHALL be computed from the stored receipt and SHALL NOT gate the ingest. Ingest and verify_report SHALL return the grade and a summary of verdict claims, ledger matches, and unbacked claims; a match requires normalized claim text and agreement of every supplied verdict and confidence after mapping report-standard verdict labels and confidence bands to claim-ledger values. _Check:_ G1.

**REQ-114 — Report Manifest Contract**
Every generated report SHALL carry a `report-manifest` block declaring its shape, claims, methodology, assumptions, alternatives, and gaps, and MAY declare audience, target length, language, revision, supersedes, and per-claim verdict, confidence, likelihood, modality, attribution, source ids, and the support span its verdict requires. The manifest SHALL use the confidence, likelihood, and verdict values defined by the report quality standard. The manifest SHALL be the receipt payload so a stored report and its claims remain machine-checkable. The block SHALL appear before the first report section. A gate SHALL reject a manifest that omits its shape or claims, that names a shape or audience value outside the report quality standard, or that places the block after the first report section. _Check:_ G3.

**REQ-115 — Confidence Model**
Reports and gated analysis SHALL use one confidence scale with three labels, one calibrated likelihood lexicon, and one source-grade scheme, following the likelihood values of ICD 203. Confidence SHALL distinguish the strength of a judgment from the likelihood of the judged event, and an artifact SHALL NOT combine a confidence level and a likelihood of the judged event in one sentence. Source reliability and information credibility SHALL be graded independently. The bundled references SHALL define the label bands, likelihood terms, and source grades with their source, and the report and analysis artifacts SHALL cite that definition rather than restating a divergent scale. _Check:_ G3.

**REQ-117 — Monitoring Baseline and Delta Contract**
A monitoring run SHALL revalidate a baseline report that carries a verification receipt with `verify_report` before comparing, and SHALL mark a baseline without a receipt as unverified. The delta SHALL report new, changed, and removed claims or sources separately and SHALL surface source drift and unverifiable sources rather than treating them as unchanged. A new report revision SHALL increment the revision number and name the baseline report it supersedes. A delta SHALL NOT restate unchanged findings as new. The delta SHALL record the baseline's verification outcome, the compared revisions, and whether the current report supersedes the baseline. _Check:_ G3.

**REQ-116 — Report Quality Gate**
A report SHALL carry the shared skeleton and a Source Register that resolves every `[S#]` citation to a row with a URL. Confidence SHALL be High, Medium, or Low; likelihood SHALL use the calibrated lexicon; verdicts SHALL use the fact-check taxonomy. A claim that declares a non-asserted modality SHALL carry an attribution that appears in the report body. A gate SHALL fail a claim whose verdict is True or Mostly True and which carries no support span. A gate SHALL fail when a required skeleton section is absent, a Key Findings item lacks a citation, a citation is unresolved, an attribution is missing from the body, or a Source Register row lacks a URL. _Check:_ G3.

**REQ-125 — Watchlist Monitoring Runner**
The server SHALL provide a watchlist runner that reads topics, a query, and an interval; selects the topics that are due; and records each run with the claims found and a delta against the prior run. Scheduling SHALL remain external to the server. A due topic whose run fails SHALL be recorded as an error without aborting the remaining topics. The runner SHALL support a dry-run that selects due topics without contacting providers. The runner SHALL persist each completed attempt's run time so the next invocation advances due selection. The runner SHALL preserve a topic's last known claims when a run fails or returns no claims, and SHALL report an empty result separately from a retained one. _Check:_ G1, G3.

**REQ-118 — Report Provenance and Grading**
A report Source Register SHALL record, in the manner of ICD 206 §D.3.a.(6), each source's originator, a durable identifier when one exists, its publication date when determinable, its access date, its source-reliability grade, its information-credibility grade, its primary or secondary classification, and any relevant interest. The report manifest SHALL record the report's as-of date and a handling classification, and a revised manifest SHALL name the report it supersedes. A report quality gate SHALL reject a row missing a required provenance or grading field, and SHALL reject a manifest without an as-of date or with an unresolved supersession. Omitted publication dates SHALL be reported as undeterminable rather than guessed. _Check:_ G3.

**REQ-119 — Shape-Aware Report Contract**
A report SHALL carry the output block defined for its declared workflow shape in addition to the shared skeleton. The report quality gate SHALL reject a report whose declared shape's block is absent, and SHALL reject a finding entry that lacks a confidence label or at least one resolved source citation. A shape that defines no additional block SHALL satisfy the shared skeleton alone. _Check:_ G3.

**REQ-120 — Report Delivery Verification**
The orchestrator skill and its reference files SHALL define one pipeline order. The report pipeline SHALL re-verify each drafted claim against the collected evidence before the report quality gate, using the batch claim input of REQ-026g where the draft has several claims. A claim introduced during drafting that the evidence does not support SHALL be removed or marked unverified. The re-verification SHALL preserve each source's modality so a hedged claim is not delivered as a flat assertion. The report quality gate SHALL run on the final artifact after language polish and after translation. A translated report SHALL retain the canonical section headings and record its language in the manifest. _Check:_ G3.

**REQ-120a — Report Archive Tail**
The report pipeline SHALL archive the finished deliverable, not only its style sheet or notes, before declaring completion. The archive call SHALL pass the report's source URLs with its verification receipt. The pipeline SHALL NOT emit its completion token until the archive call returns a stored report identity. WHEN knowledge-base storage is unavailable, the pipeline SHALL report the archive as unavailable rather than claim a stored report. _Check:_ G3.

**REQ-126 — Report artifact export**
The report tooling SHALL export a validated report as JSON and CSV in addition to HTML. The JSON export SHALL carry the report manifest, section list, sources, and claims; CSV exports SHALL carry the Source Register and the claims table. Export SHALL be deterministic and SHALL validate the report before writing unless the caller explicitly skips validation. _Check:_ G3.

### 4.8 Spec Integrity

**REQ-055 — Spec-Code Traceability**
Every source file in `src/` SHALL cite in a header comment each REQ it
implements, using the format `@implements REQ-NNN`. A file may satisfy multiple
REQs; every implemented REQ SHALL appear in at least one source file's citation.
The `validate-spec` script (§9.4) verifies bidirectional coverage: every REQ
with an implementation SHALL be cited, and every source file SHALL cite at least
one REQ. Generated artifacts (build output, `node_modules/`) and client-artifact
REQs (§4.7, verified by file presence) are exempt. _Check:_ G3.

**REQ-077 — REQ Manifest**
The specification SHALL include a manifest table
listing every REQ with its ID, title, section, and verification gate. The
manifest SHALL match the REQ bodies in §4 exactly: no REQ in the body without
a manifest row, and no manifest row without a body. _Check:_ G3.

**REQ-078 — Feature Taxonomy**
The specification SHALL include a feature
taxonomy appendix (§D) that lists every tool and every §4 REQ grouped by
thematic feature area, with each area's primary REQ set and verification gate.
The taxonomy SHALL be exhaustive: every tool and every §4 REQ SHALL appear in
exactly one feature area's own list, and a group that restates the full tool set
as a cross-cutting concern SHALL use a non-name placeholder rather than naming
them. Each area's verification gate SHALL equal the union of the gates its
primary REQs declare in the REQ manifest. The client-facing README SHALL link to
the taxonomy. The README's feature-tour order, named commands, relative links,
and provider table cells SHALL reconcile with the live repository and the
published package.
_Check:_ G3.

**REQ-080 — Tool Default Consistency**
Every tool parameter default declared in this specification SHALL be the value the tool applies when the parameter is omitted, and no code path SHALL apply a different value. Behavior configurable through the configuration file SHALL resolve entirely from the configuration, and source code SHALL NOT carry a divergent numeric fallback for a value the configuration supplies. Where a tool default and a configuration value describe the same limit, they SHALL match. Verification SHALL fail when any of these divergences is present. _Check:_ G3.

**REQ-081 — Token Footprint Report**
The `inspect_providers` spec action SHALL report a token-footprint record measuring the advertised tool surface and the server's typical response size. The record SHALL include the total size of the advertised tool schemas derived from live tool registration and a size measurement of recent tool responses, each expressed in bytes and in tokens. The measurements SHALL be derived deterministically from live registration and measured responses rather than static literals. _Check:_ G1.

### 4.9 Knowledge Base

**REQ-060 — `manage_kb`**
`manage_kb` manages the local knowledge base and stored reports. Parameters: `action` (required: search, ingest, list, get, stats, delete, encryption, claims, `verify_report`) and the parameters of the selected action's sub-REQ. Each action SHALL behave per its sub-REQ. When the knowledge base is unconfigured or invalid, every action SHALL return an error per REQ-002. Responses SHALL follow the REQ-001 envelope. _Check:_ G0, G1.

**REQ-060a — `manage_kb` search action**
WHEN action is search, the tool SHALL return chunks ranked by relevance to the query, each with source URL, score, collection, `source_type`, and a matching snippet. The tool SHALL accept max results (default 8, max 50), a collection filter, and a `source_type` filter, admitting a chunk only when its relevance clears the configured admission floor. A caller-scoped floor SHALL apply only to this action, leaving knowledge-base-first recall and sufficiency untouched. Omitting the collection with a report `source_type` filter SHALL scope to reports; an asterisk searches every collection while keeping the source_type filter, and the response reports `meta.collection`. Scores SHALL remain exact across encoding changes. WHEN it returns zero chunks, the response SHALL carry a `no_results_reason`. _Check:_ G0, G1.

**REQ-060b — `manage_kb` ingest action**
WHEN action is ingest, the tool SHALL index provided text or a fetched URL into the knowledge base, accepting an optional title, collection, `source_type`, freshness tier, source last-updated date, save destination, format, report verification receipt, and report manifest metadata. At least one of text or URL SHALL be provided; a fetch failure SHALL return an error. The tool SHALL report the number of chunks ingested and the source identifier. A receipt SHALL be accepted only for a report with knowledge-base storage. Manifest metadata SHALL be bounded and stored with the receipt; optional claim modality, attribution, and support span are stored when supplied and omitted when absent. Content detected as non-text SHALL be refused and excluded from search results without being indexed. _Check:_ G0, G1.

**REQ-060c — `manage_kb` stats action**
WHEN action is stats, the tool SHALL report total chunk count, per-collection chunk counts, estimated storage size, last ingestion timestamp, embedding model availability, and any status events such as storage-corruption recovery. _Check:_ G1.

**REQ-060d — `manage_kb` delete action**
WHEN action is delete, the tool SHALL remove chunks by collection or source URL, requiring at least one filter, and SHALL report the count of removed chunks. _Check:_ G0, G1.

**REQ-060e — `manage_kb` list action**
WHEN action is list, the tool SHALL enumerate stored documents as distinct entries with title, source URL, collection, `source_type`, freshness tier, chunk count, ingest timestamp, and stored source last-updated date, ordered newest first, and SHALL accept a collection filter and a `source_type` filter. WHEN the list yields no document, the response SHALL carry a `no_results_reason`. _Check:_ G1.

**REQ-060f — `manage_kb` get action**
WHEN action is get, the tool SHALL return a stored document in full by source URL, reassembling its chunks in order, and SHALL return an error when no document matches the source URL. _Check:_ G1.

**REQ-060g — `manage_kb` encryption action**
WHEN action is encryption, the tool SHALL operate on the knowledge base's at-rest encryption state per its `operation` sub-parameter: `status` SHALL report the encryption state and on-disk format, `generate_key` SHALL write a new key to a caller-supplied key-file path without returning key material and SHALL refuse a path that already exists, `verify` SHALL test the active key against the store, `backup` SHALL copy the active key file to a caller-supplied backup path, and a rekey sub-operation SHALL re-seal the store to a new key file without loss of stored content. This action SHALL remain reachable while the store is locked. _Check:_ G0, G1.

**REQ-060h — `manage_kb` claims action**
WHEN action is `claims`, the tool SHALL return persisted claim records with their verdict, confidence, last-verified time, and linked sources, sorted newest first. The action SHALL accept an optional `query` to match claim text, an optional `source_url` to return claims linked to that source, and a `max_results` cap. A locked store SHALL return an error per REQ-002 and REQ-084. WHEN no claim matches, the response SHALL carry a `no_results_reason`. _Check:_ G0, G1.

**REQ-060i — `manage_kb` verify_report action**
WHEN action is `verify_report`, the tool SHALL revalidate a stored report receipt against the cached report and its cited sources without network access. The action SHALL report the report state and a reason naming a digest mismatch, drift, or unverifiability, each source state, the stored digest, digest match, the report manifest metadata, the stored grade, the verification summary, and the revision chain and age. A missing receipt SHALL return an error; a report or source whose hash differs SHALL be reported as drift, and a source absent from the cache SHALL be reported as unverifiable rather than drift. A report older than its freshness decay window SHALL be reported stale while remaining verifiable. The action SHALL verify the report's linked sources in addition to its claim sources. _Check:_ G0, G1.

**REQ-064 — Auto-Indexing**
Search results from `search_web`, rendered page content from `fetch_page`, and findings from `verify_claims` SHALL be automatically indexed into the knowledge base. Auto-indexing SHALL NOT delay or error the response to the originating tool call, irrespective of auto-indexing success or failure. An auto-indexing failure SHALL NOT surface to the caller of the originating tool. Auto-indexing SHALL be toggleable via configuration. Content detected as non-text SHALL NOT be auto-indexed. Auto-indexing SHALL process queued results in bounded background slices so subsequent tool calls are not blocked. A failed queued result SHALL leave other queued results and their metadata and source-index state intact. _Check:_ G1.

**REQ-065 — Collection Scoping**
A collection exists and is addressable the first time content is assigned to it. The active collection for auto-indexing and for any knowledge base tool call that omits the `collection` parameter SHALL be the most specific collection specifier available, where a tool-provided parameter takes precedence over the environment variable `INFOBROKER_KB_COLLECTION`, which takes precedence over the configured default. Querying a collection that has no content returns zero results, not an error. An explicit `*` collection SHALL search every collection while still applying any source-type filter, and responses SHALL report the resolved collection in `meta.collection`. A report-filtered search that omits the collection SHALL use `reports`. _Check:_ G1.

**REQ-066 — Content Expiry**
Indexed content SHALL be removable by age. The removal interval for content SHALL be determined by its freshness tier, not by its `source_type`. Content whose freshness tier defines no expiry SHALL remain in the knowledge base indefinitely. A content tier the configuration does not define SHALL be resolved to the configured default tier. A content class whose own requirement declares indefinite retention SHALL NOT be removed by tier expiry. Expired content SHALL be removed on server startup and at the configured maintenance interval. Auto-removed content SHALL NOT trigger error events. _Check:_ G1.

**REQ-067 — Knowledge Base Configuration**
The knowledge base configuration SHALL reside in the server's main configuration file and specify the storage location, embedding model reference, chunking parameters, auto-indexing toggle, default collection name, freshness tier definitions including decay rates and expiry intervals, auto-classification strategy, KB-first sufficiency thresholds, maximum results per query, an optional report storage directory, and an optional default save destination. A configured report storage directory SHALL resolve outside the repository tree. If the effective knowledge base configuration is absent, all knowledge base tools SHALL return an error with remediation. An invalid user configuration layer SHALL follow REQ-113. Reload SHALL apply knowledge base configuration changes per REQ-040. _Check:_ G1.

**REQ-072 — Knowledge Base Deduplication**
Ingested content SHALL be deduplicated by source URL. Ingesting a URL with an already-indexed origin identity SHALL replace or update the existing chunks rather than creating duplicates. Reports without a source URL SHALL get a stable identifier derived from their title so that re-ingesting the same report updates it in place. Content without a URL identity whose meaning substantially matches an already-indexed document of the same class and collection SHALL be recognized as the same document even when its title differs. Documents SHALL NOT be recognized as the same document when their origin identities differ or their identifying names, dates, or numbers differ. The `manage_kb` stats chunk count SHALL NOT increase when re-ingesting a previously indexed URL. _Check:_ G1.

**REQ-074 — Freshness Classification**
Content ingested into the knowledge base SHALL be classified into a freshness tier at the time of ingestion. The knowledge base SHALL support multiple freshness tiers whose definitions are configurable. Each freshness tier SHALL define a rate at which retrieval confidence decays as the content ages, and a maximum age beyond which the content is removed from the knowledge base. Content for which the classification mechanism produces no determination SHALL be assigned a configurable default tier that names a defined tier. A classification that resolves to an undefined tier SHALL use the default. The classification strategy SHALL be hot-reloadable per REQ-040. _Check:_ G1.

**REQ-075 — Confidence Decay**
Knowledge base search results SHALL include a freshness-adjusted score that accounts for both semantic relevance and content age. The adjustment SHALL reflect the content's freshness tier and the elapsed time since ingestion, reducing the score as the content ages. Content whose freshness tier defines zero decay SHALL be reported with its relevance score unchanged. Results SHALL be ranked by freshness-adjusted score. _Check:_ G1.

**REQ-076 — KB-First Sufficiency**
When the knowledge base is configured, every web search SHALL query the knowledge base before external providers. If the knowledge base returns results that meet a configurable relevance threshold and a configurable freshness confidence threshold, those results SHALL replace external search; the relevance threshold SHALL be evaluated with the configured embedding capability when one is available. If the knowledge base returns no results, or if the results do not meet both thresholds, external search SHALL proceed without error. A knowledge base that is uninitialized or disabled SHALL NOT prevent external search. Results returned from the knowledge base SHALL include their original source URLs. _Check:_ G1.

**REQ-076a — Knowledge-Base Blend**
WHEN a search requests the blend mode, the tool SHALL query the knowledge base and the external providers and SHALL return both result sets, with external results preferred on a duplicate URL and the displaced cached count reported. The blend SHALL still return the cached results when every external provider fails. Skip mode SHALL bypass knowledge-base recall, and the default mode SHALL retain KB-first sufficiency per REQ-076. The response SHALL report the recall state and the blended result count. A deep or research request SHALL report recall as not applicable. WHEN the knowledge-base store is locked, recall SHALL report unavailable and skip KB search. _Check:_ G1.

**REQ-076b — KB-first sufficiency measurement**
The server SHALL measure the KB-first admission decision over a stored-chunk corpus that includes documents a query does not concern. The measurement SHALL exercise the production admission predicate and the production retrieval path, and SHALL report the share of admitted chunks judged irrelevant to the query separately from the share that carry no relevance judgment. The measurement SHALL run at more than one stored-chunk size, so a floor derived from short text is not assumed to hold for long text. The measurement SHALL be reproducible offline from committed fixtures and SHALL NOT read or write the configured knowledge-base storage. The measurement SHALL report non-text content admitted as zero. _Check:_ G1.

**REQ-082 — KB Retrieval Consistency**
The knowledge base SHALL remain retrievable as content accumulates: content indexed earlier SHALL remain discoverable by search after later content is ingested, and retrieval SHALL NOT discard matching content solely because the store has grown or because the embedding model configuration changed since that content was indexed. When the embedding model configuration changes, the server SHALL reconcile stored content so that previously indexed chunks remain comparable to new queries. Stored content that cannot be retrieved under the current configuration SHALL be surfaced as a status event rather than silently omitted. _Check:_ G1.

**REQ-083 — Report Storage**
The knowledge base SHALL store reports as a distinct content class. A report SHALL be tagged with a report `source_type`, stored per REQ-065 so it is retrievable in full and enumerable via `list`, and recallable by a report-filtered search without naming the `reports` collection. A report SHALL be retained indefinitely and SHALL NOT be auto-removed by tier expiry; its retrieval confidence SHALL decay with age per tier so an outdated report cannot satisfy KB-first sufficiency for time-sensitive queries. A report revision SHALL record a monotonic revision number and a predecessor identity distinct from the report it revises. A non-increasing revision SHALL be rejected. Ingesting a report SHALL support an optional save destination writing to a local file or the knowledge base or both. _Check:_ G1.

**REQ-084 — KB At-Rest Encryption**
The knowledge base SHALL support optional at-rest encryption of its stored content, including chunk text and search vectors, and of reports written to disk, where the key SHALL be derived from a user-supplied secret that is never stored with the content. WHEN encryption is enabled, the server SHALL NOT persist knowledge-base content or reports in plaintext, SHALL refuse knowledge-base operations when the required secret is unavailable or invalid, reporting the refusal as an error per REQ-002, and SHALL report the encryption state in the stats action. The server SHALL support changing the secret without loss of stored content. WHEN encryption is disabled, stored content SHALL remain readable. _Check:_ G1.

**REQ-085 — KB Data Preservation**
WHEN the knowledge base store cannot be read — because the key is unavailable, decryption fails, or the file format is unrecognized or newer than supported — the server SHALL NOT modify, overwrite, rename, or delete the store file, SHALL NOT persist new content, and SHALL report the failure as an error per REQ-002, leaving the store unchanged for recovery. The server SHALL persist content only through atomic writes such that a crash leaves either the previous complete store or the new complete store, never a partial file. A stale write SHALL be refused with a conflict error rather than overwrite. A store written in an unrecognized or newer format SHALL NOT be rewritten by this version. A recognized store with corrupt content SHALL be recovered per REQ-108. _Check:_ G1.

**REQ-086 — KB Encryption Transitions and Recovery**
The knowledge base SHALL support enable and disable of at-rest encryption (REQ-084) as explicit, immediate transitions. WHEN encryption is enabled while the store is plaintext, the server SHALL encrypt the store in place; WHEN encryption is disabled while the store is encrypted and the secret is available, the server SHALL decrypt the store in place. Each transition SHALL commit atomically, re-seal chunk text and vectors, and verify the result before replacing the store. WHEN the store is locked, the server SHALL expose the encryption state, the on-disk format, and a recovery directive through a knowledge-base operation that remains reachable while locked. The server SHALL verify a candidate secret and rekey to a new secret without loss of stored content. _Check:_ G1.

**REQ-087 — KB Source Date Preservation**
WHEN knowledge-base ingest knows a source's last-updated date, whether supplied by the caller or determined from a fetched URL per REQ-021c, the tool SHALL store that date with the ingested content. The list, get, and search actions SHALL report the stored source date alongside their other fields. WHEN no date is known, the actions SHALL omit the date field rather than guess. Re-ingesting a source SHALL preserve a previously stored date when the new ingest supplies none. _Check:_ G1.

**REQ-108 — Knowledge Base Capacity**
The knowledge base SHALL remain operable when persisted chunk data exceeds the process heap: retrieval, inspection, and maintenance SHALL return complete results under a smaller heap. Model state and an in-memory lexical candidate filter MAY remain resident, the filter bounded by byte and entry caps with full-scan fallback on overflow. A store upgrade SHALL preserve the prior store as a recoverable artifact at upgrade time and report a status event. WHEN the store is corrupt, the server SHALL preserve a backup and continue empty, reporting the event. Corrupt metadata that does not prevent chunk reads SHALL be reconstructed from stored chunks after a backup is preserved and reported as a status event. A preserved artifact SHALL be sealed when encryption is enabled. _Check:_ G1.

**REQ-109 — Claim Ledger Persistence**
WHEN `verify_claims` produces findings, the server SHALL persist each finding as a claim record linked to its corroborating sources with the retrieval time of each source. The ledger SHALL be stored in the local knowledge base and SHALL be sealed at rest whenever at-rest encryption is enabled. A persistence failure SHALL NOT fail or alter the `verify_claims` response. _Check:_ G1.

**REQ-110 — Report Verification Receipt**
An ingested report SHALL carry a receipt storing a canonical manifest of claim, source, retrieval time, grade, verdict, confidence, likelihood, modality, attribution, support span, report metadata, content hash, and per-source hash. Absent optional fields SHALL be omitted so old manifests keep identical digests. Metadata SHALL cover shape, audience, methodology, assumptions, alternatives, gaps, and revision chain. The server SHALL hash the stored document and ignore caller hashes and digests. The manifest SHALL carry the URL-sorted deduplicated union of report-level and claim-level sources, be sealed at rest when encryption is enabled, and be bounded in claim, source, metadata, attribution, and support-span size. A receipt SHALL require knowledge-base storage; disk-only ingest SHALL error. _Check:_ G1.

**REQ-103 — Local Embedding Execution**
Knowledge-base and passage retrieval SHALL be performed with an embedding model that executes within the server instance, and content submitted for embedding SHALL NOT be transmitted to a third party. The model reference SHALL be configurable so an alternative model can be selected without a specification change. WHEN no model is available, retrieval SHALL degrade with a remediation message and SHALL NOT prevent non-knowledge-base operation. Changing the configured model SHALL reconcile stored content per REQ-082. The active model name and availability SHALL be reported per REQ-060c. _Check:_ G1.

### 4.10 Deployment and Updates

**REQ-042 — Source Distribution**
Users SHALL be able to obtain the server from a public source repository, and a
clone SHALL update by applying repository updates to the local copy. An
installed package SHALL update through the published package (REQ-091). The
distributed repository SHALL NOT contain user configuration layers, stored
research content, or accumulated quota state. _Check:_ G1.

**REQ-043 — Update Preservation**
Applying an update to the server SHALL NOT remove, reset, or overwrite
user-owned state: the user configuration layer (REQ-010), indexed
knowledge base content (REQ-067), and accumulated quota state (REQ-033).
The server SHALL operate on preserved user state after an update without
requiring reconfiguration. _Check:_ G1.

**REQ-105 — User Configuration Layer Migration**
WHEN a release advances the configuration schema, the server SHALL detect entries in the user configuration layer that no longer match the current schema and SHALL report the drift without modifying user state. The server SHALL provide an opt-in operation that migrates the user layer in place. Before writing, the operation SHALL preserve a recoverable backup of the exact bytes it read; the write SHALL be atomic; and entries the current schema does not recognize SHALL be retained rather than discarded. The operation SHALL report the changes it applied. WHEN the user configuration enables automatic migration, the server SHALL apply the registered migrations at startup with the same backup, atomicity, and retention guarantees. _Check:_ G1.

**REQ-146 — User-Configuration Migration Preview and Ordering**
The `reload_config` tool SHALL accept optional dry-run and migrate booleans, and SHALL reject a dry run that supplies neither migration nor a patch before any write. A dry run SHALL validate and report planned user-layer changes, per-path before and after values, the layer path, validation status, and that no backup was taken, without writing, reloading, or mutating provider state. WHEN a migration or patch is applied, the tool SHALL validate the merged configuration and run provider activation preflight before taking one backup of the exact bytes read and writing once; a failure SHALL restore the previous bytes and active configuration. _Check:_ G1.

**REQ-148 — Backup Inventory Reporting**
State health SHALL report backup count, total bytes, location, and oldest and newest timestamps for configuration-layer and knowledge-base backups without deleting or modifying any backup. Missing or unreadable backup directories SHALL yield zero counts without failing a tool response, and symlinks SHALL be skipped. The inventory SHALL expose at most ten backup names per location and SHALL NOT include backup contents or secrets. _Check:_ G1.

**REQ-147 — Shipped Configuration Compatibility Gate**
A build gate SHALL compare the shipped configuration with the previous release tag, reporting changed scalar and array defaults informationally and failing when a removed leaf is not covered by a registered removal migration or rename. The gate SHALL fail when `config_version` changes without a change to the migration module and at least one upgrade fixture, SHALL support comparing against an explicit git ref and a report mode, and SHALL NOT write files or modify git state. _Check:_ G3.

**REQ-142a — Effective Configuration Provenance**
The server SHALL track user-layer array replacements by full dot path and report them in a bounded notice. The server SHALL report effective user overrides with path, source, effective value, shipped value, and whether they mask a changed default; the report SHALL redact credential-like path segments, scrub home and repository paths, and cap the exposed list at 50 with a truncated count. `inspect_providers` action `spec` SHALL expose the bounded override report, and state health SHALL report counts and at most 20 override paths without values. _Check:_ G1.

**REQ-142 — User Override Shadow Diagnostics**
The server SHALL retain a baseline of the shipped configuration defaults keyed by the resolved settings path, storing only hashes and enforcing owner-only permissions. WHEN an update changes a shipped default, the server SHALL report the changed path, a bounded redacted summary, and whether a user-layer override masks it; the report SHALL live only for the process and the next load SHALL be quiet. State health SHALL cap reported changes and emit a bounded notice naming masked paths and remediation, and the baseline record SHALL survive an update without storing raw values. _Check:_ G1.

**REQ-111 — State health and migration notice**
`inspect_providers` `spec` SHALL report state health covering drift, migrations, KB capabilities, format, marker, lock, and updates. WHEN user-state drift, a locked store, or another notice exists, each successful response SHALL carry a top-level `notices` array naming each condition and remediation, omitted only when none exists and never altering fields. A locked store SHALL emit an action-required `kb_store_locked` notice. Startup diagnostics SHALL carry every notice; initialization instructions SHALL carry format, corrupt-store, probe, and missing-key locks; later locks SHALL appear on successful responses. Merged notices SHALL order action-required first, deduplicate by code, and cap at five. State health SHALL be local, network-free, and never expose secrets or user content. _Check:_ G1.

**REQ-111a — Operational call record and session summary**
Every tool invocation and every outbound provider attempt SHALL be recorded in the server's diagnostic stream or a size-bounded owner-readable log, unless disabled by configuration. Each record SHALL carry the tool or provider name, the outcome status, and the elapsed time, and SHALL NOT contain the caller's query, retrieved content, or credentials. A file sink SHALL be owner-readable only and SHALL rotate at a configured size. WHEN a provider is cooling down, every successful tool response SHALL include a bounded notice naming the provider and the remaining cooldown. The `inspect_providers` spec action SHALL report a session summary with per-provider call, error, latency, cooldown, and circuit state. A logging failure SHALL NOT fail the triggering operation. _Check:_ G1.

**REQ-111b — Provider pool and attempt diagnostics**
`inspect_providers` SHALL expose a pool action reporting each provider's circuit state, cooldown remaining, recent success rate, p95 latency, and key-pool entries with masked identifiers. It SHALL expose a probe action that runs a live, quota-consuming health check and records an audit entry, and a reset action that clears circuit state. Each outbound provider attempt SHALL produce one call record naming the provider, outcome, and elapsed time, so a forced outage is diagnosable from the log alone. The server SHALL support an offline replay of committed provider-route fixtures that scores authoritative hits, canonical duplicates, freshness, and latency. _Check:_ G1.

**REQ-112 — Update availability check**
The server SHALL support an opt-in update check comparing its build version with the latest published package version. WHEN enabled, the server SHALL perform the check without blocking tool responses and SHALL cache the result for a bounded interval. The check SHALL report available, current, or unavailable, and a failed check SHALL NOT affect server operation. The server SHALL report the result through the state-health record and SHALL NOT download, install, or apply an update. The check SHALL require explicit user configuration to run. _Check:_ G1.

**REQ-113 — Startup with an invalid user layer**
WHEN the merged user configuration fails validation, the server SHALL start with a safe fallback of the shipped defaults plus any valid stricter safety settings, SHALL leave the user layer unchanged, and SHALL report the validation failure and preserved safety settings through state health. The server SHALL NOT silently discard the user layer or write to it. A subsequent successful `reload_config` SHALL activate a corrected user layer. _Check:_ G1.

**REQ-091 — Registry-Published Distribution**
The build SHALL publish the server package to the npm registry and SHALL register the server with the official MCP registry. The version declared in the server registration SHALL equal the published package version exactly, and the registration SHALL reference the published package over the stdio transport. _Check:_ G1, G3.

### 4.11 Security and Content Safety

**REQ-096 — Security Model Completeness**
The specification SHALL document a security model that names the trust boundary, the principal threat actors, and a mapping of the OWASP Top 10:2025 and OWASP LLM Top 10:2025 categories to controlling requirements or named residual risks. The validation gate SHALL fail when a category is unmapped or a security requirement is not traceable to a gate. The security model SHALL be updated whenever a security requirement changes. _Check:_ G3.

**REQ-097 — Content Policy**
When the server retrieves content from an external source and the content policy is enabled, the tool SHALL assess the content against the policy before storing it in the knowledge base. Content the policy flags SHALL NOT be stored, and the response SHALL report the flag with a code that distinguishes the policy decision from a fetch failure. The policy SHALL support a strictest mode in which flagged content is refused to the caller, and SHALL support a mode in which assessment is disabled. Assessment outcomes SHALL be recorded in the audit trail. The policy SHALL consult an external assessment service when configured, and SHALL apply its built-in assessment when the external service is unavailable. _Check:_ G0, G1.

**REQ-145 — Safety-Sensitive Configuration Fallback**
WHEN the merged user configuration fails validation, the server SHALL build a conservative fallback from the shipped defaults over the valid safety subset of the user layer: a stricter content-policy mode, the lowest valid content-policy threshold, valid pattern categories, and valid source-quality blocklist entries. Malformed safety values SHALL be ignored, private-network fetching SHALL NOT be enabled by fallback, and a fallback candidate that still fails validation SHALL revert to shipped defaults alone. State health SHALL report the preserved safety keys without raw values. _Check:_ G1.

**REQ-098 — Audit Trail**
The server SHALL record security-relevant events — refused network targets, content-policy flags, configuration reloads, knowledge-base encryption transitions, key-material operations, and quota exhaustion — in a persistent audit trail that survives restarts. Audit entries SHALL be time-stamped, append-only, and stored with owner-only permissions. The audit trail SHALL NOT contain secret material or full retrieved content. When the audit trail cannot be written, the triggering operation SHALL proceed without relying on it. _Check:_ G1.

**REQ-099 — Key-Material Confinement**
Operations that create, back up, or read key material through the tool surface SHALL confine file access to a directory designated by the configuration. A requested path outside the designated directory SHALL be refused with an error identifying the confinement. The designated directory SHALL be created with owner-only permissions when absent. _Check:_ G1.

**REQ-100 — State-File Hardening**
Persisted server state SHALL be stored with owner-only file permissions in a directory with owner-only permissions. When reading persisted state, the server SHALL validate the structure and numeric bounds of every value before use, and SHALL discard and reset state that fails validation. The server SHALL refuse to read or write state in a directory it does not own. _Check:_ G1.

**REQ-101 — Dependency Vulnerability Gate**
The build process SHALL run a dependency-vulnerability check against the locked dependency set as a mandatory gate, and SHALL fail the build when the check reports vulnerabilities above the declared severity threshold. _Check:_ G3.

**REQ-102 — Exceptional-Condition Hygiene**
Tool error responses SHALL NOT expose stack traces, internal file paths, or environment configuration. When an operation fails on malformed external data, the error SHALL describe the failure generically and SHALL NOT include the malformed payload. _Check:_ G1.

**REQ-138 — Untrusted-content provenance marker**
Every tool response that carries externally retrieved text SHALL include a top-level marker naming that text as untrusted external content that the caller SHALL treat as data rather than instructions. The marker SHALL be additive: it SHALL NOT alter any retrieved body's bytes, rename or remove an existing field, or change a value's type. The marker SHALL appear in the response the caller reads and SHALL survive compact output. A response that carries no retrieved text SHALL omit it. _Check:_ G1.

---

## §5 Build Process

### 5.1 Language and Runtime

- Language: TypeScript (Node.js 24+)
- MCP SDK: `@modelcontextprotocol/sdk` (stdio transport)
- Validation: `zod` (peer dependency of MCP SDK)
- HTTP: `undici` (built into Node.js 20+)
- HTML parsing: `htmlparser2` with `css-select` and `domutils` (for DuckDuckGo scraping)
- Distribution: a public source repository (currently hosted at git.gay) and a published package (REQ-091). A clone runs locally with `tsx src/index.ts` and updates by repository fetch; an installed package runs its `infobroker` binary and updates by package upgrade. Secret material is provided at runtime via environment variables (REQ-011).

### 5.2 Layered Architecture

```
Layer 3: Tools                 search_web, fetch_page, verify_claims, get_citations,
                               inspect_providers, manage_kb, reload_config

Layer 2: Provider Backends     duckduckgo, wiby, searxng,
                               wikipedia, wiktionary, wikiquote, wikisource,
                               wikidata, openstreetmap,
                               semantic_scholar, arxiv, stack_exchange,
                               github, jina, internet_archive, tavily,
                               openalex, europe_pmc, crossref, openaire, doaj,
                               opencitations, hacker_news, gdelt, sec_edgar,
                               world_bank, open_library, clinical_trials

Layer 1.5: Knowledge Base      Chunking, embedding generation, vector store,
                               auto-indexing hooks, collection scoping, expiry

`native_fetch` (content fallback) is implemented inline in the `fetch_page`
tool handler rather than as a standalone provider file; it has no health
check or rate limiting.

Layer 1: MCP Skeleton          @modelcontextprotocol/sdk, zod schemas,
                               stdio transport, JSON-RPC handler
```

### 5.3 Provider Plugin Interface

Every provider implements:
```typescript
interface Provider {
  slug: string;
  tier: 'builtin' | 'free_http' | 'self_hosted_http' | 'keyed_http' | 'generic_http';
  capabilities: string[];
  health(): Promise<{ status: string; avgLatencyMs: number }>;
  search(query: string, options?: SearchOptions): Promise<SearchResult[]>;
  fetchPage?(url: string): Promise<string>;
  suggest?(query: string): Promise<string[]>;
  lookupDoi?(doi: string): Promise<DoiRecord | null>;
}
```

Terminology tier names map to interface `tier` values: Built-in → `builtin`,
Free HTTP → `free_http`, Self-hosted HTTP → `self_hosted_http`, Keyed HTTP →
`keyed_http`, Generic HTTP → `generic_http`. A generic HTTP provider is not a
distinct module per provider: every generic provider is a configuration
instance resolved through the registration mapping (REQ-070) to a single
shared implementation, so adding one requires no provider-module source
change (REQ-014). A provider module's `health()` reports connectivity status as
a plain string from the same vocabulary (`active`, `degraded`, `inactive`); the
provider status reported by the `inspect_providers` tool (REQ-013) is the
assessed state, which additionally includes `exhausted`. Rate limits are not an
interface member: each provider's limits are configuration
(`ProviderConfig.rate_limit`) enforced by the shared throttle (REQ-030).
Capability tokens name the functions a provider serves and match the configured
token vocabulary (§7.1) plus `web_search`, `suggest`, `content_fetch`, and
`citation`; they
are declarative metadata read by configuration validation and provider
reporting, not a routing table. Dispatch is keyed by task type and comes from
the `dispatch` configuration (§7.2): a provider serves a task type when the
chain names it, not because of a capability token.

### 5.4 Build Phases

1. **MCP Skeleton**: stdio transport, tool registration, config loader, env var reader.
2. **Zero-Config Providers**: DuckDuckGo and Wiby (HTML scraping) plus the keyless HTTP providers (Jina Reader, Wikipedia, Wiktionary, Wikidata, OpenStreetMap, Internet Archive, arXiv, OpenAlex, Europe PMC, Crossref, Hacker News, GDELT, SEC EDGAR, World Bank).
3. **Free HTTP & Keyed Providers** (optional): Semantic Scholar, Stack Exchange, GitHub (free tiers; see §A.3); Tavily (API key required; see §A.4). Generic HTTP provider support (REQ-014): the shared generic-http implementation parameterized by configuration.
4. **Tools**: Wire providers to tool handlers. Implement fallback chains, rate limiting, quota tracking, normalization.
5. **Corroboration Engine**: Multi-pass search loop with cross-reference, refinement, and confidence scoring.
6. **Client Artifacts**: Generate `search-preferences.md`, skill files, README.
7. **Auth Reference Generation**: Read `config.json` for `auth_env`/`url_env` fields; generate `skills/infobroker/references/provider-auth.md` with the provider-to-auth mapping.
8. **Verification**: G0 MCP conformance, G1 mock provider tests, G2 live smoke tests (key-gated).
9. **Knowledge Base**: Embedding model loader (REQ-103), vector store initialization, chunking pipeline, auto-indexing hooks wired to `search_web`, `fetch_page`, and `verify_claims`, the `manage_kb` MCP tool, content expiry maintenance loop.

### 5.5 Corroboration Quality (Single Phase)

Infobroker has a single
construction quality phase: tool schemas are author-declared and verified against
the MCP specification at build time. Provider backends are tested with mock
responses. The corroboration loop validates against:
- Every tool has a zod schema and a registered handler
- Every provider implements the Provider interface
- Fallback chains have at least one active provider
- `verify_claims` exits within max_iterations

---

## §6 Runtime Conventions

### 6.1 Tool Naming

All tools use `snake_case`. Tool names are domain terminology: `search_web`,
`fetch_page`, `verify_claims`, `get_citations`, `inspect_providers`, `manage_kb`, `reload_config`. These logical
names are registered with the MCP client under an `infobroker_` prefix
(e.g. `infobroker_search_web`).

### 6.2 Output Format

Tool responses are JSON with this envelope:
```json
{
  "status": "ok",
  "provider": "wikipedia",
  "results": [...],
  "meta": {
    "query_time_ms": 234,
    "fallback_used": false,
    "quota_remaining": 950
  }
}
```

### 6.3 Provider API Conventions

| Provider | Endpoint Base | Notes |
|----------|-------------|-------|
| DuckDuckGo | `https://html.duckduckgo.com/html/` | HTML scraping, 3s minimum interval |
| Wikipedia | `https://en.wikipedia.org/w/api.php` | `action=query&format=json` |
| Wiktionary | `https://en.wiktionary.org/w/api.php` | Same API as Wikipedia |
| Wikiquote | `https://en.wikiquote.org/w/api.php` | MediaWiki search over quotation pages; selection/arrangement CC BY-SA, individual quotations may be copyrighted |
| Wikisource | `https://en.wikisource.org/w/api.php` | MediaWiki search over primary texts; public domain or free licence per work |
| Wikidata | `https://www.wikidata.org/w/api.php` | `action=wbsearchentities` + `action=wbgetentities` |
| OpenStreetMap | `https://nominatim.openstreetmap.org/search` | 1 req/sec, User-Agent required |
| Jina Reader | `https://r.jina.ai/` | Append URL to path, returns Markdown |
| Internet Archive | `https://archive.org/wayback/available` | Check availability, then fetch |
| Semantic Scholar | `https://api.semanticscholar.org/graph/v1/` | Shared pool 1,000 RPS unauth; 1 RPS dedicated with key |
| arXiv | `https://export.arxiv.org/api/query` | 1 call/3 sec |
| Stack Exchange | `https://api.stackexchange.com/2.3/` | 300/day unauth, 10,000/day keyed |
| GitHub | `https://api.github.com/search/code` | 60/hr unauth, 5,000/hr token |
| SearXNG | User-configured (`/search?format=json`) | Requires Docker, JSON format must be enabled |
| Wiby | `https://wiby.me/` | HTML scraping, curated small-web directory |
| Tavily | `https://api.tavily.com/search` | 1,000/mo free credits |
| OpenAlex | `https://api.openalex.org/works` | Keyless academic, 250M+ works |
| Europe PMC | `https://www.ebi.ac.uk/europepmc/webservices/rest/search` | Biomedical literature |
| Crossref | `https://api.crossref.org/works` | Keyless DOI metadata and reference records |
| OpenAIRE | `https://api.openaire.eu/graph/v4/research-products` | Keyless research graph, publications and datasets |
| DOAJ | `https://doaj.org/api/v4/search/articles` | Keyless open-access journal articles |
| OpenCitations | `https://api.opencitations.net/index/v2` | Keyless citation graph; `/citations/{id}` and `/references/{id}` for a DOI PID |
| Open Library | `https://openlibrary.org/search.json` | Keyless book search; metadata only, low-volume identified requests |
| ClinicalTrials.gov | `https://clinicaltrials.gov/api/v2/studies` | Keyless trial-registry search; summary records only |
| Hacker News | `https://hn.algolia.com/api/v1/` | Story search via Algolia |
| GDELT | `https://api.gdeltproject.org/api/v2/doc/doc` | Global news, artlist mode |
| SEC EDGAR | `https://efts.sec.gov/LATEST/search-index` | Full-text filings search |
| World Bank | `https://api.worldbank.org/v2/country/{iso3}/indicator/{id}` | Economic indicator series, with document search as fallback |

### 6.4 Jina Reader
Append the target URL to `https://r.jina.ai/`. Example:
`https://r.jina.ai/https://example.com/article`. A deployment MAY point the
renderer at a self-hosted Jina-compatible reader with `INFOBROKER_JINA_URL`; the
value is normalized to a trailing slash and the default above is unchanged. Jina
returns the page content
rendered as Markdown and is the primary renderer in the shipped `content_fetch`
chain. When it is slow, the chain hedges to the next renderer after the grace
window; when it returns 429 or another error, or serves an anti-bot challenge
page, the tool falls through to the next renderer instead of returning the
challenge (REQ-021, REQ-021f). The shipped fallback is a native HTTP GET with
HTML-to-text extraction.

---

## §7 Provider Selection Dispatch

### 7.1 Task Types

| Task type | Description | Key metric |
|-----------|-------------|-----------|
| `general_web` | Broad topic search | Relevance, diversity |
| `small_web` | Non-commercial, blogs, personal sites | Unique content |
| `encyclopedia` | Factual, encyclopedic information | Authoritativeness |
| `definition` | Word definitions, etymology, translations | Structure |
| `structured_fact` | Dates, statistics, identifiers; a measurable attribute such as attendance or a percentage | Precision |
| `financial` | Filings, market data, economic indicators | Currency, filing precision |
| `location` | Geocoding, place lookup | Accuracy |
| `academic` | Papers, citations, authors | Scholarly authority |
| `books` | Books, editions, authors, ISBNs | Catalog accuracy |
| `clinical_trials` | Clinical trials, recruiting studies, registry records | Registry currency |
| `quotations` | Quotations, who-said lookups, sourced quotes | Attribution |
| `primary_text` | Primary texts, historical documents, speeches, statutes | Text fidelity |
| `code` | Code snippets, technical Q&A | Correctness |
| `news` | Recent events, current affairs | Recency |
| `archive` | Historical web pages, past versions | Historical range |
| `semantic` | "Find things like X", conceptual search | Embedding similarity |
| `synthesis` | Synthesized answer with citations | Factual density |
| `privacy_critical` | Must not leak query to third party | Data sovereignty |
| `content_fetch` | Fetch and render a URL's content (renderer dispatch for `fetch_page`; not used by `search_web` auto-selection) | Fidelity |

Task-type classification MAY consider semantic similarity between the query and each type's prototype, not only literal keyword presence (REQ-020a). Classification SHALL keep the `general_web` chain when no type clears the confidence floor (REQ-020a).

### 7.2 Dispatch Table

| Task type | Primary | Fallback 1 | Fallback 2 | Fallback 3 | Fallback 4 |
|-----------|---------|-----------|-----------|-----------|-----------|
| `general_web` | searxng (if configured) | duckduckgo | wiby | — | — |
| `small_web` | wiby | duckduckgo | — | — | — |
| `encyclopedia` | wikipedia | duckduckgo | — | — | — |
| `definition` | wiktionary | duckduckgo | — | — | — |
| `structured_fact` | wikidata | wikipedia | duckduckgo | — | — |
| `financial` | sec_edgar | world_bank | duckduckgo | — | — |
| `location` | openstreetmap | wikipedia | duckduckgo | — | — |
| `academic` | semantic_scholar | arxiv | openalex | europe_pmc | crossref, openaire, doaj |
| `books` | open_library | duckduckgo | — | — | — |
| `clinical_trials` | clinical_trials | duckduckgo | — | — | — |
| `quotations` | wikiquote | duckduckgo | — | — | — |
| `primary_text` | wikisource | duckduckgo | — | — | — |
| `code` | stack_exchange | github | duckduckgo | — | — |
| `news` | searxng (if configured) | duckduckgo | gdelt | hacker_news | — |
| `archive` | internet_archive | duckduckgo | — | — | — |
| `semantic` | duckduckgo | — | — | — | — |
| `synthesis` | tavily (if keyed) | duckduckgo | — | — | — |
| `privacy_critical` | searxng (if configured) | duckduckgo | — | — | — |
| `content_fetch` | jina | native_fetch | — | — | — |

The top-level `reserve` configuration list is a reserve tier appended behind
the selected chain when its primary is quota-warned (REQ-020a, REQ-034).

### 7.3 Provider Deprioritization

`search_web` auto-selection SHALL consider current quota remaining when
selecting. A provider at >80% usage is demoted in the dispatch chain ordering
per REQ-020a and REQ-034. A provider at 100% is removed from selection until
reset.

A provider in rate-limit cooldown (REQ-038) is excluded from fallback selection
until its cooldown expires, without affecting its quota counters.

### 7.4 Priority Routing

The `search_web` `priority` parameter (REQ-020c) overrides the task-type
chain with an intent-first selection:

| Priority | Routing behavior |
|----------|------------------|
| `privacy` | Use the `privacy_critical` chain (SearXNG if configured, DuckDuckGo); fall back to the task chain if empty |
| `free_only` | Exclude `keyed_http` and `self_hosted_http` providers from the selected chain |
| `speed` | Order the selected chain by lowest recent average latency; providers with no recorded latency retain configuration priority order |
| `quality` | Use the default task-type dispatch chain, fusing its leading providers when quality fusion is enabled (REQ-139) |

An explicit `provider` parameter takes precedence over priority routing.

The same parameter on `verify_claims` (REQ-026i) routes the corroboration pool
instead, and never replaces a caller-supplied provider list: `privacy`
restricts the list to providers that do not forward queries to third parties,
`quality` orders it by configured provider priority, `speed` orders it by
recorded response latency and ranks a provider with no measurement after
measured providers in its configured priority order, `free_only` excludes the
keyed and self-hosted tiers, and a list that satisfies no intent is used
unchanged.

---

## §8 Corroboration Loop

### 8.1 Algorithm

```
function corroborate(query=None, claims=None, max_iterations=3, confidence_threshold=0.8, providers=[...], priority=None):
  findings = {}
  // REQ-026 / REQ-026g: seed one finding per caller claim. A claim list is
  // seeded verbatim (never split); a query is split heuristically. Sources are
  // attributed to these claims; page titles never become findings.
  caller_claims = claims if claims else extract_claims(query)
  duplicate_claims = 0
  for i, claim in caller_claims:
    if findings[claim]:
      findings[claim].claim_indices.append(i)  // all indices, not just the first
      duplicate_claims += 1
      continue
    findings[claim] = { claim, topic: claim, claim_index: i,
                        claim_indices: [i], confidence: 0.1,
                        verdict: "unverified", verdict_reason: "pending reconciliation",
                        sources: [] }
  distinct_claims = unique(caller_claims)  // a collapsed claim is searched once
  iteration = 0

  // Phase 0: Knowledge-base recall (REQ-026e) — prior findings reconcile as
  // corroborating sources; never blocks external search.
  kb_results = kb_recall(query)
  reconcile_claims(findings, kb_results)

  while iteration < max_iterations:
    // Phase 1: Broad search across the first-pass provider cap (up to
    // first_pass_max_providers providers, default 5, highest priority first;
    // up to first_pass_max_results results each, default 5). Batches stop
    // early once the confidence bar is met; the full pool serves Phase 3.
    first_pass_providers = top_n_by_priority(providers, first_pass_max_providers)
    raw_results = parallel_search(distinct_claims if claims else query, first_pass_providers)
    // Attribute each result to its closest seeded claim (claim_seeded=true).
    // REQ-026h: every attributed source records a support span when one can be
    // located and the source claim's modality; neither changes the score.
    reconcile_claims(findings, raw_results, claim_seeded=true)

    // Phase 2: Re-evaluate each claim's attributed sources for agreement.
    grouped = group_by_topic(findings)
    for (topic, claims_set) in grouped:
      agree, disagree, gaps = reconcile(claims_set)

      if agree.length >= 2 and compute_confidence(agree) >= confidence_threshold
         and has_external(agree):  // REQ-026e: never KB-only
        findings[topic] = {
          confidence: compute_confidence(agree),
          sources: agree.slice(0, 3).map(source_info),  // REQ-026: report at most three
          verdict: "confirmed",
          verdict_reason: "agreeing sources meet the confidence threshold"
        }
      else if disagree.length > 0:
        findings[topic] = {
          // The dominant perspective's confidence, floored at 0.1. It can be
          // high (0.9/1.0 rung) even though the finding is contested.
          confidence: max(compute_confidence(dominant_cluster), 0.1),
          sources: disagree.slice(0, 3).map(source_info),
          verdict: "contested",
          verdict_reason: "sources express conflicting propositions",
          perspectives: map_variants(disagree)
        }
      else:
        gaps.push(topic)

    // Phase 3: Refinement — search specifically for gap topics
    if gaps.length == 0 || confidence_threshold_met(findings, confidence_threshold):
      break

    for gap in gaps:
      refined_query = derive_query(gap, findings)
      more_results = search(refined_query, best_provider_for(gap))
      add_to_claims(more_results)

    iteration++

  return {
    findings: [{topic, claim, confidence, verdict, verdict_reason, sources, perspectives?}],
    // green: sourced findings at or above the effective threshold;
    // yellow: sourced findings in [0.5, threshold);
    // red: sourced findings below 0.5. A finding with no attributed source is
    // omitted from the map entirely — it is a gap, not a red result, and it
    // remains in `findings` as unverified.
    agreement_map: {green: [...], yellow: [...], red: [...]},
    synthesis: summary(findings),
    iteration_count: iteration,
    providers_used: [...],
    total_sources: count_total_sources(findings)
  }
```

### 8.2 Confidence Scoring

| Sources agreeing | Independence base | Rating |
|-----------------|-----------|--------|
| 0 | 0.0 | Unverified |
| 1 | 0.3 | Single source |
| 2 (independent) | 0.7 | Corroborated |
| 3+ (independent) | 0.9 | Well-corroborated |
| 5+ (independent) | 1.0 | Established |

The reported confidence applies the two adjustments below to this base; the
Rating name describes the base rung, not the reported number.

The default `confidence_threshold` of 0.8 therefore gates `green` on the 0.9
rung (three or more independent sources) before the adjustments are applied;
the 0.7 rung (two independent sources) reports as `yellow`. Confirmation
follows the same bar: a finding is `confirmed` only when its reported
confidence meets the effective `confidence_threshold` and at least one agreeing
source comes from outside the knowledge base (REQ-026e). A finding that misses
either condition keeps its computed confidence and reports `unverified`; the
Rating column above names a confidence rung, not the verdict.

Source authority (REQ-026a) adjusts the base rather than multiplying it:
`reported = base × (1 − 0.25 × (1 − mean family weight))`, where the mean is
taken over one weight per source family and a family holding any unrecognized
source type contributes the `unknown` weight (0.6 by default), and a family
whose types are all recognized contributes its highest weight. The `0.25` is a
code constant, not a configuration key. Because the adjustment is bounded, the
0.9 rung still clears the shipped threshold before the freshness multiplier at
the lowest shipped authority weight (`0.9 × 0.9 = 0.81`); the freshness multiplier
from REQ-026k applies on top and can move a fully unknown-weighted rung below
the bar, so authority alone orders findings within a rung. A finding backed only
by generic web pages therefore scores below one backed by scholarly or
encyclopedia sources at the same source count.

Freshness applies only when the request is recency-sensitive: its text
classifies as news or names a recent time window. Each family's authority
weight is then multiplied by a bounded factor between 0.75 and 1 derived from
the source's age relative to the request time (half-life 72 hours by default),
so staleness lowers confidence without removing a source; undated sources take
no penalty. The finding reports `freshness_applied`, and each dated source
reports `source_age_days` and `freshness_multiplier`. A request that is not
recency-sensitive is unchanged, so a historical source keeps the confidence
its authority weight gives it.

When every supporting source is secondary or aggregated — `web_search`, `news`,
`semantic`, or `synthesis`, with no original-source attribution — the reported
confidence is additionally capped at `corroboration.calibration.secondary_only_cap`
(REQ-123, default `0.7`). That cap is why generic web sources alone cannot
confirm a finding at the default threshold; the cap is disableable and its value
is configurable.

At the shipped defaults this derives: one `web_search` source `0.2775`; two web
families `0.6475` (`yellow`); three web families `0.9 × 0.925 = 0.8325`, capped
to `0.7` (`yellow`); two families `web_search` plus `encyclopedia` `0.67375`;
three families `web_search`, `encyclopedia`, and `academic` `0.8775` (`green`);
and no attributed source `0.0`.

A zero-source finding reports the ladder's row 0 (`0.0`) once reconciliation
runs; a seeded finding that no source ever corroborates keeps its `0.1`
placeholder until then. A one-source finding takes the adjusted single-source
rung. Contested findings carry the dominant perspective's confidence, floored at
`0.1` (§8.1), so the number can reach the upper rungs while the verdict stays
`contested`.

Independence: sources are counted in source families (REQ-121). Sources that
share a canonical URL, republish the same text with enough substance for the
comparison to be evidence of republication, or sit on one registrable domain
(e.g. wikipedia.org and britannica.com are independent; two pages on
wikipedia.org, or two subdomains of the same registrable domain, are not) are
one family. Substantially-same-text comparison uses
`corroboration.family_similarity_threshold`, and each finding reports its
family count. The ladder above counts families, not hosts, so republished wire
copy and mirrors do not raise a finding's tier. Because the comparison divides
by the larger text, a genuine republication seen only through a short excerpt
can split into two families; measured, a 43-word article and a 14-word excerpt
of it with the same headline score `0.3721` and split, so two `web_search`
results that split into two families report `0.6475` instead of `0.2775`. The
similarity threshold at
which claims are grouped into an agreement cluster
is configurable via `corroboration.similarity_threshold`. Agreement grouping is
semantic — paraphrased claims join the same cluster — while an explicit conflict
check keeps contradictory claims in separate perspectives so the `contested`
verdict is preserved (REQ-026f).

### 8.3 Iteration Limits

- `max_iterations` defaults to 3, capped at 10.
- Max total HTTP calls per `verify_claims` invocation: 15. A slot is reserved
  before dispatch, and every dispatched attempt consumes one call whether it
  succeeds or fails.
- `first_pass_max_providers` (default 5) bounds how many providers participate
  in the Phase-1 broad pass; the pass runs in concurrency-limited batches and
  stops early once every finding clears the confidence bar. The remaining
  pool is used for gap refinement.
- `first_pass_max_results` (default 5) bounds results fetched per provider in Phase 1.
- Gap-refinement queries run concurrently within the remaining HTTP-call budget.
- Knowledge-base recall is governed by the configurable `corroboration.kb_recall` setting.
- If either limit is reached, return partial findings with `corroboration: "partial"` flag.

---

## §9 Verification

### 9.1 G0 — MCP Conformance

- `initialize` handshake produces valid `InitializeResult`
- `tools/list` returns all registered tools with correct `inputSchema`
- `tools/call` with valid params returns a non-error response (smoke test with mocked providers)
- Invalid params produce `isError: true` with error taxonomy compliant message
- `initialize` negotiates a protocol version from the SDK's supported set

### 9.2 G1 — Integration Tests

- Each provider backend tested with mock HTTP responses (real responses recorded once, replayed in CI). Recorded fixtures are refreshed on a documented cadence so selector and format drift is caught before it reaches production. The cadence is 90 days, recorded per fixture in `test-fixtures/fixtures-meta.json`, and reported by `scripts/check-fixture-freshness.ts` (run by the push pipeline, not the deterministic gate suite).
- Fallback chain: mock provider A fails → provider B called → results from B returned
- Hedged dispatch: mock a fast primary → verify only the primary is called; mock a slow primary plus a fast fallback → verify the fallback serves and only after the hedge window
- Fallback depth: configure `output.fallback_depth` → verify a sequential dispatch chain (`search_web`) dispatches at most that many providers before reporting `all_providers_exhausted`; `get_citations` aggregates the full academic chain regardless of this cap (REQ-027a)
- Renderer hedge: mock a slow `jina` plus a fast `native_fetch` → verify `native_fetch` serves only after the hedge window; mock a marginally-slow `jina` → verify `jina` still serves within the grace period
- Redirect hops: configure `output.max_redirect_hops` → verify `fetch_page` follows at most that many redirect hops, re-applying the guard each hop
- SSRF resolution: mock a hostname resolving to a loopback, private, or metadata address → verify `fetch_page` refuses the fetch with the safety-refusal code; mock a DNS failure → verify the fetch is refused (REQ-021a)
- Content policy: retrieve content the policy flags → verify it is not stored in the knowledge base and the response reports the policy code distinct from a fetch failure; in the strictest mode verify the flagged content is refused to the caller (REQ-097)
- Audit trail: perform a security-relevant event (refused target, config reload, key operation, quota exhaustion) → verify the audit file gains an owner-only, append-only entry containing no secret material (REQ-098)
- Key confinement: request a key operation with a path outside the keys directory → verify the operation is refused with a confinement error (REQ-099)
- Keys directory: point the configured keys directory at an absent path → verify the directory is created with owner-only permissions (REQ-099)
- State validation: write a poisoned quota state file → verify the server resets state and continues rather than trusting the invalid values (REQ-100)
- State ownership: point the state directory at one owned by another user → verify the server refuses to read or write persisted state there and continues with reset state (REQ-100)
- Error hygiene: force an internal error → verify the tool response contains no stack trace or absolute filesystem path (REQ-102)
- Rate limiting: mock clock, verify throttling enforces interval
- Quota tracking: mock exhausted provider → verify fallback skip
- Rate-limit cooldown: mock a provider returning a rate-limit or anti-bot response → verify it is skipped without a new outbound call on the following request within the cooldown window, and its quota counters are unchanged (REQ-038); the following successful response carries a bounded cooldown notice naming the provider (REQ-111a)
- Provider pool action: cool a provider down → verify `pool` reports its open circuit and cooldown, `reset` clears it, and the response names no credential (REQ-111b)
- Provider-route replay: run `scripts/benchmarks/provider-route.ts` over its fixture → verify authoritative hits, duplicates, freshness, and latency are scored (REQ-111b)
- Quality fusion: request the quality intent with two stub providers that agree on one document → verify it ranks first with both providers in `found_by`, and the response reports whether it met the latency ceiling (REQ-139)
- SearXNG failover: configure two instances, make the first fail → verify the second serves (REQ-011)
- Circuit escalation: mock a provider returning 429 twice across its half-open probes → verify its bench grows through the configured ladder (REQ-038a)
- Panic dispatch: put every provider in cooldown, then search → verify one panic provider is probed and the response names every attempt (REQ-038a)
- Cross-task fallback: mock every provider in a non-`general_web` chain failing → verify the `general_web` chain serves, without re-trying an already-attempted provider (REQ-031a)
- Hedge cancellation: race a slow primary against a fast secondary → verify the loser's request is aborted while in flight, records no failure or cooldown, and that an exhausting hedge cancels nothing (REQ-031b)
- Normalizer: input from each provider format → verify common output shape
- `verify_claims`: mock 3 providers with overlapping claims → verify agreement detection
- Batch claim verification: pass two independent claims → verify two findings in caller order with `claim_index`; pass a claim containing "and" → verify it is seeded verbatim; make one claim unsourced → verify it is returned `unverified` rather than dropped; pass duplicate claims at non-adjacent positions → verify the collapsed finding reports every input index; run a 10-claim batch against five failing providers → verify the dispatch count never exceeds `max_http_calls` (REQ-026g)
- Support span and modality: make a source snippet hedge ("reportedly") → verify the source reports `reported` with the marker, the span slices back to its text, and the verdict is unchanged (REQ-026h)
- Routing intent: pass a caller list with `priority:"privacy"` → verify only private providers from that list are called and the list is not replaced; pass `priority:"quality"` → verify the pool is ordered by provider priority (REQ-026i)
- Semantic claim reconciliation: mock two providers with paraphrased agreeing claims → verify one confirmed finding with a `verdict_reason`; mock a claim with opposed polarity or a conflicting value → verify the `contested` verdict with perspectives is preserved; mock a non-conflicting split → verify `unverified` with a `verdict_reason` and no perspectives; treat a directional word as an assertion unless a true opposite pair conflicts (REQ-026f)
- Cross-provider reconciliation: mock results where two providers return the same page at different URLs → verify the results collapse to one representative with provenance retained and distinct results preserved (REQ-020g)
- Snippet-based reconciliation: mock a reheadlined syndication carrying an identical body → verify it collapses; mock a pair whose bodies differ in an identifying figure → verify both survive; mock an identical snippet below eight tokens → verify both survive (REQ-020j)
- Rate-limit error code: mock an explicitly requested provider returning HTTP 429 → verify the error code is `rate_limited`, not `provider_unavailable` (REQ-002)
- Key-pool strategies: select sticky and drain → verify the current key is held until it becomes unavailable, while round-robin rotates every call (REQ-104)
- Key-pool benches: rate-limit the same key twice → verify its bench escalates and a success clears the escalation (REQ-104)
- Key-pool rotation: supply two credentials; mock the first returning 401 then a success → verify the rejected credential is not reused and the second serves; mock 429 → verify that credential cools down while the other remains usable (REQ-104)
- Embedding model unavailable: configure an unknown `embedding_model` → verify KB tools report degraded availability with a remediation and non-knowledge-base tools still work (REQ-103, F9)
- KB capacity: open a store larger than the heap → verify search, list, get, and stats complete under a bounded heap and the migration event is reported (REQ-108)
- Semantic passage ranking: rank a page's passages where an intent-matching passage shares no literal query words → verify it is returned above a disjoint passage (REQ-021b)
- Structured tool output: list the tool surface → verify every tool declares an output schema, and call a tool → verify `structuredContent` is the parsed envelope object (REQ-001)
- Raw fetch mode: fetch one URL with raw set → verify plain page text is returned with metadata in the structured output object; combine raw with an array, crawl, or extract → verify an invalid-input error (REQ-021j)
- Passage match quality: exercise each band with a known top score → verify strong, moderate, weak, and none; a batch's per-input metadata reports the same band (REQ-021b)
- Batch item metadata: fetch two URLs where one fails → verify each per-input metadata item names the URL, provider, status, passage count, and truncation without replacing the merged results (REQ-021k)
- Research in a batch: pass a research query and a plain query in one array → verify the research element's groups appear in its per-input metadata, the plain element's results are merged, and the batch does not fail (REQ-020i)
- Cache bypass: fetch a URL with a fresh knowledge-base copy → verify `fresh` uses the network and the copy is not served (REQ-021g)
- Error page no-store: replay a 503 error body → verify the fetch returns an error and a later fetch is not served the error page from the knowledge base (REQ-021g)
- Unknown parameters: call `search_web` with an undeclared key → verify `meta.ignored_params` names it (REQ-020d)
- Passage shape alias: fetch a page with a question → verify envelope `snippets` and per-result `passages` carry the same ranked text (REQ-021b)
- Config reload: change config → verify new provider active, old inactive
- Token footprint: call `inspect_providers` spec action → verify `tool_schema_bytes` and `median_response_bytes` are present, numeric, and consistent with live registration
- Generic provider: add a configuration-defined provider against a mock JSON endpoint → verify `search_web` returns mapped results through the dispatch chain
- Generic provider malformed config: declare a generic provider with an invalid endpoint or result mapping → verify config validation rejects it on load and reload
- Provider removal: disable a provider in the user configuration layer → verify it is skipped by dispatch and recommendations, and the disabled state survives reload and a simulated update
- Spec drift: parse all `@implements REQ-NNN` citations from `src/**/*.ts`
  and cross-reference against the REQ manifest in this specification. Report
  any REQ with zero citations (excluding §4.7 artifact REQs and REQs recorded
  in `## Spec Waivers`) as unimplemented; report any source file without
  citations as undocumented.
- KB search: mock vector store with known embeddings; query → verify results ranked by relevance
- KB retrieval consistency: ingest content across multiple calls so the vocabulary grows between calls; query for a term present only in the earliest content → verify it is returned and ranked (REQ-082)
- KB ingestion: provide text content → verify chunks created and stored
- KB non-text ingestion: ingest a PDF byte stream → verify zero chunks are stored and a later search does not return the source (REQ-060b)
- KB non-text retrieval: seed a store with a binary chunk → verify search filters it out and the sufficiency benchmark reports zero binary-content admissions (REQ-064, REQ-076b)
- KB deletion: add content then issue delete → verify correct count removed
- KB auto-indexing: execute `search_web` with mock provider → verify store received results after response
- KB collection scoping: insert content into two collections → query scoped to one → verify only scoped results returned
- KB expiry: insert content with past timestamp → trigger maintenance → verify expired content removed; verify non-expired content retained
- KB config validation: provide invalid KB config section → verify `manage_kb` search returns config error
- KB deduplication: ingest URL with content → note chunk count → re-ingest same URL → verify count unchanged, content updated
- Normalizer discard: normalize results with empty URL → verify zero results returned, max_results count preserved for downstream provider
- Config overlay: load shipped default plus user configuration layer → verify user values take precedence over shipped values
- Update preservation: apply updated shipped defaults over an existing user layer, knowledge base store, and quota file → verify all user-owned state is retained and the server operates without reconfiguration
- User config migration: supply a user configuration layer behind the shipped schema version → verify drift is reported and the layer is left unmodified; run the opt-in migrate operation → verify a recoverable backup is written, the layer is updated atomically, and unrecognized entries are retained (REQ-105)
- Config migration preview and ordering: preview a migration or patch with `dry_run` → verify changes, per-path before/after values, path, validation status, and no backup are reported with bytes and active providers unchanged; apply a patch or migration that fails validation or activation preflight → verify the file is unchanged and the previous configuration stays active (REQ-146)
- Override shadow diagnostics: simulate an update that changes a scalar and an array shipped default while the user layer overrides both → verify masked changes and a bounded `config_override_shadowed` notice are reported, the baseline stores hashes only at owner-only permissions, and the next unchanged load is quiet; a clean layer adopts the new default with no shadow notice (REQ-142)
- Effective override provenance: override a nested shipped array and scalar in the user layer → verify the array-replacement notice and effective report name the full dot path, redact credential-like segments, cap the list at 50 with a truncated count, and expose the bounded report only from `inspect_providers` spec with counts and at most 20 paths in state health (REQ-142a)
- Nested schema drift and schema artifact: write a misspelled nested key under a static section and a key inside a dynamic map → verify the static path is reported as drift without rejecting or rewriting the layer while the dynamic key is accepted, deprecated/removed paths report once, and the committed `config.schema.json` matches the shared tables under the schema gate (REQ-143)
- Configuration path resolution and containment: set a relative user-layer path, a symlink escaping into the repository tree, and a loosely permissioned key directory → verify relative resolution uses the owning file directory and reports a bounded notice, containment fails validation and startup recovery revalidates its fallback, permissions and unwritable parents report without failing startup, and state health reports scrubbed resolved paths (REQ-144)
- Safety-sensitive fallback: invalidate an unrelated setting while the user layer sets a stricter content-policy mode, lower threshold, blocklist, and patterns plus private-network fetching → verify the safe fallback preserves the stricter safety settings without enabling private networking, ignores malformed safety input, leaves the file unchanged, and reports preserved keys through state health (REQ-145)
- Configuration compatibility gate: compare the shipped configuration against the previous release tag → verify changed scalar and array defaults are informational, a removed leaf without a registered migration and a schema version bump without migration and fixture evidence fail, and the gate writes nothing (REQ-147)
- Backup inventory: create config-layer and knowledge-base backups, plus a symlinked backup → verify state health reports counts, total bytes, locations, oldest/newest, and at most ten names without following symlinks or deleting anything, and a missing directory reports zeros without failing the response (REQ-148)

### 9.3 G2 — Live Smoke Tests (Optional)

- Run against real provider endpoints
- Requires API keys for keyed providers
- Skips providers without keys (reports skipped, not failed)
- Verifies: connectivity, auth, response parsing, quota reporting

### 9.4 G3 — Spec Validation Gate

- `npm run validate-spec` exits zero
- Every REQ in §4 has at least one source-file citation
  (`@implements REQ-NNN`) or belongs to §4.7 (client artifacts verified by
  file presence) or is listed in the `## Spec Waivers` section of DECISIONS.md;
  an uncited REQ with no waiver is an error
- Every source file in `src/` has at least one `@implements` header comment
- No REQ body exceeds the Appendix B mechanical limits: more than 800
  characters, more than 8 sentences, more than 8 SHALL clauses, more than one
  paragraph, a markdown table, a bullet list, or numbered steps
- No REQ body enumerates more than 5 backtick-delimited tokens, except a
  tool-signature REQ that declares its parameter contract ("Parameters:") or
  an output/error contract REQ (§4.1)
- No REQ body contains a parameter type annotation, a standalone "Default:"
  clause, or a lifecycle description duplicated across multiple REQs
- No REQ ID departs from the three-digit numeric form (`REQ-NNN` with an
  optional single-letter sub-REQ suffix), and no REQ body is empty or begins
  with a lowercase letter
- The REQ manifest matches the REQ bodies in §4 exactly
- The feature taxonomy lists every tool and every §4 REQ exactly once, and each
  area's gate column equals the union of its primary REQs' manifest gates
- A REQ body that defines a status/outcome through "or"-joined normative
  branches, or gates a behavior on a "when … declares" conditional, carries a
  named clause tag per branch in a test file
  (`// @implements REQ-NNN <branch-slug>`), so no branch ships untested. A run
  of slugs after one REQ ID belongs to that REQ; the next REQ ID starts a new
  run. The same check reports, without failing, a tag whose bound test title
  does not name the branch.
- Appendix B mechanical violations are errors; Appendix B judgment violations
  (what/how, red-team, EARS, readability, proofreading dimensions) are
  warnings; a violated Appendix C rule that names G3 as its carrier is an error
- The spec carries a `**Spec version:**` stamp equal to the package version, and
  the README cites that same version (parity enforced)
- Every skill reference file required by REQ-053 is present and the pipeline map
  carries a Mermaid diagram; the orchestrator references the four pipeline skills,
  states its completion token imperatively, and states each shape's token once in
  Phase 0 in agreement with `references/workflows.md` (REQ-051, REQ-052)
- The client-artifact content checks fail, rather than warn, on a missing
  instruction file or skill and on a missing clause: knowledge-base-first
  recall, external fallback, and the reserved `manage_kb` search (REQ-050);
  both pipelines, escalation, the manifest, the quality gate, the archive
  receipt, and revalidation before reuse (REQ-051); the shared report tail and
  every shape pipeline carrying translation, removal-or-unverified for an
  unsupported claim, and the post-translation manifest language (REQ-120)
- The AGENTS.md Gates table reconciles against the `npm run check` pipeline
- The routing citation gate resolves every tool, operation, and parameter cited in the client routing surface against the live tool schema, and fails when a tool or operation is uncovered (REQ-107)
- A companion `check-gate-coverage` gate requires every REQ whose manifest gate
  includes G1 to carry a test-file citation or a recorded exemption (REQ-055)

### 9.5 REQ Manifest

| REQ | Title | Section | Gate |
|-----|-------|---------|------|
| REQ-001 | Status Prefix Contract | 4.1 | G0 |
| REQ-002 | Error Taxonomy | 4.1 | G0 |
| REQ-003 | Result Format Normalization | 4.1 | G1 |
| REQ-004 | Truncation | 4.1 | G1 |
| REQ-073 | Minimum Viable Result | 4.1 | G1 |
| REQ-079 | Output Verbosity | 4.1 | G1 |
| REQ-133 | Processing Provenance | 4.1 | G1 |
| REQ-141 | Diagnostic metadata | 4.1 | G1 |
| REQ-010 | Config File | 4.2 | G1 |
| REQ-011 | API Key Safety | 4.2 | G1 |
| REQ-013 | Provider Discovery | 4.2 | G1 |
| REQ-014 | Generic HTTP Provider Tier | 4.2 | G1 |
| REQ-015 | Provider Removal by Disable | 4.2 | G1 |
| REQ-129 | Provider Privacy Posture | 4.2 | G1, G3 |
| REQ-020 | `search_web` | 4.3 | G0, G1 |
| REQ-020a | `search_web` task-type selection | 4.3 | G1 |
| REQ-020b | `search_web` suggestion mode | 4.3 | G0, G1 |
| REQ-020c | `search_web` priority routing | 4.3 | G1 |
| REQ-020d | `search_web` parameter transparency | 4.3 | G0, G1 |
| REQ-020e | `search_web` query expansion | 4.3 | G0, G1 |
| REQ-020f | `search_web` research compile | 4.3 | G1 |
| REQ-020g | Cross-provider result reconciliation | 4.3 | G1 |
| REQ-020h | Source-quality ordering and domain blocklist | 4.3 | G1 |
| REQ-020i | `search_web` batch partial results | 4.3 | G1 |
| REQ-020j | Snippet-based reconciliation | 4.3 | G1 |
| REQ-020k | Document-origin identity | 4.3 | G1 |
| REQ-020l | Search effort tiers | 4.3 | G0, G1 |
| REQ-020m | Query plan decomposition | 4.3 | G0, G1 |
| REQ-020n | Second-stage relevance reranking | 4.3 | G0, G1 |
| REQ-021 | `fetch_page` | 4.3 | G0, G1 |
| REQ-021a | `fetch_page` network-target safety | 4.3 | G1 |
| REQ-021b | `fetch_page` question-grounded extraction | 4.3 | G1 |
| REQ-021c | `fetch_page` date detection | 4.3 | G1 |
| REQ-021d | `fetch_page` bounded crawl | 4.3 | G1 |
| REQ-021e | `fetch_page` structured extraction | 4.3 | G1 |
| REQ-021f | `fetch_page` anti-bot challenge fall-through | 4.3 | G1 |
| REQ-021g | `fetch_page` knowledge-base cache | 4.3 | G1 |
| REQ-021h | `fetch_page` source fallback | 4.3 | G1 |
| REQ-021i | `search_web` structured-fact extraction | 4.3 | G1 |
| REQ-021j | `fetch_page` raw-text response mode | 4.3 | G1 |
| REQ-021k | `fetch_page` batch item metadata | 4.3 | G1 |
| REQ-024 | `inspect_providers` | 4.3 | G0, G1 |
| REQ-024a | `inspect_providers` list action | 4.3 | G0, G1 |
| REQ-024b | `inspect_providers` health action | 4.3 | G0, G1 |
| REQ-024c | `inspect_providers` spec action | 4.3 | G0, G1 |
| REQ-026 | `verify_claims` | 4.3 | G0, G1 |
| REQ-026a | corroboration source authority | 4.3 | G1 |
| REQ-026b | corroboration claim attribution | 4.3 | G1 |
| REQ-026c | corroboration source preservation | 4.3 | G1 |
| REQ-026d | corroboration provenance record | 4.3 | G1 |
| REQ-026e | corroboration knowledge-base recall | 4.3 | G1 |
| REQ-026f | Semantic claim reconciliation | 4.3 | G1 |
| REQ-026g | Batch claim verification | 4.3 | G1 |
| REQ-026h | Support span and source modality | 4.3 | G1 |
| REQ-026i | corroboration routing intent | 4.3 | G1 |
| REQ-026j | Support verification | 4.3 | G1 |
| REQ-026k | Freshness in corroboration | 4.3 | G1 |
| REQ-121 | Corroboration source families | 4.3 | G1 |
| REQ-122 | Citation-grade source snapshots | 4.3 | G1 |
| REQ-123 | Confidence calibration | 4.3 | G1 |
| REQ-130 | Retrieval-quality benchmark | 4.3 | G1 |
| REQ-130a | Answer-level accuracy benchmark | 4.3 | G1 |
| REQ-027 | `get_citations` | 4.3 | G0, G1 |
| REQ-027a | `get_citations` source aggregation | 4.3 | G1 |
| REQ-028 | `search_web` deep reading | 4.3 | G1 |
| REQ-127 | `search_web` analysis aids | 4.3 | G0, G1 |
| REQ-131 | Direction | 4.3 | G1 |
| REQ-131a | Audience and Intent Vocabulary | 4.3 | G1 |
| REQ-132 | Analysis Output | 4.3 | G1 |
| REQ-135 | Requirement-quality benchmark | 4.3 | G1 |
| REQ-136 | Processing-quality benchmark | 4.3 | G1 |
| REQ-124 | `search_web` query operators and language | 4.3 | G1 |
| REQ-128 | Multilingual text handling and collection | 4.3 | G1 |
| REQ-089 | Tool-definition quality | 4.3 | G0, G1 |
| REQ-090 | Tool naming convention | 4.3 | G0, G1 |
| REQ-092 | Tool-definition quality bar | 4.3 | G1, G3 |
| REQ-106 | Tool-definition quality score conformance | 4.3 | G1, G3 |
| REQ-030 | Per-Provider Throttling | 4.4 | G1 |
| REQ-031 | Fallback Chain | 4.4 | G1 |
| REQ-031a | Cross-task fallback | 4.4 | G1 |
| REQ-031b | Hedged Dispatch Cancellation | 4.4 | G1 |
| REQ-032 | Retry Policy | 4.4 | G1 |
| REQ-033 | Persistent Quota Tracking | 4.4 | G1 |
| REQ-034 | Quota Warning Threshold | 4.4 | G1 |
| REQ-035 | Request Timeout | 4.4 | G1 |
| REQ-036 | Latency Tracking Window | 4.4 | G1 |
| REQ-037 | Config Validation | 4.4 | G1 |
| REQ-038 | Rate-Limit Cooldown | 4.4 | G1 |
| REQ-038a | Circuit states, escalation, and panic dispatch | 4.4 | G1 |
| REQ-139 | Opt-in quality fusion | 4.3 | G1 |
| REQ-140 | Provider query dialects | 4.3 | G1 |
| REQ-040 | Configuration Reload | 4.5 | G1 |
| REQ-143 | Static Configuration Schema Drift and Schema Artifact | 4.5 | G1, G3 |
| REQ-144 | Configuration Path Resolution and Containment | 4.5 | G1 |
| REQ-070 | Provider Registration | 4.6 | G1 |
| REQ-071 | Outbound HTTP Identification | 4.6 | G1 |
| REQ-137 | Outbound Response Bounds | 4.6 | G1 |
| REQ-095 | Financial Task Type | 4.6 | G1 |
| REQ-050 | `search-preferences.md` | 4.7 | G3 |
| REQ-051 | Orchestrator Skill | 4.7 | G3 |
| REQ-052 | Bundled Skills | 4.7 | G3 |
| REQ-053 | Pipeline Reference | 4.7 | G3 |
| REQ-054 | User Documentation | 4.7 | G3 |
| REQ-107 | Routing Citation Integrity | 4.7 | G3 |
| REQ-088 | Gated-Analysis Technique Selection | 4.7 | G3 |
| REQ-114 | Report Manifest Contract | 4.7 | G3 |
| REQ-115 | Confidence Model | 4.7 | G3 |
| REQ-116 | Report Quality Gate | 4.7 | G3 |
| REQ-117 | Monitoring Baseline and Delta Contract | 4.7 | G3 |
| REQ-125 | Watchlist Monitoring Runner | 4.7 | G1, G3 |
| REQ-118 | Report Provenance and Grading | 4.7 | G3 |
| REQ-119 | Shape-Aware Report Contract | 4.7 | G3 |
| REQ-120 | Report Delivery Verification | 4.7 | G3 |
| REQ-120a | Report Archive Tail | 4.7 | G3 |
| REQ-126 | Report artifact export | 4.7 | G3 |
| REQ-134 | Report Grade | 4.7 | G1 |
| REQ-149 | Article workflow shape and editorial skills | 4.7 | G3 |
| REQ-150 | Article manifest validator and gate | 4.7 | G1, G3 |
| REQ-055 | Spec-Code Traceability | 4.8 | G3 |
| REQ-077 | REQ Manifest | 4.8 | G3 |
| REQ-078 | Feature Taxonomy | 4.8 | G3 |
| REQ-080 | Tool Default Consistency | 4.8 | G3 |
| REQ-081 | Token Footprint Report | 4.8 | G1 |
| REQ-060 | `manage_kb` | 4.9 | G0, G1 |
| REQ-060a | `manage_kb` search action | 4.9 | G0, G1 |
| REQ-060b | `manage_kb` ingest action | 4.9 | G0, G1 |
| REQ-060c | `manage_kb` stats action | 4.9 | G1 |
| REQ-060d | `manage_kb` delete action | 4.9 | G0, G1 |
| REQ-060e | `manage_kb` list action | 4.9 | G1 |
| REQ-060f | `manage_kb` get action | 4.9 | G1 |
| REQ-060g | `manage_kb` encryption action | 4.9 | G0, G1 |
| REQ-060h | `manage_kb` claims action | 4.9 | G0, G1 |
| REQ-060i | `manage_kb` verify_report action | 4.9 | G0, G1 |
| REQ-064 | Auto-Indexing | 4.9 | G1 |
| REQ-065 | Collection Scoping | 4.9 | G1 |
| REQ-066 | Content Expiry | 4.9 | G1 |
| REQ-067 | Knowledge Base Configuration | 4.9 | G1 |
| REQ-072 | Knowledge Base Deduplication | 4.9 | G1 |
| REQ-074 | Freshness Classification | 4.9 | G1 |
| REQ-075 | Confidence Decay | 4.9 | G1 |
| REQ-076 | KB-First Sufficiency | 4.9 | G1 |
| REQ-076a | Knowledge-Base Blend | 4.9 | G1 |
| REQ-076b | KB-first sufficiency measurement | 4.9 | G1 |
| REQ-082 | KB Retrieval Consistency | 4.9 | G1 |
| REQ-083 | Report Storage | 4.9 | G1 |
| REQ-084 | KB At-Rest Encryption | 4.9 | G1 |
| REQ-085 | KB Data Preservation | 4.9 | G1 |
| REQ-086 | KB Encryption Transitions and Recovery | 4.9 | G1 |
| REQ-087 | KB Source Date Preservation | 4.9 | G1 |
| REQ-103 | Local Embedding Execution | 4.9 | G1 |
| REQ-108 | Knowledge Base Capacity | 4.9 | G1 |
| REQ-109 | Claim Ledger Persistence | 4.9 | G1 |
| REQ-110 | Report Verification Receipt | 4.9 | G1 |
| REQ-104 | Key-Pool Rotation | 4.2 | G1 |
| REQ-042 | Source Distribution | 4.10 | G1 |
| REQ-043 | Update Preservation | 4.10 | G1 |
| REQ-105 | User Configuration Layer Migration | 4.10 | G1 |
| REQ-111 | State Health and Migration Notice | 4.10 | G1 |
| REQ-111a | Operational call record and session summary | 4.10 | G1 |
| REQ-111b | Provider pool and attempt diagnostics | 4.10 | G1 |
| REQ-112 | Update Availability Check | 4.10 | G1 |
| REQ-113 | Startup with an Invalid User Layer | 4.10 | G1 |
| REQ-146 | User-Configuration Migration Preview and Ordering | 4.10 | G1 |
| REQ-142 | User Override Shadow Diagnostics | 4.10 | G1 |
| REQ-142a | Effective Configuration Provenance | 4.10 | G1 |
| REQ-147 | Shipped Configuration Compatibility Gate | 4.10 | G3 |
| REQ-148 | Backup Inventory Reporting | 4.10 | G1 |
| REQ-091 | Registry-Published Distribution | 4.10 | G1, G3 |
| REQ-096 | Security Model Completeness | 4.11 | G3 |
| REQ-097 | Content Policy | 4.11 | G0, G1 |
| REQ-145 | Safety-Sensitive Configuration Fallback | 4.11 | G1 |
| REQ-098 | Audit Trail | 4.11 | G1 |
| REQ-099 | Key-Material Confinement | 4.11 | G1 |
| REQ-100 | State-File Hardening | 4.11 | G1 |
| REQ-101 | Dependency Vulnerability Gate | 4.11 | G3 |
| REQ-102 | Exceptional-Condition Hygiene | 4.11 | G1 |
| REQ-138 | Untrusted-content provenance marker | 4.11 | G1 |

---

## §10 Artifacts and Handoff

### 10.1 Project Files

Shipped in the distributed repository:

```
infobroker/
├── infobroker.md                          # This specification
├── instructions/
│   └── search-preferences.md              # AI tool-routing instructions
├── skills/
│   ├── infobroker/
│   │   ├── SKILL.md                       # Orchestrator: routes intent → workflow, chains search → skills
│   │   └── references/
│   │       ├── confidence.md              # Shared confidence, likelihood, and source-grade scale
│   │       ├── config-tune.md             # Configuration tuning reference
│   │       ├── corroboration.md           # Corroboration-loop reference
│   │       ├── decision-tree.md           # Ordered disambiguation questions
│   │       ├── glossary.md                # Terminology and acronyms
│   │       ├── journeys.md                # User-journey routing and recovery
│   │       ├── pipeline-map.md            # Skill pipeline diagram (Mermaid)
│   │       ├── provider-auth.md           # Generated provider auth mapping (from config.json)
│   │       ├── provider-map.md            # Task → provider dispatch reference
│   │       ├── provider-privacy.md        # Generated provider privacy posture (from config.json)
│   │       ├── report-template.md         # Report skeletons
│   │       ├── skill-authoring.md         # How to add a workflow shape
│   │       ├── troubleshooting.md         # Symptom → cause → fix entries
│   │       ├── workflows.md               # Workflow-shape definitions
│   │       └── article-template.md        # Article manifest contract and template (REQ-149, REQ-150)
│   ├── analysis-loop/
│   │   ├── SKILL.md                       # Gated analytic-rigor research workflow
│   │   └── references/
│   │       ├── techniques.md              # Structured analytic technique catalog
│   │       └── framework-basis.md         # Analytic frameworks per audience
│   ├── editorial-writing/
│   │   └── SKILL.md                       # Article drafting and manifest workflow (REQ-149)
│   ├── editorial-review/
│   │   └── SKILL.md                       # Independent article editorial review (REQ-149)
│   ├── summarization/
│   │   └── SKILL.md                       # Condense findings
│   ├── technical-writing/
│   │   └── SKILL.md                       # Reports, docs, tutorials
│   ├── proofreading/
│   │   └── SKILL.md                       # Grammar, style, clarity
│   └── translation/
│       └── SKILL.md                       # Multilingual output
├── README.md                              # Setup, config, integration
├── config.json                            # Shipped default configuration
├── DECISIONS.md                           # Implementation decisions
└── AGENTS.md                              # Code map for AI maintainers
```

User-owned (NOT in the repository; preserved across updates per REQ-043):

```
$XDG_CONFIG_HOME/infobroker/config.local.json  # User configuration layer (REQ-010);
                                               #   ~/.config when XDG_CONFIG_HOME is unset
config.local.json                              # Legacy sibling layer beside the resolved default
~/.local/share/infobroker/knowledge-base/      # Vector store: vector-store.sqlite (+ -wal/-shm),
                                               #   legacy vector-store.json (migrated on first open), .migrated-* backups
$TMPDIR/infobroker/quota.json                  # Persistent quota counters (REQ-033)
~/.local/state/infobroker/provider-state.sqlite  # Shared provider runtime state (REQ-038a);
                                               #   XDG_STATE_HOME/infobroker when set; platform state dir on macOS/Windows
$TMPDIR/infobroker/trunc-*.txt                 # Full content of truncated responses
~/.local/share/infobroker/call-log.jsonl       # Operational call records (REQ-111a; file sink only)
```

Component names above are the reference layout; the user configuration
layer's location is a build decision (REQ-010), so long as it ships
separately from the shipped default and survives updates.

### 10.2 Client Integration

```json
// opencode.json additions
{
  "instructions": [
    "<path-to-Infobroker>/instructions/search-preferences.md",
    ...existing instructions...
  ],
  "skills": {
    "paths": [
      "<path-to-Infobroker>/skills",
      "<path-to-opencode-config>/skills"
    ]
  },
  "mcp": {
    "infobroker": {
      "type": "local",
      "command": ["node_modules/.bin/tsx", "src/index.ts"],
      "cwd": "<path-to-Infobroker>",
      "environment": {
        "INFOBROKER_CONFIG": "<path-to-Infobroker>/config.json"
      }
    }
  }
}
```

The `INFOBROKER_CONFIG` path points to the shipped default; the user
configuration layer is merged over it by the server (REQ-010).

An installed package resolves its shipped `config.json` without any
environment variable, so the npm entry point needs no config path:

```json
// opencode.json additions for an npm install
{
  "instructions": [
    "<path-to-node_modules>/infobroker/instructions/search-preferences.md"
  ],
  "skills": {
    "paths": ["<path-to-node_modules>/infobroker/skills"]
  },
  "mcp": {
    "infobroker": {
      "type": "local",
      "command": ["npx", "-y", "infobroker"]
    }
  }
}
```

`INFOBROKER_CONFIG` remains the override when a deployment needs a
different shipped default (REQ-010).

### 10.3 What Replaces What

| Old (DuckDuckGo MCP) | New (Infobroker) |
|----------------------|-------------------|
| `duckduckgo_web_search` | `search_web` — DuckDuckGo is still the default provider, with fallback |
| `duckduckgo_get_page_content` | `fetch_page` — Jina Reader primary in the renderer chain, native fallback |
| `duckduckgo_suggest_related_searches` | `search_web` with `suggest` — DuckDuckGo autocomplete, same endpoint |
| (none) | `search_web` auto-selection — task-type routing (was `choose_provider`) |
| (none) | `verify_claims` — multi-pass truth-finding |
| (none) | `get_citations` — academic references as BibTeX |
| (none) | `inspect_providers` — operational visibility (was `list_providers` + `provider_health` + `spec_health`) |
| (none) | `manage_kb` — knowledge base search/ingest/list/get/stats/delete/encryption (was four `kb_*` tools) |
| (none) | `reload_config` — ops tooling |
| Client `websearch` | Infobroker is preferred; built-in is fallback |
| Client `webfetch` | Infobroker `fetch_page` is preferred; built-in is fallback |

---

## §A Appendix: Provider Catalog

### A.1 Built-in (Zero Config, In-Process)

**DuckDuckGo** — HTML scraping of `html.duckduckgo.com`. 3s minimum interval enforced server-side. Parses result title, URL, snippet from the HTML page. No server-side state or tracking.

### A.2 Free HTTP (Zero Config)

**Jina Reader** — `https://r.jina.ai/{url}`. Renders any URL as Markdown. Rate-limited (undocumented). Exponential backoff on 429.

**Wikipedia** — `https://en.wikipedia.org/w/api.php?action=query&format=json&list=search&srsearch={query}`. Also supports `action=parse` for page content, `prop=extracts` for summary text. Generous rate limits.

**Wiktionary** — `https://en.wiktionary.org/w/api.php`. Same API as Wikipedia. `action=query&prop=extracts` for definitions.

**Wikiquote** — `https://en.wikiquote.org/w/api.php?action=query&list=search&srsearch={query}&format=json`. MediaWiki search over quotation pages. The selection and arrangement of quotes is CC BY-SA 4.0 / GFDL, but many individual quotations are copyrighted and used under fair use, so commercial reuse of a quotation follows that quotation's own status. Only the search endpoint is read: each result carries the page title, a short search snippet, the page URL, and the Wikiquote attribution and copyright-policy pointer; no page text is fetched or redistributed. The adapter sends a compliant User-Agent and throttles to 1 request/second against Wikimedia's 200 req/min compliant-User-Agent limit.

**Wikisource** — `https://en.wikisource.org/w/api.php?action=query&list=search&srsearch={query}&format=json`. MediaWiki search over primary texts. Every hosted work is in the public domain or released under a licence compatible with the free-content definition (CC BY-SA 4.0 for contributions), fair use is prohibited, and each page states its own licence. Only the search endpoint is read: each result carries the page title, a short search snippet, the page URL, and the Wikisource attribution and copyright-policy pointer; no page text is fetched or redistributed. The adapter sends a compliant User-Agent and throttles to 1 request/second against Wikimedia's 200 req/min compliant-User-Agent limit.

**Wikidata** — `https://www.wikidata.org/w/api.php?action=wbsearchentities&search={query}&format=json`. Returns entity IDs, descriptions, labels. Also `action=wbgetentities` for full entity data.

**OpenStreetMap** — `https://nominatim.openstreetmap.org/search?q={query}&format=json`. 1 req/sec, User-Agent header required. Returns lat/lon, display name, type.

**Open Library** — `https://openlibrary.org/search.json?q={query}&limit=10&fields=key,title,author_name,first_publish_year,edition_count,publisher,isbn,language`. Keyless book catalogue metadata: work URL, title, authors, first publish year, publisher, edition count, and ISBN. Metadata only — no work text, cover, or full-text endpoint is read. The Internet Archive asserts no new rights over the database but warns that existing rights may apply to some contributions, so commercial use is conditional and bulk use is excluded. The API asks for an identifying `User-Agent` and caps unidentified traffic at 1 req/s; the adapter uses 1 req/s and a 15-second timeout.

**ClinicalTrials.gov** — `https://clinicaltrials.gov/api/v2/studies?query.term={query}&pageSize=10&fields=NCTId,BriefTitle,OfficialTitle,OverallStatus,StudyType,Phase,Condition,LeadSponsorName,EnrollmentCount,LastUpdatePostDate`. Keyless trial-registry search over summary records: status, study type, phase, conditions, lead sponsor, enrolment, and the record's last-update date, with a canonical `https://clinicaltrials.gov/study/{NCT id}` link. Only the summary `/studies` endpoint is read; no subject-level data, documents, or bulk download. The NLM terms require attribution, current data, a stated processing date, and no proprietary claim over the database, and warn that some records may carry third-party copyright outside the United States, so commercial use is conditional on those terms. The API publishes no numeric rate limit; the adapter uses a conservative 1 request/second with a 15-second timeout.

**Internet Archive** — `https://archive.org/wayback/available?url={url}` returns availability timestamp. Then `https://web.archive.org/web/{timestamp}/{url}` retrieves the page. Generous limits.

**arXiv** — `https://export.arxiv.org/api/query?search_query={query}&max_results=10`. 1 call per 3 seconds.

**OpenAlex** — `https://api.openalex.org/works?search={query}&per-page=10`. 250M+ works, no rate limits on the standard pool (a polite email raises them further).

**Europe PMC** — `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query={query}&format=json`. Biomedical and life-science literature with open-access flags.

**Crossref** — `https://api.crossref.org/works?query={query}`. Keyless DOI metadata, bibliographic records, and reference lists; also resolves a DOI when a page cannot be fetched.

**Hacker News** — `https://hn.algolia.com/api/v1/search?query={query}&tags=story`. Story search via the Algolia API.

**GDELT** — `https://api.gdeltproject.org/api/v2/doc/doc?query={query}&mode=artlist&format=json`. Global news archive; conservative rate limit (~1 request / 5s).

**SEC EDGAR** — `https://efts.sec.gov/LATEST/search-index?q={query}`. Full-text search of SEC filings; a descriptive User-Agent is required.

**World Bank** — `https://api.worldbank.org/v2/country/{iso3}/indicator/{id}?format=json&date={start}:{end}`. Economic indicator series for a resolved country and indicator, with `https://search.worldbank.org/api/v2/wds?format=json&qterm={query}` as the document-search fallback when the query names no known indicator.

### A.3 Free HTTP (Free Key Optional)

Keys are optional for these providers.

**Semantic Scholar** — `https://api.semanticscholar.org/graph/v1/paper/search?query={query}`. Shared pool at 1,000 RPS; dedicated pool with key at 1 RPS. Covers 214M papers, 2.5B citations.

**Stack Exchange** — `https://api.stackexchange.com/2.3/search/advanced?q={query}&site=stackoverflow`. 300 req/day baseline, 10,000/day with app key. Covers 170+ Q&A sites.

**GitHub** — `https://api.github.com/search/code?q={query}`. 60 req/hour baseline, 5,000/hr with token. Can search code, repos, issues.

**OpenAIRE** — `https://api.openaire.eu/graph/v4/research-products?search={query}`. Keyless research graph covering publications and datasets; returns a title, DOI, authors, and venue, with the total match count.

**DOAJ** — `https://doaj.org/api/v4/search/articles/{query}`. Keyless open-access journal articles; returns a title, DOI, authors, venue, and year, with the total match count.

**OpenCitations** — `https://api.opencitations.net/index/v2`. Keyless citation graph whose data is CC0 1.0; limited to 180 requests/minute per IP, with an access token encouraged but optional. Used only for DOI citation enrichment: it resolves a DOI to its citing works and references.

### A.4 Keyed HTTP (Free Tier)

**Tavily** — `https://api.tavily.com/search`. 1,000 credits/mo free. RAG-optimized results with inline citations. Good for "give me sources about X."

### A.5 Self-hosted HTTP

**SearXNG** — User runs Docker container. MCP calls `GET /search?format=json` on the user's instance URL. 274 search backends available. Requires `format: json` enabled in `settings.yml`. Self-hosting keeps queries off Infobroker's third-party search backends, but the instance forwards each query to its configured upstream engines unless those are disabled, so enabling it does not guarantee that queries stay on your machine.

### A.6 Built-in (Scraped, No Official API)

These providers are builtin-tier (in-process scraping, zero config) — grouped
here by transport, not by a separate tier.

**Wiby** — `https://wiby.me/?q={query}`. Curated directory of the non-commercial "small web". HTML scraping. Low volume, high signal; conservative 5s interval.

### A.7 Generic HTTP (User-Defined)

A user adds a generic HTTP provider entirely in the user configuration layer
(REQ-014) — no provider module is written. The entry declares the tier, the
capability it serves (for dispatch), the endpoint and request it queries, and
the mapping from response fields to the normalized result shape (REQ-003):

```json
{
  "my_search": {
    "tier": "generic_http",
    "capabilities": ["web_search"],
    "enabled": true,
    "priority": 20,
    "endpoint": "https://api.example.com/search",
    "query_param": "q",
    "results_path": "data.items",
    "health_endpoint": "https://api.example.com/health",
    "auth_env": "INFOBROKER_MYSEARCH_API_KEY",
    "field_map": { "title": "name", "url": "link", "snippet": "summary" }
  }
}
```

The slug is then appended to a dispatch chain (`dispatch_append`) so
`search_web` picks it up without replacing the shipped providers, or used
through the `provider` parameter. `auth_env` names an environment variable
whose value is sent as a bearer token; `health_endpoint` supplies a query-free
liveness probe. Removing the provider means setting `enabled`
to `false`; the entry and its backend remain installed (REQ-015). A generic
provider whose endpoint or result mapping is malformed, whose capability the
shared backend cannot honor, or whose slug collides with a built-in provider is
rejected by configuration validation (REQ-037, REQ-014).

---

## §B Appendix: REQ Authoring Conventions

This appendix defines what belongs in a requirement and what does not. It is not
a build artifact — it is a spec-maintainer reference.

**REQ anatomy.** One paragraph stating a single verifiable contract — the
*what*. Ends in `_Check:_` with gate citations. Contains no parameter types,
no algorithm descriptions, no default values, no catalog enumerations
(>5 backtick tokens), no markdown tables, no bullet lists, no numbered steps,
and no blank lines. A REQ body IS a single paragraph — if it needs more, it is
at minimum two REQs. Sub-REQs (REQ-XXXa) handle composable, separable concerns.

**Gate-observable conditions.** A REQ SHALL express a conditional obligation
only when the named condition is observable by a gate. If the condition cannot
be observed — a fact about the world, an unrecorded state, a writer's intent —
state the obligation unconditionally instead. A conditional the gate cannot
test is a silent exemption, not a contract.

**Keyword semantics.** The key words "SHALL", "SHALL NOT", "MUST",
"MUST NOT", "SHOULD", and "MAY" in REQ bodies carry RFC 2119 meaning —
normative only in uppercase (RFC 8174). Lowercase "shall" and "must" are
plain English. REQ bodies use "SHALL" for all obligations; "MUST" is reserved
for security-critical obligations (API key handling, secret leakage). An
imperative "must" in prose is advisory, not normative.

**Configurable numeric values.** A requirement that declares a numeric value
configurable does not license non-finite input. JSON can express `Infinity`
through an overflowing literal such as `1e999`, and `NaN` passes lower-bound
comparisons, so implementations validate a numeric configuration value as a
finite number, with timer-derived values additionally bounded by the platform
delay ceiling. "Configurable" is satisfied by a bounded range.

**EARS notation.** REQ authors are encouraged — but not required — to structure
requirement bodies using the Easy Approach to Requirements Syntax (EARS), which
makes trigger, condition, and response explicit in machine-parseable clauses.
The five patterns are:

- **Ubiquitous:** "THE system SHALL <behavior>."
- **Event-driven:** "WHEN <trigger> THE system SHALL <response>."
- **State-driven:** "WHILE <state> THE system SHALL <behavior>."
- **Unwanted behavior:** "IF <condition> THEN THE system SHALL <response>."
- **Optional feature:** "WHERE <feature is included> THE system SHALL <behavior>."

The narrative REQ body remains the canonical contract; EARS clauses are
supplementary precision tools, not replacements. All other Appendix B rules
still apply to EARS clauses.

**Mechanical limits (gate-blocking).** The following are verified by G3 (§9.4)
and enforced as errors before commit:

- No REQ body exceeds 800 characters.
- No REQ body exceeds 8 sentences.
- No REQ body contains more than 8 SHALL clauses.
- No REQ body spans more than one paragraph (no blank lines).
- No REQ body contains a markdown table, bullet list, or numbered steps.
- No REQ body enumerates more than 5 backtick-delimited tokens, except a
  tool-signature REQ that declares its parameter contract (body contains
  "Parameters:") or an output/error contract REQ (§4.1) that enumerates the
  response envelope or error taxonomy by design.
- Every REQ body ends with `_Check:` citing at least one gate.
- No REQ body contains a standalone "Default:" clause.
- No REQ body contains a parameter type annotation or zod schema.
- Every REQ ID uses the three-digit numeric form (`REQ-NNN`) with an optional
  single-letter sub-REQ suffix; a malformed numeric part (four digits, bare
  digits) is a defect.
- No REQ body is empty.
- No REQ body begins with a lowercase letter (the truncated-lead signature).

These rules are not advisory. A REQ violating any rule is a spec defect that
blocks the gate. Split the REQ or move procedural content to the appropriate
section (§5 for build processes, §6 for runtime conventions, Appendices for
reference tables).

**REQ Authoring Checklist** (apply before committing any new or modified REQ):

- [ ] States *what*, not *how* — no parameter types, internal sort orders, or algorithms (SR-011a)
- [ ] Tool-signature exception used only where the REQ declares a tool's
      external parameter contract
- [ ] No "Default:" clause (SR-011d) — defaults live in config.json
- [ ] No enumerated catalogs (>5 backtick tokens) outside the tool-signature
      exception
- [ ] No worked examples disguised as requirements
- [ ] Trust-the-gates test: would G0/G1/G2 catch a deviation?
- [ ] Red-team test: answered the four SR-012 questions
- [ ] REQ body is exactly one paragraph — no blank lines, no tables, no
      bullet lists, no numbered steps
- [ ] REQ body ≤ 800 characters, ≤ 8 sentences, ≤ 8 SHALL clauses
- [ ] REQ contains exactly one logical contract — if multiple SHALL clauses
      cover distinct concerns, split it or use a sub-REQ (REQ-XXXa)
- [ ] Procedural/algorithmic content is in §5 or §6, not the REQ body
- [ ] No lifecycle description duplicated across multiple REQs
- [ ] REQ body ends with `_Check:` citing at least one gate

**Proofreading dimensions.** Before committing, review each REQ body and the
spec's narrative prose for: passive voice, modal drift (should/may used where
SHALL is intended), double negatives, sentence length (>40 words), condition
stacking (nested IF/WHEN), and pronoun ambiguity. These are warnings, not gate
failures — a flag is a pointer, not a verdict.

**Readability standard.** Narrative prose (§1–§3, §5–§8) SHALL read at a
Flesch-Kincaid grade level of 12 or below. The check is a warning, not a gate.
REQ bodies and the reference appendices are exempt.

**Provenance.** Every REQ SHALL be traceable to its origin spec version and
CHANGELOG entry via version control history. When a REQ is modified, the
CHANGELOG entry SHALL cite the REQ by ID and the nature of the change.
Provenance for deleted REQs is maintained by the CHANGELOG.

**What belongs elsewhere:**

- Parameter shapes and tool signatures → tool registration in `src/tools/`
  (one module per tool) plus the entry point `src/index.ts`
  (`zod` schemas are the live contracts)
- Internal sort orders, algorithms, and scraping heuristics → builder's
  implementation judgment; verified by G1 integration tests. Ordering the
  caller observes in a tool response is a contract and stays in the REQ.
- Default starting values → `config.json` is the canonical source (REQ-010)
- Tool name lists and output format catalogs → `tools/list` is the live
  registry; the REQ states the category
- State-machine transition rules → §6.3 provider API conventions table
- Worked examples and step-by-step procedures → README.md and the bundled
  client skills (REQ-051)
- JSON schemas and file format specifications → `src/types.ts` is canonical;
  G0 conformance tests verify correctness
- Return-value field enumerations → §6.2 Output Format

**The "trust the gates" test.** If a deviation from a requirement would be
caught by G0 (MCP conformance), G1 (integration tests), or G2 (live smoke),
do not specify the mechanism in the REQ — specify the outcome. The REQ ends
at the contract boundary.

**Gate-driven REQ review.** When the spec validation gate (G3) reports more
than two findings of the same class across two or more verification runs, the
maintainer flags the pattern as a candidate for REQ revision. Common classes
include: consistently missing citations in a provider file not covered by
existing REQs, repeated G1 failures from an undertested contract, or REQ body
violations recurring in the same subsection. The flag cites the finding class,
the affected files, and the REQ(s) most likely affected. This is a
spec-maintainer signal, not a build requirement.

---

## §C Appendix: Spec-Driven Development Discipline

This appendix defines the development discipline that prevents spec-code drift.
It is prescriptive, and every rule names the carrier that enforces it: G3
(§9.4) for C.1, C.2, C.3, C.5, and C.6; the read-through and the code review
C.4 itself requires for C.4; `scripts/push-pipeline.sh` and
`npm run test-push-pipeline` for C.9; the push pipeline's changelog step guard
for C.10. C.7 and C.8 are review lenses, not gate claims.

**C.1 Spec-anchored model.** The specification lives in the repository alongside
the code. Both evolve together; divergence is a defect. The specification is the
contract; the implementation is the fulfillment. When the implementation's
behavior changes, the corresponding REQ must be updated in the same commit.

**C.2 Traceability.** Every source file in `src/` SHALL cite the REQ(s) it
implements via `@implements REQ-NNN` header comments (REQ-055). Every REQ in
§4 SHALL be cited in at least one source file, unless it concerns client
artifacts (§4.7) or build process (§5) which are verified by artifact presence
rather than source citations.

**C.3 Separate what from how.** The specification (§1–§4, §7–§8) states
contractual requirements — what the system must do. The build process (§5)
states architecture. The configuration file (`config.json`) states parameters
and dispatch rules. Implementation files (`src/`) state how. These layers must
not blur: a REQ that prescribes a specific zod schema field or encoding
algorithm is a defect.

**C.4 Update-after-change.** When a tool's behavior changes (new parameter,
different output shape, modified fallback logic), the corresponding REQ must
be updated in the same commit. When a provider is added or removed, both the
spec and config must reflect the change. A commit that changes `src/` without
a corresponding `infobroker.md` update — where the change alters a
requirement-level contract — SHALL be flagged by code review.

**C.5 Verification as the enforcer.** The verification gates (§9) are the
mechanical guarantee that spec and code remain aligned:
- G0: MCP protocol conformance (tool schemas match implementation)
- G1: Integration tests with mock providers (REQ behavior verified)
- G2: Live smoke tests (real endpoints behave as specified)
- G3: Spec validation gate (bidirectional coverage, REQ body hygiene)

**C.6 Drift detection.** `npm run validate-spec` (G3) is the automated drift
detector. It must exit zero before any commit that changes `infobroker.md` or
any file in `src/`. The check surfaces:
- REQs with no implementing source file (spec-only; needs implementation or
  an entry in the `## Spec Waivers` section of DECISIONS.md — an uncited,
  unwaived REQ is an error)
- Source files with no REQ citation (undocumented code)
- REQ bodies that violate SR-011 (implementation detail in a contract)
- REQ bodies that violate the Appendix B mechanical limits (errors) or the
  judgment conventions (warnings)
- REQ bodies with duplicated lifecycle descriptions across multiple REQs
- REQ manifest (§9.5) mismatches against the §4 body

**C.7 Risk-calibrated detail.** The level of detail in a REQ SHALL match the
risk profile of the requirement:
- **High risk** (API key handling, error taxonomy, corroboration integrity):
  precise contract language, explicit SHALL clauses, edge cases enumerated
- **Medium risk** (rate limiting, quota tracking, fallback behavior):
  configurable thresholds cited, expected behavior stated, recovery paths named
- **Low risk** (output formatting, suggestion format, status reporting):
  shape described, content left to builder judgment

**C.8 Out-of-scope discipline.** Every major section SHALL explicitly state
what it does NOT cover, using an "Out of scope" clause or equivalent. This
bounds the builder's interpretation and prevents scope creep. Ambiguity about
what is in scope is as dangerous as ambiguity about behavior.

**C.9 Release discipline.** Release tooling that ships the distributed
repository SHALL stage new files and modified files in the source tree —
not only modified files that were already tracked — so that the full change
set passes the verification gates (C.6) before commit. The release tooling
SHALL run the verification gates and version-consistency checks against the
change set it is about to ship, before committing or pushing, and SHALL fail
fast on a dirty working tree before staging. Release tooling SHALL NOT move a
version tag that already exists on the push remote; a correction SHALL be a
new version, never a relabeled tag. Release tooling SHALL refuse to commit
material that would expose secret material (REQ-011). The carriers for this
rule are `scripts/push-pipeline.sh`, which performs the staging, dirty-tree,
tag, and secret checks, and `npm run test-push-pipeline`, which exercises them
against a disposable repository and bare remote.

**C.10 Provenance.** Every REQ SHALL be traceable to the spec version and
CHANGELOG entry in which it was introduced or last modified. A modified REQ's
CHANGELOG entry SHALL cite the REQ ID and the nature of the change. The REQ
manifest (§9.5) is the index; version-control history is the record. The
carrier for this rule is the push pipeline's changelog step: a semantic change
with no reported CHANGELOG entry is retried and then fails the run.

---

## §D Appendix: Feature Taxonomy

This appendix groups every feature of the server into eleven thematic areas.
Each area is a self-contained unit of work — a sprint-sized chunk — defined by
the tools it surfaces and the requirements that govern it. The group-to-tool
mapping lets a maintainer plan an improvement sprint as "harden the Knowledge
Base" and immediately know which REQs and gates bound the work.

Every tool and every §4 REQ appears in exactly one group (its primary home).
Where a REQ supports more than one concern, the primary group is the one whose
behavior the REQ most directly governs; secondary concerns are not duplicated in
the table.

| # | Feature area | Tools | Primary REQs | Gate |
|---|--------------|-------|--------------|------|
| 1 | Direction & Retrieval | `search_web`, `fetch_page`, `get_citations` | REQ-020, REQ-020a, REQ-020b, REQ-020c, REQ-020d, REQ-020e, REQ-020g, REQ-020h, REQ-020i, REQ-020j, REQ-020k, REQ-020l, REQ-020m, REQ-020n, REQ-124, REQ-131, REQ-131a, REQ-128, REQ-021, REQ-021a, REQ-021b, REQ-021d, REQ-021e, REQ-021f, REQ-021g, REQ-021h, REQ-021i, REQ-021j, REQ-021k, REQ-027, REQ-027a, REQ-028, REQ-073, REQ-095, REQ-130, REQ-130a, REQ-135, REQ-137, REQ-139, REQ-140 | G0, G1 |
| 2 | Provider Intelligence | `inspect_providers` | REQ-010, REQ-011, REQ-013, REQ-014, REQ-015, REQ-129, REQ-024, REQ-024a, REQ-024b, REQ-024c, REQ-070, REQ-071, REQ-104, REQ-111b | G0, G1, G3 |
| 3 | Corroboration & Analysis | `verify_claims` | REQ-026, REQ-026a, REQ-026b, REQ-026c, REQ-026d, REQ-026e, REQ-026f, REQ-026g, REQ-026h, REQ-026i, REQ-026j, REQ-026k, REQ-123, REQ-020f, REQ-127, REQ-088, REQ-132 | G0, G1, G3 |
| 4 | Knowledge Base | `manage_kb` | REQ-060, REQ-060a, REQ-060b, REQ-060c, REQ-060d, REQ-060e, REQ-060f, REQ-060g, REQ-060h, REQ-060i, REQ-064, REQ-065, REQ-066, REQ-067, REQ-072, REQ-074, REQ-075, REQ-076, REQ-076a, REQ-076b, REQ-082, REQ-083, REQ-084, REQ-085, REQ-086, REQ-087, REQ-103, REQ-108, REQ-109, REQ-110 | G0, G1 |
| 5 | State, Resilience & Operations | `reload_config` | REQ-030, REQ-031, REQ-031a, REQ-031b, REQ-032, REQ-033, REQ-034, REQ-035, REQ-036, REQ-037, REQ-040, REQ-042, REQ-043, REQ-081, REQ-091, REQ-105, REQ-111, REQ-111a, REQ-112, REQ-113, REQ-142, REQ-142a, REQ-143, REQ-144, REQ-146, REQ-147, REQ-148 | G1, G3 |
| 6 | Tool Surface & Contracts | (all 7 tools) | REQ-001, REQ-002, REQ-079, REQ-141, REQ-089, REQ-090, REQ-092, REQ-106 | G0, G1, G3 |
| 7 | Dissemination & Report Contract | (no tools) | REQ-114, REQ-115, REQ-116, REQ-117, REQ-118, REQ-119, REQ-120, REQ-120a, REQ-125, REQ-126, REQ-134, REQ-150 | G1, G3 |
| 8 | Spec Governance | (no tools) | REQ-055, REQ-077, REQ-078, REQ-080 | G3 |
| 9 | Security & Content Safety | (all 7 tools, enforced server-side) | REQ-145, REQ-096, REQ-097, REQ-098, REQ-099, REQ-100, REQ-101, REQ-102, REQ-138 | G0, G1, G3 |
| 10 | Client Skills | (no tools) | REQ-050, REQ-051, REQ-052, REQ-053, REQ-054, REQ-107, REQ-149 | G3 |
| 11 | Processing & Provenance | (no tools) | REQ-003, REQ-004, REQ-021c, REQ-038, REQ-038a, REQ-121, REQ-122, REQ-133, REQ-136 | G1 |

Notes:

- **Group 6** groups the output and error envelope contracts (REQ-001, REQ-002)
  that bind to every tool; the per-tool behavior REQs live in their thematic
  group (1–5). A cross-tool MCP contract suite exercises all seven tools in compact and verbose modes.
- **Group 7** and **Group 10** are build concerns with no runtime tool surface:
  Group 7 is the server-side report and article contract (REQ-114–120a, REQ-125, REQ-126, REQ-134, REQ-150), Group 10 is the
  client skills that write the prose (REQ-050–054, REQ-107, REQ-149). Group 7 is verified
  by the report fixtures and the G3 drift detector; Group 10 by file presence.
- **Group 11** is the processing response contract (REQ-133): it governs fields on
  the search and fetch responses rather than owning a tool, so it is
  cross-cutting like Group 6 and excluded from the audience-facing set.
- **Group 8** is a maintainer concern with no runtime tool surface, verified by
  the G3 drift detector rather than by live tool calls.
- The README documents Groups 1–5 as the user-facing feature tour, surfaces
  Groups 7 and 10 in its report and Skills sections, and documents Group 9
  (Security & Content Safety) in its security section; Group 8 is a maintainer
  concern surfaced only in this spec.
- A group whose Tools cell begins with `(all 7 tools` or reads `(no tools)`
  restates tools as a cross-cutting concern rather than claiming a primary
  home; the normative requirement is in REQ-078.
---

## §E Appendix: Security Model

REQ-096 requires this model. It names the trust boundary, the threat actors,
and the OWASP mapping that governs which security obligations the server
carries. The mapping is normative only through the REQs it cites; a row whose
category is handled by a residual risk rather than a requirement is
explicitly named here so the security posture is auditable without guessing.

### E.1 Trust Boundary and Threat Actors

- **Trust boundary.** The server is a single-user local process speaking MCP
  over stdio. The operator who launches the process, its environment
  variables, and its configuration files are inside the boundary. Everything
  else is outside: provider backends, fetched web content, the MCP client,
  and any other user of the machine.
- **Threat actors.**
  - **Malicious or compromised web content** — the primary external actor.
    Fetched pages, search snippets, and archived documents are untrusted
    input that the server reads, may persist, and may later recall.
  - **Compromised or untrusted MCP client** — a client (or agent) that has
    gained the right to call tools can drive the server's capabilities,
    including its outbound fetches and its file-touching operations.
  - **Local multi-user host** — other users of a shared machine with access
    to the process's temp and state directories.

### E.2 OWASP Top 10:2025 Mapping

| Category | Controlling REQ / disposition |
|----------|-------------------------------|
| A01 Broken Access Control | REQ-099 (key-material confinement), REQ-100 (state ownership) |
| A02 Security Misconfiguration | REQ-037, REQ-040 (config validation and reload), REQ-145 (conservative safety fallback) |
| A03 Software Supply Chain Failures | REQ-101 (dependency vulnerability gate) |
| A04 Cryptographic Failures | REQ-084–REQ-086 (KB at-rest encryption), REQ-100 (state-file permissions) |
| A05 Injection | REQ-003/REQ-020d (parameter normalization and transparency), REQ-102 (error hygiene) |
| A06 Insecure Design | REQ-096 (this model) |
| A07 Authentication Failures | REQ-011 (key handling) — residual: stdio transport has no authentication by design (SR-002) |
| A08 Software and Data Integrity Failures | REQ-085 (KB data preservation), REQ-100 (state validation) |
| A09 Security Logging and Alerting Failures | REQ-098 (audit trail) |
| A10 Mishandling of Exceptional Conditions | REQ-102 (exceptional-condition hygiene) |

### E.3 OWASP LLM Top 10:2025 Mapping

| Risk | Controlling REQ / disposition |
|------|-------------------------------|
| LLM01 Prompt Injection | REQ-097 (content policy flags injection-style content and refuses storage of flagged material), REQ-138 (retrieved text is marked untrusted in every response that carries it); residual: a client that ignores the marker can still follow injected instructions |
| LLM02 Sensitive Information Disclosure | REQ-011 (keys never surfaced), REQ-084 (KB at-rest encryption), REQ-103 (embedding stays local), REQ-004 + truncation permissions |
| LLM03 Supply Chain | REQ-101 |
| LLM04 Data and Model Poisoning | REQ-097 (policy before storage), REQ-026e (KB recall never confirms alone), REQ-076 (KB-first results retain original source URLs) |
| LLM05 Improper Output Handling | Residual: output shaping is the client skills' responsibility (REQ-051/052) |
| LLM06 Excessive Agency | REQ-099 (tool-surface file confinement), REQ-021a (fetch target safety), REQ-090/092 (tool behavioral disclosure) |
| LLM07 System Prompt Leakage | Residual: the server never inspects client prompts; keys are env-only (REQ-011) |
| LLM08 Vector and Embedding Weaknesses | REQ-097 (flagged content not stored), REQ-082 (embedding reconciliation), REQ-103 (in-process model, no third-party egress) |
| LLM09 Misinformation | REQ-026 family (corroboration, authority weighting, provenance) |
| LLM10 Unbounded Consumption | REQ-030, REQ-033, REQ-034 (throttling and quota), REQ-028/REQ-020f/REQ-021d bounds |

### E.4 Residual Risks

- **Resolve-vs-connect TOCTOU (DNS rebinding).** REQ-021a and the
  implementation resolve the hostname and validate every resolved address
  before connecting, but the address used by the underlying fetch may differ
  from the validated set in a narrow rebinding window. No DNS pinning is
  performed because the transport does not expose the connected address.
- **KB plaintext by default.** At-rest encryption (REQ-084) is opt-in and the
  shipped default is plaintext (gate-enforced). Operators serving sensitive
  audiences should enable encryption.
- **External content-policy service trust.** When an external assessment
  service is configured (REQ-097), its verdict is advisory to the built-in
  assessment; a compromised external service cannot cause storage of content
  the built-in policy flags, but can add false positives.
