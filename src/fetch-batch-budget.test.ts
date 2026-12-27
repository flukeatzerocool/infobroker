// @implements REQ-021 shared-deadline
// @implements REQ-021 partial-errors
// @implements REQ-021 omitted-default
// Boundary proof through the spawned server: an omitted max_length follows
// fetch.default_max_chars, a mixed batch keeps the fast result and reports only
// the slow URL in top-level errors, an all-failing batch carries errors beside
// meta.per_query, and the batch settles inside the outer tool budget after the
// slow request is aborted.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createServer, type Server } from "node:http";
import { writeHermeticConfig } from "./lib/stub-provider.js";
import { withServer, type RpcMessage } from "./lib/mcp-stdio.js";

interface ToolResult {
  content: Array<{ type: string; text: string }>;
}

interface Envelope {
  status: string;
  results?: Array<{ url?: string; snippet?: string; truncated?: boolean }>;
  errors?: Array<{ url?: string; error?: { code?: string; message?: string } }>;
  truncated?: boolean;
  meta?: { per_query?: Array<{ query?: string; url?: string; status?: string; error?: unknown }>; [key: string]: unknown };
}

function parse(text: string): Envelope {
  const prefix = text.startsWith("[OK] ") ? "[OK] " : text.startsWith("[ERROR] ") ? "[ERROR] " : "";
  expect(prefix, `unexpected envelope prefix: ${text.slice(0, 80)}`).not.toBe("");
  return JSON.parse(text.slice(prefix.length)) as Envelope;
}

async function callFetch(call: (method: string, params: unknown) => Promise<RpcMessage>, args: Record<string, unknown>): Promise<Envelope> {
  const msg = await call("tools/call", { name: "infobroker_fetch_page", arguments: args });
  const result = msg.result as ToolResult | undefined;
  return parse(result?.content?.[0]?.text ?? "");
}

const CONFIGURED_CAP = 120;
const BUDGET_MS = 800;

let httpServer: Server;
let baseUrl: string;
let slowAborted = 0;

beforeAll(async () => {
  httpServer = createServer((req, res) => {
    const path = req.url ?? "/";
    if (path === "/long") {
      const body = `word ${"lorem ipsum dolor sit amet ".repeat(600)}`;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<html><body><p>${body}</p></body></html>`);
      return;
    }
    if (path === "/fast") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("<html><body><p>fast page content</p></body></html>");
      return;
    }
    if (path.startsWith("/slow")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      const timer = setTimeout(() => {
        res.end("<html><body><p>slow page content</p></body></html>");
      }, 5000);
      res.on("close", () => {
        if (!res.writableEnded) {
          slowAborted++;
          clearTimeout(timer);
        }
      });
      return;
    }
    if (path.startsWith("/fail")) {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end("server error");
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  });
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const address = httpServer.address();
  const port = typeof address === "object" && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

function makeConfig() {
  return writeHermeticConfig(baseUrl, {
    fetch: {
      allow_private_urls: true,
      cache: { kb_read: false, kb_max_age_hours: 24 },
      detect_date: false,
      default_max_chars: CONFIGURED_CAP,
    },
    output: { request_budget_ms: BUDGET_MS, hedge_enabled: false },
    kb: { auto_index: false },
  });
}

describe("fetch_page shared batch deadline and defaults", () => {
  test("omitted max_length uses fetch.default_max_chars, not the old 50000 literal", async () => {
    const cfg = makeConfig();
    await withServer({ env: cfg.env }, async (call) => {
      const env = await callFetch(call, { url: `${baseUrl}/long`, renderer: "native_fetch" });
      expect(env.status).toBe("ok");
      const row = env.results?.[0];
      expect(env.truncated).toBe(true);
      expect(row?.snippet ?? "").toContain(`[truncated at ${CONFIGURED_CAP} chars`);
      expect((row?.snippet ?? "").length).toBeLessThan(1000);
    });
  }, 30_000);

  test("a mixed batch keeps the fast result, errors only the slow URL, and aborts it inside the budget", async () => {
    const cfg = makeConfig();
    await withServer({ env: cfg.env }, async (call) => {
      const started = Date.now();
      const env = await callFetch(call, {
        url: [`${baseUrl}/fast`, `${baseUrl}/slow`],
        renderer: "native_fetch",
      });
      const elapsed = Date.now() - started;
      expect(env.status).toBe("ok");
      expect(env.results?.some((row) => row.url === `${baseUrl}/fast`)).toBe(true);
      expect(env.errors).toHaveLength(1);
      expect(env.errors?.[0]?.url).toBe(`${baseUrl}/slow`);
      expect(env.meta?.per_query).toHaveLength(2);
      expect(elapsed).toBeLessThan(BUDGET_MS);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(slowAborted).toBeGreaterThanOrEqual(1);
    });
  }, 30_000);

  test("an all-failing batch returns top-level errors beside meta.per_query", async () => {
    const cfg = makeConfig();
    await withServer({ env: cfg.env }, async (call) => {
      const env = await callFetch(call, {
        url: [`${baseUrl}/fail-a`, `${baseUrl}/fail-b`],
        renderer: "native_fetch",
      });
      expect(env.status).toBe("error");
      expect(env.errors).toHaveLength(2);
      expect(env.errors?.map((row) => row.url).sort()).toEqual([`${baseUrl}/fail-a`, `${baseUrl}/fail-b`]);
      expect(env.meta?.per_query).toHaveLength(2);
    });
  }, 30_000);
});
