// @implements REQ-001 REQ-003 REQ-060 REQ-060a REQ-060b REQ-060c REQ-060d REQ-064 REQ-065 REQ-066 REQ-067 REQ-070 REQ-074 REQ-075 REQ-076 REQ-084 REQ-085 REQ-110 REQ-060i REQ-111 REQ-026j
import type { SupportVerdict } from "./span.js";
import type { AttemptEntry, NoResultsReason } from "./diagnostic-contract.js";

export type { AttemptEntry, AttemptOutcome, AttemptReason, NoResultsReason } from "./diagnostic-contract.js";

export type StructuredFactKind =
  | "attendance"
  | "population"
  | "area"
  | "elevation"
  | "percentage"
  | "date";

// REQ-021i: a sourced, machine-readable answer to a measurable-attribute
// query. `value` is the typed value when the source supplies one; `display`
// preserves the source's formatting. No value is ever computed client-side.
export interface StructuredFact {
  kind: StructuredFactKind;
  value: number | string;
  display: string;
  unit?: string;
  property?: string;
  key?: string;
  as_of?: string;
  source: string;
  /** The representation the fact resolved from, when the source has one (REQ-021i). */
  source_representation?: string;
  url: string;
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  /** Structured fact attached to this result (REQ-021i). */
  fact?: StructuredFact;
  published_date?: string;
  source_type?: string;
  /**
   * REQ-020k: the provider-declared origin of this result. Three sites populate
   * it (the generic normalizer's `original_source | origin | source` mapping, a
   * generic provider's `field_map`, and the Yep provider), so it is not
   * guaranteed to identify a document: it may be a publisher, a section, or a
   * feed. Reconciliation derives identity with `originIdentity`, which refuses
   * anything that does not name a document.
   */
  original_source?: string;
  /** Canonical URL / content family used for independence checks (REQ-121). */
  source_family?: string;
  /** Serving provider slug, when known. */
  provider?: string;
  /** REQ-020g: every provider that contributed to this collapsed representative. */
  providers?: string[];
  /** Retrieval channel when it is not a live provider search (REQ-026e). */
  retrieval_origin?: "knowledge_base";
  /** SHA-256 of the stored source text (REQ-122/REQ-026d). */
  content_sha256?: string;
  /** ISO time the source was retrieved. */
  retrieved_at?: string;
  /** Scholarly metadata when the provider supplies it (REQ-003). */
  doi?: string;
  authors?: string[];
  venue?: string;
  abstract?: string;
  citation_count?: number;
  /** REQ-020: provider-reported total matches for the query, when it supplies one. */
  total_results?: number;
  /** REQ-003: provider-supplied credit line, when the source requires one. */
  attribution?: string;
  /** REQ-003: licence or terms label for the result's data. */
  license?: string;
  /** REQ-020h: source-quality tier assigned after ordering. */
  source_quality?: "primary" | "trusted" | "unknown" | "low" | "blocked";
  /** REQ-020i: batch query that produced this result. */
  query?: string;
  /** REQ-020i: zero-based batch input index that produced this result. */
  query_index?: number;
  /** REQ-003: URL of the licence or terms. */
  license_url?: string;
}

