// changelog-release.test — promotion and release-header validation tests.
// Role: test. Vitest discovers scripts/**/*.test.ts via vitest.config.ts.
import { describe, expect, it } from "vitest";
import { promoteUnreleased, validateReleaseHeader } from "./changelog-release.js";

describe("promoteUnreleased", () => {
  it("fills a seeded empty heading above a lower Unreleased section", () => {
    const input = `# Changelog

## 2026.12.20 — 

## 2026.12.17 — Old

- old

## Unreleased — Search fixes

- new bullet
`;
    const out = promoteUnreleased(input, "2026.12.20");
    expect(out).toContain("## 2026.12.20 — Search fixes");
    expect(out).toContain("- new bullet");
    expect(out).toContain("## 2026.12.17 — Old");
    expect(out).toContain("- old");
    expect(out).not.toContain("## Unreleased");
    expect(out.indexOf("## 2026.12.20")).toBeLessThan(out.indexOf("## 2026.12.17"));
  });

  it("keeps an existing seeded title and body and appends with one blank line", () => {
    const input = `# Changelog

## 2026.12.20 — Kept title

- existing

## Unreleased — Ignored title

- appended
`;
    const out = promoteUnreleased(input, "2026.12.20");
    expect(out).toContain("## 2026.12.20 — Kept title\n\n- existing\n\n- appended\n");
    expect(out).not.toContain("Ignored title");
    expect(out).not.toContain("Unreleased");
  });

  it("inserts a new heading before the first dated section when absent", () => {
    const input = `# Changelog

## 2026.12.17 — Old

- old

## Unreleased — Notes

- fresh
`;
    const out = promoteUnreleased(input, "2026.12.20");
    expect(out).toContain("## 2026.12.20 — Notes");
    expect(out.indexOf("## 2026.12.20")).toBeLessThan(out.indexOf("## 2026.12.17"));
    expect(out).toContain("- fresh");
    expect(out).not.toContain("Unreleased");
  });

  it("leaves the document unchanged when no Unreleased heading exists", () => {
    const input = `# Changelog\n\n## 2026.12.17 — Old\n\n- old\n`;
    expect(promoteUnreleased(input, "2026.12.20")).toBe(input);
  });

  it("falls back to Release <version> for a bare or empty Unreleased title", () => {
    const bare = `# Changelog\n\n## 2026.12.20 — \n\n## Unreleased\n\n- item\n`;
    const bareOut = promoteUnreleased(bare, "2026.12.20");
    expect(bareOut).toContain("## 2026.12.20 — Release 2026.12.20");
    const empty = `# Changelog\n\n## 2026.12.20 — \n\n## Unreleased —   \n\n- item\n`;
    expect(promoteUnreleased(empty, "2026.12.20")).toContain(
      "## 2026.12.20 — Release 2026.12.20",
    );
  });

  it("is idempotent on a second run", () => {
    const input = `# Changelog\n\n## 2026.12.20 — \n\n## Unreleased — Notes\n\n- one\n`;
    const once = promoteUnreleased(input, "2026.12.20");
    expect(promoteUnreleased(once, "2026.12.20")).toBe(once);
  });
});

describe("validateReleaseHeader", () => {
  const valid = `# Changelog\n\n## 2026.12.20 — Title\n\n- bullet\n\n## 2026.12.17 — Old\n`;

  it("passes for one dated top heading with a title and no Unreleased", () => {
    expect(validateReleaseHeader(valid, "2026.12.20")).toEqual({ ok: true });
  });

  it("fails on duplicate version headings", () => {
    const dup = `${valid}\n## 2026.12.20 — Duplicate\n`;
    expect(validateReleaseHeader(dup, "2026.12.20").ok).toBe(false);
  });

  it("fails on an empty title", () => {
    expect(validateReleaseHeader(`# Changelog\n\n## 2026.12.20 — \n`, "2026.12.20").ok).toBe(false);
  });

  it("fails on the wrong version at the top", () => {
    expect(validateReleaseHeader(valid, "2026.12.21").ok).toBe(false);
  });

  it("fails when an Unreleased heading remains", () => {
    const leftover = `# Changelog\n\n## 2026.12.20 — Title\n\n## Unreleased\n`;
    expect(validateReleaseHeader(leftover, "2026.12.20").ok).toBe(false);
  });
});
