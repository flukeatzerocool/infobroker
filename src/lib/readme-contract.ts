// @implements REQ-078
// readme-contract.ts — pure README contract checks for the shipped npm package:
// command existence, npm-safe links, and provider-table cells. The gate script
// owns the exit code; these helpers return findings.

import { isAbsolute, relative, resolve, sep } from "node:path";

export interface ContractIssue {
  line?: number;
  error: boolean;
  msg: string;
}

export interface ReadmeLink {
  line: number;
  text: string;
  url: string;
}

export interface ProviderRow {
  line: number;
  name: string;
  tier: string;
  type: string;
  key: string;
}

export interface ProviderEntry {
  tier: string;
  auth_env?: string;
  auth_optional?: boolean;
}

export interface ReadmeContractConfig {
  providers?: Record<string, ProviderEntry>;
}

// Transcribed from the README §Providers Name column; exact after trimming.
export const PROVIDER_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  duckduckgo: "DuckDuckGo",
  jina: "Jina Reader",
  wikipedia: "Wikipedia",
  wiktionary: "Wiktionary",
  wikiquote: "Wikiquote",
  wikisource: "Wikisource",
  wikidata: "Wikidata",
  openstreetmap: "OpenStreetMap",
  internet_archive: "Internet Archive",
  open_library: "Open Library",
  clinical_trials: "ClinicalTrials.gov",
  arxiv: "arXiv",
  semantic_scholar: "Semantic Scholar",
  stack_exchange: "Stack Exchange",
  github: "GitHub",
  openalex: "OpenAlex",
  europe_pmc: "Europe PMC",
  crossref: "Crossref",
  openaire: "OpenAIRE",
  doaj: "DOAJ",
  opencitations: "OpenCitations",
  hacker_news: "Hacker News",
  gdelt: "GDELT",
  sec_edgar: "SEC EDGAR",
  world_bank: "World Bank",
  wiby: "Wiby",
  tavily: "Tavily",
  searxng: "SearXNG",
};

const TIER_LABELS: Readonly<Record<string, string>> = {
  builtin: "Built-in",
  free_http: "Free HTTP",
  keyed_http: "Keyed HTTP",
  self_hosted_http: "Self-hosted",
};

// Replace comment text with nothing while preserving the line count, so a
// missing command reports its true README line even though the design comment
// occupies the first ~120 lines.
function stripHtmlComments(text: string): string[] {
  const output: string[] = [];
  let inComment = false;
  for (const line of text.split("\n")) {
    let remaining = line;
    let result = "";
    while (remaining.length > 0) {
      if (inComment) {
        const end = remaining.indexOf("-->");
        if (end === -1) {
          remaining = "";
          break;
        }
        remaining = remaining.slice(end + 3);
        inComment = false;
      } else {
        const start = remaining.indexOf("<!--");
        if (start === -1) {
          result += remaining;
          break;
        }
        result += remaining.slice(0, start);
        remaining = remaining.slice(start + 4);
        inComment = true;
      }
    }
    output.push(result);
  }
  return output;
}

export function npmCommandIssues(
  text: string,
  scripts: Readonly<Record<string, string>>,
): ContractIssue[] {
  const issues: ContractIssue[] = [];
  const command = /\bnpm run ([a-zA-Z0-9][a-zA-Z0-9:_-]*)/g;
  stripHtmlComments(text).forEach((line, index) => {
    for (const match of line.matchAll(command)) {
      const script = match[1];
      if (!Object.prototype.hasOwnProperty.call(scripts, script)) {
        issues.push({
          line: index + 1,
          error: true,
          msg: `README names 'npm run ${script}', but package.json has no such script`,
        });
      }
    }
  });
  return issues;
}

