// @implements REQ-111 REQ-142 REQ-142a REQ-144 REQ-145 REQ-148
// Local state-health assessment and response notices. Everything here is
// computed from already-loaded local state; the only network-dependent input is
// the cached update-check result, which never blocks a response.
import {
  getConfig,
  getStartupConfigIssue,
  getUserConfigDrift,
  getShippedConfigChanges,
  getConfigArrayReplacements,
  getEffectiveOverrideReport,
  getConfiguredPathsReport,
  type StartupConfigIssue,
} from "./config.js";
import type { ConfigDrift } from "./config-migrations.js";
import {
  getKbEncryptionState,
  getKbStoreStatus,
  isKbConfigured,
  kbSupportsClaims,
  kbSupportsReportReceipts,
} from "./kb.js";
import { getUpdateState, type UpdateState } from "./update-check.js";
import { activeCooldowns } from "./cooldown.js";
import type { ToolNotice } from "./types.js";
import { scrub } from "./lib/scrub.js";
import { summarizeBackups, configBackupPatterns, kbBackupPatterns, type BackupSummary } from "./backup-inventory.js";
import { getUserConfigPath } from "./config.js";
import { dirname } from "node:path";

const MAX_NOTICES = 5;

export interface StateHealth {
  config: {
    drift: ConfigDrift | null;
    startup_error: StartupConfigIssue | null;
    auto_migrate_config: boolean;
    shipped_changes: Array<{ path: string; current_summary: string; masked: boolean }>;
    shipped_changes_truncated: boolean;
    effective_override_count: number;
    effective_override_paths: string[];
    effective_override_truncated: boolean;
    paths: Record<string, string>;
    path_issues: Array<{ code: string; setting: string; path: string; message: string }>;
  };
  kb: {
    configured: boolean;
    backend: "sqlite" | null;
    encryption: "enabled" | "disabled" | "locked";
    storage_format: "plaintext" | "encrypted" | "none" | "unknown";
    format_marker: number | null;
    supported_format: number;
    lock: { code: string; message: string; remediation: string } | null;
    supports_claims: boolean;
    supports_report_receipts: boolean;
  };
  update: UpdateState;
  backups: {
    config: BackupSummary;
    kb: BackupSummary;
  };
  notices: ToolNotice[];
}

function summarize(items: string[], limit = 3): string {
  if (items.length <= limit) return items.join(", ");
  return `${items.slice(0, limit).join(", ")} (+${items.length - limit} more)`;
}

