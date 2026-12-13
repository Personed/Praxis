import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
    // failure recorded honestly rather than hidden.
    const pbIndex = ciProbeScript.indexOf("execution $name finished runner");
    const chmodIndex = ciProbeScript.indexOf("sudo -n chmod -R a+rX");
    const orchIndex = ciProbeScript.indexOf("orchestrate-rev003-consumer-convergence-probe");
    expect(chmodIndex).toBeGreaterThan(-1);
    expect(pbIndex).toBeGreaterThan(-1);
    expect(pbIndex).toBeLessThan(chmodIndex);
    expect(chmodIndex).toBeLessThan(orchIndex);
    // readability only — never recursive chown, never content modification
    expect(ciProbeScript).not.toContain("chown -R");
    expect(ciProbeScript).toContain("bytesContentMtimeNeverAltered: true");
    expect(ciProbeScript).toContain("readability-normalization.json");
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
});
