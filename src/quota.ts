// @implements REQ-033 REQ-034 REQ-100
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { audit } from "./audit-log.js";

interface QuotaCounter {
  daily: { count: number; resetAt: string };
  monthly: { count: number; resetAt: string };
}

interface QuotaState {
  providers: Record<string, QuotaCounter>;
}

const DEFAULT_QUOTA_FILE = join(tmpdir(), "infobroker", "quota.json");

// INFOBROKER_QUOTA_STATE is a test seam (mirrors INFOBROKER_KEYPOOL_STATE in
// key-pool.ts): it points the quota store at an isolated file so tests never
// depend on — or modify — the real user quota state. Resolve it on each call
// so a test can redirect the store between cases.
function resolveQuotaPath(): string {
  return process.env["INFOBROKER_QUOTA_STATE"] || DEFAULT_QUOTA_FILE;
}

let quotaState: QuotaState = { providers: {} };
let writeTimer: ReturnType<typeof setTimeout> | null = null;
const LOCK_STALE_MS = 5_000;
const LOCK_ATTEMPTS = 100;
const LOCK_WAIT_MS = 10;

// REQ-100: the state directory is owner-only, and the server refuses to
// operate on a directory it does not own (pre-creation/symlink hardening).
function ensureDir(): void {
  const dir = dirname(resolveQuotaPath());
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  if (typeof process.getuid === "function") {
    const st = statSync(dir);
    if (st.uid !== process.getuid()) {
      throw new Error(`Refusing to use quota directory "${dir}" — not owned by this user`);
    }
  }
}

function lockPath(): string {
  return `${resolveQuotaPath()}.lock`;
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function acquireLock(): () => void {
  const lock = lockPath();
  for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt++) {
    try {
      const fd = openSync(lock, "wx", 0o600);
      try {
        writeFileSync(fd, `${process.pid}\n${Date.now()}\n`);
      } finally {
        closeSync(fd);
      }
      return () => {
        try {
          unlinkSync(lock);
        } catch {
          // already removed by a stale-lock reaper
        }
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw error;
      try {
        const st = statSync(lock);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          unlinkSync(lock);
          continue;
        }
      } catch {
        // lock vanished between EEXIST and stat; retry immediately
        continue;
      }
      sleepSync(LOCK_WAIT_MS);
    }
  }
  throw new Error(`quota lock ${lock} could not be acquired`);
}

function withLock<T>(fn: () => T): T {
  ensureDir();
  const release = acquireLock();
  try {
    return fn();
  } finally {
    release();
  }
}

// Key-order-insensitive comparison so a normalizing load does not look like a
// reset. Extra fields still count as a change (sanitize drops them).
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

function sanitizeCounter(c: unknown): { count: number; resetAt: string } | null {
  if (!c || typeof c !== "object") return null;
  const cc = c as Record<string, unknown>;
  if (typeof cc.count !== "number" || !Number.isFinite(cc.count) || cc.count < 0) return null;
  if (typeof cc.resetAt !== "string" || Number.isNaN(Date.parse(cc.resetAt))) return null;
  return { count: Math.floor(cc.count), resetAt: cc.resetAt };
}

// REQ-100: parsed state is validated structurally and by numeric bounds before
// use; invalid state is discarded and reset rather than trusted.
function sanitizeQuotaState(raw: unknown): QuotaState {
  const out: QuotaState = { providers: {} };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const providers = (raw as Record<string, unknown>).providers;
  if (!providers || typeof providers !== "object" || Array.isArray(providers)) return out;
  for (const [slug, counter] of Object.entries(providers)) {
    if (typeof counter !== "object" || counter === null) continue;
    const c = counter as Record<string, unknown>;
    const daily = sanitizeCounter(c.daily);
    const monthly = sanitizeCounter(c.monthly);
    if (daily && monthly) out.providers[slug] = { daily, monthly };
  }
  return out;
}

function readStateFromDisk(): QuotaState {
  try {
    if (!existsSync(resolveQuotaPath())) return { providers: {} };
    const raw = readFileSync(resolveQuotaPath(), "utf-8");
    const parsed = JSON.parse(raw) as unknown;
    const cleaned = sanitizeQuotaState(parsed);
    if (stableStringify(cleaned) !== stableStringify(parsed)) {
      audit("quota_state_reset", "persisted quota state failed validation and was reset");
    }
    return cleaned;
  } catch {
    return { providers: {} };
  }
}

function writeStateToDisk(state: QuotaState): void {
  const path = resolveQuotaPath();
  ensureDir();
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    // best effort
  }
  renameSync(tmp, path);
  try {
    chmodSync(path, 0o600);
  } catch {
    // best effort
  }
}

function flushWrite(): void {
  if (writeTimer) {
    clearTimeout(writeTimer);
    writeTimer = null;
    saveQuotaState();
  }
}

process.on("beforeExit", () => flushWrite());

