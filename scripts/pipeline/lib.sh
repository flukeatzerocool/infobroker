#!/usr/bin/env bash
# lib.sh — shared helpers for the Infobroker push pipeline.
# Sourced by push-pipeline.sh; not run directly.

LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ── Colors ───────────────────────────────────────────────────────────────────
# Emit color only to a TTY (and honor NO_COLOR) so redirected logs stay clean.
if [[ -t 1 && -z "${NO_COLOR:-}" ]]; then
  GREEN='\033[0;32m'
  YELLOW='\033[1;33m'
  RED='\033[0;31m'
  NC='\033[0m'
else
  GREEN=''
  YELLOW=''
  RED=''
  NC=''
fi

# ── Logging ──────────────────────────────────────────────────────────────────
# log_line <text...> — append a line to the run log when the pipeline has
# created one. Every info/warn/error line is mirrored here so pipeline.log is
# a complete run log even for deterministic-only runs (a --dry-run or an early
# failure previously left the file empty, because only AI steps wrote to it).
log_line() {
  [[ -n "${PIPELINE_LOG_FILE:-}" ]] && printf '%s\n' "$*" >> "$PIPELINE_LOG_FILE"
  return 0
}

info()  { echo -e "${GREEN}$*${NC}"; log_line "$*"; }
warn()  { echo -e "${YELLOW}$*${NC}"; log_line "WARN: $*"; }
error() { echo -e "${RED}$*${NC}"; log_line "ERROR: $*"; }

die() {
  error "$*"
  log_line "FATAL: $*"
  exit 1
}

# pipeline_stub_active — true only for the hermetic harness (scripts/test-push-pipeline.ts).
#
# The harness drives this pipeline against a disposable repository, so the
# project toolchain (npm run check, generate-auth, the scan scripts) cannot run
# there. A stub needs two keys: the explicit flag and a test root that resolves
# to this pipeline's own PROJECT_DIR. A routine release sets neither, so a
# leaked flag alone cannot skip a real gate.
pipeline_stub_active() {
  [[ "${INFOBROKER_PIPELINE_STUB:-}" == "1" ]] || return 1
  [[ -n "${INFOBROKER_PIPELINE_TEST_ROOT:-}" ]] || return 1
  local want got
  want=$(cd "$INFOBROKER_PIPELINE_TEST_ROOT" 2>/dev/null && pwd -P) || return 1
  got=$(cd "$PROJECT_DIR" 2>/dev/null && pwd -P) || return 1
  [[ "$want" == "$got" ]]
}

# ── JSON helpers (node is a pre-flight requirement) ─────────────────────────
# json_from_file <path> <key>   → prints the value of <key> from a JSON file,
#                                 or "?" if missing/unparseable.
json_from_file() {
  local path="$1" key="$2"
  node -e 'try{const j=require(process.argv[1]);const k=process.argv[2];console.log(j[k] ?? "?")}catch{console.log("?")}' \
    "$path" "$key" 2>/dev/null || echo "?"
}

# summary_counts <path> → prints "<critical> <high> <info>" when the file
# parses and all three are integers; exits 1 otherwise. Unlike json_from_file,
# a missing or malformed artifact is a hard failure: the read-through gate
# cannot tell "?" from a clean run, so it must not accept it.
summary_counts() {
  node -e '
    const fs = require("fs");
    let j;
    try { j = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); }
    catch { process.exit(1); }
    const counts = ["critical", "high", "info"].map((k) => j[k]);
    if (!counts.every((v) => Number.isInteger(v))) process.exit(1);
    console.log(counts.join(" "));
  ' "$1" 2>/dev/null
}

# ── Secret scan ──────────────────────────────────────────────────────────────
# scan_staged_for_secrets → one `path:line [secret-pattern]` per match in the
# staged additions. The matched value is NEVER printed: diagnostics and
# pipeline.log must not become a secondary leak. Only added lines are scanned,
# so pre-existing example keys in the tree do not block every run.
# Portable grep -E pattern; no -P dependency.
SECRET_PATTERN='sk-[A-Za-z0-9]{20,}|api[_-]?key[[:space:]]*[:=][[:space:]]*["'"'"']?[A-Za-z0-9]{16,}|password[[:space:]]*[:=][[:space:]]*["'"'"'][^"'"'"']+["'"'"']|INFOBROKER_[A-Z_]+_API_KEY[[:space:]]*=[^[:space:]]+'
scan_staged_for_secrets() {
  git -C "$PROJECT_DIR" diff --cached --unified=0 --no-color --diff-filter=ACMR 2>/dev/null \
    | awk '
        /^\+\+\+ b\// { file = substr($0, 7); next }
        /^@@ / {
          if (match($0, /\+[0-9]+/)) { ln = substr($0, RSTART + 1, RLENGTH - 1) + 0 }
          next
        }
        /^\+/ && !/^\+\+\+/ {
          printf "%s\t%d\t%s\n", file, ln, substr($0, 2)
          ln++
          next
        }
      ' \
    | grep -E "$SECRET_PATTERN" \
    | cut -f1,2 \
    | sed -e 's/\t/:/' -e 's/$/ [secret-pattern]/' \
    || true
}

# pipeline_version <project-dir> — the package version, resolved from the
# project path so the caller's cwd cannot change (or hide) it.
pipeline_version() {
  node -e '
    try { console.log(require(process.argv[1]).version); }
    catch { process.exit(1); }
  ' "$1/package.json" 2>/dev/null || echo "unknown"
}

# ── Staging deny-list ────────────────────────────────────────────────────────
# Paths that must never be committed even under whole-tree staging. The
# .gitignore covers most of these, but a force-add or a local ignore change
# must not bypass the pipeline's own backstop.
STAGE_DENY_RE='^(node_modules/|dist/|knowledge-base/|\.infobroker/|(.*/)?config\.local\.json$|(.*/)?\.env($|\.)|.*\.(sqlite|sqlite-wal|sqlite-shm|key|pem|p12|pfx)$|(.*/)?id_rsa(\.pub)?$|.*vector-store.*\.json$)'

# stage_path_denied <path> — 0 when the staged path is on the deny-list.
stage_path_denied() {
  [[ "$1" =~ $STAGE_DENY_RE ]]
}

# stage_denylist <newline-separated paths> — print the paths that match the
# deny-list. Empty output means the staged set is clean. Extracted from the
# driver so the policy can be tested without staging a real tree.
stage_denylist() {
  local path
  while IFS= read -r path; do
    if [[ -n "$path" && "$path" =~ $STAGE_DENY_RE ]]; then
      printf '%s\n' "$path"
    fi
  done <<<"$1"
}

# ── git identity guard ───────────────────────────────────────────────────────
require_git_identity() {
  local name email
  name=$(git -C "$PROJECT_DIR" config user.name 2>/dev/null || true)
  email=$(git -C "$PROJECT_DIR" config user.email 2>/dev/null || true)
  [[ -n "$name" && -n "$email" ]] || die "git user.name/user.email not configured — set them before committing."
}

# ── Run journal helpers ──────────────────────────────────────────────────────
# latest_run_dir <log-root> <repo> <branch> → newest run-* directory whose
# state.json records the same repo and branch. This is what makes --resume
# work across processes: without it the journal lives in a fresh timestamped
# directory and is unreachable on the next invocation.
latest_run_dir() {
  local root="$1" repo="$2" branch="$3" d
  [[ -d "$root" ]] || return 1
  while IFS= read -r d; do
    [[ -f "$d/state.json" ]] || continue
    [[ "$(json_from_file "$d/state.json" repo)" == "$repo" ]] || continue
    [[ "$(json_from_file "$d/state.json" branch)" == "$branch" ]] || continue
    printf '%s\n' "$d"
    return 0
  done < <(find "$root" -maxdepth 1 -type d -name 'run-*' 2>/dev/null | sort -r)
  return 1
}

# prune_runs <log-root> <keep> — delete older run-* directories beyond <keep>.
# Only directories directly under the log root matching run-* are touched.
prune_runs() {
  local root="$1" keep="${2:-10}" d i=0
  [[ -d "$root" ]] || return 0
  while IFS= read -r d; do
    i=$((i + 1))
    (( i <= keep )) && continue
    [[ -d "$d" && "$d" == "$root"/run-* ]] || continue
    rm -rf -- "$d"
  done < <(find "$root" -maxdepth 1 -type d -name 'run-*' 2>/dev/null | sort -r)
}

# state_init <state-file> <repo> <branch> <head> — initialize the journal.
# `started_at` is what makes wall time reportable later: the sum of step
# timings excludes gates, pushes, and idle time between steps.
state_init() {
  local path="$1" repo="$2" branch="$3" head="$4"
  node -e '
    const fs = require("fs");
    const [p, repo, branch, head] = process.argv.slice(1);
    fs.writeFileSync(p, JSON.stringify({ repo, branch, head, started_at: new Date().toISOString() }, null, 2));
  ' "$path" "$repo" "$branch" "$head" 2>/dev/null || true
}

