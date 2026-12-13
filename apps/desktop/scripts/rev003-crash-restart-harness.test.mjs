import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const isLinux = process.platform === "linux";
const harnessPath = join(__dirname, "run-rev003-crash-restart-preserved-user-data.sh");

/** Functional fixture for the crash/restart harness: a target command that
 * creates a kiri-runtime.sqlite with an active lease row inside its XDG data
 * dir (the factual admission commit shape), then sleeps forever in phase 1
 * (so the harness must SIGKILL it) and exits 0 in phase 2. */
function writeFixtureTarget(dir) {
  const target = join(dir, "fixture-target.sh");
  writeFileSync(
    target,
    `#!/usr/bin/env bash
set -euo pipefail
dbdir="\${XDG_CONFIG_HOME:-$XDG_DATA_HOME}/modus"
mkdir -p "$dbdir"
db="$dbdir/kiri-runtime.sqlite"
node --input-type=module -e '
  import { DatabaseSync } from "node:sqlite";
  const db = new DatabaseSync(process.argv[1]);
  db.exec("create table if not exists kiri_runtime_leases (lease_id text, state text)");
  db.prepare("insert into kiri_runtime_leases (lease_id, state) values (?, ?)").run("lease-1", "active");
  db.close();
' "$db"
if [ "\${MODUS_REV003_PROBE_CRASH_PHASE:-}" = "2" ]; then
  echo '{"proofOutcome":"infrastructure_inconclusive","fixture":true}' > "\${MODUS_REV003_CONSUMER_PROBE_RESULT:-/dev/null}" 2>/dev/null || true
  echo "phase2-result-written"
fi
exec sleep 3600
`,
  );
  chmodSync(target, 0o755);
  return target;
}

describe("crash/restart harness factual behavior (Linux-only)", () => {
  it.skipIf(!isLinux)(
    "observes the lease commit, SIGKILLs the real process group (137) and runs phase 2",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "crash-harness-test-"));
      try {
        const target = writeFixtureTarget(dir);
        const writableRoot = join(dir, "writable");
        const resultPath = join(dir, "writable", "probe-output", "result.json");
        mkdirSync(join(dir, "writable", "probe-output"), { recursive: true });
        const result = spawnSync(
          "bash",
          [
            harnessPath,
            "--writable-root",
            writableRoot,
            "--ready-timeout-ms",
            "30000",
            "--",
            "bash",
            target,
          ],
          {
            encoding: "utf8",
            timeout: 60_000,
            env: { ...process.env, MODUS_REV003_CONSUMER_PROBE_RESULT: resultPath },
          },
        );
        expect(result.stderr).not.toContain("No such process");
        expect(result.status).toBe(0);
        expect(result.stdout).toContain("phase2-result-written");
        expect(result.stderr + result.stdout).toContain("SIGKILL");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    70_000,
  );

  it.skipIf(!isLinux)(
    "never counts a phase-1 pre-written result as the phase-2 result (B8 regression)",
    () => {
      // Exact Oracle reproduction: the fixture writes the result ONLY in
      // phase 1 (simulating a composition that settles before the SIGKILL
      // poll) and writes nothing in phase 2. The harness must quarantine the
      // pre-existing bytes and time out waiting for a genuine phase-2 result
      // — never report resultSeen from the phase-1 bytes.
      const dir = mkdtempSync(join(tmpdir(), "crash-harness-prewrite-"));
      try {
        const target = join(dir, "fixture-prewrite.sh");
        writeFileSync(
          target,
          `#!/usr/bin/env bash
set -euo pipefail
dbdir="\${XDG_CONFIG_HOME:-$XDG_DATA_HOME}/modus"
mkdir -p "$dbdir"
db="$dbdir/kiri-runtime.sqlite"
node --input-type=module -e '
  import { DatabaseSync } from "node:sqlite";
  const db = new DatabaseSync(process.argv[1]);
  db.exec("create table if not exists kiri_runtime_leases (lease_id text, state text)");
  db.prepare("insert into kiri_runtime_leases (lease_id, state) values (?, ?)").run("lease-1", "active");
  db.close();
' "$db"
if [ "\${MODUS_REV003_PROBE_CRASH_PHASE:-}" != "2" ]; then
  echo '{"proofOutcome":"phase1-prewrite"}' > "\${MODUS_REV003_CONSUMER_PROBE_RESULT:-/dev/null}" 2>/dev/null || true
fi
exec sleep 3600
`,
        );
        chmodSync(target, 0o755);
        const writableRoot = join(dir, "writable");
        const resultPath = join(dir, "writable", "probe-output", "result.json");
        mkdirSync(join(dir, "writable", "probe-output"), { recursive: true });
        const result = spawnSync(
          "bash",
          [
            harnessPath,
            "--writable-root",
            writableRoot,
            "--ready-timeout-ms",
            "30000",
            "--result-timeout-ms",
            "4000",
            "--",
            "bash",
            target,
          ],
          {
            encoding: "utf8",
            timeout: 80_000,
            env: { ...process.env, MODUS_REV003_CONSUMER_PROBE_RESULT: resultPath },
          },
        );
        // no phase-2 result was ever written: harness must exit 72 (no result)
        expect(result.status).toBe(72);
        // the phase-1 bytes are quarantined as a factual artifact, not consumed
        expect(existsSync(`${resultPath}.phase1-prewrite`)).toBe(true);
        expect(readFileSync(`${resultPath}.phase1-prewrite`, "utf8")).toContain("phase1-prewrite");
        expect(existsSync(resultPath)).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    90_000,
  );

  it.skipIf(!isLinux)("rejects a dirty writable root fail-closed", () => {
    const dir = mkdtempSync(join(tmpdir(), "crash-harness-dirty-"));
    try {
      const target = writeFixtureTarget(dir);
      const writableRoot = join(dir, "writable");
      mkdirSync(join(writableRoot, "data", "modus"), { recursive: true });
      writeFileSync(join(writableRoot, "data", "modus", "kiri-runtime.sqlite"), "x");
      const result = spawnSync(
        "bash",
        [
          harnessPath,
          "--writable-root",
          writableRoot,
          "--ready-timeout-ms",
          "5000",
          "--",
          "bash",
          target,
        ],
        { encoding: "utf8", timeout: 20_000 },
      );
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("dirty writable root");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("structural pins: direct setsid backgrounding, no function-wrapped session", () => {
    const script = execFileSync("cat", [harnessPath], { encoding: "utf8" });
    // The factual PGID fix: setsid must be backgrounded directly, never
    // through a shell function (whose subshell owns a different PID/PGID).
    expect(script).toContain('setsid env "${target_env[@]}" "$@" &');
    expect(script).not.toContain("run_target_session");
    expect(script).not.toContain("run_target()");
    expect(script).toContain("refusing dirty writable root");
    // Phase 2 lifecycle: never foreground-without-return again.
    expect(script).toContain('kill_group "$second_pid" TERM');
    expect(script).toContain('kill_group "$second_pid" KILL');
    expect(script).toContain("resultSeen");
    expect(script).toContain("neverWritesProbeResultOnBehalfOfProduct");
    // B8: pre-existing phase-1 result quarantined before restart — never counts as phase-2
    expect(script).toContain("phase1-prewrite");
    expect(script).toContain("measurement boundary");
    // Group-based + cross-UID termination (same adjudicated lifecycle).
    expect(script).toContain("group_alive()");
    expect(script).toContain("sudo -n kill");
  });
});
