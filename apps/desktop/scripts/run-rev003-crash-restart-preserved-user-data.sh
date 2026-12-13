#!/usr/bin/env bash
# Runs one command twice with the same isolated writable HOME/XDG user-data,
# killing the first process with SIGKILL before the restart. The harness only
# induces the factual crash/restart boundary; reconciliation evidence must be
# produced by the product through its durable runtime/user-data state. It writes no probe evidence and never fabricates an outcome.

set -euo pipefail

usage() {
  echo "usage: $0 --writable-root PATH --ready-timeout-ms MS -- COMMAND [ARG...]" >&2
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
  MODUS_REV003_PROBE_MALFORMED_OPERATION; do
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

run_target() {
  env "${target_env[@]}" "$@"
}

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
  if ! kill -0 "$first_pid" 2>/dev/null; then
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
target_env+=("MODUS_REV003_PROBE_CRASH_PHASE=2")
run_target "$@"
