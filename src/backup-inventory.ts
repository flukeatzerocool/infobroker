// @implements REQ-148
// Read-only backup inventory (REQ-148). Reports count, total bytes, oldest and
// newest timestamps, and bounded names for configuration and KB backups.
// Missing or unreadable directories yield zeros; symlinks are skipped and
// nothing is ever deleted or opened for content.
import { lstatSync, readdirSync, type Stats } from "node:fs";
import { join } from "node:path";
import { CONFIG_BACKUP_MARKER } from "./lib/atomic-write.js";
import { KB_BACKUP_FILE_PREFIXES } from "./kb-sqlite.js";
import { scrub } from "./lib/scrub.js";

export interface BackupLocation {
  kind: "config" | "kb";
  dir: string;
  patterns: string[];
}

export interface BackupSummary {
  kind: "config" | "kb";
  dir: string;
  count: number;
  total_bytes: number;
  oldest: string | null;
  newest: string | null;
  names: string[];
}

const MAX_NAMES = 10;

function patternToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${escaped}$`);
}

/** Globs for config-layer backups beside a user layer file. */
export function configBackupPatterns(userConfigPath: string): string[] {
  const base = userConfigPath.split(/[\\/]/).pop() ?? userConfigPath;
  return [`${base}${CONFIG_BACKUP_MARKER}*`];
}

/** Globs for knowledge-base backups beside the resolved storage directory. */
export function kbBackupPatterns(): string[] {
  return KB_BACKUP_FILE_PREFIXES.map((prefix) => `${prefix}*`);
}

/**
 * REQ-148: summarize each backup location without following symlinks or
 * throwing on missing/unreadable directories.
 */
export function summarizeBackups(locations: readonly BackupLocation[]): BackupSummary[] {
  const out: BackupSummary[] = [];
  for (const location of locations) {
    const matchers = location.patterns.map(patternToRegExp);
    const summary: BackupSummary = {
      kind: location.kind,
      dir: scrub(location.dir),
      count: 0,
      total_bytes: 0,
      oldest: null,
      newest: null,
      names: [],
    };
    let entries: string[] = [];
    try {
      entries = readdirSync(location.dir);
    } catch {
      // Missing or unreadable backup directory: report zeros.
      out.push(summary);
      continue;
    }
    let oldestMs = Number.POSITIVE_INFINITY;
    let newestMs = Number.NEGATIVE_INFINITY;
    const matched: Array<{ name: string; size: number; mtimeMs: number }> = [];
    for (const name of entries) {
      if (!matchers.some((regex) => regex.test(name))) continue;
      let stat: Stats;
      try {
        stat = lstatSync(join(location.dir, name));
      } catch {
        // Entry vanished or cannot be statted; skip it without failing.
        continue;
      }
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      matched.push({ name, size: stat.size, mtimeMs: stat.mtimeMs });
      summary.count += 1;
      summary.total_bytes += stat.size;
      if (stat.mtimeMs < oldestMs) oldestMs = stat.mtimeMs;
      if (stat.mtimeMs > newestMs) newestMs = stat.mtimeMs;
    }
    matched.sort((a, b) => a.name.localeCompare(b.name));
    summary.names = matched.slice(0, MAX_NAMES).map((entry) => entry.name);
    if (summary.count > 0) {
      summary.oldest = new Date(oldestMs).toISOString();
      summary.newest = new Date(newestMs).toISOString();
    }
    out.push(summary);
  }
  return out;
}
