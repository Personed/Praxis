#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { isDirectCliEntrypoint } from "./direct-cli-entrypoint.mjs";
import {
  rev003HiddenViewProofOutcomes,
  rev003HiddenViewTransitionControls,
} from "./rev003-hidden-view-transition-controls.mjs";
import { validateRev003LinuxX64OwnerScope } from "./rev003-linux-x64-owner-scope.mjs";

function fail(errors, message) {
  errors.push(message);
}

function requireFields(errors, label, value, fields) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail(errors, `${label}: object missing`);
    return false;
  }
  for (const field of fields) if (!(field in value)) fail(errors, `${label}.${field}: missing`);
  return true;
}

function nonEmpty(errors, label, value) {
  if (typeof value !== "string" || value.length === 0)
    fail(errors, `${label}: must be a non-empty string`);
}

function requireTrue(errors, label, value, fields) {
  for (const field of fields)
    if (value[field] !== true) fail(errors, `${label}.${field}: must remain true`);
}

function requireFalse(errors, label, value, fields) {
  for (const field of fields)
    if (value[field] !== false) fail(errors, `${label}.${field}: must remain false`);
}

function requireSha256(errors, label, value) {
  if (!/^[0-9a-f]{64}$/.test(value ?? "")) fail(errors, `${label}: must be sha256 hex`);
}

function validateOwnership(name, ownership, errors) {
  if (
    !requireFields(errors, `${name}.ownership`, ownership, [
      "reviewRunId",
      "captureSessionId",
      "ownerType",
      "visualComponentOwnsCapture",
      "viewIsConsumerOnly",
      "ownerActive",
    ])
  )
    return;
  nonEmpty(errors, `${name}.ownership.reviewRunId`, ownership.reviewRunId);
  nonEmpty(errors, `${name}.ownership.captureSessionId`, ownership.captureSessionId);
  if (ownership.ownerType !== "review_run_execution")
    fail(errors, `${name}.ownership.ownerType: capture must be owned by review_run_execution`);
  requireFalse(errors, `${name}.ownership`, ownership, ["visualComponentOwnsCapture"]);
  requireTrue(errors, `${name}.ownership`, ownership, ["viewIsConsumerOnly", "ownerActive"]);
}

function validateFactualConfirmation(name, ownership, transition, event, errors) {
  const label = `${name}.factualConfirmation`;
  const confirmation = event?.factualConfirmation;
  if (!confirmation || typeof confirmation !== "object" || Array.isArray(confirmation)) {
    fail(errors, `${label}: hidden transitions require factual confirmation`);
    return;
  }
  if (
    !requireFields(errors, label, confirmation, [
      "mechanism",
      "evidence",
      "independentObservable",
      "confirmed",
      "reviewRunId",
      "captureSessionId",
    ])
  )
    return;
  const expectedMechanism = rev003HiddenViewTransitionControls[transition.hiddenState];
  if (confirmation.mechanism !== expectedMechanism)
    fail(errors, `${label}.mechanism: must be ${expectedMechanism}`);
  if (
    !confirmation.evidence ||
    typeof confirmation.evidence !== "object" ||
    Array.isArray(confirmation.evidence)
  ) {
    fail(errors, `${label}.evidence: object missing`);
  } else {
    nonEmpty(errors, `${label}.evidence.observable`, confirmation.evidence.observable);
    nonEmpty(errors, `${label}.evidence.observation`, confirmation.evidence.observation);
  }
  requireTrue(errors, label, confirmation, ["independentObservable", "confirmed"]);
  if (
    confirmation.reviewRunId !== event.reviewRunId ||
    confirmation.reviewRunId !== ownership?.reviewRunId
  )
    fail(errors, `${label}.reviewRunId: must correlate to the same review run`);
  if (confirmation.captureSessionId !== ownership?.captureSessionId)
    fail(errors, `${label}.captureSessionId: must correlate to the same capture session`);
}

