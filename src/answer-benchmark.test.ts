// @implements REQ-130a
// Metric-math unit tests plus fixture-bound tests for the answer-level
// benchmark (REQ-130a): corpus coverage, byte caps, determinism, baseline
// binding, tolerance, and a deliberate degradation over the committed corpus.
import { describe, expect, it } from "vitest";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  compareToBaseline,
  runAnswerBenchmark,
  type AnswerBaseline,
  type AnswerCase,
  type AnswerDeps,
  type AnswerReport,
} from "./answer-benchmark.js";

const ROOT = join(import.meta.dirname, "..");
const FIXTURE_DIR = join(ROOT, "test-fixtures", "answers");

interface QueriesFixture {
  version: number;
  k: number;
  support_threshold: number;
  cases: AnswerCase[];
}

const fixture = JSON.parse(readFileSync(join(FIXTURE_DIR, "queries.json"), "utf-8")) as QueriesFixture;
const pagesFixture = JSON.parse(readFileSync(join(FIXTURE_DIR, "pages.json"), "utf-8")) as {
  version: number;
  pages: Record<string, string>;
};
const recordedBaseline = JSON.parse(readFileSync(join(FIXTURE_DIR, "baseline.json"), "utf-8")) as AnswerBaseline;

const fetchPage: AnswerDeps["fetch"] = async (url) => {
  const content = pagesFixture.pages[url];
  return content === undefined ? null : { content, slug: url };
};

const fixtureReport = await runAnswerBenchmark(fixture.cases, fixture.k, { fetch: fetchPage }, {
  supportThreshold: fixture.support_threshold,
});

const ANSWER = "unobtainium";

function pageFetch(pages: Record<string, string>): AnswerDeps["fetch"] {
  return async (url) => (pages[url] ? { content: pages[url], slug: url } : null);
}

function answerCase(id: string, overrides: Partial<AnswerCase> = {}): AnswerCase {
  return {
    id,
    query: "unobtainium starship power",
    task_type: "general_web",
    answerable: true,
    answer: ANSWER,
    results: [
      {
        title: "Starship power: unobtainium reactor",
        url: `https://answer.example/${id}/primary`,
        snippet: "The starship reactor uses unobtainium for power.",
      },
      {
        title: "Starship hull maintenance schedule",
        url: `https://answer.example/${id}/hull`,
        snippet: "Routine hull inspection keeps the starship safe.",
      },
    ],
    ...overrides,
  };
}

const STRONG_PAGE =
  "The starship reactor uses unobtainium for power. Unobtainium is the starship power source.";
const WEAK_PAGE = "Hull inspection schedules keep a vessel safe. Paint and seals need routine checks.";

function baselineOf(report: AnswerReport): AnswerBaseline {
  return {
    version: 1,
    reason: "test",
    k: report.k,
    support_threshold: report.support_threshold,
    corpus: report.corpus,
    case_ids: report.cases.map((entry) => entry.id),
    metrics: report.metrics,
  };
}

describe("REQ-130a answerable metric math", () => {
  it("recalls an answer-bearing passage and extracts the answer sentence", async () => {
    const cases = [answerCase("strong")];
    const report = await runAnswerBenchmark(cases, 5, { fetch: pageFetch({ [`https://answer.example/strong/primary`]: STRONG_PAGE }) });
    expect(report.metrics.answer_recall_at_k).toBe(1);
    expect(report.metrics.extractive_answer_accuracy).toBe(1);
    expect(report.metrics.citation_support_precision).toBe(1);
    expect(report.metrics.false_abstention).toBe(0);
    expect(report.metrics.abstention_recall).toBe(0);
  });

  it("scores no recall or extraction when the answer page is absent", async () => {
    const cases = [answerCase("missing")];
    const report = await runAnswerBenchmark(cases, 5, {
      fetch: pageFetch({
        [`https://answer.example/missing/primary`]: WEAK_PAGE,
        [`https://answer.example/missing/hull`]: WEAK_PAGE,
      }),
    });
    expect(report.metrics.answer_recall_at_k).toBe(0);
    expect(report.metrics.extractive_answer_accuracy).toBe(0);
    expect(report.metrics.citation_support_precision).toBe(0);
    expect(report.metrics.false_abstention).toBe(1);
  });
});

describe("REQ-130a must abstain branch", () => {
  it("abstains when the top passage scores below the support threshold", async () => {
    const cases: AnswerCase[] = [
      {
        id: "no-answer",
        query: "unobtainium starship power",
        task_type: "general_web",
        answerable: false,
        results: [
          {
            title: "Orchard pruning calendar",
            url: "https://answer.example/no-answer/orchard",
            snippet: "Prune apple trees in late winter.",
          },
        ],
      },
    ];
    const report = await runAnswerBenchmark(cases, 5, {
      fetch: pageFetch({ "https://answer.example/no-answer/orchard": WEAK_PAGE }),
    });
    expect(report.metrics.abstention_recall).toBe(1);
    expect(report.cases[0]?.abstained).toBe(true);
  });
});

