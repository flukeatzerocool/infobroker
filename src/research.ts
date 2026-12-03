// @implements REQ-020f REQ-020l
// Research-compile assembly for `search_web` (REQ-020f): one call derives
// multiple search variants, searches each, and groups the ranked results by
// originating variant with provenance. The per-variant search is injected so
// the variant derivation, envelope parsing, and grouping are unit-testable
// without network access. Bounded variant/page counts come from config.
import { deriveExpansions } from "./expand.js";
import type { EffortBudget, SearchResult } from "./types.js";

export interface ParsedSearchEnvelope {
  status?: string;
  provider?: string;
  results?: SearchResult[];
  meta?: { pages_read?: number };
}

// Parse a `[OK]`/`[ERROR]`-prefixed JSON envelope, falling back to an error
// envelope when the text is not a parseable result body (REQ-002).
export function parseEnvelope(text: string): ParsedSearchEnvelope {
  try {
    const body = text.startsWith("[OK] ") ? text.slice(5) : text.startsWith("[ERROR] ") ? text.slice(8) : text;
    return JSON.parse(body);
  } catch {
    return { status: "error", provider: "", results: [] };
  }
}

export function deriveResearchVariants(query: string, maxVariants: number, suggestions: string[] = []): string[] {
  const base = deriveExpansions(query, suggestions, maxVariants);
  if (base.length >= 2 || maxVariants <= 1) return base;
  // REQ-020f: a keyphrase query whose stopword-stripped form equals the query
  // still needs multiple variants, so relax it to its content keywords.
  const keywords = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}'-]+/u)
    .filter((word) => word.length >= 3);
  if (new Set(keywords).size < 2) return base;
  const variants = [...base];
  for (const keyword of keywords) {
    if (variants.length >= maxVariants) break;
    if (!variants.some((variant) => variant.toLowerCase() === keyword)) variants.push(keyword);
  }
  return variants;
}

/** REQ-020l: the tier's variant and per-variant page counts, bounded by config. */
export function resolveResearchBudget(
  budget: EffortBudget,
  caps: { max_variants?: number; max_pages_per_variant?: number }
): { variants: number; pagesPerVariant: number } {
  return {
    variants: Math.min(budget.variants, caps.max_variants ?? budget.variants),
    pagesPerVariant: Math.min(budget.pages, caps.max_pages_per_variant ?? budget.pages),
  };
}

export interface ResearchGroup {
  variant: string;
  status: string;
  provider?: string;
  results: SearchResult[];
  pages_read?: number;
}

export interface ResearchCompileResult {
  groups: ResearchGroup[];
  wall_ms: number;
  max_in_flight: number;
}

// REQ-020f: the resolved effort tier's read concurrency wins; otherwise the
// configured research cap applies, then the default of 4.
export function resolveResearchConcurrency(tierConcurrency?: number, configConcurrency?: number): number {
  const resolved = tierConcurrency ?? configConcurrency ?? 4;
  return Number.isFinite(resolved) ? Math.max(1, Math.floor(resolved)) : 4;
}

// Group each variant's search outcome. Variants run in a bounded worker pool so
// the compile overlaps its searches while no more than the cap are in flight;
// groups keep input order. A thrown variant search becomes that variant's
// failure and does not reject the compile (REQ-020f).
export async function compileResearchGroups(
  variants: string[],
  fetchVariant: (variant: string) => Promise<string>,
  options: { concurrency?: number } = {},
): Promise<ResearchCompileResult> {
  const cap = Math.min(resolveResearchConcurrency(options.concurrency), variants.length);
  const groups = new Array<ResearchGroup>(variants.length);
  const started = Date.now();
  let next = 0;
  let inFlight = 0;
  let maxInFlight = 0;

  const worker = async (): Promise<void> => {
    while (next < variants.length) {
      const index = next++;
      const variant = variants[index]!;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        const parsed = parseEnvelope(await fetchVariant(variant));
        groups[index] = {
          variant,
          status: parsed.status ?? "error",
          provider: parsed.provider,
          results: parsed.results ?? [],
          ...(parsed.meta?.pages_read !== undefined ? { pages_read: parsed.meta.pages_read } : {}),
        };
      } catch {
        // A thrown variant search is reported as that variant's failure;
        // every other group still returns (REQ-020f).
        groups[index] = { variant, status: "error", results: [] };
      } finally {
        inFlight -= 1;
      }
    }
  };

  await Promise.all(Array.from({ length: cap }, () => worker()));
  return { groups, wall_ms: Date.now() - started, max_in_flight: maxInFlight };
}
