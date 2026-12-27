// @implements REQ-150
// CLI contract for scripts/validate-article.ts: --article, --json,
// --report-only, missing file, unknown flag, and --help exit codes.
import { describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const GOOD = join(ROOT, "test-fixtures", "articles", "good-article.md");
const BAD = join(ROOT, "test-fixtures", "articles", "bad-word-count.md");

function run(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync("npx", ["tsx", "scripts/validate-article.ts", ...args], {
    cwd: ROOT,
    encoding: "utf-8",
    timeout: 60_000,
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

describe("validate-article CLI (REQ-150)", () => {
  test("exits 0 for a valid article", () => {
    const result = run(["--article", GOOD]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("0 error(s)");
  });

  test("exits 1 for validation errors", () => {
    const result = run(["--article", BAD]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("word_count");
  });

  test("--json emits parseable validation output", () => {
    const result = run(["--article", GOOD, "--json"]);
    expect(result.status).toBe(0);
    const parsed = JSON.parse(result.stdout) as { ok: boolean; findings: unknown[] };
    expect(parsed.ok).toBe(true);
    expect(parsed.findings).toEqual([]);
  });

  test("--report-only exits 0 even with validation errors", () => {
    const result = run(["--article", BAD, "--report-only"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("ERROR");
  });

  test("a missing file exits 2 with a clear message", () => {
    const result = run(["--article", join(ROOT, "test-fixtures", "articles", "does-not-exist.md")]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("article not found");
  });

  test("an unknown flag exits 2", () => {
    const result = run(["--article", GOOD, "--bogus"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("unknown flag");
  });

  test("--help exits 0 and prints usage", () => {
    const result = run(["--help"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("validate-article --article <path>");
  });
});
