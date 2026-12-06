#!/usr/bin/env node

import { readFileSync } from "node:fs";

import { rev003HiddenViewRequiredStates } from "./rev003-hidden-view-required-states.mjs";
import { validateRev003LinuxX64OwnerScope } from "./rev003-linux-x64-owner-scope.mjs";

function fail(errors, message) {
  errors.push(message);
}

function requireTrue(errors, object, key, prefix) {
  if (object?.[key] !== true) errors.push(`${prefix}.${key} must remain true`);
}

export function validateRev003HiddenViewExecutionComposerContract(document) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.contractKind !== "rev003-hidden-view-execution-composer")
    fail(errors, "contractKind must be rev003-hidden-view-execution-composer");
  if (document?.status !== "implemented_probe_only_not_executed_not_evidence")
    fail(errors, "status must remain implemented_probe_only_not_executed_not_evidence");
  validateRev003LinuxX64OwnerScope(document?.platformScope, errors);

  for (const key of [
    "usesPackagedProbeBoundaryFrom1083",
    "doesNotModifyProductionInThisContract",
    "fixtureServedByPackagedBoundary",
  ])
    requireTrue(errors, document?.integrationBoundary, key, "integrationBoundary");

  for (const key of [
    "reviewRunAdmittedThroughRealLedger",
    "runningLifecycleReachedThroughRealLedgerTransitions",
    "scopeMustMatchPersistedReviewRun",
    "attemptIdMustComeFromRealExecutionAttempt",
    "artifactRootMustBeRealRequestedProbeArtifactRoot",
    "captureRootMustBeRealProductCaptureRoot",
    "runtimeInputMustBeRealRuntimeManagerInput",
    "runtimeManagerLeaseRequired",
    "realAndVirtualWindowRequired",
    "initialBoundsMeasuredFromRealSurface",
    "conversationIdsMustReferenceRealProductConversations",
    "fixtureUrlMustBeServedLoopbackFact",
    "provenanceManifestValidatedAgainstLiveStores",
    "provenanceManifestPresenceAloneCannotAuthorizeExecution",
    "provenanceManifestMustReferenceSameReviewRunScope",
    "staleOrUnsupportedProvenanceManifestIsInfrastructureInconclusive",
    "provenanceManifestMustProvideIndependentScopeForEachScenario",
    "reviewRunReuseAcrossScenariosForbidden",
    "attemptIdMustBeCreatedThroughProductiveExecutionStore",
    "preStartedAttemptFailureBeforeCaptureMustBeSettledFailed",
    "runAndAttemptIdentityIsPerScenario",
    "driverScenarioResultMustCarryFactualRunAndAttempt",
    "productionRawExportManifestMustCorroborateScenarioRunAndAttempt",
    "externalCiCorrelationSeparatedFromProductiveProvenance",
    "zeroFabricationOfAnyExecutionInput",
    "directSqlFabricationForbidden",
    "randomOrPlaceholderIdsForbidden",
    "syntheticUserWorkloadOrModelSelectionForbidden",
    "anyMissingOrUnverifiableFactIsInfrastructureInconclusive",
  ])
    requireTrue(errors, document?.productiveFacts, key, "productiveFacts");

  for (const key of [
    "useCreateReviewRunHiddenViewScenarioDriver",
    "useProductiveReviewRunBrowserRunner",
    "useOrchestrateHiddenViewProbe",
    "executionForScenarioResolvedImmediatelyBeforeDispatch",
    "staticExecutionReuseAcrossScenariosForbidden",
    "settledAttemptReuseForbidden",
    "reviewRunPerScenarioRequired",
    "settledReviewRunReuseForbidden",
    "allSixStatesRequired",
    "captureStartsBeforeFirstPageMutation",
    "artifactAndCaptureRootsContainedInProbeArtifactRoot",
  ])
    requireTrue(errors, document?.composition, key, "composition");
  if (
    JSON.stringify(document?.composition?.requiredStates) !==
    JSON.stringify(rev003HiddenViewRequiredStates)
  )
    fail(errors, "composition.requiredStates must exactly match the six-state matrix");

  for (const key of [
    "negativeControlMatrixMeasured",
    "canonicalPackagingAndAssemblerRequired",
    "canonicalValidatorRequired",
    "driverProofOutcomePreserved",
    "unclassifiedComposerFailureIsInfrastructureInconclusive",
    "infrastructureInconclusiveNeverCountsAsProof",
    "proofPassRequiresCompleteCanonicalValidation",
    "artifactReferencesResolveRelativeToRawArtifactRoot",
    "artifactReferenceEscapeForbidden",
    "zeroClaimUntilCompleteValidationPasses",
  ])
    requireTrue(errors, document?.evidenceAndOutcome, key, "evidenceAndOutcome");

  for (const key of [
    "restoreWindowAndConversationBestEffortRequired",
    "closeProbeTabsBestEffortRequired",
    "releaseRuntimeLeaseRequired",
    "cleanupFailureBeforeConfirmationIsInfrastructureInconclusive",
    "cleanupFailureAfterConfirmedTransitionIsProofFailedWhenItInvalidatesArtifacts",
  ])
    requireTrue(errors, document?.cleanup, key, "cleanup");

  for (const key of [
    "productWideReady",
    "multiplatformSupport",
    "rev003Homologated",
    "hiddenViewHomologated",
    "temporalStability",
  ])
    if (document?.claims?.[key] !== false) fail(errors, `claims.${key} must remain false`);
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const input = process.argv[2];
  if (!input) {
    console.error(
      "usage: node validate-rev003-hidden-view-execution-composer-contract.mjs CONTRACT.json",
    );
    process.exit(2);
  }
  const result = validateRev003HiddenViewExecutionComposerContract(
    JSON.parse(readFileSync(input, "utf8")),
  );
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
