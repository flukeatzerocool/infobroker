// @implements REQ-060b REQ-064
import { describe, it, expect } from "vitest";
import { isLikelyBinary } from "./content-sniff.js";

describe("isLikelyBinary (REQ-060b/REQ-064)", () => {
  it("recognizes a PDF magic at the head", () => {
    expect(isLikelyBinary("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>")).toBe(true);
  });

  it("recognizes a sample dominated by control bytes", () => {
    expect(isLikelyBinary("abc\u0000\u0001\u0002\u0003def ghi jkl")).toBe(true);
  });

  it("recognizes a sample dominated by replacement characters", () => {
    expect(isLikelyBinary("\ufffd\ufffd\ufffd\ufffd\ufffd plain tail")).toBe(true);
  });

  it("leaves ordinary prose and long URLs alone", () => {
    expect(
      isLikelyBinary(
        "Battery range for electric vehicles depends on capacity, temperature, and driving speed. See https://energy.example.com/reports/2026/ev-range?utm_source=feed for the source table.",
      ),
    ).toBe(false);
  });

  it("treats whitespace-only and empty input as text", () => {
    expect(isLikelyBinary("")).toBe(false);
    expect(isLikelyBinary("title\n\nbody\ttext")).toBe(false);
  });
});
