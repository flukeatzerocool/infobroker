// @implements REQ-020a word-boundary REQ-020a scholarly-signals REQ-020a confidence-floor REQ-020a override REQ-020a reported-task-type
// Task-type classification for `search_web` selection (REQ-020a): maps a
// free-text query to one of the §7.1 task types by whole-word signal matching,
// falling back to semantic similarity against each type's prototype vocabulary
// only when no signal matches at all. Extracted from src/index.ts so the
// selection rule is unit-testable without an MCP round-trip; the ranker is
// injectable to keep the fallback deterministic.
//
// Signal weights: 2 = a distinctive token or phrase; 1 = a generic token that
// is only meaningful alongside another signal; 3 = a structured scholarly form
// (DOI, capitalised author–year, cited work). `MIN_SIGNAL_SCORE` is the
// confidence floor: a single generic token is not enough evidence to leave the
// general_web chain.
import { rankDocs, type RankedDoc } from "./embed.js";

// The searchable task types: every §7.1 type a `search_web` call can dispatch
// to. `content_fetch` is a renderer chain for `fetch_page`, not a search type,
// so it is deliberately absent (REQ-020a). Declared as a tuple so both the
// runtime validator and the tool's zod enum share one source.
export const SEARCHABLE_TASK_TYPES = [
  "general_web",
  "small_web",
  "encyclopedia",
  "definition",
  "structured_fact",
  "financial",
  "location",
  "academic",
  "books",
  "clinical_trials",
  "quotations",
  "primary_text",
  "code",
  "news",
  "archive",
  "semantic",
  "synthesis",
  "privacy_critical",
] as const;

export type SearchableTaskType = (typeof SEARCHABLE_TASK_TYPES)[number];

export interface Signal {
  keyword: string;
  weight: number;
}