export interface ProviderConfig {
  tier: "builtin" | "free_http" | "self_hosted_http" | "keyed_http" | "generic_http";
  capabilities: string[];
  rate_limit: { per_second?: number; per_minute?: number; per_day?: number; per_month?: number; jitter_ms?: number; max_concurrency?: number };
  auth_env?: string;
  auth_optional?: boolean;
  /** Header name carrying the key for a generic_http provider (default `Authorization`). */
  auth_header?: string;
  /** Scheme prefixed to the key for a generic_http provider (default `Bearer`; empty sends the key alone). */
  auth_scheme?: string;
  url_env?: string;
  enabled: boolean;
  priority: number;
  timeout?: number;
  retry_count?: number;
  retry_backoff_ms?: number;
  /** REQ-032: opt-in retry of a timed-out attempt instead of hedge/fallback. */
  retry_on_timeout?: boolean;
  degraded_latency_ms?: number;
  resells?: boolean;
  /** ISO 639-1 tags this provider can serve, or "*" for any language (REQ-128). */
  languages?: string[] | "*";
  /** Explicit privacy-posture overrides; defaults are derived from tier (REQ-129). */
  privacy?: {
    query_forwarding?: "none" | "origin" | "third_party";
    retains_query?: boolean | "unknown";
    requires_account?: boolean;
    resells?: boolean;
    notes?: string;
  };
  endpoint?: string;
  query_param?: string;
  results_path?: string;
  /** Query-free liveness probe (REQ-014); falls back to a search probe. */
  health_endpoint?: string;
  field_map?: {
    title?: string;
    url?: string;
    snippet?: string;
    published_date?: string;
    source_type?: string;
    /**
     * REQ-020k: the provider-declared origin of a cited source. Same contract as
     * `SearchResult.original_source`; identity is derived, never assumed.
     */
    original_source?: string;
    authors?: string;
    doi?: string;
    venue?: string;
    abstract?: string;
    citation_count?: string;
  };
}

/** REQ-020l: one search budget tier. */
export type EffortTier = "quick" | "standard" | "deep";

/** REQ-020l: the four bounds one effort tier sets. */
export interface EffortBudget {
  providers: number;
  variants: number;
  pages: number;
  concurrency: number;
}

/** REQ-020l: per-tier budget overrides layered over the shipped block. */
export type EffortConfig = Partial<Record<EffortTier, Partial<EffortBudget>>>;

/** REQ-020n: the in-process relevance model a rerank pass scores with. */
export type RerankMode = "lexical" | "embedding";

/** REQ-020n: second-stage reranking of the fused top-N (enabled by default). */
export interface RerankConfig {
  enabled?: boolean;
  top_n?: number;
  mode?: RerankMode;
}

/** REQ-026j: optional, opt-in NLI/API judge for the support label. */
export interface SupportJudgeConfig {
  enabled?: boolean;
  endpoint?: string;
  model?: string;
  timeout_ms?: number;
  authorization_env?: string;
}

export interface AuthorityConfig {
  source_type?: Record<string, number>;
  domain_overrides?: Record<string, number>;
}

