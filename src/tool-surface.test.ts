// @implements REQ-089 REQ-090 REQ-092
// Tool-surface contract test: starts the real server over stdio and verifies
// the advertised tool surface against REQ-089 (purpose, when-to/when-not +
// alternatives, response contract, parameter descriptions, annotations),
// REQ-090 (verb_noun naming), and the REQ-092 quality bar.

import { test, expect } from "vitest";
import { isolatedConfigEnv } from "./lib/test-isolation.js";
import { startMcpServer, withServer, type ToolDef } from "./lib/mcp-stdio.js";

interface ToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

/** The advertised tool surface, from one freshly spawned server. */
async function listTools(): Promise<{ tools: ToolDef[] }> {
  const tools = await withServer({ env: isolatedConfigEnv() }, (call) => callToolsList(call));
  return { tools };
}

async function callToolsList(call: Awaited<ReturnType<typeof startMcpServer>>["call"]): Promise<ToolDef[]> {
  const listed = await call("tools/list", {});
  if (listed.error) throw new Error(`tools/list failed: ${listed.error.message}`);
  return ((listed.result as { tools?: ToolDef[] } | undefined)?.tools ?? []) as ToolDef[];
}

test("tool surface satisfies REQ-089, REQ-090, and REQ-092", async () => {
  const { tools } = await listTools();

  // REQ-089/092: multi-action/multi-pass tools document which parameter each
  // action or mode needs. The map is keyed by tool name; the guard below fails
  // when a tool exposes an `action` parameter but has no note, so a new
  // multi-action tool cannot ship undocumented.
  const couplingNotes: Record<string, RegExp> = {
    infobroker_inspect_providers: /required for the `health` action/,
    infobroker_manage_kb: /`query` for search/,
    infobroker_verify_claims: /`max_iterations` bounds/,
  };

  // REQ-090: the exact seven-tool surface, one tool per feature area.
  expect(tools.map((t) => t.name).sort()).toEqual([
    "infobroker_fetch_page",
    "infobroker_get_citations",
    "infobroker_inspect_providers",
    "infobroker_manage_kb",
    "infobroker_reload_config",
    "infobroker_search_web",
    "infobroker_verify_claims",
  ]);

  // REQ-090: the operation must name a real verb, not just any lowercase
  // token. `search_web` names the verb first; the test accepts a verb in
  // either position for legacy tolerance.
  const operationVerbs = ["search", "fetch", "verify", "get", "inspect", "manage", "reload"];

  for (const tool of tools) {
    const slug = tool.name.replace(/^infobroker_/, "");

    // REQ-090: verb_noun pattern — two lowercase tokens joined by an underscore.
    expect(slug, `${tool.name} violates verb_noun naming`).toMatch(/^[a-z]+_[a-z]+$/);
    const tokens = slug.split("_");
    expect(tokens.length, `${tool.name} must be two verb_noun tokens`).toBe(2);
    expect(tokens.some((t) => operationVerbs.includes(t)), `${tool.name} must name a known operation verb`).toBe(true);

    // REQ-089: description states purpose, when to use, and when not to use.
    expect(tool.description, `${tool.name} missing description`).toBeTruthy();
    expect(tool.description!, `${tool.name} missing 'Use when'`).toMatch(/Use when/i);
    expect(tool.description!, `${tool.name} missing 'Do NOT use'`).toMatch(/Do NOT use/i);

    // REQ-089/092: description names at least one alternative tool. Tool
    // references may carry the infobroker_ prefix or use the bare slug.
    expect(tool.description!, `${tool.name} missing alternative-tool naming`).toMatch(
      /use\s+(?:infobroker_)?(fetch_page|verify_claims|manage_kb|get_citations|inspect_providers|reload_config|search_web)/i
    );

    // REQ-089: description states the response contract ([OK]/[ERROR] envelope).
    expect(tool.description!, `${tool.name} missing [OK] return contract`).toMatch(/\[OK\]/);
    expect(tool.description!, `${tool.name} missing [ERROR] return contract`).toMatch(/\[ERROR\]/);

    // REQ-089/092: multi-action tools document parameter couplings.
    const coupling = couplingNotes[tool.name];
    if (coupling) {
      expect(tool.description!, `${tool.name} missing parameter-coupling note`).toMatch(coupling);
    }
    const hasAction = "action" in (tool.inputSchema?.properties ?? {});
    if (hasAction) {
      expect(couplingNotes[tool.name], `${tool.name} is multi-action but has no coupling note in the gate`).toBeDefined();
    }

    // REQ-089/092: annotations declare all four behavioral hints.
    expect(tool.annotations, `${tool.name} missing annotations`).toBeDefined();
    const a = tool.annotations as ToolAnnotations;
    expect(a.readOnlyHint, `${tool.name} missing readOnlyHint`).toBeDefined();
    expect(a.destructiveHint, `${tool.name} missing destructiveHint`).toBeDefined();
    expect(a.idempotentHint, `${tool.name} missing idempotentHint`).toBeDefined();
    expect(a.openWorldHint, `${tool.name} missing openWorldHint`).toBeDefined();

    // REQ-089/092: every parameter carries a description.
    const props = tool.inputSchema?.properties ?? {};
    for (const [param, def] of Object.entries(props)) {
      expect(def?.description, `${tool.name}.${param} missing description`).toBeTruthy();
    }

    // REQ-001: every tool declares a machine-readable output schema.
    expect(tool.outputSchema, `${tool.name} missing outputSchema`).toBeTruthy();
    expect(Object.keys(tool.outputSchema!).length, `${tool.name} outputSchema is empty`).toBeGreaterThan(0);
  }
}, 30000);

