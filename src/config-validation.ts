// @implements REQ-010 REQ-011 REQ-013 REQ-014 REQ-015 REQ-026a REQ-037 REQ-040 REQ-067 REQ-074 REQ-084 REQ-105 REQ-113
import type { Config, ProviderConfig } from "./types.js";
import { CURRENT_CONFIG_VERSION } from "./config-migrations.js";
import { REGISTERED_PROVIDER_SLUGS } from "./providers/registered-slugs.js";
import {
  PROVIDER_CONFIG_KEYS,
  MAX_TIMER_MS,
  MAX_RETRY_BACKOFF_MS,
  MAX_RETRY_COUNT,
  MAX_MAINTENANCE_MINUTES,
} from "./config-schema.js";

/**
 * Numeric configuration must be finite: JSON can express `Infinity` through an
 * overflowing literal such as `1e999`, and `typeof NaN === "number"` with
 * `NaN < N` false would otherwise pass every lower-bound check.
 */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

const REGISTERED_PROVIDER_SLUG_SET = new Set<string>(REGISTERED_PROVIDER_SLUGS);

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function validateConfigVersion(config: Config, errors: string[]): void {
  if (config.config_version !== undefined) {
    if (!Number.isInteger(config.config_version) || config.config_version < 1) {
      errors.push("config_version must be a positive integer");
    } else if (config.config_version > CURRENT_CONFIG_VERSION) {
      errors.push(
        `config_version ${config.config_version} is newer than this server supports (${CURRENT_CONFIG_VERSION}); ` +
          `update the server or remove the field from the user configuration layer`
      );
    }
  }
}

export function validateState(config: Config, errors: string[]): void {
  if (config.state !== undefined) {
    if (typeof config.state !== "object" || config.state === null || Array.isArray(config.state)) {
      errors.push("state must be an object");
    } else {
      if (config.state.auto_migrate_config !== undefined && typeof config.state.auto_migrate_config !== "boolean") {
        errors.push("state.auto_migrate_config must be a boolean");
      }
      if (config.state.update_check !== undefined && typeof config.state.update_check !== "boolean") {
        errors.push("state.update_check must be a boolean");
      }
    }
  }
}