function collect(bound: number): ToolNotice[] {
  const actionNotices: ToolNotice[] = [];
  const driftNotices: ToolNotice[] = [];
  const kbStatus = getKbStoreStatus();
  if (kbStatus.state === "locked" && kbStatus.lock) {
    actionNotices.push({
      code: "kb_store_locked",
      severity: "action_required",
      message: kbStatus.lock.message,
      remediation: kbStatus.lock.remediation,
      details: { reason: kbStatus.lock.message },
    });
  }
  const issue = getStartupConfigIssue();
  if (issue) {
    const preserved = issue.preserved_safety_keys ?? [];
    actionNotices.push({
      code: "config_invalid_startup",
      severity: "action_required",
      message:
        preserved.length > 0
          ? `Running on safe fallback (shipped defaults plus preserved stricter safety settings: ${preserved.join(", ")}): ${scrub(issue.message)}`
          : `Running on safe fallback: ${scrub(issue.message)}`,
      remediation: scrub(issue.remediation),
    });
  }

  const drift = getUserConfigDrift();
  if (drift) {
    if (drift.renames.length > 0 || drift.outdatedVersion) {
      const pieces: string[] = [];
      if (drift.outdatedVersion) pieces.push(`schema v${drift.declaredVersion} → v${drift.currentVersion}`);
      if (drift.renames.length > 0) pieces.push(summarize(drift.renames.map((r) => `${r.from} → ${r.to}`)));
      driftNotices.push({
        code: "config_migration_pending",
        severity: "action_required",
        message: `User config migration pending: ${pieces.join("; ")}.`,
        remediation:
          "Run infobroker_reload_config with migrate: true (backs up config.local.json first), or set state.auto_migrate_config: true.",
      });
    }
    if (drift.deprecated.length > 0) {
      driftNotices.push({
        code: "config_key_deprecated",
        severity: "action_required",
        message: `Deprecated user config key: ${summarize(drift.deprecated.map((d) => `${d.path} → ${d.replacement}`))}.`,
        remediation: "Replace the deprecated key in config.local.json manually; it is not rewritten automatically.",
      });
    }
    if (drift.removals.length > 0) {
      // One notice per obsolete key: dropping the key needs operator action,
      // so this is action_required rather than an informational duplicate.
      driftNotices.push({
        code: "config_key_removed",
        severity: "action_required",
        message: `Obsolete user config key: ${summarize(drift.removals.map((r) => r.path))}.`,
        remediation:
          "Run infobroker_reload_config with migrate: true to drop it; a legacy vector-store.json migrates automatically.",
      });
    }
    if (drift.unrecognized.length > 0 || drift.nestedUnrecognized.length > 0) {
      const paths = [...drift.unrecognized, ...drift.nestedUnrecognized];
      driftNotices.push({
        code: "config_key_unrecognized",
        severity: "action_required",
        message: `Unrecognized user config key(s): ${summarize(paths, 5)}.`,
        remediation:
          "Remove or correct these keys in config.local.json; they are retained and ignored without rejecting the configuration.",
      });
    }
  }

  const pathsReport = getConfiguredPathsReport();
  const pathNotices: ToolNotice[] = [];
  const issueGroups = new Map<string, typeof pathsReport.issues>();
  for (const issue of pathsReport.issues) {
    const existing = issueGroups.get(issue.code) ?? [];
    existing.push(issue);
    issueGroups.set(issue.code, existing);
  }
  for (const [code, issues] of [...issueGroups.entries()].slice(0, 3)) {
    pathNotices.push({
      code,
      severity: "action_required",
      message: `${issues[0]!.message} Affected setting(s): ${summarize([...new Set(issues.map((i) => i.setting))], 3)}.`,
      remediation: scrub(issues[0]!.remediation),
    });
  }

  const shipped = getShippedConfigChanges();
  const shadowNotice: ToolNotice | null =
    shipped.maskedChanges.length > 0
      ? {
          code: "config_override_shadowed",
          severity: "info",
          message: `User overrides mask changed shipped defaults: ${summarize(shipped.maskedChanges, 3)}.`,
          remediation:
            "Review the overridden keys in config.local.json; an override hides a changed shipped default until you update or remove it.",
        }
      : null;
  const arrayPaths = getConfigArrayReplacements();
  const dangerousArray = arrayPaths.some((path) => path === "reserve" || path.startsWith("dispatch."));
  const arrayNotice: ToolNotice | null =
    arrayPaths.length > 0
      ? {
          code: "config_override_array",
          severity: dangerousArray ? "action_required" : "info",
          message: `User layer replaces shipped arrays: ${summarize(arrayPaths, 3)}.`,
          remediation:
            "Edit config.local.json to preserve untaken entries, restore reserve/configured search providers, or prefer dispatch_append for dispatch chains.",
        }
      : null;

  // REQ-111/REQ-142: keep slots for the override notices. When config notices
  // would fill the cap, merge the existing drift notices into one summary.
  const reservedExtra = (shadowNotice ? 1 : 0) + (arrayNotice ? 1 : 0);
  if (
    reservedExtra > 0 &&
    actionNotices.length + driftNotices.length + pathNotices.length + reservedExtra > MAX_NOTICES &&
    driftNotices.length + pathNotices.length > 1
  ) {
    driftNotices.length = 0;
    pathNotices.length = 0;
    const pieces: string[] = [];
    if (drift?.outdatedVersion) pieces.push(`schema v${drift.declaredVersion} → v${drift.currentVersion}`);
    if (drift && drift.renames.length > 0) pieces.push(summarize(drift.renames.map((r) => `${r.from} → ${r.to}`)));
    if (drift && drift.deprecated.length > 0) pieces.push(summarize(drift.deprecated.map((d) => d.path)));
    if (drift && drift.removals.length > 0) pieces.push(summarize(drift.removals.map((r) => r.path)));
    if (drift && drift.unrecognized.length > 0) pieces.push(summarize(drift.unrecognized, 5));
    if (drift && drift.nestedUnrecognized.length > 0) pieces.push(summarize(drift.nestedUnrecognized, 5));
    for (const [code, issues] of issueGroups) {
      pieces.push(`${code} (${summarize([...new Set(issues.map((i) => i.setting))], 3)})`);
    }
    driftNotices.push({
      code: "config_drift_summary",
      severity: "action_required",
      message: `User config drift: ${pieces.join("; ")}.`,
      remediation: "Review config.local.json, then run infobroker_reload_config with migrate: true.",
    });
  }

  const infoNotices: ToolNotice[] = [];
  const update = getUpdateState();
  if (update.status === "available" && update.latest_version) {
    infoNotices.push({
      code: "update_available",
      severity: "info",
      message: `Infobroker ${update.latest_version} is available (running ${update.current_version}).`,
      remediation: "Update from the source repository or npm, then restart the server. No update is applied automatically.",
    });
  }

  // REQ-111a: cooldowns are informational and follow action-required notices,
  // so a config problem is never crowded out by a transient provider hold-off.
  const cooldownNotices: ToolNotice[] = [];
  for (const cooling of activeCooldowns().slice(0, 2)) {
    const seconds = Math.ceil(cooling.remaining_ms / 1000);
    cooldownNotices.push({
      code: "provider_cooldown",
      severity: "info",
      message: `${cooling.provider} is cooling down for ${seconds}s.`,
      remediation:
        "The hold-off is automatic; retry after it expires, or use infobroker_inspect_providers action=health to confirm provider status.",
      details: { provider: cooling.provider, remaining_ms: cooling.remaining_ms },
    });
  }

  // Ordering: startup/config action-required, drift/path notices,
  // config_override_shadowed, then update/cooldown info.
  const notices: ToolNotice[] = [
    ...actionNotices,
    ...driftNotices,
    ...pathNotices,
    ...(shadowNotice ? [shadowNotice] : []),
    ...(arrayNotice ? [arrayNotice] : []),
    ...infoNotices,
    ...cooldownNotices,
  ];
  return notices.slice(0, bound);
}

