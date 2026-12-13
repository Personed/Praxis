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

# Verify the factual precondition inside the target identity. If nobody can
# obtain non-interactive sudo on this host, the control is not inducible and
# must be classified as infrastructure-inconclusive by the caller.
if ! sudo -n -u nobody env "${target_env[@]}" sh -c 'test "$(id -u)" -ne 0 && ! sudo -n true >/dev/null 2>&1'; then
  echo "preparation_blocked is not inducible: target user is not unprivileged or can sudo" >&2
  exit 68
fi

exec sudo -n -u nobody env "${target_env[@]}" "$@"