// @implements REQ-020 fresh-modes
// @implements REQ-020 collection
test("search_web advertises the REQ-020 parameter contract and defaults", async () => {
  const { tools } = await listTools();
  const tool = tools.find((t) => t.name === "infobroker_search_web");
  expect(tool, "search_web is not registered").toBeDefined();

  const props = tool!.inputSchema?.properties ?? {};

  // REQ-020: parameters whose declared default is part of the external contract.
  const declaredDefaults: Record<string, unknown> = {
    max_results: 8,
    safe_search: "on",
    page: 1,
    content_type: "all",
    suggest: false,
    expand: false,
    research: false,
    fresh: false,
    deep: false,
    analyze: false,
    effort: "standard",
    include_domains_mode: "restrict",
  };
  for (const [param, expected] of Object.entries(declaredDefaults)) {
    expect(props[param], `search_web.${param} is missing from the advertised schema`).toBeDefined();
    expect(props[param]?.default, `search_web.${param} default drifted from REQ-020`).toBe(expected);
  }

  // REQ-020: optional parameters that carry no declared default.
  const noDefault = ["provider", "task_type", "time_range", "priority", "region", "language", "collection", "audience", "include_domains", "sub_questions"];
  for (const param of noDefault) {
    expect(props[param], `search_web.${param} is missing from the advertised schema`).toBeDefined();
  }

  // REQ-076a: the fresh mode accepts the blend literal beside the booleans.
  expect(JSON.stringify(props.fresh)).toContain("blend");

  // REQ-020a: the override accepts every searchable task type and rejects the
  // renderer-only content_fetch chain.
  expect(props.task_type?.enum).toHaveLength(18);
  expect(props.task_type?.enum).toContain("academic");
  expect(props.task_type?.enum).toContain("books");
  expect(props.task_type?.enum).toContain("clinical_trials");
  expect(props.task_type?.enum).toContain("quotations");
  expect(props.task_type?.enum).toContain("primary_text");
  expect(props.task_type?.enum).not.toContain("content_fetch");
  expect(props.task_type?.description).toBeTruthy();

  // REQ-020: the contract is exhaustive — a parameter the REQ does not declare
  // cannot appear in the advertised schema without an accompanying REQ update.
  expect(Object.keys(props).sort()).toEqual(
    ["query", ...Object.keys(declaredDefaults), ...noDefault].sort()
  );

  // REQ-020: only `query` is required.
  expect(tool!.inputSchema?.required).toEqual(["query"]);
}, 30000);

// @implements REQ-021 renderer-chain
// @implements REQ-021j raw-parameter
test("fetch_page advertises the renderer chain and the raw parameter", async () => {
  const { tools } = await listTools();
  const tool = tools.find((t) => t.name === "infobroker_fetch_page");
  expect(tool, "fetch_page is not registered").toBeDefined();

  const props = tool!.inputSchema?.properties ?? {};

  // REQ-021: omitting `renderer` runs the configured content-fetch chain, so the
  // schema must not declare a value default the handler would then pin to one
  // renderer. The description has to name the omission behaviour and must not
  // advertise a default the schema does not carry.
  expect(props.renderer, "fetch_page.renderer is missing from the advertised schema").toBeDefined();
  expect(props.renderer?.default, "fetch_page.renderer must not declare a schema default").toBeUndefined();
  expect(props.renderer?.description ?? "", "renderer description must state the omission-to-chain behaviour").toMatch(/omit/i);
  expect(props.renderer?.description ?? "", "renderer description must name the configured chain").toMatch(/chain/i);
  expect(props.renderer?.description ?? "", "renderer description must not advertise a default").not.toMatch(/default/i);
  expect(props.renderer?.enum, "renderer enum drifted from REQ-021").toEqual([
    "jina",
    "native_fetch",
    "wikipedia",
    "internet_archive",
    "arxiv",
    "stack_exchange",
  ]);

  // The tool description carries the same contract; it must not claim a default.
  expect(tool!.description ?? "", "fetch_page description must name the configured renderer chain").toMatch(/configured renderer chain/i);
  expect(tool!.description ?? "", "fetch_page description must not claim a Jina default").not.toMatch(/Jina Reader by default/i);

  // REQ-021j: `raw` is part of the advertised parameter surface, with its default.
  expect(props.raw, "fetch_page.raw is missing from the advertised schema").toBeDefined();
  expect(props.raw?.default, "fetch_page.raw default drifted from REQ-021j").toBe(false);
  expect(props.raw?.description).toBeTruthy();
}, 30000);

