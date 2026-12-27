// @implements REQ-024 REQ-024a REQ-024b REQ-024c REQ-036 REQ-081 REQ-104 REQ-105 REQ-111 REQ-111a REQ-111b REQ-113 REQ-142a
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { getConfig, providerUsable, isOperational, classifyCredential, getEffectiveOverrideReport, getConfigPath, getConfiguredPathsReport } from "./config.js";
import { checkQuota, getQuotaStatePath } from "./quota.js";
import { resolveProvider } from "./providers/index.js";
import { inCooldown, cooldownRemainingMs, activeCooldowns, circuitState, resetCircuit } from "./cooldown.js";
import { recordProviderError, providerHistory, providerSuccessRate } from "./provider-history.js";
import { assessProvider, selectActiveRows, keyPoolRow, type ProviderStatusInput, type ProviderAssessment } from "./provider-status.js";
import { latency, json, medianResponseBytes } from "./tool-responses.js";
import { keyPoolStatus } from "./key-pool.js";
import { derivePrivacy } from "./privacy.js";
import { err } from "./error-envelope.js";
import { audit } from "./audit-log.js";
import { assembleHealthReport } from "./provider-health.js";
import { isKbConfigured, kbStats } from "./kb.js";
import { advertisedSchemaBytes, type RegisteredTool } from "./tool-footprint.js";
import { sessionStats } from "./session-stats.js";
import { callLogTarget } from "./call-log.js";
import { computeStateHealth } from "./state-health.js";
import { buildNoResultsMeta } from "./diagnostic-contract.js";
import { providerStatePath } from "./provider-state.js";
import type { ProviderConfig } from "./types.js";
import type { ToolMetrics } from "./tool-metrics.js";

export interface SpecHealthContext {
  server: McpServer;
  toolMetrics: ToolMetrics;
  startedAt: number;
  specReviewTime: number;
  buildVersion: string;
}


// REQ-011/REQ-104/REQ-013/REQ-024a: one assessment, built from the same
// credential classification dispatch uses, so the list, the spec counts, and
// the active filter cannot disagree about a missing or exhausted credential.
function providerStatusInput(slug: string, p: ProviderConfig): ProviderStatusInput {
  const config = getConfig();
  const quota = checkQuota(slug, p.rate_limit);
  return {
    enabled: p.enabled,
    urlPresent: !p.url_env || Boolean(process.env[p.url_env]),
    credential: classifyCredential(slug, p),
    quotaExhausted: quota.exhausted,
    quotaWarning: quota.warning,
    avgLatencyMs: latency.avg(slug) || undefined,
    degradedLatencyMs: p.degraded_latency_ms ?? config.output.degraded_latency_ms,
    cooldownMs: inCooldown(slug) ? cooldownRemainingMs(slug) : undefined,
  };
}

function providerAssessment(slug: string, p: ProviderConfig): ProviderAssessment {
  return assessProvider(providerStatusInput(slug, p));
}

/** Non-secret host of a generic provider's endpoint, for diagnostics only. */
function endpointHost(endpoint?: string): string | undefined {
  if (!endpoint) return undefined;
  try {
    return new URL(endpoint).hostname;
  } catch {
    return undefined;
  }
}

