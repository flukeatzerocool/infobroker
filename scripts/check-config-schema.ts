#!/usr/bin/env npx tsx
// check-config-schema.ts — gate: the committed config.schema.json matches the
// shared static configuration schema tables (REQ-143).
//
// Role: gate (wired into `npm run check`). Exit codes: 0 = pass (or --report),
// 1 = findings, 2 = fatal unexpected error.
// Usage: npx tsx scripts/check-config-schema.ts [--report] [--help]

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { handleHelp, parseFlag, rejectUnknown } from "./lib/args.js";
import { buildConfigJsonSchema, CONFIG_SCHEMA_FILE } from "../src/config-schema.js";

// @implements REQ-143

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, CONFIG_SCHEMA_FILE);
const USAGE = `check-config-schema — generated configuration schema parity (REQ-143)

Usage:
  npx tsx scripts/check-config-schema.ts [--report] [--help]

Options:
  --report  Print findings and always exit 0 (informational)
  --help    Show this help (exit 0)

Exit codes: 0 = pass (or report), 1 = findings, 2 = fatal.
`;

function main(): void {
  const argv = process.argv.slice(2);
  handleHelp(argv, USAGE);
  rejectUnknown(argv, new Set(["--report", "--help", "-h"]), USAGE);
  const report = parseFlag(argv, "--report");
  const expected = `${JSON.stringify(buildConfigJsonSchema(), null, 2)}\n`;
  const findings: string[] = [];
  if (!existsSync(OUT)) {
    findings.push(`${CONFIG_SCHEMA_FILE} is missing — run npm run generate-config-schema`);
  } else if (readFileSync(OUT, "utf-8") !== expected) {
    findings.push(
      `${CONFIG_SCHEMA_FILE} is stale against the static schema tables — run npm run generate-config-schema`
    );
  }
  if (findings.length === 0) {
    console.log(`check-config-schema: ${CONFIG_SCHEMA_FILE} matches the shared schema tables.`);
    return;
  }
  for (const finding of findings) console.log(finding);
  console.log(`check-config-schema: ${findings.length} finding(s).`);
  if (!report) process.exit(1);
}

try {
  main();
} catch (error) {
  console.error(
    `check-config-schema: fatal: ${error instanceof Error ? error.message : String(error)}`
  );
  process.exit(2);
}
