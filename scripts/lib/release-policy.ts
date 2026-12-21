// release-policy — pure release decisions for the push pipeline.
//
// Role: library + CLI. Holds the three decisions that must not be improvised in
// shell: (1) what to do with a version tag, (2) whether a step range may
// commit and push, and (3) how a run's changed paths split into convention
// commits. All are pure functions so they are unit-testable without running the
// pipeline; the CLI wrapper lets push-pipeline.sh call them.
//
// Exit codes: 0 = decision printed, 1 = usage error, 2 = unexpected error.

import { readFileSync } from "node:fs";

export type TagActionKind = "create" | "move" | "keep" | "refuse";

export interface RemoteTagTarget {
  name: string;
  target: string | null;
}

export interface TagState {
  /** Version being released (package.json at release time). */
  currentVersion: string;
  /** Full SHA of the commit about to be published. */
  headSha: string;
  /** Whether refs/tags/v<currentVersion> exists locally. */
  tagExists: boolean;
  /** package.json version recorded at that tag, or null when unreadable. */
  tagVersion: string | null;
  /** Whether the existing tag is an ancestor of HEAD. */
  isAncestor: boolean;
  /** Commit the local tag resolves to, or null when unreadable/absent. */
  localTagCommit: string | null;
  /** Each participating remote's tag target commit, or null when absent. */
  remoteTargets: RemoteTagTarget[];
}

export interface TagDecision {
  action: TagActionKind;
  reason: string;
}

/**
 * tagAction — publication is idempotent per participating remote, and a
 * published tag is immutable.
 *
 * A tag present on any participating remote at a commit other than HEAD is
 * refused: a correction is a new version. When every present remote target is
 * HEAD, the tag is satisfied ("keep") and the shell aligns only the local tag;
 * no remote tag is ever moved. With no present remote target, the existing
 * local-only retry rules apply (create, or move an ancestor carrying the same
 * version). D-092 records the immutability ruling.
 */
export function tagAction(state: TagState): TagDecision {
  const tag = `v${state.currentVersion}`;
  const present = state.remoteTargets.filter((remote) => remote.target !== null);
  const different = present.find((remote) => remote.target !== state.headSha);
  if (different) {
    return {
      action: "refuse",
      reason: `${tag} is already published; a correction is a new version, never a moved tag`,
    };
  }
  if (present.length > 0) {
    if (state.tagExists && state.localTagCommit === null) {
      return {
        action: "refuse",
        reason: `${tag} exists locally but its commit is unreadable; delete the local tag or bump the version`,
      };
    }
    if (state.tagExists && state.localTagCommit !== state.headSha) {
      return {
        action: "keep",
        reason: `${tag} is published at HEAD; aligning the local-only tag to HEAD`,
      };
    }
    return {
      action: "keep",
      reason: `${tag} is already published at HEAD`,
    };
  }
  if (!state.tagExists) {
    return { action: "create", reason: `no ${tag} tag yet` };
  }
  if (state.tagVersion === null) {
    return {
      action: "refuse",
      reason: `${tag} exists locally but its package.json version is unreadable; delete the local tag or bump the version`,
    };
  }
  if (state.tagVersion !== state.currentVersion) {
    return {
      action: "refuse",
      reason: `${tag} points at code version ${state.tagVersion}, not ${state.currentVersion}; delete the local tag or bump the version`,
    };
  }
  if (!state.isAncestor) {
    return {
      action: "refuse",
      reason: `${tag} exists locally and is not an ancestor of HEAD; delete the local tag or bump the version`,
    };
  }
  return {
    action: "move",
    reason: `${tag} is local-only (an interrupted publish); moving it onto HEAD`,
  };
}

export interface PublishPlanRemote {
  name: string;
  branchTarget: string | null;
  tagTarget: string | null;
}

export interface PublishPlanInput {
  headSha: string;
  branch: string;
  tag: string;
  remotes: PublishPlanRemote[];
}

export interface PublishPlan {
  needsPush: boolean;
  pushes: Array<{ remote: string; refspecs: string[] }>;
}

/**
 * publishPlan — the minimal per-remote refspecs needed to publish HEAD.
 * A remote is omitted when its branch and tag already match HEAD.
 */
export function publishPlan(input: PublishPlanInput): PublishPlan {
  const pushes: Array<{ remote: string; refspecs: string[] }> = [];
  for (const remote of input.remotes) {
    const refspecs: string[] = [];
    if (remote.branchTarget !== input.headSha) {
      refspecs.push(`refs/heads/${input.branch}:refs/heads/${input.branch}`);
    }
    if (remote.tagTarget !== input.headSha) {
      refspecs.push(`refs/tags/${input.tag}:refs/tags/${input.tag}`);
    }
    if (refspecs.length > 0) pushes.push({ remote: remote.name, refspecs });
  }
  return { needsPush: pushes.length > 0, pushes };
}

