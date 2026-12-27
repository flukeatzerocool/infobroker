// @implements REQ-010 REQ-011 REQ-013 REQ-014 REQ-015 REQ-026a REQ-037 REQ-040 REQ-042 REQ-043 REQ-067 REQ-074 REQ-084 REQ-105 REQ-113 REQ-142 REQ-142a REQ-144 REQ-145 REQ-146
import { readFileSync, existsSync, copyFileSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import type { Config, ProviderConfig } from "./types.js";
import { configureAllProviders } from "./rate-limiter.js";
import {
  detectConfigDrift,
  applyConfigMigrations,
  type ConfigDrift,
} from "./config-migrations.js";
import { atomicWriteFile, backupBytes } from "./lib/atomic-write.js";
import { hasUsableKeyForEnv, poolKeysForEnv } from "./key-pool.js";
import { configureCircuit } from "./cooldown.js";
import { DEFAULT_CIRCUIT_POLICY } from "./circuit-policy.js";
import { isPlainObject, validateConfig } from "./config-validation.js";
import { conservativeFallbackLayer } from "./config-safety.js";
import {
  observeShippedConfig,
  effectiveOverrideReport,
  type ShippedConfigChanges,
  type EffectiveOverrideReport,
} from "./config-diagnostics.js";
import {
  resolveConfiguredPaths,
  resolveConfiguredSettingPath,
  validateConfiguredPaths,
  type ConfiguredPathsReport,
} from "./config-paths.js";

export { validateConfig };

let configPath: string;
let cachedConfig: Config | null = null;
// The parsed user configuration layer and the shipped top-level key set, kept
// so REQ-105 drift detection can run without re-reading the files.
let userConfigLayer: Record<string, unknown> | null = null;
let shippedTopLevel: string[] = [];

/** REQ-113: why startup fell back to shipped defaults. */
export interface StartupConfigIssue {
  code: "invalid_user_json" | "invalid_merged_user_layer" | "auto_migration_invalid" | "auto_migration_failed";
  message: string;
  remediation: string;
  /** REQ-145: safety keys preserved from a broken user layer on fallback. */
  preserved_safety_keys?: string[];
}

/** REQ-105: the migration applied automatically at startup, if any. */
export interface StartupMigration {
  changes: string[];
  backup: string | null;
  path: string;
}

let startupConfigIssue: StartupConfigIssue | null = null;
let startupMigration: StartupMigration | null = null;
let shippedConfigChanges: ShippedConfigChanges = { changedPaths: [], maskedChanges: [], entries: [] };
let configArrayReplacements: string[] = [];
let retainedShippedConfig: Config | null = null;
let retainedUserConfigLayer: Record<string, unknown> | null = null;
let configuredPathsReport: ConfiguredPathsReport = { paths: {}, issues: [] };

export function getStartupConfigIssue(): StartupConfigIssue | null {
  return startupConfigIssue;
}

export function getStartupMigration(): StartupMigration | null {
  return startupMigration;
}

/** REQ-142: shipped-default changes observed at the last effective load. */
export function getShippedConfigChanges(): ShippedConfigChanges {
  return shippedConfigChanges;
}

/** REQ-142a: array-replacement paths collected from the last effective load. */
export function getConfigArrayReplacements(): string[] {
  return [...new Set(configArrayReplacements)];
}

/** REQ-142a: effective override report for the last effective load. */
export function getEffectiveOverrideReport(): EffectiveOverrideReport {
  const merged = cachedConfig ?? getConfig();
  return effectiveOverrideReport(
    merged,
    retainedShippedConfig,
    retainedUserConfigLayer,
    shippedConfigChanges.changedPaths
  );
}

/** REQ-144: resolved configured paths and read-only path issues from the last load. */
export function getConfiguredPathsReport(): ConfiguredPathsReport {
  return configuredPathsReport;
}

/** REQ-144: resolve one configured setting using its owning file's directory. */
export function resolveConfiguredPath(settingPath: string, value: string): string {
  return resolveConfiguredSettingPath(settingPath, value, {
    configPath: getConfigPath(),
    userConfigPath: getUserConfigPath(),
    installRoot: packageRoot(),
    userLayer: userConfigLayer,
  });
}

function packageRoot(): string {
  // Resolves to the repository root when running src/ under tsx and to the
  // installed package root when running the compiled dist/ entry point.
  return join(import.meta.dirname, "..");
}

function userConfigDir(): string {
  if (process.platform === "win32") {
    return process.env["APPDATA"] || join(homedir(), "AppData", "Roaming");
  }
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support");
  }
  return process.env["XDG_CONFIG_HOME"] || join(homedir(), ".config");
}

