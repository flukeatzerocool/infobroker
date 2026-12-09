#!/usr/bin/env npx tsx
// validate-readme.ts — gate: README structure, voice, links, comparison table,
// tour order and TOC, named npm commands, npm-safe links, and tool/provider
// reconciliation against the tool registration source (`src/index.ts` plus
// `src/tools/`) and config.json. Wired into `npm run check`.
//
// Exit codes: 0 = all checks pass; 1 = errors found.

import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  readReadme, extractHeadings, extractLinks,
  extractBulletLists, proseOnly, proseLines, slugify,
  deriveToolNames, deriveSurfaceCounts,
} from "./lib/parse-readme.js";
import {
  deriveFeatureAreas,
  reconcileReadmeFeatures,
  reconcileReadmeTourOrder,
  reconcileReadmeTourToc,
  README_TOUR_ORDER,
} from "../src/lib/feature-taxonomy.js";
import {
  npmCommandIssues,
  npmLinkIssues,
  providerTableIssues,
} from "../src/lib/readme-contract.js";

const toolNames = deriveToolNames();
const SPEC_PATH = resolve(process.cwd(), "infobroker.md");
const PKG = JSON.parse(readFileSync(resolve(process.cwd(), "package.json"), "utf-8"));
const CONFIG = JSON.parse(readFileSync(resolve(process.cwd(), "config.json"), "utf-8"));

interface Issue {
  line?: number;
  error: boolean;
  msg: string;
}

function checkDesignComment(text: string): Issue[] {
  const issues: Issue[] = [];
  const lines = text.split("\n");
  let commentStart = -1;
  let commentEnd = -1;
  for (let i = 0; i < Math.min(lines.length, 200); i++) {
    if (lines[i].trim().startsWith("<!--")) commentStart = i;
    if (lines[i].trim().endsWith("-->") && commentStart !== -1) {
      commentEnd = i;
      break;
    }
  }
  if (commentStart === -1) {
    issues.push({ error: true, msg: "README DESIGN HTML comment missing — must appear within first 200 lines" });
    return issues;
  }
  if (commentEnd === -1 || commentEnd - commentStart < 3) {
    issues.push({ error: true, msg: "README DESIGN HTML comment is too short — missing expected design rules" });
    return issues;
  }
  const commentBody = lines.slice(commentStart, commentEnd + 1).join("\n");
  const requiredKeys = ["Voice:", "Demo:", "Structure:", "Audience split:"];
  for (const key of requiredKeys) {
    if (!commentBody.includes(key)) {
      issues.push({ error: true, msg: `README DESIGN comment missing '${key}' section` });
    }
  }
  if (!commentBody.includes("No repetition.")) {
    issues.push({ error: false, msg: "README DESIGN comment missing 'No repetition.' clause" });
  }
  return issues;
}

function checkHeadingOrder(text: string): Issue[] {
  const issues: Issue[] = [];
  const headings = extractHeadings(text);

  if (headings.length === 0) {
    issues.push({ error: true, msg: "No ATX headings found" });
    return issues;
  }

  const h1 = headings[0];
  if (h1.level !== 1 || !h1.title.startsWith("Infobroker")) {
    issues.push({ line: h1.line, error: true, msg: `First heading must be '# Infobroker', got '# ${h1.title}'` });
  }

  const expected: { level: number; title: string }[] = [
    { level: 1, title: "Infobroker" },
    { level: 2, title: "North Star" },
    { level: 2, title: "Quick Start" },
    { level: 2, title: "MCP Server" },
    { level: 2, title: "Skills" },
    { level: 2, title: "Providers" },
    { level: 2, title: "Configuration" },
    { level: 2, title: "How It Compares" },
    { level: 2, title: "Contribute" },
    { level: 2, title: "License" },
    { level: 2, title: "Spec" },
  ];

  let expIdx = 0;
  for (let i = 0; i < headings.length && expIdx < expected.length; i++) {
    if (headings[i].title === expected[expIdx].title) {
      if (headings[i].level !== expected[expIdx].level) {
        issues.push({
          line: headings[i].line,
          error: true,
          msg: `Heading '${headings[i].title}' is h${headings[i].level}, expected h${expected[expIdx].level}`,
        });
      }
      expIdx++;
    }
  }

  if (expIdx < expected.length) {
    const missing = expected.slice(expIdx).map((e) => `'${e.title}'`).join(", ");
    issues.push({ error: true, msg: `Missing expected section(s): ${missing}` });
  }

  const headingTitles = headings.map((h) => h.title);
  for (const h of headings) {
    if (h.level === 3) continue;
    if (!expected.some((e) => e.title === h.title) && !headingTitles.slice(0, headings.indexOf(h)).includes(h.title)) {
      issues.push({
        line: h.line,
        error: false,
        msg: `Unexpected h2 heading '${h.title}' — not in canonical section list`,
      });
    }
  }

  const licenseIdx = headings.findIndex((h) => h.title === "License");
  const specIdx = headings.findIndex((h) => h.title === "Spec");
  const contributeIdx = headings.findIndex((h) => h.title === "Contribute");
  if (licenseIdx !== -1 && contributeIdx !== -1 && licenseIdx < contributeIdx) {
    issues.push({ line: headings[licenseIdx].line, error: true, msg: "## License must appear after ## Contribute" });
  }
  if (specIdx !== -1 && licenseIdx !== -1 && specIdx < licenseIdx) {
    issues.push({ line: headings[specIdx].line, error: true, msg: "## Spec must appear after ## License" });
  }

  return issues;
}

