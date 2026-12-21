// changelog-release — deterministic changelog promotion and release-header check.
//
// Role: library + CLI. `promoteUnreleased` moves the accumulated `## Unreleased`
// section into the seeded `## <version> — ` heading before the changelog step;
// `validateReleaseHeader` enforces the pipeline-only release invariant (one
// dated top heading with a non-empty title and no Unreleased section).
//
// Exit codes: 0 = promoted/unchanged/check passed, 1 = check failed, 2 = bad
// arguments or unreadable input.

import { readFileSync, writeFileSync } from "node:fs";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function trimBlankLines(lines: string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && /^\s*$/.test(lines[start])) start += 1;
  while (end > start && /^\s*$/.test(lines[end - 1])) end -= 1;
  return lines.slice(start, end);
}

function splitDocument(text: string): { lines: string[]; trailingNewline: boolean } {
  const trailingNewline = text.endsWith("\n");
  const body = trailingNewline ? text.slice(0, -1) : text;
  return { lines: body.split("\n"), trailingNewline };
}

function joinDocument(lines: string[], trailingNewline: boolean): string {
  const out = lines.join("\n");
  return trailingNewline ? `${out}\n` : out;
}

export function promoteUnreleased(changelog: string, version: string): string {
  const { lines, trailingNewline } = splitDocument(changelog);
  const unreleasedStart = lines.findIndex((line) => /^## Unreleased(?:\s|$)/.test(line));
  if (unreleasedStart === -1) return changelog;

  let unreleasedEnd = lines.length;
  for (let i = unreleasedStart + 1; i < lines.length; i += 1) {
    if (/^## /.test(lines[i])) {
      unreleasedEnd = i;
      break;
    }
  }

  const unreleasedHeading = lines[unreleasedStart];
  const afterUnreleased = unreleasedHeading.replace(/^## Unreleased/, "").trim();
  let extractedTitle = "";
  if (afterUnreleased.startsWith("—")) {
    extractedTitle = afterUnreleased.slice(1).trim();
  }
  if (!extractedTitle) extractedTitle = `Release ${version}`;

  const extractedBody = trimBlankLines(lines.slice(unreleasedStart + 1, unreleasedEnd));
  const remaining = [
    ...lines.slice(0, unreleasedStart),
    ...lines.slice(unreleasedEnd),
  ];

  const escaped = escapeRegExp(version);
  const versionHeadingRe = new RegExp(`^## ${escaped}(?:\\s|$)`);
  const seededIndex = remaining.findIndex((line) => versionHeadingRe.test(line));

  if (seededIndex === -1) {
    let firstH2 = remaining.findIndex((line) => /^## /.test(line));
    if (firstH2 === -1) firstH2 = remaining.length;
    const heading = `## ${version} — ${extractedTitle}`;
    const section = [heading];
    if (extractedBody.length > 0) section.push("", ...extractedBody);
    let insertAt = firstH2;
    // Separate the new heading from a following heading and keep the preamble.
    const before = remaining.slice(0, insertAt);
    if (firstH2 < remaining.length) {
      while (insertAt > 0 && /^\s*$/.test(remaining[insertAt - 1])) {
        insertAt -= 1;
      }
      const prefix = remaining.slice(0, insertAt);
      const suffix = remaining.slice(firstH2);
      const next = [...prefix, ...(prefix.length > 0 ? [""] : []), ...section];
      if (suffix.length > 0) next.push("", ...suffix);
      return joinDocument(next, trailingNewline);
    }
    const next = [...before];
    if (next.length > 0 && !/^\s*$/.test(next[next.length - 1])) next.push("");
    next.push(...section);
    return joinDocument(next, trailingNewline);
  }

  let nextHeading = remaining.length;
  for (let i = seededIndex + 1; i < remaining.length; i += 1) {
    if (/^## /.test(remaining[i])) {
      nextHeading = i;
      break;
    }
  }
  const existingHeading = remaining[seededIndex];
  const rest = existingHeading.slice(`## ${version}`.length);
  const dash = /^\s*—\s*(.*)$/.exec(rest);
  const existingTitle = dash ? dash[1].trim() : "";
  const headingLine = existingTitle
    ? existingHeading
    : `## ${version} — ${extractedTitle}`;
  const existingBody = trimBlankLines(remaining.slice(seededIndex + 1, nextHeading));
  const combinedBody = existingBody.length > 0
    ? extractedBody.length > 0
      ? [...existingBody, "", ...extractedBody]
      : existingBody
    : extractedBody;

  const replacement = [headingLine];
  if (combinedBody.length > 0) replacement.push("", ...combinedBody);
  if (nextHeading < remaining.length) replacement.push("");
  const out = [
    ...remaining.slice(0, seededIndex),
    ...replacement,
    ...remaining.slice(nextHeading),
  ];
  return joinDocument(out, trailingNewline);
}

export interface ReleaseHeaderResult {
  ok: boolean;
  reason?: string;
}

export function validateReleaseHeader(changelog: string, version: string): ReleaseHeaderResult {
  const { lines } = splitDocument(changelog);
  const escaped = escapeRegExp(version);
  const firstH2 = lines.find((line) => /^## /.test(line));
  if (!firstH2) {
    return { ok: false, reason: `no dated heading found for ${version}` };
  }
  if (!new RegExp(`^## ${escaped} — \\S.*$`).test(firstH2)) {
    return {
      ok: false,
      reason: `first heading must match "## ${version} — <non-empty title>" (found: ${firstH2})`,
    };
  }
  const versionHeadings = lines.filter((line) =>
    new RegExp(`^## ${escaped}(?:\\s|$)`).test(line),
  );
  if (versionHeadings.length !== 1) {
    return {
      ok: false,
      reason: `expected exactly one heading for ${version}, found ${versionHeadings.length}`,
    };
  }
  if (lines.some((line) => /^## Unreleased\b/.test(line))) {
    return { ok: false, reason: "an ## Unreleased heading remains in CHANGELOG.md" };
  }
  return { ok: true };
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
}

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  const file = flag(rest, "file");
  const version = flag(rest, "version");
  if ((command !== "promote" && command !== "check") || !file || !version) {
    process.stderr.write(
      "usage: changelog-release <promote|check> --file <path> --version <v>\n",
    );
    return 2;
  }
  if (command === "promote") {
    let original: string;
    try {
      original = readFileSync(file, "utf-8");
    } catch (error) {
      process.stderr.write(`changelog-release: ${(error as Error).message}\n`);
      return 2;
    }
    const promoted = promoteUnreleased(original, version);
    if (promoted === original) {
      process.stdout.write("unchanged\n");
      return 0;
    }
    try {
      writeFileSync(file, promoted);
    } catch (error) {
      process.stderr.write(`changelog-release: ${(error as Error).message}\n`);
      return 2;
    }
    process.stdout.write("promoted\n");
    return 0;
  }
  let content: string;
  try {
    content = readFileSync(file, "utf-8");
  } catch (error) {
    process.stderr.write(`changelog-release: ${(error as Error).message}\n`);
    return 1;
  }
  const result = validateReleaseHeader(content, version);
  if (!result.ok) {
    process.stderr.write(`changelog-release check: ${result.reason}\n`);
    return 1;
  }
  return 0;
}

if (process.argv[1]?.endsWith("changelog-release.ts")) {
  process.exit(main(process.argv.slice(2)));
}
