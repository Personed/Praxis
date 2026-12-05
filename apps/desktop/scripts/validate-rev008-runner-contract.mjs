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

function requireEnum(errors, label, value, allowed) {
  if (!allowed.includes(value)) fail(errors, `${label}: invalid value ${JSON.stringify(value)}`);
}

function validatePlan(errors, name, fixture, contract) {
  const plan = fixture.plan;
  if (!requireFields(errors, `${name}.plan`, plan, contract.entities.runPlan.required)) return null;
  for (const field of ["planVersion", "runId", "attemptId", "snapshotId", "profileVersion"])
    nonEmpty(errors, `${name}.plan.${field}`, plan[field]);
  for (const field of ["criteria", "commands", "scenarios"]) {
    if (!Array.isArray(plan[field]) || plan[field].length === 0)
      fail(errors, `${name}.plan.${field}: must be a non-empty list`);
  }
  if (!Number.isSafeInteger(plan.budgetSeconds) || plan.budgetSeconds < 1)
    fail(errors, `${name}.plan.budgetSeconds: must be a positive integer`);
  for (const field of ["projectCommandsPreserved", "lockfilesPreserved"])
    if (plan[field] !== true) fail(errors, `${name}.plan.${field}: must remain true`);
  return plan;
}

function validateEnvironment(errors, label, environment, contract) {
  if (!requireFields(errors, label, environment, contract.entities.executionEnvironment.required))
    return;
  if (environment.environment !== "kiri")
    fail(errors, `${label}.environment: execution must stay in Kiri`);
  nonEmpty(errors, `${label}.runIdentity`, environment.runIdentity);
  for (const field of [
    "preparationInEnvironment",
    "applicationInEnvironment",
    "servicesInEnvironment",
    "readinessObserved",
    "hostFallbackRefused",
    "ownTestData",
    "filesIsolated",
    "browserProfileIsolated",
    "dataIsolated",
  ]) {
    if (environment[field] !== true) fail(errors, `${label}.${field}: must remain true`);
  }
}

function validateAttempts(errors, label, execution, contract) {
  const entity = contract.entities.attempt;
  if (!Array.isArray(execution.attempts) || execution.attempts.length === 0) {
    fail(errors, `${label}.attempts: must be a non-empty list`);
    return;
  }
  for (const [index, attempt] of execution.attempts.entries()) {
    const item = `${label}.attempts[${index}]`;
    if (!requireFields(errors, item, attempt, entity.required)) continue;
    requireEnum(errors, `${item}.adapter`, attempt.adapter, ["cli", "playwright"]);
    if (!Array.isArray(attempt.argv) || attempt.argv.length === 0)
      fail(errors, `${item}.argv: must be a non-empty list`);
    nonEmpty(errors, `${item}.cwd`, attempt.cwd);
    for (const field of ["startedAt", "endedAt"])
      nonEmpty(errors, `${item}.${field}`, attempt[field]);
    for (const field of ["testsDiscovered", "testsIgnored", "testsInterrupted", "attemptIndex"]) {
      if (!Number.isSafeInteger(attempt[field]) || attempt[field] < 0)
        fail(errors, `${item}.${field}: must be a non-negative integer`);
    }
    if (attempt.preserved !== true)
      fail(errors, `${item}.preserved: every attempt must be preserved`);
  }
}

