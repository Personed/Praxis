#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "Linux packaged review smoke verification is Linux-only" >&2
  exit 2
fi

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo_root=$(cd "$script_dir/../../.." && pwd)
fixture="$repo_root/docs/super-reviewer/fixtures/rev017/fixture-introduced-defect"
if [[ ! -d "$fixture/baseline" || ! -d "$fixture/candidate" ]]; then
  echo "REV-017 introduced-defect fixture is missing: $fixture" >&2
  exit 2
fi

package=$(find target -path '*/bundle/deb/*.deb' -type f | sort | head -n 1)
if [[ -z "$package" ]]; then
  echo "no Linux .deb package found under target/*/bundle/deb" >&2
  exit 2
fi
package=$(realpath "$package")
work=$(mktemp -d /tmp/modus-packaged-review-smoke.XXXXXX)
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
}

seed_fixture() {
  local workspace="$1"
  mkdir -p "$workspace/src" "$workspace/test"
  cp "$fixture/baseline/src/store.mjs" "$workspace/src/store.mjs"
  cp "$fixture/baseline/test/persist.test.mjs" "$workspace/test/persist.test.mjs"
  cp "$fixture/baseline/run.mjs" "$workspace/run.mjs"
  git -C "$workspace" init -q
  git -C "$workspace" config user.email fixture@example.test
  git -C "$workspace" config user.name fixture
  git -C "$workspace" config core.autocrlf false
  git -C "$workspace" add .
  git -C "$workspace" commit -q -m baseline
  cp "$fixture/candidate/src/store.mjs" "$workspace/src/store.mjs"
  printf 'staged addition\n' >"$workspace/notes.txt"
  git -C "$workspace" add notes.txt
  printf 'untracked content\n' >"$workspace/untracked.txt"
}

launch_probe() {
  local phase="$1"
  local home="$2"
  local report="$3"
  local workspace="$4"
  local unit="$5"
  local log="$6"
  systemd-run --user --scope \
    -p Delegate=yes \
    --unit "$unit" \
    --collect \
    env \
      HOME="$home" \
      XDG_CONFIG_HOME="$home/.config" \
      MODUS_REVIEW_SMOKE_PROBE=1 \
      MODUS_REVIEW_SMOKE_PROVIDER=mock \
      MODUS_REVIEW_SMOKE_PHASE="$phase" \
      MODUS_REVIEW_SMOKE_WORKSPACE="$workspace" \
      MODUS_REVIEW_SMOKE_REPORT="$report" \
      dbus-run-session -- xvfb-run -a "$binary" \
    >"$log" 2>&1 &
  launched_pid=$!
}

wait_for_file() {
  local path="$1"
  local timeout="$2"
  local label="$3"
  for _ in $(seq 1 "$timeout"); do
    if [[ -f "$path" ]]; then
      return 0
    fi
    sleep 1
  done
  echo "timed out waiting for $label: $path" >&2
  return 1
}

assert_unit_active() {
  local unit="$1"
  local state
  state=$(systemctl --user show "$unit" -p ActiveState --value 2>/dev/null || true)
  if [[ "$state" != "active" ]]; then
    echo "systemd scope $unit is not active (state=$state)" >&2
    return 1
  fi
  printf 'scope-active=%s\n' "$unit"
}

validate_run_report() {
  local report="$1"
  REPORT="$report" python3 - <<'PY'
import json, os
path = os.environ["REPORT"]
report = json.load(open(path))
required_phases = [
    "boot",
    "modelConfigured",
    "originSeeded",
    "admission",
    "snapshotPersisted",
    "bundleValidated",
    "snapshotContentDirectory",
    "executionStarted",
    "reviewerOutputCollected",
    "captureImported",
    "executionSettled",
    "published",
    "readyForCrossProcessVerify",
]
missing = [phase for phase in required_phases if phase not in report.get("phases", {})]
failed_checks = [check["name"] for check in report.get("checks", []) if not check.get("pass")]
if report.get("outcome") != "pass":
    raise SystemExit(f"run report outcome is not pass: {report.get('error') or report.get('outcome')}")
if missing:
    raise SystemExit(f"run report missing phases: {missing}")
if failed_checks:
    raise SystemExit(f"run report has failed checks: {failed_checks}")
if not report.get("boot", {}).get("mainWindowReadyObserved"):
    raise SystemExit("run report lacks main-window-ready evidence")
if report.get("provider", {}).get("kind") != "mock" or report.get("provider", {}).get("gguf") is not False:
    raise SystemExit("run report does not declare the deterministic zero-GGUF mock provider")
if report.get("invocation", {}).get("status") != "productive-callsite":
    raise SystemExit("run report does not declare the productive review:start callsite")
if report.get("invocation", {}).get("mode") != "productive-review-start-ipc-handler":
    raise SystemExit("run report does not use the productive review:start IPC handler")
if report.get("invocation", {}).get("transport") != "renderer_or_host_to_sidecar_websocket_rpc_dispatch":
    raise SystemExit("run report does not evidence the real websocket RPC transport")
print("run-report-phases=" + ",".join(required_phases))
print("run-report-outcome=pass")
PY
}

