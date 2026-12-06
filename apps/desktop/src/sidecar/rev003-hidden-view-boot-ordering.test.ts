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
  expect(source.indexOf("startLocalModels(app.getPath")).toBeGreaterThan(firstActivation);
  expect(source.indexOf("runRev003HiddenViewProbeEntrypoint(process.env")).toBeGreaterThan(
    source.indexOf("startLocalModels(app.getPath"),
  );
});
