import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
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
    // enforcement passes only on proof_pass
    expect(workflow).toContain('if [[ "$outcome" != "proof_pass" ]]');
    expect(workflow).toContain("infrastructure_inconclusive never counts as proof");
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
