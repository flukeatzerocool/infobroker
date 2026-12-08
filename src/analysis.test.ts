// @implements REQ-132 analysis-alternatives
// @implements REQ-132 analysis-gaps
// @implements REQ-132 analysis-no-likelihood
// @implements REQ-127
// analysis.test.ts — each judgment states its alternatives and gaps explicitly,
// and never carries a per-claim likelihood.

import { describe, expect, it } from "vitest";
import { annotateAnalysis } from "./corroborate.js";
import { extractEntities } from "./analysis.js";
import type { CorroborationFinding, SearchResult } from "./types.js";

function finding(overrides: Partial<CorroborationFinding>): CorroborationFinding {
  return {
    topic: "t",
    claim: "c",
    confidence: 0.9,
    verdict: "confirmed",
    verdict_reason: "pending reconciliation",
    sources: [{ title: "s", url: "https://a.example/x", snippet: "s" }],
    family_count: 2,
    ...overrides,
  };
}

describe("annotateAnalysis", () => {
  it("states no gaps for a confident, multi-family, sourced finding", () => {
    const [out] = annotateAnalysis([finding({})], 0.8);
    expect(out!.gaps).toEqual([]);
    expect(out!.alternatives).toEqual([]);
  });

  it("names the condition that limits confidence", () => {
    const [out] = annotateAnalysis(
      [finding({ confidence: 0.4, family_count: 1, sources: [] })],
      0.8
    );
    expect(out!.gaps).toEqual([
      "no attributed source",
      "fewer than two independent source families",
      "confidence below the confirmation threshold",
    ]);
  });

  it("reports the competing perspectives of a contested claim as alternatives", () => {
    const [out] = annotateAnalysis(
      [finding({ verdict: "contested", perspectives: ["it is X", "it is Y"] })],
      0.8
    );
    expect(out!.alternatives).toEqual(["it is X", "it is Y"]);
  });

  it("never emits a per-claim likelihood", () => {
    const [out] = annotateAnalysis([finding({})], 0.8);
    expect("likelihood" in out!).toBe(false);
  });
});

function snippetResult(snippet: string): SearchResult {
  return { title: "", url: "", snippet };
}

function properNounTexts(snippet: string): string[] {
  return extractEntities([snippetResult(snippet)], { max_entities: 50 })
    .filter((entity) => entity.kind === "proper_noun")
    .map((entity) => entity.text);
}

describe("extractEntities proper-noun boundaries (REQ-127)", () => {
  it("does not join a proper noun across a sentence boundary", () => {
    const texts = properNounTexts("Apple. In 2020 the Company Grew However Many");
    expect(texts).toContain("Apple");
    expect(texts).not.toContain("Apple. In");
  });

  it("keeps ampersands, hyphens, and multi-word names intact", () => {
    const texts = properNounTexts(
      "The New York Times said AT&T and Hewlett-Packard met Will Smith."
    );
    expect(texts).toEqual(
      expect.arrayContaining(["The New York Times", "AT&T", "Hewlett-Packard", "Will Smith"])
    );
  });

  it("does not join a proper noun across a line break", () => {
    const texts = properNounTexts("Acme\nIn 2020 the Company Grew");
    expect(texts).toContain("Acme");
    expect(texts).not.toContain("Acme\nIn");
  });
});
