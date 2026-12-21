#!/usr/bin/env npx tsx
/**
 * test-push-pipeline.ts — hermetic harness for the publication pipeline. [gate]
 *
 * Purpose: the shell pipeline could only be tested against production, so a
 * control-flow defect surfaced as a failed publish. This harness builds a
 * disposable repository with a bare remote, copies the real pipeline scripts
 * into it, and stubs only the project toolchain (`INFOBROKER_PIPELINE_STUB=1`,
 * double-keyed to the scratch root). State, staging, denylist, secret scan,
 * commit, tag decision, atomic push, and resume are exercised for real.
 *
 * Usage: npx tsx scripts/test-push-pipeline.ts [--keep]
 * Exit codes: 0 = every case passed, 1 = a case failed, 2 = fatal.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { handleHelp, parseFlag, rejectUnknown } from "./lib/args.js";

const ROOT = join(import.meta.dirname, "..");
const SCRATCH_BASE = join("/tmp/opencode", "push-pipeline-harness");
const VERSION = "2026.11.7";
const TAG = `v${VERSION}`;

const USAGE = `Usage: npx tsx scripts/test-push-pipeline.ts [--keep]

  --keep  Keep the scratch repositories for debugging.
  --help  Show this message.
`;

let failures = 0;
const keep = parseFlag(process.argv.slice(2), "--keep");
handleHelp(process.argv.slice(2), USAGE);
rejectUnknown(process.argv.slice(2), new Set(["--keep", "--help", "-h"]), USAGE);

function check(name: string, condition: boolean, detail = ""): void {
  if (condition) {
    console.log(`PASS ${name}`);
  } else {
    failures++;
    console.error(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function tryGit(cwd: string, args: string[]): string | null {
  try {
    return git(cwd, args);
  } catch {
    return null;
  }
}

interface Repo {
  root: string;
  work: string;
  origin: string;
  runDir: string;
}

function write(work: string, path: string, body: string): void {
  writeFileSync(join(work, path), body);
}

/** buildRepo — a disposable repository with the real pipeline scripts. */
function buildRepo(name: string): Repo {
  mkdirSync(SCRATCH_BASE, { recursive: true });
  const root = mkdtempSync(join(SCRATCH_BASE, `${name}-`));
  const work = join(root, "work");
  const origin = join(root, "origin.git");
  mkdirSync(work);
  mkdirSync(join(root, "tmp"));

  execFileSync("git", ["init", "-q", "-b", "main", work]);
  git(work, ["config", "user.email", "harness@example.invalid"]);
  git(work, ["config", "user.name", "Pipeline Harness"]);

  write(work, "package.json", `${JSON.stringify({ name: "harness", version: VERSION }, null, 2)}\n`);
  write(
    work,
    "CHANGELOG.md",
    `# Changelog\n\n## ${VERSION}\n\n- Base entry for the harness.\n`,
  );
  write(work, "README.md", "# Harness\n\nA disposable tree for the push pipeline.\n");
  write(work, ".gitignore", "node_modules\n");
  write(work, "work.txt", "base\n");
  cpSync(join(ROOT, "scripts"), join(work, "scripts"), { recursive: true });
  // The copied pipeline shells out to `npx tsx scripts/...`; point it at the
  // real toolchain without copying it.
  execFileSync("ln", ["-s", join(ROOT, "node_modules"), join(work, "node_modules")]);

  git(work, ["add", "-A"]);
  git(work, ["commit", "-q", "-m", `${VERSION} — harness base`]);
  execFileSync("git", ["init", "-q", "--bare", origin]);
  git(work, ["remote", "add", "origin", origin]);
  git(work, ["push", "-q", "-u", "origin", "main"]);

  return { root, work, origin, runDir: join(root, "run") };
}

interface RunResult {
  status: number | null;
  output: string;
}

