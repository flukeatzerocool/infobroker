// @implements REQ-124
import { describe, it, expect } from "vitest";
import { parseQuery, ignoredOperators, stripUnsupportedOperators, providerSupportsOperators } from "./query.js";

const ALL = 'site:example.com filetype:pdf "exact words" -spam budget';

describe("query operators (REQ-124)", () => {
  it("parses site, filetype, phrases, and exclusions", () => {
    const parsed = parseQuery(ALL);
    expect(parsed.sites).toEqual(["example.com"]);
    expect(parsed.filetypes).toEqual(["pdf"]);
    expect(parsed.phrases).toEqual(["exact words"]);
    expect(parsed.exclusions).toEqual(["spam"]);
    expect(parsed.hasOperators).toBe(true);
  });

  it("leaves malformed operators as ordinary text", () => {
    const parsed = parseQuery("site: budget filetype:");
    expect(parsed.sites).toEqual([]);
    expect(parsed.filetypes).toEqual([]);
    expect(parsed.hasOperators).toBe(false);
  });

  it("reports operators ignored by structured providers", () => {
    const parsed = parseQuery("site:example.com budget");
    expect(ignoredOperators("duckduckgo", parsed)).toEqual([]);
    expect(ignoredOperators("arxiv", parsed)).toEqual(["site"]);
  });

  it("removes Wiby and Yep from the operator-capable set", () => {
    const parsed = parseQuery(ALL);
    expect(providerSupportsOperators("wiby")).toBe(false);
    expect(providerSupportsOperators("yep")).toBe(false);
    expect(ignoredOperators("wiby", parsed)).toEqual(["site", "filetype", "phrase", "exclusion"]);
    expect(ignoredOperators("yep", parsed)).toEqual(["site", "filetype", "phrase", "exclusion"]);
  });

  it("scopes Marginalia to quoted title phrases", () => {
    const parsed = parseQuery(ALL);
    expect(ignoredOperators("marginalia", parsed)).toEqual(["site", "filetype", "exclusion"]);
  });

  it("records Mojeek's missing filetype filter without dropping the others", () => {
    const parsed = parseQuery(ALL);
    expect(ignoredOperators("mojeek", parsed)).toEqual(["filetype"]);
  });

  it("strips only the syntax each adapter cannot honor", () => {
    expect(stripUnsupportedOperators(ALL, "duckduckgo")).toBe(ALL);
    expect(stripUnsupportedOperators(ALL, "mojeek")).toBe('site:example.com "exact words" -spam budget');
    expect(stripUnsupportedOperators(ALL, "marginalia")).toBe('"exact words" spam budget');
    expect(stripUnsupportedOperators(ALL, "wiby")).toBe("exact words spam budget");
    expect(stripUnsupportedOperators("budget tips", "wiby")).toBe("budget tips");
  });

  it("never leaves operator syntax for a provider that supports none", () => {
    for (const slug of ["wiby", "yep", "arxiv", "crossref", "openalex"]) {
      const emitted = stripUnsupportedOperators(ALL, slug);
      expect(emitted).not.toMatch(/\bsite:|\bfiletype:|-spam|"exact words"/);
      expect(ignoredOperators(slug, parseQuery(ALL))).toEqual(["site", "filetype", "phrase", "exclusion"]);
    }
  });
});