export function getConfigPath(): string {
  if (!configPath) {
    configPath = process.env["INFOBROKER_CONFIG"] || join(packageRoot(), "config.json");
  }
  return configPath;
}

export function getUserConfigPath(): string | undefined {
  const explicit = process.env["INFOBROKER_CONFIG_LOCAL"];
  if (explicit) return explicit;
  // Preserve an existing clone-side layer so upgrades do not silently ignore it.
  const legacy = join(dirname(getConfigPath()), "config.local.json");
  if (existsSync(legacy)) return legacy;
  return join(userConfigDir(), "infobroker", "config.local.json");
}

interface MergeOptions {
  path?: string;
  onArrayReplace?: (path: string) => void;
}

// Deep-merge a user object over a shipped default object. Leaf values in the
// user layer replace the shipped values; arrays are replaced wholesale.
function mergeLayer<T>(base: T, overlay: unknown, options: MergeOptions = {}): T {
  if (!isPlainObject(base) || !isPlainObject(overlay)) {
    return (overlay === undefined ? base : overlay) as T;
  }
  const prefix = options.path ?? "";
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(overlay)) {
    if (value === undefined) continue;
    const fullPath = prefix ? `${prefix}.${key}` : key;
    if (isPlainObject(value) && isPlainObject(out[key])) {
      out[key] = mergeLayer(out[key], value, { ...options, path: fullPath });
    } else if (Array.isArray(value) && Array.isArray(out[key])) {
      // Arrays are replaced wholesale (per REQ-010/DECISIONS.md). Warn when a
      // user overlay replaces a non-empty shipped array so the takeover is not
      // silent — an update to the shipped array will not reach this key.
      if (!sameArray(out[key], value)) {
        if (out[key].length > 0) {
          console.warn(
            `[infobroker] config overlay replaces shipped array "${fullPath}" wholesale (shipped ${out[key].length} → user ${value.length}). Updates to the shipped default for this key will not apply.`
          );
        }
        options.onArrayReplace?.(fullPath);
      }
      out[key] = value;
    } else {
      out[key] = value;
    }
  }
  return out as T;
}

