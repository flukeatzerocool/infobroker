// @implements REQ-026f REQ-026h REQ-026j
// span.ts — pure helpers locating the sentence in a source snippet that
// supports a claim (REQ-026h) and judging whether that sentence entails the
// claim (REQ-026j). Offsets index the original snippet string, so
// `text.slice(span.start, span.end) === span.text` always holds. No network,
// no clock: the same snippet and claim always produce the same span and label.

export interface SupportSpan {
  /** Offset of the span's first character in the source text. */
  start: number;
  /** Offset one past the span's last character in the source text. */
  end: number;
  /** The supporting text, capped at MAX_SPAN_TEXT characters. */
  text: string;
}

/** Minimum share of the claim's content words a sentence must contain. */
export const SPAN_MIN_OVERLAP = 0.34;

/** Cap on the returned span text; offsets still index the original string. */
export const MAX_SPAN_TEXT = 200;

/** The deterministic support verdict carried beside a span (REQ-026j). */
export type SupportVerdict = "entails" | "insufficient" | "contradicts";

const NEGATION_RE = /\b(not|no|never|none|without|cannot|can't|won't|doesn't|don't|isn't|aren't|wasn't|weren't|nor|neither|false|denies|denied|refutes|refuted|debunked|debunks|rises?|increases?|reduces?|reduction|growth|decline|higher|lower|more|less|benefit|harm|safe|unsafe|effective|ineffective|positive|negative|supports?|contradicts?|causes?|prevents?)\b/g;

// Directional/antonym pairs. Embeddings place a claim and its opposite close
// together (they share topic), so agreement clustering alone would merge them
// into one cluster and silently drop the `contested` verdict. Explicit
// polarity, antonym, and value checks keep contradiction visible (REQ-026f).
const OPPOSITE_PAIRS: Array<[string, string]> = [
  ["increase", "decrease"], ["increases", "decreases"], ["increase", "reduce"],
  ["increases", "reduces"], ["rise", "fall"], ["rises", "falls"],
  ["higher", "lower"], ["high", "low"], ["more", "less"], ["grow", "shrink"],
  ["improve", "worsen"], ["improves", "worsens"], ["benefit", "harm"],
  ["beneficial", "harmful"], ["safe", "unsafe"], ["effective", "ineffective"],
  ["confirm", "refute"], ["confirms", "refutes"], ["supports", "contradicts"],
  ["cause", "prevent"], ["causes", "prevents"], ["good", "bad"],
  ["positive", "negative"], ["growth", "decline"], ["gain", "loss"],
];

export function negates(text: string): boolean {
  NEGATION_RE.lastIndex = 0;
  const matches = text.toLowerCase().match(NEGATION_RE) ?? [];
  return matches.length % 2 === 1;
}

export function numbersIn(text: string): Set<string> {
  return new Set((text.match(/\d+(?:\.\d+)?%?/g) ?? []).map((n) => n.replace(/\.0+$/, "")));
}

export function claimsConflict(a: string, b: string): boolean {
  if (negates(a) !== negates(b)) return true;

  const lowerA = a.toLowerCase();
  const lowerB = b.toLowerCase();
  for (const [x, y] of OPPOSITE_PAIRS) {
    if ((lowerA.includes(x) && lowerB.includes(y)) || (lowerA.includes(y) && lowerB.includes(x))) {
      return true;
    }
  }

  const na = numbersIn(a);
  const nb = numbersIn(b);
  if (na.size > 0 && nb.size > 0) {
    const shared = [...na].some((n) => nb.has(n));
    if (!shared) return true;
  }
  return false;
}

/**
 * Sentence-initial and common capitalized words are not named entities. The
 * list is deliberately small: it removes the words that open a sentence or a
 * attribution without hiding a genuine proper noun.
 */
const ENTITY_STOPLIST = new Set([
  "the", "a", "an", "this", "that", "these", "those", "it", "in", "on", "at",
  "for", "from", "by", "with", "as", "but", "and", "or", "if", "when", "while",
  "after", "before", "however", "new", "according", "reportedly", "sources",
  "officials", "critics",
]);

/** Capitalized tokens of length ≥2, lowercased, minus the common-word list. */
export function namedEntities(text: string): Set<string> {
  const entities = new Set<string>();
  for (const match of text.match(/\b[A-Z][A-Za-z0-9]*\b/g) ?? []) {
    const lower = match.toLowerCase();
    if (lower.length >= 2 && !ENTITY_STOPLIST.has(lower)) entities.add(lower);
  }
  return entities;
}

