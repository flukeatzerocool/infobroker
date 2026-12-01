// @implements REQ-124
// Query-operator parsing for `search_web` (REQ-124). Operators are passed to
// providers that support them; a provider whose dialect does not cover an
// operator receives a query with that operator's syntax stripped, and the
// response reports the operator as ignored rather than pretending it applied.

export interface ParsedQuery {
  raw: string;
  normalized: string;
  sites: string[];
  filetypes: string[];
  phrases: string[];
  exclusions: string[];
  hasOperators: boolean;
}

export type OperatorKind = "site" | "filetype" | "phrase" | "exclusion";

// Per-provider operator support. A missing provider supports none. Marginalia
// is scoped to quoted title phrases; Mojeek has no `filetype:` filter. Wiby and
// Yep document no operators, so neither is listed.
const OPERATOR_CAPABLE: Record<string, ReadonlySet<OperatorKind>> = {
  duckduckgo: new Set<OperatorKind>(["site", "filetype", "phrase", "exclusion"]),
  mojeek: new Set<OperatorKind>(["site", "phrase", "exclusion"]),
  marginalia: new Set<OperatorKind>(["phrase"]),
  searxng: new Set<OperatorKind>(["site", "filetype", "phrase", "exclusion"]),
  // REQ-140: structured providers that translate a domain or file-type filter
  // into a native parameter still honor that operator.
  exa: new Set<OperatorKind>(["site"]),
  tavily: new Set<OperatorKind>(["site"]),
  github: new Set<OperatorKind>(["site", "filetype"]),
  gdelt: new Set<OperatorKind>(["site"]),
};

export function providerSupportsOperators(slug: string): boolean {
  return (OPERATOR_CAPABLE[slug]?.size ?? 0) > 0;
}

function supports(slug: string, kind: OperatorKind): boolean {
  return OPERATOR_CAPABLE[slug]?.has(kind) ?? false;
}

export function parseQuery(raw: string): ParsedQuery {
  const text = (raw ?? "").trim();
  const sites = [...text.matchAll(/\bsite:([^\s]+)/gi)].map((m) => m[1]!);
  const filetypes = [...text.matchAll(/\bfiletype:([^\s]+)/gi)].map((m) => m[1]!);
  const phrases = [...text.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
  const exclusions = [...text.matchAll(/(?:^|\s)-([^\s-][^\s]*)/g)].map((m) => m[1]!);
  return {
    raw: text,
    normalized: text.replace(/\s+/g, " ").trim(),
    sites,
    filetypes,
    phrases,
    exclusions,
    hasOperators: sites.length + filetypes.length + phrases.length + exclusions.length > 0,
  };
}

export function ignoredOperators(slug: string, parsed: ParsedQuery): string[] {
  if (!parsed.hasOperators) return [];
  return [
    ...(parsed.sites.length > 0 && !supports(slug, "site") ? ["site"] : []),
    ...(parsed.filetypes.length > 0 && !supports(slug, "filetype") ? ["filetype"] : []),
    ...(parsed.phrases.length > 0 && !supports(slug, "phrase") ? ["phrase"] : []),
    ...(parsed.exclusions.length > 0 && !supports(slug, "exclusion") ? ["exclusion"] : []),
  ];
}

// REQ-124: remove the syntax a provider's dialect cannot honor before the
// query is dispatched. Terms are preserved: a stripped phrase keeps its words,
// and a stripped exclusion keeps the term as ordinary query text.
export function stripUnsupportedOperators(raw: string, slug: string): string {
  let text = (raw ?? "").trim();
  if (!supports(slug, "site")) text = text.replace(/\bsite:[^\s]+/gi, " ");
  if (!supports(slug, "filetype")) text = text.replace(/\bfiletype:[^\s]+/gi, " ");
  if (!supports(slug, "phrase")) text = text.replace(/"([^"]+)"/g, "$1");
  if (!supports(slug, "exclusion")) text = text.replace(/(^|\s)-([^\s-][^\s]*)/g, "$1$2");
  return text.replace(/\s+/g, " ").trim();
}
