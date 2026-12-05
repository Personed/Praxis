#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "Linux packaged plugin probe verification is Linux-only" >&2
  exit 2
fi

package=$(find target -path '*/bundle/deb/*.deb' -type f | sort | head -n 1)
if [[ -z "$package" ]]; then
  echo "no Linux .deb package found under target/*/bundle/deb" >&2
  exit 2
fi

package=$(realpath "$package")
work=$(mktemp -d /tmp/modus-packaged-probe.XXXXXX)
cleanup() {
  if dpkg-query -W modus >/dev/null 2>&1; then
    sudo env DEBIAN_FRONTEND=noninteractive apt-get purge -y modus >/dev/null 2>&1 || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT
sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y "$package"
binary=/usr/bin/modus
if [[ ! -x "$binary" ]]; then
  echo "installed package did not provide executable /usr/bin/modus" >&2
  exit 2
fi
printf 'package=%s\nbinary=%s\n' "$package" "$binary"

uid=$(id -u)
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$uid}"
if ! systemctl --user show-environment >/dev/null 2>&1; then
  sudo loginctl enable-linger "$USER"
  sudo systemctl start "user@$uid.service"
fi
systemctl --user daemon-reload
systemctl --user show-environment >/dev/null

scope_cgroup_path() {
  local unit="$1"
  local cgroup_path
  for _ in $(seq 1 50); do
    cgroup_path=$(systemctl --user show "$unit" -p ControlGroup --value 2>/dev/null || true)
    if [[ "$cgroup_path" == /* ]]; then
      printf '/sys/fs/cgroup%s\n' "$cgroup_path"
      return 0
    fi
    sleep 0.1
  done
  return 1
}

print_scope_evidence() {
  local unit="$1"
  local cgroup_path root
  cgroup_path=$(systemctl --user show "$unit" -p ControlGroup --value 2>/dev/null || true)
  if [[ -z "$cgroup_path" || "$cgroup_path" != /* ]]; then
    return 1
  fi
  root="/sys/fs/cgroup$cgroup_path"
  printf 'delegated-scope-cgroup=%s\n' "$root"
  printf 'scope-cgroup.controllers=%s\n' "$(cat "$root/cgroup.controllers" 2>/dev/null || printf unavailable)"
  printf 'scope-cgroup.subtree_control=%s\n' "$(cat "$root/cgroup.subtree_control" 2>/dev/null || printf unavailable)"
  printf 'seed-cgroup.controllers=%s\n' "$(cat "$root/seed/cgroup.controllers" 2>/dev/null || printf unavailable)"
}

run_positive() {
  local home="$work/home-positive"
  local report="$home/.config/modus/plugin-boot-probe.json"
  local unit="modus-plugin-probe-$PPID.scope"
  mkdir -p "$home"
  systemd-run --user --scope \
    -p Delegate=yes \
    --unit "$unit" \
    --collect \
    env HOME="$home" XDG_CONFIG_HOME="$home/.config" dbus-run-session -- xvfb-run -a "$binary" \
    >"$work/positive.log" 2>&1 &
  local launcher=$!
  local positive_scope
  positive_scope=$(scope_cgroup_path "$unit" 2>/dev/null || true)
  print_scope_evidence "$unit" 2>/dev/null | sed 's/^/initial-/' >>"$work/positive.log" || true
  local seen=0
  for _ in $(seq 1 90); do
    if [[ -f "$report" ]]; then
      seen=1
      break
    fi
    sleep 1
  done
  if [[ "$seen" == 1 ]]; then
    print_scope_evidence "$unit" >>"$work/positive.log" 2>/dev/null || true
  fi
  systemctl --user stop "$unit" >/dev/null 2>&1 || true
  wait "$launcher" >/dev/null 2>&1 || true
  if [[ "$seen" != 1 ]]; then
    echo "positive delegated boot did not write a probe report" >&2
    echo "--- positive launcher log ---" >&2
    cat "$work/positive.log" >&2 || true
    return 1
  fi
  local missing_evidence=0
  local evidence_prefix
  for evidence_prefix in delegated-scope-cgroup scope-cgroup.controllers scope-cgroup.subtree_control seed-cgroup.controllers; do
    local evidence_line
    evidence_line=$(grep -m 1 "^${evidence_prefix}=" "$work/positive.log") || {
      echo "missing positive delegated evidence: ${evidence_prefix}" >&2
      missing_evidence=1
      continue
    }
    printf '%s\n' "$evidence_line"
  done
  if [[ "$missing_evidence" != 0 ]]; then
    echo "--- positive launcher log ---" >&2
    cat "$work/positive.log" >&2 || true
    return 1
  fi
  POSITIVE_REPORT="$report" POSITIVE_SCOPE_CGROUP="$positive_scope" python3 - <<'PY'
import json, os, sys
path = os.environ["POSITIVE_REPORT"]
expected_root = os.environ["POSITIVE_SCOPE_CGROUP"]
report = json.load(open(path))
print("positive-report=" + json.dumps(report, sort_keys=True))
required = {
    "outcome": "pass",
    "bootUnderCsp": True,
    "packaged": True,
    "landlockNegative": True,
    "seccompNegative": True,
    "handshake": True,
    "teardown": True,
}
for key, expected in required.items():
    if report.get(key) != expected:
        raise SystemExit(f"positive probe {key}: expected {expected!r}, got {report.get(key)!r}")
if not expected_root:
    raise SystemExit("positive scope cgroup evidence is empty")
if report.get("delegatedRoot") != expected_root:
    raise SystemExit(f"positive delegatedRoot {report.get('delegatedRoot')!r} is not the transient scope {expected_root!r}")
logical_root = expected_root.removeprefix("/sys/fs/cgroup")
labels = report.get("workerAppArmorLabels")
if not labels or any(not str(label).startswith("modus") for label in labels):
    raise SystemExit(f"positive workers did not inherit the modus AppArmor label: {labels!r}")
if report.get("cgroupSelf") != "0::" + logical_root + "/seed":
    raise SystemExit(f"positive cgroupSelf {report.get('cgroupSelf')!r} is not post-drain seed under the transient scope")
controllers = set(str(report.get("delegatedSubtreeControl") or "").split())
if not {"cpu", "memory", "pids"}.issubset(controllers):
    raise SystemExit(f"positive delegatedSubtreeControl lacks required controllers: {report.get('delegatedSubtreeControl')!r}")
workers = report.get("workerCgroupPaths")
if not workers or any(not str(worker).startswith(expected_root + "/modus-worker-") for worker in workers):
    raise SystemExit(f"positive worker cgroups are not children of the transient scope: {workers!r}")
PY
}

run_sec12() {
  local probe
  probe=$(dpkg-query -L modus 2>/dev/null |
    awk '$0 ~ /\/bin\/modus-plugin-sandbox-probe$/ { print }' |
    sort |
    head -n 1)
  if [[ -n "$probe" && ! -x "$probe" ]]; then
    probe=""
  fi
  if [[ -z "$probe" ]]; then
    echo "packaged modus-plugin-sandbox-probe is missing" >&2
    return 1
  fi
  local aa_exec
  aa_exec=$(command -v aa-exec 2>/dev/null || true)
  if [[ -z "$aa_exec" ]]; then
    echo "packaged SEC-12 sandbox probe requires aa-exec from the apparmor package" >&2
    return 1
  fi
  local home="$work/home-sec12"
  local report="$home/sec12-report.json"
  local unit="modus-plugin-sec12-$PPID.scope"
  mkdir -p "$home"
  systemd-run --user --scope \
    -p Delegate=yes \
    --unit "$unit" \
    --collect \
    "$aa_exec" -p modus -- "$probe" --output "$report" \
    >"$work/sec12.log" 2>&1 &
  local launcher=$!
  local sec12_scope
  sec12_scope=$(scope_cgroup_path "$unit" 2>/dev/null || true)
  local finished=0
  for _ in $(seq 1 120); do
    if ! kill -0 "$launcher" >/dev/null 2>&1; then
      finished=1
      break
    fi
    sleep 1
  done
  if [[ "$finished" != 1 ]]; then
    systemctl --user stop "$unit" >/dev/null 2>&1 || true
    kill "$launcher" >/dev/null 2>&1 || true
    echo "packaged SEC-12 sandbox probe timed out" >&2
    return 1
  fi
  wait "$launcher" >/dev/null 2>&1 || true
  if [[ ! -f "$report" ]]; then
    echo "packaged SEC-12 sandbox probe did not write a report" >&2
    cat "$work/sec12.log" >&2 || true
    return 1
  fi
  SEC12_REPORT="$report" SEC12_SCOPE_CGROUP="$sec12_scope" python3 - <<'PY'
import json, os
report = json.load(open(os.environ["SEC12_REPORT"]))
expected_root = os.environ["SEC12_SCOPE_CGROUP"]
print("sec12-report=" + json.dumps(report, sort_keys=True))
if report.get("outcome") != "pass":
    raise SystemExit("packaged SEC-12 sandbox probe did not pass")
probes = report.get("probes", {})
for name in ["fsReadEtcPasswd", "fsWriteOutsideScope", "socket", "exec", "mount"]:
    if probes.get(name, {}).get("enforced") is not True:
        raise SystemExit(f"packaged SEC-12 probe {name} is not enforced")
if not expected_root:
    raise SystemExit("SEC-12 scope cgroup evidence is empty")
if report.get("delegatedRoot") != expected_root:
    raise SystemExit(f"SEC-12 delegatedRoot {report.get('delegatedRoot')!r} is not the transient scope {expected_root!r}")
logical_root = expected_root.removeprefix("/sys/fs/cgroup")
if report.get("cgroupSelf") != "0::" + logical_root + "/seed":
    raise SystemExit(f"SEC-12 cgroupSelf {report.get('cgroupSelf')!r} is not post-drain seed under the transient scope")
controllers = set(str(report.get("delegatedSubtreeControl") or "").split())
if not {"cpu", "memory", "pids"}.issubset(controllers):
    raise SystemExit(f"SEC-12 delegatedSubtreeControl lacks required controllers: {report.get('delegatedSubtreeControl')!r}")
workers = report.get("workerCgroupPaths")
if len(workers or []) != 4 or any(not str(worker).startswith(expected_root + "/modus-worker-") for worker in workers):
    raise SystemExit(f"SEC-12 worker cgroups are not children of the transient scope: {workers!r}")
labels = report.get("workerAppArmorLabels")
if len(labels or []) != 4 or any(not str(label).startswith("modus") for label in labels):
    raise SystemExit(f"SEC-12 workers did not inherit the modus AppArmor label: {labels!r}")
PY
}

run_negative() {
  local home="$work/home-negative"
  local report="$home/.config/modus/plugin-boot-probe.json"
  local unit="modus-plugin-negative-$PPID.scope"
  mkdir -p "$home"
  systemd-run --user --scope \
    --unit "$unit" \
    --collect \
    env HOME="$home" XDG_CONFIG_HOME="$home/.config" dbus-run-session -- xvfb-run -a "$binary" \
    >"$work/negative.log" 2>&1 &
  local launcher=$!
  local seen=0
  for _ in $(seq 1 45); do
    if [[ -f "$report" ]]; then
      seen=1
      break
    fi
    sleep 1
  done
  # The negative boot intentionally has no Delegate=yes, but it still runs in a
  # transient scope so stopping the unit tears down the whole process tree.
  # Killing only the launcher would leave dbus/xvfb/app children writing into
  # the temporary home while the exit trap removes it.
  systemctl --user stop "$unit" >/dev/null 2>&1 || true
  wait "$launcher" >/dev/null 2>&1 || true
  if [[ "$seen" != 1 ]]; then
    echo "non-delegated boot did not write a probe report" >&2
    echo "--- negative launcher log ---" >&2
    cat "$work/negative.log" >&2 || true
    return 1
  fi
  NEGATIVE_REPORT="$report" python3 - <<'PY'
import json, os
path = os.environ["NEGATIVE_REPORT"]
report = json.load(open(path))
print("negative-report=" + json.dumps(report, sort_keys=True))
if report.get("outcome") == "pass":
    raise SystemExit("non-delegated boot probe unexpectedly passed")
diagnosis = " ".join(str(item) for item in report.get("diagnosis", []))
failure = str(report.get("failure", ""))
if "delegated-cgroup-v2" not in diagnosis and "platform-incomplete" not in failure:
    raise SystemExit(f"non-delegated failure lacks delegation diagnosis: {report}")
PY
}

echo "systemd-version=$(systemctl --version | head -n 1)"
echo "user-runtime-dir=$XDG_RUNTIME_DIR"
run_positive
run_sec12
run_negative
echo "packaged-plugin-boot-probe=pass positive-delegated, SEC-12 delegated, and negative-non-delegated validated"