/** REQ-111: bounded, stable notices for the current local state. */
export function collectNotices(): ToolNotice[] {
  try {
    return collect(MAX_NOTICES);
  } catch {
    // A notice must never turn a successful tool call into an error.
    return [];
  }
}

function summarizeStateBackups(): { config: BackupSummary; kb: BackupSummary } {
  const config = getConfig();
  const userConfigPath = getUserConfigPath();
  const configuredPaths = getConfiguredPathsReport().paths;
  const storagePath =
    configuredPaths["kb.storage_path"] ??
    (config.kb ? config.kb.storage_path : undefined);
  const locations = [];
  if (userConfigPath) {
    locations.push({
      kind: "config" as const,
      dir: dirname(userConfigPath),
      patterns: configBackupPatterns(userConfigPath),
    });
  }
  if (storagePath) {
    locations.push({
      kind: "kb" as const,
      dir: storagePath,
      patterns: kbBackupPatterns(),
    });
  }
  const summaries = summarizeBackups(locations);
  const empty = (kind: "config" | "kb"): BackupSummary => ({
    kind,
    dir: "",
    count: 0,
    total_bytes: 0,
    oldest: null,
    newest: null,
    names: [],
  });
  return {
    config: summaries.find((entry) => entry.kind === "config") ?? empty("config"),
    kb: summaries.find((entry) => entry.kind === "kb") ?? empty("kb"),
  };
}

