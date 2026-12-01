// @implements REQ-020
// Archive topic search uses the documented advanced-search JSON surface; a
// zero-hit fixture must return empty so the chain can advance.
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFetch = vi.fn(async (_url: string): Promise<Response> => new Response("", { status: 200 }));

vi.mock("../http.js", () => ({
  infobrokerFetch: (url: string) => mockFetch(url),
}));

import { provider as archive } from "./internet_archive.js";

const HITS = {
  response: {
    numFound: 42,
    start: 0,
    docs: [
      {
        identifier: "nasa-technical-reports",
        title: "NASA Technical Reports",
        description: ["A collection of ", "technical reports"],
        year: 1998,
        mediatype: "texts",
      },
      {
        identifier: "apollo-guidance",
        title: "Apollo Guidance Computer",
        description: "Primary source material",
        year: "1969",
        mediatype: "texts",
      },
    ],
  },
};

describe("internet archive provider (REQ-020)", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  it("searches the archive by topic and reports numFound", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify(HITS), { status: 200 }));

    const results = await archive.search("apollo guidance", { max_results: 5, page: 2 });

    const calledUrl = mockFetch.mock.calls[0]![0] as string;
    expect(calledUrl).toContain("advancedsearch.php");
    expect(calledUrl).toContain("page=2");
    expect(calledUrl).toContain("output=json");

    expect(results).toHaveLength(2);
    expect(results[0]!.url).toBe("https://archive.org/details/nasa-technical-reports");
    expect(results[0]!.title).toBe("NASA Technical Reports");
    expect(results[0]!.snippet).toContain("technical reports");
    expect(results[0]!.total_results).toBe(42);
    expect(results[1]!.published_date).toBe("1969");
  });

  it("returns empty on a zero-hit query so the chain advances", async () => {
    mockFetch.mockImplementation(async () =>
      new Response(JSON.stringify({ response: { numFound: 0, docs: [] } }), { status: 200 }),
    );

    await expect(archive.search("no such archive query", { max_results: 5 })).resolves.toEqual([]);
  });
});
