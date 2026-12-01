// @implements REQ-140
// Provider query dialects (REQ-140): one declarative record per provider says
// how a free-text query, quoted phrases, exclusions, `site:`, `filetype:` and
// `time_range` map onto that provider's API. An unknown provider passes its
// query through unchanged and reports the operators it could not apply.
//
// The compiler returns the provider-ready query plus a `constraints` object.
// Providers consume structured constraints (domains, date parameters) and the
// response reports what was applied versus lost.
import { parseQuery } from "./query.js";
import type { SearchOptions } from "./types.js";

export type DateFilterKind =
  | "none"
  | "from_publication_date"
  | "from_pub_date"
  | "submitted_date"
  | "created_since"
  | "numeric_filter"
  | "timespan"
  | "startdt"
  | "start_published_date"
  | "days"
  | "pub_year";

export type DomainFilterKind = "none" | "inline" | "include_domains" | "repo" | "domain";

export interface QueryDialect {
  /** Inline field prefixes the provider understands. */
  field_prefixes: { site?: string; filetype?: string; phrase?: string; exclusion?: string };
  boolean: "AND" | "OR" | "none";
  phrase: "quoted" | "field" | "none";
  exclusion: "minus" | "none";
  date_filter: DateFilterKind;
  domain_filter: DomainFilterKind;
  results_param: string;
  offset_param?: string;
  lossy?: string;
}

export interface QueryConstraints {
  /** Operator-free free text. */
  text: string;
  phrases: string[];
  exclusions: string[];
  sites: string[];
  filetypes: string[];
  time_range?: string;
  /** Date/domain parameters the compiler resolved for this provider. */
  params: Record<string, string>;
  applied: string[];
  lossy: string[];
}

export interface CompiledQuery {
  query: string;
  constraints: QueryConstraints;
}

