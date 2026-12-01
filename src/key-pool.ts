// @implements REQ-104
// Persistent credential-pool rotation for keyed providers. A provider may be
// given an ordered pool of credentials through the environment
// (`INFOBROKER_<PROVIDER>_API_KEYS`, comma/whitespace separated) as well as the
// single-key variable of REQ-011. Each call takes the next available key;
// rejected keys are disabled for the session and rate-limited keys cool down
// individually. Selection state persists across restarts, keyed by a hash so
// no credential material is ever written to disk or surfaced.
import { randomBytes } from "node:crypto";
import {
  readFileSync,
  writeSync,
  existsSync,
  mkdirSync,
  chmodSync,
  statSync,
  renameSync,
  openSync,
  closeSync,
  fsyncSync,
} from "node:fs";
import { join, dirname, basename } from "node:path";
import { tmpdir } from "node:os";
import { audit } from "./audit-log.js";

interface KeyState {
  disabled?: boolean;
  cooldownUntil?: number;
  /** REQ-104: escalation count for the bench ladder; cleared on success. */
  strikes?: number;
}

export type KeyPoolStrategy = "round_robin" | "sticky" | "drain";

/** REQ-104: per-class escalating benches, in milliseconds. */
export const RATE_LIMIT_BENCH_MS = [60_000, 300_000, 900_000];
export const AUTH_BENCH_MS = [1_800_000, 21_600_000, 86_400_000];

interface PoolState {
  cursor: number;
  keys: Record<string, KeyState>;
}

export const DEFAULT_KEY_COOLDOWN_MS = 30_000;

let state: PoolState | null = null;
let statePath: string | null = null;

function resolveStatePath(): string {
  if (!statePath) {
    statePath = process.env["INFOBROKER_KEYPOOL_STATE"] || join(tmpdir(), "infobroker", "key-pool.json");
  }
  return statePath;
}

// REQ-100: the state directory is owner-only, and the server refuses to
// operate on a directory it does not own (mirrors quota.ts).
function ensureStateDir(dir: string): void {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } else {
    try {
      chmodSync(dir, 0o700);
    } catch {
      // best effort — a pre-existing directory may be owned by another user
    }
  }
  if (typeof process.getuid === "function") {
    const st = statSync(dir);
    if (st.uid !== process.getuid()) {
      throw new Error(`Refusing to use key-pool state directory "${dir}" — not owned by this user`);
    }
  }
}

// REQ-100: parsed state is validated structurally and by numeric bounds before
// use; invalid state is discarded and reset rather than trusted.
function sanitizePoolState(raw: unknown): PoolState {
  const out: PoolState = { cursor: 0, keys: {} };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const r = raw as Record<string, unknown>;
  if (typeof r.cursor === "number" && Number.isInteger(r.cursor) && r.cursor >= 0) {
    out.cursor = r.cursor;
  }
  const keys = r.keys;
  if (keys && typeof keys === "object" && !Array.isArray(keys)) {
    for (const [id, value] of Object.entries(keys as Record<string, unknown>)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const v = value as Record<string, unknown>;
      const entry: KeyState = {};
      if (v.disabled === true) entry.disabled = true;
      if (typeof v.cooldownUntil === "number" && Number.isFinite(v.cooldownUntil)) {
        entry.cooldownUntil = v.cooldownUntil;
      }
      if (typeof v.strikes === "number" && Number.isInteger(v.strikes) && v.strikes >= 0) {
        entry.strikes = v.strikes;
      }
      if (Object.keys(entry).length > 0) out.keys[id] = entry;
    }
  }
  return out;
}

// REQ-100: reading is refused too, not only writing. The directory is not
// created on the read path — a missing directory means "no state yet".
function assertOwnedDir(dir: string): void {
  if (!existsSync(dir)) return;
  if (typeof process.getuid === "function") {
    const st = statSync(dir);
    if (st.uid !== process.getuid()) {
      throw new Error(`Refusing to use key-pool state directory "${dir}" — not owned by this user`);
    }
  }
}

