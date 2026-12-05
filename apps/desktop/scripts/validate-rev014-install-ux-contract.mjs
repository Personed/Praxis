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

function validateOperation(errors, name, fixture, contract) {
  const entity = contract.entities.operationProjection;
  const operation = fixture.operation;
  if (!requireFields(errors, `${name}.operation`, operation, entity.required)) return null;
  for (const field of [
    "operationId",
    "code",
    "stage",
    "summary",
    "observedCause",
    "impact",
    "userAction",
    "diagnosticId",
  ])
    nonEmpty(errors, `${name}.operation.${field}`, operation[field]);
  requireEnum(errors, `${name}.operation.state`, operation.state, contract.states);
  if (operation.hypothesisPresentedAsFact !== false)
    fail(errors, `${name}.operation: hypothesis cannot be presented as observed fact`);
  if (operation.environmentFailureReportedAsTestFailure !== false)
    fail(errors, `${name}.operation: environment failure cannot be reported as test failure`);
  const text = `${operation.summary}\n${operation.userAction}`.toLowerCase();
  if (text.includes("instale o kiri") || text.includes("install kiri"))
    fail(errors, `${name}.operation: specific error reduced to generic install-kiri advice`);
  if (text.includes("desativar tls") || text.includes("disable tls"))
    fail(errors, `${name}.operation: unsafe TLS advice is forbidden`);
  return operation;
}

function validateUi(errors, name, fixture, contract, operation) {
  const ui = fixture.uiCard;
  const entity = contract.entities.uiCard;
  if (!requireFields(errors, `${name}.uiCard`, ui, entity.required)) return;
  if (operation && ui.operationId !== operation.operationId)
    fail(errors, `${name}.uiCard.operationId: does not match operation`);
  for (const field of ["headline", "impact", "primaryAction", "screenReaderAnnouncement"])
    nonEmpty(errors, `${name}.uiCard.${field}`, ui[field]);
  if (operation && ui.impact !== operation.impact)
    fail(errors, `${name}.uiCard.impact: does not preserve operation impact`);
  if (ui.detailsExpansible !== true)
    fail(errors, `${name}.uiCard: technical details must be expansible`);
  if (operation && ui.technicalDetails?.diagnosticId !== operation.diagnosticId)
    fail(errors, `${name}.uiCard.technicalDetails.diagnosticId: does not match operation`);
  if (ui.progressMeasurable === false && ui.progressPercent !== null)
    fail(errors, `${name}.uiCard: unmeasurable progress cannot have a percentage`);
  if (ui.progressMeasurable === true) {
    if (!Number.isFinite(ui.progressPercent) || ui.progressPercent < 0 || ui.progressPercent > 100)
      fail(errors, `${name}.uiCard.progressPercent: measurable progress must be 0..100`);
  }
  if (ui.opensTechnicalTerminal !== false)
    fail(errors, `${name}.uiCard: automatic path cannot open a technical terminal`);
  if (ui.opensKiriWindow !== false)
    fail(errors, `${name}.uiCard: automatic path cannot open a Kiri window`);
  if (ui.preservesFocus !== true) fail(errors, `${name}.uiCard: focus must be preserved`);
  if (ui.localized !== true) fail(errors, `${name}.uiCard: texts must be localized`);
}

function validateRecovery(errors, name, fixture, contract, operation) {
  const entity = contract.entities.recoveryAction;
  const action = fixture.recoveryAction;
  if (!requireFields(errors, `${name}.recoveryAction`, action, entity.required)) return;
  requireEnum(errors, `${name}.recoveryAction.kind`, action.kind, entity.kinds);
  requireEnum(
    errors,
    `${name}.recoveryAction.cleanupScope`,
    action.cleanupScope,
    entity.cleanupScopes,
  );
  if (action.enabled !== true)
    fail(errors, `${name}.recoveryAction: fixture must expose an enabled recovery path`);
  if (action.kind === "none") fail(errors, `${name}.recoveryAction: none is not a recovery path`);
  if (
    action.kind === "retry" &&
    (action.retryAllowedByContract !== true || operation?.retryable !== true)
  )
    fail(errors, `${name}.recoveryAction: retry requires explicit contract permission`);
  if (action.cleanupScope === "global_or_user_data")
    fail(errors, `${name}.recoveryAction: global/user-data cleanup is forbidden`);
  if (action.revalidatesStateBeforeMutation !== true)
    fail(errors, `${name}.recoveryAction: state must be revalidated before mutation`);
  if (action.reusesVerifiedDownload !== true)
    fail(errors, `${name}.recoveryAction: verified download reuse must be preserved`);
}