export const DIALECTS: Record<string, QueryDialect> = {
  duckduckgo: {
    field_prefixes: { site: "site:", filetype: "filetype:", phrase: "", exclusion: "-" },
    boolean: "AND",
    phrase: "quoted",
    exclusion: "minus",
    date_filter: "none",
    domain_filter: "inline",
    results_param: "q",
    offset_param: "s",
  },
  mojeek: {
    field_prefixes: { site: "site:", phrase: "", exclusion: "-" },
    boolean: "AND",
    phrase: "quoted",
    exclusion: "minus",
    date_filter: "none",
    domain_filter: "inline",
    results_param: "q",
    offset_param: "s",
    lossy: "filetype: has no Mojeek filter",
  },
  marginalia: {
    field_prefixes: { phrase: "title:" },
    boolean: "AND",
    phrase: "field",
    exclusion: "none",
    date_filter: "none",
    domain_filter: "none",
    results_param: "query",
    lossy: "site:, filetype: and exclusions are not translated",
  },
  searxng: {
    field_prefixes: { site: "site:", filetype: "filetype:", phrase: "", exclusion: "-" },
    boolean: "AND",
    phrase: "quoted",
    exclusion: "minus",
    date_filter: "none",
    domain_filter: "inline",
    results_param: "q",
  },
  openalex: {
    field_prefixes: {},
    boolean: "AND",
    phrase: "quoted",
    exclusion: "none",
    date_filter: "from_publication_date",
    domain_filter: "none",
    results_param: "search",
    offset_param: "page",
    lossy: "site:, filetype: and exclusions have no OpenAlex filter",
  },
  crossref: {
    field_prefixes: {},
    boolean: "AND",
    phrase: "quoted",
    exclusion: "none",
    date_filter: "from_pub_date",
    domain_filter: "none",
    results_param: "query",
    offset_param: "offset",
    lossy: "site:, filetype: and exclusions have no Crossref filter",
  },
  europe_pmc: {
    field_prefixes: {},
    boolean: "AND",
    phrase: "quoted",
    exclusion: "none",
    date_filter: "pub_year",
    domain_filter: "none",
    results_param: "query",
    offset_param: "page",
    lossy: "site:, filetype: and exclusions have no Europe PMC filter",
  },
  arxiv: {
    field_prefixes: {},
    boolean: "AND",
    phrase: "quoted",
    exclusion: "none",
    date_filter: "submitted_date",
    domain_filter: "none",
    results_param: "search_query",
    offset_param: "start",
    lossy: "site:, filetype: and exclusions have no arXiv filter",
  },
  github: {
    field_prefixes: { site: "repo:", filetype: "extension:" },
    boolean: "AND",
    phrase: "quoted",
    exclusion: "minus",
    date_filter: "created_since",
    domain_filter: "repo",
    results_param: "q",
    lossy: "exclusions are passed as GitHub qualifiers",
  },
  hacker_news: {
    field_prefixes: {},
    boolean: "AND",
    phrase: "quoted",
    exclusion: "none",
    date_filter: "numeric_filter",
    domain_filter: "none",
    results_param: "query",
    lossy: "site:, filetype: and exclusions have no Hacker News filter",
  },
  gdelt: {
    field_prefixes: { site: "domain:" },
    boolean: "AND",
    phrase: "quoted",
    exclusion: "none",
    date_filter: "timespan",
    domain_filter: "domain",
    results_param: "query",
    lossy: "filetype: and exclusions have no GDELT filter",
  },
  sec_edgar: {
    field_prefixes: {},
    boolean: "AND",
    phrase: "quoted",
    exclusion: "none",
    date_filter: "startdt",
    domain_filter: "none",
    results_param: "q",
    lossy: "site:, filetype: and exclusions have no EDGAR filter",
  },
  exa: {
    field_prefixes: {},
    boolean: "AND",
    phrase: "quoted",
    exclusion: "none",
    date_filter: "start_published_date",
    domain_filter: "include_domains",
    results_param: "query",
    lossy: "filetype: and exclusions have no Exa filter",
  },
  tavily: {
    field_prefixes: {},
    boolean: "AND",
    phrase: "quoted",
    exclusion: "none",
    date_filter: "days",
    domain_filter: "include_domains",
    results_param: "query",
    lossy: "filetype: and exclusions have no Tavily filter",
  },
  yep: {
    field_prefixes: {},
    boolean: "AND",
    phrase: "quoted",
    exclusion: "none",
    date_filter: "days",
    domain_filter: "none",
    results_param: "query",
    lossy: "site:, filetype: and exclusions have no Yep filter",
  },
  wiby: {
    field_prefixes: {},
    boolean: "none",
    phrase: "none",
    exclusion: "none",
    date_filter: "none",
    domain_filter: "none",
    results_param: "q",
    lossy: "no operator dialect",
  },
  wikipedia: {
    field_prefixes: {},
    boolean: "AND",
    phrase: "quoted",
    exclusion: "none",
    date_filter: "none",
    domain_filter: "none",
    results_param: "srsearch",
    offset_param: "sroffset",
    lossy: "site:, filetype: and exclusions are not translated",
  },
};

// Providers with no operator dialect keep the A2 behaviour: operators are
// stripped and reported, not forwarded.
const NO_OPERATORS: QueryDialect = {
  field_prefixes: {},
  boolean: "none",
  phrase: "none",
  exclusion: "none",
  date_filter: "none",
  domain_filter: "none",
  results_param: "q",
};
for (const slug of [
  "wiktionary",
  "wikidata",
  "openstreetmap",
  "internet_archive",
  "semantic_scholar",
  "stack_exchange",
  "core",
  "world_bank",
  "jina",
]) {
  DIALECTS[slug] = NO_OPERATORS;
}

const RANGE_DAYS: Record<string, number> = { day: 1, week: 7, month: 30, year: 365 };