// REQ-033: a debounced write must survive an ordinary stop, not only a clean
// event-loop drain. Each one-shot handler flushes, removes only itself, and
// re-raises the signal so the process keeps the platform's default exit
// status instead of being relabelled as a success.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  const handler = () => {
    flushWrite();
    process.removeListener(signal, handler);
    process.kill(process.pid, signal);
  };
  process.once(signal, handler);
}

function getDailyReset(now: number = Date.now()): string {
  const d = new Date(now);
  const reset = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
  return reset.toISOString();
}

function getMonthlyReset(now: number = Date.now()): string {
  const d = new Date(now);
  const reset = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
  return reset.toISOString();
}

function isExpired(resetAt: string, now: number = Date.now()): boolean {
  return Date.parse(resetAt) <= now;
}

export function loadQuotaState(): void {
  try {
    ensureDir();
  } catch (e) {
    audit("state_dir_refused", e instanceof Error ? e.message : String(e));
    quotaState = { providers: {} };
    return;
  }
  quotaState = readStateFromDisk();
}

function saveQuotaState(): void {
  try {
    writeStateToDisk(quotaState);
  } catch (e) {
    audit("quota_state_write_refused", e instanceof Error ? e.message : String(e));
  }
}

function getOrCreateCounterIn(state: QuotaState, slug: string, now: number = Date.now()): QuotaCounter {
  let counter = state.providers[slug];
  if (!counter) {
    counter = {
      daily: { count: 0, resetAt: getDailyReset(now) },
      monthly: { count: 0, resetAt: getMonthlyReset(now) },
    };
    state.providers[slug] = counter;
  }
  if (isExpired(counter.daily.resetAt, now)) {
    counter.daily = { count: 0, resetAt: getDailyReset(now) };
  }
  if (isExpired(counter.monthly.resetAt, now)) {
    counter.monthly = { count: 0, resetAt: getMonthlyReset(now) };
  }
  return counter;
}

export function getOrCreateCounter(slug: string): QuotaCounter {
  return getOrCreateCounterIn(quotaState, slug);
}

export interface QuotaReport {
  exhausted: boolean;
  warning: boolean;
  daily: { used: number; remaining: number; resetAt: string };
  monthly: { used: number; remaining: number; resetAt: string };
}

export interface ConsumeQuotaResult extends QuotaReport {
  allowed: boolean;
}

function buildReport(counter: QuotaCounter, limits?: { per_day?: number; per_month?: number }): QuotaReport {
  const dailyCap = limits?.per_day ?? Infinity;
  const monthlyCap = limits?.per_month ?? Infinity;

  const dailyUsed = counter.daily.count;
  const monthlyUsed = counter.monthly.count;

  const dailyPct = dailyUsed / dailyCap;
  const monthlyPct = monthlyUsed / monthlyCap;

  return {
    exhausted: dailyUsed >= dailyCap || monthlyUsed >= monthlyCap,
    warning: dailyPct >= 0.8 || monthlyPct >= 0.8,
    daily: {
      used: dailyUsed,
      remaining: dailyCap < Infinity ? dailyCap - dailyUsed : Infinity,
      resetAt: counter.daily.resetAt,
    },
    monthly: {
      used: monthlyUsed,
      remaining: monthlyCap < Infinity ? monthlyCap - monthlyUsed : Infinity,
      resetAt: counter.monthly.resetAt,
    },
  };
}

function mutateCounters(
  slug: string,
  limits: { per_day?: number; per_month?: number } | undefined,
  mode: "increment" | "consume",
): { report: QuotaReport; allowed: boolean } {
  return withLock(() => {
    const state = readStateFromDisk();
    const now = Date.now();
    const counter = getOrCreateCounterIn(state, slug, now);
    const before = buildReport(counter, limits);
    if (mode === "consume" && before.exhausted) {
      quotaState = state;
      return { report: before, allowed: false };
    }
    counter.daily.count++;
    counter.monthly.count++;
    writeStateToDisk(state);
    quotaState = state;
    const after = buildReport(counter, limits);
    return { report: after, allowed: true };
  });
}

export function increment(slug: string, limits?: {
  per_day?: number;
  per_month?: number;
}): QuotaReport {
  return mutateCounters(slug, limits, "increment").report;
}

/**
 * Atomically reserve one attempt against the daily/monthly caps under the
 * shared file lock. Returns `allowed: false` without incrementing when the
 * provider is already exhausted; otherwise the counters include this attempt.
 */
export function consumeQuota(
  slug: string,
  limits?: { per_day?: number; per_month?: number },
): ConsumeQuotaResult {
  const result = mutateCounters(slug, limits, "consume");
  if (!result.allowed) {
    return { ...result.report, allowed: false };
  }
  return { ...result.report, exhausted: false, allowed: true };
}

export function checkQuota(
  slug: string,
  limits?: { per_day?: number; per_month?: number }
): QuotaReport {
  const counter = getOrCreateCounter(slug);
  return buildReport(counter, limits);
}

export function getQuotaStatePath(): string {
  return resolveQuotaPath();
}
