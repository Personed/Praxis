import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

import { assembleConsumerConvergenceEvidence } from "./assemble-rev003-consumer-convergence-evidence.mjs";
import { canonicalFixture } from "./rev003-consumer-convergence-evidence.fixture.mjs";
import { validateRev003ConsumerConvergenceEvidence } from "./validate-rev003-consumer-convergence-evidence.mjs";

function descriptorFromFixture(document, root) {
  return {
    root,
    runId: document.runId,
    attemptId: document.attemptId,
    artifacts: document.artifactIndex.map(({ ref, role, path, contentType }) => ({
      ref,
      role,
      path,
      contentType,
    })),
    positiveEvidence: document.positiveEvidence,
    provenance: document.provenance,
    negativeControls: document.negativeControls,
  };
}

test("assembles measured consumer evidence that passes canonical validation", () => {
  const { root, document } = canonicalFixture();
  const output = join(mkdtempSync(join(tmpdir(), "rev003-consumer-assembled-")), "evidence.json");
  const assembled = assembleConsumerConvergenceEvidence({
    ...descriptorFromFixture(document, root),
    outputPath: output,
  });
  expect(assembled.artifactIndex).toEqual(document.artifactIndex);
  expect(validateRev003ConsumerConvergenceEvidence(assembled, { root })).toEqual({
    valid: true,
    errors: [],
  });
  expect(JSON.parse(readFileSync(output, "utf8")).claims.rev003Homologated).toBe(false);
  rmSync(root, { recursive: true, force: true });
});

test("fails closed instead of assembling evidence that canonical validation rejects", () => {
  const { root, document } = canonicalFixture();
  const descriptor = descriptorFromFixture(document, root);
  descriptor.provenance = { ...descriptor.provenance, artifactDigest: "b".repeat(64) };
  expect(() => assembleConsumerConvergenceEvidence(descriptor)).toThrow(
    "failed canonical validation",
  );
  rmSync(root, { recursive: true, force: true });
});
