import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { validateRev003HiddenViewProbeCiContract } from "./validate-rev003-hidden-view-probe-ci-contract.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL(
      "../../../docs/super-reviewer/rev003-hidden-view-probe-ci-contract.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

test("hidden-view CI execution contract is valid and remains implemented probe-only without execution or evidence", () => {
  expect(validateRev003HiddenViewProbeCiContract(contract)).toEqual({ valid: true, errors: [] });
});

test("contract forbids unauthenticated scheduling, assumed display state and inflated claims", () => {
  const copy = structuredClone(contract);
  copy.workflow.scheduledExecutionAllowedBeforeInitialPass = true;
  copy.displayEnvironment.simulatedOrAssumedWindowStateForbidden = false;
  copy.claims.rev003Homologated = true;
  const result = validateRev003HiddenViewProbeCiContract(copy);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("scheduled execution");
  expect(result.errors.join("\n")).toContain("simulatedOrAssumedWindowStateForbidden");
  expect(result.errors.join("\n")).toContain("rev003Homologated");
});

test("contract enforces inducibility tripartition and canonical validation", () => {
  const copy = structuredClone(contract);
  copy.inducibilityGate.stateNotInducibleOrNotConfirmableIsInfrastructureInconclusive = false;
  copy.validationGate.decodeHiddenViewRgbaMarkerIndependently = false;
  copy.failureClassification.infrastructureInconclusiveNeverCountsAsProof = false;
  const result = validateRev003HiddenViewProbeCiContract(copy);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("stateNotInducibleOrNotConfirmable");
  expect(result.errors.join("\n")).toContain("decodeHiddenViewRgbaMarkerIndependently");
  expect(result.errors.join("\n")).toContain("never count as proof");
});

test("contract requires complete six-state execution, raw artifacts and publication restraint", () => {
  const copy = structuredClone(contract);
  copy.executionContract.requiredStates = copy.executionContract.requiredStates.slice(1);
  copy.rawArtifacts.required = copy.rawArtifacts.required.filter(
    (artifact) => artifact !== "runtime diagnostics export",
  );
  copy.publication.zeroClaimUntilCompleteValidationPasses = false;
  copy.probeInterface.productiveProbeEntrypointCurrentlyImplemented = false;
  const result = validateRev003HiddenViewProbeCiContract(copy);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("six-state matrix");
  expect(result.errors.join("\n")).toContain("runtime diagnostics export");
  expect(result.errors.join("\n")).toContain("zeroClaimUntilCompleteValidationPasses");
  expect(result.errors.join("\n")).toContain("documented as implemented but not executed evidence");
});

test("contract enforces real window-manager preflight and non-productive CI correlation forwarding", () => {
  const copy = structuredClone(contract);
  copy.displayEnvironment.xvfbWithoutWindowManagerForbidden = false;
  copy.inducibilityGate.preflightTextAssertionForbidden = false;
  copy.probeInterface.ciLocalFallbackForbiddenInGitHubActions = false;
  copy.probeInterface.externalCorrelationNeverProvenanceSourceOfTruth = false;
  const result = validateRev003HiddenViewProbeCiContract(copy);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("xvfbWithoutWindowManagerForbidden");
  expect(result.errors.join("\n")).toContain("preflightTextAssertionForbidden");
  expect(result.errors.join("\n")).toContain("ciLocalFallbackForbiddenInGitHubActions");
  expect(result.errors.join("\n")).toContain("externalCorrelationNeverProvenanceSourceOfTruth");
});

test("contract keeps production dependencies explicit and requires preflight supporting artifact", () => {
  const copy = structuredClone(contract);
  copy.productionDependencies.displayInducibilityPreflightImplementationRequired = false;
  copy.productionDependencies.probeSideWorkflowAdaptationIsNotProductionImplementation = false;
  copy.probeInterface.proofPassSupportingArtifacts =
    copy.probeInterface.proofPassSupportingArtifacts.filter(
      (artifact) => artifact !== "displayInducibilityPreflight",
    );
  const result = validateRev003HiddenViewProbeCiContract(copy);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("displayInducibilityPreflightImplementationRequired");
  expect(result.errors.join("\n")).toContain(
    "probeSideWorkflowAdaptationIsNotProductionImplementation",
  );
  expect(result.errors.join("\n")).toContain("displayInducibilityPreflight");
});
