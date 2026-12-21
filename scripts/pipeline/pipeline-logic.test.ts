#!/usr/bin/env npx tsx
// pipeline-logic.test.ts — tests for the push-pipeline's shared decision
// helpers in lib.sh: step-range selection, findings parsing, secret redaction,
// run-directory resume selection, and the CLI surface. Offline and deterministic.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..");
const LIB = "scripts/pipeline/lib.sh";

const tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runLib(script: string, args: string[] = [], env: Record<string, string> = {}): string {
  return execFileSync("bash", ["-c", `source ${LIB}; ${script}`, "_", ...args], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
}

function runLibStatus(script: string, args: string[] = [], env: Record<string, string> = {}) {
  return spawnSync("bash", ["-c", `source ${LIB}; ${script}`, "_", ...args], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

const ORDER = "readthrough sync auth changelog scan readme";

function range(start: string, end: string): Record<string, "run" | "skip"> {
  const out = runLib(
    `for s in ${ORDER}; do if step_should_run "$1" "$s" "$2" "$3"; then echo "$s:run"; else echo "$s:skip"; fi; done`,
    [ORDER, start, end],
  );
  return Object.fromEntries(
    out.trim().split("\n").map((line) => {
      const [step, state] = line.split(":");
      return [step, state as "run" | "skip"];
    }),
  );
}

describe("step_should_run", () => {
  it("runs every step when no range is supplied", () => {
    expect(range("", "")).toEqual({
      readthrough: "run",
      sync: "run",
      auth: "run",
      changelog: "run",
      scan: "run",
      readme: "run",
    });
  });

  it("skips steps before --from", () => {
    const result = range("sync", "");
    expect(result.readthrough).toBe("skip");
    expect(result.sync).toBe("run");
    expect(result.readme).toBe("run");
  });

  it("skips steps after --to (inclusive end)", () => {
    const result = range("", "changelog");
    expect(result.readthrough).toBe("run");
    expect(result.changelog).toBe("run");
    expect(result.scan).toBe("skip");
    expect(result.readme).toBe("skip");
  });

  it("honors both bounds together", () => {
    const result = range("sync", "changelog");
    expect(result.readthrough).toBe("skip");
    expect(result.sync).toBe("run");
    expect(result.changelog).toBe("run");
    expect(result.scan).toBe("skip");
  });

  it("runs everything when a name is not in the order (validation handles typos)", () => {
    expect(range("bogus", "").readthrough).toBe("run");
  });
});

describe("staging safety", () => {
  it("denies secret-bearing and config paths", () => {
    for (const path of [
      "config.local.json",
      "nested/config.local.json",
      ".env",
      ".env.local",
      "certs/server.key",
      "certs/server.pem",
      "keys/store.p12",
      "id_rsa",
      ".infobroker/state.json",
      "vector-store.sqlite-wal",
    ]) {
      expect(runLib(`stage_path_denied "$1" && echo denied || echo allowed`, [path]).trim()).toBe("denied");
    }
    for (const path of ["src/index.ts", "README.md", "docs/key-rotation.md", "instructions/search-preferences.md"]) {
      expect(runLib(`stage_path_denied "$1" && echo denied || echo allowed`, [path]).trim()).toBe("allowed");
    }
  });

  it("resolves the version from the project dir, not the caller cwd", () => {
    const res = spawnSync("bash", ["-c", `source ${join(ROOT, LIB)}; pipeline_version "$1"`, "_", ROOT], {
      cwd: tmpdir(),
      encoding: "utf8",
    });
    expect(res.status).toBe(0);
    expect(res.stdout.trim()).toMatch(/^\d{4}\.\d{1,2}\.\d{1,2}$/);
  });
});

describe("should_skip_step", () => {
  function decision(stateFile: string, resumeActive: string, step: string, start = "", end = ""): string {
    return runLib(
      `if should_skip_step "$1" "$2" "$3" "$4" "$5" "$6"; then echo skip; else echo run; fi`,
      [stateFile, resumeActive, step, ORDER, start, end],
    ).trim();
  }

  it("skips a journaled step when the run is resuming", () => {
    const stateFile = join(tempDir("pipe-state-"), "state.json");
    writeFileSync(stateFile, JSON.stringify({ readthrough: true }));
    expect(decision(stateFile, "true", "readthrough")).toBe("skip");
    expect(decision(stateFile, "true", "sync")).toBe("run");
  });

  it("does not consult the journal when the run is not resuming", () => {
    const stateFile = join(tempDir("pipe-state-"), "state.json");
    writeFileSync(stateFile, JSON.stringify({ readthrough: true }));
    expect(decision(stateFile, "false", "readthrough")).toBe("run");
  });

  it("still honors --from/--to on a resumed run", () => {
    const stateFile = join(tempDir("pipe-state-"), "state.json");
    writeFileSync(stateFile, JSON.stringify({ readthrough: true }));
    expect(decision(stateFile, "true", "readthrough", "sync")).toBe("skip");
    expect(decision(stateFile, "true", "sync", "", "changelog")).toBe("run");
    expect(decision(stateFile, "false", "scan", "", "changelog")).toBe("skip");
  });
});

describe("findings_count", () => {
  it("accepts an integer", () => {
    const file = join(tempDir("pipe-find-int-"), "s.json");
    writeFileSync(file, JSON.stringify({ status: "complete", findings: 4 }));
    expect(runLib('findings_count "$1"', [file]).trim()).toBe("4");
  });

  it("accepts an array", () => {
    const file = join(tempDir("pipe-find-arr-"), "s.json");
    writeFileSync(file, JSON.stringify({ findings: [{ kind: "a" }, { kind: "b" }] }));
    expect(runLib('findings_count "$1"', [file]).trim()).toBe("2");
  });

  it("fails on a malformed or missing count", () => {
    const file = join(tempDir("pipe-find-bad-"), "s.json");
    writeFileSync(file, JSON.stringify({ findings: "many" }));
    expect(runLibStatus('findings_count "$1"', [file]).status).not.toBe(0);
  });
});

describe("scan_staged_for_secrets", () => {
  it("reports path and line without leaking the matched value", () => {
    const dir = tempDir("pipe-secret-");
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "test"], { cwd: dir });
    const secret = `sk-${"A".repeat(24)}`;
    writeFileSync(join(dir, "leak.txt"), `token = ${secret}\n`);
    execFileSync("git", ["add", "leak.txt"], { cwd: dir });

    const out = runLib("scan_staged_for_secrets", [], { PROJECT_DIR: dir });
    expect(out).toContain("leak.txt:1");
    expect(out).toContain("[secret-pattern]");
    expect(out).not.toContain(secret);
    expect(out).not.toContain("AAA");
  });
});

describe("latest_run_dir", () => {
  it("selects the newest run matching repo and branch", () => {
    const root = tempDir("pipe-runs-");
    const make = (name: string, repo: string, branch: string) => {
      const dir = join(root, name);
      execFileSync("mkdir", ["-p", dir]);
      writeFileSync(join(dir, "state.json"), JSON.stringify({ repo, branch, head: "x" }));
    };
    make("run-20260101-000000", "/repo/a", "main");
    make("run-20260102-000000", "/repo/other", "main");
    make("run-20260103-000000", "/repo/a", "dev");

    const out = runLib('latest_run_dir "$1" "$2" "$3"', [root, "/repo/a", "main"]).trim();
    expect(out).toBe(join(root, "run-20260101-000000"));
  });

  it("fails when no run matches", () => {
    const root = tempDir("pipe-runs-none-");
    expect(runLibStatus('latest_run_dir "$1" "$2" "$3"', [root, "/repo/a", "main"]).status).not.toBe(0);
  });
});

describe("state_init", () => {
  it("records repo, branch, head, and the run start time", () => {
    const file = join(tempDir("pipe-state-"), "state.json");
    runLib('state_init "$1" "$2" "$3" "$4"', [file, "/repo/a", "main", "abc123"]);
    const state = JSON.parse(readFileSync(file, "utf8"));
    expect(state).toMatchObject({
      repo: "/repo/a",
      branch: "main",
      head: "abc123",
    });
    expect(Number.isFinite(Date.parse(state.started_at))).toBe(true);
  });
});

describe("CLI surface", () => {
  it("--help lists the current flags and omits removed aliases", () => {
    const res = spawnSync("bash", ["scripts/push-pipeline.sh", "--help"], { cwd: ROOT, encoding: "utf8" });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("--run-id=<id>");
    expect(res.stdout).toContain("--to=S");
    expect(res.stdout).toContain("--no-commit");
    expect(res.stdout).toContain("--commit");
    expect(res.stdout).toContain("--no-mirror");
    expect(res.stdout).toContain("--accept-ai-diff");
    expect(res.stdout).toContain("--verify-publish");
    expect(res.stdout).not.toContain("--single-commit");
    expect(res.stdout).not.toContain("--parallel");
  });

  it("rejects removed deprecated flags as unknown", () => {
    for (const flag of ["--single-commit", "--parallel"]) {
      const res = spawnSync("bash", ["scripts/push-pipeline.sh", flag], { cwd: ROOT, encoding: "utf8" });
      expect(res.status, flag).toBe(1);
      expect(res.stderr, flag).toContain(`Unknown flag: ${flag}`);
    }
  });

  it("rejects an unknown flag with the full usage", () => {
    const res = spawnSync("bash", ["scripts/push-pipeline.sh", "--bogus"], { cwd: ROOT, encoding: "utf8" });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("Unknown flag: --bogus");
    expect(res.stderr).toContain("--run-id=<id>");
  });
});

describe("push_action", () => {
  it("skips when --no-push is set", () => {
    expect(runLib('push_action true false false true').trim()).toBe("skip");
  });

  it("reports nothing to ship when there is no commit, no ahead, and a tag exists", () => {
    expect(runLib('push_action false false false false').trim()).toBe("nothing");
  });

  it("auto-approves with --yes on a shippable run", () => {
    expect(runLib('push_action false true false true').trim()).toBe("auto");
  });

  it("prompts on an interactive shippable run", () => {
    expect(runLib('push_action false false true true').trim()).toBe("prompt");
  });

  it("fails closed on a non-interactive run without --yes", () => {
    const res = runLibStatus('push_action false false false true');
    expect(res.status).toBe(1);
    expect(res.stdout.trim()).toBe("require-tty");
  });
});

describe("ERR-trap tolerance", () => {
  it("run_gate captures a failure without tripping the caller's ERR trap", () => {
    const log = join(tempDir("pipe-gate-"), "gate.log");
    const out = runLib(
      `set -Ee; trap 'exit 99' ERR; rc=0; run_gate probe "$1" false || rc=$?; echo "rc=$rc"`,
      [log],
    );
    expect(out).toContain("rc=1");
  });
});

describe("scan_staged_for_secrets scope", () => {
  it("does not flag secrets that were already committed", () => {
    const dir = tempDir("pipe-secret-committed-");
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "test"], { cwd: dir });
    writeFileSync(join(dir, "leak.txt"), `token = sk-${"B".repeat(24)}\n`);
    execFileSync("git", ["add", "leak.txt"], { cwd: dir });
    execFileSync("git", ["commit", "-qm", "seed"], { cwd: dir });
    writeFileSync(join(dir, "clean.txt"), "nothing sensitive here\n");
    execFileSync("git", ["add", "clean.txt"], { cwd: dir });

    const out = runLib("scan_staged_for_secrets", [], { PROJECT_DIR: dir });
    expect(out.trim()).toBe("");
  });
});

