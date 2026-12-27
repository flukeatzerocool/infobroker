// @implements REQ-143
// Static configuration schema tables (REQ-143). One shared table drives nested
// unknown-key detection and the generated `config.schema.json` artifact.
// Cross-field rules (hedge ordering, effort monotonicity, chunk overlap,
// generic-provider-only keys) are enforced at runtime by `validateConfig`.
export const CONFIG_SCHEMA_FILE = "config.schema.json";
export const CURRENT_CONFIG_VERSION = 2;

/** Largest delay Node accepts without emitting a 1 ms timer-overflow clamp. */
export const MAX_TIMER_MS = 2_147_483_647;
/** Base backoff ceiling; with retry_count <= 10 the exponential stays below MAX_TIMER_MS. */
export const MAX_RETRY_BACKOFF_MS = 60_000;
export const MAX_RETRY_COUNT = 10;
export const MAX_MAINTENANCE_MINUTES = Math.floor(MAX_TIMER_MS / 60_000);

/** Every key a provider entry may declare. Rejects typo'd or unsupported keys. */
export const PROVIDER_CONFIG_KEYS = new Set<string>([
  "tier",
  "capabilities",
  "rate_limit",
  "auth_env",
  "auth_optional",
  "auth_header",
  "auth_scheme",
  "url_env",
  "enabled",
  "priority",
  "timeout",
  "retry_count",
  "retry_backoff_ms",
  "retry_on_timeout",
  "degraded_latency_ms",
  "resells",
  "languages",
  "privacy",
  "endpoint",
  "query_param",
  "results_path",
  "health_endpoint",
  "field_map",
]);

export interface StaticSchemaNode {
  type?: "object" | "array" | "string" | "number" | "integer" | "boolean";
  description?: string;
  enum?: readonly (string | number | boolean)[];
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  minLength?: number;
  minItems?: number;
  items?: StaticSchemaNode;
  properties?: Record<string, StaticSchemaNode>;
  additionalProperties?: boolean | StaticSchemaNode;
  anyOf?: StaticSchemaNode[];
  $comment?: string;
}

function leaf(
  type: "string" | "number" | "integer" | "boolean",
  description?: string,
  extra: Partial<StaticSchemaNode> = {}
): StaticSchemaNode {
  return { type, ...(description ? { description } : {}), ...extra };
}

function object(
  properties: Record<string, StaticSchemaNode>,
  description?: string
): StaticSchemaNode {
  return {
    type: "object",
    ...(description ? { description } : {}),
    properties,
    additionalProperties: false,
  };
}

function mapOf(value: StaticSchemaNode, description?: string): StaticSchemaNode {
  return {
    type: "object",
    ...(description ? { description } : {}),
    additionalProperties: value,
  };
}

function arrayOf(items: StaticSchemaNode, description?: string, minItems?: number): StaticSchemaNode {
  return {
    type: "array",
    ...(description ? { description } : {}),
    items,
    ...(minItems !== undefined ? { minItems } : {}),
  };
}

function enumOf(values: readonly string[], description?: string): StaticSchemaNode {
  return { type: "string", enum: values, ...(description ? { description } : {}) };
}

const stringNode = () => leaf("string");
const nonEmptyString = () => leaf("string", undefined, { minLength: 1 });
const numberNode = () => leaf("number");

const RATE_LIMIT_SCHEMA = object({
  per_second: leaf("number", "Requests per second", { minimum: 0 }),
  per_minute: leaf("integer", "Requests per minute", { minimum: 0 }),
  per_day: leaf("number", "Requests per day", { minimum: 0 }),
  per_month: leaf("number", "Requests per month", { minimum: 0 }),
  jitter_ms: leaf("number", "Per-call jitter window in milliseconds", {
    minimum: 0,
    maximum: MAX_TIMER_MS,
  }),
  max_concurrency: leaf("integer", "Maximum concurrent in-flight requests", { minimum: 1 }),
});

const PRIVACY_SCHEMA = object({
  query_forwarding: enumOf(["none", "origin", "third_party"]),
  retains_query: {
    anyOf: [leaf("boolean"), enumOf(["unknown"])],
  },
  requires_account: leaf("boolean"),
  resells: leaf("boolean"),
  notes: nonEmptyString(),
});