export function validateProviders(config: Config, errors: string[]): void {
  for (const [slug, provider] of Object.entries(config.providers)) {
    for (const key of Object.keys(provider)) {
      if (!PROVIDER_CONFIG_KEYS.has(key)) {
        errors.push(`Provider "${slug}": unknown key "${key}"`);
      }
    }
    if (!provider.tier || !["builtin", "free_http", "keyed_http", "self_hosted_http", "generic_http"].includes(provider.tier)) {
      errors.push(`Provider "${slug}": missing or invalid "tier"`);
    }
    if (provider.tier === "generic_http" && REGISTERED_PROVIDER_SLUG_SET.has(slug)) {
      errors.push(
        `Provider "${slug}": slug is already a built-in provider and cannot be redefined as generic_http; choose a new slug`
      );
    }
    if (!Array.isArray(provider.capabilities)) {
      errors.push(`Provider "${slug}": missing or invalid "capabilities"`);
    } else if (provider.tier === "generic_http") {
      // The shared generic implementation only serves search; a declared
      // suggest/content_fetch capability could never be honored.
      const allowed = new Set<string>(["web_search"]);
      for (const taskType of Object.keys(config.dispatch ?? {})) {
        if (taskType !== "content_fetch") allowed.add(taskType);
      }
      for (const capability of provider.capabilities) {
        if (typeof capability !== "string" || !allowed.has(capability)) {
          errors.push(
            `Provider "${slug}": generic_http does not implement capability "${String(capability)}" (allowed: web_search and search task types)`
          );
        }
      }
    }
    if (typeof provider.enabled !== "boolean") {
      errors.push(`Provider "${slug}": missing or invalid "enabled"`);
    }
    // REQ-037: a declared auth field must have a usable shape. A falsy value
    // (null, "") would silently drop the credential/endpoint requirement at
    // dispatch (`providerUsable` tests truthiness), so it is rejected rather
    // than read as "unset". The message names the field, never the value.
    const raw = provider as unknown as Record<string, unknown>;
    for (const field of ["auth_env", "url_env"] as const) {
      const value = raw[field];
      if (value !== undefined && (typeof value !== "string" || value === "")) {
        errors.push(`Provider "${slug}": ${field} must be a non-empty string`);
      }
    }
    if (raw["auth_optional"] !== undefined && typeof raw["auth_optional"] !== "boolean") {
      errors.push(`Provider "${slug}": auth_optional must be a boolean`);
    }
    if (!isFiniteNumber(provider.priority)) {
      errors.push(`Provider "${slug}": missing or invalid "priority"`);
    }
    if (provider.rate_limit !== undefined) {
      if (typeof provider.rate_limit !== "object" || provider.rate_limit === null || Array.isArray(provider.rate_limit)) {
        errors.push(`Provider "${slug}": rate_limit must be an object`);
      } else {
        for (const [key, value] of Object.entries(provider.rate_limit)) {
          if (!isFiniteNumber(value) || value < 0) {
            errors.push(`Provider "${slug}": rate_limit.${key} must be a non-negative finite number`);
          }
        }
        if (
          provider.rate_limit.jitter_ms !== undefined &&
          isFiniteNumber(provider.rate_limit.jitter_ms) &&
          provider.rate_limit.jitter_ms > MAX_TIMER_MS
        ) {
          errors.push(`Provider "${slug}": rate_limit.jitter_ms must be no greater than ${MAX_TIMER_MS}`);
        }
        if (
          provider.rate_limit.per_minute !== undefined &&
          (!isFiniteNumber(provider.rate_limit.per_minute) ||
            !Number.isInteger(provider.rate_limit.per_minute) ||
            provider.rate_limit.per_minute < 0)
        ) {
          errors.push(`Provider "${slug}": rate_limit.per_minute must be a non-negative integer`);
        }
        if (
          provider.rate_limit.max_concurrency !== undefined &&
          (!isFiniteNumber(provider.rate_limit.max_concurrency) ||
            !Number.isInteger(provider.rate_limit.max_concurrency) ||
            provider.rate_limit.max_concurrency < 1)
        ) {
          errors.push(`Provider "${slug}": rate_limit.max_concurrency must be a positive integer`);
        }
      }
    }
    if (provider.timeout !== undefined && (!isFiniteNumber(provider.timeout) || provider.timeout < 0 || provider.timeout > MAX_TIMER_MS)) {
      errors.push(`Provider "${slug}": timeout must be a non-negative number no greater than ${MAX_TIMER_MS}`);
    }
    if (
      provider.retry_count !== undefined &&
      (!isFiniteNumber(provider.retry_count) || !Number.isInteger(provider.retry_count) || provider.retry_count < 0 || provider.retry_count > MAX_RETRY_COUNT)
    ) {
      errors.push(`Provider "${slug}": retry_count must be an integer between 0 and ${MAX_RETRY_COUNT}`);
    }
    if (
      provider.retry_backoff_ms !== undefined &&
      (!isFiniteNumber(provider.retry_backoff_ms) || provider.retry_backoff_ms < 0 || provider.retry_backoff_ms > MAX_RETRY_BACKOFF_MS)
    ) {
      errors.push(`Provider "${slug}": retry_backoff_ms must be a non-negative number no greater than ${MAX_RETRY_BACKOFF_MS}`);
    }
    if (provider.retry_on_timeout !== undefined && typeof provider.retry_on_timeout !== "boolean") {
      errors.push(`Provider "${slug}": retry_on_timeout must be a boolean`);
    }
    if (provider.degraded_latency_ms !== undefined && (!isFiniteNumber(provider.degraded_latency_ms) || provider.degraded_latency_ms < 0)) {
      errors.push(`Provider "${slug}": degraded_latency_ms must be a non-negative number`);
    }
    if (provider.resells !== undefined && typeof provider.resells !== "boolean") {
      errors.push(`Provider "${slug}": resells must be a boolean`);
    }
    if (provider.languages !== undefined) {
      const ok =
        provider.languages === "*" ||
        (Array.isArray(provider.languages) &&
          provider.languages.every((l) => typeof l === "string" && l.trim().length > 0));
      if (!ok) errors.push(`Provider "${slug}": languages must be "*" or an array of language tags`);
    }
    if (provider.privacy !== undefined) {
      const p = provider.privacy;
      if (typeof p !== "object" || p === null || Array.isArray(p)) {
        errors.push(`Provider "${slug}": privacy must be an object`);
      } else {
        if (p.query_forwarding !== undefined && !["none", "origin", "third_party"].includes(p.query_forwarding)) {
          errors.push(`Provider "${slug}": privacy.query_forwarding must be none, origin, or third_party`);
        }
        if (p.retains_query !== undefined && p.retains_query !== "unknown" && typeof p.retains_query !== "boolean") {
          errors.push(`Provider "${slug}": privacy.retains_query must be a boolean or "unknown"`);
        }
        for (const key of ["requires_account", "resells"] as const) {
          if (p[key] !== undefined && typeof p[key] !== "boolean") {
            errors.push(`Provider "${slug}": privacy.${key} must be a boolean`);
          }
        }
        if (p.notes !== undefined && (typeof p.notes !== "string" || p.notes.trim().length === 0)) {
          errors.push(`Provider "${slug}": privacy.notes must be a non-empty string`);
        }
      }
    }
    if (provider.tier === "generic_http") {
      if (typeof provider.endpoint !== "string" || !/^https?:\/\//i.test(provider.endpoint)) {
        errors.push(`Provider "${slug}": generic_http requires an "endpoint" (http(s) URL)`);
      }
      if (typeof provider.query_param !== "string" || provider.query_param.length === 0) {
        errors.push(`Provider "${slug}": generic_http requires "query_param"`);
      }
      if (provider.results_path !== undefined && (typeof provider.results_path !== "string" || provider.results_path.length === 0)) {
        errors.push(`Provider "${slug}": "results_path" must be a non-empty string when present`);
      }
      if (
        provider.health_endpoint !== undefined &&
        (typeof provider.health_endpoint !== "string" || !/^https?:\/\//i.test(provider.health_endpoint))
      ) {
        errors.push(`Provider "${slug}": "health_endpoint" must be an http(s) URL when present`);
      }
      if (
        provider.auth_header !== undefined &&
        (typeof provider.auth_header !== "string" || !/^[A-Za-z0-9-]+$/.test(provider.auth_header))
      ) {
        errors.push(`Provider "${slug}": "auth_header" must be a valid HTTP header name when present`);
      }
      if (
        provider.auth_scheme !== undefined &&
        (typeof provider.auth_scheme !== "string" || new RegExp("[\\u0000-\\u001f\\u007f]").test(provider.auth_scheme))
      ) {
        errors.push(`Provider "${slug}": "auth_scheme" must be a string without control characters when present`);
      }
      if (provider.field_map !== undefined) {
        if (typeof provider.field_map !== "object" || provider.field_map === null || Array.isArray(provider.field_map)) {
          errors.push(`Provider "${slug}": "field_map" must be an object`);
        } else {
          for (const [k, v] of Object.entries(provider.field_map)) {
            if (typeof v !== "string" || v.length === 0) {
              errors.push(`Provider "${slug}": field_map.${k} must be a non-empty string`);
            }
          }
        }
      }
    } else {
      for (const key of ["endpoint", "query_param", "results_path", "health_endpoint", "field_map", "auth_header", "auth_scheme"] as const) {
        if (provider[key as keyof ProviderConfig] !== undefined) {
          errors.push(`Provider "${slug}": "${key}" is only valid for generic_http providers`);
        }
      }
    }
  }
}

export function validateDefaults(config: Config, errors: string[]): void {
  if (config.defaults !== undefined) {
    if (typeof config.defaults !== "object" || config.defaults === null || Array.isArray(config.defaults)) {
      errors.push("defaults must be an object");
    } else {
      const defaults = config.defaults;
      if (defaults.timeout !== undefined && (!isFiniteNumber(defaults.timeout) || defaults.timeout < 0 || defaults.timeout > MAX_TIMER_MS)) {
        errors.push(`defaults.timeout must be a non-negative number no greater than ${MAX_TIMER_MS}`);
      }
      if (
        defaults.retry_count !== undefined &&
        (!isFiniteNumber(defaults.retry_count) || !Number.isInteger(defaults.retry_count) || defaults.retry_count < 0 || defaults.retry_count > MAX_RETRY_COUNT)
      ) {
        errors.push(`defaults.retry_count must be an integer between 0 and ${MAX_RETRY_COUNT}`);
      }
      if (
        defaults.retry_backoff_ms !== undefined &&
        (!isFiniteNumber(defaults.retry_backoff_ms) || defaults.retry_backoff_ms < 0 || defaults.retry_backoff_ms > MAX_RETRY_BACKOFF_MS)
      ) {
        errors.push(`defaults.retry_backoff_ms must be a non-negative number no greater than ${MAX_RETRY_BACKOFF_MS}`);
      }
      if (defaults.retry_on_timeout !== undefined && typeof defaults.retry_on_timeout !== "boolean") {
        errors.push("defaults.retry_on_timeout must be a boolean");
      }
    }
  }
}

export function validateDispatch(config: Config, errors: string[]): void {
  if (!isPlainObject(config.dispatch)) {
    errors.push("dispatch must be an object of task-type arrays");
  } else {
    for (const [taskType, chain] of Object.entries(config.dispatch)) {
      if (!Array.isArray(chain)) {
        errors.push(`dispatch.${taskType} must be an array of provider slugs`);
        continue;
      }
      for (const slug of chain) {
        if (!config.providers[slug]) {
          errors.push(`Dispatch chain "${taskType}" references undeclared provider "${slug}"`);
        }
      }
    }
  }
}

export function validateDispatchAppend(config: Config, errors: string[]): void {
  if (config.dispatch_append !== undefined) {
    if (!isPlainObject(config.dispatch_append)) {
      errors.push("dispatch_append must be an object of task-type arrays");
    } else {
      for (const [taskType, slugs] of Object.entries(config.dispatch_append)) {
        if (!isPlainObject(config.dispatch) || !config.dispatch[taskType]) {
          errors.push(`dispatch_append.${taskType} does not match a declared dispatch chain`);
        }
        if (!Array.isArray(slugs) || slugs.some((slug) => typeof slug !== "string" || slug.trim().length === 0)) {
          errors.push(`dispatch_append.${taskType} must be an array of non-empty provider slugs`);
        }
      }
    }
  }
}

export function validateCorroboration(config: Config, errors: string[]): void {
  if (config.corroboration?.contradiction_min_weight !== undefined) {
    const weight = config.corroboration.contradiction_min_weight;
    if (!isFiniteNumber(weight) || weight < 0 || weight > 1) {
      errors.push("corroboration.contradiction_min_weight must be a finite number between 0 and 1");
    }
  }
  if (config.corroboration?.authority_weights) {
    for (const [sourceType, weight] of Object.entries(config.corroboration.authority_weights)) {
      if (!isFiniteNumber(weight) || weight < 0) {
        errors.push(`corroboration.authority_weights.${sourceType} must be a non-negative number`);
      }
    }
  }
  if (config.corroboration?.authority !== undefined) {
    const authority = config.corroboration.authority;
    if (!isPlainObject(authority)) {
      errors.push("corroboration.authority must be an object");
    } else {
      const sourceType = authority.source_type;
      if (sourceType !== undefined) {
        if (!isPlainObject(sourceType)) {
          errors.push("corroboration.authority.source_type must be an object");
        } else {
          if (!Object.prototype.hasOwnProperty.call(sourceType, "unknown")) {
            errors.push("corroboration.authority.source_type must declare an 'unknown' weight");
          }
          for (const [type, weight] of Object.entries(sourceType)) {
            if (!isFiniteNumber(weight) || weight < 0) {
              errors.push(`corroboration.authority.source_type.${type} must be a non-negative number`);
            }
          }
        }
      }
      const overrides = authority.domain_overrides;
      if (overrides !== undefined) {
        if (!isPlainObject(overrides)) {
          errors.push("corroboration.authority.domain_overrides must be an object");
        } else {
          for (const [domain, weight] of Object.entries(overrides)) {
            if (domain.trim().length === 0) {
              errors.push("corroboration.authority.domain_overrides keys must be non-empty strings");
            }
            if (!isFiniteNumber(weight) || weight < 0) {
              errors.push(`corroboration.authority.domain_overrides.${domain} must be a non-negative number`);
            }
          }
        }
      }
    }
  }
  if (config.corroboration?.kb_recall !== undefined && typeof config.corroboration.kb_recall !== "boolean") {
    errors.push("corroboration.kb_recall must be a boolean");
  }
  if (config.corroboration?.max_batch_claims !== undefined) {
    const value = config.corroboration.max_batch_claims;
    if (!isFiniteNumber(value) || !Number.isInteger(value) || value < 1 || value > 25) {
      errors.push("corroboration.max_batch_claims must be an integer between 1 and 25");
    }
  }
  if (config.corroboration?.modality_markers !== undefined) {
    const markers = config.corroboration.modality_markers;
    if (typeof markers !== "object" || markers === null || Array.isArray(markers)) {
      errors.push("corroboration.modality_markers must be an object with reported and speculative arrays");
    } else {
      for (const key of ["reported", "speculative"] as const) {
        const list = markers[key];
        if (list === undefined) continue;
        if (!Array.isArray(list) || list.some((marker) => typeof marker !== "string" || marker.trim().length === 0)) {
          errors.push(`corroboration.modality_markers.${key} must be an array of non-empty strings`);
        }
      }
    }
  }
  if (config.corroboration) {
    const corr = config.corroboration;
    for (const key of ["max_iterations", "max_http_calls", "first_pass_max_results"] as const) {
      if (!isFiniteNumber(corr[key]) || !Number.isInteger(corr[key]) || corr[key] < 1) {
        errors.push(`corroboration.${key} must be a positive integer`);
      }
    }
    if (
      corr.max_kb_recall_sources !== undefined &&
      (!isFiniteNumber(corr.max_kb_recall_sources) ||
        !Number.isInteger(corr.max_kb_recall_sources) ||
        corr.max_kb_recall_sources < 1)
    ) {
      errors.push("corroboration.max_kb_recall_sources must be a positive integer");
    }
    for (const key of ["confidence_threshold", "similarity_threshold"] as const) {
      const value = corr[key];
      if (!isFiniteNumber(value) || value < 0 || value > 1) {
        errors.push(`corroboration.${key} must be a number between 0 and 1`);
      }
    }
  }
  if (
    config.corroboration?.family_similarity_threshold !== undefined &&
    (!isFiniteNumber(config.corroboration.family_similarity_threshold) ||
      config.corroboration.family_similarity_threshold < 0 ||
      config.corroboration.family_similarity_threshold > 1)
  ) {
    errors.push("corroboration.family_similarity_threshold must be a number between 0 and 1");
  }
  if (config.corroboration?.calibration) {
    const cal = config.corroboration.calibration;
    if (cal.enabled !== undefined && typeof cal.enabled !== "boolean") {
      errors.push("corroboration.calibration.enabled must be a boolean");
    }
    if (
      cal.secondary_only_cap !== undefined &&
      (!isFiniteNumber(cal.secondary_only_cap) || cal.secondary_only_cap < 0 || cal.secondary_only_cap > 1)
    ) {
      errors.push("corroboration.calibration.secondary_only_cap must be a number between 0 and 1");
    }
  }
  if (config.corroboration?.support_judge !== undefined) {
    const judge = config.corroboration.support_judge;
    if (typeof judge !== "object" || judge === null || Array.isArray(judge)) {
      errors.push("corroboration.support_judge must be an object");
    } else {
      if (judge.enabled !== undefined && typeof judge.enabled !== "boolean") {
        errors.push("corroboration.support_judge.enabled must be a boolean");
      }
      if (judge.enabled === true) {
        if (typeof judge.endpoint !== "string" || judge.endpoint.trim().length === 0) {
          errors.push("corroboration.support_judge.endpoint must be a non-empty string when enabled");
        }
        if (typeof judge.model !== "string" || judge.model.trim().length === 0) {
          errors.push("corroboration.support_judge.model must be a non-empty string when enabled");
        }
      }
      if (
        judge.timeout_ms !== undefined &&
        (!isFiniteNumber(judge.timeout_ms) || !Number.isInteger(judge.timeout_ms) || judge.timeout_ms < 1)
      ) {
        errors.push("corroboration.support_judge.timeout_ms must be a positive integer");
      }
      if (
        judge.authorization_env !== undefined &&
        (typeof judge.authorization_env !== "string" || judge.authorization_env.trim().length === 0)
      ) {
        errors.push("corroboration.support_judge.authorization_env must be a non-empty string");
      }
    }
  }
}

export function validatePreservation(config: Config, errors: string[]): void {
  if (config.preservation) {
    const preservation = config.preservation;
    if (preservation.enabled !== undefined && typeof preservation.enabled !== "boolean") {
      errors.push("preservation.enabled must be a boolean");
    }
    if (preservation.archive !== undefined && typeof preservation.archive !== "boolean") {
      errors.push("preservation.archive must be a boolean");
    }
    if (
      preservation.max_sources_per_finding !== undefined &&
      (!isFiniteNumber(preservation.max_sources_per_finding) || preservation.max_sources_per_finding < 0)
    ) {
      errors.push("preservation.max_sources_per_finding must be a non-negative number");
    }
    if (
      preservation.max_bytes !== undefined &&
      (!isFiniteNumber(preservation.max_bytes) || preservation.max_bytes < 1)
    ) {
      errors.push("preservation.max_bytes must be a positive number");
    }
  }
}

export function validateCorroborationFirstPass(config: Config, errors: string[]): void {
  if (
    config.corroboration?.first_pass_max_providers !== undefined &&
    (!isFiniteNumber(config.corroboration.first_pass_max_providers) ||
      config.corroboration.first_pass_max_providers < 1)
  ) {
    errors.push("corroboration.first_pass_max_providers must be a positive number");
  }
}

export function validateOutput(config: Config, errors: string[]): void {
  if (!isFiniteNumber(config.output.fallback_depth) || config.output.fallback_depth < 1) {
    errors.push("output.fallback_depth must be a positive number");
  }
  if (!isFiniteNumber(config.output.max_redirect_hops) || config.output.max_redirect_hops < 1) {
    errors.push("output.max_redirect_hops must be a positive number");
  }
  if (!isFiniteNumber(config.output.max_chars) || !Number.isInteger(config.output.max_chars) || config.output.max_chars < 1) {
    errors.push("output.max_chars must be a positive integer");
  }
  if (
    config.output.response_max_chars !== undefined &&
    (!isFiniteNumber(config.output.response_max_chars) ||
      !Number.isInteger(config.output.response_max_chars) ||
      config.output.response_max_chars < 1)
  ) {
    errors.push("output.response_max_chars must be a positive integer");
  }
  if (
    config.output.snippet_max_chars !== undefined &&
    (!isFiniteNumber(config.output.snippet_max_chars) ||
      !Number.isInteger(config.output.snippet_max_chars) ||
      config.output.snippet_max_chars < 1 ||
      config.output.snippet_max_chars > 100000)
  ) {
    errors.push("output.snippet_max_chars must be an integer between 1 and 100000");
  }
  if (!isFiniteNumber(config.output.latency_window_size) || !Number.isInteger(config.output.latency_window_size) || config.output.latency_window_size < 1) {
    errors.push("output.latency_window_size must be a positive integer");
  }
  if (
    config.output.latency_window_strategy !== undefined &&
    config.output.latency_window_strategy !== "count" &&
    config.output.latency_window_strategy !== "time" &&
    config.output.latency_window_strategy !== "both"
  ) {
    errors.push("output.latency_window_strategy must be one of count, time, or both");
  }
  if (
    config.output.latency_window_ms !== undefined &&
    (!isFiniteNumber(config.output.latency_window_ms) ||
      !Number.isInteger(config.output.latency_window_ms) ||
      config.output.latency_window_ms < 1 ||
      config.output.latency_window_ms > MAX_TIMER_MS)
  ) {
    errors.push(`output.latency_window_ms must be a positive integer no greater than ${MAX_TIMER_MS}`);
  }
  if (config.output.degraded_latency_ms !== undefined && (!isFiniteNumber(config.output.degraded_latency_ms) || config.output.degraded_latency_ms < 0)) {
    errors.push("output.degraded_latency_ms must be a non-negative number");
  }
  if (config.output.hedge_enabled !== undefined && typeof config.output.hedge_enabled !== "boolean") {
    errors.push("output.hedge_enabled must be a boolean");
  }
  if (
    config.output.hedge_min_delay_ms !== undefined &&
    (!isFiniteNumber(config.output.hedge_min_delay_ms) || config.output.hedge_min_delay_ms < 0 || config.output.hedge_min_delay_ms > MAX_TIMER_MS)
  ) {
    errors.push(`output.hedge_min_delay_ms must be a non-negative number no greater than ${MAX_TIMER_MS}`);
  }
  if (config.output.hedge_max_delay_ms !== undefined) {
    if (!isFiniteNumber(config.output.hedge_max_delay_ms) || config.output.hedge_max_delay_ms > MAX_TIMER_MS) {
      errors.push(`output.hedge_max_delay_ms must be a number no greater than ${MAX_TIMER_MS}`);
    } else if (isFiniteNumber(config.output.hedge_min_delay_ms) && config.output.hedge_max_delay_ms < config.output.hedge_min_delay_ms) {
      errors.push("output.hedge_max_delay_ms must be a number no less than hedge_min_delay_ms");
    }
  }
  if (
    config.output.hedge_grace_ms !== undefined &&
    (!isFiniteNumber(config.output.hedge_grace_ms) || config.output.hedge_grace_ms < 0 || config.output.hedge_grace_ms > MAX_TIMER_MS)
  ) {
    errors.push(`output.hedge_grace_ms must be a non-negative number no greater than ${MAX_TIMER_MS}`);
  }
  if (
    config.output.rate_limit_cooldown_ms !== undefined &&
    (!isFiniteNumber(config.output.rate_limit_cooldown_ms) || config.output.rate_limit_cooldown_ms < 0 || config.output.rate_limit_cooldown_ms > MAX_TIMER_MS)
  ) {
    errors.push(`output.rate_limit_cooldown_ms must be a non-negative number no greater than ${MAX_TIMER_MS}`);
  }
  if (
    config.output.request_budget_ms !== undefined &&
    (!isFiniteNumber(config.output.request_budget_ms) || config.output.request_budget_ms < 1 || config.output.request_budget_ms > MAX_TIMER_MS)
  ) {
    errors.push(`output.request_budget_ms must be a positive number no greater than ${MAX_TIMER_MS}`);
  }
  if (config.output.citation_fanout_concurrency !== undefined) {
    if (
      !isFiniteNumber(config.output.citation_fanout_concurrency) ||
      !Number.isInteger(config.output.citation_fanout_concurrency) ||
      config.output.citation_fanout_concurrency < 1 ||
      config.output.citation_fanout_concurrency > 16
    ) {
      errors.push("output.citation_fanout_concurrency must be an integer between 1 and 16");
    }
  }
  if (config.output.audit_log_path !== undefined && typeof config.output.audit_log_path !== "string") {
    errors.push("output.audit_log_path must be a string");
  }
  if (config.output.call_log !== undefined && !["off", "stderr", "file"].includes(config.output.call_log)) {
    errors.push("output.call_log must be one of: off, stderr, file");
  }
  if (config.output.call_log_path !== undefined && typeof config.output.call_log_path !== "string") {
    errors.push("output.call_log_path must be a string");
  }
  if (
    config.output.call_log_max_bytes !== undefined &&
    (!isFiniteNumber(config.output.call_log_max_bytes) ||
      !Number.isInteger(config.output.call_log_max_bytes) ||
      config.output.call_log_max_bytes < 1024 ||
      config.output.call_log_max_bytes > 100_000_000)
  ) {
    errors.push("output.call_log_max_bytes must be an integer between 1024 and 100000000");
  }
}

export function validateSourceQuality(config: Config, errors: string[]): void {
  if (config.source_quality !== undefined) {
    if (typeof config.source_quality !== "object" || config.source_quality === null || Array.isArray(config.source_quality)) {
      errors.push("source_quality must be an object");
    } else {
      const sq = config.source_quality;
      if (sq.enabled !== undefined && typeof sq.enabled !== "boolean") {
        errors.push("source_quality.enabled must be a boolean");
      }
      if (sq.weight !== undefined && (!isFiniteNumber(sq.weight) || sq.weight < 0 || sq.weight > 1)) {
        errors.push("source_quality.weight must be a number between 0 and 1");
      }
      for (const key of ["primary_source_suffixes", "trusted_domains", "low_quality_domains", "blocklist"] as const) {
        const value = sq[key];
        if (value !== undefined && (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || entry.trim() === ""))) {
          errors.push(`source_quality.${key} must be an array of non-empty strings`);
        }
      }
    }
  }
}

