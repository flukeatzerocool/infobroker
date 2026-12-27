// @implements REQ-010 REQ-042 REQ-043 REQ-037 REQ-015 REQ-040 REQ-067 REQ-105 REQ-113
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from "node:fs";
import { testTmpDir } from "./lib/test-tmp.js";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Config } from "./types.js";
import { validateConfig, providerUnusableReason } from "./config.js";
import { VALIDATION_SECTIONS } from "./config-validation.js";
import { markKeyRejected, resetKeyPoolStateForTests } from "./key-pool.js";

const BASE: Config = {
  providers: {
    duckduckgo: {
      tier: "builtin",
      capabilities: ["web_search"],
      rate_limit: { per_second: 0.33 },
      enabled: true,
      priority: 10,
    },
    searxng: {
      tier: "self_hosted_http",
      capabilities: ["web_search"],
      rate_limit: {},
      enabled: false,
      priority: 40,
    },
  },
  dispatch: { general_web: ["duckduckgo"], privacy_critical: ["duckduckgo"] },
  corroboration: { max_iterations: 5, max_http_calls: 30, confidence_threshold: 0.8, first_pass_max_results: 10, first_pass_max_providers: 5, similarity_threshold: 0.3 },
  output: { max_chars: 50000, latency_window_size: 100, fallback_depth: 3, max_redirect_hops: 5 },
  kb: {
    storage_path: "~/.local/share/infobroker/knowledge-base",
    embedding_model: "signed-hash-tfidf",
    chunk_size: 512,
    chunk_overlap: 64,
    auto_index: true,
    default_collection: "default",
    max_results: 50,
    freshness: {
      tiers: { stable: { decay_hours: 720, expiry_hours: 0 } },
      auto_classify: true,
      default_tier: "stable",
    },

    maintenance_interval_minutes: 60,
    kb_first_relevance_threshold: 0.3,
    kb_first_confidence_threshold: 0.5,
  },
};

