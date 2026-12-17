#!/usr/bin/env npx tsx
// benchmark-kb-store.ts — informational: measure knowledge-base performance
// on the SQLite backend (REQ-060a, REQ-108). Snapshots the source store into a
// temp directory and never opens the production store for write.
//
// Exit codes: 0 = report printed; 1 = setup/read/init/snapshot error; 2 = fatal
// (bad or conflicting arguments).

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";

interface BaselineWarmQuery {
  id?: unknown;
  query?: unknown;
  p50_ms?: unknown;
}
import { createHash, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { loadConfig } from "../src/config.js";
import {
  autoIndex,
  autoIndexIdle,
  flushKbWrites,
  getKbLockError,
  initKb,
  kbDelete,
  kbGet,
  kbIngest,
  kbList,
  kbSearch,
  kbSearchProfile,
  kbStats,
  prefilterWarmupIdle,
  runMaintenance,
} from "../src/kb.js";
import { LEGACY_JSON_STORE } from "../src/kb-store.js";
import {
  probeStoreFile,
  sqliteStoreFormat,
  type StorePragmas,
} from "../src/kb-sqlite.js";
import { selectLegacySeed } from "./lib/kb-seed.js";
import type { KbConfig } from "../src/types.js";

const USAGE = `benchmark-kb-store — knowledge-base performance benchmark (REQ-060a, REQ-108)

Usage:
  npx tsx scripts/benchmark-kb-store.ts [options]

SQLite snapshot mode:
  --sqlite-store <dir>       Source knowledge-base directory holding vector-store.sqlite.
  --key-file <path>          Key file; required iff the source store is encrypted
                             (giving it for a plaintext store exits 2).
  --queries <file>           JSON file with { queries: [{ id?, query }] }.
                             Default: test-fixtures/retrieval/queries.json
  --queries-subset first8|all  Fixture queries to run (default: all).
  --iterations <n>           Timed searches per query after one warmup (default 10).
  --max-results <n>          Search result cap (default 10).
  --pragma <name>=<value>    Repeatable internal pragma override for SQLite
                             benchmark runs (cache_size, mmap_size). Other
                             pragmas, including synchronous, are rejected.
  --profile-keyword          Measure keywordEvidence timing on the heavy set
                             and add phases.keyword_profile.
  --baseline <file>          Baseline report JSON for keyword heavy-query
                             selection (defaults to current warm p50 ranking).
  --json                     Print the full report as JSON.
  --help, -h                 Show this message (exit 0).

Legacy seed mode:
  --store <dir>              Source knowledge-base directory. Finds ${LEGACY_JSON_STORE},
                             else the newest plaintext ${LEGACY_JSON_STORE}.migrated-*
                             archive (sealed *.enc artifacts are skipped).
  --seed <file>              Explicit legacy JSON store to use as the corpus seed.
  --no-encrypt               Measure plaintext only (default measures both).

Every SQLite run snapshots the source into a fresh temp directory with
VACUUM INTO and removes it on exit. Child phase flags (--child-phase open|search|warmup,
--snapshot <dir>) are internal to the parent run.

Exit codes: 0 = report printed; 1 = setup/read/init/snapshot error; 2 = fatal.
`;

class CliError extends Error {
  readonly exitCode: number;
  constructor(message: string, exitCode: number) {
    super(message);
    this.exitCode = exitCode;
  }
}

function fatal(message: string): never {
  throw new CliError(message, 2);
}

function fail(message: string): never {
  throw new CliError(message, 1);
}

interface FixtureQuery {
  id: string;
  query: string;
}

interface QueryFixture {
  queries?: Array<{ id?: unknown; query?: unknown }>;
}

interface LoadedFixture {
  queries: FixtureQuery[];
  subset: "first8" | "all";
}

interface MemorySample {
  peakRss: number;
  peakHeap: number;
  maxRssKb: number;
}

function sampleMemory(sample: MemorySample): void {
  const usage = process.memoryUsage();
  if (usage.rss > sample.peakRss) sample.peakRss = usage.rss;
  if (usage.heapUsed > sample.peakHeap) sample.peakHeap = usage.heapUsed;
  const maxRss = process.resourceUsage().maxRSS;
  if (maxRss > sample.maxRssKb) sample.maxRssKb = maxRss;
}

function memoryReport(sample: MemorySample): {
  peak_rss_bytes: number;
  peak_heap_used_bytes: number;
  max_rss_kb: number;
} {
  return {
    peak_rss_bytes: sample.peakRss,
    peak_heap_used_bytes: sample.peakHeap,
    max_rss_kb: sample.maxRssKb,
  };
}

interface DriftSampler {
  stop(): number;
}

/** Periodic event-loop lag sampler; returns max drift above the tick interval. */
function startEventLoopDriftSampler(intervalMs = 10): DriftSampler {
  let maxDrift = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    const delta = now - last;
    last = now;
    const drift = Math.max(0, delta - intervalMs);
    if (drift > maxDrift) maxDrift = drift;
  }, intervalMs);
  timer.unref?.();
  return {
    stop() {
      clearInterval(timer);
      const now = performance.now();
      const tail = Math.max(0, now - last - intervalMs);
      if (tail > maxDrift) maxDrift = tail;
      return round3(maxDrift);
    },
  };
}