# state_flag_get <state-file> <key> — prints true only when <key> is strictly
# true in the JSON journal, otherwise false; always returns 0.
state_flag_get() {
  local path="$1" key="$2" value
  value=$(node -e '
    const fs = require("fs");
    const [p, key] = process.argv.slice(1);
    let j = {};
    try { j = JSON.parse(fs.readFileSync(p, "utf8")); } catch { j = {}; }
    if (!j || typeof j !== "object" || Array.isArray(j)) j = {};
    process.stdout.write(j[key] === true ? "true" : "false");
  ' "$path" "$key" 2>/dev/null) || value="false"
  printf '%s\n' "${value:-false}"
}

# state_flag_set <state-file> <key> — sets <key> to true, treating malformed
# input as {}, and returns non-zero when the write fails.
state_flag_set() {
  local path="$1" key="$2"
  node -e '
    const fs = require("fs");
    const [p, key] = process.argv.slice(1);
    let j = {};
    try { j = JSON.parse(fs.readFileSync(p, "utf8")); } catch { j = {}; }
    if (!j || typeof j !== "object" || Array.isArray(j)) j = {};
    j[key] = true;
    fs.writeFileSync(p, JSON.stringify(j, null, 2) + "\n");
  ' "$path" "$key" 2>/dev/null
}

# state_mark <state-file> <key> — mark a step/journal flag done.
state_mark() {
  local path="$1" key="$2"
  state_flag_set "$path" "$key"
}

# ── Completion-token gates ───────────────────────────────────────────────────
# require_token <file> <ere> <label> — 0 when the file has a whole-line match
# for <ere>; otherwise prints an error to stderr and returns 1 (never exits).
require_token() {
  local file="$1" ere="$2" label="$3"
  if [[ -f "$file" ]] && grep -qE "$ere" "$file" 2>/dev/null; then
    return 0
  fi
  printf 'Missing required completion token [%s] in %s\n' "$label" "$file" >&2
  return 1
}

# sync_completion_kind <file> — prints the last whole-line match among the two
# exact sync tokens: complete | no-req, else missing (returning 1).
sync_completion_kind() {
  local file="$1" line
  line=$(grep -E '^SYNC COMPLETE( \(no REQ changes\))?\.$' "$file" 2>/dev/null | tail -1 || true)
  case "$line" in
    "SYNC COMPLETE.") printf 'complete\n'; return 0 ;;
    "SYNC COMPLETE (no REQ changes).") printf 'no-req\n'; return 0 ;;
    *) printf 'missing\n'; return 1 ;;
  esac
}

# readme_verify_high_count <file> — prints the last VERIFY high-severity count,
# or returns 1 when no exact-shaped line exists.
readme_verify_high_count() {
  local file="$1" line count
  line=$(grep -E '^VERIFY .* ([0-9]+) high-severity finding(\(s\)|s)?\.$' "$file" 2>/dev/null | tail -1 || true)
  if [[ -z "$line" ]]; then
    return 1
  fi
  count=$(sed -E 's/^VERIFY .* ([0-9]+) high-severity finding(\(s\)|s)?\.$/\1/' <<<"$line")
  [[ "$count" =~ ^[0-9]+$ ]] || return 1
  printf '%s\n' "$count"
}

# ── Findings parsing ─────────────────────────────────────────────────────────
# ref_drift <snapshot-file> <work-file> → drifted | (empty)
# Byte compare so a generated reference edited after its snapshot is reported
# before the regeneration step converges the edit away implicitly.
ref_drift() {
  if cmp -s "$1" "$2" 2>/dev/null; then
    return 0
  fi
  printf 'drifted\n'
}

# findings_count <path> → prints the finding count when the summary parses and
# `findings` is an integer or an array; exits 1 otherwise. A malformed AI
# summary must fail the step rather than silently degrade to "?".
findings_count() {
  node -e '
    const fs = require("fs");
    let j;
    try { j = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); }
    catch { process.exit(1); }
    const f = j.findings;
    if (Number.isInteger(f)) { console.log(f); process.exit(0); }
    if (Array.isArray(f)) { console.log(f.length); process.exit(0); }
    process.exit(1);
  ' "$1" 2>/dev/null
}

# valid_scan_summary <file> -> 0 iff the summary parses with a numeric/array
# findings field and status == complete.
valid_scan_summary() {
  local file="$1"
  findings_count "$file" >/dev/null 2>&1 || return 1
  [[ "$(json_from_file "$file" status)" == "complete" ]]
}

# scan_findings — sum findings across every scan summary. Prints "?" when no
# summary parses (call sites still fail closed on invalid summaries).
scan_findings() {
  local total=0 found=false f count
  for f in "$PIPELINE_RUN_DIR"/scan-*.json; do
    [[ -f "$f" ]] || continue
    if count=$(findings_count "$f"); then
      total=$((total + count))
      found=true
    fi
  done
  if $found; then echo "$total"; else echo "?"; fi
}

# run_scan_deterministic — reference + git-ref hygiene scripts (fast, no model).
# Clears stale scan summaries first, runs both scanners from PROJECT_DIR so npx
# resolves there, and fails when either scanner fails or either expected
# summary is missing/malformed/incomplete. check-fixtures stays advisory.
run_scan_deterministic() {
  local rc=0 summary
  rm -f "$PIPELINE_RUN_DIR"/scan-*.json "$PIPELINE_RUN_DIR"/scan-*.txt 2>/dev/null || true
  if ! ( cd "$PROJECT_DIR" && time_it "scan-refs" npx tsx scripts/scan-refs.ts \
      --out "$PIPELINE_RUN_DIR/scan-refs.json" ); then
    warn "scan-refs failed (exit non-zero) — deterministic scan failed."
    rc=1
  fi
  if ! ( cd "$PROJECT_DIR" && time_it "scan-git-refs" npx tsx scripts/scan-git-refs.ts \
      --out "$PIPELINE_RUN_DIR/scan-git-refs.json" ); then
    warn "scan-git-refs failed (exit non-zero) — deterministic scan failed."
    rc=1
  fi
  for summary in "$PIPELINE_RUN_DIR/scan-refs.json" "$PIPELINE_RUN_DIR/scan-git-refs.json"; do
    if ! valid_scan_summary "$summary"; then
      warn "Deterministic scan summary missing, malformed, or incomplete: ${summary}"
      rc=1
    fi
  done
  # Informational: surface fixtures past the documented refresh cadence (§9.2).
  ( cd "$PROJECT_DIR" && npm run check-fixtures ) > "$PIPELINE_RUN_DIR/fixture-freshness.txt" 2>&1 \
    || warn "fixture-freshness check failed — see $PIPELINE_RUN_DIR/fixture-freshness.txt."
  return $rc
}

# dispositions_valid <path> → 0 when the file is a JSON array of
# {id: string, disposition: "fixed"|"rejected"} entries. A repair pass that
# writes prose instead must not silently seed the re-review with nothing.
dispositions_valid() {
  node -e '
    const fs = require("fs");
    let j;
    try { j = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); }
    catch { process.exit(1); }
    const ok = Array.isArray(j) && j.length > 0 && j.every(
      (e) => e && typeof e.id === "string" && (e.disposition === "fixed" || e.disposition === "rejected"),
    );
    process.exit(ok ? 0 : 1);
  ' "$1" 2>/dev/null
}

# ── Step-range selection ─────────────────────────────────────────────────────
# step_should_run <order> <step> <start> <end> → 0 when <step> is inside the
# requested range, 1 when it should be skipped. Pure: depends only on its
# arguments, so it is unit-testable without running the pipeline.
step_should_run() {
  local order="$1" step="$2" start="$3" end="$4" before upto
  if [[ -n "$start" ]]; then
    before="${order%%"$start"*}"
    if [[ "$before" != "$order" && " $before " == *" $step "* ]]; then
      return 1
    fi
  fi
  if [[ -n "$end" ]]; then
    upto="${order%%"$end"*}"
    if [[ "$upto" != "$order" ]]; then
      if [[ " $upto " == *" $step "* || "$step" == "$end" ]]; then
        return 0
      fi
      return 1
    fi
  fi
  return 0
}

# should_skip_step <state-file> <resume-active> <step> <order> <start> <end>
# 0 when a resumed run already recorded <step> done, or <step> is outside the
# requested range. <resume-active> must be the resolved run-journal state, so
# --run-id/PIPELINE_RUN_DIR resume the same way --resume does.
should_skip_step() {
  local state_file="$1" resume_active="$2" step="$3" order="$4" start="$5" end="$6"
  if [[ "$resume_active" == "true" ]] \
      && [[ "$(json_from_file "$state_file" "$step")" == "true" ]]; then
    return 0
  fi
  ! step_should_run "$order" "$step" "$start" "$end"
}