function checkNoSetextHeadings(text: string): Issue[] {
  const issues: Issue[] = [];
  let previousLine = "";
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^=+$/.test(trimmed) && previousLine.trim().length > 0 && !previousLine.trim().startsWith("```")) {
      issues.push({ line: i, error: true, msg: `Setext h1 heading (===) at line ${i + 1} — use ATX instead` });
    }
    if (/^-{3,}$/.test(trimmed) && previousLine.trim().length > 0 && !previousLine.trim().startsWith("```")) {
      issues.push({ line: i, error: true, msg: `Possible setext h2 heading (---) at line ${i + 1} — use ATX instead` });
    }
    previousLine = lines[i];
  }
  return issues;
}

function checkToolNamesInProse(text: string): Issue[] {
  const issues: Issue[] = [];
  const plines = proseLines(text);

  for (const { line, content } of plines) {
    for (const tool of toolNames) {
      const re = new RegExp(`(?<!\`)\\b${tool.replace(/_/g, "_")}\\b(?![^<]*(?:</code>|</span>))`);
      if (re.test(content) && !content.includes(`\`${tool}\``)) {
        issues.push({
          line,
          error: true,
          msg: `Tool name '${tool}' in prose at line ${line} — use natural-language prompts instead`,
        });
      }
    }
  }

  return issues;
}

