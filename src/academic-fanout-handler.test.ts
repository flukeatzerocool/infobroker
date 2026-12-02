// @implements REQ-020a REQ-011
// The academic fan-out is asserted through the spawned server against loopback
// scholarly stubs, so the merge, provenance, order, snowball report, parallel
// dispatch and one-provider failure are measured on the real handler. Each
// case starts its own server, so throttle, quota and circuit state cannot leak
// between cases; the endpoint overrides are the only seam.
import { afterAll, describe, expect, test } from "vitest";
import {
  SCHOLARLY_COMMON_DOI,
  startStubProvider,
  writeHermeticConfig,
  type StubProvider,
} from "./lib/stub-provider.js";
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
  error?: { code: string; message: string };
}

function parse(text: string): ToolPayload {
  const prefix = text.startsWith("[OK] ") ? "[OK] " : text.startsWith("[ERROR] ") ? "[ERROR] " : "";
  expect(prefix).not.toBe("");
  return JSON.parse(text.slice(prefix.length)) as ToolPayload;
}

async function search(
  call: (method: string, params: unknown) => Promise<RpcMessage>,
  args: Record<string, unknown>,
): Promise<ToolPayload> {
  const msg = await call("tools/call", { name: "infobroker_search_web", arguments: args });
  const text = (msg.result as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? "";
  return parse(text);
}

async function scholarlyStub(kind: "semantic_scholar" | "openalex" | "arxiv", mode: "ok" | "error" = "ok", delayMs = 0): Promise<StubProvider> {
  const server = await startStubProvider({ scholarly: kind, mode, delayMs });
  cleanups.push(() => server.close());
  return server;
}

async function setup(
  stubs: { semantic_scholar: StubProvider; openalex: StubProvider; arxiv: StubProvider },
  query: string,
): Promise<ToolPayload> {
  const cfg = writeHermeticConfig(stubs.semantic_scholar.url, {
    enable: ["semantic_scholar", "openalex", "arxiv"],
    chains: { academic: ["semantic_scholar", "openalex", "arxiv"] },
    rateLimits: {
      semantic_scholar: { per_second: 50 },
      openalex: { per_second: 50 },
      arxiv: { per_second: 50 },
    },
  });
  cfg.env["INFOBROKER_SEMANTIC_SCHOLAR_URL"] = `${stubs.semantic_scholar.url}/graph/v1`;
  cfg.env["INFOBROKER_OPENALEX_URL"] = stubs.openalex.url;
  cfg.env["INFOBROKER_ARXIV_URL"] = stubs.arxiv.url;

  return withServer({ env: cfg.env }, (call) =>
    search(call, { query, task_type: "academic", max_results: 10 }),
  );
}

function sentinelWindows(servers: StubProvider[], sentinel: string): Array<{ start: number; end: number }> {
  return servers.flatMap((server) => server.windows.filter((window) => window.url.includes(sentinel)));
}

describe("academic fan-out handler (REQ-020a)", () => {
  test("merges the shared work once and keeps every contributor", async () => {
    const stubs = {
      semantic_scholar: await scholarlyStub("semantic_scholar"),
      openalex: await scholarlyStub("openalex"),
      arxiv: await scholarlyStub("arxiv"),
    };
    const sentinel = "fanoutmergesentinel";
    const payload = await setup(stubs, sentinel);

    expect(payload.status).toBe("ok");
    const fanout = payload.meta?.academic_fanout as { providers: string[]; merged: number };
    expect(fanout.providers.slice().sort()).toEqual(["arxiv", "openalex", "semantic_scholar"]);
    expect(fanout.merged).toBe(4);

    const common = payload.results.find((result) => result["doi"] === SCHOLARLY_COMMON_DOI);
    expect(common).toBeDefined();
    expect((common?.["providers"] as string[] | undefined)?.slice().sort()).toEqual([
      "arxiv",
      "openalex",
      "semantic_scholar",
    ]);

    // One search request per stub; the startup health probes carry `test`, not
    // the sentinel, so they are excluded by the predicate.
    for (const server of Object.values(stubs)) {
      expect(server.windows.filter((window) => window.url.includes(sentinel))).toHaveLength(1);
    }
  });

  test("reports the snowball counts for a DOI seed", async () => {
    const stubs = {
      semantic_scholar: await scholarlyStub("semantic_scholar"),
      openalex: await scholarlyStub("openalex"),
      arxiv: await scholarlyStub("arxiv"),
    };
    const payload = await setup(stubs, SCHOLARLY_COMMON_DOI);

    expect(payload.status).toBe("ok");
    const snowballed = payload.meta?.snowballed as { citations: number; references: number };
    expect(snowballed).toEqual({ citations: 2, references: 1 });
  });

  test("dispatches the trio concurrently, proven by overlapping request windows", async () => {
    const stubs = {
      semantic_scholar: await scholarlyStub("semantic_scholar", "ok", 400),
      openalex: await scholarlyStub("openalex", "ok", 400),
      arxiv: await scholarlyStub("arxiv", "ok", 400),
    };
    const sentinel = "fanoutoverlapsentinel";
    await setup(stubs, sentinel);

    const windows = sentinelWindows(Object.values(stubs), sentinel);
    expect(windows).toHaveLength(3);
    for (let i = 0; i < windows.length; i++) {
      for (let j = i + 1; j < windows.length; j++) {
        const a = windows[i]!;
        const b = windows[j]!;
        expect(a.start < b.end && b.start < a.end).toBe(true);
      }
    }
  });

  test("serves from the surviving providers when one fails", async () => {
    const stubs = {
      semantic_scholar: await scholarlyStub("semantic_scholar", "error"),
      openalex: await scholarlyStub("openalex"),
      arxiv: await scholarlyStub("arxiv"),
    };
    const payload = await setup(stubs, "fanoutfailuresentinel");

    expect(payload.status).toBe("ok");
    const fanout = payload.meta?.academic_fanout as { providers: string[]; merged: number };
    expect(fanout.providers.slice().sort()).toEqual(["arxiv", "openalex"]);
    expect(fanout.merged).toBe(3);
  });
});
