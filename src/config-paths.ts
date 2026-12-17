// @implements REQ-144
// Read-only configuration path resolution, containment, and permission
// diagnostics (REQ-144). Validation never creates directories; consumers
// create missing sensitive directories with owner-only permissions at write.
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import {
  expandConfiguredPath,
  hasLoosePermissions,
  isPathInside,
} from "./lib/path-config.js";

export const CONFIGURED_PATH_SETTINGS = [
  "kb.storage_path",
  "kb.keys_dir",
  "kb.reports_dir",
  "kb.encryption.key_file",
  "output.audit_log_path",
  "output.call_log_path",
] as const;

export type ConfiguredPathSetting = (typeof CONFIGURED_PATH_SETTINGS)[number];

const CONTAINED_SETTINGS = new Set<string>([
  "kb.storage_path",
  "kb.keys_dir",
  "kb.reports_dir",
  "kb.encryption.key_file",
]);

export type PathIssueCode =
  | "config_path_relative"
  | "config_path_containment"
  | "config_path_permissions"
  | "config_path_parent_unwritable";

export interface PathIssue {
  setting: ConfiguredPathSetting;
  path: string;
  code: PathIssueCode;
  message: string;
  remediation: string;
}

export interface ConfiguredPathsReport {
  paths: Record<string, string>;
  issues: PathIssue[];
}

export interface ConfigPathContext {
  configPath: string;
  userConfigPath?: string;
  installRoot: string;
  repoRoot?: string;
  userLayer?: Record<string, unknown> | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getPath(obj: unknown, path: string): unknown {
  let node = obj;
  for (const part of path.split(".")) {
    if (!isPlainObject(node)) return undefined;
    node = node[part];
  }
  return node;
}

function hasUserOverride(userLayer: unknown, path: string): boolean {
  if (!isPlainObject(userLayer)) return false;
  const parts = path.split(".");
  let node: unknown = userLayer;
  for (let i = 0; i < parts.length; i++) {
    if (!isPlainObject(node) || !(parts[i]! in node)) return false;
    node = node[parts[i]!];
    if (i < parts.length - 1 && !isPlainObject(node)) return true;
  }
  return node !== undefined;
}

/** Walk up from the config path to a `.git` directory; fallback installRoot. */
export function findRepoRoot(configPath: string, installRoot: string): string {
  let dir = dirname(configPath);
  for (let i = 0; i < 20; i++) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return installRoot;
}

function nearestExistingAncestor(path: string): string | null {
  let dir = path;
  for (let i = 0; i < 100; i++) {
    if (existsSync(dir)) {
      try {
        return statSync(dir).isDirectory() ? dir : dirname(dir);
      } catch {
        return dirname(dir);
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

function resolveOne(
  setting: ConfiguredPathSetting,
  value: string,
  context: ConfigPathContext
): { resolved: string; raw: string; isRelative: boolean } {
  const fromUser = hasUserOverride(context.userLayer, setting);
  const userValue = fromUser ? getPath(context.userLayer, setting) : undefined;
  const effectiveValue = typeof userValue === "string" ? userValue : value;
  const baseDir = fromUser
    ? dirname(context.userConfigPath ?? context.configPath)
    : dirname(context.configPath);
  const resolved = expandConfiguredPath(effectiveValue, baseDir);
  const raw = effectiveValue;
  const isRelative = !isAbsolute(raw) && !raw.startsWith("~/") && raw !== "~";
  if (isRelative) {
    // Relative values are valid input but reported; return the resolution.
  }
  return { resolved, raw, isRelative };
}

/** Resolve one configured value with the current file-ownership rules. */
export function resolveConfiguredSettingPath(
  setting: ConfiguredPathSetting | string,
  value: string,
  context: ConfigPathContext
): string {
  return resolveOne(setting as ConfiguredPathSetting, value, context).resolved;
}

/**
 * REQ-144: resolve every configured path and report relative, containment,
 * permission, and parent-writability findings. Read-only: never creates or
 * repairs directories. `validateConfiguredPaths` rethrows containment.
 */
export function resolveConfiguredPaths(
  config: unknown,
  context: ConfigPathContext
): ConfiguredPathsReport {
  const repoRoot = context.repoRoot ?? findRepoRoot(context.configPath, context.installRoot);
  const paths: Record<string, string> = {};
  const issues: PathIssue[] = [];

  for (const setting of CONFIGURED_PATH_SETTINGS) {
    const configured = getPath(config, setting);
    if (typeof configured !== "string") continue;
    let resolved: string;
    let isRelative: boolean;
    try {
      const one = resolveOne(setting, configured, context);
      resolved = one.resolved;
      isRelative = one.isRelative;
    } catch (error) {
      issues.push({
        setting,
        path: configured,
        code: "config_path_containment",
        message: `${setting} is not a valid path: ${error instanceof Error ? error.message : String(error)}`,
        remediation: `Set ${setting} to a non-empty path without control characters, then reload_config.`,
      });
      continue;
    }
    paths[setting] = resolved;

    if (isRelative) {
      issues.push({
        setting,
        path: resolved,
        code: "config_path_relative",
        message: `${setting} uses a relative path; it resolves against the directory of the file that sets it (${resolved}).`,
        remediation: `Set ${setting} to an absolute path (or a ~/ path) in config.local.json, then reload_config.`,
      });
    }

    if (CONTAINED_SETTINGS.has(setting)) {
      for (const root of [context.installRoot, repoRoot]) {
        if (isPathInside(resolved, root)) {
          issues.push({
            setting,
            path: resolved,
            code: "config_path_containment",
            message: `${setting} must stay outside the install and repository trees (${root}).`,
            remediation: `Move ${setting} outside the repository and install tree (for example under ~/.local/share/infobroker), then reload_config.`,
          });
          break;
        }
      }
    }

    if (hasLoosePermissions(resolved)) {
      issues.push({
        setting,
        path: resolved,
        code: "config_path_permissions",
        message: `${setting} has group or world permission bits set (${resolved}).`,
        remediation: `Restrict ${setting} to owner-only permissions (chmod 700 for directories, chmod 600 for files), then reload_config.`,
      });
    }

    if (!existsSync(resolved)) {
      const ancestor = nearestExistingAncestor(dirname(resolved));
      if (ancestor) {
        try {
          accessSync(ancestor, constants.W_OK);
        } catch {
          issues.push({
            setting,
            path: resolved,
            code: "config_path_parent_unwritable",
            message: `${setting} cannot be created because its parent is not writable (${ancestor}).`,
            remediation: `Grant the server user write access to ${dirname(resolved)}, or point ${setting} at a writable directory, then reload_config.`,
          });
        }
      }
    }
  }

  return { paths, issues };
}

/**
 * REQ-144: validate configured paths after `validateConfig`. Containment is a
 * startup/reload error (routed through recovery); relative, permission, and
 * parent-writability findings are returned for state-health notices.
 */
export function validateConfiguredPaths(
  config: unknown,
  context: ConfigPathContext
): ConfiguredPathsReport {
  const report = resolveConfiguredPaths(config, context);
  const containment = report.issues.filter((issue) => issue.code === "config_path_containment");
  if (containment.length > 0) {
    throw new Error(
      `Configured path validation failed:\n${containment
        .map((issue) => `${issue.message} ${issue.remediation}`)
        .join("\n")}`
    );
  }
  return report;
}
