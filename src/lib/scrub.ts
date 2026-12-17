// @implements REQ-111 REQ-148
// Path scrubbing helper shared by state-health and backup inventory: replace
// home, working directory, and configured config paths with `<path>` before
// exposing text in a response notice or summary.
import { homedir } from "node:os";

export function scrub(value: string): string {
  let out = value.replace(/[\r\n]+/g, " ").trim();
  const paths = [
    homedir(),
    process.cwd(),
    process.env["INFOBROKER_CONFIG"],
    process.env["INFOBROKER_CONFIG_LOCAL"],
  ].filter((p): p is string => typeof p === "string" && p.length > 1);
  for (const path of paths) out = out.split(path).join("<path>");
  return out;
}
