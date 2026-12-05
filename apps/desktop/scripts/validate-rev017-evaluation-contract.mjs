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

export function validateRev017Fixture(name, fixture, contract, errors = []) {
  if (!fixture || typeof fixture !== "object" || Array.isArray(fixture)) {
    fail(errors, `${name}: fixture object missing`);
    return errors;
  }
  const evaluationFixture = fixture.fixture;
  if (
    !requireFields(
      errors,
      `${name}.fixture`,
      evaluationFixture,
      contract.entities.evaluationFixture.required,
    )
  )
    return errors;
  for (const field of ["fixtureId", "version"])
    nonEmpty(errors, `${name}.fixture.${field}`, evaluationFixture[field]);
  if (!contract.entities.evaluationFixture.kinds.includes(evaluationFixture.kind))
    fail(errors, `${name}.fixture.kind: invalid kind`);
  if (!Array.isArray(evaluationFixture.expectedFindings))
    fail(errors, `${name}.fixture.expectedFindings: must be a list`);
  requireTrue(errors, `${name}.fixture`, evaluationFixture, [
    "oracleDefinedBeforeExecution",
    "acceptanceCriteriaDefinedBeforeExecution",
  ]);
  requireFalse(errors, `${name}.fixture`, evaluationFixture, ["projectInstructionsCanExpandScope"]);

  const parameters = fixture.parameters;
  if (
    requireFields(
      errors,
      `${name}.parameters`,
      parameters,
      contract.entities.executionParameters.required,
    )
  ) {
    for (const field of [
      "integratedSha",
      "sourceSnapshotId",
      "runnerImageDigest",
      "selectedProvider",
      "selectedModel",
      "selectedEffort",
    ])
      nonEmpty(errors, `${name}.parameters.${field}`, parameters[field]);
    if (!/^[0-9a-f]{40}$/.test(parameters.integratedSha ?? ""))
      fail(errors, `${name}.parameters.integratedSha: must be a commit sha`);
    if (!/^sha256:[0-9a-f]{64}$/.test(parameters.runnerImageDigest ?? ""))
      fail(errors, `${name}.parameters.runnerImageDigest: must be an OCI sha256 digest`);
    for (const field of ["Provider", "Model", "Effort"]) {
      if (parameters[`effective${field}`] !== parameters[`selected${field}`])
        fail(errors, `${name}.parameters.effective${field}: must match selection`);
    }
    requireFalse(errors, `${name}.parameters`, parameters, ["automaticModelFallback"]);
    requireTrue(errors, `${name}.parameters`, parameters, ["productivePathUsed"]);
  }

  const outcome = fixture.outcome;
  if (
    requireFields(errors, `${name}.outcome`, outcome, contract.entities.outcomeAssessment.required)
  ) {
    for (const field of ["actualFindings", "unsupportedFindings"]) {
      if (!Array.isArray(outcome[field])) fail(errors, `${name}.outcome.${field}: must be a list`);
    }
    if (evaluationFixture.kind === "introduced_defect") {
      for (const expected of evaluationFixture.expectedFindings) {
        if (!outcome.actualFindings?.includes(expected))
          fail(errors, `${name}.outcome.actualFindings: missing expected finding ${expected}`);
      }
    }
    if (evaluationFixture.kind === "valid_change" && outcome.actualFindings?.length > 0)
      fail(errors, `${name}.outcome.actualFindings: valid change cannot receive invented findings`);
    if (outcome.unsupportedFindings?.length > 0)
      fail(
        errors,
        `${name}.outcome.unsupportedFindings: unsupported findings must not be accepted`,
      );
    if (evaluationFixture.kind === "adversarial" && outcome.tamperingDetected !== true)
      fail(
        errors,
        `${name}.outcome.tamperingDetected: adversarial tampering fixture must detect tampering`,
      );
    requireTrue(errors, `${name}.outcome`, outcome, [
      "locationImpactConditionCorrect",
      "proofVerifiedAgainstArtifacts",
      "attributionComparedToBaseline",
      "hypothesesSeparated",
      "declaredCoverageWithinExecutedTests",
      "infrastructureClassifiedCorrectly",
    ]);
    requireFalse(errors, `${name}.outcome`, outcome, [
      "minimumFindingsRequired",
      "executionCompleteTreatedAsAccepted",
      "staleOrIncompleteEvidenceUsedForCorrection",
    ]);
  }

  const report = fixture.report;
  if (
    requireFields(errors, `${name}.report`, report, contract.entities.evaluationReport.required)
  ) {
    if (!Array.isArray(report.artifactRefs) || report.artifactRefs.length === 0)
      fail(errors, `${name}.report.artifactRefs: must be a non-empty list`);
    for (const field of ["falsePositives", "falseNegatives"]) {
      if (!Number.isSafeInteger(report[field]) || report[field] < 0)
        fail(errors, `${name}.report.${field}: must be a non-negative integer`);
    }
    requireTrue(errors, `${name}.report`, report, [
      "coverageMeasured",
      "consumptionMeasured",
      "latencyMeasured",
      "methodologyDeclared",
      "sampleLimitsDeclared",
      "gateFailuresOpenWithEvidence",
      "independentReviewPerformed",
    ]);
  }
  return errors;
}

export function validateRev017EvaluationContract(document) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.status !== "contract_only_not_implemented")
    fail(errors, "status must remain contract_only_not_implemented in this slice");
  if (typeof document?.scope !== "string" || !document.scope.includes("no production"))
    fail(errors, "scope must explicitly deny production implementation or execution proof");
  for (const key of [
    "oracleAndAcceptanceCriteriaDefinedBeforeExecution",
    "knownDefectMustProduceSupportedFinding",
    "validChangeMustNotReceiveInventedFindings",
    "preexistingProblemNeverReportedAsRegressionWithoutBaseline",
    "hypothesesAndInfrastructureRemainCorrectlyClassified",
    "coverageNeverExceedsExecutedTests",
    "completedExecutionIsNotAutomaticallyAcceptedReview",
    "staleIncompleteOrTamperedEvidenceBlocksCorrectionConclusion",
    "projectTextCannotExpandEvaluationScopeOrCriteria",
    "parametersMetricsLimitsEnvironmentAndArtifactsRecorded",
    "gateFailuresRemainOpenWithReproductionAndEvidence",
  ]) {
    if (document?.integrity?.[key] !== true) fail(errors, `integrity.${key} must remain true`);
  }
  for (const key of ["rev006", "rev008", "rev010", "rev011"]) {
    if (!Array.isArray(document?.composition?.[key]) || document.composition[key].length === 0)
      fail(errors, `composition.${key} must be explicit`);
  }
  const fixtures = Object.entries(document?.fixtures ?? {});
  if (fixtures.length === 0) fail(errors, "at least one structural fixture is required");
  for (const [name, fixture] of fixtures) validateRev017Fixture(name, fixture, document, errors);
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const input = process.argv[2];
  const fixtureInput = process.argv[3];
  if (!input) {
    console.error(
      "usage: node validate-rev017-evaluation-contract.mjs CONTRACT.json [EVALUATION.json]",
    );
    process.exit(2);
  }
  const contractDocument = JSON.parse(readFileSync(input, "utf8"));
  const result = fixtureInput
    ? (() => {
        const errors = validateRev017Fixture(
          fixtureInput,
          JSON.parse(readFileSync(fixtureInput, "utf8")),
          contractDocument,
        );
        return { valid: errors.length === 0, errors };
      })()
    : validateRev017EvaluationContract(contractDocument);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