function runPipeline(repo: Repo, args: string[], runDir = repo.runDir): RunResult {
  const env = {
    ...process.env,
    INFOBROKER_PIPELINE_STUB: "1",
    INFOBROKER_PIPELINE_TEST_ROOT: repo.work,
    PIPELINE_RUN_DIR: runDir,
    TMPDIR: join(repo.root, "tmp"),
    INFOBROKER_RELEASE_ARCHIVE: join(repo.root, "archive"),
    OPC_TIMEOUT: "1",
  };
  const result = spawnSync("bash", [join(repo.work, "scripts", "push-pipeline.sh"), ...args], {
    cwd: repo.work,
    env,
    encoding: "utf8",
  });
  return { status: result.status, output: `${result.stdout ?? ""}\n${result.stderr ?? ""}` };
}

function tail(text: string): string {
  return text.split("\n").slice(-12).join("\n");
}

function hasRef(origin: string, ref: string): string | null {
  return tryGit(origin, ["rev-parse", "--verify", "-q", ref]);
}

function hasTagCommit(remote: string, tag: string): string | null {
  return tryGit(remote, ["rev-parse", "--verify", "-q", `refs/tags/${tag}^{commit}`]);
}

/** prepareChange — an untracked file the pipeline will stage and commit. */
function prepareChange(repo: Repo): void {
  write(repo.work, "ahead.txt", "ahead\n");
}

function withRepo(name: string, body: (repo: Repo) => void, cleanup = true): void {
  const repo = buildRepo(name);
  try {
    body(repo);
  } catch (error) {
    failures++;
    console.error(`FAIL ${name} — threw: ${(error as Error).message}`);
  } finally {
    if (cleanup && !keep) rmSync(repo.root, { recursive: true, force: true });
    else if (keep) console.log(`KEEP ${repo.root}`);
  }
}

// ── case 1: happy path ───────────────────────────────────────────────────────
withRepo("happy", (repo) => {
  prepareChange(repo);
  const result = runPipeline(repo, ["--no-ai", "--yes", "--no-mirror"]);
  check("happy path exits 0", result.status === 0, tail(result.output));
  const remoteHead = hasRef(repo.origin, "refs/heads/main");
  const localHead = git(repo.work, ["rev-parse", "HEAD"]);
  check("branch reached the bare remote", remoteHead !== null);
  check("the run committed and pushed", remoteHead === localHead && localHead !== git(repo.origin, ["rev-parse", "refs/heads/main~1"]));
  check("tag reached the bare remote", hasTagCommit(repo.origin, TAG) === localHead);
  check("local tag object is annotated", git(repo.work, ["cat-file", "-t", TAG]) === "tag");
  check(
    "tag message names the release version",
    git(repo.work, ["tag", "-l", "--format=%(contents:subject)", TAG]) === `Release ${TAG}`,
  );
  const archiveBase = join(repo.root, "archive");
  const archiveDir = readdirSync(archiveBase).find((name) => name.startsWith(`run-${VERSION}-`));
  check("release archive directory exists", archiveDir !== undefined);
  if (archiveDir) {
    const archivePath = join(archiveBase, archiveDir);
    check(
      "release archive holds state.json and readiness.txt",
      existsSync(join(archivePath, "state.json")) && existsSync(join(archivePath, "readiness.txt")),
    );
  }
});

// ── case 2: --no-push commits locally only ───────────────────────────────────
withRepo("no-push", (repo) => {
  prepareChange(repo);
  const base = git(repo.work, ["rev-parse", "HEAD"]);
  const remoteBase = hasRef(repo.origin, "refs/heads/main");
  const result = runPipeline(repo, ["--no-ai", "--yes", "--no-push", "--no-mirror"]);
  check("--no-push exits 0", result.status === 0, tail(result.output));
  check("--no-push created a local commit", git(repo.work, ["rev-parse", "HEAD"]) !== base);
  check("--no-push created no local tag", tryGit(repo.work, ["rev-parse", "-q", "--verify", `refs/tags/${TAG}`]) === null);
  check("--no-push left the remote untouched", hasRef(repo.origin, "refs/heads/main") === remoteBase && hasRef(repo.origin, `refs/tags/${TAG}`) === null);
});

