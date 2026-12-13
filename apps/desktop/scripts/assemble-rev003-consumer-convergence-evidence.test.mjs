import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

import {
  AssemblyRejection,
  assembleConsumerConvergenceEvidence,
  canonicalControlOrder,
} from "./assemble-rev003-consumer-convergence-evidence.mjs";

// The integrated factual assembly path (valid end-to-end assembly, canonical
// validation acceptance, re-measurement, containment, tamper rejection,
// classification) is covered by rev003-consumer-convergence-orchestrator.test.mjs,
// which exercises this assembler through the real orchestrator. This file
// keeps the assembler-direct contract tests.

function minimalManifest(root) {
  return {
    rawArtifactRoot: root,
    runId: "run-1",
    attemptId: "attempt-1",
    packagedInstallEvidencePath: join(root, "packaged-install-evidence.json"),
    positive: {
      artifactRoot: root,
      artifactPaths: {},
      artifactMeasurements: {},
      result: { proofOutcome: "positive_composition_completed_non_probatory" },
    },
    controls: canonicalControlOrder.map((kind) => ({
      kind,
      artifactRoot: root,
      artifactPaths: {},
      artifactMeasurements: {},
    })),
  };
}

test("rejects fail-closed when positive artifacts are absent", () => {
  const root = mkdtempSync(join(tmpdir(), "rev003-assembler-direct-"));
  try {
    expect(() => assembleConsumerConvergenceEvidence(minimalManifest(root))).toThrow(
      AssemblyRejection,
    );
    expect(() => assembleConsumerConvergenceEvidence(minimalManifest(root))).toThrow(
      /positive artifact boundary-facts\.json missing/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects fail-closed when a canonical control is missing entirely", () => {
  const root = mkdtempSync(join(tmpdir(), "rev003-assembler-direct-"));
  try {
    const manifest = minimalManifest(root);
    manifest.controls = manifest.controls.filter(
      (control) => control.kind !== "consumer_cancelled",
    );
    expect(() => assembleConsumerConvergenceEvidence(manifest)).toThrow(
      /missing canonical control consumer_cancelled/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects unexpected extra controls — exactly the 7 canonical controls", () => {
  const root = mkdtempSync(join(tmpdir(), "rev003-assembler-direct-"));
  try {
    const manifest = minimalManifest(root);
    manifest.controls.push({
      kind: "invented_control",
      artifactRoot: root,
      artifactPaths: {},
      artifactMeasurements: {},
    });
    expect(() => assembleConsumerConvergenceEvidence(manifest)).toThrow(
      /unexpected controls present: invented_control/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects a non-object manifest fail-closed", () => {
  expect(() => assembleConsumerConvergenceEvidence(null)).toThrow(AssemblyRejection);
  expect(() => assembleConsumerConvergenceEvidence(undefined)).toThrow(AssemblyRejection);
});
