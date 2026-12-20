// @implements REQ-105 REQ-111 REQ-111a REQ-111b REQ-112 REQ-113 REQ-066
// startup.ts — the startup sequence (config load, provider configuration, quota
// load, startup audit, update check, health probe), the SIGHUP reload handler,
// and the stdio transport with its close/exit/SIGTERM cleanup.

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, reloadConfig, getConfig, isSameKbConfig, getStartupConfigIssue, getStartupMigration } from "./config.js";
import { configureAllProviders } from "./rate-limiter.js";
import { loadQuotaState } from "./quota.js";
import { resolveProvider } from "./providers/index.js";
import { initKb, flushKbWrites, getKbLockError, stopKbMaintenance } from "./kb.js";
import { collectNotices } from "./state-health.js";
import { audit } from "./audit-log.js";
import { configureUpdateCheck } from "./update-check.js";

function readPackageVersion(): string {
  try {
    const pkgPath = join(import.meta.dirname, "..", "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf-8"));
    return pkg.version ?? "unknown";
  } catch {
    return "unknown";
  }
}

async function startupHealthCheck(): Promise<void> {
  const config = getConfig();
  const checks: Promise<void>[] = [];

  for (const [slug, provider] of Object.entries(config.providers)) {
    if (!provider.enabled) continue;
    const keyEnv = provider.auth_env;
    if (keyEnv && !process.env[keyEnv] && provider.tier === "keyed_http" && !provider.auth_optional) {
      console.error(`[infobroker] ${slug}: inactive (no_api_key)`);
      continue;
    }
    const urlEnv = provider.url_env;
    if (urlEnv && !process.env[urlEnv]) {
      console.error(`[infobroker] ${slug}: inactive (no_url)`);
      continue;
    }
    const p = resolveProvider(slug);
    if (!p) {
      console.error(`[infobroker] ${slug}: active (no health check available)`);
      continue;
    }
    checks.push(
      (async () => {
        try {
          const h = await p.health();
          console.error(`[infobroker] ${slug}: ${h.status} (${h.avgLatencyMs}ms)`);
        } catch {
          console.error(`[infobroker] ${slug}: inactive (health check failed)`);
        }
      })()
    );
  }

  await Promise.allSettled(checks);
}

export function bootstrap(): { buildVersion: string } {
  const buildVersion = readPackageVersion();
  loadConfig();
  configureAllProviders(getConfig());
  loadQuotaState();

  // REQ-113/REQ-105: record a degraded start or an automatic user-config
  // migration before serving requests.
  const startupIssue = getStartupConfigIssue();
  if (startupIssue) audit("config_invalid_startup", startupIssue.code);
  const startupMigration = getStartupMigration();
  if (startupMigration) {
    audit("config_auto_migrate", `${startupMigration.changes.length} change(s); backup: ${startupMigration.backup ?? "none"}`);
  }

  // REQ-112: the check is opt-in and never blocks startup.
  configureUpdateCheck(getConfig().state?.update_check === true, buildVersion);

  startupHealthCheck();
  return { buildVersion };
}

export function installSignalHandlers(buildVersion: string): void {
  process.on("SIGHUP", () => {
    try {
      const previousKb = getConfig().kb;
      const newConfig = reloadConfig();
      configureAllProviders(newConfig);
      configureUpdateCheck(newConfig.state?.update_check === true, buildVersion);
      if (newConfig.kb && !isSameKbConfig(previousKb, newConfig.kb)) {
        flushKbWrites();
        initKb(newConfig.kb);
      }
      console.error("[infobroker] Configuration reloaded via SIGHUP");
      audit("config_reload", "success via SIGHUP");
    } catch (e) {
      console.error("[infobroker] SIGHUP reload failed:", e instanceof Error ? e.message : String(e));
      audit("config_reload", "failed via SIGHUP — previous config remains active");
    }
  });
}

async function main(server: McpServer): Promise<void> {
  const transport = new StdioServerTransport();
  // REQ-066: a client disconnect (stdin close) ends the process. Without this
  // the KB maintenance interval keeps the event loop alive as an orphan.
  transport.onclose = () => {
    try {
      flushKbWrites();
    } catch {
      // best effort: the process is exiting
    }
    stopKbMaintenance();
  };
  const stopForSignal = () => {
    try {
      flushKbWrites();
    } catch {
      // best effort: the process is exiting
    }
    stopKbMaintenance();
  };
  // Run on the exit path rather than intercepting SIGINT/SIGTERM: a signal
  // listener would suppress the platform default and the process would not die.
  process.once("exit", stopForSignal);
  process.once("SIGTERM", () => {
    stopForSignal();
    process.removeAllListeners("SIGTERM");
    process.kill(process.pid, "SIGTERM");
  });
  await server.connect(transport);
  // Load the KB after the MCP handshake so a large vector store cannot block
  // the `initialize` request past a client's timeout window.
  const kbConfig = getConfig().kb;
  if (kbConfig) {
    initKb(kbConfig);
    const lock = getKbLockError();
    if (lock) audit("kb_store_locked", lock.message);
  } else {
    console.error("[infobroker] Knowledge base not configured — KB tools disabled");
  }
  const notices = collectNotices();
  for (const notice of notices) {
    const remediation = notice.remediation ? ` (${notice.remediation})` : "";
    console.error(`[infobroker] ${notice.code}: ${notice.message}${remediation}`);
  }
  if (kbConfig && !getKbLockError() && notices.length === 0) {
    console.error("[infobroker] Knowledge base initialized");
  }
}

export function startServer(server: McpServer): void {
  // The composition root builds the McpServer without the SDK options object;
  // expose the same pre-handshake notices as MCP initialize instructions on
  // the underlying protocol server before the transport connects.
  const startupNotices = collectNotices();
  if (startupNotices.length > 0) {
    (server.server as unknown as { _instructions?: string })._instructions =
      `Infobroker state needs attention: ${startupNotices.map((notice) => notice.message).join(" ")}`;
  }
  main(server).catch((e) => {
    console.error("Infobroker failed to start:", e);
    process.exit(1);
  });
}
