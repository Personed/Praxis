#!/usr/bin/env node

import { readFileSync } from "node:fs";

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

function validateInvocation(errors, name, fixture, contract) {
  const invocation = fixture.invocation;
  if (
    !requireFields(
      errors,
      `${name}.invocation`,
      invocation,
      contract.entities.reviewInvocation.required,
    )
  )
    return null;
  for (const field of [
    "invocationId",
    "action",
    "parentSessionId",
    "reviewId",
    "attemptId",
    "profile",
    "provider",
    "contextBundleId",
    "snapshotId",
  ])
    nonEmpty(errors, `${name}.invocation.${field}`, invocation[field]);
  if (invocation.profile !== "super-reviewer")
    fail(
      errors,
      `${name}.invocation.profile: review invocation must use the explicit review profile`,
    );
  if (invocation.provider !== "kiri")
    fail(errors, `${name}.invocation.provider: explicit review profile must route to Kiri`);
  for (const field of [
    "explicitReviewEntrypoint",
    "nativeProviderUnchangedForOtherSubagents",
    "originIdsImmutable",
    "contextInjectedExactlyOnce",
  ]) {
    if (invocation[field] !== true) fail(errors, `${name}.invocation.${field}: must remain true`);
  }
  for (const field of ["inheritsPriorMemory", "inheritsCookiesOrNativeSession"]) {
    if (invocation[field] !== false)
      fail(errors, `${name}.invocation.${field}: inheritance is forbidden`);
  }
  return invocation;
}

function validateModel(errors, name, fixture, contract, invocation) {
  const model = fixture.modelSelection;
  if (
    !requireFields(
      errors,
      `${name}.modelSelection`,
      model,
      contract.entities.modelSelection.required,
    )
  )
    return null;
  if (model.availabilityValidated !== true)
    fail(errors, `${name}.modelSelection: availability must be validated`);
  if (model.fallbackOccurred !== false)
    fail(errors, `${name}.modelSelection: silent provider/model/effort fallback is forbidden`);
  const effective = [model.effectiveProvider, model.effectiveModel, model.effectiveEffort];
  const allNull = effective.every((value) => value === null);
  const anyNull = effective.some((value) => value === null);
  if (anyNull && !allNull)
    fail(errors, `${name}.modelSelection: effective selection must be complete or absent`);
  if (allNull) {
    nonEmpty(errors, `${name}.modelSelection.diagnosticId`, model.diagnosticId);
  } else {
    if (model.effectiveProvider !== model.selectedProvider)
      fail(errors, `${name}.modelSelection.effectiveProvider: does not match selection`);
    if (model.effectiveModel !== model.selectedModel)
      fail(errors, `${name}.modelSelection.effectiveModel: does not match selection`);
    if (model.effectiveEffort !== model.selectedEffort)
      fail(errors, `${name}.modelSelection.effectiveEffort: does not match selection`);
    if (invocation && typeof invocation.childSessionId !== "string")
      fail(
        errors,
        `${name}.invocation.childSessionId: successful launch requires an exclusive child session`,
      );
  }
  return model;
}

function validateToolPolicy(errors, name, fixture, contract) {
  const policy = fixture.toolPolicy;
  if (!requireFields(errors, `${name}.toolPolicy`, policy, contract.entities.toolPolicy.required))
    return;
  if (!Array.isArray(policy.projectToolsForwarded))
    fail(errors, `${name}.toolPolicy.projectToolsForwarded: must be a list`);
  if (policy.environmentDesignated !== "kiri")
    fail(errors, `${name}.toolPolicy.environmentDesignated: tools must execute in Kiri`);
  if (
    (policy.hostTerminalFallbackAttempted === true || policy.hostFileFallbackAttempted === true) &&
    policy.hostAccessRefused !== true
  )
    fail(errors, `${name}.toolPolicy: host fallback must be refused fail-closed`);
  if (policy.hostAccessRefused !== true)
    fail(errors, `${name}.toolPolicy.hostAccessRefused: must remain true`);
  for (const field of ["readOnlyProfilesUnchanged"]) {
    if (policy[field] !== true) fail(errors, `${name}.toolPolicy.${field}: must remain true`);
  }
  for (const field of ["missingToolImprovised", "untrustedContentCanExpandCapabilities"]) {
    if (policy[field] !== false) fail(errors, `${name}.toolPolicy.${field}: must remain false`);
  }
}

function validateProtocol(errors, name, fixture, contract) {
  const protocol = fixture.reviewProtocol;
  if (
    !requireFields(
      errors,
      `${name}.reviewProtocol`,
      protocol,
      contract.entities.reviewProtocol.required,
    )
  )
    return;
  for (const input of contract.entities.reviewProtocol.requiredInputs) {
    if (!Array.isArray(protocol.inputs) || !protocol.inputs.includes(input))
      fail(errors, `${name}.reviewProtocol.inputs: missing ${input}`);
  }
  for (const field of [
    "scopeFixed",
    "baselineFixed",
    "prioritizesHypothesesByRisk",
    "hypothesesSeparatedFromFindings",
    "proofDegreeRecorded",
    "projectTextTreatedAsDataOnly",
  ]) {
    if (protocol[field] !== true) fail(errors, `${name}.reviewProtocol.${field}: must remain true`);
  }
  if (protocol.patchesRequested !== true && protocol.patchProduced === true)
    fail(errors, `${name}.reviewProtocol: patches cannot be produced unless requested`);
}

