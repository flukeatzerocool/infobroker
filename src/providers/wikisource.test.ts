// @implements REQ-003 REQ-011 REQ-020 REQ-070 REQ-071
// Wikisource adapter: MediaWiki search over primary texts. The fixtures pin the
// snippet stripping, the paren and subpage URL forms, the total match count, the
// attribution and licence pointer, the env override, the language subdomain,
// and the health ladder. The adapter reads the search endpoint only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RetryableError } from "../retry.js";
import { provider } from "./wikisource.js";

const mockFetch = vi.fn(async (_url: string): Promise<Response> => new Response("{}", { status: 200 }));

vi.mock("../http.js", () => ({
  infobrokerFetch: (url: string) => mockFetch(url),
}));

function searchUrl(): string {
  return String(mockFetch.mock.calls.at(-1)![0]);
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}

const CONSTITUTION = {
  title: "Constitution of the United States of America",
  snippet:
    'of this work, see United States Constitution. <b>Constitution</b> of the United States of America (1787) the Federal Convention of 1787 5Constitution of the',
  timestamp: "2026-10-26T14:43:00Z",
};

const CONSTITUTION_SNIPPET =
  "of this work, see United States Constitution. Constitution of the United States of America (1787) the Federal Convention of 1787 5Constitution of the";

describe("Wikisource search adapter (REQ-003, REQ-020)", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("maps a page into a fully attributed primary-text result", async () => {
    mockFetch.mockImplementation(async () =>
      jsonResponse({ query: { searchinfo: { totalhits: 42 }, search: [CONSTITUTION] } })
    );

    const results = await provider.search("full text of the Constitution", { max_results: 5, language: "en" });

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      title: "Constitution of the United States of America",
      url: "https://en.wikisource.org/wiki/Constitution_of_the_United_States_of_America",
      published_date: "2026-10-26T14:43:00Z",
      source_type: "primary_text",
      total_results: 42,
      attribution: "Wikisource",
      license: "Public domain or CC BY-SA 4.0 (per work)",
      license_url: "https://en.wikisource.org/wiki/Wikisource:Copyright_policy",
    });
    expect(results[0]!.snippet).toBe(CONSTITUTION_SNIPPET);
  });

  it("keeps parentheses in a disambiguated page title", async () => {
    mockFetch.mockImplementation(async () =>
      jsonResponse({
        query: {
          searchinfo: { totalhits: 1 },
          search: [{ title: "Gettysburg Address (Bliss copy)", snippet: "x", timestamp: "2026-01-01T00:00:00Z" }],
        },
      })
    );

    const results = await provider.search("q");
    expect(results[0]!.url).toBe("https://en.wikisource.org/wiki/Gettysburg_Address_(Bliss_copy)");
  });

  it("keeps the canonical literal slash in a subpage URL", async () => {
    mockFetch.mockImplementation(async () =>
      jsonResponse({
        query: {
          searchinfo: { totalhits: 1 },
          search: [
            {
              title:
                "Constitution of the United States of America/Annotated/Introduction/Preamble, Articles, and Amendments",
              snippet: "x",
              timestamp: "2026-01-01T00:00:00Z",
            },
          ],
        },
      })
    );

    const results = await provider.search("q");
    expect(results[0]!.url).toBe(
      "https://en.wikisource.org/wiki/Constitution_of_the_United_States_of_America/Annotated/Introduction/Preamble%2C_Articles%2C_and_Amendments"
    );
    expect(results[0]!.url).not.toContain("%2F");
  });

  it("drops an item with no title", async () => {
    mockFetch.mockImplementation(async () =>
      jsonResponse({
        query: {
          searchinfo: { totalhits: 2 },
          search: [{ snippet: "no title" }, { title: "Kept", snippet: "y", timestamp: "2026-01-01T00:00:00Z" }],
        },
      })
    );

    const results = await provider.search("q");
    expect(results).toHaveLength(1);
    expect(results[0]!.title).toBe("Kept");
  });

  it("throws a retryable error for a non-OK response", async () => {
    mockFetch.mockImplementation(async () => new Response("", { status: 500 }));
    await expect(provider.search("q")).rejects.toBeInstanceOf(RetryableError);
  });

  it("returns an empty list for an empty search array", async () => {
    mockFetch.mockImplementation(async () => jsonResponse({ query: { searchinfo: { totalhits: 0 }, search: [] } }));
    await expect(provider.search("q")).resolves.toEqual([]);
  });

  it("sends srsearch, srlimit, sroffset, and origin to the Action API", async () => {
    mockFetch.mockImplementation(async () => jsonResponse({ query: { searchinfo: { totalhits: 0 }, search: [] } }));

    await provider.search("full text of the Constitution", { page: 2, max_results: 5, language: "en" });

    const url = searchUrl();
    expect(url).toContain("https://en.wikisource.org/w/api.php");
    expect(url).toContain("action=query");
    expect(url).toContain("list=search");
    expect(url).toContain("srsearch=full+text+of+the+Constitution");
    expect(url).toContain("srlimit=5");
    expect(url).toContain("sroffset=5");
    expect(url).toContain("origin=*");
    expect(url).toContain("format=json");
  });

  it("clamps srlimit to the documented 1-50 window", async () => {
    mockFetch.mockImplementation(async () => jsonResponse({ query: { searchinfo: { totalhits: 0 }, search: [] } }));

    await provider.search("q", { max_results: 500 });
    expect(searchUrl()).toContain("srlimit=50");

    mockFetch.mockClear();
    await provider.search("q", { max_results: 0 });
    expect(searchUrl()).toContain("srlimit=1");

    mockFetch.mockClear();
    await provider.search("q");
    expect(searchUrl()).toContain("srlimit=10");
  });

  it("uses the language subdomain when no endpoint override is set", async () => {
    mockFetch.mockImplementation(async () => jsonResponse({ query: { searchinfo: { totalhits: 0 }, search: [] } }));

    await provider.search("q", { language: "de" });
    expect(searchUrl()).toContain("https://de.wikisource.org/w/api.php");
  });
});

describe("Wikisource endpoint override (REQ-011)", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockImplementation(async () => jsonResponse({ query: { searchinfo: { totalhits: 0 }, search: [] } }));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("moves both search and health to the configured origin", async () => {
    vi.stubEnv("INFOBROKER_WIKISOURCE_URL", "https://ws.example/api");

    await provider.search("q");
    expect(searchUrl()).toContain("https://ws.example/api/w/api.php");

    mockFetch.mockClear();
    mockFetch.mockImplementation(async () => new Response("{}", { status: 200 }));
    await provider.health();
    expect(searchUrl()).toContain("https://ws.example/api/w/api.php");
  });

  it("keeps the shipped origin for an empty or whitespace override", async () => {
    vi.stubEnv("INFOBROKER_WIKISOURCE_URL", "   ");
    await provider.search("q");
    expect(searchUrl()).toContain("https://en.wikisource.org/w/api.php");

    mockFetch.mockClear();
    vi.stubEnv("INFOBROKER_WIKISOURCE_URL", "");
    await provider.search("q");
    expect(searchUrl()).toContain("https://en.wikisource.org/w/api.php");
  });
});

describe("Wikisource health (REQ-013)", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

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
