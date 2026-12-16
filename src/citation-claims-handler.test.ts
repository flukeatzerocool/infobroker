// @implements REQ-026 REQ-027a REQ-141
// Handler-level diagnostics for get_citations and verify_claims are asserted
// through the spawned server against loopback stubs, so meta.attempts,
// no_results_reason, legacy fields, and compact shaping are measured on the
// real envelopes instead of a copy of the handlers.
import { afterAll, describe, expect, test } from "vitest";
import {
  startStubProvider,
  writeHermeticConfig,
  type HermeticProvider,
  type StubMode,
  type StubProvider,
  type StubProviderOptions,
} from "./lib/stub-provider.js";
import { withServer, type RpcMessage } from "./lib/mcp-stdio.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterAll(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

interface ToolPayload {
  status?: string;
  provider?: string;
  results?: Array<Record<string, unknown>>;
  findings?: Array<Record<string, unknown>>;
  meta?: Record<string, unknown>;
  error?: { code: string; message: string; details?: Record<string, unknown> };
  [key: string]: unknown;
}

interface ParsedResponse {
  prefix: "[OK] " | "[ERROR] ";
  payload: ToolPayload;
  structuredContent?: Record<string, unknown>;
}

function parseResult(msg: RpcMessage): ParsedResponse {
  const result = msg.result as
    | { content?: Array<{ text?: string }>; structuredContent?: Record<string, unknown> }
    | undefined;
  const text = result?.content?.[0]?.text ?? "";
  const prefix = text.startsWith("[OK] ")
    ? "[OK] "
    : text.startsWith("[ERROR] ")
      ? "[ERROR] "
      : undefined;
  expect(prefix, `expected a prefixed envelope, got: ${text.slice(0, 120)}`).toBeDefined();
  return {
    prefix: prefix as "[OK] " | "[ERROR] ",
    payload: JSON.parse(text.slice((prefix as string).length)) as ToolPayload,
    structuredContent: result?.structuredContent,
  };
}

async function callTool(
  call: (method: string, params: unknown) => Promise<RpcMessage>,
  name: string,
  args: Record<string, unknown>,
): Promise<ParsedResponse> {
  const msg = await call("tools/call", { name, arguments: args });
  return parseResult(msg);
}

async function stub(mode: StubMode | StubProviderOptions): Promise<StubProvider> {
  const server = await startStubProvider(mode);
  cleanups.push(() => server.close());
  return server;
}

const provider = (slug: string, url: string): HermeticProvider => ({
  slug,
  authEnv: `INFOBROKER_${slug.toUpperCase()}_API_KEY`,
  authOptional: true,
  url,
});

const CLAIM = "quantum error correction improves reliability";

describe("get_citations handler diagnostics (REQ-027a, REQ-141)", () => {
  test("success keeps legacy meta.providers and carries meta.attempts with the ok entry", async () => {
    const server = await stub("ok");
    const cfg = writeHermeticConfig(server.url, {
      providers: [provider("stub_a", server.url)],
      chains: { academic: ["stub_a"] },
    });

    await withServer({ env: cfg.env }, async (call) => {
      const response = await callTool(call, "infobroker_get_citations", {
        query: "citation trail probe",
        max_results: 3,
      });
      expect(response.prefix).toBe("[OK] ");
      expect(response.payload.status).toBe("ok");
      expect(response.payload.results).toHaveLength(1);
      const providers = response.payload.meta?.providers as Array<{ slug: string; status: string }>;
      expect(providers).toEqual([{ slug: "stub_a", status: "ok", references: 1 }]);
      const attempts = response.payload.meta?.attempts as Array<Record<string, unknown>>;
      expect(attempts).toEqual([
        expect.objectContaining({ provider: "stub_a", outcome: "ok" }),
      ]);
      expect(typeof attempts[0]?.ms).toBe("number");
      expect(response.payload.meta).not.toHaveProperty("no_results_reason");
    });
  });

  test("all-empty preserves legacy fields, adds the empty reason and attempt, and survives compact verbosity", async () => {
    const server = await stub("empty");
    const cfg = writeHermeticConfig(server.url, {
      providers: [provider("stub_a", server.url)],
      chains: { academic: ["stub_a"] },
      output: { verbose: false },
    });

    await withServer({ env: cfg.env }, async (call) => {
      const response = await callTool(call, "infobroker_get_citations", {
        query: "empty citation probe",
        max_results: 3,
      });
      expect(response.prefix).toBe("[OK] ");
      expect(response.payload.status).toBe("ok");
      expect(response.payload.results).toEqual([]);

      const meta = response.payload.meta as Record<string, unknown>;
      expect(meta.providers).toEqual([{ slug: "stub_a", status: "empty", references: 0 }]);
      expect(meta.no_results).toBe(true);
      expect(String(meta.diagnostic)).toContain("stub_a");
      expect(meta.no_results_reason).toBe("all_providers_empty");
      expect(meta.attempts).toEqual([
        expect.objectContaining({ provider: "stub_a", outcome: "empty" }),
      ]);

      const structured = response.structuredContent as Record<string, unknown> | undefined;
      expect(structured?.meta).toEqual(meta);
    });
  });

  test("all-error keeps legacy error details and adds classified attempts with sanitized detail", async () => {
    const server = await stub("error");
    const cfg = writeHermeticConfig(server.url, {
      providers: [provider("stub_a", server.url)],
      chains: { academic: ["stub_a"] },
    });

    await withServer({ env: cfg.env }, async (call) => {
      const response = await callTool(call, "infobroker_get_citations", {
        query: "error citation probe",
        max_results: 3,
      });
      expect(response.prefix).toBe("[ERROR] ");
      expect(response.payload.error?.code).toBe("all_providers_exhausted");
      const details = response.payload.error?.details as Record<string, unknown>;
      expect(Array.isArray(details.providers)).toBe(true);
      expect(details.exhausted_chain).toEqual(["stub_a"]);
      expect(details.attempts).toEqual([
        expect.objectContaining({
          provider: "stub_a",
          outcome: "provider_unavailable",
          detail: "stub_a returned HTTP 500",
        }),
      ]);
      const attempts = details.attempts as Array<Record<string, unknown>>;
      expect(typeof attempts[0]?.ms).toBe("number");
    });
  });
});

