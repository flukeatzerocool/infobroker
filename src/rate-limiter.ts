// @implements REQ-030
import type { Config, ProviderConfig } from "./types.js";
import {
  acquireConcurrencySlot,
  releaseConcurrencySlot,
  reserveSharedRate,
} from "./provider-state.js";

interface RateLimit {
  perSecond: number;
  perMinute: number;
  maxConcurrency: number;
  jitterMs: number;
  random: () => number;
}

const limits: Map<string, RateLimit> = new Map();
// Per-provider serialization: a concurrent burst must queue behind the
// previous call instead of all reading the same lastCall and firing together.
const queues: Map<string, Promise<void>> = new Map();
const SLOT_WAIT_MS = 20;

export function configureProviderRateLimit(
  slug: string,
  config: ProviderConfig["rate_limit"] | undefined,
  random: () => number = Math.random,
): void {
  if (!config) {
    limits.delete(slug);
    return;
  }
  const perSecond = typeof config.per_second === "number" ? config.per_second : 0;
  const perMinute = typeof config.per_minute === "number" ? config.per_minute : 0;
  const maxConcurrency = typeof config.max_concurrency === "number" ? config.max_concurrency : 0;
  if (perSecond <= 0 && perMinute <= 0 && maxConcurrency <= 0) {
    limits.delete(slug);
    return;
  }
  const jitter = config.jitter_ms;
  limits.set(slug, {
    perSecond: perSecond > 0 ? perSecond : 0,
    perMinute: perMinute > 0 ? perMinute : 0,
    maxConcurrency: maxConcurrency > 0 ? maxConcurrency : 0,
    jitterMs: typeof jitter === "number" && jitter > 0 ? jitter : 0,
    random,
  });
}

export function configureAllProviders(config: Config): void {
  for (const slug of [...limits.keys()]) {
    if (!config.providers[slug]?.enabled) limits.delete(slug);
  }
  for (const [slug, provider] of Object.entries(config.providers)) {
    if (provider.enabled) {
      configureProviderRateLimit(slug, provider.rate_limit);
    }
  }
}

export function throttle(slug: string): Promise<void> {
  const previous = queues.get(slug) ?? Promise.resolve();
  const next = previous.then(async () => {
    const limit = limits.get(slug);
    if (!limit || (limit.perSecond <= 0 && limit.perMinute <= 0)) return;

    for (;;) {
      const now = Date.now();
      const reservation = reserveSharedRate(slug, now, {
        perSecond: limit.perSecond,
        perMinute: limit.perMinute,
      });
      if (reservation.acquired) {
        void reservation;
        return;
      }
      let wait = reservation.waitMs;
      if (reservation.lastCallMs > 0 && limit.perSecond > 0 && limit.jitterMs > 0) {
        const minInterval = 1000 / limit.perSecond;
        const baseTarget = reservation.lastCallMs + minInterval;
        const jitter = limit.random() * limit.jitterMs;
        wait = Math.max(wait, baseTarget - now + jitter);
      }
      if (wait > 0) await sleep(wait);
    }
  });
  queues.set(slug, next.catch(() => {}));
  return next;
}

function abortError(): Error {
  const error = new Error("Operation aborted while waiting for a provider concurrency slot");
  error.name = "AbortError";
  return error;
}

export async function withProviderSlot<T>(
  slug: string,
  fn: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) throw abortError();
  const limit = limits.get(slug);
  const max = limit ? limit.maxConcurrency : 0;
  if (max <= 0) return fn();
  for (;;) {
    if (signal?.aborted) throw abortError();
    if (acquireConcurrencySlot(slug, Date.now(), max)) break;
    await sleep(SLOT_WAIT_MS, signal);
  }
  try {
    if (signal?.aborted) throw abortError();
    return await fn();
  } finally {
    releaseConcurrencySlot(slug, Date.now());
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
