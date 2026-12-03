#!/usr/bin/env npx tsx
// ab-descriptions.ts — advisory tool-description A/B harness.
// Role: informational/advisory (never wired into a gate).
//
// Runs a fixed task set through the existing debate-club Lab twice: once with
// the shipped tool descriptions and once with a candidate produced by
// hoisting the existing "Use when" / "Do NOT use" sentences under explicit
// labels. It reports selection accuracy (first Infobroker tool called), turns
// (the Lab's first_tool_turn), and completion (a non-empty final answer), per
// variant and per task, and prints DECISION: SHIP|HOLD.
//
// Variants are injected by a harness-only `--import` preload; the shipped
// server is untouched. Report artifacts are written under the OS temp dir,
// outside the repository.
//
// Usage: ab-descriptions.ts [--tasks=<path>] [--repeats=<n>] [--json] [--dry-run]
// Exit codes: 0 = comparison completed (or --dry-run); 1 = a Lab run failed or
//             opencode is unavailable; 2 = fatal/unexpected error.

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleHelp } from "../../scripts/lib/args.js";
import { hoistGuidance, scoreVariant, type AbTask, type VariantScore } from "../src/ab-descriptions.js";
import { REPO_ROOT, startServer } from "../src/client.js";

const DEBATE_ROOT = join(import.meta.dirname, "..");
const DEFAULT_TASKS = join(DEBATE_ROOT, "ab-tasks.json");
const LAB_SCRIPT = join(DEBATE_ROOT, "scripts", "lab.sh");
const PRELOAD = join(DEBATE_ROOT, "scripts", "ab-descriptions-preload.mjs");

const USAGE = `Usage: ab-descriptions.ts [options]

Run the fixed tool-selection task set through the Lab with the shipped tool
descriptions and with the hoisted candidate, then report selection accuracy,
turns, and completion.

Options:
  --tasks=<path>    Task manifest (default: debate-club/ab-tasks.json)
  --repeats=<n>     Lab runs per variant (default: 1)
  --json            Print the report JSON to stdout (table stays on stderr)
  --dry-run         Print the task count and variant previews; do not run the Lab
  --help, -h        Print this help

Exit codes: 0 = comparison completed or --dry-run; 1 = a run failed or
opencode is unavailable; 2 = fatal unexpected error.
`;

interface CliOptions {
  tasks: string;
  repeats: number;
  json: boolean;
  dryRun: boolean;
}

function usageError(message: string): never {
  process.stderr.write(`${message}\n${USAGE}`);
  process.exit(1);
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { tasks: DEFAULT_TASKS, repeats: 1, json: false, dryRun: false };
  const value = (arg: string, name: string, index: number): [string, number] => {
    const inline = `${name}=`;
    if (arg.startsWith(inline)) return [arg.slice(inline.length), index];
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) usageError(`missing value for ${name}`);
    return [next, index + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--json") {
      options.json = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--tasks" || arg.startsWith("--tasks=")) {
      const [resolved, next] = value(arg, "--tasks", i);
      options.tasks = resolved;
      i = next;
    } else if (arg === "--repeats" || arg.startsWith("--repeats=")) {
      const [resolved, next] = value(arg, "--repeats", i);
      const repeats = Number(resolved);
      if (!Number.isInteger(repeats) || repeats < 1) usageError(`--repeats must be a positive integer (got ${resolved})`);
      options.repeats = repeats;
      i = next;
    } else {
      usageError(`unknown flag: ${arg}`);
    }
  }
  return options;
}

function loadTasks(path: string): AbTask[] {
  const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error(`task manifest must be a non-empty JSON array: ${path}`);
  }
  for (const task of parsed as AbTask[]) {
    if (typeof task.id !== "string" || typeof task.expected_tool !== "string") {
      throw new Error(`every task needs id and expected_tool: ${path}`);
    }
  }
  return parsed as AbTask[];
}

async function shippedDescriptions(): Promise<Record<string, string>> {
  const server = await startServer();
  try {
    const defs = await server.listToolDefs();
    const out: Record<string, string> = {};
    for (const def of defs) {
      if (def.name.startsWith("infobroker_") && typeof def.description === "string") {
        out[def.name] = def.description;
      }
    }
    return out;
  } finally {
    server.stop();
  }
}

interface RunOutcome {
  score: VariantScore;
  labDir: string;
}

function aggregate(scores: VariantScore[], tasks: AbTask[]): VariantScore {
  const count = scores.length;
  const avg = (pick: (score: VariantScore) => number): number =>
    scores.reduce((sum, score) => sum + pick(score), 0) / count;
  const picks: Record<string, string | null> = {};
  for (const task of tasks) {
    const observed = scores.map((score) => score.picks[task.id] ?? null);
    picks[task.id] = observed.every((pick) => pick === observed[0]) ? observed[0]! : "mixed";
  }
  return {
    selection_accuracy: avg((s) => s.selection_accuracy),
    selection_correct: Math.round(avg((s) => s.selection_correct)),
    total: tasks.length,
    turns: avg((s) => s.turns),
    completion: avg((s) => s.completion),
    completion_count: Math.round(avg((s) => s.completion_count)),
    picks,
  };
}

