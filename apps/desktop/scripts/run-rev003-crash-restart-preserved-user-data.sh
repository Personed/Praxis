#!/usr/bin/env bash
# Runs one command twice with the same isolated writable HOME/XDG user-data,
# killing the first process with SIGKILL before the restart. The harness only
# induces the factual crash/restart boundary; reconciliation evidence must be
# produced by the product through its durable runtime/user-data state. It writes no probe evidence and never fabricates an outcome.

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

# See run-rev003-consumer-probe-execution.sh: group aliveness is factual via
# pgrep -g; the leader exiting first never implies the group is gone.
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
  echo "usage: $0 --writable-root PATH --ready-timeout-ms MS [--result-timeout-ms MS] -- COMMAND [ARG...]" >&2
  exit 64
}

[[ "$(uname -s)" == "Linux" ]] || {
  echo "process_crash_and_restart harness is Linux-only" >&2
  exit 65
}
command -v setsid >/dev/null 2>&1 || {
  echo "process_crash_and_restart harness requires setsid" >&2
  exit 66
}

writable_root=""
ready_timeout_ms=""
result_timeout_ms="${MODUS_REV003_CRASH_RESULT_TIMEOUT_MS:-1800000}"
while (($#)); do
  case "$1" in
    --writable-root)
      (($# >= 2)) || usage
      writable_root="$2"
      shift 2
      ;;
    --ready-timeout-ms)
      (($# >= 2)) || usage
      ready_timeout_ms="$2"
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
[[ -n "$writable_root" && -n "$ready_timeout_ms" && $# -gt 0 ]] || usage
[[ "$ready_timeout_ms" =~ ^[0-9]+$ && "$ready_timeout_ms" -ge 100 && "$ready_timeout_ms" -le 120000 ]] || {
  echo "--ready-timeout-ms must be an integer between 100 and 120000" >&2
  exit 66
}
[[ "$writable_root" != "/" && "$writable_root" != "$HOME" ]] || {
  echo "refusing unsafe writable root $writable_root" >&2
  exit 67
}
writable_root="$(realpath -m "$writable_root")"

mkdir -p "$writable_root/home" "$writable_root/config" "$writable_root/data" "$writable_root/cache" "$writable_root/runtime"
chmod 700 "$writable_root/runtime"

target_env=(
  "HOME=$writable_root/home"
  "XDG_CONFIG_HOME=$writable_root/config"
  "XDG_DATA_HOME=$writable_root/data"
  "XDG_CACHE_HOME=$writable_root/cache"
  "XDG_RUNTIME_DIR=$writable_root/runtime"
)
for probe_env in \
  MODUS_REV003_CONSUMER_PROBE \
  MODUS_REV003_CONSUMER_PROBE_RESULT \
  MODUS_REV003_CONSUMER_PROBE_ARTIFACT_ROOT \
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

for output_env in MODUS_REV003_CONSUMER_PROBE_RESULT MODUS_REV003_CONSUMER_PROBE_ARTIFACT_ROOT; do
  if [[ -v $output_env ]]; then
    output_path="$(realpath -m "${!output_env}")"
    if [[ "$output_path" != "$writable_root" && "$output_path" != "$writable_root"/* ]]; then
      echo "$output_env must be inside the preserved writable root" >&2
      exit 68
    fi
  fi
done

# External factual readiness observation: the host RuntimeManager commits
# the lease admission in ONE SQLite transaction — ensure_ready.started/joined
# event, kiri_runtime_requests row, kiri_runtime_leases row with
# state='active', operation update — inside <user-data>/kiri-runtime.sqlite,
# BEFORE any dependent action. Polling therefore observes the committed fact
# after the fact; even if the process crashes between commit and poll, the
# fact stays durably visible, so no irremovable race exists and no in-process
# probe signalling is needed. The harness only reads.
poll_admission() {
  local db_file
  db_file=$(find "$writable_root" -name 'kiri-runtime.sqlite' -type f 2>/dev/null | head -n 1)
  [[ -n "$db_file" ]] || return 1
  node --input-type=module -e '
    import { DatabaseSync } from "node:sqlite";
    try {
      const db = new DatabaseSync(process.argv[1], { readOnly: true });
      const row = db.prepare("select count(*) as c from kiri_runtime_leases where state = '"'"'active'"'"'").get();
      db.close();
      process.exit(row.c > 0 ? 0 : 1);
    } catch {
      process.exit(1);
    }
  ' "$db_file" 2>/dev/null
}

# Reject a dirty root: the admission polling counts the lease of THIS run's
# consumer/review only when the root is fresh. A pre-existing runtime database
# makes the boundary unfactual.
if find "$writable_root" -name 'kiri-runtime.sqlite' -type f 2>/dev/null | grep -q .; then
  echo "refusing dirty writable root: kiri-runtime.sqlite already exists" >&2
  exit 69
fi

target_env+=("MODUS_REV003_PROBE_CRASH_PHASE=1")
# setsid must be the direct backgrounded command: $! is then the session
# leader PID, and the process group -$first_pid factually exists. Wrapping in
# a shell function backgrounds the function's subshell instead — the real
# target gets a different PGID and the kill misses (No such process).
setsid env "${target_env[@]}" "$@" &
first_pid=$!
waited_ms=0
until poll_admission; do
  if ! process_alive "$first_pid"; then
    wait "$first_pid" || true
    echo "target exited before the durable lease admission was committed" >&2
    exit 69
  fi
  if (( waited_ms >= ready_timeout_ms )); then
    kill -KILL -- "-$first_pid" 2>/dev/null || true
    wait "$first_pid" || true
    echo "durable lease admission not committed before the timeout" >&2
    exit 70
  fi
  sleep 0.025
  waited_ms=$((waited_ms + 25))
done
echo "durable lease admission observed in SQLite; inducing factual SIGKILL crash" >&2
kill -KILL -- "-$first_pid"
set +e
wait "$first_pid"
first_status=$?
set -e
[[ "$first_status" -eq 137 ]] || {
  echo "induced crash was not observed as SIGKILL" >&2
  exit 71
}

# Restart the identical target command against the unchanged writable root.
# The durable user-data directories are deliberately not recreated or cleaned.
#
# Lifecycle adjudication (PR3): the product never self-exits. Phase 2 starts
# the target with setsid as the DIRECT backgrounded command (same PGID rule
# as phase 1), waits for the probe result emitted by the product itself,
# then terminates the process group: SIGTERM bounded, SIGKILL escalation.
# The harness NEVER writes or infers a probe result in the product's name —
# absence of result is recorded in the lifecycle evidence only.
# Phase-1 pre-existing result quarantine (fail-closed measurement boundary):
# the product never self-exits, so a scheduling delay may legitimately let the
# phase-1 composition write its result before the SIGKILL poll observes the
# crash. Those bytes must NEVER count as the phase-2 result. Quarantine the
# pre-existing file as a factual artifact BEFORE restarting; the phase-2
# result is then by construction only what the restarted product writes.
result_path="${MODUS_REV003_CONSUMER_PROBE_RESULT:-}"
phase1_prewrite_quarantined=false
if [[ -n "$result_path" && -f "$result_path" ]]; then
  if mv "$result_path" "${result_path}.phase1-prewrite" 2>/dev/null; then
    phase1_prewrite_quarantined=true
    echo "pre-existing phase-1 result quarantined to ${result_path}.phase1-prewrite — never counts as phase-2 result" >&2
  else
    echo "FAIL-CLOSED: pre-existing phase-1 result could not be quarantined — measurement boundary invalid" >&2
    exit 73
  fi
fi

target_env+=("MODUS_REV003_PROBE_CRASH_PHASE=2")
setsid env "${target_env[@]}" "$@" &
second_pid=$!
result_seen=false
waited_ms=0
# Bounded wait for the probe result. This is a lifecycle/CI bound only —
# it never shortens or parametrizes the productive 60-minute runtime wait.
# In the crash/restart path the composition settles before that productive
# wait whenever the harness works honestly, because the restart path does not
# re-run preparation; the bound here guards only against a hung composition.
while true; do
  if [[ -n "$result_path" && -f "$result_path" ]]; then
    result_seen=true
    break
  fi
  if ! process_alive "$second_pid"; then
    break
  fi
  if (( waited_ms >= result_timeout_ms )); then
    echo "phase 2 probe result not observed before the lifecycle timeout" >&2
    break
  fi
  sleep 0.5
  waited_ms=$((waited_ms + 500))
done

# Terminate the restarted process group factually: SIGTERM first, escalate
# to SIGKILL after a bounded grace.
termination="group_already_exited"
if group_alive "$second_pid"; then
  kill_group "$second_pid" TERM || true
  grace=0
  while group_alive "$second_pid" && (( grace < 10000 )); do
    sleep 0.2
    grace=$((grace + 200))
  done
  if group_alive "$second_pid"; then
    kill_group "$second_pid" KILL || true
    final_wait=0
    while group_alive "$second_pid" && (( final_wait < 5000 )); do
      sleep 0.2
      final_wait=$((final_wait + 200))
    done
    if group_alive "$second_pid"; then
      termination="sigkill_group_survived_inconclusive"
    else
      termination="sigkill_escalated"
    fi
  else
    termination="sigterm_observed"
  fi
fi
set +e
wait "$second_pid" 2>/dev/null
second_status=$?
set -e

lifecycle_path="${MODUS_REV003_CRASH_LIFECYCLE_PATH:-}"
if [[ -n "$lifecycle_path" ]]; then
  node --input-type=module -e '
    import { writeFileSync, mkdirSync } from "node:fs";
    import { dirname } from "node:path";
    const lifecycle = {
      schemaVersion: 1,
      kind: "rev003-crash-restart-execution-lifecycle",
      phase1: { sigkillExit137Verified: true },
      phase2: {
        pid: Number(process.argv[1]),
        resultSeen: process.argv[2] === "true",
        resultWaitTimeoutMs: Number(process.argv[3]),
        resultTimeoutHonesty:
          "the result wait bound is lifecycle/CI only; it never shortens or parametrizes the productive 60-minute runtime wait enforced inside the composition",
        termination: process.argv[4],
        exitStatus: Number(process.argv[5]),
        phase1PrewriteQuarantined: process.argv[7] === "true",
        measurementBoundary:
          "a phase-1 result pre-written before the SIGKILL poll is quarantined as a factual artifact and NEVER counts as the phase-2 result; phase-2 resultSeen measures only bytes written after the restart",
      },
      hostSideDiagnosticOnly: true,
      neverWritesProbeResultOnBehalfOfProduct: true,
    };
    mkdirSync(dirname(process.argv[6]), { recursive: true });
    writeFileSync(process.argv[6], JSON.stringify(lifecycle, null, 2) + "\n");
  ' "$second_pid" "$result_seen" "$result_timeout_ms" "$termination" "$second_status" "$lifecycle_path" "$phase1_prewrite_quarantined"
fi
[[ "$result_seen" == "true" ]] || exit 72
