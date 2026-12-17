#!/usr/bin/env npx tsx
// check-config-compat.ts — gate: the shipped configuration stays compatible
// with the previous release (REQ-147).
//
// Role: gate (wired into `npm run check`). Compares the current config.json
// with the previous release tag (or `--from <git-ref>`), fails on a removed
// leaf not covered by a registered removal migration or rename, fails on a
// config_version bump without migration and upgrade-fixture changes, and
// reports changed scalar/array defaults informationally. Read-only: never
// writes files or modifies git state.
//
// Exit codes: 0 = pass (or --report); 1 = findings; 2 = fatal error.
// Usage: npx tsx scripts/check-config-compat.ts [--from <git-ref>] [--report] [--help]

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { handleHelp, parseFlag, parseValueFlag, rejectUnknown } from "./lib/args.js";
import {
  REMOVE_MIGRATIONS,
  RENAME_MIGRATIONS,
  type RemovalMigration,
  type RenameMigration,
} from "../src/config-migrations.js";

// @implements REQ-147

const ROOT = join(import.meta.dirname, "..");
const USAGE = `check-config-compat — shipped configuration compatibility gate (REQ-147)

Usage:
  npx tsx scripts/check-config-compat.ts [--from <git-ref>] [--report] [--help]

Options:
  --from <git-ref>  Compare against this git ref (default: latest v* tag)
  --report          Print findings and always exit 0 (informational)
  --help            Show this help (exit 0)

Exit codes: 0 = pass (or report), 1 = findings, 2 = fatal.
`;

export type DiffKind = "added" | "removed" | "changed-scalar" | "changed-array" | "changed-object";

export interface ConfigLeafDiff {
  path: string;
  kind: DiffKind;
  before?: unknown;
  after?: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function flattenLeaves(value: unknown, prefix: string, out: Map<string, unknown>): void {
  if (isPlainObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      flattenLeaves(child, prefix ? `${prefix}.${key}` : key, out);
    }
    return;
  }
  if (prefix) out.set(prefix, value);
}

function classifyChange(before: unknown, after: unknown): DiffKind | null {
  if (JSON.stringify(before) === JSON.stringify(after)) return null;
  if (Array.isArray(before) && Array.isArray(after)) return "changed-array";
  if (isPlainObject(before) || isPlainObject(after)) return "changed-object";
  return "changed-scalar";
}

/** Recursive leaf diff between two shipped configuration objects. */
export function diffConfigLeaves(
  previous: unknown,
  current: unknown
): ConfigLeafDiff[] {
  const before = new Map<string, unknown>();
  const after = new Map<string, unknown>();
  flattenLeaves(previous, "", before);
  flattenLeaves(current, "", after);
  const paths = new Set<string>([...before.keys(), ...after.keys()]);
  const out: ConfigLeafDiff[] = [];
  for (const path of [...paths].sort()) {
    const had = before.has(path);
    const has = after.has(path);
    if (!had && has) {
      out.push({ path, kind: "added", after: after.get(path) });
    } else if (had && !has) {
      out.push({ path, kind: "removed", before: before.get(path) });
    } else if (had && has) {
      const kind = classifyChange(before.get(path), after.get(path));
      if (kind) out.push({ path, kind, before: before.get(path), after: after.get(path) });
    }
  }
  return out;
}

function covers(leafPath: string, registeredPath: string): boolean {
  return leafPath === registeredPath || leafPath.startsWith(`${registeredPath}.`);
}

export interface CompatEvidence {
  migrationsDiffer: boolean;
  upgradeFixturesDiffer: boolean;
}

export interface CompatEvaluation {
  findings: string[];
  informational: string[];
  diffs: ConfigLeafDiff[];
  configVersionChanged: boolean;
}

/** Pure compatibility evaluation over two shipped configurations. */
export function evaluateConfigCompat(
  previous: unknown,
  current: unknown,
  options: {
    migrations?: readonly RemovalMigration[];
    renames?: readonly RenameMigration[];
    evidence?: CompatEvidence;
  } = {}
): CompatEvaluation {
  const removals = options.migrations ?? REMOVE_MIGRATIONS;
  const renames = options.renames ?? RENAME_MIGRATIONS;
  const evidence = options.evidence ?? { migrationsDiffer: true, upgradeFixturesDiffer: true };
  const diffs = diffConfigLeaves(previous, current);
  const findings: string[] = [];
  const informational: string[] = [];

  for (const diff of diffs) {
    if (diff.kind === "removed") {
      const covered =
        removals.some((migration) => covers(diff.path, migration.path)) ||
        renames.some((rename) => covers(diff.path, rename.from));
      if (!covered) {
        findings.push(
          `removed configuration leaf "${diff.path}" has no registered removal migration or rename`
        );
      } else {
        informational.push(`removed "${diff.path}" is covered by a registered migration`);
      }
    } else if (diff.kind === "changed-array") {
      informational.push(
        `changed array default "${diff.path}": ${JSON.stringify(diff.before)} -> ${JSON.stringify(diff.after)}`
      );
    } else if (diff.kind === "changed-scalar") {
      informational.push(
        `changed default "${diff.path}": ${JSON.stringify(diff.before)} -> ${JSON.stringify(diff.after)}`
      );
    } else if (diff.kind === "changed-object") {
      informational.push(`changed object shape "${diff.path}"`);
    }
  }

  const prevVersion = isPlainObject(previous) ? previous["config_version"] : undefined;
  const nextVersion = isPlainObject(current) ? current["config_version"] : undefined;
  const configVersionChanged = prevVersion !== nextVersion;
  if (configVersionChanged) {
    if (!evidence.migrationsDiffer) {
      findings.push(
        `config_version changed (${String(prevVersion)} -> ${String(nextVersion)}) without a change to src/config-migrations.ts`
      );
    }
    if (!evidence.upgradeFixturesDiffer) {
      findings.push(
        `config_version changed (${String(prevVersion)} -> ${String(nextVersion)}) without a change to an upgrade fixture (src/update-preservation.test.ts or src/kb-upgrade.test.ts)`
      );
    }
  }

  return { findings, informational, diffs, configVersionChanged };
}

