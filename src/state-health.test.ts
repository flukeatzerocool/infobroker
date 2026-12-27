// @implements REQ-111 probe-failure missing-key-lock
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Config } from "./types.js";
import { injectNotices } from "./state-health.js";
import { getKbEncryptionState, getKbStoreStatus, refreshKbStoreStatus } from "./kb.js";

const auditMock = vi.hoisted(() => ({ audit: vi.fn() }));
vi.mock("./audit-log.js", () => auditMock);

const BASE: Config = {
  config_version: 2,
  providers: {
    duckduckgo: {
      tier: "builtin",
      capabilities: ["web_search"],
      rate_limit: { per_second: 0.33 },
      enabled: true,
      priority: 10,
    },
  },
  dispatch: { general_web: ["duckduckgo"] },
  corroboration: {
    max_iterations: 5,
    max_http_calls: 30,
    confidence_threshold: 0.8,
    first_pass_max_results: 10,
    first_pass_max_providers: 5,
    similarity_threshold: 0.3,
  },
  output: { max_chars: 50000, latency_window_size: 100, fallback_depth: 3, max_redirect_hops: 5 },
  kb: {
    storage_path: "/tmp/ib-state-health-kb",
    embedding_model: "signed-hash-tfidf",
    chunk_size: 512,
    chunk_overlap: 64,
    auto_index: true,
    default_collection: "default",
    max_results: 50,
    freshness: {
      tiers: { stable: { decay_hours: 720, expiry_hours: 0 } },
      auto_classify: true,
      default_tier: "stable",
    },
    maintenance_interval_minutes: 60,
    kb_first_relevance_threshold: 0.3,
    kb_first_confidence_threshold: 0.5,
  },
  state: { auto_migrate_config: false, update_check: false },
};

function result(text: string) {
  return { content: [{ type: "text", text }] };
}

function injectText(text: string, notices: Parameters<typeof injectNotices>[1]): string {
  const output = injectNotices(result(text), notices);
  return (output as { content: Array<{ text: string }> }).content[0].text;
}

describe("notice injection (REQ-111)", () => {
  const notice = {
    code: "config_migration_pending",
    severity: "action_required" as const,
    message: "migration pending",
    remediation: "run reload_config",
  };

  it("adds notices to an OK envelope", () => {
    const text = `[OK] ${JSON.stringify({ status: "ok", provider: "x", results: [] })}`;
    const output = injectText(text, [notice]);
    expect(JSON.parse(output.slice(5)).notices).toEqual([notice]);
  });

  it("keeps the injected envelope pretty-printed", () => {
    const text = `[OK] ${JSON.stringify({ status: "ok", provider: "x", results: [{ title: "t" }] })}`;
    const output = injectText(text, [notice]);
    expect(output).toContain("\n  \"status\"");
    expect(output.split("\n").length).toBeGreaterThan(1);
  });

  it("leaves an OK envelope byte-identical when there are no notices", () => {
    const text = `[OK] ${JSON.stringify({ status: "ok", provider: "x", results: [] })}`;
    expect(injectText(text, [])).toBe(text);
  });

  it("leaves error and non-JSON content unchanged", () => {
    const errText = `[ERROR] ${JSON.stringify({ status: "error", provider: "x", error: { code: "x", message: "m", remediation: "r" } })}`;
    expect(injectText(errText, [notice])).toBe(errText);
    expect(injectText("plain text", [notice])).toBe("plain text");
  });

  it("is idempotent when notices are already present", () => {
    const text = `[OK] ${JSON.stringify({ status: "ok", provider: "x", results: [], notices: [notice] })}`;
    expect(injectText(text, [notice])).toBe(text);
  });

  it("merges payload notices: action-required state first, then payload, deduped by code, capped at five", () => {
    const action = { ...notice, code: "state_action", message: "state action" };
    const infoA = { ...notice, code: "state_info_a", severity: "info" as const, message: "state info a" };
    const infoB = { ...notice, code: "state_info_b", severity: "info" as const, message: "state info b" };
    const payloadAction = { ...notice, code: "state_action", message: "payload action" };
    const payloadInfo = { ...notice, code: "payload_info", severity: "info" as const, message: "payload info" };
    const text = `[OK] ${JSON.stringify({ status: "ok", provider: "x", results: [], notices: [payloadAction, payloadInfo] })}`;
    const parsed = JSON.parse(injectText(text, [infoA, action, infoB]).slice(5)) as { notices: Array<{ code: string; message: string }> };
    expect(parsed.notices.map((n) => n.code)).toEqual(["state_action", "payload_info", "state_info_a", "state_info_b"]);
    expect(parsed.notices[0]?.message).toBe("state action");
  });

  it("caps five merged notices by dropping the tail", () => {
    const stateNotices = Array.from({ length: 6 }, (_, i) => ({
      ...notice,
      code: `state_${i}`,
      severity: i === 0 ? ("action_required" as const) : ("info" as const),
    }));
    const payloadNotice = { ...notice, code: "payload", severity: "info" as const };
    const text = `[OK] ${JSON.stringify({ status: "ok", provider: "x", results: [], notices: [payloadNotice] })}`;
    const parsed = JSON.parse(injectText(text, stateNotices).slice(5)) as { notices: Array<{ code: string }> };
    expect(parsed.notices.map((n) => n.code)).toEqual(["state_0", "payload", "state_1", "state_2", "state_3"]);
  });
});

