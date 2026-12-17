// @implements REQ-001 REQ-079 REQ-141 REQ-024a REQ-060a REQ-060e REQ-060h REQ-026 REQ-027a
// Cross-tool MCP contract suite: all seven tools are exercised in verbose and
// compact verbosity against loopback/hermetic fixtures. The [OK] text payload
// must parse to the same object as structuredContent, diagnostic metadata must
// survive compact shaping, and the remaining empty-result paths must name their
// reasons with the legacy fields intact.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  startStubProvider,
  writeHermeticConfig,
  type StubProvider,
} from "./lib/stub-provider.js";
import { withServer, type RpcMessage } from "./lib/mcp-stdio.js";

const CLAIM = "quantum error correction improves reliability";

let stub: StubProvider;

beforeAll(async () => {
  stub = await startStubProvider("empty");
});

afterAll(async () => {
  await stub.close();
});

interface ToolPayload {
  status?: string;
  provider?: string;
  results?: Array<Record<string, unknown>>;
  findings?: Array<Record<string, unknown>>;
  meta?: Record<string, unknown>;
  provenance?: unknown;
  error?: { code: string; message: string };
  [key: string]: unknown;
}

interface ParsedResponse {
  payload: ToolPayload;
  structuredContent?: Record<string, unknown>;
}

async function callOk(
  call: (method: string, params: unknown) => Promise<RpcMessage>,
  name: string,
  args: Record<string, unknown>,
): Promise<ParsedResponse> {
  const msg = await call("tools/call", { name, arguments: args });
  expect(msg.error).toBeUndefined();
  const result = msg.result as
    | { content?: Array<{ text?: string }>; structuredContent?: Record<string, unknown> }
    | undefined;
  const text = result?.content?.[0]?.text ?? "";
  expect(text.startsWith("[OK] "), `${name} expected [OK], got: ${text.slice(0, 160)}`).toBe(true);
  const payload = JSON.parse(text.slice(5)) as ToolPayload;
  const structuredContent = result?.structuredContent;
  expect(structuredContent, `${name} structuredContent must equal the text payload`).toEqual(payload);
  return { payload, structuredContent };
}

describe("cross-tool compact and verbose MCP contract suite", () => {
  for (const verbose of [true, false]) {
    test(`all seven tools agree on text/structuredContent in ${verbose ? "verbose" : "compact"} mode`, async () => {
      const cfg = writeHermeticConfig(stub.url, {
        providers: [
          {
            slug: "stub_a",
            authEnv: "INFOBROKER_STUB_A_API_KEY",
            authOptional: true,
            url: stub.url,
          },
        ],
        output: { verbose },
        fetch: {
          allow_private_urls: true,
          cache: { kb_read: false, kb_max_age_hours: 24 },
        },
        preservation: { enabled: false },
        kb: { auto_index: false },
      });

      await withServer({ env: cfg.env }, async (call) => {
        const search = await callOk(call, "infobroker_search_web", {
          query: "cross-tool contract probe",
          task_type: "general_web",
        });
        expect(search.payload.results).toEqual([]);
        expect(search.payload.meta?.no_results_reason).toBe("all_providers_empty");
        expect(search.payload.meta?.attempts).toEqual([
          expect.objectContaining({ provider: "stub_a", outcome: "empty" }),
        ]);

        const fetch = await callOk(call, "infobroker_fetch_page", {
          url: `${stub.url}/page/1`,
          renderer: "native_fetch",
        });
        expect(Array.isArray(fetch.payload.results)).toBe(true);
        expect(fetch.payload.results?.length).toBeGreaterThan(0);
        expect(fetch.payload.meta?.attempts).toEqual([
          expect.objectContaining({ provider: "native_fetch", outcome: "ok" }),
        ]);

        const verify = await callOk(call, "infobroker_verify_claims", {
          query: CLAIM,
          max_iterations: 1,
          confidence_threshold: 0.8,
          providers: ["stub_a"],
        });
        expect(verify.payload.findings).toEqual([]);
        expect(verify.payload.meta?.no_results_reason).toBe("no_evidence");
        expect(verify.payload.meta?.attempts).toEqual([
          expect.objectContaining({ provider: "stub_a", outcome: "empty", query: CLAIM }),
        ]);
        if (!verbose) {
          expect(verify.payload).not.toHaveProperty("provenance");
          expect(verify.structuredContent).not.toHaveProperty("provenance");
          expect(verify.payload.meta?.no_results_reason).toBe("no_evidence");
          expect(verify.structuredContent?.meta).toEqual(verify.payload.meta);
        }

        const citations = await callOk(call, "infobroker_get_citations", {
          query: "citation contract probe",
          max_results: 3,
        });
        expect(citations.payload.results).toEqual([]);
        expect(citations.payload.meta?.no_results_reason).toBe("all_providers_empty");
        expect(citations.payload.meta?.attempts).toEqual([
          expect.objectContaining({ provider: "stub_a", outcome: "empty" }),
        ]);
        const citationMeta = citations.payload.meta as Record<string, unknown>;
        expect(citationMeta.providers).toEqual([
          { slug: "stub_a", status: "empty", references: 0 },
        ]);
        expect(citationMeta.no_results).toBe(true);
        expect(String(citationMeta.diagnostic)).toContain("stub_a");
        expect(citations.structuredContent?.meta).toEqual(citationMeta);

        const providers = await callOk(call, "infobroker_inspect_providers", {
          action: "list",
        });
        expect(providers.payload.status).toBe("ok");
        expect(Array.isArray(providers.payload.results)).toBe(true);
        expect(providers.payload.results?.length).toBeGreaterThan(0);

        for (const args of [
          { action: "search", query: "cross-tool probe" },
          { action: "list" },
          { action: "claims" },
        ]) {
          const kb = await callOk(call, "infobroker_manage_kb", args);
          expect(kb.payload.results).toEqual([]);
          expect(kb.payload.meta?.no_results_reason).toBe("empty_store");
        }

        const spec = await callOk(call, "infobroker_inspect_providers", { action: "spec" });
        const specResult = spec.payload.results?.[0] as Record<string, unknown>;
        expect(Array.isArray(specResult.config_effective)).toBe(true);
        expect(specResult.config_effective_total).toBe(0);

        const reload = await callOk(call, "infobroker_reload_config", {});
        expect(reload.payload.status).toBe("ok");
        expect(reload.payload.results).toHaveLength(1);
      });
    });
  }
});