const PROVIDER_ENTRY_SCHEMA = object(
  {
    tier: enumOf(["builtin", "free_http", "self_hosted_http", "keyed_http", "generic_http"]),
    capabilities: arrayOf(stringNode(), "Capabilities this provider serves"),
    rate_limit: RATE_LIMIT_SCHEMA,
    auth_env: nonEmptyString(),
    auth_optional: leaf("boolean"),
    auth_header: nonEmptyString(),
    auth_scheme: stringNode(),
    url_env: nonEmptyString(),
    enabled: leaf("boolean"),
    priority: numberNode(),
    timeout: leaf("number", undefined, { minimum: 0, maximum: MAX_TIMER_MS }),
    retry_count: leaf("integer", undefined, { minimum: 0, maximum: MAX_RETRY_COUNT }),
    retry_backoff_ms: leaf("number", undefined, {
      minimum: 0,
      maximum: MAX_RETRY_BACKOFF_MS,
    }),
    retry_on_timeout: leaf("boolean"),
    degraded_latency_ms: leaf("number", undefined, { minimum: 0 }),
    resells: leaf("boolean"),
    languages: {
      anyOf: [enumOf(["*"]), arrayOf(stringNode())],
    },
    privacy: PRIVACY_SCHEMA,
    endpoint: stringNode(),
    query_param: nonEmptyString(),
    results_path: nonEmptyString(),
    health_endpoint: stringNode(),
    field_map: mapOf(nonEmptyString(), "Dynamic response-field mapping"),
  },
  "One provider configuration entry"
);

const DEFAULTS_SCHEMA = object({
  timeout: leaf("number", undefined, { minimum: 0, maximum: MAX_TIMER_MS }),
  retry_count: leaf("integer", undefined, { minimum: 0, maximum: MAX_RETRY_COUNT }),
  retry_backoff_ms: leaf("number", undefined, { minimum: 0, maximum: MAX_RETRY_BACKOFF_MS }),
  retry_on_timeout: leaf("boolean"),
});

const CORROBORATION_SCHEMA = object({
  max_iterations: leaf("integer", undefined, { minimum: 1 }),
  max_http_calls: leaf("integer", undefined, { minimum: 1 }),
  contradiction_min_weight: leaf("number", "Minimum authority weight for a contradiction to force contested", { minimum: 0, maximum: 1 }),
  max_batch_claims: leaf("integer", undefined, { minimum: 1, maximum: 25 }),
  modality_markers: object({
    reported: arrayOf(stringNode()),
    speculative: arrayOf(stringNode()),
  }),
  confidence_threshold: leaf("number", undefined, { minimum: 0, maximum: 1 }),
  first_pass_max_results: leaf("integer", undefined, { minimum: 1 }),
  first_pass_max_providers: leaf("number", undefined, { minimum: 1 }),
  similarity_threshold: leaf("number", undefined, { minimum: 0, maximum: 1 }),
  authority_weights: mapOf(leaf("number", undefined, { minimum: 0 }), "Dynamic source-type weights"),
  authority: object({
    source_type: mapOf(leaf("number", undefined, { minimum: 0 }), "Dynamic authority source types"),
    domain_overrides: mapOf(leaf("number", undefined, { minimum: 0 }), "Dynamic domain overrides"),
  }),
  kb_recall: leaf("boolean"),
  max_kb_recall_sources: leaf("integer", undefined, { minimum: 1 }),
  family_similarity_threshold: leaf("number", undefined, { minimum: 0, maximum: 1 }),
  calibration: object({
    enabled: leaf("boolean"),
    secondary_only_cap: leaf("number", undefined, { minimum: 0, maximum: 1 }),
  }),
  support_judge: object({
    enabled: leaf("boolean"),
    endpoint: stringNode(),
    model: stringNode(),
    timeout_ms: leaf("integer", undefined, { minimum: 1 }),
    authorization_env: nonEmptyString(),
  }),
});

const PRESERVATION_SCHEMA = object({
  enabled: leaf("boolean"),
  archive: leaf("boolean"),
  max_sources_per_finding: leaf("number", undefined, { minimum: 0 }),
  max_bytes: leaf("number", undefined, { minimum: 1 }),
});

const CIRCUIT_SCHEMA = object({
  rate_limit_bench_ms: arrayOf(leaf("number", undefined, { minimum: 0 }), undefined, 1),
  auth_bench_ms: arrayOf(leaf("number", undefined, { minimum: 0 }), undefined, 1),
  captcha_bench_ms: arrayOf(leaf("number", undefined, { minimum: 0 }), undefined, 1),
  server_after_failures: leaf("number", undefined, { minimum: 1 }),
  server_bench_ms: leaf("number", undefined, { exclusiveMinimum: 0 }),
  parse_after_failures: leaf("integer", undefined, { minimum: 1 }),
  parse_bench_ms: leaf("number", undefined, { exclusiveMinimum: 0 }),
  jitter_ratio: leaf("number", undefined, { minimum: 0, maximum: 1 }),
});