describe("knowledge-base lock visibility (REQ-111)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ib-kb-lock-health-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    delete process.env["INFOBROKER_CONFIG"];
    delete process.env["INFOBROKER_CONFIG_LOCAL"];
    vi.resetModules();
  });

  it("reports a newer-format store as locked with marker and a prepended notice", async () => {
    const kbDir = join(dir, "kb");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(kbDir, { recursive: true, mode: 0o700 });
    const header = Buffer.alloc(100);
    header.write("SQLite format 3\0", 0, "binary");
    header.writeUInt32BE(99, 60);
    writeFileSync(join(kbDir, "vector-store.sqlite"), header);
    const base = JSON.parse(JSON.stringify(BASE)) as typeof BASE;
    base.kb = { ...base.kb!, storage_path: kbDir };
    writeFileSync(join(dir, "config.json"), JSON.stringify(base));
    process.env["INFOBROKER_CONFIG"] = join(dir, "config.json");
    process.env["INFOBROKER_CONFIG_LOCAL"] = join(dir, "config.local.json");
    vi.resetModules();
    const config = await import("./config.js");
    config.loadConfig();
    const kb = await import("./kb.js");
    kb.refreshKbStoreStatus(config.getConfig().kb);
    const status = kb.getKbStoreStatus();
    expect(status.state).toBe("locked");
    expect(status.storage_format).toBe("unknown");
    expect(status.format_marker).toBe(99);
    expect(status.supported_format).toBe(2);
    expect(status.lock?.code).toBe("kb_store_newer_format");
    expect(status.lock?.message).toContain("newer version (format 99)");
    expect(status.lock?.remediation).toMatch(/store has not been modified/);

    const health = await import("./state-health.js");
    const notices = health.collectNotices();
    expect(notices[0]?.code).toBe("kb_store_locked");
    expect(notices[0]?.severity).toBe("action_required");
    expect(notices[0]?.details).toEqual({ reason: status.lock?.message });
    const state = health.computeStateHealth();
    expect(state.kb.storage_format).toBe("unknown");
    expect(state.kb.format_marker).toBe(99);
    expect(state.kb.supported_format).toBe(2);
    expect(state.kb.lock?.code).toBe("kb_store_newer_format");
  });
});

describe("knowledge-base lock probe and pre-handshake status (REQ-111)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ib-kb-probe-lock-"));
    auditMock.audit.mockClear();
    delete process.env["INFOBROKER_KB_KEY"];
    delete process.env["INFOBROKER_KB_PASSPHRASE"];
  });
  afterEach(() => {
    refreshKbStoreStatus(undefined);
    auditMock.audit.mockClear();
    rmSync(dir, { recursive: true, force: true });
    delete process.env["INFOBROKER_CONFIG"];
    delete process.env["INFOBROKER_CONFIG_LOCAL"];
  });

  it("reports a thrown probe/path error as locked/unknown with config_error and audits once per message", () => {
    const kb = { ...BASE.kb!, storage_path: "bad\npath" };
    refreshKbStoreStatus(kb);
    const status = getKbStoreStatus();
    expect(status.state).toBe("locked");
    expect(status.storage_format).toBe("unknown");
    expect(status.format_marker).toBeNull();
    expect(status.supported_format).toBe(2);
    expect(status.lock?.code).toBe("config_error");
    expect(status.lock?.message).toContain("probe failed");
    expect(status.lock?.remediation).toMatch(/storage path|permissions/i);

    refreshKbStoreStatus(kb);
    expect(getKbStoreStatus().state).toBe("locked");
    const probeAudits = auditMock.audit.mock.calls.filter(([event]) => event === "kb_store_probe_failed");
    expect(probeAudits).toHaveLength(1);
  });

  it("reports a pre-handshake missing-key lock and marks encryption locked before initKb", () => {
    const kb = {
      ...BASE.kb!,
      storage_path: join(dir, "kb-missing-key"),
      encryption: { enabled: true },
    };
    refreshKbStoreStatus(kb);
    const status = getKbStoreStatus();
    expect(status.state).toBe("locked");
    expect(status.lock?.code).toBe("config_error");
    expect(status.lock?.message).toBe("Knowledge base encryption is enabled but no key is available");
    expect(status.lock?.remediation).toBe(
      "Set INFOBROKER_KB_KEY / INFOBROKER_KB_PASSPHRASE or kb.encryption.key_file, then reload."
    );
    expect(getKbEncryptionState()).toBe("locked");
  });
});