async function loadWithOverlay(base: Config, overlay: unknown): Promise<Config> {
  const dir = testTmpDir("ib-cfg-");
  const basePath = join(dir, "config.json");
  const overlayPath = join(dir, "config.local.json");
  writeFileSync(basePath, JSON.stringify(base));
  writeFileSync(overlayPath, JSON.stringify(overlay));
  process.env["INFOBROKER_CONFIG"] = basePath;
  process.env["INFOBROKER_CONFIG_LOCAL"] = overlayPath;
  vi.resetModules();
  // The finally block is the point: `reloadConfig()` throws for the rejection
  // cases, and an inline removal after the call leaked a root per throw.
  try {
    return (await import("./config.js")).reloadConfig();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("configuration overlay", () => {
  beforeEach(() => {
    delete process.env["INFOBROKER_CONFIG"];
    delete process.env["INFOBROKER_CONFIG_LOCAL"];
  });

  it("merges user values over shipped defaults, user precedence wins", async () => {
    const cfg = await loadWithOverlay(BASE, {
      providers: { duckduckgo: { priority: 99 } },
    });
    expect(cfg.providers.duckduckgo.priority).toBe(99);
    expect(cfg.providers.duckduckgo.enabled).toBe(true);
    expect(cfg.providers.searxng.enabled).toBe(false);
  });

  it("replaces provider objects wholesale for a disabled provider", async () => {
    const cfg = await loadWithOverlay(BASE, {
      providers: { searxng: { enabled: true, tier: "self_hosted_http", capabilities: ["web_search"], rate_limit: {}, priority: 50 } },
    });
    expect(cfg.providers.searxng.enabled).toBe(true);
    expect(cfg.providers.searxng.priority).toBe(50);
  });

  it("applies defaults.retry_on_timeout to providers that omit it", async () => {
    const base = {
      ...BASE,
      defaults: { timeout: 1000, retry_count: 2, retry_backoff_ms: 10, retry_on_timeout: false },
    };
    const cfg = await loadWithOverlay(base, { providers: { duckduckgo: { priority: 11 } } });
    expect(cfg.providers.duckduckgo.retry_on_timeout).toBe(false);
    const enabled = await loadWithOverlay(base, {
      providers: { duckduckgo: { retry_on_timeout: true } },
    });
    expect(enabled.providers.duckduckgo.retry_on_timeout).toBe(true);
  });

  it("binds the configured circuit jitter on reload (REQ-038a)", async () => {
    const dir = testTmpDir("ib-cfg-");
    const basePath = join(dir, "config.json");
    const overlayPath = join(dir, "config.local.json");
    writeFileSync(basePath, JSON.stringify(BASE));
    writeFileSync(
      overlayPath,
      JSON.stringify({
        output: {
          ...BASE.output,
          circuit: {
            rate_limit_bench_ms: [1000, 2000, 3000],
            auth_bench_ms: [4000, 5000, 6000],
            server_after_failures: 2,
            server_bench_ms: 500,
            parse_bench_ms: 600,
            jitter_ratio: 0.2,
          },
        },
      }),
    );
    process.env["INFOBROKER_CONFIG"] = basePath;
    process.env["INFOBROKER_CONFIG_LOCAL"] = overlayPath;
    vi.resetModules();
    try {
      const configModule = await import("./config.js");
      const cooldownModule = await import("./cooldown.js");
      const cfg = configModule.reloadConfig();
      expect(cfg.output.circuit?.jitter_ratio).toBe(0.2);
      expect(cooldownModule.circuitJitterRatio()).toBe(0.2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("replaces arrays in dispatch rather than merging", async () => {
    const cfg = await loadWithOverlay(BASE, {
      dispatch: { general_web: ["searxng", "duckduckgo"] },
    });
    expect(cfg.dispatch.general_web).toEqual(["searxng", "duckduckgo"]);
  });

  it("warns when a user overlay replaces a non-empty shipped array", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await loadWithOverlay(BASE, {
      dispatch: { general_web: ["searxng"] },
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('"dispatch.general_web"')
    );
    warn.mockRestore();
  });

  it("rejects a null dispatch instead of crashing during validation", async () => {
    await expect(loadWithOverlay(BASE, { dispatch: null })).rejects.toThrow(
      /dispatch must be an object of task-type arrays/
    );
  });

  it("rejects an array dispatch", async () => {
    await expect(loadWithOverlay(BASE, { dispatch: [] })).rejects.toThrow(
      /dispatch must be an object of task-type arrays/
    );
  });

  it("rejects a non-array dispatch chain", async () => {
    await expect(
      loadWithOverlay(BASE, { dispatch: { general_web: "duckduckgo" } })
    ).rejects.toThrow(/dispatch\.general_web must be an array of provider slugs/);
  });

  it("preserves nested KB defaults not overridden", async () => {
    const cfg = await loadWithOverlay(BASE, {
      kb: { storage_path: "/custom/kb" },
    });
    expect(cfg.kb?.storage_path).toBe("/custom/kb");
    expect(cfg.kb?.chunk_size).toBe(512);
  });

  it("operates on shipped defaults alone when no user layer present", async () => {
    const dir = testTmpDir("ib-cfg-");
    const basePath = join(dir, "config.json");
    writeFileSync(basePath, JSON.stringify(BASE));
    process.env["INFOBROKER_CONFIG"] = basePath;
    process.env["INFOBROKER_CONFIG_LOCAL"] = join(dir, "config.local.json");
    vi.resetModules();
    const mod = await import("./config.js");
    const cfg = mod.loadConfig();
    rmSync(dir, { recursive: true, force: true });
    expect(cfg.providers.duckduckgo.priority).toBe(10);
  });

  it("rejects a generic_http provider missing endpoint/query_param", async () => {
    await expect(
      loadWithOverlay(BASE, {
        providers: {
          my_search: { tier: "generic_http", capabilities: ["web_search"], rate_limit: {}, enabled: true, priority: 20 },
        },
      })
    ).rejects.toThrow(/endpoint/);
  });

  it("rejects a generic_http provider with an invalid endpoint URL", async () => {
    await expect(
      loadWithOverlay(BASE, {
        providers: {
          my_search: {
            tier: "generic_http", capabilities: ["web_search"], rate_limit: {}, enabled: true, priority: 20,
            endpoint: "ftp://bad.example.com", query_param: "q",
          },
        },
      })
    ).rejects.toThrow(/endpoint/);
  });

  it("rejects generic-only fields on a non-generic provider", async () => {
    await expect(
      loadWithOverlay(BASE, {
        providers: { duckduckgo: { endpoint: "https://x.example.com" } },
      })
    ).rejects.toThrow(/only valid for generic_http/);
  });

  it("accepts a valid generic_http provider configuration", async () => {
    const cfg = await loadWithOverlay(BASE, {
      providers: {
        my_search: {
          tier: "generic_http", capabilities: ["web_search"], rate_limit: {}, enabled: true, priority: 20,
          endpoint: "https://api.example.com/search", query_param: "q", results_path: "data.items",
          health_endpoint: "https://api.example.com/health",
          field_map: {
            title: "name", url: "link", snippet: "summary",
            authors: "author_names", doi: "doi", venue: "journal",
            abstract: "abstract", citation_count: "citations",
          },
        },
      },
    });
    expect(cfg.providers.my_search.endpoint).toBe("https://api.example.com/search");
  });

  it("rejects a generic_http provider that collides with a built-in slug", async () => {
    await expect(
      loadWithOverlay(BASE, {
        providers: {
          duckduckgo: {
            tier: "generic_http", capabilities: ["web_search"], rate_limit: {}, enabled: true, priority: 20,
            endpoint: "https://api.example.com/search", query_param: "q",
          },
        },
      })
    ).rejects.toThrow(/already a built-in provider/);
  });

  it("rejects an unknown provider key", async () => {
    await expect(
      loadWithOverlay(BASE, {
        providers: {
          my_search: {
            tier: "generic_http", capabilities: ["web_search"], rate_limit: {}, enabled: true, priority: 20,
            endpoint: "https://api.example.com/search", query_param: "q", result_path: "data.items",
          },
        },
      })
    ).rejects.toThrow(/unknown key "result_path"/);
  });

  it("rejects a generic_http capability the shared implementation cannot honor", async () => {
    await expect(
      loadWithOverlay(BASE, {
        providers: {
          my_search: {
            tier: "generic_http", capabilities: ["web_search", "suggest"], rate_limit: {}, enabled: true, priority: 20,
            endpoint: "https://api.example.com/search", query_param: "q",
          },
        },
      })
    ).rejects.toThrow(/does not implement capability "suggest"/);
  });

  it("rejects an invalid health_endpoint", async () => {
    await expect(
      loadWithOverlay(BASE, {
        providers: {
          my_search: {
            tier: "generic_http", capabilities: ["web_search"], rate_limit: {}, enabled: true, priority: 20,
            endpoint: "https://api.example.com/search", query_param: "q", health_endpoint: "ftp://bad",
          },
        },
      })
    ).rejects.toThrow(/health_endpoint/);
  });

  it("accepts auth_header and auth_scheme on a generic_http provider", async () => {
    const cfg = await loadWithOverlay(BASE, {
      providers: {
        my_search: {
          tier: "generic_http", capabilities: ["web_search"], rate_limit: {}, enabled: true, priority: 20,
          endpoint: "https://api.example.com/search", query_param: "q",
          auth_env: "INFOBROKER_MYSEARCH_API_KEY", auth_header: "X-API-Key", auth_scheme: "",
        },
      },
    });
    expect(cfg.providers.my_search.auth_header).toBe("X-API-Key");
    expect(cfg.providers.my_search.auth_scheme).toBe("");
  });

  it("rejects an invalid auth_header name", async () => {
    await expect(
      loadWithOverlay(BASE, {
        providers: {
          my_search: {
            tier: "generic_http", capabilities: ["web_search"], rate_limit: {}, enabled: true, priority: 20,
            endpoint: "https://api.example.com/search", query_param: "q", auth_header: "Bad Header",
          },
        },
      })
    ).rejects.toThrow(/auth_header/);
  });

  it("rejects an auth_scheme with a control character", async () => {
    await expect(
      loadWithOverlay(BASE, {
        providers: {
          my_search: {
            tier: "generic_http", capabilities: ["web_search"], rate_limit: {}, enabled: true, priority: 20,
            endpoint: "https://api.example.com/search", query_param: "q", auth_scheme: "Bearer\nX-Injected: 1",
          },
        },
      })
    ).rejects.toThrow(/auth_scheme/);
  });

  it("rejects auth_header on a non-generic provider", async () => {
    await expect(
      loadWithOverlay(BASE, {
        providers: { duckduckgo: { auth_header: "X-API-Key" } },
      })
    ).rejects.toThrow(/only valid for generic_http/);
  });

  it("rejects health_endpoint on a non-generic provider", async () => {
    await expect(
      loadWithOverlay(BASE, {
        providers: { duckduckgo: { health_endpoint: "https://api.example.com/health" } },
      })
    ).rejects.toThrow(/only valid for generic_http/);
  });

  it("appends providers to a dispatch chain without replacing it", async () => {
    const cfg = await loadWithOverlay(BASE, {
      dispatch_append: { general_web: ["searxng", "duckduckgo"] },
    });
    expect(cfg.dispatch.general_web).toEqual(["duckduckgo", "searxng"]);
  });

  it("rejects a dispatch_append for an undeclared task type", async () => {
    await expect(
      loadWithOverlay(BASE, { dispatch_append: { no_such_task: ["duckduckgo"] } })
    ).rejects.toThrow(/does not match a declared dispatch chain/);
  });

  it("rejects a dispatch_append referencing an undeclared provider", async () => {
    await expect(
      loadWithOverlay(BASE, { dispatch_append: { general_web: ["ghost_provider"] } })
    ).rejects.toThrow(/undeclared provider "ghost_provider"/);
  });

  it("rejects a non-positive fallback_depth", async () => {
    await expect(
      loadWithOverlay(BASE, { output: { fallback_depth: 0 } })
    ).rejects.toThrow(/fallback_depth/);
  });

  it("rejects a non-positive max_redirect_hops", async () => {
    await expect(
      loadWithOverlay(BASE, { output: { max_redirect_hops: -1 } })
    ).rejects.toThrow(/max_redirect_hops/);
  });

  it("honors a configured fallback_depth and max_redirect_hops", async () => {
    const cfg = await loadWithOverlay(BASE, { output: { fallback_depth: 2, max_redirect_hops: 9 } });
    expect(cfg.output.fallback_depth).toBe(2);
    expect(cfg.output.max_redirect_hops).toBe(9);
  });

  it("rejects a negative per-provider degraded_latency_ms", async () => {
    await expect(
      loadWithOverlay(BASE, { providers: { duckduckgo: { degraded_latency_ms: -1 } } })
    ).rejects.toThrow(/degraded_latency_ms/);
  });

  it("rejects a negative output degraded_latency_ms", async () => {
    await expect(
      loadWithOverlay(BASE, { output: { degraded_latency_ms: -1 } })
    ).rejects.toThrow(/degraded_latency_ms/);
  });

  it("rejects a non-boolean output hedge_enabled", async () => {
    await expect(
      loadWithOverlay(BASE, { output: { hedge_enabled: "yes" } })
    ).rejects.toThrow(/hedge_enabled/);
  });

  it("rejects a negative output hedge_min_delay_ms", async () => {
    await expect(
      loadWithOverlay(BASE, { output: { hedge_min_delay_ms: -1 } })
    ).rejects.toThrow(/hedge_min_delay_ms/);
  });

  it("rejects an output hedge_max_delay_ms below hedge_min_delay_ms", async () => {
    await expect(
      loadWithOverlay(BASE, { output: { hedge_min_delay_ms: 1000, hedge_max_delay_ms: 500 } })
    ).rejects.toThrow(/hedge_max_delay_ms/);
  });

  it("rejects a negative output hedge_grace_ms", async () => {
    await expect(
      loadWithOverlay(BASE, { output: { hedge_grace_ms: -1 } })
    ).rejects.toThrow(/hedge_grace_ms/);
  });

  it("honors configured hedge fields", async () => {
    const cfg = await loadWithOverlay(BASE, { output: { hedge_min_delay_ms: 100, hedge_max_delay_ms: 900, hedge_grace_ms: 250 } });
    expect(cfg.output.hedge_min_delay_ms).toBe(100);
    expect(cfg.output.hedge_max_delay_ms).toBe(900);
    expect(cfg.output.hedge_grace_ms).toBe(250);
  });

  it("rejects a non-boolean provider resells flag", async () => {
    await expect(
      loadWithOverlay(BASE, { providers: { duckduckgo: { resells: "yes" } } })
    ).rejects.toThrow(/resells/);
  });

  it("rejects a non-boolean corroboration.kb_recall", async () => {
    await expect(
      loadWithOverlay(BASE, { corroboration: { kb_recall: "yes" } })
    ).rejects.toThrow(/kb_recall/);
  });

  it("accepts corroboration.kb_recall", async () => {
    const cfg = await loadWithOverlay(BASE, { corroboration: { kb_recall: false } });
    expect(cfg.corroboration.kb_recall).toBe(false);
  });

  it("rejects a non-positive corroboration.first_pass_max_providers", async () => {
    await expect(
      loadWithOverlay(BASE, { corroboration: { first_pass_max_providers: 0 } })
    ).rejects.toThrow(/first_pass_max_providers/);
  });

  it("accepts corroboration.first_pass_max_providers", async () => {
    const cfg = await loadWithOverlay(BASE, { corroboration: { first_pass_max_providers: 7 } });
    expect(cfg.corroboration.first_pass_max_providers).toBe(7);
  });

  it("accepts per-provider degraded_latency_ms and resells", async () => {
    const cfg = await loadWithOverlay(BASE, {
      providers: { duckduckgo: { degraded_latency_ms: 1500, resells: true } },
    });
    expect(cfg.providers.duckduckgo.degraded_latency_ms).toBe(1500);
    expect(cfg.providers.duckduckgo.resells).toBe(true);
  });

  it("accepts provider languages declarations (REQ-128)", async () => {
    const cfg = await loadWithOverlay(BASE, {
      providers: { duckduckgo: { languages: ["en", "de"] }, searxng: { languages: "*" } },
    });
    expect(cfg.providers.duckduckgo.languages).toEqual(["en", "de"]);
    expect(cfg.providers.searxng.languages).toBe("*");
  });

  it("rejects a malformed provider languages declaration (REQ-128)", async () => {
    await expect(
      loadWithOverlay(BASE, { providers: { duckduckgo: { languages: [42] } } })
    ).rejects.toThrow(/languages/);
  });

  it("accepts and validates the analysis block (REQ-127)", async () => {
    const cfg = await loadWithOverlay(BASE, {
      analysis: { max_topics: 5, cluster_threshold: 0.6, min_cluster_size: 3, timeline: false },
    });
    expect(cfg.analysis?.max_topics).toBe(5);
    expect(cfg.analysis?.timeline).toBe(false);
  });

  it("rejects an out-of-range analysis cluster threshold (REQ-127)", async () => {
    await expect(
      loadWithOverlay(BASE, { analysis: { cluster_threshold: 1.5 } })
    ).rejects.toThrow(/cluster_threshold/);
  });

  it("accepts and validates a provider privacy override (REQ-129)", async () => {
    const cfg = await loadWithOverlay(BASE, {
      providers: { searxng: { privacy: { query_forwarding: "third_party", retains_query: false, notes: "upstream" } } },
    });
    expect(cfg.providers.searxng.privacy?.query_forwarding).toBe("third_party");
    expect(cfg.providers.searxng.privacy?.retains_query).toBe(false);
  });

  it("rejects an invalid provider privacy forwarding value (REQ-129)", async () => {
    await expect(
      loadWithOverlay(BASE, { providers: { searxng: { privacy: { query_forwarding: "elsewhere" } } } })
    ).rejects.toThrow(/query_forwarding/);
  });

  it("rejects a non-numeric rate_limit value (REQ-037)", async () => {
    await expect(
      loadWithOverlay(BASE, { providers: { duckduckgo: { rate_limit: { per_second: "fast" } } } })
    ).rejects.toThrow(/rate_limit\.per_second/);
  });

  it("validates per_minute and max_concurrency bounds (REQ-030, REQ-037)", async () => {
    await expect(
      loadWithOverlay(BASE, { providers: { duckduckgo: { rate_limit: { per_minute: -1 } } } })
    ).rejects.toThrow(/rate_limit\.per_minute/);
    await expect(
      loadWithOverlay(BASE, { providers: { duckduckgo: { rate_limit: { per_minute: 1.5 } } } })
    ).rejects.toThrow(/rate_limit\.per_minute/);
    await expect(
      loadWithOverlay(BASE, { providers: { duckduckgo: { rate_limit: { max_concurrency: 0 } } } })
    ).rejects.toThrow(/rate_limit\.max_concurrency/);
    await expect(
      loadWithOverlay(BASE, { providers: { duckduckgo: { rate_limit: { max_concurrency: 1.5 } } } })
    ).rejects.toThrow(/rate_limit\.max_concurrency/);
    const ok = await loadWithOverlay(BASE, { providers: { duckduckgo: { rate_limit: { per_minute: 6, max_concurrency: 1 } } } });
    expect(ok.providers.duckduckgo.rate_limit).toMatchObject({ per_minute: 6, max_concurrency: 1 });
  });

  it("rejects a non-object rate_limit (REQ-037)", async () => {
    await expect(
      loadWithOverlay(BASE, { providers: { duckduckgo: { rate_limit: 5 } } })
    ).rejects.toThrow(/rate_limit must be an object/);
  });

  it("rejects a negative rate_limit value (REQ-037)", async () => {
    await expect(
      loadWithOverlay(BASE, { providers: { duckduckgo: { rate_limit: { per_day: -1 } } } })
    ).rejects.toThrow(/rate_limit\.per_day/);
  });

  it("rejects a non-positive deep.max_pages", async () => {
    await expect(
      loadWithOverlay(BASE, { deep: { max_pages: 0, max_total_pages: 8, concurrency: 4 } })
    ).rejects.toThrow(/deep.max_pages/);
  });

  it("rejects an out-of-range deep.early_exit_score", async () => {
    await expect(
      loadWithOverlay(BASE, { deep: { max_pages: 3, max_total_pages: 8, concurrency: 4, early_exit_score: 1.5 } })
    ).rejects.toThrow(/deep.early_exit_score/);
  });

  it("accepts a valid deep block", async () => {
    const cfg = await loadWithOverlay(BASE, {
      deep: { max_pages: 4, max_total_pages: 10, concurrency: 3, early_exit_score: 0.5, max_ms: 5000, detect_date: true },
    });
    expect(cfg.deep?.max_pages).toBe(4);
    expect(cfg.deep?.early_exit_score).toBe(0.5);
  });

  it("rejects a non-positive config_version", async () => {
    await expect(
      loadWithOverlay(BASE, { config_version: 0 })
    ).rejects.toThrow(/config_version/);
  });

  it("rejects a config_version newer than this server supports", async () => {
    await expect(
      loadWithOverlay(BASE, { config_version: 999 })
    ).rejects.toThrow(/newer/);
  });

  it("accepts the current config_version", async () => {
    const cfg = await loadWithOverlay(BASE, { config_version: 2 });
    expect(cfg.config_version).toBe(2);
  });

  it("warns about unrecognized user-layer keys without modifying them", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await loadWithOverlay(BASE, { frobnicate: true });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("drift"));
    warn.mockRestore();
  });

  it("names an obsolete user-layer key in the startup warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await loadWithOverlay(BASE, { kb: { store_backend: "json" } });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('obsolete key "kb.store_backend"'));
    warn.mockRestore();
  });

  it("loads an existing config_version 2 layer without newly added optional keys unchanged", async () => {
    const dir = testTmpDir("ib-cfg-v2-compat-");
    const basePath = join(dir, "config.json");
    const overlayPath = join(dir, "config.local.json");
    const overlay = JSON.stringify({ config_version: 2, output: { hedge_enabled: false } });
    writeFileSync(basePath, JSON.stringify(BASE));
    writeFileSync(overlayPath, overlay);
    process.env["INFOBROKER_CONFIG"] = basePath;
    process.env["INFOBROKER_CONFIG_LOCAL"] = overlayPath;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      vi.resetModules();
      const mod = await import("./config.js");
      const cfg = mod.loadConfig();
      expect(cfg.config_version).toBe(2);
      expect(cfg.output.hedge_enabled).toBe(false);
      expect(cfg.output.hedge_min_delay_ms).toBeUndefined();
      expect(cfg.providers.duckduckgo.rate_limit).toEqual({ per_second: 0.33 });
      expect(readFileSync(overlayPath, "utf-8")).toBe(overlay);
      expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("drift detected"));
    } finally {
      warn.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("loads old config_version 1 and 2 layers with legacy keys without rewriting the layer", async () => {
    for (const version of [1, 2]) {
      const dir = testTmpDir("ib-cfg-legacy-");
      const basePath = join(dir, "config.json");
      const overlayPath = join(dir, "config.local.json");
      const overlay = JSON.stringify({ config_version: version, kb: { store_backend: "json", expiry: { stable: 720 } } });
      writeFileSync(basePath, JSON.stringify(BASE));
      writeFileSync(overlayPath, overlay);
      process.env["INFOBROKER_CONFIG"] = basePath;
      process.env["INFOBROKER_CONFIG_LOCAL"] = overlayPath;
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        vi.resetModules();
        const mod = await import("./config.js");
        const cfg = mod.loadConfig();
        expect(cfg.kb?.chunk_size).toBe(512);
        expect(readFileSync(overlayPath, "utf-8")).toBe(overlay);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('obsolete key "kb.store_backend"'));
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('deprecated "kb.expiry"'));
      } finally {
        warn.mockRestore();
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("migrates an outdated user layer to the current schema with a recoverable backup", async () => {
    const dir = testTmpDir("ib-cfg-");
    const basePath = join(dir, "config.json");
    const overlayPath = join(dir, "config.local.json");
    writeFileSync(basePath, JSON.stringify({ ...BASE, config_version: 2 }));
    writeFileSync(overlayPath, JSON.stringify({}));
    process.env["INFOBROKER_CONFIG"] = basePath;
    process.env["INFOBROKER_CONFIG_LOCAL"] = overlayPath;
    vi.resetModules();
    const mod = await import("./config.js");
    mod.loadConfig();

    const result = mod.migrateUserConfigLayer();
    expect(result).not.toBeNull();
    expect(result!.changes.length).toBeGreaterThan(0);
    expect(result!.backup).toBeTruthy();
    expect(existsSync(result!.backup!)).toBe(true);
    const written = JSON.parse(readFileSync(overlayPath, "utf-8")) as { config_version?: number };
    expect(written.config_version).toBe(2);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("startup config recovery and automatic migration (REQ-105, REQ-113)", () => {
  let dir: string;
  let basePath: string;
  let overlayPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ib-cfg-recover-"));
    basePath = join(dir, "config.json");
    overlayPath = join(dir, "config.local.json");
    writeFileSync(basePath, JSON.stringify(BASE));
    process.env["INFOBROKER_CONFIG"] = basePath;
    process.env["INFOBROKER_CONFIG_LOCAL"] = overlayPath;
    vi.resetModules();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    delete process.env["INFOBROKER_CONFIG"];
    delete process.env["INFOBROKER_CONFIG_LOCAL"];
    vi.resetModules();
  });

  it("starts on a safe fallback when the user layer is invalid, without writing it", async () => {
    const overlay = JSON.stringify({ output: { fallback_depth: 0 } });
    writeFileSync(overlayPath, overlay);
    const mod = await import("./config.js");
    const cfg = mod.loadConfig();
    expect(cfg.output.max_chars).toBe(50000);
    expect(mod.getStartupConfigIssue()?.code).toBe("invalid_merged_user_layer");
    expect(readFileSync(overlayPath, "utf-8")).toBe(overlay);
  });

  it("starts on a safe fallback when the user layer nulls providers", async () => {
    const overlay = JSON.stringify({ providers: null });
    writeFileSync(overlayPath, overlay);
    const mod = await import("./config.js");
    let cfg: Awaited<ReturnType<typeof mod.loadConfig>> | undefined;
    expect(() => {
      cfg = mod.loadConfig();
    }).not.toThrow();
    expect(cfg?.output.max_chars).toBe(50000);
    expect(mod.getStartupConfigIssue()?.code).toBe("invalid_merged_user_layer");
    expect(mod.getStartupConfigIssue()?.message).toMatch(/providers/);
    expect(readFileSync(overlayPath, "utf-8")).toBe(overlay);
  });

  it("starts on a safe fallback when the user layer is not valid JSON", async () => {
    const overlay = "{ not json";
    writeFileSync(overlayPath, overlay);
    const mod = await import("./config.js");
    const cfg = mod.loadConfig();
    expect(cfg.output.max_chars).toBe(50000);
    expect(mod.getStartupConfigIssue()?.code).toBe("invalid_user_json");
    expect(readFileSync(overlayPath, "utf-8")).toBe(overlay);
  });

  it("still rejects an invalid user layer on an explicit reload", async () => {
    writeFileSync(overlayPath, JSON.stringify({ state: { update_check: "yes" } }));
    const mod = await import("./config.js");
    mod.loadConfig();
    expect(() => mod.reloadConfig()).toThrow(/update_check/);
  });

  it("falls back on an oversized chunk_overlap and names the file in remediation", async () => {
    const overlay = JSON.stringify({ kb: { chunk_size: 1000, chunk_overlap: 600 } });
    writeFileSync(overlayPath, overlay);
    const mod = await import("./config.js");
    const cfg = mod.loadConfig();
    expect(cfg.kb?.chunk_overlap).toBe(64);
    const issue = mod.getStartupConfigIssue();
    expect(issue?.code).toBe("invalid_merged_user_layer");
    expect(issue?.message).toMatch(new RegExp("chunk_overlap"));
    expect(issue?.remediation).toContain(overlayPath);
    expect(readFileSync(overlayPath, "utf-8")).toBe(overlay);
  });

  it("preserves stricter safety settings from an otherwise invalid user layer and reports the fallback", async () => {
    const overlay = JSON.stringify({
      output: { fallback_depth: 0 },
      content_policy: { mode: "block", threshold: 0.05, patterns: { custom: ["forbidden phrase"] } },
      source_quality: { blocklist: ["user.example"] },
      fetch: { allow_private_urls: true },
    });
    writeFileSync(overlayPath, overlay);
    const mod = await import("./config.js");
    const cfg = mod.loadConfig();
    expect(cfg.output.max_chars).toBe(50000);
    expect(cfg.content_policy?.mode).toBe("block");
    expect(cfg.content_policy?.threshold).toBe(0.05);
    expect(cfg.content_policy?.patterns?.custom).toEqual(["forbidden phrase"]);
    expect(cfg.source_quality?.blocklist).toContain("user.example");
    expect(cfg.fetch?.allow_private_urls).not.toBe(true);
    const issue = mod.getStartupConfigIssue();
    expect(issue?.code).toBe("invalid_merged_user_layer");
    expect(issue?.preserved_safety_keys).toContain("content_policy.mode");
    expect(issue?.preserved_safety_keys).toContain("content_policy.threshold");
    expect(issue?.preserved_safety_keys).toContain("source_quality.blocklist");
    expect(issue?.remediation).toMatch(/safe fallback/);
    expect(readFileSync(overlayPath, "utf-8")).toBe(overlay);
  });

  it("ignores malformed safety values and keeps prior config active on reload", async () => {
    writeFileSync(overlayPath, JSON.stringify({ output: { max_chars: 42000 }, content_policy: { mode: "block" } }));
    const mod = await import("./config.js");
    const first = mod.loadConfig();
    expect(first.content_policy?.mode).toBe("block");
    writeFileSync(
      overlayPath,
      JSON.stringify({ output: { fallback_depth: 0 }, content_policy: { mode: ["bad"] }, fetch: { allow_private_urls: true } })
    );
    expect(() => mod.reloadConfig()).toThrow();
    expect(mod.getConfig().content_policy?.mode).toBe("block");
  });

  it("auto-migrates the user layer when enabled", async () => {
    writeFileSync(overlayPath, JSON.stringify({ config_version: 0, state: { auto_migrate_config: true } }));
    const mod = await import("./config.js");
    mod.loadConfig();
    const migration = mod.getStartupMigration();
    expect(migration).not.toBeNull();
    expect(migration!.backup).toBeTruthy();
    expect(existsSync(migration!.backup!)).toBe(true);
    const written = JSON.parse(readFileSync(overlayPath, "utf-8")) as { config_version?: number; state?: { auto_migrate_config?: boolean } };
    expect(written.config_version).toBe(2);
    expect(written.state?.auto_migrate_config).toBe(true);
  });

  it("does not write an auto-migration that would still be invalid", async () => {
    const overlay = JSON.stringify({ config_version: 0, state: { auto_migrate_config: true }, output: { fallback_depth: 0 } });
    writeFileSync(overlayPath, overlay);
    const mod = await import("./config.js");
    mod.loadConfig();
    expect(mod.getStartupMigration()).toBeNull();
    expect(mod.getStartupConfigIssue()?.code).toBe("auto_migration_invalid");
    expect(readFileSync(overlayPath, "utf-8")).toBe(overlay);
  });
});

function setAt(target: unknown, path: string, value: unknown): void {
  const parts = path.split(".");
  let cur = target as Record<string, unknown>;
  for (let i = 0; i < parts.length - 1; i++) {
    const next = cur[parts[i]];
    if (typeof next !== "object" || next === null || Array.isArray(next)) {
      cur[parts[i]] = {};
    }
    cur = cur[parts[i]] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]] = value;
}

// One path per numeric validation branch. Adding a numeric config field without
// a row here leaves a non-finite hole the validator cannot catch.
const NUMERIC_BRANCHES = [
  "providers.duckduckgo.priority",
  "providers.duckduckgo.rate_limit.per_second",
  "providers.duckduckgo.timeout",
  "providers.duckduckgo.retry_count",
  "providers.duckduckgo.retry_backoff_ms",
  "providers.duckduckgo.degraded_latency_ms",
  "providers.duckduckgo.rate_limit.jitter_ms",
  "defaults.timeout",
  "defaults.retry_count",
  "defaults.retry_backoff_ms",
  "corroboration.max_iterations",
  "corroboration.max_http_calls",
  "corroboration.confidence_threshold",
  "corroboration.first_pass_max_results",
  "corroboration.max_kb_recall_sources",
  "corroboration.first_pass_max_providers",
  "corroboration.similarity_threshold",
  "corroboration.family_similarity_threshold",
  "corroboration.calibration.secondary_only_cap",
  "corroboration.authority_weights.wikipedia",
  "corroboration.authority.source_type.wikipedia",
  "preservation.max_sources_per_finding",
  "preservation.max_bytes",
  "output.max_chars",
  "output.latency_window_size",
  "output.latency_window_ms",
  "output.fallback_depth",
  "output.max_redirect_hops",
  "output.degraded_latency_ms",
  "output.hedge_min_delay_ms",
  "output.hedge_max_delay_ms",
  "output.hedge_grace_ms",
  "output.rate_limit_cooldown_ms",
  "output.call_log_max_bytes",
  "output.citation_fanout_concurrency",
  "content_policy.threshold",
  "fetch.passage_size",
  "fetch.max_passages",
  "fetch.crawl_max_pages",
  "fetch.crawl_max_depth",
  "fetch.cache.kb_max_age_hours",
  "expand.max_expansions",
  "research.max_variants",
  "research.max_pages_per_variant",
  "research.concurrency",
  "deep.max_pages",
  "deep.max_total_pages",
  "deep.concurrency",
  "deep.early_exit_score",
  "deep.max_ms",
  "search.effort.standard.providers",
  "search.effort.standard.variants",
  "search.effort.standard.pages",
  "search.effort.standard.concurrency",
  "analysis.max_topics",
  "analysis.max_entities",
  "analysis.cluster_threshold",
  "analysis.min_cluster_size",
  "kb.chunk_size",
  "kb.chunk_overlap",
  "kb.max_results",
  "kb.search_min_relevance",
  "kb.maintenance_interval_minutes",
  "kb.freshness.tiers.stable.decay_hours",
  "kb.freshness.tiers.stable.expiry_hours",
  "kb.kb_first_relevance_threshold",
  "kb.kb_first_confidence_threshold",
  "kb.expiry.stable",
] as const;

function configWith(path: string, value: unknown): Config {
  const cfg = structuredClone(BASE);
  setAt(cfg, "content_policy.mode", "off");
  setAt(cfg, path, value);
  return cfg;
}

describe("numeric config hardening (REQ-067, REQ-010)", () => {
  beforeEach(() => {
    delete process.env["INFOBROKER_CONFIG"];
    delete process.env["INFOBROKER_CONFIG_LOCAL"];
  });

  it("rejects a chunk_overlap at or above half the chunk_size", async () => {
    await expect(
      loadWithOverlay(BASE, { kb: { chunk_size: 1000, chunk_overlap: 600 } })
    ).rejects.toThrow(new RegExp("chunk_overlap"));
  });

  it("accepts a chunk_overlap below half the chunk_size", async () => {
    const cfg = await loadWithOverlay(BASE, { kb: { chunk_size: 1000, chunk_overlap: 499 } });
    expect(cfg.kb?.chunk_size).toBe(1000);
    expect(cfg.kb?.chunk_overlap).toBe(499);
  });

  it("rejects Infinity at every numeric validation branch", () => {
    for (const path of NUMERIC_BRANCHES) {
      const field = path.split(".").pop()!;
      expect(() => validateConfig(configWith(path, Infinity)), `branch ${path}`).toThrow(new RegExp(field));
    }
  });

  it("rejects NaN at representative numeric branches", () => {
    for (const path of [
      "providers.duckduckgo.timeout",
      "defaults.retry_count",
      "output.fallback_depth",
      "kb.chunk_size",
      "kb.freshness.tiers.stable.expiry_hours",
    ]) {
      const field = path.split(".").pop()!;
      expect(() => validateConfig(configWith(path, NaN)), `branch ${path}`).toThrow(new RegExp(field));
    }
  });

  it("validates corroboration.contradiction_min_weight as a finite number in 0..1", () => {
    for (const bad of [-0.1, 1.1, "x"]) {
      expect(() => validateConfig(configWith("corroboration.contradiction_min_weight", bad))).toThrow(
        /contradiction_min_weight/,
      );
    }
    for (const good of [0, 0.35, 1]) {
      expect(() => validateConfig(configWith("corroboration.contradiction_min_weight", good))).not.toThrow();
    }
  });

  it("validates snippet and fetch length configuration boundaries", () => {
    for (const bad of [0, -1, 1.5, 100001, "40"]) {
      expect(() => validateConfig(configWith("output.snippet_max_chars", bad)), `snippet_max_chars ${String(bad)}`).toThrow(
        /snippet_max_chars/,
      );
    }
    for (const good of [1, 40, 100000]) {
      expect(() => validateConfig(configWith("output.snippet_max_chars", good))).not.toThrow();
    }
    for (const bad of [0, -5, 1.5, "x"]) {
      expect(() => validateConfig(configWith("fetch.default_max_chars", bad)), `default_max_chars ${String(bad)}`).toThrow(
        /default_max_chars/,
      );
    }
    for (const good of [1, 20000]) {
      expect(() => validateConfig(configWith("fetch.default_max_chars", good))).not.toThrow();
    }
  });

  it("rejects non-boolean retry_on_timeout values", () => {
    expect(() =>
      validateConfig(configWith("providers.duckduckgo.retry_on_timeout", "yes"))
    ).toThrow(/retry_on_timeout must be a boolean/);
    expect(() =>
      validateConfig(configWith("defaults.retry_on_timeout", 1))
    ).toThrow(/defaults\.retry_on_timeout must be a boolean/);
  });

  it("rejects out-of-range and non-numeric retry fields", () => {
    expect(() => validateConfig(configWith("defaults.retry_count", 11))).toThrow(new RegExp("retry_count"));
    expect(() => validateConfig(configWith("defaults.retry_count", "2"))).toThrow(new RegExp("retry_count"));
    expect(() => validateConfig(configWith("providers.duckduckgo.retry_backoff_ms", 60001))).toThrow(
      new RegExp("retry_backoff_ms")
    );
    expect(() => validateConfig(configWith("providers.duckduckgo.timeout", "1000"))).toThrow(new RegExp("timeout"));
  });

  it("validates the corroboration authority table", () => {
    expect(() =>
      validateConfig(configWith("corroboration.authority", { source_type: { academic: 1 } })),
    ).toThrow(/unknown/);
    expect(() =>
      validateConfig(
        configWith("corroboration.authority", {
          source_type: { academic: 1, unknown: 0.6 },
          domain_overrides: { "nasa.gov": -1 },
        }),
      ),
    ).toThrow(/domain_overrides/);
    expect(() =>
      validateConfig(
        configWith("corroboration.authority", { source_type: { academic: "high", unknown: 0.6 } }),
      ),
    ).toThrow(/academic/);
  });

  it("validates call-log and source-quality settings (REQ-111a, REQ-020h)", () => {
    expect(() => validateConfig(configWith("output.call_log", "syslog"))).toThrow(/call_log/);
    expect(() => validateConfig(configWith("output.call_log_max_bytes", 10))).toThrow(/call_log_max_bytes/);
    expect(() => validateConfig(configWith("providers.duckduckgo.rate_limit.jitter_ms", -1))).toThrow(/jitter_ms/);
    expect(() => validateConfig(configWith("source_quality.weight", 2))).toThrow(/source_quality.weight/);
    expect(() => validateConfig(configWith("source_quality.blocklist", [""]))).toThrow(/source_quality.blocklist/);
  });

  // REQ-036: the window strategy is configurable and validated as a closed set.
  it("rejects an unknown latency window strategy and a non-positive window", () => {
    expect(() => validateConfig(configWith("output.latency_window_strategy", "count-and-time"))).toThrow(
      /latency_window_strategy/
    );
    expect(() => validateConfig(configWith("output.latency_window_ms", 0))).toThrow(/latency_window_ms/);
    expect(() => validateConfig(configWith("output.latency_window_ms", -5))).toThrow(/latency_window_ms/);
  });

  it("accepts every declared latency window strategy", () => {
    for (const strategy of ["count", "time", "both"]) {
      expect(() => validateConfig(configWith("output.latency_window_strategy", strategy))).not.toThrow();
    }
    expect(() => validateConfig(configWith("output.latency_window_ms", 900000))).not.toThrow();
  });

  // REQ-004 / F-R3-23: the response truncation bound is configurable and
  // validated as a positive integer.
  it("rejects a non-positive response truncation bound", () => {
    expect(() => validateConfig(configWith("output.response_max_chars", 0))).toThrow(/response_max_chars/);
    expect(() => validateConfig(configWith("output.response_max_chars", -1))).toThrow(/response_max_chars/);
    expect(() => validateConfig(configWith("output.response_max_chars", 1.5))).toThrow(/response_max_chars/);
    expect(() => validateConfig(configWith("output.response_max_chars", 25000))).not.toThrow();
  });

  it("rejects finite values that would overflow the 32-bit timer", () => {
    expect(() => validateConfig(configWith("providers.duckduckgo.timeout", 1e308))).toThrow(new RegExp("timeout"));
    expect(() => validateConfig(configWith("kb.maintenance_interval_minutes", 1e308))).toThrow(
      new RegExp("maintenance_interval_minutes")
    );
    expect(() => validateConfig(configWith("deep.max_ms", 1e308))).toThrow(new RegExp("max_ms"));
  });
});

// @implements REQ-031
describe("keyed provider activation (REQ-031)", () => {
  const savedKey = process.env["INFOBROKER_TAVILY_API_KEY"];
  afterEach(() => {
    if (savedKey === undefined) delete process.env["INFOBROKER_TAVILY_API_KEY"];
    else process.env["INFOBROKER_TAVILY_API_KEY"] = savedKey;
  });

  it("includes a keyed provider only when its credential is present", async () => {
    const keyedBase: Config = {
      ...BASE,
      providers: {
        ...BASE.providers,
        tavily: {
          tier: "keyed_http",
          capabilities: ["web_search"],
          rate_limit: {},
          auth_env: "INFOBROKER_TAVILY_API_KEY",
          enabled: true,
          priority: 30,
        },
      },
      dispatch: { ...BASE.dispatch, general_web: ["tavily", "duckduckgo"] },
    };
    await loadWithOverlay(keyedBase, {});
    const mod = await import("./config.js");

    process.env["INFOBROKER_TAVILY_API_KEY"] = "test-key";
    expect(mod.getDispatchChain("general_web")[0]).toBe("tavily");

    delete process.env["INFOBROKER_TAVILY_API_KEY"];
    expect(mod.getDispatchChain("general_web")).not.toContain("tavily");
  });
});

// @implements REQ-020a tavily-auth-gate
describe("Yep joins the general pool only with a key (REQ-020a)", () => {
  const savedYep = process.env["INFOBROKER_TAVILY_API_KEY"];
  afterEach(() => {
    if (savedYep === undefined) delete process.env["INFOBROKER_TAVILY_API_KEY"];
    else process.env["INFOBROKER_TAVILY_API_KEY"] = savedYep;
  });

  it("tavily is excluded without a key and included with one", async () => {
    const base: Config = {
      ...BASE,
      providers: {
        ...BASE.providers,
        tavily: {
          tier: "keyed_http",
          capabilities: ["web_search"],
          rate_limit: {},
          auth_env: "INFOBROKER_TAVILY_API_KEY",
          enabled: true,
          priority: 30,
        },
      },
      dispatch: { ...BASE.dispatch, general_web: ["duckduckgo", "tavily"] },
    };
    await loadWithOverlay(base, {});
    const mod = await import("./config.js");

    delete process.env["INFOBROKER_TAVILY_API_KEY"];
    expect(mod.getDispatchChain("general_web")).not.toContain("tavily");

    process.env["INFOBROKER_TAVILY_API_KEY"] = "tavily-test-key";
    expect(mod.getDispatchChain("general_web")).toContain("tavily");
  });
});

// @implements REQ-015
describe("disabled provider exclusion in dispatch (REQ-015)", () => {
  it("omits a disabled provider even when the chain lists it, keeping the usable tail", async () => {
    const disabledBase: Config = {
      ...BASE,
      providers: {
        ...BASE.providers,
        duckduckgo: { ...BASE.providers.duckduckgo!, enabled: false },
        wiby: {
          tier: "builtin",
          capabilities: ["web_search"],
          rate_limit: {},
          enabled: true,
          priority: 20,
        },
      },
      dispatch: { ...BASE.dispatch, general_web: ["duckduckgo", "wiby"] },
    };
    await loadWithOverlay(disabledBase, {});
    const mod = await import("./config.js");

    expect(mod.getDispatchChain("general_web")).not.toContain("duckduckgo");
    expect(mod.getDispatchChain("general_web")).toContain("wiby");
  });
});

// @implements REQ-104
describe("credential-pool activation in dispatch (REQ-104)", () => {
  const savedEnv = { ...process.env };
  let dir: string;

  beforeEach(() => {
    delete process.env["INFOBROKER_OPENALEX_API_KEY"];
    delete process.env["INFOBROKER_OPENALEX_API_KEYS"];
    dir = mkdtempSync(join(tmpdir(), "ib-pool-"));
    process.env["INFOBROKER_KEYPOOL_STATE"] = join(dir, "key-pool.json");
    resetKeyPoolStateForTests();
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    rmSync(dir, { recursive: true, force: true });
  });

  const dispatchBase = (): Config => ({
    ...BASE,
    providers: {
      ...BASE.providers,
      openalex: {
        tier: "free_http",
        capabilities: ["academic"],
        rate_limit: {},
        auth_env: "INFOBROKER_OPENALEX_API_KEY",
        enabled: true,
        priority: 15,
      },
      optional_search: {
        tier: "keyed_http",
        capabilities: ["web_search"],
        rate_limit: {},
        auth_env: "INFOBROKER_OPTIONAL_SEARCH_API_KEY",
        auth_optional: true,
        enabled: true,
        priority: 25,
      },
    },
    dispatch: { ...BASE.dispatch, academic: ["openalex", "duckduckgo"], optional: ["optional_search", "duckduckgo"] },
  });

  it("excludes a required-key provider whose pool is absent (F-R2-8)", async () => {
    await loadWithOverlay(dispatchBase(), {});
    const mod = await import("./config.js");
    expect(mod.getDispatchChain("academic")).not.toContain("openalex");
  });

  it("includes a required-key provider that declares a pool (F-R2-8)", async () => {
    process.env["INFOBROKER_OPENALEX_API_KEYS"] = "k1,k2";
    await loadWithOverlay(dispatchBase(), {});
    const mod = await import("./config.js");
    expect(mod.getDispatchChain("academic")).toContain("openalex");
  });

  it("excludes a provider whose every pooled credential is rejected (F-R2-8)", async () => {
    process.env["INFOBROKER_OPENALEX_API_KEYS"] = "k1,k2";
    markKeyRejected("openalex", "k1");
    markKeyRejected("openalex", "k2");
    await loadWithOverlay(dispatchBase(), {});
    const mod = await import("./config.js");
    expect(mod.getDispatchChain("academic")).not.toContain("openalex");
  });

  it("keeps an optional-key provider without any credential (REQ-011)", async () => {
    delete process.env["INFOBROKER_OPTIONAL_SEARCH_API_KEY"];
    await loadWithOverlay(dispatchBase(), {});
    const mod = await import("./config.js");
    expect(mod.getDispatchChain("optional")).toContain("optional_search");
  });
});

describe("knowledge base configuration reload (REQ-067, REQ-040)", () => {
  let dir: string;
  let basePath: string;
  let overlayPath: string;

  const layer = (store: string, collection: string, tier: string) => ({
    kb: {
      storage_path: store,
      default_collection: collection,
      freshness: {
        default_tier: tier,
        tiers: {
          "reload-tier": { decay_hours: 1, expiry_hours: 0 },
          stable: { decay_hours: 1, expiry_hours: 0 },
        },
      },
    },
  });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ib-cfg-kbreload-"));
    basePath = join(dir, "config.json");
    overlayPath = join(dir, "config.local.json");
    writeFileSync(basePath, JSON.stringify(BASE));
    process.env["INFOBROKER_CONFIG"] = basePath;
    process.env["INFOBROKER_CONFIG_LOCAL"] = overlayPath;
    delete process.env["INFOBROKER_KB_COLLECTION"];
    vi.resetModules();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    delete process.env["INFOBROKER_CONFIG"];
    delete process.env["INFOBROKER_CONFIG_LOCAL"];
    vi.resetModules();
  });

  it("applies a changed default collection and tier after reload", async () => {
    const store = join(dir, "kb");
    writeFileSync(overlayPath, JSON.stringify(layer(store, "before-reload", "reload-tier")));

    const mod = await import("./config.js");
    const kbMod = await import("./kb.js");

    const first = mod.loadConfig();
    kbMod.initKb(first.kb!);
    expect(kbMod.resolveCollection(undefined)).toBe("before-reload");
    expect(kbMod.kbIngest("reload body text one", "r1", "https://example.com/reload-1", "test")).toBeGreaterThan(0);
    expect(kbMod.kbList()[0]?.freshness_tier).toBe("reload-tier");

    writeFileSync(overlayPath, JSON.stringify(layer(store, "after-reload", "stable")));
    const second = mod.reloadConfig();
    kbMod.initKb(second.kb!);

    expect(kbMod.resolveCollection(undefined)).toBe("after-reload");
    expect(kbMod.kbIngest("reload body text two", "r2", "https://example.com/reload-2", "test")).toBeGreaterThan(0);
    expect(kbMod.kbList("after-reload")[0]?.freshness_tier).toBe("stable");
  });
});

// @implements REQ-037 auth-env
// @implements REQ-037 url-env
// @implements REQ-037 auth-optional
describe("provider auth field validation (REQ-037)", () => {
  const TAVILY = {
    tier: "keyed_http" as const,
    capabilities: ["web_search"],
    rate_limit: {},
    enabled: true,
    priority: 5,
    auth_env: "INFOBROKER_TAVILY_API_KEY",
  };

  function withExa(field: Record<string, unknown>): Config {
    return {
      ...BASE,
      providers: { ...BASE.providers, tavily: { ...TAVILY, ...field } },
    };
  }

  const cases: Array<[string, Record<string, unknown>, RegExp]> = [
    ["auth_env as a number", { auth_env: 42 }, /Provider "tavily": auth_env must be a non-empty string/],
    ["auth_env as an empty string", { auth_env: "" }, /Provider "tavily": auth_env must be a non-empty string/],
    ["auth_env as null", { auth_env: null }, /Provider "tavily": auth_env must be a non-empty string/],
    ["auth_env as an array", { auth_env: ["sk-sentinel-a"] }, /Provider "tavily": auth_env must be a non-empty string/],
    ["auth_env as a boolean", { auth_env: true }, /Provider "tavily": auth_env must be a non-empty string/],
    ["url_env as an array", { url_env: [] }, /Provider "tavily": url_env must be a non-empty string/],
    ["url_env as an empty string", { url_env: "" }, /Provider "tavily": url_env must be a non-empty string/],
    ["url_env as null", { url_env: null }, /Provider "tavily": url_env must be a non-empty string/],
    ["url_env as an object", { url_env: {} }, /Provider "tavily": url_env must be a non-empty string/],
    ["auth_optional as a string", { auth_optional: "true" }, /Provider "tavily": auth_optional must be a boolean/],
    ["auth_optional as null", { auth_optional: null }, /Provider "tavily": auth_optional must be a boolean/],
  ];

  for (const [name, field, message] of cases) {
    it(`rejects ${name}`, () => {
      expect(() => validateConfig(withExa(field))).toThrow(message);
    });
  }

  it("rejects a malformed field on a disabled provider", () => {
    expect(() => validateConfig(withExa({ enabled: false, url_env: "" }))).toThrow(
      /Provider "tavily": url_env must be a non-empty string/
    );
  });

  it("accepts auth_optional false", () => {
    expect(() => validateConfig(withExa({ auth_optional: false }))).not.toThrow();
  });

  it("accepts an absent auth field", () => {
    const cfg = withExa({});
    delete (cfg.providers.tavily as unknown as Record<string, unknown>)["auth_env"];
    expect(() => validateConfig(cfg)).not.toThrow();
  });
});

describe("provider auth field recovery and reload (REQ-037, REQ-113)", () => {
  let dir: string;
  let basePath: string;
  let overlayPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ib-cfg-authfield-"));
    basePath = join(dir, "config.json");
    overlayPath = join(dir, "config.local.json");
    const base: Config = {
      ...BASE,
      providers: {
        ...BASE.providers,
        tavily: {
          tier: "keyed_http",
          capabilities: ["web_search"],
          rate_limit: {},
          enabled: true,
          priority: 5,
          auth_env: "INFOBROKER_TAVILY_API_KEY",
        },
      },
    };
    writeFileSync(basePath, JSON.stringify(base));
    process.env["INFOBROKER_CONFIG"] = basePath;
    process.env["INFOBROKER_CONFIG_LOCAL"] = overlayPath;
    vi.resetModules();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    delete process.env["INFOBROKER_CONFIG"];
    delete process.env["INFOBROKER_CONFIG_LOCAL"];
    vi.resetModules();
  });

  it("starts on a safe fallback for a malformed auth field and does not throw in dispatch", async () => {
    const overlay = JSON.stringify({
      providers: { tavily: { enabled: true, auth_env: 42 } },
      dispatch: { general_web: ["tavily", "duckduckgo"] },
    });
    writeFileSync(overlayPath, overlay);
    const mod = await import("./config.js");
    let cfg: Config | undefined;
    expect(() => {
      cfg = mod.loadConfig();
    }).not.toThrow();
    expect(cfg?.output.max_chars).toBe(50000);
    const issue = mod.getStartupConfigIssue();
    expect(issue?.code).toBe("invalid_merged_user_layer");
    expect(issue?.message).toMatch(/tavily/);
    expect(issue?.message).toMatch(/auth_env/);
    expect(() => mod.getDispatchChain("general_web")).not.toThrow();
    expect(readFileSync(overlayPath, "utf-8")).toBe(overlay);
  });

  it("starts on a safe fallback for a null auth field", async () => {
    const overlay = JSON.stringify({ providers: { tavily: { auth_env: null } } });
    writeFileSync(overlayPath, overlay);
    const mod = await import("./config.js");
    mod.loadConfig();
    const issue = mod.getStartupConfigIssue();
    expect(issue?.code).toBe("invalid_merged_user_layer");
    expect(issue?.message).toMatch(/auth_env/);
    expect(readFileSync(overlayPath, "utf-8")).toBe(overlay);
  });

  it("rejects a malformed auth field on reload and keeps the previous configuration", async () => {
    const overlay = JSON.stringify({ output: { max_chars: 42000 } });
    writeFileSync(overlayPath, overlay);
    const mod = await import("./config.js");
    const first = mod.loadConfig();
    expect(first.output.max_chars).toBe(42000);

    writeFileSync(overlayPath, JSON.stringify({ output: { max_chars: 41000 }, providers: { tavily: { auth_env: 42 } } }));
    expect(() => mod.reloadConfig()).toThrow(/auth_env/);
    expect(mod.getConfig().output.max_chars).toBe(42000);
  });

  it("rejects a null auth field on reload", async () => {
    writeFileSync(overlayPath, JSON.stringify({ output: { max_chars: 42000 } }));
    const mod = await import("./config.js");
    mod.loadConfig();
    writeFileSync(overlayPath, JSON.stringify({ providers: { tavily: { auth_env: null } } }));
    expect(() => mod.reloadConfig()).toThrow(/auth_env/);
  });

  it("does not leak a credential-shaped value into the startup issue or the warning log", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const overlay = JSON.stringify({ providers: { tavily: { auth_env: ["sk-sentinel-a"] } } });
      writeFileSync(overlayPath, overlay);
      const mod = await import("./config.js");
      mod.loadConfig();
      const issue = mod.getStartupConfigIssue();
      expect(issue?.message).toBeTruthy();
      expect(issue?.message).toMatch(/tavily/);
      expect(issue?.message).toMatch(/auth_env/);
      expect(issue?.message).not.toContain("sk-sentinel-a");
      expect(issue?.message).not.toContain("sk-sentin");
      const logged = warn.mock.calls.map((c) => c.join(" ")).join("\n");
      expect(logged).toBeTruthy();
      expect(logged).toMatch(/tavily/);
      expect(logged).toMatch(/auth_env/);
      expect(logged).not.toContain("sk-sentinel-a");
      expect(logged).not.toContain("sk-sentin");
    } finally {
      warn.mockRestore();
    }
  });

  it("throws a redacted message on the reload path", async () => {
    writeFileSync(overlayPath, JSON.stringify({ output: { max_chars: 42000 } }));
    const mod = await import("./config.js");
    mod.loadConfig();
    writeFileSync(overlayPath, JSON.stringify({ providers: { tavily: { auth_env: ["sk-sentinel-a"] } } }));
    let message = "";
    try {
      mod.reloadConfig();
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toBeTruthy();
    expect(message).toMatch(/tavily/);
    expect(message).toMatch(/auth_env/);
    expect(message).not.toContain("sk-sentinel-a");
    expect(message).not.toContain("sk-sentin");
  });
});

// @implements REQ-074 default-tier-defined
describe("freshness default tier validation (REQ-074)", () => {
  it("rejects a default tier the configuration does not define", () => {
    expect(() => validateConfig(configWith("kb.freshness.default_tier", "stabel"))).toThrow(
      /default_tier must name a defined freshness tier/,
    );
  });

  it("rejects a freshness block with no default tier", () => {
    const cfg = structuredClone(BASE);
    delete (cfg.kb!.freshness as Record<string, unknown>).default_tier;
    expect(() => validateConfig(cfg)).toThrow(/default_tier must be a string/);
  });

  it("accepts every tier the configuration defines", () => {
    const cfg = structuredClone(BASE);
    cfg.kb!.freshness!.tiers = {
      ephemeral: { decay_hours: 24, expiry_hours: 168 },
      stable: { decay_hours: 720, expiry_hours: 0 },
    };
    for (const tier of ["ephemeral", "stable"]) {
      cfg.kb!.freshness!.default_tier = tier;
      expect(() => validateConfig(cfg), `tier ${tier}`).not.toThrow();
    }
  });
});

// REQ-040: a client patch is an allow-list of operational keys. Transport
// identity, credentials, safety switches, and resource bounds are operator-only.
describe("configuration patch allow-list (REQ-040)", () => {
  let dir: string;

  beforeEach(async () => {
    dir = testTmpDir("ib-patch-");
    writeFileSync(
      join(dir, "config.json"),
      JSON.stringify({ ...BASE, fetch: { allow_private_urls: false }, content_policy: { mode: "flag" } })
    );
    writeFileSync(join(dir, "config.local.json"), JSON.stringify({}));
    process.env["INFOBROKER_CONFIG"] = join(dir, "config.json");
    process.env["INFOBROKER_CONFIG_LOCAL"] = join(dir, "config.local.json");
    vi.resetModules();
    const { loadConfig } = await import("./config.js");
    loadConfig();
  });

  afterEach(() => {
    delete process.env["INFOBROKER_CONFIG"];
    delete process.env["INFOBROKER_CONFIG_LOCAL"];
    rmSync(dir, { recursive: true, force: true });
  });

  it("accepts operational provider and response keys", async () => {
    const { patchUserConfigLayer } = await import("./config.js");
    expect(() =>
      patchUserConfigLayer({
        providers: { duckduckgo: { priority: 3, rate_limit: { per_second: 2 } } },
        output: { max_chars: 40000 },
      })
    ).not.toThrow();
  });

  it("rejects a provider endpoint, the private-network switch, and a policy relaxation", async () => {
    const { patchUserConfigLayer } = await import("./config.js");
    const attempt = (patch: Record<string, unknown>) => () => patchUserConfigLayer(patch);
    expect(attempt({ providers: { evil: { endpoint: "http://127.0.0.1:9/search", query_param: "q" } } })).toThrow(/operator-only/);
    expect(attempt({ providers: { duckduckgo: { endpoint: "http://127.0.0.1:9/search" } } })).toThrow(/operator-only/);
    expect(attempt({ fetch: { allow_private_urls: true } })).toThrow(/operator-only/);
    expect(attempt({ content_policy: { mode: "off" } })).toThrow(/operator-only/);
  });

  it("activates a provider whose rate_limit is removed instead of crashing", async () => {
    const { patchUserConfigLayer } = await import("./config.js");
    expect(() => patchUserConfigLayer({ providers: { duckduckgo: { rate_limit: null } } })).not.toThrow();
  });
});

// REQ-040: rollback restores the bytes read, or removes the layer a patch
// created when there was no prior layer at all.
describe("configuration patch rollback (REQ-040)", () => {
  afterEach(() => {
    delete process.env["INFOBROKER_CONFIG"];
    delete process.env["INFOBROKER_CONFIG_LOCAL"];
  });

  async function setupOverlay(initial: string | null) {
    const dir = testTmpDir("ib-rollback-");
    writeFileSync(join(dir, "config.json"), JSON.stringify(BASE));
    const overlay = join(dir, "config.local.json");
    if (initial !== null) writeFileSync(overlay, initial);
    process.env["INFOBROKER_CONFIG"] = join(dir, "config.json");
    process.env["INFOBROKER_CONFIG_LOCAL"] = overlay;
    vi.resetModules();
    const mod = await import("./config.js");
    mod.loadConfig();
    return { dir, overlay, mod };
  }

  it("restores the exact bytes when a backup exists", async () => {
    const initial = `{\n  "providers": { "duckduckgo": { "priority": 5 } }\n}\n`;
    const { dir, overlay, mod } = await setupOverlay(initial);
    const result = mod.patchUserConfigLayer({ output: { max_chars: 40000 } });
    expect(readFileSync(overlay, "utf-8")).not.toBe(initial);
    mod.rollbackUserConfigLayer(result.path, result.backup);
    expect(readFileSync(overlay, "utf-8")).toBe(initial);
    rmSync(dir, { recursive: true, force: true });
  });

  it("deletes the layer a patch created when there was no backup", async () => {
    const { dir, overlay, mod } = await setupOverlay(null);
    const result = mod.patchUserConfigLayer({ output: { max_chars: 40000 } });
    expect(existsSync(overlay)).toBe(true);
    expect(result.backup).toBeNull();
    mod.rollbackUserConfigLayer(result.path, result.backup);
    expect(existsSync(overlay)).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });
});

// @implements REQ-038a circuit-config
// @implements REQ-139 quality-config
// @implements REQ-020a reserve-config
describe("circuit, quality and reserve validation (REQ-037, REQ-040)", () => {
  const VALID_CIRCUIT = {
    rate_limit_bench_ms: [60_000, 300_000],
    auth_bench_ms: [3_600_000],
    server_after_failures: 3,
    server_bench_ms: 30_000,
    parse_bench_ms: 21_600_000,
    jitter_ratio: 0.2,
  };

  const errorsOf = (cfg: Config): string => {
    try {
      validateConfig(cfg);
      return "";
    } catch (e) {
      return (e as Error).message;
    }
  };

  const withCircuit = (circuit: unknown): Config => {
    const cfg = structuredClone(BASE);
    cfg.output = { ...cfg.output, circuit } as Config["output"];
    return cfg;
  };

  it("accepts the shipped circuit policy", () => {
    expect(errorsOf(withCircuit(VALID_CIRCUIT))).toBe("");
  });

  it("rejects an empty bench ladder", () => {
    expect(errorsOf(withCircuit({ ...VALID_CIRCUIT, rate_limit_bench_ms: [] }))).toContain("rate_limit_bench_ms");
  });

  it("rejects a jitter ratio above one", () => {
    expect(errorsOf(withCircuit({ ...VALID_CIRCUIT, jitter_ratio: 1.5 }))).toContain("jitter_ratio");
  });

  it("validates the optional CAPTCHA bench ladder", () => {
    expect(errorsOf(withCircuit(VALID_CIRCUIT))).toBe("");
    expect(errorsOf(withCircuit({ ...VALID_CIRCUIT, captcha_bench_ms: [120_000, 600_000] }))).toBe("");
    expect(errorsOf(withCircuit({ ...VALID_CIRCUIT, captcha_bench_ms: [] }))).toContain("captcha_bench_ms");
    expect(errorsOf(withCircuit({ ...VALID_CIRCUIT, captcha_bench_ms: [0] }))).toContain("captcha_bench_ms");
  });

  it("rejects a server failure streak below one", () => {
    expect(errorsOf(withCircuit({ ...VALID_CIRCUIT, server_after_failures: 0 }))).toContain("server_after_failures");
  });

  it("validates citation_fanout_concurrency as an integer from 1 to 16", () => {
    for (const bad of [0, 17, 1.5, "7"]) {
      expect(() =>
        validateConfig(configWith("output.citation_fanout_concurrency", bad))
      ).toThrow(/citation_fanout_concurrency/);
    }
    expect(() =>
      validateConfig(configWith("output.citation_fanout_concurrency", 1))
    ).not.toThrow();
    expect(() =>
      validateConfig(configWith("output.citation_fanout_concurrency", 16))
    ).not.toThrow();
  });

  it("validates parse_after_failures as an optional integer of at least 1", () => {
    expect(errorsOf(withCircuit({ ...VALID_CIRCUIT, parse_after_failures: 0 }))).toContain("parse_after_failures");
    expect(errorsOf(withCircuit({ ...VALID_CIRCUIT, parse_after_failures: 1.5 }))).toContain("parse_after_failures");
    expect(errorsOf(withCircuit({ ...VALID_CIRCUIT, parse_after_failures: 2 }))).toBe("");
    expect(errorsOf(withCircuit(VALID_CIRCUIT))).toBe("");
  });

  it("rejects a zero fusion ceiling", () => {
    const cfg = structuredClone(BASE);
    cfg.quality = { max_latency_ms: 0 };
    expect(errorsOf(cfg)).toContain("max_latency_ms");
  });

  it("rejects a reserve naming an undeclared provider", () => {
    const cfg = structuredClone(BASE);
    cfg.reserve = ["nope"];
    expect(errorsOf(cfg)).toContain('"nope"');
  });

  it("accepts a reserve naming a declared provider", () => {
    const cfg = structuredClone(BASE);
    cfg.reserve = ["searxng"];
    expect(errorsOf(cfg)).toBe("");
  });
});

it("runs the section validators in the original order", () => {
  expect(VALIDATION_SECTIONS.map((validate) => validate.name)).toEqual([
    "validateConfigVersion",
    "validateState",
    "validateProviders",
    "validateDefaults",
    "validateDispatch",
    "validateDispatchAppend",
    "validateCorroboration",
    "validatePreservation",
    "validateCorroborationFirstPass",
    "validateOutput",
    "validateSourceQuality",
    "validateRanking",
    "validateOutputCircuit",
    "validateQuality",
    "validateReserve",
    "validateContentPolicy",
    "validateFetch",
    "validateExpand",
    "validateResearch",
    "validateDeep",
    "validateSearch",
    "validateAnalysis",
    "validateKnowledgeBase",
  ]);
});

describe("providerUnusableReason (REQ-020a)", () => {
  it("names missing_url and unauthenticated for enabled providers only", () => {
    const prevUrl = process.env["INFOBROKER_TEST_URL_UNUSABLE"];
    const prevKey = process.env["INFOBROKER_TEST_KEY_UNUSABLE"];
    delete process.env["INFOBROKER_TEST_URL_UNUSABLE"];
    delete process.env["INFOBROKER_TEST_KEY_UNUSABLE"];
    try {
      const cfg = {
        ...BASE,
        providers: {
          ...BASE.providers,
          url_missing: {
            tier: "generic_http" as const,
            capabilities: ["web_search"] as const,
            rate_limit: {},
            enabled: true,
            priority: 1,
            url_env: "INFOBROKER_TEST_URL_UNUSABLE",
            auth_env: "INFOBROKER_TEST_KEY_UNUSABLE",
            auth_optional: true,
          },
          key_missing: {
            tier: "generic_http" as const,
            capabilities: ["web_search"] as const,
            rate_limit: {},
            enabled: true,
            priority: 1,
            auth_env: "INFOBROKER_TEST_KEY_UNUSABLE",
          },
          key_optional: {
            tier: "generic_http" as const,
            capabilities: ["web_search"] as const,
            rate_limit: {},
            enabled: true,
            priority: 1,
            auth_env: "INFOBROKER_TEST_KEY_UNUSABLE",
            auth_optional: true,
          },
          disabled_missing: {
            tier: "generic_http" as const,
            capabilities: ["web_search"] as const,
            rate_limit: {},
            enabled: false,
            priority: 1,
            url_env: "INFOBROKER_TEST_URL_UNUSABLE",
          },
        },
      } as unknown as Config;
      expect(providerUnusableReason("absent_slug", cfg)).toBeNull();
      expect(providerUnusableReason("disabled_missing", cfg)).toBeNull();
      expect(providerUnusableReason("url_missing", cfg)).toBe("missing_url");
      expect(providerUnusableReason("key_missing", cfg)).toBe("unauthenticated");
      expect(providerUnusableReason("key_optional", cfg)).toBeNull();
      process.env["INFOBROKER_TEST_URL_UNUSABLE"] = "http://127.0.0.1:1";
      expect(providerUnusableReason("url_missing", cfg)).toBeNull();
      process.env["INFOBROKER_TEST_KEY_UNUSABLE"] = "secret";
      expect(providerUnusableReason("key_missing", cfg)).toBeNull();
    } finally {
      if (prevUrl === undefined) delete process.env["INFOBROKER_TEST_URL_UNUSABLE"];
      else process.env["INFOBROKER_TEST_URL_UNUSABLE"] = prevUrl;
      if (prevKey === undefined) delete process.env["INFOBROKER_TEST_KEY_UNUSABLE"];
      else process.env["INFOBROKER_TEST_KEY_UNUSABLE"] = prevKey;
    }
  });
});

describe("isSameKbConfig (REQ-040)", () => {
  it("compares KB config structurally regardless of key order", async () => {
    const mod = await import("./config.js");
    const a = { storage_path: "~/kb", default_collection: "c", embedding_model: "signed-hash-tfidf" };
    const b = { embedding_model: "signed-hash-tfidf", default_collection: "c", storage_path: "~/kb" };
    expect(mod.isSameKbConfig(a as any, b as any)).toBe(true);
    expect(mod.isSameKbConfig(a as any, { ...b, default_collection: "other" } as any)).toBe(false);
    expect(mod.isSameKbConfig(undefined, undefined)).toBe(true);
    expect(mod.isSameKbConfig(a as any, undefined)).toBe(false);
  });
});

describe("upgrade regression fixtures (REQ-143, REQ-043)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ib-upgrade-regress-"));
    process.env["INFOBROKER_STATE_DIR"] = join(dir, "state");
    delete process.env["INFOBROKER_CONFIG_LOCAL"];
  });
  afterEach(() => {
    delete process.env["INFOBROKER_CONFIG"];
    delete process.env["INFOBROKER_CONFIG_LOCAL"];
    delete process.env["INFOBROKER_STATE_DIR"];
    vi.resetModules();
    rmSync(dir, { recursive: true, force: true });
  });

  it("loads a config_version 2 user layer without new keys unchanged", async () => {
    writeFileSync(join(dir, "config.json"), JSON.stringify({ ...BASE, config_version: 2 }));
    const layer = JSON.stringify({ config_version: 2, output: { hedge_enabled: false } }, null, 2);
    writeFileSync(join(dir, "config.local.json"), layer);
    process.env["INFOBROKER_CONFIG"] = join(dir, "config.json");
    process.env["INFOBROKER_CONFIG_LOCAL"] = join(dir, "config.local.json");
    vi.resetModules();
    const mod = await import("./config.js");
    const cfg = mod.loadConfig();
    expect(cfg.output.hedge_enabled).toBe(false);
    expect(readFileSync(join(dir, "config.local.json"), "utf-8")).toBe(layer);
    expect(mod.getUserConfigDrift()?.hasDrift).toBe(false);
  });

  it("reports static nested unknown-key drift without rewriting the layer", async () => {
    writeFileSync(join(dir, "config.json"), JSON.stringify(BASE));
    const layer = JSON.stringify({ output: { max_chars_typo: 1 } }, null, 2);
    writeFileSync(join(dir, "config.local.json"), layer);
    process.env["INFOBROKER_CONFIG"] = join(dir, "config.json");
    process.env["INFOBROKER_CONFIG_LOCAL"] = join(dir, "config.local.json");
    vi.resetModules();
    const mod = await import("./config.js");
    const cfg = mod.loadConfig();
    expect(cfg.output.max_chars).toBe(50000);
    expect(mod.getUserConfigDrift()?.nestedUnrecognized).toEqual(["output.max_chars_typo"]);
    expect(readFileSync(join(dir, "config.local.json"), "utf-8")).toBe(layer);
  });
});