function validateExport(errors, name, fixture, contract, operation) {
  const entity = contract.entities.diagnosticExport;
  const item = fixture.diagnosticExport;
  if (!requireFields(errors, `${name}.diagnosticExport`, item, entity.required)) return;
  if (operation) {
    if (item.diagnosticId !== operation.diagnosticId)
      fail(errors, `${name}.diagnosticExport.diagnosticId: does not match operation`);
    if (item.operationId !== operation.operationId)
      fail(errors, `${name}.diagnosticExport.operationId: does not match operation`);
    if (item.code !== operation.code)
      fail(errors, `${name}.diagnosticExport.code: does not match operation`);
  }
  if (item.localOnly !== true) fail(errors, `${name}.diagnosticExport: export must remain local`);
  if (item.sanitized !== true) fail(errors, `${name}.diagnosticExport: export must be sanitized`);
  if (item.containsSecrets !== false)
    fail(errors, `${name}.diagnosticExport: export cannot contain secrets`);
  if (item.automaticExternalTransmission !== false)
    fail(errors, `${name}.diagnosticExport: automatic external transmission is forbidden`);
}

function validateCancellation(errors, name, fixture, contract, operation) {
  const entity = contract.entities.cancellationPresentation;
  const cancellation = fixture.cancellationPresentation;
  if (!requireFields(errors, `${name}.cancellationPresentation`, cancellation, entity.required))
    return;
  if (cancellation.statesVisuallyDistinct !== true)
    fail(
      errors,
      `${name}.cancellationPresentation: cancellation states must remain visually distinct`,
    );
  if (cancellation.confirmed === true && cancellation.outcomeUnknown === true)
    fail(
      errors,
      `${name}.cancellationPresentation: confirmed and unknown cannot both be terminal presentation`,
    );
  if (operation?.state === "outcome_unknown" && cancellation.outcomeUnknown !== true)
    fail(
      errors,
      `${name}.cancellationPresentation: outcome_unknown operation requires unknown cancellation presentation`,
    );
}

export function validateRev014Fixture(name, fixture, contract, errors = []) {
  if (!fixture || typeof fixture !== "object" || Array.isArray(fixture)) {
    fail(errors, `${name}: fixture object missing`);
    return errors;
  }
  const operation = validateOperation(errors, name, fixture, contract);
  validateUi(errors, name, fixture, contract, operation);
  validateRecovery(errors, name, fixture, contract, operation);
  validateExport(errors, name, fixture, contract, operation);
  validateCancellation(errors, name, fixture, contract, operation);
  if (fixture.fallback?.inventedCause !== false)
    fail(errors, `${name}.fallback: unknown message cannot invent a cause`);
  return errors;
}

export function validateRev014InstallUxContract(document) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.status !== "contract_only_not_implemented")
    fail(errors, "status must remain contract_only_not_implemented in this slice");
  if (typeof document?.scope !== "string" || !document.scope.includes("no production"))
    fail(errors, "scope must explicitly deny production implementation or execution proof");
  for (const key of [
    "sameCodeDiagnosticIdFromRuntimeToUiAndExport",
    "specificErrorNeverReducedToInstallKiri",
    "hypothesisNeverPresentedAsObservedFact",
    "automaticPathNeverOpensTerminalOrKiriWindow",
    "rebootAtUserChosenTimeAndResumeRevalidates",
    "cancellationStatesRemainDistinct",
    "environmentBlockerNeverReportedAsTestAssertionFailure",
    "noInventedPercentageForUnmeasurableProgress",
    "noUnsafeAdviceOrGlobalCleanup",
    "diagnosticExportLocalSanitizedAndNeverAutomaticallyShared",
    "unknownMessagesUseExplicitFallbackWithoutInventingCause",
  ]) {
    if (document?.integrity?.[key] !== true) fail(errors, `integrity.${key} must remain true`);
  }
  for (const key of ["rev002", "rev004"]) {
    if (!Array.isArray(document?.composition?.[key]) || document.composition[key].length === 0)
      fail(errors, `composition.${key} must be explicit`);
  }
  const fixtures = Object.entries(document?.fixtures ?? {});
  if (fixtures.length === 0) fail(errors, "at least one structural fixture is required");
  for (const [name, fixture] of fixtures) validateRev014Fixture(name, fixture, document, errors);
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const input = process.argv[2];
  const fixtureInput = process.argv[3];
  if (!input) {
    console.error("usage: node validate-rev014-install-ux-contract.mjs CONTRACT.json [UX.json]");
    process.exit(2);
  }
  const contractDocument = JSON.parse(readFileSync(input, "utf8"));
  const result = fixtureInput
    ? (() => {
        const errors = validateRev014Fixture(
          fixtureInput,
          JSON.parse(readFileSync(fixtureInput, "utf8")),
          contractDocument,
        );
        return { valid: errors.length === 0, errors };
      })()
    : validateRev014InstallUxContract(contractDocument);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
