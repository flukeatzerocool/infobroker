// @implements REQ-011
// The scholarly endpoints are a deployment surface: the shipped origins stay
// byte-identical when `INFOBROKER_<SLUG>_URL` is unset, empty or whitespace,
// and one override reaches every call site — search, health, OpenAlex's DOI
// lookup and arXiv's page fetch — so a loopback mirror never leaks a request
// to the production host. `fetch` is stubbed throughout; no test here makes a
// request.
import { afterEach, describe, expect, it, vi } from "vitest";
import { arxivBaseUrl, provider as arxiv } from "./arxiv.js";
import { openAlexBaseUrl, provider as openalex } from "./openalex.js";
import { semanticScholarBaseUrl, provider as semanticScholar } from "./semantic_scholar.js";

const S2_DEFAULT = "https://api.semanticscholar.org/graph/v1";
const OPENALEX_DEFAULT = "https://api.openalex.org";
const ARXIV_DEFAULT = "https://export.arxiv.org";

function stubFetch(body: string): string[] {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: unknown) => {
    calls.push(String(input));
    return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("scholarly endpoint overrides (REQ-011)", () => {
  it("keeps the shipped origins when unset", () => {
    expect(semanticScholarBaseUrl()).toBe(S2_DEFAULT);
    expect(openAlexBaseUrl()).toBe(OPENALEX_DEFAULT);
    expect(arxivBaseUrl()).toBe(ARXIV_DEFAULT);
  });

  it("treats empty and whitespace values as unset", () => {
    vi.stubEnv("INFOBROKER_SEMANTIC_SCHOLAR_URL", "   ");
    vi.stubEnv("INFOBROKER_OPENALEX_URL", "");
    vi.stubEnv("INFOBROKER_ARXIV_URL", " ");
    expect(semanticScholarBaseUrl()).toBe(S2_DEFAULT);
    expect(openAlexBaseUrl()).toBe(OPENALEX_DEFAULT);
    expect(arxivBaseUrl()).toBe(ARXIV_DEFAULT);
  });

  it("normalizes a trailing slash", () => {
    vi.stubEnv("INFOBROKER_SEMANTIC_SCHOLAR_URL", "http://127.0.0.1:9000/graph/v1/");
    vi.stubEnv("INFOBROKER_OPENALEX_URL", "http://127.0.0.1:9000///");
    vi.stubEnv("INFOBROKER_ARXIV_URL", "http://127.0.0.1:9000/");
    expect(semanticScholarBaseUrl()).toBe("http://127.0.0.1:9000/graph/v1");
    expect(openAlexBaseUrl()).toBe("http://127.0.0.1:9000");
    expect(arxivBaseUrl()).toBe("http://127.0.0.1:9000");
  });

  it("routes the Semantic Scholar search and health calls to the override", async () => {
    vi.stubEnv("INFOBROKER_SEMANTIC_SCHOLAR_URL", "http://127.0.0.1:9000/graph/v1");
    const calls = stubFetch(JSON.stringify({ data: [] }));

    await semanticScholar.search!("protein folding", { max_results: 1 });
    await semanticScholar.health!();

    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("http://127.0.0.1:9000/graph/v1/paper/search?");
    expect(calls[1]).toContain("http://127.0.0.1:9000/graph/v1/paper/search?query=test");
  });

  it("routes the OpenAlex search, DOI lookup and health calls to the override", async () => {
    vi.stubEnv("INFOBROKER_OPENALEX_URL", "http://127.0.0.1:9000");
    const calls = stubFetch(JSON.stringify({ results: [], display_name: undefined }));

    await openalex.search!("protein folding", { max_results: 1 });
    await openalex.lookupDoi?.("10.1234/example");
    await openalex.health!();

    expect(calls).toHaveLength(3);
    expect(calls[0]).toContain("http://127.0.0.1:9000/works?");
    expect(calls[1]).toContain("http://127.0.0.1:9000/works/https://doi.org/10.1234/example");
    expect(calls[2]).toContain("http://127.0.0.1:9000/works?search=test");
  });

  it("routes the arXiv search, page fetch and health calls to the override", async () => {
    vi.stubEnv("INFOBROKER_ARXIV_URL", "http://127.0.0.1:9000");
    const calls = stubFetch("<feed></feed>");

    await arxiv.search!("protein folding", { max_results: 1 });
    await arxiv.fetchPage!("https://arxiv.org/abs/2401.00001");
    await arxiv.health!();

    expect(calls).toHaveLength(3);
    expect(calls[0]).toContain("http://127.0.0.1:9000/api/query?search_query=protein");
    expect(calls[1]).toContain("http://127.0.0.1:9000/api/query?id_list=2401.00001");
    expect(calls[2]).toContain("http://127.0.0.1:9000/api/query?search_query=test");
  });
});
