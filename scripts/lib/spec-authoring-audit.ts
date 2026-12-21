// spec-authoring-audit.ts — gate helper: narrow deterministic spec authoring checks.
//
// Role: gate helper (pure; called by scripts/validate-spec.ts; mutates nothing).
// Purpose: catch recurring REQ-body authoring defects (score recipes, HTML tag
// catalogues, lifecycle deferral phrases, transaction mechanics) and §D group
// note / Primary-REQ mismatches that earlier read-throughs found late.
// Exit contract: each audit returns a finding list; validate-spec decides exits.

export type AuthoringRule =
  | "score-recipe"
  | "tag-catalogue"
  | "lifecycle-deferral"
  | "transaction-mechanics";

export interface AuthoringFinding {
  id: string;
  rule: AuthoringRule;
  message: string;
}

interface RuleDef {
  rule: AuthoringRule;
  pattern: RegExp;
  description: string;
}

const RULES: readonly RuleDef[] = [
  {
    rule: "score-recipe",
    pattern: /[≥≤]\s*\d+\.\d+|\b\d+\s+decimals?\b|\b\d+\s+decimal\s+places?\b/i,
    description: "states a score recipe (decimal threshold or decimal precision)",
  },
  {
    rule: "tag-catalogue",
    pattern: /<\s*(?:script|nav|header|footer|noscript|iframe)\b/i,
    description: "enumerates an HTML element tag catalogue",
  },
  {
    rule: "lifecycle-deferral",
    pattern: /deferred to a future configuration version|future configuration version|not yet enforced/i,
    description: "defers lifecycle enforcement to a future version",
  },
  {
    rule: "transaction-mechanics",
    pattern: /savepoint|yield between|bounded transactions|BEGIN IMMEDIATE/i,
    description: "prescribes transaction mechanics",
  },
];

/**
 * Audit one REQ body for the narrow recurring authoring defects. Tool-signature
 * bodies (those declaring `Parameters:`) are exempt.
 */
export function auditReqAuthoring(id: string, body: string): AuthoringFinding[] {
  if (body.includes("Parameters:")) return [];
  const findings: AuthoringFinding[] = [];
  for (const rule of RULES) {
    const match = rule.pattern.exec(body);
    if (match) {
      findings.push({
        id,
        rule: rule.rule,
        message: `${id}: REQ body ${rule.description} ("${match[0]}") — spec authoring audit (${rule.rule})`,
      });
    }
  }
  return findings;
}

export type GroupNoteRule = "group-note-absent" | "group-note-range";

export interface GroupNoteFinding {
  rule: GroupNoteRule;
  group: number;
  message: string;
}

const REQ_ID_RE = /\bREQ-\d{3}[a-z]?\b/g;
const REQ_RANGE_RE = /\bREQ-(\d{3})([a-z]?)\s*[–-]\s*(?:REQ-)?(\d{3})([a-z]?)\b/g;

function extractReqIds(text: string): string[] {
  return [...text.matchAll(REQ_ID_RE)].map((m) => m[0]);
}

function pad(n: number): string {
  return String(n).padStart(3, "0");
}

/** Expand a range like `REQ-114–120a` within its base numeric series. */
function expandRange(startBase: number, startSuffix: string, endBase: number, endSuffix: string): string[] {
  const ids: string[] = [];
  if (endBase < startBase) return ids;
  for (let n = startBase; n <= endBase; n += 1) {
    ids.push(`REQ-${pad(n)}`);
    if (n === startBase && startSuffix) ids.push(`REQ-${pad(n)}${startSuffix}`);
    if (n === endBase && endSuffix) ids.push(`REQ-${pad(n)}${endSuffix}`);
  }
  return [...new Set(ids)];
}

function parseGroupTable(body: string): Map<number, Set<string>> {
  const table = new Map<number, Set<string>>();
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("|")) continue;
    const cells = line
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim());
    const groupNum = Number(cells[0]);
    if (!Number.isInteger(groupNum) || groupNum < 1) continue;
    const primary = cells[3] ?? "";
    table.set(groupNum, new Set(extractReqIds(primary)));
  }
  return table;
}

