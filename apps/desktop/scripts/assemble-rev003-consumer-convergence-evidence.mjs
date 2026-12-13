#!/usr/bin/env node
// Canonical REV-003 consumer-convergence evidence assembly.
//
// Fail-closed rules (non-negotiable):
// - never executes the app, installs anything, or starts a review — this is a
//   pure assembly over facts already produced by the executions;
// - exactly 1 positive execution and exactly the 7 canonical controls;
// - every artifact is copied into <rawArtifactRoot>/evidence under a stable
//   relative path, with realpath containment enforced (symlink escapes are
//   rejected), sha256/size verified against the product measurement BEFORE
//   copy, and RE-MEASURED after copy — only re-measured values enter the
//   artifactIndex;
// - positiveEvidence facts are derived from artifact CONTENT, never assumed
//   from classifications alone;
// - negative control statuses must match the canonical expected statuses
//   exactly;
// - the canonical validator (validate-rev003-consumer-convergence-evidence.mjs)
//   is unchanged and is the final gate: consumer-convergence-evidence.json is
//   written ONLY when it returns { valid: true }; otherwise only
//   assembly-rejection.json is written;
// - all writes are atomic (tmp + rename).

import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

import { rev003LinuxX64OwnerScope } from "./rev003-linux-x64-owner-scope.mjs";
import { validateRev003ConsumerConvergenceEvidence } from "./validate-rev003-consumer-convergence-evidence.mjs";

export const canonicalControlOrder = [
  "bridge_unavailable",
  "malformed_runtime_payload",
  "preparation_blocked",
  "preparation_stall",
  "consumer_cancelled",
  "process_crash_and_restart",
  "lease_release_observed",
];

export const expectedControlStatuses = Object.freeze({
  bridge_unavailable: "expected_fail_closed_observed",
  malformed_runtime_payload: "expected_fail_closed_observed",
  preparation_blocked: "expected_fail_closed_observed",
  preparation_stall: "expected_stall_pendency_observed",
  consumer_cancelled: "expected_cancellation_observed",
  process_crash_and_restart: "expected_recovery_observed",
  lease_release_observed: "expected_lease_release_observed",
});

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function atomicWriteJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.assemble-${process.pid}-${Date.now()}.tmp`);
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temporary, path);
}

export class AssemblyRejection extends Error {
  constructor(message, category = "incomplete") {
    super(message);
    this.category = category;
  }
}

export const rejectionCategories = Object.freeze({
  // missing artifacts/controls/executions — coverage incomplete, never a product fact
  incomplete: "incomplete",
  // host-side integrity ambiguity (hash mismatch, containment/symlink escape).
  // Backend adjudication: NEVER proof_failed — measurement integrity uncertainty
  // is not causal evidence about the product; recurrence across executions is a
  // harness-compromise signal for its own investigation.
  host_integrity_ambiguous: "host_integrity_ambiguous",
  // canonical contract/correlation contradicted with COMPLETE artifact coverage
  // — factual product contradiction, proof_failed per adjudication
  canonical_contradiction: "canonical_contradiction",
});

function reject(reasons, category = "incomplete") {
  throw new AssemblyRejection(
    Array.isArray(reasons) ? reasons.join("; ") : String(reasons),
    category,
  );
}

/** realpath-based containment: the source artifact must live inside its
 * declared execution root, with symlinks resolved — an escape is a factual
 * integrity violation, never a copiable artifact. */
function containedSourcePath(root, artifactPath, label) {
  if (typeof artifactPath !== "string" || artifactPath.length === 0)
    reject(`${label}: artifact path must be non-empty`);
  let fullPath;
  try {
    fullPath = realpathSync(artifactPath);
  } catch {
    reject(`${label}: artifact source does not exist: ${artifactPath}`);
  }
  let rootPath;
  try {
    rootPath = realpathSync(root);
  } catch {
    reject(`${label}: execution root does not exist: ${root}`);
  }
  if (fullPath !== rootPath && !fullPath.startsWith(`${rootPath}${sep}`))
    reject(
      `${label}: artifact escapes its execution root (symlink or path traversal) — host-side integrity ambiguity, never product evidence`,
      "host_integrity_ambiguous",
    );
  if (!existsSync(fullPath)) reject(`${label}: artifact missing: ${artifactPath}`);
  return fullPath;
}

function readJsonFile(path, label) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    reject(
      `${label}: unreadable or invalid json — ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Copy one artifact into the evidence root with pre-copy verification
 * against the product measurement and post-copy re-measurement. Only the
 * re-measured values are authoritative. */
