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

function requireEnum(errors, label, value, allowed) {
  if (!allowed.includes(value)) fail(errors, `${label}: invalid value ${JSON.stringify(value)}`);
}

function nonEmpty(errors, label, value) {
  if (typeof value !== "string" || value.length === 0)
    fail(errors, `${label}: must be a non-empty string`);
}

function validDigest(value) {
  return value === "unmeasured-contract-placeholder" || /^[0-9a-f]{64}$/.test(value ?? "");
}

function validateOperation(errors, name, fixture, contract) {
  const entity = contract.entities.runtimeOperation;
  const operation = fixture.operation;
  if (!requireFields(errors, `${name}.operation`, operation, entity.required)) return null;
  for (const field of entity.immutableIds)
    nonEmpty(errors, `${name}.operation.${field}`, operation[field]);
  for (const field of ["platform", "artifactVersion", "manifestSelected", "checkpointId"])
    nonEmpty(errors, `${name}.operation.${field}`, operation[field]);
  if (!Array.isArray(operation.diagnosticRefs))
    fail(errors, `${name}.operation.diagnosticRefs: must be an array`);
  else
    for (const [index, diagnostic] of operation.diagnosticRefs.entries())
      nonEmpty(errors, `${name}.operation.diagnosticRefs[${index}]`, diagnostic);
  requireEnum(errors, `${name}.operation.state`, operation.state, contract.states);
  requireEnum(errors, `${name}.operation.stage`, operation.stage, contract.stages);
  requireEnum(errors, `${name}.operation.ownership`, operation.ownership, entity.ownershipKinds);
  if (operation.contractRevision !== contract.contractVersion)
    fail(errors, `${name}.operation.contractRevision: does not match contractVersion`);
  if (!validDigest(operation.artifactDigest))
    fail(
      errors,
      `${name}.operation.artifactDigest: must be a sha256 hex digest or explicit unmeasured placeholder`,
    );
  if (!Array.isArray(operation.eventSequence) || operation.eventSequence.length === 0) {
    fail(errors, `${name}.operation.eventSequence: must be a non-empty array`);
  } else {
    const seen = new Set();
    for (const [index, event] of operation.eventSequence.entries()) {
      if (!Number.isSafeInteger(event) || event < 1)
        fail(errors, `${name}.operation.eventSequence[${index}]: must be a positive integer`);
      if (seen.has(event)) fail(errors, `${name}.operation.eventSequence: duplicate event`);
      seen.add(event);
    }
  }
  return operation;
}

function validateEnsureReady(errors, name, fixture, operation) {
  const attempts = Array.isArray(fixture.ensureReadyAttempts) ? fixture.ensureReadyAttempts : [];
  if (!Array.isArray(fixture.ensureReadyAttempts))
    fail(errors, `${name}.ensureReadyAttempts: must be an array`);
  const operationsByRequest = new Map();
  const profiles = new Map();
  let starts = 0;
  for (const [index, attempt] of attempts.entries()) {
    const label = `${name}.ensureReadyAttempts[${index}]`;
    for (const field of ["requestId", "consumerId", "operationId", "outcome"])
      nonEmpty(errors, `${label}.${field}`, attempt?.[field]);
    if (!attempt) continue;
    if (
      operationsByRequest.has(attempt.requestId) &&
      operationsByRequest.get(attempt.requestId) !== attempt.operationId
    )
      fail(errors, `${label}: same requestId resolved a different operationId`);
    operationsByRequest.set(attempt.requestId, attempt.operationId);
    if (attempt.compatibleProfileKey) profiles.set(attempt.requestId, attempt.compatibleProfileKey);
    if (attempt.outcome === "started_single_flight") starts += 1;
    if (
      operation &&
      attempt.operationId !== operation.operationId &&
      attempt.outcome !== "rejected_incompatible"
    )
      fail(errors, `${label}: attempt does not reference the fixture operation`);
  }
  if (starts > 1)
    fail(
      errors,
      `${name}.ensureReadyAttempts: compatible concurrent requests started multiple installers`,
    );
  const distinctProfiles = new Set(profiles.values());
  if (distinctProfiles.size > 1)
    fail(errors, `${name}.ensureReadyAttempts: incompatible profiles shared one operation`);
}