export function validateRanking(config: Config, errors: string[]): void {
  if (config.ranking !== undefined) {
    if (typeof config.ranking !== "object" || config.ranking === null || Array.isArray(config.ranking)) {
      errors.push("ranking must be an object");
    } else {
      const halfLife = config.ranking.news_recency_half_life_hours;
      if (halfLife !== undefined && (!isFiniteNumber(halfLife) || halfLife <= 0)) {
        errors.push("ranking.news_recency_half_life_hours must be a positive number");
      }
    }
  }
}

export function validateOutputCircuit(config: Config, errors: string[]): void {
  // REQ-038a/REQ-040: the circuit policy is behavior-bearing, so a malformed
  // ladder is rejected on load and reload rather than silently disabling a bench.
  if (config.output?.circuit !== undefined) {
    const circuit = config.output.circuit;
    if (typeof circuit !== "object" || circuit === null || Array.isArray(circuit)) {
      errors.push("output.circuit must be an object");
    } else {
      for (const key of ["rate_limit_bench_ms", "auth_bench_ms", "captcha_bench_ms"] as const) {
        const ladder = circuit[key];
        if (ladder === undefined && key === "captcha_bench_ms") continue;
        if (!Array.isArray(ladder) || ladder.length === 0 || !ladder.every((ms) => isFiniteNumber(ms) && ms > 0)) {
          errors.push(`output.circuit.${key} must be a non-empty array of positive numbers`);
        }
      }
      if (!isFiniteNumber(circuit.server_after_failures) || circuit.server_after_failures < 1) {
        errors.push("output.circuit.server_after_failures must be a number of at least 1");
      }
      if (
        circuit.parse_after_failures !== undefined &&
        (!isFiniteNumber(circuit.parse_after_failures) ||
          !Number.isInteger(circuit.parse_after_failures) ||
          circuit.parse_after_failures < 1)
      ) {
        errors.push("output.circuit.parse_after_failures must be an integer of at least 1");
      }
      for (const key of ["server_bench_ms", "parse_bench_ms"] as const) {
        if (!isFiniteNumber(circuit[key]) || circuit[key] <= 0) {
          errors.push(`output.circuit.${key} must be a positive number`);
        }
      }
      if (!isFiniteNumber(circuit.jitter_ratio) || circuit.jitter_ratio < 0 || circuit.jitter_ratio > 1) {
        errors.push("output.circuit.jitter_ratio must be a number between 0 and 1");
      }
    }
  }
}

