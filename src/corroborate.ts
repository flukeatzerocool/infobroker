// @implements REQ-026 REQ-026a REQ-026b REQ-026c REQ-026d REQ-026e REQ-026g REQ-026h REQ-026k REQ-121 REQ-122 REQ-123
import type { SearchResult, CorroborationResult, CorroborationFinding, CorroborationSource } from "./types.js";
import { PROVIDERS, resolveProvider } from "./providers/index.js";
import {
  getConfig,
  getActiveProviders,
  getDispatchChain,
  providerUsable,
  providerUnusableReason,
} from "./config.js";
import { throttle, withProviderSlot } from "./rate-limiter.js";
import { checkQuota, consumeQuota } from "./quota.js";
import { retryWithBackoff } from "./retry.js";
import { inCooldown, markCircuitSuccess, claimProbe, releaseProbe } from "./cooldown.js";
import { recordProviderFailure } from "./provider-resilience.js";
import { recordProviderError, recordProviderSuccess } from "./provider-history.js";
import { isKbConfigured, kbSearchAsync, resolveCollectionScope } from "./kb.js";
import { pairwiseSimilarity } from "./embed.js";
import { assignSourceFamilies, familyCount } from "./source-family.js";
import {
  applyAuthorityWeight,
  capConfidence,
  DEFAULT_UNKNOWN_AUTHORITY,
  mergeAuthorityWeights,
  type AuthorityOptions,
  type CalibrationOptions,
  type ConfidenceDetail,
  type EvidenceOptions,
  type FamilyWeight,
} from "./calibration.js";
import { DEFAULT_NEWS_HALF_LIFE_HOURS, recencyMultiplierForAgeHours } from "./recency.js";
import { classifyTaskType } from "./task-type.js";
import { sha256Text, snapshotSource } from "./preservation.js";
import { USER_AGENT } from "./lib/html.js";
import { checkContent, disposition } from "./content-policy.js";
import { claimsConflict, locateSupport, supportVerdict, type SupportVerdict } from "./span.js";
import { readModality } from "./modality.js";
import { withTimeout } from "./lib/timeout.js";
import { judgeSupport } from "./support-judge.js";
import { capSnippet, compactMode } from "./verbosity.js";
import {
  AttemptSink,
  boundAttemptTrail,
  buildNoResultsMeta,
  classifyAttemptError,
  skipAttempt,
  type AttemptEntry,
} from "./diagnostic-contract.js";
import { getDomain } from "tldts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

function readVersion(): string {
  try {
    const pkgPath = join(fileURLToPath(import.meta.url), "..", "..", "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf-8"));
    return pkg.version ?? "unknown";
  } catch {
    return "unknown";
  }
}

const DEFAULT_FAMILY_SIMILARITY = 0.9;
const DEFAULT_SECONDARY_CAP = 0.7;
/** REQ-026e: default recall-source cap; `config.json` supplies the same value. */
const DEFAULT_MAX_KB_RECALL_SOURCES = 3;

type Searcher = (query: string, opts?: { max_results?: number; signal?: AbortSignal }) => Promise<SearchResult[]>;

export const SEARCHERS: Record<string, Searcher> = {};
for (const [slug, provider] of Object.entries(PROVIDERS)) {
  if (provider.search) {
    SEARCHERS[slug] = provider.search as Searcher;
  }
}

export function resolveSearcher(
  slug: string,
  searchers: Record<string, Searcher> = SEARCHERS
): Searcher | undefined {
  if (searchers[slug]) return searchers[slug];
  return resolveProvider(slug)?.search as Searcher | undefined;
}

// Wrap a searcher call in a per-provider timeout race, mirroring search_web's
// timeout guard (index.ts), so a slow provider cannot stall corroboration
// beyond its configured timeout. The shared helper clears the timer on a fast
// success (CR-13).
function timedSearch(
  searcher: Searcher,
  query: string,
  opts: { max_results?: number } | undefined,
  timeoutMs: number | undefined,
  signal?: AbortSignal,
  onTimeout?: () => void,
): () => Promise<SearchResult[]> {
  return () =>
    withTimeout(
      searcher(query, signal ? { ...opts, signal } : opts),
      timeoutMs,
      () => {
        onTimeout?.();
        return `Provider timed out after ${timeoutMs}ms`;
      },
    );
}

const STOPWORDS = new Set([
  "a", "an", "the", "and", "or", "but", "in", "on", "at", "to", "for", "of",
  "with", "by", "from", "is", "are", "was", "were", "be", "been", "being",
  "have", "has", "had", "do", "does", "did", "will", "would", "shall", "should",
  "may", "might", "must", "can", "could", "it", "its", "this", "that", "these",
  "those", "not", "no", "nor", "so", "if", "then", "than", "too", "very",
  "just", "about", "also", "up", "out", "all", "any", "both", "each", "few",
  "more", "most", "other", "some", "such", "only", "own", "same", "into",
  "over", "after", "before", "between", "under", "again", "above", "below",
  "here", "there", "when", "where", "why", "how", "which", "who", "whom",
  "what", "while", "during", "through", "new", "many", "well", "now", "get",
  "make", "made", "know", "take", "see", "use", "used", "like", "much",
  "really", "still", "back", "even", "way", "say", "said", "thing", "work",
]);

// REQ-026: a verification is about the caller's proposition, not about the
// titles of whatever pages a search returns. Split the query into up to five
// atomic claims so each finding is seeded from a claim.
export function extractClaims(query: string): string[] {
  const cleaned = query.replace(/\s+/g, " ").trim();
  if (!cleaned) return [];
  const parts = cleaned
    .split(/(?<=[.!?;])\s+|\s+(?:and|but|while|whereas)\s+/i)
    .map((p) => p.trim().replace(/[.!?;]+$/, ""))
    .filter((p) => p.length > 0);
  const claims = parts.length > 0 ? parts : [cleaned];
  return claims.slice(0, 5);
}

export function extractTopic(title: string): string {
  const cleaned = title.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/);
  const keywords = cleaned.filter((w) => w.length > 2 && !STOPWORDS.has(w));
  return keywords.slice(0, 4).join(" ") || title.slice(0, 50).toLowerCase();
}

// REQ-026b: overlap is judged on content tokens only. Short tokens and the
// shared stopword lexicon are not evidence of topical relation, so a snippet
// sharing only "the"/"was" with a claim is never attributed to it (F-R5-A-1).
export function jaccardSimilarity(a: string, b: string): number {
  const tokens = (s: string) => new Set(
    s.toLowerCase().split(/\W+/).filter((t) => t.length > 2 && !STOPWORDS.has(t))
  );
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let intersection = 0;
  for (const t of ta) {
    if (tb.has(t)) intersection++;
  }
  return intersection / (ta.size + tb.size - intersection);
}

/** REQ-026b: minimum share of the claim's content words a source must cover. */
export const CLAIM_MIN_COVERAGE = 0.34;

/** REQ-026j: minimum content words a supporting span must carry. */
export const MIN_SPAN_CONTENT_TOKENS = 3;

function contentTokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/\W+/)
      .filter((token) => token.length > 2 && !STOPWORDS.has(token)),
  );
}

/**
 * REQ-026b: coverage of a claim by a source — shared claim content words over
 * claim content words. Directional, not symmetric: a long source sentence that
 * carries the claim's words is not penalised the way Jaccard would be.
 */
export function claimCoverage(sourceText: string, claim: string): number {
  const claimTokens = contentTokens(claim);
  if (claimTokens.size === 0) return 0;
  const sourceTokens = contentTokens(sourceText);
  let shared = 0;
  for (const token of claimTokens) {
    if (sourceTokens.has(token)) shared++;
  }
  return shared / claimTokens.size;
}

/**
 * REQ-026f: every finding explains its verdict. The strings are part of the
 * response contract; tests assert them verbatim.
 */
export const VERDICT_REASON = {
  confirmed: "agreeing sources meet the confidence threshold",
  contested: "sources express conflicting propositions",
  noSource: "no attributed source",
  noSufficientEvidence: "no source provides sufficient supporting evidence",
  tooFewSources: "fewer than two agreeing sources",
  belowThreshold: "confidence below the confirmation threshold",
  kbOnly: "knowledge-base recall alone cannot confirm",
  nonConflictingSplit: "sources split without a conflicting proposition",
} as const;

