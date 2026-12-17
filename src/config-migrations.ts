// @implements REQ-105 REQ-147
// User-configuration-layer migration (REQ-105). Detects entries in the user
// layer that no longer match the shipped schema and relocates registered legacy
// keys, without ever discarding entries the current schema does not recognize.
// Detection is read-only; application is explicit and driven by the caller. The
// user layer is versioned with `config_version`; an absent version is treated as
// "unversioned" rather than zero, so a user who never sets it is not nagged
// about a migration it does not need.

import { detectNestedUnrecognized, CURRENT_CONFIG_VERSION } from "./config-schema.js";
export { CURRENT_CONFIG_VERSION };

export interface RenameMigration {
  from: string;
  to: string;
}

export interface DeprecatedKey {
  path: string;
  replacement: string;
}

/** Obsolete user-layer keys removed by a schema change. */
export interface RemovalMigration {
  path: string;
  reason: string;
}

// Registered key relocations applied to the user layer. Empty until a release
// renames a shipped config key; the engine's transform path is exercised by
// tests with injected entries, and the deprecation surface below is live.
export const RENAME_MIGRATIONS: readonly RenameMigration[] = [];

// Legacy user-layer keys that are superseded but cannot be transformed without
// changing behavior (the replacement shape carries information the old key
// lacks). These are reported for manual migration, never rewritten.
export const DEPRECATED_KEYS: readonly DeprecatedKey[] = [
  { path: "kb.expiry", replacement: "kb.freshness tiers (per-tier decay and expiry)" },
];

// Keys whose option no longer exists. The key is dropped on an explicit
// migration; the affected content migrates automatically on next open.
export const REMOVE_MIGRATIONS: readonly RemovalMigration[] = [
  {
    path: "kb.store_backend",
    reason: "the legacy JSON backend was removed; a legacy store migrates automatically",
  },
  {
    path: "providers.marginalia",
    reason: "the provider was removed for licence compliance",
  },
  {
    path: "providers.core",
    reason: "the provider was removed for licence compliance",
  },
  {
    path: "providers.mojeek",
    reason: "the provider was removed because compliant access is paid-only",
  },
  {
    path: "providers.exa",
    reason: "the provider was removed because compliant access is paid-only",
  },
  {
    path: "providers.yep",
    reason: "the provider was removed because compliant access is paid-only",
  },
];

// Provider slugs dropped from the shipped configuration. A user layer may still
// name them in a dispatch chain or the reserve list; prune those references so a
// migrated layer does not point at a provider module that no longer exists.
export const REMOVED_PROVIDER_SLUGS: readonly string[] = [
  "marginalia",
  "core",
  "mojeek",
  "exa",
  "yep",
];

function pruneChain(
  value: unknown,
  removed: ReadonlySet<string>
): { value: unknown; changed: boolean } {
  if (!Array.isArray(value)) return { value, changed: false };
  const kept = value.filter((slug) => typeof slug !== "string" || !removed.has(slug));
  return { value: kept, changed: kept.length !== value.length };
}

