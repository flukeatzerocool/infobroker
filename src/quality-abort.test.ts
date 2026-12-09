// @implements REQ-139 aborted-partial aborted-empty
// The quality latency ceiling is enforced by a deadline race, so a provider
// whose retry backoff outlives the ceiling cannot hold the response. The two
// cases cover the partial answer and the empty one; both use the existing
// retry seam, not a stub that fakes cooperation.
import { afterAll, describe, expect, test } from "vitest";
import { startStubProvider, writeHermeticConfig, type HermeticProvider, type StubProvider } from "./lib/stub-provider.js";
import { withServer } from "./lib/mcp-stdio.js";

const cleanups: Array<() => Promise<void> | void> = [];

// The ceiling is 100 ms; the failing provider's backoff is 5 s. The assertions
// must prove the deadline beat the backoff, not that a loaded CI box answered
// inside a fixed wall-clock margin, so the bound is half the backoff: far above
// the ceiling and any scheduler slack, well below the retry delay.
const RETRY_BACKOFF_MS = 5000;
const CEILING_PROOF_MS = RETRY_BACKOFF_MS / 2;

afterAll(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

interface ToolPayload {
  status: string;
  provider: string;
  results: Array<Record<string, unknown>>;
  meta?: Record<string, unknown>;
  error?: { code: string; message: string };
}

function parse(text: string): ToolPayload {
  const prefix = text.startsWith("[OK] ") ? "[OK] " : text.startsWith("[ERROR] ") ? "[ERROR] " : "";
  expect(prefix).not.toBe("");
  return JSON.parse(text.slice(prefix.length)) as ToolPayload;
}

async function stub(mode: "ok" | "error"): Promise<StubProvider> {
  const server = await startStubProvider({ mode, results: 2 });
  cleanups.push(() => server.close());
  return server;
}

const provider = (slug: string, url: string, extra: Partial<HermeticProvider> = {}): HermeticProvider => ({
  slug,
  authEnv: `INFOBROKER_${slug.toUpperCase()}_API_KEY`,
  authOptional: true,
  url,
  ...extra,
});

async function run(): Promise<{ payload: ToolPayload; elapsedMs: number }> {
  const fast = await stub("ok");
  const late = await stub("error");
  const providers = [
    provider("prov_fast", fast.url, { rateLimit: { per_second: 50 } }),
    provider("prov_late", late.url, { rateLimit: { per_second: 50 }, retryCount: 1, retryBackoffMs: RETRY_BACKOFF_MS }),
  ];
  const cfg = writeHermeticConfig(fast.url, {
    providers,
    chains: { general_web: ["prov_fast", "prov_late"] },
    quality: { enabled: true, fuse_providers: 2, max_latency_ms: 100 },
  });
  let elapsedMs = 0;
  const text = await withServer({ env: cfg.env }, async (call) => {
    // The budget is the handler's, not server startup's.
    const started = Date.now();
    const message = await call("tools/call", {
      name: "infobroker_search_web",
      arguments: { query: "quality ceiling probe", priority: "quality", max_results: 5 },
    });
    elapsedMs = Date.now() - started;
    return (message.result as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? "";
  });
  return { payload: parse(text), elapsedMs };
}

describe("quality latency ceiling (REQ-139)", () => {
  test("returns the partial fused answer when the ceiling cancels the rest", async () => {
    const { payload, elapsedMs } = await run();
    expect(payload.status).toBe("ok");
    const quality = payload.meta?.quality as { aborted: boolean; within_latency: boolean; max_latency_ms: number };
    expect(quality.max_latency_ms).toBe(100);
    expect(quality.aborted).toBe(true);
    expect(quality.within_latency).toBe(false);
    expect(elapsedMs).toBeLessThan(CEILING_PROOF_MS);
  });

  test("returns quality_latency_exceeded when nothing answered by the ceiling", async () => {
    const fast = await stub("error");
    const late = await stub("error");
    const cfg = writeHermeticConfig(fast.url, {
      providers: [
        provider("prov_a", fast.url, { retryCount: 1, retryBackoffMs: RETRY_BACKOFF_MS, rateLimit: { per_second: 50 } }),
        provider("prov_b", late.url, { retryCount: 1, retryBackoffMs: RETRY_BACKOFF_MS, rateLimit: { per_second: 50 } }),
      ],
      chains: { general_web: ["prov_a", "prov_b"] },
      quality: { enabled: true, fuse_providers: 2, max_latency_ms: 100 },
    });
    let elapsedMs = 0;
    const text = await withServer({ env: cfg.env }, async (call) => {
      const started = Date.now();
      const message = await call("tools/call", {
        name: "infobroker_search_web",
        arguments: { query: "quality ceiling probe", priority: "quality" },
      });
      elapsedMs = Date.now() - started;
      return (message.result as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? "";
    });
    const payload = parse(text);
    expect(payload.status).toBe("error");
    expect(payload.error?.code).toBe("quality_latency_exceeded");
    expect(elapsedMs).toBeLessThan(CEILING_PROOF_MS);
  });
});
