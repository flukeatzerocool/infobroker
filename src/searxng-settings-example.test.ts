// @implements REQ-011 REQ-141
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { load } from "js-yaml";

const ROOT = join(import.meta.dirname, "..");

describe("SearXNG settings example (REQ-011)", () => {
  const doc = load(readFileSync(join(ROOT, "docs", "searxng-settings.example.yml"), "utf-8")) as {
    use_default_settings?: boolean;
    general?: { contact_url?: string };
    search?: {
      formats?: string[];
      suspended_times?: Record<string, number>;
    };
    outgoing?: { request_timeout?: number };
    engines?: Array<{ name?: string; disabled?: boolean; weight?: number }>;
  };

  it("pins the required schema keys", () => {
    expect(doc.use_default_settings).toBe(true);
    expect(doc.general?.contact_url).toMatch(/^mailto:/);
    expect(doc.search?.formats).toEqual(["html", "json"]);
    expect(doc.search?.suspended_times).toEqual({
      SearxEngineCaptcha: 3600,
      SearxEngineTooManyRequests: 600,
      SearxEngineAccessDenied: 1800,
    });
    expect(doc.outgoing?.request_timeout).toBe(3.0);
  });

  it("enables Bing and Yahoo and disables DuckDuckGo and Google CSE", () => {
    const byName = new Map((doc.engines ?? []).map((engine) => [engine.name, engine]));
    expect(byName.get("bing")).toMatchObject({ disabled: false, weight: 1.0 });
    expect(byName.get("yahoo")).toMatchObject({ disabled: false, weight: 0.8 });
    expect(byName.get("duckduckgo")).toMatchObject({ disabled: true });
    expect(byName.get("google cse")).toMatchObject({ disabled: true });
  });
});
