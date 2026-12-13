#!/usr/bin/env bash
# Runs ONE consumer-convergence probe execution (positive composition or one
# negative control) inside an isolated writable root with correct lifecycle:
#
# - setsid as the DIRECT backgrounded command, so $! is the session leader
#   PID and the negative process group -$pid factually exists (never wrapped
#   in a shell function — wrapping backgrounds the function's subshell and
#   the real target escapes the group).
# - waits for the probe result JSON emitted BY THE PRODUCT at
#   MODUS_REV003_CONSUMER_PROBE_RESULT, or an external bounded timeout.
# - on result, terminates the process group: SIGTERM bounded grace, then
#   SIGKILL escalation. The product never self-exits; lifecycle is host-side.
# - writes execution-lifecycle.json factually (host-side diagnostic only).
# - NEVER writes or infers a probe result in the product's name: absence of
#   result is infrastructure evidence, recorded only in the lifecycle file.
#
# The external timeout is a lifecycle/CI bound only. It never shortens or
# parametrizes the productive 60-minute RuntimeManager wait enforced inside
# the composition; the bound exists because a hung composition must not hang
# the workflow forever. 75 minutes default covers the internal composition
# budget plus generous startup/artifact-writing margin.
#
# Exit status: 0 when the product emitted a result; 72 when it did not
# (timeout or early exit) — the caller continues with the next execution
# either way; 64-71 for harness/usage infra failures.

set -euo pipefail

# kill -0 is not a factual aliveness check for our own children: a terminated
# child stays a zombie until reaped and kill -0 still succeeds, which would
# make the SIGTERM grace loop spin forever. /proc state is the factual signal.
process_alive() {
  local pid="$1"
  [[ -r "/proc/$pid/stat" ]] || return 1
  local state
  state=$(awk '{print $3}' "/proc/$pid/stat" 2>/dev/null) || return 1
  [[ "$state" != "Z" && "$state" != "X" && -n "$state" ]]
}

# A process GROUP is alive while any member (including the leader) exists in
# it — the leader exiting first never means the group is gone. pgrep -g
# counts members factually; zombies inside the group are transient (their
# parent reaps them) and the bounded wait absorbs the race.
group_alive() {
  local pgid="$1"
  pgrep -g "$pgid" >/dev/null 2>&1
}

# Cross-UID factual termination: a process that changed UID (the nobody
# harness drops into the unprivileged user) cannot be signalled by the runner
# user — the direct kill fails with EPERM and the group survives forever.
# CI runners have passwordless sudo for exactly this host-side lifecycle
# purpose; `sudo -n` never prompts and fails closed when unavailable. This
# grants no privilege to the product — it only ends processes the harness
# itself started.
kill_group() {
  local pgid="$1" signal="$2"
  # Partial-kill factual hazard: a direct kill on a mixed-UID process group
  # returns success when ANY member is signalled but silently skips members
  # owned by other UIDs (nobody). Never trust the direct kill's rc: after
  # delivering it, verify the group factually and escalate to sudo for the
  # survivors. sudo -n never prompts and fails closed when unavailable.
  kill -"$signal" -- "-$pgid" 2>/dev/null || true
  if group_alive "$pgid" && command -v sudo >/dev/null 2>&1; then
    sudo -n kill -"$signal" -- "-$pgid" 2>/dev/null || true
  fi
  # honest return: 0 only when no member of the group remains
  ! group_alive "$pgid"
}


usage() {
  echo "usage: $0 --writable-root PATH [--lifecycle-path PATH] [--result-timeout-ms MS] -- COMMAND [ARG...]" >&2
  exit 64
}

[[ "$(uname -s)" == "Linux" ]] || {
  echo "consumer probe execution runner is Linux-only" >&2
  exit 65
}
command -v setsid >/dev/null 2>&1 || {
  echo "consumer probe execution runner requires setsid" >&2
  exit 66
}