export function validateQuality(config: Config, errors: string[]): void {
  // REQ-139: a fusion setting outside its range silently breaks the path
  // (a zero ceiling aborts before any provider answers).
  if (config.quality !== undefined) {
    const quality = config.quality;
    if (typeof quality !== "object" || quality === null || Array.isArray(quality)) {
      errors.push("quality must be an object");
    } else {
      if (quality.enabled !== undefined && typeof quality.enabled !== "boolean") {
        errors.push("quality.enabled must be a boolean");
      }
      if (
        quality.fuse_providers !== undefined &&
        (!isFiniteNumber(quality.fuse_providers) || quality.fuse_providers < 1 || quality.fuse_providers > 5)
      ) {
        errors.push("quality.fuse_providers must be a number between 1 and 5");
      }
      if (quality.rrf_k !== undefined && (!isFiniteNumber(quality.rrf_k) || quality.rrf_k < 0)) {
        errors.push("quality.rrf_k must be a non-negative number");
      }
      if (quality.max_latency_ms !== undefined && (!isFiniteNumber(quality.max_latency_ms) || quality.max_latency_ms <= 0)) {
        errors.push("quality.max_latency_ms must be a positive number");
      }
    }
  }
}

export function validateReserve(config: Config, errors: string[]): void {
  // REQ-020a: the reserve tier is behavior-bearing, so it may name only
  // providers the configuration declares.
  if (config.reserve !== undefined) {
    if (!Array.isArray(config.reserve) || !config.reserve.every((slug) => typeof slug === "string" && slug.length > 0)) {
      errors.push("reserve must be an array of provider slugs");
    } else {
      for (const slug of config.reserve) {
        if (!config.providers || !(slug in config.providers)) {
          errors.push(`reserve names provider "${slug}" which is not declared`);
        }
      }
    }
  }
}

