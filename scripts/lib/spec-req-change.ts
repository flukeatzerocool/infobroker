// spec-req-change — REQ-body-aware change detector for the release pipeline.
//
// Role: library + CLI. Parses `**REQ-...**` blocks and compares their body
// paragraphs between a release-base spec and the current spec. Narrative
// outside REQ blocks and header-only title/case edits are ignored; any body
// text change (including case), added block, or removed block is `changed`.
//
// Exit codes: 0 = decision printed (changed|unchanged), 2 = unreadable/missing
// input or bad arguments.

import { readFileSync } from "node:fs";

const REQ_HEADER = /^\*\*(REQ-[A-Za-z0-9]+)\b[^*]*\*\*/;

export function extractReqBodies(text: string): Map<string, string> {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const bodies = new Map<string, string>();
  let currentId: string | null = null;
  let bodyLines: string[] = [];
  let started = false;

  const flush = () => {
    if (currentId !== null && !bodies.has(currentId)) {
      bodies.set(currentId, bodyLines.join("\n").trim());
    }
    currentId = null;
    bodyLines = [];
    started = false;
  };

  for (const line of lines) {
    const header = REQ_HEADER.exec(line);
    if (header) {
      flush();
      currentId = header[1];
      continue;
    }
    if (currentId === null) continue;
    if (/^#/.test(line) || /^---+\s*$/.test(line)) {
      flush();
      continue;
    }
    if (/^\s*$/.test(line)) {
      if (started) flush();
      continue;
    }
    // A blank-line separated block boundary: a new bold-led block or another
    // heading-like construct ends the body paragraph once content has begun.
    if (!started && /^\*\*[^*]+\*\*/.test(line)) {
      flush();
      continue;
    }
    started = true;
    bodyLines.push(line);
  }
  flush();
  return bodies;
}

export function specReqChanged(base: string, current: string): boolean {
  const before = extractReqBodies(base);
  const after = extractReqBodies(current);
  if (before.size !== after.size) return true;
  for (const [id, body] of before) {
    if (!after.has(id)) return true;
    if (after.get(id) !== body) return true;
  }
  return false;
}

function main(argv: string[]): number {
  let basePath = "";
  let currentPath = "";
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--base" && i + 1 < argv.length) {
      basePath = argv[i + 1];
      i += 1;
    } else if (argv[i] === "--current" && i + 1 < argv.length) {
      currentPath = argv[i + 1];
      i += 1;
    } else {
      process.stderr.write("usage: spec-req-change --base <file> --current <file>\n");
      return 2;
    }
  }
  if (!basePath || !currentPath) {
    process.stderr.write("usage: spec-req-change --base <file> --current <file>\n");
    return 2;
  }
  try {
    const base = readFileSync(basePath, "utf-8");
    const current = readFileSync(currentPath, "utf-8");
    process.stdout.write(`${specReqChanged(base, current) ? "changed" : "unchanged"}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`spec-req-change: ${(error as Error).message}\n`);
    return 2;
  }
}

if (process.argv[1]?.endsWith("spec-req-change.ts")) {
  process.exit(main(process.argv.slice(2)));
}
