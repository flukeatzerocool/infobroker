// @implements REQ-032 REQ-035

import { TimeoutError } from "./lib/timeout.js";

const DEFAULT_BASE_DELAY = 1000;
const DEFAULT_RETRY_COUNT = 3;

export class RetryableError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
    this.name = "RetryableError";
  }
}

export class ParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ParseError";
  }
}

// A provider-declared bot-block or challenge response (e.g. an anti-bot
// challenge page). A subclass of ParseError so existing consumers that treat
// it as a parse failure keep working, while cooldown logic can detect it
// distinctly from ordinary parse/selector drift.
export class BotChallengeError extends ParseError {
  constructor(message: string) {
    super(message);
    this.name = "BotChallengeError";
  }
}

export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  retryConfig?: { retry_count?: number; retry_backoff_ms?: number; retry_on_timeout?: boolean },
): Promise<T> {
  const baseDelay = retryConfig?.retry_backoff_ms ?? DEFAULT_BASE_DELAY;
  const maxRetries = retryConfig?.retry_count ?? DEFAULT_RETRY_COUNT;
  const retryOnTimeout = retryConfig?.retry_on_timeout === true;
  const delays: number[] = [];
  for (let i = 0; i < maxRetries; i++) {
    delays.push(baseDelay * Math.pow(2, i));
  }

  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      return await fn();
    } catch (e) {
      lastError = e instanceof Error ? e : new Error(String(e));
      if (!isRetryable(lastError, retryOnTimeout)) throw lastError;
      if (attempt < delays.length) {
        await sleep(delays[attempt] * (0.5 + Math.random() * 0.5));
      }
    }
  }
  throw lastError!;
}

function isRetryable(e: Error, retryOnTimeout = false): boolean {
  // REQ-032/REQ-035: a timeout is a transient failure that advances to
  // hedge/fallback rather than consuming another full attempt; retrying a
  // timeout is opt-in for callers that have a bounded remaining budget.
  if (e instanceof TimeoutError) return retryOnTimeout;
  if (e instanceof RetryableError) {
    return e.status === 429 || (e.status >= 500 && e.status <= 599);
  }
  const msg = e.message;
  return /\b429\b|\b50[0-9]\b|rate.?limit|too many requests|service unavailable/i.test(msg);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
