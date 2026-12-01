// @implements REQ-104 REQ-011 REQ-100
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  resolveApiKey,
  resolveApiKeyForEnv,
  markKeyRejected,
  markKeyRateLimited,
  noteAuthStatus,
  poolKeys,
  poolKeysForEnv,
  hasUsableKey,
  keyPoolStatus,
  markKeySuccess,
  resetKeyPoolStateForTests,
} from "./key-pool.js";

// REQ-100 read-path tests need a module whose `state` is still null: the
// shared seam clears the cached path but seeds an empty in-memory state, so
// `loadState` returns early and never reads the file.
async function freshKeyPool(): Promise<typeof import("./key-pool.js")> {
  vi.resetModules();
  return await import("./key-pool.js");
}

let dir: string;
let stateFile: string;
const saved = { ...process.env };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "keypool-"));
  stateFile = join(dir, "key-pool.json");
  process.env["INFOBROKER_KEYPOOL_STATE"] = stateFile;
  delete process.env["INFOBROKER_ACME_API_KEY"];
  delete process.env["INFOBROKER_ACME_API_KEYS"];
  resetKeyPoolStateForTests();
});

afterEach(() => {
  process.env = { ...saved };
  rmSync(dir, { recursive: true, force: true });
});

describe("key pool (REQ-104)", () => {
  it("falls back to the single-key variable of REQ-011", () => {
    process.env["INFOBROKER_ACME_API_KEY"] = "single";
    expect(poolKeys("acme")).toEqual(["single"]);
    expect(resolveApiKey("acme")).toBe("single");
  });

  it("parses a comma/whitespace separated pool", () => {
    process.env["INFOBROKER_ACME_API_KEYS"] = "k1, k2 k3";
    expect(poolKeys("acme")).toEqual(["k1", "k2", "k3"]);
  });

  it("rotates round-robin across available keys", () => {
    process.env["INFOBROKER_ACME_API_KEYS"] = "k1,k2";
    expect(resolveApiKey("acme")).toBe("k1");
    expect(resolveApiKey("acme")).toBe("k2");
    expect(resolveApiKey("acme")).toBe("k1");
  });

  it("stops using a rejected key for the session", () => {
    process.env["INFOBROKER_ACME_API_KEYS"] = "k1,k2";
    markKeyRejected("acme", "k1");
    expect(resolveApiKey("acme")).toBe("k2");
    expect(resolveApiKey("acme")).toBe("k2");
  });

  it("returns undefined when every key is unavailable", () => {
    process.env["INFOBROKER_ACME_API_KEYS"] = "k1,k2";
    markKeyRejected("acme", "k1");
    markKeyRejected("acme", "k2");
    expect(resolveApiKey("acme")).toBeUndefined();
  });

  it("cools a rate-limited key and recovers after the window", () => {
    process.env["INFOBROKER_ACME_API_KEYS"] = "k1,k2";
    markKeyRateLimited("acme", "k1", 60_000);
    expect(resolveApiKey("acme")).toBe("k2");
    // Past the cooldown window the key is usable again.
    expect(resolveApiKey("acme", Date.now() + 120_000)).toBe("k1");
  });

  it("benches auth and rate-limit failures on their own ladders", () => {
    process.env["INFOBROKER_ACME_API_KEYS"] = "k1,k2";
    noteAuthStatus("acme", "k1", 401);
    expect(keyPoolStatus("acme").find((s) => s.index === 0)?.reason).toBe("cooldown");
    noteAuthStatus("acme", "k2", 429);
    expect(keyPoolStatus("acme").find((s) => s.index === 1)?.reason).toBe("cooldown");
  });

  it("a 429 benches only the rejected key", () => {
    process.env["INFOBROKER_ACME_API_KEYS"] = "k1,k2";
    markKeyRateLimited("acme", "k1");
    const rows = keyPoolStatus("acme");
    expect(rows.find((row) => row.index === 0)).toMatchObject({ available: false, reason: "cooldown" });
    expect(rows.find((row) => row.index === 1)).toMatchObject({ available: true });
    expect(resolveApiKey("acme")).toBe("k2");
  });

  it("escalates the rate-limit bench on repeated failures and clears it on success", () => {
    process.env["INFOBROKER_ACME_API_KEYS"] = "k1";
    markKeyRateLimited("acme", "k1");
    const first = keyPoolStatus("acme")[0]!;
    expect(first.strikes).toBe(1);
    markKeyRateLimited("acme", "k1");
    expect(keyPoolStatus("acme")[0]!.strikes).toBe(2);
    markKeySuccess("acme", "k1");
    expect(keyPoolStatus("acme")[0]).toMatchObject({ available: true });
  });

  it("reports masked identifiers without the secret", () => {
    process.env["INFOBROKER_ACME_API_KEYS"] = "supersecret1,supersecret2";
    const rows = keyPoolStatus("acme");
    expect(rows.map((row) => row.masked)).toEqual(["su…t1", "su…t2"]);
    for (const row of rows) expect(JSON.stringify(row)).not.toContain("supersecret");
  });

  it("supports sticky and drain strategies", () => {
    process.env["INFOBROKER_ACME_API_KEYS"] = "k1,k2";
    process.env["INFOBROKER_KEY_POOL_STRATEGY"] = "sticky";
    expect(resolveApiKey("acme")).toBe("k1");
    expect(resolveApiKey("acme")).toBe("k1");
    process.env["INFOBROKER_KEY_POOL_STRATEGY"] = "drain";
    expect(resolveApiKey("acme")).toBe("k1");
    markKeyRateLimited("acme", "k1");
    expect(resolveApiKey("acme")).toBe("k2");
  });

  it("persists state without writing key material", () => {
    process.env["INFOBROKER_ACME_API_KEYS"] = "supersecret1,supersecret2";
    markKeyRejected("acme", "supersecret1");
    const raw = readFileSync(stateFile, "utf-8");
    expect(raw).not.toContain("supersecret1");
    expect(raw).not.toContain("supersecret2");
    expect(existsSync(stateFile)).toBe(true);
  });

  it("creates the state directory with owner-only permissions (REQ-100)", () => {
    const nested = join(dir, "nested", "key-pool.json");
    process.env["INFOBROKER_KEYPOOL_STATE"] = nested;
    resetKeyPoolStateForTests();
    process.env["INFOBROKER_ACME_API_KEY"] = "k1";
    resolveApiKey("acme");
    expect(existsSync(nested)).toBe(true);
    if (process.platform !== "win32") {
      expect(statSync(join(dir, "nested")).mode & 0o777).toBe(0o700);
      expect(statSync(nested).mode & 0o777).toBe(0o600);
    }
  });

  it("discards and resets malformed persisted state (REQ-100)", async () => {
    writeFileSync(stateFile, JSON.stringify({ cursor: "not-a-number", keys: "nope" }));
    process.env["INFOBROKER_ACME_API_KEY"] = "k1";
    const kp = await freshKeyPool();
    expect(kp.resolveApiKey("acme")).toBe("k1");
    const raw = JSON.parse(readFileSync(stateFile, "utf-8")) as { cursor: unknown; keys: unknown };
    expect(typeof raw.cursor).toBe("number");
    expect(raw.keys).toEqual({});
  });
});

