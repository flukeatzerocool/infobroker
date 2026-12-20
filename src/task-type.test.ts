// @implements REQ-020a word-boundary REQ-020a scholarly-signals REQ-020a confidence-floor REQ-020a override REQ-020a reported-task-type REQ-020a narrow-chain-guard
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  classifyTaskType,
  resolveTaskType,
  isSearchableTaskType,
  isExplicitAuthorYearCitation,
  TASK_TYPE_KEYWORDS,
  SEARCHABLE_TASK_TYPES,
  MIN_SIGNAL_SCORE,
  type Ranker,
} from "./task-type.js";

describe("classifyTaskType (REQ-020a)", () => {
  it("selects a task type by literal keyword", () => {
    expect(classifyTaskType("what is the definition of serendipity")).toBe("definition");
    expect(classifyTaskType("latest news on the merger")).toBe("news");
    expect(classifyTaskType("arxiv paper on transformers")).toBe("academic");
    expect(classifyTaskType("10-K filing for acme corp")).toBe("financial");
    expect(classifyTaskType("where is the eiffel tower")).toBe("location");
  });

  // REQ-020a word-boundary: a signal may not match inside a longer word.
  it("matches whole words, not substrings", () => {
    expect(classifyTaskType("capacity of the Suez Canal")).not.toBe("location"); // "city" in capacity
    expect(classifyTaskType("capacity of the Suez Canal")).toBe("general_web");
    expect(classifyTaskType("update on the election results")).not.toBe("structured_fact"); // "date" in update
    expect(classifyTaskType("update on the election results")).toBe("general_web");
    expect(classifyTaskType("gold standard history")).toBe("general_web"); // "old" in gold
  });

  // REQ-020a scholarly-signals: DOI, explicit author–year citation, and cited work.
  it("recognises scholarly signals", () => {
    expect(classifyTaskType("10.1038/nature12373")).toBe("academic");
    expect(classifyTaskType("Smith et al. 2020 attention mechanisms")).toBe("academic");
    expect(classifyTaskType("Smith (2020) paper on attention mechanisms")).toBe("academic");
    expect(classifyTaskType("Smith, 2020 paper on attention mechanisms")).toBe("academic");
    expect(classifyTaskType("as Smith 2020 shows")).toBe("academic");
    expect(classifyTaskType("Van der Berg (2020) paper on citation networks")).toBe("academic");
    expect(classifyTaskType("peer-reviewed studies on sleep deprivation")).toBe("academic");
    expect(classifyTaskType('Sharon Mazer "Donald Trump Shoots the Match" TDR Drama Review')).toBe("academic");
    expect(classifyTaskType('Abraham Riesman "Trump Is a Pro Wrestler"')).toBe("academic");
  });

  // REQ-020a explicit-author-year: the pure grammar branches accept only
  // citation context, never a bare entity-year or month-year pair.
  it("matches explicit author year citation context only", () => {
    for (const query of [
      "Smith et al. 2020 attention mechanisms",
      "Smith (2020) paper on attention mechanisms",
      "Smith, 2020 paper on attention mechanisms",
      "as Smith 2020 shows",
      "by Smith 2020",
      "according to Smith 2020",
      "Van der Berg (2020) paper on citation networks",
      "Smith 2020 paper on attention mechanisms",
      "Smith 2020 study of attention",
    ]) {
      expect(isExplicitAuthorYearCitation(query), query).toBe(true);
    }
    for (const query of [
      "November 2026",
      "Nvidia 2026",
      "Taiwan 2025",
      "in Taiwan 2025",
      "Nvidia, 2024",
      "Smith 2020 attention mechanisms",
      "Mazer 1997",
      "Taylor Swift 2024 tour",
      "Jensen Huang stepped down Nvidia 2026",
      "Jensen Huang reinstated Nvidia board November 2026",
      "Jensen Huang night market Taiwan 2026 food stalls",
      "Jensen Huang resigns November 2026 timeline",
      "Jensen Huang leather jacket blue cotton CBS interview November 2026",
      "Nvidia board reinstatement Huang conditions governance November 2026",
      "Jensen Huang would not build Nvidia again knowing the cost April 2026 How I Built This",
      "why Nvidia board reinstated Jensen Huang strategic dependence irreplaceable November 2026",
    ]) {
      expect(isExplicitAuthorYearCitation(query), query).toBe(false);
    }
  });

  // REQ-020a session-banner-queries: the eight review queries plus entity-year
  // and month-year controls stay on the general_web chain.
  it("keeps session banner queries and entity year controls off academic", () => {
    for (const query of [
      "Jensen Huang stepped down Nvidia 2026",
      "Jensen Huang reinstated Nvidia board November 2026",
      "Jensen Huang night market Taiwan 2026 food stalls",
      "Jensen Huang resigns November 2026 timeline",
      "Jensen Huang leather jacket blue cotton CBS interview November 2026",
      "Nvidia board reinstatement Huang conditions governance November 2026",
      "Jensen Huang would not build Nvidia again knowing the cost April 2026 How I Built This",
      "why Nvidia board reinstated Jensen Huang strategic dependence irreplaceable November 2026",
      "November 2026",
      "Nvidia 2026",
      "Taiwan 2026",
      "April 2026",
      "Nvidia 2024",
      "Tesla 2024",
      "Taiwan 2025",
      "Taylor Swift 2024 tour",
      "in Taiwan 2025",
      "Nvidia, 2024",
      "Smith 2020 attention mechanisms",
      "Mazer 1997",
    ]) {
      expect(classifyTaskType(query, () => []), query).toBe("general_web");
    }
  });

  it("does not treat a bare quoted phrase as a cited work", () => {
    expect(classifyTaskType('"coffee shops in berlin"')).toBe("general_web");
    expect(classifyTaskType('best "coffee shops in berlin"')).toBe("general_web");
  });

  it("prefers the specific signal over a generic one", () => {
    expect(classifyTaskType("research paper on transformer architectures")).toBe("academic");
    expect(classifyTaskType("journal of machine learning research transformer scaling")).toBe("academic");
  });

  // REQ-021i: an explicitly named measurable attribute is decisive even when a
  // title-plus-year token would otherwise read as an author-year citation.
  // @implements REQ-021i measurable-attribute
  it("routes measurable-attribute queries to structured_fact", () => {
    expect(classifyTaskType("Survivor Series 1997 attendance")).toBe("structured_fact");
    expect(classifyTaskType("WrestleMania 23 attendance")).toBe("structured_fact");
    expect(classifyTaskType("what percent of Americans trust news")).toBe("structured_fact");
    expect(classifyTaskType("US trust in news percentage 2025")).toBe("structured_fact");
    expect(classifyTaskType("what date did the Montreal Screwjob happen")).toBe("structured_fact");
    // Guards: the decisive tokens do not disturb the existing routes.
    expect(classifyTaskType("population of Austin")).toBe("structured_fact");
    expect(classifyTaskType("Smith et al. 2020 attention mechanisms")).toBe("academic");
    expect(classifyTaskType("capacity of the Suez Canal")).toBe("general_web");
  });

  // REQ-021i: area and elevation are measurable attributes the fact resolver
  // already maps; the classifier must route the natural query forms to it.
  it("routes area and elevation queries to structured_fact", () => {
    for (const query of [
      "area of Testville",
      "surface area of Testville",
      "total area of Testville",
      "land area of Testville",
      "elevation of Denver",
      "Denver elevation",
      "elevation gain",
      "elevation above sea level",
    ]) {
      expect(classifyTaskType(query), query).toBe("structured_fact");
    }
    // The signal table carries every form, so dropping one cannot be masked by
    // a broader form still routing the same probe.
    for (const keyword of ["area of", "surface area", "total area", "land area", "elevation"]) {
      expect(TASK_TYPE_KEYWORDS.structured_fact, keyword).toContain(keyword);
    }
    // Guards: bare "area" is not a signal, so a place/news phrase stays put.
    expect(classifyTaskType("Bay Area news")).not.toBe("structured_fact");
    // Accepted misroutes (P3): the phrase form is polysemous; the resolver
    // reports not_found rather than computing a value.
    expect(classifyTaskType("area of law")).toBe("structured_fact");
    expect(classifyTaskType("area of study")).toBe("structured_fact");
    expect(classifyTaskType("area of expertise")).toBe("structured_fact");
    expect(classifyTaskType("angle of elevation")).toBe("structured_fact");
  });

  it("recognises biography queries", () => {
    expect(classifyTaskType("Ada Lovelace biography")).toBe("encyclopedia");
    expect(classifyTaskType("who was Marie Curie")).toBe("encyclopedia");
  });

  // REQ-020a: a literal book signal (author list, edition, ISBN) selects the
  // books chain; the polysemous "book" verb stays on general_web.
  it("routes book lookups to the books chain", () => {
    expect(classifyTaskType("books by Toni Morrison")).toBe("books");
    expect(classifyTaskType("ISBN 9780141439518")).toBe("books");
    expect(classifyTaskType("book a flight to Paris")).toBe("general_web");
    expect(classifyTaskType("paper")).toBe("general_web");
  });

  // REQ-020a: a literal trial signal selects the registry chain; the
  // polysemous "court trial" stays on general_web.
  it("routes trial lookups to the clinical_trials chain", () => {
    expect(classifyTaskType("recruiting clinical trials for Alzheimer's disease")).toBe("clinical_trials");
    expect(classifyTaskType("NCT05977088")).toBe("clinical_trials");
    expect(classifyTaskType("randomized controlled trial of aspirin")).toBe("clinical_trials");
    expect(classifyTaskType("clinical trial results")).toBe("clinical_trials");
    expect(classifyTaskType("court trial in London")).toBe("general_web");
    expect(classifyTaskType("paper")).toBe("general_web");
  });

  // REQ-020a confidence-floor: one generic token is not enough evidence.
  it("keeps general_web when only a generic signal matches", () => {
    expect(MIN_SIGNAL_SCORE).toBe(2);
    expect(classifyTaskType("paper")).toBe("general_web");
    expect(classifyTaskType("map")).toBe("general_web");
  });

  // REQ-020a override.
  it("uses a caller-supplied task type without reclassifying", () => {
    const q = 'Sharon Mazer "Donald Trump Shoots the Match" TDR Drama Review';
    expect(resolveTaskType(q, "academic")).toEqual({ taskType: "academic", source: "override" });
    // The override wins even when it contradicts the automatic classification.
    expect(resolveTaskType("latest news on the merger", "academic").taskType).toBe("academic");
    // Auto path is unchanged when no override is supplied.
    expect(resolveTaskType(q)).toEqual({ taskType: "academic", source: "auto" });
  });

  it("rejects an unknown or non-searchable task type", () => {
    for (const bad of ["content_fetch", "scholarly", ""]) {
      const resolved = resolveTaskType("any query", bad);
      expect(resolved.error, `expected "${bad}" to be rejected`).toBeDefined();
      expect(resolved.error?.remediation).toContain("academic");
    }
    expect(isSearchableTaskType("content_fetch")).toBe(false);
    expect(SEARCHABLE_TASK_TYPES).toHaveLength(18);
  });

  // REQ-020a: literal quotation and primary-text signals select the reference
  // chains; the polysemous "quote"/"quotes" stays on general web because it is
  // a one-point signal.
  it("routes quotation lookups to the quotations chain", () => {
    expect(classifyTaskType("quotes by Mark Twain")).toBe("quotations");
    expect(classifyTaskType("who said the only thing we have to fear is fear itself")).toBe("quotations");
    expect(classifyTaskType("quotes from Hamlet")).toBe("quotations");
    expect(classifyTaskType("wikiquote Mark Twain")).toBe("quotations");
    expect(classifyTaskType("stock quotes for Apple")).toBe("general_web");
    expect(classifyTaskType("insurance quote")).toBe("general_web");
  });

  // REQ-020a: a primary-text signal selects the Wikisource chain; the signals
  // are phrasal so a generic "document" or "text" phrase stays put.
  it("routes primary-text lookups to the primary_text chain", () => {
    expect(classifyTaskType("full text of the Constitution of the United States")).toBe("primary_text");
    expect(classifyTaskType("primary source for the Treaty of Versailles")).toBe("primary_text");
    expect(classifyTaskType("wikisource Declaration of Independence")).toBe("primary_text");
  });

  it("falls back to semantic similarity when no keyword matches", () => {
    const newsIndex = Object.keys(TASK_TYPE_KEYWORDS).indexOf("news");
    const ranker: Ranker = () => [{ index: newsIndex, score: 0.9 }];
    expect(classifyTaskType("quantum entanglement", ranker)).toBe("news");
  });

  // REQ-020a narrow-chain-guard: a semantic-only match may not pick a narrow
  // chain, however confident the score.
  it("does not let the semantic fallback select a narrow chain", () => {
    const locationIndex = Object.keys(TASK_TYPE_KEYWORDS).indexOf("location");
    const locationRanker: Ranker = () => [{ index: locationIndex, score: 0.99 }];
    expect(classifyTaskType("Abraham Riesman and his subject", locationRanker)).toBe("general_web");

    const definitionIndex = Object.keys(TASK_TYPE_KEYWORDS).indexOf("definition");
    const definitionRanker: Ranker = () => [{ index: definitionIndex, score: 0.99 }];
    expect(classifyTaskType("serendipity", definitionRanker)).toBe("general_web");

    // A commerce query that ends in "review" is not a scholarly signal; the
    // semantic prototype scores academic highly (0.996 measured), so academic
    // must be literal-signal-only.
    const academicIndex = Object.keys(TASK_TYPE_KEYWORDS).indexOf("academic");
    const academicRanker: Ranker = () => [{ index: academicIndex, score: 0.99 }];
    expect(classifyTaskType("best noise cancelling headphones 2026 review", academicRanker)).toBe("general_web");

    const encyclopediaIndex = Object.keys(TASK_TYPE_KEYWORDS).indexOf("encyclopedia");
    const broadRanker: Ranker = () => [{ index: encyclopediaIndex, score: 0.99 }];
    expect(classifyTaskType("a life story", broadRanker)).toBe("encyclopedia");

    const booksIndex = Object.keys(TASK_TYPE_KEYWORDS).indexOf("books");
    const booksRanker: Ranker = () => [{ index: booksIndex, score: 0.99 }];
    expect(classifyTaskType("stories of the sea", booksRanker)).toBe("general_web");

    // A registry chain is narrow too: a semantic-only trial probe must not
    // select it, however confident the ranker.
    const trialsIndex = Object.keys(TASK_TYPE_KEYWORDS).indexOf("clinical_trials");
    const trialsRanker: Ranker = () => [{ index: trialsIndex, score: 0.99 }];
    expect(classifyTaskType("metformin", trialsRanker)).toBe("general_web");

    // The two reference chains are narrow too: a semantic-only probe must not
    // select either, however confident the ranker.
    const quotationsIndex = Object.keys(TASK_TYPE_KEYWORDS).indexOf("quotations");
    const quotationsRanker: Ranker = () => [{ index: quotationsIndex, score: 0.99 }];
    expect(classifyTaskType("a famous saying", quotationsRanker)).toBe("general_web");

    const primaryTextIndex = Object.keys(TASK_TYPE_KEYWORDS).indexOf("primary_text");
    const primaryTextRanker: Ranker = () => [{ index: primaryTextIndex, score: 0.99 }];
    expect(classifyTaskType("an old manuscript", primaryTextRanker)).toBe("general_web");
  });

  it("keeps the general_web default when semantic similarity is below the bar", () => {
    const ranker: Ranker = () => [{ index: 0, score: 0.2 }];
    expect(classifyTaskType("quantum entanglement", ranker)).toBe("general_web");
  });

  it("keeps the general_web default when the ranker is unavailable", () => {
    const ranker: Ranker = () => {
      throw new Error("model unavailable");
    };
    expect(classifyTaskType("quantum entanglement", ranker)).toBe("general_web");
  });

  it("does not invoke the ranker when a keyword already clears the floor", () => {
    let called = false;
    const ranker: Ranker = () => {
      called = true;
      return [];
    };
    expect(classifyTaskType("wiki page for ada lovelace", ranker)).toBe("encyclopedia");
    expect(called).toBe(false);
  });
});