describe("state health with a stale user layer (REQ-111)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ib-state-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    delete process.env["INFOBROKER_CONFIG"];
    delete process.env["INFOBROKER_CONFIG_LOCAL"];
    vi.resetModules();
  });

  it("emits no notices for a clean configuration", async () => {
    writeFileSync(join(dir, "config.json"), JSON.stringify(BASE));
    process.env["INFOBROKER_CONFIG"] = join(dir, "config.json");
    process.env["INFOBROKER_CONFIG_LOCAL"] = join(dir, "config.local.json");
    vi.resetModules();
    const config = await import("./config.js");
    config.loadConfig();
    const health = await import("./state-health.js");
    expect(health.collectNotices()).toEqual([]);
  });

  it("reports migration and unrecognized-key notices", async () => {
    writeFileSync(join(dir, "config.json"), JSON.stringify(BASE));
    writeFileSync(join(dir, "config.local.json"), JSON.stringify({ config_version: 0, frobnicate: true }));
    process.env["INFOBROKER_CONFIG"] = join(dir, "config.json");
    process.env["INFOBROKER_CONFIG_LOCAL"] = join(dir, "config.local.json");
    vi.resetModules();
    const config = await import("./config.js");
    config.loadConfig();
    const health = await import("./state-health.js");
    const notices = health.collectNotices();
    const codes = notices.map((n) => n.code);
    expect(codes).toContain("config_migration_pending");
    expect(codes).toContain("config_key_unrecognized");
    const unrecognized = notices.find((n) => n.code === "config_key_unrecognized");
    expect(unrecognized?.remediation).toContain("without rejecting the configuration");
    expect(unrecognized?.remediation).not.toMatch(/deferred|future config_version/);
  });

  it("reports an obsolete kb.store_backend option", async () => {
    writeFileSync(join(dir, "config.json"), JSON.stringify(BASE));
    writeFileSync(join(dir, "config.local.json"), JSON.stringify({ kb: { store_backend: "json" } }));
    process.env["INFOBROKER_CONFIG"] = join(dir, "config.json");
    process.env["INFOBROKER_CONFIG_LOCAL"] = join(dir, "config.local.json");
    vi.resetModules();
    const config = await import("./config.js");
    config.loadConfig();
    const health = await import("./state-health.js");
    const notices = health.collectNotices();
    const codes = notices.map((n) => n.code);
    expect(codes).toContain("config_key_removed");
    // The obsolete key must not also raise a pending-migration notice.
    expect(codes.filter((code) => code === "config_key_removed")).toHaveLength(1);
    expect(codes).not.toContain("config_migration_pending");
    expect(notices.find((n) => n.code === "config_key_removed")?.severity).toBe("action_required");
  });

  it("reports nested unrecognized keys through the drift notice", async () => {
    writeFileSync(join(dir, "config.json"), JSON.stringify(BASE));
    writeFileSync(join(dir, "config.local.json"), JSON.stringify({ output: { max_chars_typo: 1 } }));
    process.env["INFOBROKER_CONFIG"] = join(dir, "config.json");
    process.env["INFOBROKER_CONFIG_LOCAL"] = join(dir, "config.local.json");
    vi.resetModules();
    const config = await import("./config.js");
    config.loadConfig();
    const health = await import("./state-health.js");
    const notice = health.collectNotices().find((n) => n.code === "config_key_unrecognized");
    expect(notice?.message).toContain("output.max_chars_typo");
    expect(notice?.remediation).toContain("without rejecting the configuration");
    expect(notice?.remediation).not.toMatch(/deferred|future config_version/);
  });

  it("surfaces a degraded startup through state health", async () => {
    writeFileSync(join(dir, "config.json"), JSON.stringify(BASE));
    writeFileSync(join(dir, "config.local.json"), JSON.stringify({ output: { fallback_depth: 0 } }));
    process.env["INFOBROKER_CONFIG"] = join(dir, "config.json");
    process.env["INFOBROKER_CONFIG_LOCAL"] = join(dir, "config.local.json");
    vi.resetModules();
    const config = await import("./config.js");
    config.loadConfig();
    const health = await import("./state-health.js");
    expect(health.collectNotices().map((n) => n.code)).toContain("config_invalid_startup");
  });
});

