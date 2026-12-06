import { expect, test } from "vitest";
import { validateRev003HiddenViewCiResult } from "./validate-rev003-hidden-view-ci-result.mjs";

function canonical(outcome = "proof_pass") {
  return {
    schemaVersion: 1,
    kind: "rev003-hidden-view-ci-probe-result",
    proofOutcome: outcome,
    externalCorrelation: {
      observationRunId: "ci-123",
      observationAttemptId: "ci-1",
      nonProductiveCorrelationOnly: true,
      provenanceSourceOfTruth: "per_scenario_productive_execution_facts",
    },
    rawArtifactRoot: "hidden-view-probe/raw",
    artifactsMeasuredAtExecution: true,
    platform: { os: "linux", arch: "x64" },
    ...(outcome === "proof_pass"
      ? {
          evidenceDocumentPath: "evidence.json",
          scenarioFacts: [
            "tab_deselected",
            "panel_suppressed_by_overlay",
            "window_minimized",
            "window_hidden",
            "native_set_visible_false",
            "conversation_switched",
          ].map((hiddenState, index) => ({
            hiddenState,
            runId: `review-run-${index + 1}`,
            attemptId: `attempt-${index + 1}`,
            captureSessionId: `capture-${index + 1}`,
          })),
          supportingArtifacts: {
            runtimeDiagnosticsExport: "runtime-diagnostics.json",
            reviewProvenanceExport: "review-provenance.json",
            driverWindowDisplayDiagnostics: "driver-window-display-diagnostics.json",
            displayInducibilityPreflight: "display-inducibility-preflight.json",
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

test("hidden-view CI result rejects singular or missing per-scenario provenance", () => {
  const copy = canonical();
  delete copy.scenarioFacts;
  copy.reviewRunId = "review-1";
  copy.captureSessionId = "capture-1";
  const result = validateRev003HiddenViewCiResult(copy);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("singular ownership identity is forbidden");
  expect(result.errors.join("\n")).toContain("exactly one factual provenance entry");
});

test("hidden-view CI result rejects reused per-scenario provenance", () => {
  const copy = canonical();
  copy.scenarioFacts[1].runId = copy.scenarioFacts[0].runId;
  copy.scenarioFacts[2].attemptId = copy.scenarioFacts[0].attemptId;
  copy.scenarioFacts[3].captureSessionId = copy.scenarioFacts[0].captureSessionId;
  const result = validateRev003HiddenViewCiResult(copy);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("runId: must be independent per scenario");
  expect(result.errors.join("\n")).toContain("attemptId: must be independent per scenario");
  expect(result.errors.join("\n")).toContain("captureSessionId: must be independent per scenario");
});

test("hidden-view CI result requires explicitly non-productive external CI correlation", () => {
  const copy = canonical("infrastructure_inconclusive");
  copy.externalCorrelation.nonProductiveCorrelationOnly = false;
  copy.externalCorrelation.provenanceSourceOfTruth = "external_ci_identity";
  const result = validateRev003HiddenViewCiResult(copy);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("nonProductiveCorrelationOnly");
  expect(result.errors.join("\n")).toContain("per_scenario_productive_execution_facts");

  const mismatched = canonical("infrastructure_inconclusive");
  const exact = validateRev003HiddenViewCiResult(mismatched, {
    expectedObservationRunId: "ci-other",
    expectedObservationAttemptId: "ci-1",
  });
  expect(exact.valid).toBe(false);
  expect(exact.errors.join("\n")).toContain("must match the GitHub Actions run correlation");
});

test("hidden-view CI result rejects legacy top-level run and attempt identity", () => {
  const copy = canonical();
  copy.runId = "run-1";
  copy.attemptId = "attempt-1";
  const result = validateRev003HiddenViewCiResult(copy);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("runId: top-level productive-looking identity");
  expect(result.errors.join("\n")).toContain("attemptId: top-level productive-looking identity");
});

test("hidden-view CI result cross-checks scenario facts against evidence when supplied", () => {
  const copy = canonical();
  const evidenceDocument = {
    scenarios: copy.scenarioFacts.map((fact) => ({
      hiddenTransition: { hiddenState: fact.hiddenState },
      ownership: { captureSessionId: fact.captureSessionId },
      evidencePackage: { manifest: { runId: fact.runId, attemptId: fact.attemptId } },
    })),
  };
  expect(validateRev003HiddenViewCiResult(copy, { evidenceDocument })).toEqual({
    valid: true,
    errors: [],
  });
  copy.scenarioFacts[0].attemptId = "fabricated-attempt";
  const result = validateRev003HiddenViewCiResult(copy, { evidenceDocument });
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("must match the evidence scenario manifest attemptId");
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

test("hidden-view CI result requires the factual display preflight artifact reference", () => {
  const copy = canonical();
  copy.supportingArtifacts.displayInducibilityPreflight = "preflight.txt";
  const result = validateRev003HiddenViewCiResult(copy);
  expect(result.valid).toBe(false);
  expect(result.errors.join("\n")).toContain("display-inducibility-preflight.json");
});
