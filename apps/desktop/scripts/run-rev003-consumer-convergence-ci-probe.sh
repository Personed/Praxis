#!/usr/bin/env bash
# REV-003 consumer-convergence CI probe: installs the real Linux x64 .deb and
# runs the positive composition plus the full 7-control negative matrix as 8
# isolated sequential executions of the packaged product, then orchestrates
# manifest/assembly/classification. Host-side lifecycle only — the product
# never self-exits, and no result is ever written in the product's name.
#
# usage: run-rev003-consumer-convergence-ci-probe.sh OUTPUT_DIR
set -euo pipefail

output_dir="${1:-consumer-convergence-probe}"
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/../../.." && pwd)"

raw_root="$output_dir/raw"
evidence_root="$raw_root/evidence"
diagnostics_dir="$output_dir/diagnostics"
mkdir -p "$raw_root/executions" "$evidence_root" "$diagnostics_dir"
probe_log="$diagnostics_dir/ci-probe.log"
: >"$probe_log"
log() { printf '%s %s\n' "$(date -u +%H:%M:%S)" "$*" | tee -a "$probe_log"; }

# ---------------------------------------------------------------- preflight
preflight_failures=()
[[ "$(uname -s)" == "Linux" ]] || preflight_failures+=("os=$(uname -s) is not linux")
[[ "$(uname -m)" == "x86_64" ]] || preflight_failures+=("arch=$(uname -m) is not x64")
for cmd in setsid xvfb-run dbus-run-session openbox node sudo dpkg-query sha256sum; do
  command -v "$cmd" >/dev/null 2>&1 || preflight_failures+=("missing command: $cmd")
done

# exactly one real .deb from the factual build output
deb_candidates=()
while IFS= read -r candidate; do
  deb_candidates+=("$candidate")
