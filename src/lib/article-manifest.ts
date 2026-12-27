// @implements REQ-150
// Article manifest validation for the Article / Editorial workflow. The final
// article is the artifact; the fenced article-manifest block is its contract.
import { REPORT_AUDIENCES } from "./direction.js";

export type ArticleFindingLevel = "error" | "warning";

export interface ArticleFinding {
  level: ArticleFindingLevel;
  code: string;
  message: string;
  line?: number;
}

export interface ArticleValidation {
  ok: boolean;
  findings: ArticleFinding[];
}

const REQUIRED_FIELDS = [
  "title",
  "dek",
  "audience",
  "voice",
  "target_length",
  "language",
  "as_of",
  "brief_claims",
  "quotes",
  "sources",
] as const;

const SCALAR_FIELDS = ["title", "dek", "audience", "voice", "language", "as_of"] as const;
const CLAIM_STATUSES = new Set(["supported", "attributed", "disputed", "unsupported", "opinion"]);
const DATE_RE = /^[1-9]\d{3}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

const PROMPT_LEAK_RE = /\bas an ai language model\b|\bsystem prompt\b|\bmy instructions\b|\bignore (?:all )?previous instructions\b/i;
const SLOP_CONTRAST_RE = /That['’]s not [^.!?\n]+\.\s*That['’]s [^.!?\n]+\./gi;
const NEGATION_RE =
  /(?:\b(?:is|are) not|\bisn['’]t|\baren['’]t) (?:just |only |about )?[^.!?\n,;]{1,80}[,—-]\s*(?:it['’]s|it is|but)\b/gi;
const FILLER_PHRASES = [
  "it's worth noting",
  "in today's world",
  "at the end of the day",
  "needless to say",
  "it goes without saying",
];
const INTENSIFIERS = ["very", "really", "extremely", "incredibly", "truly"];

function styleProse(body: string): string {
  return body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^#{1,6}\s.*$/gm, "")
    .replace(/`[^`\n]*`/g, "")
    .replace(/\]\([^)\n]*\)/g, "]")
    .replace(/<\/?[^>\n]+>/g, "");
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface ArticleManifest {
  title?: unknown;
  target_length?: unknown;
  tolerance?: unknown;
  brief_claims?: unknown;
  quotes?: unknown;
  sources?: unknown;
  [key: string]: unknown;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const [y, mo, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, mo! - 1, d!));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo! - 1 && dt.getUTCDate() === d;
}

function isHttpUrl(u: string): boolean {
  try {
    const p = new URL(u);
    return (p.protocol === "http:" || p.protocol === "https:") && p.hostname.length > 0;
  } catch {
    return false;
  }
}

function lineOf(text: string, offset: number): number {
  return text.slice(0, offset).split("\n").length;
}

function fenceBlock(text: string): { body: string; start: number; end: number } | null {
  const match = /```article-manifest\s*\n([\s\S]*?)```/.exec(text);
  if (!match) return null;
  return { body: match[1] ?? "", start: match.index, end: match.index + match[0].length };
}

function stripManifest(text: string, block: { start: number; end: number }): string {
  return text.slice(0, block.start) + text.slice(block.end);
}

function wordCount(text: string): number {
  return (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
}

export function validateArticle(text: string): ArticleValidation {
  const findings: ArticleFinding[] = [];
  const add = (level: ArticleFindingLevel, code: string, message: string, line?: number) =>
    findings.push({ level, code, message, ...(line !== undefined ? { line } : {}) });

  const block = fenceBlock(text);
  if (!block) {
    add("error", "missing_manifest", "Missing fenced article-manifest block");
    return { ok: false, findings };
  }
  const firstHeading = text.search(/^#{1,6}\s/m);
  if (firstHeading !== -1 && block.start > firstHeading) {
    add("error", "manifest_placement", "article-manifest block must appear before the first section heading", lineOf(text, block.start));
  }

  let manifest: ArticleManifest;
  try {
    const parsed = JSON.parse(block.body) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    manifest = parsed as ArticleManifest;
  } catch {
    add("error", "manifest_json", "article-manifest is not valid JSON", lineOf(text, block.start));
    return { ok: false, findings };
  }
  const manifestLine = lineOf(text, block.start);

  for (const field of REQUIRED_FIELDS) {
    if (manifest[field] === undefined || manifest[field] === null) {
      add("error", "manifest_field", `article-manifest missing required field '${field}'`, manifestLine);
    }
  }

  // Scalar string fields: types checked only for present non-null fields.
  for (const field of SCALAR_FIELDS) {
    const value = manifest[field];
    if (value === undefined || value === null) continue;
    if (!isNonEmptyString(value)) {
      add("error", "manifest_type", `article-manifest field '${field}' must be a non-empty string`, manifestLine);
      continue;
    }
    if (field === "as_of" && !isValidDate(value)) {
      add("error", "manifest_date", `article-manifest field 'as_of' is not a valid YYYY-MM-DD date: ${value}`, manifestLine);
    }
    if (field === "audience" && !(REPORT_AUDIENCES as readonly string[]).includes(value)) {
      add("error", "audience_unknown", `article-manifest audience is not in the shared audience list: ${value}`, manifestLine);
    }
  }

  // target_length: finite number > 0.
  let targetLength: number | undefined;
  if (manifest.target_length !== undefined && manifest.target_length !== null) {
    if (typeof manifest.target_length === "number" && Number.isFinite(manifest.target_length) && manifest.target_length > 0) {
      targetLength = manifest.target_length;
    } else {
      add("error", "manifest_type", "article-manifest field 'target_length' must be a finite number greater than zero", manifestLine);
    }
  }

  // tolerance: absent/null or finite number in [0,1]; invalid falls back to 0.15.
  let tolerance = 0.15;
  if (manifest.tolerance !== undefined && manifest.tolerance !== null) {
    if (
      typeof manifest.tolerance === "number" &&
      Number.isFinite(manifest.tolerance) &&
      manifest.tolerance >= 0 &&
      manifest.tolerance <= 1
    ) {
      tolerance = manifest.tolerance;
    } else {
      add("error", "manifest_type", "article-manifest field 'tolerance' must be absent/null or a finite number in [0,1]", manifestLine);
    }
  }

  const body = stripManifest(text, block);
  // Article word count counts body prose words with headings, code, and link
  // URLs excluded (D-229); sentence statistics use the same cleaned prose.
  const prose = styleProse(body);
  const bodyWords = wordCount(prose);
  if (targetLength !== undefined) {
    const low = targetLength * (1 - tolerance);
    const high = targetLength * (1 + tolerance);
    if (bodyWords < low || bodyWords > high) {
      add(
        "error",
        "word_count",
        `Article is ${bodyWords} words; target ${targetLength} ±${Math.round(tolerance * 100)}% allows ${Math.floor(low)}–${Math.ceil(high)}`,
      );
    }
  }

  if (PROMPT_LEAK_RE.test(body)) {
    add("error", "prompt_leak", "Article body leaks prompt or instruction text");
  }

  // Collection shape checks.
  let claims: unknown[] | null = null;
  if (manifest.brief_claims !== undefined && manifest.brief_claims !== null) {
    if (Array.isArray(manifest.brief_claims)) claims = manifest.brief_claims;
    else add("error", "manifest_type", "article-manifest field 'brief_claims' must be an array", manifestLine);
  }
  let quotes: unknown[] | null = null;
  if (manifest.quotes !== undefined && manifest.quotes !== null) {
    if (Array.isArray(manifest.quotes)) quotes = manifest.quotes;
    else add("error", "manifest_type", "article-manifest field 'quotes' must be an array", manifestLine);
  }
  let sources: unknown[] | null = null;
  if (manifest.sources !== undefined && manifest.sources !== null) {
    if (Array.isArray(manifest.sources)) sources = manifest.sources;
    else add("error", "manifest_type", "article-manifest field 'sources' must be an array", manifestLine);
  }

  // Sources: structural validation, then semantic checks only when collection is an array.
  const validSourceIds = new Set<string>();
  const linkUrls = new Set<string>();
  if (sources) {
    for (const source of sources) {
      if (isPlainObject(source) && isNonEmptyString(source.id)) validSourceIds.add(source.id);
    }
    for (const match of body.matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)) linkUrls.add(match[1]!);

    const seenSourceIds = new Set<string>();
    for (const source of sources) {
      const validShape = isPlainObject(source) && isNonEmptyString(source.id) && isNonEmptyString(source.url);
      if (!validShape) {
        add("error", "manifest_type", "article-manifest source entry must have non-empty string 'id' and 'url'", manifestLine);
      } else {
        const row = source as { id: string; url: string };
        if (!isHttpUrl(row.url)) {
          add("error", "source_invalid", `Manifest source URL is not absolute http(s): ${row.url}`, manifestLine);
        }
        if (seenSourceIds.has(row.id)) {
          add("error", "source_duplicate", `Duplicate manifest source id: ${row.id}`, manifestLine);
        }
        seenSourceIds.add(row.id);
      }
      // unlinked_source retains its own rule and may co-emit with structural errors.
      if (isPlainObject(source) && isNonEmptyString(source.url) && !linkUrls.has(source.url)) {
        add("error", "unlinked_source", `Manifest source URL is not linked in the article body: ${source.url}`, manifestLine);
      }
    }
  }

  // Quotes: structural validation, then semantic checks only when sources collection is an array.
  if (quotes) {
    for (const quote of quotes) {
      const row = isPlainObject(quote) ? quote : null;
      const textValue = row?.text;
      const sourceValue = row?.source;
      const validShape = isNonEmptyString(textValue) && isNonEmptyString(sourceValue);
      if (!validShape) {
        add("error", "manifest_type", "article-manifest quote entry must have non-empty string 'text' and 'source'", manifestLine);
      }
      if (isNonEmptyString(textValue) && !body.includes(textValue)) {
        add("error", "quote_missing", `Manifest quote is not verbatim in the article body: "${textValue.slice(0, 60)}"`);
      }
      if (sources && validShape && !validSourceIds.has(sourceValue)) {
        add("error", "quote_source", `Manifest quote source does not match a source id: ${sourceValue}`, manifestLine);
      }
    }
  }

  // Brief claims: structural validation, then status and blocked-phrase checks.
  if (claims) {
    for (const claim of claims) {
      const row = isPlainObject(claim) ? claim : null;
      const phrase = row?.phrase;
      const status = row?.status;
      const validShape = isNonEmptyString(phrase) && isNonEmptyString(status);
      if (!validShape) {
        add("error", "manifest_type", "article-manifest brief_claim entry must have non-empty string 'phrase' and 'status'", manifestLine);
        continue;
      }
      if (!CLAIM_STATUSES.has(status)) {
        add("error", "claim_status", `Manifest brief_claim status is not allowed: ${status}`, manifestLine);
      }
      if ((status === "unsupported" || status === "disputed") && body.toLowerCase().includes(phrase.toLowerCase())) {
        add("error", "blocked_brief_claim", `Body contains a ${status} brief claim phrase: "${phrase}"`, manifestLine);
      }
    }
  }

  // Basic Markdown link syntax: a closing bracket link with an unclosed target.
  for (const match of body.matchAll(/\[[^\]]*\]\([^)\n]*(?:\n|$)/g)) {
    add("warning", "markdown_link", "Markdown link appears unclosed", lineOf(text, block.end + match.index));
  }

  const contrast = (body.match(SLOP_CONTRAST_RE) ?? []).length;
  if (contrast >= 2) {
    add("warning", "style_contrast", `Repeated "That's not X. That's Y." construction appears ${contrast} times`);
  }
  const normalizedProse = prose.toLowerCase().replace(/’/g, "'");
  const negation = (normalizedProse.match(NEGATION_RE) ?? []).length;
  if (negation >= 2) {
    add("warning", "style_negation", `Negative-parallelism construction appears ${negation} times`);
  }
  let filler = 0;
  for (const phrase of FILLER_PHRASES) {
    const pattern = new RegExp(`\\b${escapeRegex(phrase).replace(/\s+/g, "\\s+")}\\b`, "g");
    filler += (normalizedProse.match(pattern) ?? []).length;
  }
  if (filler >= 2) {
    add("warning", "style_filler", `Filler phrase appears ${filler} times`);
  }
  let intensifier = 0;
  for (const word of INTENSIFIERS) {
    const pattern = new RegExp(`\\b${word}\\b`, "g");
    intensifier += (normalizedProse.match(pattern) ?? []).length;
  }
  if (intensifier >= 3) {
    add("warning", "style_intensifier", `Vague intensifier appears ${intensifier} times`);
  }
  const emdashCount = (prose.match(/—/g) ?? []).length + (prose.match(/--/g) ?? []).length;
  const proseWords = wordCount(prose);
  if (emdashCount >= 3 || (proseWords > 0 && emdashCount * 100 > proseWords)) {
    add("warning", "style_emdash", `Em-dash density: ${emdashCount} em-dashes in ${proseWords} words`);
  }
  const paragraphs = body.split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p.length > 0 && !p.startsWith("#"));
  if (paragraphs.length >= 4) {
    const oneLine = paragraphs.filter((p) => !p.includes("\n")).length;
    if (oneLine / paragraphs.length > 0.8) {
      add("warning", "style_one_line", `${oneLine}/${paragraphs.length} paragraphs are single-line`);
    }
  }
  const sentences = prose.split(/[.!?]+(?:\s|$)/).map((s) => s.trim()).filter(Boolean);
  const sentenceWords = sentences.map((s) => wordCount(s));
  if (sentenceWords.length > 0) {
    const avg = sentenceWords.reduce((a, b) => a + b, 0) / sentenceWords.length;
    const longest = Math.max(...sentenceWords);
    if (avg > 35 || longest > 70) {
      add("warning", "style_sentence_length", `Sentence lengths: average ${avg.toFixed(1)} words, longest ${longest}`);
    }
  }

  return { ok: !findings.some((f) => f.level === "error"), findings };
}
