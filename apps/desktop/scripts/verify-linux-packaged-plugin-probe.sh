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

work=$(mktemp -d /tmp/modus-packaged-probe.XXXXXX)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/pkg"
dpkg-deb -x "$package" "$work/pkg"
binary=$(find "$work/pkg/usr/bin" -maxdepth 1 -type f -executable | sort | head -n 1)
if [[ -z "$binary" ]]; then
  echo "no executable found in extracted package usr/bin" >&2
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

cat >"$work/run-in-delegated-seed.sh" <<'SEED_EOF'
#!/usr/bin/env bash
set -euo pipefail
home="$1"
binary="$2"
cgroup_path=$(sed -n 's/^0:://p' /proc/self/cgroup)
if [[ -z "$cgroup_path" || "$cgroup_path" != /* ]]; then
  echo "invalid unified cgroup path for delegated seed: $cgroup_path" >&2
  exit 2
fi
root="/sys/fs/cgroup$cgroup_path"
if [[ ! -d "$root" ]]; then
  echo "delegated cgroup does not exist: $root" >&2
  exit 2
fi
mkdir "$root/seed" 2>/dev/null || true
echo $$ >"$root/seed/cgroup.procs"
exec env HOME="$home" XDG_CONFIG_HOME="$home/.config" dbus-run-session -- xvfb-run -a "$binary"
SEED_EOF
chmod +x "$work/run-in-delegated-seed.sh"

run_positive() {
  local home="$work/home-positive"
  local report="$home/.config/modus/plugin-boot-probe.json"
  local unit="modus-plugin-probe-$PPID.scope"
  mkdir -p "$home"
  systemd-run --user --scope \
    -p Delegate=yes \
    --unit "$unit" \
    --collect \
    "$work/run-in-delegated-seed.sh" "$home" "$binary" \
    >"$work/positive.log" 2>&1 &
  local launcher=$!
  local seen=0
  for _ in $(seq 1 90); do
    if [[ -f "$report" ]]; then
      seen=1
      break
    fi
    sleep 1
  done
  systemctl --user stop "$unit" >/dev/null 2>&1 || true
  wait "$launcher" >/dev/null 2>&1 || true
  if [[ "$seen" != 1 ]]; then
    echo "positive delegated boot did not write a probe report" >&2
    echo "--- positive launcher log ---" >&2
    cat "$work/positive.log" >&2 || true
    return 1
  fi
  POSITIVE_REPORT="$report" python3 - <<'PY'
import json, os, sys
path = os.environ["POSITIVE_REPORT"]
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
PY
}

run_negative() {
  local home="$work/home-negative"
  local report="$home/.config/modus/plugin-boot-probe.json"
  mkdir -p "$home"
  timeout 45s dbus-run-session -- xvfb-run -a env HOME="$home" XDG_CONFIG_HOME="$home/.config" "$binary" \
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
  kill "$launcher" >/dev/null 2>&1 || true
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
run_negative
echo "packaged-plugin-boot-probe=pass positive-delegated and negative-non-delegated validated"
