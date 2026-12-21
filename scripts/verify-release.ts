#!/usr/bin/env npx tsx
// verify-release.ts — entry point: verify a published version in npm and the
// MCP registry, optionally polling until both propagate.
//
// Role: entry point. Exit codes: 0 = published; 1 = pending or not found;
// 2 = fatal (bad arguments or an unrecoverable verification error).

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { handleHelp, parseFlag, parseValueFlag, rejectUnknown } from "./lib/args.js";
import {
  classifyNpmView,
  classifyRegistryResponse,
  verifyPublished,
  type TargetResult,
} from "./lib/publish-verification.js";

const ROOT = join(import.meta.dirname, "..");

const USAGE = `verify-release — verify a published version in npm and the MCP registry

Usage:
  npm run verify-release -- [--version <v>] [--wait <seconds>] [--interval <seconds>] [--json]

Options:
  --version <v>       Version to verify (default: package.json version)
  --wait <seconds>    Poll for up to this many seconds (default: 0 = one check)
  --interval <seconds> Poll interval in seconds (default: 10)
  --json              Print the result as JSON
  --help, -h          Show this message

Exit codes: 0 = published; 1 = pending or not found; 2 = fatal.`;

const argv = process.argv.slice(2);
handleHelp(argv, USAGE);
rejectUnknown(argv, new Set(["--version", "--wait", "--interval", "--json", "--help", "-h"]), USAGE);

function failFatal(message: string): never {
  process.stderr.write(`verify-release: ${message}\n`);
  process.exit(2);
}

function packageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version?: string };
    if (!pkg.version) failFatal("package.json has no version");
    return pkg.version;
  } catch (error) {
    failFatal(`cannot read package.json version: ${(error as Error).message}`);
  }
}

const version = parseValueFlag(argv, "--version") ?? packageVersion();
const waitRaw = parseValueFlag(argv, "--wait") ?? "0";
const intervalRaw = parseValueFlag(argv, "--interval") ?? "10";
const waitSeconds = Number(waitRaw);
const intervalSeconds = Number(intervalRaw);
if (!Number.isFinite(waitSeconds) || waitSeconds < 0) failFatal(`invalid --wait '${waitRaw}'`);
if (!Number.isFinite(intervalSeconds) || intervalSeconds <= 0) failFatal(`invalid --interval '${intervalRaw}'`);
const asJson = parseFlag(argv, "--json");

function checkNpm(v: string): TargetResult {
  try {
    const res = spawnSync("npm", ["view", `infobroker@${v}`, "version"], {
      encoding: "utf8",
      timeout: 60_000,
    });
    if (res.error) return { status: "error", detail: `npm view failed: ${res.error.message}` };
    return classifyNpmView(res.status ?? 1, res.stdout ?? "", res.stderr ?? "");
  } catch (error) {
    return { status: "error", detail: `npm view failed: ${(error as Error).message}` };
  }
}

const REGISTRY_BASE =
  "https://registry.modelcontextprotocol.io/v0.1/servers/io.github.flukeatzerocool%2Finfobroker/versions";

async function checkRegistry(v: string): Promise<TargetResult> {
  const url = `${REGISTRY_BASE}/${encodeURIComponent(v)}`;
  try {
    const response = await fetch(url, { headers: { accept: "application/json" } });
    const text = await response.text();
    return classifyRegistryResponse(response.status, text);
  } catch (error) {
    return { status: "error", detail: `registry request failed: ${(error as Error).message}` };
  }
}

try {
  const result = await verifyPublished({
    version,
    timeoutSeconds: waitSeconds,
    intervalSeconds,
    checkNpm,
    checkRegistry,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
  });
  if (asJson) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(`verify-release ${result.version}: ${result.status} (${result.attempts} attempt(s))\n`);
    process.stdout.write(`  npm:      ${result.npm.status} — ${result.npm.detail}\n`);
    process.stdout.write(`  registry: ${result.registry.status} — ${result.registry.detail}\n`);
  }
  if (result.status === "published") process.exit(0);
  if (result.status === "pending") process.exit(1);
  process.exit(2);
} catch (error) {
  failFatal((error as Error).message);
}