export function validateContentPolicy(config: Config, errors: string[]): void {
  if (config.content_policy) {
    const cp = config.content_policy;
    if (!["off", "flag", "block"].includes(cp.mode)) {
      errors.push("content_policy.mode must be one of: off, flag, block");
    }
    if (cp.threshold !== undefined && (!isFiniteNumber(cp.threshold) || cp.threshold < 0 || cp.threshold > 1)) {
      errors.push("content_policy.threshold must be a number between 0 and 1");
    }
    if (cp.external_url_env !== undefined && typeof cp.external_url_env !== "string") {
      errors.push("content_policy.external_url_env must be a string");
    }
    if (cp.external_api_key_env !== undefined && typeof cp.external_api_key_env !== "string") {
      errors.push("content_policy.external_api_key_env must be a string");
    }
    if (cp.patterns !== undefined) {
      if (typeof cp.patterns !== "object" || cp.patterns === null || Array.isArray(cp.patterns)) {
        errors.push("content_policy.patterns must be an object");
      } else {
        for (const [cat, pats] of Object.entries(cp.patterns)) {
          if (!Array.isArray(pats) || pats.some((p) => typeof p !== "string")) {
            errors.push(`content_policy.patterns.${cat} must be an array of strings`);
          }
        }
      }
    }
  }
}