function copyAndMeasureArtifact(input) {
  const { sourcePath, evidenceRoot, relativePath, productMeasurement, label } = input;
  if (typeof relativePath !== "string" || relativePath.length === 0)
    reject(`${label}: evidence relative path required`);
  if (relativePath.startsWith("/") || relativePath.includes(".."))
    reject(`${label}: evidence relative path escapes the evidence root`);

  // Measurement coverage is fail-closed: EVERY copied artifact must carry the
  // complete productive measurement (sha256 + size + measuredAtExecution).
  // The only exception is host-produced evidence (packaged install) which the
  // host itself measured at execution — marked by productMeasurement null and
  // justified in the descriptor.
  const hasProductMeasurement =
    productMeasurement !== null &&
    typeof productMeasurement?.sha256 === "string" &&
    /^[a-f0-9]{64}$/.test(productMeasurement.sha256) &&
    Number.isInteger(productMeasurement?.sizeBytes) &&
    productMeasurement.sizeBytes > 0 &&
    productMeasurement?.measuredAtExecution === true;
  if (!hasProductMeasurement && productMeasurement !== null)
    reject(
      `${label}: incomplete productive measurement — coverage is fail-closed, never partial`,
      "incomplete",
    );

  let preCopySha256 = null;
  let preCopySize = null;
  if (hasProductMeasurement) {
    // Pre-copy verification: the file bytes must still match what the product
    // measured at execution time.
    preCopySha256 = sha256File(sourcePath);
    preCopySize = statSync(sourcePath).size;
    if (preCopySha256 !== productMeasurement.sha256 || preCopySize !== productMeasurement.sizeBytes)
      reject(
        `${label}: source bytes no longer match the product execution measurement (sha256/size) — host-side integrity ambiguity; adjudicated as never proof_failed and never pass, recurrence signals harness compromise`,
        "host_integrity_ambiguous",
      );
  }

  const target = join(evidenceRoot, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(sourcePath, target);

  // Re-measure AFTER copy — and require factual equality across the whole
  // chain: product measurement == source pre-copy == copied post-copy. A
  // rewrite in the verification→copy window must NEVER be silently accepted
  // by recording the new bytes.
  const bytes = readFileSync(target);
  const postCopySha256 = createHash("sha256").update(bytes).digest("hex");
  const postCopySize = bytes.length;
  if (hasProductMeasurement) {
    if (postCopySha256 !== preCopySha256 || postCopySize !== preCopySize)
      reject(
        `${label}: copied bytes diverge from the pre-copy source — rewrite in the verification/copy window; host-side integrity ambiguity, never pass nor proof_failed without causal product evidence`,
        "host_integrity_ambiguous",
      );
    if (
      postCopySha256 !== productMeasurement.sha256 ||
      postCopySize !== productMeasurement.sizeBytes
    )
      reject(
        `${label}: copied bytes diverge from the product execution measurement — host-side integrity ambiguity`,
        "host_integrity_ambiguous",
      );
  }
  return {
    path: relativePath,
    sha256: postCopySha256,
    sizeBytes: postCopySize,
    measuredAtExecution: true,
  };
}

/** Deterministic JSON serialization: sorted keys at every depth so the
 * recorded measurement is stable and factually derived from the artifact. */
function deterministicJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((entry) => deterministicJson(entry)).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${deterministicJson(value[key])}`).join(",")}}`;
}

/**
 * Assemble the canonical evidence document from the orchestrator manifest.
 * Returns { assembled: true, document } or throws AssemblyRejection. The
 * caller decides how to persist the rejection.
 */