// Signal table. Order is the §7.1 declaration order and doubles as the final
// tie-break, so selection is deterministic without depending on object order
// for scoring.
export const TASK_TYPE_SIGNALS: Record<SearchableTaskType, Signal[]> = {
  general_web: [
    { keyword: "search", weight: 1 },
    { keyword: "find", weight: 1 },
    { keyword: "look up", weight: 1 },
    { keyword: "research", weight: 1 },
    { keyword: "information about", weight: 1 },
  ],
  small_web: [
    { keyword: "blog", weight: 1 },
    { keyword: "personal site", weight: 2 },
    { keyword: "non-commercial", weight: 2 },
    { keyword: "indie", weight: 1 },
    { keyword: "small web", weight: 2 },
  ],
  encyclopedia: [
    { keyword: "encyclopedia", weight: 2 },
    { keyword: "wikipedia", weight: 2 },
    { keyword: "wiki", weight: 2 },
    { keyword: "biography", weight: 2 },
    { keyword: "biographical", weight: 2 },
    { keyword: "who was", weight: 2 },
  ],
  definition: [
    { keyword: "definition", weight: 2 },
    { keyword: "define", weight: 2 },
    { keyword: "meaning of", weight: 2 },
    { keyword: "etymology", weight: 2 },
    { keyword: "dictionary", weight: 2 },
    { keyword: "word", weight: 1 },
  ],
  structured_fact: [
    { keyword: "date", weight: 1 },
    { keyword: "statistic", weight: 2 },
    { keyword: "population", weight: 2 },
    { keyword: "birth", weight: 1 },
    { keyword: "death", weight: 1 },
    { keyword: "how many", weight: 1 },
    // REQ-021i: a measurable attribute names the fact the caller wants, so it
    // must outweigh the author-year academic signal on title-plus-year queries
    // ("Survivor Series 1997 attendance"). These are distinctive enough to be
    // decisive on their own.
    { keyword: "attendance", weight: 4 },
    { keyword: "percentage", weight: 4 },
    { keyword: "percent", weight: 4 },
    { keyword: "share of", weight: 3 },
    { keyword: "how much", weight: 2 },
    { keyword: "what date", weight: 2 },
    { keyword: "when did", weight: 2 },
    // REQ-021i names area and elevation as measurable attributes. The area
    // forms are phrasal because bare "area" is polysemous ("Bay Area news",
    // "area code"); elevation has no high-frequency non-attribute sense.
    { keyword: "area of", weight: 4 },
    { keyword: "surface area", weight: 4 },
    { keyword: "total area", weight: 4 },
    { keyword: "land area", weight: 4 },
    { keyword: "elevation", weight: 4 },
    { keyword: "elevation of", weight: 4 },
    { keyword: "elevation gain", weight: 4 },
    { keyword: "elevation above", weight: 4 },
  ],
  financial: [
    { keyword: "sec filing", weight: 2 },
    { keyword: "financial filing", weight: 2 },
    { keyword: "10-k", weight: 2 },
    { keyword: "10-q", weight: 2 },
    { keyword: "8-k", weight: 2 },
    { keyword: "edgar", weight: 2 },
    { keyword: "economic indicator", weight: 2 },
    { keyword: "gdp", weight: 2 },
    { keyword: "inflation", weight: 2 },
  ],
  location: [
    { keyword: "where is", weight: 2 },
    { keyword: "location of", weight: 2 },
    { keyword: "map of", weight: 2 },
    { keyword: "address of", weight: 2 },
    { keyword: "coordinates", weight: 2 },
    { keyword: "city", weight: 1 },
    { keyword: "place", weight: 1 },
    { keyword: "map", weight: 1 },
    { keyword: "geocode", weight: 2 },
  ],
  academic: [
    { keyword: "research paper", weight: 2 },
    { keyword: "journal of", weight: 2 },
    { keyword: "journal", weight: 2 },
    { keyword: "academic", weight: 2 },
    { keyword: "scholar", weight: 2 },
    { keyword: "thesis", weight: 2 },
    { keyword: "paper", weight: 1 },
    { keyword: "study", weight: 1 },
    { keyword: "preprint", weight: 2 },
    { keyword: "peer-reviewed", weight: 2 },
    { keyword: "et al", weight: 2 },
    { keyword: "citation", weight: 2 },
    { keyword: "literature review", weight: 2 },
    { keyword: "systematic review", weight: 2 },
    { keyword: "meta-analysis", weight: 2 },
    { keyword: "arxiv", weight: 2 },
    { keyword: "pubmed", weight: 2 },
    { keyword: "doi", weight: 2 },
  ],
  books: [
    { keyword: "book", weight: 1 },
    { keyword: "books", weight: 1 },
    { keyword: "novel", weight: 2 },
    { keyword: "isbn", weight: 3 },
    { keyword: "open library", weight: 3 },
    { keyword: "book by", weight: 3 },
    { keyword: "books by", weight: 3 },
    { keyword: "book about", weight: 2 },
    { keyword: "books about", weight: 2 },
    { keyword: "reading list", weight: 2 },
    { keyword: "first edition", weight: 2 },
    { keyword: "fiction", weight: 1 },
    { keyword: "nonfiction", weight: 2 },
  ],
  clinical_trials: [
    { keyword: "clinical trial", weight: 2 },
    { keyword: "clinical trials", weight: 2 },
    { keyword: "clinical study", weight: 2 },
    { keyword: "clinicaltrials.gov", weight: 3 },
    { keyword: "trial registry", weight: 2 },
    { keyword: "nct number", weight: 3 },
    { keyword: "interventional study", weight: 2 },
    { keyword: "recruiting trial", weight: 2 },
    { keyword: "recruiting trials", weight: 2 },
    { keyword: "randomized controlled trial", weight: 2 },
    { keyword: "randomised controlled trial", weight: 2 },
    { keyword: "placebo-controlled trial", weight: 2 },
    { keyword: "phase 1 trial", weight: 2 },
    { keyword: "phase 2 trial", weight: 2 },
    { keyword: "phase 3 trial", weight: 2 },
    { keyword: "phase 4 trial", weight: 2 },
  ],
  quotations: [
    { keyword: "quotation", weight: 3 },
    { keyword: "quotations", weight: 3 },
    { keyword: "quote", weight: 1 },
    { keyword: "quotes", weight: 1 },
    { keyword: "quoted", weight: 2 },
    { keyword: "who said", weight: 3 },
    { keyword: "quotes by", weight: 3 },
    { keyword: "quotes from", weight: 3 },
    { keyword: "famous quote", weight: 3 },
    { keyword: "famous quotes", weight: 3 },
    { keyword: "quote from", weight: 3 },
    { keyword: "wikiquote", weight: 3 },
  ],
  primary_text: [
    { keyword: "primary source", weight: 3 },
    { keyword: "primary sources", weight: 3 },
    { keyword: "full text", weight: 3 },
    { keyword: "original text", weight: 3 },
    { keyword: "original document", weight: 2 },
    { keyword: "historical document", weight: 2 },
    { keyword: "speech transcript", weight: 3 },
    { keyword: "wikisource", weight: 3 },
    { keyword: "constitution text", weight: 3 },
    { keyword: "treaty text", weight: 3 },
  ],
  code: [
    { keyword: "code", weight: 1 },
    { keyword: "programming", weight: 2 },
    { keyword: "error", weight: 1 },
    { keyword: "debug", weight: 2 },
    { keyword: "function", weight: 1 },
    { keyword: "api", weight: 1 },
    { keyword: "docs", weight: 1 },
    { keyword: "stack overflow", weight: 2 },
  ],
  news: [
    { keyword: "news", weight: 2 },
    { keyword: "breaking", weight: 2 },
    { keyword: "latest", weight: 1 },
    { keyword: "today", weight: 1 },
    { keyword: "current", weight: 1 },
  ],
  archive: [
    { keyword: "archive", weight: 2 },
    { keyword: "wayback", weight: 2 },
    { keyword: "past version", weight: 2 },
    { keyword: "historical", weight: 1 },
    { keyword: "old", weight: 1 },
  ],
  semantic: [
    { keyword: "similar to", weight: 2 },
    { keyword: "semantic", weight: 2 },
    { keyword: "conceptual", weight: 2 },
    { keyword: "like", weight: 1 },
    { keyword: "neural", weight: 1 },
  ],
  synthesis: [
    { keyword: "synthesize", weight: 2 },
    { keyword: "summarize sources", weight: 2 },
    { keyword: "comprehensive", weight: 1 },
    { keyword: "rag", weight: 1 },
  ],
  privacy_critical: [
    { keyword: "anonymous", weight: 2 },
    { keyword: "no tracking", weight: 2 },
    { keyword: "self-host", weight: 2 },
    { keyword: "private", weight: 1 },
  ],
};