function sameArray(a: unknown[], b: unknown[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}

function readJson(path: string): unknown {
  if (!existsSync(path)) {
    throw new Error(`Config file not found: ${path}`);
  }
  return JSON.parse(readFileSync(path, "utf-8"));
}

/**
 * Read the user layer once and keep the exact bytes (REQ-040, REQ-105).
 * A malformed file throws: a caller must never write over a layer it could not
 * read. A non-object document is reported as "no layer", matching load.
 */
function readUserLayerFile(userPath: string): { bytes: Buffer; layer: Record<string, unknown> | null } {
  const bytes = readFileSync(userPath);
  const parsed: unknown = JSON.parse(bytes.toString("utf-8"));
  return { bytes, layer: isPlainObject(parsed) ? parsed : null };
}

function loadConfigFromDisk(recoverUserLayer = false): Config {
  configArrayReplacements = [];
  const base = readJson(getConfigPath()) as Config;
  retainedShippedConfig = structuredClone(base);
  shippedTopLevel = Object.keys(base as unknown as Record<string, unknown>);
  startupConfigIssue = null;
  startupMigration = null;
  const userPath = getUserConfigPath();
  let rawUser: unknown = null;
  let rawUserBytes: Buffer | null = null;
  if (userPath && existsSync(userPath)) {
    try {
      rawUserBytes = readFileSync(userPath);
      rawUser = JSON.parse(rawUserBytes.toString("utf-8"));
    } catch (e) {
      if (!recoverUserLayer) throw e;
      startupConfigIssue = {
        code: "invalid_user_json",
        message: `User configuration layer could not be parsed: ${e instanceof Error ? e.message : String(e)}`,
        remediation: "Fix config.local.json (or INFOBROKER_CONFIG_LOCAL); the server is running on a safe fallback (shipped defaults plus any preserved stricter safety settings) and has not modified the file.",
      };
      rawUser = null;
    }
  }
  userConfigLayer = isPlainObject(rawUser) ? rawUser : null;

  // REQ-142: compare the raw shipped defaults against the stored baseline and
  // report changed leaves masked by user overrides. Non-fatal.
  try {
    shippedConfigChanges = observeShippedConfig(
      base,
      userConfigLayer,
      getConfigPath()
    );
  } catch (e) {
    console.error(
      `[infobroker] shipped-config baseline check failed: ${e instanceof Error ? e.message : String(e)}`
    );
    shippedConfigChanges = { changedPaths: [], maskedChanges: [], entries: [] };
  }

  // REQ-105: apply registered migrations at startup only when the user opted
  // in. Apply in memory first and write only after the merged result validates,
  // so an auto-migration can never replace a working layer with an invalid one.
  if (userConfigLayer && (userConfigLayer["state"] as Record<string, unknown> | undefined)?.["auto_migrate_config"] === true) {
    const applied = applyUserLayerMigrations(userConfigLayer);
    if (applied.changes.length > 0 && userPath) {
      const candidate = applyDefaults(mergeLayer(base, applied.layer));
      try {
        validateConfig(candidate);
        validateConfiguredPaths(candidate, {
          configPath: getConfigPath(),
          userConfigPath: userPath,
          installRoot: packageRoot(),
          userLayer: applied.layer,
        });
        try {
          const backup = backupBytes(rawUserBytes!, userPath);
          atomicWriteFile(userPath, Buffer.from(`${JSON.stringify(applied.layer, null, 2)}\n`, "utf-8"));
          userConfigLayer = applied.layer;
          startupMigration = { changes: applied.changes, backup, path: userPath };
        } catch (e) {
          startupConfigIssue = {
            code: "auto_migration_failed",
            message: `Automatic user-config migration could not be written: ${e instanceof Error ? e.message : String(e)}`,
            remediation: "The original config.local.json is unchanged. Check write permissions, then run reload_config with migrate=true.",
          };
        }
      } catch (e) {
        startupConfigIssue = {
          code: "auto_migration_invalid",
          message: `Automatic user-config migration would produce an invalid configuration: ${e instanceof Error ? e.message : String(e)}`,
          remediation: "The original config.local.json is unchanged. Fix the reported values, then run reload_config with migrate=true.",
        };
      }
    }
  }

  retainedUserConfigLayer = userConfigLayer ? structuredClone(userConfigLayer) : null;
  const merged = userConfigLayer
    ? mergeLayer(base, userConfigLayer, {
        onArrayReplace: (path) => configArrayReplacements.push(path),
      })
    : base;
  const result = applyDefaults(merged);
  warnOnConfigDrift();
  return result;
}

// REQ-105: report user-layer drift without modifying user state. Non-blocking —
// the server operates on the merged config regardless.
function warnOnConfigDrift(): void {
  if (!userConfigLayer) return;
  const drift = detectConfigDrift(userConfigLayer, shippedTopLevel);
  if (!drift.hasDrift) return;
  const notes: string[] = [];
  if (drift.outdatedVersion) {
    notes.push(`written for schema v${drift.declaredVersion}, current is v${drift.currentVersion}`);
  }
  for (const r of drift.renames) notes.push(`legacy key "${r.from}" → "${r.to}"`);
  for (const r of drift.removals) notes.push(`obsolete key "${r.path}" — ${r.reason}`);
  for (const d of drift.deprecated) notes.push(`deprecated "${d.path}" — use ${d.replacement}`);
  for (const u of drift.unrecognized) notes.push(`unrecognized key "${u}"`);
  for (const u of drift.nestedUnrecognized ?? []) notes.push(`unrecognized nested key "${u}"`);
  console.warn(
    `[infobroker] user config drift detected (${notes.join("; ")}). No user state was changed. ` +
      `Run reload_config with migrate=true to back up and apply registered migrations.`
  );
}

/** REQ-105: read-only drift assessment for the current user configuration layer. */
export function getUserConfigDrift(): ConfigDrift | null {
  if (!userConfigLayer) return null;
  return detectConfigDrift(userConfigLayer, shippedTopLevel);
}

/** REQ-105: pure in-memory application of registered user-layer migrations. */
export function applyUserLayerMigrations(layer: Record<string, unknown>): {
  layer: Record<string, unknown>;
  changes: string[];
} {
  const drift = detectConfigDrift(layer, shippedTopLevel);
  return applyConfigMigrations(layer, drift);
}

export interface UserLayerDiffEntry {
  path: string;
  before: unknown;
  after: unknown;
}

/** REQ-146: read-only preview of a planned user-layer update. */
export interface UserLayerPreview {
  path: string;
  changes: string[];
  diff: UserLayerDiffEntry[];
  backup: null;
  validation: "valid";
  migration_changes: string[];
  patch_changes: string[];
}

/** REQ-146: a validated, activation-preflighted update ready to commit once. */
export interface PreparedUserLayerUpdate extends Omit<UserLayerPreview, "backup"> {
  layer: Record<string, unknown>;
  previousBytes: Buffer | null;
  previousLayer: Record<string, unknown> | null;
  merged: Config;
  path: string;
  backup: string | null;
}

interface UserLayerPlan extends Omit<UserLayerPreview, "backup"> {
  layer: Record<string, unknown>;
  previousBytes: Buffer | null;
  previousLayer: Record<string, unknown> | null;
  merged: Config;
}

function flattenLeaves(value: unknown, prefix: string, out: Map<string, unknown>): void {
  if (isPlainObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      flattenLeaves(child, prefix ? `${prefix}.${key}` : key, out);
    }
    return;
  }
  if (prefix) out.set(prefix, value);
}

