#!/usr/bin/env bash
# REV-003 per-execution evidence evacuation — copies the small factual
# evidence of ONE execution (lifecycle, results, logs, normalization
# records, artifact JSONs) into a host-readable staging area IMMEDIATELY,
# so that an external kill at any later point preserves everything that
# already finished. Byte-preserving copy: never alters the source; the
# staging copy is a factual snapshot for upload resilience.
#
# Copy discipline: direct cp first; when the source is unreadable to the
# host user (nobody-owned evidence not yet normalized), fall back to
# `sudo -n cat` — read-only, never modifies the source. Files that can
# never be read are recorded as missing in the evacuation manifest rather
# than silently skipped.
#
# usage: rev003-evacuate-execution-evidence.sh --execution-root PATH --staging-dir PATH [--execution-name NAME]
set -euo pipefail

execution_root=""
staging_dir=""
execution_name=""
while (($#)); do
  case "$1" in
    --execution-root)
      (($# >= 2)) || { echo "missing value for --execution-root" >&2; exit 64; }
      execution_root="$2"
      shift 2
      ;;
    --staging-dir)
      (($# >= 2)) || { echo "missing value for --staging-dir" >&2; exit 64; }
      staging_dir="$2"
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
[[ -n "$execution_root" && -n "$staging_dir" ]] || { echo "--execution-root and --staging-dir required" >&2; exit 64; }
[[ -n "$execution_name" ]] || execution_name="$(basename "$execution_root")"
[[ -d "$execution_root" ]] || { echo "execution root missing: $execution_root" >&2; exit 65; }
mkdir -p "$staging_dir"

copied=()
missing=()

# copy_evidence SOURCE RELATIVE_DEST — byte-preserving, sudo read-only
# fallback, honest recording. Containment is mandatory: only regular files
# whose REALPATH stays inside the execution root are ever copied. A symlink
# (or any non-regular file) is never followed — with the sudo fallback,
# following one would be a privilege-escalated read/exfiltration primitive
# if a compromised execution planted a symlink to a sensitive host file.
execution_root_real="$(realpath "$execution_root")"
copy_evidence() {
  local src="$1" rel="$2"
  local dest="$staging_dir/$rel"
  if [[ ! -e "$src" && ! -L "$src" ]]; then
    missing+=("$rel:absent")
    return 0
  fi
  if [[ -L "$src" || ! -f "$src" ]]; then
    missing+=("$rel:rejected-non-regular-file")
    return 0
  fi
  local src_real
  src_real="$(realpath "$src" 2>/dev/null)" || {
    missing+=("$rel:unresolvable")
    return 0
  }
  if [[ "$src_real" != "$execution_root_real"/* ]]; then
    missing+=("$rel:rejected-containment-escape")
    return 0
  fi
  mkdir -p "$(dirname "$dest")"
  if cp -- "$src" "$dest" 2>/dev/null; then
    copied+=("$rel")
    return 0
  fi
  # unreadable to the host user — read-only sudo fallback; never modifies
  # the source (cat reads bytes; shell redirection creates the dest)
  if command -v sudo >/dev/null 2>&1 && sudo -n cat -- "$src" >"$dest" 2>/dev/null; then
    copied+=("$rel:sudo-readonly")
    return 0
  fi
  rm -f "$dest" 2>/dev/null || true
  missing+=("$rel:unreadable")
  return 0
}

copy_evidence "$execution_root/execution-lifecycle.json" "execution-lifecycle.json"
copy_evidence "$execution_root/crash-lifecycle.json" "crash-lifecycle.json"
copy_evidence "$execution_root/readability-normalization.json" "readability-normalization.json"
copy_evidence "$execution_root/original-modes.txt" "original-modes.txt"
copy_evidence "$execution_root/runner.stdout.log" "runner.stdout.log"
copy_evidence "$execution_root/runner.stderr.log" "runner.stderr.log"
copy_evidence "$execution_root/writable/probe-output/result.json" "probe-output/result.json"
# crash harness phase-1 prewrite quarantine — factual evidence of phase 1
copy_evidence "$execution_root/writable/probe-output/result.json.phase1-prewrite" "probe-output/result.json.phase1-prewrite"

# artifact JSONs recursively — runtime-diagnostics can be nested one level
# (probe-output/artifacts/runtime-diagnostics/*.json); all are measurement
# facts, small by construction
if [[ -d "$execution_root/writable/probe-output/artifacts" ]]; then
  while IFS= read -r artifact; do
    rel_name="${artifact#"$execution_root/writable/probe-output/artifacts/"}"
    copy_evidence "$artifact" "probe-output/artifacts/$rel_name"
  done < <(find "$execution_root/writable/probe-output/artifacts" -name "*.json" -type f 2>/dev/null | sort)
fi

# durable runtime evidence — every sqlite the product/runtime maintains
# inside the writable root, INCLUDING WAL/SHM sidecars: on kill/timeout the
# most recent events live exactly in the WAL. modus.sqlite carries
# review/provenance/settlement facts when the review dies before exporting
# its trace. Destinations mirror the factual source path so config/data
# variants never collide. When an execution dies before exporting
# diagnostics, these are the only durable records of what happened.
for sqlite_root in "$execution_root/writable/config/modus" "$execution_root/writable/data/modus"; do
  if [[ -d "$sqlite_root" ]]; then
    while IFS= read -r db_file; do
      rel_name="${db_file#"$execution_root/writable/"}"
      copy_evidence "$db_file" "durable/$rel_name"
    done < <(find "$sqlite_root" -maxdepth 1 -name "*.sqlite*" -type f 2>/dev/null | sort)
  fi
done

# product target logs — the internal evidence whose loss made run
# 49114584746 undiagnosable
if [[ -d "$execution_root/writable/logs" ]]; then
  while IFS= read -r log_file; do
    rel_name="${log_file#"$execution_root/writable/logs/"}"
    copy_evidence "$log_file" "logs/$rel_name"
  done < <(find "$execution_root/writable/logs" -maxdepth 1 -type f 2>/dev/null | sort)
fi

# evacuation manifest — honest record of what was and was not preserved
copied_json="$(printf '%s\n' "${copied[@]+"${copied[@]}"}" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{console.log(JSON.stringify(d.split("\n").filter(Boolean)))})' 2>/dev/null || echo '[]')"
missing_json="$(printf '%s\n' "${missing[@]+"${missing[@]}"}" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{console.log(JSON.stringify(d.split("\n").filter(Boolean)))})' 2>/dev/null || echo '[]')"
node --input-type=module -e '
  import { writeFileSync } from "node:fs";
  writeFileSync(process.argv[1], JSON.stringify({
    schemaVersion: 1,
    kind: "rev003-execution-evidence-evacuation",
    execution: process.argv[2],
    sourceRoot: process.argv[3],
    stagingDir: process.argv[4],
    copied: JSON.parse(process.argv[5]),
    missing: JSON.parse(process.argv[6]),
    evacuatedAt: new Date().toISOString(),
    bytePreservingCopyOnly: true,
    honesty: "evacuation copies bytes read-only into host-readable staging; sources are never modified, and entries that could not be read are recorded as missing rather than silently skipped",
  }, null, 2) + "\n");
' "$staging_dir/_evacuation.json" "$execution_name" "$execution_root" "$staging_dir" "$copied_json" "$missing_json"

# evacuation is best-effort by design — never fail the driver because a
# single file was unreadable; the manifest records every gap factually
exit 0
