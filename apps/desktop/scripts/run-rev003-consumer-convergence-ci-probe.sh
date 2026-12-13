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

# Absolutization (run 49157399949 root cause): the packaged product resolves
# probe paths against its own install cwd (/usr/lib/Modus) — a relative path
# propagated in MODUS_REV003_CONSUMER_PROBE_RESULT/ARTIFACT_ROOT therefore
# escaped the intended root and hit EACCES. The product-side resolve() is
# legitimate and unchanged; the probe harness must NEVER propagate relative
# paths. realpath -m canonicalizes without requiring existence.
mkdir -p "$output_dir"
output_dir="$(realpath -m "$output_dir")"
case "$output_dir" in
  /*) ;;
  *)
    echo "fatal: output dir did not absolutize: $output_dir" >&2
    exit 70
    ;;
esac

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

# exactly one real .deb from the factual build output. REV003_CONSUMER_PROBE_DEB_ROOT
# overrides the search root — harness parameter used by functional tests that
# build a stub package outside the repository tree; never affects production
# behavior, only where the driver looks for the package to install.
deb_search_root="${REV003_CONSUMER_PROBE_DEB_ROOT:-$repo_root/target}"
deb_candidates=()
while IFS= read -r candidate; do
  deb_candidates+=("$candidate")
done < <(find "$deb_search_root" -path '*/bundle/deb/*.deb' -type f 2>/dev/null | sort)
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

# ------------------------------------------- external termination trap
# Backend adjudication: an external kill (step timeout, cancellation) must
# never again mean zero evidence. The driver installs a TERM/INT trap that
# evacuates every execution that already exists into host-readable staging
# and writes an honest PARTIAL infrastructure_inconclusive result before
# dying — never completing or renaming absent facts. Executions run in
# background + wait so the trapped signal interrupts the wait builtin
# immediately (a trap never fires while bash waits on a foreground child).
current_execution="setup"
evacuate_all_executions() {
  local exec_dir
  for exec_dir in "$raw_root/executions"/*/; do
    [[ -d "$exec_dir" ]] || continue
    bash "$script_dir/rev003-evacuate-execution-evidence.sh" \
      --execution-root "${exec_dir%/}" \
      --staging-dir "$output_dir/evacuated/$(basename "$exec_dir")" \
      >>"$probe_log" 2>&1 || true
  done
}
on_external_termination() {
  trap - TERM INT
  log "EXTERNAL TERMINATION signal during '$current_execution' — evacuating partial evidence before dying"
  evacuate_all_executions
  write_infra_result "external termination during '$current_execution' — partial evidence evacuated to evacuated/ staging; infrastructure_inconclusive honest partial, absent facts never completed or renamed"
  exit 0
}
trap on_external_termination TERM INT

