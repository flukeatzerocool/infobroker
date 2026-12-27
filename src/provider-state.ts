// @implements REQ-030 REQ-033 REQ-038 REQ-038a
// Shared, cross-process provider runtime store: cooldowns, open counts,
// failure streaks, last-call timestamps, and half-open probe leases live in a
// small SQLite database under the owner-only state directory. A failure to
// open the store falls back to an in-memory map with an audit record so the
// server keeps serving.
import { chmodSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveStateDir } from "./config-diagnostics.js";
import { audit } from "./audit-log.js";
import { sanitizeErrorMessage } from "./lib/sanitize-error.js";

export interface ProviderRuntimeRow {
  provider: string;
  last_call_ms: number;
  minute_window_start_ms: number;
  minute_count: number;
  cooldown_until_ms: number;
  cooldown_class: string | null;
  circuit_opens: number;
  failure_streak: number;
  last_error_class: string | null;
  half_open_lease_until_ms: number | null;
  in_flight: number;
  in_flight_updated_ms: number;
}

const HALF_OPEN_LEASE_MS = 30_000;

let db: DatabaseSync | null = null;
let mode: "uninitialized" | "sqlite" | "memory" = "uninitialized";
let openedPath: string | null = null;
const memoryRows = new Map<string, ProviderRuntimeRow>();

function statePath(): string {
  return process.env["INFOBROKER_PROVIDER_STATE"] || join(resolveStateDir(), "provider-state.sqlite");
}

function defaultRow(provider: string): ProviderRuntimeRow {
  return {
    provider,
    last_call_ms: 0,
    minute_window_start_ms: 0,
    minute_count: 0,
    cooldown_until_ms: 0,
    cooldown_class: null,
    circuit_opens: 0,
    failure_streak: 0,
    last_error_class: null,
    half_open_lease_until_ms: null,
    in_flight: 0,
    in_flight_updated_ms: 0,
  };
}

function openSqlite(path: string): DatabaseSync {
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (typeof process.getuid === "function") {
    const st = statSync(dir);
    if (st.uid !== process.getuid()) {
      throw new Error(`provider state directory ${dir} is not owned by this user`);
    }
  }
  try {
    chmodSync(dir, 0o700);
  } catch {
    // best effort on filesystems that do not support POSIX modes
  }
  const connection = new DatabaseSync(path);
  connection.exec("PRAGMA journal_mode = WAL");
  connection.exec("PRAGMA busy_timeout = 2000");
  connection.exec(`CREATE TABLE IF NOT EXISTS provider_runtime (
    provider TEXT PRIMARY KEY,
    last_call_ms INTEGER NOT NULL DEFAULT 0,
    minute_window_start_ms INTEGER NOT NULL DEFAULT 0,
    minute_count INTEGER NOT NULL DEFAULT 0,
    cooldown_until_ms INTEGER NOT NULL DEFAULT 0,
    cooldown_class TEXT,
    circuit_opens INTEGER NOT NULL DEFAULT 0,
    failure_streak INTEGER NOT NULL DEFAULT 0,
    last_error_class TEXT,
    half_open_lease_until_ms INTEGER,
    in_flight INTEGER NOT NULL DEFAULT 0,
    in_flight_updated_ms INTEGER NOT NULL DEFAULT 0
  )`);
  try {
    chmodSync(path, 0o600);
  } catch {
    // best effort
  }
  return connection;
}

function ensureStore(): void {
  const path = statePath();
  if (mode !== "uninitialized" && openedPath === path) return;
  if (db) {
    try {
      db.close();
    } catch {
      // closing an already-closed handle is harmless
    }
    db = null;
  }
  memoryRows.clear();
  openedPath = path;
  try {
    db = openSqlite(path);
    mode = "sqlite";
  } catch (error) {
    mode = "memory";
    db = null;
    audit("provider_state_fallback", error instanceof Error ? error.message : String(error));
  }
}

