// ab-descriptions.test.ts — tests for the tool-description A/B scoring logic.
// Role: test.

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  firstMcpTool,
  hoistGuidance,
  normalizeToolName,
  scoreVariant,
  type AbTask,
} from "./ab-descriptions.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ab-descriptions-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("hoistGuidance", () => {
  it("moves the Use when / Do NOT use sentences first and preserves envelopes", () => {
    const description =
      "First sentence. Use when you need [OK] and [ERROR] envelopes. Do NOT use for [ERROR] cases. Returns an [OK] envelope. Otherwise use infobroker_fetch_page.";
    const hoisted = hoistGuidance(description);
    expect(hoisted).toBe(
      "USE WHEN: you need [OK] and [ERROR] envelopes. DO NOT USE WHEN: for [ERROR] cases.\n\nFirst sentence. Returns an [OK] envelope. Otherwise use infobroker_fetch_page."
    );
    expect(hoisted).toContain("[OK]");
    expect(hoisted).toContain("[ERROR]");
    expect(hoisted).toContain("infobroker_fetch_page");
  });

  it("returns a description without both markers unchanged", () => {
    const description = "No routing guidance here. Nothing to hoist.";
    expect(hoistGuidance(description)).toBe(description);
  });

  it("does not hoist when only one marker is present", () => {
    const description = "Use when you need a search. There is no exclusion sentence.";
    expect(hoistGuidance(description)).toBe(description);
  });
});

describe("normalizeToolName", () => {
  it("strips the client-qualified prefix down to one slug", () => {
    expect(normalizeToolName("infobroker_infobroker_search_web")).toBe("search_web");
  });

  it("strips the dotted server prefix", () => {
    expect(normalizeToolName("infobroker.search_web")).toBe("search_web");
  });

  it("accepts a bare slug", () => {
    expect(normalizeToolName("search_web")).toBe("search_web");
  });

  it("rejects a non-slug", () => {
    expect(normalizeToolName("tools.infobroker.search_web(")).toBeNull();
  });
});

describe("firstMcpTool", () => {
  it("returns the first Infobroker call, skipping a non-Infobroker tool", () => {
    const stream = [
      JSON.stringify({ type: "tool_use", tool: "search", part: { state: {} } }),
      JSON.stringify({ type: "tool_use", tool: "infobroker_infobroker_fetch_page" }),
    ].join("\n");
    expect(firstMcpTool(stream)).toBe("fetch_page");
  });

  it("returns the first of two Infobroker calls, not the later one", () => {
    const stream = [
      JSON.stringify({ type: "tool_use", tool: "infobroker_infobroker_search_web" }),
      JSON.stringify({ type: "tool_use", tool: "infobroker.infobroker_verify_claims" }),
    ].join("\n");
    expect(firstMcpTool(stream)).toBe("search_web");
  });

  it("finds a Code Mode call embedded in an execute input", () => {
    const stream = JSON.stringify({
      part: {
        type: "tool",
        tool: "execute",
        state: { input: { code: "await tools.infobroker.verify_claims({ query: 'x' })" } },
      },
    });
    expect(firstMcpTool(stream)).toBe("verify_claims");
  });

  it("finds a call the executor reported in the tool-result state", () => {
    const stream = JSON.stringify({
      part: {
        type: "tool",
        tool: "execute",
        state: {
          input: { code: "callSomething()" },
          output: "done",
          toolCalls: [{ tool: "infobroker.manage_kb" }],
        },
      },
    });
    expect(firstMcpTool(stream)).toBe("manage_kb");
  });

  it("returns null when the stream has no Infobroker call", () => {
    const stream = [
      JSON.stringify({ type: "tool_use", tool: "search" }),
      JSON.stringify({ part: { type: "text", text: "I will use infobroker_search_web." } }),
    ].join("\n");
    expect(firstMcpTool(stream)).toBeNull();
  });
});

describe("scoreVariant", () => {
  it("scores selection, turns, and completion from a run directory", () => {
    const runDir = tempDir();
    mkdirSync(join(runDir, "A1"));
    mkdirSync(join(runDir, "A2"));
    writeFileSync(
      join(runDir, "A1", "turn0.txt"),
      JSON.stringify({ type: "tool_use", tool: "infobroker_infobroker_search_web" })
    );
    writeFileSync(join(runDir, "A1", "final.txt"), "An answer.");
    writeFileSync(
      join(runDir, "A2", "turn0.txt"),
      JSON.stringify({ type: "tool_use", tool: "infobroker_infobroker_fetch_page" })
    );
    writeFileSync(join(runDir, "A2", "final.txt"), "");
    writeFileSync(
      join(runDir, "results.json"),
      JSON.stringify({ scenarios: { A1: { first_tool_turn: 1 }, A2: { first_tool_turn: 2 } } })
    );
    const tasks: AbTask[] = [
      { id: "A1", expected_tool: "search_web" },
      { id: "A2", expected_tool: "fetch_page" },
    ];
    expect(scoreVariant(tasks, runDir)).toMatchObject({
      selection_accuracy: 1,
      selection_correct: 2,
      total: 2,
      turns: 3,
      completion: 0.5,
      completion_count: 1,
      picks: { A1: "search_web", A2: "fetch_page" },
    });
  });
});