function checkFeatureLists(text: string): Issue[] {
  const issues: Issue[] = [];
  const lists = extractBulletLists(text);

  const contributeIdx = text.indexOf("## Contribute");
  const contributeEndIdx = text.indexOf("## License");
  const contributeRange = contributeIdx !== -1 && contributeEndIdx !== -1
    ? [contributeIdx, contributeEndIdx] : null;

  for (const list of lists) {
    if (list.items.length >= 3) {
      if (list.items.every((item) => /^\[[^\]]+\]\(#[^)]+\)$/.test(item.trim()))) {
        continue;
      }
      const listCharIndex = text.split("\n").slice(0, list.startLine - 1).join("\n").length;
      if (contributeRange && listCharIndex >= contributeRange[0] && listCharIndex <= contributeRange[1]) {
        continue;
      }
      issues.push({
        line: list.startLine,
        error: false,
        msg: `${list.items.length}-item bullet list at line ${list.startLine} — may be a feature list; 'No feature lists.' per design comment`,
      });
    }
  }

  return issues;
}

function checkInternalLinks(text: string): Issue[] {
  const issues: Issue[] = [];
  const links = extractLinks(text);
  const headings = extractHeadings(text);
  const headingSlugs = new Set(headings.map((h) => slugify(h.title)));

  for (const link of links) {
    if (link.url.startsWith("#") && link.url.length > 1) {
      const targetSlug = link.url.slice(1);
      if (!headingSlugs.has(targetSlug)) {
        issues.push({
          line: link.line,
          error: true,
          msg: `Internal link '#${targetSlug}' at line ${link.line} does not match any heading slug`,
        });
      }
    }
  }

  return issues;
}

function checkVoiceDrift(text: string): Issue[] {
  const issues: Issue[] = [];
  const plines = proseLines(text);
  const firstPersonRe = /\b(we|us|I)\b/g;

  for (const { line, content } of plines) {
    if (content.trim().startsWith(">")) continue;
    for (let match = firstPersonRe.exec(content); match !== null; match = firstPersonRe.exec(content)) {
      const ctx = content.slice(Math.max(0, match.index - 20), match.index + match[0].length + 20);
      issues.push({
        line,
        error: false,
        msg: `First-person '${match[1]}' at line ${line} — design comment specifies direct address ('you'): "...${ctx}..."`,
      });
    }
  }

  return issues;
}

function checkNearDuplicates(text: string): Issue[] {
  const issues: Issue[] = [];
  const prose = proseOnly(text);
  const sentences = prose.split(/(?<=[.!?])\s+/);

  for (let i = 0; i < sentences.length; i++) {
    const aWords = sentences[i].toLowerCase().split(/\s+/).filter((w) => w.length > 3);
    if (aWords.length < 3) continue;
    const aSet = new Set(aWords);
    for (let j = i + 1; j < sentences.length; j++) {
      const bWords = sentences[j].toLowerCase().split(/\s+/).filter((w) => w.length > 3);
      if (bWords.length < 3) continue;
      const bSet = new Set(bWords);
      if (aSet.size === 0 || bSet.size === 0) continue;
      const intersection = [...aSet].filter((w) => bSet.has(w)).length;
      const union = aSet.size + bSet.size - intersection;
      const jaccard = union > 0 ? intersection / union : 0;
      if (jaccard >= 0.7) {
        issues.push({
          error: false,
          msg: `Near-duplicate sentences (${(jaccard * 100).toFixed(0)}% word overlap): "${sentences[i].slice(0, 80)}" ≈ "${sentences[j].slice(0, 80)}"`,
        });
        break;
      }
    }
  }

  return issues;
}

function checkExternalLinks(text: string): Issue[] {
  const issues: Issue[] = [];
  const links = extractLinks(text);
  const externals = links.filter((l) => l.url.startsWith("http"));

  if (externals.length === 0) {
    issues.push({ error: false, msg: "No external links found — verify manually" });
    return issues;
  }

  const domains = new Map<string, number>();
  for (const link of externals) {
    try {
      const url = new URL(link.url);
      domains.set(url.hostname, (domains.get(url.hostname) || 0) + 1);
    } catch {
      issues.push({ line: link.line, error: false, msg: `Potentially malformed external URL '${link.url}' at line ${link.line}` });
    }
  }

  for (const [domain, count] of domains) {
    if (count > 1) {
      issues.push({ error: false, msg: `Domain '${domain}' linked ${count} times — verify deduplication` });
    }
  }

  if (domains.size < 2) {
    issues.push({ error: false, msg: `Only ${domains.size} external domain(s) referenced — verify scope` });
  }

  return issues;
}

function checkComparisonTable(text: string): Issue[] {
  const issues: Issue[] = [];
  const compareIdx = text.indexOf("## How It Compares");
  if (compareIdx === -1) {
    issues.push({ error: true, msg: "'## How It Compares' section not found" });
    return issues;
  }

  const nextHeadingRe = /^##\s/m;
  const nextMatch = text.slice(compareIdx + 1).match(nextHeadingRe);
  const section = nextMatch ? text.slice(compareIdx, compareIdx + nextMatch.index!) : text.slice(compareIdx);

  const lines = section.split("\n");
  let headerFound = false;
  let colCount = 0;
  let rowCount = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("| Tool") && trimmed.includes("Infobroker")) {
      headerFound = true;
      colCount = trimmed.split("|").filter((c) => c.trim().length > 0).length;
      continue;
    }
    if (trimmed.startsWith("| ---")) continue;
    if (trimmed.startsWith("|") && headerFound && trimmed.length > 2) {
      const cols = trimmed.split("|").filter((c) => c.trim().length > 0);
      if (cols.length !== colCount) {
        issues.push({ error: false, msg: `Comparison table row has ${cols.length} columns, expected ${colCount}` });
      }
      rowCount++;
    }
  }

  if (!headerFound) {
    issues.push({ error: true, msg: "Comparison table header not found — expected 'Tool | What you're used to | How Infobroker differs'" });
  }

  if (rowCount < 4) {
    issues.push({ error: false, msg: `Comparison table has ${rowCount} data rows — expected at least 4` });
  }

  return issues;
}

