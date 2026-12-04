# Third-party register

One row per configured provider and per runtime npm dependency. The
`check-third-party-register` gate parses `config.json` (excluding
`native_fetch`, the inline fallback) and fails when a configured provider has
no row or a provider row names a component the configuration no longer ships.
Dependency rows are exempt from the reverse check. Review cadence is quarterly;
the owner is the maintainer.

This register records the licence and terms position, not legal advice. Where
the position is an interpretation, the row says so and `DECISIONS.md` holds the
ruling (D-150 for DuckDuckGo and Semantic Scholar).

| Component | Kind | Version / API | Licence / terms | Commercial use | Attribution required | Terms URL | Docs / changelog URL | Last checked | Cadence | Owner | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `duckduckgo` | provider | HTML + autocomplete | DuckDuckGo terms; access-policy interpretation accepted | yes (accepted risk, D-150) | no | https://duckduckgo.com/terms | https://duckduckgo.com/api | 2026-12-02 | quarterly | maintainer | Free general-web primary. The terms do not grant an explicit API licence for automated use; D-150 records the accepted interpretation risk because no free broad replacement exists. |
| `jina` | provider | Jina Reader HTTP | Jina Reader terms; free tier | yes on the free tier | no | https://jina.ai/terms/ | https://jina.ai/reader/ | 2026-12-02 | quarterly | maintainer | Primary content renderer. Check rate and attribution terms before a paid tier. |
| `wikipedia` | provider | MediaWiki API | CC BY-SA 4.0 / GFDL content; API terms | yes | yes (content) | https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use | https://www.mediawiki.org/wiki/API:Main_page | 2026-12-02 | quarterly | maintainer | Attribution follows the content licence when text is reused. |
| `wiktionary` | provider | MediaWiki API | CC BY-SA 4.0 / GFDL content; API terms | yes | yes (content) | https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use | https://www.mediawiki.org/wiki/API:Main_page | 2026-12-02 | quarterly | maintainer | Same API and terms as Wikipedia. |
| `wikidata` | provider | Wikidata API | CC0 1.0 | yes | no | https://www.wikidata.org/wiki/Wikidata:Licensing | https://www.wikidata.org/w/api.php | 2026-12-02 | quarterly | maintainer | Structured facts are public domain. |
| `openstreetmap` | provider | Nominatim HTTP | ODbL 1.0 | yes | yes | https://www.openstreetmap.org/copyright | https://nominatim.org/release-docs/latest/api/Overview/ | 2026-12-02 | quarterly | maintainer | Results carry the OSM credit and ODbL label. |
| `internet_archive` | provider | Wayback + advanced search | Internet Archive terms; per-item licences vary | conditional | yes (per item) | https://archive.org/about/terms.php | https://archive.org/developers/ | 2026-12-02 | quarterly | maintainer | Only metadata and snapshots are read; item reuse follows each item's licence. |
| `arxiv` | provider | arXiv API | arXiv API terms; per-paper licences | conditional | yes (per paper) | https://info.arxiv.org/help/api/tou.html | https://info.arxiv.org/help/api/index.html | 2026-12-02 | quarterly | maintainer | Metadata is reusable; abstracts and full text follow the paper licence. |
| `semantic_scholar` | provider | S2 Graph API | S2 Data License (CC BY-NC / ODC-BY) | no (non-commercial exception, D-150) | yes | https://www.semanticscholar.org/product/api/license | https://api.semanticscholar.org/ | 2026-12-02 | quarterly | maintainer | Retained as a named non-commercial exception for citation and snowball coverage; commercial users can disable it. |
| `stack_exchange` | provider | Stack Exchange API | CC BY-SA 4.0 content; API terms | yes | yes | https://stackoverflow.com/help/licensing | https://api.stackexchange.com/docs | 2026-12-02 | quarterly | maintainer | Results carry the owner and CC-BY-SA credit. |
| `github` | provider | GitHub REST API | GitHub API terms; repository licences vary | yes | no (API metadata) | https://docs.github.com/en/site-policy/github-terms/github-terms-of-service | https://docs.github.com/en/rest | 2026-12-02 | quarterly | maintainer | Code reuse follows each repository's licence. |
| `wiby` | provider | HTML search | Wiby terms; small-web directory | check terms | no | https://wiby.me/ | https://wiby.me/about/ | 2026-12-02 | quarterly | maintainer | Free second general-web source. |
| `openalex` | provider | OpenAlex API | CC0 1.0 | yes | no | https://docs.openalex.org/how-to-use-the-api/api-overview | https://docs.openalex.org/ | 2026-12-02 | quarterly | maintainer | Results carry the CC0 label. |
| `europe_pmc` | provider | Europe PMC REST | Europe PMC terms; per-record licences | conditional | yes (per record) | https://europepmc.org/terms | https://europepmc.org/RestfulWebService | 2026-12-02 | quarterly | maintainer | Open-access subset is reusable; other records follow their licence. |
| `crossref` | provider | Crossref REST API | Crossref metadata terms | yes | no (metadata) | https://www.crossref.org/operations-and-sustainability/#terms | https://api.crossref.org/swagger-ui/index.html | 2026-12-02 | quarterly | maintainer | Results copy the record's licence URL when present. |
| `openaire` | provider | OpenAIRE Graph API | OpenAIRE terms; per-record licences | conditional | yes (per record) | https://www.openaire.eu/privacy-policy | https://graph.openaire.eu/docs/ | 2026-12-02 | quarterly | maintainer | Free keyless research graph; reuse follows each record's licence. |
| `doaj` | provider | DOAJ API v4 | DOAJ metadata CC0; article licences vary | yes (metadata) | no (metadata) | https://doaj.org/terms | https://doaj.org/api/v4/docs | 2026-12-02 | quarterly | maintainer | Journal article licences are recorded per article. |
| `opencitations` | provider | Index REST API v2.2.0 | CC0 1.0 (data); API documentation CC BY 4.0 | yes | no | https://opencitations.net/ | https://opencitations.net/index/api/v2 | 2026-12-03 | quarterly | maintainer | Keyless citation graph used only for DOI citation enrichment; 180 requests/minute per IP; an access token is encouraged but optional. |
| `open_library` | provider | Open Library Search API | Internet Archive / Open Library terms; no new rights asserted, existing rights may apply | conditional (low-volume, non-bulk) | no (metadata) | https://openlibrary.org/developers/licensing | https://openlibrary.org/dev/docs/api/search | 2026-12-03 | quarterly | maintainer | Keyless book search. Metadata only; individual works may carry existing rights. The API asks for an identifying User-Agent and caps unidentified traffic at 1 req/s (3 req/s identified); not for bulk or high-traffic commercial use. |
| `clinical_trials` | provider | ClinicalTrials.gov API v2 | U.S. Government work; NLM Terms require attribution, currency, and no proprietary claims; some records may carry third-party copyright outside the U.S. | conditional (attribute ClinicalTrials.gov, keep the data current, state modifications) | yes | https://clinicaltrials.gov/about-site/terms-conditions | https://clinicaltrials.gov/data-api/api | 2026-12-03 | quarterly | maintainer | Keyless trial-registry search over the summary `/studies` endpoint; no subject-level data, documents, or bulk download. Each result links to its live `/study/NCT...` page and carries the record's last-update date. The API publishes no rate limit; the adapter throttles to 1 request/second with a 15-second timeout. |
| `hacker_news` | provider | Algolia HN API | Hacker News / Algolia terms | check terms | no | https://www.ycombinator.com/legal/ | https://hn.algolia.com/api | 2026-12-02 | quarterly | maintainer | Story metadata via the public Algolia endpoint. |
| `gdelt` | provider | GDELT DOC 2.0 API | GDELT terms; free | yes | yes | https://www.gdeltproject.org/about.html | https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/ | 2026-12-02 | quarterly | maintainer | Results carry the GDELT credit. |
| `sec_edgar` | provider | EDGAR full-text search | US Government public domain | yes | no | https://www.sec.gov/os/webmaster-faq | https://efts.sec.gov/LATEST/search-index?q=test | 2026-12-02 | quarterly | maintainer | Public filings. |
| `world_bank` | provider | World Bank API | CC BY 4.0 | yes | yes | https://datacatalog.worldbank.org/public-licenses | https://datahelpdesk.worldbank.org/knowledgebase/topics/125589 | 2026-12-02 | quarterly | maintainer | Results carry the World Bank credit and CC-BY label. |
| `tavily` | provider | Tavily Search API | Tavily terms; free tier | yes on the free tier | no | https://tavily.com/terms | https://docs.tavily.com/ | 2026-12-02 | quarterly | maintainer | Ships disabled; keyed synthesis provider on its free tier. |
| `searxng` | provider | Self-hosted JSON API | AGPL-3.0 (software); upstream engine terms vary | yes (self-hosted) | no | https://docs.searxng.org/ | https://docs.searxng.org/dev/search_api.html | 2026-12-02 | quarterly | maintainer | Ships disabled; the operator is responsible for the upstream engines they enable. |
| `@modelcontextprotocol/sdk` | dependency | ^1.30.0 | MIT | yes | no | https://github.com/modelcontextprotocol/typescript-sdk/blob/main/LICENSE | https://github.com/modelcontextprotocol/typescript-sdk | 2026-12-02 | quarterly | maintainer | Runtime dependency. |
| `cheerio` | dependency | ^1.0.0 | MIT | yes | no | https://github.com/cheeriojs/cheerio/blob/main/LICENSE | https://github.com/cheeriojs/cheerio | 2026-12-02 | quarterly | maintainer | Runtime dependency; HTML parsing for scraping providers. |
| `tldts` | dependency | ^7.4.10 | MIT | yes | no | https://github.com/remusao/tldts/blob/master/LICENSE | https://github.com/remusao/tldts | 2026-12-02 | quarterly | maintainer | Runtime dependency; public-suffix handling. |
| `zod` | dependency | ^4.4.3 | MIT | yes | no | https://github.com/colinhacks/zod/blob/master/LICENSE | https://github.com/colinhacks/zod | 2026-12-02 | quarterly | maintainer | Runtime dependency; tool-input validation. |

## Pilot decisions

The licence pilots are evaluated here; a rejected pilot is not configured, so
its row is not a provider row and the register gate ignores it.

| Pilot | Kind | Decision | Reason | Date |
|---|---|---|---|---|
| `openfda` | pilot | rejected | Canonical DailyMed URLs carry the label id only in the query string; the URL identity rule strips it, so distinct labels collapse. See D-165. | 2026-12-03 |
