// @implements REQ-026
// verify-claims.ts — the infobroker_verify_claims registration: input schema,
// description, annotations, and handler.
import { z } from "zod";
import { envelopeOutputSchema } from "../output-schema.js";
import { err, providerRemediation } from "../error-envelope.js";
import { json, latency } from "../tool-responses.js";
import { corroborate, UnusableProviderError } from "../corroborate.js";
import { autoIndex, kbRecordClaims } from "../kb.js";
import { compactMode } from "../verbosity.js";
import { getConfig } from "../config.js";
import type { ToolContext } from "../tool-registration.js";
const VERIFY_CLAIMS_INPUT = z.object({
      query: z.string().optional().describe("One claim to verify; the server splits it into up to five sub-claims. Supply either query or claims, not both"),
      claims: z.array(z.string()).optional().describe("Independent claims to verify as a batch (bounded by corroboration.max_batch_claims, default 10); seeded verbatim and returned one finding per distinct claim in this order, with identical claims collapsed and every input index reported. Supply either query or claims, not both"),
      max_iterations: z.number().min(1).max(10).optional().default(5).describe("Maximum search-refinement passes (1-10, default 5)"),
      confidence_threshold: z.number().min(0).max(1).optional().default(0.8).describe("Minimum confidence to report a finding as confirmed (0-1, default 0.8)"),
      providers: z.array(z.string()).optional().describe("Optional array of provider slugs to limit the search to"),
      priority: z.enum(["speed", "quality", "privacy", "free_only"]).optional().describe("Route the corroboration pool by intent without leaving the provider list: privacy restricts it to non-forwarding providers, quality orders it by provider priority, free_only drops keyed and self-hosted tiers"),
});

export function registerVerifyClaims(ctx: ToolContext): void {
  ctx.instrumentTool(
    "infobroker_verify_claims",
    {
      title: "Verify Claims",
      description: "Verify one or more contested claims against independent sources and return confidence-scored findings. Use when a claim is high-stakes or contested and you need agreement, contradiction, and gaps surfaced with confidence scores, or when a finished draft needs a claim-by-claim fact-check in one call. Do NOT use for simple lookups or broad search (use infobroker_search_web) or citation formatting (use infobroker_get_citations). The loop recalls prior findings from the knowledge base, then searches providers and writes findings back; `max_iterations` bounds the refinement passes and per-provider rate limits apply, with one HTTP-call budget shared across a batch. Keyed providers need their configured API key; unkeyed tiers run without credentials. Supply exactly one of `query` (one claim, or a string the server splits into up to five) or `claims` (a list of independent claims seeded verbatim); a batch returns one finding per distinct claim in caller order, identical claims are collapsed and report every input index they cover, and a claim with no attributed source is reported unverified rather than dropped. `priority` routes the pool by intent (speed, quality, privacy, free_only); `providers` restricts the pool and omitting it uses the full dispatch chain; `confidence_threshold` sets the bar for confirmation, and findings below it are reported unverified. Each source carries a `span` locating its supporting sentence, a `support` label (entails, insufficient, contradicts) that gates whether it counts as corroboration, and an advisory `modality` (asserted, reported, speculative) that never changes confidence. Returns an [OK] or [ERROR] envelope listing confirmed, contested, and unverified findings with per-source claims, spans, and confidence scores. Every finding reports a `verdict_reason` naming why.",
      inputSchema: VERIFY_CLAIMS_INPUT,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      outputSchema: envelopeOutputSchema,
    },
    async (params: z.infer<typeof VERIFY_CLAIMS_INPUT>) => {
      const invalidInput = (message: string) => ({
        content: [
          {
            type: "text" as const,
            text: `[ERROR] ${json(err("none", "invalid_input", message, "Pass exactly one of query (string) or claims (array) and retry"))}`,
          },
        ],
      });
      try {
        // REQ-026g: exactly one of `query` or `claims` is accepted. The batch
        // cap is configuration, and the tool rejects (not clamps) an over-cap
        // request so a truncated batch can never look complete.
        const queryText =
          typeof params.query === "string" && params.query.trim().length > 0 ? params.query : undefined;
        const claimList = Array.isArray(params.claims)
          ? (params.claims as unknown[]).map((claim) => String(claim).trim())
          : undefined;
        const rawMaxBatch = Number(getConfig().corroboration.max_batch_claims ?? 10);
        const maxBatch = Number.isFinite(rawMaxBatch)
          ? Math.min(25, Math.max(1, Math.trunc(rawMaxBatch)))
          : 10;
        if (queryText !== undefined && claimList !== undefined) {
          return invalidInput("Provide either query or claims, not both");
        }
        if (queryText === undefined && claimList === undefined) {
          return invalidInput("Provide a query or a claims list");
        }
        if (claimList !== undefined) {
          if (claimList.length === 0) return invalidInput("claims must contain at least one claim");
          if (claimList.some((claim) => claim.length === 0)) {
            return invalidInput("claims must not contain empty entries");
          }
          if (claimList.length > maxBatch) {
            return invalidInput(`claims accepts at most ${maxBatch} entries`);
          }
        }
        const input = claimList ?? queryText!;
        const result = await corroborate(input, {
          max_iterations: Number(params.max_iterations),
          confidence_threshold: Number(params.confidence_threshold),
          providers: params.providers as string[] | undefined,
          priority: params.priority as "speed" | "quality" | "privacy" | "free_only" | undefined,
          latency: latency.avg,
        });
        const indexable = result.findings
          .filter((f) => Boolean(f.sources[0]?.url))
          .map((f) => ({ title: f.topic, url: f.sources[0]!.url, snippet: f.claim }));
        autoIndex(indexable, "corroborate", undefined, "corroborate");
        // REQ-109: persist the ledger best-effort. kbRecordClaims swallows every
        // error, so a ledger failure cannot fail or alter this response. Every
        // finding is persisted, including a batch claim no source could be
        // attributed to: it becomes a claim record with no source edges.
        kbRecordClaims(
          result.findings.map((f) => ({
            claim: f.claim || f.topic,
            verdict: f.verdict,
            confidence: f.confidence,
            sources: f.sources
              .filter((s) => Boolean(s.url))
              .map((s) => ({
                url: s.url,
                title: s.title,
                retrieved_at: s.retrieved_at ?? new Date().toISOString(),
              })),
          }))
        );
        if (compactMode(getConfig())) {
          delete result.provenance;
        }
        const { attempts, no_results_reason, ...resultFields } = result;
        const meta = {
          ...(attempts && attempts.length > 0 ? { attempts } : {}),
          ...(no_results_reason ? { no_results_reason } : {}),
        };
        // REQ-001: every tool body carries status/provider/results. The
        // corroboration fields (findings, agreement_map, synthesis, ...) are
        // preserved alongside the envelope for back-compatibility.
        return {
          content: [
            {
              type: "text" as const,
              text: `[OK] ${json({
                status: "ok",
                provider: "corroborate",
                results: resultFields.findings,
                ...resultFields,
                ...(Object.keys(meta).length > 0 ? { meta } : {}),
              })}`,
            },
          ],
        };
      } catch (e) {
        // REQ-015/REQ-104: a named provider that is disabled or has no usable
        // credential is invalid input, not a corroboration failure.
        if (e instanceof UnusableProviderError) return invalidInput(e.message);
        return {
          content: [
            {
              type: "text" as const,
              text: `[ERROR] ${json(err("none", "corroboration_error", e instanceof Error ? e.message : String(e), providerRemediation("Retry with a different query")))}`,
            },
          ],
        };
      }
    }
  );
}