function validateTransition(name, ownership, transition, errors) {
  if (
    !requireFields(errors, `${name}.hiddenTransition`, transition, [
      "hiddenState",
      "sameReviewRun",
      "conversationSwitchOnly",
      "captureContinuesWhileHidden",
      "proofOutcome",
      "transitionEvents",
    ])
  )
    return;
  nonEmpty(errors, `${name}.hiddenTransition.hiddenState`, transition.hiddenState);
  if (transition.proofOutcome !== rev003HiddenViewProofOutcomes.proofPass)
    fail(
      errors,
      `${name}.hiddenTransition.proofOutcome: positive evidence scenarios must be proof_pass`,
    );
  requireTrue(errors, `${name}.hiddenTransition`, transition, [
    "sameReviewRun",
    "captureContinuesWhileHidden",
  ]);
  const events = transition.transitionEvents;
  if (!Array.isArray(events) || events.length < 3) {
    fail(errors, `${name}.hiddenTransition.transitionEvents: at least three events are required`);
    return;
  }
  let previousSequence = 0;
  let sawStart = false;
  let sawHidden = false;
  let sawVisibleAfterHidden = false;
  let hiddenEventCount = 0;
  for (const [index, event] of events.entries()) {
    const label = `${name}.hiddenTransition.transitionEvents[${index}]`;
    if (
      !requireFields(errors, label, event, [
        "sequence",
        "type",
        "visibility",
        "reviewRunId",
        "conversationId",
      ])
    )
      continue;
    if (!Number.isInteger(event.sequence) || event.sequence <= previousSequence)
      fail(errors, `${label}.sequence: must increase monotonically`);
    previousSequence = event.sequence;
    nonEmpty(errors, `${label}.type`, event.type);
    if (!["visible", "hidden"].includes(event.visibility))
      fail(errors, `${label}.visibility: must be visible or hidden`);
    if (event.reviewRunId !== ownership?.reviewRunId)
      fail(errors, `${label}.reviewRunId: must match the owning review run`);
    nonEmpty(errors, `${label}.conversationId`, event.conversationId);
    if (event.type === "capture_started") sawStart = true;
    if (event.visibility === "hidden") {
      sawHidden = true;
      hiddenEventCount += 1;
      if ((event.hiddenState ?? event.type) !== transition.hiddenState)
        fail(errors, `${label}: hidden event must match hiddenState ${transition.hiddenState}`);
      validateFactualConfirmation(label, ownership, transition, event, errors);
    } else if (sawHidden) sawVisibleAfterHidden = true;
  }
  if (!sawStart)
    fail(errors, `${name}.hiddenTransition.transitionEvents: capture_started is required`);
  if (!sawHidden)
    fail(errors, `${name}.hiddenTransition.transitionEvents: hidden transition is required`);
  if (!sawVisibleAfterHidden)
    fail(
      errors,
      `${name}.hiddenTransition.transitionEvents: visible state after hidden is required`,
    );
  if (hiddenEventCount !== 1)
    fail(
      errors,
      `${name}.hiddenTransition.transitionEvents: exactly one factual hidden transition is required`,
    );
  if (transition.conversationSwitchOnly === true) {
    const ids = new Set(events.map((event) => event.conversationId));
    if (ids.size < 2)
      fail(
        errors,
        `${name}.hiddenTransition: conversation switch must observe different conversations`,
      );
  }
}

function validateCheckpoint(name, checkpointName, checkpoint, expectedVisibility, errors) {
  const label = `${name}.checkpoints.${checkpointName}`;
  if (
    !requireFields(errors, label, checkpoint, [
      "sequence",
      "videoOffsetMs",
      "frameMarker",
      "observedVisibility",
      "artifactRefs",
    ])
  )
    return null;
  if (!Number.isInteger(checkpoint.sequence) || checkpoint.sequence < 1)
    fail(errors, `${label}.sequence: must be a positive integer`);
  if (!Number.isFinite(checkpoint.videoOffsetMs) || checkpoint.videoOffsetMs < 0)
    fail(errors, `${label}.videoOffsetMs: must be a non-negative number`);
  if (!Number.isFinite(checkpoint.frameMarker) || checkpoint.frameMarker < 0)
    fail(errors, `${label}.frameMarker: must be a non-negative number`);
  if (checkpoint.observedVisibility !== expectedVisibility)
    fail(errors, `${label}.observedVisibility: must be ${expectedVisibility}`);
  if (!Array.isArray(checkpoint.artifactRefs) || checkpoint.artifactRefs.length === 0)
    fail(errors, `${label}.artifactRefs: must be a non-empty list`);
  else {
    for (const [index, artifactRef] of checkpoint.artifactRefs.entries())
      nonEmpty(errors, `${label}.artifactRefs[${index}]`, artifactRef);
  }
  return checkpoint;
}

