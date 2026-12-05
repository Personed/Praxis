import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { validateRev008RunnerContract } from "./validate-rev008-runner-contract.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL("../../../docs/super-reviewer/rev008-runner-contract.json", import.meta.url),
    "utf8",
  ),
);
const assessment = readFileSync(
  new URL("../../../docs/super-reviewer/rev008-runner-assessment.md", import.meta.url),
  "utf8",
);

function cloneContract() {
  return structuredClone(contract);
}

function expectInvalid(document, messagePart) {
  const result = validateRev008RunnerContract(document);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain(messagePart);
}

test("REV-008 structural fixtures are valid without claiming runner execution", () => {
  const result = validateRev008RunnerContract(contract);
  expect(result.errors).toEqual([]);
  expect(result.valid).toBe(true);
  expect(contract.status).toBe("contract_only_not_implemented");
  expect(contract.scope).toContain("no production");
});

test("plan is versioned and preserves project commands and lockfiles", () => {
  const commands = cloneContract();
  commands.fixtures.cleanVertical.plan.projectCommandsPreserved = false;
  expectInvalid(commands, "projectCommandsPreserved: must remain true");

  const lockfiles = cloneContract();
  lockfiles.fixtures.cleanVertical.plan.lockfilesPreserved = false;
  expectInvalid(lockfiles, "lockfilesPreserved: must remain true");
});

test("execution stays in Kiri with readiness, own data and isolation", () => {
  const environment = cloneContract();
  environment.fixtures.cleanVertical.executions[0].environment.environment = "host";
  expectInvalid(environment, "execution must stay in Kiri");

  const readiness = cloneContract();
  readiness.fixtures.cleanVertical.executions[0].environment.readinessObserved = false;
  expectInvalid(readiness, "readinessObserved: must remain true");

  const isolation = cloneContract();
  isolation.fixtures.cleanVertical.executions[0].environment.browserProfileIsolated = false;
  expectInvalid(isolation, "browserProfileIsolated: must remain true");
});

test("host fallback is refused even when attempted", () => {
  const invalid = cloneContract();
  invalid.fixtures.cleanVertical.executions[1].environment.hostFallbackRefused = false;
  expectInvalid(invalid, "hostFallbackRefused: must remain true");
});

test("all attempts preserve complete CLI/browser execution facts", () => {
  const missing = cloneContract();
  delete missing.fixtures.cleanVertical.executions[0].attempts[0].cwd;
  expectInvalid(missing, "attempts[0].cwd: missing");

  const dropped = cloneContract();
  dropped.fixtures.cleanVertical.executions[0].attempts[0].preserved = false;
  expectInvalid(dropped, "every attempt must be preserved");
});

test("zero tests, skipped-only and unexecuted states never become validation", () => {
  const zero = cloneContract();
  zero.fixtures.cleanVertical.executions[0].classification.zeroTestsTreatedAsPass = true;
  expectInvalid(zero, "zeroTestsTreatedAsPass: must remain false");

  const skipped = cloneContract();
  skipped.fixtures.cleanVertical.executions[0].classification.skippedOnlyTreatedAsPass = true;
  expectInvalid(skipped, "skippedOnlyTreatedAsPass: must remain false");

  const unexecuted = cloneContract();
  unexecuted.fixtures.cleanVertical.executions[0].classification.unexecutedMarkedAsAssertionFailure = true;
  expectInvalid(unexecuted, "unexecutedMarkedAsAssertionFailure: must remain false");
});

test("infrastructure/readiness failure is not assertion failure", () => {
  const invalid = cloneContract();
  invalid.fixtures.cleanVertical.executions[0].classification.infrastructureFailureAsAssertionFailure = true;
  expectInvalid(invalid, "infrastructureFailureAsAssertionFailure: must remain false");

  const kind = cloneContract();
  kind.fixtures.cleanVertical.executions[0].classification.result = "infrastructure_failure";
  kind.fixtures.cleanVertical.executions[0].classification.failureKind = "assertion";
  expectInvalid(kind, "infrastructure result requires infrastructure/readiness kind");
});

test("approved retry preserves original attempts and classifies flaky", () => {
  const invalid = cloneContract();
  invalid.fixtures.cleanVertical.executions[0].classification.retryApproved = true;
  expectInvalid(invalid, "approved retry must classify aggregate as flaky");

  const missingRetry = cloneContract();
  missingRetry.fixtures.cleanVertical.executions[0].classification.retryApproved = true;
  missingRetry.fixtures.cleanVertical.executions[0].classification.flakyWhenRetried = true;
  expectInvalid(missingRetry, "approved retry requires a retry attempt marked in attempts");
});

test("screenshot video and trace are finalized, hashed, exported and imported", () => {
  const missing = cloneContract();
  missing.fixtures.cleanVertical.executions[0].artifacts.artifactRefs =
    missing.fixtures.cleanVertical.executions[0].artifacts.artifactRefs.filter(
      (artifact) => artifact.kind !== "trace",
    );
  expectInvalid(missing, "missing trace");

  const exportOrder = cloneContract();
  exportOrder.fixtures.cleanVertical.executions[0].artifacts.exportedBeforeRemoval = false;
  expectInvalid(exportOrder, "exportedBeforeRemoval: must remain true");

  const digest = cloneContract();
  digest.fixtures.cleanVertical.executions[0].artifacts.artifactRefs[0].sha256 = "not-a-digest";
  expectInvalid(digest, "must be a lowercase sha256 hex digest");
});

test("control passes and defective variant fails deterministically in every proof", () => {
  const control = cloneContract();
  control.fixtures.cleanVertical.executions[0].classification.result = "failed";
  control.fixtures.cleanVertical.executions[0].classification.failureKind = "assertion";
  expectInvalid(control, "control variant must pass");

  const defective = cloneContract();
  defective.fixtures.cleanVertical.executions[1].classification.result = "infrastructure_failure";
  defective.fixtures.cleanVertical.executions[1].classification.failureKind = "infrastructure";
  expectInvalid(defective, "defective variant must fail as a deterministic assertion failure");

  const missingVariant = cloneContract();
  missingVariant.fixtures.cleanVertical.executions =
    missingVariant.fixtures.cleanVertical.executions.filter(
      (execution) => execution.variant !== "defective",
    );
  expectInvalid(missingVariant, "missing defective variant");
});

test("budget-limited outcome exposes pending work and collection reserve", () => {
  const invalid = cloneContract();
  invalid.fixtures.cleanVertical.executions[0].budget.limitedByBudget = true;
  expectInvalid(invalid, "budget-limited outcome must expose pending work");

  const reserve = cloneContract();
  reserve.fixtures.cleanVertical.executions[0].budget.collectionReserved = false;
  expectInvalid(reserve, "collectionReserved: must remain true");
});

test("assessment preserves dependency composition and honest contract-only accounting", () => {
  expect(assessment).toContain("não** implementa runner");
  expect(assessment).toContain("Contrato ≠ prova");
  expect(assessment).toContain("zero itens são `verified` ou `homologated`");
  expect(assessment).toContain("REV-003");
  expect(assessment).toContain("REV-006");
  expect(assessment).toContain("não contam como homologação");
});
