# Provider Dispatch Map

Quick reference for `search_web` auto-selection. The server classifies the
query into a task type and routes to the primary provider of that type's
dispatch chain, falling back in order.

## Task → Provider Table

| Task type | Primary | Fallback 1 | Fallback 2 |
|-----------|---------|-----------|-----------|
| General web search | SearXNG (if configured) | DuckDuckGo | Wiby |
| Small web / blogs / non-commercial | Wiby | DuckDuckGo | — |
| Encyclopedia article | Wikipedia | DuckDuckGo | — |
| Word definition / etymology | Wiktionary | DuckDuckGo | — |
| Structured fact (dates, stats) | Wikidata | Wikipedia | DuckDuckGo |
| Location / place lookup | OpenStreetMap | Wikipedia | DuckDuckGo |
| Academic paper search | Semantic Scholar | arXiv | OpenAlex, Europe PMC, Crossref, OpenAIRE, DOAJ |
| Book search | Open Library | DuckDuckGo | — |
| Clinical trial search | ClinicalTrials.gov | DuckDuckGo | — |
| Quotation search | Wikiquote | DuckDuckGo | — |
| Primary-text search | Wikisource | DuckDuckGo | — |
| Code / technical Q&A | Stack Exchange | GitHub | DuckDuckGo |
| Recent news | SearXNG (if configured) | DuckDuckGo | GDELT, Hacker News |
| Financial filings / economic data | SEC EDGAR | World Bank | DuckDuckGo |
| Historical web page | Internet Archive | DuckDuckGo | — |
| Semantic / "find things like X" | DuckDuckGo | — | — |
| Synthesized answer with citations | Tavily (if keyed) | DuckDuckGo | — |
| Privacy-critical search | SearXNG (if configured) | DuckDuckGo | — |
| URL content → Markdown | Jina Reader | Native HTTP fetch | — |

## Provider Capabilities

| Provider | Web | Academic | Books | Reference | Trials | Code | Encyclopedia | News | Archive | Fetch | Citation | Key required |
|----------|-----|----------|-------|-----------|--------|------|-------------|------|---------|-------|----------|-------------|
| DuckDuckGo | Yes | — | — | — | — | — | — | — | — | — | — | No |
| Jina Reader | — | — | — | — | — | — | — | — | — | Yes | — | No |
| Wikipedia | — | — | — | — | — | — | Yes | — | — | — | — | No |
| Wiktionary | — | — | — | — | — | — | Defs | — | — | — | — | No |
| Wikidata | — | — | — | — | — | — | Facts | — | — | — | — | No |
| OpenStreetMap | — | — | — | — | — | — | Geo | — | — | — | — | No |
| Internet Archive | — | — | — | — | — | — | — | — | Yes | — | — | No |
| arXiv | — | Yes | — | — | — | — | — | — | — | — | — | No |
| Semantic Scholar | — | Yes | — | — | — | — | — | — | — | — | — | No* |
| Stack Exchange | — | — | — | — | — | Yes | — | — | — | — | — | No* |
| GitHub | — | — | — | — | — | Yes | — | — | — | — | — | No* |
| Wiby | Yes | — | — | — | — | — | — | — | — | — | — | No |
| OpenAlex | — | Yes | — | — | — | — | — | — | — | — | — | No |
| Europe PMC | — | Yes | — | — | — | — | — | — | — | — | — | No |
| Crossref | — | Yes | — | — | — | — | — | — | — | — | — | No |
| OpenAIRE | — | Yes | — | — | — | — | — | — | — | — | — | No |
| DOAJ | — | Yes | — | — | — | — | — | — | — | — | — | No |
| OpenCitations | — | — | — | — | — | — | — | — | — | — | Yes | No |
| Hacker News | — | — | — | — | — | — | — | Yes | — | — | — | No |
| GDELT | — | — | — | — | — | — | — | Yes | — | — | — | No |
| SEC EDGAR | — | — | — | — | — | — | — | — | — | — | — | No |
| World Bank | — | — | — | — | — | — | — | — | — | — | — | No |
| Open Library | — | — | Yes | — | — | — | — | — | — | — | — | No |
| ClinicalTrials.gov | — | — | — | — | Yes | — | — | — | — | — | — | No |
| Wikiquote | — | — | — | Quotes | — | — | — | — | — | — | — | No |
| Wikisource | — | — | — | Text | — | — | — | — | — | — | — | No |
| Tavily | — | — | — | — | — | — | — | — | — | — | — | Yes |
| SearXNG | Yes | — | — | — | — | — | — | — | — | — | — | No* |

\* No key required for baseline access (rate-limited); key increases quota.
