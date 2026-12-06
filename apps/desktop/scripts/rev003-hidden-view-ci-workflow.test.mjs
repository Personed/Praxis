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
    "infrastructure_inconclusive",
    "did not emit a hidden-view probe result",
  ]) {
    expect(runner).toContain(required);
  }
  expect(runner).not.toContain("proof_pass");
});
