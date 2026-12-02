// @implements REQ-020a REQ-020c REQ-020d REQ-031a REQ-128
import { getDispatchChain, getConfig } from "./config.js";

// Which of the filter-style options a provider actually honors. Used by
// REQ-020d to report parameters silently dropped by the serving provider.
// `max_results` is deliberately absent: it is enforced server-side.
// `content_type` is absent too: the server applies it as a post-filter and
// reports it under `server_filters` rather than as an ignored parameter.
export const SUPPORTED_OPTIONS: Record<
  string,
  { time_range?: boolean; page?: boolean; safe_search?: boolean; region?: boolean; language?: boolean }
> = {
  duckduckgo: { time_range: true, safe_search: true, region: true },
  wikipedia: { language: true, page: true },
  wiktionary: { language: true },
  wikidata: { language: true },
  gdelt: { language: true, time_range: true },
  searxng: { language: true },
  mojeek: { page: true },
  arxiv: { page: true, time_range: true },
  semantic_scholar: { page: true },
  openalex: { page: true, time_range: true },
  crossref: { page: true, time_range: true },
  europe_pmc: { time_range: true },
  github: { time_range: true },
  hacker_news: { time_range: true },
  sec_edgar: { time_range: true },
  exa: { time_range: true },
  tavily: { time_range: true },
  // Yep reads `region` (location), `time_range`, and `language`; it applies
  // `safe_search` only for the `strict` value, so `off` stays ignored.
  yep: { time_range: true, region: true, language: true },
};

export function ignoredParams(
  provider: string,
  opts: { safe_search?: string; time_range?: string; page?: number; content_type?: string; region?: string; language?: string },
): string[] {
  const supported = SUPPORTED_OPTIONS[provider] ?? {};
  const ignored: string[] = [];
  if (opts.time_range && !supported.time_range) ignored.push("time_range");
  if (opts.page !== undefined && opts.page > 1 && !supported.page) ignored.push("page");
  if (opts.safe_search === "off" && !supported.safe_search) ignored.push("safe_search");
  if (opts.region && !supported.region) ignored.push("region");
  if (opts.language && !supported.language) ignored.push("language");
  return ignored;
}

// REQ-020c: order two providers by observed latency. Antisymmetric by
// construction: an unmeasured provider sorts after a measured one, and two
// unmeasured providers tie so the stable sort keeps configuration order.
export function compareByLatency(
  a: string,
  b: string,
  getLatency: (slug: string) => number,
): number {
  const la = getLatency(a);
  const lb = getLatency(b);
  if (la === 0 && lb === 0) return 0;
  if (la === 0) return 1;
  if (lb === 0) return -1;
  return la - lb;
}

export function selectChain(
  chain: string[],
  priority: string | undefined,
  getLatency: (slug: string) => number,
): string[] {
  const config = getConfig();
  let selected = chain;
  if (priority === "privacy") {
    const privacyChain = getDispatchChain("privacy_critical");
    if (privacyChain.length > 0) {
      selected = privacyChain;
    }
  } else if (priority === "free_only") {
    const filtered = chain.filter((slug) => {
      const p = config.providers[slug];
      return p && p.tier !== "keyed_http" && p.tier !== "self_hosted_http";
    });
    if (filtered.length > 0) {
      selected = filtered;
    } else {
      selected = getDispatchChain("general_web").filter((slug) => {
        const p = config.providers[slug];
        return p && p.tier !== "keyed_http" && p.tier !== "self_hosted_http";
      });
    }
  } else if (priority === "speed") {
    selected = [...chain].sort((a, b) => compareByLatency(a, b, getLatency));
  }
  return selected.slice(0, config.output.fallback_depth);
}

// REQ-020a / §7.3: demote providers at quota warning (≥80% usage) to the tail
// of the chain so they are tried only after non-warning providers, without
// dropping them entirely (only exhausted providers are dropped).
export function demoteQuotaWarnings(
  chain: string[],
  isQuotaWarned: (slug: string) => boolean,
): string[] {
  const warned: string[] = [];
  const clean: string[] = [];
  for (const slug of chain) {
    if (isQuotaWarned(slug)) warned.push(slug);
    else clean.push(slug);
  }
  return [...clean, ...warned];
}

// REQ-031a: when a non-general_web task chain exhausts, the server retries the
// general_web chain before failing. Providers already attempted in the serving
// chain are excluded so they are not re-tried. The general_web task itself has
// no cross-task fallback (it is already the general chain).
export function crossTaskFallbackChain(
  taskType: string,
  attempted: string[],
  generalChain: string[],
): string[] {
  if (taskType === "general_web") return [];
  const attemptedSet = new Set(attempted);
  return generalChain.filter((slug) => !attemptedSet.has(slug));
}