describe("verify_claims handler diagnostics (REQ-026, REQ-141)", () => {
  test("matching results preserve legacy fields and expose meta.attempts", async () => {
    const server = await stub({ contents: [CLAIM] });
    const cfg = writeHermeticConfig(server.url, {
      providers: [provider("stub_a", server.url)],
      preservation: { enabled: false },
    });

    await withServer({ env: cfg.env }, async (call) => {
      const response = await callTool(call, "infobroker_verify_claims", {
        query: CLAIM,
        max_iterations: 1,
        confidence_threshold: 0.8,
        providers: ["stub_a"],
      });
      expect(response.prefix).toBe("[OK] ");
      expect(response.payload.status).toBe("ok");
      expect(response.payload.provider).toBe("corroborate");
      expect(response.payload.findings).toHaveLength(1);
      expect(response.payload.providers_used).toEqual(["stub_a"]);
      expect(response.payload.corroboration).toBe("partial");
      expect(Array.isArray(response.payload.agreement_map)).toBe(false);
      expect(response.payload.agreement_map).toBeDefined();
      expect(response.payload.synthesis).toBeTruthy();
      expect(response.payload.meta?.attempts).toEqual([
        expect.objectContaining({ provider: "stub_a", outcome: "ok", query: CLAIM }),
      ]);
      expect(response.payload.meta).not.toHaveProperty("no_results_reason");
    });
  });

  test("empty stub reports no_evidence and compact mode keeps meta in text and structuredContent", async () => {
    const server = await stub("empty");
    const cfg = writeHermeticConfig(server.url, {
      providers: [provider("stub_a", server.url)],
      preservation: { enabled: false },
      output: { verbose: false },
    });

    await withServer({ env: cfg.env }, async (call) => {
      const response = await callTool(call, "infobroker_verify_claims", {
        query: CLAIM,
        max_iterations: 1,
        confidence_threshold: 0.8,
        providers: ["stub_a"],
      });
      expect(response.prefix).toBe("[OK] ");
      expect(response.payload.status).toBe("ok");
      expect(response.payload.findings).toEqual([]);
      expect(response.payload.corroboration).toBe("partial");
      expect(response.payload.providers_used).toEqual(["stub_a"]);
      expect(response.payload).not.toHaveProperty("provenance");
      expect(response.payload.meta?.attempts).toEqual([
        expect.objectContaining({ provider: "stub_a", outcome: "empty", query: CLAIM }),
      ]);
      expect(response.payload.meta?.no_results_reason).toBe("no_evidence");

      const structured = response.structuredContent as Record<string, unknown> | undefined;
      expect(structured?.meta).toEqual(response.payload.meta);
      expect(structured).not.toHaveProperty("provenance");
    });
  });

  test("erroring stub returns an OK partial response with classified attempts and no_evidence", async () => {
    const server = await stub("error");
    const cfg = writeHermeticConfig(server.url, {
      providers: [provider("stub_a", server.url)],
      preservation: { enabled: false },
    });

    await withServer({ env: cfg.env }, async (call) => {
      const response = await callTool(call, "infobroker_verify_claims", {
        query: CLAIM,
        max_iterations: 1,
        confidence_threshold: 0.8,
        providers: ["stub_a"],
      });
      expect(response.prefix).toBe("[OK] ");
      expect(response.payload.status).toBe("ok");
      expect(response.payload.findings).toEqual([]);
      expect(response.payload.corroboration).toBe("partial");
      expect(response.payload.providers_used).toEqual([]);
      expect(response.payload.meta?.attempts).toEqual([
        expect.objectContaining({
          provider: "stub_a",
          outcome: "provider_unavailable",
          detail: "stub_a returned HTTP 500",
          query: CLAIM,
        }),
      ]);
      expect(response.payload.meta?.no_results_reason).toBe("no_evidence");
    });
  });
});
