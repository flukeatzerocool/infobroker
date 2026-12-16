// @implements REQ-027
// get-citations.ts — the infobroker_get_citations registration: input schema,
// description, annotations, and handler.
import { z } from "zod";
import { envelopeOutputSchema } from "../output-schema.js";
import { err } from "../error-envelope.js";
import { json } from "../tool-responses.js";
import { searchCitations } from "../cite.js";
import { buildNoResultsMeta } from "../diagnostic-contract.js";
import type { ToolContext } from "../tool-registration.js";
const GET_CITATIONS_INPUT = z.object({
      query: z.string().describe("Search query"),
      max_results: z.number().min(1).max(30).optional().default(8).describe("Maximum references to return (1-30, default 8)"),
});

export function registerGetCitations(ctx: ToolContext): void {
  ctx.instrumentTool(
    "infobroker_get_citations",
    {
      title: "Get Citations",
      description: "Return academic references for a query as BibTeX citations with title, authors, year, venue, DOI, and URL. Use when scholarly writing needs a reference list. Do NOT use for general web search (use infobroker_search_web) or contested-claim verification (use infobroker_verify_claims). `query` is a natural-language topic; `max_results` sets the reference count, and larger values take longer and span more sources. References are gathered from every enabled academic provider, deduplicated by DOI (title when absent), and each provider's status is reported in `meta.providers`; a zero-result answer names the providers tried. Needs no API key when at least one scholarly source is reachable; if every source fails it returns an [ERROR] envelope with remediation, and queries respect per-provider rate limits. Returns an [OK] or [ERROR] JSON envelope.",
      inputSchema: GET_CITATIONS_INPUT,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      outputSchema: envelopeOutputSchema,
    },
    async (params: z.infer<typeof GET_CITATIONS_INPUT>) => {
      try {
        const report = await searchCitations(String(params.query), Number(params.max_results));
        const results = report.citations.map((c) => ({
          title: c.title,
          url: c.url,
          ...(c.doi ? { doi: c.doi } : {}),
          year: c.year,
          authors: c.authors,
          venue: c.venue,
          bibtex: c.bibtex,
        }));
        // REQ-027a: an exhausted chain is an error, while providers that answered
        // empty are a legitimate zero-result answer carrying a diagnostic.
        if (report.citations.length === 0 && report.allFailed) {
          const attempted = report.providers.map((p) => p.slug);
          const summary = report.providers
            .map((p) => `${p.slug} (${p.reason ?? p.status})`)
            .join(", ");
          return {
            content: [
              {
                type: "text" as const,
                text: `[ERROR] ${json(
                  err(
                    "academic",
                    "all_providers_exhausted",
                    `Citation chain exhausted: ${summary}`,
                    "Retry later or check provider configuration; inspect_providers reports per-provider state",
                    {
                      providers: report.providers,
                      exhausted_chain: attempted,
                      ...(report.attempts.length > 0 ? { attempts: report.attempts } : {}),
                    }
                  )
                )}`,
              },
            ],
          };
        }
        const meta = {
          query_time_ms: report.elapsedMs,
          deduped: report.deduped,
          providers: report.providers,
          ...(report.attempts.length > 0 ? { attempts: report.attempts } : {}),
          ...(report.citations.length === 0
            ? {
                no_results: true,
                diagnostic: `No references matched: ${report.providers
                  .map((p) => `${p.slug}=${p.status}`)
                  .join(", ")}`,
                ...buildNoResultsMeta({
                  empty: true,
                  reason:
                    report.providers.length > 0 ? "all_providers_empty" : "no_active_providers",
                  attempts: report.attempts,
                }),
              }
            : {}),
        };
        return {
          content: [
            {
              type: "text" as const,
              text: `[OK] ${json({
                status: "ok",
                provider: "academic",
                results,
                meta,
              })}`,
            },
          ],
        };
      } catch (e) {
        return {
          content: [
            {
              type: "text" as const,
              text: `[ERROR] ${json(err("academic", "provider_unavailable", e instanceof Error ? e.message : String(e), "Retry later; inspect_providers reports per-provider state"))}`,
            },
          ],
        };
      }
    }
  );
}
