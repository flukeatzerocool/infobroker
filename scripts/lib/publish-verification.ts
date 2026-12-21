// publish-verification.ts — pure post-publish verification logic.
//
// Role: gate helper (pure; no network; called by scripts/verify-release.ts).
// Purpose: poll the npm package and MCP registry until a version is published
// or the timeout expires, classifying each target as published/pending/error.
// Exit contract: functions return a result object; the CLI chooses exit codes.

export type TargetStatus = "published" | "pending" | "error";
export type VerificationStatus = "published" | "pending" | "error";

export interface TargetResult {
  status: TargetStatus;
  detail: string;
}

export interface VerificationResult {
  status: VerificationStatus;
  version: string;
  npm: TargetResult;
  registry: TargetResult;
  attempts: number;
}

export interface VerifyPublishedOptions {
  version: string;
  timeoutSeconds: number;
  intervalSeconds: number;
  checkNpm: (version: string) => TargetResult | Promise<TargetResult>;
  checkRegistry: (version: string) => TargetResult | Promise<TargetResult>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

/** Classify `npm view infobroker@<version> version` output. */
export function classifyNpmView(exitCode: number, stdout: string, stderr = ""): TargetResult {
  const output = stdout.trim();
  if (exitCode === 0) {
    if (output === "" || /\s/.test(output)) {
      return { status: "error", detail: `malformed npm view output: ${JSON.stringify(output)}` };
    }
    return { status: "published", detail: `npm reported version ${output}` };
  }
  const combined = `${stdout}\n${stderr}`;
  if (/E404|404 Not Found|is not in this registry|No match found/i.test(combined)) {
    return { status: "pending", detail: "npm package version not found yet" };
  }
  return { status: "error", detail: `npm view failed (exit ${exitCode}): ${stderr.trim() || output || "no output"}` };
}

/** Classify the MCP registry HTTP response for the version endpoint. */
export function classifyRegistryResponse(status: number, bodyText: string): TargetResult {
  if (status === 404) {
    return { status: "pending", detail: "registry version not found yet (HTTP 404)" };
  }
  if (status < 200 || status >= 300) {
    return { status: "error", detail: `registry returned HTTP ${status}` };
  }
  try {
    const parsed = JSON.parse(bodyText) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return { status: "error", detail: "registry returned malformed JSON body" };
    }
  } catch {
    return { status: "error", detail: "registry returned malformed JSON body" };
  }
  return { status: "published", detail: `registry returned HTTP ${status}` };
}

/**
 * Poll both checks until both return `published` or the timeout expires.
 * Transient errors are retried like pending results; if the timeout expires
 * while any target is in error, the overall status is `error`.
 */
export async function verifyPublished(options: VerifyPublishedOptions): Promise<VerificationResult> {
  const { version, timeoutSeconds, intervalSeconds, checkNpm, checkRegistry, sleep, now } = options;
  const start = now();
  const deadline = start + Math.max(0, timeoutSeconds) * 1000;
  const maxAttempts =
    timeoutSeconds <= 0 ? 1 : Math.ceil(timeoutSeconds / Math.max(intervalSeconds, 0.001)) + 1;

  let npm: TargetResult = { status: "pending", detail: "not checked" };
  let registry: TargetResult = { status: "pending", detail: "not checked" };
  let attempts = 0;

  for (;;) {
    attempts += 1;
    npm = await Promise.resolve(checkNpm(version));
    registry = await Promise.resolve(checkRegistry(version));
    if (npm.status === "published" && registry.status === "published") {
      return { status: "published", version, npm, registry, attempts };
    }
    if (timeoutSeconds <= 0 || attempts >= maxAttempts) break;
    if (now() >= deadline) break;
    await sleep(Math.max(0, intervalSeconds) * 1000);
  }

  const status: VerificationStatus =
    npm.status === "error" || registry.status === "error" ? "error" : "pending";
  return { status, version, npm, registry, attempts };
}