done < <(find "$repo_root/target" -path '*/bundle/deb/*.deb' -type f 2>/dev/null | sort)
if ((${#deb_candidates[@]} != 1)); then
  preflight_failures+=("expected exactly one .deb under target/*/bundle/deb, found ${#deb_candidates[@]}")
fi

write_infra_result() {
  local reason="$1"
  mkdir -p "$output_dir"
  node --input-type=module -e '
    import { writeFileSync } from "node:fs";
    const result = {
      schemaVersion: 1,
      kind: "rev003-consumer-convergence-ci-probe-result",
      proofOutcome: "infrastructure_inconclusive",
      inconclusiveOrFailureReason: process.argv[1],
      externalCorrelation: {
        observationRunId: process.env.GITHUB_RUN_ID ? `ci-${process.env.GITHUB_RUN_ID}` : "ci-local",
        observationAttemptId: process.env.GITHUB_RUN_ATTEMPT ? `ci-${process.env.GITHUB_RUN_ATTEMPT}` : "ci-local",
        nonProductiveCorrelationOnly: true,
        provenanceSourceOfTruth: "consumer_convergence_productive_execution_facts",
      },
      rawArtifactRoot: process.argv[3],
      evidenceDocumentPath: null,
      assemblyRejectionPath: null,
      platform: { os: "linux", arch: "x64" },
      packageInstallEvidencePath: null,
      executions: {},
      infrastructureInconclusiveNeverCountsAsProof: true,
      infrastructureInconclusiveBreaksConsecutivePassCounting: true,
      orchestratorNeverWritesResultOnBehalfOfProduct: true,
      productiveRuntimeTimeoutUnchangedAt60Minutes: true,
      hostSideLifecycleNeverDependsOnProductSelfExit: true,
      claims: {
        productWideReady: false,
        multiplatformSupport: false,
        rev003Homologated: false,
        consumerConvergenceHomologated: false,
        agentWorkloadSandboxedInRuntime: false,
        temporalStability: false,
        positiveCompositionExecuted: false,
        allExecutionsProducedProductResults: false,
      },
    };
    writeFileSync(process.argv[2], JSON.stringify(result, null, 2) + "\n");
  ' "$reason" "$output_dir/consumer-convergence-ci-probe-result.json" "$(realpath "$raw_root")"
}

if ((${#preflight_failures[@]})); then
  log "preflight failed: ${preflight_failures[*]}"
  write_infra_result "preflight failed: ${preflight_failures[*]}"
  exit 0
fi

deb_path="$(realpath "${deb_candidates[0]}")"
log "installing real package $deb_path"

# ------------------------------------------------------- packaged install
install_started_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
install_log="$diagnostics_dir/apt-install.log"
set +e
sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y "$deb_path" 2>&1 | tee "$install_log"
install_rc=${PIPESTATUS[0]}
set -e
if (( install_rc != 0 )); then
  log "package installation failed rc=$install_rc"
  write_infra_result "real .deb installation failed rc=$install_rc — infrastructure unavailable, never a product fact"
  exit 0
fi

binary=/usr/bin/modus
[[ -x "$binary" ]] || {
  write_infra_result "installed binary $binary missing after successful install — packaging inconsistency"
  exit 0
}

install_finished_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
node --input-type=module -e '
  import { createHash } from "node:crypto";
  import { readFileSync, statSync, writeFileSync } from "node:fs";
  import { basename } from "node:path";
  const measure = (path) => ({
    path,
    basename: basename(path),
    sha256: createHash("sha256").update(readFileSync(path)).digest("hex"),
    sizeBytes: statSync(path).size,
  });
  const evidence = {
    schemaVersion: 1,
    kind: "rev003-consumer-convergence-packaged-install-evidence",
    package: measure(process.argv[1]),
    binary: measure(process.argv[2]),
    installCommand: "sudo apt-get install -y <package.deb> (single apt transaction; apparmor Pre-Depends ordering verified by the packaging pipeline)",
    installExitStatus: 0,
    platform: { os: "linux", arch: "x64" },
    startedAt: process.argv[3],
    finishedAt: process.argv[4],
    timestampsHonest: "startedAt is captured before the apt transaction begins; finishedAt after it completes",
    logPath: "diagnostics/apt-install.log",
  };
  writeFileSync(process.argv[5], JSON.stringify(evidence, null, 2) + "\n");
' "$deb_path" "$binary" "$install_started_at" "$install_finished_at" "$raw_root/packaged-install-evidence.json"
log "package installed and measured"

# ------------------------------------------------------------- executions
# Each execution: isolated writable root, product launched via the real
# display stack, host-side lifecycle. Sequence fixed by the spec; everything
# runs even when an earlier execution fails, as long as launch exists.
openbox_wrapper="$script_dir/run-rev003-hidden-view-with-openbox.sh"
exec_runner="$script_dir/run-rev003-consumer-probe-execution.sh"
crash_harness="$script_dir/run-rev003-crash-restart-preserved-user-data.sh"
nobody_harness="$script_dir/run-rev003-preparation-blocked-unprivileged.sh"

run_execution() {
  local name="$1"; shift
  local control="$1"; shift
  local exec_root="$raw_root/executions/$name"
  mkdir -p "$exec_root"
  local result_path="$exec_root/writable/probe-output/result.json"
  local artifact_root="$exec_root/writable/probe-output/artifacts"
  log "execution $name (control=${control:-positive}) starting"
  set +e
  env \
    MODUS_REV003_CONSUMER_PROBE=1 \
    ${control:+MODUS_REV003_CONSUMER_PROBE_CONTROL=$control} \
    MODUS_REV003_CONSUMER_PROBE_RESULT="$result_path" \
    MODUS_REV003_CONSUMER_PROBE_ARTIFACT_ROOT="$artifact_root" \
    "$@" --writable-root "$exec_root/writable" --lifecycle-path "$exec_root/execution-lifecycle.json" -- \
    dbus-run-session -- xvfb-run -a "$openbox_wrapper" "$binary" \
    >"$exec_root/runner.stdout.log" 2>"$exec_root/runner.stderr.log"
  local rc=$?
  set -e
  log "execution $name finished runner rc=$rc (result presence is the only honest signal)"
}

# positive composition first
run_execution "positive" "" "$exec_runner"

# negative controls in spec order
run_execution "bridge_unavailable" "bridge_unavailable" \
  env MODUS_REV003_PROBE_DISABLE_KIRI_REVERSE=1 "$exec_runner"

run_execution "malformed_runtime_payload" "malformed_runtime_payload" \
  env MODUS_REV003_PROBE_MALFORMED_OPERATION=ensureReady "$exec_runner"

# preparation_blocked: real nobody-user induction. The outer lifecycle stays
# host-side in the execution runner; the nobody harness is the target command
# chain — setsid wrapping is direct, never function-wrapped, so PGID control
# is factual.
run_preparation_blocked() {
  local name="preparation_blocked"
  local exec_root="$raw_root/executions/$name"
  mkdir -p "$exec_root"
  local result_path="$exec_root/writable/probe-output/result.json"
  local artifact_root="$exec_root/writable/probe-output/artifacts"
  log "execution $name starting (real nobody induction)"
  # The nobody harness owns user switching; invoke the execution runner's
  # lifecycle by launching the harness chain as the target. The inner display
  # stack runs inside the nobody context factually.
  set +e
  env \
    MODUS_REV003_CONSUMER_PROBE=1 \
    MODUS_REV003_CONSUMER_PROBE_CONTROL="preparation_blocked" \
    MODUS_REV003_CONSUMER_PROBE_RESULT="$result_path" \
    MODUS_REV003_CONSUMER_PROBE_ARTIFACT_ROOT="$artifact_root" \
    "$exec_runner" --writable-root "$exec_root/writable" --lifecycle-path "$exec_root/execution-lifecycle.json" -- \
    "$nobody_harness" --writable-root "$exec_root/writable" -- \
    dbus-run-session -- xvfb-run -a "$openbox_wrapper" "$binary" \
    >"$exec_root/runner.stdout.log" 2>"$exec_root/runner.stderr.log"
  local rc=$?
  set -e
  if grep -q "target user can sudo\|induction not factual" "$exec_root/runner.stderr.log" 2>/dev/null; then
    log "preparation_blocked induction unavailable (infra) — recorded, never a violation"
  fi
  log "execution $name finished runner rc=$rc"

  # B10 — readability normalization for collection, host-side and legitimate:
  # the nobody execution leaves dynamic/causal evidence owned by nobody with
  # restrictive modes (700 dirs, 600 files) that neither the runner nor
  # actions/upload-artifact can read. After FACTUAL termination of the
  # execution (the runner above has returned) and before dedupe/assembly/
  # upload, normalize ONLY readability — bytes, mtimes and contents are never
  # altered. Fail-closed: if normalization is impossible the evidence is
  # honestly unreadable and the fact is recorded.
  local norm_rc=0
  if command -v sudo >/dev/null 2>&1; then
    sudo -n chmod -R a+rX "$exec_root/writable" 2>>"$exec_root/runner.stderr.log" || norm_rc=$?
  else
    norm_rc=127
  fi
  node --input-type=module -e '
    import { writeFileSync } from "node:fs";
    writeFileSync(process.argv[1], JSON.stringify({
      schemaVersion: 1,
      kind: "rev003-readability-normalization",
      execution: "preparation_blocked",
      mechanism: "sudo -n chmod -R a+rX on the writable root AFTER factual termination, before dedupe/assembly/upload",
      bytesContentMtimeNeverAltered: true,
      chmodExitStatus: Number(process.argv[2]),
      normalizedAt: new Date().toISOString(),
      honesty: "readability normalization for evidence collection only; it never modifies file contents, never fabricates evidence, and failure is recorded rather than hidden",
    }, null, 2) + "\n");
  ' "$exec_root/readability-normalization.json" "$norm_rc"
  if (( norm_rc != 0 )); then
    log "WARNING: readability normalization failed rc=$norm_rc — nobody-owned evidence may be unreadable (infrastructure limitation, recorded factually)"
  else
    log "readability normalized for collection (chmod a+rX only, contents untouched)"
  fi
}
run_preparation_blocked

run_execution "preparation_stall" "preparation_stall" "$exec_runner"
run_execution "consumer_cancelled" "consumer_cancelled" "$exec_runner"

# crash/restart: dedicated harness owns the two-phase factual boundary.
run_crash_restart() {
  local name="process_crash_and_restart"
  local exec_root="$raw_root/executions/$name"
  mkdir -p "$exec_root"
  local result_path="$exec_root/writable/probe-output/result.json"
  local artifact_root="$exec_root/writable/probe-output/artifacts"
  log "execution $name starting (two-phase factual crash/restart)"
  set +e
  env \
    MODUS_REV003_CONSUMER_PROBE=1 \
    MODUS_REV003_CONSUMER_PROBE_CONTROL="process_crash_and_restart" \
    MODUS_REV003_CONSUMER_PROBE_RESULT="$result_path" \
    MODUS_REV003_CONSUMER_PROBE_ARTIFACT_ROOT="$artifact_root" \
    MODUS_REV003_CRASH_LIFECYCLE_PATH="$exec_root/crash-lifecycle.json" \
    "$crash_harness" --writable-root "$exec_root/writable" --ready-timeout-ms 120000 -- \
    dbus-run-session -- xvfb-run -a "$openbox_wrapper" "$binary" \
    >"$exec_root/runner.stdout.log" 2>"$exec_root/runner.stderr.log"
  local rc=$?
  set -e
  log "execution $name finished harness rc=$rc"
}
run_crash_restart

run_execution "lease_release_observed" "lease_release_observed" "$exec_runner"

# ------------------------------------------------- orchestrate and assemble
log "orchestrating manifest and canonical assembly"
set +e
node "$script_dir/orchestrate-rev003-consumer-convergence-probe.mjs" \
  --raw-root "$(realpath "$raw_root")" \
  --output-dir "$(realpath "$output_dir")" \
  >>"$probe_log" 2>&1
orch_rc=$?
set -e
if (( orch_rc != 0 )); then
  log "orchestrator failed rc=$orch_rc — result json still required"
  if [[ ! -f "$output_dir/consumer-convergence-ci-probe-result.json" ]]; then
    write_infra_result "orchestrator infrastructure failure rc=$orch_rc — see ci-probe.log"
  fi
fi
log "ci probe complete"
exit 0