export interface Config {
  // Schema version of the shipped configuration layer (REQ-105). The user
  // configuration layer may carry its own copy to declare which schema version
  // it was written against.
  config_version?: number;
  providers: Record<string, ProviderConfig>;
  dispatch: Record<string, string[]>;
  /**
   * Provider slugs appended (deduplicated) to an existing dispatch chain after
   * the shipped entries, without replacing the chain (REQ-010).
   */
  dispatch_append?: Record<string, string[]>;
  /** REQ-020a: provider slugs tried behind a chain whose primary is not healthy. */
  reserve?: string[];
  defaults?: {
    timeout?: number;
    retry_count?: number;
    retry_backoff_ms?: number;
    retry_on_timeout?: boolean;
  };
  corroboration: {
    max_iterations: number;
    max_http_calls: number;
    /**
     * Cap on claims accepted in one batch `verify_claims` call (REQ-026g).
     * Configuration validation clamps it; the tool rejects a larger request.
     */
    max_batch_claims?: number;
    /** Override for the modality marker lexicon (REQ-026h). */
    modality_markers?: {
      reported?: string[];
      speculative?: string[];
    };
    confidence_threshold: number;
    first_pass_max_results: number;
    first_pass_max_providers: number;
    similarity_threshold: number;
    authority_weights?: Record<string, number>;
    authority?: AuthorityConfig;
    kb_recall?: boolean;
    max_kb_recall_sources?: number;
    family_similarity_threshold?: number;
    calibration?: {
      enabled?: boolean;
      secondary_only_cap?: number;
    };
    /** REQ-026j: optional advisory judge; off by default. */
    support_judge?: SupportJudgeConfig;
    /** REQ-026f: minimum source authority for a contradiction to force contested. */
    contradiction_min_weight?: number;
  };
  preservation?: {
    enabled?: boolean;
    /** REQ-026c: a durable archive reference is attempted when preservation is
     * enabled; this opts archiving out without disabling snapshots. */
    archive?: boolean;
    max_sources_per_finding?: number;
    max_bytes?: number;
  };
  output: {
    max_chars: number;
    /** REQ-004: bound on any single tool response, in characters. */
    response_max_chars?: number;
    /** REQ-079: maximum snippet characters applied to search/result snippets. */
    snippet_max_chars?: number;
    /** REQ-137: wall-clock ceiling for a fan-out tool call, in milliseconds. */
    request_budget_ms?: number;
    latency_window_size: number;
    /** REQ-036: which bound the latency window applies. Defaults to `both`. */
    latency_window_strategy?: "count" | "time" | "both";
    /** REQ-036: maximum sample age in milliseconds for the time bound. */
    latency_window_ms?: number;
    verbose?: boolean;
    fallback_depth: number;
    max_redirect_hops: number;
    degraded_latency_ms?: number;
    hedge_enabled?: boolean;
    hedge_min_delay_ms?: number;
    hedge_max_delay_ms?: number;
    hedge_grace_ms?: number;
    rate_limit_cooldown_ms?: number;
    audit_log_path?: string;
    /** REQ-111a: operational call-log sink. */
    call_log?: "off" | "stderr" | "file";
    call_log_path?: string;
    call_log_max_bytes?: number;
    /** REQ-027a: max in-flight academic citation providers (1–16). */
    citation_fanout_concurrency?: number;
    /** REQ-038a: escalating bench ladders, streak threshold, and jitter. */
    circuit?: {
      rate_limit_bench_ms: number[];
      auth_bench_ms: number[];
      captcha_bench_ms?: number[];
      server_after_failures: number;
      server_bench_ms: number;
      parse_after_failures?: number;
      parse_bench_ms: number;
      jitter_ratio: number;
    };
  };
  /** REQ-139: opt-in quality fusion over several provider lists. */
  quality?: {
    enabled?: boolean;
    /** Independent providers fanned out for fusion (2–5). */
    fuse_providers?: number;
    rrf_k?: number;
    /** Latency ceiling for a fused response. */
    max_latency_ms?: number;
  };
  /** REQ-130: ranking controls (news recency weighting). */
  ranking?: {
    /** Half-life in hours for the bounded news recency multiplier. */
    news_recency_half_life_hours?: number;
  };
  /** REQ-020h: source-quality ordering and domain blocklist. */
  source_quality?: {
    enabled?: boolean;
    weight?: number;
    primary_source_suffixes?: string[];
    trusted_domains?: string[];
    low_quality_domains?: string[];
    blocklist?: string[];
  };
  content_policy?: ContentPolicyConfig;
  fetch?: {
    allow_private_urls?: boolean;
    default_max_chars?: number;
    /** REQ-137: per-response byte ceiling. */
    max_response_bytes?: number;
    passage_size?: number;
    max_passages?: number;
    detect_date?: boolean;
    crawl_max_pages?: number;
    crawl_max_depth?: number;
    cache?: {
      kb_read?: boolean;
      kb_max_age_hours?: number;
    };
  };
  expand?: {
    max_expansions?: number;
  };
  research?: {
    max_variants?: number;
    max_pages_per_variant?: number;
    concurrency?: number;
  };
  deep?: DeepConfig;
  /** REQ-020l: search budget tiers for `search_web`. */
  search?: {
    effort?: EffortConfig;
    /** REQ-020n: second-stage reranking of the fused top-N (enabled by default). */
    rerank?: RerankConfig;
  };
  analysis?: AnalysisConfig;
  kb?: KbConfig;
  state?: {
    auto_migrate_config?: boolean;
    update_check?: boolean;
  };
}