/**
 * REQ-026f: the single reason predicate. Returns why a finding is or is not
 * confirmation-eligible, so the verdict and its explanation cannot diverge.
 */
export function confirmationReason(
  members: Source[],
  confidence: number,
  threshold: number,
): string {
  if (members.length < 2) return VERDICT_REASON.tooFewSources;
  if (confidence < threshold) return VERDICT_REASON.belowThreshold;
  if (!members.some((member) => member.retrieval_origin !== "knowledge_base")) {
    return VERDICT_REASON.kbOnly;
  }
  return VERDICT_REASON.confirmed;
}

/**
 * REQ-026 / REQ-026e: the single confirmation predicate. A finding is
 * confirmed only when its agreeing cluster holds at least two members, its
 * post-authority confidence meets the effective threshold, and at least one
 * member came from a live provider rather than knowledge-base recall alone.
 */
export function confirmationEligible(
  members: Source[],
  confidence: number,
  threshold: number,
): boolean {
  return confirmationReason(members, confidence, threshold) === VERDICT_REASON.confirmed;
}

type Source = CorroborationSource;

/**
 * REQ-109: stamp the retrieval time when a source is first attributed to a
 * claim. Callers may override it (tests, replays); otherwise it is "now".
 */
function attributeSource(
  r: SearchResult,
  retrievedAt?: () => string,
  supportClaim?: string,
): Source {
  const snippet = r.snippet || "";
  // `reconcileClaims` is also called directly by unit tests with no loaded
  // config; the marker override is optional, so a missing config is safe.
  const config = getConfig() as ReturnType<typeof getConfig> | undefined;
  const reading = readModality(snippet || r.title, config?.corroboration?.modality_markers);
  const span = supportClaim ? locateSupport(snippet, supportClaim) : null;
  // REQ-026j: a span too short to carry evidence cannot entail the claim.
  const shortSpan =
    span !== null && contentTokens(span.text).size < MIN_SPAN_CONTENT_TOKENS;
  const support = shortSpan ? "insufficient" : supportVerdict(span, supportClaim ?? "");
  return {
    title: r.title,
    url: r.url,
    snippet: r.snippet,
    claim: r.snippet || r.title,
    ...(span ? { span } : {}),
    support,
    modality: reading.modality,
    ...(reading.marker ? { modality_marker: reading.marker } : {}),
    source_type: r.source_type,
    ...(r.published_date ? { published_date: r.published_date } : {}),
    original_source: r.original_source,
    retrieved_at: retrievedAt ? retrievedAt() : new Date().toISOString(),
    source_family: r.source_family,
    provider: r.provider,
    content_sha256: r.content_sha256,
    ...(r.retrieval_origin ? { retrieval_origin: r.retrieval_origin } : {}),
  };
}

export function reconcileClaims(
  findings: Map<string, CorroborationFinding>,
  results: SearchResult[],
  similarityThreshold = 0.3,
  authorityWeights?: Record<string, number>,
  claimSeeded = false,
  retrievedAt?: () => string,
  familySimilarityThreshold = 0.9,
  calibration?: CalibrationOptions,
  confidenceThreshold = 0.5,
  /** REQ-026a/REQ-026k: authority and freshness context for this reconciliation. */
  evidenceOptions?: EvidenceOptions,
  contradictionMinWeight = 0.35,
): void {
  for (const r of results) {
    if (!r.title) continue;

    // Claim-seeded mode (REQ-026): attribute each source to the closest
    // caller claim instead of turning the page title into a finding.
    if (claimSeeded) {
      const text = `${r.title} ${r.snippet}`;
      let best: CorroborationFinding | undefined;
      let bestScore = -1;
      for (const finding of findings.values()) {
        const score = claimCoverage(text, finding.claim ?? finding.topic);
        if (score > bestScore) {
          bestScore = score;
          best = finding;
        }
      }
      // REQ-026b: a source joins a finding only when it covers at least
      // CLAIM_MIN_COVERAGE of that claim's content words. The old lone-claim
      // exception attributed every result to the only finding, so an unrelated
      // page looked like support (CR-2); a one-word coincidence was enough.
      if (!best || bestScore < CLAIM_MIN_COVERAGE) continue;
      const existingSource = best.sources.find((s) => s.url === r.url);
      if (!existingSource) {
        best.sources.push(attributeSource(r, retrievedAt, best.claim));
      } else if (r.retrieval_origin !== "knowledge_base" && existingSource.retrieval_origin === "knowledge_base") {
        // D3: the URL was retrieved live in this run, so the recall marker no
        // longer describes how the source was obtained.
        delete existingSource.retrieval_origin;
      }
      continue;
    }

    const topicKey = extractTopic(r.title);
    if (!topicKey) continue;

    const existing = findings.get(topicKey);
    if (!existing) {
      findings.set(topicKey, {
        topic: r.title,
        claim: r.snippet,
        confidence: 0.3,
        verdict: "unverified",
        verdict_reason: "pending reconciliation",
        sources: [attributeSource(r, retrievedAt, r.snippet)],
      });
    } else {
      const existingSource = existing.sources.find((s) => s.url === r.url);
      if (!existingSource) {
        existing.sources.push(attributeSource(r, retrievedAt, existing.claim));
      } else if (r.retrieval_origin !== "knowledge_base" && existingSource.retrieval_origin === "knowledge_base") {
        delete existingSource.retrieval_origin;
      }
    }
  }

  const weightOfSource = (source: Source): number => {
    if (!authorityWeights) return DEFAULT_UNKNOWN_AUTHORITY;
    return resolveSourceAuthority(source, authorityWeights, evidenceOptions?.authority).weight;
  };
  const credibleContradiction = (source: Source): boolean =>
    weightOfSource(source) >= contradictionMinWeight;

  for (const [, finding] of findings) {
    const sources = finding.sources;
    // REQ-026j: a span judged insufficient cannot corroborate the claim. A
    // contradicting span is still evidence of disagreement, so only
    // `insufficient` is excluded from the agreeing evidence set.
    const evidence = sources.filter((source) => source.support !== "insufficient");
    if (evidence.length > 0) {
      const families = assignSourceFamilies(evidence, familySimilarityThreshold);
      evidence.forEach((source, i) => {
        source.source_family = families[i];
      });
      finding.family_count = familyCount(families);
    } else {
      finding.family_count = 0;
    }
    if (evidence.length < 2) {
      // REQ-026a: the weighted path includes a lone source, and the ladder's
      // row 0 (no sources) is 0.0, not the 0.3 single-source rung. The detail
      // path applies the unknown weight to an untyped or unrecognized source.
      const detail = computeConfidenceDetail(evidence, authorityWeights, evidenceOptions);
      finding.confidence = capConfidence(detail.confidence, evidence, calibration);
      recordDetail(finding, detail);
      // REQ-026f: a source whose snippet conflicts with the claim is surfaced
      // even when its span could not be located, so an opposite claim is never
      // quietly reduced to a lone unverified source.
      if (sources.length >= 2) {
        const conflicting = sources.filter((source) =>
          credibleContradiction(source) &&
          claimsConflict(source.snippet || source.claim || source.title, finding.claim ?? finding.topic),
        );
        if (conflicting.length > 0) {
          finding.verdict = "contested";
          finding.verdict_reason = VERDICT_REASON.contested;
          finding.perspectives = [
            finding.claim ?? finding.topic,
            ...conflicting.map((source) => source.snippet || source.claim || source.title),
          ];
          continue;
        }
      }
      finding.verdict = "unverified";
      finding.verdict_reason =
        sources.length === 0
          ? VERDICT_REASON.noSource
          : evidence.length === 0
            ? VERDICT_REASON.noSufficientEvidence
            : VERDICT_REASON.tooFewSources;
      continue;
    }

    interface Cluster { members: Source[]; representative: string; repIndex: number }
    const clusters: Cluster[] = [];
    const snippets = evidence.map((s) => s.snippet || s.claim || s.title);
    const sim = pairwiseSimilarity(snippets, "lsa");

    for (let i = 0; i < evidence.length; i++) {
      const source = evidence[i];
      let placed = false;
      // REQ-026j: a contradicting source never joins an agreeing cluster.
      if (source.support !== "contradicts") {
        for (const cluster of clusters) {
          const similar = sim[i][cluster.repIndex] >= similarityThreshold;
          const conflict = claimsConflict(snippets[i], cluster.representative);
          if (similar && !conflict) {
            cluster.members.push(source);
            placed = true;
            break;
          }
        }
      }
      if (!placed) {
        clusters.push({ members: [source], representative: snippets[i], repIndex: i });
      }
    }

    clusters.sort((a, b) => b.members.length - a.members.length);
    const dominant = clusters[0];

    // REQ-026f/REQ-026j: a claim and its opposite can be semantically similar
    // (same topic) yet contradictory. A contradicting label, or any two
    // clusters expressing conflicting propositions, makes the finding
    // contested with perspectives — never confirmed.
    const clusterCredible = (cluster: Cluster): boolean =>
      cluster.members.some((member) => credibleContradiction(member));
    const crossClusterConflict =
      clusters.length > 1 &&
      (clusters.some((cluster) =>
        cluster.members.some((member) => member.support === "contradicts" && credibleContradiction(member))
      ) ||
        clusters.some((a, i) =>
          clusters.some(
            (b, j) =>
              j > i &&
              claimsConflict(a.representative, b.representative) &&
              clusterCredible(a) &&
              clusterCredible(b),
          )
        ));

    if (crossClusterConflict) {
      const detail = computeConfidenceDetail(dominant.members, authorityWeights, evidenceOptions);
      finding.confidence = capConfidence(Math.max(detail.confidence, 0.1), dominant.members, calibration);
      recordDetail(finding, detail);
      finding.verdict = "contested";
      finding.verdict_reason = VERDICT_REASON.contested;
      finding.perspectives = clusters.map((c) => c.representative);
    } else if (clusters.length === 1) {
      const detail = computeConfidenceDetail(dominant.members, authorityWeights, evidenceOptions);
      finding.confidence = capConfidence(detail.confidence, dominant.members, calibration);
      recordDetail(finding, detail);
      // REQ-026: the verdict follows the effective threshold, and REQ-026e
      // forbids confirming from knowledge-base recall alone (F-R5-A-2,
      // F-R5-D-1). A finding that misses either bar keeps its confidence.
      const reason = confirmationReason(dominant.members, finding.confidence, confidenceThreshold);
      finding.verdict = reason === VERDICT_REASON.confirmed ? "confirmed" : "unverified";
      finding.verdict_reason = reason;
    } else if (dominant.members.length >= 2) {
      const detail = computeConfidenceDetail(dominant.members, authorityWeights, evidenceOptions);
      finding.confidence = capConfidence(detail.confidence, dominant.members, calibration);
      recordDetail(finding, detail);
      // The explicit fallback keeps a non-conflicting finding out of
      // `contested`, which REQ-026f reserves for contradictory propositions.
      const reason = confirmationReason(dominant.members, finding.confidence, confidenceThreshold);
      finding.verdict = reason === VERDICT_REASON.confirmed ? "confirmed" : "unverified";
      finding.verdict_reason = reason;
    } else {
      const detail = computeConfidenceDetail(dominant.members, authorityWeights, evidenceOptions);
      finding.confidence = Math.max(
        capConfidence(detail.confidence, dominant.members, calibration),
        0.1
      );
      recordDetail(finding, detail);
      // REQ-026f: a split that does not express conflicting propositions is
      // unverified, not contested. `contested` is reserved for real conflict.
      finding.verdict = "unverified";
      finding.verdict_reason = VERDICT_REASON.nonConflictingSplit;
    }
  }
}

