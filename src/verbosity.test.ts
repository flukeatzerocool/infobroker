// @implements REQ-079
import { describe, it, expect } from "vitest";
import {
  CITATION_REQUIRED_META_KEYS,
  compactEnvelope,
  compactMode,
  compactResults,
  pickRequiredMeta,
} from "./verbosity.js";

describe("compactMode (REQ-079)", () => {
  it("is off when verbose is true or undefined", () => {
    expect(compactMode({ output: { verbose: true } })).toBe(false);
    expect(compactMode({ output: {} })).toBe(false);
    expect(compactMode({})).toBe(false);
  });

  it("is on when verbose is false", () => {
    expect(compactMode({ output: { verbose: false } })).toBe(true);
  });
});

describe("compactResults (REQ-079)", () => {
  it("retains title, url, and snippet while dropping optional per-result fields", () => {
    const full = [{ title: "t", url: "u", snippet: "s", published_date: "2026-01-01", source_type: "web", original_source: "src" }];
    expect(compactResults(full)).toEqual([{ title: "t", url: "u", snippet: "s" }]);
  });

  it("retains source_quality when present", () => {
    const out = compactResults([
      { title: "t", url: "u", snippet: "s", source_quality: "trusted", published_date: "2026-01-01" },
    ]);
    expect(out).toEqual([{ title: "t", url: "u", snippet: "s", source_quality: "trusted" }]);
  });

  it("keeps every required field of the REQ-001 result shape", () => {
    const [result] = compactResults([{ title: "t", url: "u", snippet: "s" }]);
    expect(Object.keys(result).sort()).toEqual(["snippet", "title", "url"]);
  });

  it("preserves result order", () => {
    const out = compactResults([
      { title: "a", url: "1", snippet: "x" },
      { title: "b", url: "2", snippet: "y" },
    ]);
    expect(out.map((r) => r.title)).toEqual(["a", "b"]);
  });
});

describe("compactEnvelope (REQ-079)", () => {
  it("trims search-shaped results and optional meta", () => {
    const out = compactEnvelope({
      status: "ok",
      provider: "x",
      results: [{ title: "t", url: "u", snippet: "s", published_date: "2026-01-01" }],
      meta: { query_time_ms: 4, fallback_used: false },
    });
    expect(out.results).toEqual([{ title: "t", url: "u", snippet: "s" }]);
    expect(out).not.toHaveProperty("meta");
  });

  it("retains action-required notices and drops informational ones", () => {
    const out = compactEnvelope({
      status: "ok",
      provider: "x",
      results: [],
      notices: [
        { code: "config_drift", severity: "action_required", message: "fix", remediation: "reload" },
        { code: "update", severity: "info", message: "later", remediation: "" },
      ],
    });
    expect(out.notices).toHaveLength(1);
    expect((out.notices as Array<{ code: string }>)[0].code).toBe("config_drift");
  });

  it("retains required meta keys", () => {
    const out = compactEnvelope({
      status: "ok",
      provider: "x",
      results: [],
      meta: { query_time_ms: 4, per_query: [{ query: "a", status: "ok" }] },
    });
    expect(out.meta).toEqual({ per_query: [{ query: "a", status: "ok" }] });
  });

  it("leaves finding-shaped results intact", () => {
    const findings = [{ claim: "c", confidence: 0.9, sources: [] }];
    const out = compactEnvelope({ status: "ok", provider: "corroborate", results: findings });
    expect(out.results).toEqual(findings);
  });

  // F-R3-20 / REQ-128: the chain-wide language report is required, so compact
  // shaping retains it while still dropping optional metadata.
  it("retains the language report in compact verbosity", () => {
    const out = compactEnvelope({
      status: "ok",
      provider: "duckduckgo",
      results: [],
      meta: { query_time_ms: 4, language_unsupported: ["wiby"] },
    });
    expect(out.meta).toEqual({ language_unsupported: ["wiby"] });
  });

  // @implements REQ-141 compact-retention
  it("compact retention keeps attempts and no_results_reason with the default required set", () => {
    const attempts = [{ provider: "stub_a", outcome: "empty", detail: "no hits" }];
    const out = compactEnvelope({
      status: "ok",
      provider: "x",
      results: [],
      meta: {
        query_time_ms: 4,
        fallback_used: false,
        attempts,
        no_results_reason: "all_providers_empty",
      },
    });
    expect(out.meta).toEqual({ attempts, no_results_reason: "all_providers_empty" });
  });
});

// REQ-027a: get_citations declares a tool-scoped required set, so its
// per-provider status and zero-result diagnostic survive compact verbosity
// while optional metadata and every other tool's shape stay unchanged.
describe("compactEnvelope tool-scoped required meta (REQ-027a)", () => {
  it("retains the citation fields when the tool declares them", () => {
    const out = compactEnvelope(
      {
        status: "ok",
        provider: "academic",
        results: [{ title: "t", url: "u", authors: [], bibtex: "@misc{x}" }],
        meta: {
          query_time_ms: 4,
          deduped: 1,
          providers: [{ slug: "openalex", status: "ok" }],
          no_results: true,
          diagnostic: "No references matched: openalex=ok",
        },
      },
      CITATION_REQUIRED_META_KEYS,
    );
    expect(out.meta).toEqual({
      providers: [{ slug: "openalex", status: "ok" }],
      no_results: true,
      diagnostic: "No references matched: openalex=ok",
    });
  });

  it("drops the same fields for a tool that does not declare them", () => {
    const out = compactEnvelope({
      status: "ok",
      provider: "academic",
      results: [],
      meta: { providers: [{ slug: "openalex", status: "ok" }], no_results: true },
    });
    expect(out).not.toHaveProperty("meta");
  });

  it("leaves the default required set unchanged", () => {
    const out = compactEnvelope({
      status: "ok",
      provider: "x",
      results: [],
      meta: { per_query: [{ query: "a", status: "ok" }], providers: [{ slug: "p", status: "ok" }] },
    });
    expect(out.meta).toEqual({ per_query: [{ query: "a", status: "ok" }] });
  });

  it("keeps only the declared keys through pickRequiredMeta", () => {
    expect(
      pickRequiredMeta({ providers: [{ slug: "p", status: "ok" }], query_time_ms: 1 }, CITATION_REQUIRED_META_KEYS),
    ).toEqual({ providers: [{ slug: "p", status: "ok" }] });
  });

  // @implements REQ-141 compact-retention
  it("compact retention keeps shared diagnostics beside citation fields", () => {
    const attempts = [{ provider: "openalex", outcome: "empty" }];
    const out = compactEnvelope(
      {
        status: "ok",
        provider: "academic",
        results: [{ title: "t", url: "u", snippet: "s" }],
        meta: {
          query_time_ms: 4,
          deduped: 1,
          providers: [{ slug: "openalex", status: "ok" }],
          no_results: true,
          diagnostic: "No references matched: openalex=ok",
          attempts,
          no_results_reason: "all_providers_empty",
        },
      },
      CITATION_REQUIRED_META_KEYS,
    );
    expect(out.meta).toEqual({
      providers: [{ slug: "openalex", status: "ok" }],
      no_results: true,
      diagnostic: "No references matched: openalex=ok",
      attempts,
      no_results_reason: "all_providers_empty",
    });
  });
});
