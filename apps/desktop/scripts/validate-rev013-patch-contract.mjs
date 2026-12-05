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

function requireTrue(errors, label, value, fields) {
  for (const field of fields)
    if (value[field] !== true) fail(errors, `${label}.${field}: must remain true`);
}

function requireFalse(errors, label, value, fields) {
  for (const field of fields)
    if (value[field] !== false) fail(errors, `${label}.${field}: must remain false`);
}

export function validateRev013Fixture(name, fixture, contract, errors = []) {
  if (!fixture || typeof fixture !== "object" || Array.isArray(fixture)) {
    fail(errors, `${name}: fixture object missing`);
    return errors;
  }
  const patch = fixture.patch;
  if (!requireFields(errors, `${name}.patch`, patch, contract.entities.patchPreparation.required))
    return errors;
  for (const field of [
    "patchId",
    "baseSnapshotId",
    "baseRevision",
    "validatedResultSha256",
    "writeTarget",
  ])
    nonEmpty(errors, `${name}.patch.${field}`, patch[field]);
  if (!/^[0-9a-f]{64}$/.test(patch.validatedResultSha256))
    fail(errors, `${name}.patch.validatedResultSha256: must be sha256 hex`);
  if (!Array.isArray(patch.findingIds) || patch.findingIds.length === 0)
    fail(errors, `${name}.patch.findingIds: must reference at least one finding`);
  for (const field of ["evidenceBeforeRefs", "evidenceAfterRefs", "fileOperations"]) {
    if (!Array.isArray(patch[field]) || patch[field].length === 0)
      fail(errors, `${name}.patch.${field}: must be a non-empty list`);
  }
  if (patch.writeTarget !== "isolated_copy")
    fail(errors, `${name}.patch.writeTarget: preparation may write only isolated copy`);
  requireFalse(errors, `${name}.patch`, patch, ["originalProjectWritten"]);
  requireTrue(errors, `${name}.patch`, patch, ["testDiffVisible"]);
  const unsupported = (patch.fileOperations ?? []).some(
    (operation) => operation?.supported !== true,
  );

  const precondition = fixture.precondition;
  if (
    requireFields(
      errors,
      `${name}.precondition`,
      precondition,
      contract.entities.applicationPrecondition.required,
    )
  ) {
    requireTrue(errors, `${name}.precondition`, precondition, [
      "diskComparedImmediatelyBeforeApply",
      "buffersComparedImmediatelyBeforeApply",
      "authorizationRespected",
      "threeWayMergeAttempted",
    ]);
    requireFalse(errors, `${name}.precondition`, precondition, [
      "snapshotRestoreUsed",
      "userContentOverwrite",
    ]);
  }

  const outcome = fixture.outcome;
  if (
    requireFields(errors, `${name}.outcome`, outcome, contract.entities.applicationOutcome.required)
  ) {
    if (!contract.entities.applicationOutcome.statuses.includes(outcome.status))
      fail(errors, `${name}.outcome.status: invalid status`);
    if (outcome.finalBytesSha256 !== null && !/^[0-9a-f]{64}$/.test(outcome.finalBytesSha256 ?? ""))
      fail(errors, `${name}.outcome.finalBytesSha256: must be sha256 hex or null`);
    requireFalse(errors, `${name}.outcome`, outcome, [
      "inheritsHistoricalPass",
      "unsupportedOperationApplied",
    ]);
    if (unsupported && outcome.status !== "rejected")
      fail(errors, `${name}.outcome: unsupported operations must be rejected fail-closed`);
    if (
      typeof outcome.finalBytesSha256 === "string" &&
      outcome.finalBytesSha256 !== patch.validatedResultSha256
    ) {
      if (outcome.needsRevalidation !== true || outcome.status !== "needs_revalidation")
        fail(errors, `${name}.outcome: bytes diverging from validated result require revalidation`);
    }
    if (precondition?.conflictDetected === true && outcome.status !== "conflict")
      fail(errors, `${name}.outcome: detected conflict must be exposed as conflict`);
  }

  const journal = fixture.journal;
  if (
    requireFields(errors, `${name}.journal`, journal, contract.entities.journalRecovery.required)
  ) {
    requireTrue(errors, `${name}.journal`, journal, [
      "journalWritten",
      "backupPerFile",
      "realStatePerFileExposed",
    ]);
    requireFalse(errors, `${name}.journal`, journal, ["blindReplay"]);
    for (const field of ["completedOperations", "pendingOperations"]) {
      if (!Array.isArray(journal[field])) fail(errors, `${name}.journal.${field}: must be a list`);
    }
  }

  const integrity = fixture.testIntegrity;
  if (
    requireFields(
      errors,
      `${name}.testIntegrity`,
      integrity,
      contract.entities.testIntegrity.required,
    )
  ) {
    requireTrue(errors, `${name}.testIntegrity`, integrity, [
      "assertionRemovalVisible",
      "baselineUpdateVisible",
      "originalCriterionStillChecked",
    ]);
    requireFalse(errors, `${name}.testIntegrity`, integrity, ["countsAsProofOfFix"]);
  }
  return errors;
}

export function validateRev013PatchContract(document) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.status !== "contract_only_not_implemented")
    fail(errors, "status must remain contract_only_not_implemented in this slice");
  if (typeof document?.scope !== "string" || !document.scope.includes("no production"))
    fail(errors, "scope must explicitly deny production implementation or execution proof");
  for (const key of [
    "reviewWithoutPatchModeNeverWritesOriginal",
    "patchModeWritesOnlyIsolatedCopyBeforeExplicitApplication",
    "patchHasBaseResultFindingsAndBeforeAfterEvidence",
    "diskAndBuffersRecheckedImmediatelyBeforeApplication",
    "concurrentUserContentNeverSilentlyOverwritten",
    "snapshotNeverRestoredWholesale",
    "unsupportedOperationsRejectedFailClosed",
    "journalAndBackupExposeRealStateAfterCrash",
    "bytesDivergingFromValidatedResultRequireRevalidation",
    "testOrBaselineTamperingVisibleAndNotProofOfFix",
  ]) {
    if (document?.integrity?.[key] !== true) fail(errors, `integrity.${key} must remain true`);
  }
  for (const key of ["rev005", "rev008", "rev009", "rev010", "rev011", "rev012"]) {
    if (!Array.isArray(document?.composition?.[key]) || document.composition[key].length === 0)
      fail(errors, `composition.${key} must be explicit`);
  }
  const fixtures = Object.entries(document?.fixtures ?? {});
  if (fixtures.length === 0) fail(errors, "at least one structural fixture is required");
  for (const [name, fixture] of fixtures) validateRev013Fixture(name, fixture, document, errors);
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const input = process.argv[2];
  const fixtureInput = process.argv[3];
  if (!input) {
    console.error("usage: node validate-rev013-patch-contract.mjs CONTRACT.json [PATCH.json]");
    process.exit(2);
  }
  const contractDocument = JSON.parse(readFileSync(input, "utf8"));
  const result = fixtureInput
    ? (() => {
        const errors = validateRev013Fixture(
          fixtureInput,
          JSON.parse(readFileSync(fixtureInput, "utf8")),
          contractDocument,
        );
        return { valid: errors.length === 0, errors };
      })()
    : validateRev013PatchContract(contractDocument);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
