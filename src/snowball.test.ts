// @implements REQ-011
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockFetch = vi.fn(async (_url: string): Promise<Response> => new Response("", { status: 200 }));

vi.mock("./http.js", () => ({
  infobrokerFetch: (url: string) => mockFetch(url),
}));

import { detectSeed, snowballFromSeed } from "./snowball.js";

beforeEach(() => {
  mockFetch.mockReset();
  delete process.env["INFOBROKER_SEMANTIC_SCHOLAR_URL"];
  delete process.env["INFOBROKER_OPENCITATIONS_URL"];
});

afterEach(() => {
  delete process.env["INFOBROKER_SEMANTIC_SCHOLAR_URL"];
  delete process.env["INFOBROKER_OPENCITATIONS_URL"];
});

describe("snowballing a known seed (REQ-011)", () => {
  it("recognizes DOI, arXiv and Semantic Scholar identifiers", () => {
    expect(detectSeed("10.1038/nature12373")).toMatchObject({ kind: "doi", paperId: "DOI:10.1038/nature12373" });
    expect(detectSeed("arXiv:2401.12345")).toMatchObject({ kind: "arxiv", paperId: "ARXIV:2401.12345" });
    expect(detectSeed("a".repeat(40))).toMatchObject({ kind: "semantic_scholar" });
    expect(detectSeed("protein folding review")).toBeNull();
  });

  it("counts citations and references separately", async () => {
    mockFetch.mockImplementation(async (url: string) => {
      const relation = url.includes("/citations") ? "citingPaper" : "citedPaper";
      return new Response(
        JSON.stringify({
          data: [
            {
              [relation]: {
                title: relation === "citingPaper" ? "Citing paper" : "Referenced paper",
                url: `https://example.com/${relation}`,
                year: 2020,
                externalIds: { DOI: relation === "citingPaper" ? "10.1/cite" : "10.1/ref" },
              },
            },
          ],
        }),
        { status: 200 },
      );
    });

    const snowball = await snowballFromSeed("10.1038/nature12373");
    expect(snowball).not.toBeNull();
    expect(snowball!.citations).toBe(1);
    expect(snowball!.references).toBe(1);
    expect(snowball!.results).toHaveLength(2);
  });

  it("returns null for a non-seed query", async () => {
    await expect(snowballFromSeed("protein folding review")).resolves.toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("still returns the surviving half when one relation fails", async () => {
    mockFetch.mockImplementation(async (url: string) => {
      if (url.includes("/citations")) return new Response("err", { status: 500 });
      return new Response(
        JSON.stringify({ data: [{ citedPaper: { title: "Reference", url: "https://example.com/ref", year: 2019 } }] }),
        { status: 200 },
      );
    });
    const snowball = await snowballFromSeed("arXiv:2401.12345");
    expect(snowball!.citations).toBe(0);
    expect(snowball!.references).toBe(1);
    // The DOI-only gate: an arXiv seed never reaches OpenCitations.
    expect(mockFetch.mock.calls.map((call) => String(call[0])).some((url) => url.includes("opencitations"))).toBe(false);
  });

  it("merges OpenCitations citations and references for a DOI seed", async () => {
    mockFetch.mockImplementation(async (url: string) => {
      const href = String(url);
      if (href.includes("api.semanticscholar.org")) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (href.includes("/index/v2/citations/")) {
        return new Response(JSON.stringify([{ citing: "doi:10.5555/cited" }]), { status: 200 });
      }
      if (href.includes("/index/v2/references/")) {
        return new Response(JSON.stringify([{ cited: "doi:10.5555/ref" }]), { status: 200 });
      }
      return new Response("[]", { status: 200 });
    });

    const snowball = await snowballFromSeed("10.1038/nature12373");
    expect(snowball).not.toBeNull();
    expect(snowball!.citations).toBe(1);
    expect(snowball!.references).toBe(1);
    const urls = snowball!.results.map((result) => result.url);
    expect(urls).toContain("https://doi.org/10.5555/cited");
    expect(urls).toContain("https://doi.org/10.5555/ref");
  });

  it("caps the merged citation relation at five after deduplication", async () => {
    const citing = Array.from({ length: 7 }, (_, index) => ({ citing: `doi:10.5555/cap${index}` }));
    mockFetch.mockImplementation(async (url: string) => {
      const href = String(url);
      if (href.includes("api.semanticscholar.org")) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (href.includes("/index/v2/citations/")) return new Response(JSON.stringify(citing), { status: 200 });
      return new Response("[]", { status: 200 });
    });

    const snowball = await snowballFromSeed("10.1038/nature12373");
    expect(snowball!.citations).toBe(5);
    expect(snowball!.references).toBe(0);
    expect(snowball!.results.map((result) => result.url)).toEqual([
      "https://doi.org/10.5555/cap0",
      "https://doi.org/10.5555/cap1",
      "https://doi.org/10.5555/cap2",
      "https://doi.org/10.5555/cap3",
      "https://doi.org/10.5555/cap4",
    ]);
  });

  it("moves to the next Semantic Scholar instance when the first fails", async () => {
    process.env["INFOBROKER_SEMANTIC_SCHOLAR_URL"] = "http://s2-a.example,http://s2-b.example";
    mockFetch.mockImplementation(async (url: string) => {
      if (url.startsWith("http://s2-a.example")) throw new Error("connect ECONNREFUSED");
      const relation = url.includes("/citations") ? "citingPaper" : "citedPaper";
      return new Response(
        JSON.stringify({
          data: [{ [relation]: { title: "Mirror paper", url: "https://example.com/mirror", year: 2021 } }],
        }),
        { status: 200 }
      );
    });

    const snowball = await snowballFromSeed("10.1038/nature12373");
    expect(snowball!.results).toHaveLength(2);
    expect(
      mockFetch.mock.calls.map((call) => String(call[0])).some((url) => url.startsWith("http://s2-b.example"))
    ).toBe(true);
  });
});