function validateCheckpoints(name, checkpoints, evidencePackage, errors) {
  if (
    !requireFields(errors, `${name}.checkpoints`, checkpoints, [
      "beforeHidden",
      "duringHidden",
      "afterHidden",
    ])
  )
    return;
  const before = validateCheckpoint(
    name,
    "beforeHidden",
    checkpoints.beforeHidden,
    "visible",
    errors,
  );
  const during = validateCheckpoint(
    name,
    "duringHidden",
    checkpoints.duringHidden,
    "hidden",
    errors,
  );
  const after = validateCheckpoint(name, "afterHidden", checkpoints.afterHidden, "visible", errors);
  if (!before || !during || !after) return;
  for (const [field, label] of [
    ["sequence", "sequence"],
    ["videoOffsetMs", "videoOffsetMs"],
    ["frameMarker", "frameMarker"],
  ]) {
    if (!(before[field] < during[field] && during[field] < after[field]))
      fail(errors, `${name}.checkpoints: ${label} must increase before/during/after hidden`);
  }
  const durationMs = (evidencePackage?.ffprobeDurationSeconds ?? 0) * 1000;
  if (durationMs <= after.videoOffsetMs)
    fail(
      errors,
      `${name}.evidencePackage.ffprobeDurationSeconds: must cover the after-hidden checkpoint`,
    );
}

function artifact(errors, label, value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail(errors, `${label}: artifact object missing`);
    return;
  }
  nonEmpty(errors, `${label}.artifactRef`, value.artifactRef);
  requireSha256(errors, `${label}.sha256`, value.sha256);
}

function validateEvidencePackage(name, evidencePackage, errors) {
  if (
    !requireFields(errors, `${name}.evidencePackage`, evidencePackage, [
      "video",
      "trace",
      "screenshot",
      "eventLog",
      "manifest",
      "finalizedBeforeRemoval",
      "sha256Verified",
      "ffprobeDurationSeconds",
    ])
  )
    return;
  artifact(errors, `${name}.evidencePackage.video`, evidencePackage.video);
  requireTrue(errors, `${name}.evidencePackage.video`, evidencePackage.video, [
    "finalized",
    "includesHiddenInterval",
    "playableVerified",
  ]);
  artifact(errors, `${name}.evidencePackage.trace`, evidencePackage.trace);
  requireTrue(errors, `${name}.evidencePackage.trace`, evidencePackage.trace, ["sameExecution"]);
  artifact(errors, `${name}.evidencePackage.screenshot`, evidencePackage.screenshot);
  requireTrue(errors, `${name}.evidencePackage.screenshot`, evidencePackage.screenshot, [
    "finalCheckpoint",
  ]);
  artifact(errors, `${name}.evidencePackage.eventLog`, evidencePackage.eventLog);
  requireTrue(errors, `${name}.evidencePackage.eventLog`, evidencePackage.eventLog, [
    "captureTransitionEvents",
  ]);
  artifact(errors, `${name}.evidencePackage.manifest`, evidencePackage.manifest);
  nonEmpty(errors, `${name}.evidencePackage.manifest.runId`, evidencePackage.manifest?.runId);
  nonEmpty(
    errors,
    `${name}.evidencePackage.manifest.attemptId`,
    evidencePackage.manifest?.attemptId,
  );
  requireTrue(errors, `${name}.evidencePackage`, evidencePackage, [
    "finalizedBeforeRemoval",
    "sha256Verified",
  ]);
  if (
    !Number.isFinite(evidencePackage.ffprobeDurationSeconds) ||
    evidencePackage.ffprobeDurationSeconds <= 0
  )
    fail(
      errors,
      `${name}.evidencePackage.ffprobeDurationSeconds: must be a positive measured duration`,
    );
}

function validateStopContract(name, stopContract, errors) {
  if (
    !requireFields(errors, `${name}.stopContract`, stopContract, [
      "closeHostingTabStopsCapture",
      "closeWorkspaceStopsCapture",
      "cancelOrCompleteRunStopsCapture",
      "containerRemovalStopsCapture",
      "hiddenStateAloneStopsCapture",
      "conversationSwitchWithinSameRunStopsCapture",
      "measurementProvenance",
    ])
  )
    return;
  requireTrue(errors, `${name}.stopContract`, stopContract, [
    "closeHostingTabStopsCapture",
    "closeWorkspaceStopsCapture",
    "cancelOrCompleteRunStopsCapture",
    "containerRemovalStopsCapture",
  ]);
  requireFalse(errors, `${name}.stopContract`, stopContract, [
    "hiddenStateAloneStopsCapture",
    "conversationSwitchWithinSameRunStopsCapture",
  ]);
  const provenance = stopContract.measurementProvenance;
  if (
    provenance?.lifecycleTriggerFacts !== "measured_negative_control_matrix_before_scenarios" ||
    provenance?.hiddenContinuationInvariants !==
      "verified_by_required_scenario_matrix_during_execution"
  )
    fail(
      errors,
      `${name}.stopContract.measurementProvenance: lifecycle facts and execution invariants must be explicitly separated`,
    );
}