const OUTPUT_SCHEMA = object({
  max_chars: leaf("integer", undefined, { minimum: 1 }),
  response_max_chars: leaf("integer", undefined, { minimum: 1 }),
  snippet_max_chars: leaf("integer", "Maximum snippet length in characters", { minimum: 1, maximum: 100000 }),
  request_budget_ms: leaf("number", undefined, { minimum: 1, maximum: MAX_TIMER_MS }),
  latency_window_size: leaf("integer", undefined, { minimum: 1 }),
  latency_window_strategy: enumOf(["count", "time", "both"]),
  latency_window_ms: leaf("integer", undefined, { minimum: 1, maximum: MAX_TIMER_MS }),
  verbose: leaf("boolean"),
  fallback_depth: leaf("number", undefined, { minimum: 1 }),
  max_redirect_hops: leaf("number", undefined, { minimum: 1 }),
  degraded_latency_ms: leaf("number", undefined, { minimum: 0 }),
  hedge_enabled: leaf("boolean"),
  hedge_min_delay_ms: leaf("number", undefined, { minimum: 0, maximum: MAX_TIMER_MS }),
  hedge_max_delay_ms: leaf("number", undefined, { maximum: MAX_TIMER_MS }),
  hedge_grace_ms: leaf("number", undefined, { minimum: 0, maximum: MAX_TIMER_MS }),
  rate_limit_cooldown_ms: leaf("number", undefined, { minimum: 0, maximum: MAX_TIMER_MS }),
  audit_log_path: stringNode(),
  call_log: enumOf(["off", "stderr", "file"]),
  call_log_path: stringNode(),
  call_log_max_bytes: leaf("integer", undefined, { minimum: 1024, maximum: 100_000_000 }),
  citation_fanout_concurrency: leaf("integer", undefined, { minimum: 1, maximum: 16 }),
  circuit: CIRCUIT_SCHEMA,
});

const QUALITY_SCHEMA = object({
  enabled: leaf("boolean"),
  fuse_providers: leaf("number", undefined, { minimum: 1, maximum: 5 }),
  rrf_k: leaf("number", undefined, { minimum: 0 }),
  max_latency_ms: leaf("number", undefined, { exclusiveMinimum: 0 }),
});

const RANKING_SCHEMA = object({
  news_recency_half_life_hours: leaf("number", undefined, { exclusiveMinimum: 0 }),
});

const SOURCE_QUALITY_SCHEMA = object({
  enabled: leaf("boolean"),
  weight: leaf("number", undefined, { minimum: 0, maximum: 1 }),
  primary_source_suffixes: arrayOf(stringNode()),
  trusted_domains: arrayOf(stringNode()),
  low_quality_domains: arrayOf(stringNode()),
  blocklist: arrayOf(stringNode()),
});

const CONTENT_POLICY_SCHEMA = object({
  mode: enumOf(["off", "flag", "block"]),
  threshold: leaf("number", undefined, { minimum: 0, maximum: 1 }),
  external_url_env: stringNode(),
  external_api_key_env: stringNode(),
  patterns: mapOf(arrayOf(stringNode()), "Dynamic pattern categories"),
});

const FETCH_SCHEMA = object({
  allow_private_urls: leaf("boolean"),
  default_max_chars: leaf("integer", "Default maximum characters returned by fetch_page", { minimum: 1 }),
  max_response_bytes: leaf("number", undefined, { minimum: 1 }),
  passage_size: leaf("number", undefined, { minimum: 1 }),
  max_passages: leaf("number", undefined, { minimum: 1, maximum: 20 }),
  detect_date: leaf("boolean"),
  crawl_max_pages: leaf("number", undefined, { minimum: 1 }),
  crawl_max_depth: leaf("number", undefined, { minimum: 0 }),
  cache: object({
    kb_read: leaf("boolean"),
    kb_max_age_hours: leaf("number", undefined, { minimum: 0 }),
  }),
});

const EXPAND_SCHEMA = object({
  max_expansions: leaf("number", undefined, { minimum: 1 }),
});

const RESEARCH_SCHEMA = object({
  max_variants: leaf("number", undefined, { minimum: 1 }),
  max_pages_per_variant: leaf("number", undefined, { minimum: 1 }),
  concurrency: leaf("number", undefined, { minimum: 1 }),
});

