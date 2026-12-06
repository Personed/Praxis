#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { rev003HiddenViewRequiredStates } from "./rev003-hidden-view-required-states.mjs";
import { validateRev003LinuxX64OwnerScope } from "./rev003-linux-x64-owner-scope.mjs";

function requireTrue(errors, object, key, prefix) {
  if (object?.[key] !== true) errors.push(`${prefix}.${key} must remain true`);
}

export function validateRev003HiddenViewProbeEntrypointContract(document) {
  const errors = [];
  if (document?.schemaVersion !== 1) errors.push("schemaVersion must be 1");
  if (document?.contractKind !== "rev003-hidden-view-probe-entrypoint")
    errors.push("contractKind mismatch");
  if (document?.status !== "implemented_probe_only_not_executed_not_evidence")
    errors.push("status must remain implemented probe-only/not executed/not evidence");
  validateRev003LinuxX64OwnerScope(document?.platformScope, errors);

  const activation = document?.activation;
  if (activation?.activationEnv !== "MODUS_REV003_HIDDEN_VIEW_PROBE=1")
    errors.push("activation.activationEnv mismatch");
  if (activation?.resultPathEnv !== "MODUS_REV003_HIDDEN_VIEW_PROBE_RESULT")
    errors.push("activation.resultPathEnv mismatch");
  if (activation?.artifactRootEnv !== "MODUS_REV003_HIDDEN_VIEW_PROBE_ARTIFACT_ROOT")
    errors.push("activation.artifactRootEnv mismatch");
  if (activation?.provenanceEnv !== "MODUS_REV003_HIDDEN_VIEW_PROBE_PROVENANCE")
    errors.push("activation.provenanceEnv mismatch");
  const expectedProvisioningEnvs = {
    provisioningEnv: "MODUS_REV003_HIDDEN_VIEW_PROBE_PROVISION=1",
    provisioningWorkspaceRootEnv: "MODUS_REV003_HIDDEN_VIEW_PROBE_WORKSPACE_ROOT",
    provisioningOutputEnv: "MODUS_REV003_HIDDEN_VIEW_PROBE_PROVENANCE_OUTPUT",
    provisioningNegativeControlsEnv: "MODUS_REV003_HIDDEN_VIEW_PROBE_NEGATIVE_CONTROLS",
    provisioningExecuteNegativeControlsEnv:
      "MODUS_REV003_HIDDEN_VIEW_PROBE_EXECUTE_NEGATIVE_CONTROLS",
  };
  for (const [key, expected] of Object.entries(expectedProvisioningEnvs))
    if (activation?.[key] !== expected) errors.push(`activation.${key} mismatch`);
  for (const key of ["provisioningAdmissionFactsEnv", "provisioningStopContractEnv"])
    if (key in (activation ?? {}))
      errors.push(`activation.${key} is forbidden; admission/stop facts are derived internally`);
  for (const key of [
    "provisioningAdmissionFactsDerivedInternallyByProductiveProvisioning",
    "provisioningStopContractLifecycleFactsDerivedFromMeasuredNegativeControls",
    "externalAdmissionOrStopContractEnvSurfaceForbidden",
  ])
    requireTrue(errors, activation, key, "activation");
  requireTrue(
    errors,
    activation,
    "provisioningModeNeverRunsProbeEntrypointConcurrently",
    "activation",
  );
  for (const key of [
    "explicitSidecarEnvPassThroughRequired",
    "activationAfterRpcDatabaseIpcAndNativeWindowMonitor",
    "normalProductRuntimeServicesRequired",
    "probeMustTerminateAfterTerminalResult",
  ])
    requireTrue(errors, activation, key, "activation");

  const packaging = document?.packaging;
  for (const key of [
    "entrypointCompiledIntoPackagedSidecarOrExplicitlyPackagedResource",
    "fixturePackagedOrServedByProduct",
    "orchestrationCanonicalValidatorReuseRequired",
    "developmentCheckoutOnlyDependencyForbidden",
  ])
    requireTrue(errors, packaging, key, "packaging");

  const provenance = document?.provenance;
  for (const key of [
    "realWorkspaceRequired",
    "realPrimaryConversationRequired",
    "realAlternateConversationRequiredForConversationSwitch",
    "realAgentSessionRunAndMessageRequired",
    "probeControlledModelOriginMustBeExplicitlyCategorized",
    "originSessionUserSelectionImitationForbidden",
    "controlledProbeSelectionNeverClaimsUserWorkload",
    "reviewRunAdmittedThroughReviewLedgerStore",
    "runningLifecycleReachedThroughLedgerTransitions",
    "snapshotIdsMustReferencePersistedProductSnapshots",
    "snapshotIdsMustResolveToCanonicalPersistedArtifacts",
    "snapshotCanonicalArtifactValidationRequiredBeforeAdmission",
    "snapshotHashMustBeComputedFromPersistedArtifactBytes",
    "snapshotIdConsistencyAloneInsufficient",
    "childSessionIdMustReferencePersistedProductSession",
    "directSqlFabricationForbidden",
    "provisioningMustUseProductServiceOrProductIpcChain",
    "provisioningOuterCiFabricationForbidden",
    "randomOrPlaceholderIdsForbidden",
    "probeOriginMustBeExplicitlyLabeledWithoutClaimingUserWorkload",
    "workloadInRuntimeNotRequiredForRev003",
    "externallyProvisionedBeforeEntrypointExecution",
    "sixIndependentRunningReviewRunScopesRequired",
    "provisionedManifestValidatedAgainstLiveStoresBeforePublication",
  ])
    requireTrue(errors, provenance, key, "provenance");
  if (provenance?.probeControlledModelOriginCategory !== "origin-session-probe-controlled")
    errors.push("probeControlledModelOriginCategory must be origin-session-probe-controlled");
  for (const key of [
    "probeControlledAdmissionFactsDerivedInternally",
    "probeControlledSentinelValuesAreAuditCategoriesNotPlaceholders",
  ])
    requireTrue(errors, provenance, key, "provenance");
  if (
    provenance?.probeControlledEnvironmentProfileIdPrefix !==
    "rev003-hidden-view-probe-environment:"
  )
    errors.push("probeControlledEnvironmentProfileIdPrefix mismatch");
  if (provenance?.probeControlledPolicySnapshotIdPrefix !== "rev003-hidden-view-probe-policy:")
    errors.push("probeControlledPolicySnapshotIdPrefix mismatch");
  const noModel = provenance?.probeControlledNoModelSelection;
  if (
    noModel?.providerId !== "rev003-probe-controlled-no-user-workload" ||
    noModel?.modelId !== "no-model-execution" ||
    noModel?.effortId !== "not-applicable"
  )
    errors.push("probeControlledNoModelSelection sentinel category mismatch");
  for (const key of [
    "categoryIsExplicitlyNotARealModelExecutionClaim",
    "allowedOnlyBecauseWorkloadInRuntimeNotRequired",
    "neverPresentedAsUserModelSelection",
  ])
    requireTrue(errors, noModel, key, "provenance.probeControlledNoModelSelection");

  const stopContract = document?.stopContract;
  for (const key of [
    "lifecycleTriggerFactsMeasuredByNegativeControlsBeforeMatrix",
    "externalStopContractInputForbidden",
    "closeHostingTabStopsCaptureMeasuredByCloseHostingTabNegativeControl",
    "closeWorkspaceStopsCaptureMeasuredByCloseWorkspaceNegativeControl",
    "cancelOrCompleteRunStopsCaptureMeasuredByCancelAndCompleteNegativeControls",
    "containerRemovalStopsCaptureMeasuredByContainerRemovalNegativeControl",
    "hiddenStateAloneStopsCaptureIsExecutionInvariantNotPreexecutionInput",
    "conversationSwitchWithinSameRunStopsCaptureIsExecutionInvariantNotPreexecutionInput",
    "hiddenContinuationInvariantsVerifiedDuringScenarioExecution",
    "preExecutionHiddenContinuationDeclarationsForbidden",
    "provisioningNeverHardcodesHiddenContinuationFacts",
  ])
    requireTrue(errors, stopContract, key, "stopContract");

  const execution = document?.executionComposition;
  for (const key of [
    "useCreateReviewRunHiddenViewDriver",
    "useProductiveReviewRunBrowserRunner",
    "useOrchestrateHiddenViewProbe",
    "allSixStatesRequired",
    "runtimeManagerLeaseRequired",
    "initialBoundsMeasuredFromRealSurface",
    "initialBoundsRendererPostLayoutMeasurementRequired",
    "directVirtualWindowOrShimBoundsAreNotMeasurement",
    "initialBoundsMismatchBeforeCaptureFailsClosed",
    "measurementOnlyTabPerformsNoUserWorkload",
  ])
    requireTrue(errors, execution, key, "executionComposition");
  if (execution?.captureOwner !== "ReviewRun/RuntimeManager, never visual view ownership")
    errors.push("capture owner must remain ReviewRun/RuntimeManager");
  if (JSON.stringify(execution?.requiredStates) !== JSON.stringify(rev003HiddenViewRequiredStates))
    errors.push("executionComposition.requiredStates must exactly match the six-state matrix");

  const artifacts = document?.supportingArtifacts;
  for (const key of [
    "runtimeDiagnosticsExportRequired",
    "reviewProvenanceExportRequired",
    "driverWindowDisplayDiagnosticsRequired",
    "displayInducibilityPreflightArtifactRequired",
    "negativeControlArtifactsRequired",
    "artifactBytesMeasuredAtExecution",
    "rawArtifactRootMustStayWithinRequestedRoot",
    "artifactReferencesResolveRelativeToRawArtifactRoot",
    "artifactReferenceEscapeForbidden",
    "negativeControlExecutorAvailable",
    "negativeControlExecutorUsesIndependentWorkspaceRunAttemptTabCapturePerTrigger",
    "closeWorkspaceProductiveTriggerImplemented",
    "containerRemovalProductiveTriggerImplemented",
  ])
    requireTrue(errors, artifacts, key, "supportingArtifacts");

  const outcome = document?.outcomeMapping;
  if (outcome?.resultKind !== "rev003-hidden-view-ci-probe-result")
    errors.push("outcomeMapping.resultKind mismatch");
  for (const key of [
    "atomicTemporaryWriteThenRenameRequired",
    "resultWrittenOnlyAfterTerminalOutcome",
    "driverProofOutcomePreserved",
    "unclassifiedEntrypointFailureIsInfrastructureInconclusive",
    "infrastructureInconclusiveNeverCountsAsProof",
    "infrastructureInconclusiveBreaksConsecutivePassCounting",
    "proofPassRequiresEvidenceDocumentAndSupportingArtifacts",
    "externalCiCorrelationSeparatedFromProductiveProvenance",
    "topLevelRunAndAttemptIdentityForbidden",
    "proofPassRequiresScenarioFactsForAllSixScenarios",
    "scenarioRunAttemptAndCaptureMustBeIndependentPerScenario",
    "zeroClaimUntilCompleteValidationPasses",
  ])
    requireTrue(errors, outcome, key, "outcomeMapping");

  const cleanup = document?.cleanup;
  for (const key of [
    "restoreWindowAndConversationBestEffortRequired",
    "closeProbeTabsBestEffortRequired",
    "releaseRuntimeLeaseRequired",
    "cleanupFailureAfterConfirmedTransitionIsProofFailedWhenItInvalidatesArtifacts",
    "cleanupFailureBeforeConfirmationIsInfrastructureInconclusive",
  ])
    requireTrue(errors, cleanup, key, "cleanup");

  for (const key of [
    "productWideReady",
    "multiplatformSupport",
    "rev003Homologated",
    "hiddenViewHomologated",
    "temporalStability",
    "probeExecuted",
    "hiddenViewEvidence",
  ])
    if (document?.claims?.[key] !== false) errors.push(`claims.${key} must remain false`);
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = validateRev003HiddenViewProbeEntrypointContract(
    JSON.parse(readFileSync(process.argv[2], "utf8")),
  );
  if (!result.valid) {
    for (const error of result.errors) console.error(error);
    process.exit(1);
  }
  console.log("REV-003 hidden-view probe entrypoint contract valid");
}
