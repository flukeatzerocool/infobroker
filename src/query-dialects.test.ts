// @implements REQ-140
import { describe, it, expect } from "vitest";
import { compileQuery } from "./query-dialects.js";

const RAW = 'site:example.com "exact words" -spam filetype:pdf budget';
const NOW = new Date("2026-12-01T00:00:00Z");

describe("provider query dialects (REQ-140)", () => {
  it("maps an academic query to OpenAlex date and text fields", () => {
    const compiled = compileQuery(RAW, "openalex", "month", NOW);
    expect(compiled.query).toContain('"exact words"');
    expect(compiled.query).toContain("budget");
    expect(compiled.query).not.toContain("site:");
    expect(compiled.query).not.toContain("filetype:");
    expect(compiled.constraints.params.filter).toBe("from_publication_date:2026-11-01");
    expect(compiled.constraints.applied).toEqual(expect.arrayContaining(["phrase", "time_range"]));
    expect(compiled.constraints.lossy).toEqual(expect.arrayContaining(["site", "filetype", "exclusion"]));
  });

  it("maps the date filter for Crossref", () => {
    const compiled = compileQuery("budget", "crossref", "week", NOW);
    expect(compiled.constraints.params.filter).toBe("from-pub-date:2026-11-24");
  });

  it("maps arXiv's submittedDate into the search query", () => {
    const compiled = compileQuery("budget", "arxiv", "year", NOW);
    expect(compiled.query).toContain("submittedDate:[202512010000 TO 99991231235959]");
  });

  it("maps GitHub's repo, extension and created qualifiers", () => {
    const compiled = compileQuery(RAW, "github", "month", NOW);
    expect(compiled.query).toContain("repo:example.com");
    expect(compiled.query).toContain("extension:pdf");
    expect(compiled.query).toContain("created:>=2026-11-01");
    expect(compiled.query).toContain("-spam");
  });

  it("maps Hacker News numeric filters", () => {
    const compiled = compileQuery("budget", "hacker_news", "month", NOW);
    expect(compiled.constraints.params.numericFilters).toBe("created_at_i>1793491200");
  });

  it("maps GDELT's domain filter and timespan", () => {
    const compiled = compileQuery(RAW, "gdelt", "month", NOW);
    expect(compiled.query).toContain("domain:example.com");
    expect(compiled.constraints.params.timespan).toBe("30d");
  });

  it("maps SEC's start date", () => {
    const compiled = compileQuery("budget", "sec_edgar", "month", NOW);
    expect(compiled.constraints.params.startdt).toBe("2026-11-01");
  });

  it("maps Exa and Tavily domains into structured constraints", () => {
    const exa = compileQuery(RAW, "exa", "month", NOW);
    expect(exa.constraints.sites).toEqual(["example.com"]);
    expect(exa.constraints.params.startPublishedDate).toBe("2026-11-01");
    expect(exa.constraints.applied).toContain("site");

    const tavily = compileQuery(RAW, "tavily", "month", NOW);
    expect(tavily.constraints.sites).toEqual(["example.com"]);
    expect(tavily.constraints.params.days).toBe("30");
  });

  it("strips unsupported operators but keeps their terms for Yep", () => {
    const compiled = compileQuery(RAW, "yep");
    expect(compiled.query).not.toContain("site:");
    expect(compiled.query).not.toContain("filetype:");
    expect(compiled.query).not.toContain("-spam");
    expect(compiled.query).toContain("spam");
  });

  it("passes an unknown provider's raw query through unchanged", () => {
    const compiled = compileQuery(RAW, "mystery_provider", "month", NOW);
    expect(compiled.query).toBe(RAW);
    expect(compiled.constraints.applied).toEqual([]);
    expect(compiled.constraints.lossy).toEqual([]);
    expect(compiled.constraints.params).toEqual({});
  });
});