const DEEP_SCHEMA = object({
  max_pages: leaf("number", undefined, { minimum: 1 }),
  max_total_pages: leaf("number", undefined, { minimum: 1 }),
  concurrency: leaf("number", undefined, { minimum: 1 }),
  early_exit_score: leaf("number", undefined, { minimum: 0, maximum: 1 }),
  max_ms: leaf("number", undefined, { minimum: 1, maximum: MAX_TIMER_MS }),
  detect_date: leaf("boolean"),
});

const EFFORT_BUDGET_SCHEMA = object({
  providers: leaf("integer", undefined, { minimum: 1 }),
  variants: leaf("integer", undefined, { minimum: 1 }),
  pages: leaf("integer", undefined, { minimum: 1 }),
  concurrency: leaf("integer", undefined, { minimum: 1 }),
});

const SEARCH_SCHEMA = object({
  effort: object({
    quick: EFFORT_BUDGET_SCHEMA,
    standard: EFFORT_BUDGET_SCHEMA,
    deep: EFFORT_BUDGET_SCHEMA,
  }),
  rerank: object({
    enabled: leaf("boolean"),
    top_n: leaf("integer", undefined, { minimum: 1, maximum: 30 }),
    mode: enumOf(["lexical", "embedding"]),
  }),
});

const ANALYSIS_SCHEMA = object({
  enabled: leaf("boolean"),
  max_topics: leaf("number", undefined, { minimum: 1 }),
  max_entities: leaf("number", undefined, { minimum: 1 }),
  cluster_threshold: leaf("number", undefined, { minimum: 0, maximum: 1 }),
  min_cluster_size: leaf("number", undefined, { minimum: 2 }),
  timeline: leaf("boolean"),
});

const FRESHNESS_TIER_SCHEMA = object({
  decay_hours: leaf("number"),
  expiry_hours: leaf("number"),
});

const KB_SCHEMA = object({
  storage_path: stringNode(),
  embedding_model: stringNode(),
  chunk_size: leaf("number", undefined, { minimum: 1 }),
  chunk_overlap: leaf("number", undefined, { minimum: 0 }),
  auto_index: leaf("boolean"),
  default_collection: stringNode(),
  max_results: leaf("number", undefined, { minimum: 1 }),
  search_min_relevance: leaf("number", undefined, { minimum: 0, maximum: 1 }),
  reports_dir: stringNode(),
  // Legacy path aliases accepted without drift reporting; consumers use the
  // _dir names. Existing harness fixtures carry them.
  keys_path: stringNode(),
  reports_path: stringNode(),
  default_save_destination: enumOf(["kb", "disk", "both"]),
  freshness: object({
    tiers: mapOf(FRESHNESS_TIER_SCHEMA, "Dynamic freshness tiers"),
    auto_classify: leaf("boolean"),
    default_tier: stringNode(),
  }),
  kb_first_relevance_threshold: numberNode(),
  kb_first_confidence_threshold: numberNode(),
  maintenance_interval_minutes: leaf("number", undefined, {
    minimum: 0,
    maximum: MAX_MAINTENANCE_MINUTES,
  }),
  encryption: object({
    enabled: leaf("boolean"),
    key_file: nonEmptyString(),
  }),
  keys_dir: nonEmptyString(),
});

const STATE_SCHEMA = object({
  auto_migrate_config: leaf("boolean"),
  update_check: leaf("boolean"),
});

export const CONFIG_SCHEMA_PROPERTIES: Record<string, StaticSchemaNode> = {
  config_version: leaf("integer", "User-layer schema version", {
    minimum: 1,
    maximum: CURRENT_CONFIG_VERSION,
  }),
  providers: mapOf(PROVIDER_ENTRY_SCHEMA, "Dynamic provider slugs"),
  dispatch: mapOf(arrayOf(stringNode()), "Dynamic task-type dispatch chains"),
  dispatch_append: mapOf(arrayOf(stringNode()), "Dynamic task-type append chains"),
  reserve: arrayOf(stringNode()),
  defaults: DEFAULTS_SCHEMA,
  corroboration: CORROBORATION_SCHEMA,
  preservation: PRESERVATION_SCHEMA,
  output: OUTPUT_SCHEMA,
  quality: QUALITY_SCHEMA,
  ranking: RANKING_SCHEMA,
  source_quality: SOURCE_QUALITY_SCHEMA,
  content_policy: CONTENT_POLICY_SCHEMA,
  fetch: FETCH_SCHEMA,
  expand: EXPAND_SCHEMA,
  research: RESEARCH_SCHEMA,
  deep: DEEP_SCHEMA,
  search: SEARCH_SCHEMA,
  analysis: ANALYSIS_SCHEMA,
  kb: KB_SCHEMA,
  state: STATE_SCHEMA,
};

