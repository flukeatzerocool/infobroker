// @implements REQ-024b REQ-011
// Hermetic fixtures for the spawned provider tests. A loopback server answers
// as SearXNG (or as a generic keyed provider), and the isolated config enables
// only loopback-backed providers, pins every dispatch chain to them, and
// disables every other provider — so a search, the hedge, the health probe, and
// the startup check can never reach an external host.
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RUN_ROOT_ENV, testTmpDir } from "./test-tmp.js";

const REPO_ROOT = join(import.meta.dirname, "..", "..");

export type StubMode = "ok" | "missing" | "echo401" | "empty" | "rate_limited" | "error";

/** A scholarly built-in's response shape, served by the loopback stub. */
export type ScholarlyStubKind = "semantic_scholar" | "openalex" | "arxiv";

/** One completed request, for asserting concurrent dispatch structurally. */
export interface StubRequestWindow {
  /** The raw request URL, query string included. */
  url: string;
  start: number;
  end: number;
}

export interface StubProviderOptions {
  mode?: StubMode;
  /** Answer as a scholarly built-in instead of a generic web provider. */
  scholarly?: ScholarlyStubKind;
  /** Delay the response so a hedge race can be observed. */
  delayMs?: number;
  /** Number of results the `ok` mode returns (default 1). */
  results?: number;
  /** Explicit result URLs for the `ok` mode; the stub also serves them as HTML pages. */
  urls?: string[];
  /** Return this stub's own `/page/N` URLs so a deep read stays on loopback. */
  servePages?: boolean;
  /** Per-result content text for the `ok` mode. */
  contents?: string[];
  /** HTML body served for every `/page/N` request (defaults to the fixed stub page). */
  pageBody?: string;
  /** Extra headers served with every `/page/N` response (e.g. `last-modified`). */
  pageHeaders?: Record<string, string>;
}

export interface StubProvider {
  url: string;
  requests: number;
  /** Requests whose client went away before the response was flushed. */
  aborts: number;
  /** One entry per completed request, with its raw URL and start/finish times. */
  windows: StubRequestWindow[];
  close(): Promise<void>;
}

/**
 * One distinct work per provider. Their titles, URLs and abstracts are
 * deliberately dissimilar: the shared reconciler collapses near-identical
 * snippets, and a fixture whose "unique" works read alike would silently
 * measure that collapse instead of the merge.
 */
const UNIQUE_WORKS: Record<ScholarlyStubKind, { title: string; abstract: string }> = {
  semantic_scholar: {
    title: "Citation-graph sampling for preprint recommendation",
    abstract: "Semantic Scholar contributes a specialist preprint on sampling citation graphs without full-text access.",
  },
  openalex: {
    title: "Open-access licence adoption across national repositories",
    abstract: "OpenAlex contributes a bibliographic study of licence metadata held in national repository registries.",
  },
  arxiv: {
    title: "Checkpoint cadence in distributed training pipelines",
    abstract: "arXiv contributes a preprint measuring checkpoint cadence and recovery cost in distributed training clusters.",
  },
};

/** The DOI every scholarly stub returns, so the merger has one shared work. */
export const SCHOLARLY_COMMON_DOI = "10.5555/fanout.common.1";

const COMMON_TITLE = "A shared fan-out probe across scholarly indexes";
const COMMON_ABSTRACT =
  "The same work is indexed by every scholarly provider in this fixture, so the handler must merge it once and keep every contributor.";

interface ScholarlyWork {
  title: string;
  doi: string;
  url: string;
  year: number;
  venue: string;
  abstract: string;
}

function scholarlyWorks(kind: ScholarlyStubKind): ScholarlyWork[] {
  return [
    {
      title: COMMON_TITLE,
      doi: SCHOLARLY_COMMON_DOI,
      url: "https://doi.org/10.5555/fanout.common.1",
      year: 2024,
      venue: "Journal of Shared Indexes",
      abstract: COMMON_ABSTRACT,
    },
    {
      title: UNIQUE_WORKS[kind].title,
      doi: `10.5555/fanout.${kind.replace(/_/g, "")}.2`,
      url: `https://${kind.replace(/_/g, "-")}.example/fanout-only`,
      year: 2023,
      venue: `${kind} venue`,
      abstract: UNIQUE_WORKS[kind].abstract,
    },
  ];
}

function s2Paper(work: ScholarlyWork): Record<string, unknown> {
  return {
    title: work.title,
    paperId: work.doi.split("/").pop(),
    url: `https://www.semanticscholar.org/paper/${work.doi.split("/").pop()}`,
    year: work.year,
    venue: work.venue,
    abstract: work.abstract,
    citationCount: 7,
    authors: [{ name: "Ada Lovelace" }],
    externalIds: { DOI: work.doi },
  };
}

