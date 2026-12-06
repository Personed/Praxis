#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { rev003HiddenViewRequiredStates } from "./rev003-hidden-view-required-states.mjs";
import { rev003HiddenViewTransitionControls } from "./rev003-hidden-view-transition-controls.mjs";

export function validateRev003HiddenViewDriverContract(document) {
  const errors = [];
  const fail = (message) => errors.push(message);
  if (document?.schemaVersion !== 1) fail("schemaVersion must be 1");
  if (document?.contractKind !== "rev003-hidden-view-review-run-browser-driver")
    fail("contractKind mismatch");
  if (document?.status !== "design_contract_not_implemented_not_evidence")
    fail("status must remain design/not evidence");
  if (
    document?.platformScope?.decision !==
    "scoped to Linux x64 by owner decision; multiplatform documented out of scope"
  )
    fail("exact owner scope decision required");
  if (document?.platformScope?.multiplatformSupport !== false)
    fail("multiplatformSupport must remain false");
  if (JSON.stringify(document?.requiredStates) !== JSON.stringify(rev003HiddenViewRequiredStates))
    fail("requiredStates must exactly match the six-state matrix");
  for (const state of rev003HiddenViewRequiredStates) {
    const mechanism = document?.stateMechanisms?.[state];
    if (!mechanism?.command || !mechanism?.confirmation)
      fail(`stateMechanisms.${state} requires command and confirmation`);
    if (mechanism?.control !== rev003HiddenViewTransitionControls[state])
      fail(`stateMechanisms.${state}.control must be ${rev003HiddenViewTransitionControls[state]}`);
  }
  const captureConfirmation = document?.captureEventConfirmation;
  if (captureConfirmation?.field !== "factualConfirmation")
    fail("captureEventConfirmation.field must be factualConfirmation");
  for (const field of [
    "mechanism",
    "evidence",
    "independentObservable",
    "confirmed",
    "reviewRunId",
    "captureSessionId",
  ])
    if (!captureConfirmation?.requiredFields?.includes(field))
      fail(`captureEventConfirmation.requiredFields must include ${field}`);
  for (const field of ["observable", "observation"])
    if (!captureConfirmation?.evidenceRequiredFields?.includes(field))
      fail(`captureEventConfirmation.evidenceRequiredFields must include ${field}`);
  for (const key of [
    "mechanismMustMatchScenarioTransitionControl",
    "independentObservableMustBeTrue",
    "confirmedMustBeTrue",
    "identityCorrelationRequired",
    "unconfirmedScenarioNeverValidates",
  ])
    if (captureConfirmation?.[key] !== true)
      fail(`captureEventConfirmation.${key} must remain true`);
  const factual = document?.factualConfirmation;
  for (const key of [
    "required",
    "assumedTransitionsForbidden",
    "unconfirmedScenarioNeverValidates",
    "confirmationMustComeFromIndependentObservable",
  ])
    if (factual?.[key] !== true) fail(`factualConfirmation.${key} must remain true`);
  const failure = document?.failureClassification;
  if (typeof failure?.proof_failed !== "string" || !failure.proof_failed.includes("artifacts"))
    fail("proof_failed definition required");
  if (
    typeof failure?.infrastructure_inconclusive !== "string" ||
    !failure.infrastructure_inconclusive.includes("confirmation")
  )
    fail("infrastructure_inconclusive definition required");
  if (failure?.infrastructureInconclusiveNeverCountsAsProof !== true)
    fail("infra inconclusive must never count as proof");
  if (failure?.infrastructureInconclusiveBreaksConsecutivePassCounting !== true)
    fail("infra inconclusive must break consecutive pass counting");
  for (const key of ["productWideReady", "multiplatformSupport", "rev003Homologated"])
    if (document?.claims?.[key] !== false) fail(`claims.${key} must remain false`);
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = validateRev003HiddenViewDriverContract(
    JSON.parse(readFileSync(process.argv[2], "utf8")),
  );
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