describe("task-type regression corpus (REQ-020a)", () => {
  // Rows 1–2 are the misroutes recorded in the "Promoter's Chair" session
  // (ses_e5606586bffeWNyqFJq4HrJ73g); rows 7–8 are recorded session queries;
  // the rest are direct classifier probes. Each expectation is a routing
  // outcome, not an implementation detail.
  const corpus: Array<{ query: string; expected: string; old: string }> = [
    { query: 'Abraham Riesman "Trump Is a Pro Wrestler"', expected: "academic", old: "location" },
    { query: 'Sharon Mazer "Donald Trump Shoots the Match" TDR Drama Review', expected: "academic", old: "general_web" },
    { query: "Ada Lovelace biography", expected: "encyclopedia", old: "general_web" },
    { query: "research paper on transformer architectures", expected: "academic", old: "general_web" },
    { query: "journal of machine learning research transformer scaling", expected: "academic", old: "general_web" },
    { query: "10.1038/nature12373", expected: "academic", old: "financial" },
    { query: "small language models 3B 7B tool calling reliability research paper", expected: "academic", old: "general_web" },
    { query: "Judging LLM-as-a-Judge MT-Bench Chatbot Arena arxiv 2306.05685", expected: "academic", old: "general_web" },
    { query: "capacity of the Suez Canal", expected: "general_web", old: "location" },
    { query: "update on the election results", expected: "general_web", old: "structured_fact" },
    { query: "gold standard history", expected: "general_web", old: "archive" },
  ];

  for (const { query, expected, old } of corpus) {
    it(`routes ${JSON.stringify(query)} to ${expected} (was ${old})`, () => {
      expect(classifyTaskType(query)).toBe(expected);
    });
  }
});

