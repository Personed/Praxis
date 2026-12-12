#!/usr/bin/env node

import { readFileSync } from "node:fs";

import { validateRev003LinuxX64OwnerScope } from "./rev003-linux-x64-owner-scope.mjs";

function fail(errors, message) {
  errors.push(message);
}

function requireTrue(document, key, errors) {
  if (document.claims?.[key] !== false)
    fail(errors, `claims.${key}: must remain false in this contract`);
}

function requireArray(value, expected, label, errors) {
  if (!Array.isArray(value)) {
    fail(errors, `${label}: must be an array`);
    return;
  }
  for (const item of expected) if (!value.includes(item)) fail(errors, `${label}: missing ${item}`);
}

export function validateRev003ConsumerConvergenceContract(document) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.status !== "runtime_consumer_implemented_no_consumer_evidence")
    fail(errors, "status must remain runtime_consumer_implemented_no_consumer_evidence");
  if (
    document?.implementationStatus?.runtimeProvenancePersistence !==
    "productive_persistence_implemented_no_consumer_evidence"
  )
    fail(
      errors,
      "implementationStatus.runtimeProvenancePersistence must remain productive_persistence_implemented_no_consumer_evidence",
    );
  for (const key of [
    "provenanceSchemaMigrationSafety",
    "kiriEnabledConfiguration",
    "asyncGate",
    "leaseCoverage",
    "consumerCancelledSemantics",
    "sqlFixturePolicy",
    "reviewStartRequestedDefinition",
  ])
    if (
      typeof document?.implementationDecisions?.[key] !== "string" ||
      document.implementationDecisions[key].length === 0
    )
      fail(
        errors,
        `implementationDecisions.${key}: must be a non-empty factual documentation string`,
      );
  if (
    typeof document?.implementationDecisions?.reviewStartRequestedDefinition === "string" &&
    !document.implementationDecisions.reviewStartRequestedDefinition.includes(
      "dispatch/start of reviewer execution after the readiness gate",
    )
  )
    fail(
      errors,
      "implementationDecisions.reviewStartRequestedDefinition: must define review_start_requested as the factual reviewer dispatch after the readiness gate",
    );
  if (
    typeof document?.implementationDecisions?.sqlFixturePolicy === "string" &&
    !document.implementationDecisions.sqlFixturePolicy.includes("real IPC/product paths")
  )
    fail(
      errors,
      "implementationDecisions.sqlFixturePolicy: must restrict disposable SQL fixtures to setup with real IPC/product review start and model execution",
    );
  validateRev003LinuxX64OwnerScope(document?.platformScope, errors);
  if (
    document?.claimBoundary?.excluded !==
    "agent workload execution inside the Kiri runtime or container"
  )
    fail(errors, "claimBoundary.excluded must keep workload-in-runtime outside REV-003");
  if (document?.claimBoundary?.silentInferenceForbidden !== true)
    fail(errors, "silent inference must be forbidden");
  if (document?.preparationFailurePolicy?.mode !== "fail_closed_with_diagnostics")
    fail(errors, "preparation failure must be fail_closed_with_diagnostics");
  for (const [key, value] of [
    ["silentLocalExecutionFallback", false],
    ["localHeuristicsAreReviewResult", false],
  ])
    if (document?.preparationFailurePolicy?.[key] !== value)
      fail(errors, `preparationFailurePolicy.${key}: invalid`);
  if (
    document?.preparationFailurePolicy?.requiredLocalHeuristicLabel !== "local-analysis-not-review"
  )
    fail(errors, "local heuristics require the local-analysis-not-review label");
  requireArray(
    document?.requiredProvenance,
    [
      "reviewId",
      "consumerId",
      "operationId",
      "artifactVersion",
      "artifactDigest",
      "manifestSelected",
      "runtimeEventRefs",
      "diagnosticRefs",
      "leaseCancelOutcome",
    ],
    "requiredProvenance",
    errors,
  );
  requireArray(
    document?.requiredPositiveEvidence,
    [
      "packaged_tauri_linux_x64",
      "real_reverse_rpc_boundary",
      "product_ipc_or_ui_review_start",
      "controlled_deterministic_model",
      "runtime_preparation_ready_before_review",
      "provenance_persisted_and_correlated",
      "no_silent_local_fallback",
    ],
    "requiredPositiveEvidence",
    errors,
  );
  requireArray(
    document?.requiredNegativeControls,
    [
      "bridge_unavailable",
      "malformed_runtime_payload",
      "preparation_blocked",
      "consumer_cancelled",
      "process_crash_and_restart",
      "preparation_timeout",
      "lease_release_observed",
    ],
    "requiredNegativeControls",
    errors,
  );
  for (const key of [
    "runtimeFailureNeverProducesReviewIssuesAsReviewResult",
    "infrastructureFailureIsNotProofFailure",
    "infrastructureFailureIsNotProofPass",
    "controlledModelOutputIsNotProductModelQualityEvidence",
  ])
    if (document?.reviewResultIntegrity?.[key] !== true)
      fail(errors, `reviewResultIntegrity.${key}: must remain true`);
  if (
    document?.homologationScope?.finalRev003Homologation !== "linux_x64_only_by_owner_decision" ||
    document?.homologationScope?.multiplatform !==
      "documented_out_of_scope_debt_not_homologation_blocker" ||
    document?.homologationScope?.hiddenViewTemporalAndConsumerConvergenceStillRequired !== true ||
    document?.homologationScope?.futureMultiplatformExpansionRequiresNewFullProfileProof !== true
  )
    fail(errors, "homologationScope must preserve the explicit Linux x64 owner decision");
  for (const key of [
    "productWideReady",
    "multiplatformSupport",
    "rev003Homologated",
    "agentWorkloadSandboxedInRuntime",
    "consumerConvergenceHomologated",
  ])
    requireTrue(document, key, errors);
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = validateRev003ConsumerConvergenceContract(
    JSON.parse(readFileSync(process.argv[2], "utf8")),
  );
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