// Kept for prototype construction (semantic fallback) and for callers that
// reason about the keyword vocabulary.
export const TASK_TYPE_KEYWORDS: Record<string, string[]> = Object.fromEntries(
  Object.entries(TASK_TYPE_SIGNALS).map(([type, signals]) => [type, signals.map((s) => s.keyword)]),
);

// Confidence floor: below this, the evidence is one generic token and the
// query keeps the general_web chain.
export const MIN_SIGNAL_SCORE = 2;

// Semantic-only classification may not select a chain that targets one narrow
// subject area. Routing a person's name to a geocoder is the failure this
// prevents, and the LSA score gives no warning (it scored location 1.00 for a
// biography query). Narrow chains need a literal signal (REQ-020a).
const NARROW_CHAINS = new Set<string>(["location", "structured_fact", "financial", "definition", "code", "academic", "books", "clinical_trials", "quotations", "primary_text"]);

// A DOI (10.NNNN/suffix) or a cited work title ("Mazer "Donald Trump Shoots
// the Match"" — a capitalized name followed by a >=3-word quoted title).
const DOI_RE = /\b10\.\d{4,9}\/\S+/;
const CITED_WORK_RE = /\b[A-Z][a-z'’-]+\s+["“]([^"”]{12,})["”]/;

// Explicit author-year citation grammar (REQ-020a). A surname is one
// capitalized ASCII token, optionally expanded to a particle chain such as
// "Van der Berg". Month and weekday names are never surnames.
const NAME_TOKEN = "[A-Z][A-Za-z'’-]+";
const NAME_PARTICLE = "(?:van|von|de|der|del|di|da|la|le|bin|al)";
const NAME_PATTERN = `${NAME_TOKEN}(?:(?:\\s+${NAME_PARTICLE})+\\s+${NAME_TOKEN})*`;
const YEAR_PATTERN = "(?:19|20)\\d{2}";
const ET_AL_CITATION_RE = new RegExp(
  `(?<![A-Za-z0-9])(${NAME_PATTERN})\\s+et\\s+al\\.?,?\\s+(${YEAR_PATTERN})\\b`,
  "u",
);
const PAREN_CITATION_RE = new RegExp(
  `(?<![A-Za-z0-9])(${NAME_PATTERN})\\s*\\(\\s*(${YEAR_PATTERN})\\s*\\)`,
  "u",
);
const COMMA_CITATION_RE = new RegExp(
  `(?<![A-Za-z0-9])(${NAME_PATTERN})\\s*,\\s*(${YEAR_PATTERN})\\b`,
  "u",
);
const SPACE_CITATION_RE = new RegExp(
  `(?<![A-Za-z0-9])(${NAME_PATTERN})\\s+(${YEAR_PATTERN})\\b`,
  "u",
);
const MONTH_DAY_TOKENS = new Set([
  "january", "february", "march", "april", "may", "june", "july", "august",
  "september", "october", "november", "december",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
  "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec",
  "mon", "tue", "tues", "wed", "thu", "thur", "thurs", "fri", "sat", "sun",
]);
const SCHOLARLY_CUE_TOKENS = new Set([
  "paper", "study", "journal", "arxiv", "doi", "preprint", "thesis", "citation", "review",
]);
const SCHOLARLY_CUE_RE =
  /(?<![A-Za-z0-9])(?:paper|study|journal|arxiv|doi|preprint|thesis|citation|review)(?![A-Za-z0-9])/i;
const LEAD_IN_RE = /(?:(?<![A-Za-z0-9])by|(?<![A-Za-z0-9])as|(?<![A-Za-z0-9])according\s+to)\s*$/i;

function isMonthOrDayName(name: string): boolean {
  return name
    .split(/\s+/)
    .some((token) => MONTH_DAY_TOKENS.has(token.toLowerCase()));
}

function hasLeadInBefore(query: string, nameStart: number): boolean {
  return LEAD_IN_RE.test(query.slice(0, nameStart));
}

function hasOtherCapitalizedTokenBeforeYear(
  query: string,
  nameStart: number,
  nameEnd: number,
  yearStart: number,
): boolean {
  const prefix = query.slice(0, nameStart);
  const leadMatch = prefix.match(LEAD_IN_RE);
  const beforeName = leadMatch ? prefix.slice(0, prefix.length - leadMatch[0].length) : prefix;
  const remainder = `${beforeName} ${query.slice(nameEnd, yearStart)}`;
  for (const match of remainder.matchAll(/[A-Z][A-Za-z'’-]+/g)) {
    if (!SCHOLARLY_CUE_TOKENS.has(match[0].toLowerCase())) return true;
  }
  return false;
}

export function isExplicitAuthorYearCitation(query: string): boolean {
  // Et al. form: Name et al. YYYY always carries citation context.
  for (const match of query.matchAll(new RegExp(ET_AL_CITATION_RE.source, "gu"))) {
    const name = match[1] ?? "";
    if (!isMonthOrDayName(name)) return true;
  }

  // Name YYYY, Name (YYYY), and Name, YYYY require an explicit scholarly cue
  // token or a citation lead-in, and no other capitalized token before the year.
  for (const pattern of [PAREN_CITATION_RE, COMMA_CITATION_RE, SPACE_CITATION_RE]) {
    for (const match of query.matchAll(new RegExp(pattern.source, "gu"))) {
      const name = match[1] ?? "";
      if (isMonthOrDayName(name)) continue;
      const nameStart = match.index ?? 0;
      const nameEnd = nameStart + name.length;
      const year = match[2] ?? "";
      const yearStart = nameStart + match[0].indexOf(year, name.length);
      const hasContext = SCHOLARLY_CUE_RE.test(query) || hasLeadInBefore(query, nameStart);
      if (!hasContext) continue;
      if (!hasOtherCapitalizedTokenBeforeYear(query, nameStart, nameEnd, yearStart)) return true;
    }
  }
  return false;
}
const SCHOLARLY_WEIGHT = 3;
// An NCT accession is a structured registry identifier: like a DOI, it is
// decisive on its own for the trial chain.
const STRUCTURED_ID_WEIGHT = 3;
const NCT_ACCESSION_RE = /\bNCT\d{8}\b/;

const PHRASE_RE_CACHE = new Map<string, RegExp>();

function phraseRe(phrase: string): RegExp {
  let re = PHRASE_RE_CACHE.get(phrase);
  if (!re) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Whole-word match: a signal may not match inside a longer word
    // ("city" must not fire inside "capacity", "date" not inside "update").
    re = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "iu");
    PHRASE_RE_CACHE.set(phrase, re);
  }
  return re;
}

function citedWorkMatches(query: string): boolean {
  const m = query.match(CITED_WORK_RE);
  if (!m) return false;
  // Require a real title (>=3 words) so a product name in quotes
  // ('Apple "iPhone 15"') does not read as a cited work.
  return m[1].trim().split(/\s+/).length >= 3;
}

interface TypeScore {
  type: SearchableTaskType;
  score: number;
  maxWeight: number;
  longest: number;
}

function scoreType(type: SearchableTaskType, lower: string, raw: string): TypeScore {
  const signals = TASK_TYPE_SIGNALS[type];
  const matched = new Set<string>();
  let score = 0;
  let maxWeight = 0;
  let longest = 0;

  for (const signal of signals) {
    if (!phraseRe(signal.keyword).test(lower)) continue;
    if (matched.has(signal.keyword)) continue;
    matched.add(signal.keyword);
    score += signal.weight;
    maxWeight = Math.max(maxWeight, signal.weight);
    longest = Math.max(longest, signal.keyword.length);
  }

  // Structured scholarly evidence is decisive on its own and strengthens an
  // existing keyword hit. The author–year signal reads the raw query because
  // the surname's capitalization is part of the evidence; the DOI is folded.
  if (type === "academic" && (DOI_RE.test(lower) || isExplicitAuthorYearCitation(raw) || citedWorkMatches(raw))) {
    score += SCHOLARLY_WEIGHT;
    maxWeight = Math.max(maxWeight, SCHOLARLY_WEIGHT);
  }

  // An NCT accession names a registry record even when no trial phrase is
  // present ("NCT05977088").
  if (type === "clinical_trials" && NCT_ACCESSION_RE.test(raw)) {
    score += STRUCTURED_ID_WEIGHT;
    maxWeight = Math.max(maxWeight, STRUCTURED_ID_WEIGHT);
  }

  return { type, score: Math.min(score, 5), maxWeight, longest };
}

function scoredSignals(query: string): TypeScore[] {
  const lower = query.toLowerCase();
  return SEARCHABLE_TASK_TYPES
    .map((type) => scoreType(type, lower, query))
    .filter((s) => s.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.maxWeight - a.maxWeight ||
        b.longest - a.longest ||
        SEARCHABLE_TASK_TYPES.indexOf(a.type) - SEARCHABLE_TASK_TYPES.indexOf(b.type),
    );
}

function selectScored(query: string): TypeScore | null {
  return scoredSignals(query)[0] ?? null;
}

export interface TaskTypeCandidate {
  taskType: string;
  score: number;
}

// REQ-131: the ranked classification, so a caller can tell a confident winner
// from two equally supported requirements instead of receiving only the winner.
export function classifyTaskCandidates(query: string): TaskTypeCandidate[] {
  return scoredSignals(query).map((scored) => ({ taskType: scored.type, score: scored.score }));
}

export type Ranker = (query: string, docs: string[], modelName?: string) => RankedDoc[];

export function classifyTaskType(task: string, ranker: Ranker = rankDocs): string {
  const best = selectScored(task);
  if (best) {
    // A matched signal below the floor is ambiguous evidence: stay on the
    // general_web chain rather than let the semantic ranker arbitrate.
    return best.score >= MIN_SIGNAL_SCORE ? best.type : "general_web";
  }

  // No literal signal: fall back to semantic similarity against each task
  // type's prototype vocabulary (REQ-020a). A high bar keeps ambiguous queries
  // on the general_web chain, and a narrow chain is never selected this way.
  try {
    const types = Object.keys(TASK_TYPE_KEYWORDS);
    const prototypes = types.map((t) => TASK_TYPE_KEYWORDS[t].join(" "));
    const ranked = ranker(task, prototypes, "lsa");
    if (ranked.length > 0 && ranked[0].score >= 0.5) {
      const candidate = types[ranked[0].index];
      if (candidate && !NARROW_CHAINS.has(candidate)) return candidate;
    }
  } catch {
    // Model unavailable — keep the general_web default.
  }
  return "general_web";
}

export interface TaskTypeResolution {
  taskType: string;
  source: "auto" | "override";
  error?: { message: string; remediation: string };
}

export function isSearchableTaskType(value: string): value is SearchableTaskType {
  return (SEARCHABLE_TASK_TYPES as readonly string[]).includes(value);
}

// REQ-020a: a caller-supplied task type bypasses classification; an unknown
// value is rejected rather than silently ignored.
export function resolveTaskType(query: string, override?: string, ranker: Ranker = rankDocs): TaskTypeResolution {
  if (override !== undefined) {
    if (!isSearchableTaskType(override)) {
      return {
        taskType: "general_web",
        source: "override",
        error: {
          message: `Unknown task_type "${override}"`,
          remediation: `Use one of: ${SEARCHABLE_TASK_TYPES.join(", ")}`,
        },
      };
    }
    return { taskType: override, source: "override" };
  }
  return { taskType: classifyTaskType(query, ranker), source: "auto" };
}