function validateClassification(errors, label, execution, contract) {
  const classification = execution.classification;
  const entity = contract.entities.classification;
  if (!requireFields(errors, `${label}.classification`, classification, entity.required)) return;
  requireEnum(errors, `${label}.classification.result`, classification.result, entity.results);
  requireEnum(
    errors,
    `${label}.classification.failureKind`,
    classification.failureKind,
    entity.failureKinds,
  );
  for (const field of [
    "zeroTestsTreatedAsPass",
    "skippedOnlyTreatedAsPass",
    "unexecutedMarkedAsAssertionFailure",
    "infrastructureFailureAsAssertionFailure",
  ]) {
    if (classification[field] !== false)
      fail(errors, `${label}.classification.${field}: must remain false`);
  }
  if (classification.result === "passed" && classification.failureKind !== "none")
    fail(errors, `${label}.classification: passed result cannot carry a failure kind`);
  if (
    ["blocked", "not_executed"].includes(classification.result) &&
    classification.failureKind === "assertion"
  )
    fail(errors, `${label}.classification: blocked/not-executed cannot be assertion failure`);
  if (
    classification.result === "infrastructure_failure" &&
    !["infrastructure", "readiness"].includes(classification.failureKind)
  )
    fail(
      errors,
      `${label}.classification: infrastructure result requires infrastructure/readiness kind`,
    );
  if (classification.retryApproved === true) {
    if (classification.flakyWhenRetried !== true)
      fail(errors, `${label}.classification: approved retry must classify aggregate as flaky`);
    if (classification.originalAttemptPreserved !== true)
      fail(errors, `${label}.classification: approved retry must preserve original attempt`);
    if (!execution.attempts?.some((attempt) => attempt?.approvedRetry === true))
      fail(
        errors,
        `${label}.classification: approved retry requires a retry attempt marked in attempts`,
      );
  }
}

function validateArtifacts(errors, label, execution, contract) {
  const artifacts = execution.artifacts;
  if (
    !requireFields(
      errors,
      `${label}.artifacts`,
      artifacts,
      contract.entities.artifactFinalization.required,
    )
  )
    return;
  if (!Array.isArray(artifacts.artifactRefs) || artifacts.artifactRefs.length === 0)
    fail(errors, `${label}.artifacts.artifactRefs: must be a non-empty list`);
  const kinds = new Set((artifacts.artifactRefs ?? []).map((item) => item?.kind));
  for (const kind of ["screenshot", "video", "trace"]) {
    if (!kinds.has(kind)) fail(errors, `${label}.artifacts.artifactRefs: missing ${kind}`);
  }
  for (const [index, artifact] of (artifacts.artifactRefs ?? []).entries()) {
    const item = `${label}.artifacts.artifactRefs[${index}]`;
    nonEmpty(errors, `${item}.artifactRef`, artifact?.artifactRef);
    if (typeof artifact?.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(artifact.sha256))
      fail(errors, `${item}.sha256: must be a lowercase sha256 hex digest`);
  }
  for (const field of [
    "hashesMeasuredAfterFinalization",
    "exportedBeforeRemoval",
    "flushReservedBeforeHardTimeout",
    "rev003Compliant",
    "rev009Imported",
  ]) {
    if (artifacts[field] !== true) fail(errors, `${label}.artifacts.${field}: must remain true`);
  }
}

function validateBudget(errors, label, execution, contract) {
  const budget = execution.budget;
  if (!requireFields(errors, `${label}.budget`, budget, contract.entities.budgetOutcome.required))
    return;
  for (const field of ["completedItems", "pendingItems"]) {
    if (!Array.isArray(budget[field])) fail(errors, `${label}.budget.${field}: must be a list`);
  }
  if (budget.collectionReserved !== true)
    fail(errors, `${label}.budget.collectionReserved: must remain true`);
  if (budget.realizedAndPendingExplicit !== true)
    fail(errors, `${label}.budget.realizedAndPendingExplicit: must remain true`);
  if (budget.limitedByBudget === true && budget.pendingItems.length === 0)
    fail(errors, `${label}.budget: budget-limited outcome must expose pending work`);
}