export function doListProviders(filter?: string): string {
  const config = getConfig();
  const entries = Object.entries(config.providers);

  // REQ-024a: supported task types per provider, derived from the dispatch table.
  const taskTypesBySlug: Record<string, string[]> = {};
  for (const [taskType, chain] of Object.entries(config.dispatch)) {
    for (const slug of chain) {
      taskTypesBySlug[slug] ??= [];
      taskTypesBySlug[slug].push(taskType);
    }
  }

  const rows = entries.map(([slug, p]) => {
    const quota = checkQuota(slug, p.rate_limit);
    const cooldownRemaining = inCooldown(slug) ? cooldownRemainingMs(slug) : undefined;
    // REQ-104: report pool health (index + availability), never key material.
    const keyPool = keyPoolRow(keyPoolStatus(slug));
    // REQ-013/REQ-024a: one assessment yields both the reported status and the
    // reason, so the active filter selects exactly the rows it reports active.
    const assessment = providerAssessment(slug, p);
    // REQ-024a: native_fetch is an inline tool-handler fallback, not a
    // standalone provider module — marked so it is excluded from provider counts.
    const inlineFallback = slug === "native_fetch";
    return {
      slug,
      tier: p.tier,
      capabilities: p.capabilities,
      task_types: taskTypesBySlug[slug] ?? [],
      ...(p.tier === "generic_http"
        ? {
            endpoint_host: endpointHost(p.endpoint),
            results_path: p.results_path ?? null,
          }
        : {}),
      rate_limit: p.rate_limit,
      enabled: p.enabled,
      status: assessment.status,
      ...(inlineFallback ? { inline_fallback: true } : {}),
      ...(assessment.inactive_reason ? { inactive_reason: assessment.inactive_reason } : {}),
      ...(cooldownRemaining !== undefined ? { cooldown_remaining_ms: cooldownRemaining } : {}),
      ...(keyPool ? { key_pool: keyPool } : {}),
      quota_used: quota.daily.used,
      quota_remaining: quota.daily.remaining,
      quota_warning: quota.warning,
      quota_exhausted: quota.exhausted,
      priority: p.priority,
      // REQ-129: report the derived privacy posture for every listed provider.
      privacy: derivePrivacy(p),
    };
  });

  const results = filter === "active" ? selectActiveRows(rows) : rows;
  const meta = buildNoResultsMeta({
    empty: results.length === 0,
    reason: results.length === 0 ? "no_active_providers" : undefined,
  });
  return `[OK] ${json({
    status: "ok",
    provider: "system",
    results,
    ...(Object.keys(meta).length > 0 ? { meta } : {}),
  })}`;
}

// REQ-111b: the pool action reports circuit, latency, success, and credential
// state in one place. `probe` stays a live health check (quota-consuming) and
// `reset` clears circuit state; neither exposes credential material.
export function doProviderPool(provider?: string): string {
  const config = getConfig();
  const slugs = provider ? [provider] : Object.keys(config.providers);
  const results = slugs
    .filter((slug) => config.providers[slug])
    .map((slug) => ({
      provider: slug,
      circuit: circuitState(slug),
      cooldown_remaining_ms: cooldownRemainingMs(slug),
      success_rate: Number(providerSuccessRate(slug).toFixed(3)),
      p95_ms: Math.round(latency.p95(slug)),
      key_pool: keyPoolRow(keyPoolStatus(slug)) ?? [],
    }));
  if (provider && results.length === 0) {
    return `[ERROR] ${json(err(provider, "invalid_input", `Provider "${provider}" not found in config`, "Use the list action to see providers"))}`;
  }
  return `[OK] ${json({ status: "ok", provider: "system", results })}`;
}

export function doProviderReset(provider?: string): string {
  resetCircuit(provider);
  audit("provider_circuit_reset", provider ?? "all");
  return `[OK] ${json({
    status: "ok",
    provider: "system",
    results: [{ title: "circuit reset", url: "", snippet: provider ? `Cleared circuit state for ${provider}.` : "Cleared circuit state for every provider." }],
  })}`;
}

