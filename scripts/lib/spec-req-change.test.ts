// spec-req-change.test — unit tests for REQ-body change detection.
// Role: test. Vitest discovers scripts/**/*.test.ts via vitest.config.ts.
import { describe, expect, it } from "vitest";
import { extractReqBodies, specReqChanged } from "./spec-req-change.js";

const BASE = `# Spec

Narrative before.

**REQ-001 — Alpha Title**
First sentence SHALL hold.
Second wrapped sentence MUST stay.

**REQ-002 — Beta**
Beta body.

## §5 Narrative
More prose.
`;

describe("specReqChanged", () => {
  it("unchanged for identical input", () => {
    expect(specReqChanged(BASE, BASE)).toBe(false);
  });

  it("detects an added REQ block", () => {
    const current = `${BASE}\n**REQ-003 — Gamma**\nGamma body.\n`;
    expect(specReqChanged(BASE, current)).toBe(true);
  });

  it("detects a removed REQ block", () => {
    const current = BASE.replace(/\*\*REQ-002 — Beta\*\*\nBeta body\.\n/, "");
    expect(specReqChanged(BASE, current)).toBe(true);
  });

  it("detects a one-line body change", () => {
    const current = BASE.replace("Beta body.", "Beta changed body.");
    expect(specReqChanged(BASE, current)).toBe(true);
  });

  it("detects a wrapped multi-line body change deep in a paragraph", () => {
    const current = BASE.replace("Second wrapped sentence MUST stay.", "Second wrapped sentence MUST change.");
    expect(specReqChanged(BASE, current)).toBe(true);
  });

  it("counts a modality case change in the body", () => {
    const current = BASE.replace("SHALL hold", "shall hold");
    expect(specReqChanged(BASE, current)).toBe(true);
  });

  it("ignores a header-only title case change", () => {
    const current = BASE.replace("**REQ-001 — Alpha Title**", "**REQ-001 — alpha title**");
    expect(specReqChanged(BASE, current)).toBe(false);
  });

  it("ignores narrative changes outside REQ blocks", () => {
    const current = BASE.replace("Narrative before.", "Narrative rewritten.").replace(
      "More prose.",
      "Different prose.",
    );
    expect(specReqChanged(BASE, current)).toBe(false);
  });

  it("extracts wrapped bodies as one block per REQ id", () => {
    const bodies = extractReqBodies(BASE);
    expect(bodies.get("REQ-001")).toBe("First sentence SHALL hold.\nSecond wrapped sentence MUST stay.");
    expect(bodies.get("REQ-002")).toBe("Beta body.");
  });
});
