// release-hygiene.ts — release hygiene advisories (pure module + informational CLI).
//
// Role: informational — surfaces advisory lines for the readiness report and
// never fails a run. Exit codes: 0 = advisories printed (always); 2 = fatal.
//
// Advisories cover open roadmap sections, changed fixture/benchmark paths,
// changed docs/decision files, and local plan records not ending LOOP PAUSED.
// These add no duplicate gate: check-roadmap validates roadmap shape only and
// check-fixture-freshness reports fixture ages only.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { handleHelp, parseValueFlag, rejectUnknown } from "./args.js";
import { listIncrements } from "./loop-artifacts.js";

export interface ReleaseHygieneInput {
  roadmapText: string;
  changedPaths: string[];
  openPlans: string[];
}

export interface ReleaseHygieneOptions {
  roadmapText: string;
  changedPaths: string[];
  openPlans: string[];
}

const FIXTURE_PREFIXES = ["test-fixtures/", "scripts/benchmarks/", "debate-club/fixtures/", "scripts/benchmark-"];
const DOCS_EXACT = new Set(["DECISIONS.md", "AGENTS.md", "ROADMAP.md"]);

function isFixturePath(path: string): boolean {
  return path === "fixtures-meta.json" || FIXTURE_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function isDocsPath(path: string): boolean {
  return path.startsWith("docs/") || DOCS_EXACT.has(path);
}

function openRoadmapTitles(roadmapText: string): string[] {
  const titles: string[] = [];
  for (const line of roadmapText.split("\n")) {
    const match = /^##\s+(.+?)\s*$/.exec(line);
    if (!match) continue;
    const title = match[1]!;
    if (title.toLowerCase() === "non-goals") continue;
    titles.push(title);
  }
  return titles;
}

function listSummary(items: string[], limit = 10): string {
  const shown = items.slice(0, limit);
  return items.length > limit ? `${shown.join(", ")}, … (${items.length - limit} more)` : shown.join(", ");
}

/** Build the advisory lines for one release change set. */
export function buildReleaseHygiene(input: ReleaseHygieneInput): string[] {
  const lines: string[] = [];
  const roadmapTitles = openRoadmapTitles(input.roadmapText);
  if (roadmapTitles.length > 0) {
    lines.push(
      `Roadmap: ${roadmapTitles.length} open section(s): ${listSummary(roadmapTitles.slice(0, 10), 10)}`,
    );
  }
  const changed = [...new Set(input.changedPaths.filter((path) => path.trim().length > 0))].sort();
  const fixturePaths = changed.filter(isFixturePath);
  if (fixturePaths.length > 0) {
    lines.push(
      `Fixtures/benchmarks: ${fixturePaths.length} path(s) changed — re-record baselines and update fixture dates: ${listSummary(fixturePaths)}`,
    );
  }
  const docsPaths = changed.filter(isDocsPath);
  if (docsPaths.length > 0) {
    lines.push(
      `Docs/decisions: ${docsPaths.length} file(s) changed — review claims: ${listSummary(docsPaths)}`,
    );
  }
  const openPlans = [...new Set(input.openPlans.filter((name) => name.trim().length > 0))].sort();
  if (openPlans.length > 0) {
    lines.push(
      `Open local plans: ${openPlans.length} record(s) not ending LOOP PAUSED: ${listSummary(openPlans)}`,
    );
  }
  return lines;
}

/** Collect changed paths: git diff against <base> plus untracked files. */
export function collectChangedPaths(project: string, base: string): string[] {
  const git = (args: string[]): string =>
    execFileSync("git", ["-C", project, ...args], { encoding: "utf8" });
  const tracked = git(["diff", "--name-only", base])
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const untracked = git(["ls-files", "--others", "--exclude-standard"])
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return [...new Set([...tracked, ...untracked])].sort();
}

const USAGE = `release-hygiene — advisory release hygiene lines

Usage:
  npx tsx scripts/lib/release-hygiene.ts [--project <dir>] [--base <ref>]

Options:
  --project <dir>  Repository directory (default: current directory)
  --base <ref>     Change-set base ref (default: HEAD)
  --help, -h       Show this message

Exit codes: 0 = advisories printed (advisory only); 2 = fatal.`;

export function main(argv: string[] = process.argv.slice(2)): number {
  handleHelp(argv, USAGE);
  rejectUnknown(argv, new Set(["--project", "--base", "--help", "-h"]), USAGE);
  const project = parseValueFlag(argv, "--project") ?? process.cwd();
  const base = parseValueFlag(argv, "--base") ?? "HEAD";
  const roadmapPath = join(project, "ROADMAP.md");
  const roadmapText = existsSync(roadmapPath) ? readFileSync(roadmapPath, "utf8") : "";
  const openPlans = listIncrements(project)
    .filter((increment) => increment.loopToken !== "LOOP PAUSED")
    .map((increment) => increment.name);
  const changedPaths = collectChangedPaths(project, base);
  const lines = buildReleaseHygiene({ roadmapText, changedPaths, openPlans });
  for (const line of lines) process.stdout.write(`${line}\n`);
  return 0;
}

if (process.argv[1] && basename(process.argv[1]).startsWith("release-hygiene")) {
  try {
    process.exit(main());
  } catch (error) {
    process.stderr.write(`release-hygiene: ${(error as Error).message}\n`);
    process.exit(2);
  }
}
