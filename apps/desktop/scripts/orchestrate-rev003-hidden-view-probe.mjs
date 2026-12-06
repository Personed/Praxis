#!/usr/bin/env node

import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

import { assembleHiddenViewEvidence } from "./assemble-rev003-hidden-view-evidence.mjs";
import {
  hiddenViewProofOutcomeError,
  packageHiddenViewScenario,
  validateMeasuredLifecycleStopContract,
} from "./package-rev003-hidden-view-evidence.mjs";
import { rev003HiddenViewRequiredStates } from "./rev003-hidden-view-required-states.mjs";
import {
  rev003HiddenViewProofOutcomes,
  rev003HiddenViewRestoreControls,
  rev003HiddenViewTransitionControls,
} from "./rev003-hidden-view-transition-controls.mjs";

export { rev003HiddenViewRequiredStates };

const transitionControls = rev003HiddenViewTransitionControls;
const restoreControls = rev003HiddenViewRestoreControls;

function requireNonEmpty(value, label) {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${label} is required`);
  return value;
}

function measuredNegativeControlStops(control, { finalizedRequired }) {
  return (
    control?.captureStopped === true &&
    control?.ownerStopped === true &&
    control?.mandatoryStop === true &&
    control?.stopWasCausedByHiddenState === false &&
    (!finalizedRequired || control?.artifactFinalized === true)
  );
}

export function deriveMeasuredLifecycleStopContract(negativeControls) {
  const byTrigger = new Map();
  for (const control of negativeControls) {
    if (typeof control?.trigger !== "string" || control.trigger.length === 0)
      throw new Error("measured negative controls require explicit triggers");
    if (byTrigger.has(control.trigger))
      throw new Error(`duplicate negative-control trigger ${control.trigger}`);
    byTrigger.set(control.trigger, control);
  }
  const regular = (trigger) =>
    measuredNegativeControlStops(byTrigger.get(trigger), { finalizedRequired: true });
  const lifecycle = {
    closeHostingTabStopsCapture: regular("close_hosting_tab"),
    closeWorkspaceStopsCapture: regular("close_workspace"),
    cancelOrCompleteRunStopsCapture: regular("cancel_review_run") && regular("complete_review_run"),
    containerRemovalStopsCapture: measuredNegativeControlStops(byTrigger.get("container_removed"), {
      finalizedRequired: false,
    }),
  };
  if (!Object.values(lifecycle).every((value) => value === true))
    throw new Error("measured negative controls do not establish the lifecycle stopContract");
  return lifecycle;
}

export function hiddenViewScenarioPlan(hiddenState, fixtureUrl) {
  if (!rev003HiddenViewRequiredStates.includes(hiddenState))
    throw new Error(`unsupported hidden-view scenario state ${hiddenState}`);
  return Object.freeze({
    hiddenState,
    fixtureUrl: requireNonEmpty(fixtureUrl, "fixtureUrl"),
    runner: "ReviewRunBrowserRunner",
    requiredExecutionOrder: Object.freeze([
      "create_or_select_productive_run_target",
      "start_capture_before_first_page_mutation",
      "navigate_to_fixture",
      "measure_beforeHidden_visual_marker_and_checkpoint",
      transitionControls[hiddenState],
      "measure_duringHidden_visual_marker_and_checkpoint",
      restoreControls[hiddenState],
      "measure_afterHidden_visual_marker_and_checkpoint",
      "finalize_capture_before_resource_removal",
    ]),
    transitionControl: transitionControls[hiddenState],
    restoreControl: restoreControls[hiddenState],
    factualConfirmationRequirements: Object.freeze({
      mechanism: transitionControls[hiddenState],
      evidenceRequired: true,
      independentObservable: true,
      confirmed: true,
      correlatedReviewRunAndCaptureSession: true,
    }),
    failureClassification: Object.freeze({
      proofPass: rev003HiddenViewProofOutcomes.proofPass,
      proofFailed: rev003HiddenViewProofOutcomes.proofFailed,
      infrastructureInconclusive: rev003HiddenViewProofOutcomes.infrastructureInconclusive,
      infrastructureInconclusiveNeverCountsAsProof: true,
      infrastructureInconclusiveBreaksConsecutivePassCounting: true,
    }),
    requiredCheckpoints: Object.freeze(["beforeHidden", "duringHidden", "afterHidden"]),
  });
}

function validateCaptureResult(capture, hiddenState) {
  if (!capture || typeof capture !== "object" || Array.isArray(capture))
    throw new Error(
      `${hiddenState}: ReviewRunBrowserRunner driver did not return a capture result`,
    );
  requireNonEmpty(capture.captureDir, `${hiddenState}.captureDir`);
  requireNonEmpty(capture.tracePath, `${hiddenState}.tracePath`);
  requireNonEmpty(capture.runId, `${hiddenState}.runId`);
  requireNonEmpty(capture.attemptId, `${hiddenState}.attemptId`);
  return capture;
}

/**
 * Probe-side scenario orchestration. The driver must use the productive
 * ReviewRunBrowserRunner path and perform the factual transition/restore
 * controls named by each plan; this module never accepts those facts as
 * claims. It packages each resulting capture with the canonical adapter and
 * only then invokes the canonical assembler/validator. It does not execute a
 * probe by itself and does not claim evidence or homologation.
 */
export async function orchestrateHiddenViewProbe(input) {
  const evidenceRoot = requireNonEmpty(input.evidenceRoot, "evidenceRoot");
  const fixtureUrl = requireNonEmpty(input.fixtureUrl, "fixtureUrl");
  if (
    !input.reviewRunBrowserDriver ||
    typeof input.reviewRunBrowserDriver.runScenario !== "function"
  )
    throw new Error("reviewRunBrowserDriver.runScenario is required");
  if ("stopContract" in input)
    throw new Error(
      "stopContract input is forbidden; lifecycle facts are derived from measured negative controls",
    );
  if (!Array.isArray(input.negativeControls) || input.negativeControls.length === 0)
    throw new Error("measured negativeControls are required");
  const lifecycleStopContract = deriveMeasuredLifecycleStopContract(input.negativeControls);
  validateMeasuredLifecycleStopContract(lifecycleStopContract);

  const packageScenario = input.testHooks?.packageScenario ?? packageHiddenViewScenario;
  const assembleEvidence = input.testHooks?.assembleEvidence ?? assembleHiddenViewEvidence;
  const packagingRoot = resolve(input.packagingRoot ?? join(evidenceRoot, "packaged-scenarios"));
  mkdirSync(packagingRoot, { recursive: true });

  const scenarios = [];
  const scenarioRunIds = new Set();
  const scenarioAttemptIds = new Set();
  for (const hiddenState of rev003HiddenViewRequiredStates) {
    const plan = hiddenViewScenarioPlan(hiddenState, fixtureUrl);
    let rawCapture;
    try {
      rawCapture = await input.reviewRunBrowserDriver.runScenario(plan);
    } catch (error) {
      if (
        error?.proofOutcome === rev003HiddenViewProofOutcomes.proofFailed ||
        error?.proofOutcome === rev003HiddenViewProofOutcomes.infrastructureInconclusive
      )
        throw error;
      throw hiddenViewProofOutcomeError(
        rev003HiddenViewProofOutcomes.infrastructureInconclusive,
        `${hiddenState}: driver could not induce or confirm the factual hidden transition`,
        error,
      );
    }
    let capture;
    try {
      capture = validateCaptureResult(rawCapture, hiddenState);
    } catch (error) {
      throw hiddenViewProofOutcomeError(
        rev003HiddenViewProofOutcomes.infrastructureInconclusive,
        `${hiddenState}: driver did not return a measurable capture for factual validation`,
        error,
      );
    }
    if (scenarioRunIds.has(capture.runId) || scenarioAttemptIds.has(capture.attemptId)) {
      throw hiddenViewProofOutcomeError(
        rev003HiddenViewProofOutcomes.infrastructureInconclusive,
        `${hiddenState}: scenario run/attempt provenance was reused across the matrix`,
      );
    }
    scenarioRunIds.add(capture.runId);
    scenarioAttemptIds.add(capture.attemptId);
    const outputDir = join(packagingRoot, hiddenState);
    const captureDir = resolve(capture.captureDir);
    const scenario = packageScenario({
      captureDir,
      outputDir,
      hiddenState,
      runId: capture.runId,
      attemptId: capture.attemptId,
      tracePath: resolve(captureDir, capture.tracePath),
      stopContract: lifecycleStopContract,
    });
    scenarios.push({ artifactRoot: outputDir, scenario });
  }

  for (const entry of scenarios) {
    entry.scenario.stopContract = {
      ...entry.scenario.stopContract,
      conversationSwitchWithinSameRunStopsCapture: false,
      measurementProvenance: {
        lifecycleTriggerFacts: "measured_negative_control_matrix_before_scenarios",
        hiddenContinuationInvariants: "verified_by_required_scenario_matrix_during_execution",
      },
    };
  }

  return assembleEvidence({
    evidenceRoot,
    ...(input.externalCorrelation ? { externalCorrelation: input.externalCorrelation } : {}),
    ...(input.outputPath ? { outputPath: input.outputPath } : {}),
    scenarios,
    negativeControls: input.negativeControls,
  });
}