export async function doProviderHealth(providerSlug: string): Promise<string> {
  const config = getConfig();
  const p = config.providers[providerSlug];
  if (!p) {
    return `[ERROR] ${json(err(providerSlug, "invalid_input", `Provider "${providerSlug}" not found in config`, "Use the providers tool (action list) to see available providers"))}`;
  }

  const quota = checkQuota(providerSlug, p.rate_limit);
  const registeredProvider = resolveProvider(providerSlug);
  // REQ-024b: probe eligibility is one decision — the provider can operate
  // (the same truth table dispatch and the list use) and has a probe target.
  // A disabled provider, or an inline fallback with no target, is never probed.
  const probeEligible = isOperational({
    enabled: p.enabled,
    urlPresent: !p.url_env || Boolean(process.env[p.url_env]),
    credential: classifyCredential(providerSlug, p),
  }) && Boolean(registeredProvider);

  let probeStatus: "active" | "degraded" | "inactive" | undefined;
  let probeLatencyMs: number | undefined;
  let probeDiagnostics: Record<string, unknown> | undefined;
  const cooling = inCooldown(providerSlug);
  if (probeEligible && registeredProvider && !cooling) {
    try {
      const h = await registeredProvider.health();
      probeStatus = h.status as "active" | "degraded" | "inactive";
      probeLatencyMs = h.avgLatencyMs;
      probeDiagnostics = h.diagnostics;
      // REQ-024b: the live probe must not overwrite the recorded last-success
      // timestamp — last_success reflects operational history, not this probe.
    } catch (e) {
      recordProviderError(providerSlug, e instanceof Error ? e.message : String(e));
      probeStatus = "degraded";
    }
  }

  // REQ-036: report the server's bounded time-window latency when a local
  // history exists, falling back to the provider's own live measurement.
  const historyLatency = latency.avg(providerSlug);
  const avgLatencyMs = probeEligible ? (historyLatency || probeLatencyMs) : (historyLatency || 0);

  // REQ-013/REQ-024b: the health action reports through the same assessment the
  // list and spec actions use, supplying the probe result it just observed.
  const assessment = assessProvider({
    ...providerStatusInput(providerSlug, p),
    probeStatus,
    avgLatencyMs: probeEligible ? avgLatencyMs : latency.avg(providerSlug) || undefined,
  });

  const report = assembleHealthReport({
    slug: providerSlug,
    tier: p.tier,
    capabilities: p.capabilities,
    assessment,
    quota,
    avgLatencyMs,
    authOk: providerUsable(providerSlug, config),
    history: providerHistory(providerSlug),
    cooldownRemainingMs: cooling ? cooldownRemainingMs(providerSlug) : undefined,
    diagnostics: probeDiagnostics,
  });

  return `[OK] ${json({
    status: "ok",
    provider: providerSlug,
    results: [report],
    provider_state_path: providerStatePath(),
  })}`;
}

export function doSpecHealth(ctx: SpecHealthContext): string {
  const config = getConfig();
  const effective = getEffectiveOverrideReport();
  // REQ-024c: provider counts exclude inline renderer fallbacks (REQ-024a), and
  // distinguish enabled providers from those whose assessed status is active.
  const providers = Object.entries(config.providers).filter(([slug]) => slug !== "native_fetch");
  const enabledCount = providers.filter(([, p]) => p.enabled).length;
  const activeCount = providers.filter(([slug, p]) => providerAssessment(slug, p).status === "active").length;
  const kbStatsData = isKbConfigured() ? kbStats() : null;

  const toolCount = Object.keys((ctx.server as any)._registeredTools).length;

  const registered = (ctx.server as any)._registeredTools as Record<string, RegisteredTool> | undefined;
  const toolSchemaBytes = advertisedSchemaBytes(registered);

  return `[OK] ${json({
    status: "ok",
    provider: "system",
    results: [{
      build_version: ctx.buildVersion,
      provider_count: providers.length,
      enabled_provider_count: enabledCount,
      active_provider_count: activeCount,
      tool_count: toolCount,
      token_footprint: {
        tool_schema_bytes: toolSchemaBytes,
        tool_schema_tokens: Math.ceil(toolSchemaBytes / 4),
        median_response_bytes: medianResponseBytes(),
        median_response_tokens: Math.ceil(medianResponseBytes() / 4),
      },
      kb: kbStatsData ? {
        chunk_count: kbStatsData.chunk_count,
        collections: kbStatsData.collections,
        freshness_tiers: kbStatsData.freshness_tiers,
        last_ingestion: kbStatsData.last_ingestion,
      } : undefined,
      uptime_seconds: Math.floor((Date.now() - ctx.startedAt) / 1000),
      total_requests_served: ctx.toolMetrics.totalCalls(),
      tool_metrics: ctx.toolMetrics.snapshot(),
      session: {
        ...sessionStats.snapshot(),
        cooldowns_active: activeCooldowns(),
        call_log: callLogTarget(),
      },
      last_spec_review: new Date(ctx.specReviewTime).toISOString(),
      quota_state_path: getQuotaStatePath(),
      provider_state_path: providerStatePath(),
      config_path: getConfigPath(),
      kb_storage_path: config.kb
        ? (getConfiguredPathsReport().paths["kb.storage_path"] ?? config.kb.storage_path)
        : undefined,
      truncation_dir: join(tmpdir(), "infobroker"),
      config_effective: effective.overrides.slice(0, 50),
      config_effective_total: effective.total,
      config_effective_truncated: effective.truncated > 0,
      state_health: computeStateHealth(),
    }],
  })}`;
}
