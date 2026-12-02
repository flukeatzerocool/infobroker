#!/usr/bin/env npx tsx
// benchmark-retrieval.ts — informational: measure retrieval quality over the
// committed retrieval fixtures (REQ-130). Runs the real reconciliation path
// over committed raw results, so it exercises pipeline code, not a frozen
// output. Report-only: exits 0 unless the fixtures are unreadable.
//
// Exit codes: 0 = report printed; 1 = fixture read/parse error; 2 = fatal.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { handleHelp } from "./lib/args.js";
import { runBenchmark, type RetrievalCase } from "../src/retrieval-benchmark.js";

const ROOT = join(import.meta.dirname, "..");
const FIXTURE_DIR = join(ROOT, "test-fixtures", "retrieval");
const QUERIES = join(FIXTURE_DIR, "queries.json");
const BASELINE = join(FIXTURE_DIR, "baseline.json");

const USAGE = `benchmark-retrieval — retrieval-quality benchmark (REQ-130)

Usage:
  benchmark-retrieval [--json] [--update-baseline --reason <text>] [--dry-run]

Options:
  --json             Print the full report as JSON.
  --update-baseline  Write test-fixtures/retrieval/baseline.json (version 2).
  --reason <text>    Required with --update-baseline; recorded in the baseline.
  --dry-run          Do not write any file (default).
  --help, -h         Show this message (exit 0).

Exit codes: 0 = report printed; 1 = fixture error; 2 = fatal.
`;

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
      console.error("benchmark-retrieval: --reason needs a value");
      process.exit(1);
    }
    continue;
  }
  if (!known.has(arg)) {
    console.error(`Unknown flag: ${arg}`);
    process.exit(2);
  }
}
if (updateBaseline && !reason) {
  console.error("benchmark-retrieval: --update-baseline requires --reason <text>");
  process.exit(1);
}

interface FixtureFile {
  version: number;
  k: number;
  queries: RetrievalCase[];
}

let fixture: FixtureFile;
try {
  fixture = JSON.parse(readFileSync(QUERIES, "utf-8")) as FixtureFile;
} catch (error) {
  console.error(`benchmark-retrieval: cannot read ${QUERIES}: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

const report = runBenchmark(fixture.queries, fixture.k);

if (json) {
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
} else {
  console.log(`retrieval benchmark — ${report.corpus} queries, k=${report.k}`);
  console.log(`reconciled: precision ${report.reconciled.mean_precision} | recall ${report.reconciled.mean_recall} | MRR ${report.reconciled.mrr} | nDCG ${report.reconciled.ndcg}`);
  console.log(`raw order:  precision ${report.raw.mean_precision} | recall ${report.raw.mean_recall} | MRR ${report.raw.mrr} | nDCG ${report.raw.ndcg}`);
  for (const [type, bucket] of Object.entries(report.by_task_type)) {
    console.log(`${type.padEnd(18)} n=${bucket.corpus}  reconciled P ${bucket.reconciled.mean_precision}  MRR ${bucket.reconciled.mrr}`);
  }
  if (report.fusion) {
    console.log(`fusion:     fused P ${report.fusion.fused.mean_precision} | MRR ${report.fusion.fused.mrr}  (first provider MRR ${report.fusion.first_provider.mrr})`);
  }
  console.log("");
  for (const c of report.cases) {
    console.log(`${c.id.padEnd(20)} P@k ${c.precision_at_k.toFixed(3)}  R@k ${c.recall_at_k.toFixed(3)}  MRR ${c.mrr.toFixed(3)}  nDCG ${c.ndcg_at_k.toFixed(3)}`);
  }
}

if (updateBaseline && !dryRun) {
  const baseline = {
    version: 2,
    reason,
    k: report.k,
    corpus: report.corpus,
    reconciled: report.reconciled,
    raw: report.raw,
    by_task_type: report.by_task_type,
    fusion: report.fusion,
    cases: report.cases,
  };
  writeFileSync(BASELINE, JSON.stringify(baseline, null, 2) + "\n");
  console.log(`\nbaseline written to ${BASELINE}`);
}
