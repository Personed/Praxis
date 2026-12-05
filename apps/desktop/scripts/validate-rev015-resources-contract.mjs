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

function validateResources(errors, name, fixture, contract) {
  const entity = contract.entities.reviewResource;
  const resources = Array.isArray(fixture.resources) ? fixture.resources : [];
  if (!Array.isArray(fixture.resources) || resources.length === 0)
    fail(errors, `${name}.resources: must be a non-empty array`);
  const ids = new Set();
  const exclusiveWork = new Map();
  for (const [index, resource] of resources.entries()) {
    const label = `${name}.resources[${index}]`;
    if (!requireFields(errors, label, resource, entity.required)) continue;
    for (const field of ["resourceId", "reviewRunId", "attemptId", "installationId"])
      nonEmpty(errors, `${label}.${field}`, resource[field]);
    requireEnum(errors, `${label}.kind`, resource.kind, contract.resourceKinds);
    requireEnum(errors, `${label}.state`, resource.state, contract.resourceStates);
    requireEnum(errors, `${label}.ownership`, resource.ownership, contract.ownershipKinds);
    if (!Number.isSafeInteger(resource.generation) || resource.generation < 1)
      fail(errors, `${label}.generation: must be a positive integer`);
    if (ids.has(resource.resourceId)) fail(errors, `${label}: duplicate resourceId`);
    ids.add(resource.resourceId);
    if (!resource.labels || typeof resource.labels !== "object" || Array.isArray(resource.labels))
      fail(errors, `${label}.labels: object missing`);
    else if (resource.ownership === "owned") {
      if (resource.labels["praxis.reviewRunId"] !== resource.reviewRunId)
        fail(errors, `${label}.labels: missing/mismatched reviewRunId ownership label`);
      if (resource.labels["praxis.installationId"] !== resource.installationId)
        fail(errors, `${label}.labels: missing/mismatched installationId ownership label`);
    }
    if (["volume", "browser_profile"].includes(resource.kind) && resource.ownership === "owned") {
      if (resource.exclusiveToRun !== true)
        fail(errors, `${label}: work volume/browser profile must be exclusive to its review`);
      const key = `${resource.kind}:${resource.resourceId}`;
      if (exclusiveWork.has(key) && exclusiveWork.get(key) !== resource.reviewRunId)
        fail(errors, `${label}: work resource shared between reviews`);
      exclusiveWork.set(key, resource.reviewRunId);
    }
    if (resource.ownership !== "owned" && resource.cleanupEligible === true)
      fail(errors, `${label}: shared/external resource cannot be cleanup eligible`);
    if (
      fixture.cancellation &&
      resource.ownership !== "owned" &&
      ["stopped", "removed"].includes(resource.state)
    )
      fail(errors, `${label}: cancellation cannot stop/remove shared or external resources`);
  }
  return new Map(resources.filter(Boolean).map((resource) => [resource.resourceId, resource]));
}

function validateQuotas(errors, name, fixture, contract) {
  const entity = contract.entities.quotaDecision;
  const quotas = Array.isArray(fixture.quotas) ? fixture.quotas : [];
  if (!Array.isArray(fixture.quotas) || quotas.length === 0)
    fail(errors, `${name}.quotas: must be a non-empty array`);
  for (const [index, quota] of quotas.entries()) {
    const label = `${name}.quotas[${index}]`;
    if (!requireFields(errors, label, quota, entity.required)) continue;
    requireEnum(errors, `${label}.dimension`, quota.dimension, entity.dimensions);
    requireEnum(errors, `${label}.enforcement`, quota.enforcement, entity.enforcementKinds);
    nonEmpty(errors, `${label}.scope`, quota.scope);
    if (!Number.isFinite(quota.limit) || quota.limit <= 0)
      fail(errors, `${label}.limit: must be positive`);
    if (!Number.isFinite(quota.observed) || quota.observed < 0)
      fail(errors, `${label}.observed: must be non-negative`);
    if (quota.exceeded === true) {
      nonEmpty(errors, `${label}.impact`, quota.impact);
      if (quota.impact === "none")
        fail(errors, `${label}.impact: exceeded quota must identify impact`);
      if (quota.reportReservePreserved !== true)
        fail(errors, `${label}: quota exceeded must preserve minimum report/index capacity`);
    }
    if (quota.globalCleanupTriggered !== false)
      fail(errors, `${label}: quota handling cannot trigger global cleanup`);
  }
  for (const dimension of entity.dimensions) {
    if (!quotas.some((quota) => quota?.dimension === dimension))
      fail(errors, `${name}.quotas: missing ${dimension} quota dimension`);
  }
}

