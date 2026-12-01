// @implements REQ-060b REQ-064
import { describe, it, expect } from "vitest";
import { isErrorPage, isLikelyBinary } from "./content-sniff.js";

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

describe("isErrorPage (REQ-021g)", () => {
  it("recognizes the reader's upstream error notice", () => {
    expect(isErrorPage("Title: Example\n\nWarning: Target URL returned error 404: Not Found\n\nMarkdown Content:")).toBe(true);
  });

  it("recognizes a maintenance page served with 200", () => {
    expect(isErrorPage("Our site is down for scheduled maintenance. Please check back later.")).toBe(true);
  });

  it("recognizes a service-unavailable page", () => {
    expect(isErrorPage("503 Service Unavailable\nThe server is temporarily unable to handle the request.")).toBe(true);
  });

  it("leaves a legitimate page that discusses HTTP errors alone", () => {
    expect(
      isErrorPage(
        "HTTP status codes explained. A 503 Service Unavailable response means the server is overloaded. This guide shows how clients should retry with backoff.",
      ),
    ).toBe(false);
  });

  it("leaves ordinary article text alone", () => {
    expect(isErrorPage("Battery range for electric vehicles depends on capacity and temperature.")).toBe(false);
  });
});
