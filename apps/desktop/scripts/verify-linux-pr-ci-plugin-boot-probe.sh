#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "reduced Linux boot probe verification is Linux-only" >&2
  exit 2
fi

cargo build --locked --release -p modus-plugin-execution-supervisor -p modus-plugin-execution-worker

work=$(mktemp -d /tmp/modus-prci-boot-probe.XXXXXX)
unit="modus-prci-boot-probe-$PPID.scope"
apparmor_loaded=0
probe_binary_installed=0
cleanup() {
  systemctl --user stop "$unit" >/dev/null 2>&1 || true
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
cp target/release/modus-plugin-execution-supervisor target/release/modus-plugin-worker "$work/bin/"

uid=$(id -u)
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$uid}"
if ! systemctl --user show-environment >/dev/null 2>&1; then
  sudo loginctl enable-linger "$USER"
  sudo systemctl start "user@$uid.service"
fi
systemctl --user daemon-reload
systemctl --user show-environment >/dev/null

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
if ! python3 - <<'PY'; then
import json, os
report = json.load(open(os.environ["REPORT_PATH"]))
print("prci-boot-report=" + json.dumps(report, sort_keys=True))
required = {
    "outcome": "pass",
    "landlockNegative": True,
    "seccompNegative": True,
    "handshake": True,
    "teardown": True,
}
for key, expected in required.items():
    if report.get(key) != expected:
        raise SystemExit(f"boot probe {key}: expected {expected!r}, got {report.get(key)!r}")
expected_unit = os.environ["EXPECTED_UNIT"]
expected_root = report.get("delegatedRoot")
if not isinstance(expected_root, str) or not expected_root.endswith("/" + expected_unit):
    raise SystemExit(f"delegatedRoot {expected_root!r} is not the transient scope unit {expected_unit!r}")
if not expected_root.startswith("/sys/fs/cgroup/user.slice/"):
    raise SystemExit(f"delegatedRoot {expected_root!r} is not a user systemd scope cgroup")
logical_root = expected_root.removeprefix("/sys/fs/cgroup")
if report.get("cgroupSelf") != "0::" + logical_root + "/seed":
    raise SystemExit(f"cgroupSelf {report.get('cgroupSelf')!r} is not post-drain seed under the transient scope")
controllers = set(str(report.get("delegatedSubtreeControl") or "").split())
if not {"cpu", "memory", "pids"}.issubset(controllers):
    raise SystemExit(f"delegatedSubtreeControl lacks required controllers: {report.get('delegatedSubtreeControl')!r}")
workers = report.get("workerCgroupPaths")
if not workers or any(not str(worker).startswith(expected_root + "/modus-worker-") for worker in workers):
    raise SystemExit(f"worker cgroups are not children of the transient scope: {workers!r}")
labels = report.get("workerAppArmorLabels")
if not labels or any(not str(label).startswith("modus") for label in labels):
    raise SystemExit(f"workers did not inherit the modus AppArmor label: {labels!r}")
PY
  echo "reduced Linux boot probe stderr follows" >&2
  cat "$work/probe.stderr" >&2 || true
  exit 1
fi
