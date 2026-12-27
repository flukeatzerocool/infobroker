// tool-defaults.ts — pure reconciliation of the defaults the specification
// declares, the defaults the tool schemas apply, and the config values that
// describe the same limits (REQ-080). Role: build tool (module).
//
// No I/O here: `validate-spec` supplies the spec text, the registration source,
// and the shipped config. Every declared default is discovered in §4 and must
// be claimed by exactly one entry, so a new declaration cannot ship
// unreconciled. A declaration entry may claim several parameters — the house
// style states the six flag defaults once, as "(each default false)".

export interface DeclaredDefault {
  /** REQ whose body carries the declaration. */
  req: string;
  tool: string;
  /** Parameters the declaration covers; more than one for an "(each …)" clause. */
  params: string[];
  /** Captures the declared value, and the declared maximum when present. */
  declaration: RegExp;
}

export interface ConfigLimitPair {
  /** Dotted path into the shipped config. */
  configPath: string;
  tool: string;
  param: string;
  /**
   * Which schema field the config value must equal, or `omitted-default` when
   * the schema intentionally advertises no default and config supplies it.
   */
  field: "default" | "maximum" | "omitted-default";
}

export interface SchemaParam {
  default?: unknown;
  minimum?: number;
  maximum?: number;
}

const SEARCH_FLAGS = ["suggest", "expand", "research", "fresh", "deep", "analyze"];

export const DECLARED_DEFAULTS: DeclaredDefault[] = [
  {
    req: "REQ-020",
    tool: "search_web",
    params: ["max_results"],
    declaration: /`max_results`\s*\(default (\d+), max (\d+)\)/g,
  },
  {
    req: "REQ-020",
    tool: "search_web",
    params: ["page"],
    declaration: /`page`\s*\(default (\d+)\)/g,
  },
  {
    req: "REQ-020",
    tool: "search_web",
    params: ["safe_search"],
    declaration: /`safe_search`\s*\(default ([a-z]+)\)/g,
  },
  {
    req: "REQ-020",
    tool: "search_web",
    params: ["content_type"],
    declaration: /`content_type`\s*\(default ([a-z]+)\)/g,
  },
  {
    req: "REQ-020",
    tool: "search_web",
    params: SEARCH_FLAGS,
    declaration: /\(each default ([a-z]+)\)/g,
  },
  {
    req: "REQ-026",
    tool: "verify_claims",
    params: ["max_iterations"],
    declaration: /`max_iterations`\s*\(default (\d+), max (\d+)\)/g,
  },
  {
    req: "REQ-026",
    tool: "verify_claims",
    params: ["confidence_threshold"],
    declaration: /`confidence_threshold`\s*\(default ([\d.]+)\)/g,
  },
  {
    req: "REQ-027",
    tool: "get_citations",
    params: ["max_results"],
    declaration: /`max_results`\s*\(default (\d+), max (\d+)\)/g,
  },
  {
    req: "REQ-060a",
    tool: "manage_kb",
    params: ["max_results"],
    declaration: /\(default (\d+), max (\d+)\)/g,
  },
];

/**
 * A tool default and a config value that describe the same limit. Enumerated,
 * never inferred: `corroboration.max_iterations` is a loop bound, and matching
 * it to an unrelated `max_*` key by name would pair the wrong limits.
 */
export const CONFIG_LIMIT_PAIRS: ConfigLimitPair[] = [
  { configPath: "fetch.default_max_chars", tool: "fetch_page", param: "max_length", field: "omitted-default" },
  { configPath: "kb.max_results", tool: "manage_kb", param: "max_results", field: "maximum" },
  { configPath: "corroboration.max_iterations", tool: "verify_claims", param: "max_iterations", field: "default" },
  {
    configPath: "corroboration.confidence_threshold",
    tool: "verify_claims",
    param: "confidence_threshold",
    field: "default",
  },
];