validate_final_report() {
  local report="$1"
  REPORT="$report" python3 - <<'PY'
import json, os
path = os.environ["REPORT"]
report = json.load(open(path))
if report.get("outcome") != "pass":
    raise SystemExit(f"final report outcome is not pass: {report.get('error') or report.get('outcome')}")
if "crossProcessReopenVerified" not in report.get("phases", {}):
    raise SystemExit("final report lacks cross-process reopening verification")
failed_checks = [check["name"] for check in report.get("checks", []) if not check.get("pass")]
if failed_checks:
    raise SystemExit(f"final report has failed checks: {failed_checks}")
print("final-report-outcome=pass cross-process-reopen=pass")
PY
}

check_orphans() {
  local orphans=""
  for _ in $(seq 1 20); do
    orphans=$(pgrep -af '(^|/)modus( |$)|/usr/lib/[Mm]odus/|(^|/)kiri( |$)|/run/kiri/' 2>/dev/null || true)
    if [[ -z "$orphans" ]]; then
      break
    fi
    sleep 0.2
  done
  if [[ -n "$orphans" ]]; then
    echo "orphaned modus/kiri processes remain after smoke shutdown:" >&2
    echo "$orphans" >&2
    return 1
  fi
  if [[ -S /run/kiri/docker.sock ]] && command -v docker >/dev/null 2>&1; then
    local containers
    containers=$(docker -H unix:///run/kiri/docker.sock ps -q 2>/dev/null || true)
    if [[ -n "$containers" ]]; then
      echo "orphaned Kiri containers remain after smoke shutdown: $containers" >&2
      return 1
    fi
  fi
  echo "orphan-check=pass no modus/kiri processes or containers"
}

home="$work/home"
workspace="$home/review-smoke-workspace"
report="$home/review-smoke-report.json"
mkdir -p "$home"
# Measurement mirrors the Lane V adjudication: exactly the root `.codegraph/`
# path prefix is exempt product-managed derived cache (gitignored, written by
# workspace-select independently of review); every other path outside .git
# remains fail-closed. `.codegraph-other` or any other lookalike is NOT exempt.
workspace_file_manifest() {
  (
    cd "$1"
    find . -path './.git' -prune -o -path './.codegraph' -prune -o -type f -print0 |
      sort -z | xargs -0 -r sha256sum
  )
}

codegraph_manifest() {
  (
    cd "$1"
    if [[ -d ./.codegraph ]]; then
      find ./.codegraph -type f -print0 | sort -z | xargs -0 -r sha256sum
    fi
  )
}

seed_fixture "$workspace"
head_before=$(git -C "$workspace" rev-parse HEAD)
index_before=$(git -C "$workspace" write-tree)
workspace_file_manifest "$workspace" >"$work/manifest-before.txt"
codegraph_manifest "$workspace" >"$work/codegraph-before.txt"

run_unit="modus-review-smoke-run-$PPID.scope"
run_log="$work/run.log"
launch_probe run "$home" "$report" "$workspace" "$run_unit" "$run_log"
run_launcher=$launched_pid
run_scope=$(scope_cgroup_path "$run_unit" 2>/dev/null || true)
print_scope_evidence "$run_unit" 2>/dev/null | sed 's/^/run-/' >>"$run_log" || true
if ! wait_for_file "$report" 180 "packaged review smoke run report"; then
  echo "--- run launcher log ---" >&2
  cat "$run_log" >&2 || true
  systemctl --user stop "$run_unit" >/dev/null 2>&1 || true
  exit 1
fi
if ! assert_unit_active "$run_unit"; then
  echo "--- run launcher log ---" >&2
  cat "$run_log" >&2 || true
  systemctl --user stop "$run_unit" >/dev/null 2>&1 || true
  exit 1
fi
validate_run_report "$report" || {
  echo "--- run launcher log ---" >&2
  cat "$run_log" >&2 || true
  systemctl --user stop "$run_unit" >/dev/null 2>&1 || true
  exit 1
}
if grep -Eiq 'panic|fatal|Sidecar failed to boot' "$run_log"; then
  echo "run launcher log contains a fatal boot error" >&2
  cat "$run_log" >&2 || true
  systemctl --user stop "$run_unit" >/dev/null 2>&1 || true
  exit 1
fi
cp "$report" "$work/report-after-run.json"
run_report_hash=$(sha256sum "$report" | awk '{print $1}')
systemctl --user stop "$run_unit" >/dev/null 2>&1 || true
wait "$run_launcher" >/dev/null 2>&1 || true

verify_unit="modus-review-smoke-verify-$PPID.scope"
verify_log="$work/verify.log"
launch_probe verify "$home" "$report" "$workspace" "$verify_unit" "$verify_log"
verify_launcher=$launched_pid
verify_scope=$(scope_cgroup_path "$verify_unit" 2>/dev/null || true)
print_scope_evidence "$verify_unit" 2>/dev/null | sed 's/^/verify-/' >>"$verify_log" || true
updated=0
for _ in $(seq 1 120); do
  if [[ -f "$report" ]] && [[ "$(sha256sum "$report" | awk '{print $1}')" != "$run_report_hash" ]]; then
    updated=1
    break
  fi
  sleep 1
done
if [[ "$updated" != 1 ]]; then
  echo "packaged review smoke verify phase did not update the report" >&2
  echo "--- verify launcher log ---" >&2
  cat "$verify_log" >&2 || true
  systemctl --user stop "$verify_unit" >/dev/null 2>&1 || true
  exit 1
fi
validate_final_report "$report" || {
  echo "--- verify launcher log ---" >&2
  cat "$verify_log" >&2 || true
  systemctl --user stop "$verify_unit" >/dev/null 2>&1 || true
  exit 1
}
systemctl --user stop "$verify_unit" >/dev/null 2>&1 || true
wait "$verify_launcher" >/dev/null 2>&1 || true

head_after=$(git -C "$workspace" rev-parse HEAD)
index_after=$(git -C "$workspace" write-tree)
workspace_file_manifest "$workspace" >"$work/manifest-after.txt"
codegraph_manifest "$workspace" >"$work/codegraph-after.txt"

# Audit report of exempt .codegraph observations is always printed — the
# exemption must be visible, never silent.
echo "codegraph-exempt-before:"
sed 's/^/  /' "$work/codegraph-before.txt" || true
echo "codegraph-exempt-after:"
sed 's/^/  /' "$work/codegraph-after.txt" || true

workspace_diverged=0
if [[ "$head_after" != "$head_before" ]]; then
  echo "divergent-component=head before=$head_before after=$head_after" >&2
  workspace_diverged=1
fi
if [[ "$index_after" != "$index_before" ]]; then
  echo "divergent-component=index before=$index_before after=$index_after" >&2
  workspace_diverged=1
fi
if ! cmp -s "$work/manifest-before.txt" "$work/manifest-after.txt"; then
  echo "divergent-component=non-exempt worktree" >&2
  python3 - "$work/manifest-before.txt" "$work/manifest-after.txt" <<'PY' >&2
import sys

def parse(path):
    entries = {}
    for line in open(path):
        line = line.rstrip("\n")
        if not line:
            continue
        digest, _, name = line.partition("  ")
        entries[name] = digest
    return entries

before = parse(sys.argv[1])
after = parse(sys.argv[2])
added = sorted(set(after) - set(before))
removed = sorted(set(before) - set(after))
changed = sorted(p for p in set(before) & set(after) if before[p] != after[p])
for path in added:
    print(f"  added: {path}")
for path in removed:
    print(f"  removed: {path}")
for path in changed:
    print(f"  changed: {path}")
if not (added or removed or changed):
    print("  (manifests differ only in ordering — investigate)")
PY
  workspace_diverged=1
fi
if [[ "$workspace_diverged" != 0 ]]; then
  echo "review smoke mutated the fixture workspace git state" >&2
  exit 1
fi

if [[ -d "$home/.config/modus/review-context-artifacts/staging" ]] && find "$home/.config/modus/review-context-artifacts/staging" -mindepth 1 -print -quit | grep -q .; then
  echo "review smoke left temporary snapshot staging content behind" >&2
  find "$home/.config/modus/review-context-artifacts/staging" -mindepth 1 -maxdepth 2 >&2
  exit 1
fi

echo "fixture-workspace-unchanged=pass"
echo "snapshot-staging-clean=pass"
echo "run-scope=${run_scope:-unavailable}"
echo "verify-scope=${verify_scope:-unavailable}"
echo "--- final review smoke report ---"
cat "$report"
check_orphans
echo "packaged-review-smoke=pass boot, productive review:start plumbing, cross-process reopen, workspace immutability, and orphan checks validated"