// @implements REQ-060 max-results-default
// @implements REQ-060a max-results-default
test("manage_kb advertises the REQ-060a max-results contract", async () => {
  const { tools } = await listTools();
  const tool = tools.find((t) => t.name === "infobroker_manage_kb");
  expect(tool, "manage_kb is not registered").toBeDefined();

  const props = tool!.inputSchema?.properties ?? {};
  expect(props.max_results, "manage_kb.max_results is missing from the advertised schema").toBeDefined();
  expect(props.max_results?.default, "manage_kb.max_results default drifted from REQ-060a").toBe(8);
  expect(props.max_results?.minimum, "manage_kb.max_results minimum drifted from REQ-060a").toBe(1);
  expect(props.max_results?.maximum, "manage_kb.max_results maximum drifted from REQ-060a").toBe(50);
  expect(props.max_results?.description, "manage_kb.max_results description lost the default").toContain("default 8");
}, 30000);

// REQ-089: every tool discloses the behavioral consequences it actually has.
// The matrix is declared here, not read from the description under test, so a
// silent tool cannot pass by scoring its own class `n/a`. The check proves
// disclosure presence, not accuracy (D-115).
type DisclosureClass = "stored" | "external" | "ratelimit" | "auth" | "destructive";

const DISCLOSURE_CLASSES: DisclosureClass[] = ["stored", "external", "ratelimit", "auth", "destructive"];

const DISCLOSURE_MARKERS: Record<DisclosureClass, RegExp> = {
  stored: /\bstored\b|\bstore\b|\bpersist|knowledge base|\bcache|disk|config\.local\.json/i,
  external: /\bnetwork\b|\bexternal\b|outbound|\bremote\b|\bHTTP\b|\bprovider|renderer/i,
  ratelimit: /rate.?limit|\bquota\b|throttl/i,
  auth: /authenticat|API key|credential/i,
  destructive: /destructiv|cannot be undone|unrecoverable|\bdelet|\bremov|overwrit/i,
};

/** Classes the tool exercises; the value is the reason it must disclose them. */
const DISCLOSURES: Record<string, Partial<Record<DisclosureClass, string>>> = {
  infobroker_search_web: {
    stored: "caches results in the knowledge base",
    external: "dispatches every provider",
    ratelimit: "per-provider throttling applies",
    auth: "keyed providers need configured keys",
  },
  infobroker_fetch_page: {
    stored: "fetched pages auto-index into the knowledge base",
    external: "renderer chain makes outbound calls",
    ratelimit: "renderer chain is throttled",
    auth: "configured keys change renderer coverage",
  },
  infobroker_inspect_providers: {
    stored: "probe records a persisted audit entry",
    external: "health action probes a provider",
    ratelimit: "health is subject to provider limits",
  },
  infobroker_verify_claims: {
    stored: "findings are written back to the knowledge base",
    external: "dispatches every provider",
    ratelimit: "per-provider limits apply",
    auth: "keyed providers need configured keys",
  },
  infobroker_manage_kb: {
    stored: "ingest, delete, and stats touch the store",
    external: "URL ingest dispatches the fetch chain",
    ratelimit: "URL ingest consumes chain quota",
    auth: "URL ingest uses the chain's configured keys",
    destructive: "the delete action is irreversible",
  },
  infobroker_reload_config: {
    stored: "writes the user-layer config file",
    destructive: "rewrites the user config layer",
  },
  infobroker_get_citations: {
    external: "queries academic providers",
    ratelimit: "provider throttling applies",
    auth: "keyed providers need configured keys",
  },
};