// CR-3/CR-15: the author–year signal must not fire on a lowercase word or a
// multi-word title before a year. These are the named routing regressions for
// title-plus-year, author–year, and attendance queries.
describe("routing regressions (CR-3, CR-15)", () => {
  // False positives: assert the route, not the exact fallback. The semantic
  // fallback is model-dependent, so only "not academic" is stable; an empty
  // ranker pins the general_web default when nothing else fires.
  for (const query of ["election results 2024", "The Great Gatsby 1925", "Berlin Wall 1989"]) {
    it(`keeps ${JSON.stringify(query)} off the academic chain`, () => {
      expect(classifyTaskType(query)).not.toBe("academic");
      expect(classifyTaskType(query, () => [])).toBe("general_web");
    });
  }

  // Author–year: only explicit citation context fires; bare surname-year pairs
  // stay on the general_web chain.
  it("keeps an explicit author–year citation on the academic chain", () => {
    expect(classifyTaskType("Smith et al. 2020 attention mechanisms")).toBe("academic");
    expect(classifyTaskType("Smith (2020) paper on attention mechanisms")).toBe("academic");
    expect(classifyTaskType("as Smith 2020 shows")).toBe("academic");
  });

  it("keeps a bare surname year off the academic chain", () => {
    expect(classifyTaskType("Mazer 1997", () => [])).toBe("general_web");
    expect(classifyTaskType("Smith 2020 attention mechanisms", () => [])).toBe("general_web");
  });

  // Title-plus-year with a measurable attribute: the attribute outweighs the
  // scholarly signal, so the academic chain must not win.
  it("keeps title-plus-year attendance queries on the structured_fact chain", () => {
    expect(classifyTaskType("Survivor Series 1997 attendance")).toBe("structured_fact");
    expect(classifyTaskType("WrestleMania 23 attendance")).toBe("structured_fact");
    expect(classifyTaskType("The Great Gatsby 1925 box office")).not.toBe("academic");
  });
});

describe("searchable task types match the dispatch table (REQ-020a)", () => {
  it("equals the shipped config dispatch keys minus content_fetch", () => {
    const configPath = join(import.meta.dirname, "..", "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf-8")) as { dispatch: Record<string, string[]> };
    const expected = Object.keys(config.dispatch).filter((type) => type !== "content_fetch");
    // Order is the §7.1 table order, which differs from the config file's key
    // order; the guard is over membership, so compare sorted.
    expect([...SEARCHABLE_TASK_TYPES].sort()).toEqual(expected.sort());

  });
});
