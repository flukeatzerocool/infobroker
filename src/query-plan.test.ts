// @implements REQ-020m
// Query-plan decomposition goldens (REQ-020m): one test per question shape,
// the tier caps, caller replacement, entity/alias expansion, and original-first
// ordering across the committed answer corpus.
import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { planQuery } from "./query-plan.js";

const REPO_ROOT = join(import.meta.dirname, "..");

// @implements REQ-020m shape-definition
test("classifies the shape of a definition question", () => {
  const plan = planQuery("What is quantum entanglement?", 3);
  expect(plan.shape).toBe("definition");
  expect(plan.variants.map((variant) => variant.query)).toEqual([
    "What is quantum entanglement?",
    "definition of quantum entanglement",
    "quantum entanglement explained",
  ]);
});

// @implements REQ-020m shape-comparison
test("classifies a comparison question and emits one variant per option", () => {
  const plan = planQuery("postgres vs mysql for analytics", 3);
  expect(plan.shape).toBe("comparison");
  expect(plan.variants.map((variant) => variant.query)).toEqual([
    "postgres vs mysql for analytics",
    "postgres analytics",
    "mysql analytics",
  ]);
  expect(plan.variants.map((variant) => variant.origin)).toEqual(["original", "comparison", "comparison"]);
});

// @implements REQ-020m shape-causal
test("classifies a causal question", () => {
  const plan = planQuery("Why did the Roman Empire fall", 3);
  expect(plan.shape).toBe("causal");
  expect(plan.variants.map((variant) => variant.query)).toEqual([
    "Why did the Roman Empire fall",
    "causes of the Roman Empire fall",
    "effects of the Roman Empire fall",
  ]);
});

// @implements REQ-020m shape-enumeration
test("classifies an enumeration question", () => {
  const plan = planQuery("list types of encryption algorithms", 3);
  expect(plan.shape).toBe("enumeration");
  expect(plan.variants.map((variant) => variant.query)).toEqual([
    "list types of encryption algorithms",
    "encryption algorithms examples",
    "encryption algorithms types",
  ]);
});

// @implements REQ-020m shape-temporal
test("classifies a temporal question", () => {
  const plan = planQuery("history of the internet", 3);
  expect(plan.shape).toBe("temporal");
  expect(plan.variants.map((variant) => variant.query)).toEqual([
    "history of the internet",
    "the internet timeline",
    "the internet history",
  ]);
});

describe("planQuery caps and ordering (REQ-020m)", () => {
  test("caps the plan at the named tier's variant budget", () => {
    const query = "list types of encryption algorithms";
    expect(planQuery(query, "quick").variants).toHaveLength(1);
    expect(planQuery(query, "standard").variants).toHaveLength(3);
    expect(planQuery(query, "deep").variants).toHaveLength(5);
  });

  test("a numeric cap floors to at least 1 and reports dropped candidates", () => {
    const plan = planQuery("list types of encryption algorithms", 2);
    expect(plan.cap).toBe(2);
    expect(plan.variants).toHaveLength(2);
    expect(plan.truncated).toBeGreaterThan(0);
  });

  test("a general question falls back to keyword expansion", () => {
    const plan = planQuery("quantum computing", 3);
    expect(plan.shape).toBe("general");
    expect(plan.variants.map((variant) => variant.query)).toEqual(["quantum computing", "quantum", "computing"]);
    expect(plan.variants.slice(1).every((variant) => variant.origin === "keyword")).toBe(true);
  });
});

describe("planQuery caller replacement (REQ-020m)", () => {
  test("a caller list replaces the derived variants in caller order", () => {
    const plan = planQuery("postgres vs mysql for analytics", 3, {
      subQuestions: ["postgres analytics", "mysql analytics"],
    });
    expect(plan.shape).toBe("comparison");
    expect(plan.truncated).toBe(0);
    expect(plan.variants).toEqual([
      { query: "postgres analytics", origin: "caller" },
      { query: "mysql analytics", origin: "caller" },
    ]);
  });

  test("a caller list longer than the cap is truncated and reports the drop", () => {
    const plan = planQuery("postgres vs mysql for analytics", 3, {
      subQuestions: ["one", "two", "three", "four", "five"],
    });
    expect(plan.variants).toHaveLength(3);
    expect(plan.truncated).toBe(2);
    expect(plan.variants.every((variant) => variant.origin === "caller")).toBe(true);
  });

  test("an empty caller list is treated as absent", () => {
    const plan = planQuery("quantum computing", 3, { subQuestions: [] });
    expect(plan.variants[0]).toEqual({ query: "quantum computing", origin: "original" });
  });
});

describe("planQuery entity expansion (REQ-020m)", () => {
  test("expands an entity and its hyphen alias", () => {
    const plan = planQuery("What is the Eiffel Tower?", 5);
    const queries = plan.variants.map((variant) => variant.query);
    expect(plan.entities).toContain("Eiffel Tower");
    expect(queries).toContain("Eiffel Tower");
    expect(queries).toContain("Eiffel-Tower");
  });
});

describe("planQuery corpus ordering (REQ-020m)", () => {
  test("keeps the original query first for every committed answer case", () => {
    const corpus = JSON.parse(
      readFileSync(join(REPO_ROOT, "test-fixtures", "answers", "queries.json"), "utf-8")
    ) as { cases: Array<{ query: string }> };
    expect(corpus.cases).toHaveLength(50);
    for (const item of corpus.cases) {
      expect(planQuery(item.query, 3).variants[0]?.query, item.query).toBe(item.query);
    }
  });
});