# ── opencode session helpers ─────────────────────────────────────────────────
# opencode runs connect to one persistent `opencode serve` instance and
# driven through a single continued session, so spec/code context is loaded
# once and reused across steps (instead of cold-starting each step).

# find_free_port — ask the OS for an unused TCP port (node is a pre-flight
# requirement). A fixed PIPELINE_PORT is honoured when set; otherwise a failed
# probe is fatal rather than silently borrowing a port that may be in use.
find_free_port() {
  if [[ -n "${PIPELINE_PORT:-}" ]]; then printf '%s\n' "$PIPELINE_PORT"; return 0; fi
  local attempt port
  for attempt in 1 2 3; do
    port=$(node -e 'const net=require("net");const s=net.createServer();s.listen(0,"127.0.0.1",()=>{process.stdout.write(String(s.address().port));s.close()})' 2>/dev/null || true)
    if [[ -n "$port" ]]; then printf '%s\n' "$port"; return 0; fi
  done
  return 1
}

# Start the persistent backend. Sets PIPELINE_SERVER_URL.
#
# opencode v2 serves a password-protected API: `opencode serve` generates a
# random password unless OPENCODE_PASSWORD is already set, and clients must
# present it via the same variable. Setting it ourselves keeps the backend
# deterministic and avoids scraping the generated secret out of the log.
ensure_server() {
  if [[ -n "${PIPELINE_SERVER_URL:-}" ]]; then return 0; fi
  local port="${PIPELINE_PORT:-}"
  if [[ -z "$port" ]]; then
    port=$(find_free_port) || die "Could not find a free port for opencode serve (set PIPELINE_PORT)."
  fi
  if [[ -z "${OPENCODE_PASSWORD:-}" ]]; then
    OPENCODE_PASSWORD=$(node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("base64url"))')
    export OPENCODE_PASSWORD
  fi
  info "Starting opencode serve on port ${port}..."
  opencode serve --port "$port" > "$PIPELINE_LOG_DIR/opencode-serve.log" 2>&1 &
  OPC_SERVE_PID=$!
  PIPELINE_SERVER_URL="http://localhost:${port}"

  # Wait for the server to come up.
  local i=0
  until curl -s -o /dev/null "$PIPELINE_SERVER_URL" 2>/dev/null; do
    i=$((i+1))
    if [[ $i -gt 60 ]]; then die "opencode serve did not come up within 60s (see $PIPELINE_LOG_DIR/opencode-serve.log)."; fi
    sleep 1
  done
  info "opencode serve ready at ${PIPELINE_SERVER_URL}"
}

# Resolve the shared session id. Uses a stable identifier so all steps in one
# run share a single conversation.
#
# opencode distinguishes two operations: `--title` CREATES a session (the id
# is only known afterward), while `--session <id>` CONTINUES an existing
# session by its `ses_...` id. There is no flag that creates a session and
# names its id in advance, so the first step must (a) create the session via
# `--title`, (b) capture the resulting `sessionID` from the JSON event stream,
# and then (c) later steps continue it via `--session <id>`.
#
# PIPELINE_SESSION_ID starts as a title; ensure_session promotes it to a real
# id (or leaves it alone if a caller/the resume path already supplied one).
ensure_session() {
  local title="${PIPELINE_SESSION_TITLE:-push-pipeline}"
  PIPELINE_SESSION_TITLE="$title"

  # Already resolved (resume / caller-provided): leave as-is.
  if [[ "${PIPELINE_SESSION_ID:-}" == ses_* ]]; then
    return 0
  fi

  # Bootstrap: create the session and capture its id via a minimal probe turn.
  local server="${PIPELINE_SERVER_URL:-http://localhost:${PIPELINE_PORT:-4096}}"
  local probe
  probe=$(
    opencode run --server "$server" --title "$title" --agent build --auto --format json \
      "Session bootstrap only — reply with the single word: ack" \
      2>>"$PIPELINE_LOG_FILE" \
    | grep -oE '"sessionID":"ses_[^"]+"' | head -1 \
    | sed -E 's/.*"sessionID":"(ses_[^"]+)"/\1/'
  )
  if [[ -n "$probe" ]]; then
    PIPELINE_SESSION_ID="$probe"
    info "Shared session resolved: $PIPELINE_SESSION_ID"
  else
    die "Failed to resolve shared session id for title '$title' (opencode serve may be down)"
  fi
}

# ── Timing ───────────────────────────────────────────────────────────────────
# record_timing <dir> <key> <seconds> — write one step's duration as its own
# file. Per-key files keep concurrent steps (the two AI scans) from clobbering
# each other. A repeated key (a resumed run, or a repair pass) is kept rather
# than overwritten: the aborted run's numbers are the evidence for how the time
# went, so they get a #N suffix instead of being lost.
record_timing() {
  local dir="$1" key="$2" secs="$3" candidate="$2" n=1
  mkdir -p "$dir" 2>/dev/null || true
  while [[ -f "$dir/$candidate" ]]; do
    n=$((n + 1))
    candidate="${key}#${n}"
  done
  printf '%s\n' "$secs" > "$dir/$candidate" 2>/dev/null || true
}
# print_timings <dir> — emit "<label>: <secs>" (sorted) and a total. The total
# is the sum of recorded steps, not wall time: concurrent lanes double-count.
# Every gate attempt, including the final gate and each repair_loop attempt, is
# recorded as gate-*/gate-*#N; commit and push time use phase-* keys.
print_timings() {
  local dir="$1"
  [[ -d "$dir" ]] || return 0
  node -e 'const fs=require("fs"),p=process.argv[1];let t=0;for(const f of fs.readdirSync(p).sort()){const v=Number(fs.readFileSync(p+"/"+f,"utf8").trim());if(!Number.isFinite(v))continue;t+=v;console.log("    "+f+": "+v)}console.log("    sum of steps (not wall time): "+t)' \
    "$dir" 2>/dev/null || true
}
# time_it <label> <command...> — run a command, record its wall time, return its
# exit code unchanged (so callers keep `set -e` semantics).
time_it() {
  local label="$1"; shift
  local start end rc saved
  start=$(date +%s)
  saved=$(trap -p ERR 2>/dev/null || true)
  trap - ERR
  set +e
  "$@"
  rc=$?
  set -e
  [[ -n "$saved" ]] && eval "$saved"
  end=$(date +%s)
  record_timing "${PIPELINE_RUN_DIR:-/tmp}/timings" "$label" "$((end - start))"
  return $rc
}

# static_audit_cmd — the cheap static preflight run before any AI edit.
# Excludes the full `npm run check` suite: the single final full gate runs on
# the tree about to be committed, and repair turns use targeted checks.
static_audit_cmd() {
  printf '%s\n' 'npm run typecheck && npm run lint:ts && npm run validate-spec && npm run validate-readme && npm run check-script-discipline && npm run version-sync'
}

# run_gate <label> <log> <command...> — run a gate, capture its output to <log>,
# print a short tail on failure, and return the command's exit code unchanged.
# Its wall time is recorded as gate-<label> so the run summary accounts for
# time the AI-step timings cannot see.
run_gate() {
  local label="$1" log="$2"; shift 2
  local rc saved start end
  if pipeline_stub_active; then
    printf 'STUB %s\n' "$label" > "$log"
    return 0
  fi
  start=$(date +%s)
  saved=$(trap -p ERR 2>/dev/null || true)
  trap - ERR
  set +e
  "$@" > "$log" 2>&1
  rc=$?
  set -e
  [[ -n "$saved" ]] && eval "$saved"
  end=$(date +%s)
  record_timing "${PIPELINE_RUN_DIR:-/tmp}/timings" "gate-$(printf '%s' "$label" | tr ' /' '--')" "$((end - start))"
  if [[ $rc -ne 0 ]]; then
    warn "${label} FAILED (exit ${rc}) — last lines of ${log}:"
    tail -30 "$log" 2>/dev/null || true
  fi
  return $rc
}