describe("derive_release_tag", () => {
  it("spells the tag as v<version>", () => {
    expect(runLib('derive_release_tag "$1"', ["2026.11.06"]).trim()).toBe("v2026.11.06");
  });
});

describe("classify_gate_failure", () => {
  it("passes on exit 0 regardless of attempt budget", () => {
    expect(runLib('classify_gate_failure "$1" "$2" "$3"', ["0", "5", "2"]).trim()).toBe("pass");
  });

  it("repairs until the budget is spent, then gives up", () => {
    const decisions = ["0", "1", "2"].map((attempt) =>
      runLib('classify_gate_failure "$1" "$2" "$3"', ["1", attempt, "2"]).trim(),
    );
    expect(decisions).toEqual(["repair", "repair", "giveup"]);
  });

  it("never repairs when the budget is zero", () => {
    expect(runLib('classify_gate_failure "$1" "$2" "$3"', ["1", "0", "0"]).trim()).toBe("giveup");
  });
});

describe("review_required", () => {
  it("requires the review for source and configuration changes", () => {
    expect(runLib('review_required "$1"', [" M src/index.ts"]).trim()).toBe("true");
    expect(runLib('review_required "$1"', ["?? src/providers/new.ts"]).trim()).toBe("true");
    expect(runLib('review_required "$1"', [" M config.json"]).trim()).toBe("true");
  });

  it("finds a source path anywhere in a multi-line status", () => {
    expect(
      runLib('review_required "$1"', [" M README.md\n M src/a.ts\n?? notes.txt"]).trim(),
    ).toBe("true");
  });

  it("skips the review for a docs-only or empty change set", () => {
    expect(runLib('review_required "$1"', [" M README.md\n M infobroker.md"]).trim()).toBe("false");
    expect(runLib('review_required "$1"', [""]).trim()).toBe("false");
  });

  it("does not match a config.json nested inside another path", () => {
    expect(runLib('review_required "$1"', [" M docs/config.json.example"]).trim()).toBe("false");
  });
});

describe("review_gate_decision", () => {
  it("halts on any critical finding regardless of budget", () => {
    expect(runLib('review_gate_decision "$1" "$2" "$3" "$4"', ["3", "0", "0", "2"]).trim()).toBe("halt");
    expect(runLib('review_gate_decision "$1" "$2" "$3" "$4"', ["1", "9", "9", "2"]).trim()).toBe("halt");
  });

  it("repairs high findings until the budget is spent, then gives up", () => {
    const decisions = ["0", "1", "2"].map((attempt) =>
      runLib('review_gate_decision "$1" "$2" "$3" "$4"', ["0", "2", attempt, "2"]).trim(),
    );
    expect(decisions).toEqual(["repair", "repair", "giveup"]);
  });

  it("passes when only info findings remain", () => {
    expect(runLib('review_gate_decision "$1" "$2" "$3" "$4"', ["0", "0", "0", "2"]).trim()).toBe("pass");
    expect(runLib('review_gate_decision "$1" "$2" "$3" "$4"', ["0", "0", "5", "2"]).trim()).toBe("pass");
  });

  it("never repairs when the budget is zero", () => {
    expect(runLib('review_gate_decision "$1" "$2" "$3" "$4"', ["0", "1", "0", "0"]).trim()).toBe("giveup");
  });
});

describe("summary_counts", () => {
  it("prints the three counts for a valid artifact", () => {
    const file = join(tempDir("ib-summary-"), "s.json");
    writeFileSync(file, JSON.stringify({ status: "complete", critical: 1, high: 2, info: 3 }));
    expect(runLib('summary_counts "$1"', [file]).trim()).toBe("1 2 3");
  });

  it("fails closed on a missing file", () => {
    const missing = join(tempDir("ib-summary-"), "nope.json");
    expect(runLibStatus('summary_counts "$1"', [missing]).status).not.toBe(0);
  });

  it("fails closed when a count is not an integer", () => {
    const file = join(tempDir("ib-summary-"), "bad.json");
    writeFileSync(file, JSON.stringify({ status: "complete", critical: "1", high: 2, info: 3 }));
    expect(runLibStatus('summary_counts "$1"', [file]).status).not.toBe(0);
  });
});

describe("stage_denylist", () => {
  it("reports denied artifacts and ignores clean paths", () => {
    const staged = [
      "src/index.ts",
      "node_modules/pkg/index.js",
      "dist/server.js",
      "config.local.json",
      "secrets/id_rsa",
      "README.md",
    ].join("\n");
    expect(runLib('stage_denylist "$1"', [staged]).trim().split("\n")).toEqual([
      "node_modules/pkg/index.js",
      "dist/server.js",
      "config.local.json",
      "secrets/id_rsa",
    ]);
  });

  it("returns empty for a clean staged set", () => {
    expect(runLib('stage_denylist "$1"', ["src/index.ts\nREADME.md"]).trim()).toBe("");
  });
});

describe("should_commit", () => {
  it("skips an empty staged diff", () => {
    expect(runLib('should_commit "$1"', ["0"]).trim()).toBe("skip");
  });

  it("commits a non-empty staged diff", () => {
    expect(runLib('should_commit "$1"', ["1"]).trim()).toBe("commit");
  });
});

describe("recorded gate outputs", () => {
  const fixtureDir = join(ROOT, "test-fixtures", "pipeline");
  const fixtures = readdirSync(fixtureDir).filter((file) => file.endsWith(".txt"));

  it("has at least one recorded fixture", () => {
    expect(fixtures.length).toBeGreaterThan(0);
  });

  for (const file of fixtures) {
    it(`classifies ${file} from its recorded exit code`, () => {
      const body = readFileSync(join(fixtureDir, file), "utf8");
      const recorded = /^# rc: (\d+)$/m.exec(body);
      expect(recorded).not.toBeNull();
      const rc = Number(recorded![1]);
      const decision = runLib('classify_gate_failure "$1" "$2" "$3"', [String(rc), "2", "2"]).trim();
      expect(decision).toBe(rc === 0 ? "pass" : "giveup");
    });
  }
});

describe("review shards", () => {
  it("starts at S1 when there is no previous marker", () => {
    expect(runLib('next_review_shard "$1"', [""]).trim()).toBe("S1");
  });

  it("advances to the next shard", () => {
    expect(runLib('next_review_shard "$1"', ["S2"]).trim()).toBe("S3");
  });

  it("wraps from the last shard to the first", () => {
    const count = Number(runLib("review_shard_count").trim());
    expect(runLib('next_review_shard "$1"', [`S${count}`]).trim()).toBe("S1");
  });

  it("falls back to S1 for an unknown id", () => {
    expect(runLib('next_review_shard "$1"', ["S99"]).trim()).toBe("S1");
  });

  it("maps every shard id to a non-empty section range", () => {
    const count = Number(runLib("review_shard_count").trim());
    for (let i = 1; i <= count; i += 1) {
      expect(runLib('review_shard_sections "$1"', [`S${i}`]).trim().length).toBeGreaterThan(0);
    }
  });
});

describe("last_review_shard", () => {
  it("returns empty when no pipeline subject exists", () => {
    expect(runLib('last_review_shard "$1"', ["feat: thing\nfix: other"]).trim()).toBe("");
  });

  it("reads the newest marker", () => {
    const subjects = [
      "Push pipeline 2026-11-06 (review S3/6)",
      "Push pipeline 2026-11-05 (review S2/6)",
    ].join("\n");
    expect(runLib('last_review_shard "$1"', [subjects]).trim()).toBe("S3");
  });

  it("skips non-pipeline commits above the newest pipeline subject", () => {
    const subjects = ["README: tweak", "Push pipeline 2026-11-06 (review S4/6)"].join("\n");
    expect(runLib('last_review_shard "$1"', [subjects]).trim()).toBe("S4");
  });

  it("resets after a deep review", () => {
    const subjects = [
      "Push pipeline 2026-11-06 (deep review)",
      "Push pipeline 2026-11-05 (review S5/6)",
    ].join("\n");
    expect(runLib('last_review_shard "$1"', [subjects]).trim()).toBe("");
  });

  it("resets after an unmarked pipeline commit", () => {
    const subjects = ["Push pipeline 2026-11-06", "Push pipeline 2026-11-05 (review S5/6)"].join("\n");
    expect(runLib('last_review_shard "$1"', [subjects]).trim()).toBe("");
  });
});

describe("readthrough prompt scope", () => {
  const prompt = readFileSync(join(ROOT, "scripts", "pipeline", "prompts", "readthrough.md"), "utf8");

  it("takes its scope and base ref from the pipeline", () => {
    expect(prompt).toContain("<SCOPE>");
    expect(prompt).toContain("<BASE_REF>");
  });

  it("does not hardcode an end-to-end read", () => {
    expect(prompt).not.toContain("Read infobroker.md end to end");
  });
});

// ── split_commit_series ─────────────────────────────────────────────────────
// A split series must produce one commit per concern bucket, with every commit
// internally version-consistent (that is what the pre-commit `version-sync`
// hook enforces in the real repo), and must leave the final tree byte-identical
// to the tree it started from. The fixture repo carries a copy of the real
// version stamper so the rewind runs against the fixture root.

const VERSION_FILES = [
  "scripts/version.ts",
  "scripts/lib/version.ts",
  "scripts/lib/args.ts",
];

