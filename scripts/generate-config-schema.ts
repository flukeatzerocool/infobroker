#!/usr/bin/env npx tsx
// generate-config-schema.ts — build tool: regenerate config.schema.json from
// the shared static configuration schema tables (REQ-143). Mutates the tracked
// schema artifact unless `--dry-run` is passed.
//
// Exit codes: 0 = schema written or dry-run compared; 1 = error; 2 = fatal
// unexpected error (or unknown flag).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { handleHelp, parseFlag, rejectUnknown } from "./lib/args.js";
import { buildConfigJsonSchema, CONFIG_SCHEMA_FILE } from "../src/config-schema.js";

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, CONFIG_SCHEMA_FILE);
const USAGE = `generate-config-schema — regenerate ${CONFIG_SCHEMA_FILE} (REQ-143)

Usage:
  npx tsx scripts/generate-config-schema.ts [--dry-run] [--help]

Options:
  --dry-run  Report whether the committed schema matches without writing
  --help     Show this help (exit 0)

Exit codes: 0 = written/compared, 1 = error, 2 = fatal.
`;

function main(): void {
  const argv = process.argv.slice(2);
  handleHelp(argv, USAGE);
  rejectUnknown(argv, new Set(["--dry-run", "--help", "-h"]), USAGE);
  const dryRun = parseFlag(argv, "--dry-run");
  const content = `${JSON.stringify(buildConfigJsonSchema(), null, 2)}\n`;
  if (dryRun) {
    const current = existsSync(OUT) ? readFileSync(OUT, "utf-8") : null;
    console.log(
      current === content
        ? `${CONFIG_SCHEMA_FILE}: up to date`
        : `${CONFIG_SCHEMA_FILE}: would update`
    );
    return;
  }
  writeFileSync(OUT, content, "utf-8");
  console.log(`${CONFIG_SCHEMA_FILE}: written`);
}

try {
  main();
} catch (error) {
  console.error(
    `generate-config-schema: fatal: ${error instanceof Error ? error.message : String(error)}`
  );
  process.exit(2);
}
