import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

import { canonicalFixture } from "./rev003-consumer-convergence-evidence.fixture.mjs";
import { validateRev003ConsumerConvergenceEvidence } from "./validate-rev003-consumer-convergence-evidence.mjs";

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