function copyVersionTooling(repo: string): void {
  for (const rel of VERSION_FILES) {
    const dest = join(repo, rel);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, readFileSync(join(ROOT, rel)));
  }
  symlinkSync(join(ROOT, "node_modules"), join(repo, "node_modules"), "dir");
}

function writeStampFiles(repo: string, version: string): void {
  const [year = "", month = "", day = ""] = version.split(".");
  const iso = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  writeFileSync(
    join(repo, "package.json"),
    JSON.stringify(
      { name: "fixture", version, scripts: { typecheck: "exit 0" } },
      null,
      2,
    ) + "\n",
  );
  writeFileSync(
    join(repo, "package-lock.json"),
    JSON.stringify({ name: "fixture", version, packages: { "": { version } } }, null, 2) + "\n",
  );
  writeFileSync(
    join(repo, "server.json"),
    JSON.stringify({ version, packages: [{ version }] }, null, 2) + "\n",
  );
  writeFileSync(
    join(repo, "src/index.ts"),
    `const server = new McpServer({\n  name: "fixture",\n  version: "${version}",\n});\n`,
  );
  writeFileSync(join(repo, "AGENTS.md"), `# AGENTS.md — Fixture (v${version})\n`);
  writeFileSync(join(repo, "infobroker.md"), `# Fixture\n\n**Spec version:** ${version}\n`);
  writeFileSync(
    join(repo, "README.md"),
    `# Fixture\n\nLast updated: ${iso}.\n\n## Spec\n\nThe server is built from \`infobroker.md\`\n(v${version}), which defines every requirement and the gates that verify it.\n`,
  );
}

function git(repo: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
    cwd: repo,
    encoding: "utf8",
  });
}

function seedSplitRepo(
  prev = "2026.11.06",
  next = "2026.11.07",
): { repo: string; snap: string; stampPaths: string } {
  const repo = tempDir("split-repo-");
  mkdirSync(join(repo, "src"), { recursive: true });
  writeStampFiles(repo, prev);
  writeFileSync(join(repo, "CHANGELOG.md"), `# Changelog\n\n## ${prev} — Fixture\n\n- Initial.\n`);
  copyVersionTooling(repo);
  git(repo, "init", "-q");
  // The function under test runs plain `git commit`, so the identity must live
  // in the repo config: a CI runner has no global identity, and per-command
  // `-c user.name` flags only cover the fixture's own commits.
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "Test");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "Initial");

  // Simulate a pipeline run: content changes plus a version bump.
  writeStampFiles(repo, next);
  writeFileSync(join(repo, "infobroker.md"), `# Fixture\n\n**Spec version:** ${next}\n\nREQ-001 changed.\n`);
  writeFileSync(
    join(repo, "src/index.ts"),
    `// content change\nconst server = new McpServer({\n  name: "fixture",\n  version: "${next}",\n});\n`,
  );
  writeFileSync(join(repo, "README.md"), readFileSync(join(repo, "README.md"), "utf-8") + "\nProse change.\n");
  writeFileSync(join(repo, "src/extra.ts"), "export const extra = 1;\n");
  writeFileSync(join(repo, "src/extra.test.ts"), "// test\n");
  mkdirSync(join(repo, "test-fixtures"), { recursive: true });
  writeFileSync(join(repo, "test-fixtures", "fixture.json"), "{}\n");
  writeFileSync(
    join(repo, "CHANGELOG.md"),
    `# Changelog\n\n## ${next} — Fixture\n\n- Changed.\n\n## ${prev} — Fixture\n\n- Initial.\n`,
  );
  git(repo, "add", "-A");

  const snap = join(repo, ".snapshot");
  mkdirSync(snap, { recursive: true });
  const stampPaths = join(snap, "stamp-paths.txt");
  writeFileSync(
    stampPaths,
    ["package.json", "package-lock.json", "server.json", "src/index.ts", "AGENTS.md", "infobroker.md", "README.md", "CHANGELOG.md"].join("\n") + "\n",
  );
  return { repo, snap, stampPaths };
}

function treeSnapshot(repo: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rel of [
    "package.json",
    "package-lock.json",
    "server.json",
    "src/index.ts",
    "src/extra.ts",
    "src/extra.test.ts",
    "test-fixtures/fixture.json",
    "AGENTS.md",
    "infobroker.md",
    "README.md",
    "CHANGELOG.md",
  ]) {
    out[rel] = readFileSync(join(repo, rel), "utf-8");
  }
  return out;
}