function readRow(provider: string): ProviderRuntimeRow {
  ensureStore();
  if (mode === "sqlite" && db) {
    try {
      const row = db.prepare("SELECT * FROM provider_runtime WHERE provider = ?").get(provider) as
        | ProviderRuntimeRow
        | undefined;
      return row ? { ...row } : defaultRow(provider);
    } catch (error) {
      audit("provider_state_read_failed", error instanceof Error ? error.message : String(error));
      mode = "memory";
      db = null;
    }
  }
  return { ...(memoryRows.get(provider) ?? defaultRow(provider)) };
}

function writeRow(row: ProviderRuntimeRow): void {
  ensureStore();
  if (mode === "sqlite" && db) {
    db.prepare(`INSERT INTO provider_runtime (
      provider, last_call_ms, minute_window_start_ms, minute_count,
      cooldown_until_ms, cooldown_class, circuit_opens, failure_streak,
      last_error_class, half_open_lease_until_ms, in_flight, in_flight_updated_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider) DO UPDATE SET
      last_call_ms = excluded.last_call_ms,
      minute_window_start_ms = excluded.minute_window_start_ms,
      minute_count = excluded.minute_count,
      cooldown_until_ms = excluded.cooldown_until_ms,
      cooldown_class = excluded.cooldown_class,
      circuit_opens = excluded.circuit_opens,
      failure_streak = excluded.failure_streak,
      last_error_class = excluded.last_error_class,
      half_open_lease_until_ms = excluded.half_open_lease_until_ms,
      in_flight = excluded.in_flight,
      in_flight_updated_ms = excluded.in_flight_updated_ms`).run(
      row.provider, row.last_call_ms, row.minute_window_start_ms, row.minute_count,
      row.cooldown_until_ms, row.cooldown_class, row.circuit_opens, row.failure_streak,
      row.last_error_class, row.half_open_lease_until_ms, row.in_flight, row.in_flight_updated_ms,
    );
    return;
  }
  memoryRows.set(row.provider, { ...row });
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function isBusyError(error: unknown): boolean {
  const candidate = (error ?? {}) as { code?: unknown; errcode?: unknown };
  const code = String(candidate.code ?? "");
  const errcode = String(candidate.errcode ?? "");
  const message = errorText(error);
  return (
    code === "SQLITE_BUSY" ||
    code === "SQLITE_LOCKED" ||
    errcode === "SQLITE_BUSY" ||
    errcode === "SQLITE_LOCKED" ||
    /SQLITE_BUSY|SQLITE_LOCKED|database (?:table )?is locked|database is busy/i.test(message)
  );
}

function isSqliteStoreError(error: unknown): boolean {
  if (isBusyError(error)) return true;
  const candidate = (error ?? {}) as { code?: unknown; errcode?: unknown };
  const codes = `${String(candidate.code ?? "")} ${String(candidate.errcode ?? "")}`;
  return /SQLITE/i.test(codes) || /database|constraint|readonly|disk i\/o/i.test(errorText(error));
}

function transaction<T>(fn: () => T): T {
  ensureStore();
  if (mode === "sqlite" && db) {
    const backoffs = [25, 50];
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      const handle = db;
      if (!handle || mode !== "sqlite") break;
      let began = false;
      try {
        handle.exec("BEGIN IMMEDIATE");
        began = true;
        const result = fn();
        if (!db || mode !== "sqlite") return result;
        db.exec("COMMIT");
        return result;
      } catch (error) {
        lastError = error;
        if (began) {
          try {
            handle.exec("ROLLBACK");
          } catch {
            // rollback after a failed statement is not an error worth masking
          }
        }
        if (isBusyError(error)) {
          if (attempt < backoffs.length) {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, backoffs[attempt]!);
            continue;
          }
          break;
        }
        if (isSqliteStoreError(error)) break;
        throw error;
      }
    }
    if (lastError !== undefined && (isBusyError(lastError) || isSqliteStoreError(lastError))) {
      const message = sanitizeErrorMessage(errorText(lastError));
      if (db) {
        try {
          db.close();
        } catch {
          // closing a handle that failed mid-transaction is best effort
        }
        db = null;
      }
      mode = "memory";
      audit("provider_state_fallback", message);
      return fn();
    }
  }
  return fn();
}

export function getProviderRuntime(provider: string): ProviderRuntimeRow {
  return readRow(provider);
}

