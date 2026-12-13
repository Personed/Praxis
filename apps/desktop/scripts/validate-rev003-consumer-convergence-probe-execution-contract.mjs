#!/usr/bin/env node

import { readFileSync } from "node:fs";

import { validateRev003LinuxX64OwnerScope } from "./rev003-linux-x64-owner-scope.mjs";

function fail(errors, message) {
  errors.push(message);
}

function requireTrue(value, label, errors) {
  if (value !== true) fail(errors, `${label}: must remain true`);
}

function requireFalse(value, label, errors) {
  if (value !== false) fail(errors, `${label}: must remain false`);
}

function requireArray(value, expected, label, errors) {
  if (!Array.isArray(value)) {
    fail(errors, `${label}: must be an array`);
    return;
  }
  for (const item of expected) if (!value.includes(item)) fail(errors, `${label}: missing ${item}`);
}

export function validateRev003ConsumerConvergenceProbeExecutionContract(document) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.contractKind !== "rev003-consumer-convergence-probe-execution")
    fail(errors, "contractKind mismatch");
  if (document?.status !== "design_contract_not_implemented_not_evidence")
    fail(errors, "status must remain design-only and not evidence");
  validateRev003LinuxX64OwnerScope(document?.platformScope, errors);

  const boundary = document?.probeBoundary;
  if (boundary?.activationEnv !== "MODUS_REV003_CONSUMER_PROBE=1")
    fail(errors, "probe boundary activation env mismatch");
  if (boundary?.resultPathEnv !== "MODUS_REV003_CONSUMER_PROBE_RESULT")
    fail(errors, "probe boundary result env mismatch");
  if (boundary?.artifactRootEnv !== "MODUS_REV003_CONSUMER_PROBE_ARTIFACT_ROOT")
    fail(errors, "probe boundary artifact env mismatch");
  for (const key of [
    "separateFromHiddenViewBoundary",
    "inertOutsideProbeMode",
    "tauriMustForwardOnlyExplicitProbeEnvs",
    "reverseRpcTokenNeverWrittenToArtifacts",
  ])
    requireTrue(boundary?.[key], `probeBoundary.${key}`, errors);

  const ipc = document?.productIpcBoundary;
  for (const key of [
    "realTransportRequired",
    "internalSidecarSelfCallForbidden",
    "directStartAgentReviewCallForbidden",
    "directSqlOrStoreWriteForbidden",
    "productIpcSelfCallNeverEvidence",
  ])
    requireTrue(ipc?.[key], `productIpcBoundary.${key}`, errors);
  requireArray(
    ipc?.acceptedTransports,
    [
      "renderer_or_host_to_sidecar_websocket_rpc_dispatch",
      "productive_tauri_command_forwarded_to_sidecar",
    ],
    "productIpcBoundary.acceptedTransports",
    errors,
  );

  const positive = document?.positiveExecution;
  for (const key of [
    "packagedTauriLinuxX64Required",
    "isolatedHomeAndUserDataRequired",
    "realReverseRpcBoundaryRequired",
    "realProductDatabaseRequired",
    "realGitWorkspaceWithControlledDiffRequired",
    "controlledDeterministicModelRequired",
    "controlledModelConfiguredThroughProductSurface",
    "controlledModelOutputIsNotProductModelQualityEvidence",
    "reviewStartMustUseProductIpcOrUi",
    "runtimeReadyBeforeReviewRequired",
    "runtimeEventsDurableRequired",
    "canonicalProvenanceExportRequired",
    "canonicalDiagnosticsExportRequired",
    "leaseReleaseObservedRequired",
    "noSilentLocalFallbackRequired",
    "manualCiCorrelationNeverProductiveProvenance",
  ])
    requireTrue(positive?.[key], `positiveExecution.${key}`, errors);
  if (positive?.operationReadyStage !== "verify_capabilities")
    fail(errors, "positiveExecution.operationReadyStage must be verify_capabilities");

  const negative = document?.negativeControls;
  requireArray(
    negative?.required,
    [
      "bridge_unavailable",
      "malformed_runtime_payload",
      "preparation_blocked",
      "consumer_cancelled",
      "process_crash_and_restart",
      "preparation_stall",
      "lease_release_observed",
    ],
    "negativeControls.required",
    errors,
  );
  for (const key of [
    "factualMechanismRequired",
    "textualArtifactsForbidden",
    "missingMechanismIsExplicitProductionDependency",
    "preparationTimeoutRequiresInducibleStallNotNaturalWait",
    "processCrashRestartMustPreserveRealUserDataAndObserveReconciliation",
    "malformedPayloadMustUseRealReverseRpcRequest",
    "uninducibleControlIsInfrastructureInconclusive",
  ])
    requireTrue(negative?.[key], `negativeControls.${key}`, errors);

  const evidence = document?.evidenceAndOutcome;
  for (const key of [
    "rawArtifactsExportedBeforeValidation",
    "artifactBytesMeasuredAtExecution",
    "artifactRootContainmentRequired",
    "canonicalAssemblerAndValidatorRequired",
    "proofPassRequiresPositiveAndAllNegativeControls",
    "proofFailedRequiresExecutedConsumerPathViolation",
    "infrastructureInconclusiveNeverCountsAsProof",
    "infrastructureInconclusiveBreaksConsecutivePassCounting",
    "zeroClaimUntilCompleteValidationPasses",
  ])
    requireTrue(evidence?.[key], `evidenceAndOutcome.${key}`, errors);
  requireTrue(evidence?.externalCorrelation?.required, "externalCorrelation.required", errors);
  requireTrue(
    evidence?.externalCorrelation?.nonProductiveCorrelationOnly,
    "externalCorrelation.nonProductiveCorrelationOnly",
    errors,
  );
  requireTrue(
    evidence?.externalCorrelation?.topLevelCiIdentityForbidden,
    "externalCorrelation.topLevelCiIdentityForbidden",
    errors,
  );
  if (
    evidence?.externalCorrelation?.provenanceSourceOfTruth !==
    "consumer_convergence_productive_execution_facts"
  )
    fail(errors, "externalCorrelation.provenanceSourceOfTruth mismatch");

  const workflow = document?.workflow;
  if (workflow?.manualAuthorizationInput !== "RUN_REV003_CONSUMER_PROBE")
    fail(errors, "workflow manual authorization input mismatch");
  for (const key of [
    "linuxX64Only",
    "scheduledTemporalEvidenceForbiddenUntilInitialProof",
    "workflowDispatchOperationalTestDoesNotCountAsEvidence",
    "rawArtifactUploadRequiredRegardlessOfOutcome",
    "noDirectPushOrSelfCertification",
  ])
    requireTrue(workflow?.[key], `workflow.${key}`, errors);

  requireArray(
    document?.productionDependencies,
    [
      "controlled deterministic model configuration through a normal product surface",
      "product_ipc trigger implementation over real host/renderer-to-sidecar transport",
      "factual inducer for preparation_blocked",
      "factual inducible NON-terminal bounded stall mechanism for preparation_stall (behavior-during-stall; the productive 60-minute timeout firing is covered by static verification, never shortened)",
      "crash/restart harness preserving real user data and exposing reconciliation evidence",
    ],
    "productionDependencies",
    errors,
  );
  for (const key of [
    "productWideReady",
    "multiplatformSupport",
    "rev003Homologated",
    "consumerConvergenceHomologated",
    "agentWorkloadSandboxedInRuntime",
    "consumerProbeExecuted",
    "temporalStability",
  ])
    requireFalse(document?.claims?.[key], `claims.${key}`, errors);
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = validateRev003ConsumerConvergenceProbeExecutionContract(
    JSON.parse(readFileSync(process.argv[2], "utf8")),
  );
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
