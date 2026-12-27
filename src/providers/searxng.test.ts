// @implements REQ-011 searxng-failover
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({ fetch: vi.fn() }));

vi.mock("../http.js", () => ({
  infobrokerFetch: (url: string, init?: unknown) => h.fetch(url, init),
}));

import { provider } from "./searxng.js";

function reply(status: number, body: unknown = { results: [] }) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

const saved = process.env["INFOBROKER_SEARXNG_URL"];

beforeEach(() => {
  h.fetch.mockReset();
  process.env["INFOBROKER_SEARXNG_URL"] = "http://searx-a.example, http://searx-b.example/";
});

afterEach(() => {
  if (saved === undefined) delete process.env["INFOBROKER_SEARXNG_URL"];
  else process.env["INFOBROKER_SEARXNG_URL"] = saved;
});

describe("multi-instance SearXNG (REQ-011)", () => {
  it("second instance serves when the first fails", async () => {
    h.fetch.mockImplementation(async (url: string) =>
      url.startsWith("http://searx-a.example")
        ? reply(503)
        : reply(200, { results: [{ title: "ok", url: "https://example.com/1", content: "s" }] }),
    );

    const results = await provider.search!("fallback", {});
    expect(results).toHaveLength(1);
    expect(h.fetch.mock.calls.map((call) => call[0])).toEqual([
      "http://searx-a.example/search?q=fallback&format=json",
      "http://searx-b.example/search?q=fallback&format=json",
    ]);
  });

  it("reports the last failure when every instance is down", async () => {
    h.fetch.mockImplementation(async () => reply(503));
    await expect(provider.search!("down", {})).rejects.toThrow("HTTP 503");
  });

  it("does not fail over after a cancellation", async () => {
    const abort = new Error("aborted");
    abort.name = "AbortError";
    h.fetch.mockRejectedValue(abort);
    await expect(provider.search!("stop", {})).rejects.toThrow("aborted");
    expect(h.fetch).toHaveBeenCalledTimes(1);
  });

  it("throws with engine diagnostics when every engine is unresponsive", async () => {
    h.fetch.mockImplementation(async () =>
      reply(200, {
        results: [],
        unresponsive_engines: [["bing", "CAPTCHA"], ["yahoo", "timeout"]],
      }),
    );
    const diagnostics: Array<Record<string, unknown>> = [];
    await expect(
      provider.search!("empty", { onDiagnostics: (d) => diagnostics.push(d) }),
    ).rejects.toThrow(/unresponsive engines.*bing.*yahoo/i);
    expect(diagnostics.at(-1)).toMatchObject({
      provider: "searxng",
      result_count: 0,
      unresponsive_engines: ["bing: CAPTCHA", "yahoo: timeout"],
      unresponsive_count: 2,
    });
  });

  it("treats JSON with all engines unresponsive as degraded health", async () => {
    h.fetch.mockImplementation(async () =>
      reply(200, { results: [], unresponsive_engines: [["bing", "CAPTCHA"]] }),
    );
    const report = await provider.health!();
    expect(report.status).toBe("degraded");
  });

  it("reports diagnostics for a normal result set", async () => {
    h.fetch.mockImplementation(async (url: string) =>
      url.startsWith("http://searx-a.example")
        ? reply(200, { results: [{ title: "ok", url: "https://example.com/1", content: "s" }], unresponsive_engines: [] })
        : reply(503),
    );
    const diagnostics: Array<Record<string, unknown>> = [];
    await provider.search!("diag", { onDiagnostics: (d) => diagnostics.push(d) });
    expect(diagnostics[0]).toMatchObject({ provider: "searxng", result_count: 1, unresponsive_count: 0 });
  });

  it("health probes the next instance when the first fails", async () => {
    h.fetch.mockImplementation(async (url: string) =>
      url.startsWith("http://searx-a.example") ? reply(503) : reply(200, { results: [] })
    );
    const report = await provider.health!();
    expect(report.status).toBe("active");
    expect(String(h.fetch.mock.calls.at(-1)![0])).toContain("http://searx-b.example");
  });
});
