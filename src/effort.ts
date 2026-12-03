// @implements REQ-020l
// Pure effort-tier resolution: the shipped budget matrix, the shape selector,
// and the ceiling clamps that keep a tier inside its configured bound.
import type { Config, EffortBudget, EffortTier } from "./types.js";

/** REQ-020l: the tier order, cheapest first. */
export const EFFORT_TIERS = ["quick", "standard", "deep"] as const;

const FIELDS = ["providers", "variants", "pages", "concurrency", "passes"] as const;

/** REQ-020l: the shipped tier matrix. Mirrors `config.json` `search.effort`. */
export const SHIPPED_EFFORT: Record<EffortTier, EffortBudget> = {
  quick: { providers: 1, variants: 1, pages: 1, concurrency: 1, passes: 1 },
  standard: { providers: 3, variants: 3, pages: 3, concurrency: 4, passes: 5 },
  deep: { providers: 5, variants: 5, pages: 5, concurrency: 6, passes: 8 },
};

export function isEffortTier(value: unknown): value is EffortTier {
  return typeof value === "string" && (EFFORT_TIERS as readonly string[]).includes(value);
}

/** A tier merged over its configured overrides, with the tier name attached. */
export type ResolvedEffort = { tier: EffortTier } & EffortBudget;

/** Layer the configured tier block over the shipped values (REQ-020l). */
export function resolveEffort(tier: EffortTier, config: Config): ResolvedEffort {
  const budget: EffortBudget = { ...SHIPPED_EFFORT[tier] };
  const override = config.search?.effort?.[tier];
  if (override) {
    for (const field of FIELDS) {
      const value = override[field];
      if (value !== undefined) budget[field] = value;
    }
  }
  return { tier, ...budget };
}

export interface SearchShape {
  tier: EffortTier;
  deep: boolean;
  research: boolean;
}

/**
 * REQ-020l: `effort` supplies the budget and wins over the `deep`/`research`
 * aliases, which only select the search shape.
 */
export function selectSearchShape(input: { effort?: string; deep?: boolean; research?: boolean }): SearchShape {
  return {
    tier: isEffortTier(input.effort) ? input.effort : "standard",
    deep: input.deep === true,
    research: input.research === true,
  };
}

/** REQ-020l: the tier's provider fan-out, bounded by the configured ceiling. */
export function resolveProviderFanout(budget: EffortBudget, ceiling?: number): number {
  return Math.min(budget.providers, ceiling ?? budget.providers);
}

/** REQ-020l: the tier's deep-read pages and concurrency, bounded per knob. */
export function resolveDeepBudget(
  budget: EffortBudget,
  caps: { max_pages?: number; concurrency?: number }
): { pages: number; concurrency: number } {
  return {
    pages: Math.min(budget.pages, caps.max_pages ?? budget.pages),
    concurrency: Math.min(budget.concurrency, caps.concurrency ?? budget.concurrency),
  };
}

/** REQ-020l: the additive `meta.effort` echo. */
export function effortMeta(resolved: ResolvedEffort): { tier: EffortTier; budget: EffortBudget } {
  return {
    tier: resolved.tier,
    budget: {
      providers: resolved.providers,
      variants: resolved.variants,
      pages: resolved.pages,
      concurrency: resolved.concurrency,
      passes: resolved.passes,
    },
  };
}