/** Store one failed-attempt streak increment; returns the new shared count. */
export function bumpFailureStreakShared(provider: string): number {
  return transaction(() => {
    const row = readRow(provider);
    row.failure_streak += 1;
    writeRow(row);
    return row.failure_streak;
  });
}

export function getFailureStreakShared(provider: string): number {
  return readRow(provider).failure_streak;
}

export function resetFailureStreakShared(provider: string): void {
  transaction(() => {
    const row = readRow(provider);
    if (row.failure_streak === 0) return;
    row.failure_streak = 0;
    writeRow(row);
  });
}

/**
 * Atomically open a circuit if it is not already open at `now`. Returns true
 * when this call opened it. While open, concurrent reports coalesce and do
 * not increment the escalation count or shorten the window.
 */
export function openProviderCircuit(
  provider: string,
  openUntilMs: number,
  now: number,
  errorClass?: string,
): boolean {
  return transaction(() => {
    const row = readRow(provider);
    if (now < row.cooldown_until_ms) return false;
    row.cooldown_until_ms = openUntilMs;
    if (errorClass !== undefined) row.cooldown_class = errorClass;
    row.circuit_opens += 1;
    row.half_open_lease_until_ms = null;
    writeRow(row);
    return true;
  });
}

export function sharedCircuitState(provider: string, now: number): "closed" | "open" | "half-open" {
  const row = readRow(provider);
  if (now < row.cooldown_until_ms) return "open";
  return row.circuit_opens > 0 ? "half-open" : "closed";
}

export function sharedInCooldown(provider: string, now: number): boolean {
  return now < readRow(provider).cooldown_until_ms;
}

export function sharedCooldownRemainingMs(provider: string, now: number): number {
  return Math.max(0, readRow(provider).cooldown_until_ms - now);
}

export function sharedCircuitOpenCount(provider: string): number {
  return readRow(provider).circuit_opens;
}

export function sharedMarkCircuitSuccess(provider: string): void {
  transaction(() => {
    const row = readRow(provider);
    const cleared: ProviderRuntimeRow = {
      ...defaultRow(provider),
      last_call_ms: row.last_call_ms,
      minute_window_start_ms: row.minute_window_start_ms,
      minute_count: row.minute_count,
      in_flight: row.in_flight,
      in_flight_updated_ms: row.in_flight_updated_ms,
    };
    writeRow(cleared);
  });
}

export function sharedResetCircuit(provider?: string): void {
  ensureStore();
  if (provider === undefined) {
    if (mode === "sqlite" && db) {
      try {
        db.exec("DELETE FROM provider_runtime");
        return;
      } catch (error) {
        audit("provider_state_reset_failed", error instanceof Error ? error.message : String(error));
        mode = "memory";
        db = null;
      }
    }
    memoryRows.clear();
    return;
  }
  transaction(() => {
    const row = readRow(provider);
    writeRow({
      ...defaultRow(provider),
      last_call_ms: row.last_call_ms,
      minute_window_start_ms: row.minute_window_start_ms,
      minute_count: row.minute_count,
      last_error_class: row.last_error_class,
    });
  });
}

export function sharedActiveCooldowns(now: number): Array<{ provider: string; remaining_ms: number; state: "open" }> {
  ensureStore();
  let rows: ProviderRuntimeRow[] = [];
  if (mode === "sqlite" && db) {
    try {
      rows = db.prepare("SELECT * FROM provider_runtime WHERE cooldown_until_ms > ?").all(now) as unknown as ProviderRuntimeRow[];
    } catch (error) {
      audit("provider_state_query_failed", error instanceof Error ? error.message : String(error));
      mode = "memory";
      db = null;
    }
  }
  if (!rows.length) {
    rows = [...memoryRows.values()].filter((row) => row.cooldown_until_ms > now);
  }
  return rows
    .map((row) => ({ provider: row.provider, remaining_ms: Math.max(0, row.cooldown_until_ms - now), state: "open" as const }))
    .sort((a, b) => b.remaining_ms - a.remaining_ms || a.provider.localeCompare(b.provider));
}

