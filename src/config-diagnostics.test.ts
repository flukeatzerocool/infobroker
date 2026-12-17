// @implements REQ-142
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  observeShippedConfig,
  diffShippedConfigs,
  userMasksPath,
  leafHashes,
  baselineFilePath,
  effectiveOverrideReport,
} from "./config-diagnostics.js";

describe("shipped configuration baseline and masked overrides (REQ-142)", () => {
  let dir: string;
  let configPath: string;
  let stateDir: string;
  const savedState = process.env["INFOBROKER_STATE_DIR"];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ib-diag-"));
    configPath = join(dir, "config.json");
    stateDir = join(dir, "state");
    process.env["INFOBROKER_STATE_DIR"] = stateDir;
  });

  afterEach(() => {
    if (savedState === undefined) delete process.env["INFOBROKER_STATE_DIR"];
    else process.env["INFOBROKER_STATE_DIR"] = savedState;
    rmSync(dir, { recursive: true, force: true });
  });

  it("records an owner-only first-load baseline with no changes reported", () => {
    const base = { output: { max_chars: 50000, fallback_depth: 3 }, providers: { duckduckgo: { enabled: true } } };
    const report = observeShippedConfig(base, null, configPath);
    expect(report.changedPaths).toEqual([]);
    expect(report.maskedChanges).toEqual([]);
    expect(existsSync(baselineFilePath())).toBe(true);
    expect(statSync(baselineFilePath()).mode & 0o777).toBe(0o600);
    const stored = JSON.parse(readFileSync(baselineFilePath(), "utf-8")) as { entries: Record<string, { leaves: Record<string, string> }> };
    const entry = Object.values(stored.entries)[0]!;
    expect(Object.keys(entry.leaves).sort()).toEqual(["output.fallback_depth", "output.max_chars", "providers.duckduckgo.enabled"]);
    expect(JSON.stringify(entry.leaves)).not.toContain("50000");
  });

  it("is quiet on an unchanged load", () => {
    const base = { output: { max_chars: 50000 } };
    observeShippedConfig(base, { output: { max_chars: 40000 } }, configPath);
    const second = observeShippedConfig(base, { output: { max_chars: 40000 } }, configPath);
    expect(second.changedPaths).toEqual([]);
    expect(second.maskedChanges).toEqual([]);
  });

  it("reports changed scalar and array defaults masked by overrides", () => {
    const before = { output: { max_chars: 50000 }, providers: { duckduckgo: { languages: ["en"] } } };
    observeShippedConfig(before, null, configPath);
    const after = { output: { max_chars: 60000 }, providers: { duckduckgo: { languages: ["en", "de"] } } };
    const user = { output: { max_chars: 40000 }, providers: { duckduckgo: { languages: ["fr"] } } };
    const report = observeShippedConfig(after, user, configPath);
    expect(report.changedPaths).toEqual(["output.max_chars", "providers.duckduckgo.languages"]);
    expect(report.maskedChanges).toEqual(["output.max_chars", "providers.duckduckgo.languages"]);
    expect(report.entries).toEqual([
      expect.objectContaining({ path: "output.max_chars", masked: true }),
      expect.objectContaining({ path: "providers.duckduckgo.languages", masked: true }),
    ]);
    // The next start with the same shipped config is quiet.
    expect(observeShippedConfig(after, user, configPath).changedPaths).toEqual([]);
  });

  it("does not mask a clean layer that adopts the new default", () => {
    observeShippedConfig({ output: { max_chars: 50000 } }, null, configPath);
    const report = observeShippedConfig(
      { output: { max_chars: 60000 } },
      { output: { max_chars: 40000 } },
      configPath
    );
    // This user sets the changed path, so it is masked; null layer is clean.
    expect(report.maskedChanges).toEqual(["output.max_chars"]);
    const clean = observeShippedConfig({ output: { max_chars: 70000 } }, { output: { fallback_depth: 4 } }, configPath);
    expect(clean.changedPaths).toEqual(["output.max_chars"]);
    expect(clean.maskedChanges).toEqual([]);
  });

  it("redacts credential-like values in summaries", () => {
    observeShippedConfig({ providers: { duckduckgo: { endpoint: "https://old.example/search" } } }, null, configPath);
    const report = observeShippedConfig(
      { providers: { duckduckgo: { endpoint: "https://new.example/search", auth_env: "NEW_TOKEN" } } },
      null,
      configPath
    );
    const endpoint = report.entries.find((entry) => entry.path === "providers.duckduckgo.endpoint");
    const auth = report.entries.find((entry) => entry.path === "providers.duckduckgo.auth_env");
    expect(endpoint?.current_summary).toBe("[redacted]");
    expect(auth?.current_summary).toBe("[redacted]");
  });

  it("keeps baseline state per resolved config file and caps entries at five", () => {
    for (let i = 0; i < 6; i++) {
      observeShippedConfig({ output: { max_chars: 1000 + i } }, null, join(dir, `config-${i}.json`));
    }
    const stored = JSON.parse(readFileSync(baselineFilePath(), "utf-8")) as { entries: Record<string, unknown> };
    expect(Object.keys(stored.entries)).toHaveLength(5);
    // Another file's baseline is independent.
    const isolated = observeShippedConfig({ output: { max_chars: 9000 } }, null, join(dir, "other.json"));
    expect(isolated.changedPaths).toEqual([]);
  });

  it("does not fail when the baseline file cannot be written", () => {
    // Point INFOBROKER_STATE_DIR at a regular file so directory creation fails.
    const blocker = join(dir, "blocker");
    writeFileSync(blocker, "not a directory");
    process.env["INFOBROKER_STATE_DIR"] = blocker;
    const report = observeShippedConfig({ output: { max_chars: 1 } }, null, configPath);
    expect(report.changedPaths).toEqual([]);
  });

  it("detects leaf hash diffs and user masks at or above a path", () => {
    const prev = leafHashes({ output: { max_chars: 1 } });
    const next = leafHashes({ output: { max_chars: 2 } });
    expect(diffShippedConfigs(prev, next)).toEqual(["output.max_chars"]);
    expect(userMasksPath({ output: { max_chars: 3 } }, "output.max_chars")).toBe(true);
    expect(userMasksPath({ providers: { duckduckgo: "broken" } }, "providers.duckduckgo.enabled")).toBe(true);
    expect(userMasksPath({ output: { fallback_depth: 3 } }, "output.max_chars")).toBe(false);
  });
});

