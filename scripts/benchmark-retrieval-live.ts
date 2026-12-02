#!/usr/bin/env npx tsx
// benchmark-retrieval-live.ts — informational: measure retrieval quality
// against live providers. Role: informational. Never part of `npm run check`
// (D-067 keeps the gate deterministic and offline); this lane exists so a
// maintainer can see whether the committed corpus still tracks reality.
//
// Exit codes: 0 = report printed (partial data included); 1 = fixture or
// argument error; 2 = fatal.
//
// Usage: benchmark-retrieval-live.ts [--json] [--limit <n>] [--help]

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { handleHelp } from "./lib/args.js";
import { startMcpServer } from "../src/lib/mcp-stdio.js";
import { scoreCase, type RetrievalCase } from "../src/retrieval-benchmark.js";

const ROOT = join(import.meta.dirname, "..");
const QUERIES = join(ROOT, "test-fixtures", "retrieval", "queries.json");

const USAGE = `benchmark-retrieval-live — live retrieval-quality lane (REQ-130)

Usage:
  benchmark-retrieval-live [--json] [--limit <n>] [--help]

Options:
  --json         Print the full report as JSON.
  --limit <n>    Measure the first <n> corpus cases (default: all).
  --help, -h     Show this message (exit 0).

This lane makes live network calls and is never part of the gate. Exit codes:
0 = report printed (partial data included); 1 = fixture/argument error;
2 = fatal.
`;

const argv = process.argv.slice(2);
handleHelp(argv, USAGE);
const json = argv.includes("--json");
let limit = Number.POSITIVE_INFINITY;
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]!;
  if (arg === "--json") continue;
  if (arg === "--limit") {
    const value = Number(argv[++i]);
    if (!Number.isInteger(value) || value <= 0) {
      console.error("benchmark-retrieval-live: --limit needs a positive integer");
      process.exit(1);
    }
    limit = value;
    continue;
  }
  console.error(`Unknown flag: ${arg}`);
  process.exit(1);
}

interface FixtureFile {
  k: number;
  queries: RetrievalCase[];
}

let fixture: FixtureFile;
try {
  fixture = JSON.parse(readFileSync(QUERIES, "utf-8")) as FixtureFile;
} catch (error) {
  console.error(`benchmark-retrieval-live: cannot read ${QUERIES}: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

interface CaseResult {
  id: string;
  task_type: string;
  returned: number;
  precision_at_k: number;
  recall_at_k: number;
  mrr: number;
  ndcg_at_k: number;
  error?: string;
}

function urlsFrom(text: string): string[] {
  const prefix = text.startsWith("[OK] ") ? "[OK] " : text.startsWith("[ERROR] ") ? "[ERROR] " : "";
  if (!prefix) return [];
  try {
    const payload = JSON.parse(text.slice(prefix.length)) as { results?: Array<{ url?: string }> };
    return (payload.results ?? []).map((result) => result.url ?? "").filter(Boolean);
  } catch {
    return [];
  }
}

const server = await startMcpServer({ clientName: "infobroker-retrieval-live", timeoutMs: 60_000 });
let fatal = false;
try {
  const cases = fixture.queries.slice(0, limit);
  const results: CaseResult[] = [];
  for (const entry of cases) {
    let urls: string[] = [];
    let error: string | undefined;
    try {
      const message = await server.call("tools/call", {
        name: "infobroker_search_web",
        arguments: { query: entry.query, task_type: entry.task_type, max_results: 10 },
      });
      const text = (message.result as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? "";
      urls = urlsFrom(text);
      if (urls.length === 0) error = "no results";
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
    const metrics = scoreCase(urls, entry.judgments, fixture.k);
    results.push({
      id: entry.id,
      task_type: entry.task_type ?? "untyped",
      returned: metrics.returned,
      precision_at_k: metrics.precision_at_k,
      recall_at_k: metrics.recall_at_k,
      mrr: metrics.mrr,
      ndcg_at_k: metrics.ndcg_at_k,
      ...(error ? { error } : {}),
    });
  }

  const byTask = new Map<string, CaseResult[]>();
  for (const result of results) {
    const bucket = byTask.get(result.task_type) ?? [];
    bucket.push(result);
    byTask.set(result.task_type, bucket);
  }
  const mean = (values: number[]): number =>
    values.length === 0 ? 0 : Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 1000) / 1000;
  const report = {
    corpus: cases.length,
    k: fixture.k,
    overall: {
      precision_at_k: mean(results.map((r) => r.precision_at_k)),
      recall_at_k: mean(results.map((r) => r.recall_at_k)),
      mrr: mean(results.map((r) => r.mrr)),
      ndcg_at_k: mean(results.map((r) => r.ndcg_at_k)),
    },
    by_task_type: Object.fromEntries(
      [...byTask.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([type, rows]) => [
        type,
        {
          corpus: rows.length,
          precision_at_k: mean(rows.map((r) => r.precision_at_k)),
          recall_at_k: mean(rows.map((r) => r.recall_at_k)),
          mrr: mean(rows.map((r) => r.mrr)),
        },
      ]),
    ),
    cases: results,
  };

  if (json) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } else {
    console.log(`live retrieval — ${report.corpus} queries, k=${report.k}`);
    console.log(
      `overall: precision ${report.overall.precision_at_k} | recall ${report.overall.recall_at_k} | MRR ${report.overall.mrr} | nDCG ${report.overall.ndcg_at_k}`,
    );
    for (const [type, row] of Object.entries(report.by_task_type)) {
      console.log(`${type.padEnd(18)} n=${row.corpus}  P ${row.precision_at_k}  R ${row.recall_at_k}  MRR ${row.mrr}`);
    }
    const failures = results.filter((result) => result.error);
    if (failures.length > 0) {
      console.log(`\n${failures.length} case(s) returned no usable results (advisory, not a failure):`);
      for (const failure of failures) console.log(`  ${failure.id}: ${failure.error}`);
    }
  }
} catch (error) {
  console.error(`benchmark-retrieval-live: fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  fatal = true;
} finally {
  await server.stop();
}

process.exit(fatal ? 2 : 0);
