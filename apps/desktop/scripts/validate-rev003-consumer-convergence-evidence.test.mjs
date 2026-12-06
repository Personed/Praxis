import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

import { rev003LinuxX64OwnerScope } from "./rev003-linux-x64-owner-scope.mjs";
import { validateRev003ConsumerConvergenceEvidence } from "./validate-rev003-consumer-convergence-evidence.mjs";

const runtimeDigest = "a".repeat(64);

function canonicalFixture() {
  const root = mkdtempSync(join(tmpdir(), "rev003-consumer-evidence-"));
  const artifactIndex = [];
  const writeArtifact = (ref, role, content, contentType = "application/json") => {
    const body = typeof content === "string" ? content : JSON.stringify(content, null, 2);
    writeFileSync(join(root, `${ref}.json`), body);
    artifactIndex.push({
      ref,
      role,
      path: `${ref}.json`,
      sha256: createHash("sha256").update(body).digest("hex"),
      sizeBytes: Buffer.byteLength(body),
      measuredAtExecution: true,
      contentType,
    });
  };

  const provenance = {
    reviewId: "review-1",
    consumerId: "review-consumer-1",
    operationId: "operation-1",
    artifactVersion: "0.3.0",
    artifactDigest: runtimeDigest,
    manifestSelected: "matrix#linux-x64",
    runtimeEventRefs: ["runtime-diagnostics"],
    diagnosticRefs: ["runtime-diagnostics"],
    leaseCancelOutcome: "release_observed",
    persistenceRefs: ["review-provenance"],
    correlationObserved: true,
  };

  writeArtifact("package-install", "packaged_install_evidence", {
    packageFormat: "deb",
    installedBinary: "/usr/bin/modus",
    launched: true,
  });
  writeArtifact("reverse-rpc", "reverse_rpc_boundary_evidence", {
    loopbackAuthenticated: true,
    operationsObserved: ["ensureReady", "waitReady", "cancelConsumer"],
  });
  writeArtifact("runtime-diagnostics", "runtime_diagnostics_export", {
    schemaVersion: 1,
    contractRevision: "2026-12-05-rev004-runtime-manager-contract",
    operation: {
      schemaVersion: 1,
      operationId: provenance.operationId,
      consumerId: provenance.consumerId,
      state: "ready",
      stage: "verify_capabilities",
      artifactVersion: provenance.artifactVersion,
      artifactDigest: provenance.artifactDigest,
      manifestSelected: provenance.manifestSelected,
    },
    events: [
      {
        sequence: 1,
        type: "ensure_ready.started",
        payload: { consumerId: provenance.consumerId },
        createdAt: "2026-12-06T06:00:00.000Z",
      },
      {
        sequence: 2,
        type: "operation.ready",
        payload: { artifactDigest: runtimeDigest },
        createdAt: "2026-12-06T06:01:00.000Z",
      },
    ],
    errors: [],
    mutationIntents: [],
    automaticExternalLogSharing: false,
  });
  writeArtifact("review-provenance", "review_provenance_export", {
    schemaVersion: 1,
    kind: "rev003-consumer-provenance-export",
    ...provenance,
    runtimeReadyObservedBeforeReviewStart: true,
    localExecutionFallbackObserved: false,
    localAnalysisPresented: false,
  });
  writeArtifact("review-trace", "product_review_start_trace", {
    schemaVersion: 1,
    kind: "rev003-consumer-review-trace",
    events: [
      {
        sequence: 1,
        type: "runtime_ready_observed",
        payload: { operationId: provenance.operationId },
        createdAt: "2026-12-06T06:01:01.000Z",
      },
      {
        sequence: 2,
        type: "review_start_requested",
        payload: { reviewId: provenance.reviewId, surface: "product_ipc" },
        createdAt: "2026-12-06T06:01:02.000Z",
      },
      {
        sequence: 3,
        type: "review_finished",
        payload: { reviewId: provenance.reviewId },
        createdAt: "2026-12-06T06:01:10.000Z",
      },
    ],
  });
  writeArtifact("controlled-model", "controlled_model_transcript", {
    schemaVersion: 1,
    kind: "rev003-controlled-model-transcript",
    deterministic: true,
    modelIdentity: "controlled-review-model-v1",
    output: "controlled deterministic review output",
  });
  writeArtifact("lease-release", "lease_release_evidence", {
    outcome: "release_observed",
    consumerId: provenance.consumerId,
  });

  const negativeStatuses = {
    bridge_unavailable: "expected_fail_closed_observed",
    malformed_runtime_payload: "expected_fail_closed_observed",
    preparation_blocked: "expected_fail_closed_observed",
    consumer_cancelled: "expected_cancellation_observed",
    process_crash_and_restart: "expected_recovery_observed",
    preparation_timeout: "expected_fail_closed_observed",
    lease_release_observed: "expected_lease_release_observed",
  };
  const negativeControls = Object.entries(negativeStatuses).map(([kind, status]) => {
    writeArtifact(`negative-${kind}`, "negative_control_evidence", {
      kind,
      observed: status,
    });
    return {
      kind,
      status,
      observedOutcome: `${kind} behaved as required`,
      artifactRefs: [`negative-${kind}`],
      reviewIssuesProducedAsReviewResult: false,
    };
  });

  const document = {
    schemaVersion: 1,
    evidenceKind: "rev003-consumer-convergence-evidence",
    status: "linux_x64_probe_evidence_not_homologated",
    scope:
      "Linux x64 scoped consumer-convergence evidence only; no product-wide READY, multiplatform support, REV-003 homologation, temporal stability, or agent workload sandboxing is claimed",
    platform: { os: "linux", arch: "x64" },
    platformScope: rev003LinuxX64OwnerScope,
    runId: "run-consumer-1",
    attemptId: "attempt-consumer-1",
    artifactsMeasuredAtExecution: true,
    artifactIndex,
    positiveEvidence: {
      packagedTauriLinuxX64: { observed: true, artifactRefs: ["package-install"] },
      realReverseRpcBoundary: { observed: true, artifactRefs: ["reverse-rpc"] },
      productIpcOrUiReviewStart: {
        observed: true,
        mechanism: "product_ipc",
        artifactRefs: ["review-trace"],
      },
      controlledDeterministicModel: {
        observed: true,
        modelIdentity: "controlled-review-model-v1",
        deterministicControl: "fixture-controlled-response",
        artifactRefs: ["controlled-model"],
      },
      runtimePreparationReadyBeforeReview: {
        observed: true,
        ordering: "ready_event_before_review_start",
        artifactRefs: ["runtime-diagnostics", "review-trace"],
      },
      provenancePersistedAndCorrelated: { observed: true, artifactRefs: ["review-provenance"] },
      noSilentLocalFallback: {
        observed: true,
        artifactRefs: ["reverse-rpc", "review-provenance", "review-trace"],
      },
    },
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
  return { root, document };
}

test("accepts a canonical scoped evidence package without upgrading claims", () => {
  const { root, document } = canonicalFixture();
  const result = validateRev003ConsumerConvergenceEvidence(document, { root });
  expect(result).toEqual({ valid: true, errors: [] });
});

test("fails closed when runtime provenance does not match the exported operation", () => {
  const { root, document } = canonicalFixture();
  document.provenance.artifactDigest = "b".repeat(64);
  const result = validateRev003ConsumerConvergenceEvidence(document, { root });
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("does not match provenance.artifactDigest");
});

test("fails closed when infrastructure-inconclusive is presented as negative proof", () => {
  const { root, document } = canonicalFixture();
  document.negativeControls[0].status = "infrastructure_inconclusive";
  const result = validateRev003ConsumerConvergenceEvidence(document, { root });
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("never completes the negative matrix");
});

test("fails closed when review starts before runtime readiness", () => {
  const { root, document } = canonicalFixture();
  const traceArtifact = document.artifactIndex.find((artifact) => artifact.ref === "review-trace");
  const trace = {
    schemaVersion: 1,
    kind: "rev003-consumer-review-trace",
    events: [
      {
        sequence: 1,
        type: "review_start_requested",
        payload: { reviewId: "review-1", surface: "product_ipc" },
        createdAt: "2026-12-06T06:01:02.000Z",
      },
      {
        sequence: 2,
        type: "runtime_ready_observed",
        payload: { operationId: "operation-1" },
        createdAt: "2026-12-06T06:01:03.000Z",
      },
      {
        sequence: 3,
        type: "review_finished",
        payload: { reviewId: "review-1" },
        createdAt: "2026-12-06T06:01:10.000Z",
      },
    ],
  };
  const body = JSON.stringify(trace, null, 2);
  writeFileSync(join(root, traceArtifact.path), body);
  traceArtifact.sha256 = createHash("sha256").update(body).digest("hex");
  traceArtifact.sizeBytes = Buffer.byteLength(body);
  const result = validateRev003ConsumerConvergenceEvidence(document, { root });
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("ordering must be ready, review start, review finish");
});

test("fails closed on homologation or workload-scope inflation", () => {
  const { root, document } = canonicalFixture();
  document.claims.consumerConvergenceHomologated = true;
  document.claims.agentWorkloadSandboxedInRuntime = true;
  const result = validateRev003ConsumerConvergenceEvidence(document, { root });
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("claims.consumerConvergenceHomologated");
  expect(result.errors.join("\n")).toContain("claims.agentWorkloadSandboxedInRuntime");
});

test("fails closed when positive evidence references the wrong artifact role", () => {
  const { root, document } = canonicalFixture();
  document.positiveEvidence.productIpcOrUiReviewStart.artifactRefs = ["package-install"];
  const result = validateRev003ConsumerConvergenceEvidence(document, { root });
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("product_review_start_trace artifact");
});

test("fails closed when a local fallback event appears in the product trace", () => {
  const { root, document } = canonicalFixture();
  const traceArtifact = document.artifactIndex.find((artifact) => artifact.ref === "review-trace");
  const trace = JSON.parse(
    JSON.stringify({
      schemaVersion: 1,
      kind: "rev003-consumer-review-trace",
      events: [
        {
          sequence: 1,
          type: "runtime_ready_observed",
          payload: { operationId: "operation-1" },
          createdAt: "2026-12-06T06:01:01.000Z",
        },
        {
          sequence: 2,
          type: "review_start_requested",
          payload: { reviewId: "review-1", surface: "product_ipc" },
          createdAt: "2026-12-06T06:01:02.000Z",
        },
        {
          sequence: 3,
          type: "silent_local_fallback_observed",
          payload: {},
          createdAt: "2026-12-06T06:01:03.000Z",
        },
        {
          sequence: 4,
          type: "review_finished",
          payload: { reviewId: "review-1" },
          createdAt: "2026-12-06T06:01:10.000Z",
        },
      ],
    }),
  );
  const body = JSON.stringify(trace, null, 2);
  writeFileSync(join(root, traceArtifact.path), body);
  traceArtifact.sha256 = createHash("sha256").update(body).digest("hex");
  traceArtifact.sizeBytes = Buffer.byteLength(body);
  const result = validateRev003ConsumerConvergenceEvidence(document, { root });
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("fallback event invalidates positive evidence");
});
