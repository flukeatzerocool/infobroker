// @implements REQ-060a REQ-060e REQ-060h REQ-141
// The remaining knowledge-base empty-result contract: search, list, and claims
// distinguish an empty store from a populated store with no matches, retain the
// reason in compact verbosity, and keep text and structuredContent identical.
import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeHermeticConfig } from "./lib/stub-provider.js";
import { withServer, type RpcMessage } from "./lib/mcp-stdio.js";
import { flushKbWrites, initKb, kbIngest, kbRecordClaims } from "./kb.js";
import type { KbConfig } from "./types.js";

interface ToolPayload {
  status?: string;
  provider?: string;
  results?: Array<Record<string, unknown>>;
  meta?: Record<string, unknown>;
  [key: string]: unknown;
}

interface ParsedResponse {
  payload: ToolPayload;
  structuredContent?: Record<string, unknown>;
}

function parseOk(msg: RpcMessage): ParsedResponse {
  const result = msg.result as
    | { content?: Array<{ text?: string }>; structuredContent?: Record<string, unknown> }
    | undefined;
  const text = result?.content?.[0]?.text ?? "";
  expect(text.startsWith("[OK] "), `expected [OK] envelope, got: ${text.slice(0, 120)}`).toBe(true);
  const payload = JSON.parse(text.slice(5)) as ToolPayload;
  const structuredContent = result?.structuredContent;
  expect(structuredContent).toEqual(payload);
  return { payload, structuredContent };
}

async function callTool(
  call: (method: string, params: unknown) => Promise<RpcMessage>,
  args: Record<string, unknown>,
): Promise<ParsedResponse> {
  const msg = await call("tools/call", { name: "infobroker_manage_kb", arguments: args });
  expect(msg.error).toBeUndefined();
  return parseOk(msg);
}

function seedStore(root: string): void {
  const written = JSON.parse(readFileSync(join(root, "config.json"), "utf-8")) as {
    kb: KbConfig;
  };
  initKb(written.kb);
  const chunks = kbIngest(
    "Alpha document body about river bridges and structural inspection.",
    "Alpha",
    "https://example.com/alpha",
    "test",
    "alpha-collection",
  );
  expect(chunks).toBeGreaterThan(0);
  const recorded = kbRecordClaims([
    {
      claim: "the bridge is structurally sound after the inspection",
      verdict: "confirmed",
      confidence: 0.9,
      sources: [
        {
          url: "https://example.com/alpha",
          title: "Alpha",
          retrieved_at: "2026-10-01T10:00:00.000Z",
        },
      ],
    },
  ]);
  expect(recorded).toBe(true);
  flushKbWrites();
}

describe("manage_kb empty-result reasons (REQ-060a, REQ-060e, REQ-060h, REQ-141)", () => {
  for (const verbose of [true, false]) {
    test(`empty store reports empty_store in ${verbose ? "verbose" : "compact"} mode`, async () => {
      const cfg = writeHermeticConfig("http://127.0.0.1:1", { output: { verbose } });
      await withServer({ env: cfg.env }, async (call) => {
        for (const args of [
          { action: "search", query: "empty store probe" },
          { action: "list" },
          { action: "claims" },
        ]) {
          const { payload } = await callTool(call, args);
          expect(payload.status).toBe("ok");
          expect(payload.provider).toBe("knowledge_base");
          expect(payload.results).toEqual([]);
          expect(payload.meta?.no_results_reason).toBe("empty_store");
        }
      });
    });

    test(`populated store reports no_matches and keeps non-empty shape in ${verbose ? "verbose" : "compact"} mode`, async () => {
      const cfg = writeHermeticConfig("http://127.0.0.1:1", {
        output: { verbose },
        kb: { default_collection: "alpha-collection" },
      });
      seedStore(cfg.root);
      await withServer({ env: cfg.env }, async (call) => {
        const missSearch = await callTool(call, {
          action: "search",
          query: "unrelated xyzzy plugh nonexistent",
        });
        expect(missSearch.payload.results).toEqual([]);
        expect(missSearch.payload.meta?.no_results_reason).toBe("no_matches");

        const missList = await callTool(call, {
          action: "list",
          collection: "missing-collection",
        });
        expect(missList.payload.results).toEqual([]);
        expect(missList.payload.meta?.no_results_reason).toBe("no_matches");

        const missClaims = await callTool(call, {
          action: "claims",
          query: "nonexistent claim text xyzzy",
        });
        expect(missClaims.payload.results).toEqual([]);
        expect(missClaims.payload.meta?.no_results_reason).toBe("no_matches");
        if (verbose) expect(missClaims.payload.meta?.scanned).toBe(1);

        const allList = await callTool(call, { action: "list" });
        expect(allList.payload.results).toHaveLength(1);
        expect(allList.payload.results?.[0]?.source_url).toBe("https://example.com/alpha");
        expect(allList.payload.meta).toBeUndefined();

        const allClaims = await callTool(call, { action: "claims" });
        expect(allClaims.payload.results).toHaveLength(1);
        expect(allClaims.payload.meta?.no_results_reason).toBeUndefined();
        if (verbose) {
          expect(allClaims.payload.meta?.truncated).toBe(false);
          expect(allClaims.payload.meta?.scanned).toBe(1);
        }
      });
    });
  }
});
