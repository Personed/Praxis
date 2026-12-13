#!/usr/bin/env node

import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";

import { validateRev003LinuxX64OwnerScope } from "./rev003-linux-x64-owner-scope.mjs";

function fail(errors, message) {
  errors.push(message);
}

function nonEmpty(errors, label, value) {
  if (typeof value !== "string" || value.length === 0)
    fail(errors, `${label}: must be a non-empty string`);
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function timestampMs(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function containedArtifactPath(root, artifactPath) {
  if (typeof artifactPath !== "string" || artifactPath.length === 0) return null;
  if (artifactPath.startsWith("/") || artifactPath.includes("..")) return null;
  try {
    const rootPath = realpathSync(resolve(root));
    const fullPath = realpathSync(resolve(rootPath, artifactPath));
    return fullPath === rootPath || fullPath.startsWith(`${rootPath}${sep}`) ? fullPath : null;
  } catch {
    return null;
  }
}

const artifactRoles = new Set([
  "packaged_install_evidence",
  "reverse_rpc_boundary_evidence",
  "product_review_start_trace",
  "controlled_model_transcript",
  "runtime_diagnostics_export",
  "review_provenance_export",
  "lease_release_evidence",
  "negative_control_evidence",
]);

const requiredArtifactRoles = [
  "packaged_install_evidence",
  "reverse_rpc_boundary_evidence",
  "product_review_start_trace",
  "controlled_model_transcript",
  "runtime_diagnostics_export",
  "review_provenance_export",
  "lease_release_evidence",
];

const positiveEvidenceKeys = [
  "packagedTauriLinuxX64",
  "realReverseRpcBoundary",
  "productIpcOrUiReviewStart",
  "controlledDeterministicModel",
  "runtimePreparationReadyBeforeReview",
  "provenancePersistedAndCorrelated",
  "noSilentLocalFallback",
];

const negativeControlStatuses = Object.freeze({
  bridge_unavailable: "expected_fail_closed_observed",
  malformed_runtime_payload: "expected_fail_closed_observed",
  preparation_blocked: "expected_fail_closed_observed",
  consumer_cancelled: "expected_cancellation_observed",
  process_crash_and_restart: "expected_recovery_observed",
  preparation_stall: "expected_stall_pendency_observed",
  lease_release_observed: "expected_lease_release_observed",
});

function validateArtifactRefs(label, refs, artifactsByRef, errors) {
  if (!Array.isArray(refs) || refs.length === 0) {
    fail(errors, `${label}: non-empty artifact reference list required`);
    return;
  }
  for (const [index, ref] of refs.entries()) {
    if (typeof ref !== "string" || ref.length === 0) {
      fail(errors, `${label}[${index}]: must be a non-empty artifact ref`);
    } else if (!artifactsByRef.has(ref)) {
      fail(errors, `${label}[${index}]: unknown artifact ref ${ref}`);
    }
  }
}

function validateArtifactIndex(document, errors) {
  const artifactsByRef = new Map();
  const artifacts = document?.artifactIndex;
  if (!Array.isArray(artifacts) || artifacts.length === 0) {
    fail(errors, "artifactIndex: non-empty artifact list required");
    return artifactsByRef;
  }
  for (const [index, artifact] of artifacts.entries()) {
    const label = `artifactIndex[${index}]`;
    if (!artifact || typeof artifact !== "object" || Array.isArray(artifact)) {
      fail(errors, `${label}: artifact object required`);
      continue;
    }
    nonEmpty(errors, `${label}.ref`, artifact.ref);
    if (artifactsByRef.has(artifact.ref)) fail(errors, `${label}.ref: duplicate artifact ref`);
    if (!artifactRoles.has(artifact.role)) fail(errors, `${label}.role: unknown artifact role`);
    nonEmpty(errors, `${label}.path`, artifact.path);
    if (!/^[a-f0-9]{64}$/.test(artifact.sha256 ?? ""))
      fail(errors, `${label}.sha256: must be a lowercase sha256 hex digest`);
    if (!Number.isInteger(artifact.sizeBytes) || artifact.sizeBytes <= 0)
      fail(errors, `${label}.sizeBytes: must be a positive integer`);
    if (artifact.measuredAtExecution !== true)
      fail(errors, `${label}.measuredAtExecution: hashes/sizes must be measured at execution time`);
    nonEmpty(errors, `${label}.contentType`, artifact.contentType);
    if (typeof artifact.ref === "string" && artifact.ref.length > 0)
      artifactsByRef.set(artifact.ref, artifact);
  }
  for (const role of requiredArtifactRoles) {
    if (!artifacts.some((artifact) => artifact?.role === role))
      fail(errors, `artifactIndex: missing required role ${role}`);
  }
  for (const role of [
    "runtime_diagnostics_export",
    "review_provenance_export",
    "product_review_start_trace",
    "controlled_model_transcript",
  ]) {
    const count = artifacts.filter((artifact) => artifact?.role === role).length;
    if (count > 1) fail(errors, `artifactIndex: positive evidence requires exactly one ${role}`);
  }
  return artifactsByRef;
}

function requireArtifactRole(label, refs, artifactsByRef, roles, errors) {
  if (!Array.isArray(refs)) return;
  const hasRole = refs.some((ref) => roles.includes(artifactsByRef.get(ref)?.role));
  if (!hasRole)
    fail(errors, `${label}: must reference at least one ${roles.join(" or ")} artifact`);
}

function requireAllArtifactRoles(label, refs, artifactsByRef, roles, errors) {
  for (const role of roles) {
    if (!Array.isArray(refs) || !refs.some((ref) => artifactsByRef.get(ref)?.role === role))
      fail(errors, `${label}: must reference a ${role} artifact`);
  }
}

function validatePositiveEvidence(document, artifactsByRef, errors) {
  const positive = document?.positiveEvidence;
  if (!positive || typeof positive !== "object" || Array.isArray(positive)) {
    fail(errors, "positiveEvidence: object required");
    return;
  }
  for (const key of positiveEvidenceKeys) {
    const evidence = positive[key];
    const label = `positiveEvidence.${key}`;
    if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) {
      fail(errors, `${label}: object required`);
      continue;
    }
    if (evidence.observed !== true) fail(errors, `${label}.observed: must be true`);
    validateArtifactRefs(`${label}.artifactRefs`, evidence.artifactRefs, artifactsByRef, errors);
  }
  const evidenceRoles = {
    packagedTauriLinuxX64: ["packaged_install_evidence"],
    realReverseRpcBoundary: ["reverse_rpc_boundary_evidence"],
    productIpcOrUiReviewStart: ["product_review_start_trace"],
    controlledDeterministicModel: ["controlled_model_transcript"],
    runtimePreparationReadyBeforeReview: [
      "runtime_diagnostics_export",
      "product_review_start_trace",
    ],
    provenancePersistedAndCorrelated: ["review_provenance_export"],
    noSilentLocalFallback: [
      "reverse_rpc_boundary_evidence",
      "review_provenance_export",
      "product_review_start_trace",
    ],
  };
  for (const key of positiveEvidenceKeys) {
    if (key === "runtimePreparationReadyBeforeReview" || key === "noSilentLocalFallback")
      requireAllArtifactRoles(
        `positiveEvidence.${key}.artifactRefs`,
        positive[key]?.artifactRefs,
        artifactsByRef,
        evidenceRoles[key],
        errors,
      );
    else
      requireArtifactRole(
        `positiveEvidence.${key}.artifactRefs`,
        positive[key]?.artifactRefs,
        artifactsByRef,
        evidenceRoles[key],
        errors,
      );
  }
  const start = positive.productIpcOrUiReviewStart;
  if (!["product_ipc", "product_ui"].includes(start?.mechanism))
    fail(
      errors,
      "positiveEvidence.productIpcOrUiReviewStart.mechanism: must be product_ipc or product_ui",
    );
  const controlled = positive.controlledDeterministicModel;
  nonEmpty(
    errors,
    "positiveEvidence.controlledDeterministicModel.modelIdentity",
    controlled?.modelIdentity,
  );
  nonEmpty(
    errors,
    "positiveEvidence.controlledDeterministicModel.deterministicControl",
    controlled?.deterministicControl,
  );
  if (positive.runtimePreparationReadyBeforeReview?.ordering !== "ready_event_before_review_start")
    fail(
      errors,
      "positiveEvidence.runtimePreparationReadyBeforeReview.ordering: must be ready_event_before_review_start",
    );
}

function validateProvenance(document, artifactsByRef, errors) {
  const provenance = document?.provenance;
  if (!provenance || typeof provenance !== "object" || Array.isArray(provenance)) {
    fail(errors, "provenance: object required");
    return;
  }
  for (const key of [
    "reviewId",
    "consumerId",
    "operationId",
    "artifactVersion",
    "manifestSelected",
  ])
    nonEmpty(errors, `provenance.${key}`, provenance[key]);
  if (!/^[a-f0-9]{64}$/.test(provenance.artifactDigest ?? ""))
    fail(errors, "provenance.artifactDigest: must be a lowercase sha256 hex digest");
  validateArtifactRefs(
    "provenance.runtimeEventRefs",
    provenance.runtimeEventRefs,
    artifactsByRef,
    errors,
  );
  validateArtifactRefs(
    "provenance.diagnosticRefs",
    provenance.diagnosticRefs,
    artifactsByRef,
    errors,
  );
  validateArtifactRefs(
    "provenance.persistenceRefs",
    provenance.persistenceRefs,
    artifactsByRef,
    errors,
  );
  requireArtifactRole(
    "provenance.runtimeEventRefs",
    provenance.runtimeEventRefs,
    artifactsByRef,
    ["runtime_diagnostics_export"],
    errors,
  );
  requireArtifactRole(
    "provenance.diagnosticRefs",
    provenance.diagnosticRefs,
    artifactsByRef,
    ["runtime_diagnostics_export"],
    errors,
  );
  requireArtifactRole(
    "provenance.persistenceRefs",
    provenance.persistenceRefs,
    artifactsByRef,
    ["review_provenance_export"],
    errors,
  );
  if (provenance.leaseCancelOutcome !== "release_observed")
    fail(errors, "provenance.leaseCancelOutcome: positive evidence requires release_observed");
  if (provenance.correlationObserved !== true)
    fail(errors, "provenance.correlationObserved: must be true");
}

function validateNegativeControls(document, artifactsByRef, errors) {
  const controls = document?.negativeControls;
  if (!Array.isArray(controls)) {
    fail(errors, "negativeControls: array required");
    return;
  }
  const seen = new Set();
  const artifactOwners = new Map();
  for (const [index, control] of controls.entries()) {
    const label = `negativeControls[${index}]`;
    if (!control || typeof control !== "object" || Array.isArray(control)) {
      fail(errors, `${label}: object required`);
      continue;
    }
    const expectedStatus = negativeControlStatuses[control.kind];
    if (!expectedStatus) {
      fail(errors, `${label}.kind: unknown negative control`);
      continue;
    }
    if (seen.has(control.kind)) fail(errors, `${label}.kind: duplicate ${control.kind}`);
    seen.add(control.kind);
    if (control.status === "infrastructure_inconclusive")
      fail(
        errors,
        `${label}.status: infrastructure_inconclusive never completes the negative matrix or counts as pass`,
      );
    else if (control.status !== expectedStatus)
      fail(errors, `${label}.status: expected ${expectedStatus} for ${control.kind}`);
    nonEmpty(errors, `${label}.observedOutcome`, control.observedOutcome);
    validateArtifactRefs(`${label}.artifactRefs`, control.artifactRefs, artifactsByRef, errors);
    requireArtifactRole(
      `${label}.artifactRefs`,
      control.artifactRefs,
      artifactsByRef,
      control.kind === "lease_release_observed"
        ? ["negative_control_evidence", "lease_release_evidence"]
        : ["negative_control_evidence"],
      errors,
    );
    if (Array.isArray(control.artifactRefs)) {
      for (const ref of control.artifactRefs) {
        if (typeof ref !== "string") continue;
        const owner = artifactOwners.get(ref);
        if (owner && owner !== control.kind)
          fail(errors, `${label}.artifactRefs: negative artifact ${ref} is shared with ${owner}`);
        artifactOwners.set(ref, control.kind);
      }
    }
    if (control.reviewIssuesProducedAsReviewResult !== false)
      fail(errors, `${label}.reviewIssuesProducedAsReviewResult: must remain false`);
  }
  for (const kind of Object.keys(negativeControlStatuses))
    if (!seen.has(kind)) fail(errors, `negativeControls: missing required control ${kind}`);
}

function verifyArtifactBytes(document, root, errors) {
  for (const [index, artifact] of (document.artifactIndex ?? []).entries()) {
    const label = `artifactIndex[${index}]`;
    const fullPath = containedArtifactPath(root, artifact?.path);
    if (!fullPath) {
      fail(errors, `${label}.path: must stay inside the evidence root`);
      continue;
    }
    if (!existsSync(fullPath)) {
      fail(errors, `${label}.path: artifact file missing`);
      continue;
    }
    const actualSize = statSync(fullPath).size;
    if (actualSize !== artifact.sizeBytes)
      fail(errors, `${label}.sizeBytes: expected ${artifact.sizeBytes}, measured ${actualSize}`);
    const actualHash = sha256File(fullPath);
    if (actualHash !== artifact.sha256)
      fail(errors, `${label}.sha256: expected ${artifact.sha256}, measured ${actualHash}`);
  }
}

function artifactByRole(document, role) {
  return document.artifactIndex?.find((artifact) => artifact?.role === role);
}

function readJsonArtifact(root, artifact, label, errors) {
  const fullPath = containedArtifactPath(root, artifact?.path);
  if (!fullPath || !existsSync(fullPath)) return null;
  try {
    return JSON.parse(readFileSync(fullPath, "utf8"));
  } catch (error) {
    fail(errors, `${label}: JSON artifact could not be parsed: ${error.message}`);
    return null;
  }
}

function verifyRuntimeDiagnostics(document, root, errors) {
  const artifact = artifactByRole(document, "runtime_diagnostics_export");
  const diagnostics = readJsonArtifact(root, artifact, "runtime_diagnostics_export", errors);
  if (!diagnostics) return;
  if (diagnostics.schemaVersion !== 1) fail(errors, "runtime diagnostics schemaVersion must be 1");
  if (diagnostics.automaticExternalLogSharing !== false)
    fail(errors, "runtime diagnostics must keep automaticExternalLogSharing false");
  const operation = diagnostics.operation;
  const provenance = document.provenance ?? {};
  if (!operation || typeof operation !== "object") {
    fail(errors, "runtime diagnostics operation missing");
    return;
  }
  for (const [field, provenanceField] of [
    ["operationId", "operationId"],
    ["consumerId", "consumerId"],
    ["artifactVersion", "artifactVersion"],
    ["artifactDigest", "artifactDigest"],
    ["manifestSelected", "manifestSelected"],
  ]) {
    if (operation[field] !== provenance[provenanceField])
      fail(
        errors,
        `runtime diagnostics operation.${field}: does not match provenance.${provenanceField}`,
      );
  }
  if (operation.state !== "ready" || operation.stage !== "verify_capabilities")
    fail(errors, "runtime diagnostics positive operation must be ready/verify_capabilities");
  const events = diagnostics.events;
  if (!Array.isArray(events) || events.length === 0) {
    fail(errors, "runtime diagnostics events must be a non-empty array");
  } else {
    let previousSequence = 0;
    let previousTimestamp = -1;
    for (const [index, event] of events.entries()) {
      if (!Number.isInteger(event?.sequence) || event.sequence <= previousSequence)
        fail(errors, `runtime diagnostics events[${index}].sequence: must increase monotonically`);
      previousSequence = event?.sequence ?? previousSequence;
      const ms = timestampMs(event?.createdAt);
      if (ms === null)
        fail(errors, `runtime diagnostics events[${index}].createdAt: must be a valid timestamp`);
      else {
        if (ms < previousTimestamp)
          fail(errors, "runtime diagnostics event timestamps must increase monotonically");
        previousTimestamp = ms;
      }
    }
    const admission = events.find((event) => event?.type === "ensure_ready.started");
    if (!admission) fail(errors, "runtime diagnostics missing consumer lease admission event");
    else if (admission.payload?.consumerId !== provenance.consumerId)
      fail(
        errors,
        "runtime diagnostics consumer lease admission does not match provenance consumerId",
      );
    const ready = events.find((event) => event?.type === "operation.ready");
    if (!ready) fail(errors, "runtime diagnostics missing operation.ready event");
    else {
      if (ready.payload?.artifactDigest !== provenance.artifactDigest)
        fail(
          errors,
          "runtime diagnostics operation.ready artifactDigest does not match provenance",
        );
      if (admission && ready.sequence <= admission.sequence)
        fail(errors, "runtime diagnostics lease admission must precede readiness");
    }
  }
  const intents = diagnostics.mutationIntents;
  if (!Array.isArray(intents)) fail(errors, "runtime diagnostics mutationIntents must be an array");
  else {
    for (const [index, intent] of intents.entries()) {
      if (intent.outcome_observed !== true && intent.outcomeObserved !== true)
        fail(errors, `runtime diagnostics mutationIntents[${index}]: outcome must be observed`);
      if (intent.uncertain !== false)
        fail(errors, `runtime diagnostics mutationIntents[${index}]: must not remain uncertain`);
    }
  }
}

function verifyProvenanceExport(document, root, errors) {
  const artifact = artifactByRole(document, "review_provenance_export");
  const exported = readJsonArtifact(root, artifact, "review_provenance_export", errors);
  if (!exported) return;
  if (exported.schemaVersion !== 1 || exported.kind !== "rev003-consumer-provenance-export")
    fail(
      errors,
      "review provenance export must be schemaVersion 1 rev003-consumer-provenance-export",
    );
  const provenance = document.provenance ?? {};
  for (const key of [
    "reviewId",
    "consumerId",
    "operationId",
    "artifactVersion",
    "artifactDigest",
    "manifestSelected",
    "leaseCancelOutcome",
  ]) {
    if (exported[key] !== provenance[key])
      fail(errors, `review provenance export ${key}: does not match top-level provenance`);
  }
  if (exported.runtimeReadyObservedBeforeReviewStart !== true)
    fail(errors, "review provenance export must observe runtime ready before review start");
  if (exported.localExecutionFallbackObserved !== false)
    fail(errors, "review provenance export must not observe local execution fallback");
  if (
    exported.localAnalysisPresented === true &&
    exported.localAnalysisLabel !== "local-analysis-not-review"
  )
    fail(errors, "presented local analysis requires the local-analysis-not-review label");
}

function verifyReviewTrace(document, root, errors) {
  const artifact = artifactByRole(document, "product_review_start_trace");
  const trace = readJsonArtifact(root, artifact, "product_review_start_trace", errors);
  if (!trace) return;
  if (trace.schemaVersion !== 1 || trace.kind !== "rev003-consumer-review-trace")
    fail(errors, "product review trace must be schemaVersion 1 rev003-consumer-review-trace");
  const events = trace.events;
  if (!Array.isArray(events) || events.length === 0) {
    fail(errors, "product review trace events must be a non-empty array");
    return;
  }
  let previousSequence = 0;
  let previousTimestamp = -1;
  const positions = new Map();
  for (const [index, event] of events.entries()) {
    if (!Number.isInteger(event?.sequence) || event.sequence <= previousSequence)
      fail(errors, `product review trace events[${index}].sequence: must increase monotonically`);
    previousSequence = event?.sequence ?? previousSequence;
    const ms = timestampMs(event?.createdAt);
    if (ms === null)
      fail(errors, `product review trace events[${index}].createdAt: must be a valid timestamp`);
    else {
      if (ms < previousTimestamp)
        fail(errors, "product review trace timestamps must increase monotonically");
      previousTimestamp = ms;
    }
    if (typeof event?.type === "string" && !positions.has(event.type))
      positions.set(event.type, index);
    if (typeof event?.type === "string" && event.type.includes("fallback"))
      fail(
        errors,
        `product review trace events[${index}]: fallback event invalidates positive evidence`,
      );
  }
  for (const type of ["runtime_ready_observed", "review_start_requested", "review_finished"])
    if (!positions.has(type)) fail(errors, `product review trace missing ${type}`);
  if (
    positions.has("runtime_ready_observed") &&
    positions.has("review_start_requested") &&
    positions.has("review_finished") &&
    !(
      positions.get("runtime_ready_observed") < positions.get("review_start_requested") &&
      positions.get("review_start_requested") < positions.get("review_finished")
    )
  )
    fail(errors, "product review trace ordering must be ready, review start, review finish");
  if (
    positions.has("runtime_ready_observed") &&
    positions.has("review_start_requested") &&
    positions.has("review_finished")
  ) {
    const readyMs = timestampMs(events[positions.get("runtime_ready_observed")]?.createdAt);
    const startMs = timestampMs(events[positions.get("review_start_requested")]?.createdAt);
    const finishMs = timestampMs(events[positions.get("review_finished")]?.createdAt);
    if (
      readyMs !== null &&
      startMs !== null &&
      finishMs !== null &&
      !(readyMs <= startMs && startMs <= finishMs)
    )
      fail(
        errors,
        "product review trace timestamps must be compatible with ready <= review start <= review finish",
      );
  }
  const start = events[positions.get("review_start_requested")];
  const ready = events[positions.get("runtime_ready_observed")];
  const mechanism = document.positiveEvidence?.productIpcOrUiReviewStart?.mechanism;
  if (start?.payload?.reviewId !== document.provenance?.reviewId)
    fail(errors, "product review trace review start does not match provenance reviewId");
  if (start?.payload?.surface !== mechanism)
    fail(errors, "product review trace surface does not match declared product mechanism");
  if (start?.payload?.operationId !== document.provenance?.operationId)
    fail(errors, "product review trace review start does not match provenance operationId");
  if (start?.payload?.consumerId !== document.provenance?.consumerId)
    fail(errors, "product review trace review start does not match provenance consumerId");
  if (ready?.payload?.operationId !== document.provenance?.operationId)
    fail(errors, "product review trace ready event does not match provenance operationId");
  if (ready?.payload?.consumerId !== document.provenance?.consumerId)
    fail(errors, "product review trace ready event does not match provenance consumerId");
}

function verifyControlledModelTranscript(document, root, errors) {
  const artifact = artifactByRole(document, "controlled_model_transcript");
  const transcript = readJsonArtifact(root, artifact, "controlled_model_transcript", errors);
  if (!transcript) return;
  if (transcript.schemaVersion !== 1 || transcript.kind !== "rev003-controlled-model-transcript")
    fail(
      errors,
      "controlled model transcript must be schemaVersion 1 rev003-controlled-model-transcript",
    );
  if (transcript.deterministic !== true)
    fail(errors, "controlled model transcript must be deterministic");
  if (
    transcript.modelIdentity !==
    document.positiveEvidence?.controlledDeterministicModel?.modelIdentity
  )
    fail(errors, "controlled model transcript modelIdentity does not match positive evidence");
}

export function validateRev003ConsumerConvergenceEvidence(document, options = {}) {
  const errors = [];
  if (document?.schemaVersion !== 1) fail(errors, "schemaVersion must be 1");
  if (document?.evidenceKind !== "rev003-consumer-convergence-evidence")
    fail(errors, "evidenceKind must be rev003-consumer-convergence-evidence");
  if (document?.status !== "linux_x64_probe_evidence_not_homologated")
    fail(errors, "status must remain linux_x64_probe_evidence_not_homologated");
  if (typeof document?.scope !== "string" || !document.scope.includes("Linux x64"))
    fail(errors, "scope must be explicit about Linux x64");
  if (document?.platform?.os !== "linux" || document?.platform?.arch !== "x64")
    fail(errors, "platform must be linux/x64 for this evidence slice");
  validateRev003LinuxX64OwnerScope(document?.platformScope, errors);
  nonEmpty(errors, "runId", document?.runId);
  nonEmpty(errors, "attemptId", document?.attemptId);
  if (document?.artifactsMeasuredAtExecution !== true)
    fail(errors, "artifactsMeasuredAtExecution must remain true");

  const artifactsByRef = validateArtifactIndex(document, errors);
  validatePositiveEvidence(document, artifactsByRef, errors);
  validateProvenance(document, artifactsByRef, errors);
  validateNegativeControls(document, artifactsByRef, errors);

  for (const key of [
    "runtimeFailureNeverProducesReviewIssuesAsReviewResult",
    "infrastructureFailureIsNotProofFailure",
    "infrastructureFailureIsNotProofPass",
    "controlledModelOutputIsNotProductModelQualityEvidence",
  ])
    if (document?.reviewResultIntegrity?.[key] !== true)
      fail(errors, `reviewResultIntegrity.${key}: must remain true`);
  for (const key of [
    "productWideReady",
    "multiplatformSupport",
    "rev003Homologated",
    "agentWorkloadSandboxedInRuntime",
    "consumerConvergenceHomologated",
  ])
    if (document?.claims?.[key] !== false) fail(errors, `claims.${key}: must remain false`);

  if (options.root) {
    verifyArtifactBytes(document, options.root, errors);
    verifyRuntimeDiagnostics(document, options.root, errors);
    verifyProvenanceExport(document, options.root, errors);
    verifyReviewTrace(document, options.root, errors);
    verifyControlledModelTranscript(document, options.root, errors);
  }
  return { valid: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const input = process.argv[2];
  if (!input) {
    console.error(
      "usage: node validate-rev003-consumer-convergence-evidence.mjs EVIDENCE.json [--root DIR]",
    );
    process.exit(2);
  }
  const rootIndex = process.argv.indexOf("--root");
  const root = rootIndex >= 0 ? process.argv[rootIndex + 1] : undefined;
  const result = validateRev003ConsumerConvergenceEvidence(
    JSON.parse(readFileSync(input, "utf8")),
    {
      ...(root ? { root } : {}),
    },
  );
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.valid ? 0 : 1;
}
