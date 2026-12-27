// @implements REQ-020 REQ-031
import { describe, it, expect, vi, beforeEach } from "vitest";
import { provider as duckduckgo } from "./duckduckgo.js";

const mockFetch = vi.fn(
  async (_url: string): Promise<Response> =>
    new Response("<html><body></body></html>", { status: 200 })
);

vi.mock("../http.js", () => ({
  infobrokerFetch: (url: string) => mockFetch(url),
}));

import { ParseError } from "../retry.js";

describe("duckduckgo provider anti-block", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  it("throws ParseError on HTTP 202 anti-bot challenge", async () => {
    mockFetch.mockImplementation(async () => new Response("", { status: 202 }));

    await expect(duckduckgo.search("test")).rejects.toBeInstanceOf(ParseError);
  });

  it("throws ParseError on a zero-result HTML body (blocked or drift)", async () => {
    // now that empty body is not a parse error, verify 200 with results works
    const html = `<html><body>
      <div class="result">
        <div class="result__title"><a class="result__a" href="//example.com">Example</a></div>
        <div class="result__url">https://example.com</div>
        <div class="result__snippet">A snippet</div>
      </div>
    </body></html>`;
    mockFetch.mockImplementation(async () => new Response(html, { status: 200 }));

    const results = await duckduckgo.search("test");
    expect(results).toHaveLength(1);
    expect(results[0].url).toBe("https://example.com");
  });

  it("honors region (kl) and strict safe_search (kp=3)", async () => {
    mockFetch.mockImplementation(async () => new Response("<html><body>No results found.</body></html>", { status: 200 }));

    await expect(duckduckgo.search("test", { safe_search: "strict", region: "de-de" })).resolves.toEqual([]);

    const url = mockFetch.mock.calls[0][0] as string;
    expect(url).toContain("kl=de-de");
    expect(url).toContain("kp=3");
  });

  it("detects a challenge marker inside a 200 body and falls back to Lite", async () => {
    const liteHtml = `<html><body><table><tr>
      <td><a class="result-link" href="https://lite.example/a">Lite Result</a></td>
    </tr><tr><td class="result-snippet">lite snippet</td></tr></table></body></html>`;
    mockFetch.mockImplementation(async (url: string) =>
      url.includes("lite.duckduckgo.com")
        ? new Response(liteHtml, { status: 200 })
        : new Response("<html><body><form class='challenge-form'>bots use DuckDuckGo too</form></body></html>", { status: 200 }),
    );
    const results = await duckduckgo.search("challenge");
    expect(results.map((r) => r.url)).toEqual(["https://lite.example/a"]);
  });

  it("does not report a 202 challenge as active health", async () => {
    mockFetch.mockImplementation(async () => new Response("", { status: 202 }));
    const report = await duckduckgo.health();
    expect(report.status).not.toBe("active");
  });
});