// ── case 3: preflight rejects a staged change ───────────────────────────────
withRepo("staged", (repo) => {
  const base = git(repo.work, ["rev-parse", "HEAD"]);
  write(repo.work, "staged.txt", "staged\n");
  git(repo.work, ["add", "staged.txt"]);
  const result = runPipeline(repo, ["--no-ai", "--yes", "--no-mirror"]);
  check("preflight rejects a staged tree", result.status === 1, tail(result.output));
  check("preflight changed no commit", git(repo.work, ["rev-parse", "HEAD"]) === base);
});

// ── case 4: a published tag is refused ──────────────────────────────────────
withRepo("published", (repo) => {
  const base = git(repo.work, ["rev-parse", "HEAD"]);
  git(repo.origin, ["update-ref", `refs/tags/${TAG}`, base]);
  prepareChange(repo);
  const result = runPipeline(repo, ["--no-ai", "--yes", "--no-mirror"]);
  check("a published tag is refused", result.status === 1, tail(result.output));
  check("the refusal names the immutable rule", /already published/.test(result.output));
  check("the published tag did not move", hasRef(repo.origin, `refs/tags/${TAG}`) === base);
  check("the early published-tag refusal leaves local HEAD unmoved", git(repo.work, ["rev-parse", "HEAD"]) === base);
});

// ── case 5: a local-only tag is moved (interrupted publish retry) ───────────
withRepo("retry-move", (repo) => {
  const base = git(repo.work, ["rev-parse", "HEAD"]);
  git(repo.work, ["tag", TAG, base]);
  prepareChange(repo);
  const result = runPipeline(repo, ["--no-ai", "--yes", "--no-mirror"]);
  check("a local-only tag retry exits 0", result.status === 0, tail(result.output));
  const head = git(repo.work, ["rev-parse", "HEAD"]);
  check("the local tag follows HEAD", git(repo.work, ["rev-parse", `${TAG}^{commit}`]) === head);
  check("the retried tag reached the remote", hasTagCommit(repo.origin, TAG) === head);
});

// ── case 6: resume after a failed push ──────────────────────────────────────
withRepo("resume", (repo) => {
  prepareChange(repo);
  // Reject the first push at the remote, then let the resume through.
  writeFileSync(join(repo.origin, "hooks", "pre-receive"), "#!/usr/bin/env bash\nexit 1\n", { mode: 0o755 });
  const first = runPipeline(repo, ["--no-ai", "--yes", "--no-mirror"]);
  check("a rejected push fails the run", first.status === 1, tail(first.output));
  rmSync(join(repo.origin, "hooks", "pre-receive"));
  const second = runPipeline(repo, ["--no-ai", "--yes", "--no-mirror", "--resume"], repo.runDir);
  check("resume after a failed push exits 0", second.status === 0, tail(second.output));
  check("resume publishes the tag", hasRef(repo.origin, `refs/tags/${TAG}`) !== null);
});

// ── case 7: the default run commits once ────────────────────────────────────
withRepo("one-commit", (repo) => {
  prepareChange(repo);
  const base = git(repo.work, ["rev-parse", "HEAD"]);
  const result = runPipeline(repo, ["--no-ai", "--yes", "--no-push", "--no-mirror"]);
  check("default run exits 0", result.status === 0, tail(result.output));
  const count = Number(git(repo.work, ["rev-list", "--count", `${base}..HEAD`]));
  check("default run creates exactly one commit", count === 1, `count=${count}`);
  const subject = git(repo.work, ["log", "-1", "--format=%s"]);
  check("the single commit is a pipeline commit", /^Push pipeline /.test(subject), subject);
});

// ── case 8: --split-commits opts into the convention series ─────────────────
withRepo("split-commits", (repo) => {
  prepareChange(repo);
  write(repo.work, "source.txt", "source\n");
  write(repo.work, "scripts/extra-split.ts", "export const extra = 1;\n");
  const base = git(repo.work, ["rev-parse", "HEAD"]);
  const result = runPipeline(repo, ["--no-ai", "--yes", "--no-push", "--no-mirror", "--split-commits"]);
  check("--split-commits exits 0", result.status === 0, tail(result.output));
  const count = Number(git(repo.work, ["rev-list", "--count", `${base}..HEAD`]));
  check("--split-commits creates more than one commit", count > 1, `count=${count}`);
});

