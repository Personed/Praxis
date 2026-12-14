import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const workflowPath = join(
  __dirname,
  "..",
  "..",
  "..",
  ".github",
  "workflows",
  "rev003-consumer-convergence-probe.yml",
);
const ciProbeScriptPath = join(__dirname, "run-rev003-consumer-convergence-ci-probe.sh");

const workflow = readFileSync(workflowPath, "utf8");
const ciProbeScript = readFileSync(ciProbeScriptPath, "utf8");
const normalizeScript = readFileSync(join(__dirname, "rev003-readability-normalize.sh"), "utf8");
const evacuateScript = readFileSync(
  join(__dirname, "rev003-evacuate-execution-evidence.sh"),
  "utf8",
);

describe("consumer-convergence workflow structural pins", () => {
  it("is manual-only with the exact authorization input and no schedule", () => {
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).not.toContain("schedule:");
    expect(workflow).not.toContain("cron:");
    expect(workflow).toContain("RUN_REV003_CONSUMER_PROBE");
    expect(workflow).toContain("if: inputs.authorization == 'RUN_REV003_CONSUMER_PROBE'");
  });

  it("targets linux x64 with the preflight assertion", () => {
    expect(workflow).toContain("runs-on: ubuntu-latest");
    expect(workflow).toContain('test "$(uname -s)" = "Linux"');
    expect(workflow).toContain('test "$(uname -m)" = "x86_64"');
  });

  it("keeps execution non-blocking for evidence collection but enforcement tripartite", () => {
    expect(workflow).toContain("continue-on-error: true");
    expect(workflow).toContain("if: always()");
    expect(workflow).toContain("infrastructure_inconclusive never counts as proof");
  });

  it("enforcement is fail-closed: proof_pass without valid evidence/result never passes", () => {
    // Regression: validator failure suppressed, absent evidence accepted, and
    // gate reading only the outcome allowed fake proof_pass. All three are
    // now hard requirements.
    expect(workflow).toContain('[[ "$RESULT_VALID" == "true" ]]');
    expect(workflow).toContain('[[ "$EVIDENCE_VALID" == "true" ]]');
    expect(workflow).toContain("canonical evidence missing or invalid");
    // correlation result↔evidence factually enforced
    expect(workflow).toContain("result↔evidence correlation");
    expect(workflow).toContain("consumer-convergence-probe/raw/consumer-convergence-evidence.json");
    // evidence lives inside the raw root (hidden-view pattern)
    expect(workflow).toContain("raw/consumer-convergence-evidence.json");
  });

  it("has a separate fallback diagnostics upload when the raw upload fails", () => {
    expect(workflow).toContain("steps.raw-upload.outcome == 'failure'");
    expect(workflow).toContain("rev003-consumer-convergence-fallback-diagnostics-");
  });

  it("uploads raw artifacts unconditionally with run/attempt correlation", () => {
    expect(workflow).toContain("uses: actions/upload-artifact@v4");
    expect(workflow).toContain(
      "rev003-consumer-convergence-raw-${{ github.run_id }}-${{ github.run_attempt }}",
    );
    expect(workflow).toContain("if-no-files-found: warn");
  });

  it("validates both the ci result and the canonical evidence document", () => {
    expect(workflow).toContain("validate-rev003-consumer-convergence-ci-result.mjs");
    expect(workflow).toContain("validateRev003ConsumerConvergenceEvidence");
  });

  it("has no push/pull_request triggers — never automatic", () => {
    expect(workflow).not.toMatch(/^ {2}push:/m);
    expect(workflow).not.toMatch(/^ {2}pull_request:/m);
  });
});

