// @implements REQ-140
// One fixture per documented dialect: the compiled constraints reach the
// provider's emitted URL or JSON body.
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFetch = vi.fn(async (_url: string, _init?: RequestInit): Promise<Response> => new Response("", { status: 200 }));

vi.mock("../http.js", () => ({
  infobrokerFetch: (url: string, init?: RequestInit) => mockFetch(url, init),
}));

vi.mock("../key-pool.js", () => ({
  resolveApiKey: () => "test-key",
  markKeySuccess: () => {},
  noteAuthStatus: () => {},
}));

import { compileQuery } from "../query-dialects.js";
import { provider as openalex } from "./openalex.js";
import { provider as crossref } from "./crossref.js";
import { provider as arxiv } from "./arxiv.js";
import { provider as github } from "./github.js";
import { provider as hackerNews } from "./hacker_news.js";
import { provider as gdelt } from "./gdelt.js";
import { provider as sec } from "./sec_edgar.js";
import { provider as exa } from "./exa.js";
import { provider as tavily } from "./tavily.js";
import { provider as yep } from "./yep.js";

const RAW = 'site:example.com "exact words" -spam filetype:pdf budget';
const NOW = new Date("2026-12-01T00:00:00Z");

function optionsFor(slug: string) {
  const compiled = compileQuery(RAW, slug, "month", NOW);
  return { query: compiled.query, options: { max_results: 5, constraints: compiled.constraints } };
}

function lastUrl(): string {
  return mockFetch.mock.calls.at(-1)![0] as string;
}

function lastBody(): Record<string, unknown> {
  return JSON.parse(String(mockFetch.mock.calls.at(-1)![1]?.body ?? "{}")) as Record<string, unknown>;
}

beforeEach(() => {
  mockFetch.mockReset();
});

describe("provider dialect fixtures (REQ-140)", () => {
  it("openalex emits the from_publication_date filter", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ results: [] }), { status: 200 }));
    const { query, options } = optionsFor("openalex");
    await openalex.search(query, options);
    expect(lastUrl()).toContain("filter=from_publication_date");
  });

  it("crossref emits the from-pub-date filter", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ message: { items: [] } }), { status: 200 }));
    const { query, options } = optionsFor("crossref");
    await crossref.search(query, options);
    expect(lastUrl()).toContain("filter=from-pub-date");
  });

  it("arxiv emits submittedDate in search_query", async () => {
    mockFetch.mockImplementation(async () => new Response("<feed></feed>", { status: 200 }));
    const { query, options } = optionsFor("arxiv");
    await arxiv.search(query, options);
    expect(decodeURIComponent(lastUrl())).toContain("submittedDate:[");
  });

  it("github emits repo, extension and created qualifiers", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ items: [] }), { status: 200 }));
    const { query, options } = optionsFor("github");
    await github.search(query, options);
    const url = decodeURIComponent(lastUrl());
    expect(url).toContain("repo:example.com");
    expect(url).toContain("extension:pdf");
    expect(url).toContain("created:>=2026-11-01");
  });

  it("hacker news emits numericFilters", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ hits: [] }), { status: 200 }));
    const { query, options } = optionsFor("hacker_news");
    await hackerNews.search(query, options);
    expect(lastUrl()).toContain("numericFilters=");
  });

  it("gdelt emits domain and timespan", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ articles: [] }), { status: 200 }));
    const { query, options } = optionsFor("gdelt");
    await gdelt.search(query, options);
    const url = decodeURIComponent(lastUrl());
    expect(url).toContain("domain:example.com");
    expect(url).toContain("timespan=30d");
  });

  it("sec emits startdt", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ hits: { hits: [] } }), { status: 200 }));
    const { query, options } = optionsFor("sec_edgar");
    await sec.search(query, options);
    expect(lastUrl()).toContain("startdt=2026-11-01");
  });

  it("exa emits includeDomains and startPublishedDate", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ results: [] }), { status: 200 }));
    const { query, options } = optionsFor("exa");
    await exa.search(query, options);
    const body = lastBody();
    expect(body.includeDomains).toEqual(["example.com"]);
    expect(body.startPublishedDate).toBe("2026-11-01");
  });

  it("tavily emits include_domains and days", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ results: [] }), { status: 200 }));
    const { query, options } = optionsFor("tavily");
    await tavily.search(query, options);
    const body = lastBody();
    expect(body.include_domains).toEqual(["example.com"]);
    expect(body.days).toBe(30);
  });

  it("yep emits an operator-free query", async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({ results: [] }), { status: 200 }));
    const { query, options } = optionsFor("yep");
    await yep.search(query, options);
    const body = lastBody();
    expect(String(body.query)).not.toContain("site:");
    expect(String(body.query)).not.toContain("filetype:");
  });
});
