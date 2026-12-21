// publish-verification.test.ts — unit tests for post-publish verification.
//
// Role: test. Pure stubs only; no network calls.

import { describe, expect, it } from "vitest";
import {
  classifyNpmView,
  classifyRegistryResponse,
  verifyPublished,
  type TargetResult,
} from "./publish-verification.js";

const published: TargetResult = { status: "published", detail: "ok" };
const pending: TargetResult = { status: "pending", detail: "not yet" };
const errored: TargetResult = { status: "error", detail: "boom" };

function fakeClock(): { now: () => number; sleep: (ms: number) => Promise<void> } {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
  };
}

describe("verifyPublished", () => {
  it("returns published immediately when both checks pass", async () => {
    let slept = 0;
    const clock = fakeClock();
    const result = await verifyPublished({
      version: "1.0.0",
      timeoutSeconds: 30,
      intervalSeconds: 10,
      checkNpm: () => published,
      checkRegistry: () => published,
      sleep: async (ms) => {
        slept += ms;
        await clock.sleep(ms);
      },
      now: clock.now,
    });
    expect(result.status).toBe("published");
    expect(result.attempts).toBe(1);
    expect(slept).toBe(0);
  });

  it("polls until npm is published and registry catches up", async () => {
    const clock = fakeClock();
    let registryCalls = 0;
    const result = await verifyPublished({
      version: "1.0.0",
      timeoutSeconds: 30,
      intervalSeconds: 10,
      checkNpm: () => published,
      checkRegistry: () => {
        registryCalls += 1;
        return registryCalls === 1 ? pending : published;
      },
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.status).toBe("published");
    expect(result.attempts).toBe(2);
  });

  it("times out as pending when checks never publish", async () => {
    const clock = fakeClock();
    const result = await verifyPublished({
      version: "1.0.0",
      timeoutSeconds: 2,
      intervalSeconds: 1,
      checkNpm: () => pending,
      checkRegistry: () => pending,
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.status).toBe("pending");
    expect(result.npm.status).toBe("pending");
    expect(result.registry.status).toBe("pending");
  });

  it("retries a transient error and succeeds when checks recover", async () => {
    const clock = fakeClock();
    let npmCalls = 0;
    const result = await verifyPublished({
      version: "1.0.0",
      timeoutSeconds: 30,
      intervalSeconds: 10,
      checkNpm: () => {
        npmCalls += 1;
        return npmCalls === 1 ? errored : published;
      },
      checkRegistry: () => published,
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.status).toBe("published");
    expect(result.attempts).toBe(2);
  });

  it("returns error when an error persists until timeout", async () => {
    const clock = fakeClock();
    const result = await verifyPublished({
      version: "1.0.0",
      timeoutSeconds: 0,
      intervalSeconds: 10,
      checkNpm: () => errored,
      checkRegistry: () => published,
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.status).toBe("error");
    expect(result.npm.status).toBe("error");
  });
});

describe("classifyNpmView", () => {
  it("classifies the published version output", () => {
    expect(classifyNpmView(0, "1.2.3\n").status).toBe("published");
  });

  it("classifies a 404 as pending", () => {
    expect(classifyNpmView(1, "", "npm error code E404").status).toBe("pending");
  });

  it("classifies malformed success output as error", () => {
    expect(classifyNpmView(0, "").status).toBe("error");
    expect(classifyNpmView(0, "1.2.3 extra").status).toBe("error");
  });

  it("classifies other failures as error", () => {
    expect(classifyNpmView(1, "", "ECONNRESET").status).toBe("error");
  });
});

describe("classifyRegistryResponse", () => {
  it("classifies 200 with valid JSON as published", () => {
    expect(classifyRegistryResponse(200, '{"version":"1.2.3"}').status).toBe("published");
  });

  it("classifies 404 as pending", () => {
    expect(classifyRegistryResponse(404, "not found").status).toBe("pending");
  });

  it("classifies malformed JSON and bad statuses as error", () => {
    expect(classifyRegistryResponse(200, "not json").status).toBe("error");
    expect(classifyRegistryResponse(200, "null").status).toBe("error");
    expect(classifyRegistryResponse(500, "{}").status).toBe("error");
    expect(classifyRegistryResponse(302, "{}").status).toBe("error");
  });
});
