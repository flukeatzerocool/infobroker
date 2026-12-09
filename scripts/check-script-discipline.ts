#!/usr/bin/env npx tsx
// check-script-discipline.ts — gate: enforce script-discipline conventions across
// `scripts/` (shebang + header, exit-code contract, `import.meta.dirname`, no
// empty catch) and shell-syntax-check the repo's shell entry points with
// `bash -n` (`scripts/**/*.sh`, `debate-club/scripts/*.sh`, `.githooks/*`).
// Also rejects CLI flags that a tool release removed (currently opencode v2's
// `--attach`) in those shell entry points and in `scripts/**/*.mjs`, so a
// harness cannot silently rot after a CLI upgrade. Wired into `npm run check`.
//
// Exit codes: 0 = all scripts conform; 1 = violations found.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { findRemovedFlags } from "./lib/cli-flags.js";

const SCRIPTS_DIR = import.meta.dirname;
const ROOT = join(SCRIPTS_DIR, "..");
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", ".opencode"]);

// Forbidden path-resolution patterns, assembled from fragments so this gate
// does not flag its own detector strings.
const FORBIDDEN = ["fileURLTo" + "Path", "new URL(" + "import.meta.url)"];

interface Violation {
  file: string;
  line: number;
  message: string;
}

const violations: Violation[] = [];

function collect(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (SKIP_DIRS.has(entry)) continue;
    const st = statSync(full);
    if (st.isDirectory()) collect(full, out);
    else if (entry.endsWith(".ts")) out.push(full);
  }
}

const files: string[] = [];
collect(SCRIPTS_DIR, files);

for (const file of files) {
  const rel = file.slice(SCRIPTS_DIR.length + 1);
  const content = readFileSync(file, "utf-8");
  const lines = content.split("\n");
  const isLib = rel.startsWith("lib/");

  if (!isLib && !content.startsWith("#!")) {
    violations.push({ file: rel, line: 1, message: "missing shebang `#!/usr/bin/env npx tsx`" });
  }

  let firstReal = -1;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t === "" || t.startsWith("#!")) continue;
    firstReal = i + 1;
    break;
  }
  if (firstReal === -1) {
    violations.push({ file: rel, line: 1, message: "empty file" });
  } else if (!/^(\/\/|\/\*|\/\*\*)/.test(lines[firstReal - 1].trim())) {
    violations.push({ file: rel, line: firstReal, message: "first real line is not a header comment" });
  }

  for (const pattern of FORBIDDEN) {
    const idx = content.indexOf(pattern);
    if (idx !== -1) {
      const lineNo = content.slice(0, idx).split("\n").length;
      violations.push({ file: rel, line: lineNo, message: `uses \`${pattern}\` — use \`import.meta.dirname\` instead` });
    }
  }

  const emptyCatchRe = /catch\s*\{\s*\}/g;
  for (let m = emptyCatchRe.exec(content); m !== null; m = emptyCatchRe.exec(content)) {
    const lineNo = content.slice(0, m.index).split("\n").length;
    violations.push({ file: rel, line: lineNo, message: "empty catch block without a comment explaining why the error is safely ignored" });
  }

  const exitRe = /process\.exit\(\s*(\d+)\s*\)/g;
  for (let m = exitRe.exec(content); m !== null; m = exitRe.exec(content)) {
    const code = Number(m[1]);
    if (code !== 0 && code !== 1 && code !== 2) {
      const lineNo = content.slice(0, m.index).split("\n").length;
      violations.push({ file: rel, line: lineNo, message: `process.exit(${code}) — exit codes must be 0 (pass), 1 (failure), or 2 (fatal)` });
    }
  }
}

// Shell entry points are syntax-checked with `bash -n` (AGENTS.md Shell
// discipline). They are exempt from the TS shebang/header rules above.
function collectShell(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (SKIP_DIRS.has(entry)) continue;
    const st = statSync(full);
    if (st.isDirectory()) collectShell(full, out);
    else if (entry.endsWith(".sh")) out.push(full);
  }
}

const shellFiles: string[] = [];
collectShell(SCRIPTS_DIR, shellFiles);
// debate-club entry points are invoked by `run.sh` exactly like the scripts/
// harnesses, so they carry the same discipline (syntax + removed-flag) checks.
const debateScripts = join(ROOT, "debate-club", "scripts");
if (existsSync(debateScripts)) collectShell(debateScripts, shellFiles);
const githooksDir = join(ROOT, ".githooks");
if (existsSync(githooksDir)) {
  for (const entry of readdirSync(githooksDir)) {
    const full = join(githooksDir, entry);
    if (statSync(full).isFile()) shellFiles.push(full);
  }
}

for (const file of shellFiles) {
  const rel = file.startsWith(ROOT) ? file.slice(ROOT.length + 1) : file;
  try {
    execFileSync("bash", ["-n", file], { stdio: "pipe" });
  } catch (err) {
    const stderr = (err as { stderr?: Buffer }).stderr?.toString() ?? "";
    const lastLine = stderr.trim().split("\n").pop() ?? "syntax error";
    violations.push({ file: rel, line: 1, message: `bash -n failed: ${lastLine}` });
  }
}

// Removed CLI flags: harnesses pin flags that a tool release can rename or
// drop. Scan the shell entry points plus the `.mjs` evaluators they invoke, so
// an invocation that no longer parses fails here instead of at run time.
const flagScanFiles: string[] = [...shellFiles];
function collectMjs(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (SKIP_DIRS.has(entry)) continue;
    const st = statSync(full);
    if (st.isDirectory()) collectMjs(full, out);
    else if (entry.endsWith(".mjs")) out.push(full);
  }
}
collectMjs(SCRIPTS_DIR, flagScanFiles);
if (existsSync(debateScripts)) collectMjs(debateScripts, flagScanFiles);
for (const v of findRemovedFlags(
  flagScanFiles.map((file) => ({
    file: file.startsWith(ROOT) ? file.slice(ROOT.length + 1) : file,
    content: readFileSync(file, "utf-8"),
  })),
)) {
  violations.push(v);
}

if (violations.length > 0) {
  console.log(`\ncheck-script-discipline — ${violations.length} violation(s):\n`);
  for (const v of violations) {
    console.log(`  ${v.file}:${v.line}: ${v.message}`);
  }
  console.log("");
  process.exit(1);
}

console.log(`\ncheck-script-discipline — ${files.length} TS + ${shellFiles.length} shell script(s) conform.\n`);
