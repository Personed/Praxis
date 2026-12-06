import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, vi } from "vitest";

import {
  hiddenViewScenarioPlan,
  orchestrateHiddenViewProbe,
  rev003HiddenViewRequiredStates,
} from "./orchestrate-rev003-hidden-view-probe.mjs";

function input(overrides = {}) {
  return {
    runId: "probe-run-1",
    attemptId: "probe-attempt-1",
    evidenceRoot: mkdtempSync(join(tmpdir(), "hidden-orchestrator-evidence-")),
    fixtureUrl: "http://127.0.0.1:8123/rev003-hidden-view-fixture/",
    reviewRunBrowserDriver: {
      runScenario: vi.fn(async (plan) => ({
        captureDir: `/captures/${plan.hiddenState}`,
        tracePath: `/traces/${plan.hiddenState}.jsonl`,
      })),
    },
    stopContract: {
      closeHostingTabStopsCapture: true,
      closeWorkspaceStopsCapture: true,
      cancelOrCompleteRunStopsCapture: true,
      containerRemovalStopsCapture: true,
      hiddenStateAloneStopsCapture: false,
      conversationSwitchWithinSameRunStopsCapture: false,
    },
    negativeControls: [
      {
        reviewRunId: "negative-close",
        captureSessionId: "capture-negative-close",
        trigger: "close_hosting_tab",
        captureStopped: true,
        ownerStopped: true,
        artifactFinalized: true,
        mandatoryStop: true,
        stopWasCausedByHiddenState: false,
        proofOutcome: "negative_control_stopped_after_finalization",
      },
    ],
    testHooks: {
      packageScenario: vi.fn((input) => ({
        fixtureKind: "positive_hidden_continuity",
        hiddenTransition: { hiddenState: input.hiddenState },
      })),
      assembleEvidence: vi.fn((input) => ({
        assembled: true,
        scenarioCount: input.scenarios.length,
      })),
    },
    ...overrides,
  };
}

test("matrix covers all six mandatory hidden states", () => {
  expect(rev003HiddenViewRequiredStates).toEqual([
    "tab_deselected",
    "panel_suppressed_by_overlay",
    "window_minimized",
    "window_hidden",
    "native_set_visible_false",
    "conversation_switched",
  ]);
});

test("orchestrates every scenario through the runner driver then canonical packaging and assembly", async () => {
  const args = input();
  const result = await orchestrateHiddenViewProbe(args);
  expect(result).toEqual({ assembled: true, scenarioCount: 6 });
  expect(args.reviewRunBrowserDriver.runScenario).toHaveBeenCalledTimes(6);
  const states = args.reviewRunBrowserDriver.runScenario.mock.calls.map(
    ([plan]) => plan.hiddenState,
  );
  expect(states).toEqual(rev003HiddenViewRequiredStates);
  expect(args.testHooks.packageScenario).toHaveBeenCalledTimes(6);
  expect(args.testHooks.packageScenario.mock.calls[0][0]).toMatchObject({
    hiddenState: "tab_deselected",
    runId: "probe-run-1",
    attemptId: "probe-attempt-1",
    stopContract: args.stopContract,
  });
  expect(args.testHooks.assembleEvidence).toHaveBeenCalledTimes(1);
  expect(args.testHooks.assembleEvidence.mock.calls[0][0].scenarios).toHaveLength(6);
  expect(args.testHooks.assembleEvidence.mock.calls[0][0].negativeControls).toBe(
    args.negativeControls,
  );
});

test("scenario plans require factual transition and restore controls instead of claims", () => {
  const plan = hiddenViewScenarioPlan("window_minimized", "http://fixture");
  expect(plan.runner).toBe("ReviewRunBrowserRunner");
  expect(plan.transitionControl).toBe("minimize_host_window_factually");
  expect(plan.restoreControl).toBe("restore_host_window_factually");
  expect(plan.requiredExecutionOrder).toContain("finalize_capture_before_resource_removal");
});

test("fails closed before driving scenarios without measured negative controls", async () => {
  const args = input({ negativeControls: [] });
  await expect(orchestrateHiddenViewProbe(args)).rejects.toThrow("measured negativeControls");
  expect(args.reviewRunBrowserDriver.runScenario).not.toHaveBeenCalled();
});