describe("cooldown notices (REQ-111a)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ib-cooldown-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    delete process.env["INFOBROKER_CONFIG"];
    delete process.env["INFOBROKER_CONFIG_LOCAL"];
    vi.resetModules();
  });

  it("reports an active cooldown as an info notice", async () => {
    writeFileSync(join(dir, "config.json"), JSON.stringify(BASE));
    process.env["INFOBROKER_CONFIG"] = join(dir, "config.json");
    process.env["INFOBROKER_CONFIG_LOCAL"] = join(dir, "config.local.json");
    vi.resetModules();
    const config = await import("./config.js");
    config.loadConfig();
    const cooldown = await import("./cooldown.js");
    cooldown.markCooldown("duckduckgo", 5000);
    const health = await import("./state-health.js");
    const notice = health.collectNotices().find((n) => n.code === "provider_cooldown");
    expect(notice?.severity).toBe("info");
    expect(notice?.details).toEqual({ provider: "duckduckgo", remaining_ms: expect.any(Number) });
  });

  it("keeps action-required notices ahead of cooldown notices", async () => {
    writeFileSync(join(dir, "config.json"), JSON.stringify(BASE));
    writeFileSync(join(dir, "config.local.json"), JSON.stringify({ config_version: 0 }));
    process.env["INFOBROKER_CONFIG"] = join(dir, "config.json");
    process.env["INFOBROKER_CONFIG_LOCAL"] = join(dir, "config.local.json");
    vi.resetModules();
    const config = await import("./config.js");
    config.loadConfig();
    const cooldown = await import("./cooldown.js");
    cooldown.markCooldown("duckduckgo", 5000);
    const health = await import("./state-health.js");
    const codes = health.collectNotices().map((n) => n.code);
    expect(codes.indexOf("config_migration_pending")).toBeGreaterThanOrEqual(0);
    expect(codes.indexOf("config_migration_pending")).toBeLessThan(codes.indexOf("provider_cooldown"));
  });
});

describe("override shadow notices (REQ-142)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ib-shadow-"));
    process.env["INFOBROKER_STATE_DIR"] = join(dir, "state");
    const base = JSON.parse(JSON.stringify(BASE));
    writeFileSync(join(dir, "config.json"), JSON.stringify(base));
    writeFileSync(join(dir, "config.local.json"), JSON.stringify({ output: { max_chars: 40000 } }));
    process.env["INFOBROKER_CONFIG"] = join(dir, "config.json");
    process.env["INFOBROKER_CONFIG_LOCAL"] = join(dir, "config.local.json");
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    delete process.env["INFOBROKER_CONFIG"];
    delete process.env["INFOBROKER_CONFIG_LOCAL"];
    delete process.env["INFOBROKER_STATE_DIR"];
    vi.resetModules();
  });

  it("reports masked changes in state health and keeps the shadow notice when drift would fill the cap", async () => {
    vi.resetModules();
    let config = await import("./config.js");
    config.loadConfig();
    // Simulate an update changing a scalar and array shipped default.
    const updated = JSON.parse(JSON.stringify(BASE));
    updated.output.max_chars = 60000;
    updated.providers.duckduckgo.languages = ["en", "de"];
    writeFileSync(join(dir, "config.json"), JSON.stringify(updated));
    vi.resetModules();
    config = await import("./config.js");
    config.loadConfig();
    const health = await import("./state-health.js");
    const healthState = health.computeStateHealth();
    expect(healthState.config.shipped_changes.map((e) => e.path)).toContain("output.max_chars");
    expect(healthState.config.shipped_changes.find((e) => e.path === "output.max_chars")?.masked).toBe(true);
    const codes = health.collectNotices().map((n) => n.code);
    expect(codes).toContain("config_override_shadowed");
  });
});