export function computeStateHealth(): StateHealth {
  const config = getConfig();
  const configured = isKbConfigured();
  const kbStatus = getKbStoreStatus();
  const effectiveReport = getEffectiveOverrideReport();
  return {
    config: {
      drift: getUserConfigDrift(),
      startup_error: getStartupConfigIssue(),
      auto_migrate_config: config.state?.auto_migrate_config === true,
      shipped_changes: getShippedConfigChanges().entries.slice(0, 20).map((entry) => ({
        path: scrub(entry.path),
        current_summary: scrub(entry.current_summary),
        masked: entry.masked,
      })),
      shipped_changes_truncated: getShippedConfigChanges().entries.length > 20,
      effective_override_count: effectiveReport.total,
      effective_override_paths: effectiveReport.overrides.slice(0, 20).map((override) => scrub(override.path)),
      effective_override_truncated: effectiveReport.total > 20,
      paths: Object.fromEntries(
        Object.entries(getConfiguredPathsReport().paths).map(([key, value]) => [key, scrub(value)])
      ),
      path_issues: getConfiguredPathsReport().issues.slice(0, 10).map((issue) => ({
        code: issue.code,
        setting: issue.setting,
        path: scrub(issue.path),
        message: scrub(issue.message),
      })),
    },
    kb: {
      configured,
      backend: configured ? "sqlite" : null,
      encryption: getKbEncryptionState(),
      storage_format: kbStatus.storage_format,
      format_marker: kbStatus.format_marker,
      supported_format: kbStatus.supported_format,
      lock: kbStatus.lock,
      supports_claims: kbSupportsClaims(),
      supports_report_receipts: kbSupportsReportReceipts(),
    },
    update: getUpdateState(),
    backups: summarizeStateBackups(),
    notices: collect(MAX_NOTICES),
  };
}

/**
 * REQ-111: add `notices` to the first [OK] JSON content item. With no notices,
 * or if the item is not a parseable [OK] envelope, the result is returned
 * byte-for-byte unchanged. Never throws.
 */
export function injectNotices<T>(result: T, notices: ToolNotice[]): T {
  if (notices.length === 0) return result;
  const content = (result as { content?: unknown })?.content;
  if (!Array.isArray(content)) return result;
  const index = content.findIndex(
    (item) =>
      typeof item === "object" &&
      item !== null &&
      (item as { type?: unknown }).type === "text" &&
      typeof (item as { text?: unknown }).text === "string" &&
      (item as { text: string }).text.startsWith("[OK] ")
  );
  if (index < 0) return result;
  const item = content[index] as { type: "text"; text: string };
  const start = item.text.indexOf("{");
  if (start < 0) return result;
  try {
    const payload = JSON.parse(item.text.slice(start)) as Record<string, unknown>;
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return result;
    const existing = Array.isArray(payload["notices"])
      ? (payload["notices"] as ToolNotice[]).filter(
          (notice) => typeof notice === "object" && notice !== null && typeof (notice as ToolNotice).code === "string"
        )
      : [];
    const ordered = [
      ...notices.filter((notice) => notice.severity === "action_required"),
      ...existing,
      ...notices.filter((notice) => notice.severity !== "action_required"),
    ];
    const seen = new Set<string>();
    const merged = ordered
      .filter((notice) => {
        if (seen.has(notice.code)) return false;
        seen.add(notice.code);
        return true;
      })
      .slice(0, MAX_NOTICES);
    if (merged.length === existing.length && JSON.stringify(merged) === JSON.stringify(existing)) return result;
    payload["notices"] = merged;
    const next = [...(content as unknown[])];
    next[index] = { ...item, text: `[OK] ${JSON.stringify(payload, null, 2)}` };
    return { ...(result as object), content: next } as T;
  } catch {
    // Non-JSON or malformed content is left untouched.
    return result;
  }
}