function runSplit(
  repo: string,
  snap: string,
  stampPaths: string,
  prev = "2026.11.06",
  next = "2026.11.07",
): { status: number; output: string } {
  const script = [
    `source ${LIB}`,
    `split_commit_series ${repo} 2026-11-07 ${prev} ${next} ${snap} ${stampPaths} "Pipeline body."`,
  ].join("; ");
  const result = spawnSync("bash", ["-c", script], { cwd: ROOT, encoding: "utf8" });
  return { status: result.status ?? -1, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

describe("split_commit_series", () => {
  it("commits one bucket per concern and leaves the final tree intact", () => {
    const { repo, snap, stampPaths } = seedSplitRepo();
    const before = treeSnapshot(repo);

    const result = runSplit(repo, snap, stampPaths);
    expect(result.output).not.toContain("FAILED");
    expect(result.status, result.output).toBe(0);

    const subjects = git(repo, "log", "--format=%s").trim().split("\n");
    expect(subjects).toEqual([
      "Release: 2026.11.07",
      "Docs: update for 2026-11-07",
      "Tests: update for 2026-11-07",
      "Source: update for 2026-11-07",
      "Spec: update for 2026-11-07",
      "Initial",
    ]);
    // The source commit carries its own test ("source plus its tests").
    const sourceFiles = git(repo, "show", "--name-only", "--format=", "HEAD~3").trim().split("\n");
    expect(sourceFiles).toContain("src/extra.test.ts");

    // Every commit is internally version-consistent.
    for (const sha of git(repo, "rev-list", "HEAD").trim().split("\n")) {
      const at = (path: string): string => git(repo, "show", `${sha}:${path}`);
      const version = (JSON.parse(at("package.json")) as { version: string }).version;
      expect(at("src/index.ts")).toContain(`version: "${version}"`);
      expect(at("AGENTS.md")).toContain(`(v${version})`);
      expect(at("infobroker.md")).toContain(`**Spec version:** ${version}`);
      expect(at("README.md")).toContain(`(v${version}), which defines`);
      expect((JSON.parse(at("package-lock.json")) as { version: string }).version).toBe(version);
      const changelogTop = /^## (\d{4}\.\d{1,2}\.\d{1,2})/m.exec(at("CHANGELOG.md"));
      expect(changelogTop?.[1]).toBe(version);
    }

    expect(treeSnapshot(repo)).toEqual(before);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it("rewinds an unpadded CalVer without a legacy spelling", () => {
    const { repo, snap, stampPaths } = seedSplitRepo("2026.11.6", "2026.11.7");
    const before = treeSnapshot(repo);

    const result = runSplit(repo, snap, stampPaths, "2026.11.6", "2026.11.7");
    expect(result.output).not.toContain("FAILED");
    expect(result.status, result.output).toBe(0);

    const subjects = git(repo, "log", "--format=%s").trim().split("\n");
    expect(subjects[0]).toBe("Release: 2026.11.7");
    expect(treeSnapshot(repo)).toEqual(before);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it("restores the tree and leaves no partial series when a step fails", () => {
    const { repo, snap, stampPaths } = seedSplitRepo();
    writeFileSync(
      join(repo, "package.json"),
      JSON.stringify({ name: "fixture", version: "2026.11.07", scripts: { typecheck: "exit 1" } }, null, 2) + "\n",
    );
    git(repo, "add", "-A");
    const before = treeSnapshot(repo);
    const head = git(repo, "rev-parse", "HEAD").trim();

    const result = runSplit(repo, snap, stampPaths);
    expect(result.status).toBe(1);
    expect(git(repo, "rev-parse", "HEAD").trim()).toBe(head);
    expect((JSON.parse(readFileSync(join(repo, "package.json"), "utf-8")) as { version: string }).version).toBe(
      "2026.11.07",
    );
    expect(treeSnapshot(repo)).toEqual(before);
  });
});

describe("repair_permitted", () => {
  it("returns repair when a backend is available", () => {
    expect(runLib("repair_permitted false false").trim()).toBe("repair");
  });

  it("returns no-ai for a deterministic release", () => {
    expect(runLib("repair_permitted true false").trim()).toBe("no-ai");
  });

  it("returns dry-run for a dry run", () => {
    expect(runLib("repair_permitted false true").trim()).toBe("dry-run");
  });

  it("prefers no-ai when both modes are set", () => {
    expect(runLib("repair_permitted true true").trim()).toBe("no-ai");
  });
});

describe("repair_loop mode guard", () => {
  it("fails closed under --dry-run without driving a repair turn", () => {
    const dir = tempDir("pipeline-dry-");
    const result = runLibStatus(
      'declare -A REPAIR_ATTEMPTS; PROJECT_DIR="$1"; PIPELINE_RUN_DIR="$2"; DRY_RUN=true; NO_AI=false; repair_loop dry false /dev/null 2 "$2/log" "$2/out"',
      [ROOT, dir],
      { INFOBROKER_PIPELINE_STUB: "", INFOBROKER_PIPELINE_TEST_ROOT: "" },
    );
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("dry run does not repair");
    expect(result.stdout).not.toContain("repair attempt");
  });
});

describe("ref_drift", () => {
  it("reports nothing for identical files", () => {
    const dir = tempDir("pipeline-ref-");
    writeFileSync(join(dir, "snapshot.md"), "same\n");
    writeFileSync(join(dir, "work.md"), "same\n");
    expect(runLib('ref_drift "$1" "$2"', [join(dir, "snapshot.md"), join(dir, "work.md")]).trim()).toBe("");
  });

  it("reports drift for an edited copy", () => {
    const dir = tempDir("pipeline-ref-");
    writeFileSync(join(dir, "snapshot.md"), "before\n");
    writeFileSync(join(dir, "work.md"), "after\n");
    expect(runLib('ref_drift "$1" "$2"', [join(dir, "snapshot.md"), join(dir, "work.md")]).trim()).toBe("drifted");
  });
});

// ── publication probes and remote enumeration ────────────────────────────────
function gitIn(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();
}

function seedProbeRemote(): { work: string; remote: string; head: string } {
  const root = tempDir("pipe-probe-");
  const remote = join(root, "origin.git");
  const work = join(root, "work");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  writeFileSync(join(work, "package.json"), JSON.stringify({ name: "probe", version: "2026.11.7" }) + "\n");
  gitIn(work, "add", "-A");
  gitIn(work, "commit", "-q", "-m", "seed");
  gitIn(work, "remote", "add", "origin", remote);
  gitIn(work, "push", "-q", "origin", "main");
  return { work, remote, head: gitIn(work, "rev-parse", "HEAD") };
}

describe("probe_remote_refs", () => {
  it("reads branch and lightweight tag targets", () => {
    const { work, head } = seedProbeRemote();
    gitIn(work, "tag", "v1");
    gitIn(work, "push", "-q", "origin", "refs/tags/v1");
    const out = runLib('probe_remote_refs origin main v1', [], { PROJECT_DIR: work }).trim();
    expect(out).toBe(`${head} ${head}`);
  });

  it("prefers the peeled commit for an annotated tag", () => {
    const { work, head } = seedProbeRemote();
    gitIn(work, "tag", "-a", "v2", "-m", "annotated");
    gitIn(work, "push", "-q", "origin", "refs/tags/v2");
    const out = runLib('probe_remote_refs origin main v2', [], { PROJECT_DIR: work }).trim();
    expect(out).toBe(`${head} ${head}`);
  });

  it("reports absent refs as dashes", () => {
    const { work, head } = seedProbeRemote();
    const out = runLib('probe_remote_refs origin missing v9', [], { PROJECT_DIR: work }).trim();
    expect(out).toBe(`- -`);
    const branchOnly = runLib('probe_remote_refs origin main v9', [], { PROJECT_DIR: work }).trim();
    expect(branchOnly).toBe(`${head} -`);
  });

  it("fails on an unreachable remote", () => {
    const { work } = seedProbeRemote();
    const res = runLibStatus('probe_remote_refs nowhere main v1', [], { PROJECT_DIR: work });
    expect(res.status).not.toBe(0);
  });
});

describe("participating_remotes", () => {
  it("returns origin only without a github remote", () => {
    const { work } = seedProbeRemote();
    expect(runLib('participating_remotes "$1" false', [work]).trim()).toBe("origin");
  });

  it("adds github when configured", () => {
    const { work } = seedProbeRemote();
    gitIn(work, "remote", "add", "github", "/tmp/elsewhere.git");
    expect(runLib('participating_remotes "$1" false', [work]).trim().split("\n")).toEqual(["origin", "github"]);
  });

  it("omits github under --no-mirror", () => {
    const { work } = seedProbeRemote();
    gitIn(work, "remote", "add", "github", "/tmp/elsewhere.git");
    expect(runLib('participating_remotes "$1" true', [work]).trim()).toBe("origin");
  });
});

describe("tag_release snapshot parsing", () => {
  const policy = join(ROOT, "scripts", "lib", "release-policy.ts");
  // Ignore any global/system identity so these tests exercise the CI-runner
  // condition (no global git config) rather than passing on a dev machine.
  const gitEnv = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

  function seedVersionRepo(): { repo: string; head: string } {
    const repo = tempDir("pipe-tag-");
    writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "tag", version: "1.0.0" }) + "\n");
    gitIn(repo, "init", "-q", "-b", "main");
    // tag_release runs plain `git tag -a`; a CI runner has no global identity,
    // and per-command `-c user.name` flags only cover the fixture's own commits.
    gitIn(repo, "config", "user.email", "test@example.com");
    gitIn(repo, "config", "user.name", "Test");
    gitIn(repo, "add", "-A");
    gitIn(repo, "commit", "-q", "-m", "seed");
    return { repo, head: gitIn(repo, "rev-parse", "HEAD") };
  }

  it("creates the tag for an absent remote snapshot", () => {
    const { repo, head } = seedVersionRepo();
    const snap = join(tempDir("pipe-tag-snap-"), "snapshot.tsv");
    writeFileSync(snap, "origin\t-\t-\n");
    runLib('PROJECT_DIR="$1"; tag_release "$2" "$3" "$4"', [repo, "1.0.0", policy, snap], gitEnv);
    expect(gitIn(repo, "rev-parse", "refs/tags/v1.0.0^{commit}")).toBe(head);
  });

  it("keeps a remote tag already at HEAD and creates the local tag", () => {
    const { repo, head } = seedVersionRepo();
    const snap = join(tempDir("pipe-tag-snap-"), "snapshot.tsv");
    writeFileSync(snap, `origin\t${head}\t${head}\n`);
    runLib('PROJECT_DIR="$1"; tag_release "$2" "$3" "$4"', [repo, "1.0.0", policy, snap], gitEnv);
    expect(gitIn(repo, "rev-parse", "refs/tags/v1.0.0^{commit}")).toBe(head);
  });

  it("refuses a remote tag at a different commit from the snapshot", () => {
    const { repo } = seedVersionRepo();
    const snap = join(tempDir("pipe-tag-snap-"), "snapshot.tsv");
    writeFileSync(snap, `origin\t-\t${"0".repeat(40)}\n`);
    const res = runLibStatus('PROJECT_DIR="$1"; tag_release "$2" "$3" "$4"', [repo, "1.0.0", policy, snap], gitEnv);
    expect(res.status).not.toBe(0);
    expect(res.stdout).toContain("already published");
  });
});

// ── release base and base-relative diffs ─────────────────────────────────────
function seedReleaseRepo(): { work: string; remote: string; c1: string; c2: string } {
  const root = tempDir("pipe-base-");
  const remote = join(root, "origin.git");
  const work = join(root, "work");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  writeFileSync(join(work, "file.txt"), "base\n");
  gitIn(work, "add", "-A");
  gitIn(work, "commit", "-q", "-m", "c1");
  const c1 = gitIn(work, "rev-parse", "HEAD");
  gitIn(work, "remote", "add", "origin", remote);
  gitIn(work, "push", "-q", "-u", "origin", "main");
  writeFileSync(join(work, "file.txt"), "second\n");
  gitIn(work, "add", "-A");
  gitIn(work, "commit", "-q", "-m", "c2");
  const c2 = gitIn(work, "rev-parse", "HEAD");
  return { work, remote, c1, c2 };
}

describe("release_base_ref", () => {
  it("prefers the highest published merged tag over a higher local-only tag", () => {
    const { work, c1 } = seedReleaseRepo();
    gitIn(work, "tag", "v2026.1.1", c1);
    gitIn(work, "push", "-q", "origin", "refs/tags/v2026.1.1");
    gitIn(work, "tag", "v2026.2.1", "HEAD");
    expect(runLib('release_base_ref "$1" true', [work]).trim()).toBe(c1);
  });

  it("sorts numerically by X.Y.Z with Node", () => {
    const { work, c1, c2 } = seedReleaseRepo();
    gitIn(work, "tag", "v2026.2.1", c1);
    gitIn(work, "tag", "v2026.10.1", c2);
    gitIn(work, "push", "-q", "origin", "refs/tags/v2026.2.1", "refs/tags/v2026.10.1");
    expect(runLib('release_base_ref "$1" true', [work]).trim()).toBe(c2);
  });

  it("rejects suffixed and non-CalVer tags with the exact ERE", () => {
    const { work, c1 } = seedReleaseRepo();
    gitIn(work, "tag", "v2026.1.1", c1);
    gitIn(work, "push", "-q", "origin", "refs/tags/v2026.1.1");
    gitIn(work, "tag", "v2026.99.99-rc1", "HEAD");
    gitIn(work, "tag", "v2026.99.99+build", "HEAD");
    gitIn(work, "tag", "release-2026.99.99", "HEAD");
    gitIn(work, "tag", "v2026.99", "HEAD");
    expect(runLib('release_base_ref "$1" true', [work]).trim()).toBe(c1);
  });

  it("falls back to origin/main when no merged tag exists", () => {
    const { work, c1 } = seedReleaseRepo();
    expect(runLib('release_base_ref "$1" true', [work]).trim()).toBe(c1);
  });

  it("falls back to the root commit without tags or origin/main", () => {
    const dir = tempDir("pipe-base-root-");
    execFileSync("git", ["init", "-q", "-b", "main", dir]);
    writeFileSync(join(dir, "a.txt"), "a\n");
    gitIn(dir, "add", "-A");
    gitIn(dir, "commit", "-q", "-m", "root");
    writeFileSync(join(dir, "a.txt"), "b\n");
    gitIn(dir, "add", "-A");
    gitIn(dir, "commit", "-q", "-m", "second");
    const root = gitIn(dir, "rev-list", "--max-parents=0", "HEAD");
    expect(runLib('release_base_ref "$1" true', [dir]).trim()).toBe(root);
  });

  it("falls back to local tags with a warning when the origin probe fails", () => {
    const { work, c2 } = seedReleaseRepo();
    gitIn(work, "tag", "v2026.3.1", c2);
    gitIn(work, "remote", "set-url", "origin", "/nonexistent/origin.git");
    const res = runLibStatus('release_base_ref "$1" true', [work]);
    expect(res.status).toBe(0);
    expect(res.stdout.trim()).toBe(c2);
    expect(`${res.stdout}${res.stderr}`).toContain("Cannot probe origin tags");
  });

  it("does not probe origin when probing is disabled", () => {
    const { work, c2 } = seedReleaseRepo();
    gitIn(work, "tag", "v2026.3.1", c2);
    gitIn(work, "remote", "set-url", "origin", "/nonexistent/origin.git");
    expect(runLib('release_base_ref "$1" false', [work]).trim()).toBe(c2);
  });
});

describe("base-relative diff helpers", () => {
  it("sees committed and uncommitted changes", () => {
    const repo = tempDir("pipe-diff-");
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    writeFileSync(join(repo, "a.txt"), "alpha\n");
    gitIn(repo, "add", "-A");
    gitIn(repo, "commit", "-q", "-m", "base");
    const base = gitIn(repo, "rev-parse", "HEAD");
    writeFileSync(join(repo, "a.txt"), "alpha\n\n");
    gitIn(repo, "add", "-A");
    gitIn(repo, "commit", "-q", "-m", "blank line");
    const env = { PROJECT_DIR: repo, RELEASE_BASE: base };
    expect(runLib('whitespace_only_diff a.txt && echo yes || echo no', [], env).trim()).toBe("yes");
    writeFileSync(join(repo, "a.txt"), "alpha\n\nbeta\n");
    expect(runLib('whitespace_only_diff a.txt && echo yes || echo no', [], env).trim()).toBe("no");
    expect(runLib('version_only_diff a.txt && echo yes || echo no', [], env).trim()).toBe("no");
  });

  it("recognizes version-only diffs across committed files", () => {
    const repo = tempDir("pipe-vdiff-");
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    writeFileSync(join(repo, "package.json"), '{\n  "name": "x",\n  "version": "1.0.0"\n}\n');
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "src", "index.ts"), 'const v = "1.0.0";\n');
    gitIn(repo, "add", "-A");
    gitIn(repo, "commit", "-q", "-m", "base");
    const base = gitIn(repo, "rev-parse", "HEAD");
    writeFileSync(join(repo, "package.json"), '{\n  "name": "x",\n  "version": "2.0.0"\n}\n');
    writeFileSync(join(repo, "src", "index.ts"), 'const v = "2.0.0";\n');
    gitIn(repo, "add", "-A");
    gitIn(repo, "commit", "-q", "-m", "bump");
    const env = { PROJECT_DIR: repo, RELEASE_BASE: base };
    expect(runLib('version_only_diff package.json && echo yes || echo no', [], env).trim()).toBe("yes");
    writeFileSync(join(repo, "src", "index.ts"), 'const v = "2.0.0"; const feature = true;\n');
    expect(runLib('version_only_diff src/index.ts && echo yes || echo no', [], env).trim()).toBe("no");
  });
});

describe("spec_req_change wiring", () => {
  it("detects a committed REQ-body change against the release base", () => {
    const repo = tempDir("pipe-spec-change-");
    const runDir = tempDir("pipe-spec-run-");
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    writeFileSync(
      join(repo, "infobroker.md"),
      "# Spec\n\n**REQ-001 — Alpha**\nBody SHALL hold.\n\nNarrative.\n",
    );
    gitIn(repo, "add", "-A");
    gitIn(repo, "commit", "-q", "-m", "base");
    const base = gitIn(repo, "rev-parse", "HEAD");
    writeFileSync(
      join(repo, "infobroker.md"),
      "# Spec\n\n**REQ-001 — Alpha**\nBody SHALL change.\n\nNarrative.\n",
    );
    gitIn(repo, "add", "-A");
    gitIn(repo, "commit", "-q", "-m", "spec change");
    const current = gitIn(repo, "rev-parse", "HEAD");
    const env = { PROJECT_DIR: repo, RELEASE_BASE: base, PIPELINE_RUN_DIR: runDir };
    expect(runLib('spec_req_change && echo changed || echo unchanged', [], env).trim()).toBe("changed");
    expect(
      runLib('spec_req_change && echo changed || echo unchanged', [], {
        ...env,
        RELEASE_BASE: current,
      }).trim(),
    ).toBe("unchanged");
  });
});

describe("prompt base-ref scoping", () => {
  const prompt = (name: string): string =>
    readFileSync(join(ROOT, "scripts", "pipeline", "prompts", name), "utf8");

  it("renders BASE_REF into sync, changelog, and readme prompts", () => {
    for (const name of ["sync.md", "changelog.md", "readme.md"]) {
      expect(prompt(name)).toContain("<BASE_REF>");
    }
  });

  it("does not instruct git diff HEAD for the change set", () => {
    for (const name of ["sync.md", "changelog.md", "readme.md"]) {
      expect(prompt(name)).not.toContain("git diff HEAD");
    }
    expect(prompt("sync-review.md")).toContain("git diff HEAD");
  });
});

// ── state journal flags and the deterministic bump transition ───────────────
describe("state flag helpers", () => {
  it("round-trips a flag and treats absent or malformed input as false", () => {
    const file = join(tempDir("pipe-flag-"), "state.json");
    expect(runLib('state_flag_get "$1" version_bumped', [file]).trim()).toBe("false");
    runLib('state_flag_set "$1" version_bumped', [file]);
    expect(runLib('state_flag_get "$1" version_bumped', [file]).trim()).toBe("true");
    writeFileSync(file, "{not json");
    expect(runLib('state_flag_get "$1" version_bumped', [file]).trim()).toBe("false");
    runLib('state_flag_set "$1" version_bumped', [file]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ version_bumped: true });
  });

  it("only treats strict boolean true as set", () => {
    const file = join(tempDir("pipe-flag-"), "state.json");
    writeFileSync(file, JSON.stringify({ version_bumped: "true", version_bumping: 1 }));
    expect(runLib('state_flag_get "$1" version_bumped', [file]).trim()).toBe("false");
    expect(runLib('state_flag_get "$1" version_bumping', [file]).trim()).toBe("false");
  });

  it("propagates a write failure from state_flag_set", () => {
    const bad = join(tempDir("pipe-flag-"), "missing-dir", "state.json");
    expect(runLibStatus('state_flag_set "$1" version_bumped', [bad]).status).not.toBe(0);
  });

  it("proves the crash-safe bump transition inputs", () => {
    const dir = tempDir("pipe-flag-");
    const bumping = join(dir, "bumping.json");
    const bumped = join(dir, "bumped.json");
    writeFileSync(bumping, JSON.stringify({ repo: "r", version_bumping: true }));
    writeFileSync(bumped, JSON.stringify({ repo: "r", version_bumping: true, version_bumped: true }));
    expect(runLib('state_flag_get "$1" version_bumped', [bumping]).trim()).toBe("false");
    expect(runLib('state_flag_get "$1" version_bumping', [bumping]).trim()).toBe("true");
    expect(runLib('state_flag_get "$1" version_bumped', [bumped]).trim()).toBe("true");
  });

  it("marks only through the checked writer", () => {
    const file = join(tempDir("pipe-flag-"), "state.json");
    runLib('state_mark "$1" sync', [file]);
    expect(JSON.parse(readFileSync(file, "utf8")).sync).toBe(true);
  });
});