# run_pipeline_step <prompt-file> <out-file> [--model <m>] [--agent <a>] [--retry]
# Runs one step in the shared session. On retry, forks a fresh session.
# Records the step's wall time (key = prompt basename without .prompt.md/.md).
run_pipeline_step() {
  local prompt_file="$1" out_file="$2"
  local model="${PIPELINE_MODEL:-}" agent="${PIPELINE_AGENT:-build}" retry=false
  shift 2
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --model) model="$2"; shift 2 ;;
      --agent) agent="$2"; shift 2 ;;
      --retry) retry=true; shift ;;
      *) die "run_pipeline_step: unknown option '$1'" ;;
    esac
  done

  local prompt
  prompt=$(<"$prompt_file")

  # Fail loudly instead of tripping `set -u` on an unbound variable: a caller
  # that reaches this point before ensure_server/ensure_session has a bug.
  if [[ -z "${PIPELINE_SERVER_URL:-}" || -z "${PIPELINE_SESSION_ID:-}" ]]; then
    die "run_pipeline_step: pipeline backend not initialized (call ensure_server and ensure_session first)."
  fi

  local timeout_cmd=(opencode)
  if [[ "${OPC_TIMEOUT:-1800}" -gt 0 ]] && command -v timeout >/dev/null 2>&1; then
    timeout_cmd=(timeout "${OPC_TIMEOUT:-1800}" opencode)
  fi

  local args=()
  args+=(run --server "$PIPELINE_SERVER_URL" --session "$PIPELINE_SESSION_ID" --agent "$agent" --auto)
  [[ -n "$model" ]] && args+=(--model "$model")

  local start end
  start=$(date +%s)
  local saved
  saved=$(trap -p ERR 2>/dev/null || true)
  trap - ERR
  set +e
  "${timeout_cmd[@]}" "${args[@]}" "$prompt" > "$out_file" 2>> "$PIPELINE_LOG_FILE"
  OPC_RC=$?
  set -e
  [[ -n "$saved" ]] && eval "$saved"

  if [[ $OPC_RC -ne 0 ]] && $retry; then
    warn "Session step '${prompt_file}' failed (exit ${OPC_RC}) — retrying once in a forked session..."
    # Fork: use a fresh continuation to avoid a poisoned conversation state.
    local retry_args=(run --server "$PIPELINE_SERVER_URL" --session "$PIPELINE_SESSION_ID" --fork --agent "$agent" --auto)
    [[ -n "$model" ]] && retry_args+=(--model "$model")
    saved=$(trap -p ERR 2>/dev/null || true)
    trap - ERR
    set +e
    "${timeout_cmd[@]}" "${retry_args[@]}" "$prompt" > "${out_file}.retry" 2>> "$PIPELINE_LOG_FILE"
    OPC_RC=$?
    if [[ $OPC_RC -eq 0 ]]; then mv "${out_file}.retry" "$out_file"; fi
    set -e
    [[ -n "$saved" ]] && eval "$saved"
  fi

  end=$(date +%s)
  local label="${prompt_file##*/}"; label="${label%.prompt.md}"; label="${label%.md}"
  record_timing "${PIPELINE_RUN_DIR:-/tmp}/timings" "$label" "$((end - start))"
}

# stop_server — tear down the persistent backend.
stop_server() {
  if [[ -n "${OPC_SERVE_PID:-}" ]]; then
    kill "$OPC_SERVE_PID" 2>/dev/null || true
    unset OPC_SERVE_PID
  fi
}

