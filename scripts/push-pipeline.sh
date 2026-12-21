#!/usr/bin/env bash
# push-pipeline.sh — Release pipeline: spec read-through, server sync, provider
# auth sync, dead-code scan (project folder + git repo + MCP server source),
# README/refs update, an independent code review of the sync diff, one commit,
# tag, and push.
#
# Role: entry point — orchestrates the release pipeline. Exit 0 on success
# (including "committed locally, not pushed"), 1 on a gate failure or when
# human approval is required (`die`), 2 on fatal/unexpected errors.
#
# The default run commits the prepared tree once; --split-commits opts into the
# convention series. This is the deep-clean — full from-scratch server rebuild
# against the current spec, dead-code audit, and documentation refresh.
#
# Usage:
#   ./scripts/push-pipeline.sh [--dry-run] [--yes] [--no-push] [--no-commit]
#                              [--split-commits] [--no-ai]
#                              [--deep-review] [--resume] [--run-id=<id>]
#                              [--from=<step>] [--to=<step>]
#                              [--scan-ai] [--force-push] [--no-mirror]
#                              [--allow-secrets] [--commit] [--accept-ai-diff]
#                              [--verify-publish] [--help]
#   --dry-run        Non-mutating: spec audit + deterministic scans only; no AI
#                    steps, no commit, no run-log pruning. The working tree
#                    stays clean; run logs still land under TMPDIR.
#   --yes (-y)       Approve the final push without prompting (unattended/CI).
#   --no-push        Commit but skip push, tag, and mirror sync.
#   --no-commit      Run all steps (including AI edits) but stop before staging;
#                    leaves the working tree dirty for inspection.
#   --split-commits  Commit one bucket per AGENTS.md concern (spec / source /
#                    tests / pipeline / docs / release). The default is one
#                    commit for the whole change set.
#   --no-ai          Deterministic release only: skip the read-through, sync,
#                    changelog, and README steps (and the AI scan). Requires an
#                    already-prepared tree; see `npm run prep`.
#   --deep-review    Read infobroker.md end to end in one pass instead of the
#                    change set plus one rotating shard. Resets the shard cursor.
#   --commit         Allow commit and push with --from=<step>; a step range is a
#                    testing run without it. Never combines with --to.
#   --resume         Continue the newest recorded run for this repo/branch.
#                    Permitted to start from the dirty tree an interrupted run
#                    left behind; HEAD and branch must still match.
#   --run-id=<id>    Attach this invocation to a specific run directory.
#   --from=<step>    Start at a named step (readthrough|sync|auth|changelog|scan|readme).
#   --to=<step>      Stop after a named step (inclusive). A --to range never
#                    commits or pushes; it is a testing run.
#   --scan-ai        Also run the AI scan prompts (default: deterministic scan only).
#   --force-push     Force push with lease (otherwise refuse if diverged).
#   --no-mirror      Publish to origin only; skip the GitHub mirror and its CI.
#   --allow-secrets  Warn but do not block when staged content matches secret patterns.
#   --accept-ai-diff Accept an AI-modified tree without the interactive diff review.
#   --verify-publish After push, poll npm and the MCP registry for the version
#                    (PIPELINE_VERIFY_PUBLISH_SECONDS, default 30).
#   --help (-h)      Show this message.
#
# Model tiering: review-only steps (read-through, changelog, scan, README) run
# under $PIPELINE_LIGHT_AGENT (default: pipeline-fast, a non-thinking agent);
# the server sync keeps the full build agent.
#
# Recovery guide
#   Undo a push:  git revert <sha> && git push origin $(git branch --show-current)
#   Tag policy:   a published tag is never moved; publish a corrected version
#                 (D-092). Drop a local-only tag from an interrupted publish with
#                 `git tag -d v<version>` before re-running.
#   Logs:         $TMPDIR/infobroker/pipeline-logs/  (per-run timestamped)
#   Resume after a mid-pipeline failure: re-run with --resume.

set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/pipeline/lib.sh
source "$SCRIPT_DIR/pipeline/lib.sh"

# ── Usage ──
usage() {
  cat <<'EOF'
Usage: ./scripts/push-pipeline.sh [--dry-run] [--yes] [--no-push] [--no-commit]
                                  [--resume] [--run-id=<id>]
                                  [--from=<step>] [--to=<step>]
                                  [--split-commits] [--no-ai]
                                  [--deep-review] [--scan-ai]
                                  [--force-push] [--no-mirror] [--allow-secrets]
                                  [--commit] [--accept-ai-diff] [--verify-publish]
                                  [--help]

  --dry-run        Non-mutating: spec audit + deterministic scans only; no AI
                   steps, no commit, no run-log pruning. Working tree stays
                   clean; run logs still land under TMPDIR.
  --yes (-y)       Approve the final push without prompting (unattended/CI).
  --no-push        Commit but skip push, tag, and mirror sync.
  --no-commit      Run all steps (including AI edits) but stop before staging.
  --split-commits  Commit one bucket per convention (spec / source / tests /
                   pipeline / docs / release) instead of the default single
                   commit. Use only when the change needs a bisectable series.
  --no-ai          Deterministic release only: skip the read-through, sync,
                   changelog, and README steps (and the AI scan). Requires an
                   already-prepared tree; see `npm run prep`.
  --deep-review    Read infobroker.md end to end in one pass instead of the
                   change set plus one rotating shard. Resets the shard cursor.
  --commit         Allow commit and push with --from=<step>; a step range is a
                   testing run without it. Never combines with --to.
  --resume         Continue the newest recorded run for this repo/branch.
  --run-id=<id>    Attach this invocation to a specific run directory.
  --from=S         Start at step (readthrough|sync|auth|changelog|scan|readme).
  --to=S           Stop after step (inclusive); bounded ranges never commit/push.
  --scan-ai        Also run the AI scan prompts (default: deterministic only).
  --force-push     Force-push with lease if diverged.
  --no-mirror      Publish to origin only; skip the GitHub mirror (and its CI publish).
  --allow-secrets  Warn only on secret patterns.
  --accept-ai-diff Accept an AI-modified tree without the interactive diff review.
  --verify-publish After push, poll npm and the MCP registry for the version
                   (PIPELINE_VERIFY_PUBLISH_SECONDS, default 30).
  --help (-h)      Show this message.
EOF
}

# ── Flag parsing ──
DRY_RUN=false; FORCE=false; RESUME=false
FORCE_PUSH=false; ALLOW_SECRETS=false
NO_PUSH=false; SCAN_AI=false; NO_COMMIT=false; NO_MIRROR=false; COMMIT=false; NO_AI=false
ACCEPT_AI_DIFF=false; VERIFY_PUBLISH=false
SPLIT_COMMITS=false
DEEP_REVIEW=false; REVIEW_SCOPE=""; REVIEW_SHARD=""; REVIEW_SHARD_COUNT=0
START_STEP=""; END_STEP=""; RUN_ID=""

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=true ;;
    --yes|-y) FORCE=true ;;
    --resume) RESUME=true ;;
    --run-id=*) RUN_ID="${arg#--run-id=}" ;;
    --scan-ai) SCAN_AI=true ;;
    --force-push) FORCE_PUSH=true ;;
    --allow-secrets) ALLOW_SECRETS=true ;;
    --no-push) NO_PUSH=true ;;
    --no-mirror) NO_MIRROR=true ;;
    --no-commit) NO_COMMIT=true ;;
    --split-commits) SPLIT_COMMITS=true ;;
    --no-ai) NO_AI=true ;;
    --accept-ai-diff) ACCEPT_AI_DIFF=true ;;
    --verify-publish) VERIFY_PUBLISH=true ;;
    --deep-review) DEEP_REVIEW=true ;;
    --commit) COMMIT=true ;;
    --from=*) START_STEP="${arg#--from=}" ;;
    --to=*) END_STEP="${arg#--to=}" ;;
    --help|-h) usage; exit 0 ;;
    *)
      printf 'Unknown flag: %s\n\n' "$arg" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ -n "$RUN_ID" && ! "$RUN_ID" =~ ^[A-Za-z0-9._-]+$ ]]; then
  die "Invalid --run-id '${RUN_ID}': use only letters, digits, '.', '_', and '-'."
fi

# A deep review is an AI step; --no-ai has no backend to run it on.
if $DEEP_REVIEW && $NO_AI; then
  die "--deep-review needs the AI backend, which --no-ai disables. Drop one of them."
fi

# ── Paths, branch, run directory ──
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(git -C "$PROJECT_DIR" rev-parse --show-toplevel 2>/dev/null || printf '%s' "$PROJECT_DIR")"
if ! BRANCH=$(git -C "$PROJECT_DIR" symbolic-ref --short -q HEAD 2>/dev/null); then
  die "Detached HEAD is not allowed — check out a branch before running the pipeline."
fi
TIMESTAMP=$(date +%Y%m%d-%H%M%S)
PIPELINE_LOG_DIR="${TMPDIR:-/tmp}/infobroker/pipeline-logs"

# A step range is a testing run unless --commit says otherwise. `--to` truncates
# the pipeline, so it can never publish: the tree it leaves is not a release.
# The rule lives in release-policy so it is unit-tested rather than re-derived
# in shell.
RUN_MODE=$(npx tsx "$SCRIPT_DIR/lib/release-policy.ts" run-mode \
  --start "${START_STEP:--}" --end "${END_STEP:--}" \
  --commit "$($COMMIT && echo 1 || echo 0)" \
  --no-commit "$($NO_COMMIT && echo 1 || echo 0)" \
  --no-push "$($NO_PUSH && echo 1 || echo 0)") \
  || die "release-policy run-mode FAILED."
if [[ "$RUN_MODE" == error\|* ]]; then
  die "${RUN_MODE#error|}"
fi
MODE_NO_COMMIT="${RUN_MODE#ok|}"; MODE_NO_COMMIT="${MODE_NO_COMMIT%%|*}"
MODE_NO_PUSH="${RUN_MODE##*|}"
if [[ "$MODE_NO_COMMIT" == "true" && "$NO_COMMIT" == "false" ]]; then
  [[ -n "$START_STEP$END_STEP" ]] && info "Step range: forcing --no-commit and --no-push (testing mode; pass --commit to publish)."
fi
NO_COMMIT="$MODE_NO_COMMIT"
NO_PUSH="$MODE_NO_PUSH"

RESUMED=false
if [[ -n "$RUN_ID" ]]; then
  PIPELINE_RUN_DIR="$PIPELINE_LOG_DIR/run-$RUN_ID"
  [[ -f "$PIPELINE_RUN_DIR/state.json" ]] && RESUMED=true
elif [[ -n "${PIPELINE_RUN_DIR:-}" ]]; then
  [[ -f "$PIPELINE_RUN_DIR/state.json" ]] && RESUMED=true
elif $RESUME; then
  PIPELINE_RUN_DIR="$(latest_run_dir "$PIPELINE_LOG_DIR" "$REPO_ROOT" "$BRANCH" || true)"
  [[ -n "$PIPELINE_RUN_DIR" ]] || die "No resumable run for $REPO_ROOT on $BRANCH under $PIPELINE_LOG_DIR."
  RESUMED=true
else
  PIPELINE_RUN_DIR="$PIPELINE_LOG_DIR/run-${TIMESTAMP}"
fi
mkdir -p "$PIPELINE_RUN_DIR"
PIPELINE_LOG_FILE="$PIPELINE_RUN_DIR/pipeline.log"
STATE_FILE="$PIPELINE_RUN_DIR/state.json"

if $RESUMED; then
  [[ "$(json_from_file "$STATE_FILE" repo)" == "$REPO_ROOT" ]] \
    || die "Cannot resume: run directory belongs to a different repo ($(json_from_file "$STATE_FILE" repo))."
  [[ "$(json_from_file "$STATE_FILE" branch)" == "$BRANCH" ]] \
    || die "Cannot resume: run was started on branch '$(json_from_file "$STATE_FILE" branch)', now on '$BRANCH'."
  [[ "$(json_from_file "$STATE_FILE" head)" == "$(git -C "$PROJECT_DIR" rev-parse HEAD 2>/dev/null || true)" ]] \
    || die "Cannot resume: HEAD moved since the run started."