describe("sync prompt bump ownership", () => {
  it("no longer owns the version bump", () => {
    const prompt = readFileSync(join(ROOT, "scripts", "pipeline", "prompts", "sync.md"), "utf8");
    expect(prompt).not.toContain("version-bump");
    expect(prompt).toContain("<BASE_REF>");
  });
});

// ── run lock and HEAD guards ─────────────────────────────────────────────────
function seedGuardRepo(): { repo: string; head: string; parent: string } {
  const repo = tempDir("pipe-guard-");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  writeFileSync(join(repo, "a.txt"), "one\n");
  gitIn(repo, "add", "-A");
  gitIn(repo, "commit", "-q", "-m", "first");
  const parent = gitIn(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, "a.txt"), "two\n");
  gitIn(repo, "add", "-A");
  gitIn(repo, "commit", "-q", "-m", "second");
  return { repo, head: gitIn(repo, "rev-parse", "HEAD"), parent };
}

function waitUntil(predicate: () => boolean, ms = 3000): boolean {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    execFileSync("sleep", ["0.02"]);
  }
  return predicate();
}

describe("assert_head_unchanged", () => {
  it("passes when HEAD and branch match", () => {
    const { repo, head } = seedGuardRepo();
    expect(runLibStatus('assert_head_unchanged "$1" "$2" "$3" "$4"', [repo, head, "main", "test"]).status).toBe(0);
  });

  it("fails on a different commit and names the phase", () => {
    const { repo, head } = seedGuardRepo();
    const res = runLibStatus('assert_head_unchanged "$1" "$2" "$3" "$4"', [repo, "0".repeat(40), "main", "before commit"]);
    expect(res.status).not.toBe(0);
    expect(`${res.stdout}${res.stderr}`).toContain("before commit");
    expect(`${res.stdout}${res.stderr}`).toContain(head);
  });

  it("fails on a different branch", () => {
    const { repo, head } = seedGuardRepo();
    const res = runLibStatus('assert_head_unchanged "$1" "$2" "$3" "$4"', [repo, head, "other", "test"]);
    expect(res.status).not.toBe(0);
    expect(`${res.stdout}${res.stderr}`).toContain("other");
  });
});

describe("assert_commit_parent", () => {
  it("passes when HEAD^ matches the expected parent", () => {
    const { repo, parent } = seedGuardRepo();
    expect(runLibStatus('assert_commit_parent "$1" "$2"', [repo, parent]).status).toBe(0);
  });

  it("fails when HEAD^ is different", () => {
    const { repo, head } = seedGuardRepo();
    const res = runLibStatus('assert_commit_parent "$1" "$2"', [repo, head]);
    expect(res.status).not.toBe(0);
    expect(`${res.stdout}${res.stderr}`).toContain("Commit parent guard");
  });
});

describe("acquire_repo_lock", () => {
  it("refuses a held lock and allows a released lock to be reused", () => {
    const { repo } = seedGuardRepo();
    const lock = join(repo, ".git", "infobroker-pipeline.lock");
    const ready = join(tempDir("pipe-lock-"), "ready");
    const holder = spawn("bash", ["-c", 'exec 9<>"$1"; flock 9; touch "$2"; sleep 20', "_", lock, ready], {
      stdio: "ignore",
    });
    try {
      expect(waitUntil(() => existsSync(ready))).toBe(true);
      const refused = runLibStatus('acquire_repo_lock "$1"', [repo]);
      expect(refused.status).not.toBe(0);
      expect(`${refused.stdout}${refused.stderr}`).toContain("infobroker-pipeline.lock");
    } finally {
      holder.kill();
    }
    expect(waitUntil(() => spawnSync("flock", ["-n", lock, "true"]).status === 0)).toBe(true);
    const out = runLib('acquire_repo_lock "$1"; release_repo_lock; echo ok', [repo]).trim();
    expect(out).toBe("ok");
    expect(existsSync(lock)).toBe(true);
    expect(spawnSync("flock", ["-n", lock, "true"]).status).toBe(0);
  });

  it("ignores stale PID text when no process holds the flock", () => {
    const { repo } = seedGuardRepo();
    const lock = join(repo, ".git", "infobroker-pipeline.lock");
    writeFileSync(lock, "999999\n");
    const out = runLib('acquire_repo_lock "$1"; release_repo_lock; echo ok', [repo]).trim();
    expect(out).toBe("ok");
  });
});