function baseConfig(
  storagePath: string,
  options: { autoIndex?: boolean; keyFile?: string } = {}
): KbConfig {
  const loaded = loadConfig();
  // The config layer resolves defaults before the store sees them; the
  // declared `Config.kb` shape is the pre-resolution input, so the spread is
  // typed as the resolved shape here.
  return {
    ...(loaded.kb as KbConfig),
    storage_path: storagePath,
    auto_index: options.autoIndex ?? false,
    maintenance_interval_minutes: 0,
    ...(options.keyFile
      ? { encryption: { enabled: true, key_file: options.keyFile } }
      : { encryption: { enabled: false } }),
  };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  );
  return sorted[index]!;
}

function signature(
  results: Array<{ source_url: string; score: number }>
): string {
  const text = results
    .slice(0, 5)
    .map((r) => `${r.source_url}:${r.score.toFixed(6)}`)
    .join("|");
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function average(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return round3(values.reduce((sum, value) => sum + value, 0) / values.length);
}

interface ParsedArgs {
  values: Map<string, string>;
  flags: Set<string>;
  pragmas: string[];
}

const VALUE_FLAGS = new Set([
  "--store",
  "--seed",
  "--queries",
  "--iterations",
  "--sqlite-store",
  "--key-file",
  "--queries-subset",
  "--max-results",
  "--child-phase",
  "--snapshot",
  "--baseline",
]);
const BOOLEAN_FLAGS = new Set([
  "--no-encrypt",
  "--json",
  "--help",
  "-h",
  "--profile-keyword",
]);

function parseArgs(argv: string[]): ParsedArgs {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  const pragmas: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (BOOLEAN_FLAGS.has(arg)) {
      flags.add(arg);
      continue;
    }
    if (arg === "--pragma") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) fatal("--pragma requires <name>=<value>");
      pragmas.push(value);
      i++;
      continue;
    }
    if (!VALUE_FLAGS.has(arg)) fatal(`unknown flag: ${arg}`);
    const value = argv[i + 1];
    if (!value || value.startsWith("--")) fatal(`${arg} requires a value`);
    values.set(arg, value);
    i++;
  }
  return { values, flags, pragmas };
}

function parsePragmas(rawPragmas: readonly string[]): StorePragmas | undefined {
  if (rawPragmas.length === 0) return undefined;
  const out: StorePragmas = {};
  for (const raw of rawPragmas) {
    const separator = raw.indexOf("=");
    if (separator <= 0 || separator === raw.length - 1) {
      fatal(`--pragma must be <name>=<value> (got "${raw}")`);
    }
    const name = raw.slice(0, separator);
    const valueRaw = raw.slice(separator + 1);
    if (name === "synchronous") {
      fatal(
        "--pragma synchronous=... is rejected: adopting a less durable sync mode requires separate user authorization"
      );
    }
    const value = Number(valueRaw);
    if (!Number.isFinite(value)) {
      fatal(`--pragma ${name} requires a finite number (got "${valueRaw}")`);
    }
    if (name === "cache_size") {
      if (!Number.isInteger(value)) fatal("--pragma cache_size must be an integer");
      out.cacheSizeKib = value;
      continue;
    }
    if (name === "mmap_size") {
      if (!Number.isInteger(value) || value < 0) {
        fatal("--pragma mmap_size must be a non-negative integer");
      }
      out.mmapSizeBytes = value;
      continue;
    }
    fatal(`unsupported --pragma name: ${name}`);
  }
  return out;
}

function parseIntegerFlag(
  values: Map<string, string>,
  flag: string,
  fallback: number,
  min: number,
  max: number
): number {
  const raw = values.get(flag);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    fatal(`${flag} must be an integer in ${min}..${max} (got "${raw}")`);
  }
  return value;
}