export interface ConfigDrift {
  declaredVersion: number | null;
  currentVersion: number;
  outdatedVersion: boolean;
  renames: RenameMigration[];
  deprecated: DeprecatedKey[];
  removals: RemovalMigration[];
  unrecognized: string[];
  nestedUnrecognized: string[];
  hasDrift: boolean;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function getPath(obj: Record<string, unknown>, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split(".")) {
    if (!isPlainObject(cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

function setPath(obj: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split(".");
  let cur: Record<string, unknown> = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (!isPlainObject(cur[part])) cur[part] = {};
    cur = cur[part] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]] = value;
}

function deletePath(obj: Record<string, unknown>, path: string): void {
  const parts = path.split(".");
  let cur: Record<string, unknown> = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (!isPlainObject(cur[part])) return;
    cur = cur[part] as Record<string, unknown>;
  }
  delete cur[parts[parts.length - 1]];
}

/**
 * Read-only drift assessment. `shippedTopLevel` is the set of top-level keys in
 * the shipped default config; a user-layer top-level key outside that set (and
 * not `config_version`) is reported as unrecognized. Nested unrecognized keys
 * are intentionally not reported — provider slugs, dispatch task types, and
 * policy categories are legitimately user-defined.
 */
export function detectConfigDrift(
  userLayer: Record<string, unknown>,
  shippedTopLevel: readonly string[],
  migrations: readonly RenameMigration[] = RENAME_MIGRATIONS,
  removals: readonly RemovalMigration[] = REMOVE_MIGRATIONS
): ConfigDrift {
  const declared =
    typeof userLayer["config_version"] === "number" ? (userLayer["config_version"] as number) : null;

  const renames = migrations.filter((m) => getPath(userLayer, m.from) !== undefined);
  const deprecated = DEPRECATED_KEYS.filter((d) => getPath(userLayer, d.path) !== undefined);
  const obsolete = removals.filter((m) => getPath(userLayer, m.path) !== undefined);

  const known = new Set(shippedTopLevel);
  known.add("config_version");
  const unrecognized = Object.keys(userLayer).filter((k) => !known.has(k));
  const excludedPaths = [...DEPRECATED_KEYS, ...REMOVE_MIGRATIONS].map((entry) => entry.path);
  const nestedUnrecognized = detectNestedUnrecognized(userLayer, undefined, "").filter(
    (path) =>
      !unrecognized.some((top) => path === top || path.startsWith(`${top}.`)) &&
      !excludedPaths.some((excluded) => path === excluded || path.startsWith(`${excluded}.`))
  );

  const outdatedVersion = declared !== null && declared < CURRENT_CONFIG_VERSION;
  const hasDrift =
    renames.length > 0 ||
    deprecated.length > 0 ||
    obsolete.length > 0 ||
    unrecognized.length > 0 ||
    nestedUnrecognized.length > 0 ||
    outdatedVersion;

  return {
    declaredVersion: declared,
    currentVersion: CURRENT_CONFIG_VERSION,
    outdatedVersion,
    renames,
    deprecated,
    removals: obsolete,
    unrecognized,
    nestedUnrecognized,
    hasDrift,
  };
}

/**
 * Filter removed provider slugs out of the user layer's dispatch chains and
 * reserve list. Idempotent: a layer with no removed slug is returned with no
 * changes, and unrelated provider values are preserved.
 */
export function pruneRemovedProviders(layer: Record<string, unknown>): {
  layer: Record<string, unknown>;
  changes: string[];
} {
  const pruned: Record<string, unknown> = JSON.parse(JSON.stringify(layer));
  const removed = new Set<string>(REMOVED_PROVIDER_SLUGS);
  const changes: string[] = [];

  const tables: Array<[string, unknown]> = [
    ["dispatch", pruned["dispatch"]],
    ["dispatch_append", pruned["dispatch_append"]],
  ];
  for (const [label, table] of tables) {
    if (!isPlainObject(table)) continue;
    let changed = false;
    for (const [task, chain] of Object.entries(table)) {
      const result = pruneChain(chain, removed);
      if (result.changed) {
        table[task] = result.value;
        changed = true;
        changes.push(`pruned removed providers from "${label}.${task}"`);
      }
    }
    if (changed) pruned[label] = table;
  }

  const reserve = pruneChain(pruned["reserve"], removed);
  if (reserve.changed) {
    pruned["reserve"] = reserve.value;
    changes.push(`pruned removed providers from "reserve"`);
  }

  return { layer: pruned, changes };
}

/**
 * Apply the registered key relocations and stamp the current schema version.
 * Returns a new layer (the input is not mutated) plus a human-readable list of
 * applied changes. When a target key already holds a user value, the user's
 * value wins and the legacy duplicate is dropped, so the migration is
 * idempotent. Unrecognized keys are copied through untouched.
 */
export function applyConfigMigrations(
  userLayer: Record<string, unknown>,
  drift: ConfigDrift
): { layer: Record<string, unknown>; changes: string[] } {
  let layer: Record<string, unknown> = JSON.parse(JSON.stringify(userLayer));
  const changes: string[] = [];

  for (const removal of drift.removals) {
    if (getPath(layer, removal.path) === undefined) continue;
    deletePath(layer, removal.path);
    changes.push(`removed obsolete "${removal.path}" (${removal.reason})`);
  }

  const pruned = pruneRemovedProviders(layer);
  layer = pruned.layer;
  changes.push(...pruned.changes);

  for (const rename of drift.renames) {
    const value = getPath(layer, rename.from);
    if (value === undefined) continue;
    if (getPath(layer, rename.to) === undefined) {
      setPath(layer, rename.to, value);
      changes.push(`moved "${rename.from}" → "${rename.to}"`);
    } else {
      changes.push(`dropped legacy "${rename.from}" (user value at "${rename.to}" takes precedence)`);
    }
    deletePath(layer, rename.from);
  }

  // Stamp the current schema version when the layer is unversioned or written
  // for an older schema. A clean layer already at the current version yields no
  // changes, so an explicit migrate call is a no-op for it.
  if (drift.declaredVersion !== CURRENT_CONFIG_VERSION) {
    layer["config_version"] = CURRENT_CONFIG_VERSION;
    changes.push(`stamped config_version=${CURRENT_CONFIG_VERSION}`);
  }

  return { layer, changes };
}
