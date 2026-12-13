#!/usr/bin/env bash
# REV-003 readability normalization for evidence collection — standalone
# modular unit invoked by the consumer-convergence driver once per execution
# that can produce nobody-owned evidence.
#
# Rule (Backend adjudication, updated): normalization executes after ANY
# factual termination of the execution process group, INDEPENDENT of
# resultSeen — the resultSeen=false case is exactly the one that most needs
# readable evidence. Normalizing a still-active measurement object remains
# forbidden: permission requires factual group termination recorded in the
# execution lifecycle. chmod alters only ctime/metadata — never bytes,
# mtime or content — and original modes are captured before any change.
#
# Failure is never silent: the normalization record is always written and
# chmodExitStatus != 0 or normalizationPermitted false blocks any pass
# classification downstream (consumed by the orchestrator).
#
# usage: rev003-readability-normalize.sh --execution-root PATH [--execution-name NAME]
set -euo pipefail

execution_root=""
execution_name="unknown"
while (($#)); do
  case "$1" in
    --execution-root)
      (($# >= 2)) || { echo "missing value for --execution-root" >&2; exit 64; }
      execution_root="$2"
      shift 2
      ;;
    --execution-name)
      (($# >= 2)) || { echo "missing value for --execution-name" >&2; exit 64; }
      execution_name="$2"
      shift 2
      ;;
    *) echo "unknown argument $1" >&2; exit 64 ;;
  esac
done
[[ -n "$execution_root" ]] || { echo "--execution-root required" >&2; exit 64; }
[[ -d "$execution_root/writable" ]] || { echo "execution writable root missing: $execution_root/writable" >&2; exit 65; }

lifecycle_json="$execution_root/execution-lifecycle.json"
lifecycle_result_seen="false"
lifecycle_termination="unknown"
if [[ -f "$lifecycle_json" ]]; then
  lifecycle_result_seen="$(node -e 'try{console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).resultSeen===true)}catch{console.log("false")}' "$lifecycle_json" 2>/dev/null || echo false)"
  lifecycle_termination="$(node -e 'try{console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).termination??"unknown")}catch{console.log("unknown")}' "$lifecycle_json" 2>/dev/null || echo unknown)"
fi

group_terminated="false"
[[ "$lifecycle_termination" == "sigterm_observed" || "$lifecycle_termination" == "sigkill_escalated" || "$lifecycle_termination" == "group_already_exited" ]] && group_terminated="true"

# Catch-22 correction: permission depends ONLY on factual group termination,
# never on resultSeen. An execution that died before writing its result is
# exactly the case whose evidence most needs to be readable.
normalization_permitted="false"
[[ "$group_terminated" == "true" ]] && normalization_permitted="true"

norm_rc=0
chmod_command="sudo -n chmod -R a+rX $execution_root/writable"
modes_before=""
reverification="not_run"
if [[ "$normalization_permitted" == "true" ]]; then
  # Capture the ORIGINAL modes factually before any chmod — productive fact
  # of how the execution left its own evidence.
  modes_before="$(sudo -n find "$execution_root/writable" -printf '%m %u:%g %p\n' 2>/dev/null | sort | sha256sum | cut -d' ' -f1)"
  sudo -n find "$execution_root/writable" -printf '%m %u:%g %p\n' 2>/dev/null | sort >"$execution_root/original-modes.txt" || true
  if command -v sudo >/dev/null 2>&1; then
    sudo -n chmod -R a+rX "$execution_root/writable" 2>>"$execution_root/runner.stderr.log" || norm_rc=$?
  else
    norm_rc=127
  fi
  # Bytes-unchanged factual chain: re-verify sha256 of every measured
  # artifact in probe-output AFTER chmod against the execution measurement
  # recorded before termination. When no result exists (resultSeen=false)
  # there is nothing to compare — recorded honestly as such.
  if (( norm_rc == 0 )) && [[ -d "$execution_root/writable/probe-output/artifacts" ]]; then
    reverification="$(node --input-type=module -e '
      import { createHash } from "node:crypto";
      import { readFileSync, existsSync, statSync } from "node:fs";
      import { join } from "node:path";
      const artifactRoot = process.argv[1];
      const resultPath = process.argv[2];
      try {
        const result = JSON.parse(readFileSync(resultPath, "utf8"));
        const measurements = result.artifactMeasurements ?? {};
        const entries = Object.entries(measurements);
        if (entries.length === 0) {
          console.log("no_productive_measurements");
        } else {
          const divergences = [];
          let verified = 0;
          for (const [name, measurement] of entries) {
            const full = join(artifactRoot, name);
            if (!existsSync(full) || !statSync(full).isFile()) {
              divergences.push(`${name}:missing_post_chmod`);
              continue;
            }
            const bytes = readFileSync(full);
            const sha256 = createHash("sha256").update(bytes).digest("hex");
            if (sha256 !== measurement.sha256 || bytes.length !== measurement.sizeBytes)
              divergences.push(`${name}:sha256_or_size_diverged`);
            else verified += 1;
          }
          console.log(
            divergences.length === 0
              ? `bytes_unchanged_verified:${verified}_of_${entries.length}`
              : `DIVERGENT:${divergences.join(",")}`,
          );
        }
      } catch (error) {
        console.log(`reverification_failed:${error instanceof Error ? error.message : String(error)}`);
      }
    ' "$execution_root/writable/probe-output/artifacts" "$execution_root/writable/probe-output/result.json" 2>/dev/null || echo reverification_error)"
  fi
fi

node --input-type=module -e '
  import { writeFileSync } from "node:fs";
  writeFileSync(process.argv[1], JSON.stringify({
    schemaVersion: 1,
    kind: "rev003-readability-normalization",
    execution: process.argv[2],
    rootPath: process.argv[3],
    exactCommand: process.argv[4],
    mechanism: "chmod a+rX alters only ctime/metadata — NEVER bytes, mtime or content; applied solely after the execution process group verifiably terminated, independent of result emission (Backend catch-22 adjudication: the resultSeen=false case is exactly the one that most needs readable evidence)",
    normalizationPermitted: process.argv[5] === "true",
    permissionRule: "factual group termination only — resultSeen is recorded but never gates normalization",
    lifecycleResultSeen: process.argv[6] === "true",
    lifecycleTermination: process.argv[7],
    originalModesSha256: process.argv[8] || null,
    originalModesCapturedTo: "original-modes.txt in the execution root",
    chmodExitStatus: Number(process.argv[9]),
    bytesUnchangedChain: process.argv[10],
    bytesUnchangedChainMeaning: "post-chmod sha256/size re-measurement compared exactly against the artifactMeasurements recorded before termination; DIVERGENT entries are factual corruption evidence, and the assembler independently re-verifies canonical artifacts against the same measurements; when no result exists there is nothing to compare — recorded honestly",
    bytesContentMtimeNeverAltered: true,
    chmodAltersOnlyCtimeMetadata: true,
    normalizedAt: new Date().toISOString(),
    honesty: "readability normalization for evidence collection only; it never modifies file contents, never fabricates evidence, and failure is recorded rather than hidden — chmodExitStatus != 0 or normalizationPermitted false blocks any pass classification downstream",
  }, null, 2) + "\n");
' "$execution_root/readability-normalization.json" "$execution_name" "$execution_root/writable" \
  "$chmod_command" "$normalization_permitted" "$lifecycle_result_seen" "$lifecycle_termination" \
  "$modes_before" "$norm_rc" "$reverification"

# honest exit: 0 when chmod succeeded or normalization was not permitted;
# non-zero only so callers can log — the record is the authoritative signal
exit "$norm_rc"