# ── Release change base and diff helpers ────────────────────────────────────
# release_base_ref <project-dir> <probe-on:true|false> — prints the full commit
# SHA anchoring every change-set check. The highest numeric CalVer tag merged
# into HEAD and published on origin wins when probing is enabled; a local-only
# tag never outranks a published one. Fallback chain: highest local merged tag,
# origin/main, root commit. Probe failure warns and falls back to local tags.
release_base_ref() {
  local dir="$1" probe_on="${2:-false}"
  local local_raw local_tags origin_raw origin_tags="" mode="local"
  local selection outcome tag sha
  local_raw=$(git -C "$dir" tag --merged HEAD --list 'v*' 2>/dev/null || true)
  local_tags=$(printf '%s\n' "$local_raw" | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' || true)
  if [[ "$probe_on" == "true" ]] \
      && git -C "$dir" config --get remote.origin.url >/dev/null 2>&1; then
    if origin_raw=$(git -C "$dir" ls-remote --tags origin 'refs/tags/v*' 2>/dev/null); then
      origin_tags=$(printf '%s\n' "$origin_raw" \
        | awk '$2 !~ /\^\{\}$/ { sub("^refs/tags/", "", $2); print $2 }' \
        | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' || true)
      mode="probe"
    else
      warn "Cannot probe origin tags for the release base — falling back to local tags." >&2
    fi
  fi
  selection=$(node -e '
    const [mode, localRaw, originRaw] = process.argv.slice(1);
    const parse = (t) => {
      const m = /^v(\d+)\.(\d+)\.(\d+)$/.exec(t);
      return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
    };
    const uniq = (raw) => [...new Set(String(raw).split(/\s+/).filter(Boolean))].filter((t) => parse(t));
    const locals = uniq(localRaw);
    const origins = new Set(uniq(originRaw));
    let pool = locals;
    let outcome = "local";
    if (mode === "probe") {
      const published = locals.filter((t) => origins.has(t));
      if (published.length > 0) {
        pool = published;
        outcome = "published";
      } else if (locals.length > 0) {
        outcome = "fallback";
      } else {
        outcome = "none";
      }
    } else if (locals.length === 0) {
      outcome = "none";
    }
    if (pool.length === 0) { console.log("none"); process.exit(0); }
    pool.sort((a, b) => {
      const pa = parse(a), pb = parse(b);
      return pa[0] - pb[0] || pa[1] - pb[1] || pa[2] - pb[2];
    });
    console.log(`${outcome} ${pool[pool.length - 1]}`);
  ' "$mode" "$local_tags" "$origin_tags")
  if [[ "$selection" == "none" ]]; then
    sha=$(git -C "$dir" rev-parse --verify "origin/main^{commit}" 2>/dev/null \
      || git -C "$dir" rev-list --max-parents=0 HEAD 2>/dev/null | tail -1)
  else
    outcome="${selection%% *}"
    tag="${selection#* }"
    if [[ "$outcome" == "fallback" ]]; then
      warn "No merged release tag is published on origin — falling back to local tag ${tag}." >&2
    fi
    sha=$(git -C "$dir" rev-parse --verify "${tag}^{commit}" 2>/dev/null || true)
  fi
  [[ -n "$sha" ]] || { error "release_base_ref: could not resolve a release base commit."; return 1; }
  git -C "$dir" rev-parse --verify "${sha}^{commit}"
}

# diff_content <paths...> — added/removed lines since RELEASE_BASE, markers
# stripped. Committed and working-tree changes both appear.
diff_content() {
  git -C "$PROJECT_DIR" diff --unified=0 "$RELEASE_BASE" -- "$@" 2>/dev/null \
    | grep -E '^[+-]' \
    | grep -vE '^[+]{3}|^---' \
    | sed -E 's/^[+-]//'
}

# whitespace_only_diff <paths...> — true when no non-whitespace content changed.
whitespace_only_diff() {
  ! diff_content "$@" | grep -q '[^[:space:]]'
}

# version_only_diff_text — true when stdin carries only version-literal lines
# (JSON or TS/JS version fields, and blank lines). Shared by the release-base
# filter and the HEAD-relative sync-review check.
version_only_diff_text() {
  local line
  while IFS= read -r line; do
    [[ "$line" =~ ^[[:space:]]*\"version\"[[:space:]]*:[[:space:]]*\"[^\"]*\"[[:space:]]*,?[[:space:]]*$ ]] && continue
    [[ "$line" =~ ^[[:space:]]*version:[[:space:]]*\"[^\"]*\"[[:space:]]*,?[[:space:]]*$ ]] && continue
    if [[ "$line" =~ [^[:space:]] ]]; then
      return 1
    fi
  done
  return 0
}

# version_only_diff <paths...> — true when only version literals changed.
version_only_diff() {
  diff_content "$@" | version_only_diff_text
}

# sync_review_required <project-dir> — prints true | false. The independent
# code review is skipped when no source/config changed, and also when the only
# change is version literals in src/index.ts (the deterministic version bump).
sync_review_required() {
  local dir="$1" status line path changed_other=false
  status=$(git -C "$dir" status --porcelain --untracked-files=all -- src config.json 2>/dev/null || true)
  if [[ -z "$status" ]]; then
    printf 'false\n'
    return 0
  fi
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    path="${line:3}"
    case "$path" in
      *' -> '*) path="${path##* -> }" ;;
    esac
    if [[ "$path" != "src/index.ts" ]]; then
      changed_other=true
      break
    fi
  done <<<"$status"
  if $changed_other; then
    printf 'true\n'
    return 0
  fi
  if git -C "$dir" diff --unified=0 HEAD -- src/index.ts 2>/dev/null \
      | grep -E '^[+-]' | grep -vE '^[+]{3}|^---' | sed -E 's/^[+-]//' \
      | version_only_diff_text; then
    printf 'false\n'
  else
    printf 'true\n'
  fi
}

# readme_content_changed <project-dir> <base> — true when README.md differs
# from <base> after normalizing version tokens and the Last-updated date. The
# README-sync guard must ignore stamp-only edits and catch prose changes.
readme_content_changed() {
  local dir="$1" base="$2" old new
  old=$(git -C "$dir" show "$base:README.md" 2>/dev/null \
    | sed -E 's/v[0-9]+\.[0-9]+\.[0-9]+/vX.Y.Z/g; s/^Last updated: [0-9]{4}-[0-9]{2}-[0-9]{2}\.$/Last updated: DATE./')
  new=$(sed -E 's/v[0-9]+\.[0-9]+\.[0-9]+/vX.Y.Z/g; s/^Last updated: [0-9]{4}-[0-9]{2}-[0-9]{2}\.$/Last updated: DATE./' \
    "$dir/README.md" 2>/dev/null)
  [[ "$old" != "$new" ]]
}

# spec_req_change — true when any REQ body changed since RELEASE_BASE. The
# parser lives in scripts/lib/spec-req-change.ts so wrapped bodies and case
# changes are handled without fixed diff context. Harness stub has no spec.
spec_req_change() {
  if pipeline_stub_active; then return 1; fi
  local base_file="$PIPELINE_RUN_DIR/infobroker.base.md" verdict
  if ! git -C "$PROJECT_DIR" show "$RELEASE_BASE:infobroker.md" > "$base_file" 2>/dev/null; then
    die "cannot read infobroker.md at release base $RELEASE_BASE"
  fi
  if ! verdict=$(npx tsx "$LIB_DIR/../lib/spec-req-change.ts" --base "$base_file" --current "$PROJECT_DIR/infobroker.md"); then
    die "spec-req-change FAILED."
  fi
  [[ "$verdict" == "changed" ]]
}

# ── Run lock and HEAD guards ─────────────────────────────────────────────────
# acquire_repo_lock <project-dir> — open fd 9 on the lock file in the git common
# directory and take a non-blocking kernel flock. A held lock refuses naming
# the file and any recorded PID. The file is never unlinked; the kernel
# releases the lock when the process exits. LOCK_FILE is exported for release.
acquire_repo_lock() {
  local project_dir="$1" common
  common=$(cd "$project_dir" && cd "$(git rev-parse --git-common-dir)" && pwd -P) \
    || { error "Cannot locate the git common directory for $project_dir."; return 1; }
  LOCK_FILE="$common/infobroker-pipeline.lock"
  if ! exec 9<>"$LOCK_FILE"; then
    error "Cannot open lock file $LOCK_FILE."
    return 1
  fi
  if ! flock -n 9; then
    local holder
    holder=$(tr -d '[:space:]' < "$LOCK_FILE" 2>/dev/null || true)
    if [[ -n "$holder" ]]; then
      die "Another push-pipeline run holds $LOCK_FILE (recorded PID ${holder}). Wait for it to finish or stop that process, then re-run."
    fi
    die "Another push-pipeline run holds $LOCK_FILE. Wait for it to finish, then re-run."
  fi
  : > "$LOCK_FILE"
  printf '%s\n' "$$" > "$LOCK_FILE"
}

# release_repo_lock — close fd 9, releasing the kernel lock.
release_repo_lock() {
  if [[ -n "${LOCK_FILE:-}" ]]; then
    flock -u 9 2>/dev/null || true
    exec 9>&- 2>/dev/null || true
  fi
}

# preflight_divergence <project-dir> <branch> <force-push:true|false> — fetches
# origin <branch> and compares HEAD..FETCH_HEAD without an @{u} path. Prints
# fetch-failed and returns 0 on fetch failure, ok and returns 0 when up to
# date, behind:<N> and returns 0 when behind with force-push true, or
# behind:<N> and returns 1 when behind without force-push.
preflight_divergence() {
  local project_dir="$1" branch="$2" force_push="${3:-false}" behind
  if ! git -C "$project_dir" config --get remote.origin.url >/dev/null 2>&1; then
    printf 'ok\n'
    return 0
  fi
  if ! git -C "$project_dir" fetch origin "$branch" >/dev/null 2>&1; then
    printf 'fetch-failed\n'
    return 0
  fi
  behind=$(git -C "$project_dir" rev-list --count "HEAD..FETCH_HEAD" 2>/dev/null || printf '0')
  if [[ "$behind" == "0" ]]; then
    printf 'ok\n'
    return 0
  fi
  printf 'behind:%s\n' "$behind"
  if [[ "$force_push" == "true" ]]; then
    return 0
  fi
  return 1
}

# assert_head_unchanged <project-dir> <expected-head> <expected-branch> <phase>
# compares the full HEAD SHA and symbolic branch name; mismatch dies naming
# old/new and the phase. Non-committing concurrent edits remain unguarded.
assert_head_unchanged() {
  local project_dir="$1" expected_head="$2" expected_branch="$3" phase="$4"
  local actual_head actual_branch
  actual_head=$(git -C "$project_dir" rev-parse HEAD 2>/dev/null || true)
  actual_branch=$(git -C "$project_dir" symbolic-ref --short -q HEAD 2>/dev/null || printf 'detached')
  if [[ "$actual_head" != "$expected_head" || "$actual_branch" != "$expected_branch" ]]; then
    die "HEAD guard (${phase}): expected ${expected_branch} at ${expected_head}, found ${actual_branch} at ${actual_head}."
  fi
}

# assert_commit_parent <project-dir> <parent-sha> — verifies HEAD^ equals the
# validated pre-commit SHA after a single commit.
assert_commit_parent() {
  local project_dir="$1" expected_parent="$2" actual_parent
  actual_parent=$(git -C "$project_dir" rev-parse -q --verify HEAD^ 2>/dev/null || true)
  if [[ "$actual_parent" != "$expected_parent" ]]; then
    die "Commit parent guard: expected HEAD^ == ${expected_parent}, found ${actual_parent:-none}."
  fi
}

# ── Release tagging ──────────────────────────────────────────────────────────
# probe_remote_refs <remote> <branch> <tag> — one `git ls-remote` for the branch
# and tag, printing "<branchSha|-> <tagTargetSha|->". Annotated tags resolve to
# their peeled commit target (refs/tags/<tag>^{}) when present.
probe_remote_refs() {
  local remote="$1" branch="$2" tag="$3"
  local out sha ref branch_sha="-" tag_direct="-" tag_peeled="-" tagged
  if [[ -z "${PROJECT_DIR:-}" ]]; then
    echo "probe_remote_refs: PROJECT_DIR is not set" >&2
    return 1
  fi
  out=$(git -C "$PROJECT_DIR" ls-remote "$remote" \
    "refs/heads/$branch" "refs/tags/$tag" "refs/tags/$tag^{}" 2>/dev/null) || return 1
  while IFS=$'\t' read -r sha ref; do
    [[ -n "$ref" ]] || continue
    case "$ref" in
      "refs/heads/$branch") branch_sha="$sha" ;;
      "refs/tags/$tag") tag_direct="$sha" ;;
      "refs/tags/$tag^{}") tag_peeled="$sha" ;;
    esac
  done <<<"$out"
  tagged="$tag_direct"
  [[ "$tag_peeled" != "-" ]] && tagged="$tag_peeled"
  printf '%s %s\n' "$branch_sha" "$tagged"
}

# participating_remotes <project-dir> <no-mirror:true|false> — one remote name
# per line: origin always, plus github when configured and not opted out.
participating_remotes() {
  local project="$1" no_mirror="${2:-false}"
  printf 'origin\n'
  if [[ "$no_mirror" != "true" ]] \
      && git -C "$project" config --get remote.github.url >/dev/null 2>&1; then
    printf 'github\n'
  fi
}

# release_tag_message <version> — the annotated tag message: `v<version> — <title>`
# from the top `## <version> — <title>` CHANGELOG heading, or `Release v<version>`
# when no title exists.
release_tag_message() {
  local version="$1" changelog="${PROJECT_DIR:-.}/CHANGELOG.md" heading title="" escaped
  escaped="${version//./\\.}"
  if [[ -f "$changelog" ]]; then
    heading=$(grep -m1 -E "^##[[:space:]]+${escaped}([[:space:]]|$)" "$changelog" || true)
    if [[ "$heading" =~ ^##[[:space:]]+[^[:space:]]+[[:space:]]+—[[:space:]]*(.*)$ ]]; then
      title="${BASH_REMATCH[1]}"
      title="${title%"${title##*[![:space:]]}"}"
    fi
  fi
  if [[ -n "$title" ]]; then
    printf 'v%s — %s\n' "$version" "$title"
  else
    printf 'Release v%s\n' "$version"
  fi
}

# tag_release <version> <policy-cli> <snapshot-file>
# Publication is idempotent per participating remote: a tag present at HEAD on
# every present remote is kept, a tag present elsewhere is refused, and only a
# local-only tag may be created or moved (never a remote tag). A failed probe
# is fatal before any decision (update-policy D-092).
tag_release() {
  local version="$1" policy="$2" snapshot="${3:-}"
  local tag="v${version}" exists=0 tag_version="-" ancestor=0 local_commit="-" head_sha
  local name b t decision action reason tagged tag_msg
  local -a args=()
  tag_msg=$(release_tag_message "$version")
  head_sha=$(git -C "$PROJECT_DIR" rev-parse HEAD)
  git -C "$PROJECT_DIR" rev-parse -q --verify "refs/tags/${tag}" >/dev/null 2>&1 && exists=1
  if [[ "$exists" == "1" ]]; then
    tag_version=$(git -C "$PROJECT_DIR" show "${tag}:package.json" 2>/dev/null \
      | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).version))}catch{process.stdout.write("-")}})' \
      || printf '%s' "-")
    local_commit=$(git -C "$PROJECT_DIR" rev-parse -q --verify "refs/tags/${tag}^{commit}" 2>/dev/null \
      || printf '%s' "-")
    git -C "$PROJECT_DIR" merge-base --is-ancestor "$tag" HEAD 2>/dev/null && ancestor=1
  fi
  args=(tag-action --current "$version" --exists "$exists" --head "$head_sha" \
    --local-tag-commit "$local_commit" --tag-version "$tag_version" --ancestor "$ancestor")
  if [[ -n "$snapshot" ]]; then
    while IFS=$'\t' read -r name b t; do
      [[ -n "$name" ]] || continue
      [[ -n "$t" ]] || t="-"
      args+=(--remote-tag "$name=$t")
    done < "$snapshot"
  fi
  decision=$(npx tsx "$policy" "${args[@]}") \
    || die "release-policy tag-action FAILED."
  action="${decision%%|*}"
  reason="${decision#*|}"
  case "$action" in
    create)
      git -C "$PROJECT_DIR" tag -a -m "$tag_msg" "$tag"
      ;;
    move)
      warn "Tag ${tag} — ${reason}."
      git -C "$PROJECT_DIR" tag -f -a -m "$tag_msg" "$tag"
      ;;
    keep)
      if [[ "$exists" != "1" ]]; then
        git -C "$PROJECT_DIR" tag -a -m "$tag_msg" "$tag"
      elif [[ "$local_commit" != "$head_sha" ]]; then
        warn "Tag ${tag} — ${reason}."
        git -C "$PROJECT_DIR" tag -f -a -m "$tag_msg" "$tag"
      fi
      ;;
    refuse)
      die "Tag ${tag}: ${reason}."
      ;;
    *)
      die "release-policy returned an unknown tag action '${action}'."
      ;;
  esac
  tagged=$(git -C "$PROJECT_DIR" show "${tag}:package.json" 2>/dev/null \
    | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).version))}catch{process.stdout.write("-")}})' \
    || printf '%s' "-")
  [[ "$tagged" == "$version" ]] \
    || die "Tag ${tag} points at package.json version '${tagged}', expected '${version}'."
}

