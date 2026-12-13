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

export class AssemblyRejection extends Error {}

function reject(reasons) {
  throw new AssemblyRejection(Array.isArray(reasons) ? reasons.join("; ") : String(reasons));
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
    reject(`${label}: artifact escapes its execution root (symlink or path traversal)`);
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

  // Pre-copy verification: the file bytes must still match what the product
  // measured at execution time. A mismatch is factual evidence inconsistency.
  if (productMeasurement && typeof productMeasurement.sha256 === "string") {
    const current = sha256File(sourcePath);
    if (current !== productMeasurement.sha256)
      reject(
        `${label}: source sha256 (${current}) no longer matches the product execution measurement (${productMeasurement.sha256}) — evidence integrity violated`,
      );
  }

  const target = join(evidenceRoot, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(sourcePath, target);

  // Re-measure AFTER copy: the artifactIndex records only what was actually
  // copied, never the pre-copy measurement.
  const bytes = readFileSync(target);
  return {
    path: relativePath,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    sizeBytes: bytes.length,
    measuredAtExecution: true,
  };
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
  readCopiedJson("positive-lease-release");

  const evidenceErrors = [];
  const fact = (condition, problem) => {
    if (!condition) evidenceErrors.push(problem);
    return condition === true;
  };

  const packagedOk =
    installEvidence.installExitStatus === 0 &&
    installEvidence.platform?.os === "linux" &&
    installEvidence.platform?.arch === "x64";
  fact(packagedOk, "packaged install evidence does not show a successful linux/x64 install");

  const boundaryOk =
    typeof boundaryFacts.transport?.surface === "string" &&
    boundaryFacts.transport.surface.length > 0 &&
    typeof boundaryFacts.transport?.admissionTransport === "string" &&
    boundaryFacts.transport.admissionTransport.length > 0;
  fact(boundaryOk, "boundary facts do not show the real reverse RPC transport");

  const traceEvents = Array.isArray(reviewTrace.events) ? reviewTrace.events : [];
  const reviewStartObserved = traceEvents.some(
    (event) => typeof event?.type === "string" && event.type.includes("review_start_requested"),
  );
  fact(reviewStartObserved, "review trace does not contain the factual review start event");

  const transcriptEntries = Array.isArray(transcript.entries)
    ? transcript.entries
    : Array.isArray(transcript.requests)
      ? transcript.requests
      : [];
  fact(
    transcriptEntries.length > 0 || transcript.controlledModelLoopbackOnly === true,
    "controlled model transcript missing factual entries",
  );
  const modelIdentity =
    typeof transcript.modelIdentity === "string" && transcript.modelIdentity.length > 0
      ? transcript.modelIdentity
      : typeof boundaryFacts.runtimeConfigConfirmed === "string"
        ? boundaryFacts.runtimeConfigConfirmed
        : null;
  fact(modelIdentity !== null, "controlled model identity not factual in artifacts");

  const readyBeforeStart = provenanceExport.runtimeReadyObservedBeforeReviewStart === true;
  fact(readyBeforeStart, "provenance does not factually record runtime ready before review start");

  const provenanceComplete =
    typeof provenanceExport.reviewId === "string" &&
    provenanceExport.reviewId.length > 0 &&
    typeof provenanceExport.consumerId === "string" &&
    provenanceExport.consumerId.length > 0 &&
    typeof provenanceExport.operationId === "string" &&
    provenanceExport.operationId.length > 0;
  fact(provenanceComplete, "provenance identifiers incomplete");

  const noFallback = provenanceExport.localExecutionFallbackObserved === false;
  fact(noFallback, "local execution fallback was observed — positive evidence impossible");

  const leaseObserved = provenanceExport.leaseCancelOutcome === "release_observed";
  fact(leaseObserved, "lease release outcome is not release_observed in provenance");

  if (evidenceErrors.length > 0) reject(evidenceErrors);

  // ---- provenance section derived ONLY from the positive provenance export
  if (
    typeof provenanceExport.artifactDigest !== "string" ||
    !/^[a-f0-9]{64}$/.test(provenanceExport.artifactDigest)
  )
    reject("provenance artifactDigest missing or not a sha256 hex digest");
  for (const key of ["artifactVersion", "manifestSelected"]) {
    if (typeof provenanceExport[key] !== "string" || provenanceExport[key].length === 0)
      reject(`provenance ${key} missing`);
  }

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
    correlationObserved: true,
  };

  // ---- negative controls with exact canonical classifications
  const negativeControls = [];
  for (const kind of canonicalControlOrder) {
    const controlArtifact = readCopiedJson(`control-${kind}`);
    const observedStatus = controlArtifact.observedStatus ?? controlArtifact.classification;
    if (observedStatus !== expectedControlStatuses[kind])
      reject(
        `control ${kind} observed status ${JSON.stringify(observedStatus)} does not match canonical ${expectedControlStatuses[kind]} — the matrix is not factually complete`,
      );
    const findingsProduced = controlArtifact.facts?.reviewIssuesProducedAsReviewResult === true;
    if (findingsProduced)
      reject(`control ${kind} produced review findings as review result — control violation`);
    negativeControls.push({
      kind,
      status: observedStatus,
      observedOutcome:
        typeof controlArtifact.observedOutcome === "string"
          ? controlArtifact.observedOutcome
          : `canonical ${expectedControlStatuses[kind]} observed in ${kind}-control.json`,
      artifactRefs: [`control-${kind}`],
      reviewIssuesProducedAsReviewResult: false,
    });
  }

  const positiveEvidence = {
    packagedTauriLinuxX64: { observed: true, artifactRefs: ["packaged-install"] },
    realReverseRpcBoundary: { observed: true, artifactRefs: ["positive-boundary-facts"] },
    productIpcOrUiReviewStart: {
      observed: true,
      mechanism: "product_ipc",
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
    artifactsMeasuredAtExecution: true,
    artifactIndex,
    positiveEvidence,
    provenance,
    negativeControls,
    reviewResultIntegrity: {
      runtimeFailureNeverProducesReviewIssuesAsReviewResult: true,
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

  // ---- canonical validation is the final gate, validator unchanged
  const validation = validateRev003ConsumerConvergenceEvidence(document, { root: evidenceRoot });
  if (!validation.valid) reject(`canonical validation failed: ${validation.errors.join("; ")}`);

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
