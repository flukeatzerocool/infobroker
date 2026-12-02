// @implements REQ-031b REQ-139
import { describe, expect, it, vi } from "vitest";
import { raceWithDeadline } from "./deadline.js";

describe("raceWithDeadline", () => {
  it("returns the work value and clears the timer when the work wins", async () => {
    vi.useFakeTimers();
    try {
      const outcome = await raceWithDeadline(Promise.resolve("done"), 1000);
      expect(outcome).toEqual({ settled: true, value: "done" });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports the deadline, runs the callback, and clears the timer", async () => {
    vi.useFakeTimers();
    try {
      const onDeadline = vi.fn();
      const pending = raceWithDeadline(new Promise<string>(() => {}), 1000, onDeadline);
      await vi.advanceTimersByTimeAsync(1000);
      const outcome = await pending;
      expect(outcome.settled).toBe(false);
      expect(onDeadline).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