writable_root=""
lifecycle_path=""
result_timeout_ms="${MODUS_REV003_EXECUTION_RESULT_TIMEOUT_MS:-4500000}"
while (($#)); do
  case "$1" in
    --writable-root)
      (($# >= 2)) || usage
      writable_root="$2"
      shift 2
      ;;
    --lifecycle-path)
      (($# >= 2)) || usage
      lifecycle_path="$2"
      shift 2
      ;;
    --result-timeout-ms)
      (($# >= 2)) || usage
      result_timeout_ms="$2"
      shift 2
      ;;
    --)
      shift
      break
      ;;
    *) usage ;;
  esac
done
[[ -n "$writable_root" && $# -gt 0 ]] || usage
[[ "$writable_root" != "/" && "$writable_root" != "$HOME" ]] || {
  echo "refusing unsafe writable root $writable_root" >&2
  exit 67
}
writable_root="$(realpath -m "$writable_root")"

mkdir -p \
  "$writable_root/home" \
  "$writable_root/config" \
  "$writable_root/data" \
  "$writable_root/cache" \
  "$writable_root/runtime" \
  "$writable_root/probe-output" \
  "$writable_root/logs"
chmod 700 "$writable_root/runtime"

# defense in depth: the writable root itself must be absolute before any
# path is derived from it — same root cause class as run 49157399949.
writable_root="$(realpath -m "$writable_root")"

result_path="${MODUS_REV003_CONSUMER_PROBE_RESULT:-$writable_root/probe-output/result.json}"
artifact_root="${MODUS_REV003_CONSUMER_PROBE_ARTIFACT_ROOT:-$writable_root/probe-output/artifacts}"

# Absoluteness, fail-closed (run 49157399949 root cause): the packaged
# product resolves these paths against its own install cwd
# (/usr/lib/Modus) — a RELATIVE path propagated here therefore escapes the
# intended writable root and hits EACCES inside the product. The runner
# rejects any relative propagated path before spawning the product, never
# resolves silently. This is a harness-side invariant; the product's own
# resolve() is legitimate and unchanged.
for output_path in "$result_path" "$artifact_root"; do
  case "$output_path" in
    /*) ;;
    *)
      echo "probe output paths must be absolute (got relative: $output_path) — refusing to spawn product" >&2
      exit 69
      ;;
  esac
done

# Containment: result/artifact roots must live inside the writable root —
# required by the nobody harness and by the isolation invariant.
for output_path in "$result_path" "$artifact_root"; do
  resolved="$(realpath -m "$output_path")"
  if [[ "$resolved" != "$writable_root" && "$resolved" != "$writable_root"/* ]]; then
    echo "probe output paths must be inside the writable root" >&2
    exit 68
  fi
done

target_env=(
  "HOME=$writable_root/home"
  "XDG_CONFIG_HOME=$writable_root/config"
  "XDG_DATA_HOME=$writable_root/data"
  "XDG_CACHE_HOME=$writable_root/cache"
  "XDG_RUNTIME_DIR=$writable_root/runtime"
  "MODUS_REV003_CONSUMER_PROBE_RESULT=$result_path"
  "MODUS_REV003_CONSUMER_PROBE_ARTIFACT_ROOT=$artifact_root"
)
for probe_env in \
  MODUS_REV003_CONSUMER_PROBE \
  MODUS_REV003_CONSUMER_PROBE_CONTROL \
  MODUS_REV003_PROBE_CRASH_PHASE \
  MODUS_REV003_PROBE_DISABLE_KIRI_REVERSE \
  MODUS_REV003_PROBE_MALFORMED_OPERATION \
  GITHUB_RUN_ID \
  GITHUB_RUN_ATTEMPT; do
  if [[ -v $probe_env ]]; then
    target_env+=("$probe_env=${!probe_env}")
  fi
done

stdout_log="$writable_root/logs/target.stdout.log"
stderr_log="$writable_root/logs/target.stderr.log"

# Direct backgrounded setsid: $! is factually the PGID of the target.
setsid env "${target_env[@]}" "$@" >"$stdout_log" 2>"$stderr_log" &
target_pid=$!
started_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

result_seen=false
early_exit=false
waited_ms=0
while true; do
  if [[ -f "$result_path" ]]; then
    result_seen=true
    break
  fi
  if ! process_alive "$target_pid"; then
    early_exit=true
    break
  fi
  if (( waited_ms >= result_timeout_ms )); then
    break
  fi
  sleep 0.5
  waited_ms=$((waited_ms + 500))
done
finished_wait_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

# Terminate the process GROUP factually — never inferred from the leader
# alone: the leader may exit first while children survive in the same PGID,
# and host-side lifecycle means the group ends, not just the leader.
termination="group_already_exited"
if group_alive "$target_pid"; then
  kill_group "$target_pid" TERM || true
  grace=0
  while group_alive "$target_pid" && (( grace < 10000 )); do
    sleep 0.2
    grace=$((grace + 200))
  done
  if group_alive "$target_pid"; then
    kill_group "$target_pid" KILL || true
    # Bounded final wait: SIGKILL is factually inescapable, so the group must
    # empty; the bound only guards host-side observation.
    final_wait=0
    while group_alive "$target_pid" && (( final_wait < 5000 )); do
      sleep 0.2
      final_wait=$((final_wait + 200))
    done
    if group_alive "$target_pid"; then
      termination="sigkill_group_survived_inconclusive"
    else
      termination="sigkill_escalated"
    fi
  else
    termination="sigterm_observed"
  fi
fi
set +e
wait "$target_pid" 2>/dev/null
target_status=$?
set -e

# The lifecycle record lives OUTSIDE the writable root by default: harnesses
# that chown the root to the unprivileged target (preparation_blocked) must
# never make host-side diagnostic writing impossible.
if [[ -z "$lifecycle_path" ]]; then
  lifecycle_path="$(dirname "$writable_root")/execution-lifecycle.json"
fi
mkdir -p "$(dirname "$lifecycle_path")"
node --input-type=module -e '
  import { writeFileSync } from "node:fs";
  const lifecycle = {
    schemaVersion: 1,
    kind: "rev003-consumer-probe-execution-lifecycle",
    pid: Number(process.argv[1]),
    pgidObserved: Number(process.argv[1]),
    startedAt: process.argv[2],
    resultWaitFinishedAt: process.argv[3],
    resultSeen: process.argv[4] === "true",
    resultPath: process.argv[5],
    earlyExitBeforeResult: process.argv[6] === "true",
    resultWaitMs: Number(process.argv[7]),
    resultTimeoutMs: Number(process.argv[8]),
    resultTimeoutHonesty:
      "the result wait bound is lifecycle/CI only; it never shortens or parametrizes the productive 60-minute runtime wait enforced inside the composition",
    termination: process.argv[9],
    targetExitStatus: Number(process.argv[10]),
    stdoutLog: "logs/target.stdout.log",
    stderrLog: "logs/target.stderr.log",
    hostSideDiagnosticOnly: true,
    neverWritesProbeResultOnBehalfOfProduct: true,
  };
  writeFileSync(process.argv[11], JSON.stringify(lifecycle, null, 2) + "\n");
' "$target_pid" "$started_at" "$finished_wait_at" "$result_seen" "$result_path" \
  "$early_exit" "$waited_ms" "$result_timeout_ms" "$termination" "$target_status" \
  "$lifecycle_path"

if [[ "$result_seen" == "true" ]]; then
  exit 0
fi
echo "probe result not emitted by the product (termination=$termination early_exit=$early_exit); lifecycle recorded, no result fabricated" >&2
exit 72
