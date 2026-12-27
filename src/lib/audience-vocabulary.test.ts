// @implements REQ-131a REQ-150
// One shared audience vocabulary across the report template, the search
// direction description, and the article template/manifest.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPORT_AUDIENCES } from "./direction.js";

const ROOT = join(import.meta.dirname, "..", "..");
const EXPECTED = [
  "executive",
  "analyst",
  "engineer",
  "policy",
  "legal",
  "journalist",
  "investor",
  "general",
];
const MANIFEST_RULES =
  "Manifest integrity rules: string fields must be non-empty after trimming; as_of must be a valid YYYY-MM-DD date; brief_claims status must be supported, attributed, disputed, unsupported, or opinion; quotes[].source must match a sources[].id; source ids must be unique and URLs absolute http(s); target_length must be a finite number greater than zero; tolerance must be absent/null or a finite number in [0,1].";

const read = (rel: string) => readFileSync(join(ROOT, rel), "utf-8");
const splitList = (text: string) => {
  const parts = text.split(", ");
  const last = parts[parts.length - 1]!.replace(/^or /, "").trim();
  parts[parts.length - 1] = last;
  return parts.map((p) => p.trim());
};
const manifestOf = (text: string): Record<string, unknown> =>
  JSON.parse(/```article-manifest\s*\n([\s\S]*?)```/.exec(text)![1]!);

describe("shared audience vocabulary (REQ-131a)", () => {
  it("lists exactly the shared audience values", () => {
    expect([...REPORT_AUDIENCES]).toEqual(EXPECTED);
  });

  it("matches the report-template audience table", () => {
    const template = read("skills/infobroker/references/report-template.md");
    expect(template).toContain("| Audience | Default `target_length` | Emphasis | Citation density |");
    expect(template).toContain(
      "| **general** | 900 | plain-language explanation, concrete detail, every claim | every claim |",
    );
    const section = template.split("## Audience profiles")[1]!.split("\n## ")[0]!;
    const names: string[] = [];
    for (const line of section.split("\n")) {
      if (!line.startsWith("| **")) continue;
      const cells = line
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((c) => c.trim());
      expect(cells).toHaveLength(4);
      const match = /^\*\*([^*]+)\*\*$/.exec(cells[0]!);
      expect(match).not.toBeNull();
      names.push(match![1]!);
    }
    expect(names).toEqual(EXPECTED);
  });

  it("matches the search_web audience description", () => {
    const source = read("src/tools/search-web.ts");
    const match =
      /Who will read the result — ([a-z]+(?:, [a-z]+)*, or [a-z]+) — recorded in the direction block/.exec(
        source,
      );
    expect(match).not.toBeNull();
    expect(splitList(match![1]!)).toEqual(EXPECTED);
  });

  it("matches the article template audience sentence and manifest example", () => {
    const template = read("skills/infobroker/references/article-template.md");
    const match = /Use an audience value from the shared audience list: ([^.]+)\./.exec(template);
    expect(match).not.toBeNull();
    expect(splitList(match![1]!.trim())).toEqual(EXPECTED);
    expect(manifestOf(template).audience).toBe("general");
    expect(template).toContain(MANIFEST_RULES);
  });

  it("uses the general audience in the good article fixture", () => {
    expect(manifestOf(read("test-fixtures/articles/good-article.md")).audience).toBe("general");
  });
});