else
  state_init "$STATE_FILE" "$REPO_ROOT" "$BRANCH" "$(git -C "$PROJECT_DIR" rev-parse HEAD 2>/dev/null || true)"
fi

# ── required-tools pre-flight (before traps and lock) ───────────────────────
FAILED_PRECHECKS=""
required_tools=(node npm git npx)
# flock serializes non-dry runs; opencode/curl are only needed for AI steps.
if ! $DRY_RUN; then
  required_tools+=(flock)
fi
if ! $DRY_RUN && ! $NO_AI; then
  required_tools+=(opencode curl)
fi
for tool in "${required_tools[@]}"; do
  command -v "$tool" >/dev/null 2>&1 || FAILED_PRECHECKS="$FAILED_PRECHECKS $tool"
done
if [[ -n "$FAILED_PRECHECKS" ]]; then
  die "Pre-flight failed: missing tools:$FAILED_PRECHECKS"
fi

NODE_VERSION=$(node -v 2>/dev/null | grep -oE '[0-9]+' | head -1 || echo 0)
[[ "$NODE_VERSION" -ge 20 ]] || die "node 20+ required, found $(node -v)"

# ── Traps ──
cleanup() {
  stop_server
  # Kill only the processes this script started. `jobs -p` also names any job
  # the invoking shell owns, which a pipeline must not touch.
  local pids=()
  [[ -n "${SCAN_PID:-}" ]] && pids+=("$SCAN_PID")
  [[ -n "${SCAN_GIT_PID:-}" ]] && pids+=("$SCAN_GIT_PID")
  if (( ${#pids[@]} > 0 )); then
    kill "${pids[@]}" 2>/dev/null || true
    sleep 1
    kill -9 "${pids[@]}" 2>/dev/null || true
  fi
  release_repo_lock
}
on_err() {
  local rc=$?
  error "Unexpected failure (exit ${rc}) at line ${BASH_LINENO[0]} — see $PIPELINE_LOG_FILE"
  log_line "FATAL(unexpected): exit ${rc} at line ${BASH_LINENO[0]}"
  exit 2
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT TERM
trap on_err ERR

# ── Run lock (non-dry runs) ──────────────────────────────────────────────────
if ! $DRY_RUN; then
  acquire_repo_lock "$PROJECT_DIR"
fi

# ── dependency check ─────────────────────────────────────────────────────────
npm ls --depth=0 >/dev/null 2>&1 || die "npm dependencies missing — run 'npm install' first."

info "Pre-flight checks: PASSED"
echo ""

PROMPT_DIR="$SCRIPT_DIR/pipeline/prompts"

# Per-step output files
OUT_READTHROUGH="$PIPELINE_RUN_DIR/readthrough.txt"
OUT_SYNC="$PIPELINE_RUN_DIR/sync.txt"
OUT_CHANGELOG="$PIPELINE_RUN_DIR/changelog.txt"
OUT_SCAN="$PIPELINE_RUN_DIR/scan.txt"
OUT_SCAN_GIT="$PIPELINE_RUN_DIR/scan-git.txt"
OUT_README="$PIPELINE_RUN_DIR/readme.txt"
OUT_FIX="$PIPELINE_RUN_DIR/fix.txt"
OUT_SYNC_REVIEW="$PIPELINE_RUN_DIR/sync-review.txt"
SYNC_REVIEW_JSON="$PIPELINE_RUN_DIR/sync-review.json"

# Default timeout per opencode subprocess (seconds, 0 = no timeout)
OPC_TIMEOUT="${OPC_TIMEOUT:-1800}"
# Model tiering: full model for sync, light model for review-only steps.
PIPELINE_MODEL="${PIPELINE_MODEL:-}"
PIPELINE_LIGHT_MODEL="${PIPELINE_LIGHT_MODEL:-${PIPELINE_MODEL:-}}"
# Non-thinking agent for review-only steps (read-through, changelog, scan, README).
PIPELINE_LIGHT_AGENT="${PIPELINE_LIGHT_AGENT:-pipeline-fast}"
# Repairs apply a written disposition list, so they run on the light agent too
# unless a hard case overrides it.
PIPELINE_REPAIR_AGENT="${PIPELINE_REPAIR_AGENT:-$PIPELINE_LIGHT_AGENT}"
# Dead-code scan directories (space-separated, relative to repo root)
SCAN_DIRS="${SCAN_DIRS:-src scripts skills instructions}"
# Config-derived references, paired by index with their generators. They are
# regenerated before the spec audit and staged, because validate-spec compares
# the worktree to the index and would otherwise fail on an unstaged refresh.
GENERATED_REFS=(
  skills/infobroker/references/provider-auth.md
  skills/infobroker/references/provider-map.md
  skills/infobroker/references/provider-privacy.md
  config.schema.json
)
GENERATED_GENS=(generate-auth generate-provider-map generate-privacy generate-config-schema)
# Display-only startup snapshot. The sync block applies the deterministic
# version bump; RELEASE_VERSION and TAG_NAME are derived once after the sync
# block and reused for tag and push. This value never decides a release action.
VERSION=$(pipeline_version "$PROJECT_DIR")
# Bounded auto-repair budget per failure class. Exhaustion is a human call.
PIPELINE_FIX_ATTEMPTS="${PIPELINE_FIX_ATTEMPTS:-2}"
declare -A STEP_STATUS=()
declare -A REPAIR_ATTEMPTS=()
status_set() { STEP_STATUS["$1"]="$2"; }
# Declared before any readiness report so the --no-commit exit path is safe
# under `set -u`; set true only after a commit actually lands.
COMMITTED=false
# Set by the post-sync code review when it runs; empty when skipped, so the
# readiness report can omit the line rather than print a placeholder.
SYNC_REVIEW_COUNTS=""
# Sync completion kind: complete | no-req | skipped (set when the sync step runs).
SYNC_KIND="skipped"

if ! $RESUMED; then
  : > "$PIPELINE_LOG_FILE"
fi
log_line "===== Infobroker push pipeline — $(date +%Y-%m-%dT%H:%M:%S%z) ====="
if $RESUMED; then
  log_line "run dir: $PIPELINE_RUN_DIR (resumed)"
else
  log_line "run dir: $PIPELINE_RUN_DIR"
fi
log_line "args: ${*:-<none>}"
log_line "branch: $BRANCH  head: $(git -C "$PROJECT_DIR" rev-parse HEAD 2>/dev/null || true)"
mkdir -p "$PIPELINE_RUN_DIR/timings"

# ── State journal ────────────────────────────────────────────────────────────
# --run-id and a caller-supplied PIPELINE_RUN_DIR resume from the journal just
# like --resume; RESUMED is the resolved fact, RESUME only selects the dir.
# state_flag_get/state_flag_set/state_mark live in lib.sh.
# step_skip <key> — true if the step should be skipped (resume journal OR --from/--to).
# state_head — record the HEAD this run created, so a resume after a later step
# (e.g. a failed push) is not rejected as "HEAD moved" by its own commit.
state_head() {
  node -e '
    const fs = require("fs");
    const [p, head] = process.argv.slice(1);
    let j = {};
    try { j = JSON.parse(fs.readFileSync(p, "utf8")); } catch { j = {}; }
    j.head = head;
    fs.writeFileSync(p, JSON.stringify(j, null, 2));
  ' "$STATE_FILE" "$(git -C "$PROJECT_DIR" rev-parse HEAD 2>/dev/null || true)" 2>/dev/null || true
}
STEP_ORDER="readthrough sync auth changelog scan readme"
# Reject unknown --from/--to steps up front (before pre-flight, so a typo has
# no side effects) — an unrecognized step would otherwise silently skip nothing
# and run the whole pipeline.
validate_step() {
  [[ -z "$1" ]] && return 0
  [[ " $STEP_ORDER " == *" $1 "* ]] || die "Unknown step '$1' (valid: $STEP_ORDER)."
}
validate_step "$START_STEP"
validate_step "$END_STEP"
if [[ -n "$START_STEP" && -n "$END_STEP" ]]; then
  BEFORE_START="${STEP_ORDER%%$START_STEP*}"
  [[ " $BEFORE_START " == *" $END_STEP "* ]] && die "--from=$START_STEP is after --to=$END_STEP."
fi
step_skip() {
  # --no-ai is a deterministic release: the four AI steps cannot run, and
  # skipping sync also means the version bump belongs to the prepare step.
  if $NO_AI && [[ " readthrough sync changelog readme " == *" $1 "* ]]; then
    return 0
  fi
  should_skip_step "$STATE_FILE" "$RESUMED" "$1" "$STEP_ORDER" "$START_STEP" "$END_STEP"
}

# print_readiness_report — the pre-push proof: what ran, what was repaired,
# what changed, and what is still advisory. Every claim comes from recorded
# state, never from an assumption that a step ran.
print_readiness_report() {
  local step sha stat
  sha=$(git -C "$PROJECT_DIR" rev-parse --short HEAD 2>/dev/null || echo "none")
  stat="no commit from this run"
  if $COMMITTED; then
    stat=$(git -C "$PROJECT_DIR" diff --shortstat HEAD~1..HEAD 2>/dev/null || true)
    [[ -z "$stat" ]] && stat="no file changes in HEAD"
  fi
  local report_file="$PIPELINE_RUN_DIR/readiness.txt" label
  {
    printf '═══════════════════════════════════════════════\n'
    printf 'Readiness report\n'
    printf '═══════════════════════════════════════════════\n'
    printf '  Branch:        %s\n' "$BRANCH"
    printf '  Version:       %s\n' "${RELEASE_VERSION:-$VERSION}"
    printf '  HEAD:          %s (%s)\n' "$sha" "$stat"
    if $DEEP_REVIEW; then
      printf '  Review:        deep (whole spec)\n'
    elif [[ -n "$REVIEW_SHARD" ]]; then
      printf '  Review:        change set + shard %s/%s\n' "$REVIEW_SHARD" "$REVIEW_SHARD_COUNT"
    fi
    for step in $STEP_ORDER; do
      printf '  %-13s %s\n' "$step:" "${STEP_STATUS[$step]:-not run}"
    done
    if ((${#REPAIR_ATTEMPTS[@]} > 0)); then
      for label in "${!REPAIR_ATTEMPTS[@]}"; do
        (( ${REPAIR_ATTEMPTS[$label]:-0} > 0 )) || continue
        printf '  repaired:      %s (%s attempt(s))\n' "$label" "${REPAIR_ATTEMPTS[$label]}"
      done
    fi
    if [[ -n "${SYNC_REVIEW_COUNTS:-}" ]]; then
      printf '  Code review:   %s\n' "$SYNC_REVIEW_COUNTS"
    fi
    printf '  Scan findings: %s\n' "${SCAN_FINDINGS:-?}"
    printf '  Fixtures:      %s stale\n' "${FIXTURE_STALE:-?}"
    printf '  Run dir:       %s\n' "$PIPELINE_RUN_DIR"
    if [[ -s "$PIPELINE_RUN_DIR/release-hygiene.txt" ]]; then
      printf '  Hygiene advisories:\n'
      sed 's/^/    /' "$PIPELINE_RUN_DIR/release-hygiene.txt"
    fi
  } > "$report_file"
  info "═══════════════════════════════════════════════"
  info "Readiness report"
  info "═══════════════════════════════════════════════"
  tail -n +4 "$report_file"
  echo ""
}

# run_forked_step <prompt.md> <out.txt> <title-suffix> [run_pipeline_step flags...]
# One AI turn in its own session, so it neither collides with the main transcript
# nor inherits the prior steps' context. Runs in a subshell: the caller sees only
# the exit code, so anything the step must persist belongs in the run directory.
run_forked_step() {
  local prompt_file="$1" out_file="$2" suffix="$3"
  shift 3
  (
    unset PIPELINE_SESSION_ID
    PIPELINE_SESSION_TITLE="${PIPELINE_SESSION_TITLE:-push-pipeline}-$suffix"
    ensure_session
    run_pipeline_step "$prompt_file" "$out_file" "$@" --retry
    exit "$OPC_RC"
  )
}

# ── clean working tree ──────────────────────────────────────────────────────
if $RESUMED; then
  # A failed run leaves its edits behind by design; resuming must accept them.
  # Snapshot the inherited diff for audit, then let the remaining gates judge it.
  { git -C "$PROJECT_DIR" status --short; git -C "$PROJECT_DIR" diff; } \
    > "$PIPELINE_RUN_DIR/resume-dirty.txt" 2>/dev/null || true
  warn "Resume: accepting the interrupted run's working tree (snapshot: resume-dirty.txt)."
else
  git -C "$PROJECT_DIR" diff --exit-code --quiet 2>/dev/null || {
    error "Working tree has unstaged changes. Commit or stash before running."
    if $NO_AI; then
      error "For a deterministic release, run 'npm run prep' and commit the result first."
    fi
    git -C "$PROJECT_DIR" status --short
    exit 1
  }
  git -C "$PROJECT_DIR" diff --cached --exit-code --quiet 2>/dev/null || {
    error "Working tree has staged changes. Commit or unstage before running."
    git -C "$PROJECT_DIR" status --short
    exit 1
  }
  info "Working tree: clean"
fi

# --no-ai publishes a tree that prep already reviewed and committed. The
# version bump and the CHANGELOG entry belong to prep, so a release that
# would ship a stale version fails here rather than after the full gate suite.
if $NO_AI; then
  if pipeline_stub_active; then
    info "Release precheck: STUBBED (hermetic harness)."
  elif ! ( cd "$PROJECT_DIR" && npm run version-sync >/dev/null 2>&1 ); then
    error "--no-ai needs a prepared tree: version and CHANGELOG are out of sync."
    error "Run 'npm run prep', review and commit the result, then 'npm run release'."
    exit 1
  else
    info "Release precheck: version and CHANGELOG are in sync (prepared tree)."
  fi
fi

# Fail fast when the local branch is behind origin, before any commit or tag.
# Skipped under --dry-run and --no-push; push-time checks remain authoritative.
if ! $DRY_RUN && ! $NO_PUSH; then
  PREFLIGHT_FORCE=false
  $FORCE_PUSH && PREFLIGHT_FORCE=true
  if ! PREFLIGHT_DIVERGENCE=$(preflight_divergence "$PROJECT_DIR" "$BRANCH" "$PREFLIGHT_FORCE"); then
    die "Local branch ${BRANCH} is behind origin by ${PREFLIGHT_DIVERGENCE#behind:} commit(s); pull/rebase or pass --force-push."
  fi
  case "$PREFLIGHT_DIVERGENCE" in
    behind:*)
      warn "Local branch ${BRANCH} is behind origin by ${PREFLIGHT_DIVERGENCE#behind:} commit(s) — proceeding with --force-push."
      ;;
    fetch-failed)
      warn "Pre-flight fetch from origin failed — push-time checks remain authoritative."
      ;;
  esac
fi

# Capture the validated starting point after the lock and clean-tree check.
RUN_START_HEAD=$(git -C "$PROJECT_DIR" rev-parse HEAD)
RUN_START_BRANCH=$(git -C "$PROJECT_DIR" symbolic-ref --short -q HEAD 2>/dev/null || printf '%s' "$BRANCH")
DRY_RUN_START_STATUS=$(git -C "$PROJECT_DIR" status --porcelain 2>/dev/null || true)

# One release base anchors every change-set check (read-through, sync,
# changelog, guards). --no-push disables the origin tag probe so a local-only
# run never touches the network.
RELEASE_BASE_PROBE=true
$NO_PUSH && RELEASE_BASE_PROBE=false
RELEASE_BASE=$(release_base_ref "$PROJECT_DIR" "$RELEASE_BASE_PROBE") \
  || die "Could not resolve the release base commit."

# A dry run must not delete prior run logs; it may still write its own.
if ! $DRY_RUN && ! $RESUMED; then
  prune_runs "$PIPELINE_LOG_DIR" "${PIPELINE_KEEP_RUNS:-10}"
fi
echo ""

# ── deterministic reference sync ────────────────────────────────────────────
# validate-spec regenerates each config-derived reference and diffs it against
# the index, so a refresh left unstaged fails the step-1 audit it is meant to
# satisfy. Generate here, stage the result, and snapshot it so step 4 can
# report an AI edit made later. A dry run stays non-mutating, --no-ai keeps its
# prepared-tree premise, and the hermetic stub has no config.json.
if ! $DRY_RUN && ! $NO_AI && ! pipeline_stub_active && [[ -f "$PROJECT_DIR/config.json" ]]; then
  assert_head_unchanged "$PROJECT_DIR" "$RUN_START_HEAD" "$RUN_START_BRANCH" "before generated-ref staging"
  REF_SNAPSHOT_DIR="$PIPELINE_RUN_DIR/generated-refs.pre-readthrough"
  mkdir -p "$REF_SNAPSHOT_DIR"
  i=0
  while (( i < ${#GENERATED_REFS[@]} )); do
    ref="${GENERATED_REFS[$i]}"
    gen="${GENERATED_GENS[$i]}"
    warn "Generating ${ref##*/} from config.json..."
    ( cd "$PROJECT_DIR" && npm run "$gen" ) >/dev/null 2>&1 || die "${gen} FAILED."
    cp "$PROJECT_DIR/$ref" "$REF_SNAPSHOT_DIR/${ref##*/}" || die "cannot snapshot $ref"
    git -C "$PROJECT_DIR" add -- "$ref" || die "cannot stage $ref"
    i=$((i + 1))
  done
fi
echo ""

# ── start persistent backend ────────────────────────────────────────────────
# All AI steps run against one `opencode serve` instance in a shared session.
# The backend starts before step 1 because the spec-audit gate has a repair
# path: if the first `npm run check` fails, repair_loop drives an AI turn, and
# run_pipeline_step needs PIPELINE_SERVER_URL/PIPELINE_SESSION_ID bound.
# A dry run and a deterministic release (--no-ai) perform no AI steps, so
# neither starts a backend — which is also why --no-ai needs no opencode.
if $DRY_RUN || $NO_AI; then
  info "Skipping the opencode backend and all AI steps."
  echo ""
else
  ensure_server
  ensure_session
  info "Driving AI steps through shared session '${PIPELINE_SESSION_ID}'"
  echo ""
fi

# ── step 1: spec audit ──────────────────────────────────────────────────────
info "═══════════════════════════════════════════════"
info "Step 1: Spec audit"
info "═══════════════════════════════════════════════"
echo ""

SAVED_ERR_TRAP=$(trap -p ERR 2>/dev/null || true)
trap - ERR
set +e
npm run lint:md >/dev/null 2>&1
SPECLINT_RC=$?
set -e
[[ -n "$SAVED_ERR_TRAP" ]] && eval "$SAVED_ERR_TRAP"
[[ $SPECLINT_RC -ne 0 ]] && warn "infobroker.md lint warnings (non-blocking)"
echo ""

warn "Running static spec preflight (typecheck + lint + validate-spec + validate-readme + script discipline + version-sync)..."
if ! run_gate "Spec audit" "$PIPELINE_RUN_DIR/check.txt" bash -c "$(static_audit_cmd)"; then
  if grep -qiE 'ENOTFOUND|ECONNREFUSED|EAI_AGAIN|network|registry|npm (ERR!)' "$PIPELINE_RUN_DIR/check.txt" 2>/dev/null; then
    die "Spec audit FAILED for an environmental reason (network/registry) — not auto-repairing. See $PIPELINE_RUN_DIR/check.txt."
  fi
  warn "Spec audit failed — attempting bounded repair..."
  # A dry run is non-mutating and has no backend; never launch an AI repair.
  if $DRY_RUN; then
    die "Spec audit FAILED (dry run: no repair). See $PIPELINE_RUN_DIR/check.txt."
  fi
  repair_loop "Spec audit" "bash -c \"\$(static_audit_cmd)\"" "$PROMPT_DIR/fix-gate.md" \
    "$PIPELINE_FIX_ATTEMPTS" "$PIPELINE_RUN_DIR/check.txt" "$PIPELINE_RUN_DIR/check-fix.txt" \
    || die "Spec audit FAILED after ${PIPELINE_FIX_ATTEMPTS} repair attempt(s)."
fi
status_set audit "passed"
echo ""
info "Spec audit: PASSED"
echo ""

# ── step 2: full spec read-through ──────────────────────────────────────────
info "═══════════════════════════════════════════════"
info "Step 2: Full spec read-through — style conformance"
info "═══════════════════════════════════════════════"
echo ""

# run_fast_spec_gates <label> <log> — the subset of `npm run check` that can
# catch spec/README/source drift after an AI edit. The single full final gate
# runs near the end, on the tree about to be committed, instead of at the start
# and after every repair.
run_fast_spec_gates() {
  local label="$1" log="$2"
  run_gate "$label" "$log" bash -c \
    'npm run typecheck && npm run validate-spec && npm run validate-readme && npm run check-script-discipline' \
    || return 1
}

# run_readthrough_pass <prompt-file> — one read-through turn plus its summary
# gate. Sets RT_CRITICAL/RT_HIGH/RT_INFO on success; dies on a failed turn, a
# missing/malformed/incomplete summary, or a summary that contradicts the
# closing token. A step can exit 0 without writing the artifact (observed
# 2026-10-22), so "?" is not an acceptable substitute for the counts.
run_readthrough_pass() {
  local prompt_file="$1"
  run_pipeline_step "$prompt_file" "$OUT_READTHROUGH" --agent "$PIPELINE_LIGHT_AGENT" --model "$PIPELINE_LIGHT_MODEL" --retry
  local rc=$OPC_RC
  [[ $rc -ne 0 ]] && die "Read-through FAILED. Check $OUT_READTHROUGH."

  local summary="$PIPELINE_RUN_DIR/readthrough.json" counts token_line tok
  if ! counts=$(summary_counts "$summary"); then
    error "Read-through wrote no parseable summary to ${summary}."
    error "The critical-finding gate cannot run without it — failing the step."
    exit 1
  fi
  read -r RT_CRITICAL RT_HIGH RT_INFO <<<"$counts"
  if [[ "$(json_from_file "$summary" status)" != "complete" ]]; then
    error "Read-through summary status is not 'complete' (${summary})."
    exit 1
  fi

  if ! require_token "$OUT_READTHROUGH" '^READTHROUGH [0-9]+ critical; [0-9]+ high; [0-9]+ info$' "READTHROUGH"; then
    die "Read-through did not emit its required closing token (${OUT_READTHROUGH})."
  fi
  token_line=$(grep -E '^READTHROUGH [0-9]+ critical; [0-9]+ high; [0-9]+ info$' "$OUT_READTHROUGH" 2>/dev/null | tail -1 || true)
  if [[ -n "$token_line" ]]; then
    read -r tok <<<"$(sed -E 's/READTHROUGH ([0-9]+) critical; ([0-9]+) high; ([0-9]+) info/\1 \2 \3/' <<<"$token_line")"
    if [[ "$tok" != "$RT_CRITICAL $RT_HIGH $RT_INFO" ]]; then
      # One bounded reconcile turn. The 2026-11-04 run died here after writing
      # the summary before finalizing its counts, discarding ~20 minutes of
      # work; rewriting the artifact is cheap, re-running the review is not.
      warn "Read-through summary disagrees with its closing token (json ${RT_CRITICAL}/${RT_HIGH}/${RT_INFO}, token ${tok}) — one reconcile turn."
      sed -e "s|<SUMMARY_JSON>|$summary|g" \
          -e "s|<READTHROUGH_TXT>|$OUT_READTHROUGH|g" \
          "$PROMPT_DIR/readthrough-reconcile.md" > "$PIPELINE_RUN_DIR/readthrough.reconcile.prompt.md"
      run_pipeline_step "$PIPELINE_RUN_DIR/readthrough.reconcile.prompt.md" \
        "$PIPELINE_RUN_DIR/readthrough.reconcile.txt" \
        --agent "$PIPELINE_REPAIR_AGENT" --model "$PIPELINE_LIGHT_MODEL"
      [[ $OPC_RC -ne 0 ]] && die "Read-through reconcile turn FAILED (exit ${OPC_RC}); summary and token still disagree."
      if ! counts=$(summary_counts "$summary"); then
        die "Read-through reconcile turn left ${summary} unparseable."
      fi
      read -r RT_CRITICAL RT_HIGH RT_INFO <<<"$counts"
      read -r tok <<<"$(sed -E 's/READTHROUGH ([0-9]+) critical; ([0-9]+) high; ([0-9]+) info/\1 \2 \3/' <<<"$token_line")"
      [[ "$tok" == "$RT_CRITICAL $RT_HIGH $RT_INFO" ]] \
        || die "Read-through summary still disagrees after one reconcile turn (json ${RT_CRITICAL}/${RT_HIGH}/${RT_INFO}, token ${tok})."
      info "Read-through: summary reconciled with its closing token."
    fi
  fi

  if (( RT_CRITICAL > 0 )); then
    error "Read-through BLOCKED: ${RT_CRITICAL} critical finding(s)."
    exit 1
  fi
}

# Compute the review scope even for a dry run, so the readiness report states
# what it would review. A skipped step (--from/--to) computes nothing.
if ! step_skip readthrough; then
  # The change set is everything since the last published release base (the
  # pipeline requires a clean tree, so git diff HEAD would be empty). Select
  # either a deep pass or the next rotating shard.
  if $DEEP_REVIEW; then
    REVIEW_SCOPE="Read infobroker.md end to end (deep review)."
    warn "Read-through scope: deep review (whole spec)."
  else
    SUBJECTS=$(git -C "$PROJECT_DIR" log --format=%B 2>/dev/null || true)
    LAST_SHARD=$(last_review_shard "$SUBJECTS")
    REVIEW_SHARD=$(next_review_shard "$LAST_SHARD")
    REVIEW_SHARD_COUNT=$(review_shard_count)
    REVIEW_SCOPE="Review the change set since ${RELEASE_BASE}, then the spec shard $(review_shard_sections "$REVIEW_SHARD")."
    info "Read-through scope: change set since ${RELEASE_BASE} + shard ${REVIEW_SHARD}/${REVIEW_SHARD_COUNT}."
  fi
fi

if $DRY_RUN || step_skip readthrough; then
  info "Read-through: SKIPPED (dry run / state journal)"
  status_set readthrough "skipped"
else
  sed -e "s|<SCOPE>|$REVIEW_SCOPE|g" \
      -e "s|<BASE_REF>|$RELEASE_BASE|g" \
      -e "s|<SUMMARY_JSON>|$PIPELINE_RUN_DIR/readthrough.json|g" \
      "$PROMPT_DIR/readthrough.md" > "$PIPELINE_RUN_DIR/readthrough.prompt.md"

  # Config-derived references were generated and snapshotted before step 1
  # (see the deterministic reference sync block). That block is the only
  # generation site; regenerating before the read-through would race an AI edit
  # and would re-dirty a tree the audit just accepted.
  warn "Launching read-through session..."
  run_readthrough_pass "$PIPELINE_RUN_DIR/readthrough.prompt.md"
  echo ""
  info "Read-through: DONE — ${RT_CRITICAL}c / ${RT_HIGH}h / ${RT_INFO}i"

  # High findings are divergences the deterministic gates cannot see. Give
  # them a bounded repair loop under the full model, re-reviewing after each
  # attempt; if high findings survive the budget, stop for human attention.
  RT_ATTEMPT=0
  while (( RT_HIGH > 0 )); do
    if (( RT_ATTEMPT >= PIPELINE_FIX_ATTEMPTS )); then
      die "Read-through still reports ${RT_HIGH} high-severity finding(s) after ${RT_ATTEMPT} repair attempt(s) — refusing to push. See $OUT_READTHROUGH and $OUT_FIX."
    fi
    RT_ATTEMPT=$((RT_ATTEMPT + 1))
    warn "Read-through: ${RT_HIGH} high-severity finding(s) — repair attempt ${RT_ATTEMPT}/${PIPELINE_FIX_ATTEMPTS}."
    rt_first="$PIPELINE_RUN_DIR/readthrough.attempt-${RT_ATTEMPT}.txt"
    rt_json="$PIPELINE_RUN_DIR/readthrough.attempt-${RT_ATTEMPT}.json"
    rt_dispositions="$PIPELINE_RUN_DIR/readthrough.fix-${RT_ATTEMPT}.json"
    cp "$OUT_READTHROUGH" "$rt_first"
    cp "$PIPELINE_RUN_DIR/readthrough.json" "$rt_json"
    sed -e "s|<READTHROUGH_TXT>|$rt_first|g" \
        -e "s|<READTHROUGH_JSON>|$rt_json|g" \
        -e "s|<DISPOSITIONS_JSON>|$rt_dispositions|g" \
        -e "s|<FIX_TXT>|$OUT_FIX|g" \
        "$PROMPT_DIR/fix-high.md" > "$PIPELINE_RUN_DIR/fix-high.prompt.md"
    run_pipeline_step "$PIPELINE_RUN_DIR/fix-high.prompt.md" "$OUT_FIX" \
      --agent "$PIPELINE_REPAIR_AGENT" --model "$PIPELINE_LIGHT_MODEL" --retry
    FIX_RC=$OPC_RC
    [[ $FIX_RC -ne 0 ]] && die "High-finding repair FAILED. Check $OUT_FIX."
    run_fast_spec_gates "Post-repair spec checks" "$PIPELINE_RUN_DIR/check-post-fix-${RT_ATTEMPT}.txt" \
      || die "Spec checks FAILED after high-finding repair."
    if ! dispositions_valid "$rt_dispositions"; then
      warn "Repair wrote no valid dispositions file (${rt_dispositions}) — the re-review sees only the dispositions text."
      printf '[]\n' > "$rt_dispositions"
    fi

    # Targeted re-review: verify the dispositions against the tree instead of
    # re-reading the whole spec, which the full read-through already did.
    sed -e "s|<DISPOSITIONS_JSON>|$rt_dispositions|g" \
        -e "s|<READTHROUGH_TXT>|$rt_first|g" \
        -e "s|<SUMMARY_JSON>|$PIPELINE_RUN_DIR/readthrough.json|g" \
        "$PROMPT_DIR/rereview.md" > "$PIPELINE_RUN_DIR/readthrough.rereview.prompt.md"
    warn "Re-reviewing the repair dispositions..."
    run_readthrough_pass "$PIPELINE_RUN_DIR/readthrough.rereview.prompt.md"
  done
  if (( RT_ATTEMPT > 0 )); then
    REPAIR_ATTEMPTS["Read-through"]="$RT_ATTEMPT"
    info "Read-through: repair cleared the high findings."
  fi
  echo ""

  if ! git -C "$PROJECT_DIR" diff --quiet -- infobroker.md src/ config.json package.json scripts/ skills/ 2>/dev/null \
      || [[ -n "$(git -C "$PROJECT_DIR" ls-files --others --exclude-standard -- src/ scripts/ skills/ 2>/dev/null)" ]]; then
    warn "Read-through changed gate-relevant files — re-verifying spec checks..."
    run_fast_spec_gates "Post-read-through spec checks" "$PIPELINE_RUN_DIR/check-post-readthrough.txt" \
      || die "Spec checks FAILED after read-through auto-fix."
    info "Post-read-through spec checks: PASSED"
  fi
  state_mark "$STATE_FILE" readthrough
  status_set readthrough "passed"
fi
echo ""

# ── step 3: server sync ─────────────────────────────────────────────────────
info "═══════════════════════════════════════════════"
info "Step 3: Server sync against spec"
info "═══════════════════════════════════════════════"
echo ""

if $DRY_RUN || step_skip sync; then
  info "Server sync: SKIPPED (dry run / state journal)"
  status_set sync "skipped"
else
  warn "Launching server sync session..."
  sed -e "s|<READTHROUGH_JSON>|$PIPELINE_RUN_DIR/readthrough.json|g" \
      -e "s|<BASE_REF>|$RELEASE_BASE|g" \
      "$PROMPT_DIR/sync.md" > "$PIPELINE_RUN_DIR/sync.prompt.md"
  run_pipeline_step "$PIPELINE_RUN_DIR/sync.prompt.md" "$OUT_SYNC" --model "$PIPELINE_MODEL" --retry
  SYNC_RC=$OPC_RC
  [[ $SYNC_RC -ne 0 ]] && die "Server sync FAILED. Check $OUT_SYNC."

  # Deterministic version bump: the sync agent no longer owns it. The journal
  # makes a crash between bump and completion safe: version_bumped skips on
  # resume, while version_bumping without version_bumped re-runs the idempotent
  # bump to completion.
  if [[ "$(state_flag_get "$STATE_FILE" version_bumped)" == "true" ]]; then
    info "Version bump: already completed in this run (version_bumped)."
  else
    state_flag_set "$STATE_FILE" version_bumping \
      || die "Cannot write version_bumping marker to $STATE_FILE."
    if ! ( cd "$PROJECT_DIR" && npm run version-bump ) >/dev/null 2>&1; then
      die "Version bump FAILED."
    fi
    state_flag_set "$STATE_FILE" version_bumped \
      || die "Cannot write version_bumped marker to $STATE_FILE."
    info "Version bump: DONE"
  fi

  if ! SYNC_KIND=$(sync_completion_kind "$OUT_SYNC"); then
    die "Server sync did not emit a complete or no-REQ completion token (${OUT_SYNC})."
  fi

  # Independent code review of the sync diff. The sync agent reviews its own
  # work in-loop (sync.md step 7), but a self-report is not evidence: this pass
  # runs in a forked session, writes an artifact, and gates the run. Skipped
  # when the run changed no source or configuration — the common docs-only case.
  SYNC_SRC_STATUS="$(git -C "$PROJECT_DIR" status --porcelain --untracked-files=all -- src config.json)"
  if [[ "$(sync_review_required "$PROJECT_DIR")" == "true" ]]; then
    SYNC_REV_ATTEMPT=0
    SYNC_REV_PROMPT="$PIPELINE_RUN_DIR/sync-review.prompt.md"
    SYNC_REV_DISPOSITIONS="$PIPELINE_RUN_DIR/sync-review-dispositions.json"
    sed -e "s|<SYNC_REVIEW_JSON>|$SYNC_REVIEW_JSON|g" "$PROMPT_DIR/sync-review.md" > "$SYNC_REV_PROMPT"
    while :; do
      # Delete the artifact before every reviewer turn. A turn that exits 0
      # without writing must fail the gate, not pass on the previous attempt's
      # counts (the read-through reuses its summary across a reconcile turn).
      rm -f "$SYNC_REVIEW_JSON"
      warn "Independent code review of the sync diff (attempt $((SYNC_REV_ATTEMPT + 1)))..."
      if ! run_forked_step "$SYNC_REV_PROMPT" "$OUT_SYNC_REVIEW" "sync-review" --model "$PIPELINE_MODEL"; then
        die "Code review FAILED. Check $OUT_SYNC_REVIEW."
      fi

      if ! SYNC_REV_COUNTS=$(summary_counts "$SYNC_REVIEW_JSON"); then
        die "Code review wrote no parseable summary to ${SYNC_REVIEW_JSON}; the gate cannot run without it."
      fi
      read -r SYNC_CRITICAL SYNC_HIGH SYNC_INFO <<<"$SYNC_REV_COUNTS"
      if [[ "$(json_from_file "$SYNC_REVIEW_JSON" status)" != "complete" ]]; then
        die "Code review summary status is not 'complete' (${SYNC_REVIEW_JSON})."
      fi
      SYNC_REVIEW_COUNTS="${SYNC_CRITICAL} c / ${SYNC_HIGH} h / ${SYNC_INFO} i"
      # The artifact is authoritative. A token that disagrees is cosmetic here:
      # unlike the read-through, the JSON is the gate.
      SYNC_REV_TOKEN=$(grep -oE 'SYNC REVIEW [0-9]+ critical; [0-9]+ high; [0-9]+ info' "$OUT_SYNC_REVIEW" 2>/dev/null | tail -1 || true)
      if [[ -n "$SYNC_REV_TOKEN" ]]; then
        SYNC_REV_EXPECTED="SYNC REVIEW ${SYNC_CRITICAL} critical; ${SYNC_HIGH} high; ${SYNC_INFO} info"
        [[ "$SYNC_REV_TOKEN" == "$SYNC_REV_EXPECTED" ]] \
          || warn "Code review: closing token disagrees with the artifact (${SYNC_REV_TOKEN}) — artifact wins."
      else
        warn "Code review: no closing token in $OUT_SYNC_REVIEW — artifact is authoritative."
      fi

      SYNC_REV_DECISION=$(review_gate_decision "$SYNC_CRITICAL" "$SYNC_HIGH" "$SYNC_REV_ATTEMPT" "$PIPELINE_FIX_ATTEMPTS")
      case "$SYNC_REV_DECISION" in
        pass)
          info "Code review: PASSED — ${SYNC_REVIEW_COUNTS}"
          break
          ;;
        halt)
          die "Code review BLOCKED: ${SYNC_CRITICAL} critical finding(s). See $OUT_SYNC_REVIEW."
          ;;
        giveup)
          die "Code review: ${SYNC_HIGH} high finding(s) after ${SYNC_REV_ATTEMPT} repair attempt(s). See $OUT_SYNC_REVIEW and $PIPELINE_RUN_DIR/sync-review-fix.txt."
          ;;
        repair)
          SYNC_REV_ATTEMPT=$((SYNC_REV_ATTEMPT + 1))
          warn "Code review: ${SYNC_HIGH} high finding(s) — repair attempt ${SYNC_REV_ATTEMPT}/${PIPELINE_FIX_ATTEMPTS}."
          sed -e "s|<SYNC_REVIEW_TXT>|$OUT_SYNC_REVIEW|g" \
              -e "s|<SYNC_REVIEW_JSON>|$SYNC_REVIEW_JSON|g" \
              -e "s|<DISPOSITIONS_JSON>|$SYNC_REV_DISPOSITIONS|g" \
              -e "s|<FIX_TXT>|$PIPELINE_RUN_DIR/sync-review-fix.txt|g" \
              "$PROMPT_DIR/fix-review.md" > "$PIPELINE_RUN_DIR/fix-review.prompt.md"
          run_pipeline_step "$PIPELINE_RUN_DIR/fix-review.prompt.md" "$PIPELINE_RUN_DIR/sync-review-fix.txt" \
            --agent "$PIPELINE_REPAIR_AGENT" --model "$PIPELINE_LIGHT_MODEL" --retry
          [[ $OPC_RC -ne 0 ]] && die "Code review repair FAILED. Check $PIPELINE_RUN_DIR/sync-review-fix.txt."
          ;;
      esac
    done
    if (( SYNC_REV_ATTEMPT > 0 )); then
      REPAIR_ATTEMPTS["Code review"]="$SYNC_REV_ATTEMPT"
    fi
  else
    if [[ -n "$SYNC_SRC_STATUS" ]]; then
      info "Code review: SKIPPED (version-only source change)"
    else
      info "Code review: SKIPPED (sync changed no source or config)"
    fi
  fi

  # Post-sync gates: tests + version consistency + typecheck, on what we're
  # about to ship. A failure gets the bounded repair loop, then human attention.
  warn "Post-sync gates (test + version-sync + typecheck)..."
  repair_loop "Post-sync gates" \
    "npm test && npm run version-sync && npm run typecheck" \
    "$PROMPT_DIR/fix-gate.md" "$PIPELINE_FIX_ATTEMPTS" \
    "$PIPELINE_RUN_DIR/post-sync-gate.txt" "$PIPELINE_RUN_DIR/post-sync-fix.txt" \
    || die "Post-sync gates FAILED after ${PIPELINE_FIX_ATTEMPTS} repair attempt(s) (see $PIPELINE_RUN_DIR/post-sync-gate.txt)."
  info "Post-sync gates: PASSED"

  echo ""
  info "Server sync: DONE"
  state_mark "$STATE_FILE" sync
  status_set sync "passed"
fi
echo ""

# Release identity is derived exactly once after the sync block (which may have
# bumped the version) and reused for the tag and push blocks.
RELEASE_VERSION=$(pipeline_version "$PROJECT_DIR")
if [[ "$RELEASE_VERSION" != "$VERSION" ]]; then
  info "Version changed during this run: ${VERSION} → ${RELEASE_VERSION}"
fi
[[ "$RELEASE_VERSION" == "unknown" ]] && die "Cannot read the release version from package.json."
TAG_NAME=$(derive_release_tag "$RELEASE_VERSION")

# ── step 4: provider auth sync ──────────────────────────────────────────────
info "═══════════════════════════════════════════════"
info "Step 4: Provider auth sync"
info "═══════════════════════════════════════════════"
echo ""

if $DRY_RUN || $NO_AI || step_skip auth || pipeline_stub_active; then
  info "Provider auth sync: SKIPPED (dry run / --no-ai / state journal / harness stub)"
  status_set auth "skipped"
else
  REF_SNAPSHOT_DIR="$PIPELINE_RUN_DIR/generated-refs.pre-readthrough"
  [[ -d "$REF_SNAPSHOT_DIR" ]] \
    || die "generated-ref snapshot missing — generation block did not run."
  i=0
  while (( i < ${#GENERATED_REFS[@]} )); do
    ref="${GENERATED_REFS[$i]}"
    gen="${GENERATED_GENS[$i]}"
    # Report an AI edit before the regenerate below converges it away.
    if [[ -n "$(ref_drift "$REF_SNAPSHOT_DIR/${ref##*/}" "$PROJECT_DIR/$ref")" ]]; then
      warn "${ref##*/}: differs from the generation snapshot — an AI step edited a generated reference."
    fi
    warn "Regenerating ${ref##*/} to verify it still matches config.json..."
    ( cd "$PROJECT_DIR" && npm run "$gen" ) >/dev/null 2>&1 || die "${gen} FAILED."
    if ! git -C "$PROJECT_DIR" diff --quiet -- "$ref" 2>/dev/null; then
      warn "${ref##*/}: regenerated from config — staged for the commit."
      git -C "$PROJECT_DIR" add -- "$ref"
    fi
    i=$((i + 1))
  done
  state_mark "$STATE_FILE" auth
  status_set auth "passed"
fi
echo ""

# ── step 5: changelog ────────────────────────────────────────────────────────
info "═══════════════════════════════════════════════"
info "Step 5: Changelog update"
info "═══════════════════════════════════════════════"
echo ""

# Render the changelog prompt once with the release base and version. The
# deterministic promotion and the post-step release-header check run only when
# the requested range includes changelog and this is a real AI release run.
CHANGELOG_PROMPT="$PIPELINE_RUN_DIR/changelog.prompt.md"
sed -e "s|<BASE_REF>|$RELEASE_BASE|g" \
    -e "s|<VERSION>|$RELEASE_VERSION|g" \
    "$PROMPT_DIR/changelog.md" > "$CHANGELOG_PROMPT"
CHANGELOG_RELEASE_GATE=false
if step_should_run "$STEP_ORDER" changelog "$START_STEP" "$END_STEP" \
    && ! $DRY_RUN && ! $NO_AI && ! pipeline_stub_active; then
  CHANGELOG_RELEASE_GATE=true
fi
if $CHANGELOG_RELEASE_GATE; then
  if ! CHANGELOG_PROMOTION=$(npx tsx "$SCRIPT_DIR/lib/changelog-release.ts" promote \
      --file "$PROJECT_DIR/CHANGELOG.md" --version "$RELEASE_VERSION"); then
    die "Changelog promotion FAILED."
  fi
  [[ "$CHANGELOG_PROMOTION" == "promoted" ]] \
    && info "Changelog: promoted Unreleased notes into ${RELEASE_VERSION}"
fi

# Did the spec or server actually change semantically? Whitespace-only edits
# (e.g. the read-through step's blank-line normalization) do NOT count — the
# changelog step correctly skips them, so the guard must ignore them too.
# A change is "semantic" when any added/removed line carries non-whitespace
# content. `git diff --unified=0` yields just the changed lines; strip the
# +/- markers and test for any non-space char. Blank-line-only or intra-line
# whitespace edits produce no match. Untracked files are always semantic.
CHANGELOG_DIRTY=""
# Behavior changes under src/ are always semantic (unless version-only).
if ! whitespace_only_diff src/; then
  if ! version_only_diff src/; then
    CHANGELOG_DIRTY=1
  fi
fi
# infobroker.md is semantic only when a REQ body changed.
if [[ -z "$CHANGELOG_DIRTY" ]] && spec_req_change; then
  CHANGELOG_DIRTY=1
fi
# Untracked files are always semantic.
if [[ -z "$CHANGELOG_DIRTY" ]] && [[ -n "$(git -C "$PROJECT_DIR" ls-files --others --exclude-standard -- infobroker.md src/ 2>/dev/null)" ]]; then
  CHANGELOG_DIRTY=1
fi

if $DRY_RUN || step_skip changelog; then
  info "Changelog update: SKIPPED (dry run / state journal)"
  status_set changelog "skipped"
else
  warn "Launching changelog update session..."
  run_pipeline_step "$CHANGELOG_PROMPT" "$OUT_CHANGELOG" --agent "$PIPELINE_LIGHT_AGENT" --model "$PIPELINE_LIGHT_MODEL" --retry
  CHANGELOG_RC=$OPC_RC
  [[ $CHANGELOG_RC -ne 0 ]] && die "Changelog update FAILED. Check $OUT_CHANGELOG."

  CH_ATTEMPT=0
  while ! grep -q "CHANGELOG UPDATED." "$OUT_CHANGELOG" 2>/dev/null; do
    if [[ -z "$CHANGELOG_DIRTY" ]]; then
      info "Changelog update: NO CHANGE (nothing semantic)"
      break
    fi
    if (( CH_ATTEMPT >= PIPELINE_FIX_ATTEMPTS )); then
      die "Spec or server changed but the changelog reported no update after ${CH_ATTEMPT} repair attempt(s) (spec provenance requires a CHANGELOG entry)."
    fi
    CH_ATTEMPT=$((CH_ATTEMPT + 1))
    warn "Changelog: semantic change detected but no entry — repair attempt ${CH_ATTEMPT}/${PIPELINE_FIX_ATTEMPTS}."
    {
      cat "$CHANGELOG_PROMPT"
      printf '\n\nThe pipeline detected a semantic change this run (REQ or src behavior). Add the entry now; do not report CHANGELOG NO CHANGE.\n'
    } > "$PIPELINE_RUN_DIR/changelog.retry.prompt.md"
    run_pipeline_step "$PIPELINE_RUN_DIR/changelog.retry.prompt.md" "$OUT_CHANGELOG" \
      --agent "$PIPELINE_LIGHT_AGENT" --model "$PIPELINE_LIGHT_MODEL" --retry
    [[ $OPC_RC -ne 0 ]] && die "Changelog repair attempt FAILED. Check $OUT_CHANGELOG."
  done
  if grep -q "CHANGELOG UPDATED." "$OUT_CHANGELOG" 2>/dev/null; then
    info "Changelog update: ADDED"
    (( CH_ATTEMPT > 0 )) && REPAIR_ATTEMPTS["Changelog"]="$CH_ATTEMPT"
  fi
  state_mark "$STATE_FILE" changelog
  status_set changelog "passed"
fi
if $CHANGELOG_RELEASE_GATE; then
  if ! CHANGELOG_CHECK_ERR=$(npx tsx "$SCRIPT_DIR/lib/changelog-release.ts" check \
      --file "$PROJECT_DIR/CHANGELOG.md" --version "$RELEASE_VERSION" 2>&1 >/dev/null); then
    die "Changelog release header check FAILED: ${CHANGELOG_CHECK_ERR}"
  fi
fi
echo ""

# ── scan helpers ─────────────────────────────────────────────────────────────
# run_scan_deterministic lives in lib.sh and fails closed on scanner crashes or
# malformed summaries.
# run_scan_ai_one <prompt.md> <out.txt> <title-suffix> — one AI scan in its own
# forked session, under the review-tier agent and model.
run_scan_ai_one() {
  run_forked_step "$1" "$2" "$3" --agent "$PIPELINE_LIGHT_AGENT" --model "$PIPELINE_LIGHT_MODEL"
}

# ── step 6: scan ─────────────────────────────────────────────────────────────
info "═══════════════════════════════════════════════"
info "Step 6: Reference + git hygiene scan"
info "═══════════════════════════════════════════════"
echo ""
if pipeline_stub_active; then
  info "Scan: STUBBED (hermetic harness)"
  status_set scan "skipped"
elif step_skip scan; then
  info "Scan: SKIPPED (state journal / --from / --to)"
  status_set scan "skipped"
else
  warn "Running deterministic scan (scan-refs + scan-git-refs)..."
  if ! run_scan_deterministic; then
    die "Deterministic scan FAILED — scanner crash or missing/malformed summary (see ${PIPELINE_RUN_DIR}/scan-refs.json and scan-git-refs.json)."
  fi
  DET_FINDINGS=$(scan_findings)
  info "Deterministic scan: ${DET_FINDINGS} finding(s)"
  [[ "$DET_FINDINGS" == "?" ]] && die "Deterministic scan produced no parseable summary."
  # --no-ai has no repair turn, so a deterministic finding (or an unparseable
  # summary) fails the release instead of warning past it.
  if $NO_AI && [[ "$DET_FINDINGS" != "0" ]]; then
    die "Deterministic scan reported '${DET_FINDINGS}' — --no-ai does not repair. Fix the findings or run npm run prep."
  fi
  if $SCAN_AI && $DRY_RUN; then
    warn "Ignoring --scan-ai under --dry-run (deterministic scan only)."
  fi
  if $SCAN_AI && $NO_AI; then
    warn "Ignoring --scan-ai under --no-ai (deterministic scan only)."
  fi
  if $SCAN_AI && ! $DRY_RUN && ! $NO_AI; then
    warn "AI scan enabled (--scan-ai) — running scan and scan-git concurrently in forked sessions..."
    sed -e "s|<SCAN_DIRS>|$SCAN_DIRS|g" -e "s|<LABEL>|INFOBROKER|g" -e "s|<SUMMARY_JSON>|$PIPELINE_RUN_DIR/scan-project.json|g" \
      "$PROMPT_DIR/scan.md" > "$PIPELINE_RUN_DIR/scan.prompt.md"
    sed -e "s|<LABEL>|INFOBROKER|g" -e "s|<GIT_SUMMARY_JSON>|$PIPELINE_RUN_DIR/scan-git.json|g" \
      "$PROMPT_DIR/scan-git.md" > "$PIPELINE_RUN_DIR/scan-git.prompt.md"
    run_scan_ai_one "$PIPELINE_RUN_DIR/scan.prompt.md" "$OUT_SCAN" "scan" &
    SCAN_PID=$!
    run_scan_ai_one "$PIPELINE_RUN_DIR/scan-git.prompt.md" "$OUT_SCAN_GIT" "scan-git" &
    SCAN_GIT_PID=$!
    wait "$SCAN_PID" || die "AI scan FAILED. Check $OUT_SCAN."
    wait "$SCAN_GIT_PID" || die "AI scan-git FAILED. Check $OUT_SCAN_GIT."
    if ! require_token "$OUT_SCAN" '^INFOBROKER SCAN COMPLETE\. [0-9]+ findings?\.$' "INFOBROKER SCAN COMPLETE"; then
      die "AI scan did not emit its required completion token (${OUT_SCAN})."
    fi
    if ! require_token "$OUT_SCAN_GIT" '^INFOBROKER GIT SCAN COMPLETE\. [0-9]+ findings?\.$' "INFOBROKER GIT SCAN COMPLETE"; then
      die "AI scan-git did not emit its required completion token (${OUT_SCAN_GIT})."
    fi
    local sfile
    for sfile in scan-project.json scan-git.json; do
      if ! findings_count "$PIPELINE_RUN_DIR/$sfile" >/dev/null \
          || [[ "$(json_from_file "$PIPELINE_RUN_DIR/$sfile" status)" != "complete" ]]; then
        die "AI scan summary missing, malformed, or incomplete: $sfile"
      fi
    done
    info "AI scan: $(scan_findings) total finding(s)"
  fi
  state_mark "$STATE_FILE" scan
  status_set scan "passed"
fi
echo ""

# ── step 7: README update ────────────────────────────────────────────────────
info "═══════════════════════════════════════════════"
info "Step 7: Update README.md and skill references"
info "═══════════════════════════════════════════════"
echo ""
if $DRY_RUN || step_skip readme; then
  info "README update: SKIPPED (dry run / state journal / --from / --to)"
  status_set readme "skipped"
else
  README_PROMPT="$PIPELINE_RUN_DIR/readme.prompt.md"
  sed -e "s|<BASE_REF>|$RELEASE_BASE|g" "$PROMPT_DIR/readme.md" > "$README_PROMPT"
  warn "Launching README update session..."
  run_pipeline_step "$README_PROMPT" "$OUT_README" --agent "$PIPELINE_LIGHT_AGENT" --model "$PIPELINE_LIGHT_MODEL" --retry
  README_RC=$OPC_RC
  [[ $README_RC -ne 0 ]] && die "README update FAILED. Check $OUT_README."
  if ! require_token "$OUT_README" '^README UPDATE COMPLETE\.$' "README UPDATE COMPLETE"; then
    die "README update did not emit its required completion token (${OUT_README})."
  fi
  if ! VERIFY_HIGH=$(readme_verify_high_count "$OUT_README"); then
    die "README update did not emit a parseable VERIFY high-severity count (${OUT_README})."
  fi
  if (( VERIFY_HIGH > 0 )); then
    die "README update reported ${VERIFY_HIGH} high-severity finding(s) (${OUT_README}); fix them before continuing."
  fi
  state_mark "$STATE_FILE" readme
  status_set readme "passed"
fi

SCAN_FINDINGS=$(scan_findings)
FIXTURE_STALE=$(grep -oE '[0-9]+ stale fixture' "$PIPELINE_RUN_DIR/fixture-freshness.txt" 2>/dev/null | grep -oE '^[0-9]+' | head -1 || true)
[[ -z "$FIXTURE_STALE" ]] && FIXTURE_STALE="?"

# Release hygiene advisories: roadmap/fixture/docs/open-plan reminders for the
# readiness report. Advisory only — never fail the run from these.
: > "$PIPELINE_RUN_DIR/release-hygiene.txt"
if ! pipeline_stub_active && [[ -f "$PROJECT_DIR/ROADMAP.md" ]]; then
  if ! npx tsx "$SCRIPT_DIR/lib/release-hygiene.ts" --project "$PROJECT_DIR" --base "$RELEASE_BASE" \
      > "$PIPELINE_RUN_DIR/release-hygiene.txt" 2>/dev/null; then
    warn "Release hygiene advisories failed — continuing (advisory only)."
    : > "$PIPELINE_RUN_DIR/release-hygiene.txt"
  fi
fi

# README-sync guard: a REQ-body change this run alters what the server does,
# so the README must reflect it (AGENTS.md README governance). Only enforced
# when the README step actually ran — a bounded run (`--to`) or a dry run
# deliberately skips it, and failing there would make every rehearsal red.
if [[ "${STEP_STATUS[readme]:-}" == "passed" ]] && spec_req_change; then
  if ! readme_content_changed "$PROJECT_DIR" "$RELEASE_BASE"; then
    die "Spec REQ changed but README.md was not updated — README must reflect spec changes."
  fi
fi

# validate-readme as a post-session shell gate (skipped under --dry-run)
if ! $DRY_RUN; then
  warn "Validating README..."
  repair_loop "README validation" "npm run validate-readme" "$PROMPT_DIR/fix-gate.md" \
    "$PIPELINE_FIX_ATTEMPTS" "$PIPELINE_RUN_DIR/validate-readme.txt" "$PIPELINE_RUN_DIR/readme-fix.txt" \
    || die "README validation FAILED after ${PIPELINE_FIX_ATTEMPTS} repair attempt(s) (see $PIPELINE_RUN_DIR/validate-readme.txt)."
  info "README validation: PASSED"
fi
echo ""

info "README + references update: DONE"
echo ""

# ── Dry-run / no-commit exits ────────────────────────────────────────────────
if $DRY_RUN; then
  print_readiness_report
  if dry_run_tree_unchanged "$PROJECT_DIR" "$DRY_RUN_START_STATUS"; then
    info "working tree unchanged since run start."
  else
    die "Dry run modified the working tree; inspect git status."
  fi
  warn "[DRY RUN] Non-mutating checks passed. Working tree left clean."
  exit 0
fi
if $NO_COMMIT; then
  print_readiness_report
  warn "[NO COMMIT] All steps passed. Working tree left dirty for inspection:"
  git -C "$PROJECT_DIR" status --short || true
  echo ""
  print_no_commit_guidance "$PROJECT_DIR"
  exit 0
fi

# ── final gate ──────────────────────────────────────────────────────────────
# The single full suite on the tree about to be committed. Step 1 ran only a
# cheap static preflight before any AI edit; repair turns use targeted checks.
# The commit that follows writes a tree-keyed run record; the pre-push hook
# then skips re-running the same suite for the refs this run just verified.
info "═══════════════════════════════════════════════"
info "Final gate: npm run check on the tree to ship"
info "═══════════════════════════════════════════════"
echo ""
repair_loop "Final gate" "npm run check" "$PROMPT_DIR/fix-gate.md" \
  "$PIPELINE_FIX_ATTEMPTS" "$PIPELINE_RUN_DIR/final-gate.txt" "$PIPELINE_RUN_DIR/final-gate-fix.txt" \
  || die "Final gate FAILED after ${PIPELINE_FIX_ATTEMPTS} repair attempt(s) (see $PIPELINE_RUN_DIR/final-gate.txt)."
info "Final gate: PASSED"
echo ""

# ── AI-diff acceptance gate ─────────────────────────────────────────────────
# The final gate proved the tree is sound; this gate asks whether a human has
# seen what the AI steps changed. --no-ai prepared trees and clean trees pass
# unchanged. Interactive runs show the diff summary; unattended runs need
# --accept-ai-diff when AI steps modified the tree.
AI_TREE_DIRTY=false
[[ -n "$(git -C "$PROJECT_DIR" status --porcelain 2>/dev/null || true)" ]] && AI_TREE_DIRTY=true
AI_INTERACTIVE=false
[[ -t 0 ]] && AI_INTERACTIVE=true
AI_DIFF_ACTION=$(ai_diff_gate_action "$NO_AI" "$ACCEPT_AI_DIFF" "$AI_INTERACTIVE" "$AI_TREE_DIRTY")
case "$AI_DIFF_ACTION" in
  pass) ;;
  prompt)
    git -C "$PROJECT_DIR" status --short || true
    git -C "$PROJECT_DIR" diff HEAD --stat || true
    read -r -p "Commit AI-modified tree? (y/N) " AI_DIFF_CONFIRM
    if [[ ! "$AI_DIFF_CONFIRM" =~ ^[Yy]$ ]]; then
      warn "AI-modified tree declined — nothing was staged or committed."
      exit 0
    fi
    ;;
  require-flag)
    git -C "$PROJECT_DIR" status --short || true
    git -C "$PROJECT_DIR" diff HEAD --stat || true
    die "AI-modified tree requires review: inspect git diff, then re-run with --accept-ai-diff (or use npm run prep and npm run release)."
    ;;
esac
echo ""

# ── stage ───────────────────────────────────────────────────────────────────
info "═══════════════════════════════════════════════"
info "Stage changes"
info "═══════════════════════════════════════════════"
echo ""

# Stage the whole tree (including new files, deletions, and tracked paths the
# old hardcoded allowlist silently omitted: test-fixtures/, DECISIONS.md,
# ROADMAP.md, bin/, .githooks/, and others), then prove nothing is left over.
assert_head_unchanged "$PROJECT_DIR" "$RUN_START_HEAD" "$RUN_START_BRANCH" "before staging"
git -C "$PROJECT_DIR" add -A -- .

# Deny-list: artifacts that must never be committed even if a bad .gitignore
# or a force-add tries to include them.
STAGED_FILES=$(git -C "$PROJECT_DIR" diff --cached --name-only 2>/dev/null || true)
STAGED_DENIED=$(stage_denylist "$STAGED_FILES")
if [[ -n "$STAGED_DENIED" ]]; then
  error "Denied artifact staged — refusing to commit:"
  head -20 <<<"$STAGED_DENIED"
  exit 1
fi

# Nothing may remain unstaged/untracked after the add; a leftover means the
# commit would silently under-ship the run. A fully staged entry has its index
# status letter followed by a space (`M  path`); an unstaged, untracked, or
# conflicted entry carries a non-space second column (` M`, `??`, `UU`), so
# filter the staged lines out rather than treating them as leftovers.
LEFTOVERS=$(git -C "$PROJECT_DIR" status --porcelain 2>/dev/null | grep -vE '^[A-Z] ' || true)
if [[ -n "$LEFTOVERS" ]]; then
  error "Staging incomplete — these paths would not be committed:"
  printf '%s\n' "$LEFTOVERS"
  exit 1
fi

# Secret scan over staged content. Matches are reported as path:line only;
# the value is never printed or logged.
SECRETS=$(scan_staged_for_secrets)
if [[ -n "$SECRETS" ]]; then
  if $ALLOW_SECRETS; then
    warn "Secret-pattern match found (allowed):"; printf '%s\n' "$SECRETS" | head -20
  else
    error "Secret-pattern match in staged content — refusing to commit (use --allow-secrets to override)."
    printf '%s\n' "$SECRETS" | head -20
    exit 1
  fi
fi

[[ "$SCAN_FINDINGS" != "0" && "$SCAN_FINDINGS" != "?" ]] && warn "Dead-code scan: ${SCAN_FINDINGS} finding(s) — review before commit."

# ── commit ──────────────────────────────────────────────────────────────────
info "═══════════════════════════════════════════════"
info "Commit all changes"
info "═══════════════════════════════════════════════"
echo ""

require_git_identity
COMMIT_DATE=$(date +%Y-%m-%d)
COMMIT_PHASE_START=$(date +%s)

PASSED_STEPS=()
[[ "${STEP_STATUS[audit]:-}" == "passed" ]] && PASSED_STEPS+=(audit)
for summary_step in readthrough sync auth changelog scan readme; do
  [[ "${STEP_STATUS[$summary_step]:-}" == "passed" ]] && PASSED_STEPS+=("$summary_step")
done
if (( ${#PASSED_STEPS[@]} > 0 )); then
  STEPS_PASSED_CSV=$(IFS=,; printf '%s' "${PASSED_STEPS[*]}")
else
  STEPS_PASSED_CSV="-"
fi
if $NO_AI; then SUMMARY_MODE=deterministic; else SUMMARY_MODE=full; fi
if [[ "$SYNC_KIND" != "complete" && "$SYNC_KIND" != "no-req" ]]; then
  SUMMARY_SYNC_KIND="skipped"
else
  SUMMARY_SYNC_KIND="$SYNC_KIND"
fi
if grep -q "CHANGELOG UPDATED." "$OUT_CHANGELOG" 2>/dev/null; then
  SUMMARY_CHANGELOG_STATE="updated"
elif grep -q "CHANGELOG NO CHANGE." "$OUT_CHANGELOG" 2>/dev/null; then
  SUMMARY_CHANGELOG_STATE="no-change"
else
  SUMMARY_CHANGELOG_STATE="skipped"
fi
COMMIT_SUMMARY=$(compose_commit_summary "$SUMMARY_MODE" "$SUMMARY_SYNC_KIND" \
  "$SUMMARY_CHANGELOG_STATE" "$SCAN_FINDINGS" "$STEPS_PASSED_CSV")

STAGED_DIFF_RC=0
git -C "$PROJECT_DIR" diff --staged --quiet 2>/dev/null || STAGED_DIFF_RC=$?
if [[ "$(should_commit "$STAGED_DIFF_RC")" == "skip" ]]; then
  warn "No changes to commit."
else
  if ! $NO_PUSH; then
    mapfile -t GUARD_REMOTES < <(participating_remotes "$PROJECT_DIR" "$NO_MIRROR")
    for GUARD_REMOTE in "${GUARD_REMOTES[@]}"; do
      if ! GUARD_PROBE=$(probe_remote_refs "$GUARD_REMOTE" "$BRANCH" "$TAG_NAME"); then
        die "Cannot verify remote ${GUARD_REMOTE} tag ${TAG_NAME}: git ls-remote failed. Retry with network access."
      fi
      read -r _ GUARD_TAG <<<"$GUARD_PROBE"
      if [[ -n "${GUARD_TAG:-}" && "$GUARD_TAG" != "-" ]]; then
        die "v${RELEASE_VERSION} is already published; a correction is a new version, never a moved tag"
      fi
    done
  fi
  echo ""
  warn "Changes about to be committed:"
  git -C "$PROJECT_DIR" diff --staged --stat
  echo ""
  assert_head_unchanged "$PROJECT_DIR" "$RUN_START_HEAD" "$RUN_START_BRANCH" "before commit"
  REVIEW_SUFFIX=""
  if $DEEP_REVIEW; then
    REVIEW_SUFFIX=" (deep review)"
  elif [[ -n "$REVIEW_SHARD" ]]; then
    REVIEW_SUFFIX=" (review ${REVIEW_SHARD}/${REVIEW_SHARD_COUNT})"
  fi
  REVIEW_SHARD_LABEL="none"
  if $DEEP_REVIEW; then
    REVIEW_SHARD_LABEL="deep"
  elif [[ -n "$REVIEW_SHARD" ]]; then
    REVIEW_SHARD_LABEL="$REVIEW_SHARD"
  fi
  REPAIRS_CSV=""
  if ((${#REPAIR_ATTEMPTS[@]} > 0)); then
    while IFS= read -r repair_label; do
      [[ -n "$repair_label" ]] || continue
      repair_count="${REPAIR_ATTEMPTS[$repair_label]:-0}"
      (( repair_count > 0 )) || continue
      [[ -n "$REPAIRS_CSV" ]] && REPAIRS_CSV+=","
      REPAIRS_CSV+="${repair_label}=${repair_count}"
    done < <(printf '%s\n' "${!REPAIR_ATTEMPTS[@]}" | sort)
  fi
  [[ -n "$REPAIRS_CSV" ]] || REPAIRS_CSV="none"
  COMMIT_TRAILERS=$(compose_commit_trailers "$RELEASE_BASE" "$RELEASE_VERSION" \
    "$REVIEW_SHARD_LABEL" "$(basename "$PIPELINE_RUN_DIR")" "$REPAIRS_CSV")
  COMMIT_BODY="Push pipeline ${COMMIT_DATE}${REVIEW_SUFFIX}

${COMMIT_SUMMARY}

${COMMIT_TRAILERS}"

  if ! $SPLIT_COMMITS; then
    # Default (AGENTS.md): one commit per increment. The subject keeps the
    # rotating-shard marker, which is the cursor last_review_shard reads.
    warn "Committing changes as a single commit..."
    git -C "$PROJECT_DIR" commit -m "$COMMIT_BODY"
    assert_commit_parent "$PROJECT_DIR" "$RUN_START_HEAD"
    COMMITTED=true
    info "Commit: DONE"
  else
    # Split by concern (--split-commits opt-in). PREV_VERSION comes from HEAD, not
    # the startup snapshot: a resumed run may already carry a bumped tree.
    PREV_VERSION=$(git -C "$PROJECT_DIR" show HEAD:package.json 2>/dev/null \
      | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).version' 2>/dev/null || true)
    [[ -n "$PREV_VERSION" ]] || PREV_VERSION="$VERSION"

    # Files the series snapshots, rewinds, and restores. CHANGELOG.md is here
    # because the new entry must be lifted out for the intermediate commits and
    # put back before the release commit.
    STAMP_PATHS_FILE="$PIPELINE_RUN_DIR/stamp-paths.txt"
    cat > "$STAMP_PATHS_FILE" <<'EOF'
package.json
package-lock.json
server.json
src/index.ts
AGENTS.md
infobroker.md
README.md
CHANGELOG.md
EOF

    COMMIT_VERSION=$(pipeline_version "$PROJECT_DIR")
    # A real file, not <(...): some sandboxes deny readFileSync on /proc/self/fd.
    git -C "$PROJECT_DIR" diff --cached --name-only > "$PIPELINE_RUN_DIR/commit-paths.txt"
    warn "Planned commit series (version ${PREV_VERSION} → ${COMMIT_VERSION}):"
    npx tsx "$SCRIPT_DIR/lib/release-policy.ts" commit-plan \
      --paths-file "$PIPELINE_RUN_DIR/commit-paths.txt" \
      --date "$COMMIT_DATE" --version "$COMMIT_VERSION" \
      --version-changed "$([[ "$PREV_VERSION" != "$COMMIT_VERSION" ]] && echo 1 || echo 0)" \
      | awk -F'\t' '{ if ($1 != last) { printf "  %s:\n", $2; last = $1 } printf "    %s\n", $3 }'
    echo ""

    split_rc=0
    split_commit_series "$PROJECT_DIR" "$COMMIT_DATE" "$PREV_VERSION" \
      "$COMMIT_VERSION" "$PIPELINE_RUN_DIR" "$STAMP_PATHS_FILE" "$COMMIT_BODY" || split_rc=$?
    if [[ $split_rc -eq 0 ]]; then
      COMMITTED=true
      info "Commit: DONE (split series)"
    elif [[ $split_rc -eq 3 ]]; then
      warn "No changes to commit."
    else
      die "Split commit series FAILED — the working tree was restored (see $PIPELINE_RUN_DIR)."
    fi
  fi
fi
record_timing "$PIPELINE_RUN_DIR/timings" "phase-commit" "$(( $(date +%s) - COMMIT_PHASE_START ))"
if $COMMITTED; then
  EXPECTED_PUBLISH_HEAD=$(git -C "$PROJECT_DIR" rev-parse HEAD)
else
  EXPECTED_PUBLISH_HEAD="$RUN_START_HEAD"
fi
assert_head_unchanged "$PROJECT_DIR" "$EXPECTED_PUBLISH_HEAD" "$RUN_START_BRANCH" "after commit"

# The commit moved HEAD. Record it so a resume after a later failure (tag or
# push) accepts the tree this run produced instead of failing closed on
# "HEAD moved".
state_head

# The pre-push hook skips its own `npm run check` only for the exact tree this
# run just verified. The final gate above ran before staging, so the record is
# written here, after the commit, keyed on the committed tree. A dirty tree
# records nothing and the hook runs the suite again — safe, just slower.
npx tsx "$SCRIPT_DIR/run-gates.ts" --record-only || warn "Gate record: could not write (pre-push will re-run the suite)."
echo ""

# ── readiness report + push approval ────────────────────────────────────────
# The commit is local and reversible. Publication happens only after the
# report below and an explicit approval (or --yes). --no-push exits before any
# remote probe.
assert_head_unchanged "$PROJECT_DIR" "$EXPECTED_PUBLISH_HEAD" "$RUN_START_BRANCH" "before readiness"
print_readiness_report

if $NO_PUSH; then
  warn "No-push mode: push, tag, and mirror sync skipped (commit is local only)."
  RELEASE_ARCHIVE_PATH=$(write_release_archive "$RELEASE_VERSION" || true)
  [[ -n "$RELEASE_ARCHIVE_PATH" ]] && info "Release archive: $RELEASE_ARCHIVE_PATH"
  exit 0
fi

HEAD_SHA=$(git -C "$PROJECT_DIR" rev-parse HEAD)
mapfile -t PARTICIPATING_REMOTES < <(participating_remotes "$PROJECT_DIR" "$NO_MIRROR")
PUBLISH_SNAPSHOT="$PIPELINE_RUN_DIR/publish-snapshot.tsv"
: > "$PUBLISH_SNAPSHOT"
declare -A PROBED_BRANCH=() PROBED_TAG=()
for REMOTE in "${PARTICIPATING_REMOTES[@]}"; do
  if ! PROBE=$(probe_remote_refs "$REMOTE" "$BRANCH" "$TAG_NAME"); then
    die "Cannot verify remote ${REMOTE} for ${BRANCH} and ${TAG_NAME}: git ls-remote failed. Retry with network access."
  fi
  read -r REMOTE_BRANCH REMOTE_TAG <<<"$PROBE"
  [[ -n "${REMOTE_BRANCH:-}" ]] || REMOTE_BRANCH="-"
  [[ -n "${REMOTE_TAG:-}" ]] || REMOTE_TAG="-"
  PROBED_BRANCH["$REMOTE"]="$REMOTE_BRANCH"
  PROBED_TAG["$REMOTE"]="$REMOTE_TAG"
  printf '%s\t%s\t%s\n' "$REMOTE" "$REMOTE_BRANCH" "$REMOTE_TAG" >> "$PUBLISH_SNAPSHOT"
done

PUBLISH_ARGS=(publish-plan --head "$HEAD_SHA" --branch "$BRANCH" --tag "$TAG_NAME")
while IFS=$'\t' read -r REMOTE REMOTE_BRANCH REMOTE_TAG; do
  [[ -n "$REMOTE" ]] || continue
  PUBLISH_ARGS+=(--remote "${REMOTE}=${REMOTE_BRANCH}:${REMOTE_TAG}")
done < "$PUBLISH_SNAPSHOT"
PUSH_PLAN=$(npx tsx "$SCRIPT_DIR/lib/release-policy.ts" "${PUBLISH_ARGS[@]}") \
  || die "release-policy publish-plan FAILED."
declare -A PLAN_REFS=()
if [[ "$PUSH_PLAN" != "nothing" ]]; then
  while IFS=$'\t' read -r REMOTE REMOTE_REFS; do
    [[ -n "$REMOTE" ]] || continue
    PLAN_REFS["$REMOTE"]="$REMOTE_REFS"
  done <<<"$PUSH_PLAN"
fi

SHIPPABLE=false
if $COMMITTED; then SHIPPABLE=true; fi
if [[ "$PUSH_PLAN" != "nothing" ]]; then SHIPPABLE=true; fi

INTERACTIVE=false
[[ -t 0 ]] && INTERACTIVE=true

if ! ACTION=$(push_action "$NO_PUSH" "$FORCE" "$INTERACTIVE" "$SHIPPABLE"); then
  die "Push approval required: re-run with --yes (or --no-push to stop after the local commit)."
fi
case "$ACTION" in
  nothing)
    info "Nothing to ship — every participating remote matches HEAD."
    RELEASE_ARCHIVE_PATH=$(write_release_archive "$RELEASE_VERSION" || true)
    [[ -n "$RELEASE_ARCHIVE_PATH" ]] && info "Release archive: $RELEASE_ARCHIVE_PATH"
    exit 0
    ;;
  skip)
    warn "No-push mode: push, tag, and mirror sync skipped (commit is local only)."
    RELEASE_ARCHIVE_PATH=$(write_release_archive "$RELEASE_VERSION" || true)
    [[ -n "$RELEASE_ARCHIVE_PATH" ]] && info "Release archive: $RELEASE_ARCHIVE_PATH"
    exit 0
    ;;
  prompt)
    read -r -p "Push ${BRANCH}, tag ${TAG_NAME}, and publish to ${PARTICIPATING_REMOTES[*]}? (y/N) " confirm
    if [[ ! "$confirm" =~ ^[Yy]$ ]]; then
      warn "Push declined — the local commit is kept. Re-run with --yes to publish."
      RELEASE_ARCHIVE_PATH=$(write_release_archive "$RELEASE_VERSION" || true)
      [[ -n "$RELEASE_ARCHIVE_PATH" ]] && info "Release archive: $RELEASE_ARCHIVE_PATH"
      exit 0
    fi
    ;;
  auto)
    warn "Push pre-approved (--yes)."
    ;;
esac
echo ""

# ── push ────────────────────────────────────────────────────────────────────
PUSH_PHASE_START=$(date +%s)
info "═══════════════════════════════════════════════"
info "Push to participating remotes: ${PARTICIPATING_REMOTES[*]}"
info "═══════════════════════════════════════════════"
echo ""

# Tag first, so branch and tag travel together in one atomic push per remote.
# The tag decision uses the same pre-push snapshot as the publish plan, so
# branch and tag always agree about which remotes already hold HEAD.
assert_head_unchanged "$PROJECT_DIR" "$EXPECTED_PUBLISH_HEAD" "$RUN_START_BRANCH" "before tag"
warn "Tagging ${TAG_NAME}..."
tag_release "$RELEASE_VERSION" "$SCRIPT_DIR/lib/release-policy.ts" "$PUBLISH_SNAPSHOT"
assert_head_unchanged "$PROJECT_DIR" "$EXPECTED_PUBLISH_HEAD" "$RUN_START_BRANCH" "before push"
info "Tag ${TAG_NAME}: ready (local)"
echo ""

for REMOTE in "${PARTICIPATING_REMOTES[@]}"; do
  REFS="${PLAN_REFS[$REMOTE]:-}"
  if [[ -z "$REFS" ]]; then
    info "Remote ${REMOTE}: already matches HEAD — nothing to push."
    continue
  fi
  # shellcheck disable=SC2206
  REFSPECS=($REFS)
  REMOTE_BRANCH="${PROBED_BRANCH[$REMOTE]:--}"
  if [[ "$REMOTE" == "origin" ]]; then
    git -C "$PROJECT_DIR" fetch origin >/dev/null 2>&1 || warn "fetch origin failed — proceeding with local state."
    UPSTREAM=$(git -C "$PROJECT_DIR" rev-parse --abbrev-ref --symbolic-full-name @{u} 2>/dev/null || true)
    if [[ -n "$UPSTREAM" ]]; then
      BEHIND=$(git -C "$PROJECT_DIR" rev-list --count HEAD..@{u} 2>/dev/null || echo 0)
      if [[ "$BEHIND" -gt 0 ]]; then
        if $FORCE_PUSH; then
          warn "Local is behind remote by ${BEHIND} commit(s) — force-pushing with lease."
          if [[ "$REMOTE_BRANCH" != "-" ]]; then
            git -C "$PROJECT_DIR" push --atomic "--force-with-lease=${BRANCH}:${REMOTE_BRANCH}" origin "${REFSPECS[@]}" \
              || die "Push to origin FAILED (force-with-lease). See git output above."
          else
            git -C "$PROJECT_DIR" push --atomic origin "${REFSPECS[@]}" \
              || die "Push to origin FAILED. See git output above."
          fi
        else
          die "Local is behind remote by ${BEHIND} commit(s). Pull/rebase first, or use --force-push."
        fi
        continue
      fi
    fi
    warn "Pushing ${BRANCH} and ${TAG_NAME} to origin..."
    git -C "$PROJECT_DIR" push --atomic origin "${REFSPECS[@]}" \
      || die "Push to origin FAILED. See git output above."
    info "Push: DONE (origin)"
  else
    warn "Pushing ${BRANCH} and ${TAG_NAME} to ${REMOTE}..."
    if $FORCE_PUSH && [[ "$REMOTE_BRANCH" != "-" ]]; then
      if ! git -C "$PROJECT_DIR" push --atomic "--force-with-lease=${BRANCH}:${REMOTE_BRANCH}" "$REMOTE" "${REFSPECS[@]}"; then
        die "Mirror push to ${REMOTE} FAILED — origin is published while the mirror and its CI publish are pending. Re-run with --resume to complete the missing copy, or pass --no-mirror to publish origin-only."
      fi
    elif ! git -C "$PROJECT_DIR" push --atomic "$REMOTE" "${REFSPECS[@]}"; then
      die "Mirror push to ${REMOTE} FAILED — origin is published while the mirror and its CI publish are pending. Re-run with --resume to complete the missing copy, or pass --no-mirror to publish origin-only."
    fi
    info "Push: DONE (${REMOTE})"
  fi
done
echo ""

# Verify every participating remote actually holds HEAD on both refs. A push
# that silently skipped a ref must not be reported as complete.
for REMOTE in "${PARTICIPATING_REMOTES[@]}"; do
  if ! PROBE=$(probe_remote_refs "$REMOTE" "$BRANCH" "$TAG_NAME"); then
    die "Cannot verify remote ${REMOTE} after push: git ls-remote failed."
  fi
  read -r REMOTE_BRANCH REMOTE_TAG <<<"$PROBE"
  if [[ "$REMOTE_BRANCH" != "$HEAD_SHA" || "$REMOTE_TAG" != "$HEAD_SHA" ]]; then
    die "Post-push verification failed for ${REMOTE}: branch=${REMOTE_BRANCH:-?} tag=${REMOTE_TAG:-?}, expected ${HEAD_SHA}."
  fi
  info "Verified ${REMOTE}: branch and tag equal HEAD (${HEAD_SHA:0:12})."
done
record_timing "$PIPELINE_RUN_DIR/timings" "phase-push" "$(( $(date +%s) - PUSH_PHASE_START ))"
echo ""

if $NO_MIRROR; then
  warn "Mirror sync skipped (--no-mirror): the GitHub mirror and its publish CI remain deliberately behind."
elif ! git -C "$PROJECT_DIR" config --get remote.github.url >/dev/null 2>&1; then
  warn "No 'github' remote configured — skipping mirror sync (run 'git remote add github <url>')."
fi

# ── npm + MCP Registry publish ─────────────────────────────────────────────
# Publishing is delegated to the GitHub mirror's CI (.github/workflows/publish.yml)
# via npm Trusted Publishing (OIDC) + mcp-publisher github-oidc. npm no longer
# allows local 2FA-bypass publishing, so the local pipeline only mirrors to
# GitHub; the mirror's workflow performs the version-gated publish.
info "npm + MCP Registry publish: handled by the GitHub mirror CI (OIDC)."

git -C "$PROJECT_DIR" ls-remote origin HEAD >/dev/null 2>&1
info "Remote check: OK"
echo ""

if [[ "$VERIFY_PUBLISH" == "true" && "$NO_PUSH" != "true" ]]; then
  VERIFY_WAIT="${PIPELINE_VERIFY_PUBLISH_SECONDS:-30}"
  warn "Post-publish verification (waiting up to ${VERIFY_WAIT}s for npm and the MCP registry)..."
  if ! npx tsx "$SCRIPT_DIR/verify-release.ts" --version "$RELEASE_VERSION" --wait "$VERIFY_WAIT"; then
    die "Post-publish verification pending or failed for v${RELEASE_VERSION} — git refs are published; the package/registry check is still pending. Re-run: npm run verify-release -- --version ${RELEASE_VERSION} --wait 1800"
  fi
  info "Post-publish verification: PASSED"
fi
if [[ "$NO_MIRROR" != "true" ]]; then
  info "Verify after CI publish: npm run verify-release -- --version ${RELEASE_VERSION} --wait 1800"
fi
echo ""

# ── post-run cleanliness report ─────────────────────────────────────────────
LEFTOVERS=$(git -C "$PROJECT_DIR" status --short || true)
echo ""
if [[ -n "$LEFTOVERS" ]]; then
  warn "Working tree after push (untracked/leftover files):"
  echo "$LEFTOVERS"
  echo ""
fi

# ── done ────────────────────────────────────────────────────────────────────
info "═══════════════════════════════════════════════"
info "Infobroker push pipeline — COMPLETE"
info "═══════════════════════════════════════════════"
echo ""
for step in $STEP_ORDER; do
  printf '  %-13s %s\n' "$step:" "${STEP_STATUS[$step]:-not run}"
done
printf '  %-13s %s\n' "scan:" "${SCAN_FINDINGS} finding(s)"
printf '  %-13s %s stale\n' "fixtures:" "$FIXTURE_STALE"
[[ "$FIXTURE_STALE" != "0" && "$FIXTURE_STALE" != "?" ]] && warn "  ${FIXTURE_STALE} fixture(s) past the refresh cadence (see $PIPELINE_RUN_DIR/fixture-freshness.txt)."
if [[ -d "$PIPELINE_RUN_DIR/timings" ]]; then
  STARTED_AT=$(json_from_file "$STATE_FILE" started_at)
  if [[ "$STARTED_AT" != "?" ]]; then
    WALL_SECS=$(node -e 'const d=Date.parse(process.argv[1]);process.stdout.write(Number.isFinite(d)?String(Math.round((Date.now()-d)/1000)):"?")' "$STARTED_AT" 2>/dev/null || echo "?")
    printf '  %-13s %s s since run start (%s)\n' "wall time:" "$WALL_SECS" "$STARTED_AT"
  fi
  echo "  Step timings (seconds):"
  print_timings "$PIPELINE_RUN_DIR/timings"
fi
echo "  Pushed to origin/${BRANCH} — v${RELEASE_VERSION}"
echo "  Logs: $PIPELINE_RUN_DIR"
RELEASE_ARCHIVE_PATH=$(write_release_archive "$RELEASE_VERSION" || true)
if [[ -n "$RELEASE_ARCHIVE_PATH" ]]; then
  echo "  Archive: $RELEASE_ARCHIVE_PATH"
fi
echo ""
info "Done."
