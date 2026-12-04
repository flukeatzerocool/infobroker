// @implements REQ-020d
// Page 2 must reach the provider's offset parameter, one fixture per adapter.
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFetch = vi.fn(async (_url: string): Promise<Response> => new Response("", { status: 200 }));

vi.mock("../http.js", () => ({
  infobrokerFetch: (url: string) => mockFetch(url),
}));

import { provider as wikipedia } from "./wikipedia.js";
import { provider as arxiv } from "./arxiv.js";
import { provider as semanticScholar } from "./semantic_scholar.js";
import { provider as openalex } from "./openalex.js";
import { provider as crossref } from "./crossref.js";
import { provider as openLibrary } from "./open_library.js";
import { provider as wikiquote } from "./wikiquote.js";
import { provider as wikisource } from "./wikisource.js";

function lastUrl(): string {
  return mockFetch.mock.calls.at(-1)![0] as string;
}

beforeEach(() => {
  mockFetch.mockReset();
});

describe("provider pagination (REQ-020d)", () => {
  it("wikipedia sends sroffset", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ query: { search: [] } }), { status: 200 }));
    await wikipedia.search("page probe", { page: 2, max_results: 10 });
    expect(lastUrl()).toContain("sroffset=10");
  });

  it("arxiv sends start", async () => {
    mockFetch.mockImplementation(async () => new Response("<feed></feed>", { status: 200 }));
    await arxiv.search("page probe", { page: 2, max_results: 10 });
    expect(lastUrl()).toContain("start=10");
  });

  it("semantic scholar sends offset", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ data: [] }), { status: 200 }));
    await semanticScholar.search("page probe", { page: 2, max_results: 10 });
    expect(lastUrl()).toContain("offset=10");
  });

  it("openalex sends page", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ results: [] }), { status: 200 }));
    await openalex.search("page probe", { page: 2, max_results: 10 });
    expect(lastUrl()).toContain("page=2");
  });

  it("crossref sends offset", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ message: { items: [] } }), { status: 200 }));
    await crossref.search("page probe", { page: 2, max_results: 10 });
    expect(lastUrl()).toContain("offset=10");
  });

  it("open library sends page and limit", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ numFound: 0, docs: [] }), { status: 200 }));
    await openLibrary.search("page probe", { page: 2, max_results: 10 });
    expect(lastUrl()).toContain("page=2");
    expect(lastUrl()).toContain("limit=10");
  });

  it("wikiquote sends sroffset", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ query: { search: [] } }), { status: 200 }));
    await wikiquote.search("page probe", { page: 2, max_results: 10 });
    expect(lastUrl()).toContain("sroffset=10");
  });

  it("wikisource sends sroffset", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ query: { search: [] } }), { status: 200 }));
    await wikisource.search("page probe", { page: 2, max_results: 10 });
    expect(lastUrl()).toContain("sroffset=10");
  });
});
