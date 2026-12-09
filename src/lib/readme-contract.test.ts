// @implements REQ-078
import { describe, it, expect } from "vitest";
import {
  npmCommandIssues,
  npmLinkIssues,
  providerTableIssues,
  type ReadmeLink,
} from "./readme-contract.js";

const link = (url: string, line = 1): ReadmeLink => ({ line, text: "link", url });

describe("npmCommandIssues", () => {
  it("passes for an existing script", () => {
    expect(npmCommandIssues("Run `npm run check`.", { check: "x" })).toEqual([]);
  });

  it("flags a missing script at its line", () => {
    const issues = npmCommandIssues("a\nb\nnpm run missing", { check: "x" });
    expect(issues).toHaveLength(1);
    expect(issues[0].line).toBe(3);
  });

  it("ignores a bare npm run and commented commands", () => {
    expect(npmCommandIssues("<!--\nnpm run missing\n-->\nnpm run\n", {})).toEqual([]);
  });

  it("keeps line numbers after the comment block", () => {
    const issues = npmCommandIssues("<!--\nnpm run missing\n-->\nnpm run missing", {});
    expect(issues).toHaveLength(1);
    expect(issues[0].line).toBe(4);
  });
});

describe("npmLinkIssues", () => {
  const files = ["skills", "dist"];
  const root = "/repo";

  it("ignores external, anchor, and protocol-relative links", () => {
    expect(npmLinkIssues([
      link("#section"),
      link("https://example.com"),
      link("//cdn.example.com/x"),
      link("mailto:a@b.c"),
      link("tel:123"),
      link("data:text/plain,x"),
    ], files, root)).toEqual([]);
  });

  it("allows packaged and always-included files", () => {
    expect(npmLinkIssues([
      link("skills/SKILL.md"),
      link("README.md"),
      link("LICENSE"),
      link("package.json"),
      link("README.md#install"),
      link("skills/SKILL.md?x=1"),
    ], files, root)).toEqual([]);
  });

  it("flags an unpackaged file", () => {
    const issues = npmLinkIssues([link("infobroker.md"), link("docs/foo.md")], files, root);
    expect(issues).toHaveLength(2);
  });

  it("flags a root-relative link", () => {
    expect(npmLinkIssues([link("/docs")], files, root)[0].msg).toContain("Root-relative");
  });

  it("flags a path outside the root", () => {
    expect(npmLinkIssues([link("../outside.md")], files, root)[0].msg).toContain("escapes");
  });
});

describe("providerTableIssues", () => {
  const config = {
    providers: {
      alpha: { tier: "builtin" },
      beta: { tier: "free_http", auth_env: "BETA_KEY", auth_optional: true },
      gamma: { tier: "keyed_http", auth_env: "GAMMA_KEY" },
      delta: { tier: "self_hosted_http" },
      native_fetch: { tier: "builtin" },
    },
  };
  const displayNames = {
    alpha: "Alpha",
    beta: "Beta",
    gamma: "Gamma",
    delta: "Delta",
  };
  const table = `## Providers

| Provider | Tier | Type | Key Required |
|----------|------|------|-------------|
| Alpha | Built-in | Web | No |
| Beta | Free HTTP | Academic | Optional |
| Gamma | Keyed HTTP | Synthesis | Yes |
| Delta | Self-hosted | Search | Yes (self) |

## Configuration
`;

  it("passes for matching cells", () => {
    expect(providerTableIssues(table, config, displayNames)).toEqual([]);
  });

  it("flags a wrong tier", () => {
    const bad = table.replace("Gamma | Keyed HTTP", "Gamma | Free HTTP");
    expect(providerTableIssues(bad, config, displayNames).some((i) => /Gamma.*Tier/.test(i.msg))).toBe(true);
  });

  it("flags a wrong key", () => {
    const bad = table.replace("Beta | Free HTTP | Academic | Optional", "Beta | Free HTTP | Academic | Yes");
    expect(providerTableIssues(bad, config, displayNames).some((i) => /Beta.*Key/.test(i.msg))).toBe(true);
  });

  it("flags a missing row", () => {
    const bad = table.replace("| Delta | Self-hosted | Search | Yes (self) |\n", "");
    expect(providerTableIssues(bad, config, displayNames).some((i) => /Delta.*missing/.test(i.msg))).toBe(true);
  });

  it("flags an extra row", () => {
    const bad = table.replace(
      "| Delta | Self-hosted | Search | Yes (self) |",
      "| Delta | Self-hosted | Search | Yes (self) |\n| Extra | Built-in | Web | No |",
    );
    expect(providerTableIssues(bad, config, displayNames).some((i) => /Extra.*not in config/.test(i.msg))).toBe(true);
  });

  it("flags a duplicate row", () => {
    const bad = table.replace(
      "| Delta | Self-hosted | Search | Yes (self) |",
      "| Delta | Self-hosted | Search | Yes (self) |\n| Delta | Self-hosted | Search | Yes (self) |",
    );
    expect(providerTableIssues(bad, config, displayNames).some((i) => /more than once/.test(i.msg))).toBe(true);
  });

  it("flags an unmapped slug", () => {
    const cfg = { providers: { unknown: { tier: "builtin" } } };
    expect(providerTableIssues(table, cfg, displayNames)[0].msg).toContain("no README display name");
  });
});
