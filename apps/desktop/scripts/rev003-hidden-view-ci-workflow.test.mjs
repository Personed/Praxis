import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const workflow = readFileSync(
  new URL("../../../.github/workflows/rev003-hidden-view-probe.yml", import.meta.url),
  "utf8",
);
const runner = readFileSync(
  new URL("./run-rev003-hidden-view-ci-probe.sh", import.meta.url),
  "utf8",
);
const openboxRunner = readFileSync(
  new URL("./run-rev003-hidden-view-with-openbox.sh", import.meta.url),
  "utf8",
);

test("hidden-view CI workflow is manually authorized, read-only and unscheduled", () => {
  expect(workflow).toContain("workflow_dispatch:");
  expect(workflow).toContain("RUN_REV003_HIDDEN_VIEW_PROBE");
  expect(workflow).not.toContain("schedule:");
  expect(workflow).toContain("contents: read");
  expect(workflow).toContain("actions: read");
  expect(workflow).toContain("timeout-minutes: 90");
});

test("hidden-view CI workflow builds the real package and validates proof before pass", () => {
  for (const required of [
    "tauri build",
    "run-rev003-hidden-view-ci-probe.sh",
    "validate-rev003-hidden-view-ci-result.mjs",
    "validate-rev003-hidden-view-evidence.mjs",
    "validate-rev003-hidden-view-display-preflight.mjs",
    "openbox",
    "x11-xserver-utils",
    "supporting.displayInducibilityPreflight",
    "missing supporting raw artifacts",
    "resolveRev003HiddenViewCiArtifactPath",
    "hidden-view probe did not produce complete validated proof_pass evidence",
    "actions/upload-artifact@v4",
  ]) {
    expect(workflow).toContain(required);
  }
  expect(workflow).toContain("continue-on-error: true");
});

test("hidden-view CI runner uses factual display environment and fails inconclusive without result", () => {
  for (const required of [
    "xvfb-run",
    "dbus-run-session",
    "MODUS_REV003_HIDDEN_VIEW_PROBE=1",
    "MODUS_REV003_HIDDEN_VIEW_PROBE_RESULT",
    "MODUS_REV003_HIDDEN_VIEW_PROBE_ARTIFACT_ROOT",
    "MODUS_REV003_HIDDEN_VIEW_PROBE_PROVENANCE",
    "GITHUB_RUN_ID",
    "GITHUB_RUN_ATTEMPT",
    "run-rev003-hidden-view-with-openbox.sh",
    "RUNNER_TEMP",
    "mktemp -d",
    "rev-parse --is-inside-work-tree",
    "not a git repository",
    "fixture workspace is inside a git work tree",
    "xprop",
    "infrastructure_inconclusive",
    "did not emit a hidden-view probe result",
  ]) {
    expect(runner).toContain(required);
  }
  expect(runner).not.toContain("proof_pass");
  expect(runner).not.toContain('workspace_root="$raw_root/probe-workspace"');
});

test("hidden-view CI runner preserves build-install-launch-provision-validate ordering hooks", () => {
  expect(workflow.indexOf("Build Linux x64 Tauri package")).toBeLessThan(
    workflow.indexOf("Execute hidden-view probe in packaged product"),
  );
  expect(runner.indexOf('apt-get install -y "$package"')).toBeLessThan(
    runner.indexOf("systemd-run --user"),
  );
  expect(runner.indexOf("systemd-run --user")).toBeLessThan(
    runner.indexOf("  MODUS_REV003_HIDDEN_VIEW_PROBE_PROVENANCE"),
  );
  expect(runner.indexOf("  MODUS_REV003_HIDDEN_VIEW_PROBE_PROVENANCE")).toBeLessThan(
    runner.indexOf("  dbus-run-session -- xvfb-run"),
  );
  expect(runner.indexOf("systemd-run --user")).toBeLessThan(
    runner.indexOf("validate-rev003-hidden-view-ci-result.mjs"),
  );
  expect(workflow).toContain("production dependencies");
});

test("openbox readiness requires an actual EWMH window-manager property", () => {
  expect(openboxRunner).toContain("_NET_SUPPORTING_WM_CHECK(WINDOW)");
  expect(openboxRunner).toContain("kill -0");
  expect(openboxRunner).toContain("openbox did not establish a factual EWMH window manager");
  expect(openboxRunner).not.toContain("xprop -root _NET_SUPPORTING_WM_CHECK >/dev/null");
});

test("post-write evidence validation resolves the real evidence root inside the raw root", () => {
  // Run 49061133171: paths inside the evidence document are relative to
  // <rawArtifactRoot>/evidence; validating against the raw root misresolved
  // every scenarios/N/... artifact path. The workflow must derive the
  // evidence root from the raw root, keep it strictly contained and pass it
  // to validateRev003HiddenViewEvidence — never the bare raw root.
  expect(workflow).toContain("const evidenceRoot = resolve(rawArtifactRoot, 'evidence');");
  expect(workflow).toContain(
    "validateRev003HiddenViewEvidence(evidenceDocument, { root: evidenceRoot })",
  );
  // Containment stays fail-closed: escape of the raw artifact root is a hard error.
  expect(workflow).toContain("evidenceRoot.startsWith(rawArtifactRoot + sep)");
  expect(workflow).toContain("evidence root escapes the raw artifact root");
  // The raw root itself must never be passed as the validation root.
  expect(workflow).not.toContain("validateRev003HiddenViewEvidence(evidenceDocument, { root })");
  expect(workflow).not.toContain(
    "validateRev003HiddenViewEvidence(evidenceDocument, { root: rawArtifactRoot })",
  );
});