export function npmLinkIssues(
  links: ReadmeLink[],
  files: readonly string[],
  root: string,
): ContractIssue[] {
  const issues: ContractIssue[] = [];
  const alwaysIncluded = new Set(["README.md", "LICENSE", "package.json"]);
  const isIncluded = (path: string): boolean =>
    alwaysIncluded.has(path) || files.some((entry) => path === entry || path.startsWith(`${entry}/`));

  for (const link of links) {
    const url = link.url;
    if (url.startsWith("#") || /^https?:/i.test(url) || url.startsWith("//") || /^(mailto|tel|data):/i.test(url)) {
      continue;
    }
    const stripped = url.split(/[?#]/)[0];
    if (stripped === "") continue;
    if (stripped.startsWith("/")) {
      issues.push({
        line: link.line,
        error: true,
        msg: `Root-relative link '${url}' does not resolve on the npm page — use a relative or absolute URL`,
      });
      continue;
    }
    const absolute = resolve(root, stripped);
    const rel = relative(root, absolute);
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
      issues.push({ line: link.line, error: true, msg: `Link '${url}' escapes the repository root` });
      continue;
    }
    const posix = rel.split(sep).join("/");
    if (!isIncluded(posix)) {
      issues.push({
        line: link.line,
        error: true,
        msg: `Link '${url}' resolves to '${posix}', which is not in package.json files[] and will 404 on the npm page — use an absolute URL or add it to files[]`,
      });
    }
  }
  return issues;
}

export function parseProviderTable(text: string): ProviderRow[] {
  const start = text.indexOf("## Providers");
  if (start === -1) return [];
  const baseLine = text.slice(0, start).split("\n").length;
  const rows: ProviderRow[] = [];
  let inTable = false;

  for (const [index, line] of text.slice(start).split("\n").entries()) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) {
      if (inTable) break;
      continue;
    }
    inTable = true;
    const cells = trimmed.split("|").map((cell) => cell.trim());
    const name = cells[1] ?? "";
    if (name === "" || name === "Provider" || /^-+$/.test(name)) continue;
    rows.push({
      line: baseLine + index,
      name,
      tier: cells[2] ?? "",
      type: cells[3] ?? "",
      key: cells[4] ?? "",
    });
  }

  return rows;
}

function expectedKey(entry: ProviderEntry): string {
  if (entry.tier === "self_hosted_http") return "Yes (self)";
  if (!entry.auth_env) return "No";
  if (entry.auth_optional) return "Optional";
  return "Yes";
}

export function providerTableIssues(
  text: string,
  config: ReadmeContractConfig,
  displayNames: Readonly<Record<string, string>> = PROVIDER_DISPLAY_NAMES,
): ContractIssue[] {
  const issues: ContractIssue[] = [];
  const rows = parseProviderTable(text);
  const byName = new Map<string, ProviderRow>();
  for (const row of rows) {
    if (byName.has(row.name)) {
      issues.push({
        line: row.line,
        error: true,
        msg: `Provider '${row.name}' appears more than once in the README provider table`,
      });
    } else {
      byName.set(row.name, row);
    }
  }

  const providers = config.providers ?? {};
  const knownNames = new Set<string>();
  for (const [slug, entry] of Object.entries(providers)) {
    if (slug === "native_fetch") continue;
    const display = displayNames[slug];
    if (!display) {
      issues.push({
        error: true,
        msg: `Provider '${slug}' has no README display name — add it to PROVIDER_DISPLAY_NAMES`,
      });
      continue;
    }
    knownNames.add(display);
    const row = byName.get(display);
    if (!row) {
      issues.push({
        error: true,
        msg: `Provider '${display}' (${slug}) is missing from the README provider table`,
      });
      continue;
    }
    const tier = TIER_LABELS[entry.tier];
    if (!tier) {
      issues.push({
        line: row.line,
        error: true,
        msg: `Provider '${display}' has an unknown config tier '${entry.tier}'`,
      });
    } else if (row.tier !== tier) {
      issues.push({
        line: row.line,
        error: true,
        msg: `Provider '${display}' Tier is '${row.tier}', expected '${tier}' from config.json`,
      });
    }
    const key = expectedKey(entry);
    if (row.key !== key) {
      issues.push({
        line: row.line,
        error: true,
        msg: `Provider '${display}' Key Required is '${row.key}', expected '${key}' from config.json`,
      });
    }
  }

  for (const row of rows) {
    if (!knownNames.has(row.name)) {
      issues.push({
        line: row.line,
        error: true,
        msg: `Provider '${row.name}' is in the README provider table but not in config.json`,
      });
    }
  }

  return issues;
}