// ── case 9: --dry-run is non-mutating ───────────────────────────────────────
withRepo("dry-run", (repo) => {
  const base = git(repo.work, ["rev-parse", "HEAD"]);
  const result = runPipeline(repo, ["--no-ai", "--dry-run", "--yes", "--no-mirror"]);
  check("--dry-run exits 0", result.status === 0, tail(result.output));
  check("--dry-run leaves the tree clean", git(repo.work, ["status", "--porcelain"]) === "");
  check("--dry-run creates no commit", git(repo.work, ["rev-parse", "HEAD"]) === base);
  check("--dry-run creates no tag", tryGit(repo.work, ["rev-parse", "-q", "--verify", `refs/tags/${TAG}`]) === null);
  check("--dry-run does not create or lock the run lock", !existsSync(join(repo.work, ".git", "infobroker-pipeline.lock")));
});

// ── case 10: a mirror-only published tag is refused ────────────────────────
withRepo("mirror-tag", (repo) => {
  const base = git(repo.work, ["rev-parse", "HEAD"]);
  const mirror = join(repo.root, "github.git");
  execFileSync("git", ["init", "-q", "--bare", mirror]);
  git(repo.work, ["remote", "add", "github", mirror]);
  git(repo.work, ["tag", TAG, base]);
  git(repo.work, ["push", "-q", "github", `refs/tags/${TAG}`]);
  git(repo.work, ["tag", "-d", TAG]);
  prepareChange(repo);
  const result = runPipeline(repo, ["--no-ai", "--yes"]);
  check("a mirror-only published tag is refused", result.status === 1, tail(result.output));
  check("the mirror refusal names the immutable rule", /already published/.test(result.output));
  check("the mirror refusal published nothing to origin", hasRef(repo.origin, `refs/tags/${TAG}`) === null);
});

// ── case 11: --no-mirror ignores mirror tag state ──────────────────────────
withRepo("mirror-tag-optout", (repo) => {
  const base = git(repo.work, ["rev-parse", "HEAD"]);
  const mirror = join(repo.root, "github.git");
  execFileSync("git", ["init", "-q", "--bare", mirror]);
  git(repo.work, ["remote", "add", "github", mirror]);
  git(repo.work, ["tag", TAG, base]);
  git(repo.work, ["push", "-q", "github", `refs/tags/${TAG}`]);
  git(repo.work, ["tag", "-d", TAG]);
  prepareChange(repo);
  const result = runPipeline(repo, ["--no-ai", "--yes", "--no-mirror"]);
  check("--no-mirror ignores mirror tag state", result.status === 0, tail(result.output));
  check("--no-mirror does not claim a mirror failure", !result.output.includes("Cannot verify mirror tag"));
  const head = git(repo.work, ["rev-parse", "HEAD"]);
  check("--no-mirror publishes the tag to origin", hasTagCommit(repo.origin, TAG) === head);
  check("--no-mirror leaves the mirror untouched", hasRef(mirror, `refs/tags/${TAG}`) === base && hasRef(mirror, "refs/heads/main") === null);
});

// ── case 12: mirror failure recovers on the next run ────────────────────────
withRepo("mirror-failure", (repo) => {
  const mirror = join(repo.root, "github.git");
  execFileSync("git", ["init", "-q", "--bare", mirror]);
  git(repo.work, ["remote", "add", "github", mirror]);
  writeFileSync(join(mirror, "hooks", "pre-receive"), "#!/usr/bin/env bash\nexit 1\n", { mode: 0o755 });
  prepareChange(repo);
  const first = runPipeline(repo, ["--no-ai", "--yes"]);
  check("mirror failure fails the run", first.status === 1, tail(first.output));
  check("mirror failure names the pending mirror and CI", /origin is published.*mirror/i.test(first.output), tail(first.output));
  const head = git(repo.work, ["rev-parse", "HEAD"]);
  check("origin published branch and tag before the mirror failed", hasRef(repo.origin, "refs/heads/main") === head && hasTagCommit(repo.origin, TAG) === head);
  check("the mirror is still missing the branch", hasRef(mirror, "refs/heads/main") === null);
  const originTag = hasRef(repo.origin, `refs/tags/${TAG}`);
  rmSync(join(mirror, "hooks", "pre-receive"));
  const second = runPipeline(repo, ["--no-ai", "--yes", "--resume"], repo.runDir);
  check("resume after a mirror failure exits 0", second.status === 0, tail(second.output));
  check("both remotes hold branch and tag at HEAD", hasRef(mirror, "refs/heads/main") === head && hasTagCommit(mirror, TAG) === head && hasRef(repo.origin, "refs/heads/main") === head && hasTagCommit(repo.origin, TAG) === head);
  check("recovery did not move the origin tag", hasRef(repo.origin, `refs/tags/${TAG}`) === originTag);
});