/**
 * Claim the single half-open probe lease. A live lease held by another caller
 * (or process) refuses the claim; once the 30-second TTL expires, the claim is
 * reclaimable.
 */
export function claimHalfOpenLease(
  provider: string,
  now: number,
  ttlMs: number = HALF_OPEN_LEASE_MS,
): boolean {
  return transaction(() => {
    const row = readRow(provider);
    if (now < row.cooldown_until_ms) return false;
    if (row.circuit_opens === 0) return false;
    if (row.half_open_lease_until_ms !== null && row.half_open_lease_until_ms > now) return false;
    row.half_open_lease_until_ms = now + ttlMs;
    writeRow(row);
    return true;
  });
}

export function clearHalfOpenLease(provider: string): void {
  transaction(() => {
    const row = readRow(provider);
    if (row.half_open_lease_until_ms === null) return;
    row.half_open_lease_until_ms = null;
    writeRow(row);
  });
}

export function providerStateMode(): "sqlite" | "memory" {
  ensureStore();
  return mode === "memory" ? "memory" : "sqlite";
}

export function providerStatePath(): string {
  return statePath();
}

/** Test seam: reset the store and re-open at the current environment path. */
export function resetProviderStateForTests(): void {
  if (db) {
    try {
      db.close();
    } catch {
      // already closed
    }
  }
  db = null;
  mode = "uninitialized";
  openedPath = null;
  memoryRows.clear();
}

export interface SharedRateReservation {
  acquired: boolean;
  waitMs: number;
  lastCallMs: number;
  minuteWindowStartMs: number;
}

/**
 * Reserve one shared pacing slot under a 1-second minimum interval and an
 * optional per-minute fixed window. Returns `acquired: false` with the wait
 * needed before retrying; the caller sleeps and retries atomically.
 */
export function reserveSharedRate(
  provider: string,
  now: number,
  options: { perSecond?: number; perMinute?: number },
): SharedRateReservation {
  return transaction(() => {
    const row = readRow(provider);
    const perMinute = options.perMinute ?? 0;
    if (perMinute > 0) {
      if (row.minute_window_start_ms === 0 || now - row.minute_window_start_ms >= 60_000) {
        row.minute_window_start_ms = now;
        row.minute_count = 0;
      }
      if (row.minute_count >= perMinute) {
        return {
          acquired: false,
          waitMs: Math.max(1, 60_000 - (now - row.minute_window_start_ms)),
          lastCallMs: row.last_call_ms,
          minuteWindowStartMs: row.minute_window_start_ms,
        };
      }
    }
    const perSecond = options.perSecond ?? 0;
    if (perSecond > 0 && row.last_call_ms > 0) {
      const minInterval = 1000 / perSecond;
      const waitMs = row.last_call_ms + minInterval - now;
      if (waitMs > 0) {
        return {
          acquired: false,
          waitMs,
          lastCallMs: row.last_call_ms,
          minuteWindowStartMs: row.minute_window_start_ms,
        };
      }
    }
    const previousLastCall = row.last_call_ms;
    row.last_call_ms = now;
    if (perMinute > 0) row.minute_count += 1;
    writeRow(row);
    return {
      acquired: true,
      waitMs: 0,
      lastCallMs: previousLastCall,
      minuteWindowStartMs: row.minute_window_start_ms,
    };
  });
}

export function acquireConcurrencySlot(
  provider: string,
  now: number,
  maxConcurrency: number,
  ttlMs: number = 30_000,
): boolean {
  return transaction(() => {
    const row = readRow(provider);
    if (row.in_flight > 0 && now - row.in_flight_updated_ms > ttlMs) {
      row.in_flight = 0;
    }
    if (row.in_flight >= maxConcurrency) return false;
    row.in_flight += 1;
    row.in_flight_updated_ms = now;
    writeRow(row);
    return true;
  });
}

export function releaseConcurrencySlot(provider: string, now: number): void {
  transaction(() => {
    const row = readRow(provider);
    row.in_flight = Math.max(0, row.in_flight - 1);
    row.in_flight_updated_ms = now;
    writeRow(row);
  });
}
