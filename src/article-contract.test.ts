// @implements REQ-150 article-manifest
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { validateArticle } from "./lib/article-manifest.js";

const DIR = join(import.meta.dirname, "..", "test-fixtures", "articles");
const read = (name: string) => readFileSync(join(DIR, name), "utf-8");
const errorCodes = (text: string) =>
  validateArticle(text)
    .findings.filter((f) => f.level === "error")
    .map((f) => f.code)
    .sort();
const warningCodes = (text: string) =>
  validateArticle(text)
    .findings.filter((f) => f.level === "warning")
    .map((f) => f.code)
    .sort();
const articleWith = (targetLength: number, body: string) =>
  "```article-manifest\n" +
  JSON.stringify(
    {
      title: "T",
      dek: "D",
      audience: "general",
      voice: "plain",
      target_length: targetLength,
      tolerance: 0.15,
      language: "en",
      as_of: "2026-12-27",
      brief_claims: [],
      quotes: [],
      sources: [],
    },
    null,
    2,
  ) +
  "\n```\n\n# T\n\n" +
  body +
  "\n";
const errors = (name: string) => errorCodes(read(name));

const validGood = read("good-article.md").replace(/"audience": "general reader"/, '"audience": "general"');
const extractManifest = (text: string): Record<string, unknown> =>
  JSON.parse(/```article-manifest\s*\n([\s\S]*?)```/.exec(text)![1]!);
const withManifest = (mutate: (m: Record<string, unknown>) => void) => {
  const m = extractManifest(validGood);
  mutate(m);
  return validGood.replace(
    /```article-manifest\s*\n[\s\S]*?```/,
    "```article-manifest\n" + JSON.stringify(m, null, 2) + "\n```",
  );
};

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

  it.each([
    ["bad-audience.md", ["audience_unknown"]],
    ["bad-manifest-types.md", ["manifest_type"]],
    ["bad-quote-source.md", ["quote_source"]],
    ["bad-as-of.md", ["manifest_date"]],
    ["bad-claim-status.md", ["claim_status"]],
  ])("reports exact error codes for %s", (file, codes) => {
    expect(errorCodes(read(file))).toEqual(codes);
  });

  it("rejects a blocked brief-claim phrase in the body", () => {
    const text = read("good-article.md").replace(
      '{"phrase": "Seawalls are always enough", "status": "unsupported"}',
      '{"phrase": "Harbor engineers", "status": "disputed"}',
    );
    expect(validateArticle(text).ok).toBe(false);
  });
});

describe("article word count definition (REQ-150)", () => {
  it("counts body prose words with headings, code, and link URLs excluded", () => {
    const plain = articleWith(2, "Plain link.");
    const decorated = articleWith(
      2,
      [
        "## A heading with extra words",
        "",
        "Plain [link](https://example.com/a/very/long/path?with=query) `inline code words`",
        "",
        "```js",
        "const many = code; // block words should not count",
        "```",
      ].join("\n"),
    );
    expect(errorCodes(plain)).toEqual([]);
    expect(errorCodes(decorated)).toEqual([]);
  });
});

describe("article style warnings (REQ-150)", () => {
  it("accepts the good article fixture with no findings at all", () => {
    expect(validateArticle(read("good-article.md"))).toEqual({ ok: true, findings: [] });
  });

  it.each([
    [
      "negation",
      17,
      "The plan isn't cheap, it is durable. The fix is not quick, but it is lasting.",
      ["style_negation"],
    ],
    [
      "filler",
      13,
      "It's worth noting that cities change. In today's world the trend continues.",
      ["style_filler"],
    ],
    [
      "intensifier",
      14,
      "The very slow project is really expensive and extremely complex and incredibly late.",
      ["style_intensifier"],
    ],
    [
      "em-dash",
      8,
      "Rates rise — slowly — while cities — quietly — adapt.",
      ["style_emdash"],
    ],
    [
      "contrast regression",
      11,
      "That's not speed. That's sloth. That's not risk. That's waste.",
      ["style_contrast"],
    ],
  ])("warns %s", (_label, targetLength, body, codes) => {
    const result = validateArticle(articleWith(targetLength as number, body as string));
    expect(result.ok).toBe(true);
    expect(warningCodes(articleWith(targetLength as number, body as string))).toEqual(codes);
  });

  it.each([
    ["heading", 2, "## It's worth noting\n\n## In today's world\n\nPlain sentence."],
    ["fenced code", 2, "```text\nIt's worth noting and in today's world.\n```\n\nPlain sentence."],
    ["HTML tag", 2, '<span title="It\'s worth noting and in today\'s world">Plain sentence.</span>'],
    ["link URL portion", 3, '[details](https://example.com "It\'s worth noting and in today\'s world") for context.'],
    [
      "inline code",
      4,
      "Use `the plan is not cheap, it is durable` and `the fix isn't slow, it is quick` as templates.",
    ],
  ])("ignores %s in cleaned prose", (_label, targetLength, body) => {
    const result = validateArticle(articleWith(targetLength as number, body as string));
    expect(result.ok).toBe(true);
    expect(warningCodes(articleWith(targetLength as number, body as string))).toEqual([]);
  });
});

