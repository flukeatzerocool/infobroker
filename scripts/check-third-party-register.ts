#!/usr/bin/env npx tsx
/**
 * check-third-party-register.ts — third-party register coverage. [gate]
 *
 * Purpose: every configured provider (excluding the inline `native_fetch`
 * fallback) has a row in docs/third-party-register.md, and every provider row
 * names a configured provider, so a removed component cannot leave a stale
 * licence row and a new component cannot ship unreviewed. Dependency rows are
 * exempt from the reverse check.
 *
 * Usage: npx tsx scripts/check-third-party-register.ts [--dry-run] [--help]
 * Exit codes: 0 = register covers the configuration, 1 = a row is missing or
 * stale, 2 = fatal unexpected error.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { handleHelp, parseFlag, rejectUnknown } from "./lib/args.js";

const ROOT = join(import.meta.dirname, "..");
const CONFIG_PATH = join(ROOT, "config.json");
const REGISTER_PATH = join(ROOT, "docs", "third-party-register.md");

const USAGE = `Usage: npx tsx scripts/check-third-party-register.ts [--dry-run]

  --dry-run  Report coverage without failing the run.
  --help     Show this message.
`;

interface RegisterRow {
  component: string;
  kind: string;
}

function configuredProviders(): string[] {
  const config = JSON.parse(readFileSync(CONFIG_PATH, "utf-8")) as {
    providers?: Record<string, unknown>;
  };
  return Object.keys(config.providers ?? {}).filter((slug) => slug !== "native_fetch");
}

function registerRows(): RegisterRow[] {
  const text = readFileSync(REGISTER_PATH, "utf-8");
  const rows: RegisterRow[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("|")) continue;
    if (line.includes("Component") || /^\|[\s:|-]+\|$/.test(line.trim())) continue;
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (cells.length < 2) continue;
    const component = cells[0]!.replace(/`/g, "").trim();
    const kind = cells[1]!.toLowerCase();
    if (!component || !kind) continue;
    rows.push({ component, kind });
  }
  return rows;
}

function main(): number {
  const argv = process.argv.slice(2);
  handleHelp(argv, USAGE);
  rejectUnknown(argv, new Set(["--dry-run", "--help", "-h"]), USAGE);
  const dryRun = parseFlag(argv, "--dry-run");

  const configured = new Set(configuredProviders());
  const rows = registerRows();
  const providerRows = rows.filter((row) => row.kind === "provider");
  const providerComponents = new Set(providerRows.map((row) => row.component));

  const missing = [...configured].filter((slug) => !providerComponents.has(slug)).sort();
  const stale = [...providerComponents].filter((slug) => !configured.has(slug)).sort();
  const dependencies = rows.filter((row) => row.kind === "dependency");

  console.log(
    `third-party register: ${configured.size} configured providers, ${providerRows.length} provider rows, ${dependencies.length} dependency rows`
  );
  for (const slug of missing) console.log(`  missing provider row: ${slug}`);
  for (const slug of stale) console.log(`  stale provider row: ${slug}`);

  if (missing.length === 0 && stale.length === 0) {
    console.log("check-third-party-register: OK");
    return 0;
  }
  console.log(
    `check-third-party-register: ${missing.length} missing, ${stale.length} stale${dryRun ? " (dry run)" : ""}`
  );
  return dryRun ? 0 : 1;
}

try {
  process.exit(main());
} catch (error) {
  console.error(`check-third-party-register: fatal: ${(error as Error).message}`);
  process.exit(2);
}
