// @implements REQ-004 REQ-021b content-mode REQ-021b full-content-mode REQ-021c date-determinable REQ-021c crawl-date REQ-021c extract-date REQ-021g cache-hit REQ-021j REQ-021k REQ-021d attempt-cap
// @implements REQ-021a redirect-hop-cap
// @implements REQ-021d depth-cap
// @implements REQ-021d per-hop-guard
// @implements REQ-021d crawl-empty
// @implements REQ-021f renderer-fallthrough
// @implements REQ-021 renderer-pin attempt-trail cancellation-disclosure
// fetch_page extraction is asserted through the spawned server against a
// loopback page stub, so the no-match metadata, the plain/raw envelope, the
// publication/modification split, and the crawl/extract truncation are measured
// on the real handler rather than on a copy of it.
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createServer } from "node:http";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isBotChallenge } from "./lib/bot-challenge.js";
import { htmlToText } from "./lib/html.js";
import {
  startStubProvider,
  writeHermeticConfig,
  type StubProvider,
} from "./lib/stub-provider.js";
import { startMcpServer, type McpServer } from "./lib/mcp-stdio.js";
import {
  DATE_DETECTION_TIMEOUT_MS,
  DATE_METADATA_MAX_BYTES,
  detectPageDate,
  renderersForUrl,
} from "./fetch-handler.js";

interface ToolResult {
  content: Array<{ type: string; text: string }>;
  structuredContent?: Record<string, unknown>;
}

/** Parse an `[OK]` envelope; a non-OK prefix fails the assertion with the body. */
function payload(result: unknown): Record<string, unknown> {
  const r = result as ToolResult;
  const text = r.content[0]?.text ?? "";
  expect(text.startsWith("[OK] ")).toBe(true);
  return JSON.parse(text.slice("[OK] ".length)) as Record<string, unknown>;
}

let server: McpServer;
let root: string;
let auditLogPath: string | undefined;
const stubs: StubProvider[] = [];

afterAll(async () => {
  await server?.stop();
});

beforeAll(async () => {
  const cfg = writeHermeticConfig("http://127.0.0.1:1", {
    fetch: {
      allow_private_urls: true,
      cache: { kb_read: false, kb_max_age_hours: 24 },
      crawl_max_pages: 4,
      crawl_max_depth: 1,
    },
    // REQ-021a: a non-default hop cap, so the assertion below proves the
    // configured value reaches the redirect guard instead of a literal.
    output: { max_redirect_hops: 2 },
    kb: { auto_index: true },
    // REQ-098/REQ-021d: a file sink so the crawl's refusal audit trail can be
    // asserted, not just its response shape.
    fileLogs: true,
  });
  root = cfg.root;
  auditLogPath = cfg.auditLogPath;
  server = await startMcpServer({ env: cfg.env, clientName: "fetch-page-extraction-test", initDelayMs: 500 });
});

afterAll(async () => {
  await server?.stop();
  for (const stub of stubs.splice(0)) await stub.close();
});

async function page(options: { body?: string; headers?: Record<string, string> } = {}): Promise<{ server: StubProvider; url: string }> {
  const stub = await startStubProvider({
    pageBody: options.body,
    pageHeaders: options.headers,
  });
  stubs.push(stub);
  return { server: stub, url: `${stub.url}/page/1` };
}

async function fetchPage(args: Record<string, unknown>): Promise<{ result: ToolResult; envelope: Record<string, unknown> }> {
  const response = await server.call("tools/call", {
    name: "infobroker_fetch_page",
    arguments: { renderer: "native_fetch", ...args },
  });
  expect(response.error).toBeUndefined();
  const result = response.result as ToolResult;
  return { result, envelope: payload(result) };
}

/** Poll `manage_kb get` until the deferred auto-index has stored the URL. */
async function waitForStoredOn(srv: McpServer, url: string): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 60; attempt++) {
    const response = await srv.call("tools/call", {
      name: "infobroker_manage_kb",
      arguments: { action: "get", source_url: url },
    });
    const text = (response.result as ToolResult).content[0]?.text ?? "";
    if (text.startsWith("[OK] ")) {
      return payload(response.result);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`auto-index did not store ${url} within 3s`);
}

function waitForStored(url: string): Promise<Record<string, unknown>> {
  return waitForStoredOn(server, url);
}

const LONG_BODY =
  "<html><body><p>" +
  Array.from({ length: 12 }, (_, i) => `Sentence number ${i + 1} carries enough words to exceed the bound.`).join(" ") +
  "</p></body></html>";