function diffLayers(
  before: Record<string, unknown>,
  after: Record<string, unknown>
): UserLayerDiffEntry[] {
  const beforeLeaves = new Map<string, unknown>();
  const afterLeaves = new Map<string, unknown>();
  flattenLeaves(before, "", beforeLeaves);
  flattenLeaves(after, "", afterLeaves);
  const paths = new Set<string>([...beforeLeaves.keys(), ...afterLeaves.keys()]);
  const diff: UserLayerDiffEntry[] = [];
  for (const path of [...paths].sort()) {
    const had = beforeLeaves.has(path);
    const has = afterLeaves.has(path);
    const b = beforeLeaves.get(path);
    const a = afterLeaves.get(path);
    if (had === has && JSON.stringify(b) === JSON.stringify(a)) continue;
    diff.push({ path, before: had ? b : undefined, after: has ? a : undefined });
  }
  return diff;
}

function validatePatchAgainstBase(patch: Record<string, unknown>, base: Config): void {
  const knownKeys = new Set(Object.keys(base as unknown as Record<string, unknown>));
  for (const key of Object.keys(patch)) {
    if (key !== "config_version" && !knownKeys.has(key)) {
      throw new Error(`Unknown configuration key "${key}" — the patch may only set keys the shipped schema declares`);
    }
  }
  const rejected = rejectedPatchPaths(patch);
  if (rejected.length > 0) {
    throw new Error(
      `Patch rejected: ${rejected.join(", ")} ${rejected.length === 1 ? "is" : "are"} operator-only. ` +
        `Edit ${getUserConfigPath()} directly, then call reload_config.`
    );
  }
}

function buildUserLayerPlan(options: {
  patch?: Record<string, unknown>;
  migrate?: boolean;
}): UserLayerPlan {
  const userPath = getUserConfigPath();
  if (!userPath) throw new Error("No user configuration layer path is configured");
  const base = readJson(getConfigPath()) as Config;
  const patch = options.patch && Object.keys(options.patch).length > 0 ? options.patch : undefined;
  let previousBytes: Buffer | null = null;
  let previousLayer: Record<string, unknown> | null = null;
  if (existsSync(userPath) && (patch || options.migrate)) {
    const fresh = readUserLayerFile(userPath);
    previousBytes = fresh.bytes;
    previousLayer = fresh.layer;
  }
  let layer: Record<string, unknown> = previousLayer ? JSON.parse(JSON.stringify(previousLayer)) : {};
  const migrationChanges: string[] = [];
  if (options.migrate && previousLayer) {
    const applied = applyUserLayerMigrations(previousLayer);
    layer = applied.layer;
    migrationChanges.push(...applied.changes);
  }
  const patchChanges: string[] = [];
  if (patch) {
    validatePatchAgainstBase(patch, base);
    const { patch: effectivePatch, removals } = splitNullRemovals(patch);
    layer = deleteAtPaths(mergeLayer(layer, effectivePatch), removals);
    patchChanges.push(...Object.keys(patch));
  }
  const merged = applyDefaults(mergeLayer(base, layer));
  validateConfig(merged);
  validateConfiguredPaths(merged, {
    configPath: getConfigPath(),
    userConfigPath: userPath,
    installRoot: packageRoot(),
    userLayer: layer,
  });
  const diff = diffLayers(previousLayer ?? {}, layer);
  const changes = [...migrationChanges];
  if (patchChanges.length > 0 && diff.length > 0) changes.push(`patched "${patchChanges.join(", ")}"`);
  return {
    path: userPath,
    changes,
    diff,
    validation: "valid",
    migration_changes: migrationChanges,
    patch_changes: patchChanges,
    layer,
    previousBytes,
    previousLayer,
    merged,
  };
}

/**
 * REQ-146: report planned migrations and patch changes without writing,
 * reloading, or mutating runtime providers. An empty/no-op plan returns an
 * empty change and diff list; an invalid merged result throws.
 */
export function previewUserConfigLayer(options: {
  patch?: Record<string, unknown>;
  migrate?: boolean;
}): UserLayerPreview {
  const plan = buildUserLayerPlan(options);
  return {
    path: plan.path,
    changes: plan.changes,
    diff: plan.diff,
    backup: null,
    validation: "valid",
    migration_changes: plan.migration_changes,
    patch_changes: plan.patch_changes,
  };
}