export function validateFetch(config: Config, errors: string[]): void {
  if (config.fetch) {
    if (config.fetch.allow_private_urls !== undefined && typeof config.fetch.allow_private_urls !== "boolean") {
      errors.push("fetch.allow_private_urls must be a boolean");
    }
    if (
      config.fetch.default_max_chars !== undefined &&
      (!isFiniteNumber(config.fetch.default_max_chars) ||
        !Number.isInteger(config.fetch.default_max_chars) ||
        config.fetch.default_max_chars < 1)
    ) {
      errors.push("fetch.default_max_chars must be a positive integer");
    }
    if (config.fetch.max_response_bytes !== undefined && (!isFiniteNumber(config.fetch.max_response_bytes) || config.fetch.max_response_bytes < 1)) {
      errors.push("fetch.max_response_bytes must be a positive number");
    }
    if (config.fetch.passage_size !== undefined && (!isFiniteNumber(config.fetch.passage_size) || config.fetch.passage_size < 1)) {
      errors.push("fetch.passage_size must be a positive number");
    }
    if (config.fetch.max_passages !== undefined && (!isFiniteNumber(config.fetch.max_passages) || config.fetch.max_passages < 1 || config.fetch.max_passages > 20)) {
      errors.push("fetch.max_passages must be a number between 1 and 20");
    }
    if (config.fetch.detect_date !== undefined && typeof config.fetch.detect_date !== "boolean") {
      errors.push("fetch.detect_date must be a boolean");
    }
    if (config.fetch.crawl_max_pages !== undefined && (!isFiniteNumber(config.fetch.crawl_max_pages) || config.fetch.crawl_max_pages < 1)) {
      errors.push("fetch.crawl_max_pages must be a positive number");
    }
    if (config.fetch.crawl_max_depth !== undefined && (!isFiniteNumber(config.fetch.crawl_max_depth) || config.fetch.crawl_max_depth < 0)) {
      errors.push("fetch.crawl_max_depth must be a non-negative number");
    }
    if (config.fetch.cache !== undefined) {
      if (typeof config.fetch.cache !== "object" || config.fetch.cache === null || Array.isArray(config.fetch.cache)) {
        errors.push("fetch.cache must be an object");
      } else if (
        config.fetch.cache.kb_max_age_hours !== undefined &&
        (!isFiniteNumber(config.fetch.cache.kb_max_age_hours) || config.fetch.cache.kb_max_age_hours < 0)
      ) {
        errors.push("fetch.cache.kb_max_age_hours must be a non-negative number");
      }
    }
  }
}

