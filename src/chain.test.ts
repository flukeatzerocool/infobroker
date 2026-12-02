// @implements REQ-020c REQ-020d REQ-031a REQ-034 REQ-128
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./config.js", () => ({
  getConfig: vi.fn(),
  getDispatchChain: vi.fn(),
}));

import { getConfig, getDispatchChain } from "./config.js";
import { selectChain, ignoredParams, demoteQuotaWarnings, crossTaskFallbackChain, preferLanguageCapable, languageUnsupportedProviders, compareByLatency, rescueChain, appendReserveChain, orderByHealth, reserveTierFor } from "./chain.js";

function makeProvider(tier: string) {
  return { tier, enabled: true, capabilities: ["web_search"], rate_limit: {}, priority: 10 };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("selectChain", () => {
  it("returns the default chain for quality or omitted priority", () => {
    const chain = ["tavily", "duckduckgo", "wiby"];
    vi.mocked(getConfig).mockReturnValue({ providers: {}, dispatch: {}, output: { fallback_depth: 10 } } as any);
    expect(selectChain(chain, "quality", () => 0)).toEqual(chain);
    expect(selectChain(chain, undefined, () => 0)).toEqual(chain);
  });

  it("routes privacy priority to the privacy_critical chain", () => {
    vi.mocked(getConfig).mockReturnValue({ providers: {}, dispatch: {}, output: { fallback_depth: 10 } } as any);
    vi.mocked(getDispatchChain).mockReturnValue(["duckduckgo", "searxng", "wiby"]);
    expect(selectChain(["tavily", "duckduckgo"], "privacy", () => 0)).toEqual(["duckduckgo", "searxng", "wiby"]);
  });

  it("falls back to the given chain when privacy_critical is empty", () => {
    vi.mocked(getConfig).mockReturnValue({ providers: {}, dispatch: {}, output: { fallback_depth: 10 } } as any);
    vi.mocked(getDispatchChain).mockReturnValue([]);
    expect(selectChain(["tavily", "duckduckgo"], "privacy", () => 0)).toEqual(["tavily", "duckduckgo"]);
  });

  it("free_only excludes keyed and self-hosted providers", () => {
    vi.mocked(getConfig).mockReturnValue({
      providers: {
        tavily: makeProvider("keyed_http"),
        duckduckgo: makeProvider("builtin"),
        wiby: makeProvider("builtin"),
        searxng: makeProvider("self_hosted_http"),
      },
      dispatch: { general_web: ["duckduckgo", "wiby"] },
      output: { fallback_depth: 10 },
    } as any);
    expect(selectChain(["tavily", "duckduckgo", "wiby", "searxng"], "free_only", () => 0))
      .toEqual(["duckduckgo", "wiby"]);
  });

  it("speed orders providers by ascending latency", () => {
    vi.mocked(getConfig).mockReturnValue({ providers: {}, dispatch: {}, output: { fallback_depth: 10 } } as any);
    const latencies: Record<string, number> = { a: 500, b: 100, c: 300 };
    expect(selectChain(["a", "b", "c"], "speed", (s) => latencies[s] ?? 0)).toEqual(["b", "c", "a"]);
  });

  it("caps the chain at the configured fallback_depth", () => {
    vi.mocked(getConfig).mockReturnValue({ providers: {}, dispatch: {}, output: { fallback_depth: 2 } } as any);
    expect(selectChain(["tavily", "duckduckgo", "wiby", "wikipedia"], undefined, () => 0))
      .toEqual(["tavily", "duckduckgo"]);
  });
});

describe("crossTaskFallbackChain", () => {
  it("returns the general_web chain minus attempted providers for a non-general task", () => {
    expect(crossTaskFallbackChain("academic", ["semantic_scholar", "arxiv"], ["duckduckgo", "wiby", "wikipedia"]))
      .toEqual(["duckduckgo", "wiby", "wikipedia"]);
  });

  it("excludes providers already attempted in the serving chain", () => {
    expect(crossTaskFallbackChain("academic", ["duckduckgo"], ["duckduckgo", "wiby"]))
      .toEqual(["wiby"]);
  });

  it("returns an empty chain for the general_web task itself", () => {
    expect(crossTaskFallbackChain("general_web", ["duckduckgo"], ["wiby"])).toEqual([]);
  });
});

describe("demoteQuotaWarnings", () => {
  it("moves warning providers to the tail, preserving relative order", () => {
    expect(demoteQuotaWarnings(["a", "b", "c"], (s) => s === "b"))
      .toEqual(["a", "c", "b"]);
  });

  it("returns the chain unchanged when nothing is warned", () => {
    expect(demoteQuotaWarnings(["a", "b", "c"], () => false)).toEqual(["a", "b", "c"]);
  });

  it("keeps all warning providers when every provider is warned", () => {
    expect(demoteQuotaWarnings(["a", "b"], () => true)).toEqual(["a", "b"]);
  });
});

describe("ignoredParams", () => {
  it("returns empty when the provider supports all supplied params", () => {
    expect(ignoredParams("duckduckgo", { time_range: "week", safe_search: "on" })).toEqual([]);
  });

  it("flags time_range for providers that ignore it", () => {
    expect(ignoredParams("wikipedia", { time_range: "week" })).toEqual(["time_range"]);
  });

  it("flags page > 1 for providers without pagination support", () => {
    expect(ignoredParams("wiktionary", { page: 2 })).toEqual(["page"]);
  });

  it("does not flag page for providers with an offset (REQ-020d)", () => {
    for (const slug of ["wikipedia", "arxiv", "semantic_scholar", "openalex", "crossref"]) {
      expect(ignoredParams(slug, { page: 3 }), slug).toEqual([]);
    }
  });

  it("does not flag page 1 as ignored", () => {
    expect(ignoredParams("wikipedia", { page: 1 })).toEqual([]);
  });

  it("flags safe_search off for providers that ignore it", () => {
    expect(ignoredParams("wikipedia", { safe_search: "off" })).toEqual(["safe_search"]);
  });

  it("does not flag safe_search on", () => {
    expect(ignoredParams("wikipedia", { safe_search: "on" })).toEqual([]);
  });

  it("does not flag content_type: the server applies it (REQ-020d)", () => {
    expect(ignoredParams("duckduckgo", { content_type: "docs" })).toEqual([]);
  });

  it("does not flag content_type when it is 'all'", () => {
    expect(ignoredParams("duckduckgo", { content_type: "all" })).toEqual([]);
  });

  it("flags region for providers that do not honor it", () => {
    expect(ignoredParams("wikipedia", { region: "DE" })).toEqual(["region"]);
  });

  it("does not flag region for providers that honor it", () => {
    expect(ignoredParams("duckduckgo", { region: "de-de" })).toEqual([]);
  });

  it("does not flag region or time_range for DuckDuckGo, which honors both (REQ-020d)", () => {
    expect(ignoredParams("duckduckgo", { region: "DE", time_range: "week" })).toEqual([]);
  });

  it("flags safe_search off for SearXNG, which does not advertise it (REQ-020d)", () => {
    expect(ignoredParams("searxng", { safe_search: "off" })).toEqual(["safe_search"]);
  });
});

describe("preferLanguageCapable (REQ-128)", () => {
  it("moves language-capable providers ahead without dropping others", () => {
    expect(preferLanguageCapable(["duckduckgo", "wikipedia", "wiby"], "de")).toEqual([
      "wikipedia",
      "duckduckgo",
      "wiby",
    ]);
  });

  it("preserves order when no language is requested", () => {
    const chain = ["duckduckgo", "wikipedia"];
    expect(preferLanguageCapable(chain, undefined)).toEqual(chain);
  });
});

// F-R3-2 / REQ-020c: an unmeasured provider keeps its configuration order and
// the comparator is antisymmetric.
describe("speed tie order (REQ-020c)", () => {
  it("keeps configuration order when both providers are unmeasured", () => {
    vi.mocked(getConfig).mockReturnValue({ providers: {}, dispatch: {}, output: { fallback_depth: 10 } } as any);
    expect(selectChain(["a", "b", "c"], "speed", () => 0)).toEqual(["a", "b", "c"]);
    expect(selectChain(["c", "b", "a"], "speed", () => 0)).toEqual(["c", "b", "a"]);
  });

  it("compares antisymmetrically, with unmeasured providers tying", () => {
    const latency = (slug: string) => (slug === "a" ? 120 : 0);
    expect(compareByLatency("a", "a", latency)).toBe(0);
    expect(compareByLatency("b", "b", latency)).toBe(0);
    expect(compareByLatency("a", "b", latency)).toBe(-1);
    expect(compareByLatency("b", "a", latency)).toBe(1);
    expect(compareByLatency("b", "c", latency)).toBe(0);
  });

  it("is antisymmetric for a measured and an unmeasured provider", () => {
    vi.mocked(getConfig).mockReturnValue({ providers: {}, dispatch: {}, output: { fallback_depth: 10 } } as any);
    const latency = (slug: string) => (slug === "a" ? 120 : 0);
    expect(selectChain(["a", "b"], "speed", latency)).toEqual(["a", "b"]);
    expect(selectChain(["b", "a"], "speed", latency)).toEqual(["a", "b"]);
  });
});

// F-R3-20 / REQ-128: every chain provider that cannot honor the language is
// reported, excluding the serving provider.
describe("languageUnsupportedProviders (REQ-128)", () => {
  it("lists non-capable providers in chain order, excluding the server", () => {
    const chain = ["duckduckgo", "wiby", "wikipedia"];
    expect(languageUnsupportedProviders(chain, "duckduckgo", "fr")).toEqual(["wiby"]);
  });

  it("returns an empty list when no language is requested or every provider is capable", () => {
    expect(languageUnsupportedProviders(["duckduckgo", "wiby"], "duckduckgo", undefined)).toEqual([]);
    expect(languageUnsupportedProviders(["wikipedia", "wiktionary"], "wikipedia", "de")).toEqual([]);
  });
});

// REQ-031: a search-capable provider never attempted can rescue the chain
// after every keyless provider was tried.
describe("rescueChain (REQ-031)", () => {
  const providers = {
    duckduckgo: { capabilities: ["web_search"], priority: 10 },
    searxng: { capabilities: ["web_search"], priority: 30 },
    tavily: { capabilities: ["synthesis"], priority: 31 },
    jina: { capabilities: ["content_fetch"], priority: 5 },
  };

  it("returns unattempted search-capable providers in priority order", () => {
    expect(rescueChain(["duckduckgo"], providers, () => true, 5)).toEqual(["searxng", "tavily"]);
  });

  it("excludes providers that are not usable and respects the depth", () => {
    expect(rescueChain(["duckduckgo"], providers, (slug) => slug !== "searxng", 5)).toEqual(["tavily"]);
    expect(rescueChain(["duckduckgo"], providers, () => true, 1)).toEqual(["searxng"]);
  });

  it("never returns a renderer or an already-attempted provider", () => {
    expect(rescueChain(["duckduckgo", "searxng", "tavily"], providers, () => true, 5)).toEqual([]);
  });
});

// @implements REQ-020a reserve-tier
describe("appendReserveChain (REQ-020a)", () => {
  const usable = () => true;

  it("leaves the chain alone when the primary is healthy", () => {
    expect(appendReserveChain(["a", "b"], ["r1"], false, usable, 5)).toEqual(["a", "b"]);
  });

  it("fills the free slots when the chain is under the bound", () => {
    expect(appendReserveChain(["a", "b"], ["r1", "r2"], true, usable, 5)).toEqual(["a", "b", "r1", "r2"]);
  });

  it("displaces the tail when the chain is already at the bound", () => {
    expect(appendReserveChain(["a", "b", "c", "d", "e"], ["r1", "r2"], true, usable, 5)).toEqual([
      "a", "b", "c", "r1", "r2",
    ]);
  });

  it("does not duplicate a provider already in the chain", () => {
    expect(appendReserveChain(["a", "r1"], ["r1", "r2"], true, usable, 4)).toEqual(["a", "r1", "r2"]);
  });

  it("skips an unusable reserve provider", () => {
    expect(appendReserveChain(["a"], ["r1", "r2"], true, (slug) => slug !== "r1", 5)).toEqual(["a", "r2"]);
  });
});

// @implements REQ-038 health-ordering
describe("orderByHealth (REQ-038)", () => {
  it("moves half-open behind healthy providers and open to the tail", () => {
    const health = (slug: string) => (slug === "open" ? "open" : slug === "half" ? "half-open" : "healthy");
    expect(orderByHealth(["open", "half", "ok"], health)).toEqual(["ok", "half", "open"]);
  });
});

// @implements REQ-020a reserve-tier
describe("reserveTierFor (REQ-020a)", () => {
  // A configuration fixture: it names the primary chain and the reserve slugs,
  // and the quota signal is read for the primary only.
  const config = {
    reserve: ["searxng", "tavily"],
    output: { fallback_depth: 5 },
    providers: { duckduckgo: {}, searxng: {}, tavily: {} },
  };
  const usable = (slug: string) => slug in config.providers;
  const quota = (state: "ok" | "warning" | "exhausted") => (slug: string) =>
    slug === "duckduckgo" ? { warning: state === "warning", exhausted: state === "exhausted" } : undefined;

  it("adds the configured reserve when the primary is quota-warned", () => {
    expect(
      reserveTierFor(["duckduckgo"], config.reserve, quota("warning"), usable, config.output.fallback_depth),
    ).toEqual(["duckduckgo", "searxng", "tavily"]);
  });

  it("adds nothing when the primary is healthy", () => {
    expect(
      reserveTierFor(["duckduckgo"], config.reserve, quota("ok"), usable, config.output.fallback_depth),
    ).toEqual(["duckduckgo"]);
  });

  it("adds the reserve when the primary is exhausted", () => {
    expect(
      reserveTierFor(["duckduckgo"], config.reserve, quota("exhausted"), usable, config.output.fallback_depth),
    ).toEqual(["duckduckgo", "searxng", "tavily"]);
  });

  it("keeps the total at the configured depth", () => {
    const full = ["duckduckgo", "a", "b", "c", "d"];
    const out = reserveTierFor(full, config.reserve, quota("warning"), () => true, config.output.fallback_depth);
    expect(out).toHaveLength(5);
    expect(out.slice(-2)).toEqual(["searxng", "tavily"]);
    expect(out[0]).toBe("duckduckgo");
  });
});
