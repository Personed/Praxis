import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

import { canonicalFixture } from "./rev003-consumer-convergence-evidence.fixture.mjs";
import { validateRev003ConsumerConvergenceEvidence } from "./validate-rev003-consumer-convergence-evidence.mjs";

function rewriteJsonArtifact(root, document, ref, mutate) {
  const artifact = document.artifactIndex.find((entry) => entry.ref === ref);
  const value = JSON.parse(readFileSync(join(root, artifact.path), "utf8"));
  mutate(value);
  const body = JSON.stringify(value, null, 2);
  writeFileSync(join(root, artifact.path), body);
  artifact.sha256 = createHash("sha256").update(body).digest("hex");
  artifact.sizeBytes = Buffer.byteLength(body);
}

function expectSpecificInvalid(result, messagePart) {
  expect(result.valid).toBe(false);
  expect(result.errors.length).toBeGreaterThan(0);
  expect(result.errors.join("\n")).toContain(messagePart);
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

test("fails closed when an artifact path escapes the root through a symlink", () => {
  const { root, document } = canonicalFixture();
  const outsideRoot = mkdtempSync(join(tmpdir(), "rev003-consumer-outside-"));
  const outside = join(outsideRoot, "outside.json");
  writeFileSync(outside, "{}");
  const artifact = document.artifactIndex.find((entry) => entry.ref === "package-install");
  symlinkSync(outside, join(root, "package-install-link.json"));
  artifact.path = "package-install-link.json";
  const result = validateRev003ConsumerConvergenceEvidence(document, { root });
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("must stay inside the evidence root");
  rmSync(outsideRoot, { recursive: true, force: true });
});

test("negative matrix rejects absent or forged provenance with specific errors", () => {
  const absent = canonicalFixture();
  delete absent.document.provenance;
  expectSpecificInvalid(
    validateRev003ConsumerConvergenceEvidence(absent.document, { root: absent.root }),
    "provenance: object required",
  );

  const forged = canonicalFixture();
  forged.document.provenance.operationId = "operation-forged";
  expectSpecificInvalid(
    validateRev003ConsumerConvergenceEvidence(forged.document, { root: forged.root }),
    "does not match provenance.operationId",
  );
});

test("negative matrix rejects readiness without the consumer lease admission", () => {
  const missingAdmission = canonicalFixture();
  rewriteJsonArtifact(
    missingAdmission.root,
    missingAdmission.document,
    "runtime-diagnostics",
    (diagnostics) => {
      diagnostics.events = diagnostics.events.filter(
        (event) => event.type !== "ensure_ready.started",
      );
    },
  );
  expectSpecificInvalid(
    validateRev003ConsumerConvergenceEvidence(missingAdmission.document, {
      root: missingAdmission.root,
    }),
    "missing consumer lease admission event",
  );

  const wrongConsumer = canonicalFixture();
  rewriteJsonArtifact(
    wrongConsumer.root,
    wrongConsumer.document,
    "runtime-diagnostics",
    (diagnostics) => {
      diagnostics.events.find((event) => event.type === "ensure_ready.started").payload.consumerId =
        "other-consumer";
    },
  );
  expectSpecificInvalid(
    validateRev003ConsumerConvergenceEvidence(wrongConsumer.document, {
      root: wrongConsumer.root,
    }),
    "consumer lease admission does not match provenance consumerId",
  );
});

test("negative matrix rejects consumption without gate correlation", () => {
  const missingOperationGate = canonicalFixture();
  rewriteJsonArtifact(
    missingOperationGate.root,
    missingOperationGate.document,
    "review-trace",
    (trace) => {
      delete trace.events.find((event) => event.type === "review_start_requested").payload
        .operationId;
    },
  );
  expectSpecificInvalid(
    validateRev003ConsumerConvergenceEvidence(missingOperationGate.document, {
      root: missingOperationGate.root,
    }),
    "review start does not match provenance operationId",
  );

  const missingConsumerGate = canonicalFixture();
  rewriteJsonArtifact(
    missingConsumerGate.root,
    missingConsumerGate.document,
    "review-trace",
    (trace) => {
      delete trace.events.find((event) => event.type === "review_start_requested").payload
        .consumerId;
    },
  );
  expectSpecificInvalid(
    validateRev003ConsumerConvergenceEvidence(missingConsumerGate.document, {
      root: missingConsumerGate.root,
    }),
    "review start does not match provenance consumerId",
  );
});

test("negative matrix rejects incompatible timestamps with specific errors", () => {
  const traceTimeTravel = canonicalFixture();
  rewriteJsonArtifact(traceTimeTravel.root, traceTimeTravel.document, "review-trace", (trace) => {
    trace.events.find((event) => event.type === "review_finished").createdAt =
      "2026-12-06T06:01:00.000Z";
  });
  expectSpecificInvalid(
    validateRev003ConsumerConvergenceEvidence(traceTimeTravel.document, {
      root: traceTimeTravel.root,
    }),
    "timestamps must be compatible with ready <= review start <= review finish",
  );

  const runtimeTimeTravel = canonicalFixture();
  rewriteJsonArtifact(
    runtimeTimeTravel.root,
    runtimeTimeTravel.document,
    "runtime-diagnostics",
    (diagnostics) => {
      diagnostics.events[1].createdAt = "2026-12-06T05:59:59.000Z";
    },
  );
  expectSpecificInvalid(
    validateRev003ConsumerConvergenceEvidence(runtimeTimeTravel.document, {
      root: runtimeTimeTravel.root,
    }),
    "runtime diagnostics event timestamps must increase monotonically",
  );
});

test("negative matrix rejects descorrelated consumer and operation ids", () => {
  const wrongReadyConsumer = canonicalFixture();
  rewriteJsonArtifact(
    wrongReadyConsumer.root,
    wrongReadyConsumer.document,
    "review-trace",
    (trace) => {
      trace.events.find((event) => event.type === "runtime_ready_observed").payload.consumerId =
        "other-consumer";
    },
  );
  expectSpecificInvalid(
    validateRev003ConsumerConvergenceEvidence(wrongReadyConsumer.document, {
      root: wrongReadyConsumer.root,
    }),
    "ready event does not match provenance consumerId",
  );

  const wrongStartOperation = canonicalFixture();
  rewriteJsonArtifact(
    wrongStartOperation.root,
    wrongStartOperation.document,
    "review-trace",
    (trace) => {
      trace.events.find((event) => event.type === "review_start_requested").payload.operationId =
        "other-operation";
    },
  );
  expectSpecificInvalid(
    validateRev003ConsumerConvergenceEvidence(wrongStartOperation.document, {
      root: wrongStartOperation.root,
    }),
    "review start does not match provenance operationId",
  );
});
