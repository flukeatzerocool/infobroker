// @implements REQ-141
// Provider diagnostics attribution through the spawned server: a failed
// attempt's diagnostics must not leak onto a response served by another
// provider, and a serving provider's own diagnostics are preserved.
import { afterAll, describe, expect, test } from "vitest";
import { createServer } from "node:http";
import { startStubProvider, writeHermeticConfig, type HermeticProvider, type StubProvider } from "./lib/stub-provider.js";
import { withServer, type RpcMessage } from "./lib/mcp-stdio.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterAll(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

interface ToolPayload {
  status: string;
  provider: string;
  results: Array<Record<string, unknown>>;
  meta?: Record<string, unknown>;
}

function parse(text: string): ToolPayload {
  const prefix = text.startsWith("[OK] ") ? "[OK] " : text.startsWith("[ERROR] ") ? "[ERROR] " : "";
  expect(prefix).not.toBe("");
  return JSON.parse(text.slice(prefix.length)) as ToolPayload;
}

async function search(call: (method: string, params: unknown) => Promise<RpcMessage>, query: string): Promise<ToolPayload> {
  const msg = await call("tools/call", { name: "infobroker_search_web", arguments: { query } });
  const text = (msg.result as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? "";
  return parse(text);
}

async function searxngServer(mode: "failing-search" | "serving-with-diagnostics"): Promise<string> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const q = url.searchParams.get("q") ?? "";
    res.writeHead(200, { "content-type": "application/json" });
    if (mode === "failing-search" && q !== "test") {
      res.end(JSON.stringify({ results: [], unresponsive_engines: [["bing", "CAPTCHA"]] }));
      return;
    }
    res.end(
      JSON.stringify({
        results: [{ title: "SearXNG result", url: "https://searxng.example/1", content: "searxng body" }],
        unresponsive_engines: mode === "serving-with-diagnostics" ? ["bing: CAPTCHA"] : [],
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const url = `http://127.0.0.1:${port}`;
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return url;
}

function provider(slug: string, url: string): HermeticProvider {
  return {
    slug,
    authEnv: `INFOBROKER_${slug.toUpperCase()}_API_KEY`,
    authOptional: true,
    url,
  };
}

describe("provider diagnostics attribution (CR-10)", () => {
  test("omits a failed provider's diagnostics when a fallback serves the answer", async () => {
    const searxngUrl = await searxngServer("failing-search");
    const fallback: StubProvider = await startStubProvider({ mode: "ok", results: 1 });
    cleanups.push(() => fallback.close());
    const cfg = writeHermeticConfig(searxngUrl, {
      providers: [provider("stub_fallback", fallback.url)],
      chains: { general_web: ["searxng", "stub_fallback"] },
      enable: ["searxng"],
      output: { hedge_enabled: false },
    });
    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, "diagnostics fallback probe");
      expect(payload.status).toBe("ok");
      expect(payload.provider).toBe("stub_fallback");
      expect((payload.meta ?? {}).provider_diagnostics).toBeUndefined();
    });
  }, 30_000);

  test("includes diagnostics when the serving provider produced them", async () => {
    const searxngUrl = await searxngServer("serving-with-diagnostics");
    const cfg = writeHermeticConfig(searxngUrl, {
      enable: ["searxng"],
      chains: { general_web: ["searxng"] },
      output: { hedge_enabled: false },
    });
    await withServer({ env: cfg.env }, async (call) => {
      const payload = await search(call, "diagnostics serving probe");
      expect(payload.status).toBe("ok");
      expect(payload.provider).toBe("searxng");
      expect(payload.meta?.provider_diagnostics).toEqual({
        provider: "searxng",
        result_count: 1,
        unresponsive_engines: ["bing: CAPTCHA"],
        unresponsive_count: 1,
      });
    });
  }, 30_000);
});