function loadState(): PoolState {
  if (state) return state;
  try {
    assertOwnedDir(dirname(resolveStatePath()));
  } catch (e) {
    audit("key_pool_state_read_refused", e instanceof Error ? e.message : String(e));
    state = { cursor: 0, keys: {} };
    return state;
  }
  try {
    const raw = JSON.parse(readFileSync(resolveStatePath(), "utf-8")) as unknown;
    const cleaned = sanitizePoolState(raw);
    if (JSON.stringify(cleaned) !== JSON.stringify(raw)) {
      audit("key_pool_state_reset", "persisted key-pool state failed validation and was reset");
    }
    state = cleaned;
  } catch {
    state = { cursor: 0, keys: {} };
  }
  return state;
}

function saveState(): void {
  if (!state) return;
  const p = resolveStatePath();
  try {
    const dir = dirname(p);
    ensureStateDir(dir);
    const tmp = join(dir, `.${basename(p)}.tmp-${randomBytes(6).toString("hex")}`);
    const fd = openSync(tmp, "w", 0o600);
    try {
      writeSync(fd, JSON.stringify(state));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, p);
  } catch (e) {
    // Persistence is best-effort; rotation still works in memory. A refusal to
    // use the state directory is recorded so the operator can see it.
    audit("key_pool_state_write_refused", e instanceof Error ? e.message : String(e));
  }
}

