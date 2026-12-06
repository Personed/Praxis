import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { validateRev003HiddenViewExecutionComposerContract } from "./validate-rev003-hidden-view-execution-composer-contract.mjs";

const contract = JSON.parse(
  readFileSync(
    new URL(
      "../../../docs/super-reviewer/rev003-hidden-view-execution-composer-contract.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

function invalid(mutate, message) {
  const document = structuredClone(contract);
  mutate(document);
  const result = validateRev003HiddenViewExecutionComposerContract(document);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain(message);
}

test("execution composer contract is structurally valid without evidence or homologation", () => {
  const result = validateRev003HiddenViewExecutionComposerContract(contract);
  expect(result.errors).toEqual([]);
  expect(result.valid).toBe(true);
  expect(contract.claims.rev003Homologated).toBe(false);
});

test("fabricated or unverifiable execution inputs are rejected", () => {
  invalid((document) => {
    document.productiveFacts.zeroFabricationOfAnyExecutionInput = false;
  }, "zeroFabricationOfAnyExecutionInput");
  invalid((document) => {
    document.productiveFacts.initialBoundsMeasuredFromRealSurface = false;
  }, "initialBoundsMeasuredFromRealSurface");
  invalid((document) => {
    document.productiveFacts.provenanceManifestValidatedAgainstLiveStores = false;
  }, "provenanceManifestValidatedAgainstLiveStores");
  invalid((document) => {
    document.productiveFacts.provenanceManifestPresenceAloneCannotAuthorizeExecution = false;
  }, "provenanceManifestPresenceAloneCannotAuthorizeExecution");
  invalid((document) => {
    document.productiveFacts.provenanceManifestMustReferenceSameReviewRunScope = false;
  }, "provenanceManifestMustReferenceSameReviewRunScope");
  invalid((document) => {
    document.productiveFacts.staleOrUnsupportedProvenanceManifestIsInfrastructureInconclusive = false;
  }, "staleOrUnsupportedProvenanceManifestIsInfrastructureInconclusive");
  invalid((document) => {
    document.productiveFacts.provenanceManifestMustProvideIndependentScopeForEachScenario = false;
  }, "provenanceManifestMustProvideIndependentScopeForEachScenario");
  invalid((document) => {
    document.productiveFacts.reviewRunReuseAcrossScenariosForbidden = false;
  }, "reviewRunReuseAcrossScenariosForbidden");
  invalid((document) => {
    document.productiveFacts.attemptIdMustBeCreatedThroughProductiveExecutionStore = false;
  }, "attemptIdMustBeCreatedThroughProductiveExecutionStore");
  invalid((document) => {
    document.productiveFacts.preStartedAttemptFailureBeforeCaptureMustBeSettledFailed = false;
  }, "preStartedAttemptFailureBeforeCaptureMustBeSettledFailed");
  invalid((document) => {
    document.productiveFacts.runAndAttemptIdentityIsPerScenario = false;
  }, "runAndAttemptIdentityIsPerScenario");
  invalid((document) => {
    document.productiveFacts.driverScenarioResultMustCarryFactualRunAndAttempt = false;
  }, "driverScenarioResultMustCarryFactualRunAndAttempt");
  invalid((document) => {
    document.productiveFacts.productionRawExportManifestMustCorroborateScenarioRunAndAttempt = false;
  }, "productionRawExportManifestMustCorroborateScenarioRunAndAttempt");
  invalid((document) => {
    document.productiveFacts.externalCiCorrelationSeparatedFromProductiveProvenance = false;
  }, "externalCiCorrelationSeparatedFromProductiveProvenance");
  invalid((document) => {
    document.productiveFacts.anyMissingOrUnverifiableFactIsInfrastructureInconclusive = false;
  }, "anyMissingOrUnverifiableFactIsInfrastructureInconclusive");
});

test("integration boundary exposes the provenance env without treating file presence as proof", () => {
  expect(contract.integrationBoundary.provenanceEnv).toBe(
    "MODUS_REV003_HIDDEN_VIEW_PROBE_PROVENANCE",
  );
  expect(contract.productiveFacts.provenanceManifestPresenceAloneCannotAuthorizeExecution).toBe(
    true,
  );
});

test("static or settled execution reuse across scenarios is forbidden", () => {
  invalid((document) => {
    document.composition.executionForScenarioResolvedImmediatelyBeforeDispatch = false;
  }, "executionForScenarioResolvedImmediatelyBeforeDispatch");
  invalid((document) => {
    document.composition.staticExecutionReuseAcrossScenariosForbidden = false;
  }, "staticExecutionReuseAcrossScenariosForbidden");
  invalid((document) => {
    document.composition.settledAttemptReuseForbidden = false;
  }, "settledAttemptReuseForbidden");
  invalid((document) => {
    document.composition.reviewRunPerScenarioRequired = false;
  }, "reviewRunPerScenarioRequired");
  invalid((document) => {
    document.composition.settledReviewRunReuseForbidden = false;
  }, "settledReviewRunReuseForbidden");
});

test("weakened outcome mapping, canonical validation or anti-inflation claims are rejected", () => {
  invalid((document) => {
    document.evidenceAndOutcome.canonicalValidatorRequired = false;
  }, "canonicalValidatorRequired");
  invalid((document) => {
    document.evidenceAndOutcome.zeroClaimUntilCompleteValidationPasses = false;
  }, "zeroClaimUntilCompleteValidationPasses");
  invalid((document) => {
    document.claims.hiddenViewHomologated = true;
  }, "claims.hiddenViewHomologated");
});