export interface RunModeInput {
  start?: string;
  end?: string;
  commit?: boolean;
  noCommit?: boolean;
  noPush?: boolean;
}

export type RunMode =
  | { ok: true; noCommit: boolean; noPush: boolean }
  | { ok: false; error: string };

/**
 * resolveRunMode — a step range is a testing run unless the caller explicitly
 * asks to publish with --commit, and a truncated range (`--to`) never
 * publishes: the tree it leaves behind is not a complete release.
 */
export function resolveRunMode(input: RunModeInput): RunMode {
  const start = input.start ?? "";
  const end = input.end ?? "";
  if (end && input.commit) {
    return {
      ok: false,
      error: "--commit cannot be combined with --to: a truncated run never publishes.",
    };
  }
  if (end) return { ok: true, noCommit: true, noPush: true };
  if (start && !input.commit) return { ok: true, noCommit: true, noPush: true };
  return {
    ok: true,
    noCommit: Boolean(input.noCommit),
    noPush: Boolean(input.noPush),
  };
}

// ── Commit plan ─────────────────────────────────────────────────────────────
export interface PlannedCommit {
  key: string;
  subject: string;
  paths: string[];
}

export interface CommitPlanInput {
  /** Every path the run changed (added, modified, deleted). */
  paths: string[];
  /** Run date, YYYY-MM-DD; used in the per-bucket subject. */
  date: string;
  /** Release version; used in the release commit subject. */
  version: string;
  /**
   * Whether this run changed the version. Only then does the CHANGELOG entry
   * belong to a release commit; a docs-only CHANGELOG edit is documentation.
   */
  versionChanged?: boolean;
}

/** Bucket order follows AGENTS.md: spec → source+tests → pipeline → docs → release. */
const BUCKET_ORDER = ["spec", "source", "tests", "pipeline", "docs", "release"] as const;

const DOC_PATHS = new Set(["README.md", "DECISIONS.md", "ROADMAP.md", "AGENTS.md"]);

function isTestPath(path: string): boolean {
  return /\.test\.(ts|tsx|js|mjs)$/.test(path) || path.startsWith("test-fixtures/");
}

function isPipelinePath(path: string): boolean {
  return (
    path.startsWith("scripts/") ||
    path.startsWith(".githooks/") ||
    path.startsWith(".github/") ||
    path.startsWith("bin/")
  );
}

function bucketFor(path: string): string {
  if (path === "infobroker.md") return "spec";
  // A test travels with the area it tests ("source plus its tests"): splitting
  // a test into an earlier commit than its module would break that commit.
  if (path.startsWith("src/")) return "source";
  if (isPipelinePath(path)) return "pipeline";
  if (isTestPath(path)) return "tests";
  if (DOC_PATHS.has(path) || path.startsWith("skills/")) return "docs";
  return "release";
}

function subjectFor(key: string, input: CommitPlanInput): string {
  if (key === "release") return `Release: ${input.version}`;
  const label = key.charAt(0).toUpperCase() + key.slice(1);
  return `${label}: update for ${input.date}`;
}

/**
 * planCommits — deterministic path→bucket plan for a split commit series.
 *
 * Every input path lands in exactly one bucket, buckets are emitted in the
 * fixed convention order with empty buckets omitted, and the release bucket is
 * always last. The caller rewinds the version stamps before the earlier
 * commits, so a spec/source/docs file carries only its content hunks and its
 * stamp hunk falls out of the final `git add` — no partial-file staging is
 * needed. `CHANGELOG.md` is the one exception: its new entry is never rewound,
 * so it always travels with the release commit.
 */
export function planCommits(input: CommitPlanInput): PlannedCommit[] {
  const buckets = new Map<string, string[]>();
  for (const path of input.paths) {
    if (!path) continue;
    const key =
      path === "CHANGELOG.md" ? (input.versionChanged === false ? "docs" : "release") : bucketFor(path);
    const list = buckets.get(key);
    if (!list) buckets.set(key, [path]);
    else if (!list.includes(path)) list.push(path);
  }
  return BUCKET_ORDER.filter((key) => (buckets.get(key)?.length ?? 0) > 0).map((key) => ({
    key,
    subject: subjectFor(key, input),
    paths: buckets.get(key) ?? [],
  }));
}

// ── CLI ─────────────────────────────────────────────────────────────────────
// tag-action   --current <v> --exists <0|1> --remote-exists <0|1> --tag-version <v|-> --ancestor <0|1>
//   → prints "<action>|<reason>"
// commit-plan  --paths-file <f> --date <YYYY-MM-DD> --version <v> [--version-changed <0|1>]
//   → prints "key<TAB>subject<TAB>path" lines, one per path, in commit order
// run-mode     --start <s|-> --end <s|-> --commit <0|1> --no-commit <0|1> --no-push <0|1>
//   → prints "ok|<noCommit>|<noPush>" or "error|<message>"
function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
}