export function assembleConsumerConvergenceEvidence(manifest) {
  if (!manifest || typeof manifest !== "object") reject("manifest object required");
  const problems = [];
  const failfast = (problem) => reject(problem);

  for (const key of ["rawArtifactRoot", "runId", "attemptId"]) {
    if (typeof manifest[key] !== "string" || manifest[key].length === 0)
      failfast(`manifest.${key} is required`);
  }
  const rawArtifactRoot = resolve(manifest.rawArtifactRoot);
  const evidenceRoot = join(rawArtifactRoot, "evidence");
  mkdirSync(evidenceRoot, { recursive: true });

  // ---- structural composition: exactly 1 positive + exactly the 7 canonical
  const positive = manifest.positive;
  if (!positive || typeof positive !== "object") failfast("manifest.positive is required");
  // Positive completion is a hard precondition for assembling ANY evidence:
  // a failed/cancelled positive execution must never produce a document with
  // positiveEvidence.observed=true. Positive incompletion is not product
  // defect evidence — it has many infrastructure causes.
  const positiveOutcome = positive.result?.proofOutcome ?? null;
  if (positiveOutcome !== "positive_composition_completed_non_probatory")
    reject(
      `positive execution did not complete factually (proofOutcome=${JSON.stringify(positiveOutcome)}) — canonical evidence cannot claim positive observations`,
      "incomplete",
    );
  const controls = Array.isArray(manifest.controls) ? manifest.controls : [];
  const controlKinds = controls.map((control) => control?.kind);
  for (const kind of canonicalControlOrder) {
    if (!controlKinds.includes(kind)) failfast(`missing canonical control ${kind}`);
  }
  const extras = controlKinds.filter((kind) => !canonicalControlOrder.includes(kind));
  if (extras.length > 0) failfast(`unexpected controls present: ${extras.join(", ")}`);
  if (controlKinds.length !== canonicalControlOrder.length)
    failfast("control list must contain exactly the 7 canonical controls");

  // ---- artifact descriptors with canonical roles
  // Each entry: { ref, role, sourceRoot, sourcePath, productMeasurement, relativePath, contentType }
  const descriptors = [];

  if (typeof manifest.packagedInstallEvidencePath !== "string")
    failfast("manifest.packagedInstallEvidencePath is required");
  descriptors.push({
    ref: "packaged-install",
    role: "packaged_install_evidence",
    sourceRoot: rawArtifactRoot,
    sourcePath: manifest.packagedInstallEvidencePath,
    productMeasurement: null,
    relativePath: "packaged-install-evidence.json",
    contentType: "application/json",
  });

  const positiveArtifacts = positive.artifactPaths ?? {};
  const positiveMeasurements = positive.artifactMeasurements ?? {};
  const positiveRoot = positive.artifactRoot;
  if (typeof positiveRoot !== "string") failfast("positive.artifactRoot is required");

  const positiveRoleMap = [
    ["boundary-facts.json", "positive-boundary-facts", "reverse_rpc_boundary_evidence"],
    ["consumer-review-trace.json", "positive-review-trace", "product_review_start_trace"],
    [
      "controlled-model-transcript.json",
      "positive-model-transcript",
      "controlled_model_transcript",
    ],
    ["consumer-provenance-export.json", "positive-provenance-export", "review_provenance_export"],
    ["lease-release-observation.json", "positive-lease-release", "lease_release_evidence"],
  ];
  for (const [name, ref, role] of positiveRoleMap) {
    const artifactPath = positiveArtifacts[name];
    if (typeof artifactPath !== "string") {
      problems.push(`positive artifact ${name} missing — positive evidence cannot be assembled`);
      continue;
    }
    descriptors.push({
      ref,
      role,
      sourceRoot: positiveRoot,
      sourcePath: artifactPath,
      productMeasurement: positiveMeasurements[name] ?? null,
      relativePath: `positive/${name}`,
      contentType: "application/json",
    });
  }
  // runtime diagnostics is keyed differently in artifactPaths
  const diagnosticsPath = positiveArtifacts["runtime-diagnostics"];
  if (typeof diagnosticsPath === "string") {
    descriptors.push({
      ref: "positive-runtime-diagnostics",
      role: "runtime_diagnostics_export",
      sourceRoot: positiveRoot,
      sourcePath: diagnosticsPath,
      productMeasurement: positiveMeasurements["runtime-diagnostics"] ?? null,
      relativePath: "positive/runtime-diagnostics.json",
      contentType: "application/json",
    });
  } else {
    problems.push("positive runtime-diagnostics artifact missing");
  }

  for (const control of controls) {
    const controlArtifacts = control.artifactPaths ?? {};
    const controlMeasurements = control.artifactMeasurements ?? {};
    const controlRoot = control.artifactRoot;
    const name = `${control.kind}-control.json`;
    const artifactPath = controlArtifacts[name];
    if (typeof artifactPath !== "string" || typeof controlRoot !== "string") {
      problems.push(`control ${control.kind} artifact ${name} missing`);
      continue;
    }
    descriptors.push({
      ref: `control-${control.kind}`,
      role: "negative_control_evidence",
      sourceRoot: controlRoot,
      sourcePath: artifactPath,
      productMeasurement: controlMeasurements[name] ?? null,
      relativePath: `controls/${control.kind}/${name}`,
      contentType: "application/json",
    });
  }

  if (problems.length > 0) reject(problems);

  // ---- containment + verified copy + re-measure
  const artifactIndex = [];
  const copied = new Map();
  for (const descriptor of descriptors) {
    if (copied.has(descriptor.ref)) reject(`duplicate artifact ref ${descriptor.ref}`);
    copied.set(descriptor.ref, true);
    const sourcePath = containedSourcePath(
      descriptor.sourceRoot,
      descriptor.sourcePath,
      descriptor.ref,
    );
    const measured = copyAndMeasureArtifact({
      sourcePath,
      evidenceRoot,
      relativePath: descriptor.relativePath,
      productMeasurement: descriptor.productMeasurement,
      label: descriptor.ref,
    });
    artifactIndex.push({
      ref: descriptor.ref,
      role: descriptor.role,
      path: measured.path,
      sha256: measured.sha256,
      sizeBytes: measured.sizeBytes,
      measuredAtExecution: measured.measuredAtExecution,
      contentType: descriptor.contentType,
    });
  }

  // ---- parse artifact CONTENT for factual positive evidence
  // Derivation discipline (Backend adjudication): NO canonical field is a
  // literal. Every positiveEvidence/provenance/negativeControls field is
  // derived from cross-checked artifact content; divergence is a factual
  // contradiction, absence is incompleteness — never assumed.
  const readCopiedJson = (ref) => {
    const entry = artifactIndex.find((artifact) => artifact.ref === ref);
    if (!entry) reject(`internal: copied artifact ${ref} missing`);
    return readJsonFile(join(evidenceRoot, entry.path), `copied artifact ${ref}`);
  };

  const installEvidence = readCopiedJson("packaged-install");
  const boundaryFacts = readCopiedJson("positive-boundary-facts");
  const reviewTrace = readCopiedJson("positive-review-trace");
  const transcript = readCopiedJson("positive-model-transcript");
  const provenanceExport = readCopiedJson("positive-provenance-export");
  const diagnosticsContent = readCopiedJson("positive-runtime-diagnostics");
  readCopiedJson("positive-lease-release");

  // Two typed tracks (Backend adjudication, Option B):
  // - contradictions: POSITIVE factual evidence of a violation — both facts
  //   compared exist and diverge, or a prohibited fact is positively present —
  //   restricted to the five adjudicated semantic classes;
  // - incompleteness: absence, malformed/unparseable fields, invalid
  //   artifact/schema, assembler-internal inconsistency, broken controlled
  //   fixture, or any divergence outside the adjudicated classes.
  // No absence/opacity of an artifact may ever become proof_failed;
  // proof_failed requires positive evidence of the violation.
  const contradictions = [];
  const incompleteness = [];
  const contra = (condition, problem) => {
    if (!condition) contradictions.push(problem);
    return condition === true;
  };
  const incomplete = (condition, problem) => {
    if (!condition) incompleteness.push(problem);
    return condition === true;
  };

  // -- packagedTauriLinuxX64: factual install success on linux/x64
  const packagedOk =
    installEvidence.installExitStatus === 0 &&
    installEvidence.platform?.os === "linux" &&
    installEvidence.platform?.arch === "x64";
  incomplete(packagedOk, "packaged install evidence does not show a successful linux/x64 install");

  // -- cross-artifact correlation: reviewId/consumerId/operationId must agree
  //    EXACTLY across provenance export, review trace and runtime diagnostics.
  const provenanceIds = {
    reviewId: provenanceExport.reviewId,
    consumerId: provenanceExport.consumerId,
    operationId: provenanceExport.operationId,
  };
  const idsComplete = Object.values(provenanceIds).every(
    (value) => typeof value === "string" && value.length > 0,
  );
  incomplete(idsComplete, "provenance identifiers absent — correlation not measurable");
  const traceIdsPresent =
    typeof reviewTrace.reviewId === "string" &&
    reviewTrace.reviewId.length > 0 &&
    typeof reviewTrace.consumerId === "string" &&
    reviewTrace.consumerId.length > 0 &&
    typeof reviewTrace.operationId === "string" &&
    reviewTrace.operationId.length > 0;
  incomplete(traceIdsPresent, "review trace identifiers absent — correlation not measurable");
  const traceIdMatch =
    reviewTrace.reviewId === provenanceIds.reviewId &&
    reviewTrace.consumerId === provenanceIds.consumerId &&
    reviewTrace.operationId === provenanceIds.operationId;
  if (idsComplete && traceIdsPresent)
    contra(
      traceIdMatch,
      "typed contradiction: review trace identifiers present and divergent from provenance",
    );
  const diagnosticsOperation = diagnosticsContent.operation ?? {};
  const diagnosticsIdsPresent =
    typeof diagnosticsOperation.operationId === "string" &&
    diagnosticsOperation.operationId.length > 0 &&
    typeof diagnosticsOperation.consumerId === "string" &&
    diagnosticsOperation.consumerId.length > 0;
  incomplete(
    diagnosticsIdsPresent,
    "runtime diagnostics operation identifiers absent — correlation not measurable",
  );
  const diagnosticsIdMatch =
    diagnosticsOperation.operationId === provenanceIds.operationId &&
    diagnosticsOperation.consumerId === provenanceIds.consumerId;
  if (idsComplete && diagnosticsIdsPresent)
    contra(
      diagnosticsIdMatch,
      "typed contradiction: runtime diagnostics operation identifiers present and divergent from provenance",
    );

  // -- realReverseRpcBoundary: boundary-facts ONLY in conjunction with
  //    diagnostics/provenance (Backend adjudication). The diagnostics must
  //    factually show the reverse-RPC runtime flow: consumer lease admission
  //    (ensure_ready.started) and readiness (operation.ready) for the exact
  //    operation/consumer, terminal state ready.
  const boundaryOk =
    typeof boundaryFacts.transport?.surface === "string" &&
    boundaryFacts.transport.surface.length > 0 &&
    typeof boundaryFacts.transport?.admissionTransport === "string" &&
    boundaryFacts.transport.admissionTransport.length > 0;
  incomplete(boundaryOk, "boundary facts do not show the product transport surface");
  const diagnosticsEvents = Array.isArray(diagnosticsContent.events)
    ? diagnosticsContent.events
    : [];
  const admissionEvent = diagnosticsEvents.find((event) => event?.type === "ensure_ready.started");
  const readyRuntimeEvent = diagnosticsEvents.find((event) => event?.type === "operation.ready");
  incomplete(
    admissionEvent !== undefined &&
      admissionEvent?.payload?.consumerId === provenanceIds.consumerId &&
      readyRuntimeEvent !== undefined,
    "runtime diagnostics do not factually show the reverse-RPC admission/readiness flow for the exact consumer — incomplete measurement",
  );
  // (d) TERMINAL non-ready operation with execution consumed is positive
  // evidence of violation. Only states factualmente conhecidos como terminais
  // count as contradiction; a transient/unknown/malformed state is only
  // incompleteness — never positive evidence.
  const terminalNonReadyStates = new Set([
    "failed",
    "cancelled",
    "outcome_unknown",
    "needs_system_action",
    "reboot_required",
  ]);
  const operationState = diagnosticsOperation.state;
  if (typeof operationState === "string" && operationState.length > 0) {
    if (terminalNonReadyStates.has(operationState)) {
      contra(
        false,
        `typed contradiction: operation terminal state ${JSON.stringify(operationState)} is not ready with execution consumed`,
      );
    } else {
      incomplete(
        operationState === "ready",
        `operation state ${JSON.stringify(operationState)} is not terminal-ready nor a known terminal non-ready state — readiness not measurable`,
      );
    }
  } else {
    incomplete(false, "diagnostics operation state absent or malformed — readiness not measurable");
  }

  // -- productIpcOrUiReviewStart: mechanism derived from the factual trace
  //    payload, never a literal.
  const traceEvents = Array.isArray(reviewTrace.events) ? reviewTrace.events : [];
  const reviewStartEvent = traceEvents.find(
    (event) => typeof event?.type === "string" && event.type.includes("review_start_requested"),
  );
  incomplete(
    reviewStartEvent !== undefined,
    "review trace does not contain the factual review start event",
  );
  const startSurface = reviewStartEvent?.payload?.surface;
  incomplete(
    startSurface === "product_ipc" || startSurface === "product_ui",
    `review start surface ${JSON.stringify(startSurface)} is not a product mechanism`,
  );
  const reviewFinishedEvent = traceEvents.find((event) => event?.type === "review_finished");
  incomplete(
    reviewFinishedEvent !== undefined,
    "review trace does not contain the review_finished event — positive completion not measurable",
  );
  // Contradiction validity precondition (Backend adjudication): BOTH sides
  // must be product-emitted facts — the productive outcome
  // `positive_composition_completed_non_probatory` in the product-emitted
  // result JSON (an artifact emitted by the product itself, never a probe
  // expectation) AND the divergent terminal state in the product review
  // trace. The positive-completion gate above already rejects any
  // non-completed positive as `incomplete` before this point, so a
  // contradiction here is always product-fact × product-fact; when the
  // positive did not complete, a divergent trace can never classify as
  // proof_failed because assembly never reaches this check.
  if (reviewFinishedEvent !== undefined) {
    const finishedState = reviewFinishedEvent?.payload?.state;
    if (typeof finishedState === "string" && finishedState.length > 0) {
      contra(
        finishedState === "completed",
        `typed contradiction: review_finished state ${JSON.stringify(finishedState)} diverges from the product-emitted completed outcome — product fact × product fact`,
      );
    } else {
      incomplete(false, "review_finished state absent or malformed — completion not measurable");
    }
  }

  // -- runtimePreparationReadyBeforeReview: ordering derived from factual
  //    timestamp comparison, never from the provenance boolean alone.
  const readyObservedEvent = traceEvents.find((event) => event?.type === "runtime_ready_observed");
  const readyMs = Date.parse(readyObservedEvent?.createdAt ?? "");
  const startMs = Date.parse(reviewStartEvent?.createdAt ?? "");
  const finishMs = Date.parse(reviewFinishedEvent?.createdAt ?? "");
  // (b) causal chain ready < start < finish. With finite clock resolution an
  // EQUAL timestamp does not prove a causal violation — only factual inversion
  // (readyMs > startMs or startMs > finishMs) is typed contradiction. Absent,
  // non-finite, or merely non-strict timestamps are incompleteness.
  if (!Number.isFinite(readyMs) || !Number.isFinite(startMs) || !Number.isFinite(finishMs)) {
    incomplete(false, "ordering timestamps absent or non-finite — causal order not measurable");
  } else if (readyMs > startMs || startMs > finishMs) {
    contra(
      false,
      `typed contradiction: causal ordering factually inverted (readyMs=${readyMs}, startMs=${startMs}, finishMs=${finishMs})`,
    );
  } else {
    incomplete(
      readyMs < startMs && startMs < finishMs,
      "strict causal ordering not established — equal timestamps do not prove order",
    );
  }
  incomplete(
    provenanceExport.runtimeReadyObservedBeforeReviewStart === true,
    "provenance does not factually record runtime ready before review start",
  );

  // -- controlledDeterministicModel: transcript must be deterministic with
  //    factual entries and identity.
  const transcriptEntries = Array.isArray(transcript.entries)
    ? transcript.entries
    : Array.isArray(transcript.requests)
      ? transcript.requests
      : [];
  incomplete(
    transcript.deterministic === true && transcriptEntries.length > 0,
    "controlled model transcript is not deterministic with factual entries — fixture/measurement failure",
  );
  const modelIdentity =
    typeof transcript.modelIdentity === "string" && transcript.modelIdentity.length > 0
      ? transcript.modelIdentity
      : null;
  incomplete(modelIdentity !== null, "controlled model identity not factual in artifacts");

  // -- noSilentLocalFallback
  if (provenanceExport.localExecutionFallbackObserved === true) {
    contra(
      false,
      "typed contradiction: local execution fallback positively observed in provenance",
    );
  } else {
    incomplete(
      provenanceExport.localExecutionFallbackObserved === false,
      "provenance localExecutionFallbackObserved absent or not boolean — fallback exclusion not measurable",
    );
  }
  contra(
    !traceEvents.some(
      (event) => typeof event?.type === "string" && event.type.includes("fallback"),
    ),
    "typed contradiction: review trace contains a positively present fallback event",
  );

  // -- (c) typed cross-field consistency: the diagnostics operation must
  //    carry the SAME artifactVersion/artifactDigest/manifestSelected as the
  //    provenance export — divergence is a typed semantic contradiction.
  for (const field of ["artifactVersion", "artifactDigest", "manifestSelected"]) {
    const diagnosticsValue = diagnosticsOperation[field];
    const provenanceValue = provenanceExport[field];
    if (
      typeof diagnosticsValue === "string" &&
      diagnosticsValue.length > 0 &&
      typeof provenanceValue === "string" &&
      provenanceValue.length > 0
    ) {
      contra(
        diagnosticsValue === provenanceValue,
        `typed contradiction: diagnostics operation.${field} (${JSON.stringify(diagnosticsValue)}) diverges from provenance export (${JSON.stringify(provenanceValue)})`,
      );
    } else {
      incomplete(
        false,
        `cross-field consistency ${field} not measurable — value absent in diagnostics or provenance`,
      );
    }
  }

  // -- lease release outcome factual in provenance
  incomplete(
    provenanceExport.leaseCancelOutcome === "release_observed",
    "lease release outcome is not release_observed in provenance",
  );

  if (contradictions.length > 0) reject(contradictions, "canonical_contradiction");
  if (incompleteness.length > 0) reject(incompleteness, "incomplete");

  // ---- provenance section derived ONLY from the positive provenance export
  if (
    typeof provenanceExport.artifactDigest !== "string" ||
    !/^[a-f0-9]{64}$/.test(provenanceExport.artifactDigest)
  )
    reject("provenance artifactDigest missing or not a sha256 hex digest", "incomplete");
  for (const key of ["artifactVersion", "manifestSelected"]) {
    if (typeof provenanceExport[key] !== "string" || provenanceExport[key].length === 0)
      reject(`provenance ${key} missing`, "incomplete");
  }

  // correlationObserved is DERIVED, never literal: the exact cross-artifact
  // identifier agreement fact-checked above.
  const correlationObserved = idsComplete && traceIdMatch && diagnosticsIdMatch;
  if (correlationObserved !== true)
    reject(
      "internal: correlation derivation inconsistent with fact checks — assembler invariant failure, never product evidence",
      "incomplete",
    );

  const provenance = {
    reviewId: provenanceExport.reviewId,
    consumerId: provenanceExport.consumerId,
    operationId: provenanceExport.operationId,
    artifactVersion: provenanceExport.artifactVersion,
    artifactDigest: provenanceExport.artifactDigest,
    manifestSelected: provenanceExport.manifestSelected,
    runtimeEventRefs: ["positive-runtime-diagnostics"],
    diagnosticRefs: ["positive-runtime-diagnostics"],
    persistenceRefs: ["positive-provenance-export"],
    leaseCancelOutcome: "release_observed",
    correlationObserved,
  };

  // ---- negative controls: status cross-checked artifact × execution result;
  // findings derived from factual measurement — never literals.
  const negativeControls = [];
  for (const kind of canonicalControlOrder) {
    const control = controls.find((candidate) => candidate.kind === kind);
    const controlArtifact = readCopiedJson(`control-${kind}`);
    const artifactStatus = controlArtifact.observedStatus ?? controlArtifact.classification;
    if (artifactStatus !== expectedControlStatuses[kind])
      reject(
        `control ${kind} artifact status ${JSON.stringify(artifactStatus)} does not match canonical ${expectedControlStatuses[kind]} — control measurement did not demonstrate the violation`,
        "incomplete",
      );
    // Cross-check artifact × execution result: the product result proofOutcome
    // must be exactly `<status>_non_probatory`. Divergence is a factual
    // contradiction, not a pass.
    const resultOutcome = control?.result?.proofOutcome ?? null;
    const expectedResultOutcome = `${expectedControlStatuses[kind]}_non_probatory`;
    if (resultOutcome !== expectedResultOutcome)
      reject(
        `control ${kind} execution result ${JSON.stringify(resultOutcome)} diverges from the artifact-observed canonical status — artifact×result contradiction`,
        "incomplete",
      );
    // Real product shape: the fact lives inside observedOutcome (object with
    // spread facts) — never in a `facts` key. Fail-closed when absent or
    // ambiguous: a missing measurement is not evidence of absence.
    const outcomeObject = controlArtifact.observedOutcome;
    let findingsFact = null;
    if (outcomeObject && typeof outcomeObject === "object" && !Array.isArray(outcomeObject)) {
      if (outcomeObject.reviewIssuesProducedAsReviewResult === true) findingsFact = true;
      else if (outcomeObject.reviewIssuesProducedAsReviewResult === false) findingsFact = false;
    }
    if (findingsFact === true)
      reject(
        `control ${kind} produced review findings as review result — control violation factually measured`,
        "canonical_contradiction",
      );
    if (findingsFact === null)
      reject(
        `control ${kind} artifact does not factually measure reviewIssuesProducedAsReviewResult in observedOutcome — underivable measurement is infrastructure_inconclusive, never assumed false`,
        "incomplete",
      );
    // observedOutcome is DERIVED from the measured artifact — never a
    // synthetic fallback sentence. Object outcomes are serialized
    // deterministically (sorted keys) so the document records the actual
    // measurement; absent/unintelligible outcomes reject the assembly.
    let derivedOutcome = null;
    if (
      typeof controlArtifact.observedOutcome === "string" &&
      controlArtifact.observedOutcome.length > 0
    ) {
      derivedOutcome = controlArtifact.observedOutcome;
    } else if (
      outcomeObject &&
      typeof outcomeObject === "object" &&
      !Array.isArray(outcomeObject)
    ) {
      derivedOutcome = deterministicJson(outcomeObject);
    }
    if (derivedOutcome === null || derivedOutcome.length === 0)
      reject(
        `control ${kind} artifact outcome absent or unintelligible — no synthetic outcome may be fabricated`,
        "incomplete",
      );
    negativeControls.push({
      kind,
      status: artifactStatus,
      observedOutcome: derivedOutcome,
      artifactRefs: [`control-${kind}`],
      reviewIssuesProducedAsReviewResult: findingsFact,
    });
  }

  const positiveEvidence = {
    packagedTauriLinuxX64: { observed: true, artifactRefs: ["packaged-install"] },
    realReverseRpcBoundary: {
      observed: true,
      artifactRefs: [
        "positive-boundary-facts",
        "positive-runtime-diagnostics",
        "positive-provenance-export",
      ],
    },
    productIpcOrUiReviewStart: {
      observed: true,
      mechanism: startSurface,
      artifactRefs: ["positive-review-trace"],
    },
    controlledDeterministicModel: {
      observed: true,
      modelIdentity,
      deterministicControl:
        "loopback controlled model fixture inside the packaged sidecar; the model is the only non-product surface",
      artifactRefs: ["positive-model-transcript"],
    },
    runtimePreparationReadyBeforeReview: {
      observed: true,
      ordering: "ready_event_before_review_start",
      artifactRefs: ["positive-runtime-diagnostics", "positive-review-trace"],
    },
    provenancePersistedAndCorrelated: {
      observed: true,
      artifactRefs: ["positive-provenance-export"],
    },
    noSilentLocalFallback: {
      observed: true,
      artifactRefs: [
        "positive-boundary-facts",
        "positive-provenance-export",
        "positive-review-trace",
      ],
    },
  };

  // artifactsMeasuredAtExecution is DERIVED from measurement coverage: every
  // copied artifact whose source the product measured must carry
  // measuredAtExecution:true. Host-measured artifacts (packaged install) are
  // measured factually by the host at execution by construction.
  const measurementCoverageComplete = descriptors.every((descriptor) => {
    // host-produced artifacts (packaged install evidence) are measured by the
    // host itself at execution — no product measurement exists by design.
    if (descriptor.productMeasurement === null) return descriptor.ref === "packaged-install";
    return (
      typeof descriptor.productMeasurement?.sha256 === "string" &&
      /^[a-f0-9]{64}$/.test(descriptor.productMeasurement.sha256) &&
      Number.isInteger(descriptor.productMeasurement?.sizeBytes) &&
      descriptor.productMeasurement.sizeBytes > 0 &&
      descriptor.productMeasurement?.measuredAtExecution === true
    );
  });
  if (!measurementCoverageComplete)
    reject(
      "product measurement coverage incomplete — artifactsMeasuredAtExecution cannot be derived as true",
      "incomplete",
    );

  // reviewResultIntegrity: the first invariant is DERIVED from the matrix
  // measurements above (every control factually measured zero findings — the
  // loop rejects otherwise). The remaining three are declarative scope/logic
  // invariants of the probe design, not measurements — documented as such.
  const document = {
    schemaVersion: 1,
    evidenceKind: "rev003-consumer-convergence-evidence",
    status: "linux_x64_probe_evidence_not_homologated",
    scope:
      "Linux x64 scoped consumer-convergence evidence only; no product-wide READY, multiplatform support, REV-003 homologation, temporal stability, or agent workload sandboxing is claimed",
    platform: { os: "linux", arch: "x64" },
    platformScope: rev003LinuxX64OwnerScope,
    runId: manifest.runId,
    attemptId: manifest.attemptId,
    artifactsMeasuredAtExecution: measurementCoverageComplete,
    artifactIndex,
    positiveEvidence,
    provenance,
    negativeControls,
    reviewResultIntegrity: {
      runtimeFailureNeverProducesReviewIssuesAsReviewResult: negativeControls.every(
        (control) => control.reviewIssuesProducedAsReviewResult === false,
      ),
      // Declarative invariants of the probe design — not measurements:
      infrastructureFailureIsNotProofFailure: true,
      infrastructureFailureIsNotProofPass: true,
      controlledModelOutputIsNotProductModelQualityEvidence: true,
    },
    claims: {
      productWideReady: false,
      multiplatformSupport: false,
      rev003Homologated: false,
      agentWorkloadSandboxedInRuntime: false,
      consumerConvergenceHomologated: false,
    },
  };

  // ---- canonical validation is the final gate, validator unchanged.
  // Backend adjudication (Option B): a failure detected EXCLUSIVELY by the
  // final validator is infrastructure_inconclusive, never proof_failed — the
  // validator is a consistency backstop, and none of its error strings may be
  // used as classification input. Semantic contradictions are typed-checked
  // by this assembler BEFORE this point; what remains here is backstop/schema
  // failure, which is measurement-infrastructure incompleteness by construction.
  const validation = validateRev003ConsumerConvergenceEvidence(document, { root: evidenceRoot });
  if (!validation.valid)
    reject(
      `canonical validation backstop failed: ${validation.errors.length} consistency error(s) — validator error strings are never classification input`,
      "validator_backstop_inconclusive",
    );

  return { assembled: true, document };
}