function validateExecution(errors, label, execution, contract) {
  if (!execution || typeof execution !== "object" || Array.isArray(execution)) {
    fail(errors, `${label}: execution object missing`);
    return;
  }
  requireEnum(errors, `${label}.variant`, execution.variant, ["control", "defective"]);
  validateEnvironment(errors, `${label}.environment`, execution.environment, contract);
  validateAttempts(errors, label, execution, contract);
  validateClassification(errors, label, execution, contract);
  validateArtifacts(errors, label, execution, contract);
  validateBudget(errors, label, execution, contract);
  if (execution.variant === "control" && execution.classification?.result !== "passed")
    fail(errors, `${label}: control variant must pass`);
  if (execution.variant === "defective") {
    if (
      execution.classification?.result !== "failed" ||
      execution.classification?.failureKind !== "assertion"
    )
      fail(errors, `${label}: defective variant must fail as a deterministic assertion failure`);
  }
  if (execution.investigation?.unconfirmedHypothesesRecorded !== true)
    fail(errors, `${label}.investigation: unconfirmed hypotheses must be recorded`);
}

export function validateRev008Fixture(name, fixture, contract, errors = []) {
  if (!fixture || typeof fixture !== "object" || Array.isArray(fixture)) {
    fail(errors, `${name}: fixture object missing`);
    return errors;
  }
  validatePlan(errors, name, fixture, contract);
  const executions = fixture.executions;
  if (!Array.isArray(executions) || executions.length === 0) {
    fail(errors, `${name}.executions: must be a non-empty list`);
    return errors;
  }
  const variants = new Set();
  for (const [index, execution] of executions.entries()) {
    validateExecution(errors, `${name}.executions[${index}]`, execution, contract);
    if (execution?.variant) variants.add(execution.variant);
  }
  for (const variant of ["control", "defective"]) {
    if (!variants.has(variant)) fail(errors, `${name}.executions: missing ${variant} variant`);
  }
  return errors;
}

export function validateRev008RunnerContract(document) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.status !== "contract_only_not_implemented")
    fail(errors, "status must remain contract_only_not_implemented in this slice");
  if (typeof document?.scope !== "string" || !document.scope.includes("no production"))
    fail(errors, "scope must explicitly deny production implementation or execution proof");
  for (const key of [
    "planVersionedAndProjectInputsPreserved",
    "executionNeverFallsBackToHost",
    "readinessObservedBeforeDependentTests",
    "allAttemptsPreservedWithCompleteFields",
    "zeroTestsAndSkippedOnlyNeverPass",
    "unexecutedNeverBecomesAssertionFailure",
    "infrastructureFailureNeverBecomesAssertionFailure",
    "retryRequiresApprovalPreservesOriginalAndMarksFlaky",
    "artifactsFinalizedHashedExportedAndFlushedBeforeTimeout",
    "defectiveVariantAndControlRunInEveryProof",
    "unconfirmedInvestigationsRecorded",
    "realizedAndPendingWorkExplicitUnderBudget",
  ]) {
    if (document?.integrity?.[key] !== true) fail(errors, `integrity.${key} must remain true`);
  }
  for (const key of ["rev003", "rev006", "rev007", "rev009"]) {
    if (!Array.isArray(document?.composition?.[key]) || document.composition[key].length === 0)
      fail(errors, `composition.${key} must be explicit`);
  }
  const fixtures = Object.entries(document?.fixtures ?? {});
  if (fixtures.length === 0) fail(errors, "at least one structural fixture is required");
  for (const [name, fixture] of fixtures) validateRev008Fixture(name, fixture, document, errors);
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const input = process.argv[2];
  const fixtureInput = process.argv[3];
  if (!input) {
    console.error("usage: node validate-rev008-runner-contract.mjs CONTRACT.json [RUN.json]");
    process.exit(2);
  }
  const contractDocument = JSON.parse(readFileSync(input, "utf8"));
  const result = fixtureInput
    ? (() => {
        const errors = validateRev008Fixture(
          fixtureInput,
          JSON.parse(readFileSync(fixtureInput, "utf8")),
          contractDocument,
        );
        return { valid: errors.length === 0, errors };
      })()
    : validateRev008RunnerContract(contractDocument);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
