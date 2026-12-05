#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "reduced Linux boot probe verification is Linux-only" >&2
  exit 2
fi

cargo build --locked --release -p modus-plugin-execution-supervisor -p modus-plugin-execution-worker

work=$(mktemp -d /tmp/modus-prci-boot-probe.XXXXXX)
unit="modus-prci-boot-probe-$PPID.scope"
cleanup() {
  systemctl --user stop "$unit" >/dev/null 2>&1 || true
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

# PR-CI has no installed modus AppArmor profile. This reduced probe mirrors the
# existing automatic Linux smoke by relaxing Ubuntu's userns mediation; the
# packaged release gate remains the authoritative AppArmor/dpkg validation.
if [[ -e /proc/sys/kernel/apparmor_restrict_unprivileged_userns ]]; then
  echo 0 | sudo tee /proc/sys/kernel/apparmor_restrict_unprivileged_userns >/dev/null
fi

supervisor="$work/bin/modus-plugin-execution-supervisor"
report="$work/boot-probe.json"
status="$work/status"
log="$work/systemd-run.log"
systemd-run --user --scope \
  -p Delegate=yes \
  --unit "$unit" \
  --collect \
  /bin/sh -c '"$1" --boot-probe >"$2" 2>"$3"; printf %s "$?" >"$4"' sh \
  "$supervisor" "$report" "$work/probe.stderr" "$status" >"$log" 2>&1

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
python3 - <<'PY'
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
PY
