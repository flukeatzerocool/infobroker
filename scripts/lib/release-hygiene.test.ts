// release-hygiene.test.ts — unit tests for release hygiene advisories.
//
// Role: test. Fixture roadmap, changed paths, and open plans; no network.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildReleaseHygiene, collectChangedPaths } from "./release-hygiene.js";

const tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

const ROADMAP = `# Roadmap

## Release pipeline process improvements

- Do the work.

## Another open item

- More work.

## Non-goals

Pointer.
`;

describe("buildReleaseHygiene", () => {
  it("surfaces every advisory category", () => {
    const lines = buildReleaseHygiene({
      roadmapText: ROADMAP,
      changedPaths: [
        "test-fixtures/answers/baseline.json",
        "scripts/benchmark-answers.ts",
        "docs/push-pipeline.md",
        "DECISIONS.md",
        "src/index.ts",
      ],
      openPlans: ["2026-12-20-pipeline-process-improvements", "2026-12-19-other"],
    });
    expect(lines.some((line) => line.includes("Roadmap: 2 open section(s)"))).toBe(true);
    expect(lines.some((line) => line.includes("Release pipeline process improvements"))).toBe(true);
    expect(lines.some((line) => line.includes("Non-goals"))).toBe(false);
    expect(lines.some((line) => line.includes("Fixtures/benchmarks: 2 path(s)"))).toBe(true);
    expect(lines.some((line) => line.includes("re-record baselines"))).toBe(true);
    expect(lines.some((line) => line.includes("Docs/decisions: 2 file(s)") && line.includes("docs/push-pipeline.md"))).toBe(
      true,
    );
    expect(lines.some((line) => line.includes("Open local plans: 2 record(s)"))).toBe(true);
  });

  it("produces no advisory for unrelated paths and a closed plan", () => {
    const lines = buildReleaseHygiene({
      roadmapText: "# Roadmap\n\n## Non-goals\n\nPointer.\n",
      changedPaths: ["src/index.ts", "scripts/push-pipeline.sh"],
      openPlans: [],
    });
    expect(lines).toEqual([]);
  });

  it("caps listed names at ten", () => {
    const plans = Array.from({ length: 12 }, (_, i) => `plan-${String(i).padStart(2, "0")}`);
    const lines = buildReleaseHygiene({ roadmapText: "", changedPaths: [], openPlans: plans });
    expect(lines[0]).toContain("12 record(s)");
    expect(lines[0]).toContain("plan-00");
    expect(lines[0]).not.toContain("plan-11");
  });
});

describe("collectChangedPaths", () => {
  it("collects committed diff paths and untracked files", () => {
    const repo = tempDir("hygiene-repo-");
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "seed"], {
      cwd: repo,
    });
    const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
    mkdirSync(join(repo, "docs"), { recursive: true });
    writeFileSync(join(repo, "docs", "note.md"), "note\n");
    execFileSync("git", ["add", "docs/note.md"], { cwd: repo });
    execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "-m", "add doc"], {
      cwd: repo,
    });
    writeFileSync(join(repo, "untracked.txt"), "u\n");
    const paths = collectChangedPaths(repo, base);
    expect(paths).toContain("docs/note.md");
    expect(paths).toContain("untracked.txt");
  });
});