describe("array replacement notice and effective override counts (REQ-142a)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ib-array-"));
    process.env["INFOBROKER_STATE_DIR"] = join(dir, "state");
    const base = JSON.parse(JSON.stringify(BASE));
    writeFileSync(join(dir, "config.json"), JSON.stringify(base));
    writeFileSync(
      join(dir, "config.local.json"),
      JSON.stringify({ dispatch: { general_web: [] }, output: { max_chars: 40000 } })
    );
    process.env["INFOBROKER_CONFIG"] = join(dir, "config.json");
    process.env["INFOBROKER_CONFIG_LOCAL"] = join(dir, "config.local.json");
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    delete process.env["INFOBROKER_CONFIG"];
    delete process.env["INFOBROKER_CONFIG_LOCAL"];
    delete process.env["INFOBROKER_STATE_DIR"];
    vi.resetModules();
  });

  it("reports a nested array replacement by full dot path and counts overrides", async () => {
    vi.resetModules();
    const config = await import("./config.js");
    config.loadConfig();
    expect(config.getConfigArrayReplacements()).toContain("dispatch.general_web");
    const health = await import("./state-health.js");
    const notices = health.collectNotices();
    const arrayNotice = notices.find((n) => n.code === "config_override_array");
    expect(arrayNotice?.message).toContain("dispatch.general_web");
    const state = health.computeStateHealth();
    expect(state.config.effective_override_count).toBeGreaterThan(0);
    expect(state.config.effective_override_paths).toContain("output.max_chars");
  });
});

describe("configuration path notices and resolved paths (REQ-144)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ib-paths-health-"));
    process.env["INFOBROKER_STATE_DIR"] = join(dir, "state");
    const base = JSON.parse(JSON.stringify(BASE));
    base.kb.storage_path = "relative-kb";
    writeFileSync(join(dir, "config.json"), JSON.stringify(base));
    process.env["INFOBROKER_CONFIG"] = join(dir, "config.json");
    process.env["INFOBROKER_CONFIG_LOCAL"] = join(dir, "config.local.json");
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    delete process.env["INFOBROKER_CONFIG"];
    delete process.env["INFOBROKER_CONFIG_LOCAL"];
    delete process.env["INFOBROKER_STATE_DIR"];
    vi.resetModules();
  });

  it("reports relative paths and resolved paths without failing startup", async () => {
    vi.resetModules();
    const config = await import("./config.js");
    config.loadConfig();
    const health = await import("./state-health.js");
    const notices = health.collectNotices();
    expect(notices.map((n) => n.code)).toContain("config_path_relative");
    const state = health.computeStateHealth();
    expect(state.config.paths["kb.storage_path"]).toContain("relative-kb");
    expect(state.config.path_issues.some((issue) => issue.code === "config_path_relative")).toBe(true);
  });
});

describe("startup safe fallback notice (REQ-145)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ib-safety-health-"));
    process.env["INFOBROKER_STATE_DIR"] = join(dir, "state");
    writeFileSync(join(dir, "config.json"), JSON.stringify(BASE));
    writeFileSync(
      join(dir, "config.local.json"),
      JSON.stringify({ output: { fallback_depth: 0 }, content_policy: { mode: "block" } })
    );
    process.env["INFOBROKER_CONFIG"] = join(dir, "config.json");
    process.env["INFOBROKER_CONFIG_LOCAL"] = join(dir, "config.local.json");
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    delete process.env["INFOBROKER_CONFIG"];
    delete process.env["INFOBROKER_CONFIG_LOCAL"];
    delete process.env["INFOBROKER_STATE_DIR"];
    vi.resetModules();
  });

  it("reports preserved safety keys without raw values in the startup notice", async () => {
    vi.resetModules();
    const config = await import("./config.js");
    config.loadConfig();
    const health = await import("./state-health.js");
    const notice = health.collectNotices().find((n) => n.code === "config_invalid_startup");
    expect(notice?.message).toMatch(/safe fallback/);
    expect(notice?.message).toContain("content_policy.mode");
    expect(health.computeStateHealth().config.startup_error?.preserved_safety_keys).toContain("content_policy.mode");
  });
});