function validateLeases(errors, name, fixture, contract, operation) {
  const entity = contract.entities.consumerLease;
  const leases = Array.isArray(fixture.consumerLeases) ? fixture.consumerLeases : [];
  if (!Array.isArray(fixture.consumerLeases))
    fail(errors, `${name}.consumerLeases: must be an array`);
  const consumerIds = new Set();
  const profiles = new Set();
  for (const [index, lease] of leases.entries()) {
    const label = `${name}.consumerLeases[${index}]`;
    if (!requireFields(errors, label, lease, entity.required)) continue;
    requireEnum(errors, `${label}.state`, lease.state, entity.states);
    if (consumerIds.has(lease.consumerId)) fail(errors, `${label}: duplicate consumer lease`);
    consumerIds.add(lease.consumerId);
    profiles.add(lease.compatibleProfileKey);
    if (operation) {
      if (lease.installationId !== operation.installationId)
        fail(errors, `${label}.installationId: does not match operation`);
      if (lease.operationId !== operation.operationId)
        fail(errors, `${label}.operationId: does not match operation`);
    }
  }
  if (profiles.size > 1)
    fail(errors, `${name}.consumerLeases: incompatible profiles share one installation`);
}

function validateCancellation(errors, name, fixture, contract, operation) {
  const leases = Array.isArray(fixture.consumerLeases) ? fixture.consumerLeases : [];
  const cancelledLeases = leases.filter((lease) =>
    ["cancel_requested", "cancelled"].includes(lease?.state),
  );
  const cancellation = fixture.consumerCancellation;
  if (cancelledLeases.length === 0) {
    if (cancellation !== undefined)
      fail(errors, `${name}.consumerCancellation: cancellation without cancelled consumer lease`);
    return;
  }
  const entity = contract.entities.consumerCancellation;
  if (!requireFields(errors, `${name}.consumerCancellation`, cancellation, entity.required)) return;
  requireEnum(
    errors,
    `${name}.consumerCancellation.outcome`,
    cancellation.outcome,
    entity.outcomes,
  );
  if (!cancelledLeases.some((lease) => lease.consumerId === cancellation.consumerId))
    fail(errors, `${name}.consumerCancellation.consumerId: does not match cancelled lease`);
  if (operation && cancellation.operationId !== operation.operationId)
    fail(errors, `${name}.consumerCancellation.operationId: does not match operation`);
  if (cancellation.cancelIntentPersisted !== true)
    fail(
      errors,
      `${name}.consumerCancellation: cancel intent must persist before cancellation effects`,
    );
  if (cancellation.stopSharedInstallation !== false)
    fail(
      errors,
      `${name}.consumerCancellation: consumer cancellation cannot stop shared installation`,
    );
  if (cancellation.outcome === "confirmed_cancelled" && cancellation.observedCancellation !== true)
    fail(errors, `${name}.consumerCancellation: confirmed cancellation requires observed result`);
  if (
    cancellation.outcome === "outcome_unknown" &&
    cancellation.automaticCleanupReplayAllowed !== false
  )
    fail(
      errors,
      `${name}.consumerCancellation: unknown cancellation cannot replay cleanup automatically`,
    );
}

function validateMutationIntents(errors, name, fixture, contract, operation) {
  const entity = contract.entities.mutationIntent;
  const intents = Array.isArray(fixture.mutationIntents) ? fixture.mutationIntents : [];
  if (!Array.isArray(fixture.mutationIntents))
    fail(errors, `${name}.mutationIntents: must be an array`);
  let hasUncertain = false;
  for (const [index, intent] of intents.entries()) {
    const label = `${name}.mutationIntents[${index}]`;
    if (!requireFields(errors, label, intent, entity.required)) continue;
    requireEnum(errors, `${label}.stage`, intent.stage, contract.stages);
    if (operation && intent.operationId !== operation.operationId)
      fail(errors, `${label}.operationId: does not match operation`);
    if (intent.persistedBeforeDispatch !== true)
      fail(errors, `${label}: mutation intent must persist before dispatch`);
    if (intent.uncertain === true) {
      hasUncertain = true;
      if (intent.automaticReplayAllowed !== false)
        fail(errors, `${label}: uncertain mutation cannot be replayed automatically`);
    }
  }
  if (hasUncertain) {
    if (operation?.state !== "outcome_unknown")
      fail(errors, `${name}: uncertain mutation requires outcome_unknown operation state`);
    if (fixture.reconciliation?.actualStateConsultedBeforeMutation !== true)
      fail(errors, `${name}.reconciliation: actual state must be consulted before mutation`);
    if (fixture.reconciliation?.repeatedUncertainMutation !== false)
      fail(errors, `${name}.reconciliation: uncertain mutation cannot be repeated`);
  }
}

