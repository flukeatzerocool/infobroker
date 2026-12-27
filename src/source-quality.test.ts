// @implements REQ-020h allowlist-restrict allowlist-prefer
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  applyDomainPolicy,
  filterBlocked,
  hostOf,
  isBlocked,
  matchesDomain,
  matchesPolicy,
  qualityScore,
  qualityTier,
  type SourceQualityConfig,
} from "./source-quality.js";

const BASE: SourceQualityConfig = {
  enabled: true,
  weight: 0.15,
  primary_source_suffixes: [".gov", ".edu"],
  trusted_domains: ["nature.com"],
  low_quality_domains: ["contentfarm.example"],
  blocklist: ["blocked.example", "*.wild.example"],
};

describe("source-quality matching (REQ-020h)", () => {
  it("extracts a lowercase host without www", () => {
    expect(hostOf("https://WWW.Example.COM/a/b")).toBe("example.com");
    expect(hostOf("ftp://example.com/x")).toBeNull();
    expect(hostOf("not a url")).toBeNull();
    expect(hostOf(undefined)).toBeNull();
  });

  it("matches a domain and its subdomains case-insensitively", () => {
    expect(matchesDomain("example.com", "Example.com")).toBe(true);
    expect(matchesDomain("news.example.com", "example.com")).toBe(true);
    expect(matchesDomain("example.com.evil.test", "example.com")).toBe(false);
  });

  it("treats a wildcard as subdomains only", () => {
    expect(matchesDomain("a.wild.example", "*.wild.example")).toBe(true);
    expect(matchesDomain("wild.example", "*.wild.example")).toBe(false);
  });
});

describe("source-quality blocklist (REQ-020h)", () => {
  it("blocks exact, subdomain, and wildcard hosts", () => {
    expect(isBlocked("https://blocked.example/page", BASE)).toBe(true);
    expect(isBlocked("https://news.blocked.example/page", BASE)).toBe(true);
    expect(isBlocked("https://a.wild.example/page", BASE)).toBe(true);
    expect(isBlocked("https://wild.example/page", BASE)).toBe(false);
    expect(isBlocked("https://allowed.example/page", BASE)).toBe(false);
  });

  it("never blocks a malformed URL and ignores an empty config", () => {
    expect(isBlocked("not a url", BASE)).toBe(false);
    expect(isBlocked("https://blocked.example/page", { ...BASE, enabled: false })).toBe(false);
    expect(isBlocked("https://blocked.example/page", { ...BASE, blocklist: [] })).toBe(false);
  });

  it("filters and reports the number excluded", () => {
    const results = [
      { url: "https://blocked.example/1" },
      { url: "https://ok.example/2" },
      { url: "https://a.wild.example/3" },
      { url: undefined },
    ];
    const { kept, blocked } = filterBlocked(results, BASE);
    expect(blocked).toBe(2);
    expect(kept.map((r) => r.url)).toEqual(["https://ok.example/2", undefined]);
  });
});

describe("source-quality ordering (REQ-020h)", () => {
  it("scores primary and trusted domains above neutral, low-quality below", () => {
    expect(qualityScore("https://agency.gov/report", BASE)).toBe(1);
    expect(qualityScore("https://www.nature.com/article", BASE)).toBe(0.6);
    expect(qualityScore("https://contentfarm.example/x", BASE)).toBe(-1);
    expect(qualityScore("https://news.example/x", BASE)).toBe(0);
  });

  it("classifies quality tiers for annotation", () => {
    expect(qualityTier("https://agency.gov/report", BASE)).toBe("primary");
    expect(qualityTier("https://www.nature.com/article", BASE)).toBe("trusted");
    expect(qualityTier("https://contentfarm.example/x", BASE)).toBe("low");
    expect(qualityTier("https://news.example/x", BASE)).toBe("unknown");
    expect(qualityTier("https://blocked.example/x", BASE)).toBe("blocked");
  });

  it("returns zero when disabled or the URL is invalid", () => {
    expect(qualityScore("https://agency.gov/report", { ...BASE, enabled: false })).toBe(0);
    expect(qualityScore("not a url", BASE)).toBe(0);
  });
});