describe("effective override provenance (REQ-142a)", () => {
  it("reports scalar and array overrides with masked-change flags", () => {
    const shipped = { output: { max_chars: 50000 }, dispatch: { general_web: ["duckduckgo"] } };
    const user = { output: { max_chars: 40000 }, dispatch: { general_web: ["wiby"] } };
    const merged = { output: { max_chars: 40000 }, dispatch: { general_web: ["wiby"] } };
    const report = effectiveOverrideReport(merged, shipped, user, ["output.max_chars"]);
    expect(report.total).toBe(2);
    expect(report.truncated).toBe(0);
    expect(report.overrides.find((o) => o.path === "output.max_chars")).toEqual({
      path: "output.max_chars",
      source: "user",
      effective_value: 40000,
      shipped_value: 50000,
      masked_change: true,
    });
    expect(report.overrides.find((o) => o.path === "dispatch.general_web")).toEqual({
      path: "dispatch.general_web",
      source: "user",
      effective_value: ["wiby"],
      shipped_value: ["duckduckgo"],
      masked_change: false,
    });
  });

  // @implements REQ-142a redaction
  it("redacts credential-like path segments and scrubs home paths", () => {
    const report = effectiveOverrideReport(
      { providers: { duckduckgo: { endpoint: "https://secret.example/private", auth_env: "MY_TOKEN" } } },
      { providers: { duckduckgo: { endpoint: "https://old.example/private", auth_env: "OLD_TOKEN" } } },
      {
        providers: { duckduckgo: { endpoint: "https://secret.example/private", auth_env: "MY_TOKEN" } },
        kb: { storage_path: `${process.env["HOME"] ?? "/home/user"}/store` },
      },
      []
    );
    const endpoint = report.overrides.find((o) => o.path === "providers.duckduckgo.endpoint");
    const auth = report.overrides.find((o) => o.path === "providers.duckduckgo.auth_env");
    expect(endpoint?.effective_value).toBe("[redacted]");
    expect(endpoint?.shipped_value).toBe("[redacted]");
    expect(auth?.effective_value).toBe("[redacted]");
    const storage = report.overrides.find((o) => o.path === "kb.storage_path");
    expect(String(storage?.effective_value)).not.toContain(process.env["HOME"] ?? "/home/user");
  });

  // @implements REQ-142a bound
  it("caps the exposed override list at 50 with a truncated count", () => {
    const user: Record<string, unknown> = {};
    const merged: Record<string, unknown> = {};
    for (let i = 0; i < 60; i++) {
      user[`key_${i}`] = i;
      merged[`key_${i}`] = i;
    }
    const report = effectiveOverrideReport(merged, {}, user, []);
    expect(report.overrides).toHaveLength(50);
    expect(report.total).toBe(60);
    expect(report.truncated).toBe(10);
  });
});

describe("baseline survival across install replacement (REQ-142)", () => {
  it("keeps the baseline in the state directory and detects a changed shipped default after reinstall", () => {
    const dir = mkdtempSync(join(tmpdir(), "ib-diag-reinstall-"));
    const stateDir = join(dir, "state");
    const install = join(dir, "install");
    const saved = process.env["INFOBROKER_STATE_DIR"];
    process.env["INFOBROKER_STATE_DIR"] = stateDir;
    try {
      mkdirSync(install, { recursive: true });
      const configPath = join(install, "config.json");
      observeShippedConfig({ output: { max_chars: 50000 } }, null, configPath);
      // Simulated package replacement: same config path, new shipped default.
      rmSync(install, { recursive: true, force: true });
      mkdirSync(install, { recursive: true });
      const report = observeShippedConfig(
        { output: { max_chars: 60000 } },
        { output: { max_chars: 40000 } },
        configPath
      );
      expect(report.changedPaths).toEqual(["output.max_chars"]);
      expect(report.maskedChanges).toEqual(["output.max_chars"]);
      expect(existsSync(baselineFilePath())).toBe(true);
    } finally {
      if (saved === undefined) delete process.env["INFOBROKER_STATE_DIR"];
      else process.env["INFOBROKER_STATE_DIR"] = saved;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