describe("ci probe script structural pins", () => {
  it("runs all 8 executions in canonical order", () => {
    const callSites = [
      'run_execution "positive"',
      'run_execution "bridge_unavailable"',
      'run_execution "malformed_runtime_payload"',
      "run_preparation_blocked\n",
      'run_execution "preparation_stall"',
      'run_execution "consumer_cancelled"',
      "run_crash_restart\n",
      'run_execution "lease_release_observed"',
    ];
    let previous = -1;
    for (const site of callSites) {
      const position = ciProbeScript.indexOf(
        site.replace(/\\n$/, "") + (site.endsWith("\\n") ? "" : ""),
      );
      const invocation = ciProbeScript.indexOf(site.replace("\\n", ""), previous + 1);
      expect(
        invocation,
        `call site ${site.trim()} must exist after position ${previous}`,
      ).toBeGreaterThan(previous);
      previous = invocation;
    }
  });

  it("installs the real .deb via apt and records packaged install evidence", () => {
    expect(ciProbeScript).toContain("apt-get install -y");
    expect(ciProbeScript).toContain("packaged-install-evidence.json");
    expect(ciProbeScript).toContain("/usr/bin/modus");
  });

  it("passes induction env vars only to their own controls", () => {
    expect(ciProbeScript).toContain("MODUS_REV003_PROBE_DISABLE_KIRI_REVERSE=1");
    expect(ciProbeScript).toContain("MODUS_REV003_PROBE_MALFORMED_OPERATION=ensureReady");
    expect(ciProbeScript).toContain("MODUS_REV003_CONSUMER_PROBE_CONTROL");
  });

  it("preparation_blocked does not strip probe envs through external sudo", () => {
    // Regression: sudo env_reset removes MODUS_REV003_* — the nobody harness
    // must be invoked directly; it enters the unprivileged user itself with
    // explicit env assignments.
    expect(ciProbeScript).not.toContain('sudo -n "$nobody_harness"');
    const nobodyHarness = readFileSync(
      join(__dirname, "run-rev003-preparation-blocked-unprivileged.sh"),
      "utf8",
    );
    expect(nobodyHarness).toContain("sudo -n -u nobody env");
    // GITHUB_RUN_ID/ATTEMPT correlation propagated through every harness.
    for (const harness of [
      "run-rev003-preparation-blocked-unprivileged.sh",
      "run-rev003-crash-restart-preserved-user-data.sh",
      "run-rev003-consumer-probe-execution.sh",
    ]) {
      const content = readFileSync(join(__dirname, harness), "utf8");
      expect(content, `${harness} must propagate GITHUB_RUN_ID`).toContain("GITHUB_RUN_ID");
      expect(content, `${harness} must propagate GITHUB_RUN_ATTEMPT`).toContain(
        "GITHUB_RUN_ATTEMPT",
      );
    }
  });

  it("driver absolutizes a relative output dir before any propagation (run 49157399949 root cause)", () => {
    const driver = readFileSync(
      join(__dirname, "run-rev003-consumer-convergence-ci-probe.sh"),
      "utf8",
    );
    // realpath -m applied to output_dir at startup, before any use
    expect(driver).toContain('output_dir="$(realpath -m "$output_dir")"');
    expect(driver.indexOf('output_dir="$(realpath -m "$output_dir")"')).toBeLessThan(
      driver.indexOf('raw_root="$output_dir/raw"'),
    );
  });

  it("orphan watchdog covers the step-timeout mode the trap factually cannot (actions/runner mechanism)", () => {
    const driver = readFileSync(
      join(__dirname, "run-rev003-consumer-convergence-ci-probe.sh"),
      "utf8",
    );
    // documented factual mechanism — runner signals only the step shell PID
    expect(driver).toContain("never reaches the driver");
    // watchdog polls ppid and SIGTERMs the driver when orphaned
    expect(driver).toContain('ppid="$(ps -o ppid= -p "$driver_pid"');
    expect(driver).toContain('if [[ "$ppid" == "1" ]]; then');
    expect(driver).toContain('kill -TERM "$driver_pid"');
  });

  it("execution runner rejects relative probe output paths fail-closed before spawning the product", () => {
    const runner = readFileSync(join(__dirname, "run-rev003-consumer-probe-execution.sh"), "utf8");
    expect(runner).toContain("probe output paths must be absolute");
    expect(runner).toContain("refusing to spawn product");
    expect(runner).toContain("exit 69");
    // validation happens before the setsid spawn
    expect(runner.indexOf("probe output paths must be absolute")).toBeLessThan(
      runner.indexOf("setsid env"),
    );
    // writable root absolutized for defense in depth
    expect(runner).toContain('writable_root="$(realpath -m "$writable_root")"');
  });

  it("install-evidence inline JS parses and executes (B1 regression — fatal syntax error killed the driver)", () => {
    // Extract the exact inline node script the driver runs after apt install
    // and execute it against fixture files: a syntax error here aborts the
    // whole probe before any execution (set -e), so it must be smoke-tested.
    const marker = "node --input-type=module -e '";
    const endMarker = '\' "$deb_path"';
    const end = ciProbeScript.indexOf(endMarker);
    expect(end).toBeGreaterThan(-1);
    const start = ciProbeScript.lastIndexOf(marker, end);
    expect(start).toBeGreaterThan(-1);
    const snippet = ciProbeScript
      .slice(start + marker.length, end)
      .replace(/^ {2}/gm, "")
      .trim();
    const dir = mkdtempSync(join(tmpdir(), "install-evidence-smoke-"));
    try {
      const deb = join(dir, "fixture.deb");
      const binary = join(dir, "modus");
      writeFileSync(deb, "deb-bytes");
      writeFileSync(binary, "bin-bytes");
      const out = join(dir, "packaged-install-evidence.json");
      const result = spawnSync(
        "node",
        [
          "--input-type=module",
          "-e",
          snippet,
          deb,
          binary,
          "2026-01-01T00:00:00Z",
          "2026-01-01T00:01:00Z",
          out,
        ],
        { encoding: "utf8" },
      );
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      const evidence = JSON.parse(readFileSync(out, "utf8"));
      expect(evidence.package.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(evidence.binary.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(evidence.startedAt).toBe("2026-01-01T00:00:00Z");
      expect(evidence.timestampsHonest).toContain("before the apt transaction");
      expect(evidence.logPath).toBe("diagnostics/apt-install.log");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("install evidence timestamps are captured around the real transaction", () => {
    const startCapture = ciProbeScript.indexOf('install_started_at="$(date');
    const aptInstall = ciProbeScript.indexOf("apt-get install -y");
    const finishCapture = ciProbeScript.indexOf('install_finished_at="$(date');
    expect(startCapture).toBeGreaterThan(-1);
    expect(startCapture).toBeLessThan(aptInstall);
    expect(finishCapture).toBeGreaterThan(aptInstall);
  });

  it("normalizes readability of nobody-owned evidence after termination, never altering contents (B10)", () => {
    // host-side legitimate collection: chmod a+rX only, after the execution
    // runner returns, before dedupe/assembly/upload; factual record emitted;
    // failure recorded honestly rather than hidden. The normalization unit
    // is modular (rev003-readability-normalize.sh) and the driver invokes
    // it after preparation_blocked, before orchestration.
    const pbIndex = ciProbeScript.indexOf("execution $name finished runner");
    const normIndex = ciProbeScript.indexOf("rev003-readability-normalize.sh");
    const orchIndex = ciProbeScript.indexOf("orchestrate-rev003-consumer-convergence-probe");
    expect(normIndex).toBeGreaterThan(-1);
    expect(pbIndex).toBeGreaterThan(-1);
    expect(pbIndex).toBeLessThan(normIndex);
    expect(normIndex).toBeLessThan(orchIndex);
    // readability only — never recursive chown, never content modification
    expect(normalizeScript).not.toContain("chown -R");
    expect(normalizeScript).toContain("sudo -n chmod -R a+rX");
    expect(normalizeScript).toContain("bytesContentMtimeNeverAltered: true");
    expect(normalizeScript).toContain("readability-normalization.json");
  });

  it("catch-22 correction: normalization permission depends ONLY on factual group termination, never resultSeen", () => {
    // Backend adjudication: the resultSeen=false case is exactly the one
    // that most needs readable evidence — normalization executes after ANY
    // factual termination of the process group.
    expect(normalizeScript).toContain(
      '[[ "$group_terminated" == "true" ]] && normalization_permitted="true"',
    );
    // resultSeen is recorded factually but must never gate permission
    expect(normalizeScript).not.toContain('lifecycle_result_seen" == "true" && "$group_terminated');
    expect(normalizeScript).toContain("lifecycleResultSeen");
    expect(normalizeScript).toContain("permissionRule");
  });

  it.skipIf(
    !(
      process.platform === "linux" &&
      spawnSync("sudo", ["-n", "true"], { encoding: "utf8" }).status === 0
    ),
  )(
    "chmod a+rX normalization makes nobody evidence readable without altering sha256 (functional)",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "readability-norm-"));
      try {
        const inner = join(dir, "writable", "config", "modus", "review-context-artifacts");
        mkdirSync(inner, { recursive: true });
        const payload = "dynamic evidence bytes";
        writeFileSync(join(inner, "artifact.json"), payload);
        // restrictive modes then nobody ownership — the real execution shape
        execFileSync("chmod", ["700", inner]);
        execFileSync("chmod", ["600", join(inner, "artifact.json")]);
        execFileSync("sudo", ["-n", "chown", "-R", "nobody:nogroup", join(dir, "writable")]);
        const before = createHash("sha256").update(payload).digest("hex");
        // the exact normalization the driver applies
        const rc = spawnSync("sudo", ["-n", "chmod", "-R", "a+rX", join(dir, "writable")], {
          encoding: "utf8",
        });
        expect(rc.status).toBe(0);
        // host can now read the evidence without elevated privileges
        const collected = readFileSync(join(inner, "artifact.json"), "utf8");
        expect(createHash("sha256").update(collected).digest("hex")).toBe(before);
      } finally {
        spawnSync("sudo", ["-n", "rm", "-rf", dir], { encoding: "utf8" });
        rmSync(dir, { recursive: true, force: true });
      }
    },
    30_000,
  );

  it("never writes a probe result in the product's name", () => {
    // the script must not contain any path writing result.json directly
    expect(ciProbeScript).not.toMatch(/echo.*>.*result\.json/);
    expect(ciProbeScript).not.toMatch(/writeFileSync.*result\.json/);
  });

  it("invokes the orchestrator after the executions", () => {
    expect(ciProbeScript).toContain("orchestrate-rev003-consumer-convergence-probe.mjs");
  });

  it("shell syntax is valid", () => {
    expect(() => execFileSync("bash", ["-n", ciProbeScriptPath])).not.toThrow();
    expect(() =>
      execFileSync("bash", ["-n", join(__dirname, "run-rev003-consumer-probe-execution.sh")]),
    ).not.toThrow();
    expect(() =>
      execFileSync("bash", [
        "-n",
        join(__dirname, "run-rev003-crash-restart-preserved-user-data.sh"),
      ]),
    ).not.toThrow();
  });

  it("byte-accurate find fallback matches small non-empty JSON (GNU find rounds up in whole units)", () => {
    // factual defect of run 49114584746: `-size -1M` never matches a
    // non-empty file under 1 MiB because GNU find rounds UP — the fallback
    // evacuated nothing. The predicate must use the byte suffix `c`.
    expect(workflow).toContain("-size -1048576c");
    expect(workflow).not.toContain("-size -1M -exec");
    // functional verification of the exact predicate shape
    const dir = mkdtempSync(join(tmpdir(), "find-byte-accurate-"));
    try {
      writeFileSync(join(dir, "nonempty-small.json"), "{}");
      writeFileSync(join(dir, "empty.json"), "");
      const found = spawnSync("find", [dir, "-name", "*.json", "-size", "-1048576c"], {
        encoding: "utf8",
      });
      expect(found.status).toBe(0);
      expect(found.stdout).toContain("nonempty-small.json");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("documents per-type healthy budgets and step timeout covers healthy sum + margin, never the guard sum", () => {
    // Backend timeout arithmetic: healthy execution completes in minutes;
    // the 75min runner bound is anti-hang guard only. The step timeout must
    // cover the documented healthy budgets sum + margin — never the sum of
    // the anti-hang guards (which would exceed any feasible step timeout).
    expect(workflow).toContain("healthy budget per execution type");
    for (const name of [
      "positive",
      "bridge_unavailable",
      "malformed_runtime_payload",
      "preparation_blocked",
      "preparation_stall",
      "consumer_cancelled",
      "process_crash_and_restart",
      "lease_release_observed",
    ]) {
      expect(workflow).toContain(name);
    }
    expect(workflow).toContain("anti-hang");
    expect(workflow).toContain("timeout-minutes: 180");
    // the productive 60-minute runtime wait is never shortened
    expect(ciProbeScript).not.toContain("3600000 -");
  });

  it("external termination trap: driver traps TERM/INT, evacuates partial evidence and writes honest partial result", () => {
    expect(ciProbeScript).toContain("trap on_external_termination TERM INT");
    expect(ciProbeScript).toContain("evacuate_all_executions");
    expect(ciProbeScript).toContain(
      "infrastructure_inconclusive honest partial, absent facts never completed or renamed",
    );
    // executions run in background + wait so a trapped signal interrupts
    // the wait builtin immediately instead of being deferred behind a
    // foreground child
    expect(ciProbeScript).toContain('wait "$runner_pid"');
    // per-execution evacuation immediately after each execution finishes
    expect(ciProbeScript).toContain("rev003-evacuate-execution-evidence.sh");
    expect(ciProbeScript).toContain("$output_dir/evacuated/$name");
  });

  it("evacuate script copies byte-preserving with read-only sudo fallback and honest missing records", () => {
    expect(evacuateScript).toContain("sudo -n cat");
    expect(evacuateScript).toContain("bytePreservingCopyOnly: true");
    expect(evacuateScript).toContain("_evacuation.json");
    // target product logs are evacuated — the evidence whose loss made the
    // run undiagnosable
    expect(evacuateScript).toContain("writable/logs");
    expect(evacuateScript).toContain("probe-output/result.json");
  });

  it.skipIf(process.platform !== "linux")(
    "evacuation preserves execution evidence byte-exactly including unreadable-via-sudo files (functional)",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "evacuate-test-"));
      try {
        const execRoot = join(dir, "executions", "positive");
        mkdirSync(join(execRoot, "writable", "probe-output"), { recursive: true });
        mkdirSync(join(execRoot, "writable", "logs"), { recursive: true });
        writeFileSync(
          join(execRoot, "execution-lifecycle.json"),
          JSON.stringify({ resultSeen: true }),
        );
        writeFileSync(join(execRoot, "runner.stderr.log"), "runner stderr bytes\n");
        writeFileSync(
          join(execRoot, "writable", "probe-output", "result.json"),
          JSON.stringify({ proofOutcome: "x" }),
        );
        writeFileSync(
          join(execRoot, "writable", "logs", "target.stderr.log"),
          "product internal log\n",
        );
        const staging = join(dir, "staging");
        const run = spawnSync(
          "bash",
          [
            join(__dirname, "rev003-evacuate-execution-evidence.sh"),
            "--execution-root",
            execRoot,
            "--staging-dir",
            staging,
          ],
          { encoding: "utf8" },
        );
        expect(run.status).toBe(0);
        // byte-exact copies in staging
        expect(readFileSync(join(staging, "runner.stderr.log"), "utf8")).toBe(
          "runner stderr bytes\n",
        );
        expect(readFileSync(join(staging, "logs", "target.stderr.log"), "utf8")).toBe(
          "product internal log\n",
        );
        expect(readFileSync(join(staging, "probe-output", "result.json"), "utf8")).toContain(
          "proofOutcome",
        );
        // honest manifest
        const manifest = JSON.parse(readFileSync(join(staging, "_evacuation.json"), "utf8"));
        expect(manifest.copied).toContain("runner.stderr.log");
        expect(manifest.bytePreservingCopyOnly).toBe(true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(
    !(
      process.platform === "linux" &&
      spawnSync("sudo", ["-n", "true"], { encoding: "utf8" }).status === 0
    ),
  )(
    "catch-22: normalization runs after group termination even when resultSeen=false, making nobody evidence readable (functional)",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "catch22-test-"));
      try {
        const execRoot = join(dir, "execution");
        const inner = join(execRoot, "writable", "runtime", "review-context-artifacts");
        mkdirSync(inner, { recursive: true });
        const payload = "evidence the run lost";
        writeFileSync(join(inner, "artifact.json"), payload);
        execFileSync("chmod", ["700", inner]);
        execFileSync("chmod", ["600", join(inner, "artifact.json")]);
        execFileSync("sudo", ["-n", "chown", "-R", "nobody:nogroup", join(execRoot, "writable")]);
        // lifecycle of an execution that died BEFORE writing its result —
        // exactly the case that most needs readable evidence
        writeFileSync(
          join(execRoot, "execution-lifecycle.json"),
          JSON.stringify({ resultSeen: false, termination: "group_already_exited" }),
        );
        const before = createHash("sha256").update(payload).digest("hex");
        const run = spawnSync(
          "bash",
          [
            join(__dirname, "rev003-readability-normalize.sh"),
            "--execution-root",
            execRoot,
            "--execution-name",
            "preparation_blocked",
          ],
          { encoding: "utf8" },
        );
        expect(run.status).toBe(0);
        const record = JSON.parse(
          readFileSync(join(execRoot, "readability-normalization.json"), "utf8"),
        );
        // permission no longer gated on resultSeen
        expect(record.normalizationPermitted).toBe(true);
        expect(record.lifecycleResultSeen).toBe(false);
        expect(record.chmodExitStatus).toBe(0);
        // evidence now readable to the host user, bytes unchanged
        const after = createHash("sha256")
          .update(readFileSync(join(inner, "artifact.json")))
          .digest("hex");
        expect(after).toBe(before);
        expect(record.originalModesSha256).toBeTruthy();
      } finally {
        // files inside are nobody-owned — runner cannot chmod or delete
        // them as non-owner; cleanup must go through the same sudo channel
        try {
          execFileSync("sudo", ["-n", "rm", "-rf", dir], { stdio: "ignore" });
        } catch {
          rmSync(dir, { recursive: true, force: true });
        }
      }
    },
  );

  it.skipIf(
    !(
      process.platform === "linux" &&
      spawnSync("sudo", ["-n", "true"], { encoding: "utf8" }).status === 0 &&
      spawnSync("which", ["dpkg-deb"], { encoding: "utf8" }).status === 0
    ),
  )(
    "external SIGTERM mid-execution evacuates partial evidence and writes honest partial result (functional, real driver)",
    { timeout: 120000 },
    async () => {
      // End-to-end with the REAL driver: a minimal but real installable
      // .deb provides /usr/bin/modus as a stub that never writes a result
      // (simulating the hung execution of run 49114584746). The display
      // chain is PATH-stubbed — the unit under test is the driver's
      // orchestration/trap, not the display stack. SIGTERM is delivered to
      // the driver mid-first-execution; the trap must evacuate partial
      // evidence and write an honest partial infrastructure_inconclusive
      // result instead of dying empty.
      const dir = mkdtempSync(join(tmpdir(), "driver-kill-test-"));
      // host-safety guard: if a real modus installation pre-exists, the
      // stub package would conflict over /usr/bin/modus — skip rather than
      // endanger the host. apt-get remove of the stub fully cleans up its
      // own files; no direct rm of shared paths anywhere.
      if (existsSync("/usr/bin/modus")) {
        console.log("skipping kill test: /usr/bin/modus already present on host");
        return;
      }
      const stubBin = join(dir, "stub-bin");
      mkdirSync(stubBin, { recursive: true });
      const cleanup = () => {
        try {
          spawnSync("sudo", ["-n", "pkill", "-f", dir], { stdio: "ignore" });
          spawnSync("pkill", "-f", dir, { stdio: "ignore" });
        } catch {}
        // remove the installed stub package — never pollute the host.
        // apt-get remove cleanly removes the package's own /usr/bin/modus;
        // never rm the path directly (it could belong to a real install).
        try {
          execFileSync("sudo", ["-n", "apt-get", "remove", "-y", "modus-probe-stub"], {
            stdio: "ignore",
          });
        } catch {}
        try {
          execFileSync("sudo", ["-n", "rm", "-rf", dir], { stdio: "ignore" });
        } catch {
          rmSync(dir, { recursive: true, force: true });
        }
      };
      try {
        // --- PATH stubs for the display chain (preflight + invocation) ---
        writeFileSync(join(stubBin, "dbus-run-session"), '#!/bin/bash\nshift\nexec "$@"\n', {
          mode: 0o755,
        });
        writeFileSync(
          join(stubBin, "xvfb-run"),
          '#!/bin/bash\n# drop -a and the openbox wrapper; exec the target binary directly\nshift 2\nexec "$@"\n',
          { mode: 0o755 },
        );
        writeFileSync(join(stubBin, "openbox"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });

        // --- minimal real .deb with a never-completing stub modus ---
        const pkg = join(dir, "pkg");
        mkdirSync(join(pkg, "DEBIAN"), { recursive: true });
        mkdirSync(join(pkg, "usr", "bin"), { recursive: true });
        writeFileSync(
          join(pkg, "DEBIAN", "control"),
          "Package: modus-probe-stub\nVersion: 0.0.0-test\nArchitecture: amd64\nMaintainer: test\nDescription: driver trap test stub\n",
        );
        writeFileSync(
          join(pkg, "usr", "bin", "modus"),
          `#!/bin/bash\n# stub product: never writes a result, never exits — the hung-execution shape\necho "stub modus running marker-${Date.now()}"\nsleep infinity\n`,
          { mode: 0o755 },
        );
        const debOut = join(dir, "target", "release", "bundle", "deb");
        mkdirSync(debOut, { recursive: true });
        execFileSync("dpkg-deb", ["--build", pkg, join(debOut, "modus_0.0.0-test_amd64.deb")]);

        // --- launch the REAL driver ---
        const outputDir = join(dir, "probe-output");
        mkdirSync(outputDir, { recursive: true });
        const driverOut = join(dir, "driver.stdout.log");
        const driverErr = join(dir, "driver.stderr.log");
        const driverOutFd = openSync(driverOut, "w");
        const driverErrFd = openSync(driverErr, "w");
        const child = spawn(
          "bash",
          [join(__dirname, "run-rev003-consumer-convergence-ci-probe.sh"), outputDir],
          {
            env: {
              ...process.env,
              PATH: `${stubBin}:${process.env.PATH}`,
              REV003_CONSUMER_PROBE_DEB_ROOT: join(dir, "target"),
            },
            cwd: dir,
            stdio: ["ignore", driverOutFd, driverErrFd],
            detached: false,
          },
        );
        // wait until the positive execution is factually in flight
        const positiveStdout = join(
          outputDir,
          "raw",
          "executions",
          "positive",
          "runner.stdout.log",
        );
        // async polling — a synchronous spawnSync spin blocks the Node
        // event loop, preventing the child exit handler from ever running
        // (CI-proven failure: exitCode stayed null even though the driver
        // had exited). Never spin synchronously on a spawned child.
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const deadline = Date.now() + 60000;
        let inFlight = false;
        while (Date.now() < deadline) {
          if (existsSync(positiveStdout)) {
            inFlight = true;
            break;
          }
          if (child.exitCode !== null) break;
          await sleep(500);
        }
        expect(inFlight).toBe(true);
        // external termination — the exact failure mode of the 300min step timeout
        child.kill("SIGTERM");
        const exitDeadline = Date.now() + 30000;
        while (child.exitCode === null && Date.now() < exitDeadline) {
          await sleep(500);
        }
        if (child.exitCode === null) {
          // diagnostic evidence in CI output — where exactly the driver hung
          const tail = (file) => {
            try {
              return readFileSync(file, "utf8").split("\n").slice(-30).join("\n");
            } catch {
              return "<unreadable>";
            }
          };
          console.log("=== driver.stdout tail ===\n" + tail(driverOut));
          console.log("=== driver.stderr tail ===\n" + tail(driverErr));
          console.log(
            "=== probe log tail ===\n" + tail(join(outputDir, "consumer-convergence-ci-probe.log")),
          );
          console.log("=== positive runner.stdout tail ===\n" + tail(positiveStdout));
          console.log(
            "=== positive runner.stderr tail ===\n" +
              tail(join(outputDir, "raw", "executions", "positive", "runner.stderr.log")),
          );
          const ps = spawnSync("ps", ["-eo", "pid,ppid,stat,comm,args"], { encoding: "utf8" });
          console.log(
            "=== ps (modus/bash/timeout/sleep) ===\n" +
              (ps.stdout ?? "")
                .split("\n")
                .filter((line) => /modus|bash|timeout|sleep|xvfb|dbus/.test(line))
                .slice(0, 30)
                .join("\n"),
          );
          child.kill("SIGKILL");
        }
        expect(child.exitCode).not.toBeNull();

        // --- verification: partial honest result + evacuated staging ---
        const resultPath = join(outputDir, "consumer-convergence-ci-probe-result.json");
        expect(existsSync(resultPath)).toBe(true);
        const partial = JSON.parse(readFileSync(resultPath, "utf8"));
        expect(partial.proofOutcome).toBe("infrastructure_inconclusive");
        expect(partial.inconclusiveOrFailureReason).toContain("external termination");
        expect(partial.inconclusiveOrFailureReason).toContain("positive");
        const evacuationManifest = join(outputDir, "evacuated", "positive", "_evacuation.json");
        expect(existsSync(evacuationManifest)).toBe(true);
        const evacuation = JSON.parse(readFileSync(evacuationManifest, "utf8"));
        expect(evacuation.copied.length).toBeGreaterThan(0);
      } finally {
        cleanup();
      }
    },
  );

  it.skipIf(process.platform !== "linux")(
    "step-shell death orphans the driver — watchdog fires honest partial path with relative output dir (functional, real driver)",
    { timeout: 120000 },
    async () => {
      // The factual actions/runner timeout mechanism (run 49157399949):
      // the runner signals ONLY the step shell PID — the driver never
      // receives TERM/INT and its trap cannot fire. Reproduced here: the
      // driver runs as a child of an intermediate shell (the step-shell
      // stand-in); killing THAT shell orphans the driver, and the watchdog
      // must convert the orphaning into the honest-partial path. The output
      // dir is passed RELATIVE — simultaneously verifying absolutization
      // end-to-end: evidence must land in the intended root, never in a
      // cwd-resolved escape.
      const dir = mkdtempSync(join(tmpdir(), "driver-orphan-test-"));
      if (existsSync("/usr/bin/modus")) {
        console.log("skipping orphan test: /usr/bin/modus already present on host");
        return;
      }
      const stubBin = join(dir, "stub-bin");
      mkdirSync(stubBin, { recursive: true });
      const cleanup = () => {
        try {
          spawnSync("sudo", ["-n", "pkill", "-f", dir], { stdio: "ignore" });
          spawnSync("pkill", "-f", dir, { stdio: "ignore" });
        } catch {}
        try {
          execFileSync("sudo", ["-n", "apt-get", "remove", "-y", "modus-probe-stub"], {
            stdio: "ignore",
          });
        } catch {}
        try {
          execFileSync("sudo", ["-n", "rm", "-rf", dir], { stdio: "ignore" });
        } catch {
          rmSync(dir, { recursive: true, force: true });
        }
      };
      try {
        // PATH stubs — same display-chain bypass as the kill test
        writeFileSync(join(stubBin, "dbus-run-session"), '#!/usr/bin/env bash\nshift; exec "$@"\n');
        writeFileSync(join(stubBin, "xvfb-run"), '#!/usr/bin/env bash\nshift 2; exec "$@"\n');
        writeFileSync(join(stubBin, "openbox"), "#!/usr/bin/env bash\nexit 0\n");
        chmodSync(join(stubBin, "dbus-run-session"), 0o755);
        chmodSync(join(stubBin, "xvfb-run"), 0o755);
        chmodSync(join(stubBin, "openbox"), 0o755);

        const pkg = join(dir, "pkg");
        mkdirSync(join(pkg, "DEBIAN"), { recursive: true });
        mkdirSync(join(pkg, "usr", "bin"), { recursive: true });
        writeFileSync(
          join(pkg, "DEBIAN", "control"),
          "Package: modus-probe-stub\nVersion: 0.0.0-test\nArchitecture: amd64\nMaintainer: test\nDescription: driver orphan test stub\n",
        );
        writeFileSync(
          join(pkg, "usr", "bin", "modus"),
          "#!/usr/bin/env bash\nexec sleep infinity\n",
        );
        chmodSync(join(pkg, "usr", "bin", "modus"), 0o755);
        const debDir = join(dir, "target", "release", "bundle", "deb");
        mkdirSync(debDir, { recursive: true });
        execFileSync("dpkg-deb", ["--build", pkg, join(debDir, "modus-probe-stub.deb")]);

        // RELATIVE output dir — the original failure mode of run 49157399949.
        // cwd is the tmpdir; evidence must land in <dir>/probe-out.
        const driverOut = join(dir, "driver.stdout.log");
        const driverErr = join(dir, "driver.stderr.log");
        const driverOutFd = openSync(driverOut, "w");
        const driverErrFd = openSync(driverErr, "w");
        // intermediate shell = step-shell stand-in: it spawns the driver and
        // then waits. Killing IT (never the driver) reproduces the runner
        // mechanism factually — the driver receives no signal, only orphaning.
        const stepShell = spawn(
          "bash",
          [
            "-c",
            `bash "${join(__dirname, "run-rev003-consumer-convergence-ci-probe.sh")}" probe-out & driver_pid=$!; echo "$driver_pid" > "${join(dir, "driver.pid")}"; wait "$driver_pid"`,
          ],
          {
            env: {
              ...process.env,
              PATH: `${stubBin}:${process.env.PATH}`,
              REV003_CONSUMER_PROBE_DEB_ROOT: join(dir, "target"),
            },
            cwd: dir,
            stdio: ["ignore", driverOutFd, driverErrFd],
            detached: false,
          },
        );
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const outputDir = join(dir, "probe-out");
        const positiveStdout = join(
          outputDir,
          "raw",
          "executions",
          "positive",
          "runner.stdout.log",
        );
        const deadline = Date.now() + 60000;
        let inFlight = false;
        while (Date.now() < deadline) {
          if (existsSync(positiveStdout)) {
            inFlight = true;
            break;
          }
          if (stepShell.exitCode !== null) break;
          await sleep(500);
        }
        // absolutization verified end-to-end: with a RELATIVE output dir the
        // evidence tree factually materialized in the intended root
        expect(inFlight).toBe(true);

        // kill ONLY the step shell — the factual runner mechanism
        stepShell.kill("SIGKILL");
        // the driver (orphaned) must now self-terminate via watchdog with the
        // honest partial result — WITHOUT ever receiving a direct signal
        const resultPath = join(outputDir, "consumer-convergence-ci-probe-result.json");
        const resultDeadline = Date.now() + 30000;
        let resultWritten = false;
        while (Date.now() < resultDeadline) {
          if (existsSync(resultPath)) {
            resultWritten = true;
            break;
          }
          await sleep(500);
        }
        if (!resultWritten) {
          const tail = (file) => {
            try {
              return readFileSync(file, "utf8").split("\n").slice(-20).join("\n");
            } catch {
              return "<unreadable>";
            }
          };
          console.log("=== driver.stdout tail ===\n" + tail(driverOut));
          console.log("=== driver.stderr tail ===\n" + tail(driverErr));
        }
        expect(resultWritten).toBe(true);
        const partial = JSON.parse(readFileSync(resultPath, "utf8"));
        expect(partial.proofOutcome).toBe("infrastructure_inconclusive");
        expect(partial.inconclusiveOrFailureReason).toContain("external termination");
        const evacuationManifest = join(outputDir, "evacuated", "positive", "_evacuation.json");
        expect(existsSync(evacuationManifest)).toBe(true);
      } finally {
        cleanup();
      }
    },
  );

  it.skipIf(process.platform !== "linux")(
    "preparation_blocked harness fixes nobody traversal over a 750 parent without writes outside the writable root (functional)",
    { timeout: 60000 },
    () => {
      // run 49180519113 factual failure: the wrapper script is mode 755 but
      // parent dirs under the checkout are 750/700 — nobody cannot traverse.
      // The harness must grant traverse-only (o+x, no read) on the minimal
      // ancestor chain, validate as nobody fail-closed, and never weaken the
      // scenario (no write outside the writable root, no sudo for target).
      const dir = mkdtempSync(join(tmpdir(), "nobody-traversal-"));
      try {
        // harness script inside a 750 parent — the exact failure shape
        const blocked = join(dir, "blocked-parent");
        mkdirSync(blocked, { recursive: true });
        const wrapper = join(blocked, "wrapper.sh");
        writeFileSync(wrapper, '#!/usr/bin/env bash\necho reached > "$HOME/reached.txt"\n');
        chmodSync(wrapper, 0o755);
        chmodSync(blocked, 0o750);
        // sanity: before the fix, nobody cannot reach the wrapper
        const pre = spawnSync("sudo", ["-n", "-u", "nobody", "test", "-e", wrapper]);
        expect(pre.status).not.toBe(0);

        const writableRoot = join(dir, "writable");
        const run = spawnSync(
          "bash",
          [
            join(__dirname, "run-rev003-preparation-blocked-unprivileged.sh"),
            "--writable-root",
            writableRoot,
            "--",
            "bash",
            wrapper,
          ],
          { encoding: "utf8", timeout: 30_000 },
        );
        expect(run.status).toBe(0);
        // traverse-only documented factually in the harness output
        expect(run.stdout + run.stderr).toContain("nobody-traversal");
        // the nobody target factually reached and executed the wrapper
        expect(existsSync(join(writableRoot, "home", "reached.txt"))).toBe(true);
        // traverse bit granted WITHOUT read — contents never exposed
        const mode = (statSync(blocked).mode & 0o777).toString(8);
        expect(mode).toBe("751");
        // no write outside the writable root: the blocked parent is clean
        expect(existsSync(join(blocked, "reached.txt"))).toBe(false);
      } finally {
        try {
          execFileSync("sudo", ["-n", "rm", "-rf", dir], { stdio: "ignore" });
        } catch {
          rmSync(dir, { recursive: true, force: true });
        }
      }
    },
  );

  it.skipIf(process.platform !== "linux")(
    "evacuation never follows symlinks and rejects containment escapes (functional)",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "evacuate-symlink-"));
      try {
        const execRoot = join(dir, "executions", "positive");
        mkdirSync(join(execRoot, "writable", "probe-output"), { recursive: true });
        // sensitive-file stand-in OUTSIDE the execution root
        writeFileSync(join(dir, "host-secret.txt"), "host secret bytes");
        symlinkSync(
          join(dir, "host-secret.txt"),
          join(execRoot, "writable", "probe-output", "result.json"),
        );
        writeFileSync(join(execRoot, "runner.stderr.log"), "legit log\n");
        const staging = join(dir, "staging");
        const run = spawnSync(
          "bash",
          [
            join(__dirname, "rev003-evacuate-execution-evidence.sh"),
            "--execution-root",
            execRoot,
            "--staging-dir",
            staging,
          ],
          { encoding: "utf8" },
        );
        expect(run.status).toBe(0);
        // symlink target content must NOT have been copied
        expect(existsSync(join(staging, "probe-output", "result.json"))).toBe(false);
        const manifest = JSON.parse(readFileSync(join(staging, "_evacuation.json"), "utf8"));
        expect(manifest.missing.some((entry) => entry.includes("rejected"))).toBe(true);
        // legitimate regular file inside the root is still copied
        expect(readFileSync(join(staging, "runner.stderr.log"), "utf8")).toBe("legit log\n");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
