// @implements REQ-020 REQ-070 REQ-071
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockFetch = vi.fn(async (_url: string, _init?: RequestInit): Promise<Response> => new Response("{}", { status: 200 }));

vi.mock("../http.js", () => ({
  infobrokerFetch: (url: string, init?: RequestInit) => mockFetch(url, init),
}));

import { provider as doaj } from "./doaj.js";
import { ParseError } from "../retry.js";

function lastUrl(): string {
  return String(mockFetch.mock.calls.at(-1)![0]);
}

beforeEach(() => {
  mockFetch.mockReset();
});

afterEach(() => {
  delete process.env["INFOBROKER_DOAJ_URL"];
});

describe("DOAJ mapping (REQ-020 REQ-070 REQ-071)", () => {
  it("maps the bibjson response and assigns total", async () => {
    mockFetch.mockImplementation(async () =>
      new Response(
        JSON.stringify({
          total: 7,
          results: [
            {
              bibjson: {
                title: "Open Access Retrieval",
                year: "2023",
                author: [{ name: "Ada Lovelace" }, { name: "" }],
                journal: { title: "Open Journal" },
                identifier: [{ type: "doi", id: "10.3000/doaj" }],
                link: [{ url: "https://doaj.example/article" }],
              },
            },
          ],
        }),
        { status: 200 }
      )
    );

    const results = await doaj.search("retrieval", { max_results: 5 });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      title: "Open Access Retrieval",
      url: "https://doaj.example/article",
      published_date: "2023",
      authors: ["Ada Lovelace"],
      venue: "Open Journal",
      doi: "10.3000/doaj",
      total_results: 7,
    });
    expect(lastUrl()).toContain("pageSize=5");
  });

  it("falls back to a DOI URL when no link is present", async () => {
    mockFetch.mockImplementation(async () =>
      new Response(
        JSON.stringify({
          total: 1,
          results: [{ bibjson: { title: "DOI only", identifier: [{ type: "doi", id: "10.4000/x" }] } }],
        }),
        { status: 200 }
      )
    );
    const results = await doaj.search("q");
    expect(results[0]!.url).toBe("https://doi.org/10.4000/x");
  });

  it("escapes Elasticsearch reserved characters before percent-encoding", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ total: 0, results: [] }), { status: 200 }));
    await doaj.search('site:example.com (a "quoted" term)');
    const decoded = decodeURIComponent(lastUrl());
    expect(decoded).toContain("\\:");
    expect(decoded).toContain("\\(");
    expect(decoded).toContain('\\"');
  });

  it("honors INFOBROKER_DOAJ_URL", async () => {
    process.env["INFOBROKER_DOAJ_URL"] = "https://doaj.example/api/";
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ total: 0, results: [] }), { status: 200 }));
    await doaj.search("q");
    expect(lastUrl()).toBe("https://doaj.example/api/search/articles/q?page=1&pageSize=10");
  });

  it("throws ParseError on a deterministic 400 so the circuit records parse", async () => {
    mockFetch.mockImplementation(async () => new Response("bad query", { status: 400 }));
    await expect(doaj.search("q")).rejects.toBeInstanceOf(ParseError);
  });

  it("throws a RetryableError on a non-400 failure", async () => {
    mockFetch.mockImplementation(async () => new Response("nope", { status: 503 }));
    await expect(doaj.search("q")).rejects.toThrow(/HTTP 503/);
  });

  it("returns an empty list when the page is empty", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ total: 0, results: [] }), { status: 200 }));
    expect(await doaj.search("q")).toEqual([]);
  });
});

describe("DOAJ health", () => {
  it("reports active on OK and degraded on non-OK", async () => {
    mockFetch.mockImplementation(async () => new Response("{}", { status: 200 }));
    expect((await doaj.health!()).status).toBe("active");
    mockFetch.mockImplementation(async () => new Response("x", { status: 503 }));
    expect((await doaj.health!()).status).toBe("degraded");
  });

  it("reports inactive when the request throws", async () => {
    mockFetch.mockImplementation(async () => {
      throw new Error("network down");
    });
    expect((await doaj.health!()).status).toBe("inactive");
  });
});
