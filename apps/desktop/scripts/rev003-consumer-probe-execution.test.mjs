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
const sudoAvailable =
  isLinux && spawnSync("sudo", ["-n", "true"], { encoding: "utf8" }).status === 0;
const runnerPath = join(__dirname, "run-rev003-consumer-probe-execution.sh");

function writeFixture(dir, mode) {
  const target = join(dir, `fixture-${mode}.sh`);
  const bodies = {
    // Writes the probe result then stays alive forever: the runner must
    // observe the result and terminate the process group itself.
    result_then_sleep: `#!/usr/bin/env bash
echo '{"proofOutcome":"fixture","mode":"result"}' > "$MODUS_REV003_CONSUMER_PROBE_RESULT"
exec sleep 3600
`,
    // Never writes a result: the runner must time out, terminate and exit 72
    // WITHOUT fabricating any result file.
    never_result: `#!/usr/bin/env bash
exec sleep 3600
`,
  };
  writeFileSync(target, bodies[mode]);
  chmodSync(target, 0o755);
  return target;
}

describe("consumer probe execution runner path absoluteness (fail-closed)", () => {
  // run 49157399949 root cause: relative paths propagated in
  // MODUS_REV003_CONSUMER_PROBE_RESULT/ARTIFACT_ROOT were resolved by the
  // packaged product against its install cwd (/usr/lib/Modus) → EACCES.
  // The runner must reject them before spawning the product, never resolve
  // silently.
  it.skipIf(!isLinux)("rejects relative MODUS_REV003_CONSUMER_PROBE_RESULT before spawn", () => {
    const dir = mkdtempSync(join(tmpdir(), "probe-exec-rel-result-"));
    try {
      const target = writeFixture(dir, "never_result");
      const writableRoot = join(dir, "writable");
      const result = spawnSync(
        "bash",
        [
          runnerPath,
          "--writable-root",
          writableRoot,
          "--result-timeout-ms",
          "5000",
          "--",
          "bash",
          target,
        ],
        {
          encoding: "utf8",
          timeout: 20_000,
          env: {
            ...process.env,
            MODUS_REV003_CONSUMER_PROBE_RESULT: "relative/path/result.json",
          },
        },
      );
      expect(result.status).toBe(69);
      expect(result.stderr).toContain("must be absolute");
      // the product was never spawned — no target output exists
      expect(existsSync(join(writableRoot, "logs", "target.stdout.log"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!isLinux)(
    "rejects relative MODUS_REV003_CONSUMER_PROBE_ARTIFACT_ROOT before spawn",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "probe-exec-rel-artifact-"));
      try {
        const target = writeFixture(dir, "never_result");
        const writableRoot = join(dir, "writable");
        const result = spawnSync(
          "bash",
          [
            runnerPath,
            "--writable-root",
            writableRoot,
            "--result-timeout-ms",
            "5000",
            "--",
            "bash",
            target,
          ],
          {
            encoding: "utf8",
            timeout: 20_000,
            env: {
              ...process.env,
              MODUS_REV003_CONSUMER_PROBE_ARTIFACT_ROOT: "artifacts",
            },
          },
        );
        expect(result.status).toBe(69);
        expect(result.stderr).toContain("must be absolute");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(!isLinux)(
    "relative writable-root propagates ABSOLUTE paths to the product environment",
    () => {
      // end-to-end propagation chain: even when invoked with a relative
      // writable root (the original failure mode), the runner absolutizes
      // and the product receives only absolute paths. Verified factually by
      // a fixture that records its own environment.
      const dir = mkdtempSync(join(tmpdir(), "probe-exec-abschain-"));
      try {
        const envDump = join(dir, "env-dump.json");
        const target = join(dir, "env-fixture.sh");
        writeFileSync(
          target,
          `#!/usr/bin/env bash
node --input-type=module -e 'import("node:fs").then(({writeFileSync}) => writeFileSync(process.argv[1], JSON.stringify({ result: process.env.MODUS_REV003_CONSUMER_PROBE_RESULT, artifacts: process.env.MODUS_REV003_CONSUMER_PROBE_ARTIFACT_ROOT })))' "${envDump}"
echo '{"proofOutcome":"fixture"}' > "$MODUS_REV003_CONSUMER_PROBE_RESULT"
exec sleep 3600
`,
        );
        chmodSync(target, 0o755);
        const result = spawnSync(
          "bash",
          [
            runnerPath,
            "--writable-root",
            "relative-writable-root",
            "--result-timeout-ms",
            "10000",
            "--",
            "bash",
            target,
          ],
          { encoding: "utf8", timeout: 30_000, cwd: dir },
        );
        expect(result.status).toBe(0);
        const env = JSON.parse(readFileSync(envDump, "utf8"));
        // the product saw absolute paths — never the relative input
        expect(env.result.startsWith("/")).toBe(true);
        expect(env.artifacts.startsWith("/")).toBe(true);
        expect(env.result).toContain("relative-writable-root");
      } finally {
        rmSync(dir, { recursive: true, force: true });
        rmSync("relative-writable-root", { recursive: true, force: true });
      }
    },
  );
});

describe("consumer probe execution runner lifecycle (Linux-only)", () => {
  it.skipIf(!isLinux)(
    "observes the product-emitted result and terminates the process group",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "probe-exec-pass-"));
      try {
        const target = writeFixture(dir, "result_then_sleep");
        const writableRoot = join(dir, "writable");
        const result = spawnSync(
          "bash",
          [
            runnerPath,
            "--writable-root",
            writableRoot,
            "--result-timeout-ms",
            "15000",
            "--",
            "bash",
            target,
          ],
          { encoding: "utf8", timeout: 40_000 },
        );
        expect(result.status).toBe(0);
        expect(result.stderr).not.toContain("No such process");
        const lifecycle = JSON.parse(readFileSync(join(dir, "execution-lifecycle.json"), "utf8"));
        expect(lifecycle.resultSeen).toBe(true);
        expect(["sigterm_observed", "sigkill_escalated", "process_already_exited"]).toContain(
          lifecycle.termination,
        );
        expect(lifecycle.neverWritesProbeResultOnBehalfOfProduct).toBe(true);
        // The product-written result exists and is the product's own bytes.
        const probeResult = JSON.parse(
          readFileSync(join(writableRoot, "probe-output", "result.json"), "utf8"),
        );
        expect(probeResult.mode).toBe("result");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    50_000,
  );

  it.skipIf(!isLinux)(
    "times out without fabricating a result when the product emits none",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "probe-exec-timeout-"));
      try {
        const target = writeFixture(dir, "never_result");
        const writableRoot = join(dir, "writable");
        const result = spawnSync(
          "bash",
          [
            runnerPath,
            "--writable-root",
            writableRoot,
            "--result-timeout-ms",
            "3000",
            "--",
            "bash",
            target,
          ],
          { encoding: "utf8", timeout: 40_000 },
        );
        expect(result.status).toBe(72);
        // No fabricated result in the product's name — ever.
        expect(readFileSync(join(dir, "execution-lifecycle.json"), "utf8")).toContain(
          '"resultSeen": false',
        );
        let resultExists = true;
        try {
          readFileSync(join(writableRoot, "probe-output", "result.json"), "utf8");
        } catch {
          resultExists = false;
        }
        expect(resultExists).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    50_000,
  );

  it.skipIf(!isLinux)(
    "terminates the process GROUP when the leader exits leaving children in the PGID",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "probe-exec-pgid-"));
      try {
        // The leader spawns a child in the same session and exits immediately:
        // group termination must still end the child — leader-based inference
        // would leave it alive forever.
        const target = join(dir, "fixture-leader-exit.sh");
        writeFileSync(
          target,
          `#!/usr/bin/env bash
sleep 3600 &
echo $! > "${dir}/child.pid"
exit 0
`,
        );
        chmodSync(target, 0o755);
        const writableRoot = join(dir, "writable");
        const result = spawnSync(
          "bash",
          [
            runnerPath,
            "--writable-root",
            writableRoot,
            "--result-timeout-ms",
            "3000",
            "--",
            "bash",
            target,
          ],
          { encoding: "utf8", timeout: 40_000 },
        );
        expect(result.status).toBe(72);
        const childPid = readFileSync(join(dir, "child.pid"), "utf8").trim();
        const alive = spawnSync("kill", ["-0", childPid], { encoding: "utf8" });
        expect(alive.status, `child ${childPid} must not survive group termination`).not.toBe(0);
        const lifecycle = JSON.parse(readFileSync(join(dir, "execution-lifecycle.json"), "utf8"));
        expect(["sigterm_observed", "sigkill_escalated"]).toContain(lifecycle.termination);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    50_000,
  );

  it.skipIf(!(isLinux && sudoAvailable))(
    "terminates NOBODY grandchildren/orphans in the process group (cross-UID partial-kill regression)",
    () => {
      // Reproduces the Oracle finding: direct kill on a mixed-UID group
      // returns success but silently skips nobody-owned members. The fixture
      // target enters nobody with a sleep grandchild in the same PGID; after
      // result-timeout termination, no member may survive.
      const dir = mkdtempSync(join(tmpdir(), "probe-exec-crossuid-"));
      try {
        const target = join(dir, "fixture-crossuid.sh");
        writeFileSync(
          target,
          `#!/usr/bin/env bash
sudo -n -u nobody bash -c 'sleep 3600 & echo $! > "${dir}/nobody-child.pid"; wait' &
sleep 2
echo '{"proofOutcome":"fixture"}' > "$1/probe-output/result.json" 2>/dev/null || true
sleep 3600
`,
        );
        chmodSync(target, 0o755);
        const writableRoot = join(dir, "writable");
        mkdirSync(join(writableRoot, "probe-output"), { recursive: true });
        const result = spawnSync(
          "bash",
          [
            runnerPath,
            "--writable-root",
            writableRoot,
            "--result-timeout-ms",
            "2500",
            "--",
            "bash",
            target,
            writableRoot,
          ],
          { encoding: "utf8", timeout: 60_000 },
        );
        expect([0, 72]).toContain(result.status);
        if (existsSync(join(dir, "nobody-child.pid"))) {
          const nobodyPid = readFileSync(join(dir, "nobody-child.pid"), "utf8").trim();
          const alive = spawnSync("kill", ["-0", nobodyPid], { encoding: "utf8" });
          expect(
            alive.status,
            `nobody process ${nobodyPid} must not survive cross-UID group termination`,
          ).not.toBe(0);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    70_000,
  );

  it("structural pins: direct setsid, PGID termination, zombie-safe aliveness", () => {
    const script = execFileSync("cat", [runnerPath], { encoding: "utf8" });
    expect(script).toContain('setsid env "${target_env[@]}" "$@"');
    expect(script).toContain('kill_group "$target_pid" TERM');
    expect(script).toContain('kill_group "$target_pid" KILL');
    // No shell-function wrapping of the backgrounded session.
    expect(script).not.toMatch(/run_target\(\)/);
    // Zombie-safe factual aliveness (kill -0 succeeds on unreaped children).
    expect(script).toContain("process_alive()");
    expect(script).toContain("/proc/$pid/stat");
    expect(script).toContain("neverWritesProbeResultOnBehalfOfProduct");
    // Group termination is group-based, not leader-inferred.
    expect(script).toContain("group_alive()");
    expect(script).toContain("pgrep -g");
    // Cross-UID termination: processes that changed UID (nobody harness) need
    // the sudo fallback — direct kill fails with EPERM.
    expect(script).toContain("kill_group()");
    expect(script).toContain("sudo -n kill");
    // Lifecycle record lives OUTSIDE the writable root (nobody harness chowns it).
    expect(script).toContain(
      'lifecycle_path="$(dirname "$writable_root")/execution-lifecycle.json"',
    );
    expect(script).not.toContain('lifecycle_path="$writable_root/execution-lifecycle.json"');
  });
});