export interface HealthReport {
  status: "active" | "inactive" | "degraded" | "exhausted";
  slug: string;
  tier: string;
  capabilities: string[];
  quota_used?: number;
  quota_remaining?: number;
  quota_reset_at?: string;
  quota_warning?: boolean;
  avg_latency_ms?: number;
  last_error?: string;
  last_success?: string;
  /** REQ-024b: result count of the most recent successful search attempt. */
  last_result_count?: number;
  /** REQ-024b: `ok` when that attempt returned results; `zero` when it did not. */
  result_yield?: "ok" | "zero";
  /** REQ-024b: consecutive zero-result attempts. */
  zero_result_streak?: number;
  auth_ok: boolean;
  /** REQ-024b: present only when configuration, quota, or an active cooldown states the cause. */
  inactive_reason?:
    | "disabled"
    | "no_url"
    | "no_api_key"
    | "credentials_unavailable"
    | "exhausted"
    | "cooling_down";
  cooldown_remaining_ms?: number;
  provider_diagnostics?: ProviderDiagnostics;
}

export interface ToolMeta {
  query_time_ms: number;
  fallback_used: boolean;
  quota_remaining?: number;
  attempts?: AttemptEntry[];
}

/** REQ-111: one actionable state notice attached to a successful response. */
export interface ToolNotice {
  code: string;
  severity: "action_required" | "info";
  message: string;
  remediation: string;
  details?: Record<string, unknown>;
}

export interface ToolOkResponse {
  status: "ok";
  provider: string;
  results: SearchResult[];
  meta?: ToolMeta;
  notices?: ToolNotice[];
  truncated?: boolean;
  output_path?: string;
}

export interface ToolErrorResponse {
  status: "error";
  provider: string;
  error: {
    code: string;
    message: string;
    remediation: string;
    details?: Record<string, unknown>;
  };
  notices?: ToolNotice[];
}

export interface CorroborationSource {
  title: string;
  url: string;
  snippet: string;
  claim?: string;
  /** Span of the supporting text inside `snippet` (REQ-026h). */
  span?: { start: number; end: number; text: string };
  /**
   * REQ-026j: whether the located span entails the claim. Deterministic by
   * default; an opt-in judge may refine it without changing the verdict.
   */
  support?: SupportVerdict;
  /** Modality of this source's claim (REQ-026h); advisory only. */
  modality?: "asserted" | "reported" | "speculative";
  /** The marker that produced `modality`, for explainability. */
  modality_marker?: string;
  source_type?: string;
  /** Publication date carried from the search result, used for freshness (REQ-026k). */
  published_date?: string;
  /** Age in days of this source relative to the request time (REQ-026k). */
  source_age_days?: number;
  /** Bounded freshness multiplier applied to this source (REQ-026k). */
  freshness_multiplier?: number;
  archived_url?: string;
  /**
   * REQ-020k: the origin recorded on a claim source. Carried forward from a
   * search result or citation; identity is derived, never assumed.
   */
  original_source?: string;
  /** ISO time the source was first attributed to this claim (REQ-109). */
  retrieved_at?: string;
  /** Source family used for independence counting (REQ-121). */
  source_family?: string;
  /** Serving provider slug. */
  provider?: string;
  /** REQ-026e: set when the source came from knowledge-base recall, not a live search. */
  retrieval_origin?: "knowledge_base";
  /** SHA-256 of the snapshot text (REQ-122). */
  content_sha256?: string;
  /** Freshness tier used for the snapshot (REQ-122). */
  snapshot_tier?: string;
  /** Whether the hash covers the document or only a supplied snippet (REQ-122). */
  snapshot_basis?: "document" | "snippet";
  /** KB identity of the stored snapshot; snippet copies are distinct. */
  snapshot_url?: string;
  /** True when the stored snapshot was clipped at the byte bound (REQ-122). */
  snapshot_truncated?: boolean;
}