function openAlexWork(work: ScholarlyWork): Record<string, unknown> {
  return {
    display_name: work.title,
    id: `https://openalex.org/W${Math.abs(work.doi.length * 7919)}`,
    doi: work.doi,
    publication_year: work.year,
    cited_by_count: 9,
    authorships: [{ author: { display_name: "Grace Hopper" } }],
    primary_location: { source: { display_name: work.venue } },
    abstract_inverted_index: { indexed: [0], abstract: [1] },
  };
}

function arxivEntry(work: ScholarlyWork): string {
  return `<entry><id>https://arxiv.org/abs/2401.${String(Math.abs(work.doi.length * 13)).padStart(5, "0")}</id><title>${work.title}</title><summary>${work.abstract}</summary><published>${work.year}-01-01T00:00:00Z</published><author><name>Alan Turing</name></author><arxiv:doi>${work.doi}</arxiv:doi></entry>`;
}

function serveScholarly(kind: ScholarlyStubKind, rawUrl: string, res: import("node:http").ServerResponse): void {
  const works = scholarlyWorks(kind);
  if (kind === "semantic_scholar") {
    if (rawUrl.includes("/citations")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: works.map((work) => ({ citingPaper: s2Paper(work) })) }));
      return;
    }
    if (rawUrl.includes("/references")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ citedPaper: s2Paper(works[1]!) }] }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: works.map(s2Paper) }));
    return;
  }
  if (kind === "openalex") {
    if (rawUrl.includes("/https://doi.org/")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(openAlexWork(works[0]!)));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ results: works.map(openAlexWork) }));
    return;
  }
  const entries = rawUrl.includes("id_list=") ? [works[0]!] : works;
  res.writeHead(200, { "content-type": "application/atom+xml; charset=utf-8" });
  res.end(`<?xml version="1.0" encoding="UTF-8"?><feed>${entries.map(arxivEntry).join("")}</feed>`);
}

/**
 * Start a loopback provider stub: `ok` returns one result, `empty` returns an
 * empty result set, `missing` 404s, `rate_limited` 429s, `error` 500s, and
 * `echo401` rejects every request with a 401 whose body echoes the presented
 * credential — so a leak sweep can detect a response body reaching a client.
 */
export async function startStubProvider(
  modeOrOptions: StubMode | StubProviderOptions,
): Promise<StubProvider> {
  const options: StubProviderOptions = typeof modeOrOptions === "string" ? { mode: modeOrOptions } : modeOrOptions;
  const mode = options.mode ?? "ok";
  const delayMs = options.delayMs ?? 0;
  const resultCount = options.results ?? 1;
  const state = { requests: 0, aborts: 0 };
  const windows: StubRequestWindow[] = [];
  let selfUrl = "";
  const server = createHttpServer(async (req, res) => {
    state.requests++;
    const rawUrl = req.url ?? "";
    const startedAt = Date.now();
    // A cancelled client closes the connection before the response is flushed;
    // that is the observable proof that a losing provider was aborted.
    let flushed = false;
    res.on("finish", () => {
      flushed = true;
      windows.push({ url: rawUrl, start: startedAt, end: Date.now() });
    });
    res.on("close", () => {
      if (!flushed) state.aborts++;
    });
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    // A result URL served by this stub returns a small HTML page, so a deep
    // read can fetch it without leaving the loopback interface.
    if (rawUrl.startsWith("/page/")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", ...(options.pageHeaders ?? {}) });
      res.end(
        options.pageBody ??
          `<html><head><title>Stub page</title></head><body><p>Stub page content for deep reading with ranked passages and queries.</p></body></html>`
      );
      return;
    }
    if (mode === "ok" && options.scholarly) {
      serveScholarly(options.scholarly, rawUrl, res);
      return;
    }
    if (mode === "ok") {
      const urls = options.urls ?? Array.from({ length: resultCount }, (_, i) =>
        options.servePages ? `${selfUrl}/page/${i + 1}` : `https://example.com/stub-${i + 1}`
      );
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          results: urls.map((url, i) => {
            const body = options.contents?.[i] ?? `stub body ${i + 1}`;
            return { title: `Stub result ${i + 1}`, url, content: body, snippet: body };
          }),
        })
      );
      return;
    }
    if (mode === "empty") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ results: [] }));
      return;
    }
    if (mode === "rate_limited") {
      res.writeHead(429, { "content-type": "application/json", "retry-after": "30" });
      res.end(JSON.stringify({ error: "rate limited" }));
      return;
    }
    if (mode === "error") {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "provider failed" }));
      return;
    }
    if (mode === "echo401") {
      const presented = req.headers["authorization"] ?? req.headers["x-api-key"] ?? "";
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "credential rejected", presented }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  selfUrl = `http://127.0.0.1:${port}`;
  return {
    url: selfUrl,
    get requests() {
      return state.requests;
    },
    get aborts() {
      return state.aborts;
    },
    get windows() {
      return windows;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** A loopback URL that is provably closed (bound, then released). */
export async function closedPortUrl(): Promise<string> {
  return new Promise((resolve) => {
    const server = createNetServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(`http://127.0.0.1:${port}`));
    });
  });
}