/**
 * REQ-026j: a located span entails the claim only when it does not contradict
 * it (numbers, polarity, antonyms) and the claim's named entities overlap the
 * span's. A missing span is `insufficient`, never `entails`.
 */
export function supportVerdict(span: SupportSpan | null, claim: string): SupportVerdict {
  if (span === null) return "insufficient";
  if (claimsConflict(span.text, claim)) return "contradicts";
  const claimEntities = namedEntities(claim);
  if (claimEntities.size > 0) {
    const spanEntities = namedEntities(span.text);
    let shared = false;
    for (const entity of claimEntities) {
      if (spanEntities.has(entity)) {
        shared = true;
        break;
      }
    }
    if (!shared) return "insufficient";
  }
  return "entails";
}

function contentTokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/\W+/)
      .filter((token) => token.length > 2)
  );
}

interface SentenceSlice {
  start: number;
  end: number;
  text: string;
}

const CLOSERS = new Set(['"', "'", ")", "]", "\u2019", "\u201d"]);

/**
 * A `.` between two digits is a decimal separator ("2.5"), never a sentence
 * end; `!` and `?` always terminate.
 */
function isTerminator(text: string, index: number): boolean {
  const char = text[index];
  if (char === "!" || char === "?") return true;
  if (char !== ".") return false;
  const prev = text[index - 1] ?? "";
  const next = text[index + 1] ?? "";
  return !(/\d/.test(prev) && /\d/.test(next));
}

/**
 * Split text into sentence slices while keeping offsets into the original
 * string. Trailing punctuation and closing quotes stay in the sentence;
 * surrounding whitespace does not. A `.` between two digits is a decimal
 * separator, not a sentence end, so "2.5 million" stays inside one slice.
 */
export function splitSentences(text: string): SentenceSlice[] {
  const slices: SentenceSlice[] = [];
  const push = (from: number, to: number): void => {
    const raw = text.slice(from, to);
    const trimmed = raw.trim();
    // A slice with no letters or digits is punctuation run-off ("..."), not a
    // sentence; the old terminator regex never produced one because it required
    // a non-terminator character before the punctuation.
    if (!/[\p{L}\p{N}]/u.test(trimmed)) return;
    const start = from + (raw.length - raw.trimStart().length);
    slices.push({ start, end: start + trimmed.length, text: trimmed });
  };

  let start = 0;
  let index = 0;
  while (index < text.length) {
    if (!isTerminator(text, index)) {
      index++;
      continue;
    }
    let end = index;
    while (end < text.length && isTerminator(text, end)) end++;
    while (end < text.length && CLOSERS.has(text[end]!)) end++;
    while (end < text.length && /\s/.test(text[end]!)) end++;
    push(start, end);
    start = end;
    index = end;
  }
  push(start, text.length);
  return slices;
}

/**
 * Locate the sentence that best supports `claim`. Returns null when no
 * sentence clears the overlap floor — callers omit the span rather than
 * inventing one.
 */
export function locateSupport(
  text: string,
  claim: string,
  minOverlap = SPAN_MIN_OVERLAP
): SupportSpan | null {
  const source = text ?? "";
  const target = claim ?? "";
  if (source.trim().length === 0 || target.trim().length === 0) return null;

  const claimTokens = contentTokens(target);
  if (claimTokens.size === 0) return null;

  let best: { start: number; end: number; score: number } | null = null;
  for (const slice of splitSentences(source)) {
    const tokens = contentTokens(slice.text);
    if (tokens.size === 0) continue;
    let overlap = 0;
    for (const token of tokens) {
      if (claimTokens.has(token)) overlap++;
    }
    // Coverage of the claim by the sentence (not the reverse): a long source
    // sentence still counts when it carries the claim's content words.
    const score = overlap / claimTokens.size;
    if (best === null || score > best.score) {
      best = { start: slice.start, end: slice.end, score };
    }
  }

  if (best === null || best.score < minOverlap) return null;

  const raw = source.slice(best.start, best.end);
  const clipped = raw.length > MAX_SPAN_TEXT ? raw.slice(0, MAX_SPAN_TEXT) : raw;
  return { start: best.start, end: best.start + clipped.length, text: clipped };
}
