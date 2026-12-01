#!/usr/bin/env npx tsx
// provider-route.ts — informational: replay committed provider-route fixtures
// offline (REQ-111b). Scores the top three results of each provider's list for
// authoritative sources, canonical-URL duplicates, freshness, and latency.
// Report-only: exits 0 unless the fixture is unreadable.
//
// Exit codes: 0 = report printed; 1 = fixture read/parse error; 2 = fatal.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { handleHelp } from "../lib/args.js";
import { canonicalUrl } from "../../src/source-family.js";

export interface RouteResult {
  url: string;
  title?: string;
  grade?: number;
  freshness_hours?: number;
}

export interface RouteProvider {
  name: string;
  latency_ms: number;
  results: RouteResult[];
}

export interface RouteCase {
  id: string;
  query: string;
  providers: RouteProvider[];
}

interface Fixture {
  version: number;
  cases: RouteCase[];
}

export interface ProviderScore {
  provider: string;
  top3: number;
  authoritative: number;
  duplicates: number;
  freshness: number;
  latency_ms: number;
}

export interface RouteCaseScore {
  id: string;
  providers: ProviderScore[];
}

export interface RouteReport {
  cases: RouteCaseScore[];
  /** Mean authoritative hits per provider list. */
  mean_authoritative: number;
  /** Total canonical duplicates across every top-three window. */
  duplicates: number;
  /** Mean freshness of top-three results, 0..1. */
  mean_freshness: number;
  /** Mean provider latency in milliseconds. */
  mean_latency_ms: number;
}

const FRESHNESS_HORIZON_HOURS = 168;

function freshnessScore(hours: number | undefined): number {
  if (hours === undefined || !Number.isFinite(hours)) return 0.5;
  return Math.min(1, Math.max(0, 1 - hours / FRESHNESS_HORIZON_HOURS));
}

export function scoreCase(testCase: RouteCase): RouteCaseScore {
  return {
    id: testCase.id,
    providers: testCase.providers.map((provider) => {
      const top3 = provider.results.slice(0, 3);
      const seen = new Set<string>();
      let duplicates = 0;
      for (const result of top3) {
        const key = canonicalUrl(result.url) || result.url;
        if (seen.has(key)) duplicates++;
        else seen.add(key);
      }
      return {
        provider: provider.name,
        top3: top3.length,
        authoritative: top3.filter((result) => (result.grade ?? 0) >= 2).length,
        duplicates,
        freshness:
          top3.length === 0 ? 0 : top3.reduce((sum, result) => sum + freshnessScore(result.freshness_hours), 0) / top3.length,
        latency_ms: provider.latency_ms,
      };
    }),
  };
}

export function replay(cases: RouteCase[]): RouteReport {
  const scored = cases.map(scoreCase);
  const rows = scored.flatMap((entry) => entry.providers);
  const mean = (values: number[]): number =>
    values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
  return {
    cases: scored,
    mean_authoritative: mean(rows.map((row) => row.authoritative)),
    duplicates: rows.reduce((sum, row) => sum + row.duplicates, 0),
    mean_freshness: mean(rows.map((row) => row.freshness)),
    mean_latency_ms: mean(rows.map((row) => row.latency_ms)),
  };
}

const USAGE = `provider-route — offline provider-route replay (REQ-111b)

Usage:
  provider-route [--json]
  provider-route --help

Options:
  --json       Print the full report as JSON.
  --help, -h   Show this message (exit 0).

Exit codes: 0 = report printed; 1 = fixture error; 2 = fatal.
`;

export function fixturePath(): string {
  return join(import.meta.dirname, "..", "..", "test-fixtures", "provider-route", "cases.json");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2);
  handleHelp(argv, USAGE);
  const json = argv.includes("--json");
  for (const arg of argv) {
    if (!new Set(["--json", "--help", "-h"]).has(arg)) {
      console.error(`Unknown flag: ${arg}`);
      process.exit(2);
    }
  }
  let fixture: Fixture;
  try {
    fixture = JSON.parse(readFileSync(fixturePath(), "utf8")) as Fixture;
  } catch (error) {
    console.error(`provider-route: cannot read fixture: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  const report = replay(fixture.cases);
  if (json) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(`cases ${report.cases.length} · duplicates ${report.duplicates}`);
    console.log(`mean authoritative ${report.mean_authoritative.toFixed(2)} · freshness ${report.mean_freshness.toFixed(2)} · latency ${Math.round(report.mean_latency_ms)} ms`);
  }
}