// ── changelog promotion gate and prompt ──────────────────────────────────────
describe("changelog release prompt and gate", () => {
  const prompt = readFileSync(
    join(ROOT, "scripts", "pipeline", "prompts", "changelog.md"),
    "utf8",
  );

  it("carries BASE_REF, VERSION, the no-Unreleased rule, and both tokens", () => {
    expect(prompt).toContain("<BASE_REF>");
    expect(prompt).toContain("<VERSION>");
    expect(prompt).toContain("## Unreleased");
    expect(prompt).toContain("CHANGELOG UPDATED.");
    expect(prompt).toContain("CHANGELOG NO CHANGE.");
  });

  it("renders the retry prompt from the substituted template without placeholders", () => {
    const base = "0123456789abcdef0123456789abcdef01234567";
    const rendered = prompt
      .replace(/<BASE_REF>/g, base)
      .replace(/<VERSION>/g, "2026.12.20");
    const retry = `${rendered}\n\nThe pipeline detected a semantic change this run (REQ or src behavior). Add the entry now; do not report CHANGELOG NO CHANGE.\n`;
    expect(retry).toContain(base);
    expect(retry).toContain("2026.12.20");
    expect(retry).not.toContain("<BASE_REF>");
    expect(retry).not.toContain("<VERSION>");
    const script = readFileSync(join(ROOT, "scripts", "push-pipeline.sh"), "utf8");
    expect(script).toContain('cat "$CHANGELOG_PROMPT"');
    expect(script).not.toContain('cat "$PROMPT_DIR/changelog.md"');
    expect(script).toContain('s|<VERSION>|$RELEASE_VERSION|g');
  });

  it("skips promotion and check for ranges excluding changelog", () => {
    const runs = (start: string, end: string): boolean =>
      runLibStatus('step_should_run "$1" changelog "$2" "$3"', [ORDER, start, end]).status === 0;
    expect(runs("", "auth")).toBe(false);
    expect(runs("", "readthrough")).toBe(false);
    expect(runs("scan", "")).toBe(false);
    expect(runs("sync", "changelog")).toBe(true);
    expect(runs("changelog", "changelog")).toBe(true);
    expect(runs("", "changelog")).toBe(true);
  });
});

// ── completion-token gates ───────────────────────────────────────────────────
describe("completion token helpers", () => {
  const writeFile = (name: string, body: string): string => {
    const file = join(tempDir("pipe-token-"), name);
    writeFileSync(file, body);
    return file;
  };

  it("require_token accepts a whole-line match and rejects missing/empty", () => {
    const ok = writeFile("ok.txt", "noise\nDONE.\n");
    expect(runLibStatus('require_token "$1" "$2" "$3"', [ok, "^DONE\\.$", "DONE"]).status).toBe(0);
    const missing = writeFile("missing.txt", "not done\n");
    const res = runLibStatus('require_token "$1" "$2" "$3"', [missing, "^DONE\\.$", "DONE"]);
    expect(res.status).not.toBe(0);
    expect(`${res.stdout}${res.stderr}`).toContain("DONE");
    const empty = writeFile("empty.txt", "");
    expect(runLibStatus('require_token "$1" "$2" "$3"', [empty, "^DONE\\.$", "DONE"]).status).not.toBe(0);
  });

  it("sync_completion_kind selects the last exact whole-line match", () => {
    const complete = writeFile("complete.txt", "SYNC COMPLETE.\n");
    expect(runLib('sync_completion_kind "$1"', [complete]).trim()).toBe("complete");
    const noReq = writeFile("noreq.txt", "SYNC COMPLETE (no REQ changes).\n");
    expect(runLib('sync_completion_kind "$1"', [noReq]).trim()).toBe("no-req");
    const both = writeFile("both.txt", "SYNC COMPLETE.\nSYNC COMPLETE (no REQ changes).\n");
    expect(runLib('sync_completion_kind "$1"', [both]).trim()).toBe("no-req");
    const prose = writeFile("prose.txt", "We will report SYNC COMPLETE. later.\nSYNC COMPLETE.\n");
    expect(runLib('sync_completion_kind "$1"', [prose]).trim()).toBe("complete");
    const onlyNoReq = writeFile("only-noreq.txt", "SYNC COMPLETE (no REQ changes).\n");
    expect(runLib('sync_completion_kind "$1"', [onlyNoReq]).trim()).toBe("no-req");
    const missing = writeFile("missing.txt", "SYNC COMPLETE (almost).\n");
    const res = runLibStatus('sync_completion_kind "$1"', [missing]);
    expect(res.status).not.toBe(0);
    expect(res.stdout.trim()).toBe("missing");
  });

  it("readme_verify_high_count parses singular, plural, and (s) forms", () => {
    const forms: Array<[string, string]> = [
      ["VERIFY claims: 0 high-severity finding(s).\n", "0"],
      ["VERIFY claims: 3 high-severity findings.\n", "3"],
      ["VERIFY claims: 1 high-severity finding.\n", "1"],
      ["VERIFY cheap: 1 high-severity finding.\nVERIFY latest: 2 high-severity findings.\n", "2"],
    ];
    for (const [body, expected] of forms) {
      const file = writeFile("verify.txt", body);
      expect(runLib('readme_verify_high_count "$1"', [file]).trim()).toBe(expected);
    }
  });

  it("readme_verify_high_count fails on missing, non-numeric, trailing prose, malformed", () => {
    const badBodies = [
      "no verify line\n",
      "VERIFY claims: many high-severity findings.\n",
      "VERIFY claims: 0 high-severity finding(s). extra prose\n",
      "VERIFY claims: 0 high-severity finding(s)\n",
      "",
    ];
    for (const body of badBodies) {
      const file = writeFile("bad-verify.txt", body);
      expect(runLibStatus('readme_verify_high_count "$1"', [file]).status).not.toBe(0);
    }
    expect(
      runLibStatus('readme_verify_high_count "$1"', [join(tempDir("pipe-token-"), "nope.txt")]).status,
    ).not.toBe(0);
  });

  it("keeps the exact token wording in the prompt templates", () => {
    const prompt = (name: string): string =>
      readFileSync(join(ROOT, "scripts", "pipeline", "prompts", name), "utf8");
    expect(prompt("readthrough.md")).toContain("READTHROUGH <crit> critical; <high> high; <info> info");
    expect(prompt("readme.md")).toContain("VERIFY <summary> <N> high-severity finding(s).");
    expect(prompt("readme.md")).toContain("README UPDATE COMPLETE.");
    expect(prompt("scan.md")).toContain("<LABEL> SCAN COMPLETE. <N> findings.");
    expect(prompt("scan-git.md")).toContain("<LABEL> GIT SCAN COMPLETE. <N> findings.");
  });
});

// ── fail-closed deterministic scans ──────────────────────────────────────────
describe("valid_scan_summary", () => {
  const writeSummary = (body: string): string => {
    const file = join(tempDir("pipe-scan-summary-"), "scan.json");
    writeFileSync(file, body);
    return file;
  };

  it("accepts complete numeric and array findings summaries", () => {
    expect(runLibStatus('valid_scan_summary "$1"', [writeSummary(JSON.stringify({ status: "complete", findings: 0 }))]).status).toBe(0);
    expect(runLibStatus('valid_scan_summary "$1"', [writeSummary(JSON.stringify({ status: "complete", findings: [1, 2] }))]).status).toBe(0);
  });

  it("rejects missing, malformed, and incomplete summaries", () => {
    const missing = join(tempDir("pipe-scan-summary-"), "nope.json");
    expect(runLibStatus('valid_scan_summary "$1"', [missing]).status).not.toBe(0);
    expect(runLibStatus('valid_scan_summary "$1"', [writeSummary("not json")]).status).not.toBe(0);
    expect(runLibStatus('valid_scan_summary "$1"', [writeSummary(JSON.stringify({ status: "complete", findings: "many" }))]).status).not.toBe(0);
    expect(runLibStatus('valid_scan_summary "$1"', [writeSummary(JSON.stringify({ status: "running", findings: 0 }))]).status).not.toBe(0);
  });
});

describe("run_scan_deterministic", () => {
  const VALID_SCRIPT = `import { writeFileSync } from "node:fs";
const out = process.argv[process.argv.indexOf("--out") + 1];
writeFileSync(out, JSON.stringify({ status: "complete", findings: 0 }) + "\\n");
`;

  function seedScanProject(refsScript: string, gitScript: string): { project: string; runDir: string } {
    const root = tempDir("pipe-scan-proj-");
    const project = join(root, "project");
    const runDir = join(root, "run");
    mkdirSync(join(project, "scripts"), { recursive: true });
    mkdirSync(runDir, { recursive: true });
    writeFileSync(
      join(project, "package.json"),
      JSON.stringify({
        name: "scan-fixture",
        version: "0.0.0",
        scripts: { "check-fixtures": "exit 0" },
      }) + "\n",
    );
    writeFileSync(join(project, "scripts", "scan-refs.ts"), refsScript);
    writeFileSync(join(project, "scripts", "scan-git-refs.ts"), gitScript);
    symlinkSync(join(ROOT, "node_modules"), join(project, "node_modules"), "dir");
    return { project, runDir };
  }

  it("passes for two valid summaries and clears stale scan artifacts", () => {
    const { project, runDir } = seedScanProject(VALID_SCRIPT, VALID_SCRIPT);
    writeFileSync(join(runDir, "scan-stale.json"), "stale\n");
    writeFileSync(join(runDir, "scan-stale.txt"), "stale\n");
    writeFileSync(join(runDir, "scan-refs.json"), "stale\n");
    const res = runLibStatus("run_scan_deterministic", [], { PROJECT_DIR: project, PIPELINE_RUN_DIR: runDir });
    expect(res.status, `${res.stdout}${res.stderr}`).toBe(0);
    expect(existsSync(join(runDir, "scan-stale.json"))).toBe(false);
    expect(existsSync(join(runDir, "scan-stale.txt"))).toBe(false);
    expect(existsSync(join(runDir, "scan-refs.json"))).toBe(true);
    expect(existsSync(join(runDir, "scan-git-refs.json"))).toBe(true);
  });

  it("fails when a scanner exits non-zero", () => {
    const { project, runDir } = seedScanProject("process.exit(2);\n", VALID_SCRIPT);
    const res = runLibStatus("run_scan_deterministic", [], { PROJECT_DIR: project, PIPELINE_RUN_DIR: runDir });
    expect(res.status).not.toBe(0);
  });

  it("fails when scan-refs.json is malformed", () => {
    const malformed = `import { writeFileSync } from "node:fs";
const out = process.argv[process.argv.indexOf("--out") + 1];
writeFileSync(out, "not json\\n");
`;
    const { project, runDir } = seedScanProject(malformed, VALID_SCRIPT);
    const res = runLibStatus("run_scan_deterministic", [], { PROJECT_DIR: project, PIPELINE_RUN_DIR: runDir });
    expect(res.status).not.toBe(0);
  });

  it("fails when scan-git-refs.json is incomplete", () => {
    const incomplete = `import { writeFileSync } from "node:fs";
const out = process.argv[process.argv.indexOf("--out") + 1];
writeFileSync(out, JSON.stringify({ status: "running", findings: 0 }) + "\\n");
`;
    const { project, runDir } = seedScanProject(VALID_SCRIPT, incomplete);
    const res = runLibStatus("run_scan_deterministic", [], { PROJECT_DIR: project, PIPELINE_RUN_DIR: runDir });
    expect(res.status).not.toBe(0);
  });
});