function isoDaysAgo(timeRange: string, now: Date): string {
  const days = RANGE_DAYS[timeRange] ?? 7;
  const d = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

function epochSecondsDaysAgo(timeRange: string, now: Date): string {
  const days = RANGE_DAYS[timeRange] ?? 7;
  return String(Math.floor((now.getTime() - days * 24 * 60 * 60 * 1000) / 1000));
}

function removeTerm(text: string, term: string): string {
  return text.replace(new RegExp(`(^|\\s)${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\s|$)`, "g"), " ").replace(/\s+/g, " ").trim();
}

// REQ-140: compile a raw query into a provider dialect. Unknown providers pass
// the raw query through unchanged (no dialect record).
export function compileQuery(raw: string, slug: string, timeRange?: string, now: Date = new Date()): CompiledQuery {
  const dialect = DIALECTS[slug];
  const parsed = parseQuery(raw);
  const constraints: QueryConstraints = {
    text: parsed.normalized,
    phrases: parsed.phrases,
    exclusions: parsed.exclusions,
    sites: parsed.sites,
    filetypes: parsed.filetypes,
    time_range: timeRange,
    params: {},
    applied: [],
    lossy: [],
  };
  if (!dialect) {
    // Passthrough: no dialect means no translation and no stripping.
    return { query: parsed.normalized, constraints };
  }

  // Start from the A2 form: operator syntax removed, terms retained.
  let text = parsed.normalized
    .replace(/\bsite:[^\s]+/gi, " ")
    .replace(/\bfiletype:[^\s]+/gi, " ")
    .replace(/"([^"]+)"/g, "$1")
    .replace(/(^|\s)-([^\s-][^\s]*)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();

  const parts: string[] = [text];

  for (const phrase of parsed.phrases) {
    if (dialect.phrase === "quoted") {
      text = removeTerm(text, phrase);
      parts.push(`"${phrase}"`);
      constraints.applied.push("phrase");
    } else if (dialect.phrase === "field" && dialect.field_prefixes.phrase) {
      text = removeTerm(text, phrase);
      parts.push(`${dialect.field_prefixes.phrase}"${phrase}"`);
      constraints.applied.push("phrase");
    } else {
      // Unsupported: the words remain ordinary query text.
      constraints.lossy.push("phrase");
    }
  }

  for (const term of parsed.exclusions) {
    if (dialect.exclusion === "minus") {
      text = removeTerm(text, term);
      parts.push(`-${term}`);
      constraints.applied.push("exclusion");
    } else {
      constraints.lossy.push("exclusion");
    }
  }

  for (const site of parsed.sites) {
    if (dialect.field_prefixes.site) {
      parts.push(`${dialect.field_prefixes.site}${site}`);
      constraints.applied.push("site");
    } else if (dialect.domain_filter === "include_domains") {
      constraints.applied.push("site");
    } else {
      constraints.lossy.push("site");
    }
  }

  for (const filetype of parsed.filetypes) {
    if (dialect.field_prefixes.filetype) {
      text = removeTerm(text, filetype);
      parts.push(`${dialect.field_prefixes.filetype}${filetype}`);
      constraints.applied.push("filetype");
    } else {
      constraints.lossy.push("filetype");
    }
  }

  // Recompute the free text after supported phrases/exclusions were moved into
  // operator form.
  constraints.text = text.replace(/\s+/g, " ").trim();
  parts[0] = constraints.text;
  let query = parts.filter(Boolean).join(" ").replace(/\s+/g, " ").trim();

  if (timeRange && dialect.date_filter !== "none") {
    const iso = isoDaysAgo(timeRange, now);
    switch (dialect.date_filter) {
      case "from_publication_date":
        constraints.params.filter = `from_publication_date:${iso}`;
        break;
      case "from_pub_date":
        constraints.params.filter = `from-pub-date:${iso}`;
        break;
      case "submitted_date":
        query = `${query} submittedDate:[${iso.replace(/-/g, "")}0000 TO 99991231235959]`;
        break;
      case "created_since":
        query = `${query} created:>=${iso}`;
        break;
      case "numeric_filter":
        constraints.params.numericFilters = `created_at_i>${epochSecondsDaysAgo(timeRange, now)}`;
        break;
      case "timespan":
        constraints.params.timespan = `${RANGE_DAYS[timeRange] ?? 7}d`;
        break;
      case "startdt":
        constraints.params.startdt = iso;
        break;
      case "start_published_date":
        constraints.params.startPublishedDate = iso;
        break;
      case "days":
        constraints.params.days = String(RANGE_DAYS[timeRange] ?? 7);
        break;
      case "pub_year":
        query = `${query} AND FIRST_PDATE:[${iso} TO *]`;
        break;
      default:
        break;
    }
    constraints.applied.push("time_range");
  }

  return { query, constraints };
}

/** Merge the compiler's date/domain parameters into a provider's URL params. */
export function applyConstraintParams(params: URLSearchParams, constraints?: SearchOptions["constraints"]): void {
  for (const [key, value] of Object.entries(constraints?.params ?? {})) params.set(key, value);
}
