// @implements REQ-020 REQ-021 REQ-021b content-mode full-content-mode match-strong match-moderate match-weak match-none REQ-021k REQ-076a blend
import { describe, it, expect } from "vitest";
import { blendResponseMeta, capInputs, coerceStringArray, mergeItems, mergeKnowledgeBaseResults, parseEnvelope, MAX_BATCH_INPUTS } from "./batch.js";

describe("capInputs", () => {
  it("caps input arrays at the batch limit", () => {
    const inputs = ["a", "b", "c", "d", "e", "f", "g"];
    expect(capInputs(inputs).length).toBe(MAX_BATCH_INPUTS);
    expect(capInputs(inputs)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("leaves short arrays unchanged", () => {
    expect(capInputs(["a", "b"])).toEqual(["a", "b"]);
  });
});

describe("coerceStringArray (union input transport)", () => {
  it("passes a single string through", () => {
    expect(coerceStringArray("one query").values).toEqual(["one query"]);
  });

  it("passes a real array through and caps it", () => {
    expect(coerceStringArray(["a", "b", "c", "d", "e", "f"]).values).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("expands a JSON-encoded array string", () => {
    expect(coerceStringArray('["one", "two"]').values).toEqual(["one", "two"]);
  });

  it("keeps a bracketed free-text query as one string when it is not JSON", () => {
    expect(coerceStringArray("[RFC 9114] status").values).toEqual(["[RFC 9114] status"]);
  });

  it("rejects a malformed URL batch in strict mode", () => {
    const out = coerceStringArray('["https://a.example",]', { strictArraySyntax: true });
    expect(out.error?.message).toBeTruthy();
    expect(out.values).toBeUndefined();
  });

  it("rejects empty arrays, non-strings, and empty strings", () => {
    expect(coerceStringArray([]).error).toBeTruthy();
    expect(coerceStringArray(["a", 2]).error).toBeTruthy();
    expect(coerceStringArray("   ").error).toBeTruthy();
  });
});

describe("parseEnvelope", () => {
  it("parses [OK] and [ERROR] prefixed envelopes", () => {
    expect(parseEnvelope('[OK] {"status":"ok","provider":"p","results":[]}').status).toBe("ok");
    expect(parseEnvelope('[ERROR] {"status":"error","provider":"p"}').status).toBe("error");
  });
});

describe("mergeItems (REQ-020/REQ-021 array inputs)", () => {
  const okEnv = (url: string, provider: string) =>
    `[OK] ${JSON.stringify({ status: "ok", provider, results: [{ title: "t", url, snippet: "s" }] })}`;
  const errEnv = (provider: string) =>
    `[ERROR] ${JSON.stringify({ status: "error", provider, error: { code: "provider_unavailable", message: "x" } })}`;

  it("flattens and dedupes results, recording per-query provenance", () => {
    const merged = mergeItems([
      { query: "q1", envelope: okEnv("https://a.com", "duckduckgo") },
      { query: "q2", envelope: okEnv("https://a.com", "wiby") },
      { query: "q3", envelope: okEnv("https://b.com", "duckduckgo") },
    ]) as { status: string; provider: string; results: Array<{ url: string }>; meta: { per_query: Array<{ query: string; result_count: number }> } };

    expect(merged.status).toBe("ok");
    expect(merged.results.map((r) => r.url)).toEqual(["https://a.com", "https://b.com"]);
    expect(merged.meta.per_query).toEqual([
      { query: "q1", provider: "duckduckgo", status: "ok", result_count: 1 },
      { query: "q2", provider: "wiby", status: "ok", result_count: 1 },
      { query: "q3", provider: "duckduckgo", status: "ok", result_count: 1 },
    ]);
  });

  it("returns the first error envelope when every item failed", () => {
    const merged = mergeItems([
      { query: "q1", envelope: errEnv("duckduckgo") },
      { query: "q2", envelope: errEnv("wiby") },
    ]) as { status: string; provider: string };

    expect(merged.status).toBe("error");
    expect(merged.provider).toBe("duckduckgo");
  });

  it("merges the first successful batch direction", () => {
    const okWithAudience = `[OK] ${JSON.stringify({
      status: "ok",
      provider: "duckduckgo",
      results: [{ title: "t", url: "https://a.com", snippet: "s" }],
      meta: {
        direction: {
          task_type: "general_web",
          audience: "executive",
          providers_considered: ["duckduckgo"],
        },
      },
    })}`;
    const merged = mergeItems([
      { query: "q1", envelope: errEnv("wiby") },
      { query: "q2", envelope: okWithAudience },
    ]) as unknown as { status: string; meta: { direction: { audience?: string }; per_query: unknown[] } };

    expect(merged.status).toBe("ok");
    expect(merged.meta.direction.audience).toBe("executive");
    expect(merged.meta.per_query).toHaveLength(2);
  });

  it("carries truncation flags through per-query metadata", () => {
    const truncated = `[OK] ${JSON.stringify({ status: "ok", provider: "jina", results: [{ title: "t", url: "https://a.com", snippet: "s" }], truncated: true, output_path: "/tmp/x" })}`;
    const merged = mergeItems([{ query: "q1", envelope: truncated }]) as unknown as { meta: { per_query: Array<{ truncated?: boolean; output_path?: string }> } };
    expect(merged.meta.per_query[0].truncated).toBe(true);
    expect(merged.meta.per_query[0].output_path).toBe("/tmp/x");
  });

  it("aggregates blocked_count across queries (REQ-020h)", () => {
    const blockedEnv = (url: string, blocked: number) =>
      `[OK] ${JSON.stringify({ status: "ok", provider: "duckduckgo", results: [{ title: "t", url, snippet: "s" }], meta: { blocked_count: blocked } })}`;
    const merged = mergeItems([
      { query: "q1", envelope: blockedEnv("https://a.com", 2) },
      { query: "q2", envelope: blockedEnv("https://b.com", 1) },
    ]) as unknown as {
      meta: { blocked_count: number; per_query: Array<{ blocked_count?: number }> };
    };
    expect(merged.meta.blocked_count).toBe(3);
    expect(merged.meta.per_query.map((q) => q.blocked_count)).toEqual([2, 1]);
  });

  it("emits a remediation field on the internal_error envelope when an item fails to parse (REQ-002)", () => {
    const merged = mergeItems([
      { query: "q1", envelope: "not an envelope" },
    ]) as { status: string; provider: string; error: { code: string; message: string; remediation: string } };

    expect(merged.status).toBe("error");
    expect(merged.error.code).toBe("internal_error");
    expect(merged.error.remediation).toBeTruthy();
  });

  it("emits a remediation field on the internal_error envelope when there are no items (REQ-002)", () => {
    const merged = mergeItems([]) as { status: string; provider: string; error: { code: string; message: string; remediation: string } };

    expect(merged.status).toBe("error");
    expect(merged.error.code).toBe("internal_error");
    expect(merged.error.remediation).toBeTruthy();
  });

  const questionEnv = (url: string, provider: string, text: string, score: number) =>
    `[OK] ${JSON.stringify({
      status: "ok",
      provider,
      question: "When did Trump enter the WWE Hall of Fame?",
      extraction_mode: "content",
      results: [{ title: new URL(url).hostname, url, snippet: text }],
      snippets: [{ text, score, index: 0 }],
      top_score: score,
      meta: { query_time_ms: 1, fallback_used: false },
    })}`;

  it("preserves per-item question-mode fields in array mode (REQ-021b)", () => {
    const merged = mergeItems([
      { query: "u1", envelope: questionEnv("https://a.example/1", "wikipedia", "passage one", 0.82) },
      { query: "u2", envelope: questionEnv("https://b.example/2", "native_fetch", "passage two", 0.41) },
    ]) as unknown as {
      question?: string;
      results: Array<{
        url: string;
        provider?: string;
        snippets?: unknown[];
        top_score?: number;
        extraction_mode?: string;
      }>;
      meta: {
        per_query: Array<{ passages_returned?: number; top_score?: number; extraction_mode?: string }>;
      };
    };

    expect(merged.question).toBe("When did Trump enter the WWE Hall of Fame?");
    expect(merged.results.map((r) => r.provider)).toEqual(["wikipedia", "native_fetch"]);
    expect(merged.results[0].snippets).toHaveLength(1);
    expect(merged.results[0].top_score).toBe(0.82);
    expect(merged.results[0].extraction_mode).toBe("content");
    expect(merged.meta.per_query[0]).toMatchObject({
      top_score: 0.82,
      passages_returned: 1,
      extraction_mode: "content",
    });
  });

  it("reports zero passages and a none band for a no-match item", () => {
    const noMatch = `[OK] ${JSON.stringify({
      status: "ok",
      provider: "native_fetch",
      question: "When did Trump enter the WWE Hall of Fame?",
      extraction_mode: "full_content",
      results: [{ title: "b.example", url: "https://b.example/2", snippet: "full text" }],
      note: "No passage addressed the question; returning the full content instead.",
      meta: { passages_returned: 0, match_quality: "none" },
    })}`;
    const merged = mergeItems([{ query: "https://b.example/2", envelope: noMatch }]) as unknown as {
      meta: {
        per_query: Array<{ passages_returned?: number; match_quality?: string }>;
      };
    };

    expect(merged.meta.per_query[0].passages_returned).toBe(0);
    expect(merged.meta.per_query[0].match_quality).toBe("none");
  });

  it("keeps the no-passage note on its own item", () => {
    const fullContent = `[OK] ${JSON.stringify({
      status: "ok",
      provider: "jina",
      question: "When did Trump enter the WWE Hall of Fame?",
      extraction_mode: "full_content",
      results: [{ title: "b.example", url: "https://b.example/2", snippet: "full text" }],
      note: "No passage addressed the question; returning the full content instead.",
    })}`;
    const merged = mergeItems([
      { query: "u1", envelope: questionEnv("https://a.example/1", "wikipedia", "passage one", 0.82) },
      { query: "u2", envelope: fullContent },
    ]) as unknown as {
      extraction_mode?: string;
      note?: string;
      results: Array<{ extraction_mode?: string; note?: string }>;
    };

    expect(merged.extraction_mode).toBeUndefined();
    expect(merged.note).toBeUndefined();
    expect(merged.results[0].note).toBeUndefined();
    expect(merged.results[0].extraction_mode).toBe("content");
    expect(merged.results[1].note).toContain("No passage addressed");
    expect(merged.results[1].extraction_mode).toBe("full_content");
  });

  it("returns the ok subset with per-query error detail", () => {
    const failed = `[ERROR] ${JSON.stringify({
      status: "error",
      provider: "wiby",
      error: {
        code: "provider_unavailable",
        message: "timeout",
        remediation: "Retry or use inspect_providers action=health",
      },
    })}`;
    const merged = mergeItems([
      { query: "https://a.example/1", envelope: questionEnv("https://a.example/1", "wikipedia", "p", 0.5) },
      { query: "https://b.example/2", envelope: failed },
    ]) as unknown as {
      status: string;
      results: Array<{ url: string }>;
      meta: {
        per_query: Array<{ status: string; error?: { code: string; message: string; remediation?: string } }>;
      };
    };

    expect(merged.status).toBe("ok");
    expect(merged.results.map((r) => r.url)).toEqual(["https://a.example/1"]);
    expect(merged.meta.per_query[1]).toMatchObject({
      status: "error",
      error: {
        code: "provider_unavailable",
        message: "timeout",
        remediation: "Retry or use inspect_providers action=health",
      },
    });
  });

  it("keeps truncation per item when only one URL is truncated", () => {
    const truncated = `[OK] ${JSON.stringify({ status: "ok", provider: "jina", results: [{ title: "t", url: "https://a.example/1", snippet: "s" }], truncated: true, output_path: "/tmp/x" })}`;
    const full = `[OK] ${JSON.stringify({ status: "ok", provider: "wikipedia", results: [{ title: "t", url: "https://b.example/2", snippet: "s" }] })}`;
    const merged = mergeItems([
      { query: "u1", envelope: truncated },
      { query: "u2", envelope: full },
    ]) as unknown as {
      results: Array<{ url: string }>;
      meta: { per_query: Array<{ truncated?: boolean; output_path?: string }> };
    };

    expect(merged.results).toHaveLength(2);
    expect(merged.meta.per_query[0]).toMatchObject({ truncated: true, output_path: "/tmp/x" });
    expect(merged.meta.per_query[1].truncated).toBeUndefined();
  });

  it("does not overwrite an existing per-result provider (search_web path)", () => {
    const env = `[OK] ${JSON.stringify({
      status: "ok",
      provider: "duckduckgo",
      results: [{ title: "t", url: "https://a.example/1", snippet: "s", provider: "wiby" }],
    })}`;
    const merged = mergeItems([{ query: "q1", envelope: env }]) as unknown as {
      results: Array<{ provider?: string }>;
    };

    expect(merged.results[0].provider).toBe("wiby");
  });
});

describe("self-describing batch items (REQ-021k)", () => {
  // @implements REQ-021k
  it("names url, provider, status, passages, and truncation per input", () => {
    const ok = `[OK] ${JSON.stringify({
      status: "ok",
      provider: "jina",
      url: "https://a.example/one",
      question: "what happened",
      extraction_mode: "content",
      results: [{ title: "a.example", url: "https://a.example/one", snippet: "passage one" }],
      snippets: [{ text: "passage one", score: 0.6, index: 0, start: 0, end: 12 }],
      top_score: 0.6,
      truncated: true,
      output_path: "/tmp/full.txt",
      meta: { query_time_ms: 1, fallback_used: false },
    })}`;
    const failed = `[ERROR] ${JSON.stringify({
      status: "error",
      provider: "none",
      error: { code: "network_error", message: "unreachable", remediation: "retry" },
    })}`;
    const merged = mergeItems([
      { query: "https://a.example/one", envelope: ok },
      { query: "https://b.example/two", envelope: failed },
    ]) as unknown as {
      meta: {
        per_query: Array<{
          url?: string;
          provider: string;
          status: string;
          passages?: unknown[];
          passages_returned?: number;
          truncated?: boolean;
          match_quality?: string;
        }>;
      };
    };

    expect(merged.meta.per_query[0]).toMatchObject({
      url: "https://a.example/one",
      provider: "jina",
      status: "ok",
      passages_returned: 1,
      truncated: true,
      match_quality: "strong",
    });
    expect(merged.meta.per_query[0].passages).toHaveLength(1);
    expect(merged.meta.per_query[1]).toMatchObject({
      url: "https://b.example/two",
      provider: "none",
      status: "error",
    });
  });
});

// @implements REQ-020i aggregate-time
describe("batch aggregate timing (REQ-020i)", () => {
  const envelope = (elapsed: number): string =>
    `[OK] ${JSON.stringify({
      status: "ok",
      provider: "duckduckgo",
      results: [{ title: "t", url: `https://a.example/${elapsed}`, snippet: "s" }],
      meta: { query_time_ms: elapsed, fallback_used: false },
    })}`;

  it("reports the sum of the items' times rather than the first item's", () => {
    const merged = mergeItems([
      { query: "q1", envelope: envelope(120) },
      { query: "q2", envelope: envelope(80) },
    ]) as unknown as { meta: { query_time_ms?: number } };

    expect(merged.meta.query_time_ms).toBe(200);
  });

  it("omits the field when no item reports a time", () => {
    const noTime = `[OK] ${JSON.stringify({
      status: "ok",
      provider: "none",
      results: [{ title: "t", url: "https://a.example/x", snippet: "s" }],
    })}`;
    const merged = mergeItems([{ query: "q", envelope: noTime }]) as unknown as { meta: Record<string, unknown> };

    expect(merged.meta).not.toHaveProperty("query_time_ms");
  });
});

// @implements REQ-076a blend
describe("mergeKnowledgeBaseResults (REQ-076a)", () => {
  const external = [
    { title: "fresh copy", url: "https://example.com/a?utm_source=x", snippet: "fresh", provider: "duckduckgo" },
  ];
  const cached = [
    { title: "cached copy", url: "https://example.com/a", snippet: "cached", provider: "knowledge_base" },
    { title: "cached only", url: "https://example.com/b", snippet: "only cached", provider: "knowledge_base" },
  ];

  it("keeps the fresh external row and appends only the cached row the external tier missed", () => {
    const merged = mergeKnowledgeBaseResults(external, cached);
    expect(merged.results).toHaveLength(2);
    expect(merged.results[0]?.title).toBe("fresh copy");
    expect(merged.results[1]?.title).toBe("cached only");
    expect(merged.duplicates).toBe(1);
  });

  it("returns the external rows unchanged when there is no cached work", () => {
    const merged = mergeKnowledgeBaseResults(external, []);
    expect(merged.results).toEqual(external);
    expect(merged.duplicates).toBe(0);
  });
});

// @implements REQ-076a blend
describe("blendResponseMeta (REQ-076a)", () => {
  it("reports a zero blended count when the cache kept no row", () => {
    expect(blendResponseMeta({ kbRecall: "blended", externalCount: 3, finalCount: 3, duplicates: 0 })).toEqual({
      kb_recall: "blended",
      kb_results: 0,
      kb_duplicates: 0,
    });
  });

  it("reports the kept cached rows and the displaced duplicates", () => {
    expect(blendResponseMeta({ kbRecall: "blended", externalCount: 2, finalCount: 3, duplicates: 1 })).toEqual({
      kb_recall: "blended",
      kb_results: 1,
      kb_duplicates: 1,
    });
  });

  it("carries only the recall state for every non-blended mode", () => {
    for (const state of ["hit", "miss", "skipped", "not_applicable", "unavailable"] as const) {
      expect(blendResponseMeta({ kbRecall: state, externalCount: 1, finalCount: 1, duplicates: 0 })).toEqual({
        kb_recall: state,
      });
    }
  });
});

// F-R3-5 / REQ-020i: an all-fail batch reports every element's error in
// per-input metadata, not only the first.
describe("all-fail batch metadata (REQ-020i)", () => {
  const failed = (provider: string, code: string) =>
    `[ERROR] ${JSON.stringify({
      status: "error",
      provider,
      error: { code, message: `${provider} failed`, remediation: "retry" },
    })}`;

  it("returns one per-input error row for every failed element", () => {
    const merged = mergeItems([
      { query: "alpha", envelope: failed("stub_a", "provider_unavailable") },
      { query: "beta", envelope: failed("stub_b", "rate_limited") },
    ]);
    expect(merged.status).toBe("error");
    const rows = (merged.meta?.per_query ?? []) as Array<{
      query: string;
      status: string;
      error?: { code?: string };
    }>;
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.status)).toEqual(["error", "error"]);
    expect(rows.map((row) => row.error?.code)).toEqual(["provider_unavailable", "rate_limited"]);
    expect(rows.map((row) => row.query)).toEqual(["alpha", "beta"]);
  });
});

// @implements REQ-020i research-groups
// A research compile has no top-level `results`; its grouped payload must ride
// in per-input metadata and must not crash the merge.
describe("research elements in a batch (REQ-020i)", () => {
  const researchEnv = (groups: unknown[]) =>
    `[OK] ${JSON.stringify({ status: "ok", provider: "research", query: "q", groups, meta: { research: true } })}`;
  const group = (variant: string, urls: string[]) => ({
    variant,
    status: "ok",
    results: urls.map((url) => ({ title: url, url, snippet: "s" })),
    pages_read: urls.length,
  });

  it("research element carries groups", () => {
    const merged = mergeItems([
      {
        query: "q",
        envelope: researchEnv([
          group("v1", ["https://a.example/1", "https://a.example/2"]),
          group("v2", ["https://b.example/3"]),
        ]),
      },
    ]) as unknown as {
      status: string;
      results: unknown[];
      meta: {
        per_query: Array<{
          result_count: number;
          groups?: Array<{ variant: string; results: unknown[] }>;
        }>;
      };
    };

    expect(merged.status).toBe("ok");
    expect(merged.results).toEqual([]);
    expect(merged.meta.per_query[0]?.groups?.map((g) => g.variant)).toEqual(["v1", "v2"]);
    expect(merged.meta.per_query[0]?.result_count).toBe(3);
  });

  it("mixed batch keeps research and failure separate", () => {
    const merged = mergeItems([
      { query: "q1", envelope: researchEnv([group("v1", ["https://a.example/1"])]) },
      {
        query: "q2",
        envelope: `[OK] ${JSON.stringify({ status: "ok", provider: "duckduckgo", results: [{ title: "t", url: "https://c.example/2", snippet: "s" }] })}`,
      },
      {
        query: "q3",
        envelope: `[ERROR] ${JSON.stringify({ status: "error", provider: "wiby", error: { code: "provider_unavailable", message: "x" } })}`,
      },
    ]) as unknown as {
      status: string;
      results: Array<{ url: string }>;
      meta: {
        per_query: Array<{ status: string; groups?: unknown[]; error?: { code: string } }>;
      };
    };

    expect(merged.status).toBe("ok");
    expect(merged.results.map((r) => r.url)).toEqual(["https://c.example/2"]);
    expect(merged.meta.per_query.map((row) => row.status)).toEqual(["ok", "ok", "error"]);
    expect(merged.meta.per_query[0]?.groups).toHaveLength(1);
    expect(merged.meta.per_query[2]?.error?.code).toBe("provider_unavailable");
  });
});

// F-R3-26 / REQ-020i: a deep element carries its ranked passages on each
// result, so per-input metadata reports the passage count.
describe("deep batch passage counts (REQ-020i)", () => {
  it("derives passages_returned from result passages", () => {
    const envelope = `[OK] ${JSON.stringify({
      status: "ok",
      provider: "duckduckgo",
      results: [
        {
          title: "t",
          url: "https://a.example/1",
          snippet: "s",
          passages: [
            { text: "p1", score: 0.9, index: 0, start: 0, end: 2 },
            { text: "p2", score: 0.5, index: 1, start: 3, end: 5 },
          ],
        },
      ],
      meta: { query_time_ms: 5 },
    })}`;
    const merged = mergeItems([{ query: "deep query", envelope }]);
    expect(merged.status).toBe("ok");
    const rows = (merged.meta?.per_query ?? []) as Array<{ passages_returned?: number }>;
    expect(rows[0]?.passages_returned).toBe(2);
  });
});

// F-R3-27 / REQ-127: the merged envelope must not inherit one element's
// analysis; the handler recomputes it over the merged set.
describe("merged analysis (REQ-127)", () => {
  it("drops the per-item analysis carried in the first success", () => {
    const ok = (query: string) =>
      `[OK] ${JSON.stringify({
        status: "ok",
        provider: "duckduckgo",
        results: [{ title: query, url: `https://a.example/${query}`, snippet: "s" }],
        meta: { analysis: { topics: [], entities: [], clusters: [], timeline: [] } },
      })}`;
    const merged = mergeItems([
      { query: "alpha", envelope: ok("alpha") },
      { query: "beta", envelope: ok("beta") },
    ]);
    expect(merged.meta?.analysis).toBeUndefined();
  });
});

describe("batch attempt propagation (REQ-020a, REQ-031b)", () => {
  const attempt = (provider: string, outcome: string, extra: Record<string, unknown> = {}) => ({
    provider,
    outcome,
    ...extra,
  });
  const okWithAttempts = (provider: string, url: string, attempts: unknown[]) =>
    `[OK] ${JSON.stringify({
      status: "ok",
      provider,
      results: [{ title: "t", url, snippet: "s" }],
      meta: { attempts },
    })}`;
  const errorWithAttempts = (provider: string, attempts: unknown[]) =>
    `[ERROR] ${JSON.stringify({
      status: "error",
      provider,
      error: {
        code: "all_providers_exhausted",
        message: "exhausted",
        remediation: "retry",
        details: { attempts, exhausted_chain: [provider] },
      },
    })}`;

  it("copies ok attempts per query and strips inherited attempts from top-level meta", () => {
    const merged = mergeItems([
      { query: "q1", envelope: okWithAttempts("stub_a", "https://a.example/1", [attempt("stub_a", "ok", { ms: 12 })]) },
      { query: "q2", envelope: okWithAttempts("stub_a", "https://a.example/2", [attempt("stub_a", "ok", { ms: 30 })]) },
    ]) as unknown as {
      meta: { attempts?: unknown[]; per_query: Array<{ attempts?: unknown[] }> };
    };
    expect(merged.meta.per_query[0]?.attempts).toEqual([attempt("stub_a", "ok", { ms: 12 })]);
    expect(merged.meta.per_query[1]?.attempts).toEqual([attempt("stub_a", "ok", { ms: 30 })]);
    // Identical canonical sequence lifts to the top with every ms omitted.
    expect(merged.meta.attempts).toEqual([attempt("stub_a", "ok")]);
  });

  it("omits top-level attempts when canonical sequences differ or an item errored", () => {
    const differing = mergeItems([
      { query: "q1", envelope: okWithAttempts("stub_a", "https://a.example/1", [attempt("stub_a", "ok")]) },
      { query: "q2", envelope: okWithAttempts("stub_b", "https://b.example/2", [attempt("stub_b", "ok")]) },
    ]) as unknown as { meta: { attempts?: unknown[]; per_query: Array<{ attempts?: unknown[] }> } };
    expect(differing.meta.attempts).toBeUndefined();
    expect(differing.meta.per_query[0]?.attempts).toEqual([attempt("stub_a", "ok")]);
    expect(differing.meta.per_query[1]?.attempts).toEqual([attempt("stub_b", "ok")]);

    const mixed = mergeItems([
      { query: "q1", envelope: okWithAttempts("stub_a", "https://a.example/1", [attempt("stub_a", "ok")]) },
      { query: "q2", envelope: errorWithAttempts("stub_a", [attempt("stub_a", "empty")]) },
    ]) as unknown as {
      meta: { attempts?: unknown[]; per_query: Array<{ attempts?: unknown[]; error?: { details?: { attempts?: unknown[] } } }> };
    };
    expect(mixed.meta.attempts).toBeUndefined();
    expect(mixed.meta.per_query[0]?.attempts).toEqual([attempt("stub_a", "ok")]);
    expect(mixed.meta.per_query[1]?.attempts).toBeUndefined();
    expect(mixed.meta.per_query[1]?.error?.details?.attempts).toEqual([attempt("stub_a", "empty")]);
  });

  it("omits top-level attempts when every ok item has absent or empty attempts", () => {
    const merged = mergeItems([
      { query: "q1", envelope: okWithAttempts("stub_a", "https://a.example/1", []) },
      { query: "q2", envelope: okWithAttempts("stub_a", "https://a.example/2", []) },
    ]) as unknown as { meta: { attempts?: unknown[] } };
    expect(merged.meta.attempts).toBeUndefined();
  });

  it("canonicalizes reason and ignores ms differences", () => {
    const merged = mergeItems([
      {
        query: "q1",
        envelope: okWithAttempts("stub_a", "https://a.example/1", [
          attempt("stub_b", "cancelled", { ms: 3, reason: "hedge_lost" }),
          attempt("stub_a", "ok", { ms: 9 }),
        ]),
      },
      {
        query: "q2",
        envelope: okWithAttempts("stub_a", "https://a.example/2", [
          attempt("stub_b", "cancelled", { ms: 99, reason: "hedge_lost" }),
          attempt("stub_a", "ok", { ms: 4 }),
        ]),
      },
    ]) as unknown as { meta: { attempts?: unknown[] } };
    expect(merged.meta.attempts).toEqual([
      attempt("stub_b", "cancelled", { reason: "hedge_lost" }),
      attempt("stub_a", "ok"),
    ]);
  });

  it("lifts canonical attempts with detail while ignoring ms, query, and claim_index", () => {
    const detailed = [
      { provider: "stub_a", outcome: "cancelled", ms: 5, reason: "hedge_lost", detail: "aborted", query: "q", claim_index: 0 },
      { provider: "stub_b", outcome: "empty", ms: 20, detail: "no hits" },
    ];
    const merged = mergeItems([
      { query: "q1", envelope: okWithAttempts("stub_a", "https://a.example/1", detailed) },
      {
        query: "q2",
        envelope: okWithAttempts(
          "stub_a",
          "https://a.example/2",
          detailed.map((entry) => ({ ...entry, ms: 99, query: "other", claim_index: 3 })),
        ),
      },
    ]) as unknown as {
      meta: { attempts?: unknown[]; per_query: Array<{ attempts?: unknown[] }> };
    };
    expect(merged.meta.attempts).toEqual([
      { provider: "stub_a", outcome: "cancelled", reason: "hedge_lost", detail: "aborted" },
      { provider: "stub_b", outcome: "empty", detail: "no hits" },
    ]);
    const [first] = merged.meta.attempts as Array<Record<string, unknown>>;
    expect(first).not.toHaveProperty("ms");
    expect(first).not.toHaveProperty("query");
    expect(first).not.toHaveProperty("claim_index");
    expect(merged.meta.per_query[0]?.attempts).toEqual(detailed);
  });
});

describe("explicit batch metadata ownership (REQ-020i, REQ-021k)", () => {
  const okMeta = (meta: Record<string, unknown>, url: string) =>
    `[OK] ${JSON.stringify({
      status: "ok",
      provider: "stub_a",
      results: [{ title: "t", url, snippet: "s" }],
      meta,
    })}`;
  const failed = () =>
    `[ERROR] ${JSON.stringify({ status: "error", provider: "stub_b", error: { code: "provider_unavailable", message: "x" } })}`;

  it("never inherits an unknown sentinel key or first-item flags at the top level", () => {
    const merged = mergeItems([
      {
        query: "q1",
        envelope: okMeta(
          { sentinel_leak: "no", analysis: { topics: [] }, no_results: true, deferred_choice: true },
          "https://a.example/1",
        ),
      },
      { query: "q2", envelope: okMeta({}, "https://a.example/2") },
    ]) as unknown as { meta: Record<string, unknown> };
    expect(merged.meta.sentinel_leak).toBeUndefined();
    expect(merged.meta.analysis).toBeUndefined();
    expect(merged.meta.no_results).toBeUndefined();
    expect(merged.meta.deferred_choice).toBeUndefined();
  });

  it("copies task_type and kb_recall per query and lifts only when every item agrees", () => {
    const mixed = mergeItems([
      { query: "q1", envelope: okMeta({ task_type: "general_web", kb_recall: "hit" }, "https://a.example/1") },
      { query: "q2", envelope: okMeta({ task_type: "academic", kb_recall: "miss" }, "https://a.example/2") },
    ]) as unknown as {
      meta: {
        task_type?: string;
        kb_recall?: string;
        per_query: Array<{ task_type?: string; kb_recall?: string }>;
      };
    };
    expect(mixed.meta.per_query.map((row) => row.task_type)).toEqual(["general_web", "academic"]);
    expect(mixed.meta.per_query.map((row) => row.kb_recall)).toEqual(["hit", "miss"]);
    expect(mixed.meta.task_type).toBeUndefined();
    expect(mixed.meta.kb_recall).toBeUndefined();

    const partial = mergeItems([
      { query: "q1", envelope: okMeta({ task_type: "general_web", kb_recall: "hit" }, "https://a.example/1") },
      { query: "q2", envelope: okMeta({}, "https://a.example/2") },
    ]) as unknown as { meta: { task_type?: string; kb_recall?: string } };
    expect(partial.meta.task_type).toBeUndefined();
    expect(partial.meta.kb_recall).toBeUndefined();

    const agreed = mergeItems([
      {
        query: "q1",
        envelope: okMeta(
          { task_type: "general_web", kb_recall: "hit", kb_results: 2, kb_duplicates: 1 },
          "https://a.example/1",
        ),
      },
      {
        query: "q2",
        envelope: okMeta(
          { task_type: "general_web", kb_recall: "hit", kb_results: 2, kb_duplicates: 1 },
          "https://a.example/2",
        ),
      },
    ]) as unknown as {
      meta: {
        task_type?: string;
        kb_recall?: string;
        kb_results?: number;
        kb_duplicates?: number;
        per_query: Array<{ task_type?: string; kb_recall?: string; kb_results?: number; kb_duplicates?: number }>;
      };
    };
    expect(agreed.meta).toMatchObject({
      task_type: "general_web",
      kb_recall: "hit",
      kb_results: 2,
      kb_duplicates: 1,
    });
    expect(agreed.meta.per_query[0]).toMatchObject({
      task_type: "general_web",
      kb_recall: "hit",
      kb_results: 2,
      kb_duplicates: 1,
    });
    expect(agreed.meta.per_query[1]).toMatchObject({
      task_type: "general_web",
      kb_recall: "hit",
      kb_results: 2,
      kb_duplicates: 1,
    });
  });

  it("copies ignored_params and ignored_operators per query and lifts only when all agree", () => {
    const mixed = mergeItems([
      {
        query: "q1",
        envelope: okMeta({ ignored_params: ["region"], ignored_operators: ["site:"] }, "https://a.example/1"),
      },
      {
        query: "q2",
        envelope: okMeta({ ignored_params: ["language"], ignored_operators: ["filetype:"] }, "https://a.example/2"),
      },
    ]) as unknown as {
      meta: {
        ignored_params?: string[];
        ignored_operators?: string[];
        per_query: Array<{ ignored_params?: string[]; ignored_operators?: string[] }>;
      };
    };
    expect(mixed.meta.per_query.map((row) => row.ignored_params)).toEqual([["region"], ["language"]]);
    expect(mixed.meta.per_query.map((row) => row.ignored_operators)).toEqual([["site:"], ["filetype:"]]);
    expect(mixed.meta.ignored_params).toBeUndefined();
    expect(mixed.meta.ignored_operators).toBeUndefined();

    const agreed = mergeItems([
      {
        query: "q1",
        envelope: okMeta({ ignored_params: ["region"], ignored_operators: ["site:"] }, "https://a.example/1"),
      },
      {
        query: "q2",
        envelope: okMeta({ ignored_params: ["region"], ignored_operators: ["site:"] }, "https://a.example/2"),
      },
    ]) as unknown as {
      meta: {
        ignored_params?: string[];
        ignored_operators?: string[];
        per_query: Array<{ ignored_params?: string[]; ignored_operators?: string[] }>;
      };
    };
    expect(agreed.meta.ignored_params).toEqual(["region"]);
    expect(agreed.meta.ignored_operators).toEqual(["site:"]);
    expect(agreed.meta.per_query[0]?.ignored_params).toEqual(["region"]);
    expect(agreed.meta.per_query[1]?.ignored_operators).toEqual(["site:"]);
  });

  it("prevents uniform lifts when a batch mixes ok and error items", () => {
    const merged = mergeItems([
      {
        query: "q1",
        envelope: okMeta(
          {
            task_type: "general_web",
            kb_recall: "hit",
            ignored_params: ["region"],
            ignored_operators: ["site:"],
          },
          "https://a.example/1",
        ),
      },
      { query: "q2", envelope: failed() },
    ]) as unknown as {
      meta: {
        task_type?: string;
        kb_recall?: string;
        ignored_params?: string[];
        ignored_operators?: string[];
        per_query: Array<{ task_type?: string; ignored_params?: string[] }>;
      };
    };
    expect(merged.meta.task_type).toBeUndefined();
    expect(merged.meta.kb_recall).toBeUndefined();
    expect(merged.meta.ignored_params).toBeUndefined();
    expect(merged.meta.ignored_operators).toBeUndefined();
    expect(merged.meta.per_query[0]?.task_type).toBe("general_web");
    expect(merged.meta.per_query[0]?.ignored_params).toEqual(["region"]);
  });
});

// @implements REQ-031 all-empty-explained
describe("batch no-results metadata (REQ-031)", () => {
  const emptyOk = (provider: string, reason?: string) =>
    `[OK] ${JSON.stringify({
      status: "ok",
      provider,
      results: [],
      meta: {
        no_results: true,
        ...(reason ? { no_results_reason: reason } : {}),
      },
    })}`;
  const failed = (provider: string) =>
    `[ERROR] ${JSON.stringify({ status: "error", provider, error: { code: "all_providers_exhausted", message: "x" } })}`;

  it("copies per-query reasons and lifts a shared reason only when every item is empty", () => {
    const merged = mergeItems([
      { query: "q1", envelope: emptyOk("stub_a", "all_providers_empty") },
      { query: "q2", envelope: emptyOk("stub_a", "all_providers_empty") },
    ]) as unknown as {
      meta: { no_results_reason?: string; no_results?: boolean; deferred_choice?: boolean; per_query: Array<{ no_results_reason?: string }> };
    };
    expect(merged.meta.per_query.map((row) => row.no_results_reason)).toEqual([
      "all_providers_empty",
      "all_providers_empty",
    ]);
    expect(merged.meta.no_results_reason).toBe("all_providers_empty");
    // Inherited per-item flags do not leak to the top level.
    expect(merged.meta.no_results).toBeUndefined();
    expect(merged.meta.deferred_choice).toBeUndefined();
  });

  it("omits top-level reason when reasons differ, mixed with results, or with an error", () => {
    const differing = mergeItems([
      { query: "q1", envelope: emptyOk("stub_a", "all_providers_empty") },
      { query: "q2", envelope: emptyOk("stub_a", "filtered_empty") },
    ]) as unknown as { meta: { no_results_reason?: string; per_query: Array<{ no_results_reason?: string }> } };
    expect(differing.meta.no_results_reason).toBeUndefined();
    expect(differing.meta.per_query.map((row) => row.no_results_reason)).toEqual([
      "all_providers_empty",
      "filtered_empty",
    ]);

    const mixed = mergeItems([
      { query: "q1", envelope: emptyOk("stub_a", "all_providers_empty") },
      { query: "q2", envelope: failed("stub_b") },
    ]) as unknown as { meta: { no_results_reason?: string; per_query: Array<{ no_results_reason?: string }> } };
    expect(mixed.meta.no_results_reason).toBeUndefined();
    expect(mixed.meta.per_query[0]?.no_results_reason).toBe("all_providers_empty");

    const withResult = mergeItems([
      { query: "q1", envelope: emptyOk("stub_a", "all_providers_empty") },
      {
        query: "q2",
        envelope: `[OK] ${JSON.stringify({ status: "ok", provider: "stub_a", results: [{ title: "t", url: "https://a.example", snippet: "s" }] })}`,
      },
    ]) as unknown as { meta: { no_results_reason?: string } };
    expect(withResult.meta.no_results_reason).toBeUndefined();
  });

  it("omits a top-level reason when an empty item carries no reason", () => {
    const merged = mergeItems([
      { query: "q1", envelope: emptyOk("stub_a", "all_providers_empty") },
      { query: "q2", envelope: emptyOk("stub_a") },
    ]) as unknown as { meta: { no_results_reason?: string } };
    expect(merged.meta.no_results_reason).toBeUndefined();
  });
});

describe("batch query provenance and provenance-aware ordering (REQ-020i)", () => {
  it("labels each result with its query/index and sorts by its own query relevance", () => {
    const env = (title: string) =>
      `[OK] ${JSON.stringify({ status: "ok", provider: "duckduckgo", results: [{ title, url: `https://example.com/${encodeURIComponent(title)}`, snippet: "s", source_quality: "unknown" }] })}`;
    const merged = mergeItems([
      { query: "quantum computing", envelope: env("Cooking recipes") },
      { query: "gardening tips", envelope: env("Gardening tips for spring") },
    ]) as unknown as { results: Array<{ title: string; query: string; query_index: number }> };
    expect(merged.results[0]?.query).toBe("gardening tips");
    expect(merged.results[0]?.query_index).toBe(1);
    expect(merged.results[0]?.title).toBe("Gardening tips for spring");
  });
});

describe("mergeItems ordering options (REQ-020h/REQ-020i/REQ-021)", () => {
  const envFor = (url: string, title: string, snippet = "") =>
    `[OK] ${JSON.stringify({ status: "ok", provider: "p", results: [{ title, url, snippet }] })}`;

  it("preserves input order for fetch_page batches", () => {
    const merged = mergeItems([
      { query: "https://b.example/2", envelope: envFor("https://b.example/2", "zeta") },
      { query: "https://a.example/1", envelope: envFor("https://a.example/1", "alpha") },
    ], { order: "input" }) as { results: Array<{ url: string }> };
    expect(merged.results.map((r) => r.url)).toEqual(["https://b.example/2", "https://a.example/1"]);
  });

  it("uses the caller's quality weight and quality score", () => {
    const items = [
      { query: "q", envelope: envFor("https://reddit.com/low", "alpha") },
      { query: "q", envelope: envFor("https://reuters.com/high", "beta") },
    ];
    const qualityScore = (row: { url?: string }) => (row.url?.includes("reddit") ? -1 : 0);
    const zero = mergeItems(items, { order: "query-relevance", qualityWeight: 0, qualityScore }) as { results: Array<{ url: string }> };
    expect(zero.results.map((r) => r.url)).toEqual(["https://reddit.com/low", "https://reuters.com/high"]);
    const weighted = mergeItems(items, { order: "query-relevance", qualityWeight: 0.35, qualityScore }) as { results: Array<{ url: string }> };
    expect(weighted.results.map((r) => r.url)).toEqual(["https://reuters.com/high", "https://reddit.com/low"]);
  });

  it("scores each query group with its own relevance and sorts globally", () => {
    const items = [
      { query: "first query", envelope: envFor("https://a.example/1", "alpha") },
      { query: "second query", envelope: envFor("https://b.example/2", "beta") },
    ];
    const seen: Array<{ query: string; texts: string[] }> = [];
    const relevanceScores = (query: string, texts: string[]) => {
      seen.push({ query, texts });
      return query === "first query" ? [0.1] : [0.9];
    };
    const merged = mergeItems(items, { order: "query-relevance", qualityWeight: 0, relevanceScores }) as {
      results: Array<{ url: string; query?: string; query_index?: number }>;
    };
    expect(seen.map((entry) => entry.query).sort()).toEqual(["first query", "second query"]);
    expect(merged.results.map((r) => r.url)).toEqual(["https://b.example/2", "https://a.example/1"]);
    expect(merged.results.map((r) => r.query)).toEqual(["second query", "first query"]);
    expect(merged.results.map((r) => r.query_index)).toEqual([1, 0]);
  });
});
