// @implements REQ-003 REQ-011 REQ-020 REQ-070 REQ-071
// Open Library Search API adapter: metadata-only book records. The fixtures
// below pin the work-key resolution (path and bare identifier), the numFound
// total, the adapter's snippet format, the env override, and the health ladder.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RetryableError } from "../retry.js";
import { provider } from "./open_library.js";

const mockFetch = vi.fn(async (_url: string): Promise<Response> => new Response("{}", { status: 200 }));

vi.mock("../http.js", () => ({
  infobrokerFetch: (url: string) => mockFetch(url),
}));

function searchUrl(): string {
  return String(mockFetch.mock.calls.at(-1)![0]);
}

beforeEach(() => {
  mockFetch.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const LOTR_DOC = {
  key: "/works/OL1W",
  title: "The Lord of the Rings",
  author_name: ["J.R.R. Tolkien"],
  first_publish_year: 1954,
  edition_count: 42,
  publisher: ["Allen & Unwin"],
  isbn: ["9780618640157", "0395974682"],
  language: ["eng"],
};

describe("Open Library search adapter (REQ-003, REQ-020)", () => {
  it("maps a work into a fully attributed book result", async () => {
    mockFetch.mockImplementation(async () =>
      new Response(JSON.stringify({ numFound: 123, docs: [LOTR_DOC] }), { status: 200 })
    );

    const results = await provider.search("books by Tolkien", { max_results: 5, language: "en" });

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      title: "The Lord of the Rings",
      url: "https://openlibrary.org/works/OL1W",
      authors: ["J.R.R. Tolkien"],
      published_date: "1954",
      venue: "Allen & Unwin",
      source_type: "book",
      total_results: 123,
      attribution: "Open Library",
      license: "Open Library data (see terms)",
      license_url: "https://openlibrary.org/developers/licensing",
    });
    expect(results[0]!.snippet).toBe(
      "by J.R.R. Tolkien · first published 1954 · 42 editions · Allen & Unwin · ISBN 9780618640157"
    );
  });

  it("resolves a bare work identifier to a /works path", async () => {
    mockFetch.mockImplementation(async () =>
      new Response(JSON.stringify({ numFound: 1, docs: [{ key: "OL99W", title: "A Bare Work" }] }), { status: 200 })
    );

    const results = await provider.search("q");
    expect(results[0]!.url).toBe("https://openlibrary.org/works/OL99W");
  });

  it("drops a document with no resolvable work key", async () => {
    mockFetch.mockImplementation(async () =>
      new Response(
        JSON.stringify({
          numFound: 2,
          docs: [{ key: "not-a-work" }, { key: "/works/OL2W", title: "Kept" }],
        }),
        { status: 200 }
      )
    );

    const results = await provider.search("q");
    expect(results).toHaveLength(1);
    expect(results[0]!.url).toBe("https://openlibrary.org/works/OL2W");
  });

  it("reports numFound on every result", async () => {
    mockFetch.mockImplementation(async () =>
      new Response(
        JSON.stringify({ numFound: 7, docs: [{ key: "/works/OL3W" }, { key: "/works/OL4W" }] }),
        { status: 200 }
      )
    );

    const results = await provider.search("q");
    expect(results.map((result) => result.total_results)).toEqual([7, 7]);
  });

  it("throws a retryable error for a non-OK response", async () => {
    mockFetch.mockImplementation(async () => new Response("", { status: 500 }));
    await expect(provider.search("q")).rejects.toBeInstanceOf(RetryableError);
  });

  it("returns an empty list for an empty docs array", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ numFound: 0, docs: [] }), { status: 200 }));
    await expect(provider.search("q")).resolves.toEqual([]);
  });

  it("sends page, limit, language, and fields to the Search API", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ numFound: 0, docs: [] }), { status: 200 }));

    await provider.search("books by Tolkien", { page: 2, max_results: 5, language: "en" });

    const url = searchUrl();
    expect(url).toContain("https://openlibrary.org/search.json");
    expect(url).toContain("page=2");
    expect(url).toContain("limit=5");
    expect(url).toContain("lang=en");
    expect(url).toContain("fields=");
    expect(url).toContain("q=books+by+Tolkien");
  });

  it("clamps limit to the documented 1-50 window", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ numFound: 0, docs: [] }), { status: 200 }));

    await provider.search("q", { max_results: 500 });
    expect(searchUrl()).toContain("limit=50");

    mockFetch.mockClear();
    await provider.search("q", { max_results: 0 });
    expect(searchUrl()).toContain("limit=1");
  });
});

describe("Open Library endpoint override (REQ-011)", () => {
  it("moves both search and health to the configured origin", async () => {
    vi.stubEnv("INFOBROKER_OPEN_LIBRARY_URL", "https://ol.example/api");
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ numFound: 0, docs: [] }), { status: 200 }));

    await provider.search("q");
    expect(searchUrl()).toContain("https://ol.example/api/search.json");

    mockFetch.mockClear();
    await provider.health();
    expect(searchUrl()).toContain("https://ol.example/api/search.json");
  });

  it("keeps the shipped origin for an empty or whitespace override", async () => {
    vi.stubEnv("INFOBROKER_OPEN_LIBRARY_URL", "   ");
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ numFound: 0, docs: [] }), { status: 200 }));

    await provider.search("q");
    expect(searchUrl()).toContain("https://openlibrary.org/search.json");
  });
});

describe("Open Library health (REQ-013)", () => {
  it("reports active on an OK probe", async () => {
    mockFetch.mockImplementation(async () => new Response("{}", { status: 200 }));
    await expect(provider.health()).resolves.toMatchObject({ status: "active" });
  });

  it("reports degraded on a non-OK response", async () => {
    mockFetch.mockImplementation(async () => new Response("", { status: 503 }));
    await expect(provider.health()).resolves.toMatchObject({ status: "degraded" });
  });

  it("reports inactive when the probe cannot connect", async () => {
    mockFetch.mockImplementation(async () => {
      throw new Error("network down");
    });
    await expect(provider.health()).resolves.toMatchObject({ status: "inactive" });
  });
});