describe("caller domain policy (REQ-020h)", () => {
  const rows = [
    { url: "https://arxiv.org/abs/1" },
    { url: "https://news.example.com/a" },
    { url: "https://blog.example.com/b" },
  ];

  it("allowlist restrict returns only matching hosts and reports the excluded count", () => {
    const out = applyDomainPolicy(rows, { include: ["arxiv.org"], mode: "restrict" });
    expect(out.kept.map((row) => row.url)).toEqual(["https://arxiv.org/abs/1"]);
    expect(out.excluded).toBe(2);
  });

  it("allowlist prefer ranks matching hosts first without excluding any", () => {
    const out = applyDomainPolicy(rows, { include: ["example.com"], mode: "prefer" });
    expect(out.kept).toHaveLength(3);
    expect(out.excluded).toBe(0);
    expect(out.matched).toBe(2);
    expect(matchesPolicy("https://example.com/x", { include: ["example.com"], mode: "prefer" })).toBe(true);
    expect(matchesPolicy("https://other.test/x", { include: ["example.com"], mode: "prefer" })).toBe(false);
  });

  it("matches subdomains and is case-insensitive like the blocklist", () => {
    const out = applyDomainPolicy(rows, { include: ["EXAMPLE.COM"], mode: "restrict" });
    expect(out.kept).toHaveLength(2);
  });

  it("is a no-op with no policy or an empty include list", () => {
    expect(applyDomainPolicy(rows).kept).toHaveLength(3);
    expect(applyDomainPolicy(rows, { include: [], mode: "restrict" }).excluded).toBe(0);
  });
});

describe("quality tier precedence (CR-11)", () => {
  const config: SourceQualityConfig = {
    enabled: true,
    weight: 0.35,
    primary_source_suffixes: [".gov", ".edu", ".int"],
    trusted_domains: ["who.int", "nature.com"],
    low_quality_domains: ["reddit.com"],
    blocklist: [],
  };

  it("scores a primary-suffix domain as primary even when also trusted", () => {
    expect(qualityTier("https://who.int/news", config)).toBe("primary");
    expect(qualityScore("https://who.int/news", config)).toBe(1);
    expect(qualityTier("https://www.who.int/news", config)).toBe("primary");
    expect(qualityScore("https://www.who.int/news", config)).toBe(1);
  });

  it("keeps low-quality ahead of a primary suffix and blocklist ahead of low", () => {
    const overlap: SourceQualityConfig = {
      ...config,
      trusted_domains: ["nature.com"],
      low_quality_domains: ["polluted.int"],
      blocklist: ["blocked.int"],
    };
    expect(qualityTier("https://polluted.int/x", overlap)).toBe("low");
    expect(qualityScore("https://polluted.int/x", overlap)).toBe(-1);
    expect(qualityTier("https://blocked.int/x", overlap)).toBe("blocked");
  });
});

describe("shipped authority policy invariants (CR-11)", () => {
  const shipped = JSON.parse(readFileSync(join(import.meta.dirname, "..", "config.json"), "utf-8")) as {
    source_quality: SourceQualityConfig;
    corroboration: {
      contradiction_min_weight: number;
      authority: { domain_overrides: Record<string, number> };
    };
  };

  it("covers every low-quality domain with a sub-threshold override and every trusted domain at 0.9+", () => {
    const overrides = shipped.corroboration.authority.domain_overrides;
    const ceiling = Math.min(shipped.corroboration.contradiction_min_weight - 0.05, 0.2);
    for (const domain of shipped.source_quality.low_quality_domains ?? []) {
      expect(overrides[domain], `low-quality domain ${domain} has no override`).toBeDefined();
      expect(overrides[domain]!, `low-quality override ${domain}`).toBeLessThanOrEqual(ceiling);
    }
    for (const domain of shipped.source_quality.trusted_domains ?? []) {
      expect(overrides[domain], `trusted domain ${domain} has no override`).toBeDefined();
      expect(overrides[domain]!, `trusted override ${domain}`).toBeGreaterThanOrEqual(0.9);
    }
  });

  it("keeps every override key intentional (trusted, low, or a primary-suffix host)", () => {
    const overrides = Object.keys(shipped.corroboration.authority.domain_overrides);
    const trusted = new Set(shipped.source_quality.trusted_domains ?? []);
    const low = new Set(shipped.source_quality.low_quality_domains ?? []);
    const suffixes = shipped.source_quality.primary_source_suffixes ?? [];
    for (const key of overrides) {
      const intentional = trusted.has(key) || low.has(key) || suffixes.some((suffix) => key.endsWith(suffix));
      expect(intentional, `unexpected domain override ${key}`).toBe(true);
    }
  });
});