function validatePositiveFixture(name, fixture, errors) {
  validateOwnership(name, fixture.ownership, errors);
  validateTransition(name, fixture.ownership, fixture.hiddenTransition, errors);
  validateEvidencePackage(name, fixture.evidencePackage, errors);
  validateCheckpoints(name, fixture.checkpoints, fixture.evidencePackage, errors);
  validateStopContract(name, fixture.stopContract, errors);
}

function validateNegativeMatrix(name, fixture, contract, errors) {
  const controls = fixture.negativeControls;
  if (!Array.isArray(controls) || controls.length === 0) {
    fail(errors, `${name}.negativeControls: non-empty matrix required`);
    return;
  }
  const seen = new Set();
  for (const [index, control] of controls.entries()) {
    const label = `${name}.negativeControls[${index}]`;
    if (
      !requireFields(errors, label, control, [
        "reviewRunId",
        "captureSessionId",
        "trigger",
        "captureStopped",
        "ownerStopped",
        "artifactFinalized",
        "mandatoryStop",
        "stopWasCausedByHiddenState",
        "proofOutcome",
      ])
    )
      continue;
    nonEmpty(errors, `${label}.reviewRunId`, control.reviewRunId);
    nonEmpty(errors, `${label}.captureSessionId`, control.captureSessionId);
    nonEmpty(errors, `${label}.trigger`, control.trigger);
    nonEmpty(errors, `${label}.proofOutcome`, control.proofOutcome);
    seen.add(control.trigger);
    requireTrue(errors, label, control, ["captureStopped", "ownerStopped", "mandatoryStop"]);
    requireFalse(errors, label, control, ["stopWasCausedByHiddenState"]);
    if (typeof control.artifactFinalized !== "boolean")
      fail(errors, `${label}.artifactFinalized: must be an explicit boolean`);
    if (control.trigger === "container_removed") {
      if (control.artifactFinalized !== false)
        fail(
          errors,
          `${label}.artifactFinalized: forced container removal cannot claim finalization`,
        );
      if (control.proofOutcome !== "fail_closed_no_hidden_view_proof")
        fail(errors, `${label}.proofOutcome: forced container removal must fail closed`);
    } else {
      if (control.artifactFinalized !== true)
        fail(errors, `${label}.artifactFinalized: controlled owner stops must finalize artifacts`);
      if (control.proofOutcome !== "negative_control_stopped_after_finalization")
        fail(
          errors,
          `${label}.proofOutcome: controlled owner stops must record finalized negative control`,
        );
    }
  }
  for (const trigger of contract.designDecisions?.mandatoryStopConditions ?? []) {
    if (!seen.has(trigger))
      fail(errors, `${name}.negativeControls: missing mandatory trigger ${trigger}`);
  }
}

export function validateRev003HiddenViewFixture(name, fixture, contract, errors = []) {
  if (!fixture || typeof fixture !== "object" || Array.isArray(fixture)) {
    fail(errors, `${name}: fixture object missing`);
    return errors;
  }
  if (fixture.fixtureKind === "positive_hidden_continuity")
    validatePositiveFixture(name, fixture, errors);
  else if (fixture.fixtureKind === "negative_mandatory_stop_matrix")
    validateNegativeMatrix(name, fixture, contract, errors);
  else fail(errors, `${name}.fixtureKind: unknown fixture kind`);
  return errors;
}

