// ab-descriptions-preload.test.ts — proves the harness preload changes exactly
// the targeted tool description and leaves every other description alone.
// Role: test.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer } from "./client.js";

const PRELOAD = join(import.meta.dirname, "..", "scripts", "ab-descriptions-preload.mjs");
const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("ab-descriptions-preload", () => {
  it("advertises the candidate description and leaves a second tool unchanged", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ab-preload-"));
    dirs.push(dir);
    const variantFile = join(dir, "candidate.json");
    writeFileSync(
      variantFile,
      JSON.stringify({ infobroker_search_web: "CANDIDATE: use this for the A/B search task." })
    );

    const server = await startServer({
      extraPreloads: [PRELOAD],
      extraEnv: { DEBATE_CLUB_DESCRIPTIONS: readFileSync(variantFile, "utf8") },
    });
    try {
      const defs = await server.listToolDefs();
      const search = defs.find((tool) => tool.name === "infobroker_search_web");
      const fetch = defs.find((tool) => tool.name === "infobroker_fetch_page");
      expect(search?.description).toBe("CANDIDATE: use this for the A/B search task.");
      expect(typeof fetch?.description).toBe("string");
      expect(fetch?.description).toContain("Use when");
      expect(fetch?.description).not.toContain("CANDIDATE:");
    } finally {
      server.stop();
    }
  });

  it("serves the shipped descriptions when no variant is set", async () => {
    const server = await startServer({ extraPreloads: [PRELOAD] });
    try {
      const defs = await server.listToolDefs();
      const search = defs.find((tool) => tool.name === "infobroker_search_web");
      expect(search?.description).toContain("Use when");
      expect(search?.description).not.toContain("CANDIDATE:");
    } finally {
      server.stop();
    }
  });
});