// ── case 13: a local tag at an older commit aligns to HEAD when origin is there
withRepo("local-tag-align", (repo) => {
  const base = git(repo.work, ["rev-parse", "HEAD"]);
  write(repo.work, "local-ahead.txt", "ahead\n");
  git(repo.work, ["add", "local-ahead.txt"]);
  git(repo.work, ["commit", "-q", "-m", "local ahead"]);
  const head = git(repo.work, ["rev-parse", "HEAD"]);
  git(repo.work, ["tag", TAG, head]);
  git(repo.work, ["push", "-q", "origin", `refs/tags/${TAG}`]);
  git(repo.work, ["tag", "-f", TAG, base]);
  const result = runPipeline(repo, ["--no-ai", "--yes", "--no-mirror"]);
  check("local tag alignment exits 0", result.status === 0, tail(result.output));
  check("local tag is re-pointed to HEAD", git(repo.work, ["rev-parse", `${TAG}^{commit}`]) === head);
  check("origin tag is unchanged", hasTagCommit(repo.origin, TAG) === head);
  check("origin branch reached HEAD", hasRef(repo.origin, "refs/heads/main") === head);
});

// ── case 14: a same-commit remote tag pushes the branch only ─────────────────
withRepo("same-commit-tag", (repo) => {
  write(repo.work, "local-ahead.txt", "ahead\n");
  git(repo.work, ["add", "local-ahead.txt"]);
  git(repo.work, ["commit", "-q", "-m", "local ahead"]);
  const head = git(repo.work, ["rev-parse", "HEAD"]);
  git(repo.work, ["tag", TAG, head]);
  git(repo.work, ["push", "-q", "origin", `refs/tags/${TAG}`]);
  git(repo.work, ["tag", "-d", TAG]);
  const result = runPipeline(repo, ["--no-ai", "--yes", "--no-mirror"]);
  check("same-commit remote tag exits 0", result.status === 0, tail(result.output));
  check("origin branch reached HEAD while the tag stayed put", hasRef(repo.origin, "refs/heads/main") === head && hasTagCommit(repo.origin, TAG) === head);
  check("local tag was created at HEAD", tryGit(repo.work, ["rev-parse", "-q", "--verify", `refs/tags/${TAG}^{commit}`]) === head);
});

// ── case 15: --no-push skips every remote probe ──────────────────────────────
withRepo("no-push-unreachable", (repo) => {
  prepareChange(repo);
  git(repo.work, ["remote", "set-url", "origin", "/nonexistent/origin.git"]);
  git(repo.work, ["remote", "add", "github", "/nonexistent/github.git"]);
  const base = git(repo.work, ["rev-parse", "HEAD"]);
  const result = runPipeline(repo, ["--no-ai", "--yes", "--no-push"]);
  check("--no-push with unreachable remotes exits 0", result.status === 0, tail(result.output));
  check("--no-push still commits locally", git(repo.work, ["rev-parse", "HEAD"]) !== base);
  check("--no-push creates no local tag", tryGit(repo.work, ["rev-parse", "-q", "--verify", `refs/tags/${TAG}`]) === null);
  check("--no-push skips the release-base origin probe", !/Cannot probe origin tags/.test(result.output), tail(result.output));
  check("--no-push skips the published-tag guard probe", !/Cannot verify remote/.test(result.output), tail(result.output));
});

