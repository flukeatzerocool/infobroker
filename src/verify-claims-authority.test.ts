// @implements REQ-026f
// Boundary proof through the spawned server: a low-authority contradiction is
// recorded in sources but does not force `contested` when the agreeing cluster
// is credible. The stub provider returns explicit reuters.com, bbc.com, and
// reddit.com result URLs under an explicit contradiction-weight override.
import { afterAll, describe, expect, test } from "vitest";
import {
  startStubProvider,
  writeHermeticConfig,
  type HermeticConfig,
  type HermeticProvider,
  type StubProvider,
} from "./lib/stub-provider.js";
import { withServer, type RpcMessage } from "./lib/mcp-stdio.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterAll(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

interface ToolPayload {
  status: string;
  findings?: Array<{
    claim?: string;
    verdict: string;
    verdict_reason?: string;
    sources?: Array<{ url?: string; support?: string }>;
  }>;
}

function parse(text: string): ToolPayload {
  const prefix = text.startsWith("[OK] ") ? "[OK] " : text.startsWith("[ERROR] ") ? "[ERROR] " : "";
  expect(prefix).not.toBe("");
  return JSON.parse(text.slice(prefix.length)) as ToolPayload;
}

async function stub(options: Parameters<typeof startStubProvider>[0]): Promise<StubProvider> {
  const server = await startStubProvider(options);
  cleanups.push(() => server.close());
  return server;
}

function provider(slug: string, url: string): HermeticProvider {
  return {
    slug,
    authEnv: `INFOBROKER_${slug.toUpperCase()}_API_KEY`,
    authOptional: true,
    url,
  };
}

function configWith(providers: HermeticProvider[], options: Parameters<typeof writeHermeticConfig>[1] = {}): HermeticConfig {
  return writeHermeticConfig(providers[0]?.url ?? "http://127.0.0.1:1", { providers, ...options });
}

describe("verify_claims authority contradiction boundary", () => {
  test("a low-authority contradiction does not make a credible finding contested", async () => {
    const stubServer = await stub({
      mode: "ok",
      urls: [
        "https://reuters.com/world/coffee-study",
        "https://bbc.com/news/coffee-health",
        "https://reddit.com/r/coffee/comments/123",
      ],
      contents: [
        "a large study finds coffee reduces the risk of heart disease",
        "research shows coffee reduces the risk of heart disease substantially",
        "coffee increases the risk of heart disease according to anonymous posts",
      ],
    });
    const cfg = configWith([provider("stub_a", stubServer.url)], {
      output: { hedge_enabled: false },
      corroboration: {
        max_iterations: 1,
        max_http_calls: 5,
        confidence_threshold: 0.5,
        contradiction_min_weight: 0.35,
        authority: {
          source_type: { unknown: 0.6, web_search: 0.8 },
          domain_overrides: { "reddit.com": 0.1, "reuters.com": 0.9, "bbc.com": 0.9 },
        },
      },
    });
    await withServer({ env: cfg.env }, async (call) => {
      const msg: RpcMessage = await call("tools/call", {
        name: "infobroker_verify_claims",
        arguments: { query: "coffee reduces the risk of heart disease" },
      });
      const text = (msg.result as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? "";
      const payload = parse(text);
      expect(payload.status).toBe("ok");
      const finding = payload.findings?.[0];
      expect(finding).toBeDefined();
      expect(finding?.verdict).not.toBe("contested");
      expect(finding?.sources?.some((source) => source.url?.includes("reddit.com"))).toBe(true);
    });
  });
});
