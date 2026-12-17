// @implements REQ-142
// Shipped-default baseline and masked-override diagnostics (REQ-142). The
// baseline stores only per-leaf SHA-256 hashes of the shipped configuration,
// keyed by the resolved configuration path, and never raw values.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { atomicWriteFile } from "./lib/atomic-write.js";

const MAX_BASELINE_ENTRIES = 5;
const SUMMARY_LIMIT = 80;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** REQ-142: state directory with platform defaults and an explicit override. */
export function resolveStateDir(): string {
  const override = process.env["INFOBROKER_STATE_DIR"];
  if (override) return resolve(override);
  if (process.platform === "win32") {
    return join(process.env["APPDATA"] || join(homedir(), "AppData", "Roaming"), "infobroker");
  }
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support", "infobroker");
  }
  return process.env["XDG_STATE_HOME"]
    ? join(process.env["XDG_STATE_HOME"], "infobroker")
    : join(homedir(), ".local", "state", "infobroker");
}

export function baselineFilePath(): string {
  return join(resolveStateDir(), "config-baselines.json");
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function hashValue(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

function flattenLeaves(value: unknown, prefix: string, out: Record<string, unknown>): void {
  if (isPlainObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      flattenLeaves(child, prefix ? `${prefix}.${key}` : key, out);
    }
    return;
  }
  if (prefix) out[prefix] = value;
}

/** Per-leaf SHA-256 hashes of a configuration object's values. */
export function leafHashes(value: unknown): Record<string, string> {
  const leaves: Record<string, unknown> = {};
  flattenLeaves(value, "", leaves);
  const out: Record<string, string> = {};
  for (const path of Object.keys(leaves).sort()) out[path] = hashValue(leaves[path]);
  return out;
}

/** Leaf paths whose shipped value hash differs between two observations. */
export function diffShippedConfigs(
  previous: Record<string, string>,
  current: Record<string, string>
): string[] {
  const paths = new Set<string>([...Object.keys(previous), ...Object.keys(current)]);
  return [...paths]
    .filter((path) => previous[path] !== current[path])
    .sort();
}

/** True when the user layer explicitly supplies a value at or above the path. */
export function userMasksPath(userLayer: unknown, path: string): boolean {
  if (!isPlainObject(userLayer)) return false;
  const parts = path.split(".");
  let node: unknown = userLayer;
  for (let i = 0; i < parts.length; i++) {
    if (!isPlainObject(node)) return i > 0;
    const part = parts[i]!;
    if (!(part in node)) return false;
    node = node[part];
    if (i < parts.length - 1 && !isPlainObject(node)) return true;
  }
  return node !== undefined;
}

const SENSITIVE_SEGMENT =
  /(?:auth_env|url_env|external_url_env|external_api_key_env|authorization_env|endpoint|auth_header|auth_scheme|field_map|key_file|token|secret|password|api_key|credential)/i;

function isSensitivePath(path: string): boolean {
  return path.split(".").some((segment) => SENSITIVE_SEGMENT.test(segment));
}

function getPath(obj: unknown, path: string): unknown {
  let node = obj;
  for (const part of path.split(".")) {
    if (!isPlainObject(node)) return undefined;
    node = node[part];
  }
  return node;
}

function summarizeValue(value: unknown, path: string): string {
  if (isSensitivePath(path)) return "[redacted]";
  let text: string;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value) ?? "undefined";
  } catch {
    text = "[unserializable]";
  }
  return text.length > SUMMARY_LIMIT ? `${text.slice(0, SUMMARY_LIMIT - 1)}…` : text;
}

interface BaselineEntry {
  leaves: Record<string, string>;
}

interface BaselineStore {
  version: 1;
  entries: Record<string, BaselineEntry>;
}