const REQ_HEADER = /^\*\*REQ-([0-9]{3}[a-z]?) — /;
const BODY_END = /^(?:\*\*REQ-|#{2,3} )/;
const DECLARATION = /\((?:each )?default ([A-Za-z0-9.]+)(?:, max (\d+))?/g;

interface ReqBody {
  req: string;
  text: string;
}

/** §4 only: the rest of the spec describes algorithms, not tool parameters. */
function section4(spec: string): string {
  const start = spec.search(/^## §4 /m);
  if (start === -1) return "";
  const end = spec.slice(start).search(/^## §5 /m);
  return end === -1 ? spec.slice(start) : spec.slice(start, start + end);
}

function reqBodies(spec: string): ReqBody[] {
  const bodies: ReqBody[] = [];
  let current: ReqBody | undefined;
  for (const line of section4(spec).split("\n")) {
    const header = REQ_HEADER.exec(line);
    if (header) {
      current = { req: `REQ-${header[1]!}`, text: "" };
      bodies.push(current);
      continue;
    }
    if (BODY_END.test(line)) {
      current = undefined;
      continue;
    }
    if (current) current.text += `${line}\n`;
  }
  return bodies;
}

function coerce(token: string): unknown {
  if (token === "true") return true;
  if (token === "false") return false;
  if (/^-?\d+(?:\.\d+)?$/.test(token)) return Number(token);
  return token;
}

/**
 * The body of a named `const <name> = z.object({...})` declaration, from just
 * after the opening brace to the schema's own closing brace at column 0. Accepts
 * both a bare object and a `.passthrough()` object, and never runs past the
 * declaration into a later schema. An unrecognised closing form returns
 * `undefined` so the caller treats the declaration as unresolved and the
 * reconciliation fails loudly instead of reading a later schema's defaults.
 */
function namedSchemaBody(source: string, name: string): string | undefined {
  const marker = `const ${name} = z.object({`;
  const decl = source.indexOf(marker);
  if (decl === -1) return undefined;
  const open = decl + marker.length;
  // The first column-0 closing brace ends the declaration, whatever its
  // suffix. A suffix other than `;` or `.passthrough();` is not a schema form
  // this reader understands, so it returns undefined rather than slicing on
  // into a later declaration.
  const close = source.indexOf("\n})", open);
  if (close === -1) return undefined;
  const lineEnd = source.indexOf("\n", close + 3);
  const suffix = source.slice(close + 3, lineEnd === -1 ? undefined : lineEnd).trim();
  if (suffix !== ";" && suffix !== ".passthrough();") return undefined;
  return source.slice(open, close);
}

/** Readings of one parameter's zod chain in the registration source. */
export function schemaParam(schemaSource: string, tool: string, param: string): SchemaParam | undefined {
  const blocks = schemaSource.split(/(?:server\.registerTool|instrumentTool)\(\s*"infobroker_/).slice(1);
  let block = blocks.find((b) => b.startsWith(`${tool}"`));
  if (block === undefined) return undefined;
  let at = block.indexOf(`\n      ${param}:`);
  if (at === -1) {
    // A tool may register a named schema (`inputSchema: SEARCH_WEB_INPUT`)
    // built as `z.object({...})`, with or without `.passthrough()`. Resolve
    // the reference so the parameter chains are still read from the
    // declaration, stopping at that declaration's own closing brace.
    const ref = /inputSchema:\s*([A-Za-z_][A-Za-z0-9_]*)\s*,/.exec(block);
    const body = ref ? namedSchemaBody(schemaSource, ref[1]!) : undefined;
    if (body !== undefined) {
      block = body;
      at = block.indexOf(`\n      ${param}:`);
      if (at === -1) at = block.indexOf(`\n  ${param}:`);
    }
  }
  if (at === -1) return undefined;
  const rest = block.slice(at + 1);
  const next = rest.search(/\n {6}[A-Za-z_][A-Za-z0-9_]*:/);
  const chain = next === -1 ? rest : rest.slice(0, next);
  const read = (re: RegExp): number | undefined => {
    const m = re.exec(chain);
    return m ? Number(m[1]) : undefined;
  };
  const dflt = /\.default\((true|false|-?\d+(?:\.\d+)?|"[^"]*"|'[^']*')\)/.exec(chain);
  const out: SchemaParam = {};
  if (dflt) {
    const raw = dflt[1]!;
    out.default = raw.startsWith('"') || raw.startsWith("'") ? raw.slice(1, -1) : coerce(raw);
  }
  const min = read(/\.min\((-?\d+(?:\.\d+)?)\)/);
  const max = read(/\.max\((-?\d+(?:\.\d+)?)\)/);
  if (min !== undefined) out.minimum = min;
  if (max !== undefined) out.maximum = max;
  return out;
}

/**
 * Every `(default …)` / `(each default …)` in §4 that no declaration entry
 * claims. Returns one message per unclaimed declaration, naming its REQ.
 */
export function unreconciledSpecDefaults(spec: string): string[] {
  const bodies = reqBodies(spec);
  const claimed = new Set<string>();
  const problems: string[] = [];

  for (const entry of DECLARED_DEFAULTS) {
    const body = bodies.find((b) => b.req === entry.req);
    if (body === undefined) {
      problems.push(`REQ-080: declaration entry for ${entry.req} names a REQ body that does not exist`);
      continue;
    }
    const re = new RegExp(entry.declaration.source, entry.declaration.flags);
    let matches = 0;
    for (let m = re.exec(body.text); m !== null; m = re.exec(body.text)) {
      matches += 1;
      // The entry's regex may start at the parameter name; the claim key is the
      // declaration's own "(" so it lines up with the discovery scan below.
      const at = body.text.indexOf("(", m.index);
      claimed.add(`${entry.req}:${at}`);
    }
    if (matches === 0) {
      problems.push(`REQ-080: ${entry.req} no longer declares the default for ${entry.tool}.${entry.params.join(",")}`);
    } else if (matches > 1) {
      problems.push(`REQ-080: ${entry.req} declares the default for ${entry.tool}.${entry.params.join(",")} ${matches} times`);
    }
  }

  for (const body of bodies) {
    const re = new RegExp(DECLARATION.source, DECLARATION.flags);
    for (let m = re.exec(body.text); m !== null; m = re.exec(body.text)) {
      if (!claimed.has(`${body.req}:${m.index}`)) {
        problems.push(
          `REQ-080: ${body.req} declares a default ${m[0].trim()}) that no declaration entry reconciles`,
        );
      }
    }
  }
  return problems;
}

function dotted(config: unknown, path: string): unknown {
  let cursor: unknown = config;
  for (const key of path.split(".")) {
    if (typeof cursor !== "object" || cursor === null) return undefined;
    cursor = (cursor as Record<string, unknown>)[key];
  }
  return cursor;
}

export interface ReconcileInput {
  spec: string;
  schemaSource: string;
  config: unknown;
}

/** Schema-vs-spec, max-vs-spec, and config-pair divergences (REQ-080). */
export function reconcile({ spec, schemaSource, config }: ReconcileInput): string[] {
  const problems: string[] = [...unreconciledSpecDefaults(spec)];
  const bodies = reqBodies(spec);

  for (const entry of DECLARED_DEFAULTS) {
    const body = bodies.find((b) => b.req === entry.req);
    if (body === undefined) continue;
    const re = new RegExp(entry.declaration.source, entry.declaration.flags);
    const m = re.exec(body.text);
    if (m === null) continue;
    const declared = coerce(m[1]!);
    const declaredMax = m[2] === undefined ? undefined : Number(m[2]);
    for (const param of entry.params) {
      const schema = schemaParam(schemaSource, entry.tool, param);
      if (schema === undefined || schema.default === undefined) {
        problems.push(
          `REQ-080: ${entry.tool}.${param} applies no schema default; ${entry.req} declares ${String(declared)}`,
        );
        continue;
      }
      if (schema.default !== declared) {
        problems.push(
          `REQ-080: ${entry.tool}.${param} schema default ${String(schema.default)} diverges from ${entry.req}'s declared ${String(declared)}`,
        );
      }
      if (declaredMax !== undefined && schema.maximum !== declaredMax) {
        problems.push(
          `REQ-080: ${entry.tool}.${param} schema maximum ${String(schema.maximum)} diverges from ${entry.req}'s declared max ${declaredMax}`,
        );
      }
    }
  }

  for (const pair of CONFIG_LIMIT_PAIRS) {
    const configured = dotted(config, pair.configPath);
    const schema = schemaParam(schemaSource, pair.tool, pair.param);
    if (pair.field === "omitted-default") {
      if (typeof configured !== "number") {
        problems.push(
          `REQ-080: config ${pair.configPath} (${String(configured)}) is not a number for ${pair.tool}.${pair.param}`,
        );
      } else if (schema?.default !== undefined) {
        problems.push(
          `REQ-080: ${pair.tool}.${pair.param} advertises a fixed default ${String(schema.default)} but config ${pair.configPath} supplies it`,
        );
      }
      continue;
    }
    const applied = pair.field === "default" ? schema?.default : schema?.maximum;
    if (typeof configured !== "number" || typeof applied !== "number") {
      problems.push(
        `REQ-080: config ${pair.configPath} (${String(configured)}) or ${pair.tool}.${pair.param} ${pair.field} (${String(applied)}) is not a number`,
      );
      continue;
    }
    if (configured !== applied) {
      problems.push(
        `REQ-080: config ${pair.configPath} is ${configured} but ${pair.tool}.${pair.param} ${pair.field} is ${applied}`,
      );
    }
  }

  return problems;
}
