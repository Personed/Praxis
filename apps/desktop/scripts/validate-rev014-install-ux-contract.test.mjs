import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { validateRev014InstallUxContract } from "./validate-rev014-install-ux-contract.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL("../../../docs/super-reviewer/rev014-install-ux-contract.json", import.meta.url),
    "utf8",
  ),
);
const assessment = readFileSync(
  new URL("../../../docs/super-reviewer/rev014-install-ux-assessment.md", import.meta.url),
  "utf8",
);

function cloneContract() {
  return structuredClone(contract);
}

function expectInvalid(document, messagePart) {
  const result = validateRev014InstallUxContract(document);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain(messagePart);
}

test("REV-014 structural fixtures are valid without claiming production UI execution", () => {
  const result = validateRev014InstallUxContract(contract);
  expect(result.errors).toEqual([]);
  expect(result.valid).toBe(true);
  expect(contract.status).toBe("contract_only_not_implemented");
  expect(contract.scope).toContain("no production");
  expect(Object.keys(contract.fixtures).sort()).toEqual([
    "http403CancellationOutcomeUnknown",
    "rebootRequiredResumable",
  ]);
});

test("specific code, diagnosticId and impact survive operation to UI and export", () => {
  const diagnostic = cloneContract();
  diagnostic.fixtures.rebootRequiredResumable.uiCard.technicalDetails.diagnosticId = "diag-other";
  expectInvalid(diagnostic, "technicalDetails.diagnosticId: does not match operation");

  const exportCode = cloneContract();
  exportCode.fixtures.rebootRequiredResumable.diagnosticExport.code = "PRX_ENV_OTHER";
  expectInvalid(exportCode, "diagnosticExport.code: does not match operation");

  const impact = cloneContract();
  impact.fixtures.rebootRequiredResumable.uiCard.impact = "Erro genérico";
  expectInvalid(impact, "does not preserve operation impact");
});

test("specific errors never degrade to install-kiri or unsafe TLS advice", () => {
  const generic = cloneContract();
  generic.fixtures.http403CancellationOutcomeUnknown.operation.userAction = "Instale o Kiri";
  expectInvalid(generic, "generic install-kiri advice");

  const tls = cloneContract();
  tls.fixtures.http403CancellationOutcomeUnknown.operation.userAction =
    "Desativar TLS temporariamente";
  expectInvalid(tls, "unsafe TLS advice is forbidden");
});

test("hypothesis is separated from observed fact and environment failure is not test failure", () => {
  const hypothesis = cloneContract();
  hypothesis.fixtures.http403CancellationOutcomeUnknown.operation.hypothesisPresentedAsFact = true;
  expectInvalid(hypothesis, "hypothesis cannot be presented as observed fact");

  const testFailure = cloneContract();
  testFailure.fixtures.http403CancellationOutcomeUnknown.operation.environmentFailureReportedAsTestFailure = true;
  expectInvalid(testFailure, "environment failure cannot be reported as test failure");
});

test("automatic path never opens terminal or Kiri assistant window", () => {
  const terminal = cloneContract();
  terminal.fixtures.rebootRequiredResumable.uiCard.opensTechnicalTerminal = true;
  expectInvalid(terminal, "cannot open a technical terminal");

  const window = cloneContract();
  window.fixtures.rebootRequiredResumable.uiCard.opensKiriWindow = true;
  expectInvalid(window, "cannot open a Kiri window");
});

test("unmeasurable progress has no invented percentage and accessible text remains localized", () => {
  const percent = cloneContract();
  percent.fixtures.rebootRequiredResumable.uiCard.progressPercent = 42;
  expectInvalid(percent, "unmeasurable progress cannot have a percentage");

  const focus = cloneContract();
  focus.fixtures.rebootRequiredResumable.uiCard.preservesFocus = false;
  expectInvalid(focus, "focus must be preserved");

  const localized = cloneContract();
  localized.fixtures.rebootRequiredResumable.uiCard.localized = false;
  expectInvalid(localized, "texts must be localized");
});

test("retry requires permission and recovery revalidates state while reusing verified download", () => {
  const retry = cloneContract();
  retry.fixtures.http403CancellationOutcomeUnknown.recoveryAction.kind = "retry";
  expectInvalid(retry, "retry requires explicit contract permission");

  const noRevalidate = cloneContract();
  noRevalidate.fixtures.rebootRequiredResumable.recoveryAction.revalidatesStateBeforeMutation = false;
  expectInvalid(noRevalidate, "state must be revalidated");

  const noReuse = cloneContract();
  noReuse.fixtures.rebootRequiredResumable.recoveryAction.reusesVerifiedDownload = false;
  expectInvalid(noReuse, "verified download reuse must be preserved");
});

test("cleanup actions cannot touch global or user data", () => {
  const invalid = cloneContract();
  invalid.fixtures.rebootRequiredResumable.recoveryAction.cleanupScope = "global_or_user_data";
  expectInvalid(invalid, "global/user-data cleanup is forbidden");
});

test("diagnostic export is local, sanitized and never externally transmitted automatically", () => {
  const remote = cloneContract();
  remote.fixtures.rebootRequiredResumable.diagnosticExport.localOnly = false;
  expectInvalid(remote, "export must remain local");

  const secrets = cloneContract();
  secrets.fixtures.rebootRequiredResumable.diagnosticExport.containsSecrets = true;
  expectInvalid(secrets, "export cannot contain secrets");

  const automatic = cloneContract();
  automatic.fixtures.rebootRequiredResumable.diagnosticExport.automaticExternalTransmission = true;
  expectInvalid(automatic, "automatic external transmission is forbidden");
});

test("cancellation states stay distinct and unknown operation exposes unknown cancellation", () => {
  const overlapping = cloneContract();
  overlapping.fixtures.http403CancellationOutcomeUnknown.cancellationPresentation.confirmed = true;
  expectInvalid(overlapping, "confirmed and unknown cannot both be terminal");

  const missing = cloneContract();
  missing.fixtures.http403CancellationOutcomeUnknown.cancellationPresentation.outcomeUnknown = false;
  expectInvalid(missing, "outcome_unknown operation requires unknown cancellation");
});

test("unknown messages use explicit fallback without inventing causes", () => {
  const invalid = cloneContract();
  invalid.fixtures.http403CancellationOutcomeUnknown.fallback.inventedCause = true;
  expectInvalid(invalid, "unknown message cannot invent a cause");

  const malformed = cloneContract();
  malformed.fixtures.rebootRequiredResumable = null;
  expectInvalid(malformed, "fixture object missing");
});

test("assessment states contract-only accounting and UI verification boundaries", () => {
  expect(assessment).toContain("não** implementa renderer");
  expect(assessment).toContain("Contrato ≠ prova");
  expect(assessment).toContain("zero itens são `verified` ou `homologated`");
  expect(assessment).toContain("nunca recomendar desativar TLS");
  expect(assessment).toContain("sem envio automático a terceiros");
  expect(assessment).toContain("não contam como homologação do aplicativo distribuído");
});