/** Classes the tool does not exercise, each with the justification. */
const NOT_APPLICABLE: Record<string, Partial<Record<DisclosureClass, string>>> = {
  infobroker_search_web: { destructive: "no irreversible action" },
  infobroker_fetch_page: { destructive: "no irreversible action" },
  infobroker_inspect_providers: {
    auth: "takes no credential; reports provider credential state",
    destructive: "no irreversible action",
  },
  infobroker_verify_claims: { destructive: "no irreversible action" },
  infobroker_manage_kb: {},
  infobroker_reload_config: {
    external: "local file I/O only",
    ratelimit: "no provider dispatch",
    auth: "no provider dispatch",
  },
  infobroker_get_citations: {
    stored: "writes nothing",
    destructive: "no irreversible action",
  },
};

// @implements REQ-089 behavioral-consequence
test("every tool definition discloses its behavioral consequences", async () => {
  const { tools } = await listTools();
  for (const tool of tools) {
    const required = DISCLOSURES[tool.name];
    const notApplicable = NOT_APPLICABLE[tool.name];
    expect(required, `${tool.name} has no disclosure row in the gate`).toBeDefined();
    expect(notApplicable, `${tool.name} has no not-applicable row in the gate`).toBeDefined();
    for (const cls of DISCLOSURE_CLASSES) {
      const reason = required?.[cls];
      const naReason = notApplicable?.[cls];
      expect(
        Boolean(reason) !== Boolean(naReason),
        `${tool.name}.${cls} must be either required or n/a with a justification`
      ).toBe(true);
      if (reason) {
        expect(DISCLOSURE_MARKERS[cls].test(tool.description ?? ""), `${tool.name} must disclose ${cls}: ${reason}`).toBe(true);
      }
    }
  }
}, 30000);

// @implements REQ-021 parameter-contract
// @implements REQ-021 array-cap
test("fetch_page advertises the REQ-021 parameter contract, defaults, and array cap", async () => {
  const { tools } = await listTools();
  const tool = tools.find((t) => t.name === "infobroker_fetch_page");
  expect(tool, "fetch_page is not registered").toBeDefined();

  const props = (tool!.inputSchema?.properties ?? {}) as Record<
    string,
    { default?: unknown; description?: string; enum?: unknown[]; anyOf?: Array<Record<string, unknown>>; oneOf?: Array<Record<string, unknown>> }
  >;

  // REQ-021: `url` is required and accepts one value or an array of up to five.
  expect(tool!.inputSchema?.required).toContain("url");
  const urlBranches = [...(props.url?.anyOf ?? []), ...(props.url?.oneOf ?? [])];
  const arrayBranch = urlBranches.find((branch) => branch.type === "array");
  expect(arrayBranch, "fetch_page.url advertises no array form").toBeDefined();
  expect(arrayBranch?.maxItems, "fetch_page.url array cap drifted from REQ-021").toBe(5);

  // REQ-021: the renderer enumeration is the external contract.
  expect(props.renderer?.enum).toEqual([
    "jina",
    "native_fetch",
    "wikipedia",
    "internet_archive",
    "arxiv",
    "stack_exchange",
  ]);

  // REQ-021: parameters whose declared default is part of the contract.
  // max_length carries no schema default: omission follows fetch.default_max_chars.
  expect(props.max_length?.default, "max_length must not advertise a fixed default").toBeUndefined();
  expect(props.max_length?.description ?? "").toContain("fetch.default_max_chars");
  expect(props.max_length?.description ?? "").toContain("20000");
  const declaredDefaults: Record<string, unknown> = {
    crawl: false,
    extract: false,
    raw: false,
  };
  for (const [param, expected] of Object.entries(declaredDefaults)) {
    expect(props[param], `fetch_page.${param} is missing from the advertised schema`).toBeDefined();
    expect(props[param]?.default, `fetch_page.${param} default drifted from REQ-021`).toBe(expected);
  }

  // REQ-021: optional parameters that carry no declared default.
  for (const param of ["question", "passage_size", "max_passages", "detect_date"]) {
    expect(props[param], `fetch_page.${param} is missing from the advertised schema`).toBeDefined();
  }
}, 30000);

// @implements REQ-146
test("reload_config advertises optional migrate and dry_run booleans with descriptions", async () => {
  const { tools } = await listTools();
  const tool = tools.find((t) => t.name === "infobroker_reload_config");
  expect(tool, "reload_config is not registered").toBeDefined();
  const props = tool!.inputSchema?.properties ?? {};
  expect(props.migrate, "reload_config.migrate is missing").toBeDefined();
  expect(props.migrate?.type).toBe("boolean");
  expect(props.migrate?.description).toMatch(/migrat/i);
  expect(props.dry_run, "reload_config.dry_run is missing").toBeDefined();
  expect(props.dry_run?.type).toBe("boolean");
  expect(props.dry_run?.description).toMatch(/without writing/i);
  expect(tool!.inputSchema?.required ?? []).not.toContain("migrate");
  expect(tool!.inputSchema?.required ?? []).not.toContain("dry_run");
}, 30000);
