// @implements REQ-060b REQ-064
// Text-quality predicates shared by the knowledge-base ingest and search paths.
// A document that carries raw binary bytes must never be chunked, stored, or
// returned as if it were prose; the checks here are lexical so they run
// deterministically without a parser or network access.

/** PDF documents begin with this magic at the file head. */
const PDF_MAGIC = /%PDF-\d/;

/** Control characters other than tab, newline, and carriage return. */
function isControl(code: number): boolean {
  return (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f;
}

/**
 * REQ-060b/REQ-064: true when text looks like raw binary content rather than
 * prose. A PDF magic at the head is decisive; otherwise a control-character or
 * replacement-character density above the threshold marks the sample binary.
 */
export function isLikelyBinary(text: string): boolean {
  if (!text) return false;
  if (PDF_MAGIC.test(text.slice(0, 2048))) return true;

  // Bound the scan so a very large page cannot turn the check into a hot loop;
  // binary density is uniform enough that the head is representative.
  const sample = text.slice(0, 8192);
  let control = 0;
  let replacement = 0;
  for (const character of sample) {
    const code = character.codePointAt(0) ?? 0;
    if (code === 0xfffd) replacement++;
    else if (isControl(code)) control++;
  }
  const total = sample.length;
  return control / total >= 0.05 || replacement / total >= 0.1;
}

/**
 * REQ-021g: true when a renderer body is an error page rather than the
 * requested resource. The reader renderers surface the upstream status inside
 * the body ("Warning: Target URL returned error 404"), and a maintenance or
 * unavailable page can arrive with a 200. The head is inspected so a document
 * that merely discusses HTTP errors is not mistaken for one.
 */
export function isErrorPage(text: string): boolean {
  if (!text) return false;
  const head = text.slice(0, 2000);
  if (/\bTarget URL returned error \d{3}\b/i.test(head)) return true;
  if (/^\s*(?:#+\s*)?(?:error\s+)?5\d{2}\b[^\n]{0,80}\n?\s*(?:service unavailable|internal server error|bad gateway|gateway time-?out)/im.test(head)) {
    return true;
  }
  if (/^\s*(?:#+\s*)?service unavailable\s*$/im.test(head)) return true;
  return /\b(?:site|service|server) (?:is )?(?:down for|under) (?:scheduled )?maintenance\b/i.test(head);
}
