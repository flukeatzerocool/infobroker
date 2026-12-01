// @implements REQ-020a
import { describe, it, expect } from "vitest";
import { mergeAcademicGroups, academicFanoutSlugs } from "./academic-merge.js";
import type { SearchResult } from "./types.js";

function result(partial: Partial<SearchResult> & Pick<SearchResult, "title" | "url">): SearchResult {
  return { snippet: partial.title, ...partial };
}

describe("academic fan-out merge (REQ-020a, D-072)", () => {
  it("merges by DOI across providers and preserves both providers", () => {
    const merged = mergeAcademicGroups("quantum error correction", [
      {
        provider: "semantic_scholar",
        results: [
          result({ title: "Quantum error correction at scale", url: "https://doi.org/10.1000/ABC", doi: "10.1000/ABC" }),
          result({ title: "Sourdough baking handbook", url: "https://example.com/bread", published_date: "2020" }),
        ],
      },
      {
        provider: "openalex",
        results: [result({ title: "Quantum error correction at scale", url: "https://openalex.org/W1", doi: "10.1000/abc" })],
      },
    ]);
    const quantum = merged.find((row) => row.title.startsWith("Quantum"))!;
    expect(merged).toHaveLength(2);
    expect(quantum.providers).toEqual(expect.arrayContaining(["semantic_scholar", "openalex"]));
  });

  it("merges the same arXiv identifier across abs and pdf URLs", () => {
    const merged = mergeAcademicGroups("bread fermentation", [
      { provider: "arxiv", results: [result({ title: "Bread fermentation", url: "https://arxiv.org/abs/2401.12345" })] },
      { provider: "semantic_scholar", results: [result({ title: "Bread fermentation", url: "https://arxiv.org/pdf/2401.12345.pdf" })] },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.providers).toEqual(expect.arrayContaining(["arxiv", "semantic_scholar"]));
  });

  it("falls back to title plus year when identifiers are absent", () => {
    const merged = mergeAcademicGroups("protein folding", [
      { provider: "openalex", results: [result({ title: "Protein folding revisited", url: "https://a.example/1", published_date: "2021" })] },
      { provider: "crossref", results: [result({ title: "Protein folding revisited", url: "https://b.example/2", published_date: "2021" })] },
      { provider: "arxiv", results: [result({ title: "Protein folding in vivo", url: "https://c.example/3", published_date: "2022" })] },
    ]);
    expect(merged).toHaveLength(2);
  });

  it("bounds the fan-out set to the scholarly trio present in the chain", () => {
    expect(academicFanoutSlugs(["arxiv", "duckduckgo", "openalex", "semantic_scholar", "crossref"])).toEqual([
      "semantic_scholar",
      "openalex",
      "arxiv",
    ]);
    expect(academicFanoutSlugs(["duckduckgo"])).toEqual([]);
  });
});