export interface CorroborationFinding {
  topic: string;
  claim: string;
  /** Position of this claim in the caller's batch list (REQ-026g). */
  claim_index?: number;
  /** Every caller index this claim covers (REQ-026g). */
  claim_indices?: number[];
  confidence: number;
  verdict: "confirmed" | "contested" | "unverified";
  /** REQ-026f: a human-readable explanation of why this verdict was chosen. */
  verdict_reason: string;
  sources: CorroborationSource[];
  perspectives?: string[];
  source_types?: Record<string, number>;
  /** Applied authority weight per source family (REQ-026a). */
  authority_weights?: Record<string, number>;
  /** Whether the recency-sensitive freshness multiplier ran (REQ-026k). */
  freshness_applied?: boolean;
  /** Number of independent source families (REQ-121). */
  family_count?: number;
  /** Competing assertions where sources disagree; empty when none (REQ-132). */
  alternatives?: string[];
  /** Conditions that limit confidence; empty when none (REQ-132). */
  gaps?: string[];
}

/**
 * One persisted claim record (REQ-109). The read API returns these; the
 * store keeps the sealed payload and exposes it through `fromStored`.
 */
export interface ClaimRecord {
  id: string;
  claim_key: string;
  claim: string;
  verdict: "confirmed" | "contested" | "unverified";
  confidence: number;
  first_seen_at: string;
  updated_at: string;
  sources: ClaimSourceEdge[];
}

export interface ClaimSourceEdge {
  source_key: string;
  url: string;
  title: string;
  retrieved_at: string;
}

export interface ClaimLedgerQuery {
  query?: string;
  source_url?: string;
  max_results?: number;
}

export interface ClaimLedgerResult {
  claims: ClaimRecord[];
  truncated: boolean;
  scanned: number;
}

/**
 * Caller-supplied receipt structure for a report ingest (REQ-110). Only the
 * claim text, optional grade, and cited sources are read; the server owns the
 * identity, every hash, and the digest.
 */
export interface ReportReceiptSourceInput {
  url: string;
  title?: string;
  retrieved_at?: string;
  snippet?: string;
}

export interface ReportReceiptClaimInput {
  claim: string;
  grade?: string;
  verdict?: string;
  confidence?: "High" | "Medium" | "Low";
  likelihood?: string;
  modality?: "asserted" | "reported" | "speculative";
  attribution?: string;
  support_span?: string;
  sources: ReportReceiptSourceInput[];
}

/**
 * Optional report-level metadata carried beside the receipt claims (REQ-114).
 * Additive: a manifest without it remains valid and verifiable (REQ-110).
 */
export interface ReportManifestMeta {
  shape?: string;
  audience?: string;
  methodology?: string;
  assumptions?: string[];
  alternatives?: string[];
  gaps?: string[];
  supersedes?: string;
  revision?: number;
}

export interface ReportReceiptInput {
  claims: ReportReceiptClaimInput[];
  /** Report-level sources not tied to one claim (the Source Register). */
  sources?: ReportReceiptSourceInput[];
  report?: ReportManifestMeta;
}

/** One cited source inside a stored manifest, with the server's hash. */
export interface ReportReceiptSource {
  url: string;
  title: string;
  retrieved_at?: string;
  /**
   * `document` when the source was hashed from its cached KB document;
   * `snippet` when only a supplied excerpt was available (unverifiable).
   */
  hash_basis: "document" | "snippet";
  source_sha256: string;
}

export interface ReportReceiptClaim {
  claim: string;
  grade?: string;
  verdict?: string;
  confidence?: "High" | "Medium" | "Low";
  likelihood?: string;
  modality?: "asserted" | "reported" | "speculative";
  attribution?: string;
  support_span?: string;
  sources: ReportReceiptSource[];
}

export interface ReceiptVerificationSummary {
  verdict_claims: number;
  ledger_matches: number;
  unbacked_claims: number;
}

/**
 * Canonical manifest stored for a report (REQ-110). `digest_sha256` is the
 * hash of the canonical JSON of the manifest without that field. The optional
 * `report` block is additive so version-1 manifests remain verifiable.
 */
export interface ReportReceiptManifest {
  version: 1;
  report_id: string;
  content_sha256: string;
  report?: ReportManifestMeta;
  /** Deduplicated union of report-level and claim-level sources (REQ-110). */
  sources?: ReportReceiptSource[];
  claims: ReportReceiptClaim[];
  /** REQ-134: structural grade plus the offline grounding score. */
  grade?: import("./kb-receipt.js").ReportGrade;
  digest_sha256: string;
}

