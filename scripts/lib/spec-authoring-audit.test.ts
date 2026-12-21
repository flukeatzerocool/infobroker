// spec-authoring-audit.test.ts — unit tests for the narrow spec authoring audit.
//
// Role: test. Positive fixtures cover each recurring defect rule, the
// tool-signature exemption, §D note mismatches, and a live-spec zero check.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { auditGroupNotes, auditReqAuthoring } from "./spec-authoring-audit.js";

const ROOT = join(import.meta.dirname, "..", "..");
const LIVE = readFileSync(join(ROOT, "infobroker.md"), "utf-8");

describe("auditReqAuthoring", () => {
  it("flags decimal score thresholds and decimals wording", () => {
    expect(auditReqAuthoring("REQ-900", "Confidence SHALL be ≥ 0.75 when corroborated.").map((f) => f.rule)).toContain(
      "score-recipe",
    );
    expect(auditReqAuthoring("REQ-901", "Scores are rounded to 2 decimals.").map((f) => f.rule)).toContain(
      "score-recipe",
    );
  });

  it("flags an HTML element tag catalogue", () => {
    const findings = auditReqAuthoring("REQ-902", "Strip <script>, <nav>, <iframe> elements before storage.");
    expect(findings.map((f) => f.rule)).toContain("tag-catalogue");
  });

  it("flags lifecycle deferral phrases", () => {
    for (const body of [
      "Enforcement is deferred to a future configuration version.",
      "This constraint is not yet enforced by the server.",
    ]) {
      expect(auditReqAuthoring("REQ-903", body).map((f) => f.rule)).toContain("lifecycle-deferral");
    }
  });

  it("flags transaction mechanics", () => {
    const findings = auditReqAuthoring("REQ-904", "Writes SHALL use BEGIN IMMEDIATE and a savepoint.");
    expect(findings.map((f) => f.rule)).toContain("transaction-mechanics");
  });

  it("exempts tool-signature bodies declaring Parameters:", () => {
    const body = "Parameters: score rounded to 2 decimals; strip <script>; use BEGIN IMMEDIATE; not yet enforced.";
    expect(auditReqAuthoring("REQ-905", body)).toEqual([]);
  });

  it("reports no findings on the live spec", () => {
    const s4 = LIVE.indexOf("## §4 Requirements");
    const s5 = LIVE.indexOf("## §5 Build Process");
    const body = LIVE.slice(s4, s5);
    const headerRe = /\*\*REQ-(\d{3}[a-z]?)\b[^*]*\*\*\n?/g;
    const reqs: Array<{ id: string; body: string }> = [];
    let last = 0;
    for (let m = headerRe.exec(body); m !== null; m = headerRe.exec(body)) {
      if (reqs.length > 0) reqs[reqs.length - 1]!.body = body.slice(last, m.index);
      reqs.push({ id: `REQ-${m[1]}`, body: "" });
      last = m.index + m[0].length;
    }
    if (reqs.length > 0) reqs[reqs.length - 1]!.body = body.slice(last);
    expect(reqs.length).toBeGreaterThan(0);
    const findings = reqs.flatMap((req) => auditReqAuthoring(req.id, req.body));
    expect(findings).toEqual([]);
  });
});

describe("auditGroupNotes", () => {
  const fixture = `## §D Appendix: Feature Taxonomy

| # | Feature area | Tools | Primary REQs | Gate |
|---|--------------|-------|--------------|------|
| 1 | Direction | tool-a | REQ-001, REQ-002, REQ-003 | G1 |
| 2 | Reports | (no tools) | REQ-010, REQ-011, REQ-012, REQ-013 | G1 |

Notes:

- **Group 1** covers the direction contract (REQ-001, REQ-002).
- **Group 2** covers the report contract (REQ-010–013, REQ-020).
`;

  it("flags a note member absent from the group's Primary REQs", () => {
    const findings = auditGroupNotes(fixture);
    expect(findings.some((f) => f.rule === "group-note-absent" && f.message.includes("REQ-020"))).toBe(true);
  });

  it("flags a range that sweeps in an ID from another group", () => {
    const bad = fixture.replace("REQ-010–013", "REQ-001–013");
    const findings = auditGroupNotes(bad);
    expect(findings.some((f) => f.rule === "group-note-range" && f.message.includes("REQ-003"))).toBe(true);
  });

  it("reports no findings on the live spec", () => {
    expect(auditGroupNotes(LIVE)).toEqual([]);
  });
});
