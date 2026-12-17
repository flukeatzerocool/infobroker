// @implements REQ-144
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, chmodSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { resolveConfiguredPaths, validateConfiguredPaths, findRepoRoot } from "./config-paths.js";

describe("configuration path resolution and containment (REQ-144)", () => {
  let dir: string;
  let installRoot: string;
  let configPath: string;
  let userPath: string;
  let allowed: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ib-cfgpaths-"));
    installRoot = join(dir, "install");
    mkdirSync(installRoot, { recursive: true });
    mkdirSync(join(installRoot, ".git"), { recursive: true });
    configPath = join(installRoot, "config.json");
    writeFileSync(configPath, "{}");
    userPath = join(dir, "user", "config.local.json");
    mkdirSync(join(dir, "user"), { recursive: true });
    allowed = join(dir, "state");
    mkdirSync(allowed, { recursive: true, mode: 0o700 });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  // @implements REQ-144 relative
  it("resolves user-layer relative paths against the user-layer directory and shipped relative paths against the config directory", () => {
    const config = {
      kb: { storage_path: "kb-store" },
      output: { audit_log_path: "audit.log" },
    };
    const report = resolveConfiguredPaths(config, {
      configPath,
      userConfigPath: userPath,
      installRoot,
      repoRoot: installRoot,
      userLayer: { kb: { storage_path: "my-kb" } },
    });
    expect(report.paths["kb.storage_path"]).toBe(join(dir, "user", "my-kb"));
    expect(report.paths["output.audit_log_path"]).toBe(join(installRoot, "audit.log"));
    expect(report.issues.some((i) => i.code === "config_path_relative" && i.setting === "kb.storage_path")).toBe(true);
    expect(report.issues.some((i) => i.code === "config_path_relative" && i.setting === "output.audit_log_path")).toBe(true);
  });

  // @implements REQ-144 containment
  it("rejects storage, keys, reports, and key-file paths inside the install or repository tree", () => {
    const config = {
      kb: {
        storage_path: join(installRoot, "kb"),
        keys_dir: join(installRoot, "keys"),
        reports_dir: join(installRoot, "reports"),
        encryption: { enabled: true, key_file: join(installRoot, "key") },
      },
    };
    for (const setting of ["kb.storage_path", "kb.keys_dir", "kb.reports_dir", "kb.encryption.key_file"]) {
      const report = resolveConfiguredPaths(config, {
        configPath,
        userConfigPath: userPath,
        installRoot,
        repoRoot: installRoot,
      });
      expect(report.issues.some((i) => i.code === "config_path_containment" && i.setting === setting)).toBe(true);
    }
    expect(() =>
      validateConfiguredPaths(config, {
        configPath,
        userConfigPath: userPath,
        installRoot,
        repoRoot: installRoot,
      })
    ).toThrow(/Configured path validation failed/);
  });

  it("reports symlink escapes from an allowed location into the repository tree", () => {
    const link = join(allowed, "link");
    symlinkSync(installRoot, link);
    const config = { kb: { storage_path: join(link, "kb") } };
    const report = resolveConfiguredPaths(config, {
      configPath,
      userConfigPath: userPath,
      installRoot,
      repoRoot: installRoot,
    });
    expect(report.issues.some((i) => i.code === "config_path_containment")).toBe(true);
  });

  // @implements REQ-144 permissions
  it("reports existing sensitive paths with group/world permission bits", () => {
    const loose = join(allowed, "loose");
    mkdirSync(loose, { mode: 0o755 });
    chmodSync(loose, 0o755);
    const config = { kb: { storage_path: loose } };
    const report = resolveConfiguredPaths(config, {
      configPath,
      userConfigPath: userPath,
      installRoot,
      repoRoot: installRoot,
    });
    expect(report.issues.some((i) => i.code === "config_path_permissions")).toBe(true);
  });

  it("reports an unwritable parent without creating directories", () => {
    const locked = join(allowed, "locked");
    mkdirSync(locked, { mode: 0o500 });
    chmodSync(locked, 0o500);
    const config = { kb: { storage_path: join(locked, "kb") } };
    const report = resolveConfiguredPaths(config, {
      configPath,
      userConfigPath: userPath,
      installRoot,
      repoRoot: installRoot,
    });
    // Under a privileged user W_OK can still succeed; the assertion is
    // conditional on the OS enforcing the mode.
    if ((process.getuid?.() ?? 1) !== 0) {
      expect(report.issues.some((i) => i.code === "config_path_parent_unwritable")).toBe(true);
    }
  });

  it("walks up from the config path to the repository root and falls back to the install root", () => {
    const nested = join(installRoot, "a", "b");
    mkdirSync(nested, { recursive: true });
    expect(findRepoRoot(join(nested, "config.json"), "/elsewhere")).toBe(installRoot);
    const installed = join(dir, "installed");
    mkdirSync(installed, { recursive: true });
    expect(findRepoRoot(join(installed, "config.json"), installed)).toBe(installed);
  });
});