describe("article manifest field validation (REQ-150)", () => {
  it.each([
    [
      "off-list audience",
      (m: Record<string, unknown>) => {
        m.audience = "general reader";
      },
      ["audience_unknown"],
    ],
    [
      "non-number target_length",
      (m: Record<string, unknown>) => {
        m.target_length = "42";
      },
      ["manifest_type"],
    ],
    [
      "unresolved quote source",
      (m: Record<string, unknown>) => {
        m.quotes = [{ text: "The tide table is no longer a planning guide.", source: "S9" }];
      },
      ["quote_source"],
    ],
    [
      "impossible as_of date",
      (m: Record<string, unknown>) => {
        m.as_of = "2026-02-30";
      },
      ["manifest_date"],
    ],
    [
      "non-leap Feb 29",
      (m: Record<string, unknown>) => {
        m.as_of = "2025-02-29";
      },
      ["manifest_date"],
    ],
    [
      "short date form",
      (m: Record<string, unknown>) => {
        m.as_of = "2026-1-5";
      },
      ["manifest_date"],
    ],
    [
      "year zero",
      (m: Record<string, unknown>) => {
        m.as_of = "0000-01-01";
      },
      ["manifest_date"],
    ],
    [
      "month 13",
      (m: Record<string, unknown>) => {
        m.as_of = "2026-13-01";
      },
      ["manifest_date"],
    ],
    [
      "valid leap day",
      (m: Record<string, unknown>) => {
        m.as_of = "2024-02-29";
      },
      [],
    ],
    [
      "invalid claim status",
      (m: Record<string, unknown>) => {
        (m.brief_claims as Array<Record<string, unknown>>)[0]!.status = "maybe";
      },
      ["claim_status"],
    ],
    [
      "missing title",
      (m: Record<string, unknown>) => {
        delete m.title;
      },
      ["manifest_field"],
    ],
    [
      "non-string title",
      (m: Record<string, unknown>) => {
        m.title = 5;
      },
      ["manifest_type"],
    ],
    [
      "whitespace-only title",
      (m: Record<string, unknown>) => {
        m.title = "   ";
      },
      ["manifest_type"],
    ],
    [
      "non-array quotes",
      (m: Record<string, unknown>) => {
        m.quotes = {};
      },
      ["manifest_type"],
    ],
    [
      "non-array sources suppresses semantic checks",
      (m: Record<string, unknown>) => {
        m.sources = {};
      },
      ["manifest_type"],
    ],
    [
      "missing sources suppresses semantic checks",
      (m: Record<string, unknown>) => {
        delete m.sources;
      },
      ["manifest_field"],
    ],
    [
      "malformed quote entry",
      (m: Record<string, unknown>) => {
        m.quotes = [{ text: 5, source: "S1" }];
      },
      ["manifest_type"],
    ],
    [
      "malformed claim entry",
      (m: Record<string, unknown>) => {
        m.brief_claims = [{ status: "unsupported" }];
      },
      ["manifest_type"],
    ],
    [
      "empty claim status",
      (m: Record<string, unknown>) => {
        (m.brief_claims as Array<Record<string, unknown>>)[0]!.status = "";
      },
      ["manifest_type"],
    ],
    [
      "malformed source entry",
      (m: Record<string, unknown>) => {
        m.sources = [{ id: "S1" }];
      },
      ["manifest_type"],
    ],
    [
      "zero target_length",
      (m: Record<string, unknown>) => {
        m.target_length = 0;
      },
      ["manifest_type"],
    ],
    [
      "out-of-range tolerance",
      (m: Record<string, unknown>) => {
        m.tolerance = 1.5;
      },
      ["manifest_type"],
    ],
    [
      "ftp source url",
      (m: Record<string, unknown>) => {
        (m.sources as Array<Record<string, unknown>>)[0]!.url = "ftp://x";
      },
      ["source_invalid", "unlinked_source"],
    ],
    [
      "url with empty host",
      (m: Record<string, unknown>) => {
        (m.sources as Array<Record<string, unknown>>)[0]!.url = "https://?x";
      },
      ["source_invalid", "unlinked_source"],
    ],
    [
      "url with space",
      (m: Record<string, unknown>) => {
        (m.sources as Array<Record<string, unknown>>)[0]!.url = "https://example.com junk";
      },
      ["source_invalid", "unlinked_source"],
    ],
    [
      "duplicate source id",
      (m: Record<string, unknown>) => {
        m.sources = [
          ...(m.sources as Array<Record<string, unknown>>),
          { id: "S1", url: "https://example.com/harbor-report" },
        ];
      },
      ["source_duplicate"],
    ],
    [
      "duplicate id with missing url",
      (m: Record<string, unknown>) => {
        m.sources = [...(m.sources as Array<Record<string, unknown>>), { id: "S1" }];
      },
      ["manifest_type"],
    ],
  ])("classifies %s", (_label, mutate, codes) => {
    expect(errorCodes(withManifest(mutate))).toEqual(codes);
  });
});
