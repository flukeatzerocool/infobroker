// @implements REQ-021g cache-hit
// @implements REQ-021g stale-fallthrough
import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheHitPayload, shouldAutoIndex, shouldUseKbCache } from "./fetch-cache.js";
import { getKbStoreStatus, refreshKbStoreStatus } from "./kb.js";
import { startStubProvider, writeHermeticConfig } from "./lib/stub-provider.js";
import { withServer } from "./lib/mcp-stdio.js";
import type { KbConfig } from "./types.js";

afterEach(() => {
  refreshKbStoreStatus(undefined);
});

describe("fetch cache freshness (REQ-021g)", () => {
  const now = 1_000_000_000;

  it("uses a fresh entry", () => {
    expect(shouldUseKbCache({ ingested_at: now - 1000 }, 60_000, now)).toBe(true);
  });

  it("falls through when the entry is stale", () => {
    expect(shouldUseKbCache({ ingested_at: now - 120_000 }, 60_000, now)).toBe(false);
  });

  it("does not cache when no entry exists", () => {
    expect(shouldUseKbCache(null, 60_000, now)).toBe(false);
    expect(shouldUseKbCache(undefined, 60_000, now)).toBe(false);
  });

  it("rejects a malformed timestamp", () => {
    expect(shouldUseKbCache({ ingested_at: Number.NaN }, 60_000, now)).toBe(false);
  });
});

describe("cache-hit truncation (REQ-004)", () => {
  it("passes a short page through unchanged", () => {
    const out = cacheHitPayload("short", 100);
    expect(out).toEqual({ snippet: "short", truncated: false });
  });

  it("writes the full page and reports output_path when clipped", () => {
    const text = "a".repeat(1000);
    const out = cacheHitPayload(text, 100);
    expect(out.truncated).toBe(true);
    expect(out.outputPath).toBeTruthy();
    expect(readFileSync(out.outputPath!, "utf8")).toBe(text);
    expect(out.snippet).toContain("truncated at 100 chars");
  });
});

// @implements REQ-021g fresh-bypass
describe("requested cache bypass (REQ-021g)", () => {
  const now = 1_000_000_000;

  it("fresh bypasses the cache", () => {
    expect(shouldUseKbCache({ ingested_at: now - 1000 }, 60_000, now, true)).toBe(false);
  });
});

// @implements REQ-021g skip-locked-store
describe("locked store cache skip (REQ-021g)", () => {
  it("skips cache reads when the knowledge base store is locked", () => {
    const dir = mkdtempSync(join(tmpdir(), "ib-fetch-lock-"));
    try {
      const kbDir = join(dir, "kb");
      mkdirSync(kbDir, { recursive: true, mode: 0o700 });
      const header = Buffer.alloc(100);
      header.write("SQLite format 3\0", 0, "binary");
      header.writeUInt32BE(99, 60);
      writeFileSync(join(kbDir, "vector-store.sqlite"), header);
      const config = JSON.parse(readFileSync(join(import.meta.dirname, "..", "config.json"), "utf8")) as {
        kb: KbConfig;
      };
      refreshKbStoreStatus({ ...config.kb, storage_path: kbDir });
      expect(getKbStoreStatus().state).toBe("locked");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fetches over the network and reports meta.cache unavailable on a newer-format locked store", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ib-fetch-lock-spawn-"));
    const stub = await startStubProvider({
      pageBody: "<html><body><p>network content served while the cache store is locked</p></body></html>",
    });
    try {
      const kbDir = join(dir, "kb");
      mkdirSync(kbDir, { recursive: true, mode: 0o700 });
      const header = Buffer.alloc(100);
      header.write("SQLite format 3\0", 0, "binary");
      header.writeUInt32BE(99, 60);
      writeFileSync(join(kbDir, "vector-store.sqlite"), header);
      const cfg = writeHermeticConfig("http://127.0.0.1:1", {
        fetch: {
          allow_private_urls: true,
          cache: { kb_read: true, kb_max_age_hours: 24 },
          detect_date: false,
        },
        kb: { storage_path: kbDir, auto_index: false },
      });
      const before = stub.requests;
      await withServer({ env: cfg.env, clientName: "fetch-cache-locked-spawn-test" }, async (call) => {
        const msg = await call("tools/call", {
          name: "infobroker_fetch_page",
          arguments: { url: `${stub.url}/page/1`, renderer: "native_fetch", detect_date: false },
        });
        const text =
          ((msg.result as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? "");
        expect(text.startsWith("[OK] "), text.slice(0, 200)).toBe(true);
        const body = JSON.parse(text.slice("[OK] ".length)) as { meta?: { cache?: string } };
        expect(body.meta?.cache).toBe("unavailable");
      });
      expect(stub.requests).toBeGreaterThan(before);
    } finally {
      await stub.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// @implements REQ-021g error-page-no-store
describe("error pages are not content (REQ-021g)", () => {
  const fixture = JSON.parse(
    readFileSync(join(import.meta.dirname, "..", "test-fixtures", "fetch", "error-503.json"), "utf8"),
  ) as { body: string };

  it("error page is not auto-indexed", () => {
    expect(shouldAutoIndex(fixture.body)).toBe(false);
  });

  it("ordinary page content stays indexable", () => {
    expect(shouldAutoIndex("Battery range for electric vehicles depends on capacity.")).toBe(true);
  });
});
