#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)

if [[ "$(uname -s)" != "Linux" || "$(uname -m)" != "x86_64" ]]; then
  echo "hidden-view CI probe is Linux x64 only" >&2
  exit 2
fi

output=${1:-}
if [[ -z "$output" ]]; then
  echo "usage: run-rev003-hidden-view-ci-probe.sh OUTPUT_DIR" >&2
  exit 2
fi
mkdir -p "$output"
output=$(realpath "$output")
result="$output/hidden-view-ci-probe-result.json"
raw_root="$output/raw"
provenance="$raw_root/rev003-hidden-view-provenance.json"
workspace_root="$raw_root/probe-workspace"
admission_facts="$raw_root/admission-facts.json"
stop_contract="$raw_root/stop-contract.json"
mkdir -p "$raw_root" "$output/home" "$output/diagnostics" "$workspace_root"
printf 'REV-003 probe-controlled fixture workspace\n' >"$workspace_root/README.txt"
cat >"$admission_facts" <<'JSON'
{
  "modelSelection": {"providerId": "probe", "modelId": "probe-controlled", "effortId": "probe-controlled"},
  "environmentProfileId": "rev003-hidden-view-probe-linux-x64",
  "policySnapshotId": "rev003-hidden-view-probe-policy"
}
JSON
cat >"$stop_contract" <<'JSON'
{
  "hiddenStateAloneStopsCapture": false,
  "conversationSwitchWithinSameRunStopsCapture": false,
  "closeHostingTabStopsCapture": true,
  "closeWorkspaceStopsCapture": true,
  "cancelOrCompleteRunStopsCapture": true,
  "containerRemovalStopsCapture": true
}
JSON

write_inconclusive() {
  local reason="$1"
  local probe_run_id="ci-${GITHUB_RUN_ID:-local}"
  local probe_attempt_id="ci-${GITHUB_RUN_ATTEMPT:-local}"
  python3 - "$result" "$raw_root" "$reason" "$probe_run_id" "$probe_attempt_id" <<'PY'
import json, sys
result, raw_root, reason, run_id, attempt_id = sys.argv[1:6]
document = {
  "schemaVersion": 1,
  "kind": "rev003-hidden-view-ci-probe-result",
  "proofOutcome": "infrastructure_inconclusive",
  "externalCorrelation": {
    "observationRunId": run_id,
    "observationAttemptId": attempt_id,
    "nonProductiveCorrelationOnly": True,
    "provenanceSourceOfTruth": "per_scenario_productive_execution_facts",
  },
  "rawArtifactRoot": raw_root,
  "artifactsMeasuredAtExecution": True,
  "platform": {"os": "linux", "arch": "x64"},
  "inconclusiveOrFailureReason": reason,
  "infrastructureInconclusiveNeverCountsAsProof": True,
  "infrastructureInconclusiveBreaksConsecutivePassCounting": True,
  "claims": {
    "productWideReady": False,
    "multiplatformSupport": False,
    "rev003Homologated": False,
    "hiddenViewHomologated": False,
    "temporalStability": False,
  },
}
with open(result, "w", encoding="utf8") as fh:
  json.dump(document, fh, indent=2)
  fh.write("\n")
PY
}

for command in xvfb-run dbus-run-session openbox xprop ffmpeg ffprobe systemctl systemd-run; do
  if ! command -v "$command" >/dev/null 2>&1; then
    write_inconclusive "required display/media/process infrastructure command missing: $command"
    echo "infrastructure inconclusive: missing $command" >&2
    exit 1
  fi
done

package=$(find target -path '*/bundle/deb/*.deb' -type f | sort | head -n 1)
if [[ -z "$package" ]]; then
  write_inconclusive "packaged real Tauri Linux x64 .deb is absent"
  echo "infrastructure inconclusive: no .deb package" >&2
  exit 1
fi
package=$(realpath "$package")
sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y "$package"
binary=/usr/bin/modus
if [[ ! -x "$binary" ]]; then
  write_inconclusive "installed packaged app did not provide /usr/bin/modus"
  echo "infrastructure inconclusive: installed binary missing" >&2
  exit 1
fi

uid=$(id -u)
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$uid}"
if ! systemctl --user show-environment >/dev/null 2>&1; then
  sudo loginctl enable-linger "$USER"
  sudo systemctl start "user@$uid.service"
fi
systemctl --user daemon-reload

unit="modus-hidden-view-probe-$PPID.scope"
log="$output/diagnostics/packaged-app.log"
systemd-run --user --scope --unit "$unit" --collect \
  env HOME="$output/home" XDG_CONFIG_HOME="$output/home/.config" \
  MODUS_REV003_HIDDEN_VIEW_PROBE=1 \
  MODUS_REV003_HIDDEN_VIEW_PROBE_RESULT="$result" \
  MODUS_REV003_HIDDEN_VIEW_PROBE_ARTIFACT_ROOT="$raw_root" \
  MODUS_REV003_HIDDEN_VIEW_PROBE_PROVENANCE="$provenance" \
  MODUS_REV003_HIDDEN_VIEW_PROBE_PROVISION=1 \
  MODUS_REV003_HIDDEN_VIEW_PROBE_WORKSPACE_ROOT="$workspace_root" \
  MODUS_REV003_HIDDEN_VIEW_PROBE_PROVENANCE_OUTPUT="$provenance" \
  MODUS_REV003_HIDDEN_VIEW_PROBE_ADMISSION_FACTS="$admission_facts" \
  MODUS_REV003_HIDDEN_VIEW_PROBE_STOP_CONTRACT="$stop_contract" \
  MODUS_REV003_HIDDEN_VIEW_PROBE_EXECUTE_NEGATIVE_CONTROLS=1 \
  GITHUB_RUN_ID="${GITHUB_RUN_ID:-}" \
  GITHUB_RUN_ATTEMPT="${GITHUB_RUN_ATTEMPT:-}" \
  dbus-run-session -- xvfb-run -a "$script_dir/run-rev003-hidden-view-with-openbox.sh" "$binary" \
  >"$log" 2>&1 &
launcher=$!

seen=0
for _ in $(seq 1 900); do
  if [[ -f "$result" ]]; then
    seen=1
    break
  fi
  if ! kill -0 "$launcher" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
systemctl --user stop "$unit" >/dev/null 2>&1 || true
wait "$launcher" >/dev/null 2>&1 || true

if [[ "$seen" != 1 ]]; then
  write_inconclusive "packaged application did not emit a hidden-view probe result; productive probe entrypoint is absent, failed before reporting, or could not induce/confirm required states in this display environment"
  echo "infrastructure inconclusive: no probe result emitted" >&2
  exit 1
fi

node apps/desktop/scripts/validate-rev003-hidden-view-ci-result.mjs "$result"
