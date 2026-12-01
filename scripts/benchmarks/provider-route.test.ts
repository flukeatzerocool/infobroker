#!/usr/bin/env npx tsx
// provider-route.test.ts — test: fixture replay for the provider-route report.
// Exit codes: 0 = pass; 1 = assertion failure; 2 = fatal.
// @implements REQ-111b replay
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { replay, fixturePath, type RouteCase } from "./provider-route.js";

const fixture = JSON.parse(readFileSync(fixturePath(), "utf8")) as { cases: RouteCase[] };

describe("provider-route replay (REQ-111b)", () => {
  it("replay scores the fixture set", () => {
    const report = replay(fixture.cases);
    expect(report.cases).toHaveLength(fixture.cases.length);
    const first = report.cases[0]!.providers.find((row) => row.provider === "duckduckgo")!;
    expect(first.top3).toBe(3);
    expect(first.authoritative).toBe(1);
    expect(report.duplicates).toBeGreaterThan(0);
    expect(report.mean_latency_ms).toBeGreaterThan(0);
    expect(report.mean_freshness).toBeGreaterThan(0);
  });
});