/** A stored receipt as read back from the store. */
export interface ReportReceiptRecord {
  id: string;
  report_key: string;
  report_id: string;
  created_at: string;
  updated_at: string;
  manifest: ReportReceiptManifest;
}

export interface ReportSourceCheck {
  claim_index: number;
  url: string;
  state: "drift" | "unverifiable";
  hash_basis: "document" | "snippet";
  unverifiable_reason?: "snippet_basis" | "not_cached";
}

/** Result of the read-only, offline `verify_report` action (REQ-060i). */
export interface ReportVerificationResult {
  state: "verified" | "drift" | "incomplete" | "unverifiable";
  /** REQ-060i: the cause behind `state`, in the same precedence order. */
  state_reason:
    | "none"
    | "digest_mismatch"
    | "report_drift"
    | "source_drift"
    | "report_unverifiable"
    | "sources_unverifiable";
  digest_match: boolean;
  digest_sha256: string;
  report: "verified" | "drift" | "unverifiable";
  report_id: string;
  content_sha256: string;
  report_meta?: ReportManifestMeta;
  revision?: number;
  supersedes?: string;
  created_at?: string;
  age_days?: number;
  freshness_tier?: string;
  stale?: boolean;
  claims: number;
  sources: {
    total: number;
    verified: number;
    drift: number;
    unverifiable: number;
    unverifiable_reasons?: { snippet_basis: number; not_cached: number };
    details: ReportSourceCheck[];
  };
  /** Linked report-level sources, separate from per-claim source edges. */
  report_sources?: {
    total: number;
    verified: number;
    drift: number;
    unverifiable: number;
    unverifiable_reasons?: { snippet_basis: number; not_cached: number };
  };
  /** REQ-134: stored report grade. */
  grade?: import("./kb-receipt.js").ReportGrade;
  /** REQ-134: verdict-bearing claim ledger match summary. */
  verification?: ReceiptVerificationSummary;
}

export interface CorroborationResult {
  findings: CorroborationFinding[];
  agreement_map: { green: string[]; yellow: string[]; red: string[] };
  synthesis: string;
  iteration_count: number;
  providers_used: string[];
  total_sources: number;
  corroboration: "complete" | "partial";
  /** True when the call supplied a claim list rather than one query string. */
  batch?: boolean;
  /** Identical claims collapsed during batch seeding (REQ-026g). */
  duplicate_claims?: number;
  attempts?: AttemptEntry[];
  no_results_reason?: NoResultsReason;
  provenance?: CorroborationProvenance;
}

export interface CorroborationProvenance {
  tool: string;
  version: string;
  max_iterations: number;
  confidence_threshold: number;
  source_types: Record<string, number>;
  /** REQ-026d: per-finding source-type contribution, indexed like `sources[].finding_index`. */
  findings?: Array<{
    index: number;
    source_types: Record<string, number>;
  }>;
  config_hash?: string;
  sources?: Array<{
    /** REQ-026d: position of the finding this source supports in the returned findings array. */
    finding_index?: number;
    url: string;
    retrieved_at?: string;
    content_sha256?: string;
    snapshot_tier?: string;
    snapshot_basis?: "document" | "snippet";
    snapshot_url?: string;
    snapshot_truncated?: boolean;
    source_family?: string;
    provider?: string;
  }>;
}

// REQ-021h: a bibliographic record resolved by DOI, used when the publisher
// page itself cannot be fetched (paywall, anti-bot, or network failure).
export interface DoiRecord {
  doi: string;
  title: string;
  url: string;
  authors?: string[];
  venue?: string;
  year?: string;
  abstract?: string;
  citation_count?: number;
  oa_url?: string;
  oa_status?: string;
}

export type ProviderDiagnostics = Record<string, unknown>;