/**
 * REQ-146: validate the merged configuration and run provider-activation
 * preflight before any disk write. On failure the previously active runtime
 * provider configuration is restored and the user layer is unchanged.
 */
export function prepareUserLayerUpdate(options: {
  patch?: Record<string, unknown>;
  migrate?: boolean;
}): PreparedUserLayerUpdate {
  const plan = buildUserLayerPlan(options);
  const previousActive = cachedConfig;
  try {
    configureAllProviders(plan.merged);
  } catch (e) {
    if (previousActive) {
      try {
        configureAllProviders(previousActive);
      } catch {
        // Previous configuration was already active; best-effort restore.
      }
    }
    throw e;
  }
  return { ...plan, backup: null };
}

/** REQ-146: take one backup of the exact pre-call bytes and write once. */
export function commitUserLayerUpdate(prepared: PreparedUserLayerUpdate): {
  path: string;
  backup: string | null;
  changed: string[];
  migration_changes: string[];
} {
  let backup: string | null = null;
  try {
    backup = prepared.previousBytes ? backupBytes(prepared.previousBytes, prepared.path) : null;
    atomicWriteFile(prepared.path, Buffer.from(`${JSON.stringify(prepared.layer, null, 2)}\n`, "utf-8"));
    userConfigLayer = prepared.layer;
    configuredPathsReport = resolveConfiguredPaths(prepared.merged, {
      configPath: getConfigPath(),
      userConfigPath: prepared.path,
      installRoot: packageRoot(),
      userLayer: prepared.layer,
    });
  } catch (e) {
    if (cachedConfig) {
      try {
        configureAllProviders(cachedConfig);
      } catch {
        // Best-effort restore of the previously active provider config.
      }
    }
    throw e;
  }
  return {
    path: prepared.path,
    backup,
    changed: prepared.patch_changes,
    migration_changes: prepared.migration_changes,
  };
}

/**
 * REQ-105: opt-in migration of the user configuration layer. Reads the layer as
 * it exists on disk now, backs up the exact bytes read, applies registered
 * migrations and the current schema stamp, validates before writing, and
 * commits atomically. Returns the applied changes and the backup path, or null
 * when there is no user layer or nothing to change. A layer that cannot be
 * parsed throws rather than being overwritten (REQ-113).
 */
export function migrateUserConfigLayer(): {
  changes: string[];
  backup: string | null;
  path: string;
} | null {
  const userPath = getUserConfigPath();
  if (!userPath || !existsSync(userPath)) return null;
  const { layer: freshLayer } = readUserLayerFile(userPath);
  if (!freshLayer) return null;
  const prepared = prepareUserLayerUpdate({ migrate: true });
  if (prepared.migration_changes.length === 0) return null;
  const committed = commitUserLayerUpdate(prepared);
  return { changes: prepared.migration_changes, backup: committed.backup, path: committed.path };
}

/**
 * REQ-040: a `null` leaf in a patch means "remove this key from the user layer".
 * The returned patch carries every non-null value; the removal list carries the
 * paths to delete after the merge.
 */
function splitNullRemovals(
  value: Record<string, unknown>,
  prefix: string[] = []
): { patch: Record<string, unknown>; removals: string[][] } {
  const patch: Record<string, unknown> = {};
  const removals: string[][] = [];
  for (const [key, entry] of Object.entries(value)) {
    if (entry === null) {
      removals.push([...prefix, key]);
      continue;
    }
    if (isPlainObject(entry)) {
      const nested = splitNullRemovals(entry, [...prefix, key]);
      removals.push(...nested.removals);
      if (Object.keys(nested.patch).length > 0) patch[key] = nested.patch;
      continue;
    }
    patch[key] = entry;
  }
  return { patch, removals };
}

function deleteAtPaths(layer: Record<string, unknown>, removals: string[][]): Record<string, unknown> {
  for (const path of removals) {
    let node: unknown = layer;
    for (const segment of path.slice(0, -1)) {
      node = isPlainObject(node) ? node[segment] : undefined;
    }
    if (isPlainObject(node)) delete node[path[path.length - 1]];
  }
  return layer;
}

/**
 * REQ-040: the patch surface is an allow-list, not a deny-list. A client may
 * tune operational provider keys and response shape, but may not add or
 * repoint a provider, change credentials, relax the network guard, or move a
 * resource bound. Everything else is operator-only via the config file.
 */
