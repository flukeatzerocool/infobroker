// @implements REQ-030 REQ-033 REQ-038 REQ-038a
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
const auditMock = vi.hoisted(() => vi.fn());
vi.mock("./audit-log.js", () => ({ audit: auditMock }));

import {
  acquireConcurrencySlot,
  bumpFailureStreakShared,
  claimHalfOpenLease,
  getFailureStreakShared,
  getProviderRuntime,
  openProviderCircuit,
  providerStateMode,
  resetProviderStateForTests,
  releaseConcurrencySlot,
  reserveSharedRate,
  sharedCircuitOpenCount,
  sharedInCooldown,
} from "./provider-state.js";
import { markCooldown, circuitState, markCircuitSuccess, inCooldown, claimProbe } from "./cooldown.js";

const dir = mkdtempSync(join(tmpdir(), "ib-pstate-"));
let stateFile = join(dir, "provider-state.sqlite");

beforeEach(() => {
  stateFile = join(dir, `provider-state-${Math.random().toString(16).slice(2)}.sqlite`);
  process.env["INFOBROKER_PROVIDER_STATE"] = stateFile;
  resetProviderStateForTests();
});

afterAll(() => {
  resetProviderStateForTests();
  delete process.env["INFOBROKER_PROVIDER_STATE"];
  rmSync(dir, { recursive: true, force: true });
});

describe("shared provider runtime state (REQ-030, REQ-033, REQ-038)", () => {
  it("shares cooldown, open count, and failure streak across two connections", () => {
    const now = 1_000_000;
    markCooldown("shared", 60_000, now);
    expect(inCooldown("shared", now + 1)).toBe(true);
    expect(sharedCircuitOpenCount("shared")).toBe(1);

    const other = new DatabaseSync(stateFile);
    try {
      const row = other.prepare("SELECT * FROM provider_runtime WHERE provider = ?").get("shared") as
        | { cooldown_until_ms: number; circuit_opens: number }
        | undefined;
      expect(row?.cooldown_until_ms).toBeGreaterThan(now);
      expect(row?.circuit_opens).toBe(1);
      // A second connection writes runtime state that this process observes.
      other.prepare("UPDATE provider_runtime SET cooldown_until_ms = ? WHERE provider = ?").run(now + 120_000, "shared");
    } finally {
      other.close();
    }
    expect(sharedInCooldown("shared", now + 60_001)).toBe(true);

    expect(bumpFailureStreakShared("shared")).toBe(1);
    expect(bumpFailureStreakShared("shared")).toBe(2);
    expect(getFailureStreakShared("shared")).toBe(2);
    markCircuitSuccess("shared");
    expect(circuitState("shared", now + 1)).toBe("closed");
    expect(getFailureStreakShared("shared")).toBe(0);
  });

  it("claims one half-open lease and lets an expired lease be reclaimed", () => {
    const now = 2_000_000;
    expect(openProviderCircuit("probe", now + 1_000, now)).toBe(true);
    expect(openProviderCircuit("probe", now + 5_000, now + 1)).toBe(false);
    expect(claimHalfOpenLease("probe", now + 1_000)).toBe(true);
    expect(claimHalfOpenLease("probe", now + 1_001)).toBe(false);
    expect(claimHalfOpenLease("probe", now + 1_000 + 30_001)).toBe(true);
  });

  it("persists and clears the half-open lease across connections", () => {
    const now = 2_500_000;
    expect(openProviderCircuit("probe-shared", now + 1_000, now)).toBe(true);
    expect(claimHalfOpenLease("probe-shared", now + 1_000)).toBe(true);
    const other = new DatabaseSync(stateFile);
    try {
      const row = other.prepare("SELECT half_open_lease_until_ms FROM provider_runtime WHERE provider = ?").get("probe-shared") as
        | { half_open_lease_until_ms: number | null }
        | undefined;
      expect(row?.half_open_lease_until_ms).not.toBeNull();
      other.prepare("UPDATE provider_runtime SET half_open_lease_until_ms = NULL WHERE provider = ?").run("probe-shared");
    } finally {
      other.close();
    }
    expect(claimHalfOpenLease("probe-shared", now + 1_001)).toBe(true);
  });

  it("shares pacing windows and concurrency leases across connections", () => {
    const now = 3_000_000;
    const first = reserveSharedRate("paced", now, { perSecond: 1, perMinute: 2 });
    expect(first.acquired).toBe(true);
    expect(reserveSharedRate("paced", now + 1, { perSecond: 1, perMinute: 2 }).acquired).toBe(false);
    expect(reserveSharedRate("paced", now + 1000, { perSecond: 1, perMinute: 2 }).acquired).toBe(true);
    const minuteBlocked = reserveSharedRate("paced", now + 1001, { perSecond: 0, perMinute: 2 });
    expect(minuteBlocked.acquired).toBe(false);
    expect(minuteBlocked.waitMs).toBeGreaterThan(0);

    expect(acquireConcurrencySlot("paced", now, 1)).toBe(true);
    expect(acquireConcurrencySlot("paced", now + 1, 1)).toBe(false);
    // An expired lease is reclaimable by one caller.
    expect(acquireConcurrencySlot("paced", now + 30_001, 1)).toBe(true);
    const other = new DatabaseSync(stateFile);
    try {
      const row = other.prepare("SELECT minute_count, in_flight FROM provider_runtime WHERE provider = ?").get("paced") as
        | { minute_count: number; in_flight: number }
        | undefined;
      expect(row?.minute_count).toBe(2);
      expect(row?.in_flight).toBe(1);
    } finally {
      other.close();
    }
    releaseConcurrencySlot("paced", now + 30_002);
  });

  it("falls back to an in-memory store when the state file is corrupt", () => {
    writeFileSync(stateFile, "not a sqlite database");
    resetProviderStateForTests();
    expect(providerStateMode()).toBe("memory");
    markCooldown("fallback", 1_000, 5_000);
    expect(inCooldown("fallback", 5_500)).toBe(true);
    markCircuitSuccess("fallback");
    expect(inCooldown("fallback", 5_500)).toBe(false);
  });

  it("falls back to memory when the state path cannot be created", () => {
    const blocker = join(dir, "blocker-file");
    writeFileSync(blocker, "x");
    process.env["INFOBROKER_PROVIDER_STATE"] = join(blocker, "state.sqlite");
    resetProviderStateForTests();
    expect(providerStateMode()).toBe("memory");
    expect(bumpFailureStreakShared("mem")).toBe(1);
  });
});

