// @implements REQ-020m
// Pure query decomposition for `search_web` research compiles (REQ-020m):
// classify the question shape, emit one variant per sub-question or compared
// option, expand entities and aliases from the query text, and cap the plan at
// the resolved effort tier. No network and no model.
import { SHIPPED_EFFORT } from "./effort.js";
import type { EffortTier } from "./types.js";

export type QueryShape = "definition" | "comparison" | "causal" | "enumeration" | "temporal" | "general";

export type VariantOrigin = QueryShape | "original" | "entity" | "keyword" | "suggestion" | "caller";

export interface PlanVariant {
  query: string;
  origin: VariantOrigin;
}

export interface QueryPlan {
  shape: QueryShape;
  original: string;
  entities: string[];
  cap: number;
  truncated: number;
  variants: PlanVariant[];
}

const STOP_WORDS = new Set([
  "the", "a", "an", "of", "and", "or", "to", "in", "for", "on", "with", "is",
  "are", "was", "were", "be", "what", "who", "how", "why", "when", "where",
  "about", "does", "do", "did", "can", "could", "should", "would", "which",
]);

// REQ-020m: detector order is fixed — the most specific connective wins.
const SHAPE_PATTERNS: Array<{ shape: QueryShape; test: RegExp }> = [
  { shape: "comparison", test: /\b(vs\.?|versus|compared to|difference between)\b/i },
  { shape: "causal", test: /\b(why|cause|caused by|reason for|effect of|impact of|lead to)\b/i },
  { shape: "temporal", test: /\b(when|timeline|history|evolution|since|before|after|latest|recent)\b|\b(?:1[0-9]{3}|20[0-9]{2})\b/i },
  { shape: "enumeration", test: /\b(list|example|examples|types of|kinds of|which|top|best|ways to)\b/i },
  { shape: "definition", test: /^(what|who)\b.*\b(is|are|was|were)\b|\b(define|definition of|meaning of)\b/i },
];

const ENTITY_STOP_PREFIX = /^(?:what|who|whom|whose|which|when|where|why|how|list|show|give|name|define|definition|meaning|history|timeline|evolution|types|kinds|examples?|top|best|the|a|an)\s+/i;

function classifyShape(query: string): QueryShape {
  for (const { shape, test } of SHAPE_PATTERNS) {
    if (test.test(query)) return shape;
  }
  return "general";
}

function stripTrailingPunctuation(text: string): string {
  return text.replace(/[?!.,;:]+$/g, "").trim();
}

function definitionSubject(query: string): string {
  const subject = query
    .replace(/^\s*(?:what|who)\s+(?:is|are|was|were)\s+/i, "")
    .replace(/^\s*(?:define|definition of|meaning of)\s+/i, "");
  return stripTrailingPunctuation(subject).trim();
}

function causalSubject(query: string): string {
  const subject = query
    .replace(/^\s*why\s+(?:did|do|does|is|are|was|were|has|have|had)?\s*/i, "")
    .replace(/^\s*(?:the\s+)?(?:cause|causes|reason|effect|impact)\s+(?:of|for)\s+/i, "");
  return stripTrailingPunctuation(subject).trim();
}

function temporalSubject(query: string): string {
  const subject = query
    .replace(/^\s*(?:the\s+)?(?:history|evolution|timeline)\s+(?:of\s+)?/i, "")
    .replace(/^\s*when\s+(?:did|was|were|is|are|does|do)?\s*/i, "");
  return stripTrailingPunctuation(subject).trim();
}

function enumerationSubject(query: string): string {
  let subject = query;
  for (let i = 0; i < 4; i += 1) {
    const next = subject.replace(
      /^\s*(?:list|show|give|name|examples?\s+of|types\s+of|kinds\s+of|ways\s+to|top|best)\s+/i,
      ""
    );
    if (next === subject) break;
    subject = next;
  }
  return stripTrailingPunctuation(subject).trim();
}

interface Comparison {
  options: string[];
  context: string;
}

function parseComparison(query: string): Comparison {
  let left = "";
  let right = "";
  const vs = query.match(/^(.*?)\s+(?:vs\.?|versus|compared to)\s+(.*)$/i);
  if (vs) {
    left = vs[1]!;
    right = vs[2]!;
  } else {
    const difference = query.match(/difference between\s+(.*?)\s+and\s+(.*)$/i);
    if (difference) {
      left = difference[1]!;
      right = difference[2]!;
    }
  }
  left = stripTrailingPunctuation(left).trim();
  right = stripTrailingPunctuation(right).trim();
  let context = "";
  const contextMatch = right.match(/\bfor\s+(.+)$/i) ?? left.match(/\bfor\s+(.+)$/i);
  if (contextMatch) {
    context = contextMatch[1]!.trim();
    right = right.replace(/\s*\bfor\s+.+$/i, "").trim();
    left = left.replace(/\s*\bfor\s+.+$/i, "").trim();
  }
  return { options: [left, right].filter(Boolean), context };
}