// ── case 17: --no-ai with no staged changes never bumps ─────────────────────
withRepo("no-ai-no-bump", (repo) => {
  const base = git(repo.work, ["rev-parse", "HEAD"]);
  const versionBefore = JSON.parse(readFileSync(join(repo.work, "package.json"), "utf8")).version;
  const result = runPipeline(repo, ["--no-ai", "--yes", "--no-push", "--no-mirror"]);
  check("--no-ai clean-tree release exits 0", result.status === 0, tail(result.output));
  check("--no-ai creates no commit", git(repo.work, ["rev-parse", "HEAD"]) === base);
  check("--no-ai did not attempt a version bump", JSON.parse(readFileSync(join(repo.work, "package.json"), "utf8")).version === versionBefore && !/Version bump: DONE/.test(result.output));
});

// ── case 16: an annotated remote tag resolves to its peeled commit ───────────
withRepo("annotated-tag", (repo) => {
  write(repo.work, "local-ahead.txt", "ahead\n");
  git(repo.work, ["add", "local-ahead.txt"]);
  git(repo.work, ["commit", "-q", "-m", "local ahead"]);
  const head = git(repo.work, ["rev-parse", "HEAD"]);
  git(repo.work, ["tag", "-a", TAG, "-m", "annotated", head]);
  git(repo.work, ["push", "-q", "origin", `refs/tags/${TAG}`]);
  const tagObject = git(repo.origin, ["rev-parse", `refs/tags/${TAG}`]);
  git(repo.work, ["tag", "-d", TAG]);
  const result = runPipeline(repo, ["--no-ai", "--yes", "--no-mirror"]);
  check("annotated same-commit remote tag exits 0", result.status === 0, tail(result.output));
  check("origin branch reached HEAD", hasRef(repo.origin, "refs/heads/main") === head);
  check("annotated tag object was not moved", git(repo.origin, ["rev-parse", `refs/tags/${TAG}`]) === tagObject);
});

// ── case 18: a held run lock refuses; release allows a re-run ───────────────
withRepo("lock-held", (repo) => {
  const lock = join(repo.work, ".git", "infobroker-pipeline.lock");
  const ready = join(repo.root, "lock-ready");
  const holder = spawn("bash", ["-c", 'exec 9<>"$1"; flock 9; touch "$2"; sleep 30', "_", lock, ready], {
    stdio: "ignore",
  });
  try {
    const deadline = Date.now() + 3000;
    while (!existsSync(ready) && Date.now() < deadline) execFileSync("sleep", ["0.02"]);
    check("lock holder became ready", existsSync(ready));
    prepareChange(repo);
    const base = git(repo.work, ["rev-parse", "HEAD"]);
    const refused = runPipeline(repo, ["--no-ai", "--yes", "--no-mirror"]);
    check("a held lock refuses the run", refused.status === 1, tail(refused.output));
    check("the refusal names the lock file", refused.output.includes("infobroker-pipeline.lock"), tail(refused.output));
    check("the refused run created no commit", git(repo.work, ["rev-parse", "HEAD"]) === base);
  } finally {
    holder.kill();
  }
  const deadline = Date.now() + 3000;
  while (spawnSync("flock", ["-n", lock, "true"]).status !== 0 && Date.now() < deadline) {
    execFileSync("sleep", ["0.02"]);
  }
  const second = runPipeline(repo, ["--no-ai", "--yes", "--no-mirror"]);
  check("a released lock allows the run to succeed", second.status === 0, tail(second.output));
  check("the completed run leaves the lock acquirable", spawnSync("flock", ["-n", lock, "true"]).status === 0);
});

// ── case 19: stale PID text in the lock file does not block ─────────────────
withRepo("lock-stale", (repo) => {
  const lock = join(repo.work, ".git", "infobroker-pipeline.lock");
  writeFileSync(lock, "999999\n");
  prepareChange(repo);
  const result = runPipeline(repo, ["--no-ai", "--yes", "--no-mirror"]);
  check("stale PID text does not block a run", result.status === 0, tail(result.output));
});

