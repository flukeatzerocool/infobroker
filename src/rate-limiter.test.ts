// @implements REQ-030
import { describe, it, expect, vi, afterEach } from "vitest";
import { throttle, configureProviderRateLimit, configureAllProviders, withProviderSlot } from "./rate-limiter.js";

describe("throttle (REQ-030)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("records the post-sleep timestamp so consecutive calls each enforce the interval", async () => {
    const now = Date.now();
    vi.useFakeTimers({ now });
    configureProviderRateLimit("p1", { per_second: 1 }); // 1000ms interval

    const first = throttle("p1"); // no sleep: lastCall was 0, elapsed large
    await vi.advanceTimersByTimeAsync(0);
    await first;

    const second = throttle("p1"); // sleeps 1000ms
    await vi.advanceTimersByTimeAsync(1000);
    await second;

    // The third call must sleep a full interval. A pre-sleep timestamp would
    // let it return immediately, under-throttling the next request.
    let thirdSettled = false;
    const third = throttle("p1").then(() => {
      thirdSettled = true;
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(thirdSettled).toBe(false);

    await vi.advanceTimersByTimeAsync(999);
    await third;
    expect(thirdSettled).toBe(true);
  });

  it("adds jitter after the minimum interval (REQ-030)", async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 });
    configureProviderRateLimit("jittered", { per_second: 1, jitter_ms: 800 }, () => 0.5);

    await throttle("jittered");

    let settled = false;
    const second = throttle("jittered").then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(1399);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await second;
    expect(settled).toBe(true);
  });

  it("serializes a concurrent burst instead of firing together", async () => {
    vi.useFakeTimers({ now: Date.now() });
    configureProviderRateLimit("burst", { per_second: 1 });

    const settled: number[] = [];
    const calls = [0, 1, 2].map((i) => throttle("burst").then(() => settled.push(i)));

    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toEqual([0]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(settled).toEqual([0, 1]);
    await vi.advanceTimersByTimeAsync(1000);
    await Promise.all(calls);
    expect(settled).toEqual([0, 1, 2]);
  });

  it("a per_day-only limit installs no throttle (REQ-030)", async () => {
    // CF-1: quota fields must never become an inter-call interval. A daily cap
    // alone leaves throttling unconfigured, so calls do not queue behind a
    // derived interval (the old `per_second: 0.003` stalled for 333 s).
    vi.useFakeTimers({ now: 1_700_000_000_000 });
    // `configureAllProviders` hands over the whole rate_limit object, quota
    // fields included; only `per_second` and `jitter_ms` are throttling inputs.
    const dailyLimit = { per_day: 300 };
    configureProviderRateLimit("daily-only", dailyLimit);

    await throttle("daily-only");
    let settled = false;
    const second = throttle("daily-only").then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
    await second;
  });
});

describe("configureProviderRateLimit without a rate limit (REQ-030)", () => {
  it("treats an absent rate_limit as unthrottled instead of throwing", async () => {
    expect(() => configureProviderRateLimit("unlimited", undefined)).not.toThrow();
    const start = Date.now();
    await throttle("unlimited");
    expect(Date.now() - start).toBeLessThan(50);
  });
});

describe("per-minute budgets and concurrency slots (REQ-030)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("enforces a per-minute window across calls", async () => {
    const start = 1_700_000_000_000;
    vi.useFakeTimers({ now: start });
    configureProviderRateLimit("minute-window", { per_minute: 2 });

    await throttle("minute-window");
    await throttle("minute-window");
    let thirdDone = false;
    const third = throttle("minute-window").then(() => {
      thirdDone = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(thirdDone).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    await third;
    expect(thirdDone).toBe(true);
  });

  it("caps concurrent calls and releases the slot when the call settles", async () => {
    configureProviderRateLimit("slot-cap", { max_concurrency: 2 });
    let active = 0;
    let peak = 0;
    const run = (delay: number, fail = false) =>
      withProviderSlot("slot-cap", async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, delay));
        active--;
        if (fail) throw new Error("call failed");
        return "ok";
      });
    const results = await Promise.allSettled([
      run(30),
      run(30),
      run(10, true),
    ]);
    expect(peak).toBeLessThanOrEqual(2);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "fulfilled", "rejected"]);
    // A failure must not leak the slot: the next call still runs.
    await expect(run(1)).resolves.toBe("ok");
  });
});

