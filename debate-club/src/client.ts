// @implements REQ-001 REQ-002 REQ-089
// Debate-club stdio client: spawns the REAL Infobroker MCP server under the
// replay preload, performs the MCP handshake, and exposes tools/call. Isolates
// all mutable state (TMPDIR quota, KB storage, audit log, user config layer)
// into a per-run temp directory so runs are deterministic and repeatable.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createInterface, type Interface } from "node:readline";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DEBATE_ROOT = join(import.meta.dirname, "..");
export const REPO_ROOT = join(DEBATE_ROOT, "..");

interface RpcMessage {
  jsonrpc: "2.0";
  id?: number;
  result?: unknown;
  error?: { code: number; message: string };
}

export interface ToolCall {
  text: string;
  latencyMs: number;
}

export interface DebateServer {
  call(name: string, args: Record<string, unknown>): Promise<ToolCall>;
  listTools(): Promise<string[]>;
  listToolDefs(): Promise<
    Array<{
      name: string;
      description?: string;
      inputSchema?: Record<string, unknown>;
      outputSchema?: Record<string, unknown>;
    }>
  >;
  unmatched(): string[];
  tmpDir: string;
  stop(): void;
}

/**
 * Deterministic replay: drop inherited provider credentials and self-hosted
 * URLs so a keyed provider enabled in the shipped config cannot dispatch to a
 * host with no fixture. Mirrors the REQ-031 auth filter rather than editing
 * the config.
 */
export function withoutProviderCredentials(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  for (const key of Object.keys(out)) {
    if (/^INFOBROKER_.*_(?:API_KEY|API_KEYS|URL)$/.test(key)) delete out[key];
  }
  return out;
}

function rpcContentText(result: unknown): string {
  const r = result as { content?: Array<{ type?: string; text?: string }> } | undefined;
  const first = r?.content?.[0];
  return first?.text ?? "";
}

export interface ServerOptions {
  /**
   * Partial user-configuration layer, shallow-merged over the harness default
   * at the top level. The tmpDir is passed in so a caller can create paths the
   * layer refers to (for example an unopenable storage path). Returning
   * `{ kb: null }` starts a server with no knowledge base.
   */
  configLayer?: (tmpDir: string) => Record<string, unknown>;
  /** Raw bytes for config.local.json; overrides configLayer (invalid-layer cases). */
  configLocalRaw?: string;
  /**
   * Extra `--import` preloads inserted after the replay preload and before the
   * server entry. Used by the description A/B to inject a harness-only wrapper.
   */
  extraPreloads?: string[];
  /** Environment entries applied after the harness defaults. */
  extraEnv?: Record<string, string>;
}