function validateReadiness(errors, name, fixture, contract, operation) {
  const entity = contract.entities.readinessVerification;
  const readiness = fixture.readiness;
  if (!requireFields(errors, `${name}.readiness`, readiness, entity.required)) return;
  if (!readiness.capabilities || typeof readiness.capabilities !== "object")
    fail(errors, `${name}.readiness.capabilities: object missing`);
  for (const field of ["artifactDigest", "imageDigest"]) {
    if (!validDigest(readiness[field]))
      fail(errors, `${name}.readiness.${field}: must be sha256 or explicit unmeasured placeholder`);
  }
  if (operation?.artifactDigest !== readiness.artifactDigest)
    fail(errors, `${name}.readiness.artifactDigest: must match operation artifact pin`);
  if (operation?.state === "ready") {
    if (readiness.capabilityProbesObserved !== true)
      fail(errors, `${name}.readiness: READY requires observed capability probes`);
    if (readiness.endpointResponding !== true)
      fail(errors, `${name}.readiness: READY requires endpoint probe`);
    const capabilities = Object.entries(readiness.capabilities ?? {});
    if (capabilities.length === 0)
      fail(errors, `${name}.readiness.capabilities: no required capabilities declared`);
    for (const [capability, passed] of capabilities)
      if (passed !== true)
        fail(errors, `${name}.readiness.capabilities.${capability}: READY requires true`);
  }
}

function validateCoexistence(errors, name, fixture, operation) {
  const coexistence = fixture.installationCoexistence;
  if (!coexistence || typeof coexistence !== "object") {
    fail(errors, `${name}.installationCoexistence: object missing`);
    return;
  }
  nonEmpty(
    errors,
    `${name}.installationCoexistence.explicitEndpoint`,
    coexistence.explicitEndpoint,
  );
  if (coexistence.mutatesGlobalDockerContext !== false)
    fail(errors, `${name}.installationCoexistence: global Docker context mutation is forbidden`);
  if (coexistence.usesGlobalPrune !== false)
    fail(errors, `${name}.installationCoexistence: global prune is forbidden`);
  if (coexistence.externalInstallationSilentlyUpdated !== false)
    fail(
      errors,
      `${name}.installationCoexistence: external installation cannot be silently updated`,
    );
  if (coexistence.externalInstallationSilentlyStopped !== false)
    fail(
      errors,
      `${name}.installationCoexistence: external installation cannot be silently stopped`,
    );
  if (
    typeof operation?.ownership === "string" &&
    operation.ownership.startsWith("external") &&
    coexistence.ownership !== operation.ownership
  )
    fail(errors, `${name}.installationCoexistence.ownership: does not match operation ownership`);
}

function validateBootstrap(errors, name, fixture, operation) {
  const bootstrap = fixture.bootstrapMethod;
  if (!bootstrap || typeof bootstrap !== "object") {
    fail(errors, `${name}.bootstrapMethod: object missing`);
    return;
  }
  nonEmpty(errors, `${name}.bootstrapMethod.mechanism`, bootstrap.mechanism);
  if (bootstrap.requiresExternalAssistantWindow !== false)
    fail(errors, `${name}.bootstrapMethod: external assistant window is not automatic bootstrap`);
  if (bootstrap.runtimePassIsRuntimeManagerHomologation !== false)
    fail(
      errors,
      `${name}.bootstrapMethod: REV-002 runtime-pass cannot become RuntimeManager homologation`,
    );
  if (operation?.state === "ready" && bootstrap.provenByRev002Harness !== true)
    fail(errors, `${name}.bootstrapMethod: READY requires a REV-002-proven mechanism`);
}

function validateErrors(errors, name, fixture, contract, operation) {
  const entity = contract.entities.errorReport;
  const reports = Array.isArray(fixture.errors) ? fixture.errors : [];
  if (!Array.isArray(fixture.errors)) fail(errors, `${name}.errors: must be an array`);
  for (const [index, report] of reports.entries()) {
    const label = `${name}.errors[${index}]`;
    if (!requireFields(errors, label, report, entity.required)) continue;
    requireEnum(errors, `${label}.stage`, report.stage, contract.stages);
    if (operation && report.operationId !== operation.operationId)
      fail(errors, `${label}.operationId: does not match operation`);
    for (const field of [
      "code",
      "summary",
      "observedCause",
      "impact",
      "userAction",
      "diagnosticId",
    ])
      nonEmpty(errors, `${label}.${field}`, report[field]);
    if (report.sanitized !== true) fail(errors, `${label}: diagnostics must be sanitized`);
    if (report.containsSecrets !== false)
      fail(errors, `${label}: diagnostics cannot contain secrets`);
    if (report.sharesLogsExternallyAutomatically !== false)
      fail(errors, `${label}: automatic external log sharing is forbidden`);
    if (
      !Array.isArray(operation?.diagnosticRefs) ||
      !operation.diagnosticRefs.includes(report.diagnosticId)
    )
      fail(errors, `${label}.diagnosticId: missing from operation diagnosticRefs`);
  }
}