// REQ-031: after the serving chain (and its cross-task fallback) ends, a
// search-capable provider that was never attempted can still answer — most
// often a keyed provider when every keyless one is blocked. The rescue is
// bounded by the same fallback depth and ordered by configured priority.
const RESCUE_CAPABILITIES = new Set(["web_search", "semantic", "synthesis"]);

export function rescueChain(
  attempted: string[],
  providers: Record<string, { capabilities: string[]; priority: number }>,
  usable: (slug: string) => boolean,
  depth: number,
): string[] {
  const seen = new Set(attempted);
  return Object.entries(providers)
    .filter(([slug, provider]) =>
      !seen.has(slug) &&
      provider.capabilities.some((capability) => RESCUE_CAPABILITIES.has(capability)) &&
      usable(slug)
    )
    .sort((a, b) => a[1].priority - b[1].priority)
    .map(([slug]) => slug)
    .slice(0, Math.max(0, depth));
}

// REQ-128: when a caller restricts the result language, put providers that
// honor it ahead of those that would report it as ignored, preserving the
// relative order within each group.
export function preferLanguageCapable(chain: string[], language?: string): string[] {
  if (!language) return chain;
  const capable: string[] = [];
  const rest: string[] = [];
  for (const slug of chain) {
    if (SUPPORTED_OPTIONS[slug]?.language) capable.push(slug);
    else rest.push(slug);
  }
  return capable.length > 0 ? [...capable, ...rest] : chain;
}

// REQ-128: report every selected provider that cannot honor the requested
// language. The serving provider is excluded because its loss is already
// named in `ignored_params` (REQ-020d).
export function languageUnsupportedProviders(
  chain: string[],
  serving: string,
  language?: string,
): string[] {
  if (!language) return [];
  const seen = new Set<string>();
  const unsupported: string[] = [];
  for (const slug of chain) {
    if (slug === serving || seen.has(slug)) continue;
    seen.add(slug);
    if (!SUPPORTED_OPTIONS[slug]?.language) unsupported.push(slug);
  }
  return unsupported;
}

/**
 * REQ-020a: the reserve tier is gated on the configured primary's health, as
 * REQ-034 defines it (quota warning or exhaustion). The primary is taken from
 * the chain before any health reordering, so a healthy provider that sorted to
 * the front does not hide an unhealthy primary.
 */
export function reserveTierFor(
  chain: string[],
  reserve: string[],
  quota: (slug: string) => { warning: boolean; exhausted: boolean } | undefined,
  usable: (slug: string) => boolean,
  depth: number,
): string[] {
  const primary = chain[0];
  const state = primary ? quota(primary) : undefined;
  const unhealthy = state !== undefined && (state.warning || state.exhausted);
  return appendReserveChain(chain, reserve, unhealthy, usable, depth);
}

export type ProviderHealth = "healthy" | "half-open" | "open";

/**
 * REQ-038: order a chain by observed health. A healthy provider keeps its
 * configured position, a half-open provider moves behind every healthy one
 * (its probe runs only after they are tried), and an open provider is last.
 */
export function orderByHealth(
  chain: string[],
  health: (slug: string) => ProviderHealth,
): string[] {
  const rank: Record<ProviderHealth, number> = { healthy: 0, "half-open": 1, open: 2 };
  return [...chain].sort((a, b) => rank[health(a)] - rank[health(b)]);
}

/**
 * REQ-020a: when the primary is unhealthy, the configured reserve tier fills
 * the tail of the chain up to `depth`. Reserve providers already present are
 * not duplicated, and a chain already at the bound has its last entries
 * displaced by the reserve rather than dropping the tier entirely.
 */
export function appendReserveChain(
  chain: string[],
  reserve: string[],
  primaryUnhealthy: boolean,
  usable: (slug: string) => boolean,
  depth: number,
): string[] {
  if (!primaryUnhealthy) return chain;
  const bound = Math.max(1, depth);
  const seen = new Set(chain);
  const added = reserve.filter((slug) => !seen.has(slug) && usable(slug)).slice(0, bound);
  if (added.length === 0) return chain;
  if (chain.length + added.length <= bound) return [...chain, ...added];
  // Full chain: the reserve takes the tail, so the primary order is preserved
  // ahead of it and the total never exceeds the configured fallback depth.
  return [...chain.slice(0, Math.max(0, bound - added.length)), ...added];
}