// ── recovery guidance, summaries, run-id, and dry-run invariant ──────────────
describe("print_no_commit_guidance", () => {
  it("prints only non-destructive commands, each anchored with -C <project-dir>", () => {
    const dir = tempDir("pipe-guide-");
    const out = runLib('print_no_commit_guidance "$1"', [dir]);
    expect(out).not.toContain("reset --hard");
    expect(out).not.toContain("clean -fd");
    expect(out).toContain(`git -C "${dir}" status --short`);
    expect(out).toContain(`git -C "${dir}" diff --cached --stat`);
    expect(out).toContain(`git -C "${dir}" reset`);
    expect(out).toContain(`git -C "${dir}" checkout -- <path>`);
    for (const line of out.split("\n")) {
      if (line.includes("git ")) expect(line).toContain(`git -C "${dir}"`);
    }
  });
});

describe("compose_commit_summary", () => {
  const summary = (...args: string[]): string =>
    runLib('compose_commit_summary "$1" "$2" "$3" "$4" "$5"', args).trim();

  it("reports deterministic mode truthfully", () => {
    expect(summary("deterministic", "skipped", "skipped", "0", "-")).toBe(
      "Deterministic release. Dead-code scan: 0 findings.",
    );
    expect(summary("deterministic", "complete", "updated", "?", "audit,readme")).toBe(
      "Deterministic release.",
    );
    expect(summary("deterministic", "skipped", "skipped", "4", "-")).toBe(
      "Deterministic release. Dead-code scan: 4 findings.",
    );
  });

  it("reports full mode only for steps that actually passed", () => {
    expect(
      summary(
        "full",
        "complete",
        "updated",
        "2",
        "audit,readthrough,sync,auth,changelog,scan,readme",
      ),
    ).toBe(
      "Spec audited. Server synced to spec. Changelog updated. Dead-code scan: 2 findings. README and references refreshed.",
    );
    expect(summary("full", "no-req", "no-change", "?", "readthrough,sync,changelog,scan,readme")).toBe(
      "README and references refreshed.",
    );
    expect(summary("full", "missing", "skipped", "3", "audit,readthrough,scan")).toBe(
      "Spec audited. Dead-code scan: 3 findings.",
    );
    expect(summary("full", "skipped", "updated", "?", "audit")).toBe(
      "Spec audited. Changelog updated.",
    );
    expect(summary("full", "complete", "no-change", "0", "-")).toBe(
      "Server synced to spec. Dead-code scan: 0 findings.",
    );
    expect(summary("full", "skipped", "skipped", "?", "-")).toBe("");
  });

  it("keeps the exact Dead-code sentence for every numeric count", () => {
    expect(summary("full", "skipped", "skipped", "7", "-")).toContain(
      "Dead-code scan: 7 findings.",
    );
  });
});

describe("run-id validation", () => {
  it("rejects an invalid --run-id before creating a run directory", () => {
    const tmp = tempDir("pipe-runid-");
    const res = spawnSync("bash", ["scripts/push-pipeline.sh", "--run-id=bad/name"], {
      cwd: ROOT,
      env: { ...process.env, TMPDIR: tmp },
      encoding: "utf8",
    });
    expect(res.status).toBe(1);
    expect(`${res.stdout}${res.stderr}`).toContain("Invalid --run-id");
    expect(existsSync(join(tmp, "infobroker", "pipeline-logs"))).toBe(false);
  });
});

describe("dry_run_tree_unchanged", () => {
  it("compares the porcelain status with the run-start snapshot", () => {
    const repo = tempDir("pipe-dry-");
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    writeFileSync(join(repo, "a.txt"), "a\n");
    gitIn(repo, "add", "-A");
    gitIn(repo, "commit", "-q", "-m", "seed");
    expect(runLibStatus('dry_run_tree_unchanged "$1" "$2"', [repo, ""]).status).toBe(0);
    writeFileSync(join(repo, "new.txt"), "new\n");
    expect(runLibStatus('dry_run_tree_unchanged "$1" "$2"', [repo, ""]).status).not.toBe(0);
    const status = gitIn(repo, "status", "--porcelain");
    expect(runLibStatus('dry_run_tree_unchanged "$1" "$2"', [repo, status]).status).toBe(0);
  });
});

// ── split-commit review cursor and pre-flight divergence ─────────────────────
describe("last_review_shard full commit messages", () => {
  it("reads a marker from a split-series body line", () => {
    const messages = `Docs: update for 2026-11-06

Push pipeline 2026-11-06 (review S3/6)

Changelog updated.

feat: unrelated
`;
    expect(runLib('last_review_shard "$1"', [messages]).trim()).toBe("S3");
  });

  it("reads a subject-line marker", () => {
    const messages = `Push pipeline 2026-11-06 (review S4/6)

Changelog updated.

Push pipeline 2026-11-05 (review S2/6)
`;
    expect(runLib('last_review_shard "$1"', [messages]).trim()).toBe("S4");
  });

  it("resets to S1 after a deep-review line", () => {
    const messages = `Push pipeline 2026-11-06 (deep review)

Push pipeline 2026-11-05 (review S5/6)
`;
    expect(runLib('last_review_shard "$1"', [messages]).trim()).toBe("");
  });

  it("finds the newest body marker across mixed conventional and pipeline history", () => {
    const messages = `feat: unrelated

Body text.

Fix: update for 2026-11-06

Push pipeline 2026-11-06 (review S2/6)

Push pipeline 2026-11-05 (review S1/6)
`;
    expect(runLib('last_review_shard "$1"', [messages]).trim()).toBe("S2");
  });
});

describe("preflight_divergence", () => {
  function seedDivergence(): { local: string; other: string } {
    const root = tempDir("pipe-diverge-");
    const remote = join(root, "origin.git");
    const seed = join(root, "seed");
    execFileSync("git", ["init", "-q", "--bare", remote]);
    execFileSync("git", ["init", "-q", "-b", "main", seed]);
    writeFileSync(join(seed, "a.txt"), "base\n");
    gitIn(seed, "add", "-A");
    gitIn(seed, "commit", "-q", "-m", "seed");
    gitIn(seed, "remote", "add", "origin", remote);
    gitIn(seed, "push", "-q", "-u", "origin", "main");
    const local = join(root, "local");
    const other = join(root, "other");
    execFileSync("git", ["clone", "-q", "-b", "main", remote, local]);
    execFileSync("git", ["clone", "-q", "-b", "main", remote, other]);
    return { local, other };
  }

  it("reports ok when up to date", () => {
    const { local } = seedDivergence();
    const res = runLibStatus('preflight_divergence "$1" "$2" "$3"', [local, "main", "false"]);
    expect(res.status).toBe(0);
    expect(res.stdout.trim()).toBe("ok");
  });

  it("reports behind:<N> and fails without force-push", () => {
    const { local, other } = seedDivergence();
    writeFileSync(join(other, "b.txt"), "other\n");
    gitIn(other, "add", "-A");
    gitIn(other, "commit", "-q", "-m", "other");
    gitIn(other, "push", "-q", "origin", "main");
    const res = runLibStatus('preflight_divergence "$1" "$2" "$3"', [local, "main", "false"]);
    expect(res.status).toBe(1);
    expect(res.stdout.trim()).toBe("behind:1");
  });

  it("reports behind:<N> and succeeds with force-push", () => {
    const { local, other } = seedDivergence();
    writeFileSync(join(other, "b.txt"), "other\n");
    gitIn(other, "add", "-A");
    gitIn(other, "commit", "-q", "-m", "other");
    gitIn(other, "push", "-q", "origin", "main");
    const res = runLibStatus('preflight_divergence "$1" "$2" "$3"', [local, "main", "true"]);
    expect(res.status).toBe(0);
    expect(res.stdout.trim()).toBe("behind:1");
  });

  it("reports fetch-failed and returns 0 when the fetch fails", () => {
    const { local } = seedDivergence();
    gitIn(local, "remote", "set-url", "origin", "/nonexistent/origin.git");
    const res = runLibStatus('preflight_divergence "$1" "$2" "$3"', [local, "main", "false"]);
    expect(res.status).toBe(0);
    expect(res.stdout.trim()).toBe("fetch-failed");
  });
});

// ── static preflight and prompt division of labor ────────────────────────────
describe("static preflight and prompt alignment", () => {
  const prompt = (name: string): string =>
    readFileSync(join(ROOT, "scripts", "pipeline", "prompts", name), "utf8");

  it("static_audit_cmd is the exact static command and excludes the full check", () => {
    const expected =
      "npm run typecheck && npm run lint:ts && npm run validate-spec && npm run validate-readme && npm run check-script-discipline && npm run version-sync";
    const actual = runLib("static_audit_cmd").trim();
    expect(actual).toBe(expected);
    expect(actual).not.toMatch(/(^|&&\s*)npm run check(\s|&&|$)/);
  });

  it("changelog prompt requires a bullet for any REQ body change", () => {
    const text = prompt("changelog.md");
    expect(text).toContain("Require a bullet for any added or modified REQ body");
    expect(text).toContain("`CHANGELOG NO CHANGE.` is allowed only when no REQ body changed");
  });

  it("readthrough prompt states the three finding tiers", () => {
    const text = prompt("readthrough.md");
    expect(text).toContain("critical findings halt");
    expect(text).toContain("high findings enter bounded repair");
    expect(text).toContain("info is advisory");
  });

  it("fix-high and sync prompts do not instruct the full gate or test runs", () => {
    for (const name of ["fix-high.md", "sync.md"]) {
      const text = prompt(name);
      expect(text, name).not.toContain("npm run check");
      expect(text, name).not.toContain("npm test");
    }
  });

  it("scan prompt includes docs/ in the root docs scope", () => {
    expect(prompt("scan.md")).toContain("and `docs/`");
  });

  it("fix-gate forbids invoking the full check from a repair turn", () => {
    const text = prompt("fix-gate.md");
    expect(text).toContain("Never invoke");
    expect(text).toContain("npm run check");
    expect(text).toContain("pipeline re-runs the failed");
  });
});