describe("REQ-130a tolerance and degradation", () => {
  it("passes an equal or small drop and fails a drop beyond the tolerance", async () => {
    const report = await runAnswerBenchmark([answerCase("tol")], 5, {
      fetch: pageFetch({ "https://answer.example/tol/primary": STRONG_PAGE }),
    });
    const baseline = baselineOf(report);
    expect(compareToBaseline(baseline, report)).toEqual([]);

    const smallDrop: AnswerReport = {
      ...report,
      metrics: { ...report.metrics, answer_recall_at_k: report.metrics.answer_recall_at_k - 0.02 },
    };
    expect(compareToBaseline(baseline, smallDrop)).toEqual([]);

    const bigDrop: AnswerReport = {
      ...report,
      metrics: { ...report.metrics, answer_recall_at_k: report.metrics.answer_recall_at_k - 0.5 },
    };
    const violations = compareToBaseline(baseline, bigDrop);
    expect(violations.map((entry) => entry.metric)).toContain("answer_recall_at_k");
  });

  it("fails when the top supported passage is dropped from the corpus", async () => {
    const cases = [answerCase("degraded")];
    const pages = { "https://answer.example/degraded/primary": STRONG_PAGE };
    const deps = { fetch: pageFetch(pages) };
    const baselineReport = await runAnswerBenchmark(cases, 5, deps);
    const baseline = baselineOf(baselineReport);

    const degraded: AnswerCase = {
      ...cases[0]!,
      results: cases[0]!.results.filter((result) => result.url !== "https://answer.example/degraded/primary"),
    };
    const degradedReport = await runAnswerBenchmark([degraded], 5, deps);
    expect(degradedReport.metrics.answer_recall_at_k).toBeLessThan(baselineReport.metrics.answer_recall_at_k);
    expect(compareToBaseline(baseline, degradedReport).length).toBeGreaterThan(0);
  });
});

describe("REQ-130a committed corpus", () => {
  it("covers 40 answerable and 10 must abstain cases across five task types", () => {
    expect(fixture.version).toBe(1);
    expect(fixture.cases).toHaveLength(50);
    const answerable = fixture.cases.filter((entry) => entry.answerable);
    const abstain = fixture.cases.filter((entry) => !entry.answerable);
    expect(answerable).toHaveLength(40);
    expect(abstain).toHaveLength(10);
    const types = ["general_web", "academic", "news", "code", "structured_fact"];
    for (const type of types) {
      const bucket = fixture.cases.filter((entry) => entry.task_type === type);
      expect(bucket).toHaveLength(10);
      expect(bucket.filter((entry) => entry.answerable)).toHaveLength(8);
      expect(bucket.filter((entry) => !entry.answerable)).toHaveLength(2);
    }
  });

  it("keeps every case under 4 KB and both JSON files under 250 KB", () => {
    for (const entry of fixture.cases) {
      expect(Buffer.byteLength(JSON.stringify(entry))).toBeLessThan(4000);
    }
    for (const name of ["queries.json", "pages.json"]) {
      expect(statSync(join(FIXTURE_DIR, name)).size).toBeLessThan(250_000);
    }
  });

  it("is deterministic across two runs", async () => {
    const again = await runAnswerBenchmark(fixture.cases, fixture.k, { fetch: fetchPage }, {
      supportThreshold: fixture.support_threshold,
    });
    expect(again).toEqual(fixtureReport);
  });
});

describe("REQ-130a baseline binding", () => {
  it("binds the recorded baseline to the corpus, k, threshold, and case ids", () => {
    expect(recordedBaseline.version).toBe(1);
    expect(recordedBaseline.reason).toBeTruthy();
    expect(recordedBaseline.k).toBe(fixture.k);
    expect(recordedBaseline.support_threshold).toBe(fixture.support_threshold);
    expect(recordedBaseline.corpus).toBe(fixture.cases.length);
    expect(recordedBaseline.case_ids).toEqual(fixture.cases.map((entry) => entry.id));
  });

  it("records the metrics the floor is compared against", () => {
    expect(recordedBaseline.metrics).toEqual(fixtureReport.metrics);
    expect(compareToBaseline(recordedBaseline, fixtureReport)).toEqual([]);
  });

  it("fails the lane when the top supported passage is dropped from the corpus", async () => {
    const target = fixture.cases.find((entry) => {
      if (!entry.answerable) return false;
      return entry.results.some((result) => {
        const page = pagesFixture.pages[result.url];
        return page !== undefined && page.includes(entry.answer ?? "\u0000");
      });
    });
    expect(target).toBeDefined();
    const supportedUrl = target!.results.find((result) => {
      const page = pagesFixture.pages[result.url];
      return page !== undefined && page.includes(target!.answer ?? "\u0000");
    })!.url;
    const degradedCases = fixture.cases.map((entry) =>
      entry.id === target!.id
        ? { ...entry, results: entry.results.filter((result) => result.url !== supportedUrl) }
        : entry,
    );
    const degraded = await runAnswerBenchmark(degradedCases, fixture.k, { fetch: fetchPage }, {
      supportThreshold: fixture.support_threshold,
    });
    expect(degraded.metrics.answer_recall_at_k).toBeLessThan(fixtureReport.metrics.answer_recall_at_k);
    const violations = compareToBaseline(recordedBaseline, degraded);
    expect(violations.map((entry) => entry.metric)).toContain("answer_recall_at_k");
  });
});
