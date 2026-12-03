// @implements REQ-026h span-located
// @implements REQ-026h span-unavailable
// @implements REQ-026h span-decimals
import { describe, it, expect } from "vitest";
import { locateSupport, splitSentences, supportVerdict, claimsConflict, MAX_SPAN_TEXT } from "./span.js";

describe("splitSentences", () => {
  it("splits on sentence punctuation and keeps offsets", () => {
    const text = "First sentence. Second sentence! Third?";
    const slices = splitSentences(text);
    expect(slices).toHaveLength(3);
    for (const slice of slices) {
      expect(text.slice(slice.start, slice.end)).toBe(slice.text);
    }
  });

  it("returns one slice when there is no punctuation", () => {
    const slices = splitSentences("  plain text without punctuation  ");
    expect(slices).toHaveLength(1);
    expect(slices[0]!.text).toBe("plain text without punctuation");
  });

  it("keeps a decimal number inside one sentence (CR-7)", () => {
    const text = "Roughly 2.5 million people live there. The city grew fast.";
    const slices = splitSentences(text);
    expect(slices).toHaveLength(2);
    expect(slices[0]!.text).toBe("Roughly 2.5 million people live there.");
    expect(slices[1]!.text).toBe("The city grew fast.");
    for (const slice of slices) {
      expect(text.slice(slice.start, slice.end)).toBe(slice.text);
    }
  });

  it("does not split a version string", () => {
    const text = "Upgraded to v1.2.3 yesterday. It works fine.";
    expect(splitSentences(text).map((slice) => slice.text)).toEqual([
      "Upgraded to v1.2.3 yesterday.",
      "It works fine.",
    ]);
  });

  it("keeps the pre-existing ellipsis split", () => {
    // Parity with the old terminator regex: "..." still ends a sentence.
    expect(splitSentences("It works... mostly!").map((slice) => slice.text)).toEqual([
      "It works...",
      "mostly!",
    ]);
  });

  it("returns nothing for empty text", () => {
    expect(splitSentences("")).toEqual([]);
    expect(splitSentences("   ")).toEqual([]);
  });
});

describe("locateSupport", () => {
  it("finds the sentence that carries the claim", () => {
    const snippet =
      "Unrelated opening matter. Red teaming reduces model risk in production. Another trailing note.";
    const span = locateSupport(snippet, "red teaming reduces model risk");
    expect(span).not.toBeNull();
    expect(span!.text).toBe("Red teaming reduces model risk in production.");
    expect(snippet.slice(span!.start, span!.end)).toBe(span!.text);
  });

  it("skips leading whitespace from the offsets", () => {
    const snippet = "  Intro words. The claim lives here for the test.";
    const span = locateSupport(snippet, "the claim lives here");
    expect(span!.text.startsWith("The claim")).toBe(true);
    expect(snippet[span!.start]).toBe("T");
  });

  it("keeps the decimal the claim depends on inside the span (CR-7)", () => {
    const snippet = "Roughly 2.5 million people live there. The city grew fast.";
    const span = locateSupport(snippet, "2.5 million people live there");
    expect(span).not.toBeNull();
    expect(span!.text).toBe("Roughly 2.5 million people live there.");
    expect(snippet.slice(span!.start, span!.end)).toBe(span!.text);
  });

  it("returns null when no sentence clears the overlap floor", () => {
    expect(locateSupport("Completely unrelated content.", "quantum entanglement teleportation")).toBeNull();
  });

  it("returns null for empty inputs", () => {
    expect(locateSupport("", "a claim")).toBeNull();
    expect(locateSupport("a claim", "   ")).toBeNull();
  });

  it("caps the returned text and keeps the offsets consistent", () => {
    const long = `${"alpha ".repeat(60)}end.`;
    const span = locateSupport(long, "alpha alpha alpha");
    expect(span).not.toBeNull();
    expect(span!.text.length).toBeLessThanOrEqual(MAX_SPAN_TEXT);
    expect(long.slice(span!.start, span!.end)).toBe(span!.text);
  });

  it("is deterministic", () => {
    const snippet = "Alpha beta gamma. Delta epsilon zeta.";
    const a = locateSupport(snippet, "delta epsilon");
    const b = locateSupport(snippet, "delta epsilon");
    expect(a).toEqual(b);
  });
});

describe("supportVerdict (REQ-026j)", () => {
  // @implements REQ-026j support-contradicts
  it("labels a number disagreement as contradicts", () => {
    const span = locateSupport("output rose 12 percent.", "output rose 15 percent");
    expect(span).not.toBeNull();
    expect(supportVerdict(span, "output rose 15 percent")).toBe("contradicts");
  });

  // @implements REQ-026j support-contradicts
  it("labels a negation-polarity mismatch as contradicts", () => {
    const text = "the policy does not reduce emissions";
    const span = { start: 0, end: text.length, text };
    expect(supportVerdict(span, "the policy reduces emissions")).toBe("contradicts");
  });

  // @implements REQ-026j support-insufficient
  it("labels a named-entity mismatch as insufficient", () => {
    const span = locateSupport(
      "the Nile river discharge increased.",
      "the Amazon river discharge increased",
    );
    expect(span).not.toBeNull();
    expect(supportVerdict(span, "the Amazon river discharge increased")).toBe("insufficient");
  });

  // @implements REQ-026j support-entails
  it("labels a matching span as entails, and a missing span as insufficient", () => {
    const span = locateSupport(
      "the bridge inspection found the structure sound.",
      "the bridge inspection found the structure sound",
    );
    expect(supportVerdict(span, "the bridge inspection found the structure sound")).toBe("entails");
    expect(supportVerdict(null, "the bridge inspection found the structure sound")).toBe("insufficient");
  });
});

describe("claimsConflict (REQ-026f)", () => {
  it("treats a directional word as assertion, not negation", () => {
    expect(
      claimsConflict("coffee reduces the risk of heart disease", "coffee affects heart disease risk"),
    ).toBe(false);

    const span = locateSupport(
      "coffee reduces the risk of heart disease in many adults",
      "coffee reduces the risk of heart disease",
    );
    expect(span).not.toBeNull();
    expect(supportVerdict(span, "coffee reduces the risk of heart disease")).toBe("entails");
  });

  it("keeps a true opposite pair in conflict", () => {
    expect(claimsConflict("coffee reduces risk", "coffee increases risk")).toBe(true);
  });
});
