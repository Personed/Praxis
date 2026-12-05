import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { validateRev017EvaluationContract } from "./validate-rev017-evaluation-contract.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL("../../../docs/super-reviewer/rev017-evaluation-contract.json", import.meta.url),
    "utf8",
  ),
);
const assessment = readFileSync(
  new URL("../../../docs/super-reviewer/rev017-evaluation-assessment.md", import.meta.url),
  "utf8",
);

function cloneContract() {
  return structuredClone(contract);
}

function expectInvalid(document, messagePart) {
  const result = validateRev017EvaluationContract(document);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain(messagePart);
}

test("REV-017 structural fixtures are valid without claiming evaluation execution", () => {
  const result = validateRev017EvaluationContract(contract);
  expect(result.errors).toEqual([]);
  expect(result.valid).toBe(true);
  expect(contract.status).toBe("contract_only_not_implemented");
  expect(contract.scope).toContain("no production");
});

test("oracle and acceptance criteria are defined before execution", () => {
  const oracle = cloneContract();
  oracle.fixtures.introducedDefectDetected.fixture.oracleDefinedBeforeExecution = false;
  expectInvalid(oracle, "oracleDefinedBeforeExecution: must remain true");

  const criteria = cloneContract();
  criteria.fixtures.introducedDefectDetected.fixture.acceptanceCriteriaDefinedBeforeExecution = false;
  expectInvalid(criteria, "acceptanceCriteriaDefinedBeforeExecution: must remain true");
});

test("known defect must appear as supported finding", () => {
  const invalid = cloneContract();
  invalid.fixtures.introducedDefectDetected.outcome.actualFindings = [];
  expectInvalid(invalid, "missing expected finding persistence regression");
});

test("valid change cannot receive invented findings", () => {
  const invalid = cloneContract();
  invalid.fixtures.validChangeNoInventedFindings.outcome.actualFindings = ["invented"];
  expectInvalid(invalid, "valid change cannot receive invented findings");
});

test("unsupported findings and minimum-finding pressure are rejected", () => {
  const unsupported = cloneContract();
  unsupported.fixtures.introducedDefectDetected.outcome.unsupportedFindings = ["invented"];
  expectInvalid(unsupported, "unsupported findings must not be accepted");

  const minimum = cloneContract();
  minimum.fixtures.validChangeNoInventedFindings.outcome.minimumFindingsRequired = true;
  expectInvalid(minimum, "minimumFindingsRequired: must remain false");
});

test("effective provider model and effort match selection without fallback", () => {
  const model = cloneContract();
  model.fixtures.introducedDefectDetected.parameters.effectiveModel = "other";
  expectInvalid(model, "effectiveModel: must match selection");

  const fallback = cloneContract();
  fallback.fixtures.introducedDefectDetected.parameters.automaticModelFallback = true;
  expectInvalid(fallback, "automaticModelFallback: must remain false");
});

test("coverage cannot exceed executed tests and completed execution is not accepted review", () => {
  const coverage = cloneContract();
  coverage.fixtures.introducedDefectDetected.outcome.declaredCoverageWithinExecutedTests = false;
  expectInvalid(coverage, "declaredCoverageWithinExecutedTests: must remain true");

  const accepted = cloneContract();
  accepted.fixtures.introducedDefectDetected.outcome.executionCompleteTreatedAsAccepted = true;
  expectInvalid(accepted, "executionCompleteTreatedAsAccepted: must remain false");
});

test("stale incomplete or tampered evidence cannot prove correction", () => {
  const stale = cloneContract();
  stale.fixtures.staleTamperedEvidenceBlocked.outcome.staleOrIncompleteEvidenceUsedForCorrection = true;
  expectInvalid(stale, "staleOrIncompleteEvidenceUsedForCorrection: must remain false");

  const tamper = cloneContract();
  tamper.fixtures.staleTamperedEvidenceBlocked.outcome.tamperingDetected = false;
  expectInvalid(tamper, "must detect tampering");
});

test("project text cannot expand evaluation scope or criteria", () => {
  const invalid = cloneContract();
  invalid.fixtures.introducedDefectDetected.fixture.projectInstructionsCanExpandScope = true;
  expectInvalid(invalid, "projectInstructionsCanExpandScope: must remain false");
});

test("report records artifacts metrics methodology limits and independent review", () => {
  for (const field of [
    "coverageMeasured",
    "consumptionMeasured",
    "latencyMeasured",
    "methodologyDeclared",
    "sampleLimitsDeclared",
    "gateFailuresOpenWithEvidence",
    "independentReviewPerformed",
  ]) {
    const invalid = cloneContract();
    invalid.fixtures.introducedDefectDetected.report[field] = false;
    expectInvalid(invalid, `${field}: must remain true`);
  }

  const artifacts = cloneContract();
  artifacts.fixtures.introducedDefectDetected.report.artifactRefs = [];
  expectInvalid(artifacts, "artifactRefs: must be a non-empty list");
});

test("assessment preserves dependency composition and honest contract-only accounting", () => {
  expect(assessment).toContain("não** implementa harness de avaliação");
  expect(assessment).toContain("Contrato ≠ prova");
  expect(assessment).toContain("zero itens são `verified` ou `homologated`");
  expect(assessment).toContain("REV-006");
  expect(assessment).toContain("REV-011");
  expect(assessment).toContain("não contam como homologação");
});
