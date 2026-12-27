// @implements REQ-030 REQ-033 REQ-038 REQ-038a
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import {
  bumpFailureStreakShared,
  claimHalfOpenLease,
  getFailureStreakShared,
  openProviderCircuit,
  providerStateMode,
  resetProviderStateForTests,
  sharedCircuitOpenCount,
  sharedInCooldown,
} from "./provider-state.js";
import { markCooldown, circuitState, markCircuitSuccess, inCooldown } from "./cooldown.js";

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
