// @implements REQ-144
import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, symlinkSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expandConfiguredPath, isPathInside, hasLoosePermissions } from "./path-config.js";

describe("configured path expansion (REQ-144)", () => {
  it("expands ~/ and resolves relative paths against an explicit base", () => {
    const home = process.env["HOME"] ?? "/home/user";
    expect(expandConfiguredPath("~/data/kb", "/base")).toBe(join(home, "data/kb"));
    expect(expandConfiguredPath("kb/store", "/base/conf")).toBe("/base/conf/kb/store");
    expect(expandConfiguredPath("../shared/kb", "/base/conf")).toBe("/base/shared/kb");
    expect(expandConfiguredPath("/abs/path/../kb", "/base")).toBe("/abs/kb");
  });

  it("rejects empty, NUL, and control-character values", () => {
    expect(() => expandConfiguredPath("", "/base")).toThrow(/non-empty/);
    expect(() => expandConfiguredPath("bad\0path", "/base")).toThrow(/control/);
    expect(() => expandConfiguredPath("bad\npath", "/base")).toThrow(/control/);
  });
});

describe("path containment (REQ-144)", () => {
  it("detects lexical and symlink escapes", () => {
    const dir = mkdtempSync(join(tmpdir(), "ib-path-"));
    try {
      const root = join(dir, "repo");
      mkdirSync(join(root, "sub"), { recursive: true });
      expect(isPathInside(join(root, "sub", "kb"), root)).toBe(true);
      expect(isPathInside(root, root)).toBe(true);
      expect(isPathInside(join(dir, "outside", "kb"), root)).toBe(false);
      const link = join(dir, "escape");
      symlinkSync(root, link);
      expect(isPathInside(join(link, "kb"), root)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("detects loose group/world permission bits", () => {
    const dir = mkdtempSync(join(tmpdir(), "ib-path-perm-"));
    try {
      const loose = join(dir, "loose");
      mkdirSync(loose, { mode: 0o755 });
      expect(hasLoosePermissions(loose)).toBe(true);
      const tight = join(dir, "tight");
      mkdirSync(tight, { mode: 0o700 });
      expect(hasLoosePermissions(tight)).toBe(false);
      const file = join(dir, "file");
      writeFileSync(file, "x", { mode: 0o600 });
      expect(hasLoosePermissions(file)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