# derive_release_tag <version> — the tag name for a release version. One
# definition so the shippable probe, the tag command and the refspec cannot
# disagree about the tag's spelling.
derive_release_tag() {
  printf 'v%s\n' "$1"
}

# ── Review scope ─────────────────────────────────────────────────────────────
# The read-through reviews the change set every run, then one spec shard as a
# drift pass. Shards are defined by section anchors, not line numbers, so they
# survive spec growth. The cursor is the newest "(review SN/K)" marker in a
# pipeline commit subject; "(deep review)" resets the rotation to S1.
REVIEW_SHARD_IDS=(S1 S2 S3 S4 S5 S6)
REVIEW_SHARD_SECTIONS=(
  "§1-§3 (mission, failure modes, standing rules)"
  "§4.1-§4.5 (contracts, config, core tools, resilience, state)"
  "§4.6-§4.11 (providers, artifacts, integrity, knowledge base, deploy, security)"
  "§5-§8 (build, runtime, dispatch, corroboration)"
  "§9-§10 (verification, artifacts and handoff)"
  "§A-§E (appendices)"
)

# review_shard_count — the number of shards.
review_shard_count() {
  printf '%s\n' "${#REVIEW_SHARD_IDS[@]}"
}

# next_review_shard <last-id> — the shard to review next. An empty or unknown
# id starts at the first shard; the last shard wraps to the first.
next_review_shard() {
  local last="$1" i
  if [[ -n "$last" ]]; then
    for i in "${!REVIEW_SHARD_IDS[@]}"; do
      if [[ "${REVIEW_SHARD_IDS[$i]}" == "$last" ]]; then
        printf '%s\n' "${REVIEW_SHARD_IDS[$(( (i + 1) % ${#REVIEW_SHARD_IDS[@]} ))]}"
        return 0
      fi
    done
  fi
  printf '%s\n' "${REVIEW_SHARD_IDS[0]}"
}

# review_shard_sections <id> — the human-readable section range for a shard.
review_shard_sections() {
  local id="$1" i
  for i in "${!REVIEW_SHARD_IDS[@]}"; do
    if [[ "${REVIEW_SHARD_IDS[$i]}" == "$id" ]]; then
      printf '%s\n' "${REVIEW_SHARD_SECTIONS[$i]}"
      return 0
    fi
  done
  printf '%s\n' "${REVIEW_SHARD_SECTIONS[0]}"
}

# last_review_shard <git log --format=%B output> — the shard named by the
# newest line-initial "Push pipeline <date> (review SN/K)" marker in a commit
# subject or body, or empty when none exists. Stops at the first pipeline line
# so the caller can pass git log output newest-first. A "(deep review)" line
# (or an unmarked pipeline line) intentionally yields empty, which restarts the
# rotation at S1. Full commit messages are required because split-series
# bucket commits carry the marker in their shared body.
last_review_shard() {
  local line input="${1:-}"
  while IFS= read -r line; do
    case "$line" in
      "Push pipeline "*)
        # The newest pipeline run decides the cursor. A marked subject names the
        # shard it reviewed; an unmarked or deep subject resets to the first.
        if [[ "$line" =~ \(review\ (S[0-9]+)/[0-9]+\) ]]; then
          printf '%s\n' "${BASH_REMATCH[1]}"
        else
          printf '\n'
        fi
        return 0
        ;;
    esac
  done <<<"$input"
  printf '\n'
}

# Creates, moves, or refuses the tag v<version>; see the header at the top of
# this section. Requires PROJECT_DIR.

# classify_gate_failure <gate-exit-code> <attempt> <max> → pass | repair | giveup
# Pure decision used by repair_loop. A non-zero gate is repaired until
# <attempt> reaches <max>, then given up — which is what bounds the loop.
# Extracted so the bound is testable without running a gate or an agent.
classify_gate_failure() {
  local rc="$1" attempt="$2" max="$3"
  if [[ "$rc" == "0" ]]; then
    printf 'pass\n'
  elif (( attempt >= max )); then
    printf 'giveup\n'
  else
    printf 'repair\n'
  fi
}

# ai_diff_gate_action <no_ai> <accept> <interactive> <dirty> → pass | prompt | require-flag
# Pure decision for the post-final-gate AI-diff acceptance gate. A deterministic
# (--no-ai) release or a clean tree passes unchanged; otherwise the tree needs
# explicit acceptance, either by interactive prompt or --accept-ai-diff.
ai_diff_gate_action() {
  local no_ai="$1" accept="$2" interactive="$3" dirty="$4"
  if [[ "$no_ai" == "true" || "$dirty" != "true" ]]; then
    printf 'pass\n'
    return 0
  fi
  if [[ "$accept" == "true" ]]; then
    printf 'pass\n'
    return 0
  fi
  if [[ "$interactive" == "true" ]]; then
    printf 'prompt\n'
    return 0
  fi
  printf 'require-flag\n'
}

# repair_permitted <no_ai> <dry_run> → repair | no-ai | dry-run
# A mode with no model backend cannot drive a repair turn, so it fails closed on
# the first gate failure instead of looping into "backend not initialized".
# `no-ai` wins when both are set: the release path is the operator's choice and
# carries the more specific message. Pure, so the pipeline test harness can pin
# the decision without starting a server.
repair_permitted() {
  local no_ai="${1:-false}" dry_run="${2:-false}"
  if [[ "$no_ai" == "true" ]]; then
    printf 'no-ai\n'
  elif [[ "$dry_run" == "true" ]]; then
    printf 'dry-run\n'
  else
    printf 'repair\n'
  fi
}

# review_required <porcelain-status-output> → true | false
# The independent code review reads source and configuration only. A docs-only
# change set has nothing for it to review, so it is skipped rather than spending
# a model turn on an empty diff. Matches tracked, untracked, and renamed paths.
review_required() {
  if printf '%s\n' "$1" | grep -qE '(^|[[:space:]])(src/|config\.json)'; then
    printf 'true\n'
  else
    printf 'false\n'
  fi
}

# review_gate_decision <critical> <high> <attempt> <max> → halt | giveup | repair | pass
# Pure decision for the post-sync code-review gate. A critical finding halts:
# repairing a correctness defect without a failing test is a human call. High
# findings are repaired until <attempt> reaches <max>, which bounds the loop.
review_gate_decision() {
  local critical="$1" high="$2" attempt="$3" max="$4"
  if (( critical > 0 )); then
    printf 'halt\n'
  elif (( high > 0 && attempt >= max )); then
    printf 'giveup\n'
  elif (( high > 0 )); then
    printf 'repair\n'
  else
    printf 'pass\n'
  fi
}

