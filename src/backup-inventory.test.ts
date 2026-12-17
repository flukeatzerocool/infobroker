// @implements REQ-148
import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  summarizeBackups,
  configBackupPatterns,
  kbBackupPatterns,
} from "./backup-inventory.js";

describe("backup inventory (REQ-148)", () => {
  it("returns zeros for a missing or unreadable directory without throwing", () => {
    const summary = summarizeBackups([
      { kind: "config", dir: "/nonexistent/backup-dir", patterns: ["config.local.json.bak-*"] },
    ]);
    expect(summary[0]).toMatchObject({
      kind: "config",
      count: 0,
      total_bytes: 0,
      oldest: null,
      newest: null,
      names: [],
    });
  });

  it("summarizes populated config and KB backups without deleting or reading contents", () => {
    const dir = mkdtempSync(join(tmpdir(), "ib-backup-inv-"));
    try {
      const cfg = join(dir, "config.local.json");
      writeFileSync(cfg, "layer");
      writeFileSync(`${cfg}.bak-2026-12-17T00-00-00-000Z-aaa`, "one");
      writeFileSync(`${cfg}.bak-2026-12-17T01-00-00-000Z-bbb`, "two-two");
      writeFileSync(`${cfg}.not-a-backup`, "ignore");
      const kb = join(dir, "kb");
      mkdirSync(kb, { recursive: true, mode: 0o700 });
      writeFileSync(join(kb, "vector-store.sqlite"), "live");
      writeFileSync(join(kb, "vector-store.pre-format-123.sqlite"), "backup-kb");
      writeFileSync(join(kb, "vector-store.pre-rollback-456.sqlite.enc"), "backup-enc");
      writeFileSync(join(kb, "vector-store.corrupt-789.sqlite"), "corrupt");
      writeFileSync(join(kb, "vector-store.json.migrated-1"), "legacy");
      const summaries = summarizeBackups([
        { kind: "config", dir, patterns: configBackupPatterns(cfg) },
        { kind: "kb", dir: kb, patterns: kbBackupPatterns() },
      ]);
      const configSummary = summaries.find((s) => s.kind === "config")!;
      expect(configSummary.count).toBe(2);
      expect(configSummary.total_bytes).toBe(3 + 7);
      expect(configSummary.oldest).toBeTruthy();
      expect(configSummary.newest).toBeTruthy();
      expect(configSummary.names).toHaveLength(2);
      const kbSummary = summaries.find((s) => s.kind === "kb")!;
      expect(kbSummary.count).toBe(4);
      expect(kbSummary.total_bytes).toBeGreaterThan(0);
      // Nothing was deleted.
      expect(existsSync(join(kb, "vector-store.pre-format-123.sqlite"))).toBe(true);
      expect(readdirSync(kb).length).toBe(5);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("skips symlinks and bounds names to ten", () => {
    const dir = mkdtempSync(join(tmpdir(), "ib-backup-sym-"));
    try {
      for (let i = 0; i < 12; i++) {
        writeFileSync(join(dir, `vector-store.pre-format-${String(i).padStart(2, "0")}.sqlite`), "x");
      }
      symlinkSync(join(dir, "vector-store.pre-format-00.sqlite"), join(dir, "vector-store.pre-format-99.sqlite"));
      const summary = summarizeBackups([{ kind: "kb", dir, patterns: ["vector-store.pre-format-*"] }])[0]!;
      expect(summary.count).toBe(12);
      expect(summary.names).toHaveLength(10);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
