// @implements REQ-141 relevance-band
import { describe, expect, it } from "vitest";
import { searchRelevance } from "./search-relevance.js";

describe("search relevance band (REQ-141)", () => {
  it("scores off-topic party/nightclub results weak with the pinned fixture", () => {
    const query = "Jensen Huang party nightclub karaoke night market 2025 2026";
    const results = [
      {
        title: "Sundance Film Festival 2025: A Guide To Park City Parties",
        snippet: "raucous karaoke nights",
      },
      {
        title: "Iconic Nineties alcopop breezes back into fashion at retro nightclub",
        snippet: "nightlife",
      },
      {
        title: "Halloween fun is coming to Chelsea!",
        snippet: "spooky movie nights",
      },
    ];
    expect(searchRelevance(query, results)).toEqual({ band: "weak", coverage: 0.2857, weak_count: 1 });
  });

  it("scores completely unrelated results none with the pinned fixture", () => {
    const query = "Jensen Huang drinks toast party Computex GTC afterparty";
    const results = [
      { title: "Instagram", snippet: "beer with Gigabyte CEO" },
      { title: "bjc.edc.org", snippet: "Spell-Checker XML" },
    ];
    expect(searchRelevance(query, results)).toEqual({ band: "none", coverage: 0, weak_count: 2 });
  });

  it("reports strong when distinctive query tokens cover at least 0.75", () => {
    const query = "tokio async runtime rust";
    const results = [
      { title: "Tokio: the async runtime for Rust", snippet: "tokio runtime scheduler" },
      { title: "Baking bread", snippet: "flour and water" },
    ];
    expect(searchRelevance(query, results)).toEqual({ band: "strong", coverage: 1, weak_count: 1 });
  });

  it("reports moderate between 0.5 and 0.75", () => {
    const query = "alpha beta gamma delta";
    const results = [
      { title: "alpha", snippet: "unrelated" },
      { title: "beta", snippet: "also unrelated" },
    ];
    expect(searchRelevance(query, results)).toEqual({ band: "moderate", coverage: 0.5, weak_count: 0 });
  });

  it("returns none with all results weak when the query has no distinctive tokens", () => {
    const results = [{ title: "a", snippet: "in on for the" }, { title: "is", snippet: "at" }];
    expect(searchRelevance("the of in on to and or 2025", results)).toEqual({
      band: "none",
      coverage: 0,
      weak_count: 2,
    });
  });

  it("ignores pure-digit and short tokens and matches whole words only", () => {
    const query = "market 2025 market";
    // "markets" is not the whole word "market"; duplicate query tokens count once.
    expect(searchRelevance(query, [{ title: "markets 2025", snippet: "marketplace" }])).toEqual({
      band: "none",
      coverage: 0,
      weak_count: 1,
    });
    expect(searchRelevance(query, [{ title: "Night Market", snippet: "open" }])).toEqual({
      band: "strong",
      coverage: 1,
      weak_count: 0,
    });
  });
});