# --------------------------------------------- orphan watchdog (timeout mode)
# Factual mechanism, evidenced in actions/runner source @75697f7d (Oracle
# corroboration for run 49157399949): on step timeout the runner signals
# ONLY the step shell's own PID (ProcessInvoker.cs — SIGINT, 7.5s grace,
# then SIGTERM; NixKillProcessTree kills the root PID, never the group).
# The step shell is the runner-generated wrapper — THIS driver is its child.
# The signal therefore never reaches the driver: no trap can fire, the
# driver is orphaned (reparented to PID 1) and later reaped by runner
# cleanup without ever writing the partial result. The TERM/INT trap above
# covers direct signals only; it factually CANNOT cover step timeout.
# Defense in depth probe-side: a watchdog polls its own PPID — when the
# driver becomes an orphan (ppid 1), the step shell is factually gone and
# the timeout/kill already happened, so the honest-partial path must run
# while there is still time before runner cleanup.
driver_pid=$$
(
  # $$ is captured in the MAIN shell above — inside a subshell bash does
  # NOT re-evaluate $PPID (it stays the parent of the original shell), so
  # capturing it here would monitor the step shell instead of the driver
  # and the watchdog would never fire (Oracle reproduction, PR #1332).
  while kill -0 "$driver_pid" 2>/dev/null; do
    sleep 2
    ppid="$(ps -o ppid= -p "$driver_pid" 2>/dev/null | tr -d ' ')"
    if [[ "$ppid" == "1" ]]; then
      # orphaned — the step shell is gone; trigger the same honest-partial
      # path as a direct signal. SIGTERM to the driver activates its trap.
      kill -TERM "$driver_pid" 2>/dev/null || true
      exit 0
    fi
  done
) &
watchdog_pid=$!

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
  current_execution="$name"
  set +e
  env \
    MODUS_REV003_CONSUMER_PROBE=1 \
    ${control:+MODUS_REV003_CONSUMER_PROBE_CONTROL=$control} \
    MODUS_REV003_CONSUMER_PROBE_RESULT="$result_path" \
    MODUS_REV003_CONSUMER_PROBE_ARTIFACT_ROOT="$artifact_root" \
    "$@" --writable-root "$exec_root/writable" --lifecycle-path "$exec_root/execution-lifecycle.json" -- \
    dbus-run-session -- xvfb-run -a "$openbox_wrapper" "$binary" \
    >"$exec_root/runner.stdout.log" 2>"$exec_root/runner.stderr.log" &
  local runner_pid=$!
  wait "$runner_pid"
  local rc=$?
  set -e
  log "execution $name finished runner rc=$rc (result presence is the only honest signal)"
  # Incremental preservation: evacuate this execution's factual evidence
  # into host-readable staging IMMEDIATELY — an external kill at any later
  # point preserves everything that already finished.
  bash "$script_dir/rev003-evacuate-execution-evidence.sh" \
    --execution-root "$exec_root" \
    --staging-dir "$output_dir/evacuated/$name" \
    >>"$probe_log" 2>&1 || log "evacuation of $name recorded gaps (see staging manifest)"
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
  current_execution="$name"
  set +e
  env \
    MODUS_REV003_CONSUMER_PROBE=1 \
    MODUS_REV003_CONSUMER_PROBE_CONTROL="preparation_blocked" \
    MODUS_REV003_CONSUMER_PROBE_RESULT="$result_path" \
    MODUS_REV003_CONSUMER_PROBE_ARTIFACT_ROOT="$artifact_root" \
    "$exec_runner" --writable-root "$exec_root/writable" --lifecycle-path "$exec_root/execution-lifecycle.json" -- \
    "$nobody_harness" --writable-root "$exec_root/writable" -- \
    dbus-run-session -- xvfb-run -a "$openbox_wrapper" "$binary" \
    >"$exec_root/runner.stdout.log" 2>"$exec_root/runner.stderr.log" &
  local runner_pid=$!
  wait "$runner_pid"
  local rc=$?
  set -e
  if grep -q "target user can sudo\|induction not factual" "$exec_root/runner.stderr.log" 2>/dev/null; then
    log "preparation_blocked induction unavailable (infra) — recorded, never a violation"
  fi
  log "execution $name finished runner rc=$rc"

  # Readability normalization — modular standalone unit. Backend catch-22
  # adjudication: permission depends ONLY on factual group termination,
  # NEVER on resultSeen; the resultSeen=false case is exactly the one that
  # most needs readable evidence. Failure is recorded, never silent.
  set +e
  bash "$script_dir/rev003-readability-normalize.sh" \
    --execution-root "$exec_root" \
    --execution-name "$name" \
    >>"$probe_log" 2>&1
  local norm_rc=$?
  set -e
  if (( norm_rc != 0 )); then
    log "WARNING: readability normalization failed rc=$norm_rc — unreadable evidence is an infrastructure_inconclusive signal consumed by the orchestrator"
  else
    log "readability normalization evaluated (see readability-normalization.json)"
  fi
  # incremental preservation AFTER normalization so nobody-owned evidence
  # is copied directly whenever chmod succeeded
  bash "$script_dir/rev003-evacuate-execution-evidence.sh" \
    --execution-root "$exec_root" \
    --staging-dir "$output_dir/evacuated/$name" \
    >>"$probe_log" 2>&1 || log "evacuation of $name recorded gaps (see staging manifest)"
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
  current_execution="$name"
  set +e
  env \
    MODUS_REV003_CONSUMER_PROBE=1 \
    MODUS_REV003_CONSUMER_PROBE_CONTROL="process_crash_and_restart" \
    MODUS_REV003_CONSUMER_PROBE_RESULT="$result_path" \
    MODUS_REV003_CONSUMER_PROBE_ARTIFACT_ROOT="$artifact_root" \
    MODUS_REV003_CRASH_LIFECYCLE_PATH="$exec_root/crash-lifecycle.json" \
    "$crash_harness" --writable-root "$exec_root/writable" --ready-timeout-ms 120000 -- \
    dbus-run-session -- xvfb-run -a "$openbox_wrapper" "$binary" \
    >"$exec_root/runner.stdout.log" 2>"$exec_root/runner.stderr.log" &
  local runner_pid=$!
  wait "$runner_pid"
  local rc=$?
  set -e
  log "execution $name finished harness rc=$rc"
  bash "$script_dir/rev003-evacuate-execution-evidence.sh" \
    --execution-root "$exec_root" \
    --staging-dir "$output_dir/evacuated/$name" \
    >>"$probe_log" 2>&1 || log "evacuation of $name recorded gaps (see staging manifest)"
}
run_crash_restart

run_execution "lease_release_observed" "lease_release_observed" "$exec_runner"

# final evacuation sweep — idempotent, guarantees staging is complete even
# if an individual evacuation raced the next execution
evacuate_all_executions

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