describe("abortable concurrency slots (REQ-030)", () => {
  const hold = async (slug: string): Promise<() => void> => {
    let release!: () => void;
    const held = withProviderSlot(slug, () => new Promise<void>((resolve) => {
      release = resolve;
    }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    // Keep a reference so the pending holder is awaited by the caller.
    void held;
    return release;
  };

  it("rejects an aborted waiter with AbortError and never invokes fn", async () => {
    configureProviderRateLimit("slot-abort", { max_concurrency: 1 });
    let release!: () => void;
    const held = withProviderSlot("slot-abort", () => new Promise<void>((resolve) => {
      release = resolve;
    }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    const controller = new AbortController();
    let called = false;
    const waiter = withProviderSlot(
      "slot-abort",
      async () => {
        called = true;
        return "late";
      },
      controller.signal,
    );
    controller.abort();
    await expect(waiter).rejects.toMatchObject({ name: "AbortError" });
    expect(called).toBe(false);
    release();
    await held;
    await expect(withProviderSlot("slot-abort", async () => "next")).resolves.toBe("next");
    void hold;
  });

  it("a timed-out waiter does not dispatch after the slot frees", async () => {
    configureProviderRateLimit("slot-timeout", { max_concurrency: 1 });
    let release!: () => void;
    const held = withProviderSlot("slot-timeout", () => new Promise<void>((resolve) => {
      release = resolve;
    }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    let called = false;
    const waiter = withProviderSlot(
      "slot-timeout",
      async () => {
        called = true;
      },
      AbortSignal.timeout(25),
    );
    await expect(waiter).rejects.toMatchObject({ name: "AbortError" });
    release();
    await held;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(called).toBe(false);
  });

  it("releases the slot when a running call aborts", async () => {
    configureProviderRateLimit("slot-running", { max_concurrency: 1 });
    await expect(
      withProviderSlot("slot-running", async () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        throw error;
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    await expect(withProviderSlot("slot-running", async () => "ok")).resolves.toBe("ok");
  });
});

describe("rate-limit reload clearing (CR-14)", () => {
  it("clears a provider's limits when configuration is removed", async () => {
    configureProviderRateLimit("reload-cleared", { per_second: 1, max_concurrency: 1 });
    configureProviderRateLimit("reload-cleared", undefined);
    const started = Date.now();
    await throttle("reload-cleared");
    await throttle("reload-cleared");
    expect(Date.now() - started).toBeLessThan(100);

    let active = 0;
    let peak = 0;
    await Promise.all([0, 1].map(() => withProviderSlot("reload-cleared", async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active--;
    })));
    expect(peak).toBe(2);
  });

  it("clears limits for disabled and removed providers on reload", async () => {
    const initial = {
      providers: {
        keep: { enabled: true, rate_limit: { max_concurrency: 1 } },
        gone: { enabled: true, rate_limit: { max_concurrency: 1 } },
        disabled: { enabled: true, rate_limit: { max_concurrency: 1 } },
      },
    };
    configureAllProviders(initial as never);
    const after = {
      providers: {
        keep: { enabled: true, rate_limit: { per_second: 1 } },
        disabled: { enabled: false, rate_limit: { per_second: 1 } },
      },
    };
    configureAllProviders(after as never);
    // Disabled and removed providers are unconstrained and no longer throttled.
    let active = 0;
    let peak = 0;
    await Promise.all([0, 1].map(() => withProviderSlot("disabled", async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active--;
    })));
    expect(peak).toBe(2);
    const started = Date.now();
    await throttle("disabled");
    await throttle("disabled");
    await throttle("gone");
    await throttle("gone");
    expect(Date.now() - started).toBeLessThan(100);
  });
});