export async function startServer(options: ServerOptions = {}): Promise<DebateServer> {
  const tmpDir = mkdtempSync(join(tmpdir(), "debate-club-"));
  const cfgLocal = join(tmpDir, "config.local.json");
  const unmatchedPath = join(tmpDir, "unmatched.log");
  writeFileSync(unmatchedPath, "");
  const defaultLayer: Record<string, unknown> = {
    output: { verbose: true, audit_log_path: join(tmpDir, "audit.log") },
    // Enable the keyed synthesis provider so the unauthenticated-provider
    // scenario has an enabled-but-keyless provider to exclude (its credential
    // is stripped by withoutProviderCredentials).
    providers: { tavily: { enabled: true } },
    kb: {
      storage_path: join(tmpDir, "kb"),
      keys_path: join(tmpDir, "keys"),
      reports_path: join(tmpDir, "reports"),
      auto_index: false,
    },
  };
  writeFileSync(
    cfgLocal,
    options.configLocalRaw ??
      JSON.stringify({ ...defaultLayer, ...options.configLayer?.(tmpDir) }, null, 2)
  );

  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "--import",
      join(DEBATE_ROOT, "scripts", "preload.mjs"),
      ...(options.extraPreloads ?? []).flatMap((preload) => ["--import", preload]),
      join(REPO_ROOT, "src", "index.ts"),
    ],
    {
      cwd: REPO_ROOT,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        // Replay must not depend on the operator's shell: a keyed provider
        // enabled in the shipped config would otherwise dispatch to a host
        // with no fixtures. Strip provider credentials and instance URLs;
        // configuration and TMPDIR stay as the harness sets them.
        ...withoutProviderCredentials(process.env),
        TMPDIR: tmpDir,
        DEBATE_CLUB_MODE: "replay",
        DEBATE_CLUB_FIXTURES: join(DEBATE_ROOT, "fixtures", "index.json"),
        DEBATE_CLUB_UNMATCHED: unmatchedPath,
        INFOBROKER_CONFIG_LOCAL: cfgLocal,
        INFOBROKER_STATE_DIR: join(tmpDir, "state"),
        INFOBROKER_PROVIDER_STATE: join(tmpDir, "provider-state.sqlite"),
        ...options.extraEnv,
      },
    }
  );

  const stderrChunks: string[] = [];
  child.stderr.on("data", (d: Buffer) => stderrChunks.push(d.toString()));
  child.on("exit", () => {
    /* server exit is observed via stop(); stream teardown is best-effort */
  });

  const pending = new Map<number, (m: RpcMessage) => void>();
  const rl: Interface = createInterface({ input: child.stdout });
  rl.on("line", (line) => {
    let msg: RpcMessage;
    try {
      msg = JSON.parse(line) as RpcMessage;
    } catch {
      return;
    }
    if (typeof msg.id === "number" && pending.has(msg.id)) {
      const resolve = pending.get(msg.id);
      pending.delete(msg.id);
      resolve?.(msg);
    }
  });

  let nextId = 1;
  const send = (obj: unknown) => child.stdin.write(JSON.stringify(obj) + "\n");
  const rpc = (method: string, params: unknown): Promise<RpcMessage> =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      // A research compile fans out to up to `research.max_variants` searches
      // and deep-reads each variant's pages, so its worst case exceeds the
      // single-search budget. 60 s bounds a hang without masking it.
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timed out; stderr tail: ${stderrChunks.join("").slice(-400)}`));
      }, 60000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      send({ jsonrpc: "2.0", id, method, params });
    });

  const init = await rpc("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "debate-club", version: "1.0.0" },
  });
  if (init.error) throw new Error(`initialize failed: ${init.error.message}`);
  send({ jsonrpc: "2.0", method: "notifications/initialized" });

  return {
    tmpDir,
    async call(name, args) {
      const start = performance.now();
      const resp = await rpc("tools/call", { name, arguments: args });
      const latencyMs = performance.now() - start;
      if (resp.error) throw new Error(`tools/call ${name} failed: ${resp.error.message}`);
      return { text: rpcContentText(resp.result), latencyMs };
    },
    async listTools() {
      const resp = await rpc("tools/list", {});
      if (resp.error) throw new Error(`tools/list failed: ${resp.error.message}`);
      const result = resp.result as { tools?: Array<{ name: string }> } | undefined;
      return (result?.tools ?? []).map((t) => t.name);
    },
    async listToolDefs() {
      const resp = await rpc("tools/list", {});
      if (resp.error) throw new Error(`tools/list failed: ${resp.error.message}`);
      const result = resp.result as
        | { tools?: Array<{ name: string; inputSchema?: Record<string, unknown>; outputSchema?: Record<string, unknown> }> }
        | undefined;
      return result?.tools ?? [];
    },
    unmatched() {
      if (!existsSync(unmatchedPath)) return [];
      return readFileSync(unmatchedPath, "utf8").split("\n").filter(Boolean);
    },
    stop() {
      try {
        rl.close();
        child.kill();
      } catch {
        // best-effort teardown; the process is killed regardless
      }
    },
  };
}

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 12);
}

export function fingerprint(): Record<string, string> {
  let gitSha = "unknown";
  try {
    gitSha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO_ROOT }).toString().trim();
  } catch {
    // not a git checkout — fingerprint the config/fixtures only
  }
  return {
    git_sha: gitSha,
    config_hash: sha256File(join(REPO_ROOT, "config.json")),
    fixture_hash: sha256File(join(DEBATE_ROOT, "fixtures", "index.json")),
    node: process.version,
  };
}