const PATCHABLE_PATHS: RegExp[] = [
  /^providers\.[^.]+\.(enabled|priority|timeout|retry_count|retry_on_timeout|auth_env)$/,
  /^providers\.[^.]+\.rate_limit(\.(per_second|per_day|per_month|jitter_ms))?$/,
  /^output\.(max_chars|response_max_chars|latency_window_size|latency_window_strategy|latency_window_ms|verbose|fallback_depth|max_redirect_hops|degraded_latency_ms|hedge_enabled|hedge_min_delay_ms|hedge_max_delay_ms|hedge_grace_ms|rate_limit_cooldown_ms|call_log|call_log_max_bytes|citation_fanout_concurrency)$/,
  /^state\.update_check$/,
  // A collection switch changes which stored rows recall reads, not where the
  // store lives or how large it may grow.
  /^kb\.default_collection$/,
];

interface PatchLeaf {
  path: string;
  value: unknown;
}

/** Flatten a patch object to dot paths; a `null` leaf is a removal. */
function patchLeafPaths(value: unknown, prefix: string, out: PatchLeaf[]): void {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) {
      out.push({ path: prefix, value });
      return;
    }
    for (const [key, child] of entries) {
      patchLeafPaths(child, prefix ? `${prefix}.${key}` : key, out);
    }
    return;
  }
  out.push({ path: prefix, value });
}

/** REQ-040: paths a client patch may not write. */
export function rejectedPatchPaths(patch: Record<string, unknown>): string[] {
  const leaves: PatchLeaf[] = [];
  patchLeafPaths(patch, "", leaves);
  return leaves
    .filter(({ path }) => !PATCHABLE_PATHS.some((pattern) => pattern.test(path)))
    // Removing an operator-only provider key cannot introduce a target; setting
    // one can. A `null` leaf under a provider is therefore allowed.
    .filter(({ path, value }) => !(value === null && /^providers\.[^.]+\./.test(path)))
    .map(({ path }) => path);
}

/**
 * REQ-040: undo a patch that was written but could not activate. Restore the
 * backup bytes when one exists; otherwise delete the layer the patch created
 * and clear the in-memory copy, so the shipped defaults take over again.
 */
export function rollbackUserConfigLayer(path: string, backup: string | null): void {
  if (backup) {
    copyFileSync(backup, path);
    userConfigLayer = readUserLayerFile(path).layer ?? null;
    return;
  }
  if (existsSync(path)) unlinkSync(path);
  userConfigLayer = null;
}

/**
 * REQ-040: apply a caller-supplied configuration patch to the user layer.
 * The patch is deep-merged over the layer as it exists on disk now, a `null`
 * leaf removes that key, the merged configuration is validated before any
 * write, the bytes that were read are backed up, and the write is atomic. An
 * unknown top-level key, an unreadable layer, or an invalid merged
 * configuration throws before disk is touched, so the caller keeps the previous
 * configuration active.
 */
export function patchUserConfigLayer(patch: Record<string, unknown>): {
  path: string;
  backup: string | null;
  changed: string[];
} {
  // REQ-040: default-deny. A client patch cannot add or repoint a provider,
  // change transport identity or credentials, relax the network guard, or move
  // a resource bound; the operator edits the layer file for those. REQ-146:
  // validation and activation preflight run before the single backup/write.
  const prepared = prepareUserLayerUpdate({ patch });
  const committed = commitUserLayerUpdate(prepared);
  return { path: committed.path, backup: committed.backup, changed: Object.keys(patch) };
}

function applyDefaults(config: Config): Config {
  // REQ-037: a non-object `providers` value is a structural defect, not an
  // empty map. Reject it here so the caller's recovery path reports it
  // instead of crashing on Object.values or Object.entries.
  if (!isPlainObject(config.providers)) {
    throw new Error("providers must be an object mapping provider slugs to provider configuration");
  }
  // REQ-010: dispatch_append runs before the defaults early-return so a config
  // without a `defaults` block still receives the append.
  applyDispatchAppend(config);
  const defaults = config.defaults;
  if (!defaults) return config;
  for (const provider of Object.values(config.providers)) {
    if (defaults.timeout !== undefined && provider.timeout === undefined) provider.timeout = defaults.timeout;
    if (defaults.retry_count !== undefined && provider.retry_count === undefined) provider.retry_count = defaults.retry_count;
    if (defaults.retry_backoff_ms !== undefined && provider.retry_backoff_ms === undefined) provider.retry_backoff_ms = defaults.retry_backoff_ms;
    if (defaults.retry_on_timeout !== undefined && provider.retry_on_timeout === undefined) provider.retry_on_timeout = defaults.retry_on_timeout;
  }
  return config;
}

