// @implements REQ-033 REQ-034 REQ-100
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { writeFileSync, mkdtempSync, rmSync, readFileSync, statSync, utimesSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadQuotaState, getOrCreateCounter, checkQuota, consumeQuota } from "./quota.js";
import { startStubProvider, writeHermeticConfig } from "./lib/stub-provider.js";
import { startMcpServer } from "./lib/mcp-stdio.js";

// Quota state is resolved lazily, so the test seam can be set before the first
// load. Each run gets its own directory: the suite never reads or writes the
// real user quota file at $TMPDIR/infobroker/quota.json.
let stateDir: string;
let quotaFile: string;

beforeAll(() => {
  stateDir = mkdtempSync(join(tmpdir(), "ib-quota-"));
  quotaFile = join(stateDir, "quota.json");
  process.env["INFOBROKER_QUOTA_STATE"] = quotaFile;
});

afterAll(() => {
  rmSync(stateDir, { recursive: true, force: true });
  delete process.env["INFOBROKER_QUOTA_STATE"];
});

describe("quota state hardening (REQ-100)", () => {
  it("resets poisoned state instead of trusting negative or NaN counts", () => {
    writeFileSync(quotaFile, JSON.stringify({
      providers: {
        ddg: {
          daily: { count: -5, resetAt: "2099-01-01T00:00:00.000Z" },
          monthly: { count: Number.NaN, resetAt: "2099-01-01T00:00:00.000Z" },
        },
      },
    }));
    loadQuotaState();
    const report = checkQuota("ddg", { per_day: 100 });
    expect(report.daily.used).toBe(0);
    expect(report.daily.remaining).toBe(100);
  });

  it("drops counters with malformed structure", () => {
    writeFileSync(quotaFile, JSON.stringify({
      providers: {
        broken: { daily: "nope" },
        ok: {
          daily: { count: 3, resetAt: "2099-01-01T00:00:00.000Z" },
          monthly: { count: 4, resetAt: "2099-01-01T00:00:00.000Z" },
        },
      },
    }));
    loadQuotaState();
    expect(checkQuota("broken", { per_day: 100 }).daily.used).toBe(0);
    expect(checkQuota("ok", { per_day: 100 }).daily.used).toBe(3);
  });

  it("preserves valid persisted counters", () => {
    writeFileSync(quotaFile, JSON.stringify({
      providers: {
        wikipedia: {
          daily: { count: 7, resetAt: "2099-01-01T00:00:00.000Z" },
          monthly: { count: 9, resetAt: "2099-01-01T00:00:00.000Z" },
        },
      },
    }));
    loadQuotaState();
    const c = getOrCreateCounter("wikipedia");
    expect(c.daily.count).toBe(7);
    expect(c.monthly.count).toBe(9);
  });

  // REQ-100: the same rule as the key-pool store — a foreign-owned directory is
  // refused on the read path, and the refusal is distinguishable from corrupt
  // state because the same file is read once the owner is restored.
  it("refuses to read state from a directory it does not own (REQ-100)", () => {
    const future = "2099-01-01T00:00:00.000Z";
    writeFileSync(quotaFile, JSON.stringify({
      providers: {
        owned: {
          daily: { count: 7, resetAt: future },
          monthly: { count: 0, resetAt: future },
        },
      },
    }));
    const uid = typeof process.getuid === "function" ? process.getuid() : 1000;
    const spy = vi.spyOn(process, "getuid").mockReturnValue((uid + 1) >>> 0);
    try {
      loadQuotaState();
      expect(checkQuota("owned", { per_day: 100 }).daily.used).toBe(0);
    } finally {
      spy.mockRestore();
    }
    loadQuotaState();
    expect(checkQuota("owned", { per_day: 100 }).daily.used).toBe(7);
  });
});

// REQ-033: the reset is exact. A counter whose window has just passed resets,
// and one whose window is still open is preserved — no undocumented grace.
describe("quota reset boundary (REQ-033)", () => {
  function seed(count: number, dailyResetAt: string, monthlyResetAt = "2099-01-01T00:00:00.000Z"): void {
    writeFileSync(quotaFile, JSON.stringify({
      providers: {
        boundary: {
          daily: { count, resetAt: dailyResetAt },
          monthly: { count, resetAt: monthlyResetAt },
        },
      },
    }));
    loadQuotaState();
  }

  it("resets a daily counter one second past its resetAt", () => {
    seed(42, new Date(Date.now() - 1_000).toISOString());
    expect(checkQuota("boundary", { per_day: 100 }).daily.used).toBe(0);
  });

  it("preserves a daily counter that has not reached its resetAt", () => {
    seed(42, new Date(Date.now() + 60_000).toISOString());
    expect(checkQuota("boundary", { per_day: 100 }).daily.used).toBe(42);
  });

  it("resets a monthly counter one second past its resetAt", () => {
    seed(42, "2099-01-01T00:00:00.000Z", new Date(Date.now() - 1_000).toISOString());
    expect(checkQuota("boundary", { per_month: 100 }).monthly.used).toBe(0);
  });

  it("preserves a monthly counter that has not reached its resetAt", () => {
    seed(42, "2099-01-01T00:00:00.000Z", new Date(Date.now() + 60_000).toISOString());
    expect(checkQuota("boundary", { per_month: 100 }).monthly.used).toBe(42);
  });
});