# ── Bounded auto-repair ──────────────────────────────────────────────────────
# repair_loop <label> <gate-cmd> <prompt-template> <max> <log> <out>
# Runs a gate; on failure renders the fix-gate prompt with the failure log and
# runs one repair turn under the full model, then re-runs the gate. Returns the
# gate's exit code. Callers must treat a non-zero return as "human attention
# required" and stop. The loop is bounded so a repair can never spiral.
repair_loop() {
  local label="$1" gate_cmd="$2" prompt_template="$3" max="$4" log="$5" out="$6"
  local attempt=0 rc prompt_file="" decision=""
  if pipeline_stub_active; then
    printf 'STUB %s\n' "$label" > "$log"
    REPAIR_ATTEMPTS["$label"]=0
    return 0
  fi
  while :; do
    local saved start end
    start=$(date +%s)
    saved=$(trap -p ERR 2>/dev/null || true)
    trap - ERR
    set +e
    ( cd "$PROJECT_DIR" && bash -c "$gate_cmd" ) > "$log" 2>&1
    rc=$?
    set -e
    [[ -n "$saved" ]] && eval "$saved"
    end=$(date +%s)
    record_timing "${PIPELINE_RUN_DIR:-/tmp}/timings" \
      "gate-$(printf '%s' "$label" | tr ' /' '--')" "$((end - start))"
    decision=$(classify_gate_failure "$rc" "$attempt" "$max")
    # A mode without a backend fails closed on the first failure instead of
    # looping into "backend not initialized".
    local mode
    mode=$(repair_permitted "${NO_AI:-false}" "${DRY_RUN:-false}")
    if [[ "$decision" != "pass" && "$mode" != "repair" ]]; then
      REPAIR_ATTEMPTS["$label"]="$attempt"
      case "$mode" in
        no-ai)   error "$label: FAILED (exit ${rc}) — --no-ai does not repair; human attention required." ;;
        dry-run) error "$label: FAILED (exit ${rc}) — dry run does not repair; human attention required." ;;
      esac
      tail -20 "$log" 2>/dev/null || true
      return "$rc"
    fi
    case "$decision" in
      pass)
        if [[ $attempt -gt 0 ]]; then
          info "$label: PASSED after ${attempt} repair attempt(s)."
        fi
        REPAIR_ATTEMPTS["$label"]="$attempt"
        return 0
        ;;
      giveup)
        REPAIR_ATTEMPTS["$label"]="$attempt"
        error "$label: FAILED after ${attempt} repair attempt(s) — human attention required."
        tail -20 "$log" 2>/dev/null || true
        return "$rc"
        ;;
      repair)
        attempt=$((attempt + 1))
        warn "$label: FAILED (exit ${rc}) — repair attempt ${attempt}/${max}..."
        ;;
    esac
    prompt_file="$PIPELINE_RUN_DIR/repair-$(printf '%s' "$label" | tr ' /' '--')-${attempt}.prompt.md"
    sed -e "s|<LABEL>|$label|g" \
        -e "s|<GATE_CMD>|$gate_cmd|g" \
        -e "s|<FAILURE_LOG>|$log|g" \
        -e "s|<FIX_TXT>|$out|g" \
        -e "s|<ATTEMPT>|$attempt|g" \
        -e "s|<MAX_ATTEMPTS>|$max|g" \
        "$prompt_template" > "$prompt_file"
    run_pipeline_step "$prompt_file" "${out}.attempt-${attempt}" \
      --agent "${PIPELINE_REPAIR_AGENT:-build}" --model "$PIPELINE_MODEL" --retry
    if [[ $OPC_RC -ne 0 ]]; then
      warn "$label: repair turn failed (exit ${OPC_RC}); re-checking the gate."
    fi
  done
}

# should_commit <staged-diff-exit-code> → commit | skip
# git diff --staged --quiet exits 0 when nothing is staged, so a release with
# no staged change must not create an empty commit. Extracted for testing.
should_commit() {
  if [[ "$1" == "0" ]]; then
    printf 'skip\n'
  else
    printf 'commit\n'
  fi
}

# print_no_commit_guidance <project-dir> — non-destructive recovery advice
# after a --no-commit run. Every command carries -C <project-dir>; it never
# suggests reset --hard or clean -fd.
print_no_commit_guidance() {
  local project_dir="$1"
  printf '%s\n' \
    "Inspect what the run left behind:" \
    "  git -C \"${project_dir}\" status --short" \
    "  git -C \"${project_dir}\" diff --cached --stat" \
    "" \
    "Keep the reviewed changes by committing them:" \
    "  git -C \"${project_dir}\" add -A" \
    "  git -C \"${project_dir}\" commit" \
    "Or unstage all changes with a mixed reset (keeps the working tree):" \
    "  git -C \"${project_dir}\" reset" \
    "Then review what remains:" \
    "  git -C \"${project_dir}\" status --short" \
    "Restore only named paths from HEAD:" \
    "  git -C \"${project_dir}\" checkout -- <path>" \
    "Remove untracked files only after reviewing them."
}

# compose_commit_summary <mode> <sync_kind> <changelog_state> <scan_findings>
#   <steps_passed_csv> — truthful commit message summary. Steps not passed or
#   skipped are never claimed. Deterministic mode reports only the release and
#   numeric scan count; full mode reports each step that actually passed.
compose_commit_summary() {
  local mode="$1" sync_kind="$2" changelog_state="$3" scan_findings="$4" passed="$5"
  local -a parts=()
  if [[ "$mode" == "deterministic" ]]; then
    parts+=("Deterministic release.")
    if [[ "$scan_findings" =~ ^[0-9]+$ ]]; then
      parts+=("Dead-code scan: ${scan_findings} findings.")
    fi
  else
    [[ ",${passed}," == *",audit,"* ]] && parts+=("Spec audited.")
    [[ "$sync_kind" == "complete" ]] && parts+=("Server synced to spec.")
    [[ "$changelog_state" == "updated" ]] && parts+=("Changelog updated.")
    if [[ "$scan_findings" =~ ^[0-9]+$ ]]; then
      parts+=("Dead-code scan: ${scan_findings} findings.")
    fi
    [[ ",${passed}," == *",readme,"* ]] && parts+=("README and references refreshed.")
  fi
  local IFS=' '
  printf '%s\n' "${parts[*]}"
}

# compose_commit_trailers <release_base> <version> <review_shard> <run_id> <repairs>
# — stable commit trailers appended after the summary. Empty shard/repairs are
# normalized to "none".
compose_commit_trailers() {
  local base="$1" version="$2" shard="$3" run_id="$4" repairs="$5"
  [[ -n "$shard" ]] || shard="none"
  [[ -n "$repairs" ]] || repairs="none"
  printf 'Release-Base: %s\nRelease-Version: %s\nReview-Shard: %s\nRun-Id: %s\nRepairs: %s\n' \
    "$base" "$version" "$shard" "$run_id" "$repairs"
}

# write_release_archive <version> — copy the durable run record to the archive
# directory: $INFOBROKER_RELEASE_ARCHIVE or
# ${XDG_STATE_HOME:-$HOME/.local/state}/infobroker/releases/run-<version>-<timestamp>.
# Prints the archive path. Missing artifacts are skipped.
write_release_archive() {
  local version="$1" source_dir="${PIPELINE_RUN_DIR:-}" base ts dest f
  [[ -n "$source_dir" && -d "$source_dir" ]] || return 0
  base="${INFOBROKER_RELEASE_ARCHIVE:-${XDG_STATE_HOME:-$HOME/.local/state}/infobroker/releases}"
  ts="${TIMESTAMP:-$(date +%Y%m%d-%H%M%S)}"
  dest="$base/run-${version}-${ts}"
  mkdir -p "$dest" || return 1
  for f in state.json publish-snapshot.tsv readthrough.json sync-review.json scan-refs.json scan-git-refs.json fixture-freshness.txt readiness.txt; do
    if [[ -f "$source_dir/$f" ]]; then
      cp "$source_dir/$f" "$dest/$f" || true
    fi
  done
  if [[ -d "$source_dir/timings" ]]; then
    mkdir -p "$dest/timings" || true
    cp -R "$source_dir/timings/." "$dest/timings/" 2>/dev/null || true
  fi
  printf '%s\n' "$dest"
}

# dry_run_tree_unchanged <project-dir> <start-status> — 0 when the porcelain
# working-tree status still equals the status captured before dry-run work.
dry_run_tree_unchanged() {
  local project_dir="$1" start_status="$2" current
  current=$(git -C "$project_dir" status --porcelain 2>/dev/null || true)
  [[ "$current" == "$start_status" ]]
}

# push_action <no_push> <yes> <interactive> <shippable> → one of:
#   skip | nothing | auto | prompt | require-tty
# Returns 1 for require-tty so the caller can fail closed.
push_action() {
  local no_push="$1" yes="$2" interactive="$3" shippable="$4"
  if [[ "$no_push" == "true" ]]; then printf 'skip\n'; return 0; fi
  if [[ "$shippable" != "true" ]]; then printf 'nothing\n'; return 0; fi
  if [[ "$yes" == "true" ]]; then printf 'auto\n'; return 0; fi
  if [[ "$interactive" != "true" ]]; then printf 'require-tty\n'; return 1; fi
  printf 'prompt\n'
}

