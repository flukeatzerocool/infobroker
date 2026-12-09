// @implements REQ-024 REQ-024c
// inspect-providers.ts — the infobroker_inspect_providers registration: input
// schema, description, annotations, and handler.
import { z } from "zod";
import { envelopeOutputSchema } from "../output-schema.js";
import { err } from "../error-envelope.js";
import { json } from "../tool-responses.js";
import { audit } from "../audit-log.js";
import { doListProviders, doProviderPool, doProviderReset, doProviderHealth, doSpecHealth } from "../provider-tools.js";
import type { ToolContext } from "../tool-registration.js";
const INSPECT_PROVIDERS_INPUT = z.object({
      action: z.enum(["list", "health", "spec", "pool", "probe", "reset"]).describe("Operation to perform: list, health, spec, pool, probe, or reset"),
      provider: z.string().optional().describe("Provider slug (required for health and probe)"),
      status: z.enum(["active", "all"]).optional().describe("Filter for list action"),
});

export function registerInspectProviders(ctx: ToolContext): void {
  ctx.instrumentTool(
    "infobroker_inspect_providers",
    {
      title: "Inspect Providers",
      description: "Inspect configured search providers: list their state, run a live health check, report provider-pool circuit/latency/credential state, reset a circuit, or report build and spec identity. Use when searches return empty or slow results and you want provider status, quota, or latency, or when choosing which backend to trust. Do NOT use to search (use infobroker_search_web) or to read a page (use infobroker_fetch_page). It never modifies configuration or provider definitions; `reset` clears circuit state and `probe` records a persisted audit entry. `list` snapshots provider state (including each provider's derived privacy posture) and `status` filters it; `health` runs a live outbound probe against `provider` (required for the `health` action, and for `probe`; subject to that provider's rate limits, so it can be slow; for a `generic_http` provider with no `health_endpoint` the probe is a real search query and may consume provider quota or credits); `spec` reports build and spec identity plus local state health (config drift, backend capabilities, update status) and session counters. Returns an [OK] or [ERROR] JSON envelope with status, provider, and results.",
      inputSchema: INSPECT_PROVIDERS_INPUT,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      outputSchema: envelopeOutputSchema,
    },
    async (params: z.infer<typeof INSPECT_PROVIDERS_INPUT>) => {
      const action = params.action as "list" | "health" | "spec" | "pool" | "probe" | "reset";
      let content: string;
      if (action === "list") {
        content = doListProviders(params.status as string | undefined);
      } else if (action === "health" || action === "probe") {
        if (!params.provider) {
          content = `[ERROR] ${json(err("system", "invalid_input", `provider is required for ${action} action`, "Provide a provider slug"))}`;
        } else {
          if (action === "probe") audit("provider_probe", String(params.provider));
          content = await doProviderHealth(String(params.provider));
        }
      } else if (action === "pool") {
        content = doProviderPool(params.provider as string | undefined);
      } else if (action === "reset") {
        content = doProviderReset(params.provider as string | undefined);
      } else {
        content = doSpecHealth({ server: ctx.server, toolMetrics: ctx.toolMetrics, startedAt: ctx.startedAt, specReviewTime: ctx.specReviewTime, buildVersion: ctx.buildVersion });
      }
      return { content: [{ type: "text" as const, text: content }] };
    }
  );
}