function flags(args: string[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === `--${name}` && i + 1 < args.length) {
      out.push(args[i + 1]);
      i += 1;
    }
  }
  return out;
}

function remoteTarget(value: string): string | null {
  return value === "-" ? null : value;
}

function truthy(value: string | undefined): boolean {
  return value === "1" || value === "true";
}

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  if (command === "tag-action") {
    const current = flag(rest, "current");
    const exists = flag(rest, "exists");
    const head = flag(rest, "head");
    const localTagCommit = flag(rest, "local-tag-commit");
    if (
      !current ||
      exists === undefined ||
      !head ||
      localTagCommit === undefined
    ) {
      process.stderr.write(
        "usage: release-policy tag-action --current <v> --exists <0|1> --head <sha> --local-tag-commit <sha|-> [--tag-version <v|->] [--ancestor <0|1>] [--remote-tag <name>=<sha|->]...\n",
      );
      return 1;
    }
    const remoteTargets: RemoteTagTarget[] = [];
    for (const spec of flags(rest, "remote-tag")) {
      const eq = spec.indexOf("=");
      if (eq <= 0) {
        process.stderr.write(`invalid --remote-tag value: ${spec}\n`);
        return 1;
      }
      remoteTargets.push({
        name: spec.slice(0, eq),
        target: remoteTarget(spec.slice(eq + 1)),
      });
    }
    const decision = tagAction({
      currentVersion: current,
      headSha: head,
      tagExists: truthy(exists),
      tagVersion: flag(rest, "tag-version") === "-" ? null : (flag(rest, "tag-version") ?? null),
      isAncestor: truthy(flag(rest, "ancestor")),
      localTagCommit: remoteTarget(localTagCommit),
      remoteTargets,
    });
    process.stdout.write(`${decision.action}|${decision.reason}\n`);
    return 0;
  }
  if (command === "publish-plan") {
    const head = flag(rest, "head");
    const branch = flag(rest, "branch");
    const tag = flag(rest, "tag");
    if (!head || !branch || !tag) {
      process.stderr.write(
        "usage: release-policy publish-plan --head <sha> --branch <b> --tag <t> [--remote <name>=<branchSha|->:<tagSha|->]...\n",
      );
      return 1;
    }
    const remotes: PublishPlanRemote[] = [];
    for (const spec of flags(rest, "remote")) {
      const eq = spec.indexOf("=");
      const colon = eq === -1 ? -1 : spec.indexOf(":", eq + 1);
      if (eq <= 0 || colon <= eq + 1 || colon === spec.length - 1) {
        process.stderr.write(`invalid --remote value: ${spec}\n`);
        return 1;
      }
      remotes.push({
        name: spec.slice(0, eq),
        branchTarget: remoteTarget(spec.slice(eq + 1, colon)),
        tagTarget: remoteTarget(spec.slice(colon + 1)),
      });
    }
    const plan = publishPlan({ headSha: head, branch, tag, remotes });
    if (!plan.needsPush) {
      process.stdout.write("nothing\n");
    } else {
      for (const push of plan.pushes) {
        process.stdout.write(`${push.remote}\t${push.refspecs.join(" ")}\n`);
      }
    }
    return 0;
  }
  if (command === "commit-plan") {
    const pathsFile = flag(rest, "paths-file");
    const date = flag(rest, "date");
    const version = flag(rest, "version");
    if (!pathsFile || !date || !version) {
      process.stderr.write(
        "usage: release-policy commit-plan --paths-file <f> --date <YYYY-MM-DD> --version <v> [--version-changed <0|1>]\n",
      );
      return 1;
    }
    const readLines = (path: string): string[] =>
      readFileSync(path, "utf-8")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
    const plan = planCommits({
      paths: readLines(pathsFile),
      date,
      version,
      versionChanged: flag(rest, "version-changed") === undefined ? undefined : truthy(flag(rest, "version-changed")),
    });
    for (const commit of plan) {
      for (const path of commit.paths) {
        process.stdout.write(`${commit.key}\t${commit.subject}\t${path}\n`);
      }
    }
    return 0;
  }
  if (command === "run-mode") {
    const mode = resolveRunMode({
      start: flag(rest, "start") === "-" ? "" : flag(rest, "start"),
      end: flag(rest, "end") === "-" ? "" : flag(rest, "end"),
      commit: truthy(flag(rest, "commit")),
      noCommit: truthy(flag(rest, "no-commit")),
      noPush: truthy(flag(rest, "no-push")),
    });
    process.stdout.write(
      mode.ok ? `ok|${mode.noCommit}|${mode.noPush}\n` : `error|${mode.error}\n`,
    );
    return 0;
  }
  process.stderr.write("usage: release-policy <commit-plan|run-mode|tag-action|publish-plan> [flags]\n");
  return 1;
}

if (process.argv[1]?.endsWith("release-policy.ts")) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (err) {
    process.stderr.write(`release-policy: ${(err as Error).message}\n`);
    process.exit(2);
  }
}