// ── case 20: detached HEAD is refused before any work ───────────────────────
withRepo("detached", (repo) => {
  git(repo.work, ["checkout", "-q", "--detach", "HEAD"]);
  const base = git(repo.work, ["rev-parse", "HEAD"]);
  prepareChange(repo);
  const result = runPipeline(repo, ["--no-ai", "--yes", "--no-mirror"]);
  check("detached HEAD is refused", result.status === 1, tail(result.output));
  check("the refusal names detached HEAD", /Detached HEAD/.test(result.output), tail(result.output));
  check("detached refusal created no commit", git(repo.work, ["rev-parse", "HEAD"]) === base);
});

// ── case 21: clean-tree --no-ai --no-commit prints non-destructive guidance ──
withRepo("no-commit-guidance", (repo) => {
  const base = git(repo.work, ["rev-parse", "HEAD"]);
  const remoteBase = hasRef(repo.origin, "refs/heads/main");
  const result = runPipeline(repo, ["--no-ai", "--no-commit", "--yes", "--no-mirror"]);
  check("--no-commit clean-tree run exits 0", result.status === 0, tail(result.output));
  check("--no-commit creates no commit", git(repo.work, ["rev-parse", "HEAD"]) === base);
  check("--no-commit creates no tag", tryGit(repo.work, ["rev-parse", "-q", "--verify", `refs/tags/${TAG}`]) === null);
  check("--no-commit publishes nothing", hasRef(repo.origin, "refs/heads/main") === remoteBase && hasRef(repo.origin, `refs/tags/${TAG}`) === null);
  check("--no-commit prints non-destructive guidance", result.output.includes(`git -C "${repo.work}" reset`) && !result.output.includes("reset --hard") && !result.output.includes("clean -fd"), tail(result.output));
});

// ── case 22: a bounded range creates no commit and publishes nothing ─────────
withRepo("bounded-range", (repo) => {
  const base = git(repo.work, ["rev-parse", "HEAD"]);
  const remoteBase = hasRef(repo.origin, "refs/heads/main");
  const result = runPipeline(repo, ["--no-ai", "--from=scan", "--to=scan", "--yes", "--no-mirror"]);
  check("bounded range exits 0", result.status === 0, tail(result.output));
  check("bounded range creates no commit", git(repo.work, ["rev-parse", "HEAD"]) === base);
  check("bounded range creates no tag", tryGit(repo.work, ["rev-parse", "-q", "--verify", `refs/tags/${TAG}`]) === null);
  check("bounded range publishes nothing", hasRef(repo.origin, "refs/heads/main") === remoteBase && hasRef(repo.origin, `refs/tags/${TAG}`) === null);
});

// ── case 23: pre-flight divergence refuses when origin moved ahead ──────────
withRepo("behind-origin", (repo) => {
  const other = join(repo.root, "other");
  execFileSync("git", ["clone", "-q", "-b", "main", repo.origin, other]);
  git(other, ["config", "user.email", "other@example.invalid"]);
  git(other, ["config", "user.name", "Other Clone"]);
  write(other, "remote-ahead.txt", "remote ahead\n");
  git(other, ["add", "-A"]);
  git(other, ["commit", "-q", "-m", "remote ahead"]);
  git(other, ["push", "-q", "origin", "main"]);
  prepareChange(repo);
  const base = git(repo.work, ["rev-parse", "HEAD"]);
  const result = runPipeline(repo, ["--no-ai", "--yes", "--no-mirror"]);
  check("a branch behind origin exits 1", result.status === 1, tail(result.output));
  check("the refusal names the behind count", /behind origin by 1 commit/.test(result.output), tail(result.output));
  check("the behind refusal creates no commit", git(repo.work, ["rev-parse", "HEAD"]) === base);

  // Bring the local branch up to date and confirm the run now succeeds.
  git(repo.work, ["fetch", "-q", "origin", "main"]);
  git(repo.work, ["merge", "-q", "--ff-only", "FETCH_HEAD"]);
  const second = runPipeline(repo, ["--no-ai", "--yes", "--no-mirror"], join(repo.root, "run-2"));
  check("an up-to-date branch succeeds", second.status === 0, tail(second.output));
});

if (failures > 0) {
  console.error(`\ntest-push-pipeline: FAIL (${failures} case failure(s))`);
  process.exit(1);
}
console.log("\ntest-push-pipeline: PASS");