/**
 * REQ-010: append user-declared slugs to an existing dispatch chain without
 * replacing the shipped chain. Unknown task types are left untouched for
 * validation to reject; appends are idempotent so repeated loads are stable.
 */
function applyDispatchAppend(config: Config): void {
  const appends = config.dispatch_append;
  if (!appends || typeof appends !== "object" || Array.isArray(appends)) return;
  for (const [taskType, slugs] of Object.entries(appends)) {
    const existing = config.dispatch?.[taskType];
    if (!Array.isArray(existing) || !Array.isArray(slugs)) continue;
    const merged = [...existing];
    for (const slug of slugs) {
      if (typeof slug === "string" && slug.length > 0 && !merged.includes(slug)) merged.push(slug);
    }
    config.dispatch[taskType] = merged;
  }
}

/**
 * REQ-038a: the resolved circuit policy is bound to the cooldown module on load
 * and on every reload, so the configured bench jitter and ladders are the ones
 * that run. A user layer that omits the block keeps the shipped default.
 */
function applyCircuitPolicy(config: Config): void {
  configureCircuit(config.output.circuit ?? DEFAULT_CIRCUIT_POLICY);
}

export function loadConfig(): Config {
  // REQ-037: structural defects surface from loadConfigFromDisk (e.g. a
  // non-object `providers` layer), so it runs inside the recovery path too.
  try {
    const config = loadConfigFromDisk(true);
    validateConfig(config);
    configuredPathsReport = validateConfiguredPaths(config, {
      configPath: getConfigPath(),
      userConfigPath: getUserConfigPath(),
      installRoot: packageRoot(),
      userLayer: userConfigLayer,
    });
    cachedConfig = config;
    applyCircuitPolicy(config);
    return config;
  } catch (e) {
    // REQ-113: a stale user layer must not prevent the server from starting.
    // Recover only when the shipped defaults are valid; never write the layer.
    if (!userConfigLayer) throw e;
    const base = readJson(getConfigPath()) as Config;
    const baseOnly = applyDefaults(structuredClone(base));
    validateConfig(baseOnly);
    const basePaths = validateConfiguredPaths(baseOnly, {
      configPath: getConfigPath(),
      userConfigPath: getUserConfigPath(),
      installRoot: packageRoot(),
      userLayer: null,
    });
    let chosen = baseOnly;
    let preservedSafetyKeys: string[] = [];
    try {
      // REQ-145: preserve valid stricter safety settings from the broken layer.
      const safetyLayer = conservativeFallbackLayer(userConfigLayer, base);
      const candidate = applyDefaults(mergeLayer(base, safetyLayer));
      validateConfig(candidate);
      const candidatePaths = validateConfiguredPaths(candidate, {
        configPath: getConfigPath(),
        userConfigPath: getUserConfigPath(),
        installRoot: packageRoot(),
        userLayer: safetyLayer,
      });
      chosen = candidate;
      preservedSafetyKeys = [...safetyLayer.preserved];
      configuredPathsReport = candidatePaths;
    } catch {
      // The combined safety candidate is still invalid; use base-only.
      configuredPathsReport = basePaths;
    }
    const safetyNote =
      preservedSafetyKeys.length > 0
        ? ` Preserved stricter safety settings: ${preservedSafetyKeys.join(", ")}.`
        : "";
    if (!startupConfigIssue) {
      startupConfigIssue = {
        code: "invalid_merged_user_layer",
        message: `User configuration is invalid: ${e instanceof Error ? e.message : String(e)}.${safetyNote}`,
        remediation: `Fix the reported values in ${getUserConfigPath() ?? "the user configuration layer"}, then run reload_config. The server is running on a safe fallback (shipped defaults${preservedSafetyKeys.length > 0 ? " plus preserved stricter safety settings" : ""}) and has not modified the config file.`,
        preserved_safety_keys: preservedSafetyKeys,
      };
    } else {
      startupConfigIssue.preserved_safety_keys = preservedSafetyKeys;
      if (safetyNote) startupConfigIssue.message += safetyNote;
    }
    console.warn(
      `[infobroker] user configuration is invalid; starting on a safe fallback (shipped defaults${preservedSafetyKeys.length > 0 ? ` plus preserved stricter safety settings: ${preservedSafetyKeys.join(", ")}` : ""}; user layer unchanged). ${startupConfigIssue.message}`
    );
    cachedConfig = chosen;
    applyCircuitPolicy(chosen);
    return chosen;
  }
}

export function reloadConfig(): Config {
  const newConfig = loadConfigFromDisk();
  validateConfig(newConfig);
  configuredPathsReport = validateConfiguredPaths(newConfig, {
    configPath: getConfigPath(),
    userConfigPath: getUserConfigPath(),
    installRoot: packageRoot(),
    userLayer: userConfigLayer,
  });
  cachedConfig = newConfig;
  applyCircuitPolicy(newConfig);
  return newConfig;
}

function stableConfigStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableConfigStringify(entry)).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableConfigStringify(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

/** REQ-040: provider-only reloads must not reopen the KB when its effective config is unchanged. */
export function isSameKbConfig(
  previous: Config["kb"] | undefined,
  next: Config["kb"] | undefined,
): boolean {
  if (previous === next) return true;
  if (previous === undefined || next === undefined) return false;
  return stableConfigStringify(previous) === stableConfigStringify(next);
}

export function getConfig(): Config {
  if (!cachedConfig) {
    return loadConfig();
  }
  return cachedConfig;
}

/**
 * REQ-011: a self-hosted SearXNG deployment may publish several instances.
 * The URL variable accepts a comma-separated list; the provider fails over in
 * order. A single URL keeps the previous behavior. Unlike endpointInstances,
 * there is no shipped origin: an unset variable means "not configured", so
 * an empty list is returned.
 */
export function getSearxngUrls(): string[] {
  const raw = getEnvVar("searxng", "_URL");
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim().replace(/\/+$/, ""))
    .filter((entry) => entry.length > 0);
}

export function getEnvVar(providerSlug: string, suffix: "_API_KEY" | "_URL"): string | undefined {
  const key = `INFOBROKER_${providerSlug.toUpperCase()}${suffix}`;
  return process.env[key];
}

export function getActiveProviders(): [string, ProviderConfig][] {
  const config = getConfig();
  return Object.entries(config.providers).filter(([, p]) => p.enabled);
}

/**
 * One provider-usability predicate for every selection path (REQ-011, REQ-015,
 * REQ-020a, REQ-104). A provider is usable when it is enabled, its required URL
 * variable is present, and it has a usable credential: an optional-key provider
 * needs none, a required-key provider needs at least one credential that is not
 * rejected or cooling down. The tier is irrelevant — a tier-scoped check is how
 * CORE and the generic tier escaped the credential rule.
 */
/** REQ-011/REQ-104: the credential state behind `providerUsable`. */
export type CredentialClass = "none" | "usable" | "optional-absent" | "absent" | "unusable";

/**
 * Classify a provider's declared credential. The optional exemption applies
 * only to the zero-key case: an optional credential whose configured keys are
 * all rejected or cooling down stays unusable, which is the pre-existing
 * `providerUsable` behavior.
 */
export function classifyCredential(slug: string, p: ProviderConfig): CredentialClass {
  if (!p.auth_env) return "none";
  const keys = poolKeysForEnv(p.auth_env);
  if (keys.length === 0) return p.auth_optional === true ? "optional-absent" : "absent";
  return hasUsableKeyForEnv(p.auth_env, slug) ? "usable" : "unusable";
}

/**
 * REQ-013/REQ-024b: the one truth table for "can this provider operate at all".
 * `providerUsable`, the shared assessment, and the health action's probe gate
 * all read it, so a provider cannot be probed while being reported unusable.
 */
export function isOperational(input: { enabled: boolean; urlPresent: boolean; credential: CredentialClass }): boolean {
  if (!input.enabled || !input.urlPresent) return false;
  return input.credential === "none" || input.credential === "usable" || input.credential === "optional-absent";
}

export function providerUsable(slug: string, config?: Config): boolean {
  const cfg = config ?? getConfig();
  const p = cfg.providers[slug];
  if (!p) return false;
  return isOperational({
    enabled: p.enabled,
    urlPresent: !p.url_env || Boolean(process.env[p.url_env]),
    credential: classifyCredential(slug, p),
  });
}

export type UnusableReason = "unauthenticated" | "missing_url";

/**
 * Why an enabled provider cannot operate, or null when it is usable (or absent
 * or disabled — those are not enabled-unusable states).
 */
export function providerUnusableReason(slug: string, config?: Config): UnusableReason | null {
  const cfg = config ?? getConfig();
  const p = cfg.providers[slug];
  if (!p || !p.enabled) return null;
  if (p.url_env && !process.env[p.url_env]) return "missing_url";
  const credential = classifyCredential(slug, p);
  if (credential === "absent" || credential === "unusable") return "unauthenticated";
  return null;
}

export function getDispatchChain(taskType: string): string[] {
  const config = getConfig();
  const dispatch = isPlainObject(config.dispatch) ? config.dispatch : {};
  const chain = dispatch[taskType];
  if (!Array.isArray(chain)) return [];
  return chain.filter((slug) => providerUsable(slug, config));
}