// A stable, non-reversible identifier for a credential, so persisted state
// never contains key material (REQ-011, REQ-104).
function keyId(key: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

function scopedId(slug: string, key: string): string {
  return keyId(`${slug}:${key}`);
}

export function envNames(slug: string): { many: string; single: string } {
  const upper = slug.toUpperCase();
  return { many: `INFOBROKER_${upper}_API_KEYS`, single: `INFOBROKER_${upper}_API_KEY` };
}

/**
 * The pool variable for a declared credential variable (REQ-104). REQ-104's
 * documented convention is the plural of the single-key name; a provider that
 * declares a custom `auth_env` (the generic_http tier) gets a `_POOL` suffix
 * instead, because its variable is not the slug-derived `_API_KEY` shape.
 */
export function poolEnvName(envName: string): string {
  return envName.endsWith("_API_KEY") ? `${envName}S` : `${envName}_POOL`;
}

function splitKeys(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(/[\s,]+/)
    .map((k) => k.trim())
    .filter((k) => k.length > 0);
}

/** Credentials for a declared credential variable: the pool first, then the single key. */
export function poolKeysForEnv(envName: string): string[] {
  const multi = splitKeys(process.env[poolEnvName(envName)]);
  if (multi.length > 0) return multi;
  const one = process.env[envName];
  return one && one.length > 0 ? [one] : [];
}

export function poolKeys(slug: string): string[] {
  return poolKeysForEnv(envNames(slug).single);
}

function available(id: string, now: number): boolean {
  const s = state!.keys[id];
  if (!s) return true;
  if (s.disabled) return false;
  if (s.cooldownUntil && s.cooldownUntil > now) return false;
  return true;
}

/** REQ-104: the configured rotation strategy; round_robin is the default. */
export function keyPoolStrategy(): KeyPoolStrategy {
  const raw = (process.env["INFOBROKER_KEY_POOL_STRATEGY"] ?? "").trim().toLowerCase();
  return raw === "sticky" || raw === "drain" ? raw : "round_robin";
}

function benchFrom(ladder: number[], strikes: number): number {
  return ladder[Math.min(Math.max(0, strikes), ladder.length - 1)] ?? ladder[ladder.length - 1] ?? 0;
}

// Next usable credential, or undefined when the pool is empty or every
// credential is disabled/cooling down. A single-key provider behaves exactly
// as before. `round_robin` advances every call, `sticky` holds the current key
// until it becomes unavailable, and `drain` moves on only when it must.
export function resolveApiKeyForEnv(
  envName: string,
  scope: string,
  now: number = Date.now(),
): string | undefined {
  const keys = poolKeysForEnv(envName);
  if (keys.length === 0) return undefined;
  const s = loadState();
  const strategy = keyPoolStrategy();
  for (let offset = 0; offset < keys.length; offset++) {
    const idx = (s.cursor + offset) % keys.length;
    const id = scopedId(scope, keys[idx]);
    if (available(id, now)) {
      const advance = strategy === "round_robin" || offset > 0;
      s.cursor = advance ? (idx + 1) % keys.length : idx;
      saveState();
      return keys[idx];
    }
  }
  return undefined;
}

export function resolveApiKey(slug: string, now: number = Date.now()): string | undefined {
  return resolveApiKeyForEnv(envNames(slug).single, slug, now);
}

/**
 * Whether any credential of a declared variable is usable right now (REQ-104).
 * A predicate: it never advances the round-robin cursor nor writes state, so a
 * dispatch or eligibility check cannot spend a credential.
 */
export function hasUsableKeyForEnv(envName: string, scope: string, now: number = Date.now()): boolean {
  const keys = poolKeysForEnv(envName);
  if (keys.length === 0) return false;
  loadState();
  return keys.some((key) => available(scopedId(scope, key), now));
}

export function hasUsableKey(slug: string, now: number = Date.now()): boolean {
  return hasUsableKeyForEnv(envNames(slug).single, slug, now);
}

export function markKeyRejected(slug: string, key: string): void {
  const s = loadState();
  s.keys[scopedId(slug, key)] = { ...s.keys[scopedId(slug, key)], disabled: true };
  saveState();
}

export function markKeyRateLimited(slug: string, key: string, durationMs?: number): void {
  const s = loadState();
  const id = scopedId(slug, key);
  const prior = s.keys[id] ?? {};
  const strikes = prior.strikes ?? 0;
  // REQ-104: an explicit duration (for example Retry-After) wins; otherwise
  // the key escalates 1/5/15 minutes as it is rate-limited again.
  const bench = durationMs ?? benchFrom(RATE_LIMIT_BENCH_MS, strikes);
  if (bench <= 0) return;
  s.keys[id] = { ...prior, cooldownUntil: Date.now() + bench, strikes: strikes + 1 };
  saveState();
}

/** REQ-104: a successful use clears the key's escalation. */
export function markKeySuccess(slug: string, key: string): void {
  const s = loadState();
  const id = scopedId(slug, key);
  if (!s.keys[id]) return;
  delete s.keys[id].strikes;
  delete s.keys[id].cooldownUntil;
  saveState();
}

// Apply a provider response status to the pool: 401/403 disables the key for
// the session, 429 cools it down. Other statuses are left to the retry policy.
export function noteAuthStatus(slug: string, key: string, status: number, cooldownMs?: number): void {
  if (status === 401 || status === 403) {
    // REQ-104: an auth failure benches the key 30 min / 6 h / 24 h rather than
    // discarding it; a rotated key can be a transient permission issue.
    const s = loadState();
    const id = scopedId(slug, key);
    const strikes = s.keys[id]?.strikes ?? 0;
    s.keys[id] = { ...s.keys[id], cooldownUntil: Date.now() + benchFrom(AUTH_BENCH_MS, strikes), strikes: strikes + 1 };
    saveState();
  } else if (status === 429) markKeyRateLimited(slug, key, cooldownMs);
}

export function keyPoolStatus(slug: string, now: number = Date.now()): Array<{ index: number; available: boolean; reason?: string; masked?: string; strikes?: number }> {
  const keys = poolKeys(slug);
  if (keys.length === 0) return [];
  const s = loadState();
  return keys.map((key, index) => {
    const st = s.keys[scopedId(slug, key)];
    // REQ-104: a masked identifier, never the credential itself.
    const mask = key.length <= 4 ? "*".repeat(key.length) : `${key.slice(0, 2)}…${key.slice(-2)}`;
    if (!st) return { index, available: true, masked: mask };
    if (st.disabled) return { index, available: false, reason: "rejected", masked: mask };
    if (st.cooldownUntil && st.cooldownUntil > now) {
      return { index, available: false, reason: "cooldown", masked: mask, strikes: st.strikes ?? 0 };
    }
    return { index, available: true, masked: mask };
  });
}

// Test/ops helper: drop in-memory state (does not touch the persisted file).
export function resetKeyPoolStateForTests(): void {
  state = { cursor: 0, keys: {} };
  statePath = null;
}