export interface HermeticConfig {
  root: string;
  env: NodeJS.ProcessEnv;
  /** The file call-log path when `fileLogs` is enabled. */
  callLogPath?: string;
  /** The audit-log path when `fileLogs` is enabled. */
  auditLogPath?: string;
}

/** A loopback generic_http provider added to the isolated config. */
export interface HermeticProvider {
  slug: string;
  /** Conventional slug-derived credential variable, e.g. `INFOBROKER_KEYSTUB_API_KEY`. */
  authEnv: string;
  authOptional?: boolean;
  /** Add the provider to every dispatch chain. Defaults to true. */
  dispatch?: boolean;
  /** Own loopback endpoint; defaults to the shared `searxngUrl`. */
  url?: string;
  /** Keep the provider declared but disabled. Defaults to true (enabled). */
  enabled?: boolean;
  /** Quota/throttle override for the provider. */
  rateLimit?: { per_second?: number; per_minute?: number; per_day?: number; per_month?: number; jitter_ms?: number; max_concurrency?: number };
  /** Retries after a retryable failure (default 0). */
  retryCount?: number;
  /** Backoff between retries in milliseconds (default: provider default). */
  retryBackoffMs?: number;
}

export interface HermeticConfigOptions {
  /** Additional loopback generic_http providers (replaces searxng in dispatch). */
  providers?: HermeticProvider[];
  /** Per-task dispatch chains; an unnamed task keeps the default provider order. */
  chains?: Record<string, string[]>;
  /** Overrides merged into the shipped `output` block (e.g. hedge timings). */
  output?: Record<string, unknown>;
  /** Overrides merged into the shipped `fetch` block (e.g. private-target permission). */
  fetch?: Record<string, unknown>;
  /** Overrides merged into the shipped `kb` block (e.g. auto-index). */
  kb?: Record<string, unknown>;
  /** Overrides merged into the shipped `preservation` block (e.g. disabling snapshots). */
  preservation?: Record<string, unknown>;
  /** Overrides merged into the shipped `source_quality` block (e.g. a blocklist). */
  source_quality?: Record<string, unknown>;
  /** Overrides merged into the shipped `quality` block (e.g. the latency ceiling). */
  quality?: Record<string, unknown>;
  /** Overrides merged into the shipped `corroboration` block (e.g. contradiction weight). */
  corroboration?: Record<string, unknown>;
  /**
   * Shipped providers to re-enable after the isolation loop disables every
   * provider but `searxng`/`native_fetch` (e.g. a content renderer under test).
   * An unknown slug is rejected rather than silently ignored.
   */
  enable?: string[];
  /** Write the call log and audit log into the temp root. */
  fileLogs?: boolean;
  /** Per-shipped-provider rate-limit overrides, merged into the isolated config. */
  rateLimits?: Record<string, { per_second?: number; per_day?: number; per_month?: number; jitter_ms?: number }>;
}

/** Every option `writeHermeticConfig` understands; a stray key is rejected, not dropped. */
const HERMETIC_OPTION_KEYS: ReadonlySet<string> = new Set([
  "providers",
  "chains",
  "output",
  "fetch",
  "kb",
  "preservation",
  "source_quality",
  "quality",
  "corroboration",
  "enable",
  "fileLogs",
  "rateLimits",
]);

function assertKnownOptions(options: HermeticConfigOptions): void {
  for (const key of Object.keys(options)) {
    if (!HERMETIC_OPTION_KEYS.has(key)) {
      throw new Error(`writeHermeticConfig: unknown option "${key}"`);
    }
  }
}

/**
 * Drop every credential variable so a spawned server cannot inherit one, and
 * the vitest run-root markers: a spawned server is its own process and must
 * create its temp roots under the hermetic TMPDIR, not inside this run.
 */
function scrubCredentials(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const key of Object.keys(env)) {
    if (/^INFOBROKER_[A-Z0-9_]+(?:_API_KEYS?|_URL)$/.test(key)) delete env[key];
  }
  delete env["VITEST"];
  delete env[RUN_ROOT_ENV];
  return env;
}

/**
 * Write an isolated config for a spawned server: by default only `searxng`
 * (and the inline `native_fetch` fallback) stay enabled and every dispatch
 * chain points at `searxng`. With `providers`, each loopback generic_http
 * entry replaces searxng in every chain. The KB lives under the temp root.
 */
