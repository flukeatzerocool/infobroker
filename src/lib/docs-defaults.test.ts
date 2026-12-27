// @implements REQ-055
// docs-defaults.test.ts — prose claims in the written contract that must agree
// with the shipped config and tool schemas. Each assertion binds one claim the
// increment touched; the defaults register's scalar rows are covered separately
// by scalarRegisterMismatches (user-surface.ts).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..");
const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf-8");
const config = JSON.parse(read("config.json")) as {
  corroboration: { max_iterations: number; max_http_calls: number };
  providers: { duckduckgo?: { rate_limit?: { jitter_ms?: number } } };
  dispatch: { news: string[] };
  source_quality: { weight: number };
  search: { rerank: { enabled: boolean } };
  fetch: { default_max_chars: number };
};

const spec = read("infobroker.md");
const readme = read("README.md");
const register = read("docs/defaults-register.md");
const tune = read("skills/infobroker/references/config-tune.md");
const verifyTool = read("src/tools/verify-claims.ts");

function reqBody(id: string): string {
  const match = new RegExp(`\\*\\*${id} —[^\\n]*\\n([\\s\\S]*?)(?=\\n\\*\\*REQ-|\\n## )`).exec(spec);
  return match?.[1] ?? "";
}

describe("docs/defaults alignment", () => {
  test("reranker default wording matches config.search.rerank.enabled", () => {
    expect(config.search.rerank.enabled).toBe(true);
    expect(reqBody("REQ-020n")).toContain("SHALL be enabled by default in configuration");
    expect(readme).toContain("enabled by default; set `enabled: false` to disable");
    expect(register).toContain("The stage is enabled by default");
    expect(register).toContain("D-214");
    expect(register).not.toContain("opt-in and off by default");
  });

  test("verify defaults match config and the tool schema", () => {
    expect(config.corroboration.max_iterations).toBe(3);
    expect(config.corroboration.max_http_calls).toBe(15);
    expect(spec).toContain("iterations (default 3) and total HTTP calls per invocation (default 15)");
    expect(spec).not.toContain("iterations (default 5)");
    expect(spec).not.toContain("total HTTP calls per invocation (default 30)");
    expect(spec).toContain("max_iterations=3");
    expect(spec).toContain("- `max_iterations` defaults to 3, capped at 10.");
    expect(spec).toContain("Max total HTTP calls per `verify_claims` invocation: 15.");
    expect(verifyTool).toContain(`.default(${config.corroboration.max_iterations})`);
  });

  test("DuckDuckGo jitter doc matches config", () => {
    const jitter = config.providers.duckduckgo?.rate_limit?.jitter_ms;
    expect(jitter).toBe(1500);
    expect(tune).toContain(`DDG: ${jitter}`);
  });

  test("news chain doc includes searxng and matches config", () => {
    expect(config.dispatch.news[0]).toBe("searxng");
    const newsRow = tune.split("\n").find((line) => line.startsWith("| `news` |")) ?? "";
    expect(newsRow).toContain("searxng");
    expect(newsRow.indexOf("searxng")).toBeLessThan(newsRow.indexOf("duckduckgo"));
  });

  test("source-quality example weight matches config", () => {
    expect(config.source_quality.weight).toBe(0.35);
    expect(readme).toContain(`"weight": ${config.source_quality.weight}`);
  });

  test("shared runtime state wording names provider-state.sqlite for pacing and slots", () => {
    const flat = tune.replace(/\s+/g, " ");
    expect(flat.toLowerCase()).toContain("pacing windows and concurrency slots are shared in `provider-state.sqlite`");
    expect(tune).not.toContain("Per-process rate limits stay in memory");
  });

  test("preservation archive wording is conditional on required archive copies", () => {
    expect(register).toContain("set `true` only when archive copies are required");
  });

  test("fetch default cap prose matches config.fetch.default_max_chars", () => {
    expect(config.fetch.default_max_chars).toBe(20000);
    expect(reqBody("REQ-021")).not.toContain("(default 50000)");
    expect(reqBody("REQ-021")).toContain("Omitted `max_length` SHALL use the configured fetch limit");
    expect(readme).toContain("truncated to 20,000 characters by default");
    expect(readme).not.toContain("truncated to 50,000 characters by default");
  });
});
