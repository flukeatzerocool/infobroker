#!/usr/bin/env npx tsx
// benchmark-answers.ts — gate: the answer-level accuracy lane (REQ-130a). Runs
// the real reconcile → deepRead → rankPassages path over the committed
// answer corpus and compares the measured metrics to the committed baseline.
// Report-only when no baseline exists.
//
// Exit codes: 0 = report printed and no metric breach; 1 = fixture error or a
// metric regression beyond the tolerance; 2 = fatal (unexpected failure).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { handleHelp } from "./lib/args.js";
import {
  compareToBaseline,
  runAnswerBenchmark,
  TOLERANCE,
  type AnswerBaseline,
  type AnswerCase,
  type AnswerDeps,
  type AnswerReport,
} from "../src/answer-benchmark.js";
import type { DeepConfig } from "../src/types.js";

const ROOT = join(import.meta.dirname, "..");
const FIXTURE_DIR = join(ROOT, "test-fixtures", "answers");
const QUERIES = join(FIXTURE_DIR, "queries.json");
const PAGES = join(FIXTURE_DIR, "pages.json");
const BASELINE = join(FIXTURE_DIR, "baseline.json");
const CONFIG = join(ROOT, "config.json");

const USAGE = `benchmark-answers — answer-level accuracy lane (REQ-130a)

Usage:
  benchmark-answers [--json] [--update-baseline --reason <text>] [--dry-run]

Options:
  --json             Print the full report as JSON.
  --update-baseline  Write test-fixtures/answers/baseline.json (version 1).
  --reason <text>    Required with --update-baseline; recorded in the baseline.
  --dry-run          Do not write any file (default).
  --help, -h         Show this message (exit 0).

Default mode compares the five metrics to the committed baseline with a
${TOLERANCE} tolerance and exits 1 on a breach. Exit codes: 0 = report printed;
1 = fixture error or metric regression; 2 = fatal.
`;

interface QueriesFixture {
  version: number;
  k: number;
  support_threshold: number;
  cases: AnswerCase[];
}

interface PagesFixture {
  version: number;
  pages: Record<string, string>;
}

interface ShippedConfig {
  deep?: Partial<DeepConfig>;
  fetch?: { passage_size?: number; max_passages?: number };
}

const argv = process.argv.slice(2);
handleHelp(argv, USAGE);
const json = argv.includes("--json");
const updateBaseline = argv.includes("--update-baseline");
const dryRun = argv.includes("--dry-run");
const known = new Set(["--json", "--update-baseline", "--dry-run"]);
let reason: string | undefined;
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]!;
  if (arg === "--reason") {
    reason = argv[++i];
    if (!reason) {
      console.error("benchmark-answers: --reason needs a value");
      process.exit(1);
    }
    continue;
  }
  if (!known.has(arg)) {
    console.error(`benchmark-answers: unknown flag ${arg}`);
    process.exit(2);
  }
}
if (updateBaseline && !reason) {
  console.error("benchmark-answers: --update-baseline requires --reason <text>");
  process.exit(1);
}