export interface Provider {
  slug: string;
  tier: "builtin" | "free_http" | "self_hosted_http" | "keyed_http" | "generic_http";
  capabilities: string[];
  health(): Promise<{ status: string; avgLatencyMs: number; diagnostics?: ProviderDiagnostics }>;
  search(query: string, options?: SearchOptions): Promise<SearchResult[]>;
  fetchPage?(url: string, signal?: AbortSignal): Promise<string>;
  suggest?(query: string): Promise<string[]>;
  lookupDoi?(doi: string): Promise<DoiRecord | null>;
}

export interface SearchOptions {
  max_results?: number;
  safe_search?: "on" | "off" | "strict";
  time_range?: "day" | "week" | "month" | "year";
  page?: number;
  content_type?: string;
  region?: string;
  language?: string;
  /**
   * REQ-031b: set by a hedged dispatch so a losing provider can be cancelled
   * while its request is still in flight. A provider forwards this to its HTTP
   * call; it never crosses the MCP boundary.
   */
  signal?: AbortSignal;
  /** REQ-140: the provider-dialect constraints compiled before dispatch. */
  constraints?: import("./query-dialects.js").QueryConstraints;
  /** REQ-020a: the resolved task type, so a provider can adapt (e.g. synonyms). */
  task_type?: string;
  /** REQ-141: optional provider diagnostic callback surfaced as meta.provider_diagnostics. */
  onDiagnostics?: (diagnostics: ProviderDiagnostics) => void;
}

export interface AnalysisConfig {
  enabled?: boolean;
  max_topics?: number;
  max_entities?: number;
  cluster_threshold?: number;
  min_cluster_size?: number;
  timeline?: boolean;
}

export interface DeepConfig {
  max_pages: number;
  max_total_pages: number;
  concurrency: number;
  early_exit_score?: number;
  max_ms?: number;
  detect_date?: boolean;
}

export interface KbConfig {
  storage_path: string;
  embedding_model: string;
  chunk_size: number;
  chunk_overlap: number;
  auto_index: boolean;
  default_collection: string;
  max_results: number;
  search_min_relevance?: number;
  expiry?: Record<string, number>;
  reports_dir?: string;
  default_save_destination?: "kb" | "disk" | "both";
  freshness?: {
    tiers: Record<string, { decay_hours: number; expiry_hours: number }>;
    auto_classify: boolean;
    default_tier: string;
  };
  kb_first_relevance_threshold: number;
  kb_first_confidence_threshold: number;
  maintenance_interval_minutes: number;
  encryption?: KbEncryptionConfig;
  keys_dir?: string;
}

export interface ContentPolicyConfig {
  mode: "off" | "flag" | "block";
  threshold?: number;
  external_url_env?: string;
  external_api_key_env?: string;
  patterns?: Record<string, string[]>;
}

export interface KbEncryptionConfig {
  enabled: boolean;
  key_file?: string;
}

export interface KbChunk {
  id: string;
  text: string;
  embedding: number[];
  source_url: string;
  chunk_index: number;
  title: string;
  provider: string;
  collection: string;
  source_type: string;
  freshness_tier: string;
  ingested_at: number;
  source_updated_at?: string;
}

export interface KbSearchResult {
  score: number;
  freshness_score: number;
  freshness_tier: string;
  source_url: string;
  title: string;
  snippet: string;
  collection: string;
  provider: string;
  source_type: string;
  ingested_at: number;
  source_updated_at?: string;
  /**
   * REQ-076b: internal evidence field — the number of distinct query tokens
   * present in the stored chunk (not the 200-character snippet). Never returned
   * to clients; every response boundary strips it.
   */
  matched_tokens?: number;
}

export interface KbListEntry {
  source_url: string;
  title: string;
  collection: string;
  source_type: string;
  freshness_tier: string;
  chunk_count: number;
  ingested_at: number;
  source_updated_at?: string;
}

export interface KbStats {
  chunk_count: number;
  collections: Record<string, number>;
  freshness_tiers?: Record<string, number>;
  storage_size_bytes: number;
  last_ingestion: string | null;
  model_available: boolean;
  model_name: string;
  events: string[];
  encryption?: "enabled" | "disabled" | "locked";
}