function git(root: string, args: string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync("git", args, {
      cwd: root,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const err = error as { status?: number; stdout?: string; stderr?: string; message?: string };
    return {
      status: typeof err.status === "number" ? err.status : 1,
      stdout: typeof err.stdout === "string" ? err.stdout : "",
      stderr: typeof err.stderr === "string" ? err.stderr : err.message ?? "",
    };
  }
}

function resolveFromRef(root: string): { ref: string | null; note?: string; finding?: string } {
  const explicit = parseValueFlag(process.argv.slice(2), "--from");
  if (explicit) return { ref: explicit };
  const tags = git(root, ["tag", "--list"]).stdout.split("\n").filter(Boolean);
  if (tags.length === 0) {
    return { ref: null, note: "repository has no tags; compatibility check skipped" };
  }
  const versionTags = git(root, ["tag", "--list", "v*", "--sort=-v:refname"])
    .stdout.split("\n")
    .filter(Boolean);
  if (versionTags.length === 0) {
    return {
      ref: null,
      finding: "repository has tags but none matches the v* release-tag pattern",
    };
  }
  return { ref: versionTags[0]! };
}

function fileDiffersFromRef(root: string, ref: string, path: string): boolean {
  const result = git(root, ["diff", "--quiet", ref, "--", path]);
  return result.status !== 0;
}

export function runCompatCheck(root: string): { findings: string[]; informational: string[]; note?: string } {
  const resolved = resolveFromRef(root);
  if (resolved.finding) return { findings: [resolved.finding], informational: [] };
  if (!resolved.ref) return { findings: [], informational: [], note: resolved.note };
  const ref = resolved.ref;
  const currentPath = join(root, "config.json");
  if (!existsSync(currentPath)) {
    return { findings: [`config.json is missing at ${currentPath}`], informational: [] };
  }
  const current = JSON.parse(readFileSync(currentPath, "utf-8")) as unknown;
  const show = git(root, ["show", `${ref}:config.json`]);
  if (show.status !== 0) {
    return {
      findings: [`could not read config.json from git ref "${ref}": ${show.stderr.trim()}`],
      informational: [],
    };
  }
  let previous: unknown;
  try {
    previous = JSON.parse(show.stdout) as unknown;
  } catch (error) {
    return {
      findings: [`config.json at git ref "${ref}" is not valid JSON: ${error instanceof Error ? error.message : String(error)}`],
      informational: [],
    };
  }
  const migrationsDiffer = fileDiffersFromRef(root, ref, "src/config-migrations.ts");
  const fixturesDiffer =
    fileDiffersFromRef(root, ref, "src/update-preservation.test.ts") ||
    fileDiffersFromRef(root, ref, "src/kb-upgrade.test.ts");
  const evaluation = evaluateConfigCompat(previous, current, {
    evidence: { migrationsDiffer, upgradeFixturesDiffer: fixturesDiffer },
  });
  return { findings: evaluation.findings, informational: evaluation.informational, note: `compared against ${ref}` };
}

function main(): void {
  const argv = process.argv.slice(2);
  handleHelp(argv, USAGE);
  rejectUnknown(argv, new Set(["--from", "--report", "--help", "-h"]), USAGE);
  const report = parseFlag(argv, "--report");
  const result = runCompatCheck(ROOT);
  if (result.note) console.log(`check-config-compat: ${result.note}`);
  for (const line of result.informational) console.log(`info: ${line}`);
  if (result.findings.length === 0) {
    console.log("check-config-compat: shipped configuration is compatible with the previous release.");
    return;
  }
  for (const finding of result.findings) console.log(`finding: ${finding}`);
  console.log(`check-config-compat: ${result.findings.length} finding(s).`);
  if (!report) process.exit(1);
}

const invokedDirectly = (() => {
  try {
    const filename = (import.meta as ImportMeta & { filename?: string }).filename;
    return Boolean(filename && process.argv[1]) &&
      realpathSync(process.argv[1]!) === realpathSync(filename!);
  } catch {
    // Under unusual loaders that omit import.meta.filename, run the CLI.
    return true;
  }
})();

if (invokedDirectly) {
  try {
    main();
  } catch (error) {
    console.error(
      `check-config-compat: fatal: ${error instanceof Error ? error.message : String(error)}`
    );
    process.exit(2);
  }
}
