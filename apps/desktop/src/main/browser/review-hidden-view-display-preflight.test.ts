import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  executeHiddenViewDisplayInducibilityPreflight,
  hiddenViewDisplayPreflightArtifactPath,
} from "./review-hidden-view-display-preflight";

function stateMachine(
  initial = { maximized: false, minimized: false, visible: true, focused: true },
) {
  const state = { ...initial };
  const control = vi.fn(async (action: "minimize" | "restore" | "hide" | "show") => {
    if (action === "minimize") state.minimized = true;
    if (action === "restore") state.minimized = false;
    if (action === "hide") state.visible = false;
    if (action === "show") state.visible = true;
  });
  return { state, control, getState: vi.fn(async () => ({ ...state })) };
}

const environment = vi.fn(async () => ({
  windowManager: "Openbox",
  displayServer: "xvfb" as const,
}));

describe("executeHiddenViewDisplayInducibilityPreflight", () => {
  it("exercises and independently confirms minimize/restore/hide/show before writing the artifact", async () => {
    const artifactRoot = mkdtempSync(join(tmpdir(), "display-preflight-"));
    const machine = stateMachine();

    const result = await executeHiddenViewDisplayInducibilityPreflight({
      artifactRoot,
      deps: {
        control: machine.control,
        getState: machine.getState,
        detectEnvironment: environment,
      },
    });

    expect(result.artifactPath).toBe(hiddenViewDisplayPreflightArtifactPath);
    expect(machine.control.mock.calls.map(([action]) => action)).toEqual([
      "minimize",
      "restore",
      "hide",
      "show",
    ]);
    const document = JSON.parse(
      readFileSync(join(artifactRoot, hiddenViewDisplayPreflightArtifactPath), "utf8"),
    );
    expect(document).toMatchObject({
      kind: "rev003-hidden-view-display-inducibility-preflight",
      mechanism: "productive_tauri_window_controls_reverse_rpc",
      windowManager: "Openbox",
      displayServer: "xvfb",
      measuredAtExecution: true,
      allRequiredTransitionsConfirmed: true,
      completedBeforeScenarioMatrix: true,
      textualAssertionOnly: false,
      simulatedOrAssumedWindowState: false,
    });
    expect(document.operations.map((entry: { operation: string }) => entry.operation)).toEqual([
      "minimize",
      "restore",
      "hide",
      "show",
    ]);
    expect(
      document.operations.every(
        (entry: { independentObservable: string }) =>
          entry.independentObservable === "tauri_native_window_state_reverse_rpc",
      ),
    ).toBe(true);
  });

  it("fails inconclusive and attempts restoration when independent confirmation does not arrive", async () => {
    const artifactRoot = mkdtempSync(join(tmpdir(), "display-preflight-failure-"));
    const machine = stateMachine();
    machine.control.mockImplementation(async () => {});
    machine.getState.mockResolvedValue({
      maximized: false,
      minimized: false,
      visible: true,
      focused: true,
    });

    await expect(
      executeHiddenViewDisplayInducibilityPreflight({
        artifactRoot,
        deps: {
          control: machine.control,
          getState: machine.getState,
          detectEnvironment: environment,
          timeoutMs: 20,
          pollIntervalMs: 1,
        },
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    expect(machine.control).toHaveBeenCalledWith("restore");
    expect(machine.control).toHaveBeenCalledWith("show");
  });
});
