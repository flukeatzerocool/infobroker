// tool-source.ts — gate helper (module): the concatenated source of the tool
// registration surface, so the spec, README, and defaults gates keep resolving
// after the registrations move out of src/index.ts.

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

export function toolSourceFiles(root: string): string[] {
  const out: string[] = [];
  const index = join(root, "src", "index.ts");
  if (existsSync(index)) out.push(index);
  const dir = join(root, "src", "tools");
  if (existsSync(dir)) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
        out.push(join(dir, entry.name));
      }
    }
  }
  return out.sort();
}

export function readToolRegistrationSource(root: string): string {
  return toolSourceFiles(root).map((file) => readFileSync(file, "utf-8")).join("\n");
}
