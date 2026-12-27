// @implements REQ-150 article-manifest
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { validateArticle } from "./lib/article-manifest.js";

const DIR = join(import.meta.dirname, "..", "test-fixtures", "articles");
const read = (name: string) => readFileSync(join(DIR, name), "utf-8");
const errors = (name: string) => validateArticle(read(name)).findings.filter((f) => f.level === "error").map((f) => f.code);

describe("article manifest contract (REQ-150 article-manifest)", () => {
  it("accepts the good article fixture", () => {
    const result = validateArticle(read("good-article.md"));
    expect(result.ok).toBe(true);
    expect(result.findings.filter((f) => f.level === "error")).toEqual([]);
  });

  it.each([
    ["bad-missing-manifest.md", "missing_manifest"],
    ["bad-word-count.md", "word_count"],
    ["bad-prompt-leak.md", "prompt_leak"],
    ["bad-quote.md", "quote_missing"],
    ["bad-unlinked-source.md", "unlinked_source"],
  ])("rejects %s with %s", (file, code) => {
    expect(errors(file)).toContain(code);
  });

  it("rejects a blocked brief-claim phrase in the body", () => {
    const text = read("good-article.md").replace(
      '{"phrase": "Seawalls are always enough", "status": "unsupported"}',
      '{"phrase": "Harbor engineers", "status": "disputed"}',
    );
    expect(validateArticle(text).ok).toBe(false);
  });
});
