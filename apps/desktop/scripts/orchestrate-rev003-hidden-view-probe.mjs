#!/usr/bin/env node

import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

import { assembleHiddenViewEvidence } from "./assemble-rev003-hidden-view-evidence.mjs";
import { packageHiddenViewScenario } from "./package-rev003-hidden-view-evidence.mjs";
import { rev003HiddenViewRequiredStates } from "./rev003-hidden-view-required-states.mjs";

export { rev003HiddenViewRequiredStates };

const transitionControls = Object.freeze({
  tab_deselected: "deselect_hosting_tab_factually",
  panel_suppressed_by_overlay: "suppress_panel_with_overlay_factually",
  window_minimized: "minimize_host_window_factually",
  window_hidden: "hide_host_window_factually",
  native_set_visible_false: "set_native_view_invisible_factually",
  conversation_switched: "switch_active_conversation_within_same_run_factually",
});

const restoreControls = Object.freeze({
  tab_deselected: "reselect_hosting_tab_factually",
  panel_suppressed_by_overlay: "remove_overlay_factually",
  window_minimized: "restore_host_window_factually",
  window_hidden: "show_host_window_factually",
  native_set_visible_false: "set_native_view_visible_factually",
  conversation_switched: "return_to_original_conversation_factually",
});

function requireNonEmpty(value, label) {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${label} is required`);
  return value;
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
  const runId = requireNonEmpty(input.runId, "runId");
  const attemptId = requireNonEmpty(input.attemptId, "attemptId");
  const evidenceRoot = requireNonEmpty(input.evidenceRoot, "evidenceRoot");
  const fixtureUrl = requireNonEmpty(input.fixtureUrl, "fixtureUrl");
  if (
    !input.reviewRunBrowserDriver ||
    typeof input.reviewRunBrowserDriver.runScenario !== "function"
  )
    throw new Error("reviewRunBrowserDriver.runScenario is required");
  if (
    !input.stopContract ||
    typeof input.stopContract !== "object" ||
    Array.isArray(input.stopContract)
  )
    throw new Error("measured stopContract is required");
  if (!Array.isArray(input.negativeControls) || input.negativeControls.length === 0)
    throw new Error("measured negativeControls are required");

  const packageScenario = input.testHooks?.packageScenario ?? packageHiddenViewScenario;
  const assembleEvidence = input.testHooks?.assembleEvidence ?? assembleHiddenViewEvidence;
  const packagingRoot = resolve(input.packagingRoot ?? join(evidenceRoot, "packaged-scenarios"));
  mkdirSync(packagingRoot, { recursive: true });

  const scenarios = [];
  for (const hiddenState of rev003HiddenViewRequiredStates) {
    const plan = hiddenViewScenarioPlan(hiddenState, fixtureUrl);
    const capture = validateCaptureResult(
      await input.reviewRunBrowserDriver.runScenario(plan),
      hiddenState,
    );
    const outputDir = join(packagingRoot, hiddenState);
    const captureDir = resolve(capture.captureDir);
    const scenario = packageScenario({
      captureDir,
      outputDir,
      hiddenState,
      runId,
      attemptId,
      tracePath: resolve(captureDir, capture.tracePath),
      stopContract: input.stopContract,
    });
    scenarios.push({ artifactRoot: outputDir, scenario });
  }

  return assembleEvidence({
    runId,
    attemptId,
    evidenceRoot,
    ...(input.outputPath ? { outputPath: input.outputPath } : {}),
    scenarios,
    negativeControls: input.negativeControls,
  });
}
