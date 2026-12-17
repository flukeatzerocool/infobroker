// @implements REQ-143
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  buildConfigJsonSchema,
  detectNestedUnrecognized,
  CONFIG_SCHEMA,
  PROVIDER_CONFIG_KEYS,
  CONFIG_SCHEMA_FILE,
} from "./config-schema.js";
import { detectConfigDrift } from "./config-migrations.js";

const ROOT = join(import.meta.dirname, "..");

describe("static nested configuration schema drift (REQ-143)", () => {
  it("reports nested typos under static objects with full dot paths", () => {
    const findings = detectNestedUnrecognized({
      output: { max_char: 1, circuit: { jitter_ratio: 0.1, bogus: true } },
      fetch: { allow_private_url: true, cache: { kb_read: false, nope: 1 } },
      kb: { chunk_siz: 512, freshness: { tiers: { custom: { decay_hours: 1, expiry_hours: 2, typo: 1 } } } },
      corroboration: { confidence_threshol: 0.8, authority: { source_type: { unknown: 1 }, extra: 2 } },
    });
    expect(findings).toEqual([
      "corroboration.authority.extra",
      "corroboration.confidence_threshol",
      "fetch.allow_private_url",
      "fetch.cache.nope",
      "kb.chunk_siz",
      "kb.freshness.tiers.custom.typo",
      "output.circuit.bogus",
      "output.max_char",
    ]);
  });

  it("keeps dynamic maps open while reporting unknown keys in static provider entries", () => {
    const findings = detectNestedUnrecognized({
      providers: {
        my_custom: {
          tier: "generic_http",
          capabilities: ["web_search"],
          field_map: { arbitrary_source_field: "title" },
          endpoint: "https://example.com/search",
          query_param: "q",
          bogus_key: true,
        },
        duckduckgo: { tier: "builtin", capabilities: ["web_search"], enabled: true, priority: 1, oops: 1 },
      },
      dispatch: { custom_task: ["duckduckgo"] },
      dispatch_append: { another_task: ["duckduckgo"] },
      corroboration: {
        authority_weights: { any_source: 1 },
        authority: {
          source_type: { unknown: 1, custom_type: 1 },
          domain_overrides: { "custom.example": 1 },
        },
      },
      content_policy: { patterns: { any_category: ["x"] } },
      kb: { freshness: { tiers: { arbitrary_tier: { decay_hours: 1, expiry_hours: 2 } } } },
    });
    expect(findings).toEqual([
      "providers.duckduckgo.oops",
      "providers.my_custom.bogus_key",
    ]);
  });

  it("excludes deprecated and removed paths from nested drift", () => {
    const layer = {
      config_version: 2,
      kb: { expiry: { stable: 720 }, store_backend: "json", chunk_siz: 1 },
      output: { max_char: 1, nested_unknown: 2 },
    };
    const drift = detectConfigDrift(layer, Object.keys(JSON.parse(readFileSync(join(ROOT, "config.json"), "utf-8")) as Record<string, unknown>));
    expect(drift.deprecated.map((d) => d.path)).toEqual(["kb.expiry"]);
    expect(drift.removals.map((r) => r.path)).toEqual(["kb.store_backend"]);
    expect(drift.nestedUnrecognized).toEqual(["kb.chunk_siz", "output.max_char", "output.nested_unknown"]);
    expect(drift.hasDrift).toBe(true);
  });

  it("accepts every shipped configuration key and provider key", () => {
    const shipped = JSON.parse(readFileSync(join(ROOT, "config.json"), "utf-8")) as Record<string, unknown>;
    const props = CONFIG_SCHEMA.properties ?? {};
    for (const key of Object.keys(shipped)) {
      expect(props[key], `shipped key ${key} missing from schema`).toBeDefined();
    }
    const providerSchema = props.providers?.additionalProperties;
    expect(typeof providerSchema).toBe("object");
    const providerProps = typeof providerSchema === "object" ? providerSchema.properties ?? {} : {};
    for (const key of PROVIDER_CONFIG_KEYS) {
      expect(providerProps[key], `provider key ${key} missing from schema`).toBeDefined();
    }
    expect(detectNestedUnrecognized(shipped)).toEqual([]);
  });

  it("publishes a partial user-layer schema with closed static objects and open dynamic maps", () => {
    const schema = buildConfigJsonSchema();
    expect(schema["$schema"]).toContain("json-schema.org");
    expect(schema["additionalProperties"]).toBe(false);
    const props = schema["properties"] as Record<string, Record<string, unknown>>;
    expect(props["output"]?.["additionalProperties"]).toBe(false);
    expect(props["kb"]?.["additionalProperties"]).toBe(false);
    expect(typeof props["providers"]?.["additionalProperties"]).toBe("object");
    expect(typeof props["dispatch"]?.["additionalProperties"]).toBe("object");
    expect(props["output"]?.["required"]).toBeUndefined();
    expect(JSON.stringify(schema)).toContain("Cross-field rules");
  });
});

describe("check-config-schema script contract (REQ-143)", () => {
  const run = (args: string[]) =>
    spawnSync("npx", ["tsx", "scripts/check-config-schema.ts", ...args], {
      cwd: ROOT,
      encoding: "utf-8",
    });

  it("exits 0 on the committed schema and prints help on --help", () => {
    expect(run(["--report"]).status).toBe(0);
    const help = run(["--help"]);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("Usage:");
  });

  it("rejects an unknown flag", () => {
    const result = run(["--teleport"]);
    expect(result.status).not.toBe(0);
  });

  it("names the generated schema artifact", () => {
    expect(CONFIG_SCHEMA_FILE).toBe("config.schema.json");
  });
});
