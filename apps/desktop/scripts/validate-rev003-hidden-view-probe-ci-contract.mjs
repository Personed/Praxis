#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { rev003HiddenViewRequiredStates } from "./rev003-hidden-view-required-states.mjs";
import { validateRev003LinuxX64OwnerScope } from "./rev003-linux-x64-owner-scope.mjs";

export function validateRev003HiddenViewProbeCiContract(document) {
  const errors = [];
  const fail = (message) => errors.push(message);
  if (document?.schemaVersion !== 1) fail("schemaVersion must be 1");
  if (document?.contractKind !== "rev003-hidden-view-probe-ci-execution")
    fail("contractKind mismatch");
  if (
    document?.status !==
    "workflow_implemented_entrypoint_implemented_provisioning_missing_not_executed_not_evidence"
  )
    fail(
      "status must remain workflow/entrypoint implemented, provisioning missing, not executed, not evidence",
    );
  validateRev003LinuxX64OwnerScope(document?.platformScope, errors);

  const workflow = document?.workflow;
  if (workflow?.candidatePath !== ".github/workflows/rev003-hidden-view-probe.yml")
    fail("workflow candidate path mismatch");
  if (workflow?.initialTrigger !== "workflow_dispatch_only_with_explicit_authorization")
    fail("initial trigger must require explicit authorization");
  if (workflow?.authorizationInput !== "RUN_REV003_HIDDEN_VIEW_PROBE")
    fail("authorization input mismatch");
  if (workflow?.scheduledExecutionAllowedBeforeInitialPass !== false)
    fail("scheduled execution before initial pass must remain forbidden");
  if (workflow?.runner !== "ubuntu-latest") fail("workflow runner must be ubuntu-latest");
  if (workflow?.permissions?.contents !== "read" || workflow?.permissions?.actions !== "read")
    fail("workflow permissions must be read-only");
  if (!Number.isInteger(workflow?.timeoutMinutes) || workflow.timeoutMinutes < 30)
    fail("workflow timeout must be bounded and sufficient");

  const preconditions = document?.preconditions;
  for (const key of [
    "packagedRealTauriAppRequired",
    "productiveRuntimeManagerLeaseRequired",
    "reviewRunBrowserDriverRequired",
    "allSixScenarioPlansRequired",
    "displayServerRequired",
    "ffmpegAndFfprobeRequired",
    "artifactExportRootRequired",
    "runtimeDiagnosticsExportRequired",
  ])
    if (preconditions?.[key] !== true) fail(`preconditions.${key} must remain true`);

  const display = document?.displayEnvironment;
  for (const key of [
    "realWindowingSemanticsRequired",
    "xvfbOrNestedCompositorAllowedOnlyIfStatesAreFactuallyInducible",
    "headlessBrowserOnlyForbidden",
    "windowMinimizeHideMustBeObservedThroughIndependentObservable",
    "unsupportedStateMeansInfrastructureInconclusive",
    "simulatedOrAssumedWindowStateForbidden",
    "windowManagerRequiredWhenXvfbUsed",
    "xvfbWithoutWindowManagerForbidden",
    "preflightMustActuallyExerciseMinimizeHideShowBeforeMatrix",
  ])
    if (display?.[key] !== true) fail(`displayEnvironment.${key} must remain true`);

  const gate = document?.inducibilityGate;
  for (const key of [
    "evaluateBeforeScenarioExecution",
    "confirmEachTransitionWithIndependentObservable",
    "stateNotInducibleOrNotConfirmableIsInfrastructureInconclusive",
    "stateInducedButProofArtifactInvalidIsProofFailed",
    "inconclusiveNeverCountsAsPass",
    "inconclusiveBreaksConsecutivePassCounting",
    "preflightFailureMeansInfrastructureInconclusiveBeforeScenarioExecution",
    "preflightTextAssertionForbidden",
  ])
    if (gate?.[key] !== true) fail(`inducibilityGate.${key} must remain true`);

  const probeInterface = document?.probeInterface;
  if (probeInterface?.activationEnv !== "MODUS_REV003_HIDDEN_VIEW_PROBE=1")
    fail("probeInterface.activationEnv mismatch");
  if (probeInterface?.resultPathEnv !== "MODUS_REV003_HIDDEN_VIEW_PROBE_RESULT")
    fail("probeInterface.resultPathEnv mismatch");
  if (probeInterface?.artifactRootEnv !== "MODUS_REV003_HIDDEN_VIEW_PROBE_ARTIFACT_ROOT")
    fail("probeInterface.artifactRootEnv mismatch");
  if (probeInterface?.resultKind !== "rev003-hidden-view-ci-probe-result")
    fail("probeInterface.resultKind mismatch");
  for (const key of [
    "resultWrittenOnlyAfterTerminalOutcome",
    "noResultIsInfrastructureInconclusive",
    "externalCiCorrelationSeparatedFromProductiveProvenance",
    "topLevelRunAndAttemptIdentityForbidden",
    "proofPassRequiresScenarioFactsForAllSixScenarios",
    "scenarioRunAttemptAndCaptureMustBeIndependentPerScenario",
    "githubRunIdAndAttemptMustBePropagatedToPackagedAppAsNonProductiveCorrelation",
    "ciLocalFallbackForbiddenInGitHubActions",
    "externalCorrelationNeverProvenanceSourceOfTruth",
  ])
    if (probeInterface?.[key] !== true) fail(`probeInterface.${key} must remain true`);
  for (const artifact of [
    "runtimeDiagnosticsExport",
    "reviewProvenanceExport",
    "driverWindowDisplayDiagnostics",
    "displayInducibilityPreflight",
    "negativeControlArtifacts",
  ])
    if (!probeInterface?.proofPassSupportingArtifacts?.includes(artifact))
      fail(`probeInterface.proofPassSupportingArtifacts must include ${artifact}`);
  if (
    !display?.acceptedWindowManagers?.includes("openbox") ||
    !display.acceptedWindowManagers.includes("xfwm4")
  )
    fail("acceptedWindowManagers must include openbox and xfwm4");
  if (gate?.artifactRequired !== "display-inducibility-preflight.json")
    fail("inducibilityGate artifactRequired mismatch");
  if (probeInterface?.productiveProbeEntrypointCurrentlyImplemented !== true)
    fail("productive probe entrypoint must be documented as implemented but not executed evidence");

  const execution = document?.executionContract;
  if (
    execution?.scenarioRunner !==
    "orchestrate-rev003-hidden-view-probe.mjs with productive reviewRunBrowserDriver"
  )
    fail("executionContract.scenarioRunner mismatch");
  if (JSON.stringify(execution?.requiredStates) !== JSON.stringify(rev003HiddenViewRequiredStates))
    fail("executionContract.requiredStates must exactly match the six-state matrix");
  if (execution?.captureOwner !== "ReviewRun/RuntimeManager, never visual view ownership")
    fail("capture owner must remain ReviewRun/RuntimeManager");
  for (const step of [
    "start runtime and capture owner",
    "beforeHidden checkpoint",
    "induce factual hidden transition",
    "duringHidden checkpoint",
    "restore factual visible transition",
    "afterHidden checkpoint",
    "finalize artifacts before resource removal",
  ])
    if (!execution?.order?.includes(step)) fail(`execution order missing ${step}`);
  for (const control of [
    "close hosting tab",
    "close workspace",
    "cancel review run",
    "finish review run",
    "remove execution container/resource",
  ])
    if (!execution?.negativeControlsRequired?.includes(control))
      fail(`negative control missing ${control}`);
  if (execution?.forcedContainerRemovalNeverFinalizedProof !== true)
    fail("forced container removal must never be finalized proof");

  const artifacts = document?.rawArtifacts;
  if (artifacts?.uploadBeforeValidationResultKnown !== true)
    fail("raw artifacts must upload regardless of validation outcome");
  for (const artifact of [
    "scenario capture directories",
    "finalized videos",
    "afterHidden screenshots",
    "CDP/browser traces",
    "capture event logs",
    "scenario manifests",
    "runtime diagnostics export",
    "review provenance export",
    "driver/window/display diagnostics",
    "negative control artifacts",
    "assembled evidence document when validation accepts it",
  ])
    if (!artifacts?.required?.includes(artifact)) fail(`raw artifact missing ${artifact}`);
  for (const key of [
    "artifactBytesMeasuredAtExecution",
    "hashesMeasuredAfterCopyAtDestination",
    "noArtifactContentMayBeFabricatedByAssembler",
  ])
    if (artifacts?.[key] !== true) fail(`rawArtifacts.${key} must remain true`);

  const validation = document?.validationGate;
  if (validation?.canonicalValidator !== "validate-rev003-hidden-view-evidence.mjs --root")
    fail("canonical validator mismatch");
  for (const key of [
    "assembledObjectValidatedBeforeWrite",
    "canonicalPostWriteValidationRequired",
    "validateArtifactBytesAndMetadataConsistency",
    "validateFfprobeDurationIndependently",
    "decodeHiddenViewRgbaMarkerIndependently",
    "allSixStatesRequiredForPositiveEvidence",
    "negativeMatrixMustBeMeasured",
    "tripartitionEnforced",
  ])
    if (validation?.[key] !== true) fail(`validationGate.${key} must remain true`);

  const failure = document?.failureClassification;
  if (failure?.infrastructureInconclusiveNeverCountsAsProof !== true)
    fail("infrastructure inconclusive must never count as proof");
  if (failure?.infrastructureInconclusiveBreaksConsecutivePassCounting !== true)
    fail("infrastructure inconclusive must break consecutive pass counting");
  for (const key of ["proof_pass", "proof_failed", "infrastructure_inconclusive"])
    if (typeof failure?.[key] !== "string" || failure[key].length === 0)
      fail(`failureClassification.${key} definition required`);

  const dependencies = document?.productionDependencies;
  for (const key of [
    "provenanceProvisioningImplementationRequired",
    "displayInducibilityPreflightImplementationRequired",
    "negativeControlsExecutorImplementationRequired",
    "bootOrderingBeforeProvisioningImplementationRequired",
    "workflowMustRemainInconclusiveUntilDependenciesExist",
    "probeSideWorkflowAdaptationIsNotProductionImplementation",
  ])
    if (dependencies?.[key] !== true) fail(`productionDependencies.${key} must remain true`);

  for (const key of [
    "productWideReady",
    "multiplatformSupport",
    "rev003Homologated",
    "hiddenViewHomologated",
    "temporalStability",
    "probeExecuted",
    "hiddenViewEvidence",
  ])
    if (document?.claims?.[key] !== false) fail(`claims.${key} must remain false`);
  for (const key of [
    "directPushToMainForbidden",
    "scoreboardReflectionRequiresNormalExactShaPr",
    "passIsLinuxX64ProbeEvidenceOnly",
    "zeroClaimUntilCompleteValidationPasses",
  ])
    if (document?.publication?.[key] !== true) fail(`publication.${key} must remain true`);
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = validateRev003HiddenViewProbeCiContract(
    JSON.parse(readFileSync(process.argv[2], "utf8")),
  );
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
