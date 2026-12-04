// @implements REQ-003 REQ-011 REQ-020 REQ-031b REQ-070 REQ-071
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockFetch = vi.fn(
  async (_url: string, _init?: RequestInit): Promise<Response> => new Response("[]", { status: 200 })
);

vi.mock("../http.js", () => ({
  infobrokerFetch: (url: string, init?: RequestInit) => mockFetch(url, init),
}));

import { provider as opencitations } from "./opencitations.js";
import { RetryableError } from "../retry.js";

function calledUrls(): string[] {
  return mockFetch.mock.calls.map((call) => String(call[0]));
}

beforeEach(() => {
  mockFetch.mockReset();
  delete process.env["INFOBROKER_OPENCITATIONS_URL"];
});

afterEach(() => {
  delete process.env["INFOBROKER_OPENCITATIONS_URL"];
});

describe("OpenCitations citation mapping (REQ-003 REQ-020 REQ-070 REQ-071)", () => {
  it("routes a DOI to citations and references and carries attribution and the CC0 label", async () => {
    mockFetch.mockImplementation(async (url: string) => {
      const relation = url.includes("/citations/") ? "citations" : "references";
      const body =
        relation === "citations"
          ? [{ citing: "[oc_coci] => doi:10.1000/citing", creation: "2020-01-02" }]
          : [{ cited: "doi:10.1000/ref" }];
      return new Response(JSON.stringify(body), { status: 200 });
    });

    const results = await opencitations.search("10.1000/seed");

    expect(results.map((result) => result.url)).toEqual([
      "https://doi.org/10.1000/citing",
      "https://doi.org/10.1000/ref",
    ]);
    const citing = results[0]!;
    expect(citing.attribution).toBe("OpenCitations");
    expect(citing.license).toBe("CC0-1.0");
    expect(citing.license_url).toBe("https://opencitations.net/");
    expect(citing.published_date).toBe("2020-01-02");
    expect(citing.source_type).toBe("academic");

    const urls = calledUrls();
    expect(urls.some((url) => url.endsWith("/citations/doi:10.1000/seed"))).toBe(true);
    expect(urls.some((url) => url.endsWith("/references/doi:10.1000/seed"))).toBe(true);
  });

  it("prefers a DOI over a PMID when a row carries several PIDs", async () => {
    mockFetch.mockImplementation(async (url: string) => {
      const body = url.includes("/citations/")
        ? [{ citing: "omid:br/1 pmid:987654 doi:10.1000/multi" }]
        : [{ cited: "omid:br/2 pmid:55555" }];
      return new Response(JSON.stringify(body), { status: 200 });
    });

    const results = await opencitations.search("10.1000/seed");
    expect(results.map((result) => result.url)).toEqual([
      "https://doi.org/10.1000/multi",
      "https://pubmed.ncbi.nlm.nih.gov/55555/",
    ]);
  });

  it("skips an omid-only row rather than linking to a non-resolvable URL", async () => {
    mockFetch.mockImplementation(async (url: string) =>
      new Response(JSON.stringify(url.includes("/citations/") ? [{ citing: "omid:br/0612" }] : []), {
        status: 200,
      })
    );

    await expect(opencitations.search("10.1000/seed")).resolves.toEqual([]);
  });

  it("returns a duplicate DOI across the two relations once", async () => {
    mockFetch.mockImplementation(async (url: string) =>
      new Response(
        JSON.stringify(url.includes("/citations/") ? [{ citing: "doi:10.1000/dup" }] : [{ cited: "doi:10.1000/dup" }]),
        { status: 200 }
      )
    );

    const results = await opencitations.search("10.1000/seed");
    expect(results).toHaveLength(1);
    expect(results[0]!.url).toBe("https://doi.org/10.1000/dup");
  });

  it("returns an empty list for a non-DOI query without a request", async () => {
    await expect(opencitations.search("protein folding review")).resolves.toEqual([]);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("honors INFOBROKER_OPENCITATIONS_URL", async () => {
    process.env["INFOBROKER_OPENCITATIONS_URL"] = "https://oc.example/index/v2";
    mockFetch.mockImplementation(async () => new Response("[]", { status: 200 }));

    await opencitations.search("10.1000/x");

    expect(calledUrls().some((url) => url.startsWith("https://oc.example/index/v2/citations/doi:10.1000/x"))).toBe(true);
  });

  it("throws RetryableError on a non-ok relation response", async () => {
    mockFetch.mockImplementation(async () => new Response("nope", { status: 500 }));
    await expect(opencitations.search("10.1000/x")).rejects.toBeInstanceOf(RetryableError);
  });
});

describe("OpenCitations health (REQ-013)", () => {
  it("reports active on a 200 and degraded on a 503", async () => {
    mockFetch.mockImplementation(async () => new Response("[]", { status: 200 }));
    expect((await opencitations.health!()).status).toBe("active");
    mockFetch.mockImplementation(async () => new Response("x", { status: 503 }));
    expect((await opencitations.health!()).status).toBe("degraded");
  });

  it("reports inactive when the request throws", async () => {
    mockFetch.mockImplementation(async () => {
      throw new Error("network down");
    });
    expect((await opencitations.health!()).status).toBe("inactive");
  });
});
