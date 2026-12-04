# Third-party notices

Infobroker is MIT-licensed. It bundles and talks to third-party software and
data sources whose terms are summarised here. The full licence texts ship with
each dependency in `node_modules`; this file is the shipped summary. The
repository-only register at `docs/third-party-register.md` carries the
per-provider review detail.

## Runtime dependencies

| Package | Licence | Copyright |
|---|---|---|
| `@modelcontextprotocol/sdk` | MIT | Model Context Protocol contributors |
| `cheerio` | MIT | Cheerio contributors |
| `tldts` | MIT | Rémi B. and contributors |
| `zod` | MIT | Colin McDonnell and contributors |

The permissive MIT notices of the runtime dependency tree apply to their
respective copyright holders. Their transitive dependencies are likewise
permissively licensed (MIT, ISC, BSD, Apache-2.0); see
`node_modules/*/LICENSE` for the authoritative text.

## Provider data and terms

Infobroker calls public search, academic, archive, and reference APIs. Each
provider's terms govern the data it returns, and provider data remains subject
to those terms even when Infobroker normalises it:

- **DuckDuckGo** is the free general-web primary. Its terms do not grant an
  explicit automated-access licence; the accepted interpretation risk is
  recorded in D-150.
- **Semantic Scholar** is retained as a named non-commercial metadata
  exception (S2 Data License, CC BY-NC / ODC-BY). Commercial users can disable
  it in `config.local.json`.
- **Wikipedia / Wiktionary** content is CC BY-SA 4.0 / GFDL; **Wikidata** is
  CC0 1.0; **OpenStreetMap** data is ODbL 1.0; **World Bank** data is
  CC BY 4.0; **OpenAlex** data is CC0 1.0; **OpenCitations** data is CC0 1.0
  (API documentation CC BY 4.0); **Stack Exchange** content is CC BY-SA 4.0.
- **arXiv**, **Internet Archive**, **Europe PMC**, **OpenAIRE**, **DOAJ**, and
  **Crossref** records carry per-record or per-item licences; infobroker
  copies a licence URL when the provider supplies one and never claims a
  licence the record does not state.
- **Open Library** is a keyless book catalogue. The Internet Archive asserts
  no new rights over the database, but existing rights may apply to some
  contributions; infobroker reads metadata only and never book text. Commercial
  use is conditional on low volume, and bulk use is excluded.
- **ClinicalTrials.gov** is a U.S. Government trial registry. The NLM terms
  require attribution to ClinicalTrials.gov, current data, a stated processing
  date, and no proprietary claim over the database, and warn that some records
  may carry third-party copyright outside the United States. Infobroker reads
  summary `/studies` records only, links to each live study page, and displays
  the record's last-update date; no subject-level data, documents, or bulk
  download are read. Commercial use is conditional on those terms.
- **Wikiquote** is a MediaWiki quotation project. Its selection and
  arrangement is CC BY-SA 4.0 / GFDL, but many individual quotations are
  copyrighted and used under fair use, so commercial reuse of a quotation
  follows that quotation's own status. Infobroker reads the search endpoint
  only and returns the page title, a short search snippet, the page URL, and
  the Wikiquote attribution; it never fetches or redistributes page text.
- **Wikisource** is a MediaWiki primary-text library. Every hosted work is
  public domain or released under a free licence, fair use is prohibited, and
  each page states its own licence. Infobroker reads the search endpoint only
  and returns the page title, a short search snippet, and the page URL; it
  never fetches or redistributes page text.
- **GDELT**, **SEC EDGAR**, **Hacker News**, **GitHub**, **Tavily**, **Jina
  Reader**, **Wiby**, and **SearXNG** remain subject to their own terms. A
  self-hosted SearXNG forwards queries to the upstream engines its operator
  enables.

Attribution is carried on the result when the provider requires it
(`attribution`, `license`, `license_url`).
