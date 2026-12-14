#!/usr/bin/env bash
# Runs one command as the Linux `nobody` user with isolated writable HOME/XDG
# roots. This induces a factual preparation blocker: the product preparation
# path really cannot obtain non-interactive sudo inside the target process.
# The script writes no probe evidence and never fabricates an outcome.

set -euo pipefail

usage() {
  echo "usage: $0 --writable-root PATH -- COMMAND [ARG...]" >&2
  exit 64
}

[[ "$(uname -s)" == "Linux" ]] || {
  echo "preparation_blocked inducer is Linux-only" >&2
  exit 65
}
command -v sudo >/dev/null 2>&1 || {
  echo "preparation_blocked inducer requires outer sudo to enter the nobody user" >&2
  exit 66
}
id nobody >/dev/null 2>&1 || {
  echo "preparation_blocked inducer requires the system nobody user" >&2
  exit 67
}

writable_root=""
while (($#)); do
  case "$1" in
    --writable-root)
      (($# >= 2)) || usage
      writable_root="$2"
      shift 2
      ;;
    --)
      shift
      break
      ;;
    *)
      usage
      ;;
  esac
done
[[ -n "$writable_root" && $# -gt 0 ]] || usage
[[ "$writable_root" != "/" && "$writable_root" != "$HOME" ]] || {
  echo "refusing unsafe writable root $writable_root" >&2
  exit 69
}
writable_root="$(realpath -m "$writable_root")"

mkdir -p "$writable_root/home" "$writable_root/config" "$writable_root/data" "$writable_root/cache" "$writable_root/runtime"
chmod 700 "$writable_root/runtime"
nobody_group="$(id -gn nobody)"
if [[ "$(id -u)" -eq 0 ]]; then
  chown -R nobody:"$nobody_group" "$writable_root"
else
  sudo -n chown -R nobody:"$nobody_group" "$writable_root"
fi

target_env=(
  "HOME=$writable_root/home"
  "USER=nobody"
  "LOGNAME=nobody"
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
      echo "$output_env must be inside the isolated writable root for the unprivileged target" >&2
      exit 70
    fi
  fi
done

# ---------------------------------------------------------------------------
# nobody traversal correction (run 49180519113 factual evidence: target exit
# 126, "run-rev003-hidden-view-with-openbox.sh: Permission denied" — the
# wrapper itself is mode 755, so the failure is TRAVERSAL of parent dirs
# under /home/runner/work/... by the nobody user).
#
# Minimal documented correction: execute-only traversal (chmod o+x) on the
# ancestor directories of (a) the writable root and (b) every command
# argument that is an absolute path to an existing file. The execute bit on
# a directory grants traversal ONLY — never listing/reading of contents —
# so no content is exposed and no chmod is recursive. Directories already
# traversable are never touched. Exactly which dirs receive traverse is
# logged factually below.
#
# The scenario is never weakened: the product still runs as nobody, without
# non-interactive sudo, with isolated XDG/HOME and controlled writable root;
# traversal only allows nobody to REACH the harness paths, never to write
# outside the writable root.
ensure_traversable() {
  local target="$1"
  local dir
  dir="$(dirname "$target")"
  # collect ancestor chain bottom-up, stopping at the first ancestor that
  # is already other-traversable — the minimal chmod set
  # walk the ENTIRE ancestor chain up to root: reaching a path requires
  # the x bit on EVERY ancestor — a traversable child never implies a
  # traversable parent, so stopping early would miss the blocking dir.
  local chain=()
  while [[ "$dir" != "/" && -d "$dir" ]]; do
    local mode
    mode="$(stat -c '%a' "$dir" 2>/dev/null)" || break
    # other-execute bit absent?
    if (( (8#$mode & 1) == 0 )); then
      chain+=("$dir")
    fi
    dir="$(dirname "$dir")"
  done
  local d
  for d in "${chain[@]}"; do
    if [[ "$(id -u)" -eq 0 ]]; then
      chmod o+x "$d" 2>/dev/null || sudo -n chmod o+x "$d" 2>/dev/null || return 1
    else
      chmod o+x "$d" 2>/dev/null || sudo -n chmod o+x "$d" 2>/dev/null || return 1
    fi
    echo "nobody-traversal: granted traverse-only (o+x, no read) on $d — required to reach harness paths as nobody; contents never exposed"
  done
  return 0
}

traversal_targets=("$writable_root")
for arg in "$@"; do
  case "$arg" in
    /*)
      if [[ -f "$arg" ]]; then
        traversal_targets+=("$arg")
      fi
      ;;
  esac
done
traversal_failures=()
for t in "${traversal_targets[@]}"; do
  if ! ensure_traversable "$t"; then
    traversal_failures+=("$t")
  fi
done

# Fail-closed validation AS NOBODY before spawn: the harness paths must be
# factually traversable/executable by the target user, otherwise the control
# cannot run and the caller must record infrastructure-inconclusive —
# never silently alter the scenario.
if ((${#traversal_failures[@]} > 0)); then
  echo "preparation_blocked harness paths not traversable by nobody (chmod traverse failed): ${traversal_failures[*]} — infrastructure-inconclusive, scenario unaltered" >&2
  exit 71
fi
for t in "${traversal_targets[@]}"; do
  # reachability alone (test -e) is insufficient: a wrapper/binary without
  # the execute bit still fails with exit 126 at spawn. Files must be
  # executable as nobody; directories must be traversable (x on dir) —
  # validated factually as the target user before spawn, fail-closed.
  if [[ -f "$t" ]]; then
    if ! sudo -n -u nobody test -x "$t" 2>/dev/null; then
      echo "preparation_blocked harness file not factually executable as nobody: $t — infrastructure-inconclusive, scenario unaltered" >&2
      exit 71
    fi
  elif [[ -d "$t" ]]; then
    if ! sudo -n -u nobody test -x "$t" 2>/dev/null; then
      echo "preparation_blocked harness directory not factually traversable as nobody: $t — infrastructure-inconclusive, scenario unaltered" >&2
      exit 71
    fi
  elif ! sudo -n -u nobody test -e "$t" 2>/dev/null; then
    echo "preparation_blocked harness path not factually reachable as nobody: $t — infrastructure-inconclusive, scenario unaltered" >&2
    exit 71
  fi
done

# Verify the factual precondition inside the target identity. If nobody can
# obtain non-interactive sudo on this host, the control is not inducible and
# must be classified as infrastructure-inconclusive by the caller.
if ! sudo -n -u nobody env "${target_env[@]}" sh -c 'test "$(id -u)" -ne 0 && ! sudo -n true >/dev/null 2>&1'; then
  echo "preparation_blocked is not inducible: target user is not unprivileged or can sudo" >&2
  exit 68
fi

exec sudo -n -u nobody env "${target_env[@]}" "$@"
