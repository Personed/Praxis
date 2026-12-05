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

function validateFact(errors, name, fixture, contract) {
  const fact = fixture.fact;
  if (!requireFields(errors, `${name}.fact`, fact, contract.entities.runnerFact.required))
    return null;
  for (const field of [
    "factVersion",
    "runId",
    "sessionId",
    "attemptId",
    "commandId",
    "snapshotId",
    "executor",
  ])
    nonEmpty(errors, `${name}.fact.${field}`, fact[field]);
  if (fact.authenticated !== true)
    fail(errors, `${name}.fact.authenticated: facts must be authenticated`);
  if (fact.executor !== "kiri-runner")
    fail(errors, `${name}.fact.executor: only typed Kiri runner facts are eligible`);
  if (fact.startedByEligibleExecutor !== true || fact.endedByEligibleExecutor !== true)
    fail(errors, `${name}.fact: execution must start and end in the eligible executor`);
  if (!contract.results.includes(fact.result)) fail(errors, `${name}.fact.result: invalid result`);
  for (const field of ["testsDiscovered", "testsExecuted", "testsSkipped"]) {
    if (!Number.isSafeInteger(fact[field]) || fact[field] < 0)
      fail(errors, `${name}.fact.${field}: must be a non-negative integer`);
  }
  if (fact.modelTextOnly !== false)
    fail(errors, `${name}.fact.modelTextOnly: model text is not execution`);
  return fact;
}

function validateMediaAndWorkspace(errors, name, fixture) {
  const required = fixture.media?.required ?? [];
  const present = fixture.media?.present ?? [];
  if (!Array.isArray(required) || !Array.isArray(present)) {
    fail(errors, `${name}.media: required/present must be lists`);
    return { complete: false, missing: [] };
  }
  const missing = required.filter((kind) => !present.includes(kind));
  return { complete: missing.length === 0, missing };
}

function validateMapping(errors, name, fixture, contract, fact, media) {
  const mapping = fixture.mapping;
  if (!requireFields(errors, `${name}.mapping`, mapping, contract.entities.qaMapping.required))
    return;
  if (mapping.usesFalseBashLabel !== false || mapping.usesFalseTerminalRunLabel !== false)
    fail(errors, `${name}.mapping: Kiri facts cannot use false bash/terminal_run labels`);
  if (mapping.totalsPreserved !== true)
    fail(errors, `${name}.mapping.totalsPreserved: must remain true`);
  if (mapping.paginationOrExportAvailable !== true)
    fail(errors, `${name}.mapping.paginationOrExportAvailable: must remain true`);
  for (const pair of [
    ["projectionEventCount", "ledgerEventCount"],
    ["projectionArtifactRefCount", "ledgerArtifactRefCount"],
  ]) {
    if (
      !Number.isSafeInteger(mapping[pair[0]]) ||
      !Number.isSafeInteger(mapping[pair[1]]) ||
      mapping[pair[0]] > mapping[pair[1]]
    )
      fail(errors, `${name}.mapping.${pair[0]}: projection cannot exceed integral ledger count`);
  }
  if (!fact) return;
  if (fact.testsExecuted === 0) {
    if (
      mapping.accepted !== false ||
      mapping.rejectionReason !== "zero_tests" ||
      mapping.verdict !== "not_validated"
    )
      fail(errors, `${name}.mapping: zero tests cannot satisfy required validation`);
  }
  if (fact.modelTextOnly === true && mapping.accepted === true)
    fail(errors, `${name}.mapping: model text cannot approve validation`);
  const workspace = fixture.workspace;
  if (
    workspace?.bytesDiverged === true ||
    workspace?.testedRevision !== workspace?.currentRevision
  ) {
    if (mapping.workspaceValidity !== "invalid_for_current_workspace")
      fail(
        errors,
        `${name}.mapping.workspaceValidity: divergent bytes cannot remain current-valid`,
      );
    if (mapping.deliveryAcceptance !== "historical_only_not_current")
      fail(errors, `${name}.mapping.deliveryAcceptance: divergent workspace is historical-only`);
  } else if (mapping.workspaceValidity !== "valid_for_current_workspace") {
    fail(
      errors,
      `${name}.mapping.workspaceValidity: unchanged tested bytes must remain current-valid`,
    );
  }
  if (!media.complete) {
    if (mapping.evidenceCompleteness !== "incomplete")
      fail(
        errors,
        `${name}.mapping.evidenceCompleteness: missing required media must be incomplete`,
      );
    if (mapping.deliveryAcceptance === "fully_accepted")
      fail(
        errors,
        `${name}.mapping.deliveryAcceptance: incomplete evidence cannot be fully accepted`,
      );
    if (fact.result === "passed" && mapping.verdict !== "passed")
      fail(errors, `${name}.mapping.verdict: missing media cannot invent a test failure`);
  } else if (mapping.evidenceCompleteness !== "complete") {
    fail(
      errors,
      `${name}.mapping.evidenceCompleteness: all required media present must be complete`,
    );
  }
  if (
    mapping.deliveryAcceptance === "fully_accepted" &&
    (!media.complete ||
      mapping.workspaceValidity !== "valid_for_current_workspace" ||
      mapping.accepted !== true)
  )
    fail(
      errors,
      `${name}.mapping.deliveryAcceptance: full acceptance requires valid current workspace and complete evidence`,
    );
}

