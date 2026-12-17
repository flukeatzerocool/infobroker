// @implements REQ-145
import { describe, it, expect } from "vitest";
import { conservativeFallbackLayer } from "./config-safety.js";

const SHIPPED = {
  content_policy: {
    mode: "flag",
    threshold: 0.2,
    patterns: { injection: ["ignore previous instructions"] },
  },
  source_quality: { blocklist: ["base.example"] },
  fetch: { allow_private_urls: false },
};

describe("conservative safety fallback kernel (REQ-145)", () => {
  it("preserves a stricter block mode and a lower threshold from a broken layer", () => {
    const layer = conservativeFallbackLayer(
      { bogus: true, content_policy: { mode: "block", threshold: 0.1 } },
      SHIPPED
    );
    const policy = layer.content_policy as Record<string, unknown>;
    expect(policy.mode).toBe("block");
    expect(policy.threshold).toBe(0.1);
    expect(layer.preserved).toContain("content_policy.mode");
    expect(layer.preserved).toContain("content_policy.threshold");
  });

  it("never relaxes block or flag to a weaker mode", () => {
    const layer = conservativeFallbackLayer(
      { content_policy: { mode: "off" } },
      { content_policy: { mode: "block" } }
    );
    expect((layer.content_policy as Record<string, unknown>).mode).toBe("block");
    expect(layer.preserved).not.toContain("content_policy.mode");
  });

  it("keeps the strictest minimum of valid thresholds and ignores malformed ones", () => {
    const lowerUser = conservativeFallbackLayer({ content_policy: { threshold: 0.05 } }, SHIPPED);
    expect((lowerUser.content_policy as Record<string, unknown>).threshold).toBe(0.05);
    const higherUser = conservativeFallbackLayer({ content_policy: { threshold: 0.9 } }, SHIPPED);
    expect((higherUser.content_policy as Record<string, unknown>).threshold).toBe(0.2);
    const malformed = conservativeFallbackLayer({ content_policy: { threshold: "low" } }, SHIPPED);
    expect((malformed.content_policy as Record<string, unknown>).threshold).toBe(0.2);
    expect(malformed.preserved).not.toContain("content_policy.threshold");
  });

  it("unions valid blocklist and pattern arrays with shipped values", () => {
    const layer = conservativeFallbackLayer(
      {
        source_quality: { blocklist: ["user.example"] },
        content_policy: { patterns: { injection: ["new phrase"], extra: ["x"] } },
      },
      SHIPPED
    );
    expect(layer.source_quality).toEqual({ blocklist: ["user.example", "base.example"] });
    const policy = layer.content_policy as Record<string, unknown>;
    expect(policy.patterns).toEqual({
      injection: ["new phrase", "ignore previous instructions"],
      extra: ["x"],
    });
    expect(layer.preserved).toContain("source_quality.blocklist");
    expect(layer.preserved).toContain("content_policy.patterns");
  });

  it("never enables fetch.allow_private_urls by fallback", () => {
    const layer = conservativeFallbackLayer(
      { fetch: { allow_private_urls: true }, content_policy: { mode: "block" } },
      SHIPPED
    );
    expect(layer.fetch).toBeUndefined();
    expect((layer.content_policy as Record<string, unknown>).mode).toBe("block");
  });

  it("ignores a malformed safety subset without throwing", () => {
    const layer = conservativeFallbackLayer(
      {
        content_policy: ["block"],
        source_quality: { blocklist: ["ok", 42] },
        fetch: "private",
      },
      SHIPPED
    );
    const policy = layer.content_policy as Record<string, unknown>;
    expect(policy.mode).toBe("flag");
    expect(layer.source_quality).toBeUndefined();
    expect(layer.fetch).toBeUndefined();
  });
});
