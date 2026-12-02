// @implements REQ-011
// REQ-011: a URL-based provider's endpoint variable may name more than one
// instance, comma-separated. The provider tries them in order and serves the
// first success; when every instance fails, the last failure is reported.
import { getEnvVar } from "./config.js";

/**
 * The configured endpoint instances, or the shipped origin when none is set.
 * Instances are comma-separated (the SearXNG convention), so an endpoint URL
 * must not itself contain a comma.
 */
export function endpointInstances(slug: string, fallbackBase: string): string[] {
  const instances = (getEnvVar(slug, "_URL") ?? "")
    .split(",")
    .map((entry) => entry.trim().replace(/\/+$/, ""))
    .filter((entry) => entry.length > 0);
  return instances.length > 0 ? instances : [fallbackBase.replace(/\/+$/, "")];
}

/**
 * Run `attempt` against each endpoint instance in order and return the first
 * success. Cancellation is not a failure: an aborted attempt is rethrown
 * rather than retried against the next instance.
 */
export async function withEndpointInstances<T>(
  slug: string,
  fallbackBase: string,
  attempt: (base: string) => Promise<T>,
): Promise<T> {
  let lastError: unknown;
  for (const base of endpointInstances(slug, fallbackBase)) {
    try {
      return await attempt(base);
    } catch (error) {
      if ((error as { name?: unknown } | null)?.name === "AbortError") throw error;
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`every ${slug} endpoint instance failed`);
}

/**
 * Probe each endpoint instance in order and report the first healthy one. A
 * response that arrives but is not ok leaves the provider degraded; when no
 * instance answers at all it is inactive.
 */
export async function probeEndpointInstances(
  slug: string,
  fallbackBase: string,
  probe: (base: string) => Promise<boolean>,
): Promise<{ status: "active" | "degraded" | "inactive"; avgLatencyMs: number }> {
  return probeInstances(endpointInstances(slug, fallbackBase), probe);
}

/**
 * Probe an explicit instance list in order. The reported latency is the
 * successful attempt's, so a slow failed instance does not make a working
 * provider look degraded.
 */
export async function probeInstances(
  instances: string[],
  probe: (base: string) => Promise<boolean>,
): Promise<{ status: "active" | "degraded" | "inactive"; avgLatencyMs: number }> {
  const start = Date.now();
  let responded = false;
  let respondedLatencyMs = 0;
  for (const base of instances) {
    const attemptStart = Date.now();
    try {
      if (await probe(base)) return { status: "active", avgLatencyMs: Date.now() - attemptStart };
      responded = true;
      respondedLatencyMs = Date.now() - attemptStart;
    } catch {
      // A failed instance is skipped; the next one is tried.
    }
  }
  return {
    status: responded ? "degraded" : "inactive",
    avgLatencyMs: responded ? respondedLatencyMs : Date.now() - start,
  };
}