function runVariant(
  variant: string,
  variantJson: string,
  tasks: AbTask[],
  tasksPath: string,
  runRoot: string,
  repeats: number
): RunOutcome[] {
  const outcomes: RunOutcome[] = [];
  const ids = tasks.map((task) => task.id).join(",");
  for (let repeat = 1; repeat <= repeats; repeat++) {
    const runsDir = join(runRoot, variant, `repeat-${repeat}`);
    mkdirSync(runsDir, { recursive: true });
    process.stderr.write(`[ab-descriptions] ${variant} repeat ${repeat}/${repeats}: ${tasks.length} tasks\n`);
    const result = spawnSync("bash", [LAB_SCRIPT, `--only=${ids}`], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        DEBATE_MANIFEST: tasksPath,
        DEBATE_MCP_PRELOAD: PRELOAD,
        DEBATE_CLUB_DESCRIPTIONS: variantJson,
        DEBATE_ALLOW_INCOMPLETE: "1",
        DEBATE_SKIP_CRITIC: "1",
        DEBATE_RUNS_DIR: runsDir,
        DEBATE_KEEP_RUNS: "1",
        DEBATE_REQUIRE_REPO_MCP: "1",
      },
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    writeFileSync(join(runsDir, "lab.stdout.log"), result.stdout ?? "");
    writeFileSync(join(runsDir, "lab.stderr.log"), result.stderr ?? "");
    if (result.status !== 0) {
      throw new Error(
        `${variant} repeat ${repeat}: Lab exited ${result.status ?? "null"} (see ${join(runsDir, "lab.stderr.log")})`
      );
    }
    const labDirs = readdirSync(runsDir).filter((name) => name.startsWith("lab-"));
    if (labDirs.length !== 1) {
      throw new Error(`${variant} repeat ${repeat}: expected one lab-* run, found ${labDirs.length} in ${runsDir}`);
    }
    const labDir = join(runsDir, labDirs[0]!);
    outcomes.push({ score: scoreVariant(tasks, labDir), labDir });
  }
  return outcomes;
}

function table(label: string, score: VariantScore): string {
  return [
    `${label}: selection ${score.selection_correct}/${score.total} (${score.selection_accuracy.toFixed(3)}), turns ${score.turns}, completion ${score.completion_count}/${score.total} (${score.completion.toFixed(3)})`,
    ...Object.entries(score.picks).map(([id, pick]) => `  ${id}: ${pick ?? "(none)"}`),
  ].join("\n");
}

async function main(argv: string[]): Promise<number> {
  handleHelp(argv, USAGE);
  const options = parseArgs(argv);
  const tasks = loadTasks(options.tasks);
  const shipped = await shippedDescriptions();

  const candidate: Record<string, string> = {};
  for (const [name, description] of Object.entries(shipped)) {
    candidate[name] = hoistGuidance(description);
  }

  if (options.dryRun) {
    const sampleTool = Object.keys(candidate)[0];
    if (!sampleTool) throw new Error("the server advertised no Infobroker tool descriptions");
    const baselineLength = Object.values(shipped).reduce((sum, text) => sum + text.length, 0);
    const candidateLength = Object.values(candidate).reduce((sum, text) => sum + text.length, 0);
    process.stdout.write(`tasks: ${tasks.length}\n`);
    process.stdout.write(`baseline: length=${baselineLength}\n`);
    process.stdout.write(`candidate: length=${candidateLength}\n`);
    process.stdout.write(`candidate: ${candidate[sampleTool]!.slice(0, 100)}\n`);
    return 0;
  }

  if (spawnSync("opencode", ["--version"], { encoding: "utf8" }).status !== 0) {
    process.stderr.write("opencode is unavailable; the Lab cannot run (exit 1).\n");
    return 1;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const runRoot = join(tmpdir(), "infobroker", "ab-descriptions", stamp);
  mkdirSync(runRoot, { recursive: true });
  const baselineFile = join(runRoot, "baseline.json");
  const candidateFile = join(runRoot, "candidate.json");
  writeFileSync(baselineFile, "{}\n");
  writeFileSync(candidateFile, JSON.stringify(candidate, null, 2) + "\n");

  let baselineOutcomes: RunOutcome[];
  let candidateOutcomes: RunOutcome[];
  try {
    baselineOutcomes = runVariant("baseline", "{}", tasks, options.tasks, runRoot, options.repeats);
    candidateOutcomes = runVariant(
      "candidate",
      JSON.stringify(candidate),
      tasks,
      options.tasks,
      runRoot,
      options.repeats
    );
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  const baseline = aggregate(baselineOutcomes.map((o) => o.score), tasks);
  const candidateScore = aggregate(candidateOutcomes.map((o) => o.score), tasks);
  const decision =
    candidateScore.selection_accuracy > baseline.selection_accuracy &&
    candidateScore.completion >= baseline.completion
      ? "SHIP"
      : "HOLD";

  const report = {
    decision,
    generated_at: new Date().toISOString(),
    tasks: tasks.length,
    repeats: options.repeats,
    run_dir: runRoot,
    variants: {
      baseline: { ...baseline, lab_dirs: baselineOutcomes.map((o) => o.labDir) },
      candidate: { ...candidateScore, lab_dirs: candidateOutcomes.map((o) => o.labDir) },
    },
  };
  writeFileSync(join(runRoot, "report.json"), JSON.stringify(report, null, 2) + "\n");

  process.stderr.write(`\n${table("baseline", baseline)}\n\n${table("candidate", candidateScore)}\n`);
  process.stderr.write(`\nreport: ${join(runRoot, "report.json")}\nDECISION: ${decision}\n`);

  if (options.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } else {
    process.stdout.write(
      `tasks: ${tasks.length}\nbaseline selection: ${baseline.selection_correct}/${baseline.total}\ncandidate selection: ${candidateScore.selection_correct}/${candidateScore.total}\nDECISION: ${decision}\n`
    );
  }
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
);