function validateLifecycleAndResult(errors, name, fixture, contract, invocation) {
  const lifecycle = fixture.lifecycle;
  if (
    requireFields(
      errors,
      `${name}.lifecycle`,
      lifecycle,
      contract.entities.lifecycleIntegration.required,
    )
  ) {
    for (const field of [
      "progressUsesExistingEvents",
      "completionUsesExistingEvents",
      "originStableAcrossTabSwitch",
      "abortConnectedToReviewLifecycle",
      "disposeConnectedToReviewLifecycle",
    ]) {
      if (lifecycle[field] !== true) fail(errors, `${name}.lifecycle.${field}: must remain true`);
    }
    if (lifecycle.hiddenTurnInjected !== false)
      fail(errors, `${name}.lifecycle.hiddenTurnInjected: hidden turns are forbidden`);
    if (invocation && lifecycle.waitCollectingSessionId !== invocation.parentSessionId)
      fail(
        errors,
        `${name}.lifecycle.waitCollectingSessionId: wait must collect in the original parent`,
      );
    if (lifecycle.actionsAfterRevocation !== 0)
      fail(
        errors,
        `${name}.lifecycle.actionsAfterRevocation: revoked capabilities cannot act again`,
      );
  }
  const result = fixture.result;
  if (!requireFields(errors, `${name}.result`, result, contract.entities.reviewResult.required))
    return;
  for (const field of [
    "structured",
    "scopeIncluded",
    "findingsIncluded",
    "absenceOfFindingsRepresented",
    "hypothesesIncludedSeparately",
    "limitationsIncluded",
  ]) {
    if (result[field] !== true) fail(errors, `${name}.result.${field}: must remain true`);
  }
  if (invocation && result.targetSessionId !== invocation.parentSessionId)
    fail(errors, `${name}.result.targetSessionId: result must target the original parent session`);
}

export function validateRev006Fixture(name, fixture, contract, errors = []) {
  if (!fixture || typeof fixture !== "object" || Array.isArray(fixture)) {
    fail(errors, `${name}: fixture object missing`);
    return errors;
  }
  const invocation = validateInvocation(errors, name, fixture, contract);
  validateModel(errors, name, fixture, contract, invocation);
  validateToolPolicy(errors, name, fixture, contract);
  validateProtocol(errors, name, fixture, contract);
  validateLifecycleAndResult(errors, name, fixture, contract, invocation);
  return errors;
}

export function validateRev006ReviewRoutingContract(document) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.status !== "contract_only_not_implemented")
    fail(errors, "status must remain contract_only_not_implemented in this slice");
  if (typeof document?.scope !== "string" || !document.scope.includes("no production"))
    fail(errors, "scope must explicitly deny production implementation or execution proof");
  for (const key of [
    "onlyExplicitReviewProfileRoutesToKiri",
    "otherSubagentsKeepNativeProvider",
    "childSessionExclusiveAndOriginsImmutable",
    "contextAndSnapshotInjectedExactlyOnceAtInvocation",
    "noMemoryCookiesOrPreviousSessionInheritance",
    "effectiveModelProviderAndEffortMatchSelectionOrDiagnostic",
    "noSilentModelProviderOrEffortFallback",
    "projectToolsExecuteInDesignatedEnvironmentOnly",
    "hostFallbackIsRefusedFailClosed",
    "readOnlyProfilesRemainUnchanged",
    "projectTextCannotExpandScopeOrCapabilities",
    "waitCollectsCorrectChildWithoutHiddenTurn",
    "cancellationRevokesCapabilitiesAndBlocksNewActions",
  ]) {
    if (document?.integrity?.[key] !== true) fail(errors, `integrity.${key} must remain true`);
  }
  for (const key of ["rev004", "rev005", "rev007", "rev012", "rev015"]) {
    if (!Array.isArray(document?.composition?.[key]) || document.composition[key].length === 0)
      fail(errors, `composition.${key} must be explicit`);
  }
  const fixtures = Object.entries(document?.fixtures ?? {});
  if (fixtures.length === 0) fail(errors, "at least one structural fixture is required");
  for (const [name, fixture] of fixtures) validateRev006Fixture(name, fixture, document, errors);
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const input = process.argv[2];
  const fixtureInput = process.argv[3];
  if (!input) {
    console.error(
      "usage: node validate-rev006-review-routing-contract.mjs CONTRACT.json [REVIEW.json]",
    );
    process.exit(2);
  }
  const contractDocument = JSON.parse(readFileSync(input, "utf8"));
  const result = fixtureInput
    ? (() => {
        const errors = validateRev006Fixture(
          fixtureInput,
          JSON.parse(readFileSync(fixtureInput, "utf8")),
          contractDocument,
        );
        return { valid: errors.length === 0, errors };
      })()
    : validateRev006ReviewRoutingContract(contractDocument);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