describe("provider-state hardening (CR-13, CR-18)", () => {
  it("preserves in-flight and pacing fields when a success closes the circuit", () => {
    const now = 4_000_000;
    markCooldown("keep-fields", 1_000, now);
    expect(acquireConcurrencySlot("keep-fields", now, 2)).toBe(true);
    const rate = reserveSharedRate("keep-fields", now, { perSecond: 10, perMinute: 5 });
    expect(rate.acquired).toBe(true);
    expect(claimProbe("keep-fields", now + 1_000)).toEqual({ allowed: true, leased: true });
    markCircuitSuccess("keep-fields");
    const row = getProviderRuntime("keep-fields");
    expect(row.circuit_opens).toBe(0);
    expect(row.cooldown_until_ms).toBe(0);
    expect(row.half_open_lease_until_ms).toBeNull();
    expect(row.in_flight).toBe(1);
    expect(row.in_flight_updated_ms).toBe(now);
    expect(row.last_call_ms).toBe(now);
    expect(row.minute_window_start_ms).toBe(now);
    expect(row.minute_count).toBe(1);
    releaseConcurrencySlot("keep-fields", now + 5);
  });

  it("falls back to memory with one audit when the state file stays busy", () => {
    auditMock.mockClear();
    // Create the state file in sqlite mode first.
    expect(bumpFailureStreakShared("warm")).toBe(1);
    expect(providerStateMode()).toBe("sqlite");
    const holder = new DatabaseSync(stateFile);
    holder.exec("BEGIN IMMEDIATE");
    try {
      expect(bumpFailureStreakShared("locked")).toBe(1);
      expect(providerStateMode()).toBe("memory");
      const fallbackCalls = auditMock.mock.calls.filter(([event]) => event === "provider_state_fallback");
      expect(fallbackCalls).toHaveLength(1);
      expect(String(fallbackCalls[0]?.[1] ?? "")).toMatch(/busy|locked/i);
    } finally {
      holder.exec("ROLLBACK");
      holder.close();
    }
    expect(getFailureStreakShared("locked")).toBe(1);
    expect(bumpFailureStreakShared("locked")).toBe(2);
    expect(providerStateMode()).toBe("memory");
  }, 15_000);
});