export function validateExpand(config: Config, errors: string[]): void {
  if (config.expand) {
    if (config.expand.max_expansions !== undefined && (!isFiniteNumber(config.expand.max_expansions) || config.expand.max_expansions < 1)) {
      errors.push("expand.max_expansions must be a positive number");
    }
  }
}

export function validateResearch(config: Config, errors: string[]): void {
  if (config.research) {
    if (config.research.max_variants !== undefined && (!isFiniteNumber(config.research.max_variants) || config.research.max_variants < 1)) {
      errors.push("research.max_variants must be a positive number");
    }
    if (config.research.max_pages_per_variant !== undefined && (!isFiniteNumber(config.research.max_pages_per_variant) || config.research.max_pages_per_variant < 1)) {
      errors.push("research.max_pages_per_variant must be a positive number");
    }
    if (config.research.concurrency !== undefined && (!isFiniteNumber(config.research.concurrency) || config.research.concurrency < 1)) {
      errors.push("research.concurrency must be a positive number");
    }
  }
}

export function validateDeep(config: Config, errors: string[]): void {
  if (config.deep) {
    if (config.deep.max_pages !== undefined && (!isFiniteNumber(config.deep.max_pages) || config.deep.max_pages < 1)) {
      errors.push("deep.max_pages must be a positive number");
    }
    if (config.deep.max_total_pages !== undefined && (!isFiniteNumber(config.deep.max_total_pages) || config.deep.max_total_pages < 1)) {
      errors.push("deep.max_total_pages must be a positive number");
    }
    if (config.deep.concurrency !== undefined && (!isFiniteNumber(config.deep.concurrency) || config.deep.concurrency < 1)) {
      errors.push("deep.concurrency must be a positive number");
    }
    if (config.deep.early_exit_score !== undefined && (!isFiniteNumber(config.deep.early_exit_score) || config.deep.early_exit_score < 0 || config.deep.early_exit_score > 1)) {
      errors.push("deep.early_exit_score must be a number between 0 and 1");
    }
    if (
      config.deep.max_ms !== undefined &&
      (!isFiniteNumber(config.deep.max_ms) || config.deep.max_ms < 1 || config.deep.max_ms > MAX_TIMER_MS)
    ) {
      errors.push(`deep.max_ms must be a positive number no greater than ${MAX_TIMER_MS}`);
    }
    if (config.deep.detect_date !== undefined && typeof config.deep.detect_date !== "boolean") {
      errors.push("deep.detect_date must be a boolean");
    }
  }
}

export function validateSearch(config: Config, errors: string[]): void {
  if (config.search !== undefined) {
    if (typeof config.search !== "object" || config.search === null || Array.isArray(config.search)) {
      errors.push("search must be an object");
    } else {
      const effort = config.search.effort;
      if (effort !== undefined && (typeof effort !== "object" || effort === null || Array.isArray(effort))) {
        errors.push("search.effort must be an object");
      } else if (effort !== undefined) {
        const tiers = ["quick", "standard", "deep"] as const;
        const fields = ["providers", "variants", "pages", "concurrency"] as const;
        for (const tier of tiers) {
          const budget = effort[tier];
          if (budget === undefined) continue;
          if (typeof budget !== "object" || budget === null || Array.isArray(budget)) {
            errors.push(`search.effort.${tier} must be an object`);
            continue;
          }
          for (const field of fields) {
            const value = budget[field];
            if (value === undefined) continue;
            if (!isFiniteNumber(value) || !Number.isInteger(value) || value < 1) {
              errors.push(`search.effort.${tier}.${field} must be a positive integer`);
            }
          }
        }
        for (let i = 1; i < tiers.length; i++) {
          const lowerTier = tiers[i - 1];
          const upperTier = tiers[i];
          for (const field of fields) {
            const lower = effort[lowerTier]?.[field];
            const upper = effort[upperTier]?.[field];
            if (lower !== undefined && upper !== undefined && upper < lower) {
              errors.push(
                `search.effort.${upperTier}.${field} must be greater than or equal to search.effort.${lowerTier}.${field}`
              );
            }
          }
        }
      }
      const rerank = config.search.rerank;
      if (rerank !== undefined && (typeof rerank !== "object" || rerank === null || Array.isArray(rerank))) {
        errors.push("search.rerank must be an object");
      } else if (rerank !== undefined) {
        if (rerank.enabled !== undefined && typeof rerank.enabled !== "boolean") {
          errors.push("search.rerank.enabled must be a boolean");
        }
        if (
          rerank.top_n !== undefined &&
          (!isFiniteNumber(rerank.top_n) || !Number.isInteger(rerank.top_n) || rerank.top_n < 1 || rerank.top_n > 30)
        ) {
          errors.push("search.rerank.top_n must be an integer between 1 and 30");
        }
        if (rerank.mode !== undefined && rerank.mode !== "lexical" && rerank.mode !== "embedding") {
          errors.push("search.rerank.mode must be lexical or embedding");
        }
      }
    }
  }
}

export function validateAnalysis(config: Config, errors: string[]): void {
  if (config.analysis) {
    const analysis = config.analysis;
    for (const key of ["max_topics", "max_entities"] as const) {
      if (analysis[key] !== undefined && (!isFiniteNumber(analysis[key]) || analysis[key] < 1)) {
        errors.push(`analysis.${key} must be a positive number`);
      }
    }
    if (analysis.cluster_threshold !== undefined && (!isFiniteNumber(analysis.cluster_threshold) || analysis.cluster_threshold < 0 || analysis.cluster_threshold > 1)) {
      errors.push("analysis.cluster_threshold must be a number between 0 and 1");
    }
    if (analysis.min_cluster_size !== undefined && (!isFiniteNumber(analysis.min_cluster_size) || analysis.min_cluster_size < 2)) {
      errors.push("analysis.min_cluster_size must be a number of at least 2");
    }
    for (const key of ["enabled", "timeline"] as const) {
      if (analysis[key] !== undefined && typeof analysis[key] !== "boolean") {
        errors.push(`analysis.${key} must be a boolean`);
      }
    }
  }
}