// REQ-020m: one variant per sub-question or compared option.
function shapeVariants(shape: QueryShape, query: string): string[] {
  switch (shape) {
    case "definition": {
      const subject = definitionSubject(query);
      return subject ? [`definition of ${subject}`, `${subject} explained`] : [];
    }
    case "comparison": {
      const { options, context } = parseComparison(query);
      return options.map((option) => (context ? `${option} ${context}` : option));
    }
    case "causal": {
      const subject = causalSubject(query);
      return subject ? [`causes of ${subject}`, `effects of ${subject}`] : [];
    }
    case "enumeration": {
      const subject = enumerationSubject(query);
      return subject ? [`${subject} examples`, `${subject} types`] : [];
    }
    case "temporal": {
      const subject = temporalSubject(query);
      return subject ? [`${subject} timeline`, `${subject} history`] : [];
    }
    default:
      return [];
  }
}

// REQ-020m: entities come from the compared options or extracted subject, plus
// quoted phrases and contiguous title-case runs, minus leading question/shape
// words. Aliases cover the hyphen/space spelling of each entity.
function extractEntities(query: string, shape: QueryShape): string[] {
  const found: string[] = [];
  if (shape === "comparison") {
    found.push(...parseComparison(query).options);
  } else if (shape === "definition") {
    const subject = definitionSubject(query);
    if (subject) found.push(subject);
  } else if (shape === "causal") {
    const subject = causalSubject(query);
    if (subject) found.push(subject);
  } else if (shape === "temporal") {
    const subject = temporalSubject(query);
    if (subject) found.push(subject);
  } else if (shape === "enumeration") {
    const subject = enumerationSubject(query);
    if (subject) found.push(subject);
  }
  for (const match of query.matchAll(/["'`]([^"'`]+)["'`]/g)) found.push(match[1]!);
  for (const match of query.matchAll(/\b([A-Z][\p{L}\p{N}'-]*(?:\s+[A-Z][\p{L}\p{N}'-]*)+)\b/gu)) found.push(match[1]!);

  const cleaned: string[] = [];
  for (const raw of found) {
    let candidate = raw.trim();
    let changed = true;
    while (changed) {
      const next = candidate.replace(ENTITY_STOP_PREFIX, "");
      changed = next !== candidate;
      candidate = next;
    }
    candidate = stripTrailingPunctuation(candidate).trim();
    if (candidate.length >= 2 && !cleaned.some((entity) => entity.toLowerCase() === candidate.toLowerCase())) {
      cleaned.push(candidate);
    }
  }
  return cleaned;
}

function entityVariants(entities: string[]): PlanVariant[] {
  const variants: PlanVariant[] = [];
  for (const entity of entities) {
    for (const form of [entity, entity.replace(/-/g, " "), entity.replace(/\s+/g, "-")]) {
      variants.push({ query: form, origin: "entity" });
    }
  }
  return variants;
}

function keywordWords(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^\p{L}\p{N}'-]+/u)
    .filter((word) => word.length >= 3 && !STOP_WORDS.has(word));
}

function keywordVariants(query: string, originalLower: string): PlanVariant[] {
  const words = keywordWords(query);
  const variants: PlanVariant[] = [];
  if (words.length >= 2) {
    const phrase = words.join(" ");
    if (phrase !== originalLower) variants.push({ query: phrase, origin: "keyword" });
  }
  for (const word of words) variants.push({ query: word, origin: "keyword" });
  return variants;
}

function resolveCap(tier: EffortTier | number): number {
  if (typeof tier === "number") return Math.max(1, Math.floor(tier));
  return SHIPPED_EFFORT[tier]?.variants ?? SHIPPED_EFFORT.standard.variants;
}

// Trim, case-insensitively dedupe, keep the first origin, and slice to the cap.
function finalize(candidates: PlanVariant[], cap: number): { variants: PlanVariant[]; truncated: number } {
  const seen = new Set<string>();
  const deduped: PlanVariant[] = [];
  for (const candidate of candidates) {
    const text = candidate.query.trim();
    const key = text.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    deduped.push({ query: text, origin: candidate.origin });
  }
  const variants = deduped.slice(0, cap);
  return { variants, truncated: deduped.length - variants.length };
}

/**
 * REQ-020m: derive a capped, deterministic query plan. A non-empty
 * `subQuestions` replaces the derived variants in caller order; the original
 * query is not auto-added to a caller list.
 */
export function planQuery(
  query: string,
  tier: EffortTier | number = "standard",
  options: { suggestions?: string[]; subQuestions?: string[] } = {}
): QueryPlan {
  const original = query.trim();
  const shape = classifyShape(original);
  const entities = extractEntities(original, shape);
  const cap = resolveCap(tier);

  const caller = (options.subQuestions ?? []).map((value) => value.trim()).filter(Boolean);
  if (caller.length > 0) {
    const { variants, truncated } = finalize(
      caller.map((value) => ({ query: value, origin: "caller" as const })),
      cap
    );
    return { shape, original, entities, cap, truncated, variants };
  }

  const candidates: PlanVariant[] = [{ query: original, origin: "original" }];
  for (const variant of shapeVariants(shape, original)) candidates.push({ query: variant, origin: shape });
  candidates.push(...entityVariants(entities));
  for (const suggestion of options.suggestions ?? []) {
    if (suggestion.trim()) candidates.push({ query: suggestion, origin: "suggestion" });
  }
  candidates.push(...keywordVariants(original, original.toLowerCase()));

  const { variants, truncated } = finalize(candidates, cap);
  return { shape, original, entities, cap, truncated, variants };
}