describe("no-match extraction metadata (F-R4-D-1)", () => {
  test("an unreadable page reports full content with zero passages and a none band", async () => {
    const { url } = await page({ body: "<html><body></body></html>" });
    const { envelope } = await fetchPage({ url, question: "what is the population", detect_date: false });

    expect(envelope.extraction_mode).toBe("full_content");
    expect(envelope.question).toBe("what is the population");
    expect(envelope.note).toContain("No passage addressed the question");
    const meta = envelope.meta as Record<string, unknown>;
    expect(meta.passages_returned).toBe(0);
    expect(meta.match_quality).toBe("none");
  });
});

describe("plain and raw envelope metadata (F-R4-D-3)", () => {
  test("a plain fetch reports url, extraction mode, and a zero passage count", async () => {
    const { url } = await page();
    const { envelope } = await fetchPage({ url, detect_date: false });

    expect(envelope.url).toBe(url);
    expect(envelope.extraction_mode).toBe("content");
    const meta = envelope.meta as Record<string, unknown>;
    expect(meta.passages_returned).toBe(0);
  });

  test("a raw fetch exposes the same metadata in structuredContent", async () => {
    const { url } = await page();
    const response = await server.call("tools/call", {
      name: "infobroker_fetch_page",
      arguments: { url, renderer: "native_fetch", detect_date: false, raw: true },
    });
    expect(response.error).toBeUndefined();
    const result = response.result as ToolResult;
    // REQ-021j: plain text, not a JSON envelope.
    expect(result.content[0].text.startsWith("[OK]")).toBe(false);
    expect(result.content[0].text).toContain("Stub page content");
    const structured = result.structuredContent!;
    expect(structured.status).toBe("ok");
    expect(structured.provider).toBe("native_fetch");
    expect(structured.url).toBe(url);
    expect(structured.extraction_mode).toBe("content");
    expect((structured.meta as Record<string, unknown>).passages_returned).toBe(0);
    expect(structured.raw).toBe(true);
  });
});

describe("date evidence classification (F-R4-C-2)", () => {
  test("a publication-only page reports published_date, never last_updated", async () => {
    const { url } = await page({
      body: '<html><head><meta property="article:published_time" content="2024-03-05T10:00:00Z"></head><body><p>Published once.</p></body></html>',
    });
    const { envelope } = await fetchPage({ url, detect_date: true });

    expect(envelope.published_date).toBe("2024-03-05");
    expect(envelope.date_source).toBe("meta");
    expect(envelope.date_confidence).toBe("medium");
    expect(envelope.last_updated).toBeUndefined();
    const first = (envelope.results as Array<Record<string, unknown>>)[0];
    expect(first.published_date).toBe("2024-03-05");
    expect(first.last_updated).toBeUndefined();
  });

  test("modified evidence wins over publication evidence on the same page", async () => {
    const { url } = await page({
      body:
        '<html><head><meta property="article:published_time" content="2024-03-05T10:00:00Z">' +
        '<meta property="og:updated_time" content="2025-07-09T08:00:00Z"></head><body><p>Updated later.</p></body></html>',
    });
    const { envelope } = await fetchPage({ url, detect_date: true });

    expect(envelope.last_updated).toBe("2025-07-09");
    expect(envelope.date_confidence).toBe("high");
    expect(envelope.published_date).toBeUndefined();
  });

  test("only modified evidence is stored as a KB source date", async () => {
    const published = await page({
      body: '<html><head><meta property="article:published_time" content="2024-03-05T10:00:00Z"></head><body><p>Stored without an update date.</p></body></html>',
    });
    await fetchPage({ url: published.url, detect_date: true });
    const publishedDoc = (await waitForStored(published.url)).results as Array<Record<string, unknown>>;
    expect(publishedDoc[0].source_updated_at).toBeUndefined();

    const modified = await page({
      headers: { "last-modified": "Wed, 12 Mar 2025 10:00:00 GMT" },
      body: "<html><body><p>Stored with an update date.</p></body></html>",
    });
    await fetchPage({ url: modified.url, detect_date: true });
    const modifiedDoc = (await waitForStored(modified.url)).results as Array<Record<string, unknown>>;
    expect(modifiedDoc[0].source_updated_at).toBe("2025-03-12");
  });
});