export function writeHermeticConfig(
  searxngUrl: string,
  options: HermeticConfigOptions = {},
): HermeticConfig {
  assertKnownOptions(options);
  const root = testTmpDir("hermetic-");
  const storage = join(root, "knowledge-base");
  mkdirSync(storage, { recursive: true, mode: 0o700 });

  const config = JSON.parse(readFileSync(join(REPO_ROOT, "config.json"), "utf-8")) as {
    kb?: Record<string, unknown>;
    quality?: Record<string, unknown>;
    output?: Record<string, unknown>;
    fetch?: Record<string, unknown>;
    preservation?: Record<string, unknown>;
    source_quality?: Record<string, unknown>;
    corroboration?: Record<string, unknown>;
    dispatch: Record<string, string[]>;
    providers: Record<string, Record<string, unknown>>;
  };
  config.kb = { ...(config.kb ?? {}), storage_path: storage, auto_index: false };

  const extra = options.providers ?? [];
  config.providers.searxng.enabled = extra.length === 0;
  for (const [slug, provider] of Object.entries(config.providers)) {
    if (slug !== "searxng" && slug !== "native_fetch") provider.enabled = false;
  }
  for (const slug of options.enable ?? []) {
    const entry = config.providers[slug];
    if (!entry) throw new Error(`writeHermeticConfig: unknown provider "${slug}"`);
    entry.enabled = true;
  }
  for (const provider of extra) {
    config.providers[provider.slug] = {
      tier: "generic_http",
      capabilities: ["web_search"],
      enabled: provider.enabled ?? true,
      priority: 1,
      rate_limit: provider.rateLimit ?? { per_second: 10 },
      endpoint: `${provider.url ?? searxngUrl}/search`,
      query_param: "q",
      results_path: "results",
      auth_env: provider.authEnv,
      ...(provider.authOptional ? { auth_optional: true } : {}),
      // Keep error-path tests fast: a loopback stub answers immediately unless
      // the case is about the retry path.
      retry_count: provider.retryCount ?? 0,
      ...(provider.retryBackoffMs !== undefined ? { retry_backoff_ms: provider.retryBackoffMs } : {}),
      field_map: { title: "title", url: "url", snippet: "snippet" },
    };
  }

  const chain = extra.length > 0
    ? extra.filter((provider) => provider.dispatch !== false).map((provider) => provider.slug)
    : ["searxng"];
  for (const taskType of Object.keys(config.dispatch)) {
    config.dispatch[taskType] = options.chains?.[taskType] ?? [...chain];
  }
  if (options.output) config.output = { ...(config.output ?? {}), ...options.output };
  if (options.fetch) config.fetch = { ...(config.fetch ?? {}), ...options.fetch };
  if (options.kb) config.kb = { ...(config.kb ?? {}), ...options.kb };
  if (options.preservation) {
    config.preservation = { ...(config.preservation ?? {}), ...options.preservation };
  }
  if (options.source_quality) {
    config.source_quality = { ...(config.source_quality ?? {}), ...options.source_quality };
  }
  if (options.quality) {
    config.quality = { ...(config.quality ?? {}), ...options.quality };
  }
  if (options.corroboration) {
    config.corroboration = { ...(config.corroboration ?? {}), ...options.corroboration };
  }
  for (const [slug, limit] of Object.entries(options.rateLimits ?? {})) {
    const entry = config.providers[slug];
    if (!entry) throw new Error(`writeHermeticConfig: unknown provider "${slug}"`);
    entry.rate_limit = { ...((entry.rate_limit as Record<string, unknown> | undefined) ?? {}), ...limit };
  }

  let callLogPath: string | undefined;
  let auditLogPath: string | undefined;
  if (options.fileLogs) {
    callLogPath = join(root, "call-log.jsonl");
    auditLogPath = join(root, "audit.log");
    config.output = {
      ...(config.output ?? {}),
      call_log: "file",
      call_log_path: callLogPath,
      audit_log_path: auditLogPath,
    };
  }

  const configPath = join(root, "config.json");
  writeFileSync(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });

  const env = scrubCredentials(process.env);
  env["HOME"] = root;
  env["XDG_DATA_HOME"] = join(root, "data");
  env["TMPDIR"] = root;
  env["INFOBROKER_CONFIG"] = configPath;
  env["INFOBROKER_CONFIG_LOCAL"] = join(root, "config.local.json");
  env["INFOBROKER_QUOTA_STATE"] = join(root, "quota.json");
  env["INFOBROKER_KEYPOOL_STATE"] = join(root, "key-pool.json");
  env["INFOBROKER_STATE_DIR"] = join(root, "state");
  env["INFOBROKER_SEARXNG_URL"] = searxngUrl;

  return { root, env, ...(callLogPath ? { callLogPath } : {}), ...(auditLogPath ? { auditLogPath } : {}) };
}