function checkSectionLengths(text: string): Issue[] {
  const issues: Issue[] = [];
  const headings = extractHeadings(text);
  const lines = text.split("\n");

  for (let i = 0; i < headings.length; i++) {
    const startLine = headings[i].line;
    const endLine = i + 1 < headings.length ? headings[i + 1].line - 1 : lines.length;

    let wordCount = 0;
    let inBlock = false;
    for (let j = startLine - 1; j < endLine; j++) {
      if (lines[j].trim().startsWith("```")) {
        inBlock = !inBlock;
        continue;
      }
      if (inBlock) continue;
      const trimmed = lines[j].trim();
      if (trimmed.startsWith(">")) continue;
      if (/^\s*\|/.test(lines[j])) continue;
      if (/^\s*<!--/.test(lines[j])) continue;
      if (/^\s*-\s*\[[^\]]+\]\(#[^)]+\)\s*$/.test(lines[j])) continue;
      wordCount += trimmed.split(/\s+/).filter((w) => w.length > 0).length;
    }

    if (headings[i].level === 3) continue;

    const hasH3Children = headings.some((h) =>
      h.level === 3 &&
      h.line > headings[i].line &&
      (i + 1 >= headings.length || h.line < (headings.slice(i + 1).find((nh) => nh.level <= headings[i].level)?.line ?? Infinity))
    );
    if (hasH3Children) continue;

    if (headings[i].title === "Infobroker") {
      if (wordCount > 200) {
        issues.push({ error: false, msg: `Hero section is ${wordCount} words — may be growing too long (suggest ≤200)` });
      }
      continue;
    }

    if (headings[i].title === "North Star") {
      if (wordCount > 100) {
        issues.push({ error: false, msg: `North Star section is ${wordCount} words — suggest ≤100 for a single short paragraph (README design comment)` });
      }
      continue;
    }

    const hasTable = lines.slice(startLine - 1, endLine).some((l) => /^\s*\|.*\|/.test(l));
    if (wordCount < 30 && !hasTable) {
      issues.push({ error: false, msg: `Section '${headings[i].title}' is ${wordCount} words — may be underdeveloped (suggest ≥30)` });
    }
    if (wordCount > 350) {
      issues.push({ error: false, msg: `Section '${headings[i].title}' is ${wordCount} words — may be growing too long (suggest ≤350)` });
    }
  }

  return issues;
}

function checkTaxonomyLink(text: string): Issue[] {
  const issues: Issue[] = [];
  if (!text.includes("feature-taxonomy")) {
    issues.push({ error: true, msg: "README missing link to the feature taxonomy (§D) — REQ-078 requires the README link to the taxonomy" });
  }
  if (!/#\s*Knowledge Base\b/m.test(text) && !text.includes("### Knowledge Base")) {
    issues.push({ error: true, msg: "README missing 'Knowledge Base' feature section in §3" });
  }
  return issues;
}

function checkTocSync(text: string): Issue[] {
  const issues: Issue[] = [];
  const headings = extractHeadings(text);
  const links = extractLinks(text);

  const firstH2 = headings.find((h) => h.level === 2);
  const tocLinks = links.filter((l) => l.url.startsWith("#") && (!firstH2 || l.line < firstH2.line));

  const h2Titles = headings.filter((h) => h.level === 2).map((h) => h.title);
  for (const title of h2Titles) {
    const slug = slugify(title);
    if (!tocLinks.some((l) => l.url === `#${slug}`)) {
      issues.push({ error: true, msg: `TOC missing entry for '## ${title}' (#${slug})` });
    }
  }

  for (const link of tocLinks) {
    const targetSlug = link.url.slice(1);
    if (!headings.some((h) => slugify(h.title) === targetSlug)) {
      issues.push({ line: link.line, error: true, msg: `TOC link '#${targetSlug}' does not match any heading` });
    }
  }

  return issues;
}

function checkSurfaceReconciliation(text: string): Issue[] {  const issues: Issue[] = [];

  // Every tool in the tool registration source must have either its full
  // name or its shorthand (sans `infobroker_` prefix) recognized, so a
  // renamed or removed tool can never silently fall out of sync. The README favors
  // shorthand over full names per the design comment, so both are accepted.
  for (const tool of toolNames) {
    const short = tool.replace(/^infobroker_/, "");
    if (!text.includes(tool) && !text.includes(short)) {
      issues.push({
        error: true,
        msg: `Tool '${tool}' registered in the tool registration source but absent from README (neither full name nor '${short}') — reconcile the tool surface`,
      });
    }
  }

  return issues;
}

function checkFeatureAreaReconciliation(text: string): Issue[] {
  const issues: Issue[] = [];
  let specText = "";
  try {
    specText = existsSync(SPEC_PATH) ? readFileSync(SPEC_PATH, "utf-8") : "";
  } catch {
    specText = "";
  }
  const areas = deriveFeatureAreas(specText);
  if (areas.length === 0) {
    issues.push({ error: true, msg: "Feature taxonomy (§D) not found or unparseable in infobroker.md" });
    return issues;
  }
  for (const f of reconcileReadmeFeatures(text, areas)) {
    issues.push({ error: f.error, msg: f.msg });
  }
  return issues;
}

const ONES = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const TEENS = ["ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty"];

function numberWord(n: number): string {
  let word: string;
  if (n < 10) word = ONES[n];
  else if (n < 20) word = TEENS[n - 10];
  else {
    const t = Math.floor(n / 10);
    const o = n % 10;
    word = TENS[t] + (o ? `-${ONES[o]}` : "");
  }
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function phraseRe(phrase: string): RegExp {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/-/g, "[- ]");
  return new RegExp(`\\b${escaped}\\b`, "i");
}

function checkSpecVersion(text: string): Issue[] {
  const issues: Issue[] = [];
  let pkgVersion: string;
  try {
    pkgVersion = JSON.parse(readFileSync(resolve(process.cwd(), "package.json"), "utf-8")).version;
  } catch {
    issues.push({ error: true, msg: "package.json missing or unparseable — spec version parity check unable to run" });
    return issues;
  }
  const claimed = text.match(/\(v([0-9]+\.[0-9]+\.[0-9]+)\)/)?.[1];
  if (claimed === undefined) {
    issues.push({ error: true, msg: "README does not cite a spec version `(vYYYY.M.D)` in §Spec" });
    return issues;
  }
  if (claimed !== pkgVersion) {
    issues.push({ error: true, msg: `README cites spec version v${claimed} but package.json is v${pkgVersion} — reconcile the spec version` });
  }
  return issues;
}

function checkNumericClaims(text: string): Issue[] {
  const issues: Issue[] = [];
  const counts = deriveSurfaceCounts();
  const claims: { label: string; expected: number; phrase: (w: string) => string }[] = [
    { label: "zero-config providers", expected: counts.zeroConfig, phrase: (w) => `${w} zero-config providers` },
    { label: "providers", expected: counts.providers, phrase: (w) => `${w} providers` },
    { label: "tools", expected: counts.tools, phrase: (w) => `${w} tools` },
    { label: "client skills", expected: counts.skills, phrase: (w) => `${w} client skills` },
    { label: "writing sub-skills", expected: counts.writingSkills, phrase: (w) => `${w} writing sub-skills` },
    { label: "keyed/self-hosted providers", expected: counts.keyedOrSelfHosted, phrase: (w) => `${w} more providers` },
  ];

  for (const claim of claims) {
    const expectedWord = numberWord(claim.expected);
    if (!phraseRe(claim.phrase(expectedWord)).test(text)) {
      issues.push({
        error: true,
        msg: `README does not state the derived ${claim.label} count (${claim.expected}); expected phrase "${claim.phrase(expectedWord)}" — reconcile the numeric claim`,
      });
    }
  }
  return issues;
}

function wordCountInRange(lines: string[], startLine: number, endLine: number): number {
  let count = 0;
  let inCode = false;
  for (let j = startLine; j < endLine && j < lines.length; j++) {
    if (lines[j].trim().startsWith("```")) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    const s = lines[j].trim();
    if (s.startsWith(">") || s.startsWith("|") || s.startsWith("<!--") || /^-\s*\[[^\]]+\]\(#/.test(s)) continue;
    count += s.split(/\s+/).filter(Boolean).length;
  }
  return count;
}

function checkDesignLimits(text: string): Issue[] {
  const issues: Issue[] = [];
  const headings = extractHeadings(text);
  const lines = text.split("\n");
  const h1 = headings.find((h) => h.level === 1);
  const northStar = headings.find((h) => h.title === "North Star");
  const mcp = headings.find((h) => h.title === "MCP Server");
  const skills = headings.find((h) => h.title === "Skills");

  const nextHeadingAfter = (h: { line: number }): number =>
    headings.filter((x) => x.line > h.line).reduce((min, x) => Math.min(min, x.line), lines.length);

  if (h1) {
    const heroWords = wordCountInRange(lines, h1.line, nextHeadingAfter(h1));
    if (heroWords > 200) issues.push({ error: true, msg: `Hero is ${heroWords} words (>200) — README design limit` });
  }
  if (northStar) {
    const nsWords = wordCountInRange(lines, northStar.line, nextHeadingAfter(northStar));
    if (nsWords > 100) issues.push({ error: true, msg: `North Star is ${nsWords} words (>100) — README design limit` });
  }

  // §3 feature h3 caps: only the MCP Server tour, not Configuration subsections.
  if (mcp && skills) {
    for (let i = 0; i < headings.length; i++) {
      const h = headings[i];
      if (h.level !== 3 || h.line <= mcp.line || h.line >= skills.line) continue;
      const next = headings[i + 1];
      const end = next ? next.line - 1 : skills.line;
      const words = wordCountInRange(lines, h.line, end);
      if (words > 350) {
        issues.push({ line: h.line, error: true, msg: `Feature section '${h.title}' is ${words} words (>350) — README design limit` });
      }
    }
  }

  // Tagline refrain appears exactly twice (Hero + comparison closing). Strip
  // the HTML design comment first — it quotes the refrain as a rule.
  const withoutComment = text.replace(/<!--[\s\S]*?-->/g, "");
  const normalized = withoutComment.replace(/\s+/g, " ");
  const tagline = "One server. Every source. Research that delivers.";
  const taglineCount = normalized.split(tagline).length - 1;
  if (taglineCount !== 2) {
    issues.push({ error: true, msg: `Tagline refrain appears ${taglineCount} time(s) — expected exactly 2 (Hero + comparison closing)` });
  }

  // Exactly two tables (Providers + Comparison).
  let inCode = false;
  let tableCount = 0;
  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      inCode = !inCode;
      continue;
    }
    if (!inCode && /^\s*\|[\s:|-]+\|\s*$/.test(line)) tableCount++;
  }
  if (tableCount !== 2) {
    issues.push({ error: true, msg: `README has ${tableCount} table(s) — expected exactly 2 (Providers + Comparison)` });
  }

  // Blockquote rules inside the MCP Server tour: 2–5 prompts per h3, no tool names.
  if (mcp && skills) {
    let currentTitle = "";
    let quoteCount = 0;
    const flush = (): void => {
      if (currentTitle && (quoteCount < 2 || quoteCount > 5)) {
        issues.push({ error: true, msg: `Feature section '${currentTitle}' has ${quoteCount} demo prompt(s) — expected 2–5` });
      }
    };
    for (let j = mcp.line; j < skills.line - 1; j++) {
      const h = lines[j].match(/^###\s+(.+)/);
      if (h) {
        flush();
        currentTitle = h[1].trim();
        quoteCount = 0;
        continue;
      }
      if (currentTitle && lines[j].trim().startsWith(">")) {
        quoteCount++;
        for (const tool of toolNames) {
          if (lines[j].includes(tool) || lines[j].includes(tool.replace(/^infobroker_/, ""))) {
            issues.push({ line: j + 1, error: true, msg: `Demo prompt in '${currentTitle}' names tool '${tool}' — use natural-language prompts` });
          }
        }
      }
    }
    flush();
  }

  // Last updated matches the package version date.
  let pkgVersion: string | undefined;
  try {
    pkgVersion = JSON.parse(readFileSync(resolve(process.cwd(), "package.json"), "utf-8")).version;
  } catch {
    // package.json unreadable — reported by checkSpecVersion.
  }
  const lastUpdated = text.match(/^Last updated:\s*(\d{4}-\d{2}-\d{2})\.\s*$/m)?.[1];
  if (pkgVersion !== undefined) {
    // The README date is ISO 8601: pad both month and day regardless of the
    // version's SemVer spelling.
    const parsed = /^(\d{4})\.(\d{1,2})\.(\d{1,2})$/.exec(pkgVersion);
    const expectedDate = parsed
      ? `${parsed[1]}-${parsed[2].padStart(2, "0")}-${parsed[3].padStart(2, "0")}`
      : pkgVersion.replace(/\./g, "-").replace(/-(\d)$/, "-0$1");
    if (lastUpdated === undefined) {
      issues.push({ error: true, msg: "README missing `Last updated: YYYY-MM-DD.` line" });
    } else if (lastUpdated !== expectedDate) {
      issues.push({ error: true, msg: `README 'Last updated: ${lastUpdated}' does not match package version date ${expectedDate}` });
    }
  }

  return issues;
}


function checkDegradedMode(text: string): Issue[] {
  if (/client that loads bundled skills/i.test(text) && /without\s+skill loading/i.test(text)) return [];
  return [{ error: true, msg: "README must state the degraded path for clients without skill loading (REQ-120)" }];
}

function main(): void {
  const text = readReadme();
  let errors = 0;
  let warnings = 0;

  const checks: { name: string; run: (t: string) => Issue[]; severity: string }[] = [
    { name: "Design comment", run: checkDesignComment, severity: "hard" },
    { name: "Section heading order", run: checkHeadingOrder, severity: "hard" },
    { name: "No setext headings", run: checkNoSetextHeadings, severity: "hard" },
    { name: "Tool names in prose", run: checkToolNamesInProse, severity: "hard" },
    { name: "Feature lists", run: checkFeatureLists, severity: "soft" },
    { name: "Internal links", run: checkInternalLinks, severity: "hard" },
    { name: "TOC sync", run: checkTocSync, severity: "hard" },
    { name: "Voice drift", run: checkVoiceDrift, severity: "soft" },
    { name: "Near-duplicate sentences", run: checkNearDuplicates, severity: "soft" },
    { name: "External links", run: checkExternalLinks, severity: "soft" },
    { name: "Comparison table", run: checkComparisonTable, severity: "soft" },
    { name: "Section lengths", run: checkSectionLengths, severity: "soft" },
    { name: "Taxonomy link", run: checkTaxonomyLink, severity: "hard" },
    { name: "Surface reconciliation", run: checkSurfaceReconciliation, severity: "hard" },
    { name: "Feature-area reconciliation", run: checkFeatureAreaReconciliation, severity: "hard" },
    { name: "Tour order", run: (t) => reconcileReadmeTourOrder(t), severity: "hard" },
    { name: "Tour TOC", run: (t) => reconcileReadmeTourToc(t, README_TOUR_ORDER.map((title) => ({ title, anchor: `#${slugify(title)}` }))), severity: "hard" },
    { name: "npm commands", run: (t) => npmCommandIssues(t, PKG.scripts ?? {}), severity: "hard" },
    { name: "npm-safe links", run: (t) => npmLinkIssues(extractLinks(t), PKG.files ?? [], process.cwd()), severity: "hard" },
    { name: "Provider table cells", run: (t) => providerTableIssues(t, CONFIG), severity: "hard" },
    { name: "Spec version parity", run: checkSpecVersion, severity: "hard" },
    { name: "Numeric claims", run: checkNumericClaims, severity: "hard" },
    { name: "Design limits", run: checkDesignLimits, severity: "hard" },
    { name: "Degraded mode", run: checkDegradedMode, severity: "hard" },
  ];

  for (const { name, run, severity } of checks) {
    const issues = run(text);
    if (issues.length > 0) {
      console.log(`\n--- ${name} ---`);
      for (const issue of issues) {
        const prefix = severity === "hard" && issue.error ? "ERROR" : "WARNING";
        if (severity === "hard" && issue.error) errors++;
        else warnings++;
        console.log(`${prefix}: ${issue.msg}`);
      }
    } else {
      console.log(`PASS: ${name}`);
    }
  }

  console.log(`\n${errors} error(s), ${warnings} warning(s)`);
  if (errors > 0) {
    process.exit(1);
  }
}

main();
