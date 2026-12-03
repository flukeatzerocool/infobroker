// ab-descriptions.ts — pure scoring logic for the tool-description A/B harness.
// Role: test/library (imported by the advisory CLI and its tests; no side
// effects on import).
//
// Three jobs, each kept pure so the harness can be tested without a model:
//   1. hoistGuidance turns a shipped description into a candidate that moves the
//      existing "Use when" / "Do NOT use" sentences to the front under explicit
//      labels. It preserves every other sentence verbatim, so the A/B measures
//      placement and labelling rather than new claims.
//   2. normalizeToolName / firstMcpTool read an opencode JSON event stream and
//      return the first Infobroker tool the model actually invoked, whether the
//      call was a direct tool event or embedded in an `execute` code string.
//   3. scoreVariant folds a Lab run directory into selection accuracy, turns,
//      completion, and the per-task pick.
//
// Exit codes: not applicable (library module); the CLI owns the 0/1/2 contract.

import { readFileSync } from "node:fs";
import { join } from "node:path";

/** A fixed A/B task: the utterance plus the tool that should be selected. */
export interface AbTask {
  id: string;
  expected_tool: string;
  [key: string]: unknown;
}

export interface VariantScore {
  /** Correct picks divided by the task count (0..1). */
  selection_accuracy: number;
  /** Raw count behind selection_accuracy, so a table can print x/N. */
  selection_correct: number;
  total: number;
  /** Sum of the Lab's first_tool_turn across the scored tasks. */
  turns: number;
  /** Non-empty final answers divided by the task count (0..1). */
  completion: number;
  completion_count: number;
  /** First Infobroker slug each task selected (null when none was called). */
  picks: Record<string, string | null>;
}

/**
 * Split a description into sentences at `.`, `!`, or `?` followed by
 * whitespace and a capital letter or opening punctuation. A literal backtick
 * is allowed to open the next sentence because tool descriptions name code
 * tokens at sentence start, but it is not a terminator.
 */
