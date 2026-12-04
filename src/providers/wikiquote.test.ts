// @implements REQ-003 REQ-011 REQ-020 REQ-070 REQ-071
// Wikiquote adapter: MediaWiki search over quotation pages. The fixtures pin
// the snippet stripping, the page URL, the total match count, the attribution
// and licence pointer, the env override, the language subdomain, and the
// health ladder. The adapter reads the search endpoint only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RetryableError } from "../retry.js";
import { provider } from "./wikiquote.js";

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

const FEAR = {
  title: "Fear",
  snippet:
    '<span class="searchmatch">belief</span> that the only thing we have to fear is fear itself—nameless, unreasoning, unjustified terror which paralyzes needed efforts to convert retreat into',
  timestamp: "2026-11-23T01:02:41Z",
};

const FEAR_SNIPPET =
  "belief that the only thing we have to fear is fear itself—nameless, unreasoning, unjustified terror which paralyzes needed efforts to convert retreat into";

describe("Wikiquote search adapter (REQ-003, REQ-020)", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("maps a page into a fully attributed quotation result", async () => {
    mockFetch.mockImplementation(async () =>
      jsonResponse({ query: { searchinfo: { totalhits: 123 }, search: [FEAR] } })
    );

    const results = await provider.search("who said fear itself", { max_results: 5, language: "en" });

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      title: "Fear",
      url: "https://en.wikiquote.org/wiki/Fear",
      published_date: "2026-11-23T01:02:41Z",
      source_type: "quotation",
      total_results: 123,
      attribution: "Wikiquote",
      license: "CC BY-SA 4.0; quotations may be copyrighted",
      license_url: "https://en.wikiquote.org/wiki/Wikiquote:Copyrights",
    });
    expect(results[0]!.snippet).toBe(FEAR_SNIPPET);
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
    expect(results[0]!.url).toBe("https://en.wikiquote.org/wiki/Gettysburg_Address_(Bliss_copy)");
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

    await provider.search("who said fear itself", { page: 2, max_results: 5, language: "en" });

    const url = searchUrl();
    expect(url).toContain("https://en.wikiquote.org/w/api.php");
    expect(url).toContain("action=query");
    expect(url).toContain("list=search");
    expect(url).toContain("srsearch=who+said+fear+itself");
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

    await provider.search("q", { language: "fr" });
    expect(searchUrl()).toContain("https://fr.wikiquote.org/w/api.php");
  });
});

describe("Wikiquote endpoint override (REQ-011)", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockImplementation(async () => jsonResponse({ query: { searchinfo: { totalhits: 0 }, search: [] } }));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("moves both search and health to the configured origin", async () => {
    vi.stubEnv("INFOBROKER_WIKIQUOTE_URL", "https://wq.example/api");

    await provider.search("q");
    expect(searchUrl()).toContain("https://wq.example/api/w/api.php");

    mockFetch.mockClear();
    mockFetch.mockImplementation(async () => new Response("{}", { status: 200 }));
    await provider.health();
    expect(searchUrl()).toContain("https://wq.example/api/w/api.php");
  });

  it("keeps the shipped origin for an empty or whitespace override", async () => {
    vi.stubEnv("INFOBROKER_WIKIQUOTE_URL", "   ");
    await provider.search("q");
    expect(searchUrl()).toContain("https://en.wikiquote.org/w/api.php");

    mockFetch.mockClear();
    vi.stubEnv("INFOBROKER_WIKIQUOTE_URL", "");
    await provider.search("q");
    expect(searchUrl()).toContain("https://en.wikiquote.org/w/api.php");
  });
});

describe("Wikiquote health (REQ-013)", () => {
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
