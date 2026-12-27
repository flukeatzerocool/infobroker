// @implements REQ-032
// Parse HTTP Retry-After into a bounded delay. Accepts either delta-seconds or
// an HTTP-date; the result is capped at 15 minutes so a hostile far-future
// date cannot bench a provider indefinitely.
export const MAX_RETRY_AFTER_MS = 15 * 60_000;

export function parseRetryAfterMs(
  value: string | null | undefined,
  now: number = Date.now(),
): number | undefined {
  if (value === null || value === undefined) return undefined;
  const trimmed = String(value).trim();
  if (trimmed === "") return undefined;
  if (/^-\d+(?:\.\d+)?$/.test(trimmed)) return undefined;
  let ms: number | undefined;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    ms = Number(trimmed) * 1000;
  } else {
    const date = Date.parse(trimmed);
    if (!Number.isNaN(date)) ms = date - now;
  }
  if (ms === undefined || !Number.isFinite(ms)) return undefined;
  if (ms <= 0) return 0;
  return Math.min(MAX_RETRY_AFTER_MS, Math.round(ms));
}

export function retryAfterFromResponse(
  response: { headers?: { get?: (name: string) => string | null } } | null | undefined,
  now: number = Date.now(),
): number | undefined {
  const value = response?.headers?.get?.("retry-after");
  return parseRetryAfterMs(value ?? undefined, now);
}