export function validateRev003HiddenViewContract(document) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.status !== "production_infrastructure_partial_not_probe_ready")
    fail(
      errors,
      "status must remain production_infrastructure_partial_not_probe_ready in this slice",
    );
  if (
    typeof document?.scope !== "string" ||
    !document.scope.includes("hidden-view probe execution") ||
    !document.scope.includes("hidden-view proof") ||
    !document.scope.includes("product-wide READY") ||
    !document.scope.includes("REV-003 homologation")
  )
    fail(
      errors,
      "scope must explicitly deny hidden-view probe/proof, READY and REV-003 homologation claims",
    );
  validateRev003LinuxX64OwnerScope(document?.platformScope, errors);
  if (document?.designDecisions?.captureOwner !== "review_run_execution")
    fail(errors, "designDecisions.captureOwner must be review_run_execution");
  if (document?.designDecisions?.visualComponentRole !== "consumer_only")
    fail(errors, "designDecisions.visualComponentRole must be consumer_only");
  for (const state of [
    "tab_deselected",
    "panel_suppressed_by_overlay",
    "window_minimized",
    "window_hidden",
    "native_set_visible_false",
    "conversation_switched",
  ]) {
    if (!document?.designDecisions?.hiddenStatesDefinition?.includes(state))
      fail(errors, `designDecisions.hiddenStatesDefinition must include ${state}`);
  }
  for (const trigger of [
    "close_hosting_tab",
    "close_workspace",
    "cancel_review_run",
    "complete_review_run",
    "container_removed",
  ]) {
    if (!document?.designDecisions?.mandatoryStopConditions?.includes(trigger))
      fail(errors, `designDecisions.mandatoryStopConditions must include ${trigger}`);
  }
  for (const state of [
    "tab_deselected",
    "panel_suppressed_by_overlay",
    "window_minimized",
    "window_hidden",
    "native_set_visible_false",
    "conversation_switched",
  ]) {
    if (!document?.designDecisions?.requiredHiddenStates?.includes(state))
      fail(errors, `designDecisions.requiredHiddenStates must include ${state}`);
  }
  if (
    typeof document?.designDecisions?.conversationPolicy !== "string" ||
    !document.designDecisions.conversationPolicy.includes("same ReviewRun")
  )
    fail(
      errors,
      "designDecisions.conversationPolicy must scope continuation to the same ReviewRun",
    );
  for (const key of [
    "captureOwnerIsReviewRunExecutionNeverVisualComponent",
    "visualViewIsConsumerOnly",
    "hiddenStateAloneNeverStopsCapture",
    "conversationSwitchWithinSameReviewRunNeverStopsCapture",
    "mandatoryStopsAreEnforced",
    "beforeDuringAfterCheckpointsAreRequired",
    "frameMarkersAndOffsetsAreMonotonic",
    "transitionEventsAreCorrelatedToSameExecution",
    "hiddenTransitionsRequireIndependentFactualConfirmation",
    "unconfirmedHiddenScenariosNeverValidate",
    "hiddenViewOutcomesAreTripartiteFailClosed",
    "artifactsAreFinalizedHashedAndIndependentlyMeasurable",
    "noReadyOrHomologationClaimFromContract",
  ]) {
    if (document?.integrity?.[key] !== true) fail(errors, `integrity.${key} must remain true`);
  }
  for (const key of ["rev003", "rev004", "rev007", "rev009"]) {
    if (!Array.isArray(document?.composition?.[key]) || document.composition[key].length === 0)
      fail(errors, `composition.${key} must be explicit`);
  }
  const fixtures = Object.entries(document?.fixtures ?? {});
  if (fixtures.length === 0) fail(errors, "at least one structural fixture is required");
  for (const [name, fixture] of fixtures)
    validateRev003HiddenViewFixture(name, fixture, document, errors);
  const positiveStates = new Set(
    fixtures
      .filter(([, fixture]) => fixture.fixtureKind === "positive_hidden_continuity")
      .map(([, fixture]) => fixture.hiddenTransition?.hiddenState),
  );
  for (const state of document?.designDecisions?.requiredHiddenStates ?? []) {
    if (!positiveStates.has(state))
      fail(errors, `fixtures must cover required hidden state ${state}`);
  }
  if (!positiveStates.has("conversation_switched"))
    fail(errors, "fixtures must cover conversation_switched within the same ReviewRun");
  if (!fixtures.some(([, fixture]) => fixture.fixtureKind === "negative_mandatory_stop_matrix"))
    fail(errors, "fixtures must include a mandatory stop negative-control matrix");
  return { valid: errors.length === 0, errors };
}

if (isDirectCliEntrypoint(import.meta.url, "validate-rev003-hidden-view-contract.mjs")) {
  const input = process.argv[2];
  const fixtureInput = process.argv[3];
  if (!input) {
    console.error(
      "usage: node validate-rev003-hidden-view-contract.mjs CONTRACT.json [FIXTURE.json]",
    );
    process.exit(2);
  }
  const contractDocument = JSON.parse(readFileSync(input, "utf8"));
  const result = fixtureInput
    ? (() => {
        const errors = validateRev003HiddenViewFixture(
          fixtureInput,
          JSON.parse(readFileSync(fixtureInput, "utf8")),
          contractDocument,
        );
        return { valid: errors.length === 0, errors };
      })()
    : validateRev003HiddenViewContract(contractDocument);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