function validateUpdate(errors, name, fixture, contract) {
  const entity = contract.entities.updateCoordination;
  const update = fixture.updateCoordination;
  if (!requireFields(errors, `${name}.updateCoordination`, update, entity.required)) return;
  if (update.binarySwapIsDataRollback !== false)
    fail(errors, `${name}.updateCoordination: binary swap is not data rollback`);
  if (update.updatePending === true) {
    if (update.consumersQuiescedOrPermit !== true)
      fail(errors, `${name}.updateCoordination: update requires quiesced/permissioned consumers`);
    if (update.compatibilityRevalidated !== true)
      fail(errors, `${name}.updateCoordination: update requires compatibility revalidation`);
  }
}

export function validateRev004Fixture(name, fixture, contract, errors = []) {
  if (!fixture || typeof fixture !== "object" || Array.isArray(fixture)) {
    fail(errors, `${name}: fixture object missing`);
    return errors;
  }
  const operation = validateOperation(errors, name, fixture, contract);
  validateEnsureReady(errors, name, fixture, operation);
  validateLeases(errors, name, fixture, contract, operation);
  validateCancellation(errors, name, fixture, contract, operation);
  validateMutationIntents(errors, name, fixture, contract, operation);
  validateReadiness(errors, name, fixture, contract, operation);
  validateCoexistence(errors, name, fixture, operation);
  validateBootstrap(errors, name, fixture, operation);
  validateErrors(errors, name, fixture, contract, operation);
  validateUpdate(errors, name, fixture, contract);
  return errors;
}

export function validateRev004RuntimeContract(document) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.status !== "contract_only_not_implemented")
    fail(errors, "status must remain contract_only_not_implemented in this slice");
  if (typeof document?.scope !== "string" || !document.scope.includes("no production"))
    fail(errors, "scope must explicitly deny production implementation or execution proof");
  for (const key of [
    "sameRequestIdReturnsSameOperation",
    "compatibleConcurrentRequestsShareSingleInstallation",
    "consumerCancellationDoesNotStopOtherConsumers",
    "mutationIntentPersistedBeforeDispatch",
    "uncertainMutationNeverAutomaticallyReplayed",
    "readyRequiresCapabilityProbes",
    "binaryOrEndpointAloneNeverReady",
    "externalInstallationNeverSilentlyUpdatedOrStopped",
    "explicitEndpointOnly",
    "noGlobalDockerContextMutation",
    "noGlobalPrune",
    "noAutomaticExternalLogSharing",
    "automaticBootstrapUsesOnlyRev002ProvenMechanisms",
    "externalAssistantWindowDoesNotProveSilentBootstrap",
    "binarySwapIsNotDataRollback",
  ]) {
    if (document?.integrity?.[key] !== true) fail(errors, `integrity.${key} must remain true`);
  }
  for (const method of [
    "ensureReady",
    "getOperation",
    "readEvents",
    "cancelConsumer",
    "retry",
    "exportDiagnostics",
  ]) {
    if (!document?.operationsApi?.methods?.includes(method))
      fail(errors, `operationsApi missing ${method}`);
  }
  if (document?.operationsApi?.namesArePraxisContractNotExistingKiriCommands !== true)
    fail(errors, "operationsApi must state names are Praxis contract, not existing Kiri commands");
  if (!document?.composition?.rev002?.some((item) => item.includes("runtime-pass is not")))
    fail(errors, "composition.rev002 must prevent runtime-pass homologation promotion");
  const fixtures = Object.entries(document?.fixtures ?? {});
  if (fixtures.length === 0) fail(errors, "at least one structural fixture is required");
  for (const [name, fixture] of fixtures) validateRev004Fixture(name, fixture, document, errors);
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const input = process.argv[2];
  const fixtureInput = process.argv[3];
  if (!input) {
    console.error(
      "usage: node validate-rev004-runtime-contract.mjs CONTRACT.json [OPERATION.json]",
    );
    process.exit(2);
  }
  const contractDocument = JSON.parse(readFileSync(input, "utf8"));
  const result = fixtureInput
    ? (() => {
        const errors = validateRev004Fixture(
          fixtureInput,
          JSON.parse(readFileSync(fixtureInput, "utf8")),
          contractDocument,
        );
        return { valid: errors.length === 0, errors };
      })()
    : validateRev004RuntimeContract(contractDocument);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