const MULTI_LABEL_TLDS = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk", "com.au", "net.au", "org.au",
  "co.nz", "co.jp", "com.br", "com.mx", "co.in", "com.cn", "com.sg",
]);

function registrableDomain(hostname: string): string {
  const domain = getDomain(hostname);
  if (domain) return domain;
  const labels = hostname.split(".").filter(Boolean);
  if (labels.length <= 2) return hostname;
  const lastTwo = labels.slice(-2).join(".");
  if (MULTI_LABEL_TLDS.has(lastTwo) && labels.length >= 3) {
    return labels.slice(-3).join(".");
  }
  return lastTwo;
}

const DAY_MS = 86_400_000;

/** REQ-121: a source's family, falling back to its registrable domain. */
function familyKey(source: Source): string {
  if (source.source_family) return source.source_family;
  try {
    return registrableDomain(new URL(source.url).hostname);
  } catch {
    return source.url;
  }
}

function independenceRung(count: number): number {
  if (count >= 5) return 1.0;
  if (count >= 3) return 0.9;
  if (count === 2) return 0.7;
  if (count === 1) return 0.3;
  return 0.0;
}

function roundTo(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function parsedMs(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * REQ-026a: resolve one source's authority weight. A domain override matches the
 * URL hostname on equality or a dot-suffix and the longest key wins. Otherwise a
 * recognized, non-`unknown` type takes its configured weight. A missing type or
 * a type absent from the table takes the explicit unknown weight and reports
 * `known: false`, so the family aggregation can keep that unknown weight.
 */
export function resolveSourceAuthority(
  source: { source_type?: string; url: string },
  weights: Record<string, number>,
  options?: AuthorityOptions,
): { weight: number; known: boolean } {
  let host = "";
  try {
    host = new URL(source.url).hostname.toLowerCase();
  } catch {
    host = "";
  }
  let bestKey: string | undefined;
  let bestValue: number | undefined;
  for (const [key, value] of Object.entries(options?.domainOverrides ?? {})) {
    const normalized = key.toLowerCase();
    if (!normalized) continue;
    if (host === normalized || host.endsWith(`.${normalized}`)) {
      if (bestKey === undefined || normalized.length > bestKey.length) {
        bestKey = normalized;
        bestValue = value;
      }
    }
  }
  if (bestKey !== undefined && bestValue !== undefined) {
    return { weight: bestValue, known: true };
  }
  const type = source.source_type;
  if (
    type !== undefined &&
    type !== "unknown" &&
    Object.prototype.hasOwnProperty.call(weights, type)
  ) {
    return { weight: weights[type] as number, known: true };
  }
  return {
    weight: options?.unknown ?? weights["unknown"] ?? DEFAULT_UNKNOWN_AUTHORITY,
    known: false,
  };
}

const RECENT_WINDOW_RE =
  /\b(?:today|tonight|current|currently|latest|breaking|this\s+(?:week|month|year)|last\s+(?:week|month|year)|past\s+(?:week|month|year)|as\s+of)\b/i;

/**
 * REQ-026k: whether a request is about the present rather than the past. The
 * tool has no recency parameter, so this is derived from the claim text.
 */
export function isRecencySensitive(query: string): boolean {
  return classifyTaskType(query) === "news" || RECENT_WINDOW_RE.test(query);
}

/**
 * REQ-026a / REQ-026k: compute a finding's confidence plus the detail behind it.
 * Families are grouped as the ladder always grouped them. A family holding any
 * unrecognized member takes the unknown weight rather than its members'
 * maximum. When the request is recency-sensitive, each family's weight is
 * multiplied by the smallest bounded freshness factor among its dated members.
 */
export function computeConfidenceDetail(
  sources: Source[],
  authorityWeights?: Record<string, number>,
  options?: EvidenceOptions,
): ConfidenceDetail {
  // REQ-121: count distinct source families, not distinct hosts. The map keeps
  // every member and its type so a family holding an unrecognized member can
  // take the unknown weight instead of the maximum of its members.
  const membersByFamily = new Map<string, Source[]>();
  for (const source of sources) {
    const family = familyKey(source);
    const members = membersByFamily.get(family);
    if (members) members.push(source);
    else membersByFamily.set(family, [source]);
  }

  const base = independenceRung(membersByFamily.size);
  if (!authorityWeights) {
    return { confidence: base, familyWeights: [], freshnessApplied: false, sourceAges: [] };
  }

  const authorityOptions = options?.authority;
  const freshness = options?.freshness;
  const referenceMs = parsedMs(freshness?.referenceTime);
  const freshnessOn = freshness?.recencySensitive === true && referenceMs !== undefined;
  const familyWeights: FamilyWeight[] = [];
  const sourceAges: ConfidenceDetail["sourceAges"] = [];

  for (const [family, members] of membersByFamily) {
    const resolved = members.map((member) =>
      resolveSourceAuthority(member, authorityWeights, authorityOptions),
    );
    const anyUnknown = resolved.some((entry) => !entry.known);
    let weight = anyUnknown
      ? authorityOptions?.unknown ?? authorityWeights["unknown"] ?? DEFAULT_UNKNOWN_AUTHORITY
      : Math.max(...resolved.map((entry) => entry.weight));

    if (freshnessOn) {
      let multiplier = 1;
      for (const member of members) {
        const published = parsedMs(member.published_date);
        if (published === undefined || referenceMs === undefined) continue;
        const ageDays = Math.max(0, (referenceMs - published) / DAY_MS);
        const memberMultiplier = recencyMultiplierForAgeHours(ageDays * 24, freshness.halfLifeHours);
        multiplier = Math.min(multiplier, memberMultiplier);
        sourceAges.push({
          url: member.url,
          ageDays: roundTo(ageDays, 2),
          multiplier: roundTo(memberMultiplier, 4),
        });
      }
      weight *= multiplier;
    }

    familyWeights.push({ family, weight });
  }

  return {
    confidence: Math.min(1, applyAuthorityWeight(base, familyWeights.map((entry) => entry.weight))),
    familyWeights,
    freshnessApplied: freshnessOn,
    sourceAges,
  };
}

export function computeConfidence(
  sources: Source[],
  authorityWeights?: Record<string, number>,
  options?: EvidenceOptions,
): number {
  return computeConfidenceDetail(sources, authorityWeights, options).confidence;
}

/**
 * REQ-026a/REQ-026k: copy the computed detail onto a finding. Family weights are
 * reported at four decimal places; a dated source carries its age and applied
 * freshness multiplier.
 */
function recordDetail(finding: CorroborationFinding, detail: ConfidenceDetail): void {
  if (detail.familyWeights.length > 0) {
    const weights: Record<string, number> = {};
    for (const entry of detail.familyWeights) {
      weights[entry.family] = roundTo(entry.weight, 4);
    }
    finding.authority_weights = weights;
  }
  finding.freshness_applied = detail.freshnessApplied;
  for (const age of detail.sourceAges) {
    const source = finding.sources.find((candidate) => candidate.url === age.url);
    if (source) {
      source.source_age_days = age.ageDays;
      source.freshness_multiplier = age.multiplier;
    }
  }
}

function getGaps(
  findings: Map<string, CorroborationFinding>,
  threshold: number
): string[] {
  return [...findings.entries()]
    .filter(([, f]) => f.confidence < threshold)
    .map(([topic]) => topic);
}

/**
 * REQ-132: analysis-stage projection. Every judgment states the alternatives it
 * weighed and the gaps that limit it, with an explicit empty array when there
 * are none, so a caller can tell "none found" from "not reported". `likelihood`
 * is deliberately absent: REQ-115 keeps it a report-manifest field, distinct
 * from the confidence in this judgment.
 */
export function annotateAnalysis(
  findings: CorroborationFinding[],
  confidenceThreshold: number
): CorroborationFinding[] {
  return findings.map((finding) => {
    const gaps: string[] = [];
    if (finding.sources.length === 0) gaps.push("no attributed source");
    if ((finding.family_count ?? 0) < 2) gaps.push("fewer than two independent source families");
    if (finding.confidence < confidenceThreshold) {
      gaps.push("confidence below the confirmation threshold");
    }
    const alternatives = finding.verdict === "contested" ? [...(finding.perspectives ?? [])] : [];
    return { ...finding, alternatives, gaps };
  });
}

function deriveRefinedQuery(topic: string, originalQuery: string): string {
  const words = topic.split(/\s+/).filter((w) => w.length > 3);
  const keywords = words.slice(0, 4).join(" ");
  return keywords ? `${originalQuery} ${keywords}` : `${originalQuery} ${topic.slice(0, 50)}`;
}

function buildAgreementMap(
  findings: CorroborationFinding[],
  threshold: number
): { green: string[]; yellow: string[]; red: string[] } {
  const map: { green: string[]; yellow: string[]; red: string[] } = {
    green: [],
    yellow: [],
    red: [],
  };

  for (const f of findings) {
    if (f.confidence >= threshold) {
      map.green.push(f.topic);
    } else if (f.confidence >= 0.5) {
      map.yellow.push(f.topic);
    } else {
      map.red.push(f.topic);
    }
  }

  return map;
}

// One predicate with getDispatchChain and the citation chain (REQ-011,
// REQ-015, REQ-104): a provider is operational only when it is enabled and has
// a usable credential, so corroborate never spends calls on a backend that
// cannot authenticate this session.
export function providerOperational(
  slug: string,
  config: ReturnType<typeof getConfig>,
): boolean {
  return providerUsable(slug, config);
}

/**
 * Raised when a caller names providers and none of them is usable. REQ-015
 * removes a disabled provider from every selection path, and REQ-104 treats an
 * exhausted credential pool as unavailable; with an empty pool there is nothing
 * to verify, so the tool reports invalid input instead of an empty success.
 */
export class UnusableProviderError extends Error {
  readonly slugs: string[];
  constructor(slugs: string[]) {
    super(`No usable provider in the requested list: ${slugs.join(", ")}`);
    this.name = "UnusableProviderError";
    this.slugs = slugs;
  }
}

// Apply the user's priority intent to the corroboration pool without the
// fallback_depth slice that governs search_web's sequential chain — the
// corroboration pool must stay broad for cross-referencing. REQ-026i: the
// intent routes within the caller's list and never replaces it, so
// `privacy` intersects the pool with the privacy chain (a list that satisfies
// no intent is used unchanged), `quality` orders it by configured provider
// priority, and `speed` orders it by the caller-supplied recent average
// latency; providers with no recorded latency retain their pool position.
export function applyPriority(
  slugs: string[],
  priority: "speed" | "quality" | "privacy" | "free_only" | undefined,
  latency?: (slug: string) => number,
): string[] {
  if (priority === "privacy") {
    const privacyChain = new Set(getDispatchChain("privacy_critical"));
    const restricted = slugs.filter((slug) => privacyChain.has(slug));
    if (restricted.length > 0) return restricted;
  } else if (priority === "quality") {
    return orderFirstPassPool(slugs, getConfig());
  } else if (priority === "free_only") {
    const config = getConfig();
    const filtered = slugs.filter((slug) => {
      const p = config.providers[slug];
      return p && p.tier !== "keyed_http" && p.tier !== "self_hosted_http";
    });
    if (filtered.length > 0) return filtered;
  } else if (priority === "speed" && latency) {
    return [...slugs].sort((a, b) => {
      const la = latency(a);
      const lb = latency(b);
      if (la <= 0 && lb <= 0) return 0;
      if (la <= 0) return 1;
      if (lb <= 0) return -1;
      return la - lb;
    });
  }
  return slugs;
}

// Order the Phase-1 pool by config priority (higher = more authoritative),
// so the first-pass cap keeps the highest-authority sources (encyclopedia,
// academic, structured fact) and drops the tail (small-web scrapers, the
// content-fetch stub) when the cap bites. Stable sort: ties keep pool order.
function orderFirstPassPool(slugs: string[], config: ReturnType<typeof getConfig>): string[] {
  return [...slugs].sort((a, b) => {
    const pa = config.providers[a]?.priority ?? 0;
    const pb = config.providers[b]?.priority ?? 0;
    return pb - pa;
  });
}

function pickGapProvider(
  availableProviders: string[],
  config: ReturnType<typeof getConfig>,
  startIndex: number,
): string | null {
  // Prefer non-warned providers (parity with search_web's quota-warning
  // demotion): an exhausted provider is never returned; a warned provider is
  // returned only when no clean alternative remains.
  const warned: number[] = [];
  for (let offset = 0; offset < availableProviders.length; offset++) {
    const idx = (startIndex + offset) % availableProviders.length;
    const slug = availableProviders[idx];
    if (inCooldown(slug)) continue;
    const q = checkQuota(slug, config.providers[slug]?.rate_limit);
    if (q.exhausted) continue;
    const qIdx = availableProviders.indexOf(slug);
    if (q.warning) {
      warned.push(qIdx);
      continue;
    }
    return slug;
  }
  for (const qIdx of warned) {
    return availableProviders[qIdx];
  }
  return null;
}

export async function corroborate(
  query: string | string[],
  options: {
    max_iterations?: number;
    confidence_threshold?: number;
    providers?: string[];
    priority?: "speed" | "quality" | "privacy" | "free_only";
    latency?: (slug: string) => number;
    searchers?: Record<string, Searcher>;
    fetchSource?: (url: string) => Promise<string | null>;
    /** REQ-026c: bounds the shared preservation wave; internal, defaults to the
     * module budget. Exposed so a test can assert the bound without timers. */
    preservationBudgetMs?: number;
    /** REQ-026j: optional advisory support-label pass; injectable for tests. */
    supportJudge?: (spanText: string | null | undefined, claim: string) => Promise<SupportVerdict | null>;
  } = {}
): Promise<CorroborationResult> {
  const config = getConfig();
  // REQ-026g: a claim list is seeded verbatim; a query string keeps the
  // heuristic split (extractClaims) for back-compatibility.
  const isBatch = Array.isArray(query);
  const callerClaims: string[] = isBatch
    ? (query as string[]).map((claim) => claim.trim()).filter((claim) => claim.length > 0)
    : extractClaims(query as string);
  const maxIterations = Math.min(
    options.max_iterations ?? config.corroboration.max_iterations,
    10
  );
  const confidenceThreshold =
    options.confidence_threshold ?? config.corroboration.confidence_threshold;
  const maxCalls = config.corroboration.max_http_calls;
  const firstPassMaxResults = config.corroboration.first_pass_max_results;
  // REQ-026e: cached recall must not crowd out live evidence, so the projected
  // knowledge-base rows are capped before reconciliation.
  const maxKbRecallSources =
    config.corroboration.max_kb_recall_sources ?? DEFAULT_MAX_KB_RECALL_SOURCES;
  const firstPassMaxProviders = config.corroboration.first_pass_max_providers;
  const similarityThreshold = config.corroboration.similarity_threshold;
  const configuredMinWeight = config.corroboration.contradiction_min_weight;
  const contradictionMinWeight = typeof configuredMinWeight === "number" ? configuredMinWeight : 0.35;
  const authorityWeights = mergeAuthorityWeights(
    config.corroboration.authority,
    config.corroboration.authority_weights,
  );
  // REQ-026a/REQ-026k: authority options and derived recency sensitivity are
  // assembled once per call and carried to every reconciliation pass.
  const authorityOptions: AuthorityOptions = {
    unknown: config.corroboration.authority?.source_type?.unknown,
    domainOverrides: config.corroboration.authority?.domain_overrides,
  };
  const evidenceOptions: EvidenceOptions = {
    authority: authorityOptions,
    freshness: {
      recencySensitive: isRecencySensitive(callerClaims.join(" ")),
      referenceTime: new Date().toISOString(),
      halfLifeHours:
        config.ranking?.news_recency_half_life_hours ?? DEFAULT_NEWS_HALF_LIFE_HOURS,
    },
  };
  const kbRecall = config.corroboration.kb_recall !== false;
  const familySimilarityThreshold = config.corroboration.family_similarity_threshold ?? DEFAULT_FAMILY_SIMILARITY;
  const calibrationOptions: CalibrationOptions = {
    enabled: config.corroboration.calibration?.enabled !== false,
    secondaryOnlyCap: config.corroboration.calibration?.secondary_only_cap ?? DEFAULT_SECONDARY_CAP,
  };
  const searchers = options.searchers ?? SEARCHERS;
  const attemptSink = new AttemptSink();
  const withScope = (entry: AttemptEntry, query: string, claimIndex?: number): AttemptEntry => ({
    ...entry,
    query,
    ...(claimIndex !== undefined ? { claim_index: claimIndex } : {}),
  });

  if (callerClaims.length === 0) {
    return {
      findings: [],
      agreement_map: { green: [], yellow: [], red: [] },
      synthesis: "No claims were corroborated.",
      iteration_count: 0,
      providers_used: [],
      total_sources: 0,
      corroboration: "partial",
      attempts: [],
      ...buildNoResultsMeta({ empty: true, reason: "no_evidence" }),
      ...(isBatch ? { batch: true as const } : {}),
    };
  }

  // REQ-026: corroborate defaults to all active providers that expose a search
  // function — not merely the web_search-capable tier, so high-authority
  // knowledge providers (encyclopedia, academic, structured_fact) participate
  // and REQ-026a authority weighting applies to real sources. The Phase-1
  // broad pass is capped to first_pass_max_providers (highest priority first);
  // the remaining pool stays available for gap refinement.
  const requestedProviders = options.providers;
  let providerList: string[];
  if (requestedProviders) {
    providerList = [];
    for (const slug of requestedProviders) {
      if (providerOperational(slug, config)) {
        providerList.push(slug);
        continue;
      }
      const provider = config.providers[slug];
      const reason = !provider
        ? "unconfigured"
        : !provider.enabled
          ? "disabled"
          : (providerUnusableReason(slug, config) ?? "unauthenticated");
      attemptSink.record(skipAttempt(slug, "unusable", reason));
    }
  } else {
    providerList = getActiveProviders()
      .filter(([slug]) => providerOperational(slug, config))
      .map(([slug]) => slug);
  }
  // REQ-015/REQ-104: a caller-supplied list is subject to the same rule as the
  // default pool. When nothing survives, say so rather than reporting an empty
  // corroboration as if the providers had simply returned nothing.
  if (requestedProviders && providerList.length === 0) {
    throw new UnusableProviderError([...new Set(requestedProviders)]);
  }
  const pool = applyPriority(providerList, options.priority, options.latency);
  const availableProviders: string[] = [];
  for (const slug of pool) {
    if (inCooldown(slug)) {
      attemptSink.record(skipAttempt(slug, "cooldown"));
      continue;
    }
    if (resolveSearcher(slug, searchers)) {
      availableProviders.push(slug);
    } else {
      attemptSink.record(skipAttempt(slug, "unusable", "no_search"));
    }
  }

  if (availableProviders.length === 0) {
    return {
      findings: [],
      agreement_map: { green: [], yellow: [], red: [] },
      synthesis: "No claims were corroborated.",
      iteration_count: 0,
      providers_used: [],
      total_sources: 0,
      corroboration: "partial",
      attempts: boundAttemptTrail(attemptSink.entries()),
      ...buildNoResultsMeta({ empty: true, reason: "no_active_providers" }),
    };
  }

  const findings = new Map<string, CorroborationFinding>();
  let duplicateClaims = 0;

  // REQ-026 / REQ-026g: seed one finding per caller claim. A batch claim is
  // seeded verbatim (never split); a query string keeps the heuristic split.
  // External sources are attributed to these claims; page titles never become
  // findings in claim-seeded mode.
  for (const [index, claim] of callerClaims.entries()) {
    const existing = findings.get(claim);
    if (existing) {
      // REQ-026g: a collapsed duplicate reports every input index it covers,
      // not just the first occurrence.
      if (isBatch) existing.claim_indices = [...(existing.claim_indices ?? []), index];
      duplicateClaims++;
      continue;
    }
    findings.set(claim, {
      topic: claim.length > 90 ? `${claim.slice(0, 87)}...` : claim,
      claim,
      ...(isBatch ? { claim_index: index, claim_indices: [index] } : {}),
      confidence: 0.1,
      verdict: "unverified",
      verdict_reason: "pending reconciliation",
      sources: [],
    });
  }

  // REQ-026g: a collapsed claim is verified once; dispatching it per occurrence
  // would spend the shared budget on duplicate work.
  const distinctClaims = [...new Set(callerClaims)];

  // REQ-026e: prior KB findings participate as corroborating sources before
  // external search. KB recall is derivative (SR-001) and never blocks the
  // external pass when absent, below threshold, or on error. REQ-026g recalls
  // each batch claim separately (local store only, no HTTP).
  if (kbRecall && isKbConfigured()) {
    for (const claim of distinctClaims) {
      try {
        const recalled = (await kbSearchAsync(
          claim,
          firstPassMaxResults,
          resolveCollectionScope(undefined).filter
        ))
          .slice(0, maxKbRecallSources)
          .map((r) => ({
            title: r.title,
            url: r.source_url,
            snippet: r.snippet,
            source_type: r.source_type,
            // REQ-026d: carry the ingest provider through to the provenance
            // record. An empty provider stays absent rather than being reported
            // as a placeholder.
            provider: r.provider || undefined,
            retrieval_origin: "knowledge_base" as const,
          }));
        reconcileClaims(findings, recalled, similarityThreshold, authorityWeights, true, undefined, familySimilarityThreshold, calibrationOptions, confidenceThreshold, evidenceOptions, contradictionMinWeight);
      } catch {
        // KB unavailable for this claim — the external pass still runs.
      }
    }
  }
  let totalCalls = 0;
  // REQ-026g/CR-1: reserve a slot synchronously before dispatch so a failed
  // attempt still counts against max_http_calls and concurrent batches in one
  // wave cannot all pass a stale budget check.
  const tryReserveCall = (): boolean => {
    if (totalCalls >= maxCalls) return false;
    totalCalls++;
    return true;
  };
  let iteration = 0;
  const providersUsed = new Set<string>();
  const searchedQueries = new Set<string>();

  while (iteration < maxIterations && totalCalls < maxCalls) {
    const prevSourceCount = [...findings.values()].reduce((n, f) => n + f.sources.length, 0);

    if (iteration === 0) {
      // Phase 1 broad pass, capped to first_pass_max_providers (highest
      // priority first) and run in concurrency-limited batches. After each
      // batch, stop early once every finding clears the confidence bar, so
      // wall time tracks "time to pin the truth" rather than the slowest
      // provider. The remaining pool is left for gap refinement.
      const firstPassSlugs = orderFirstPassPool(availableProviders, config).slice(
        0,
        firstPassMaxProviders
      );
      const FIRST_PASS_CONCURRENCY = 4;
      // REQ-026g: a batch searches each distinct claim in order under one
      // shared HTTP-call budget. A late claim may end up unverified rather
      // than starving a sibling that was searched first.
      const firstPassQueries = isBatch ? distinctClaims : [query as string];
      const claimDone = new Array<boolean>(firstPassQueries.length).fill(false);
      for (let i = 0; i < firstPassSlugs.length; i += FIRST_PASS_CONCURRENCY) {
        if (totalCalls >= maxCalls) break;
        const batch = firstPassSlugs.slice(i, i + FIRST_PASS_CONCURRENCY);
        const pendingClaims = firstPassQueries
          .map((_, index) => index)
          .filter((index) => !claimDone[index]);
        if (pendingClaims.length === 0) break;

        // REQ-026g: claims within one provider wave run concurrently under the
        // shared atomic HTTP-call budget, then reconcile in caller order so
        // finding/attempt metadata stays deterministic.
        const wave = await Promise.all(
          pendingClaims.map(async (index) => {
            const passQuery = firstPassQueries[index]!;
            const claimIndex = isBatch ? callerClaims.indexOf(passQuery) : undefined;
            const outcomes = await Promise.all(
              batch.map(async (slug): Promise<{
                slug: string;
                results: SearchResult[] | null;
                entry: AttemptEntry | null;
              }> => {
                if (inCooldown(slug)) {
                  return { slug, results: null, entry: skipAttempt(slug, "cooldown") };
                }
                const probe = claimProbe(slug);
                if (!probe.allowed) {
                  return { slug, results: null, entry: skipAttempt(slug, "cooldown") };
                }
                const probeLeased = probe.leased;
                try {
                  const q = checkQuota(slug, config.providers[slug]?.rate_limit);
                  if (q.exhausted) {
                    return { slug, results: null, entry: skipAttempt(slug, "quota_exhausted") };
                  }
                  const searcher = resolveSearcher(slug, searchers);
                  if (!searcher) {
                    return { slug, results: null, entry: skipAttempt(slug, "unusable", "no_search") };
                  }
                  // Reserve before dispatch: the slot is spent even when the
                  // attempt throws, and the reservation is synchronous.
                  if (!tryReserveCall()) return { slug, results: null, entry: null };
                  const quota = consumeQuota(slug, config.providers[slug]?.rate_limit);
                  if (!quota.allowed) {
                    return { slug, results: null, entry: skipAttempt(slug, "quota_exhausted") };
                  }
                  const attemptStarted = Date.now();
                  try {
                  // REQ-030: each attempt is throttled, retries included.
                  const attemptSearch = async () => {
                    await throttle(slug);
                    const attemptController = new AbortController();
                    const signal = attemptController.signal;
                    return withProviderSlot(
                      slug,
                      () => timedSearch(searcher, passQuery, { max_results: firstPassMaxResults }, config.providers[slug]?.timeout, signal, () => attemptController.abort())(),
                      signal,
                    );
                  };
                  const results = await retryWithBackoff(attemptSearch, config.providers[slug]);
                  const elapsed = Date.now() - attemptStarted;
                  recordProviderSuccess(slug, Date.now(), elapsed);
                  markCircuitSuccess(slug);
                  return {
                    slug,
                    results,
                    entry: {
                      provider: slug,
                      outcome: results.length > 0 ? "ok" : "empty",
                      ms: elapsed,
                    },
                  };
                  } catch (e) {
                    recordProviderError(slug, e instanceof Error ? e.message : String(e));
                    recordProviderFailure(slug, e, config, { useDefaultPolicy: true });
                    return {
                      slug,
                      results: null,
                      entry: { ...classifyAttemptError(e, slug), ms: Date.now() - attemptStarted },
                    };
                  }
                } finally {
                  if (probeLeased) releaseProbe(slug);
                }
              }),
            );
            return { index, passQuery, claimIndex, outcomes };
          }),
        );

        for (const { index, passQuery, claimIndex, outcomes } of [...wave].sort((a, b) => a.index - b.index)) {
          for (const outcome of outcomes) {
            if (outcome.entry) attemptSink.record(withScope(outcome.entry, passQuery, claimIndex));
            if (outcome.results) {
              providersUsed.add(outcome.slug);
              reconcileClaims(findings, outcome.results, similarityThreshold, authorityWeights, true, undefined, familySimilarityThreshold, calibrationOptions, confidenceThreshold, evidenceOptions, contradictionMinWeight);
            }
          }
          const barMet =
            findings.size > 0 &&
            [...findings.values()].every((f) => f.confidence >= confidenceThreshold);
          if (barMet) claimDone[index] = true;
        }
      }
    } else {
      const gaps = getGaps(findings, confidenceThreshold);
      if (gaps.length === 0) break;

      // Phase 3 refinement: issue up to three gap queries concurrently within
      // the remaining HTTP-call budget, so the phase costs one round-trip
      // instead of one per gap. Provider rotation spreads the queries across
      // distinct backends.
      const gapTasks: Array<{ slug: string; refinedQuery: string }> = [];
      for (const gapTopic of gaps.slice(0, 3)) {
        if (totalCalls >= maxCalls) break;
        const refinedQuery = isBatch ? gapTopic : deriveRefinedQuery(gapTopic, query as string);
        if (searchedQueries.has(refinedQuery)) continue;
        searchedQueries.add(refinedQuery);

        const gapProvider = pickGapProvider(availableProviders, config, totalCalls);
        if (!gapProvider) continue;
        // Reserve after a provider is chosen so a skipped topic spends no slot.
        if (!tryReserveCall()) break;
        gapTasks.push({ slug: gapProvider, refinedQuery });
      }

      const settled = await Promise.allSettled(
        gapTasks.map(async ({ slug, refinedQuery }) => {
          if (inCooldown(slug)) {
            attemptSink.record(withScope(skipAttempt(slug, "cooldown"), refinedQuery));
            return null;
          }
          const probe = claimProbe(slug);
          if (!probe.allowed) {
            attemptSink.record(withScope(skipAttempt(slug, "cooldown"), refinedQuery));
            return null;
          }
          const probeLeased = probe.leased;
          try {
            const searcher = resolveSearcher(slug, searchers);
            if (!searcher) {
              attemptSink.record(withScope(skipAttempt(slug, "unusable", "no_search"), refinedQuery));
              return null;
            }
            const quota = consumeQuota(slug, config.providers[slug]?.rate_limit);
            if (!quota.allowed) {
              attemptSink.record(withScope(skipAttempt(slug, "quota_exhausted"), refinedQuery));
              return null;
            }
            const attemptStarted = Date.now();
            try {
            // REQ-030: each attempt is throttled, retries included.
            const attemptSearch = async () => {
              await throttle(slug);
              const attemptController = new AbortController();
              const signal = attemptController.signal;
              return withProviderSlot(
                slug,
                () => timedSearch(searcher, refinedQuery, { max_results: 3 }, config.providers[slug]?.timeout, signal, () => attemptController.abort())(),
                signal,
              );
            };
            const results = await retryWithBackoff(attemptSearch, config.providers[slug]);
            const elapsed = Date.now() - attemptStarted;
            recordProviderSuccess(slug, Date.now(), elapsed);
            markCircuitSuccess(slug);
            attemptSink.record(
              withScope(
                {
                  provider: slug,
                  outcome: results.length > 0 ? "ok" : "empty",
                  ms: elapsed,
                },
                refinedQuery,
              ),
            );
            return { slug, results };
            } catch (e) {
              recordProviderError(slug, e instanceof Error ? e.message : String(e));
              recordProviderFailure(slug, e, config, { useDefaultPolicy: true });
              attemptSink.record(
                withScope(
                  { ...classifyAttemptError(e, slug), ms: Date.now() - attemptStarted },
                  refinedQuery,
                ),
              );
              return null;
            }
          } finally {
            if (probeLeased) releaseProbe(slug);
          }
        })
      );

      for (const result of settled) {
        if (result.status === "fulfilled" && result.value) {
          const { slug, results } = result.value;
          providersUsed.add(slug);
          reconcileClaims(findings, results, similarityThreshold, authorityWeights, true, undefined, familySimilarityThreshold, calibrationOptions, confidenceThreshold, evidenceOptions, contradictionMinWeight);
        }
      }
    }

    const allConfirmed =
      findings.size > 0 &&
      [...findings.values()].every((f) => f.confidence >= confidenceThreshold);

    if (allConfirmed) break;

    const sourceCount = [...findings.values()].reduce((n, f) => n + f.sources.length, 0);
    if (iteration > 0 && sourceCount === prevSourceCount) break;

    iteration++;
  }

  // A finding without a source is not evidence. Single-query mode keeps the
  // seeded claims out of the response when no provider or KB result could be
  // attributed to them; a batch retains them as `unverified` so the caller
  // sees one row per claim (REQ-026g).
  const allFindings = [...findings.values()].sort((a, b) => {
    if (a.claim_index === undefined || b.claim_index === undefined) return 0;
    return a.claim_index - b.claim_index;
  });
  const findingsArray = allFindings.filter((f) => isBatch || f.sources.length > 0);

  const condensed = findingsArray.map((f) => {
    const perSourceTypes: Record<string, number> = {};
    const sliced = f.sources.slice(0, 3);
    for (const s of sliced) {
      const t = s.source_type ?? "unknown";
      perSourceTypes[t] = (perSourceTypes[t] ?? 0) + 1;
    }
    return {
      ...f,
      sources: sliced,
      source_types: perSourceTypes,
    };
  });

  // REQ-026j: the optional judge may refine the support label after the
  // deterministic pass. It is advisory only — confidence and verdict were
  // computed from the deterministic labels and are never recomputed here.
  if (options.supportJudge || config.corroboration.support_judge?.enabled) {
    const supportJudge =
      options.supportJudge ??
      ((spanText: string | null | undefined, claim: string) =>
        judgeSupport(spanText, claim, config.corroboration.support_judge));
    await refineSupportLabels(condensed, supportJudge);
  }

  // Only sourced findings participate in the agreement map: an unattributed
  // claim is a gap, not a red corroboration result.
  const agreementMap = buildAgreementMap(
    condensed.filter((f) => f.sources.length > 0),
    confidenceThreshold
  );
  // REQ-026c/REQ-122: preservation runs as one bounded wave. Archiving is the
  // only unbounded network cost on the response path, so both waves share one
  // abortable deadline and overlap each other; snapshot storage itself is a
  // local write and is never skipped by the deadline.
  await preserveCondensedSources(condensed, config, options.fetchSource, options.preservationBudgetMs);

  const synthesis = buildSynthesis(condensed);

  const sourceTypes: Record<string, number> = {};
  for (const f of condensed) {
    for (const s of f.sources) {
      const t = s.source_type ?? "unknown";
      sourceTypes[t] = (sourceTypes[t] ?? 0) + 1;
    }
  }

  const compact = compactMode(config);
  const configuredSnippetMax = config.output.snippet_max_chars;
  const snippetMax = typeof configuredSnippetMax === "number" ? configuredSnippetMax : 600;
  const shapedFindings = compact
    ? condensed.map((finding) => ({
        ...finding,
        sources: finding.sources.map((source) => {
          const { content_sha256, snapshot_tier, snapshot_basis, snapshot_url, snapshot_truncated, ...rest } = source;
          void content_sha256; void snapshot_tier; void snapshot_basis; void snapshot_url; void snapshot_truncated;
          return {
            ...rest,
            ...(typeof source.snippet === "string" ? { snippet: capSnippet(source.snippet, snippetMax) } : {}),
          };
        }),
      }))
    : condensed;
  const finalFindings = annotateAnalysis(shapedFindings, confidenceThreshold);
  return {
    findings: finalFindings,
    agreement_map: agreementMap,
    synthesis,
    iteration_count: iteration,
    providers_used: [...providersUsed],
    total_sources: condensed.reduce((sum, f) => sum + f.sources.length, 0),
    attempts: boundAttemptTrail(attemptSink.entries()),
    ...(finalFindings.length === 0
      ? buildNoResultsMeta({ empty: true, reason: "no_evidence" })
      : {}),
    ...(isBatch ? { batch: true as const, duplicate_claims: duplicateClaims } : {}),
    corroboration:
      condensed.length > 0 && condensed.every((f) => f.confidence >= confidenceThreshold)
        ? "complete"
        : "partial",
    ...(compact ? {} : {
      provenance: {
        tool: "infobroker",
        version: readVersion(),
        max_iterations: maxIterations,
        confidence_threshold: confidenceThreshold,
        source_types: sourceTypes,
        findings: condensed.map((f, index) => ({
          index,
          source_types: f.source_types,
        })),
        config_hash: sha256Text(JSON.stringify({
          corroboration: config.corroboration,
          preservation: config.preservation ?? {},
        })),
        sources: condensed.flatMap((f, findingIndex) =>
          f.sources.map((s) => ({
            finding_index: findingIndex,
            url: s.url,
            retrieved_at: s.retrieved_at,
            content_sha256: s.content_sha256,
            snapshot_tier: s.snapshot_tier,
            snapshot_basis: s.snapshot_basis,
            snapshot_url: s.snapshot_url,
            snapshot_truncated: s.snapshot_truncated,
            source_family: s.source_family,
            provider: s.provider,
          })),
        ),
      },
    }),
  };
}

async function snapshotCondensedSources(
  findings: CorroborationFinding[],
  preservation: ReturnType<typeof getConfig>["preservation"],
  fetchSource?: (url: string) => Promise<string | null>,
  signal?: AbortSignal,
): Promise<void> {
  const maxSources = Math.max(0, preservation?.max_sources_per_finding ?? 3);
  const maxBytes = Math.max(1, preservation?.max_bytes ?? 2_000_000);
  const tasks: Array<{ source: CorroborationSource }> = [];
  for (const finding of findings) {
    for (const source of finding.sources.slice(0, maxSources)) {
      if (!source.content_sha256 || !source.snapshot_tier) tasks.push({ source });
    }
  }
  let idx = 0;
  async function worker(): Promise<void> {
    while (idx < tasks.length) {
      const { source } = tasks[idx++];
      // REQ-122: store the snippet first — it is the text already in hand, so
      // coverage never depends on the network. The hash basis follows the text
      // actually stored, which starts as "snippet".
      const store = (text: string, basis: "document" | "snippet") => {
        const snap = snapshotSource({
          url: source.url,
          title: source.title || source.url,
          text,
          provider: source.provider,
          maxBytes,
          basis,
        });
        if (!snap) return;
        source.content_sha256 = snap.snapshot_sha256;
        source.snapshot_tier = snap.snapshot_tier;
        source.snapshot_basis = snap.hash_basis;
        source.snapshot_url = snap.snapshot_url;
        source.snapshot_truncated = snap.truncated;
      };

      // REQ-122: flagged content is never stored. Policy assessment runs on the
      // exact text that would be snapshotted. An assessment that does not
      // finish inside the budget is treated as a storage failure (REQ-122) and
      // leaves the source ungraded rather than storing text it never assessed.
      let policy: Awaited<ReturnType<typeof checkContent>> | null;
      try {
        policy = await raceAbort(checkContent(source.snippet, source.url), signal);
      } catch {
        policy = null;
      }
      if (!policy) continue;
      if (disposition(policy.flagged) !== "store") continue;
      store(source.snippet, "snippet");

      // Optional document upgrade: bounded by the wave deadline, and a failure
      // or timeout leaves the snippet snapshot in place.
      if (!fetchSource || signal?.aborted) continue;
      try {
        const fetched = await raceAbort(fetchSource(source.url), signal);
        if (!fetched || fetched.trim().length === 0) continue;
        const docPolicy = await raceAbort(checkContent(fetched, source.url), signal);
        if (disposition(docPolicy.flagged) !== "store") continue;
        store(fetched, "document");
      } catch {
        // Fetch or assessment failed or was bounded out — keep the snippet.
      }
    }
  }
  const workers = Array.from({ length: Math.min(4, tasks.length) }, worker);
  await Promise.allSettled(workers);
}

/** Reject as soon as the wave deadline fires, so no network await outlives it. */
function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new Error("preservation budget exceeded"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("preservation budget exceeded"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/**
 * REQ-026j: run the advisory judge over the condensed sources with at most four
 * requests in flight. A null or unknown reply leaves the deterministic label.
 */
async function refineSupportLabels(
  findings: CorroborationFinding[],
  judge: (spanText: string | null | undefined, claim: string) => Promise<SupportVerdict | null>,
): Promise<void> {
  const tasks: Array<{ source: CorroborationSource; claim: string }> = [];
  for (const finding of findings) {
    const claim = finding.claim ?? finding.topic;
    for (const source of finding.sources) {
      if (!source.span?.text) continue;
      // REQ-026j: a span below the evidence floor stays insufficient; an
      // advisory judge must not relabel it upward.
      if (contentTokens(source.span.text).size < MIN_SPAN_CONTENT_TOKENS) continue;
      tasks.push({ source, claim });
    }
  }
  let index = 0;
  async function worker(): Promise<void> {
    while (index < tasks.length) {
      const { source, claim } = tasks[index++];
      const label = await judge(source.span?.text, claim);
      if (label === "entails" || label === "insufficient" || label === "contradicts") {
        source.support = label;
      }
    }
  }
  await Promise.allSettled(Array.from({ length: Math.min(4, tasks.length) }, worker));
}

function buildSynthesis(findings: CorroborationFinding[]): string {
  if (findings.length === 0) return "No claims were corroborated.";

  const sentences: string[] = [];
  for (const f of findings) {
    if (f.verdict === "confirmed") {
      sentences.push(`${f.sources.length} independent source(s) confirm ${f.topic}: ${truncateClaim(f.claim)}`);
    } else if (f.verdict === "contested" && f.perspectives && f.perspectives.length >= 2) {
      sentences.push(`Sources disagree on ${f.topic}: ${truncateClaim(f.perspectives[0])} versus ${truncateClaim(f.perspectives[1])}`);
    } else {
      sentences.push(`Unverified: ${f.topic}.`);
    }
  }
  return sentences.join(" ");
}

function truncateClaim(text: string): string {
  const t = (text || "").trim();
  return t.length > 140 ? `${t.slice(0, 140)}…` : t;
}

const ARCHIVE_CONCURRENCY = 4;
const ARCHIVE_TIMEOUT_MS = 4000;
const ARCHIVE_TOTAL_BUDGET_MS = 2000;

async function archiveOne(url: string, waveSignal: AbortSignal): Promise<string | undefined> {
  // The per-request ceiling survives under the wave: whichever fires first
  // aborts the fetch, so a slow save cannot outlive the wave budget.
  const signal = AbortSignal.any([waveSignal, AbortSignal.timeout(ARCHIVE_TIMEOUT_MS)]);
  try {
    const resp = await fetch(`https://web.archive.org/save/${encodeURIComponent(url)}`, {
      method: "GET",
      redirect: "manual",
      signal,
      headers: { "User-Agent": USER_AGENT },
    });
    const loc = resp.headers.get("location");
    if (!loc) return undefined;
    return new URL(loc, "https://web.archive.org").toString();
  } catch {
    return undefined;
  }
}

async function archiveCondensedSources(
  findings: CorroborationFinding[],
  signal: AbortSignal,
): Promise<void> {
  const targets: Array<{ finding: CorroborationFinding; source: CorroborationFinding["sources"][number] }> = [];
  for (const f of findings) {
    for (const s of f.sources) {
      if (!s.archived_url && /^https?:\/\//i.test(s.url)) {
        targets.push({ finding: f, source: s });
      }
    }
  }

  // REQ-026c: bounded in time and concurrency. The shared wave signal aborts
  // in-flight saves at the deadline instead of only stopping new claims, so a
  // single 4 s save cannot outlive the budget.
  let idx = 0;
  async function worker(): Promise<void> {
    while (idx < targets.length && !signal.aborted) {
      const i = idx++;
      const { source } = targets[i];
      source.archived_url = await archiveOne(source.url, signal);
    }
  }

  const workers = Array.from({ length: Math.min(ARCHIVE_CONCURRENCY, targets.length) }, worker);
  await Promise.allSettled(workers);
}

/**
 * REQ-026c/REQ-122: run archiving and snapshotting as one wave under a single
 * abortable deadline. Archiving is network-bound; snapshot storage is a local
 * write, so only the network awaits inside the snapshot worker are bounded.
 */
async function preserveCondensedSources(
  findings: CorroborationFinding[],
  config: ReturnType<typeof getConfig>,
  fetchSource: ((url: string) => Promise<string | null>) | undefined,
  budgetMs = ARCHIVE_TOTAL_BUDGET_MS,
): Promise<void> {
  const preservation = config.preservation;
  const archiveEnabled = preservation?.enabled !== false && preservation?.archive !== false;
  const snapshotEnabled = preservation?.enabled !== false;
  if (!archiveEnabled && !snapshotEnabled) return;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, budgetMs));
  try {
    const waves: Array<Promise<void>> = [];
    if (archiveEnabled) waves.push(archiveCondensedSources(findings, controller.signal));
    if (snapshotEnabled) waves.push(snapshotCondensedSources(findings, preservation, fetchSource, controller.signal));
    await Promise.allSettled(waves);
  } finally {
    clearTimeout(timer);
  }
}