# ── Split commit series ──────────────────────────────────────────────────────
# split_commit_series <project_dir> <date> <prev_version> <new_version> \
#                     <snapshot_dir> <stamp_paths_file> <body>
#
# Commits the staged tree as one commit per AGENTS.md concern bucket instead of
# one bulk commit. The version stamps and the new CHANGELOG entry are lifted out
# to a snapshot, the working tree is rewound to <prev_version>, and each earlier
# commit then carries the pre-run version — so the pre-commit `version-sync`
# hook and validate-spec/validate-readme stay green at every commit. The stamps
# and the CHANGELOG entry are restored before the final release commit. Without the rewind, every earlier commit would
# fail the hook and `validate-spec`/`validate-readme`.
#
# Exit: 0 = series committed; 1 = failure (tree restored, no partial series
# left in history); 3 = nothing staged.
split_commit_series() {
  local project_dir="$1" date="$2" prev_version="$3" new_version="$4"
  local snapshot_dir="$5" stamp_paths_file="$6" body="$7"
  local pre_head plan_file paths_file snap_dir rc=0 rewound=false
  pre_head="$(git -C "$project_dir" rev-parse HEAD)"
  plan_file="$snapshot_dir/commit-plan.tsv"
  paths_file="$snapshot_dir/changed-paths.txt"
  snap_dir="$snapshot_dir/stamps"
  # The planner ships with the pipeline, not with the target tree, so resolve it
  # from this file's location.
  local lib_dir policy
  lib_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  policy="$(cd "$lib_dir/../lib" && pwd)/release-policy.ts"
  local f key subject path

  mkdir -p "$snapshot_dir" || return 1
  git -C "$project_dir" diff --cached --name-only > "$paths_file" || return 1
  if [[ ! -s "$paths_file" ]]; then
    warn "Split commit series: nothing staged."
    return 3
  fi
  # Unstage: the index must hold HEAD so each bucket stages only its own paths.
  # The working tree keeps the full final content.
  git -C "$project_dir" reset -q || return 1

  local version_changed=0
  [[ "$prev_version" != "$new_version" && "$prev_version" != "unknown" ]] && version_changed=1
  if ! npx tsx "$policy" commit-plan --paths-file "$paths_file" --date "$date" --version "$new_version" \
      --version-changed "$version_changed" > "$plan_file"; then
    error "Split commit series: commit-plan FAILED."
    return 1
  fi

  # Rewind every stamp site to the pre-run version (and drop the new CHANGELOG
  # entry) so the intermediate commits are fully consistent trees.
  if [[ "$prev_version" != "$new_version" && "$prev_version" != "unknown" && -s "$stamp_paths_file" ]]; then
    while IFS= read -r f; do
      [[ -n "$f" ]] || continue
      mkdir -p "$snap_dir/$(dirname "$f")"
      cp "$project_dir/$f" "$snap_dir/$f" || { error "Split commit series: could not snapshot $f."; return 1; }
    done < "$stamp_paths_file"
    if ! ( cd "$project_dir" && npx tsx scripts/version.ts set "$prev_version" ) >/dev/null; then
      error "Split commit series: version rewind FAILED."
      while IFS= read -r f; do [[ -n "$f" && -f "$snap_dir/$f" ]] && cp "$snap_dir/$f" "$project_dir/$f"; done < "$stamp_paths_file"
      return 1
    fi
    if ! git -C "$project_dir" checkout HEAD -- CHANGELOG.md 2>/dev/null; then
      error "Split commit series: could not restore the pre-run CHANGELOG.md."
      while IFS= read -r f; do [[ -n "$f" && -f "$snap_dir/$f" ]] && cp "$snap_dir/$f" "$project_dir/$f"; done < "$stamp_paths_file"
      return 1
    fi
    rewound=true
  fi

  # _split_typecheck_commit <project_dir> <scratch_dir> — typecheck one commit's
  # tree in a throwaway worktree. Typechecking the working tree would prove
  # nothing: it already contains every later bucket.
  _split_typecheck_commit() {
    local project_dir="$1" dir="$2" tc_rc=0
    # The harness repo has no project scripts; its typecheck proves nothing
    # about the pipeline control flow under test.
    if pipeline_stub_active; then return 0; fi
    rm -rf "$dir"
    git -C "$project_dir" worktree add -q --detach "$dir" HEAD 2>/dev/null || return 1
    ln -sfn "$project_dir/node_modules" "$dir/node_modules" 2>/dev/null || true
    ( cd "$dir" && npm run typecheck >/dev/null 2>&1 ) || tc_rc=1
    git -C "$project_dir" worktree remove --force "$dir" >/dev/null 2>&1 || true
    return $tc_rc
  }

  # Read the plan into parallel arrays so the buckets can be walked in order.
  local -a p_keys=() p_subjects=() p_paths=()
  while IFS=$'\t' read -r key subject path; do
    [[ -n "$key" ]] || continue
    p_keys+=("$key"); p_subjects+=("$subject"); p_paths+=("$path")
  done < "$plan_file"
  local n=${#p_keys[@]} i=0

  while (( i < n )); do
    local bkey="${p_keys[$i]}" bsubject="${p_subjects[$i]}"
    local -a batch=()
    while (( i < n )) && [[ "${p_keys[$i]}" == "$bkey" ]]; do
      batch+=("${p_paths[$i]}")
      i=$((i + 1))
    done
    # The release bucket is committed last, after the stamps are restored.
    [[ "$bkey" == "release" ]] && continue
    git -C "$project_dir" add -A -- "${batch[@]}" || { rc=1; break; }
    if [[ -z "$(git -C "$project_dir" diff --cached --name-only)" ]]; then
      continue
    fi
    local commit_parent
    commit_parent="$(git -C "$project_dir" rev-parse HEAD)"
    if ! git -C "$project_dir" commit -q -m "$bsubject" -m "$body"; then
      error "Split commit series: ${bkey} commit FAILED."
      rc=1; break
    fi
    if [[ "$(git -C "$project_dir" rev-parse -q --verify HEAD^ 2>/dev/null || true)" != "$commit_parent" ]]; then
      error "Split commit series: ${bkey} commit parent mismatch."
      rc=1; break
    fi
    if ! _split_typecheck_commit "$project_dir" "$snapshot_dir/verify"; then
      error "Split commit series: typecheck FAILED for the ${bkey} commit."
      rc=1; break
    fi
    info "  committed: ${bsubject}"
  done

  # Restore the final stamps and commit what is left: the stamp hunks plus the
  # new CHANGELOG entry.
  if (( rc == 0 )) && $rewound; then
    while IFS= read -r f; do
      [[ -n "$f" ]] || continue
      cp "$snap_dir/$f" "$project_dir/$f" || { rc=1; break; }
    done < "$stamp_paths_file"
  fi
  if (( rc == 0 )); then
    git -C "$project_dir" add -A -- . || rc=1
  fi
  if (( rc == 0 )) && [[ -n "$(git -C "$project_dir" diff --cached --name-only)" ]]; then
    local rel_subject="Release: ${new_version}" j
    for (( j = 0; j < n; j++ )); do
      if [[ "${p_keys[$j]}" == "release" ]]; then rel_subject="${p_subjects[$j]}"; break; fi
    done
    local release_parent
    release_parent="$(git -C "$project_dir" rev-parse HEAD)"
    if git -C "$project_dir" commit -q -m "$rel_subject" -m "$body"; then
      if [[ "$(git -C "$project_dir" rev-parse -q --verify HEAD^ 2>/dev/null || true)" != "$release_parent" ]]; then
        error "Split commit series: release commit parent mismatch."
        rc=1
      elif _split_typecheck_commit "$project_dir" "$snapshot_dir/verify"; then
        info "  committed: ${rel_subject}"
      else
        error "Split commit series: typecheck FAILED for the release commit."
        rc=1
      fi
    else
      error "Split commit series: release commit FAILED."
      rc=1
    fi
  fi

  if (( rc == 0 )) && [[ -n "$(git -C "$project_dir" status --porcelain)" ]]; then
    error "Split commit series: paths left uncommitted after the series."
    rc=1
  fi

  if (( rc != 0 )); then
    # Undo the partial series and restore the final tree: no half-applied
    # history, no lost work.
    git -C "$project_dir" reset -q --soft "$pre_head" 2>/dev/null || true
    if $rewound; then
      while IFS= read -r f; do
        [[ -n "$f" && -f "$snap_dir/$f" ]] && cp "$snap_dir/$f" "$project_dir/$f"
      done < "$stamp_paths_file"
    fi
    git -C "$project_dir" reset -q 2>/dev/null || true
    return 1
  fi
  return 0
}