describe("sync_review_required", () => {
  function seedSyncRepo(): { repo: string; base: string } {
    const repo = tempDir("pipe-sync-review-");
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "src", "index.ts"), 'const server = {\n  version: "1.0.0",\n};\n');
    writeFileSync(join(repo, "src", "other.ts"), "export const x = 1;\n");
    writeFileSync(join(repo, "config.json"), '{"version":"1.0.0"}\n');
    gitIn(repo, "add", "-A");
    gitIn(repo, "commit", "-q", "-m", "seed");
    return { repo, base: gitIn(repo, "rev-parse", "HEAD") };
  }

  it("skips the review when only src/index.ts version literals changed", () => {
    const { repo } = seedSyncRepo();
    writeFileSync(join(repo, "src", "index.ts"), 'const server = {\n  version: "2.0.0",\n};\n');
    expect(runLib('sync_review_required "$1"', [repo]).trim()).toBe("false");
  });

  it("requires the review for any other source or config change", () => {
    const { repo } = seedSyncRepo();
    writeFileSync(join(repo, "src", "other.ts"), "export const x = 2;\n");
    expect(runLib('sync_review_required "$1"', [repo]).trim()).toBe("true");
    writeFileSync(join(repo, "src", "other.ts"), "export const x = 1;\n");
    writeFileSync(join(repo, "config.json"), '{"version":"2.0.0"}\n');
    expect(runLib('sync_review_required "$1"', [repo]).trim()).toBe("true");
  });

  it("requires the review for a non-version edit in src/index.ts", () => {
    const { repo } = seedSyncRepo();
    writeFileSync(join(repo, "src", "index.ts"), 'const server = {\n  version: "2.0.0",\n  feature: true,\n};\n');
    expect(runLib('sync_review_required "$1"', [repo]).trim()).toBe("true");
  });
});

describe("readme_content_changed", () => {
  function seedReadmeRepo(): { repo: string; base: string } {
    const repo = tempDir("pipe-readme-guard-");
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    writeFileSync(
      join(repo, "README.md"),
      "# Fixture\n\nLast updated: 2026-12-20.\n\nBuilt from spec (v2026.12.20).\n",
    );
    gitIn(repo, "add", "-A");
    gitIn(repo, "commit", "-q", "-m", "seed");
    return { repo, base: gitIn(repo, "rev-parse", "HEAD") };
  }

  it("treats a Last updated and spec version edit as unchanged", () => {
    const { repo, base } = seedReadmeRepo();
    writeFileSync(
      join(repo, "README.md"),
      "# Fixture\n\nLast updated: 2026-12-21.\n\nBuilt from spec (v2026.12.21).\n",
    );
    expect(runLibStatus('readme_content_changed "$1" "$2"', [repo, base]).status).not.toBe(0);
  });

  it("reports a prose change as content changed", () => {
    const { repo, base } = seedReadmeRepo();
    writeFileSync(
      join(repo, "README.md"),
      "# Fixture\n\nLast updated: 2026-12-20.\n\nBuilt from spec (v2026.12.20).\nAdded a paragraph.\n",
    );
    expect(runLibStatus('readme_content_changed "$1" "$2"', [repo, base]).status).toBe(0);
  });
});

describe("ai_diff_gate_action", () => {
  const cases: Array<[string, string, string, string, string]> = [
    ["true", "false", "false", "true", "pass"],
    ["false", "false", "false", "false", "pass"],
    ["false", "true", "false", "true", "pass"],
    ["false", "true", "true", "true", "pass"],
    ["false", "false", "true", "true", "prompt"],
    ["false", "false", "false", "true", "require-flag"],
  ];
  for (const [noAi, accept, interactive, dirty, expected] of cases) {
    it(`no_ai=${noAi} accept=${accept} interactive=${interactive} dirty=${dirty} → ${expected}`, () => {
      expect(
        runLib('ai_diff_gate_action "$1" "$2" "$3" "$4"', [noAi, accept, interactive, dirty]).trim(),
      ).toBe(expected);
    });
  }
});

describe("pipeline_step_invocation", () => {
  const env = { PIPELINE_SERVER_URL: "http://localhost:1" };

  it("builds a fresh per-step invocation with title, agent, auto, and optional model", () => {
    const out = runLib(
      'pipeline_step_invocation "push-pipeline-run-scan-100" "build" "model-x"',
      [],
      env,
    );
    const words = out.trim().split("\n");
    expect(words).toContain("--title");
    expect(words).toContain("push-pipeline-run-scan-100");
    expect(words).toContain("--agent");
    expect(words).toContain("build");
    expect(words).toContain("--auto");
    expect(words).toContain("--model");
    expect(words).toContain("model-x");
    expect(out).not.toContain("--session");
    expect(out).not.toContain("--fork");
  });

  it("omits --model when no model is supplied and omits --session", () => {
    const out = runLib('pipeline_step_invocation "push-pipeline-run-sync-100" "build"', [], env);
    expect(out).not.toContain("--model");
    expect(out).not.toContain("--session");
  });

  it("produces different titles for different labels", () => {
    const a = runLib('pipeline_step_invocation "push-pipeline-run-scan-100" "build"', [], env);
    const b = runLib('pipeline_step_invocation "push-pipeline-run-sync-100" "build"', [], env);
    expect(a).not.toBe(b);
  });
});

describe("release_tag_message", () => {
  it("uses the CHANGELOG title when the version heading has one", () => {
    const dir = tempDir("pipe-tagmsg-");
    writeFileSync(
      join(dir, "CHANGELOG.md"),
      "# Changelog\n\n## 2026.12.20 — Release pipeline process improvements\n\n- Entry.\n",
    );
    expect(runLib('release_tag_message "$1"', ["2026.12.20"], { PROJECT_DIR: dir }).trim()).toBe(
      "v2026.12.20 — Release pipeline process improvements",
    );
  });

  it("falls back to Release v<version> for a bare heading", () => {
    const dir = tempDir("pipe-tagmsg-bare-");
    writeFileSync(join(dir, "CHANGELOG.md"), "# Changelog\n\n## 2026.12.20\n\n- Entry.\n");
    expect(runLib('release_tag_message "$1"', ["2026.12.20"], { PROJECT_DIR: dir }).trim()).toBe(
      "Release v2026.12.20",
    );
    writeFileSync(join(dir, "CHANGELOG.md"), "# Changelog\n\n## 2026.12.20 — \n\n- Entry.\n");
    expect(runLib('release_tag_message "$1"', ["2026.12.20"], { PROJECT_DIR: dir }).trim()).toBe(
      "Release v2026.12.20",
    );
  });
});

describe("compose_commit_trailers", () => {
  it("emits all five trailers with normalized none values", () => {
    const out = runLib('compose_commit_trailers "$1" "$2" "$3" "$4" "$5"', [
      "abc123",
      "2026.12.20",
      "S3",
      "run-20261220-000000",
      "",
    ]).trim();
    expect(out).toBe(
      [
        "Release-Base: abc123",
        "Release-Version: 2026.12.20",
        "Review-Shard: S3",
        "Run-Id: run-20261220-000000",
        "Repairs: none",
      ].join("\n"),
    );
  });

  it("carries single/split labels and repair counts", () => {
    const single = runLib('compose_commit_trailers "$1" "$2" "$3" "$4" "$5"', [
      "base",
      "1.0.0",
      "none",
      "run-single",
      "none",
    ]).trim();
    expect(single).toContain("Review-Shard: none");
    expect(single).toContain("Repairs: none");
    const split = runLib('compose_commit_trailers "$1" "$2" "$3" "$4" "$5"', [
      "base",
      "1.0.0",
      "deep",
      "run-split",
      "Read-through=1,Final gate=2",
    ]).trim();
    expect(split).toContain("Review-Shard: deep");
    expect(split).toContain("Repairs: Read-through=1,Final gate=2");
  });
});

describe("deterministic generated references", () => {
  it("regenerates config.schema.json with the other generated references", () => {
    const script = readFileSync(join(ROOT, "scripts", "push-pipeline.sh"), "utf8");
    const refsBlock = /GENERATED_REFS=\(([\s\S]*?)\)/.exec(script)?.[1] ?? "";
    const gensBlock = /GENERATED_GENS=\(([^)]*)\)/.exec(script)?.[1] ?? "";
    expect(refsBlock).toContain("config.schema.json");
    expect(gensBlock).toContain("generate-config-schema");
  });
});

describe("repair_loop gate timing", () => {
  it("records the timing file for a passing gate", () => {
    const dir = tempDir("pipe-timing-pass-");
    const res = runLibStatus(
      'declare -A REPAIR_ATTEMPTS; PROJECT_DIR="$1"; PIPELINE_RUN_DIR="$2"; NO_AI=true; DRY_RUN=false; repair_loop probe true /dev/null 2 "$2/log" "$2/out"',
      [ROOT, dir],
      { INFOBROKER_PIPELINE_STUB: "", INFOBROKER_PIPELINE_TEST_ROOT: "" },
    );
    expect(res.status, `${res.stdout}${res.stderr}`).toBe(0);
    const timing = join(dir, "timings", "gate-probe");
    expect(existsSync(timing)).toBe(true);
    expect(Number.isFinite(Number(readFileSync(timing, "utf8").trim()))).toBe(true);
  });

  it("records the timing file when a gate fails under --no-ai", () => {
    const dir = tempDir("pipe-timing-fail-");
    const res = runLibStatus(
      'declare -A REPAIR_ATTEMPTS; PROJECT_DIR="$1"; PIPELINE_RUN_DIR="$2"; NO_AI=true; DRY_RUN=false; repair_loop probe false /dev/null 2 "$2/log" "$2/out"',
      [ROOT, dir],
      { INFOBROKER_PIPELINE_STUB: "", INFOBROKER_PIPELINE_TEST_ROOT: "" },
    );
    expect(res.status).not.toBe(0);
    const timing = join(dir, "timings", "gate-probe");
    expect(existsSync(timing)).toBe(true);
    expect(Number.isFinite(Number(readFileSync(timing, "utf8").trim()))).toBe(true);
  });
});