describe("crawl and extract date detection (F-R4-C-4 / REQ-021c crawl-date extract-date)", () => {
  const MODIFIED_PAGE =
    '<html><head><meta property="og:updated_time" content="2025-07-09T08:00:00Z"></head><body><p>Crawled and extracted.</p></body></html>';
  const PUBLISHED_PAGE =
    '<html><head><meta property="article:published_time" content="2024-03-05T10:00:00Z"></head><body><p>Published once.</p></body></html>';

  test("a crawl reports a page date from document metadata with no extra request", async () => {
    const { server: stub, url } = await page({ body: MODIFIED_PAGE });
    const before = stub.requests;
    const { envelope } = await fetchPage({ url, crawl: true, detect_date: true });

    const pages = envelope.results as Array<Record<string, unknown>>;
    expect(pages[0].last_updated).toBe("2025-07-09");
    expect(pages[0].date_source).toBe("meta");
    expect(pages[0].date_confidence).toBe("high");
    // The date comes from the already-fetched HTML: one request for the page.
    // A per-page HEAD or metadata GET would make this 2 or 3.
    expect(stub.requests - before).toBe(1);
  });

  test("a crawl reports a publication date as published_date, never last_updated", async () => {
    const { url } = await page({ body: PUBLISHED_PAGE });
    const { envelope } = await fetchPage({ url, crawl: true, detect_date: true });

    const pages = envelope.results as Array<Record<string, unknown>>;
    expect(pages[0].published_date).toBe("2024-03-05");
    expect(pages[0].last_updated).toBeUndefined();
  });

  test("an extract reports the same document date evidence", async () => {
    const { url } = await page({ body: MODIFIED_PAGE });
    const { envelope } = await fetchPage({ url, extract: true, detect_date: true });

    expect(envelope.last_updated).toBe("2025-07-09");
    expect(envelope.date_source).toBe("meta");
    const first = (envelope.results as Array<Record<string, unknown>>)[0];
    expect(first.last_updated).toBe("2025-07-09");
  });
});

