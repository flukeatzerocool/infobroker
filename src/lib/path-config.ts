// @implements REQ-144
// Shared configured-path resolution and containment helpers (REQ-144).
import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";

function hasControlChars(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * Expand a configured path: leading `~/` uses the home directory, a relative
 * value resolves against the explicit base directory, and empty, NUL, or
 * control-character values are rejected.
 */
export function expandConfiguredPath(value: string, baseDir: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("Configured path must be a non-empty string");
  }
  if (hasControlChars(value)) {
    throw new Error("Configured path must not contain NUL or control characters");
  }
  if (value === "~") return resolve(baseDir, homedir());
  if (value.startsWith("~/")) return resolve(baseDir, join(homedir(), value.slice(2)));
  if (isAbsolute(value)) return normalize(value);
  return resolve(baseDir, value);
}

function realpathNearest(path: string): string {
  let current = resolve(path);
  const tail: string[] = [];
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    tail.unshift(basename(current));
    current = parent;
  }
  let real = current;
  try {
    real = realpathSync(current);
  } catch {
    // The nearest existing ancestor changed between the check and realpath;
    // the lexical path is the safe fallback.
    real = resolve(current);
  }
  return tail.length > 0 ? resolve(real, ...tail) : resolve(real);
}

/**
 * True when `child` is `parent` or inside it, after resolving the nearest
 * existing ancestor through realpath so symlink escapes are detected and a
 * non-existent tail stays lexical.
 */
export function isPathInside(child: string, parent: string): boolean {
  const c = realpathNearest(child);
  const p = realpathNearest(parent);
  const rel = relative(p, c);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

/** True when a path exists and carries group/world permission bits. */
export function hasLoosePermissions(path: string): boolean {
  if (!existsSync(path)) return false;
  try {
    return (statSync(path).mode & 0o077) !== 0;
  } catch {
    return false;
  }
}
