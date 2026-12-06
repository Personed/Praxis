import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

test("hidden-view probe activation happens only after its productive boot dependencies", () => {
  const source = readFileSync(join(__dirname, "index.ts"), "utf8");
  const activation = source.indexOf("runRev003HiddenViewProbeEntrypoint(process.env");
  const provisioning = source.indexOf("runRev003HiddenViewProbeProvisioning(process.env");
  const firstActivation = Math.min(activation, provisioning);
  for (const dependency of [
    "openDatabaseAtStartup",
    "reconcileOrphanedAgentRunsAtStartup",
    "registerAppIpc",
    "const virtualWindow = new BrowserWindow()",
    "startNativeWindowStateMonitor",
    "startAutomationService",
  ]) {
    const position = source.indexOf(dependency);
    expect(position, dependency).toBeGreaterThanOrEqual(0);
    expect(position, `${dependency} must initialize before probe activation`).toBeLessThan(
      firstActivation,
    );
  }
  expect(source.indexOf("startLocalModels(app.getPath")).toBeLessThan(firstActivation);
  expect(source.indexOf("runRev003HiddenViewProbeEntrypoint(process.env")).toBeGreaterThan(
    source.indexOf("startLocalModels(app.getPath"),
  );
});

test("Tauri explicitly forwards GitHub CI correlation identifiers", () => {
  const source = readFileSync(join(__dirname, "../../src-tauri/src/lib.rs"), "utf8");
  expect(source).toContain('"GITHUB_RUN_ID"');
  expect(source).toContain('"GITHUB_RUN_ATTEMPT"');
});

test("Tauri does not forward forbidden external admission or stop-contract envs", () => {
  const source = readFileSync(join(__dirname, "../../src-tauri/src/lib.rs"), "utf8");
  expect(source).not.toContain("MODUS_REV003_HIDDEN_VIEW_PROBE_ADMISSION_FACTS");
  expect(source).not.toContain("MODUS_REV003_HIDDEN_VIEW_PROBE_STOP_CONTRACT");
});
