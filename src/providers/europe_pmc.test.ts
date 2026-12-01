// @implements REQ-020a
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFetch = vi.fn(async (_url: string): Promise<Response> => new Response(JSON.stringify({ resultList: { result: [] } }), { status: 200 }));

vi.mock("../http.js", () => ({
  infobrokerFetch: (url: string) => mockFetch(url),
}));

import { provider as europePmc } from "./europe_pmc.js";

function lastUrl(): string {
  return decodeURIComponent(mockFetch.mock.calls.at(-1)![0] as string);
}

beforeEach(() => {
  mockFetch.mockReset();
});

describe("Europe PMC synonym expansion (REQ-020a)", () => {
  it("enables synonyms and a MESH clause for an academic medical query", async () => {
    await europePmc.search("diabetes treatment outcomes", { task_type: "academic" });
    const url = lastUrl();
    expect(url).toContain("synonym=true");
    expect(url).toContain('MESH:"diabetes"');
  });

  it("leaves a non-academic or non-medical query unchanged", async () => {
    await europePmc.search("sourdough baking", { task_type: "academic" });
    expect(lastUrl()).not.toContain("synonym=true");

    await europePmc.search("diabetes treatment outcomes", { task_type: "general_web" });
    expect(lastUrl()).not.toContain("synonym=true");
  });
});