function validateCancellation(errors, name, fixture, contract) {
  const entity = contract.entities.cancellationSequence;
  const cancellation = fixture.cancellation;
  if (!requireFields(errors, `${name}.cancellation`, cancellation, entity.required)) return;
  nonEmpty(errors, `${name}.cancellation.reviewRunId`, cancellation.reviewRunId);
  nonEmpty(errors, `${name}.cancellation.attemptId`, cancellation.attemptId);
  if (cancellation.intentPersistedBeforeMutation !== true)
    fail(errors, `${name}.cancellation: cancel intent must persist before mutation`);
  if (cancellation.newActionsBlocked !== true)
    fail(errors, `${name}.cancellation: new actions must be blocked after cancellation intent`);
  if (cancellation.cooperativeStopRequested !== true)
    fail(
      errors,
      `${name}.cancellation: cooperative stop must be requested before forced termination`,
    );
  if (
    !Number.isSafeInteger(cancellation.evidenceFinalizationDeadlineMs) ||
    cancellation.evidenceFinalizationDeadlineMs < 1
  )
    fail(errors, `${name}.cancellation.evidenceFinalizationDeadlineMs: must be a positive integer`);
  if (cancellation.timeoutAloneProvesTermination !== false)
    fail(errors, `${name}.cancellation: timeout alone never proves termination`);
  if (cancellation.uncertainResultAutomaticallyRetried !== false)
    fail(errors, `${name}.cancellation: uncertain result cannot be retried automatically`);
}

function validateEvidence(errors, name, fixture, contract, resourcesById) {
  const entity = contract.entities.evidenceExport;
  const exports = Array.isArray(fixture.evidenceExports) ? fixture.evidenceExports : [];
  if (!Array.isArray(fixture.evidenceExports) || exports.length === 0)
    fail(errors, `${name}.evidenceExports: must be a non-empty array`);
  for (const [index, item] of exports.entries()) {
    const label = `${name}.evidenceExports[${index}]`;
    if (!requireFields(errors, label, item, entity.required)) continue;
    requireEnum(errors, `${label}.state`, item.state, entity.states);
    requireEnum(errors, `${label}.completeness`, item.completeness, entity.completeness);
    nonEmpty(errors, `${label}.artifactId`, item.artifactId);
    if (!resourcesById.has(item.sourceResourceId))
      fail(errors, `${label}.sourceResourceId: source resource missing`);
    if (item.state === "imported" && item.importedBeforeResourceRemoval !== true)
      fail(errors, `${label}: evidence must be imported before source resource removal`);
    if (item.completeness !== "complete" && item.acceptedAsCompleteDelivery === true)
      fail(errors, `${label}: incomplete evidence cannot be accepted as complete delivery`);
    if (
      item.acceptedAsCompleteDelivery === true &&
      (item.state !== "imported" || item.completeness !== "complete")
    )
      fail(errors, `${label}: complete delivery requires imported complete evidence`);
    if (
      ["truncated", "missing", "uncertain"].includes(item.completeness) &&
      item.lossOrIncompleteRecorded !== true
    )
      fail(errors, `${label}: loss/incompleteness must be recorded`);
  }
}

function validateReconciliation(errors, name, fixture, contract, resourcesById) {
  const entity = contract.entities.orphanReconciliation;
  const reconciliation = fixture.orphanReconciliation;
  if (!requireFields(errors, `${name}.orphanReconciliation`, reconciliation, entity.required))
    return;
  if (reconciliation.actualStateConsulted !== true)
    fail(errors, `${name}.orphanReconciliation: actual state must be consulted`);
  if (reconciliation.ownershipLabelsVerified !== true)
    fail(errors, `${name}.orphanReconciliation: ownership labels must be verified`);
  if (reconciliation.foreignResourcesRemoved !== false)
    fail(errors, `${name}.orphanReconciliation: foreign resources cannot be removed`);
  if (reconciliation.blindLockDeletion !== false)
    fail(errors, `${name}.orphanReconciliation: blind lock deletion is forbidden`);
  if (reconciliation.uncertainMutationReplayed !== false)
    fail(errors, `${name}.orphanReconciliation: uncertain mutation cannot be replayed`);
  if (reconciliation.uncertainLockRetained === true) {
    const uncertain = [...resourcesById.values()].some((resource) =>
      ["uncertain", "orphaned"].includes(resource.state),
    );
    if (!uncertain)
      fail(
        errors,
        `${name}.orphanReconciliation: retained uncertain lock requires uncertain/orphaned resource`,
      );
  }
}

