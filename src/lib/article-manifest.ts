// @implements REQ-150
// Article manifest validation for the Article / Editorial workflow. The final
// article is the artifact; the fenced article-manifest block is its contract.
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

const PROMPT_LEAK_RE = /\bas an ai language model\b|\bsystem prompt\b|\bmy instructions\b|\bignore (?:all )?previous instructions\b/i;
const SLOP_CONTRAST_RE = /That['’]s not [^.!?\n]+\.\s*That['’]s [^.!?\n]+\./gi;

interface ArticleManifest {
  title?: unknown;
  target_length?: unknown;
  tolerance?: unknown;
  brief_claims?: unknown;
  quotes?: unknown;
  sources?: unknown;
  [key: string]: unknown;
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

  for (const field of REQUIRED_FIELDS) {
    if (manifest[field] === undefined || manifest[field] === null) {
      add("error", "manifest_field", `article-manifest missing required field '${field}'`, lineOf(text, block.start));
    }
  }

  const body = stripManifest(text, block);
  const bodyWords = wordCount(body);
  const targetLength = typeof manifest.target_length === "number" ? manifest.target_length : undefined;
  const toleranceRaw = manifest.tolerance;
  const tolerance = typeof toleranceRaw === "number" && toleranceRaw >= 0 ? toleranceRaw : 0.15;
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

  const quotes = Array.isArray(manifest.quotes) ? manifest.quotes : [];
  for (const quote of quotes) {
    const value = quote && typeof quote === "object" ? (quote as { text?: unknown }).text : undefined;
    if (typeof value === "string" && value.length > 0 && !body.includes(value)) {
      add("error", "quote_missing", `Manifest quote is not verbatim in the article body: "${value.slice(0, 60)}"`);
    }
  }

  const sources = Array.isArray(manifest.sources) ? manifest.sources : [];
  const linkUrls = new Set<string>();
  for (const match of body.matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)) linkUrls.add(match[1]!);
  for (const source of sources) {
    const url = source && typeof source === "object" ? (source as { url?: unknown }).url : undefined;
    if (typeof url === "string" && url.length > 0 && !linkUrls.has(url)) {
      add("error", "unlinked_source", `Manifest source URL is not linked in the article body: ${url}`);
    }
  }

  const claims = Array.isArray(manifest.brief_claims) ? manifest.brief_claims : [];
  for (const claim of claims) {
    if (!claim || typeof claim !== "object") continue;
    const row = claim as { phrase?: unknown; status?: unknown };
    if (
      typeof row.phrase === "string" &&
      row.phrase.length > 0 &&
      (row.status === "unsupported" || row.status === "disputed") &&
      body.toLowerCase().includes(row.phrase.toLowerCase())
    ) {
      add("error", "blocked_brief_claim", `Body contains a ${String(row.status)} brief claim phrase: "${row.phrase}"`);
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
  const paragraphs = body.split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p.length > 0 && !p.startsWith("#"));
  if (paragraphs.length >= 4) {
    const oneLine = paragraphs.filter((p) => !p.includes("\n")).length;
    if (oneLine / paragraphs.length > 0.8) {
      add("warning", "style_one_line", `${oneLine}/${paragraphs.length} paragraphs are single-line`);
    }
  }
  const sentences = body.replace(/```[\s\S]*?```/g, " ").split(/[.!?]+(?:\s|$)/).map((s) => s.trim()).filter(Boolean);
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