export function validateKnowledgeBase(config: Config, errors: string[]): void {
  if (config.kb) {
    const kb = config.kb;
    if (!isFiniteNumber(kb.chunk_size) || kb.chunk_size < 1) {
      errors.push("kb.chunk_size must be a positive number");
    }
    if (!isFiniteNumber(kb.chunk_overlap) || kb.chunk_overlap < 0) {
      errors.push("kb.chunk_overlap must be a non-negative number");
    } else if (isFiniteNumber(kb.chunk_size) && kb.chunk_size >= 1 && kb.chunk_overlap * 2 >= kb.chunk_size) {
      const maxOverlap = Math.ceil(kb.chunk_size / 2) - 1;
      errors.push(
        `kb.chunk_overlap must be less than half of kb.chunk_size (got ${kb.chunk_overlap} with chunk_size ${kb.chunk_size}; set kb.chunk_overlap to ${maxOverlap} or less)`
      );
    }
    if (!isFiniteNumber(kb.max_results) || kb.max_results < 1) {
      errors.push("kb.max_results must be a positive number");
    }
    if (
      kb.search_min_relevance !== undefined &&
      (!isFiniteNumber(kb.search_min_relevance) || kb.search_min_relevance < 0 || kb.search_min_relevance > 1)
    ) {
      errors.push("kb.search_min_relevance must be a number between 0 and 1");
    }
    if (!isFiniteNumber(kb.maintenance_interval_minutes) || kb.maintenance_interval_minutes < 0 || kb.maintenance_interval_minutes > MAX_MAINTENANCE_MINUTES) {
      errors.push(`kb.maintenance_interval_minutes must be a non-negative number no greater than ${MAX_MAINTENANCE_MINUTES}`);
    }
    if (typeof kb.auto_index !== "boolean") {
      errors.push("kb.auto_index must be a boolean");
    }
    if (kb.reports_dir !== undefined && typeof kb.reports_dir !== "string") {
      errors.push("kb.reports_dir must be a string");
    }
    if (kb.default_save_destination !== undefined && !["kb", "disk", "both"].includes(kb.default_save_destination)) {
      errors.push("kb.default_save_destination must be one of: kb, disk, both");
    }
    if (kb.expiry && !kb.freshness) {
      console.error("[infobroker] kb.expiry is deprecated — migrate to kb.freshness tiers");
    }
    if (kb.expiry !== undefined) {
      if (typeof kb.expiry !== "object" || kb.expiry === null || Array.isArray(kb.expiry)) {
        errors.push("kb.expiry must be an object");
      } else {
        for (const [tier, hours] of Object.entries(kb.expiry)) {
          if (!isFiniteNumber(hours) || hours < 0) {
            errors.push(`kb.expiry.${tier} must be a non-negative number`);
          }
        }
      }
    }
    if (!kb.freshness && !kb.expiry) {
      errors.push("kb must define freshness or expiry");
    }
    if (kb.freshness) {
      if (!kb.freshness.tiers || typeof kb.freshness.tiers !== "object") {
        errors.push("kb.freshness.tiers must be an object");
      } else {
        for (const [tier, def] of Object.entries(kb.freshness.tiers)) {
          if (!isFiniteNumber((def as Record<string, unknown>).decay_hours) || (def as Record<string, unknown>).decay_hours === undefined) {
            errors.push(`kb.freshness.tiers.${tier}.decay_hours must be a number`);
          }
          if (!isFiniteNumber((def as Record<string, unknown>).expiry_hours) || (def as Record<string, unknown>).expiry_hours === undefined) {
            errors.push(`kb.freshness.tiers.${tier}.expiry_hours must be a number`);
          }
        }
      }
      if (typeof kb.freshness.auto_classify !== "boolean") {
        errors.push("kb.freshness.auto_classify must be a boolean");
      }
      if (typeof kb.freshness.default_tier !== "string") {
        errors.push("kb.freshness.default_tier must be a string");
      } else if (
        kb.freshness.tiers &&
        typeof kb.freshness.tiers === "object" &&
        !Object.hasOwn(kb.freshness.tiers, kb.freshness.default_tier)
      ) {
        // REQ-074: the default names a defined tier, so an undefined
        // classification still has a tier to decay and expire by.
        errors.push("kb.freshness.default_tier must name a defined freshness tier");
      }
    }
    if (kb.kb_first_relevance_threshold !== undefined && !isFiniteNumber(kb.kb_first_relevance_threshold)) {
      errors.push("kb.kb_first_relevance_threshold must be a number");
    }
    if (kb.kb_first_confidence_threshold !== undefined && !isFiniteNumber(kb.kb_first_confidence_threshold)) {
      errors.push("kb.kb_first_confidence_threshold must be a number");
    }
    if (kb.keys_dir !== undefined && (typeof kb.keys_dir !== "string" || kb.keys_dir.length === 0)) {
      errors.push("kb.keys_dir must be a non-empty string when present");
    }
    if (kb.encryption !== undefined) {
      if (typeof kb.encryption !== "object" || kb.encryption === null || Array.isArray(kb.encryption)) {
        errors.push("kb.encryption must be an object");
      } else {
        if (typeof kb.encryption.enabled !== "boolean") {
          errors.push("kb.encryption.enabled must be a boolean");
        }
        if (kb.encryption.key_file !== undefined && (typeof kb.encryption.key_file !== "string" || kb.encryption.key_file.length === 0)) {
          errors.push("kb.encryption.key_file must be a non-empty string when present");
        }
      }
    }
  }
}

export const VALIDATION_SECTIONS: ReadonlyArray<(config: Config, errors: string[]) => void> = [
  validateConfigVersion,
  validateState,
  validateProviders,
  validateDefaults,
  validateDispatch,
  validateDispatchAppend,
  validateCorroboration,
  validatePreservation,
  validateCorroborationFirstPass,
  validateOutput,
  validateSourceQuality,
  validateRanking,
  validateOutputCircuit,
  validateQuality,
  validateReserve,
  validateContentPolicy,
  validateFetch,
  validateExpand,
  validateResearch,
  validateDeep,
  validateSearch,
  validateAnalysis,
  validateKnowledgeBase,
];

export function validateConfig(config: Config): void {
  const errors: string[] = [];
  for (const validate of VALIDATION_SECTIONS) validate(config, errors);
  if (errors.length > 0) {
    throw new Error(`Config validation failed:\n${errors.join("\n")}`);
  }
}
