// @implements REQ-026j
// support-judge.ts — optional, opt-in NLI/API pass that may refine a source's
// deterministic support label (REQ-026j). It is advisory: it never changes
// confidence or verdict, sends only the claim and the located span, and returns
// null on any error so the deterministic label survives. Off by default.
//
// Exit-code contract is owned by the CLI entry points, not this module.

import type { SupportJudgeConfig } from "./types.js";
import type { SupportVerdict } from "./span.js";

export const DEFAULT_SUPPORT_JUDGE_TIMEOUT_MS = 5000;

const SUPPORT_LABELS = new Set<SupportVerdict>(["entails", "insufficient", "contradicts"]);

const SYSTEM_INSTRUCTION =
  "You judge whether the provided span entails the claim. Reply with exactly one word: " +
  "entails, contradicts, or insufficient. Never use outside knowledge.";

interface JudgeReply {
  choices?: Array<{ message?: { content?: unknown } }>;
  support?: unknown;
  label?: unknown;
}

function readLabel(reply: JudgeReply): SupportVerdict | null {
  const raw = reply.choices?.[0]?.message?.content ?? reply.support ?? reply.label;
  if (typeof raw !== "string") return null;
  const match = raw.toLowerCase().match(/\b(entails|insufficient|contradicts)\b/);
  if (!match) return null;
  const label = match[1] as SupportVerdict;
  return SUPPORT_LABELS.has(label) ? label : null;
}

/**
 * Ask the configured judge for a label. Returns null when disabled,
 * misconfigured, or on any non-OK/parse/timeout failure. The request body
 * carries only `{ claim, span }` — never the source URL or full snippet.
 */
export async function judgeSupport(
  spanText: string | null | undefined,
  claim: string,
  config: SupportJudgeConfig | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<SupportVerdict | null> {
  if (!config?.enabled) return null;
  const endpoint = config.endpoint?.trim();
  const model = config.model?.trim();
  if (!endpoint || !model) return null;
  if (typeof spanText !== "string" || spanText.trim().length === 0) return null;
  if (typeof claim !== "string" || claim.trim().length === 0) return null;

  const configuredTimeout = config.timeout_ms;
  const timeoutMs =
    typeof configuredTimeout === "number" &&
    Number.isInteger(configuredTimeout) &&
    configuredTimeout > 0
      ? configuredTimeout
      : DEFAULT_SUPPORT_JUDGE_TIMEOUT_MS;

  const headers: Record<string, string> = { "content-type": "application/json" };
  const envName = config.authorization_env?.trim();
  if (envName) {
    const token = process.env[envName];
    if (token) headers.authorization = `Bearer ${token}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: SYSTEM_INSTRUCTION },
          { role: "user", content: JSON.stringify({ claim, span: spanText }) },
        ],
        temperature: 0,
      }),
    });
    if (!response.ok) return null;
    return readLabel((await response.json()) as JudgeReply);
  } catch {
    // Disabled, unreachable, timed out, or unparseable: keep the deterministic
    // label. The judge is advisory by construction (REQ-026j).
    return null;
  } finally {
    clearTimeout(timer);
  }
}