function splitSentences(text: string): string[] {
  const parts: string[] = [];
  const boundary = /([.!?])(\s+)(?=[A-Z(\[`"'])/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = boundary.exec(text)) !== null) {
    const end = match.index + 1;
    parts.push(text.slice(last, end));
    last = end + match[2].length;
  }
  parts.push(text.slice(last));
  return parts;
}

const USE_PREFIX = /^Use when\s+/;
const DO_NOT_PREFIX = /^Do NOT use\s+/;

/**
 * Move the "Use when" and "Do NOT use" sentences to the front under explicit
 * `USE WHEN:` / `DO NOT USE WHEN:` labels. Returns the input unchanged when
 * either marker sentence is absent, so a non-conforming description is never
 * silently rewritten.
 */
export function hoistGuidance(description: string): string {
  const sentences = splitSentences(description);
  const useIndex = sentences.findIndex((s) => USE_PREFIX.test(s.trim()));
  const doNotIndex = sentences.findIndex((s) => DO_NOT_PREFIX.test(s.trim()));
  if (useIndex === -1 || doNotIndex === -1) return description;

  const use = sentences[useIndex]!.trim().replace(USE_PREFIX, "");
  const doNot = sentences[doNotIndex]!.trim().replace(DO_NOT_PREFIX, "");
  const rest = sentences
    .filter((_, index) => index !== useIndex && index !== doNotIndex)
    .map((s) => s.trim())
    .filter(Boolean);

  const head = `USE WHEN: ${use} DO NOT USE WHEN: ${doNot}`;
  return rest.length > 0 ? `${head}\n\n${rest.join(" ")}` : head;
}

/**
 * Normalize the tool-name shapes seen in an event stream to a bare slug.
 * Accepts `infobroker_infobroker_search_web` (client-qualified),
 * `infobroker.search_web` (dotted), and `search_web`. Returns null for
 * anything that is not a plain tool slug.
 */
export function normalizeToolName(raw: string): string | null {
  let name = raw.trim();
  if (name.startsWith("infobroker.")) name = name.slice("infobroker.".length);
  const qualified = name.match(/^infobroker_([A-Za-z0-9_]+)$/);
  if (qualified) name = qualified[1]!.replace(/^infobroker_/, "");
  return /^[A-Za-z0-9_]+$/.test(name) ? name : null;
}

/**
 * The first Infobroker tool a raw opencode JSON event stream invoked, or null.
 *
 * A direct call arrives as a tool event named `<server>_<tool>` or
 * `<server>.<tool>`. Under Code Mode the MCP call is not a direct event: the
 * model writes `tools.<server>.<tool>(...)` inside an `execute` input, and the
 * executor records what it actually called as `"tool":"<server>.<tool>"` in
 * the tool-result state. Event order decides the first call; the direct shape
 * wins over an embedded mention in the same event.
 */
export function firstMcpTool(raw: string, server = "infobroker"): string | null {
  const dotted = new RegExp(`^${server}\\.`);
  const prefixed = new RegExp(`^${server}_`);
  const embedded = new RegExp(`tools\\.${server}\\.([A-Za-z0-9_]+)`, "g");
  const reported = new RegExp(`"tool":"${server}\\.([A-Za-z0-9_]+)"`, "g");
  const stripServerPrefix = new RegExp(`^${server}_`);

  const firstMatch = (value: string, re: RegExp): string | null => {
    re.lastIndex = 0;
    const match = re.exec(value);
    return match ? match[1]!.replace(stripServerPrefix, "") : null;
  };

  for (const line of raw.split("\n")) {
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      // The stream is newline-delimited JSON; a non-JSON line carries no call.
      continue;
    }
    const ev = event as { part?: Record<string, unknown>; tool?: unknown };
    const part = (ev.part ?? ev) as Record<string, unknown>;
    const tool = part?.tool ?? ev?.tool;
    if (typeof tool !== "string") continue;

    if (dotted.test(tool) || prefixed.test(tool)) {
      const normalized = normalizeToolName(tool);
      if (normalized) return normalized;
    }

    if (tool !== "execute") continue;
    const state = (part?.state ?? {}) as Record<string, unknown>;
    const inputHit = firstMatch(JSON.stringify(state.input ?? ""), embedded);
    if (inputHit) return inputHit;
    const outputHit = firstMatch(JSON.stringify(state), reported);
    if (outputHit) return outputHit;
  }
  return null;
}

/**
 * Score one variant's Lab run. Reads each task's transcript and final answer
 * plus the run's `results.json` (for the Lab's first_tool_turn).
 */
export function scoreVariant(tasks: AbTask[], runDir: string): VariantScore {
  let results: { scenarios?: Record<string, { first_tool_turn?: number }> } = {};
  try {
    results = JSON.parse(readFileSync(join(runDir, "results.json"), "utf8")) as typeof results;
  } catch {
    // A missing results.json still scores selection and completion; turns
    // default to zero because the Lab did not record them.
    results = {};
  }

  const picks: Record<string, string | null> = {};
  let correct = 0;
  let turns = 0;
  let completionCount = 0;

  for (const task of tasks) {
    const workDir = join(runDir, task.id);
    let stream = "";
    try {
      stream = readFileSync(join(workDir, "turn0.txt"), "utf8");
    } catch {
      // A missing transcript means no tool was observed for this task.
      stream = "";
    }
    const pick = firstMcpTool(stream);
    picks[task.id] = pick;
    if (pick === task.expected_tool) correct++;
    turns += results.scenarios?.[task.id]?.first_tool_turn ?? 0;

    let final = "";
    try {
      final = readFileSync(join(workDir, "final.txt"), "utf8");
    } catch {
      // No final answer recorded means the task did not complete.
      final = "";
    }
    if (final.trim()) completionCount++;
  }

  const total = tasks.length || 1;
  return {
    selection_accuracy: correct / total,
    selection_correct: correct,
    total: tasks.length,
    turns,
    completion: completionCount / total,
    completion_count: completionCount,
    picks,
  };
}
