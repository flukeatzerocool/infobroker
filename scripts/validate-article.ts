#!/usr/bin/env npx tsx
// validate-article.ts — entry point: validate an article's article-manifest,
// word budget, source links, verbatim quotes, blocked brief claims, and style
// metrics (REQ-150).
//
// Role: entry point. Exit codes: 0 = valid or --report-only; 1 = validation
// errors; 2 = fatal or usage error.
import { existsSync, readFileSync } from "node:fs";
import { handleHelp } from "./lib/args.js";
import { validateArticle } from "../src/lib/article-manifest.js";

const USAGE = `validate-article — article manifest and quality validation (REQ-150)

Usage:
  validate-article --article <path> [--report-only] [--json] [--help]

Options:
  --article <path>  Article Markdown file to validate.
  --report-only     Print findings and always exit 0.
  --json            Emit validation JSON on stdout.
  --help, -h        Show this message (exit 0).

Exit codes: 0 = valid or report-only; 1 = validation errors; 2 = usage/fatal.
`;

function main(): void {
  handleHelp(process.argv.slice(2), USAGE);
  const args = process.argv.slice(2);
  let article: string | undefined;
  let reportOnly = false;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--article") {
      article = args[++i];
      if (!article) throw new Error("--article requires a path");
    } else if (arg.startsWith("--article=")) {
      article = arg.slice("--article=".length);
    } else if (arg === "--report-only") {
      reportOnly = true;
    } else if (arg === "--json") {
      json = true;
    } else {
      throw new Error(`unknown flag: ${arg}`);
    }
  }
  if (!article) {
    console.error("--article is required");
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  if (!existsSync(article)) {
    console.error(`article not found: ${article}`);
    process.exitCode = 2;
    return;
  }
  const validation = validateArticle(readFileSync(article, "utf-8"));
  if (json) console.log(JSON.stringify(validation, null, 2));
  else {
    for (const finding of validation.findings) {
      console.log(`${finding.level.toUpperCase()}${finding.line !== undefined ? `:${finding.line}` : ""} [${finding.code}] ${finding.message}`);
    }
    const errors = validation.findings.filter((f) => f.level === "error").length;
    console.log(`\n${errors} error(s), ${validation.findings.length - errors} warning(s)`);
  }
  process.exitCode = reportOnly || validation.ok ? 0 : 1;
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  console.error(USAGE);
  process.exitCode = 2;
}