describe("metadata date after a HEAD redirect (F-R4-C-6 / REQ-021c date-determinable)", () => {
  test("a redirected page still yields document-metadata evidence", async () => {
    const http = createServer((req, res) => {
      const path = req.url ?? "/";
      if (path === "/start") {
        // Both HEAD and GET redirect; only the redirect walk can reach the HTML.
        res.writeHead(302, { location: "/article" });
        res.end();
        return;
      }
      if (path === "/article") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(
          '<html><head><meta property="og:updated_time" content="2025-07-09T08:00:00Z"></head><body><p>Redirect target.</p></body></html>'
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const address = http.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
      const { envelope } = await fetchPage({ url: `http://127.0.0.1:${port}/start`, detect_date: true });
      expect(envelope.last_updated).toBe("2025-07-09");
      expect(envelope.date_source).toBe("meta");
    } finally {
      await new Promise<void>((resolve) => http.close(() => resolve()));
    }
  });
});

describe("date detection overlap and bounds (REQ-021c)", () => {
  test("starts HEAD and metadata GET concurrently and prefers header evidence", async () => {
    let headStarted = false;
    let getStarted = false;
    let release!: () => void;
    const bothStarted = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchMock = vi.fn(async (_input: unknown, init?: { method?: string }) => {
      const method = init?.method ?? "GET";
      if (method === "HEAD") {
        headStarted = true;
        if (getStarted) release();
        await bothStarted;
        return new Response(null, {
          status: 200,
          headers: { "last-modified": "Wed, 12 Mar 2025 10:00:00 GMT" },
        });
      }
      getStarted = true;
      if (headStarted) release();
      await bothStarted;
      return new Response(
        '<html><head><meta property="og:updated_time" content="2025-07-09T08:00:00Z"></head><body></body></html>',
        { status: 200, headers: { "content-type": "text/html" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const detected = await detectPageDate("http://127.0.0.1:9/page", true);
      expect(detected).toMatchObject({ date: "2025-03-12", kind: "modified" });
      expect(headStarted && getStarted).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("falls back to document metadata across a redirect", async () => {
    const fetchMock = vi.fn(async (input: unknown, init?: { method?: string }) => {
      const method = init?.method ?? "GET";
      const url = String(input);
      if (method === "HEAD") return new Response(null, { status: 302, headers: { location: "/article" } });
      if (url.endsWith("/page")) {
        return new Response(null, { status: 302, headers: { location: "/article" } });
      }
      return new Response(
        '<html><head><meta property="og:updated_time" content="2025-07-09T08:00:00Z"></head><body></body></html>',
        { status: 200, headers: { "content-type": "text/html" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const detected = await detectPageDate("http://127.0.0.1:9/page", true);
      expect(detected).toMatchObject({ date: "2025-07-09", source: "meta", kind: "modified" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("caps the metadata read at DATE_METADATA_MAX_BYTES", async () => {
    expect(DATE_METADATA_MAX_BYTES).toBe(200_000);
    let pulled = 0;
    const total = 300_000;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= total) {
          controller.close();
          return;
        }
        const size = Math.min(1000, total - pulled);
        const chunk = new Uint8Array(size);
        if (pulled === 0) {
          const head = '<html><head><meta property="og:updated_time" content="2025-07-09T08:00:00Z"></head><body>';
          chunk.set(Buffer.from(head.slice(0, size)), 0);
        } else {
          chunk.fill(65);
        }
        pulled += size;
        controller.enqueue(chunk);
      },
    });
    const fetchMock = vi.fn(async (_input: unknown, init?: { method?: string }) => {
      if ((init?.method ?? "GET") === "HEAD") return new Response(null, { status: 200 });
      return new Response(stream, { status: 200, headers: { "content-type": "text/html" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const detected = await detectPageDate("http://127.0.0.1:9/page", true);
      expect(detected).toMatchObject({ date: "2025-07-09", source: "meta" });
      expect(pulled).toBeLessThanOrEqual(DATE_METADATA_MAX_BYTES + 3000);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("bounds a hanging target with the shared five-second signal", async () => {
    expect(DATE_DETECTION_TIMEOUT_MS).toBe(5000);
    const original = AbortSignal.timeout.bind(AbortSignal);
    const timeoutSpy = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((ms: number) => original(Math.min(ms, 30)));
    const fetchMock = vi.fn(
      (_input: unknown, init?: { signal?: AbortSignal }) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const started = Date.now();
      const detected = await detectPageDate("http://127.0.0.1:9/hang", true);
      expect(detected).toBeUndefined();
      expect(timeoutSpy).toHaveBeenCalledWith(5000);
      expect(Date.now() - started).toBeLessThan(1000);
    } finally {
      timeoutSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  test("starts date detection concurrently with the renderer fetch", async () => {
    let arrived = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let twoArrived!: () => void;
    const two = new Promise<void>((resolve) => {
      twoArrived = resolve;
    });
    const http = createServer(async (req, res) => {
      arrived++;
      if (arrived >= 2) twoArrived();
      await gate;
      if (req.method === "HEAD") {
        res.writeHead(200, { "last-modified": "Wed, 12 Mar 2025 10:00:00 GMT" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("<html><body><p>Overlapped page content.</p></body></html>");
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const address = http.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
      const pending = fetchPage({
        url: `http://127.0.0.1:${port}/overlap`,
        renderer: "native_fetch",
        detect_date: true,
      });
      const overlapped = await Promise.race([
        two.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 250)),
      ]);
      release();
      const { envelope } = await pending;
      expect(overlapped).toBe(true);
      expect(arrived).toBeGreaterThanOrEqual(2);
      expect(envelope.last_updated).toBe("2025-03-12");
    } finally {
      await new Promise<void>((resolve) => http.close(() => resolve()));
    }
  });

  test("cancels hanging date detection when the renderer yields an error page", async () => {
    let headClosed!: () => void;
    const closed = new Promise<void>((resolve) => {
      headClosed = resolve;
    });
    const http = createServer((req, res) => {
      if (req.method === "HEAD") {
        req.on("close", () => headClosed());
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("Target URL returned error 404");
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const address = http.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
      const started = Date.now();
      const response = await server.call("tools/call", {
        name: "infobroker_fetch_page",
        arguments: {
          url: `http://127.0.0.1:${port}/refuse`,
          renderer: "native_fetch",
          detect_date: true,
        },
      });
      const text = (response.result as ToolResult).content[0]?.text ?? "";
      expect(text.startsWith("[ERROR] ")).toBe(true);
      expect(Date.now() - started).toBeLessThan(1000);
      const cancelled = await Promise.race([
        closed.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 500)),
      ]);
      expect(cancelled).toBe(true);
    } finally {
      await new Promise<void>((resolve) => http.close(() => resolve()));
    }
  });
});

describe("knowledge-base cache parity for a question (F-R4-C-5 / REQ-021g cache-hit)", () => {
  /** A second spawned server whose cache read is on (the shared one sets it off). */
  async function startCacheServer(): Promise<McpServer> {
    const cfg = writeHermeticConfig("http://127.0.0.1:1", {
      fetch: {
        allow_private_urls: true,
        cache: { kb_read: true, kb_max_age_hours: 24 },
        detect_date: false,
      },
      kb: { auto_index: true },
    });
    return startMcpServer({ env: cfg.env, clientName: "fetch-cache-parity-test", initDelayMs: 500 });
  }

  async function callFetch(
    srv: McpServer,
    args: Record<string, unknown>,
  ): Promise<{ result: ToolResult; envelope: Record<string, unknown> }> {
    const response = await srv.call("tools/call", {
      name: "infobroker_fetch_page",
      arguments: { renderer: "native_fetch", ...args },
    });
    expect(response.error).toBeUndefined();
    const result = response.result as ToolResult;
    return { result, envelope: payload(result) };
  }

  async function storedPage(body: string): Promise<{ srv: McpServer; stub: StubProvider; url: string }> {
    const srv = await startCacheServer();
    const stub = await startStubProvider({ pageBody: body });
    stubs.push(stub);
    const url = `${stub.url}/page/1`;
    await callFetch(srv, { url, detect_date: false });
    await waitForStoredOn(srv, url);
    return { srv, stub, url };
  }

  test("a question is answered from a fresh copy without an outbound request", async () => {
    const { srv, stub, url } = await storedPage(
      "<html><body><p>The reactor core produces one point two terawatts of output.</p></body></html>"
    );
    try {
      const before = stub.requests;
      const { envelope } = await callFetch(srv, { url, detect_date: false, question: "reactor core output" });

      expect(envelope.provider).toBe("knowledge_base");
      expect(envelope.extraction_mode).toBe("content");
      expect(envelope.question).toBe("reactor core output");
      const meta = envelope.meta as Record<string, unknown>;
      expect(meta.cache).toBe("hit");
      expect(meta.passages_returned).toBeGreaterThan(0);
      expect(meta.match_quality).not.toBe("none");
      expect(stub.requests).toBe(before);
    } finally {
      await srv.stop();
    }
  });

  test("a zero-passage cache hit returns the full content with the hit reported", async () => {
    const { srv, url } = await storedPage(
      "<html><body><p>The reactor core produces one point two terawatts of output.</p></body></html>"
    );
    try {
      const { envelope } = await callFetch(srv, {
        url,
        detect_date: false,
        question: "quantum chromodynamics lattice",
      });

      expect(envelope.provider).toBe("knowledge_base");
      expect(envelope.extraction_mode).toBe("full_content");
      expect(envelope.note).toContain("No passage addressed the question");
      const meta = envelope.meta as Record<string, unknown>;
      expect(meta.cache).toBe("hit");
      expect(meta.passages_returned).toBe(0);
      expect(meta.match_quality).toBe("none");
    } finally {
      await srv.stop();
    }
  });

  test("raw mode refuses a JSON-array string instead of running a batch", async () => {
    const response = await server.call("tools/call", {
      name: "infobroker_fetch_page",
      arguments: {
        raw: true,
        url: JSON.stringify(["http://127.0.0.1:1/page/1", "http://127.0.0.1:1/page/2"]),
      },
    });
    expect(response.error).toBeUndefined();
    const text = (response.result as ToolResult).content[0]?.text ?? "";
    expect(text.startsWith("[ERROR] ")).toBe(true);
    expect(text).toContain("single URL");
  });
});

describe("crawl and extract truncation (F-R4-C-9)", () => {
  function truncationFiles(): string[] {
    try {
      return readdirSync(join(root, "infobroker")).filter((name) => name.startsWith("trunc-"));
    } catch {
      return [];
    }
  }

  test("a clipped crawl page reports its own truncation and one full-text file", async () => {
    const before = truncationFiles().length;
    const { url } = await page({ body: LONG_BODY });
    const { envelope } = await fetchPage({ url, crawl: true, max_length: 60, detect_date: false });

    expect(envelope.truncated).toBe(true);
    const meta = envelope.meta as Record<string, unknown>;
    expect(meta.truncated_pages).toBe(1);
    const first = (envelope.results as Array<Record<string, unknown>>)[0];
    expect(first.truncated).toBe(true);
    const outputPath = String(first.output_path);
    expect(statSync(outputPath).mode & 0o777).toBe(0o600);
    expect(truncationFiles().length - before).toBe(1);
  });

  test("a clipped extract response reports truncation and one full-text file", async () => {
    const before = truncationFiles().length;
    const { url } = await page({ body: LONG_BODY });
    const { envelope } = await fetchPage({ url, extract: true, max_length: 60, detect_date: false });

    expect(envelope.extraction_mode).toBe("structured");
    expect(envelope.truncated).toBe(true);
    const outputPath = String(envelope.output_path);
    expect(statSync(outputPath).mode & 0o777).toBe(0o600);
    expect(truncationFiles().length - before).toBe(1);
  });
});

describe("crawl attempt cap (F-R4-C-8 / REQ-021d attempt-cap)", () => {
  test("counts outbound attempts, not returned pages", async () => {
    // The root links to eight paths the stub answers with 404, then to eight
    // real pages. The page cap is 4 (extended into the file's fetch config), so
    // the crawl must stop after four outbound requests and return ONE page —
    // the start page — instead of walking every dead link first and returning
    // four pages after twelve requests.
    const dead = Array.from(
      { length: 8 },
      (_, i) => `<a href="/dead/${i + 1}">dead ${i + 1}</a>`,
    ).join("");
    const good = Array.from(
      { length: 8 },
      (_, i) => `<a href="/page/${i + 2}">page ${i + 2}</a>`,
    ).join("");
    const stub = await startStubProvider({
      // `missing` 404s every path that is not `/page/N`, which is exactly the
      // dead-link shape this test needs.
      mode: "missing",
      pageBody: `<html><body>${dead}${good}<p>crawl root</p></body></html>`,
    });
    stubs.push(stub);

    const { envelope } = await fetchPage({
      url: `${stub.url}/page/1`,
      crawl: true,
      detect_date: false,
    });
    const results = envelope.results as Array<Record<string, unknown>>;
    const meta = envelope.meta as Record<string, unknown>;

    expect(meta.page_attempts).toBe(4);
    expect(results).toHaveLength(1);
    expect(stub.requests).toBe(4);
  });
});

describe("crawl depth cap (F-R4-C-3 / REQ-021d depth-cap)", () => {
  test("stops expanding at the configured depth and reports each page's depth", async () => {
    // A loopback chain: /0 links to /1, /1 links to /2, and so on. The file's
    // config sets crawl_max_depth: 1, so only /0 and /1 may be returned even
    // though the page cap would allow more.
    const http = createServer((req, res) => {
      const path = req.url ?? "/";
      const index = Number(path.replace("/", ""));
      if (!Number.isFinite(index) || index < 0 || index > 6) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<html><body><a href="/${index + 1}">deeper</a><p>level ${index}</p></body></html>`);
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const address = http.address();
    const port = typeof address === "object" && address ? address.port : 0;

    try {
      const { envelope } = await fetchPage({
        url: `http://127.0.0.1:${port}/0`,
        crawl: true,
        detect_date: false,
      });
      const results = envelope.results as Array<Record<string, unknown>>;
      const depths = results.map((page) => Number(page.depth));

      expect(depths[0]).toBe(0);
      expect(Math.max(...depths)).toBe(1);
      expect(results).toHaveLength(2);
    } finally {
      await new Promise<void>((resolve) => http.close(() => resolve()));
    }
  });
});

describe("redirect-hop cap (F-R4-A-3 / REQ-021a redirect-hop-cap)", () => {
  /** A loopback chain: /start 302s to /r/1, ... and /r/<redirects> answers 200. */
  async function redirectChain(redirects: number): Promise<{ url: string; close: () => Promise<void> }> {
    const http = createServer((req, res) => {
      const path = req.url ?? "/";
      if (path === "/start") {
        res.writeHead(302, { location: "/r/1" });
        res.end();
        return;
      }
      const hop = Number(path.replace("/r/", ""));
      if (Number.isFinite(hop) && hop > 0 && hop <= redirects) {
        if (hop < redirects) {
          res.writeHead(302, { location: `/r/${hop + 1}` });
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<html><body><p>terminal page after ${redirects} redirect(s)</p></body></html>`);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const address = http.address();
    const port = typeof address === "object" && address ? address.port : 0;
    return {
      url: `http://127.0.0.1:${port}/start`,
      close: () => new Promise<void>((resolve) => http.close(() => resolve())),
    };
  }

  test("follows a chain within the configured cap", async () => {
    const chain = await redirectChain(1);
    try {
      const { envelope } = await fetchPage({ url: chain.url, detect_date: false });
      const results = envelope.results as Array<Record<string, unknown>>;
      expect(String(results[0].snippet ?? results[0].content ?? "")).toContain("terminal page");
    } finally {
      await chain.close();
    }
  });

  test("refuses a chain longer than the configured cap", async () => {
    // The file's config sets output.max_redirect_hops: 2; a literal 5 in the
    // handler would let this two-redirect chain through.
    const chain = await redirectChain(2);
    try {
      const response = await server.call("tools/call", {
        name: "infobroker_fetch_page",
        arguments: { url: chain.url, renderer: "native_fetch", detect_date: false },
      });
      expect(response.error).toBeUndefined();
      const text = (response.result as ToolResult).content[0]?.text ?? "";
      expect(text.startsWith("[ERROR] ")).toBe(true);
      expect(text.toLowerCase()).toContain("redirect");
    } finally {
      await chain.close();
    }
  });
});

describe("renderer fall-through on an anti-bot challenge (REQ-021f renderer-fallthrough)", () => {
  // The reader answers with a verification page instead of the target. The
  // "Just a moment..." title is a decisive marker (src/lib/bot-challenge.ts:11),
  // and the case asserts the fixture is a challenge so it cannot rot.
  const CHALLENGE = `Title: Just a moment...

URL Source: http://127.0.0.1/page/1

Markdown Content:

Checking your browser before accessing the target page.
`;

  test("a challenge from the primary renderer falls through to the native renderer", async () => {
    expect(isBotChallenge(CHALLENGE)).toBe(true);

    const readerPaths: string[] = [];
    const http = createServer((req, res) => {
      const path = req.url ?? "/";
      // The reader calls `<base><target>`, so its request path embeds the
      // target URL and is distinguishable from the page request itself.
      if (path.startsWith("/http://")) {
        readerPaths.push(path);
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
        res.end(CHALLENGE);
        return;
      }
      if (path === "/page/1") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end("<html><body><p>real page body from the native renderer</p></body></html>");
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const address = http.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const base = `http://127.0.0.1:${port}`;

    const cfg = writeHermeticConfig("http://127.0.0.1:1", {
      // HEDGING OFF is the point: with hedging on, a hedge win satisfies the
      // provider assertion without the challenge ever being classified
      // (src/hedge.ts:118-123), which would make this case vacuous.
      output: { hedge_enabled: false },
      enable: ["jina"],
      chains: { content_fetch: ["jina", "native_fetch"] },
      fetch: {
        allow_private_urls: true,
        cache: { kb_read: false, kb_max_age_hours: 24 },
        detect_date: false,
      },
      kb: { auto_index: false },
    });
    cfg.env.INFOBROKER_JINA_URL = `${base}/`;
    const caseServer = await startMcpServer({ env: cfg.env, clientName: "jina-fallthrough-test", initDelayMs: 500 });
    try {
      const response = await caseServer.call("tools/call", {
        name: "infobroker_fetch_page",
        arguments: { url: `${base}/page/1`, detect_date: false },
      });
      expect(response.error).toBeUndefined();
      const envelope = payload(response.result as ToolResult);

      expect(envelope.status).toBe("ok");
      expect(envelope.provider).toBe("native_fetch");
      const results = JSON.stringify(envelope.results ?? envelope.result ?? envelope);
      expect(results).toContain("real page body from the native renderer");
      expect(results).not.toContain("Just a moment");
      expect(readerPaths).toHaveLength(1);
      // @implements REQ-021h attempt-trail
      const attempts = (envelope.meta as Record<string, unknown>).attempts as Array<Record<string, unknown>>;
      expect(attempts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ provider: "jina", outcome: "parse_error", detail: "anti-bot challenge" }),
          expect.objectContaining({ provider: "native_fetch", outcome: "ok" }),
        ])
      );
    } finally {
      await caseServer.stop();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    }
  });
});

// @implements REQ-021 renderer-pin
describe("renderer pin (REQ-021 renderer-pin)", () => {
  test("an explicit renderer pin displaces host-specific routing", () => {
    expect(renderersForUrl("https://en.wikipedia.org/wiki/Battle_of_Yavin", ["jina"], "jina")).toEqual(["jina"]);
    expect(renderersForUrl("https://en.wikipedia.org/wiki/Battle_of_Yavin", ["jina"])).toEqual(["wikipedia", "jina"]);
  });
});

// @implements REQ-021 cancellation-disclosure
describe("hedged cancellation disclosure (REQ-021 cancellation-disclosure)", () => {
  test("a hedged loser is disclosed as cancelled hedge_lost beside the winner", async () => {
    const http = createServer((req, res) => {
      const path = req.url ?? "/";
      if (path.startsWith("/http://")) {
        const timer = setTimeout(() => {
          res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
          res.end("slow reader response");
        }, 250);
        res.on("close", () => clearTimeout(timer));
        return;
      }
      if (path === "/page/1") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end("<html><body><p>fast native page body</p></body></html>");
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const address = http.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const base = `http://127.0.0.1:${port}`;
    const cfg = writeHermeticConfig("http://127.0.0.1:1", {
      output: { hedge_enabled: true, hedge_min_delay_ms: 5, hedge_max_delay_ms: 10, hedge_grace_ms: 5 },
      enable: ["jina"],
      chains: { content_fetch: ["jina", "native_fetch"] },
      fetch: {
        allow_private_urls: true,
        cache: { kb_read: false, kb_max_age_hours: 24 },
        detect_date: false,
      },
      kb: { auto_index: false },
    });
    cfg.env.INFOBROKER_JINA_URL = `${base}/`;
    const caseServer = await startMcpServer({ env: cfg.env, clientName: "hedge-cancellation-test", initDelayMs: 500 });
    try {
      const response = await caseServer.call("tools/call", {
        name: "infobroker_fetch_page",
        arguments: { url: `${base}/page/1`, detect_date: false },
      });
      expect(response.error).toBeUndefined();
      const envelope = payload(response.result as ToolResult);
      expect(envelope.provider).toBe("native_fetch");
      const attempts = (envelope.meta as Record<string, unknown>).attempts as Array<Record<string, unknown>>;
      expect(attempts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ provider: "jina", outcome: "cancelled", reason: "hedge_lost" }),
          expect.objectContaining({ provider: "native_fetch", outcome: "ok" }),
        ])
      );
    } finally {
      await caseServer.stop();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    }
  });
});

// @implements REQ-021 attempt-trail
describe("failed fetch attempt trail (REQ-021 attempt-trail)", () => {
  test("an error response discloses sanitized attempts beside failures", async () => {
    const stub = await startStubProvider({ mode: "missing" });
    stubs.push(stub);
    const response = await server.call("tools/call", {
      name: "infobroker_fetch_page",
      arguments: { url: `${stub.url}/missing`, renderer: "native_fetch", detect_date: false },
    });
    expect(response.error).toBeUndefined();
    const text = (response.result as ToolResult).content[0]?.text ?? "";
    expect(text.startsWith("[ERROR] ")).toBe(true);
    const envelope = JSON.parse(text.slice("[ERROR] ".length)) as Record<string, unknown>;
    const error = envelope.error as Record<string, unknown>;
    const details = error.details as Record<string, unknown>;
    expect(Array.isArray(details.failures)).toBe(true);
    const attempts = details.attempts as Array<Record<string, unknown>>;
    expect(attempts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ provider: "native_fetch", outcome: "provider_unavailable" }),
      ])
    );
    for (const entry of attempts) {
      if (typeof entry.detail === "string") {
        expect(entry.detail).not.toMatch(/\n\s+at\s|\/home\/|\/tmp\//);
      }
    }
  });
});

// @implements REQ-021 attempt-trail
describe("batch attempt trails (REQ-021 attempt-trail)", () => {
  test("each per-query row keeps its item trail and an identical canonical trail lifts", async () => {
    const first = await page({ body: "<html><body><p>batch page one</p></body></html>" });
    const second = await page({ body: "<html><body><p>batch page two</p></body></html>" });
    const { envelope } = await fetchPage({ url: [first.url, second.url], detect_date: false });
    const meta = envelope.meta as Record<string, unknown>;
    const perQuery = meta.per_query as Array<Record<string, unknown>>;
    expect(perQuery).toHaveLength(2);
    for (const row of perQuery) {
      expect(row.attempts).toEqual([
        expect.objectContaining({ provider: "native_fetch", outcome: "ok" }),
      ]);
    }
    expect(meta.attempts).toEqual([{ provider: "native_fetch", outcome: "ok" }]);
  });
});

// @implements REQ-021d crawl-empty
describe("crawl empty result (REQ-021d crawl-empty)", () => {
  test("a crawl that fetches no page reports crawl_empty", async () => {
    const stub = await startStubProvider({ mode: "missing" });
    stubs.push(stub);
    const { envelope } = await fetchPage({ url: `${stub.url}/missing`, crawl: true, detect_date: false });
    expect(envelope.status).toBe("ok");
    expect(envelope.results).toEqual([]);
    const meta = envelope.meta as Record<string, unknown>;
    expect(meta.pages).toBe(0);
    expect(meta.page_attempts).toBe(1);
    expect(meta.no_results_reason).toBe("crawl_empty");
    expect(Array.isArray(meta.attempts)).toBe(true);
  });
});

describe("crawl per-hop refusal (REQ-021d per-hop-guard)", () => {
  test("a hop refused at its redirect is skipped, audited, and the crawl continues", async () => {
    const http = createServer((req, res) => {
      const path = req.url ?? "/";
      if (path === "/start") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(
          '<html><body><a href="/hop1">refused hop</a><a href="/hop2">good hop</a><p>crawl root page</p></body></html>'
        );
        return;
      }
      // A redirect out of HTTP is refused by the safety guard even though the
      // config permits private targets, because the protocol test does not
      // consult that flag (src/lib/url-guard.ts:94-96).
      if (path === "/hop1") {
        res.writeHead(302, { location: "ftp://example.com/x" });
        res.end();
        return;
      }
      if (path === "/hop2") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end("<html><body><p>good hop page</p></body></html>");
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const address = http.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const base = `http://127.0.0.1:${port}`;

    try {
      const { envelope } = await fetchPage({ url: `${base}/start`, crawl: true, detect_date: false });
      const results = envelope.results as Array<Record<string, unknown>>;
      expect(results.map((page) => page.url)).toEqual([`${base}/start`, `${base}/hop2`]);

      const meta = envelope.meta as Record<string, unknown>;
      // The refused hop consumed a page-cap attempt and returned no page.
      expect(meta.page_attempts).toBe(3);
      expect(meta.pages).toBe(2);

      // REQ-098: the refusal is recorded against the hop the crawl asked for.
      expect(auditLogPath).toBeTruthy();
      expect(existsSync(auditLogPath!)).toBe(true);
      const audit = readFileSync(auditLogPath!, "utf-8");
      expect(audit).toContain("network_target_refused");
      expect(audit).toContain(`${base}/hop1`);
    } finally {
      await new Promise<void>((resolve) => http.close(() => resolve()));
    }
  });
});

describe("noisy article boilerplate stripping (REQ-021)", () => {
  test("drops nav, cookie banner, ads, and footer while preserving article text", () => {
    const html = readFileSync(join(import.meta.dirname, "..", "test-fixtures", "fetch", "noisy-article.html"), "utf-8");
    const text = htmlToText(html);
    expect(text).toContain("Reactor Core Inspection Findings");
    expect(text).toContain("secondary coolant loop held pressure");
    expect(text).not.toContain("Accept all cookies");
    expect(text).not.toContain("Buy premium widgets");
    expect(text).not.toContain("Copyright Example News");
    expect(text).not.toContain("window.tracking");
  });
});
