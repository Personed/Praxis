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

export function validateRev011Fixture(name, fixture, contract, errors = []) {
  if (!fixture || typeof fixture !== "object" || Array.isArray(fixture)) {
    fail(errors, `${name}: fixture object missing`);
    return errors;
  }
  const card = fixture.card;
  if (requireFields(errors, `${name}.card`, card, contract.entities.reviewCard.required)) {
    for (const field of [
      "reviewId",
      "originSessionId",
      "displayedSessionId",
      "scope",
      "testedSnapshotId",
      "proofDegree",
    ])
      nonEmpty(errors, `${name}.card.${field}`, card[field]);
    if (card.displayedSessionId !== card.originSessionId)
      fail(errors, `${name}.card.displayedSessionId: card must remain in original session`);
    requireTrue(errors, `${name}.card`, card, ["usesPraxisTokens", "noFindingsAllowed"]);
    requireFalse(errors, `${name}.card`, card, [
      "secondChatOwnerIntroduced",
      "sampleDataPresentedAsEvidence",
      "hiddenTurnInjected",
    ]);
    if (!Array.isArray(card.findings)) fail(errors, `${name}.card.findings: must be a list`);
    for (const key of ["renderer", "services", "tauriNative"]) {
      if (!(key in (card.coverage ?? {}))) fail(errors, `${name}.card.coverage.${key}: missing`);
    }
    if (card.coverage?.snapshotId !== card.testedSnapshotId)
      fail(errors, `${name}.card.coverage.snapshotId: must identify tested snapshot`);
  }
  const navigation = fixture.navigation;
  if (
    requireFields(
      errors,
      `${name}.navigation`,
      navigation,
      contract.entities.testNavigation.required,
    )
  ) {
    for (const field of ["testsTotal", "attemptsTotal"]) {
      if (!Number.isSafeInteger(navigation[field]) || navigation[field] < 0)
        fail(errors, `${name}.navigation.${field}: must be a non-negative integer`);
    }
    requireTrue(errors, `${name}.navigation`, navigation, [
      "allTestsAccessible",
      "allAttemptsAccessible",
      "paginated",
      "fullReportAvailable",
    ]);
    requireFalse(errors, `${name}.navigation`, navigation, ["silentTruncation"]);
  }
  const evidence = fixture.evidence;
  if (
    requireFields(errors, `${name}.evidence`, evidence, contract.entities.evidenceSurface.required)
  )
    requireTrue(
      errors,
      `${name}.evidence`,
      evidence,
      contract.entities.evidenceSurface.required.filter((field) => field !== "schemaVersion"),
    );
  const state = fixture.state;
  if (requireFields(errors, `${name}.state`, state, contract.entities.statePresentation.required)) {
    if (!contract.entities.statePresentation.states.includes(state.state))
      fail(errors, `${name}.state.state: invalid state`);
    nonEmpty(errors, `${name}.state.explanation`, state.explanation);
    nonEmpty(errors, `${name}.state.action`, state.action);
    requireTrue(errors, `${name}.state`, state, [
      "visibleOutsideTechnicalDetails",
      "stateAndFilesRestoredOnReopen",
    ]);
    requireFalse(errors, `${name}.state`, state, [
      "captureInterruptedOnTabSwitch",
      "deliveryMovedToActiveSession",
    ]);
  }
  const accessibility = fixture.accessibility;
  if (
    requireFields(
      errors,
      `${name}.accessibility`,
      accessibility,
      contract.entities.accessibility.required,
    )
  )
    requireTrue(
      errors,
      `${name}.accessibility`,
      accessibility,
      contract.entities.accessibility.required.filter((field) => field !== "schemaVersion"),
    );
  return errors;
}

export function validateRev011ReviewCardContract(document) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.status !== "contract_only_not_implemented")
    fail(errors, "status must remain contract_only_not_implemented in this slice");
  if (typeof document?.scope !== "string" || !document.scope.includes("no production"))
    fail(errors, "scope must explicitly deny production implementation or execution proof");
  for (const key of [
    "cardStaysInOriginalSessionAcrossTabSwitches",
    "captureDoesNotStopWhenConversationChanges",
    "completionNeverInjectsHiddenModelTurn",
    "sampleDataNeverPresentedAsRealEvidence",
    "noFindingsConclusionAllowed",
    "coverageDistinguishesRendererServicesAndNativeTauri",
    "allTestsAttemptsAndReportRemainAccessible",
    "mediaIsAuthenticatedSeekableDownloadableAndOriginalsPreserved",
    "incompleteOrBlockedStatesVisibleWithExplanationAndAction",
    "accessibleLabelsKeyboardFocusAndReducedMotionRequired",
  ]) {
    if (document?.integrity?.[key] !== true) fail(errors, `integrity.${key} must remain true`);
  }
  for (const key of ["rev007", "rev009", "rev010", "rev012", "rev014"]) {
    if (!Array.isArray(document?.composition?.[key]) || document.composition[key].length === 0)
      fail(errors, `composition.${key} must be explicit`);
  }
  const fixtures = Object.entries(document?.fixtures ?? {});
  if (fixtures.length === 0) fail(errors, "at least one structural fixture is required");
  for (const [name, fixture] of fixtures) validateRev011Fixture(name, fixture, document, errors);
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const input = process.argv[2];
  const fixtureInput = process.argv[3];
  if (!input) {
    console.error("usage: node validate-rev011-review-card-contract.mjs CONTRACT.json [CARD.json]");
    process.exit(2);
  }
  const contractDocument = JSON.parse(readFileSync(input, "utf8"));
  const result = fixtureInput
    ? (() => {
        const errors = validateRev011Fixture(
          fixtureInput,
          JSON.parse(readFileSync(fixtureInput, "utf8")),
          contractDocument,
        );
        return { valid: errors.length === 0, errors };
      })()
    : validateRev011ReviewCardContract(contractDocument);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