export const CONFIG_SCHEMA: StaticSchemaNode = {
  type: "object",
  description:
    "Partial user configuration layer (config.local.json) merged over the shipped config.json. Cross-field rules such as hedge delay ordering, effort monotonicity, chunk overlap, and generic-provider-only keys are enforced at runtime by validateConfig.",
  properties: CONFIG_SCHEMA_PROPERTIES,
  additionalProperties: false,
};

// Backwards-readable alias for callers that prefer the explicit name.
export const STATIC_CONFIG_SCHEMA = CONFIG_SCHEMA;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * REQ-143: report nested unknown keys under static objects as full dot paths.
 * Dynamic maps stay open; deprecated and removed paths are excluded so they
 * are reported once as removals or deprecated keys by `detectConfigDrift`.
 */
export function detectNestedUnrecognized(
  layer: unknown,
  schema: StaticSchemaNode = CONFIG_SCHEMA,
  prefix = ""
): string[] {
  const out: string[] = [];
  if (!isPlainObject(layer) || schema.type !== "object" || schema.anyOf) return out;

  const walk = (value: unknown, node: StaticSchemaNode, path: string): void => {
    if (!isPlainObject(value)) return;
    if (node.anyOf || node.type !== "object") return;
    const props = node.properties;
    if (props) {
      for (const [key, childValue] of Object.entries(value)) {
        const childPath = path ? `${path}.${key}` : key;
        const childSchema = props[key];
        if (!childSchema) {
          if (node.additionalProperties === false) out.push(childPath);
          else if (typeof node.additionalProperties === "object" && isPlainObject(childValue)) {
            walk(childValue, node.additionalProperties, childPath);
          }
          continue;
        }
        walk(childValue, childSchema, childPath);
      }
      return;
    }
    if (typeof node.additionalProperties === "object") {
      for (const [key, childValue] of Object.entries(value)) {
        const childPath = path ? `${path}.${key}` : key;
        if (isPlainObject(childValue)) {
          walk(childValue, node.additionalProperties, childPath);
        }
      }
    } else if (node.additionalProperties === undefined) {
      // An open map with no declared value schema: no nested findings.
      return;
    }
  };

  walk(layer, schema, prefix);
  return out.sort();
}

export function detectShippedConfigNestedUnrecognized(layer: unknown): string[] {
  return detectNestedUnrecognized(layer, CONFIG_SCHEMA);
}

function toJsonSchema(node: StaticSchemaNode): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (node.type) out["type"] = node.type;
  if (node.description) out["description"] = node.description;
  if (node.$comment) out["$comment"] = node.$comment;
  if (node.enum) out["enum"] = [...node.enum];
  if (node.minimum !== undefined) out["minimum"] = node.minimum;
  if (node.maximum !== undefined) out["maximum"] = node.maximum;
  if (node.exclusiveMinimum !== undefined) out["exclusiveMinimum"] = node.exclusiveMinimum;
  if (node.minLength !== undefined) out["minLength"] = node.minLength;
  if (node.minItems !== undefined) out["minItems"] = node.minItems;
  if (node.items) out["items"] = toJsonSchema(node.items);
  if (node.anyOf) out["anyOf"] = node.anyOf.map(toJsonSchema);
  if (node.properties) {
    const props: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(node.properties)) props[key] = toJsonSchema(child);
    out["properties"] = props;
  }
  if (node.additionalProperties !== undefined) {
    out["additionalProperties"] =
      typeof node.additionalProperties === "object"
        ? toJsonSchema(node.additionalProperties)
        : node.additionalProperties;
  }
  return out;
}

/** REQ-143: build the generated `config.schema.json` document. */
export function buildConfigJsonSchema(): Record<string, unknown> {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "Infobroker configuration layer",
    description:
      "Partial user configuration layer (config.local.json) accepted over the shipped config.json. Static objects are closed to catch nested typos; dynamic maps (providers, dispatch task types, field_map, authority weights/source types/domain overrides, pattern categories, freshness tiers) are open. Cross-field rules such as hedge delay ordering, effort monotonicity, chunk overlap, and generic-provider-only keys are enforced by the server at runtime.",
    ...toJsonSchema(CONFIG_SCHEMA),
  };
}
