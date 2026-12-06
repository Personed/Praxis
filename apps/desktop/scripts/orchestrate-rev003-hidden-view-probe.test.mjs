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
    evidenceRoot: mkdtempSync(join(tmpdir(), "hidden-orchestrator-evidence-")),
    fixtureUrl: "http://127.0.0.1:8123/rev003-hidden-view-fixture/",
    reviewRunBrowserDriver: {
      runScenario: vi.fn(async (plan) => ({
        captureDir: `/captures/${plan.hiddenState}`,
        tracePath: `/traces/${plan.hiddenState}.jsonl`,
        runId: `review-run-${plan.hiddenState}`,
        attemptId: `attempt-${plan.hiddenState}`,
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
    runId: "review-run-tab_deselected",
    attemptId: "attempt-tab_deselected",
    stopContract: args.stopContract,
  });
  expect(args.testHooks.packageScenario.mock.calls[5][0]).toMatchObject({
    hiddenState: "conversation_switched",
    runId: "review-run-conversation_switched",
    attemptId: "attempt-conversation_switched",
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
  expect(plan.factualConfirmationRequirements).toEqual({
    mechanism: "minimize_host_window_factually",
    evidenceRequired: true,
    independentObservable: true,
    confirmed: true,
    correlatedReviewRunAndCaptureSession: true,
  });
  expect(plan.failureClassification.infrastructureInconclusive).toBe("infrastructure_inconclusive");
  expect(plan.failureClassification.infrastructureInconclusiveNeverCountsAsProof).toBe(true);
  expect(plan.requiredExecutionOrder).toContain("finalize_capture_before_resource_removal");
});

test("driver induction failure is classified infrastructure-inconclusive before packaging", async () => {
  const args = input();
  args.reviewRunBrowserDriver.runScenario.mockRejectedValueOnce(
    new Error("window control unavailable"),
  );
  try {
    await orchestrateHiddenViewProbe(args);
    expect.unreachable("driver failure must fail closed");
  } catch (error) {
    expect(error.proofOutcome).toBe("infrastructure_inconclusive");
    expect(error.message).toContain("could not induce or confirm");
  }
  expect(args.testHooks.packageScenario).not.toHaveBeenCalled();
  expect(args.testHooks.assembleEvidence).not.toHaveBeenCalled();
});

test("driver proof_failed classification is preserved instead of becoming inconclusive", async () => {
  const args = input();
  const failure = new Error("capture continuity failed after confirmed transition");
  failure.proofOutcome = "proof_failed";
  args.reviewRunBrowserDriver.runScenario.mockRejectedValueOnce(failure);
  try {
    await orchestrateHiddenViewProbe(args);
    expect.unreachable("proof failure must fail closed");
  } catch (error) {
    expect(error.proofOutcome).toBe("proof_failed");
    expect(error.message).toContain("capture continuity failed");
  }
  expect(args.testHooks.packageScenario).not.toHaveBeenCalled();
  expect(args.testHooks.assembleEvidence).not.toHaveBeenCalled();
});

test("capture result without measurable artifact path is infrastructure-inconclusive", async () => {
  const args = input();
  args.reviewRunBrowserDriver.runScenario.mockResolvedValueOnce({ captureDir: "/capture" });
  try {
    await orchestrateHiddenViewProbe(args);
    expect.unreachable("unmeasurable capture must fail closed");
  } catch (error) {
    expect(error.proofOutcome).toBe("infrastructure_inconclusive");
    expect(error.message).toContain("measurable capture");
  }
  expect(args.testHooks.packageScenario).not.toHaveBeenCalled();
  expect(args.testHooks.assembleEvidence).not.toHaveBeenCalled();
});

test("driver result without per-scenario run or attempt provenance is infrastructure-inconclusive", async () => {
  const args = input();
  args.reviewRunBrowserDriver.runScenario.mockResolvedValueOnce({
    captureDir: "/capture",
    tracePath: "/trace.jsonl",
  });
  try {
    await orchestrateHiddenViewProbe(args);
    expect.unreachable("missing provenance must fail closed");
  } catch (error) {
    expect(error.proofOutcome).toBe("infrastructure_inconclusive");
    expect(error.message).toContain("measurable capture");
  }
  expect(args.testHooks.packageScenario).not.toHaveBeenCalled();
});

test("reusing a run or attempt across scenarios is infrastructure-inconclusive", async () => {
  const args = input();
  args.reviewRunBrowserDriver.runScenario.mockImplementation(async (plan) => ({
    captureDir: `/captures/${plan.hiddenState}`,
    tracePath: `/traces/${plan.hiddenState}.jsonl`,
    runId: "same-review-run",
    attemptId: "same-attempt",
  }));
  try {
    await orchestrateHiddenViewProbe(args);
    expect.unreachable("reused provenance must fail closed");
  } catch (error) {
    expect(error.proofOutcome).toBe("infrastructure_inconclusive");
    expect(error.message).toContain("provenance was reused");
  }
  expect(args.testHooks.packageScenario).toHaveBeenCalledTimes(1);
  expect(args.testHooks.assembleEvidence).not.toHaveBeenCalled();
});

test("fails closed before driving scenarios without measured negative controls", async () => {
  const args = input({ negativeControls: [] });
  await expect(orchestrateHiddenViewProbe(args)).rejects.toThrow("measured negativeControls");
  expect(args.reviewRunBrowserDriver.runScenario).not.toHaveBeenCalled();
});
