// @implements REQ-020 REQ-070 REQ-071
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockFetch = vi.fn(async (_url: string, _init?: RequestInit): Promise<Response> => new Response("{}", { status: 200 }));

vi.mock("../http.js", () => ({
  infobrokerFetch: (url: string, init?: RequestInit) => mockFetch(url, init),
}));

import { provider as openaire } from "./openaire.js";

function lastUrl(): string {
  return String(mockFetch.mock.calls.at(-1)![0]);
}

beforeEach(() => {
  mockFetch.mockReset();
});

afterEach(() => {
  delete process.env["INFOBROKER_OPENAIRE_URL"];
});

describe("OpenAIRE mapping (REQ-020 REQ-070 REQ-071)", () => {
  it("maps the graph response and assigns total_results", async () => {
    mockFetch.mockImplementation(async () =>
      new Response(
        JSON.stringify({
          header: { numFound: 42 },
          results: [
            {
              mainTitle: "Retrieval-Augmented Generation",
              publicationDate: "2024-01-01",
              publisher: "ACME Press",
              authors: [{ fullName: "Ada Lovelace" }, { fullName: "" }],
              container: { name: "Journal of Retrieval" },
              instances: [
                {
                  urls: [{ url: "https://repo.example/rag" }],
                  pids: [{ scheme: "doi", value: "10.1000/xyz" }],
                },
              ],
            },
          ],
        }),
        { status: 200 }
      )
    );

    const results = await openaire.search("rag", { max_results: 5 });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      title: "Retrieval-Augmented Generation",
      url: "https://repo.example/rag",
      published_date: "2024-01-01",
      authors: ["Ada Lovelace"],
      venue: "Journal of Retrieval",
      doi: "10.1000/xyz",
      total_results: 42,
    });
    expect(results[0]!.snippet).toContain("ACME Press");
    expect(lastUrl()).toContain("pageSize=5");
  });

  it("falls back to a DOI URL when no instance URL is present", async () => {
    mockFetch.mockImplementation(async () =>
      new Response(
        JSON.stringify({
          header: { numFound: 1 },
          results: [
            {
              mainTitle: "DOI only",
              instances: [{ urls: [], pids: [{ scheme: "doi", value: "https://doi.org/10.2000/abc" }] }],
            },
          ],
        }),
        { status: 200 }
      )
    );
    const results = await openaire.search("doi");
    expect(results[0]!.url).toBe("https://doi.org/10.2000/abc");
    expect(results[0]!.doi).toBe("10.2000/abc");
  });

  it("drops a record with no usable URL rather than using the opaque id", async () => {
    mockFetch.mockImplementation(async () =>
      new Response(
        JSON.stringify({
          header: { numFound: 2 },
          results: [
            { id: "od______1234", mainTitle: "No URL", instances: [{ urls: [] }] },
            { mainTitle: "Has URL", instances: [{ urls: [{ url: "https://example.org/a" }] }] },
          ],
        }),
        { status: 200 }
      )
    );
    const results = await openaire.search("q");
    expect(results).toHaveLength(1);
    expect(results[0]!.title).toBe("Has URL");
  });

  it("honors INFOBROKER_OPENAIRE_URL", async () => {
    process.env["INFOBROKER_OPENAIRE_URL"] = "https://openaire.example/api/";
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ header: { numFound: 0 }, results: [] }), { status: 200 }));
    await openaire.search("q");
    expect(lastUrl()).toBe("https://openaire.example/api/research-products?search=q&page=1&pageSize=10");
  });

  it("throws a RetryableError on a non-OK response", async () => {
    mockFetch.mockImplementation(async () => new Response("nope", { status: 502 }));
    await expect(openaire.search("q")).rejects.toThrow(/HTTP 502/);
  });

  it("returns an empty list when the page is empty", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ header: { numFound: 0 }, results: [] }), { status: 200 }));
    expect(await openaire.search("q")).toEqual([]);
  });
});

describe("OpenAIRE health", () => {
  it("reports active on OK and degraded on non-OK", async () => {
    mockFetch.mockImplementation(async () => new Response("{}", { status: 200 }));
    expect((await openaire.health!()).status).toBe("active");
    mockFetch.mockImplementation(async () => new Response("x", { status: 503 }));
    expect((await openaire.health!()).status).toBe("degraded");
  });

  it("reports inactive when the request throws", async () => {
    mockFetch.mockImplementation(async () => {
      throw new Error("network down");
    });
    expect((await openaire.health!()).status).toBe("inactive");
  });
});
