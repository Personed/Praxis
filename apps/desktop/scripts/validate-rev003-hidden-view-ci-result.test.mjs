import { expect, test } from "vitest";
import { validateRev003HiddenViewCiResult } from "./validate-rev003-hidden-view-ci-result.mjs";

function canonical(outcome = "proof_pass") {
  return {
    schemaVersion: 1,
    kind: "rev003-hidden-view-ci-probe-result",
    proofOutcome: outcome,
    runId: "run-1",
    attemptId: "attempt-1",
    rawArtifactRoot: "hidden-view-probe/raw",
    artifactsMeasuredAtExecution: true,
    platform: { os: "linux", arch: "x64" },
    ...(outcome === "proof_pass"
      ? {
          evidenceDocumentPath: "evidence.json",
          reviewRunId: "review-1",
          captureSessionId: "capture-1",
          supportingArtifacts: {
            runtimeDiagnosticsExport: "runtime-diagnostics.json",
            reviewProvenanceExport: "review-provenance.json",
            driverWindowDisplayDiagnostics: "driver-window-display-diagnostics.json",
            negativeControlArtifacts: ["negative-controls/close-tab.json"],
          },
        }
      : {
          inconclusiveOrFailureReason: "state could not be induced or confirmed",
        }),
    ...(outcome === "infrastructure_inconclusive"
      ? {
          infrastructureInconclusiveNeverCountsAsProof: true,
          infrastructureInconclusiveBreaksConsecutivePassCounting: true,
        }
      : {}),
    claims: {
      productWideReady: false,
      multiplatformSupport: false,
      rev003Homologated: false,
      hiddenViewHomologated: false,
      temporalStability: false,
    },
  };
}

test("hidden-view CI result accepts a structurally valid proof pass", () => {
  expect(validateRev003HiddenViewCiResult(canonical())).toEqual({ valid: true, errors: [] });
});

test("hidden-view CI result rejects pass without correlated evidence identity", () => {
  const copy = canonical();
  delete copy.captureSessionId;
  const result = validateRev003HiddenViewCiResult(copy);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("captureSessionId");
});

test("hidden-view CI result enforces honest infrastructure inconclusive", () => {
  expect(validateRev003HiddenViewCiResult(canonical("infrastructure_inconclusive")).valid).toBe(
    true,
  );
  const copy = canonical("infrastructure_inconclusive");
  copy.evidenceDocumentPath = "forged-evidence.json";
  copy.infrastructureInconclusiveNeverCountsAsProof = false;
  const result = validateRev003HiddenViewCiResult(copy);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("must not present an evidence document");
  expect(result.errors.join("\n")).toContain("NeverCountsAsProof");
});

test("hidden-view CI result rejects inflated claims and non-Linux scope", () => {
  const copy = canonical("proof_failed");
  copy.claims.hiddenViewHomologated = true;
  copy.platform.os = "darwin";
  const result = validateRev003HiddenViewCiResult(copy);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("hiddenViewHomologated");
  expect(result.errors.join("\n")).toContain("linux/x64");
});

test("hidden-view CI result rejects artifact references escaping rawArtifactRoot", () => {
  const copy = canonical();
  copy.evidenceDocumentPath = "../evidence.json";
  copy.supportingArtifacts.runtimeDiagnosticsExport = "/tmp/runtime-diagnostics.json";
  copy.supportingArtifacts.negativeControlArtifacts = ["negative-controls/../../escape.json"];
  const result = validateRev003HiddenViewCiResult(copy);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain(
    "evidenceDocumentPath must stay inside rawArtifactRoot",
  );
  expect(result.errors.join("\n")).toContain(
    "runtimeDiagnosticsExport must stay inside rawArtifactRoot",
  );
  expect(result.errors.join("\n")).toContain(
    "negativeControlArtifacts[0] must stay inside rawArtifactRoot",
  );
});

test("hidden-view CI result accepts root-relative and absolute contained artifact references", () => {
  const copy = canonical();
  const absoluteRoot = "/tmp/hidden-view-probe/raw";
  copy.rawArtifactRoot = absoluteRoot;
  copy.supportingArtifacts.reviewProvenanceExport = `${absoluteRoot}/review-provenance.json`;
  copy.supportingArtifacts.negativeControlArtifacts = [
    `${absoluteRoot}/negative-controls/close-tab.json`,
  ];
  expect(validateRev003HiddenViewCiResult(copy)).toEqual({ valid: true, errors: [] });
});