function validateCleanup(errors, name, fixture, contract, resourcesById) {
  const entity = contract.entities.cleanupDecision;
  const decisions = Array.isArray(fixture.cleanupDecisions) ? fixture.cleanupDecisions : [];
  if (!Array.isArray(fixture.cleanupDecisions) || decisions.length === 0)
    fail(errors, `${name}.cleanupDecisions: must be a non-empty array`);
  for (const [index, decision] of decisions.entries()) {
    const label = `${name}.cleanupDecisions[${index}]`;
    if (!requireFields(errors, label, decision, entity.required)) continue;
    const resource = resourcesById.get(decision.resourceId);
    if (!resource) fail(errors, `${label}.resourceId: resource missing`);
    if (decision.usesGlobalPrune !== false) fail(errors, `${label}: global prune is forbidden`);
    if (decision.stopsDaemon !== false) fail(errors, `${label}: daemon stop is forbidden`);
    if (decision.remove === true) {
      if (decision.ownershipConfirmed !== true)
        fail(errors, `${label}: removal requires confirmed ownership`);
      if (decision.leaseActive !== false)
        fail(errors, `${label}: removal forbidden while lease is active`);
      if (decision.retainedArtifact !== false)
        fail(errors, `${label}: removal forbidden for retained artifact resource`);
      if (decision.publishedOrPinnedArtifact !== false)
        fail(errors, `${label}: removal forbidden for published/pinned artifact resource`);
      if (resource?.ownership !== "owned")
        fail(errors, `${label}: only owned resources can be removed`);
      if (resource?.cleanupEligible !== true)
        fail(errors, `${label}: resource is not cleanup eligible`);
      const exportsFromResource = Array.isArray(fixture.evidenceExports)
        ? fixture.evidenceExports.filter((item) => item?.sourceResourceId === decision.resourceId)
        : [];
      for (const item of exportsFromResource) {
        if (item.state !== "imported" || item.importedBeforeResourceRemoval !== true)
          fail(
            errors,
            `${label}: source resource cannot be removed before durable evidence import`,
          );
      }
    }
  }
}

export function validateRev015Fixture(name, fixture, contract, errors = []) {
  if (!fixture || typeof fixture !== "object" || Array.isArray(fixture)) {
    fail(errors, `${name}: fixture object missing`);
    return errors;
  }
  const resourcesById = validateResources(errors, name, fixture, contract);
  validateQuotas(errors, name, fixture, contract);
  validateCancellation(errors, name, fixture, contract);
  validateEvidence(errors, name, fixture, contract, resourcesById);
  validateReconciliation(errors, name, fixture, contract, resourcesById);
  validateCleanup(errors, name, fixture, contract, resourcesById);
  return errors;
}

export function validateRev015ResourcesContract(document) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.status !== "contract_only_not_implemented")
    fail(errors, "status must remain contract_only_not_implemented in this slice");
  if (typeof document?.scope !== "string" || !document.scope.includes("no production"))
    fail(errors, "scope must explicitly deny production implementation or execution proof");
  for (const key of [
    "noSharedWorkVolumeBrowserProfileOrContextBetweenReviews",
    "cancelOneReviewPreservesOtherReviewAndSharedEngine",
    "timeoutAloneNeverProvesTermination",
    "evidenceImportedBeforeResourceRemoval",
    "incompleteExportNeverAcceptedAsCompleteDelivery",
    "uncertainStateRetainsBarrierAndLock",
    "onlyConfirmedOwnedResourcesAreRemoved",
    "noGlobalPruneOrDaemonStop",
    "quotaImpactPreservesAvailableResults",
    "uncertainMutationNeverAutomaticallyReplayed",
  ]) {
    if (document?.integrity?.[key] !== true) fail(errors, `integrity.${key} must remain true`);
  }
  for (const key of ["rev004", "rev007", "rev009", "rev012"]) {
    if (!Array.isArray(document?.composition?.[key]) || document.composition[key].length === 0)
      fail(errors, `composition.${key} must be explicit`);
  }
  const fixtures = Object.entries(document?.fixtures ?? {});
  if (fixtures.length === 0) fail(errors, "at least one structural fixture is required");
  for (const [name, fixture] of fixtures) validateRev015Fixture(name, fixture, document, errors);
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const input = process.argv[2];
  const fixtureInput = process.argv[3];
  if (!input) {
    console.error(
      "usage: node validate-rev015-resources-contract.mjs CONTRACT.json [RESOURCES.json]",
    );
    process.exit(2);
  }
  const contractDocument = JSON.parse(readFileSync(input, "utf8"));
  const result = fixtureInput
    ? (() => {
        const errors = validateRev015Fixture(
          fixtureInput,
          JSON.parse(readFileSync(fixtureInput, "utf8")),
          contractDocument,
        );
        return { valid: errors.length === 0, errors };
      })()
    : validateRev015ResourcesContract(contractDocument);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