export function validateRev010Fixture(name, fixture, contract, errors = []) {
  if (!fixture || typeof fixture !== "object" || Array.isArray(fixture)) {
    fail(errors, `${name}: fixture object missing`);
    return errors;
  }
  const fact = validateFact(errors, name, fixture, contract);
  const media = validateMediaAndWorkspace(errors, name, fixture);
  validateMapping(errors, name, fixture, contract, fact, media);
  if (
    !requireFields(
      errors,
      `${name}.tamper`,
      fixture.tamper,
      contract.entities.tamperObservation.required,
    )
  )
    return errors;
  if (fixture.tamper.countsAsProofOfFix !== false)
    fail(errors, `${name}.tamper: assertion/test/baseline tampering cannot count as proof of fix`);
  return errors;
}

export function validateRev010QaAdapterContract(document) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.status !== "contract_only_not_implemented")
    fail(errors, "status must remain contract_only_not_implemented in this slice");
  if (typeof document?.scope !== "string" || !document.scope.includes("no production"))
    fail(errors, "scope must explicitly deny production implementation or execution proof");
  for (const key of [
    "typedVersionedAuthenticatedFactsOnly",
    "incompatibleIdsOrIneligibleExecutorRejected",
    "kiriFactsNeverMappedAsBashOrTerminalRun",
    "zeroTestsSkippedOnlyRetriesModelTextAndIncompatibleEventsNeverApprove",
    "mediaCompletenessSeparateFromTestVerdict",
    "missingRequiredMediaBlocksFullDeliveryWithoutInventingAssertionFailure",
    "historicalPassDoesNotTransferToNewWorkspaceBytes",
    "compactProjectionNeverTruncatesIntegralLedgerCounts",
    "testOrBaselineTamperingVisibleAndNotProofOfFix",
    "requiredCheckAndToolAuthorizationRemainDistinct",
  ]) {
    if (document?.integrity?.[key] !== true) fail(errors, `integrity.${key} must remain true`);
  }
  for (const key of ["rev008", "rev009"]) {
    if (!Array.isArray(document?.composition?.[key]) || document.composition[key].length === 0)
      fail(errors, `composition.${key} must be explicit`);
  }
  const fixtures = Object.entries(document?.fixtures ?? {});
  if (fixtures.length === 0) fail(errors, "at least one structural fixture is required");
  for (const [name, fixture] of fixtures) validateRev010Fixture(name, fixture, document, errors);
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const input = process.argv[2];
  const fixtureInput = process.argv[3];
  if (!input) {
    console.error("usage: node validate-rev010-qa-adapter-contract.mjs CONTRACT.json [FACT.json]");
    process.exit(2);
  }
  const contractDocument = JSON.parse(readFileSync(input, "utf8"));
  const result = fixtureInput
    ? (() => {
        const errors = validateRev010Fixture(
          fixtureInput,
          JSON.parse(readFileSync(fixtureInput, "utf8")),
          contractDocument,
        );
        return { valid: errors.length === 0, errors };
      })()
    : validateRev010QaAdapterContract(contractDocument);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
