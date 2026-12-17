#!/usr/bin/env npx tsx
// check-config-compat.test.ts — unit and CLI tests for the shipped
// configuration compatibility gate (REQ-147).
//
// Exit codes: 0 = assertions pass; 1 = test failure (owned by vitest);

// @implements REQ-147
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  diffConfigLeaves,
  evaluateConfigCompat,
  runCompatCheck,
} from "./check-config-compat.js";

const ROOT = join(import.meta.dirname, "..");

describe("configuration leaf diff (REQ-147)", () => {
  it("classifies added, removed, changed scalar, and changed array leaves", () => {
    const previous = {
      config_version: 2,
      output: { max_chars: 50000 },
      providers: { duckduckgo: { languages: ["en"], enabled: true } },
      old_key: true,
    };
    const current = {
      config_version: 2,
      output: { max_chars: 60000 },
      providers: { duckduckgo: { languages: ["en", "de"], enabled: true } },
      new_key: true,
    };
    const diffs = diffConfigLeaves(previous, current);
    expect(diffs).toEqual([
      expect.objectContaining({ path: "new_key", kind: "added" }),
      expect.objectContaining({ path: "old_key", kind: "removed" }),
      expect.objectContaining({ path: "output.max_chars", kind: "changed-scalar" }),
      expect.objectContaining({ path: "providers.duckduckgo.languages", kind: "changed-array" }),
    ]);
  });
});

describe("compatibility evaluation (REQ-147)", () => {
  it("reports changed defaults and arrays informationally", () => {
    const result = evaluateConfigCompat(
      { config_version: 2, output: { max_chars: 50000 }, dispatch: { general_web: ["a"] } },
      { config_version: 2, output: { max_chars: 60000 }, dispatch: { general_web: ["a", "b"] } }
    );
    expect(result.findings).toEqual([]);
    expect(result.informational.some((l) => l.includes("output.max_chars"))).toBe(true);
    expect(result.informational.some((l) => l.includes("dispatch.general_web"))).toBe(true);
  });

  it("covers a removed leaf by a parent-prefix removal migration or rename", () => {
    const coveredByRemoval = evaluateConfigCompat(
      { providers: { marginalia: { tier: "free_http", enabled: true } } },
      { providers: {} },
      {
        migrations: [{ path: "providers.marginalia", reason: "removed" }],
        renames: [],
      }
    );
    expect(coveredByRemoval.findings).toEqual([]);
    const coveredByRename = evaluateConfigCompat(
      { kb: { old_key: 1 } },
      { kb: {} },
      { migrations: [], renames: [{ from: "kb.old_key", to: "kb.new_key" }] }
    );
    expect(coveredByRename.findings).toEqual([]);
    const uncovered = evaluateConfigCompat(
      { kb: { vanished: 1 } },
      { kb: {} },
      { migrations: [], renames: [] }
    );
    expect(uncovered.findings.join("\n")).toContain("kb.vanished");
  });

  it("fails a config_version bump without migration and upgrade-fixture evidence", () => {
    const previous = { config_version: 1 };
    const current = { config_version: 2 };
    const missingMigration = evaluateConfigCompat(previous, current, {
      evidence: { migrationsDiffer: false, upgradeFixturesDiffer: true },
    });
    expect(missingMigration.findings.join("\n")).toContain("src/config-migrations.ts");
    const missingFixture = evaluateConfigCompat(previous, current, {
      evidence: { migrationsDiffer: true, upgradeFixturesDiffer: false },
    });
    expect(missingFixture.findings.join("\n")).toContain("upgrade fixture");
    const paired = evaluateConfigCompat(previous, current, {
      evidence: { migrationsDiffer: true, upgradeFixturesDiffer: true },
    });
    expect(paired.findings).toEqual([]);
  });

  it("reports an added leaf as informational only", () => {
    const result = evaluateConfigCompat({ a: 1 }, { a: 1, b: 2 });
    expect(result.findings).toEqual([]);
    expect(result.diffs.some((d) => d.path === "b" && d.kind === "added")).toBe(true);
  });
});

describe("check-config-compat CLI contract (REQ-147)", () => {
  const run = (args: string[]) =>
    spawnSync("npx", ["tsx", "scripts/check-config-compat.ts", ...args], {
      cwd: ROOT,
      encoding: "utf-8",
    });

  it("passes against the current tree and supports --from and --report", () => {
    const tag = spawnSync("git", ["tag", "--list", "v*", "--sort=-v:refname"], {
      cwd: ROOT,
      encoding: "utf-8",
    }).stdout.split("\n").filter(Boolean)[0]!;
    expect(tag).toBeTruthy();
    const result = run(["--from", tag]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("check-config-compat:");
    expect(run(["--from", tag, "--report"]).status).toBe(0);
  });

  it("prints help and rejects an unknown flag", () => {
    const help = run(["--help"]);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("Usage:");
    expect(run(["--teleport"]).status).not.toBe(0);
  });

  it("reads the shipped configuration from the repository", () => {
    const config = JSON.parse(readFileSync(join(ROOT, "config.json"), "utf-8")) as Record<string, unknown>;
    expect(config["config_version"]).toBeTypeOf("number");
  });

  it("runs cleanly against the repository root", () => {
    const result = runCompatCheck(ROOT);
    expect(Array.isArray(result.findings)).toBe(true);
  });
});
