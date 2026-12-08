// @implements REQ-021
// fetchParseHtml must query the language edition named by the URL, falling back
// to English for a bare title, a malformed URL, www, or a nested subdomain.
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFetch = vi.fn(async (_url: string): Promise<Response> => new Response("{}", { status: 200 }));

vi.mock("../http.js", () => ({
  infobrokerFetch: (url: string) => mockFetch(url),
}));

import { fetchParseHtml } from "./wikipedia.js";

function lastUrl(): string {
  const calls = mockFetch.mock.calls;
  return String(calls[calls.length - 1][0]);
}

describe("wikipedia fetchParseHtml language edition (REQ-021)", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValue(
      new Response(JSON.stringify({ parse: { text: { "*": "<p>body</p>" } } }), { status: 200 }),
    );
  });

  it("queries the German edition for a de.wikipedia.org URL", async () => {
    await fetchParseHtml("https://de.wikipedia.org/wiki/Berlin");
    expect(lastUrl()).toContain("https://de.wikipedia.org/w/api.php");
  });

  it("queries the English edition for an en.wikipedia.org URL", async () => {
    await fetchParseHtml("https://en.wikipedia.org/wiki/Berlin");
    expect(lastUrl()).toContain("https://en.wikipedia.org/w/api.php");
  });

  it("falls back to English for a bare title", async () => {
    await fetchParseHtml("Berlin");
    expect(lastUrl()).toContain("https://en.wikipedia.org/w/api.php");
  });

  it("falls back to English for a malformed URL", async () => {
    await fetchParseHtml("http://[");
    expect(lastUrl()).toContain("https://en.wikipedia.org/w/api.php");
  });

  it("falls back to English for https://www.wikipedia.org", async () => {
    await fetchParseHtml("https://www.wikipedia.org/wiki/Berlin");
    expect(lastUrl()).toContain("https://en.wikipedia.org/w/api.php");
  });

  it("falls back to English for a mobile nested subdomain", async () => {
    await fetchParseHtml("https://de.m.wikipedia.org/wiki/Berlin");
    expect(lastUrl()).toContain("https://en.wikipedia.org/w/api.php");
  });
});