function loadQueries(
  path: string,
  subset: "first8" | "all"
): LoadedFixture {
  let fixture: QueryFixture;
  try {
    fixture = JSON.parse(readFileSync(path, "utf-8")) as QueryFixture;
  } catch (error) {
    fail(
      `cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  const entries = (fixture.queries ?? [])
    .map((entry, index) => ({
      id:
        typeof entry.id === "string" && entry.id.length > 0
          ? entry.id
          : `q${index}`,
      query: typeof entry.query === "string" ? entry.query : "",
    }))
    .filter((entry) => entry.query.length > 0);
  if (entries.length === 0) fail(`no queries found in ${path}`);
  const queries = subset === "first8" ? entries.slice(0, 8) : entries;
  return { queries, subset };
}

function queryHash(queries: readonly FixtureQuery[]): string {
  return createHash("sha256").update(JSON.stringify(queries.map((q) => q.query))).digest("hex");
}

function sourceFileFor(sqliteStoreDir: string): string {
  return join(sqliteStoreDir, "vector-store.sqlite");
}

function checkKeyMode(
  storageDir: string,
  keyFile: string | undefined
): "encrypted" | "plaintext" {
  const format = sqliteStoreFormat(storageDir);
  if (format === "none") fail(`no vector-store.sqlite in ${storageDir}`);
  if (format === "encrypted" && !keyFile) {
    fatal("--key-file is required for an encrypted source store");
  }
  if (format === "plaintext" && keyFile) {
    fatal("--key-file must not be given for a plaintext source store");
  }
  return format;
}

interface SnapshotResult {
  dir: string;
  file: string;
  chunkCount: number;
}

/**
 * Snapshot a store into a fresh directory with VACUUM INTO, then verify the
 * copy probes ok and carries the same chunk count as the source.
 */
function snapshotStore(sourceDir: string, snapshotDir: string): SnapshotResult {
  const sourceFile = sourceFileFor(sourceDir);
  if (!existsSync(sourceFile)) fail(`source store not found: ${sourceFile}`);
  mkdirSync(snapshotDir, { recursive: true, mode: 0o700 });
  const destFile = join(snapshotDir, "vector-store.sqlite");
  let source: DatabaseSync | null = null;
  let copied: DatabaseSync | null = null;
  try {
    source = new DatabaseSync(sourceFile, { readOnly: true });
    const sourceCount = (
      source.prepare("SELECT COUNT(*) AS n FROM chunks").get() as
        | { n: number }
        | undefined
    )?.n;
    if (typeof sourceCount !== "number") {
      fail("source store has no readable chunks table");
    }
    const escaped = destFile.replaceAll("'", "''");
    source.exec(`VACUUM INTO '${escaped}'`);
    source.close();
    source = null;

    const probe = probeStoreFile(destFile);
    if (probe.state !== "ok") {
      fail(`snapshot probe failed: ${probe.state}${probe.detail ? ` (${probe.detail})` : ""}`);
    }
    copied = new DatabaseSync(destFile, { readOnly: true });
    const copyCount = (
      copied.prepare("SELECT COUNT(*) AS n FROM chunks").get() as
        | { n: number }
        | undefined
    )?.n;
    copied.close();
    copied = null;
    if (copyCount !== sourceCount) {
      fail(`snapshot chunk count mismatch: source ${sourceCount}, copy ${String(copyCount)}`);
    }
    return { dir: snapshotDir, file: destFile, chunkCount: sourceCount };
  } catch (error) {
    try {
      source?.close();
    } catch {
      // best effort: the temp snapshot is removed by the caller
    }
    try {
      copied?.close();
    } catch {
      // best effort: the temp snapshot is removed by the caller
    }
    if (error instanceof CliError) throw error;
    fail(
      `snapshot failed: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

interface ChildMeasurement {
  phase: string;
  ok: boolean;
  open_ms?: number;
  ms?: number;
  results?: number;
  migrated?: boolean;
  max_drift_ms?: number;
  format_before_marker?: number | null;
  format_after_marker?: number | null;
  memory?: {
    peak_rss_bytes: number;
    peak_heap_used_bytes: number;
    max_rss_kb: number;
  };
}

async function runChildPhase(options: {
  phase: string;
  snapshotDir: string;
  queriesPath: string;
  subset: "first8" | "all";
  iterations: number;
  maxResults: number;
  keyFile?: string;
  pragmas?: StorePragmas;
}): Promise<ChildMeasurement> {
  const format = checkKeyMode(options.snapshotDir, options.keyFile);
  const fixture = loadQueries(options.queriesPath, options.subset);
  const storeFile = sourceFileFor(options.snapshotDir);
  const beforeProbe = probeStoreFile(storeFile);
  const sample: MemorySample = { peakRss: 0, peakHeap: 0, maxRssKb: 0 };
  sampleMemory(sample);
  const config = baseConfig(options.snapshotDir, {
    ...(options.keyFile ? { keyFile: options.keyFile } : {}),
  });
  if (format === "encrypted" && !options.keyFile) {
    fatal("--key-file is required for an encrypted snapshot");
  }

  const overrides = options.pragmas ? { storePragmas: options.pragmas } : {};
  if (options.phase === "open") {
    const started = performance.now();
    initKb(config, overrides);
    const elapsed = performance.now() - started;
    const lock = getKbLockError();
    if (lock) fail(`snapshot store locked: ${lock.message}`);
    sampleMemory(sample);
    const afterProbe = probeStoreFile(storeFile);
    const migrated =
      typeof beforeProbe.marker === "number" &&
      typeof afterProbe.marker === "number" &&
      beforeProbe.marker !== afterProbe.marker
        ? true
        : beforeProbe.marker !== afterProbe.marker &&
          (beforeProbe.marker === undefined || afterProbe.marker === undefined);
    const result: ChildMeasurement = {
      phase: "open",
      ok: true,
      open_ms: round3(elapsed),
      migrated,
      format_before_marker:
        typeof beforeProbe.marker === "number" ? beforeProbe.marker : null,
      format_after_marker:
        typeof afterProbe.marker === "number" ? afterProbe.marker : null,
      memory: memoryReport(sample),
    };
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result;
  }

  if (options.phase === "search") {
    initKb(config, overrides);
    const lock = getKbLockError();
    if (lock) fail(`snapshot store locked: ${lock.message}`);
    const query = fixture.queries[0]?.query;
    if (!query) fail("no fixture query for cold search");
    const drift = startEventLoopDriftSampler();
    const started = performance.now();
    const results = kbSearch(query, options.maxResults);
    const elapsed = performance.now() - started;
    const maxDriftMs = drift.stop();
    sampleMemory(sample);
    const result: ChildMeasurement = {
      phase: "search",
      ok: true,
      ms: round3(elapsed),
      max_drift_ms: maxDriftMs,
      results: results.length,
      memory: memoryReport(sample),
    };
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result;
  }

  if (options.phase === "warmup") {
    initKb(config, overrides);
    const lock = getKbLockError();
    if (lock) fail(`snapshot store locked: ${lock.message}`);
    const started = performance.now();
    await waitForPrefilterWarmup();
    const elapsed = performance.now() - started;
    sampleMemory(sample);
    const result: ChildMeasurement = {
      phase: "warmup",
      ok: true,
      ms: round3(elapsed),
      memory: memoryReport(sample),
    };
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result;
  }

  fatal(`unknown --child-phase: ${options.phase}`);
}

async function waitForPrefilterWarmup(): Promise<void> {
  // The warm-up timer is unref'd, so keep this process alive until the
  // background build resolves instead of exiting on an unsettled await.
  const keepAlive = setInterval(() => {
    // keep the event loop referenced until the warm-up finishes
  }, 1000);
  try {
    await prefilterWarmupIdle();
  } finally {
    clearInterval(keepAlive);
  }
}

function parseChildOutput(stdout: string, phase: string): ChildMeasurement {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    fail(`child phase ${phase} returned unparsable JSON`);
  }
  const value = parsed as Partial<ChildMeasurement>;
  if (
    !value ||
    typeof value !== "object" ||
    value.phase !== phase ||
    value.ok !== true
  ) {
    fail(`child phase ${phase} returned an invalid measurement object`);
  }
  return value as ChildMeasurement;
}

function spawnChildPhase(args: {
  phase: "open" | "search" | "warmup";
  snapshotDir: string;
  queriesPath: string;
  subset: "first8" | "all";
  iterations: number;
  maxResults: number;
  keyFile?: string;
  rawPragmas?: readonly string[];
}): ChildMeasurement {
  const scriptPath = join(import.meta.dirname, "benchmark-kb-store.ts");
  const tsx = join(import.meta.dirname, "..", "node_modules", ".bin", "tsx");
  const childArgs = [
    scriptPath,
    "--child-phase",
    args.phase,
    "--snapshot",
    args.snapshotDir,
    "--queries",
    args.queriesPath,
    "--queries-subset",
    args.subset,
    "--iterations",
    String(args.iterations),
    "--max-results",
    String(args.maxResults),
    ...(args.keyFile ? ["--key-file", args.keyFile] : []),
    ...(args.rawPragmas ?? []).flatMap((raw) => ["--pragma", raw]),
    "--json",
  ];
  const proc = spawnSync(tsx, childArgs, {
    encoding: "utf-8",
    env: process.env,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (proc.error) {
    fail(`child phase ${args.phase} spawn failed: ${proc.error.message}`);
  }
  if (proc.status !== 0) {
    fail(
      `child phase ${args.phase} exited ${String(proc.status)}: ${(proc.stderr || "").trim()}`
    );
  }
  return parseChildOutput(proc.stdout, args.phase);
}

function mergeMemory(sample: MemorySample, other?: ChildMeasurement["memory"]): void {
  if (!other) return;
  if (other.peak_rss_bytes > sample.peakRss) sample.peakRss = other.peak_rss_bytes;
  if (other.peak_heap_used_bytes > sample.peakHeap) {
    sample.peakHeap = other.peak_heap_used_bytes;
  }
  if (other.max_rss_kb > sample.maxRssKb) sample.maxRssKb = other.max_rss_kb;
}

async function runSqliteBenchmark(options: {
  sourceDir: string;
  keyFile?: string;
  queriesPath: string;
  subset: "first8" | "all";
  iterations: number;
  maxResults: number;
  pragmas?: StorePragmas;
  rawPragmas: string[];
  profileKeyword: boolean;
  baselinePath?: string;
}): Promise<Record<string, unknown>> {
  const encryption = checkKeyMode(options.sourceDir, options.keyFile);
  const fixture = loadQueries(options.queriesPath, options.subset);
  const root = mkdtempSync(join(tmpdir(), "infobroker-kb-bench-"));
  const sample: MemorySample = { peakRss: 0, peakHeap: 0, maxRssKb: 0 };
  const initOverrides = options.pragmas
    ? { storePragmas: options.pragmas }
    : {};
  const childPragmaArgs =
    options.rawPragmas.length > 0 ? { rawPragmas: options.rawPragmas } : {};
  const keepTemp = process.env["INFOBROKER_KB_BENCH_KEEP_TEMP"] === "1";
  try {
    sampleMemory(sample);

    // open: one prior open/close, then a fresh-process timed steady open.
    const openDir = join(root, "open");
    snapshotStore(options.sourceDir, openDir);
    const prior = spawnChildPhase({
      phase: "open",
      snapshotDir: openDir,
      queriesPath: options.queriesPath,
      subset: options.subset,
      iterations: options.iterations,
      maxResults: options.maxResults,
      ...(options.keyFile ? { keyFile: options.keyFile } : {}),
      ...childPragmaArgs,
    });
    mergeMemory(sample, prior.memory);
    const steady = spawnChildPhase({
      phase: "open",
      snapshotDir: openDir,
      queriesPath: options.queriesPath,
      subset: options.subset,
      iterations: options.iterations,
      maxResults: options.maxResults,
      ...(options.keyFile ? { keyFile: options.keyFile } : {}),
      ...childPragmaArgs,
    });
    mergeMemory(sample, steady.memory);
    const openPhase: Record<string, unknown> = {
      steady_open_ms: steady.open_ms ?? 0,
    };
    if (prior.migrated) openPhase["migration_open_ms"] = prior.open_ms ?? 0;

    // cold search: first query immediately after initKb in a fresh process.
    const coldDir = join(root, "cold");
    snapshotStore(options.sourceDir, coldDir);
    const cold = spawnChildPhase({
      phase: "search",
      snapshotDir: coldDir,
      queriesPath: options.queriesPath,
      subset: options.subset,
      iterations: options.iterations,
      maxResults: options.maxResults,
      ...(options.keyFile ? { keyFile: options.keyFile } : {}),
      ...childPragmaArgs,
    });
    mergeMemory(sample, cold.memory);

    // warmup: initKb return to await prefilterWarmupIdle() including debounce.
    const warmupDir = join(root, "warmup");
    snapshotStore(options.sourceDir, warmupDir);
    const warmup = spawnChildPhase({
      phase: "warmup",
      snapshotDir: warmupDir,
      queriesPath: options.queriesPath,
      subset: options.subset,
      iterations: options.iterations,
      maxResults: options.maxResults,
      ...(options.keyFile ? { keyFile: options.keyFile } : {}),
      ...childPragmaArgs,
    });
    mergeMemory(sample, warmup.memory);

    // Remaining phases in-process on a fresh plaintext/encrypted snapshot.
    const phasesDir = join(root, "phases");
    const phasesSnapshot = snapshotStore(options.sourceDir, phasesDir);
    const tempConfig: KbConfig = {
      ...baseConfig(phasesSnapshot.dir, {
        ...(options.keyFile ? { keyFile: options.keyFile } : {}),
      }),
      storage_path: phasesSnapshot.dir,
    };
    initKb(tempConfig, initOverrides);
    const lock = getKbLockError();
    if (lock) fail(`snapshot store locked: ${lock.message}`);
    // Warm search measures steady-state search with the background prefilter
    // ready, matching the separate warmup phase that measures readiness itself.
    await waitForPrefilterWarmup();

    const warmQueries: Array<{
      id: string;
      query: string;
      p50_ms: number;
      p95_ms: number;
      results: number;
      signature: string;
    }> = [];
    let firstWarmUrl: string | null = null;
    const warmDrift = startEventLoopDriftSampler();
    for (const q of fixture.queries) {
      sampleMemory(sample);
      const warmResults = kbSearch(q.query, options.maxResults);
      const samples: number[] = [];
      let lastResults = warmResults;
      for (let i = 0; i < options.iterations; i++) {
        const started = performance.now();
        const results = kbSearch(q.query, options.maxResults);
        samples.push(performance.now() - started);
        lastResults = results;
      }
      sampleMemory(sample);
      samples.sort((a, b) => a - b);
      const first = lastResults[0];
      if (!firstWarmUrl && first?.source_url) firstWarmUrl = first.source_url;
      warmQueries.push({
        id: q.id,
        query: q.query,
        p50_ms: round3(percentile(samples, 50)),
        p95_ms: round3(percentile(samples, 95)),
        results: lastResults.length,
        signature: signature(lastResults),
      });
    }
    const warmHeavyMaxDriftMs = warmDrift.stop();
    const warmHeavyP95Ms = round3(Math.max(0, ...warmQueries.map((q) => q.p95_ms)));
    const coldMaxDriftMs = round3(cold.max_drift_ms ?? 0);
    const eventLoopMaxDriftMs = round3(Math.max(coldMaxDriftMs, warmHeavyMaxDriftMs));

    let keywordProfile:
      | {
          queries: Array<{
            id: string;
            query: string;
            p50_ms: number;
            keyword_ms: number;
            keyword_share: number;
          }>;
          mean_share: number;
        }
      | undefined;
    if (options.profileKeyword) {
      const heavy: Array<{ id: string; query: string }> = [
        {
          id: "sec-10k-risk-factors",
          query: "SEC 10-K risk factors disclosure",
        },
      ];
      let baselineWarm: BaselineWarmQuery[] = [];
      if (options.baselinePath && existsSync(options.baselinePath)) {
        try {
          const baseline = JSON.parse(
            readFileSync(options.baselinePath, "utf-8")
          ) as {
            phases?: { warm?: { queries?: BaselineWarmQuery[] } };
          };
          baselineWarm = baseline.phases?.warm?.queries ?? [];
        } catch {
          baselineWarm = [];
        }
      }
      const ranked = (
        baselineWarm.length > 0
          ? baselineWarm
          : warmQueries.map((q) => ({
              id: q.id,
              query: q.query,
              p50_ms: q.p50_ms,
            }))
      )
        .map((q) => ({
          id:
            typeof q.id === "string" && q.id.length > 0
              ? q.id
              : typeof q.query === "string"
                ? q.query
                : "",
          query: typeof q.query === "string" ? q.query : "",
          p50: typeof q.p50_ms === "number" ? q.p50_ms : 0,
        }))
        .filter((q) => q.query.length > 0)
        .sort((a, b) => b.p50 - a.p50)
        .slice(0, 3);
      for (const q of ranked) {
        heavy.push({ id: q.id, query: q.query });
      }
      const profileQueries: Array<{
        id: string;
        query: string;
        p50_ms: number;
        keyword_ms: number;
        keyword_share: number;
      }> = [];
      for (const q of heavy) {
        kbSearchProfile(q.query, options.maxResults);
        const totalSamples: number[] = [];
        const keywordSamples: number[] = [];
        for (let i = 0; i < options.iterations; i++) {
          const measured = kbSearchProfile(q.query, options.maxResults);
          totalSamples.push(measured.totalMs);
          keywordSamples.push(measured.keywordMs);
        }
        totalSamples.sort((a, b) => a - b);
        keywordSamples.sort((a, b) => a - b);
        const p50 = percentile(totalSamples, 50);
        const keywordMs = percentile(keywordSamples, 50);
        const share = p50 > 0 ? keywordMs / p50 : 0;
        profileQueries.push({
          id: q.id,
          query: q.query,
          p50_ms: round3(p50),
          keyword_ms: round3(keywordMs),
          keyword_share: Math.round(share * 10000) / 10000,
        });
      }
      keywordProfile = {
        queries: profileQueries,
        mean_share:
          Math.round(
            (profileQueries.reduce((sum, q) => sum + q.keyword_share, 0) /
              Math.max(1, profileQueries.length)) *
              10000
          ) / 10000,
      };
      sampleMemory(sample);
    }

    const listStarted = performance.now();
    const list = kbList();
    const listMs = performance.now() - listStarted;

    const statsStarted = performance.now();
    const stats = kbStats();
    const statsMs = performance.now() - statsStarted;

    const getUrl =
      firstWarmUrl ??
      (list[0] ? list[0].source_url : "");
    const getStarted = performance.now();
    if (getUrl) kbGet(getUrl);
    const getMs = performance.now() - getStarted;

    const manualText =
      "Benchmark document about electric vehicle battery range and charging performance. ".repeat(
        40
      );
    const saveStarted = performance.now();
    const savedChunks = kbIngest(
      manualText,
      "benchmark fresh document",
      "https://benchmark.example/fresh-doc",
      "test",
      "default",
      "web_search"
    );
    const saveMs = performance.now() - saveStarted;

    const replaceStarted = performance.now();
    kbIngest(
      `${manualText} revised`,
      "benchmark fresh document",
      "https://benchmark.example/fresh-doc",
      "test",
      "default",
      "web_search"
    );
    const replaceMs = performance.now() - replaceStarted;

    const deleteStarted = performance.now();
    kbDelete(undefined, "https://benchmark.example/fresh-doc");
    const deleteMs = performance.now() - deleteStarted;

    const beforeMaintenance = stats.chunk_count;
    const maintenanceStarted = performance.now();
    runMaintenance();
    const maintenanceMs = performance.now() - maintenanceStarted;
    const afterMaintenance = kbStats().chunk_count;

    flushKbWrites();
    sampleMemory(sample);

    const storeSize = existsSync(phasesSnapshot.file)
      ? statSync(phasesSnapshot.file).size
      : 0;
    let freelistPages = 0;
    try {
      const db = new DatabaseSync(phasesSnapshot.file, { readOnly: true });
      try {
        const row = db.prepare("PRAGMA freelist_count").get() as
          | Record<string, unknown>
          | undefined;
        freelistPages = Number(row?.["freelist_count"] ?? Object.values(row ?? {})[0] ?? 0);
      } finally {
        db.close();
      }
    } catch {
      // freelist is informational; a busy read still leaves the report usable
    }

    // auto-index phase uses a separate fresh snapshot opened with auto_index=true.
    const autoDir = join(root, "auto");
    snapshotStore(options.sourceDir, autoDir);
    const autoConfig: KbConfig = {
      ...baseConfig(options.sourceDir, {
        autoIndex: true,
        ...(options.keyFile ? { keyFile: options.keyFile } : {}),
      }),
      storage_path: autoDir,
    };
    initKb(autoConfig, initOverrides);
    const autoLock = getKbLockError();
    if (autoLock) fail(`snapshot store locked: ${autoLock.message}`);
    const autoBefore = kbStats().chunk_count;
    const autoResults = Array.from({ length: 8 }, (_, i) => ({
      title: `result-${i}`,
      url: `https://benchmark.example/auto-${i}`,
      snippet: `Benchmark auto-indexed document ${i} about electric vehicle battery range and charging performance.`,
    }));
    let maxDrift = 0;
    let lastTick = performance.now();
    const driftTimer = setInterval(() => {
      const now = performance.now();
      const delta = now - lastTick;
      lastTick = now;
      const drift = Math.max(0, delta - 10);
      if (drift > maxDrift) maxDrift = drift;
    }, 10);
    const autoStarted = performance.now();
    autoIndex(autoResults, "test", "default", "web_search");
    await autoIndexIdle();
    const autoMs = performance.now() - autoStarted;
    clearInterval(driftTimer);
    sampleMemory(sample);
    const autoAfter = kbStats().chunk_count;

    return {
      schema_version: 2,
      mode: "sqlite",
      encryption,
      snapshot_path_redacted: "vector-store.sqlite",
      fixture: {
        queries_subset: fixture.subset,
        query_ids: fixture.queries.map((q) => q.id),
        max_results: options.maxResults,
        iterations: options.iterations,
        warm_query_sha256: queryHash(fixture.queries),
        auto_index_results: 8,
      },
      event_loop: {
        max_drift_ms: eventLoopMaxDriftMs,
        cold_search_max_drift_ms: coldMaxDriftMs,
        warm_heavy_max_drift_ms: warmHeavyMaxDriftMs,
        warm_heavy_p95_ms: warmHeavyP95Ms,
      },
      phases: {
        open: openPhase,
        cold_search: { ms: cold.ms ?? 0, max_drift_ms: coldMaxDriftMs, results: cold.results ?? 0 },
        warmup: { ms: warmup.ms ?? 0 },
        warm: {
          queries: warmQueries,
          mean_p50_ms: average(warmQueries.map((q) => q.p50_ms)),
          mean_p95_ms: average(warmQueries.map((q) => q.p95_ms)),
        },
        list: { ms: round3(listMs), count: list.length },
        stats: { ms: round3(statsMs) },
        get: { ms: round3(getMs) },
        manual_save: { ms: round3(saveMs), chunks: savedChunks },
        replace: { ms: round3(replaceMs) },
        delete: { ms: round3(deleteMs) },
        maintenance: {
          ms: round3(maintenanceMs),
          removed: Math.max(0, beforeMaintenance - afterMaintenance),
        },
        auto_index: {
          total_ms: round3(autoMs),
          max_drift_ms: round3(maxDrift),
          chunks: Math.max(0, autoAfter - autoBefore),
        },
        storage: {
          size_bytes: storeSize,
          freelist_pages: freelistPages,
        },
        memory: memoryReport(sample),
        ...(keywordProfile ? { keyword_profile: keywordProfile } : {}),
      },
    };
  } finally {
    if (!keepTemp) {
      try {
        rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        // temp cleanup is best effort; the caller cannot recover a partial rm failure
      }
    }
  }
}

interface LegacyQueryResult {
  query: string;
  results: number;
  mean_ms: number;
  p50_ms: number;
  p95_ms: number;
  max_ms: number;
  signature: string;
}

interface LegacyRunResult {
  encryption: "plaintext" | "encrypted";
  queries: LegacyQueryResult[];
}

function runLegacyBenchmark(options: {
  seedPath: string | undefined;
  storeDir: string | undefined;
  queries: string[];
  iterations: number;
  encrypt: boolean;
}): Record<string, unknown> {
  function findSeed(): string {
    if (options.seedPath) {
      if (!existsSync(options.seedPath)) fail(`seed not found: ${options.seedPath}`);
      return options.seedPath;
    }
    const storeDir = options.storeDir;
    if (!storeDir) fatal("provide --sqlite-store <dir>, --store <dir>, or --seed <file>");
    if (!existsSync(storeDir)) fail(`store directory not found: ${storeDir}`);
    const selected = selectLegacySeed(storeDir);
    if (!selected) {
      fail(
        `no ${LEGACY_JSON_STORE} or plaintext ${LEGACY_JSON_STORE}.migrated-* seed in ${storeDir}; ` +
          `the benchmark migrates a legacy store on first use (sealed *.enc artifacts are not usable seeds)`
      );
    }
    return selected;
  }

  const seed = findSeed();
  function measure(
    encryption: "plaintext" | "encrypted",
    storagePath: string,
    keyFile?: string
  ): LegacyRunResult {
    initKb(baseConfig(storagePath, encryption === "encrypted" ? { keyFile } : {}));
    const lock = getKbLockError();
    if (lock) fail(`${encryption} store locked: ${lock.message}`);

    const perQuery: LegacyQueryResult[] = [];
    for (const query of options.queries) {
      kbSearch(query, 10);
      const samples: number[] = [];
      let lastCount = 0;
      let lastSignature = "";
      for (let i = 0; i < options.iterations; i++) {
        const started = performance.now();
        const results = kbSearch(query, 10);
        samples.push(performance.now() - started);
        lastCount = results.length;
        lastSignature = signature(results);
      }
      samples.sort((a, b) => a - b);
      perQuery.push({
        query,
        results: lastCount,
        mean_ms: round3(samples.reduce((sum, v) => sum + v, 0) / samples.length),
        p50_ms: round3(percentile(samples, 50)),
        p95_ms: round3(percentile(samples, 95)),
        max_ms: round3(samples[samples.length - 1] ?? 0),
        signature: lastSignature,
      });
    }
    flushKbWrites();
    return { encryption, queries: perQuery };
  }

  const root = mkdtempSync(join(tmpdir(), "infobroker-kb-bench-"));
  try {
    const keyFile = join(root, "bench.key");
    writeFileSync(keyFile, `${randomBytes(32).toString("base64")}\n`, {
      mode: 0o600,
    });
    const modes: Array<"plaintext" | "encrypted"> = options.encrypt
      ? ["plaintext", "encrypted"]
      : ["plaintext"];
    const results: LegacyRunResult[] = [];
    for (const encryption of modes) {
      const dir = join(root, `sqlite-${encryption}`);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      copyFileSync(seed, join(dir, LEGACY_JSON_STORE));
      results.push(
        measure(encryption, dir, encryption === "encrypted" ? keyFile : undefined)
      );
    }
    return {
      schema_version: 1,
      seed,
      iterations: options.iterations,
      queries: options.queries.length,
      results,
    };
  } finally {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // temp cleanup is best effort
    }
  }
}

function printSqliteSummary(report: Record<string, unknown>): void {
  const phases = report["phases"] as Record<string, Record<string, unknown>>;
  const open = phases["open"]!;
  const warm = phases["warm"] as unknown as {
    mean_p50_ms: number;
    mean_p95_ms: number;
  };
  console.log(`sqlite/${String(report["encryption"])}:`);
  console.log(`  steady open      ${String(open["steady_open_ms"])} ms`);
  if (open["migration_open_ms"] !== undefined) {
    console.log(`  migration open   ${String(open["migration_open_ms"])} ms`);
  }
  console.log(
    `  cold search      ${String(phases["cold_search"]!["ms"])} ms (${String(phases["cold_search"]!["results"])} results)`
  );
  console.log(`  warmup           ${String(phases["warmup"]!["ms"])} ms`);
  console.log(
    `  warm mean p50    ${String(warm.mean_p50_ms)} ms, mean p95 ${String(warm.mean_p95_ms)} ms`
  );
  const eventLoop = report["event_loop"] as Record<string, unknown> | undefined;
  if (eventLoop) {
    console.log(
      `  event loop       max drift ${String(eventLoop["max_drift_ms"])} ms (cold ${String(eventLoop["cold_search_max_drift_ms"])} ms, warm heavy ${String(eventLoop["warm_heavy_max_drift_ms"])} ms, warm p95 ${String(eventLoop["warm_heavy_p95_ms"])} ms)`
    );
  }
  console.log(
    `  manual save      ${String(phases["manual_save"]!["ms"])} ms (${String(phases["manual_save"]!["chunks"])} chunks)`
  );
  console.log(
    `  auto-index       ${String(phases["auto_index"]!["total_ms"])} ms (max drift ${String(phases["auto_index"]!["max_drift_ms"])} ms, ${String(phases["auto_index"]!["chunks"])} chunks)`
  );
  const storage = phases["storage"]!;
  console.log(
    `  storage          ${String(storage["size_bytes"])} bytes, freelist ${String(storage["freelist_pages"])} pages`
  );
  console.log(
    `  memory           peak RSS ${String((phases["memory"] as Record<string, unknown>)["peak_rss_bytes"])} bytes, max RSS ${String((phases["memory"] as Record<string, unknown>)["max_rss_kb"])} KB`
  );
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(USAGE);
    return 0;
  }
  const parsed = parseArgs(argv);
  const { values, flags, pragmas: rawPragmas } = parsed;
  const asJson = flags.has("--json");
  const profileKeyword = flags.has("--profile-keyword");
  const baselinePath = values.get("--baseline");
  if (baselinePath && !profileKeyword) {
    fatal("--baseline requires --profile-keyword");
  }
  const pragmas = parsePragmas(rawPragmas);
  const repoRoot = join(import.meta.dirname, "..");
  const queriesPath =
    values.get("--queries") ??
    join(repoRoot, "test-fixtures", "retrieval", "queries.json");
  const queriesSubsetRaw = values.get("--queries-subset") ?? "all";
  if (queriesSubsetRaw !== "first8" && queriesSubsetRaw !== "all") {
    fatal(`--queries-subset must be first8 or all (got "${queriesSubsetRaw}")`);
  }
  const subset = queriesSubsetRaw as "first8" | "all";
  const iterations = parseIntegerFlag(values, "--iterations", 10, 1, 1000);
  const maxResults = parseIntegerFlag(values, "--max-results", 10, 1, 1000);
  const keyFile = values.get("--key-file");
  const childPhase = values.get("--child-phase");
  const snapshotDir = values.get("--snapshot");
  const sqliteStore = values.get("--sqlite-store");
  const legacyStore = values.get("--store");
  const seed = values.get("--seed");
  const noEncrypt = flags.has("--no-encrypt");

  if (childPhase) {
    if (!snapshotDir) fatal("--child-phase requires --snapshot <dir>");
    if (sqliteStore || legacyStore || seed) {
      fatal("--child-phase is internal and cannot be combined with source selection flags");
    }
    if (childPhase !== "open" && childPhase !== "search" && childPhase !== "warmup") {
      fatal(`unknown --child-phase: ${childPhase}`);
    }
    if (iterations < 1) fatal("--iterations must be >= 1");
    await runChildPhase({
      phase: childPhase,
      snapshotDir,
      queriesPath,
      subset,
      iterations,
      maxResults,
      ...(keyFile ? { keyFile } : {}),
      ...(pragmas ? { pragmas } : {}),
    });
    return 0;
  }

  if (snapshotDir) fatal("--snapshot is only valid with --child-phase");
  if (sqliteStore) {
    if (alternateModeConflict(seed, legacyStore, noEncrypt)) {
      fatal(
        "--sqlite-store is incompatible with --seed, --store, and --no-encrypt"
      );
    }
    if (!existsSync(sqliteStore)) fail(`sqlite store directory not found: ${sqliteStore}`);
    const report = await runSqliteBenchmark({
      sourceDir: sqliteStore,
      ...(keyFile ? { keyFile } : {}),
      queriesPath,
      subset,
      iterations,
      maxResults,
      ...(pragmas ? { pragmas } : {}),
      rawPragmas,
      profileKeyword,
      ...(baselinePath ? { baselinePath } : {}),
    });
    if (asJson) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    else printSqliteSummary(report);
    return 0;
  }

  if (pragmas) fatal("--pragma requires --sqlite-store");
  if (keyFile) fatal("--key-file requires --sqlite-store");
  if (!seed && !legacyStore) {
    fatal("provide --sqlite-store <dir>, --store <dir>, or --seed <file>");
  }
  if (seed && legacyStore) fatal("provide only one of --seed and --store");
  const legacyQueries = loadQueries(queriesPath, "all").queries.map((q) => q.query);
  const legacyIterationsRaw = values.get("--iterations");
  const legacyIterations =
    legacyIterationsRaw === undefined ? 20 : iterations;
  const report = runLegacyBenchmark({
    seedPath: seed,
    storeDir: legacyStore,
    queries: legacyQueries,
    iterations: legacyIterations,
    encrypt: !noEncrypt,
  });
  if (asJson) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    console.log(JSON.stringify(report, null, 2));
  }
  return 0;
}

function alternateModeConflict(
  seed: string | undefined,
  legacyStore: string | undefined,
  noEncrypt: boolean
): boolean {
  return Boolean(seed || legacyStore || noEncrypt);
}

try {
  process.exitCode = await main();
} catch (error) {
  if (error instanceof CliError) {
    console.error(`benchmark-kb-store: ${error.message}`);
    process.exitCode = error.exitCode;
  } else {
    console.error(
      `benchmark-kb-store: ${error instanceof Error ? error.message : String(error)}`
    );
    process.exitCode = 1;
  }
}
