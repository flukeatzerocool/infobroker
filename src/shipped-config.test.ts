// @implements REQ-084 REQ-085 REQ-030 REQ-031 REQ-020l
// Gate: the shipped default config must never enable KB encryption, so a
// future update cannot silently encrypt (and thereby lock) user stores. The
// same file pins the rate limits and privacy-chain order (CF-1, CF-2): a
// single provider call must not occupy a chain for minutes, and a reselling
// engine must not be the privacy-critical primary.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SHIPPED_EFFORT } from "./effort.js";
import type { EffortBudget, EffortTier } from "./types.js";

interface ShippedProvider {
  enabled: boolean;
  tier: string;
  capabilities: string[];
  rate_limit?: { per_second?: number; per_day?: number; per_month?: number };
}

interface ShippedConfig {
  kb?: { encryption?: { enabled?: boolean } };
  providers: Record<string, ShippedProvider>;
  dispatch: Record<string, string[]>;
  search: { effort: Record<string, EffortBudget> };
  output: { fallback_depth: number };
}

const CONFIG_PATH = join(import.meta.dirname, "..", "config.json");
// The pre-CF-1 `per_second: 0.003` implied 333 s of queue per call. A minute is
// the loose upper bound for any shipped provider.
const MAX_IMPLIED_INTERVAL_MS = 60_000;

function shippedConfig(): ShippedConfig {
  return JSON.parse(readFileSync(CONFIG_PATH, "utf-8")) as ShippedConfig;
}

describe("shipped config default (REQ-084/085)", () => {
  it("ships with KB encryption disabled or absent", () => {
    const enabled = shippedConfig().kb?.encryption?.enabled;
    expect(enabled).not.toBe(true);
  });
});

describe("shipped effort tiers (REQ-020l)", () => {
  it("ships the four-budget tier matrix with no retired pass count", () => {
    const effort = shippedConfig().search.effort;
    expect(Object.keys(effort).sort()).toEqual(["deep", "quick", "standard"]);
    const tiers: EffortTier[] = ["quick", "standard", "deep"];
    for (const tier of tiers) {
      expect(effort[tier]).toEqual(SHIPPED_EFFORT[tier]);
      expect(Object.keys(effort[tier]).sort()).toEqual([
        "concurrency",
        "pages",
        "providers",
        "variants",
      ]);
    }
  });
});

// REQ-031: the shipped fallback depth must not hide a configured dispatch
// chain. The academic chain is the longest (7), so depth 7 is what makes every
// configured provider reachable from search_web.
describe("shipped fallback depth (REQ-031)", () => {
  it("covers every dispatch chain and the seven-provider academic chain", () => {
    const { dispatch, output } = shippedConfig();
    const longest = Math.max(...Object.values(dispatch).map((chain) => chain.length));
    expect(output.fallback_depth).toBeGreaterThanOrEqual(longest);
    expect(dispatch.academic).toHaveLength(7);
    expect(dispatch.academic.length).toBe(longest);
  });
});

describe("shipped rate limits and dispatch order (REQ-030, REQ-031)", () => {
  it("bounds every provider's implied throttle interval", () => {
    for (const [slug, provider] of Object.entries(shippedConfig().providers)) {
      const perSecond = provider.rate_limit?.per_second;
      if (!provider.enabled || !perSecond) continue;
      expect(perSecond, `${slug}: per_second`).toBeGreaterThan(0);
      expect(Math.round(1000 / perSecond), `${slug}: implied interval`).toBeLessThanOrEqual(
        MAX_IMPLIED_INTERVAL_MS,
      );
    }
  });

  it("caps Stack Exchange by its daily quota instead of a multi-minute stall", () => {
    const limit = shippedConfig().providers.stack_exchange.rate_limit;
    expect(limit?.per_day, "stack_exchange: per_day").toBeLessThanOrEqual(300);
    expect(
      1000 / (limit?.per_second ?? Infinity),
      "stack_exchange: implied interval",
    ).toBeLessThanOrEqual(MAX_IMPLIED_INTERVAL_MS);
  });

  it("tries the self-hosted engine before the reselling one", () => {
    const chain = shippedConfig().dispatch.privacy_critical ?? [];
    expect(chain).toContain("searxng");
    expect(chain).toContain("duckduckgo");
    expect(chain.indexOf("searxng")).toBeLessThan(chain.indexOf("duckduckgo"));
  });
});

// REQ-020a/REQ-070: book lookups route to the keyless book provider first and
// fall back to the general-web primary. The capability is what makes the
// dispatch entry real.
describe("books task type dispatch (REQ-020a, REQ-070)", () => {
  it("routes books to Open Library then DuckDuckGo", () => {
    expect(shippedConfig().dispatch.books).toEqual(["open_library", "duckduckgo"]);
  });

  it("declares the books capability on Open Library", () => {
    expect(shippedConfig().providers.open_library.capabilities).toContain("books");
  });
});

// REQ-020a/REQ-070: trial lookups route to the keyless registry first and fall
// back to the general-web primary. The capability is what makes the dispatch
// entry real.
describe("clinical_trials task type dispatch (REQ-020a, REQ-070)", () => {
  it("routes clinical trials to ClinicalTrials.gov then DuckDuckGo", () => {
    expect(shippedConfig().dispatch.clinical_trials).toEqual(["clinical_trials", "duckduckgo"]);
  });

  it("declares the clinical_trials capability on ClinicalTrials.gov", () => {
    expect(shippedConfig().providers.clinical_trials.capabilities).toContain("clinical_trials");
  });
});

// REQ-020a/REQ-070: quotation and primary-text lookups route to their keyless
// reference provider first and fall back to the general-web primary.
describe("reference task type dispatch (REQ-020a, REQ-070)", () => {
  it("routes quotations to Wikiquote then DuckDuckGo", () => {
    expect(shippedConfig().dispatch.quotations).toEqual(["wikiquote", "duckduckgo"]);
  });

  it("routes primary_text to Wikisource then DuckDuckGo", () => {
    expect(shippedConfig().dispatch.primary_text).toEqual(["wikisource", "duckduckgo"]);
  });

  it("declares the quotations capability on Wikiquote", () => {
    expect(shippedConfig().providers.wikiquote.capabilities).toContain("quotations");
  });

  it("declares the primary_text capability on Wikisource", () => {
    expect(shippedConfig().providers.wikisource.capabilities).toContain("primary_text");
  });
});