// REQ-034: 80% is the warning boundary and 100% is exhaustion.
describe("quota warning and exhaustion boundaries (REQ-034)", () => {
  function seed(count: number): void {
    const future = new Date(Date.now() + 3_600_000).toISOString();
    writeFileSync(quotaFile, JSON.stringify({
      providers: {
        threshold: {
          daily: { count, resetAt: future },
          monthly: { count: 0, resetAt: future },
        },
      },
    }));
    loadQuotaState();
  }

  it("does not warn below 80%", () => {
    seed(79);
    const report = checkQuota("threshold", { per_day: 100 });
    expect(report.warning).toBe(false);
    expect(report.exhausted).toBe(false);
  });

  it("warns at exactly 80%", () => {
    seed(80);
    const report = checkQuota("threshold", { per_day: 100 });
    expect(report.warning).toBe(true);
    expect(report.exhausted).toBe(false);
  });

  it("is exhausted at 100%", () => {
    seed(100);
    const report = checkQuota("threshold", { per_day: 100 });
    expect(report.exhausted).toBe(true);
  });
});

// REQ-033: a debounced write must not be lost when the process is stopped with
// a signal. The test drives the real server so the ordinary stop path is what
// is measured.

describe.each(["SIGTERM", "SIGINT"] as const)("quota flush on %s (REQ-033)", (signal) => {
  it("persists a pending increment before the process stops", async () => {
    const stub = await startStubProvider("ok");
    const cfg = writeHermeticConfig(stub.url);
    const quotaPath = join(cfg.root, "quota.json");
    try {
      const server = await startMcpServer({ env: cfg.env, clientName: "quota-signal-test" });
      try {
        const response = await server.call("tools/call", {
          name: "infobroker_search_web",
          arguments: { query: "signal-flush probe" },
        });
        const text = (response.result as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? "";
        expect(text.startsWith("[OK] ")).toBe(true);

        await server.kill(signal);

        const persisted = JSON.parse(readFileSync(quotaPath, "utf-8")) as {
          providers?: Record<string, { daily?: { count?: number } }>;
        };
        const searxng = persisted.providers?.["searxng"];
        expect(searxng?.daily?.count ?? 0).toBeGreaterThan(0);
      } finally {
        await server.stop();
      }
    } finally {
      await stub.close();
      rmSync(cfg.root, { recursive: true, force: true });
    }
  });
});

describe("atomic quota consumption (REQ-033, REQ-034)", () => {
  it("refuses once the cap is reached without incrementing past it", () => {
    const quotaPath = join(stateDir, "consume-cap.json");
    process.env["INFOBROKER_QUOTA_STATE"] = quotaPath;
    const results = [1, 2, 3, 4].map(() => consumeQuota("cap", { per_day: 3, per_month: 10 }));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(results[2]?.daily.used).toBe(3);
    expect(results[2]?.exhausted).toBe(true);
    expect(results[2]?.daily.remaining).toBe(0);
    expect(results[3]?.daily.used).toBe(3);
    expect(results[3]?.exhausted).toBe(true);
    expect(statSync(quotaPath).mode & 0o777).toBe(0o600);
    process.env["INFOBROKER_QUOTA_STATE"] = quotaFile;
    loadQuotaState();
  });

  it("reports the last allowed slot truthfully as exhausted with zero remaining", () => {
    const quotaPath = join(stateDir, "last-slot.json");
    process.env["INFOBROKER_QUOTA_STATE"] = quotaPath;
    const last = consumeQuota("last-slot", { per_day: 1, per_month: 10 });
    expect(last.allowed).toBe(true);
    expect(last.exhausted).toBe(true);
    expect(last.daily.remaining).toBe(0);
    expect(last.warning).toBe(true);
    const refused = consumeQuota("last-slot", { per_day: 1, per_month: 10 });
    expect(refused.allowed).toBe(false);
    expect(refused.exhausted).toBe(true);
    process.env["INFOBROKER_QUOTA_STATE"] = quotaFile;
    loadQuotaState();
  });

  it("recovers a stale lock before consuming", () => {
    const quotaPath = join(stateDir, "stale-lock.json");
    process.env["INFOBROKER_QUOTA_STATE"] = quotaPath;
    writeFileSync(`${quotaPath}.lock`, "999999\n0\n");
    const past = new Date(Date.now() - 60_000);
    utimesSync(`${quotaPath}.lock`, past, past);
    const result = consumeQuota("stale", { per_day: 2 });
    expect(result.allowed).toBe(true);
    expect(result.daily.used).toBe(1);
    process.env["INFOBROKER_QUOTA_STATE"] = quotaFile;
    loadQuotaState();
  });

  it("bounds concurrent multi-process consumption at the cap", async () => {
    const raceQuota = join(stateDir, "race-quota.json");
    const worker = join(stateDir, "race-worker.ts");
    writeFileSync(
      worker,
      `import { consumeQuota } from ${JSON.stringify(join(import.meta.dirname, "quota.ts"))};\n` +
        `let allowed = 0;\n` +
        `for (let i = 0; i < 8; i++) { if (consumeQuota("race", { per_day: 5, per_month: 100 }).allowed) allowed++; }\n` +
        `process.stdout.write(String(allowed));\n`,
    );
    const tsx = join(import.meta.dirname, "..", "node_modules", ".bin", "tsx");
    const run = () =>
      new Promise<number>((resolve, reject) => {
        const child = spawn(tsx, [worker], {
          env: { ...process.env, INFOBROKER_QUOTA_STATE: raceQuota },
          stdio: ["ignore", "pipe", "pipe"],
        });
        let out = "";
        let err = "";
        child.stdout.on("data", (d) => (out += d));
        child.stderr.on("data", (d) => (err += d));
        child.on("close", (code) => {
          if (code !== 0) reject(new Error(err));
          else resolve(Number(out.trim()));
        });
      });
    const counts = await Promise.all([run(), run(), run(), run()]);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(5);
    const persisted = JSON.parse(readFileSync(raceQuota, "utf-8")) as {
      providers: { race: { daily: { count: number } } };
    };
    expect(persisted.providers.race.daily.count).toBe(5);
  });
});