// REQ-100: the server refuses to read or write state in a directory it does
// not own. The guard reads process.getuid() at call time, so substituting a
// foreign uid makes an owned directory look foreign without touching the
// filesystem (no root, no chown).
describe("state directory ownership (REQ-100)", () => {
  function stubForeignUid(): () => void {
    const uid = typeof process.getuid === "function" ? process.getuid() : 1000;
    const spy = vi.spyOn(process, "getuid").mockReturnValue((uid + 1) >>> 0);
    return () => spy.mockRestore();
  }

  it("refuses to write state into a directory it does not own (REQ-100)", () => {
    process.env["INFOBROKER_ACME_API_KEY"] = "k1";
    const restore = stubForeignUid();
    try {
      markKeyRejected("acme", "k1");
      expect(existsSync(stateFile)).toBe(false);
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      restore();
    }
    resetKeyPoolStateForTests();
    markKeyRejected("acme", "k1");
    expect(existsSync(stateFile)).toBe(true);
  });

  it("refuses to read state from a directory it does not own (REQ-100)", async () => {
    process.env["INFOBROKER_ACME_API_KEYS"] = "k1,k2";
    markKeyRejected("acme", "k1");
    expect(existsSync(stateFile)).toBe(true);

    const restore = stubForeignUid();
    try {
      const kp = await freshKeyPool();
      // The persisted "k1 disabled" entry must be ignored in a foreign directory.
      expect(kp.resolveApiKey("acme")).toBe("k1");
    } finally {
      restore();
    }

    const restored = await freshKeyPool();
    expect(restored.resolveApiKey("acme")).toBe("k2");
  });
});

// REQ-104: a predicate must be able to ask whether any credential is usable
// without spending one. F-R2-8/F-R2-29 depend on it, so it must not advance the
// cursor or write state.
describe("credential availability predicate (REQ-104)", () => {
  it("reports an exhausted pool as unusable", () => {
    process.env["INFOBROKER_ACME_API_KEYS"] = "k1,k2";
    markKeyRejected("acme", "k1");
    expect(hasUsableKey("acme")).toBe(true);
    markKeyRejected("acme", "k2");
    expect(hasUsableKey("acme")).toBe(false);
  });

  it("does not advance the selection cursor", () => {
    process.env["INFOBROKER_ACME_API_KEYS"] = "k1,k2";
    expect(hasUsableKey("acme")).toBe(true);
    expect(hasUsableKey("acme")).toBe(true);
    expect(resolveApiKey("acme")).toBe("k1");
  });

  it("reports an absent credential as unusable", () => {
    expect(hasUsableKey("acme")).toBe(false);
  });

  it("derives the pool variable from a declared credential variable", () => {
    process.env["ACME_TOKEN"] = "single";
    expect(poolKeysForEnv("ACME_TOKEN")).toEqual(["single"]);

    process.env["ACME_TOKEN_POOL"] = "p1,p2";
    expect(poolKeysForEnv("ACME_TOKEN")).toEqual(["p1", "p2"]);

    process.env["INFOBROKER_OTHER_API_KEY"] = "single";
    process.env["INFOBROKER_OTHER_API_KEYS"] = "q1,q2";
    expect(poolKeysForEnv("INFOBROKER_OTHER_API_KEY")).toEqual(["q1", "q2"]);

    delete process.env["ACME_TOKEN"];
    delete process.env["ACME_TOKEN_POOL"];
    delete process.env["INFOBROKER_OTHER_API_KEY"];
    delete process.env["INFOBROKER_OTHER_API_KEYS"];
  });

  it("resolves a pool for a declared credential variable under a provider scope", () => {
    process.env["ACME_TOKEN_POOL"] = "a1,a2";
    expect(resolveApiKeyForEnv("ACME_TOKEN", "acme")).toBe("a1");
    expect(resolveApiKeyForEnv("ACME_TOKEN", "acme")).toBe("a2");
    delete process.env["ACME_TOKEN_POOL"];
  });
});
