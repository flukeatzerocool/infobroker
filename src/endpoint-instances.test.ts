// @implements REQ-011 endpoint-instances
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockFetch = vi.fn(
  async (_url: string, _init?: RequestInit): Promise<Response> => new Response("{}", { status: 200 })
);

vi.mock("./http.js", () => ({
  infobrokerFetch: (url: string, init?: RequestInit) => mockFetch(url, init),
}));

import { endpointInstances, withEndpointInstances } from "./endpoint-instances.js";
import { provider as doaj } from "./providers/doaj.js";
import { provider as arxiv } from "./providers/arxiv.js";
import { provider as openalex } from "./providers/openalex.js";

beforeEach(() => {
  mockFetch.mockReset();
  mockFetch.mockResolvedValue(new Response("{}", { status: 200 }));
});

afterEach(() => {
  for (const slug of ["DOAJ", "ARXIV", "OPENALEX", "OPENAIRE", "SEMANTIC_SCHOLAR", "JINA"]) {
    delete process.env[`INFOBROKER_${slug}_URL`];
  }
});

describe("endpoint instances (REQ-011)", () => {
  it("falls back to the shipped origin when the variable is unset or blank", () => {
    expect(endpointInstances("doaj", "https://doaj.org/api/v4")).toEqual(["https://doaj.org/api/v4"]);
    process.env["INFOBROKER_DOAJ_URL"] = "  ";
    expect(endpointInstances("doaj", "https://doaj.org/api/v4")).toEqual(["https://doaj.org/api/v4"]);
  });

  it("splits a comma-separated instance list and normalizes each entry", () => {
    process.env["INFOBROKER_DOAJ_URL"] = " https://one.example/ , https://two.example// ";
    expect(endpointInstances("doaj", "https://doaj.org/api/v4")).toEqual([
      "https://one.example",
      "https://two.example",
    ]);
  });

  it("serves the first success and reports the last failure when every instance fails", async () => {
    process.env["INFOBROKER_DOAJ_URL"] = "https://one.example,https://two.example";
    const calls: string[] = [];
    const value = await withEndpointInstances("doaj", "https://doaj.org/api/v4", async (base) => {
      calls.push(base);
      if (base === "https://one.example") throw new Error("first down");
      return "second";
    });
    expect(value).toBe("second");
    expect(calls).toEqual(["https://one.example", "https://two.example"]);

    calls.length = 0;
    await expect(
      withEndpointInstances("doaj", "https://doaj.org/api/v4", async (base) => {
        calls.push(base);
        throw new Error(`${base} down`);
      })
    ).rejects.toThrow("https://two.example down");
    expect(calls).toEqual(["https://one.example", "https://two.example"]);
  });

  it("does not retry an aborted attempt against the next instance", async () => {
    process.env["INFOBROKER_DOAJ_URL"] = "https://one.example,https://two.example";
    const abort = new Error("aborted");
    abort.name = "AbortError";
    const attempt = vi.fn(async () => {
      throw abort;
    });
    await expect(withEndpointInstances("doaj", "https://doaj.org/api/v4", attempt)).rejects.toThrow("aborted");
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it("a provider search moves to the next configured instance", async () => {
    process.env["INFOBROKER_DOAJ_URL"] = "https://one.example,https://two.example";
    mockFetch.mockImplementation(async (url: string) => {
      if (url.startsWith("https://one.example")) throw new Error("connect ECONNREFUSED");
      return new Response(
        JSON.stringify({
          total: 1,
          results: [{ bibjson: { title: "Mirror hit", link: [{ url: "https://example.org/a" }] } }],
        }),
        { status: 200 }
      );
    });

    const results = await doaj.search!("forest carbon", { max_results: 1 });
    expect(results.map((r) => r.title)).toEqual(["Mirror hit"]);
    expect(String(mockFetch.mock.calls.at(-1)![0])).toContain("https://two.example/search/articles/");
  });

  it("a page fetch moves to the next configured instance", async () => {
    process.env["INFOBROKER_ARXIV_URL"] = "https://one.example,https://two.example";
    mockFetch.mockImplementation(async (url: string) => {
      if (url.startsWith("https://one.example")) throw new Error("connect ECONNREFUSED");
      return new Response("<entry><title>Mirror paper</title><summary>Abstract text</summary></entry>", {
        status: 200,
      });
    });

    const text = await arxiv.fetchPage!("https://arxiv.org/abs/2401.00001");
    expect(text).toContain("Mirror paper");
    expect(String(mockFetch.mock.calls.at(-1)![0])).toContain("https://two.example/api/query");
  });

  it("a DOI lookup moves to the next configured instance", async () => {
    process.env["INFOBROKER_OPENALEX_URL"] = "https://one.example,https://two.example";
    mockFetch.mockImplementation(async (url: string) => {
      if (url.startsWith("https://one.example")) return new Response("{}", { status: 503 });
      return new Response(JSON.stringify({ id: "https://openalex.org/W1", display_name: "Mirror work" }), {
        status: 200,
      });
    });

    const record = await openalex.lookupDoi!("10.1000/xyz");
    expect(record?.title).toBe("Mirror work");
    expect(String(mockFetch.mock.calls.at(-1)![0])).toContain("https://two.example/works/");
  });

  it("a health probe moves to the next configured instance", async () => {
    process.env["INFOBROKER_DOAJ_URL"] = "https://one.example,https://two.example";
    mockFetch.mockImplementation(async (url: string) => {
      if (url.startsWith("https://one.example")) throw new Error("connect ECONNREFUSED");
      return new Response("{}", { status: 200 });
    });

    const report = await doaj.health!();
    expect(report.status).toBe("active");
    expect(String(mockFetch.mock.calls.at(-1)![0])).toContain("https://two.example");
  });

  it("an empty instance list reports inactive", async () => {
    const { probeInstances } = await import("./endpoint-instances.js");
    const probe = vi.fn(async () => true);
    await expect(probeInstances([], probe)).resolves.toMatchObject({ status: "inactive" });
    expect(probe).not.toHaveBeenCalled();
  });

  it("a DOI lookup does not turn a cancellation into an absent record", async () => {
    process.env["INFOBROKER_OPENALEX_URL"] = "https://one.example";
    const abort = new Error("aborted");
    abort.name = "AbortError";
    mockFetch.mockRejectedValue(abort);
    await expect(openalex.lookupDoi!("10.1000/abc")).rejects.toThrow("aborted");
  });
});