function readJson<T>(path: string, label: string): T {
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as T;
  } catch (error) {
    console.error(`benchmark-answers: cannot read ${label} ${path}: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

const queries = readJson<QueriesFixture>(QUERIES, "queries fixture");
const pagesFixture = readJson<PagesFixture>(PAGES, "pages fixture");
const shipped: ShippedConfig = existsSync(CONFIG) ? readJson<ShippedConfig>(CONFIG, "config") : {};

const fetchPage: AnswerDeps["fetch"] = async (url) => {
  const content = pagesFixture.pages[url];
  return content === undefined ? null : { content, slug: url };
};

async function main(): Promise<AnswerReport> {
  return runAnswerBenchmark(queries.cases, queries.k, { fetch: fetchPage }, {
    supportThreshold: queries.support_threshold,
    deep: shipped.deep,
    passageSize: shipped.fetch?.passage_size,
    maxPassages: shipped.fetch?.max_passages,
  });
}

function printReport(report: AnswerReport): void {
  console.log(`answer benchmark — ${report.corpus} cases (${report.answerable} answerable, ${report.must_abstain} must-abstain), k=${report.k}, support<${report.support_threshold}`);
  console.log(`answer_recall@k              ${report.metrics.answer_recall_at_k.toFixed(3)}`);
  console.log(`extractive_answer_accuracy   ${report.metrics.extractive_answer_accuracy.toFixed(3)}`);
  console.log(`citation_support_precision   ${report.metrics.citation_support_precision.toFixed(3)}`);
  console.log(`abstention_recall            ${report.metrics.abstention_recall.toFixed(3)}`);
  console.log(`false_abstention             ${report.metrics.false_abstention.toFixed(3)}`);
  console.log("");
  for (const entry of report.cases) {
    const flags = [
      entry.answerable ? `recall ${entry.answer_recall_at_k}` : null,
      entry.answerable ? `extract ${entry.extractive_answer_accuracy}` : null,
      entry.answerable ? `citation ${entry.citation_support_precision}` : null,
      entry.abstained ? "abstained" : null,
    ]
      .filter(Boolean)
      .join(" ");
    console.log(`${entry.id.padEnd(24)} top ${entry.top_score.toFixed(3)}  ${flags}`);
  }
}

function baselineStatus(report: AnswerReport, log: (message: string) => void): string[] {
  const problems: string[] = [];
  if (!existsSync(BASELINE)) {
    log("no committed baseline; run with --update-baseline --reason <text> to record one.");
    return problems;
  }
  const baseline = readJson<AnswerBaseline>(BASELINE, "baseline");
  if (baseline.k !== report.k) problems.push(`baseline k=${baseline.k} but report k=${report.k}`);
  if (baseline.support_threshold !== report.support_threshold) {
    problems.push(`baseline support_threshold=${baseline.support_threshold} but report ${report.support_threshold}`);
  }
  if (baseline.corpus !== report.corpus) problems.push(`baseline corpus=${baseline.corpus} but report ${report.corpus}`);
  const reportIds = report.cases.map((entry) => entry.id);
  if (baseline.case_ids.length !== reportIds.length || baseline.case_ids.some((id, i) => id !== reportIds[i])) {
    problems.push("baseline case ids do not match the committed corpus");
  }
  if (problems.length > 0) return problems;

  const violations = compareToBaseline(baseline, report);
  for (const violation of violations) {
    console.error(
      `BREACH ${violation.metric}: baseline ${violation.baseline.toFixed(3)} observed ${violation.observed.toFixed(3)} (delta ${violation.delta.toFixed(3)}, tolerance ${TOLERANCE})`,
    );
  }
  if (violations.length === 0) log("baseline comparison: no metric breach.");
  return problems;
}

function writeBaseline(report: AnswerReport, why: string): void {
  const baseline: AnswerBaseline = {
    version: 1,
    reason: why,
    k: report.k,
    support_threshold: report.support_threshold,
    corpus: report.corpus,
    case_ids: report.cases.map((entry) => entry.id),
    metrics: report.metrics,
  };
  if (dryRun) {
    console.log(`dry run: would write baseline to ${BASELINE}`);
    return;
  }
  writeFileSync(BASELINE, JSON.stringify(baseline, null, 2) + "\n");
  console.log(`baseline written to ${BASELINE}`);
}

try {
  const report = await main();
  if (json) process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  else printReport(report);

  if (updateBaseline) {
    writeBaseline(report, reason!);
  } else if (!json) {
    const problems = baselineStatus(report, (message) => console.log(message));
    if (problems.length > 0) {
      for (const problem of problems) console.error(`benchmark-answers: ${problem}`);
      process.exit(1);
    }
    process.exit(0);
  } else {
    const problems = baselineStatus(report, (message) => console.error(message));
    if (problems.length > 0) process.exit(1);
    process.exit(0);
  }
} catch (error) {
  console.error(`benchmark-answers: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exit(2);
}
