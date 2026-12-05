#!/usr/bin/env bash
set -euo pipefail

validator="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/validate-linux-plugin-probe-report.py"

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "reduced Linux boot probe verification is Linux-only" >&2
  exit 2
fi

cargo build --locked --release -p modus-plugin-execution-supervisor -p modus-plugin-execution-worker -p plugin-sandbox-probe

work=$(mktemp -d /tmp/modus-prci-boot-probe.XXXXXX)
unit="modus-prci-boot-probe-$PPID.scope"
sec12_unit="modus-prci-sec12-$PPID.scope"
apparmor_loaded=0
probe_binary_installed=0
cleanup() {
  systemctl --user stop "$unit" >/dev/null 2>&1 || true
  systemctl --user stop "$sec12_unit" >/dev/null 2>&1 || true
  if [[ "$probe_binary_installed" == 1 ]]; then
    sudo rm -f /usr/bin/modus /usr/bin/modus-plugin-worker >/dev/null 2>&1 || true
  fi
  if [[ "$apparmor_loaded" == 1 ]]; then
    sudo apparmor_parser -R apps/desktop/src-tauri/apparmor/modus >/dev/null 2>&1 || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT
mkdir -p "$work/bin"
cp target/release/modus-plugin-execution-supervisor target/release/modus-plugin-worker target/release/modus-plugin-sandbox-probe "$work/bin/"

uid=$(id -u)
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$uid}"
if ! systemctl --user show-environment >/dev/null 2>&1; then
  sudo loginctl enable-linger "$USER"
  sudo systemctl start "user@$uid.service"
fi
systemctl --user daemon-reload
systemctl --user show-environment >/dev/null

scope_cgroup_path() {
  local unit_name="$1"
  local cgroup_path
  for _ in $(seq 1 50); do
    cgroup_path=$(systemctl --user show "$unit_name" -p ControlGroup --value 2>/dev/null || true)
    if [[ "$cgroup_path" == /* ]]; then
      printf '/sys/fs/cgroup%s\n' "$cgroup_path"
      return 0
    fi
    sleep 0.1
  done
  return 1
}

aa_exec=$(command -v aa-exec 2>/dev/null || true)
if [[ -z "$aa_exec" ]]; then
  echo "reduced Linux boot probe requires aa-exec from the apparmor package" >&2
  exit 1
fi
sudo apparmor_parser -r apps/desktop/src-tauri/apparmor/modus
apparmor_loaded=1

if [[ -e /usr/bin/modus ]]; then
  echo "reduced Linux boot probe requires a clean /usr/bin/modus attachment path" >&2
  exit 1
fi
sudo cp "$work/bin/modus-plugin-execution-supervisor" /usr/bin/modus
sudo cp "$work/bin/modus-plugin-worker" /usr/bin/modus-plugin-worker
sudo chmod 755 /usr/bin/modus /usr/bin/modus-plugin-worker
probe_binary_installed=1

supervisor="/usr/bin/modus"
report="$work/boot-probe.json"
status="$work/status"
log="$work/systemd-run.log"
systemd-run --user --scope \
  -p Delegate=yes \
  --unit "$unit" \
  --collect \
  /bin/sh -c '"$1" -p modus -- "$2" --boot-probe >"$3" 2>"$4"; printf %s "$?" >"$5"' sh \
  "$aa_exec" "$supervisor" "$report" "$work/probe.stderr" "$status" >"$log" 2>&1

finished=0
for _ in $(seq 1 90); do
  if [[ -f "$status" ]]; then
    finished=1
    break
  fi
  sleep 1
done
if [[ "$finished" != 1 ]]; then
  echo "reduced Linux boot probe timed out" >&2
  cat "$log" >&2 || true
  exit 1
fi
if [[ "$(cat "$status")" != 0 || ! -f "$report" ]]; then
  echo "reduced Linux boot probe did not produce a successful report" >&2
  cat "$log" >&2 || true
  cat "$work/probe.stderr" >&2 || true
  exit 1
fi

# --collect removes the empty scope before systemctl can read it back; validate
# the structural evidence inside the machine-readable report against this unit.
export EXPECTED_UNIT="$unit"
export REPORT_PATH="$report"
if ! python3 "$validator" \
  --mode boot \
  --report "$report" \
  --expected-unit "$unit"; then
  echo "reduced Linux boot probe stderr follows" >&2
  cat "$work/probe.stderr" >&2 || true
  exit 1
fi

sec12_report="$work/sec12-report.json"
sec12_scope=""
systemd-run --user --scope \
  -p Delegate=yes \
  --unit "$sec12_unit" \
  --collect \
  "$aa_exec" -p modus -- "$work/bin/modus-plugin-sandbox-probe" \
  --supervisor /usr/bin/modus --output "$sec12_report" \
  >"$work/sec12.log" 2>&1 &
sec12_launcher=$!
sec12_finished=0
for _ in $(seq 1 120); do
  if [[ -z "$sec12_scope" ]]; then
    sec12_cgroup=$(systemctl --user show "$sec12_unit" -p ControlGroup --value 2>/dev/null || true)
    if [[ "$sec12_cgroup" == /* ]]; then
      sec12_scope="/sys/fs/cgroup$sec12_cgroup"
    fi
  fi
  if ! kill -0 "$sec12_launcher" >/dev/null 2>&1; then
    sec12_finished=1
    break
  fi
  sleep 1
done
if [[ "$sec12_finished" != 1 ]]; then
  systemctl --user stop "$sec12_unit" >/dev/null 2>&1 || true
  kill "$sec12_launcher" >/dev/null 2>&1 || true
  echo "reduced Linux SEC-12 sandbox probe timed out" >&2
  exit 1
fi
wait "$sec12_launcher" >/dev/null 2>&1 || true
if [[ ! -f "$sec12_report" ]]; then
  echo "reduced Linux SEC-12 sandbox probe did not write a report" >&2
  cat "$work/sec12.log" >&2 || true
  exit 1
fi
if [[ -z "$sec12_scope" ]]; then
  # --collect can remove the short-lived scope before systemd exposes ControlGroup.
  # The probe still records its live delegated root from inside the scope; the
  # validator independently checks the shape and worker containment under it.
  sec12_scope=$(python3 - "$sec12_report" <<'PYJSON'
import json
import sys

print(json.load(open(sys.argv[1])).get("delegatedRoot", ""))
PYJSON
)
  echo "reduced Linux SEC-12 scope was collected before systemd exposed ControlGroup; using probe-reported delegated root" >&2
fi
if ! python3 "$validator" \
  --mode sec12 \
  --report "$sec12_report" \
  --expected-root "$sec12_scope"; then
  echo "reduced Linux SEC-12 probe log follows" >&2
  cat "$work/sec12.log" >&2 || true
  exit 1
fi