/** Collect the §D note bullets that carry a `**Group N**` marker. */
function noteBlocks(body: string): string[] {
  const blocks: string[] = [];
  let current: string[] | null = null;
  for (const line of body.split("\n")) {
    if (/^-\s+/.test(line)) {
      if (current) blocks.push(current.join("\n"));
      current = [line];
    } else if (current) {
      if (line.trim() === "") {
        blocks.push(current.join("\n"));
        current = null;
      } else if (/^\s/.test(line)) {
        current.push(line);
      } else {
        blocks.push(current.join("\n"));
        current = null;
      }
    }
  }
  if (current) blocks.push(current.join("\n"));
  return blocks.filter((block) => /\*\*Group\s+\d+\*\*/.test(block));
}

/**
 * Compare §D `**Group N**` note references against the §D group table's
 * Primary REQs. Reports referenced members absent from the group's table row
 * and ranges that sweep in IDs belonging to another group.
 */
export function auditGroupNotes(specText: string): GroupNoteFinding[] {
  const heading = /^## §D Appendix: Feature Taxonomy\s*$/m.exec(specText);
  if (!heading) return [];
  const rest = specText.slice(heading.index + heading[0].length);
  const nextHeading = rest.search(/^## /m);
  const body = nextHeading < 0 ? rest : rest.slice(0, nextHeading);

  const table = parseGroupTable(body);
  const tableIdsByGroup = table;
  const groupOf = new Map<string, number>();
  for (const [group, ids] of table) {
    for (const id of ids) groupOf.set(id, group);
  }

  const findings: GroupNoteFinding[] = [];
  const seen = new Set<string>();
  const push = (rule: GroupNoteRule, group: number, message: string): void => {
    const key = `${rule}|${group}|${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ rule, group, message });
  };

  for (const block of noteBlocks(body)) {
    const mentions: Array<{ group: number; start: number; end: number }> = [];
    const mentionRe = /\bGroup\s+(\d+)\b/g;
    for (let m = mentionRe.exec(block); m !== null; m = mentionRe.exec(block)) {
      mentions.push({ group: Number(m[1]), start: m.index, end: m.index + m[0].length });
    }
    for (let i = 0; i < mentions.length; i += 1) {
      const { group } = mentions[i]!;
      const next = mentions[i + 1]?.start ?? block.length;
      const segment = block.slice(mentions[i]!.end, next);
      const ranges: Array<{ raw: string; startBase: number; endBase: number; ids: string[] }> = [];
      let textWithoutRanges = segment;
      for (const rm of segment.matchAll(REQ_RANGE_RE)) {
        const startBase = Number(rm[1]);
        const endBase = Number(rm[3]);
        const ids = expandRange(startBase, rm[2] ?? "", endBase, rm[4] ?? "");
        ranges.push({ raw: rm[0], startBase, endBase, ids });
        textWithoutRanges = textWithoutRanges.replace(rm[0], " ");
      }
      const groupIds = tableIdsByGroup.get(group) ?? new Set<string>();

      for (const id of extractReqIds(textWithoutRanges)) {
        if (groupIds.has(id)) continue;
        const other = groupOf.get(id);
        push(
          "group-note-absent",
          group,
          `Group ${group} note cites ${id}, which is not in the §D group table Primary REQs${other ? ` (it is a Group ${other} REQ)` : ""}`,
        );
      }

      for (const range of ranges) {
        for (const id of range.ids) {
          if (groupIds.has(id)) continue;
          const other = groupOf.get(id);
          if (other !== undefined && other !== group) {
            push(
              "group-note-range",
              group,
              `Group ${group} note range ${range.raw} sweeps in ${id} from Group ${other}`,
            );
          } else {
            push(
              "group-note-absent",
              group,
              `Group ${group} note range ${range.raw} cites ${id}, which is not in the §D group table Primary REQs`,
            );
          }
        }
        // Also catch lettered table IDs whose base number falls inside the span.
        for (const [id, idGroup] of groupOf) {
          if (idGroup === group) continue;
          const base = Number(/^REQ-(\d{3})/.exec(id)?.[1] ?? "");
          if (Number.isInteger(base) && base >= range.startBase && base <= range.endBase) {
            if (range.ids.includes(id)) continue;
            push(
              "group-note-range",
              group,
              `Group ${group} note range ${range.raw} sweeps in ${id} from Group ${idGroup}`,
            );
          }
        }
      }
    }
  }
  return findings;
}