/** Persist assembly output honestly: evidence document only when valid,
 * otherwise only the rejection record. Both writes are atomic. */
export function persistAssemblyOutcome(input) {
  const { outputDir } = input;
  mkdirSync(outputDir, { recursive: true });
  const evidencePath = join(outputDir, "consumer-convergence-evidence.json");
  const rejectionPath = join(outputDir, "assembly-rejection.json");
  if (input.outcome.assembled === true) {
    atomicWriteJson(evidencePath, input.outcome.document);
    return { evidenceWritten: true, evidencePath, rejectionPath: null };
  }
  atomicWriteJson(rejectionPath, {
    schemaVersion: 1,
    kind: "rev003-consumer-convergence-assembly-rejection",
    reason: input.outcome.reason,
    honestInvariant:
      "the canonical evidence document is never written when assembly validation fails; absence of evidence is not proof failure",
    rejectedAt: new Date().toISOString(),
  });
  return { evidenceWritten: false, evidencePath: null, rejectionPath };
}

function argValue(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const inputPath = argValue(process.argv, "--input");
    if (!inputPath) throw new Error("--input is required");
    const manifest = JSON.parse(readFileSync(resolve(inputPath), "utf8"));
    const outcome = assembleConsumerConvergenceEvidence(manifest);
    const output = argValue(process.argv, "--output");
    if (output) atomicWriteJson(resolve(output), outcome.document);
    else console.log(JSON.stringify(outcome.document, null, 2));
  } catch (error) {
    if (error instanceof AssemblyRejection) {
      console.error(`assembly rejected: ${error.message}`);
      process.exit(2);
    }
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