function readBaseline(): BaselineStore {
  const file = baselineFilePath();
  if (!existsSync(file)) return { version: 1, entries: {} };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf-8")) as unknown;
    if (isPlainObject(parsed) && isPlainObject(parsed["entries"])) {
      const entries: Record<string, BaselineEntry> = {};
      for (const [key, entry] of Object.entries(parsed["entries"] as Record<string, unknown>)) {
        if (isPlainObject(entry) && isPlainObject(entry["leaves"])) {
          const leaves: Record<string, string> = {};
          for (const [path, digest] of Object.entries(entry["leaves"] as Record<string, unknown>)) {
            if (typeof digest === "string") leaves[path] = digest;
          }
          entries[key] = { leaves };
        }
      }
      return { version: 1, entries };
    }
  } catch (error) {
    console.error(
      `[infobroker] config baseline record could not be read: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  return { version: 1, entries: {} };
}

function writeBaseline(store: BaselineStore): void {
  try {
    mkdirSync(resolveStateDir(), { recursive: true, mode: 0o700 });
    atomicWriteFile(baselineFilePath(), Buffer.from(`${JSON.stringify(store, null, 2)}\n`, "utf-8"), 0o600);
  } catch (error) {
    console.error(
      `[infobroker] config baseline record could not be written: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

export interface ShippedConfigChangeEntry {
  path: string;
  current_summary: string;
  masked: boolean;
}

export interface ShippedConfigChanges {
  changedPaths: string[];
  maskedChanges: string[];
  entries: ShippedConfigChangeEntry[];
}

/**
 * REQ-142: compare the raw shipped configuration against the stored baseline
 * for this config path, report changed leaves and whether a user override
 * masks them, then record the current hashes. Read/write failures are
 * non-fatal and stderr-only.
 */
export function observeShippedConfig(
  rawBase: unknown,
  rawUserLayer: unknown,
  configPath?: string
): ShippedConfigChanges {
  const resolvedPath = resolve(
    configPath ?? process.env["INFOBROKER_CONFIG"] ?? join(import.meta.dirname, "..", "config.json")
  );
  const key = createHash("sha256").update(resolvedPath).digest("hex");
  const current = leafHashes(rawBase);
  const store = readBaseline();
  const previous = store.entries[key]?.leaves;
  const changedPaths = previous ? diffShippedConfigs(previous, current) : [];
  const maskedChanges = changedPaths.filter((path) => userMasksPath(rawUserLayer, path));
  const entries = changedPaths.map((path) => ({
    path,
    current_summary: summarizeValue(getPath(rawBase, path), path),
    masked: maskedChanges.includes(path),
  }));

  if (!previous || changedPaths.length > 0) {
    // Delete and re-insert so insertion order tracks recency, then cap.
    delete store.entries[key];
    store.entries[key] = { leaves: current };
    const keys = Object.keys(store.entries);
    while (keys.length > MAX_BASELINE_ENTRIES) {
      const oldest = keys.shift();
      if (oldest) delete store.entries[oldest];
    }
    writeBaseline(store);
  }

  return { changedPaths, maskedChanges, entries };
}

export interface EffectiveOverrideEntry {
  path: string;
  source: "user";
  effective_value: unknown;
  shipped_value: unknown;
  masked_change: boolean;
}

export interface EffectiveOverrideReport {
  overrides: EffectiveOverrideEntry[];
  total: number;
  truncated: number;
}

const MAX_EFFECTIVE_OVERRIDES = 50;

function scrubText(value: string): string {
  let out = value;
  const paths = [
    homedir(),
    process.cwd(),
    join(import.meta.dirname, ".."),
    process.env["INFOBROKER_CONFIG"],
    process.env["INFOBROKER_CONFIG_LOCAL"],
  ].filter((p): p is string => typeof p === "string" && p.length > 1);
  for (const path of paths) out = out.split(path).join("<path>");
  return out;
}

function sanitizeValue(value: unknown, path: string): unknown {
  if (isSensitivePath(path)) return "[redacted]";
  if (typeof value === "string") return scrubText(value);
  if (Array.isArray(value)) return value.map((entry) => sanitizeValue(entry, path));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      out[key] = sanitizeValue(child, path ? `${path}.${key}` : key);
    }
    return out;
  }
  return value;
}

/**
 * REQ-142a: report the user-layer override leaves with effective and shipped
 * provenance, redacting credential-like paths and scrubbing home/repo paths.
 * The list is capped at 50 with a truncated count.
 */
export function effectiveOverrideReport(
  merged: unknown,
  shipped: unknown,
  userLayer: unknown,
  changedPaths: readonly string[]
): EffectiveOverrideReport {
  const userLeaves: Record<string, unknown> = {};
  flattenLeaves(userLayer, "", userLeaves);
  const all: EffectiveOverrideEntry[] = Object.keys(userLeaves)
    .sort()
    .map((path) => {
      const maskedChange = changedPaths.some(
        (changed) => changed === path || changed.startsWith(`${path}.`) || path.startsWith(`${changed}.`)
      );
      return {
        path,
        source: "user" as const,
        effective_value: sanitizeValue(getPath(merged, path), path),
        shipped_value: sanitizeValue(getPath(shipped, path), path),
        masked_change: maskedChange,
      };
    });
  const overrides = all.slice(0, MAX_EFFECTIVE_OVERRIDES);
  return {
    overrides,
    total: all.length,
    truncated: Math.max(0, all.length - MAX_EFFECTIVE_OVERRIDES),
  };
}