describe("backup inventory in state health (REQ-148)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ib-backup-health-"));
    process.env["INFOBROKER_STATE_DIR"] = join(dir, "state");
    const base = JSON.parse(JSON.stringify(BASE));
    base.kb.storage_path = join(dir, "kb");
    writeFileSync(join(dir, "config.json"), JSON.stringify(base));
    process.env["INFOBROKER_CONFIG"] = join(dir, "config.json");
    process.env["INFOBROKER_CONFIG_LOCAL"] = join(dir, "config.local.json");
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    delete process.env["INFOBROKER_CONFIG"];
    delete process.env["INFOBROKER_CONFIG_LOCAL"];
    delete process.env["INFOBROKER_STATE_DIR"];
    vi.resetModules();
  });

  it("reports empty backups without failing and summarizes populated backups", async () => {
    vi.resetModules();
    let config = await import("./config.js");
    config.loadConfig();
    let health = await import("./state-health.js");
    let state = health.computeStateHealth();
    expect(state.backups.config.count).toBe(0);
    expect(state.backups.kb.count).toBe(0);

    writeFileSync(join(dir, "config.local.json.bak-2026-12-17T00-00-00-000Z-abc"), "backup layer");
    const kbDir = join(dir, "kb");
    const { mkdirSync, readdirSync } = await import("node:fs");
    mkdirSync(kbDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(kbDir, "vector-store.pre-format-1.sqlite"), "kb backup");
    vi.resetModules();
    config = await import("./config.js");
    config.loadConfig();
    health = await import("./state-health.js");
    state = health.computeStateHealth();
    expect(state.backups.config.count).toBe(1);
    expect(state.backups.config.total_bytes).toBeGreaterThan(0);
    expect(state.backups.kb.count).toBe(1);
    expect(readdirSync(dir).some((name) => name.includes(".bak-"))).toBe(true);
  });
});

describe("array override notice accuracy (CR-16)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ib-array-override-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    delete process.env["INFOBROKER_CONFIG"];
    delete process.env["INFOBROKER_CONFIG_LOCAL"];
    vi.resetModules();
  });

  const arrayBase = (): Config => ({
    ...structuredClone(BASE),
    providers: {
      ...structuredClone(BASE.providers),
      wikipedia: {
        tier: "free_http",
        capabilities: ["web_search", "encyclopedia"],
        rate_limit: {},
        enabled: true,
        priority: 20,
      },
    },
    dispatch: { general_web: ["duckduckgo", "wikipedia"] },
    reserve: ["wikipedia"],
    corroboration: {
      ...structuredClone(BASE.corroboration),
      modality_markers: { reported: ["said"], speculative: ["may"] },
    },
  });

  async function noticesFor(layer: unknown): Promise<Array<{ code: string; severity: string }>> {
    writeFileSync(join(dir, "config.json"), JSON.stringify(arrayBase()));
    writeFileSync(join(dir, "config.local.json"), JSON.stringify(layer));
    process.env["INFOBROKER_CONFIG"] = join(dir, "config.json");
    process.env["INFOBROKER_CONFIG_LOCAL"] = join(dir, "config.local.json");
    vi.resetModules();
    const config = await import("./config.js");
    config.loadConfig();
    const health = await import("./state-health.js");
    return health.collectNotices().map((n) => ({ code: n.code, severity: n.severity }));
  }

  it("marks a replaced dispatch chain or reserve array action_required", async () => {
    for (const layer of [
      { dispatch: { general_web: ["wikipedia", "duckduckgo"] } },
      { reserve: [] },
    ]) {
      const notice = (await noticesFor(layer)).find((n) => n.code === "config_override_array");
      expect(notice?.severity, JSON.stringify(layer)).toBe("action_required");
    }
  });

  it("keeps a benign array replacement informational", async () => {
    const notice = (await noticesFor({
      corroboration: { modality_markers: { reported: ["stated"], speculative: ["may"] } },
    })).find((n) => n.code === "config_override_array");
    expect(notice?.severity).toBe("info");
  });

  it("emits no array notice when the user layer repeats the shipped array", async () => {
    const notices = await noticesFor({
      dispatch: { general_web: ["duckduckgo", "wikipedia"] },
      reserve: ["wikipedia"],
      corroboration: { modality_markers: { reported: ["said"], speculative: ["may"] } },
    });
    expect(notices.map((n) => n.code)).not.toContain("config_override_array");
  });
});
