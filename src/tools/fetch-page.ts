// @implements REQ-021 REQ-021j
// fetch-page.ts — the infobroker_fetch_page registration: input schema,
// description, annotations, and handler.
import { z } from "zod";
import { envelopeOutputSchema } from "../output-schema.js";
import { doFetchPage } from "../fetch-handler.js";
import { err } from "../error-envelope.js";
import { json } from "../tool-responses.js";
import { parseEnvelopeObject, rawRequestError, rawTextFromEnvelope } from "../structured-output.js";
import type { ToolContext } from "../tool-registration.js";
const FETCH_PAGE_INPUT = z.object({
      url: z.union([z.string().describe("URL to fetch"), z.array(z.string()).max(5).describe("Multiple URLs to fetch in parallel (max 5)")]).describe("URL to fetch: a single URL, or up to five URLs fetched in parallel"),
      renderer: z.enum(["jina", "native_fetch", "wikipedia", "internet_archive", "arxiv", "stack_exchange"]).optional().describe("Renderer: omit to run the configured content-fetch chain (`jina` primary, then native HTTP), or pin one of jina, native_fetch, wikipedia, internet_archive, arxiv, or stack_exchange"),
      max_length: z.number().optional().describe("Maximum characters to return (default from `fetch.default_max_chars`, shipped 20000)"),
      question: z.string().optional().describe("Question to extract ranked passages for, instead of returning the whole page"),
      passage_size: z.number().optional().describe("Target words per passage (default from config)"),
      max_passages: z.number().optional().describe("Number of passages to return (default from config)"),
      detect_date: z.boolean().optional().describe("Detect and report the page's date (default from config; applies to plain, crawl, and extract responses — crawl and extract read document metadata, not headers)"),
      crawl: z.boolean().optional().default(false).describe("Bounded same-origin crawl: recursively fetch same-origin pages up to config caps (default off)"),
      extract: z.boolean().optional().default(false).describe("Return structured metadata (JSON-LD, OpenGraph, microdata) alongside the content (default off)"),
      raw: z.boolean().optional().default(false).describe("Return the extracted page text directly instead of a JSON envelope (single URL; not with crawl or extract)"),
      fresh: z.boolean().optional().default(false).describe("Bypass the knowledge-base cache and fetch live (default false). This is a cache bypass; search_web's `fresh` is a KB-recall mode, not a cache control"),
});

export function registerFetchPage(ctx: ToolContext): void {
  ctx.instrumentTool(
    "infobroker_fetch_page",
    {
      title: "Fetch Page Content",
      description: "Fetch a URL and extract clean content through the configured renderer chain (Jina Reader primary, native-HTTP fallback; Wikipedia, Internet Archive, arXiv, and Stack Exchange alternatives). Use when you have a URL and need readable text, passages ranked against a question, or the page's last-updated date. Do NOT use for topic search (use infobroker_search_web) or cross-source claim verification (use infobroker_verify_claims). `question` returns passages ranked against it, sized by `passage_size` and capped by `max_passages`; `crawl` bounds the same-origin crawl to config caps; `extract` adds JSON-LD, OpenGraph, and microdata; `renderer` pins a single backend, and when it is omitted the configured chain runs with native_fetch as the keyless fallback when Jina is slow, throttled, errors, or serves an anti-bot challenge. `max_length` truncates the returned text only; a truncated page is written in full to a temp file. Makes external HTTP calls and needs no API key. A fresh knowledge-base copy is returned before an outbound fetch when available; set `fresh` to bypass that cache and fetch live (search_web's `fresh` is a KB-recall mode, while fetch_page's `fresh` is a cache bypass). Fetched pages auto-index into the knowledge base unless the content policy flags them (see infobroker_manage_kb): flag mode returns without storage, block mode refuses. Unreachable URLs return an [ERROR] envelope with remediation; when a DOI resolves, a blocked page falls back to Crossref metadata or an open-access copy, then to an Internet Archive snapshot, and reports `meta.fallback_kind`. Paywalls, access restrictions, and anti-bot blocks return `access_blocked`; connectivity failures return `network_error`; a non-http(s) URL returns `invalid_input` naming the read tool. Success returns an [OK] envelope with status, provider, results, and meta.",
      inputSchema: FETCH_PAGE_INPUT,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      outputSchema: envelopeOutputSchema,
    },
    async (
      params: z.infer<typeof FETCH_PAGE_INPUT>,
      context?: { signal: AbortSignal; deadlineMs: number },
    ) => {
      const raw = Boolean(params.raw);
      const rawError = raw ? rawRequestError(params.url, params.crawl, params.extract) : undefined;
      if (rawError) {
        const text = `[ERROR] ${json(err("system", "invalid_input", rawError, "Call fetch_page with one URL and raw true, or omit raw for the standard envelope"))}`;
        return { content: [{ type: "text" as const, text }] };
      }
      const content = await doFetchPage(
        params.url,
        params.renderer as string | undefined,
        params.max_length !== undefined ? Number(params.max_length) : undefined,
        params.question as string | undefined,
        params.passage_size !== undefined ? Number(params.passage_size) : undefined,
        params.max_passages !== undefined ? Number(params.max_passages) : undefined,
        params.detect_date as boolean | undefined,
        Boolean(params.crawl),
        Boolean(params.extract),
        Boolean(params.fresh),
        false,
        context
      );
      if (!raw) return { content: [{ type: "text" as const, text: content }] };
      const envelope = parseEnvelopeObject(content);
      if (!envelope) return { content: [{ type: "text" as const, text: content }] };
      // REQ-021j: raw text plus the envelope as structured metadata.
      return {
        content: [{ type: "text" as const, text: rawTextFromEnvelope(envelope) }],
        structuredContent: { ...envelope, raw: true },
      };
    }
  );
}
