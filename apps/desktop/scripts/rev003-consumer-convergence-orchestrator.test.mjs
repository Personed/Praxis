import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  AssemblyRejection,
  assembleConsumerConvergenceEvidence,
  canonicalControlOrder,
  expectedControlStatuses,
} from "./assemble-rev003-consumer-convergence-evidence.mjs";
import {
  classifyProofOutcome,
  orchestrateConsumerConvergenceProbe,
} from "./orchestrate-rev003-consumer-convergence-probe.mjs";
import { validateRev003ConsumerConvergenceCiResult } from "./validate-rev003-consumer-convergence-ci-result.mjs";
import { validateRev003ConsumerConvergenceEvidence } from "./validate-rev003-consumer-convergence-evidence.mjs";

const digest64 = "a".repeat(64);
const tempDirs = [];

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), "rev003-consumer-orch-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    rmSync(dir, { recursive: true, force: true });
  }
});

function writeJson(path, value) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
  return path;
}

function measurementOf(path) {
  const bytes = readFileSync(path);
  return {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    sizeBytes: bytes.length,
    measuredAtExecution: true,
  };
}

// Correlated identifiers shared across every artifact — the canonical
// validator cross-validates artifact CONTENT against provenance, so the
// fixture must correlate factually like the real product does.
const REVIEW_ID = "review-1";
const CONSUMER_ID = "agent-review:review-1";
const OPERATION_ID = "operation-1";
const ARTIFACT_VERSION = "0.5.0";
const MANIFEST_SELECTED = "linux-x64/reviewer-profile-v1";

// Build the factual artifact contents in the real shapes the product writes.
function positiveArtifactContents() {
  return {
    "boundary-facts.json": {
      schemaVersion: 1,
      kind: "rev003-consumer-boundary-facts",
      transport: {
        surface: "host-to-sidecar-websocket-rpc",
        admissionTransport: "renderer-to-host-ipc",
        note: "fixture",
      },
      runtimeConfigConfirmed: "controlled-review-model-v1",
    },
    "consumer-review-trace.json": {
      schemaVersion: 1,
      kind: "rev003-consumer-review-trace",
      reviewId: REVIEW_ID,
      operationId: OPERATION_ID,
      consumerId: CONSUMER_ID,
      events: [
        {
          sequence: 1,
          type: "runtime_ready_observed",
          createdAt: "2026-12-13T00:00:01.000Z",
          payload: { operationId: OPERATION_ID, consumerId: CONSUMER_ID },
        },
        {
          sequence: 2,
          type: "review_start_requested",
          createdAt: "2026-12-13T00:00:02.000Z",
          payload: {
            reviewId: REVIEW_ID,
            operationId: OPERATION_ID,
            consumerId: CONSUMER_ID,
            surface: "product_ipc",
          },
        },
        {
          sequence: 3,
          type: "review_finished",
          createdAt: "2026-12-13T00:00:09.000Z",
          payload: { reviewId: REVIEW_ID, state: "completed" },
        },
      ],
    },
    "controlled-model-transcript.json": {
      schemaVersion: 1,
      kind: "rev003-controlled-model-transcript",
      deterministic: true,
      modelIdentity: "controlled-review-model-v1",
      entries: [{ request: "review", response: "controlled" }],
    },
    "consumer-provenance-export.json": {
      schemaVersion: 1,
      kind: "rev003-consumer-provenance-export",
      reviewId: REVIEW_ID,
      consumerId: CONSUMER_ID,
      operationId: OPERATION_ID,
      artifactVersion: ARTIFACT_VERSION,
      artifactDigest: digest64,
      manifestSelected: MANIFEST_SELECTED,
      runtimeReadyObservedBeforeReviewStart: true,
      localExecutionFallbackObserved: false,
      leaseCancelOutcome: "release_observed",
      rawLeaseCancelOutcome: "release_observed",
    },
    "lease-release-observation.json": {
      schemaVersion: 1,
      kind: "rev003-consumer-lease-release-observation",
      leaseCancelOutcome: "release_observed",
    },
  };
}

function runtimeDiagnosticsContent() {
  return {
    schemaVersion: 1,
    automaticExternalLogSharing: false,
    operation: {
      schemaVersion: 1,
      operationId: OPERATION_ID,
      consumerId: CONSUMER_ID,
      state: "ready",
      stage: "verify_capabilities",
      artifactVersion: ARTIFACT_VERSION,
      artifactDigest: digest64,
      manifestSelected: MANIFEST_SELECTED,
    },
    events: [
      {
        sequence: 1,
        type: "ensure_ready.started",
        payload: { consumerId: CONSUMER_ID },
        createdAt: "2026-12-13T00:00:00.000Z",
      },
      {
        sequence: 2,
        type: "operation.ready",
        payload: { artifactDigest: digest64 },
        createdAt: "2026-12-13T00:00:01.000Z",
      },
    ],
    errors: [],
    mutationIntents: [],
  };
}

/** Materialize one execution directory with product-written artifacts and
 * the result json the entrypoint would have written. */
function materializeExecution(input) {
  const {
    rawRoot,
    name,
    artifacts,
    proofOutcome,
    omitResult = false,
    corruptMeasurement = false,
  } = input;
  const artifactRoot = join(rawRoot, "executions", name, "writable", "probe-output", "artifacts");
  mkdirSync(artifactRoot, { recursive: true });
  const artifactPaths = {};
  const artifactMeasurements = {};
  for (const [artifactName, content] of Object.entries(artifacts)) {
    const filePath = writeJson(join(artifactRoot, artifactName), content);
    artifactPaths[artifactName] = filePath;
    artifactMeasurements[artifactName] = measurementOf(filePath);
  }
  if (corruptMeasurement) {
    const first = Object.keys(artifactMeasurements)[0];
    artifactMeasurements[first] = {
      ...artifactMeasurements[first],
      sha256: "0".repeat(64),
    };
  }
  if (!omitResult) {
    writeJson(join(rawRoot, "executions", name, "writable", "probe-output", "result.json"), {
      schemaVersion: 1,
      kind: "rev003-consumer-convergence-probe-result",
      proofOutcome,
      artifactPaths,
      artifactMeasurements,
      artifactsMeasuredAtExecution: true,
    });
  }
  return { artifactRoot, artifactPaths, artifactMeasurements };
}

function controlArtifactContent(kind, overrides = {}) {
  return {
    schemaVersion: 1,
    kind: `rev003-consumer-negative-control-${kind}`,
    controlKind: kind,
    observedStatus: expectedControlStatuses[kind],
    observedOutcome: `${kind} behaved as canonically required`,
    facts: {
      agentRunsObserved: 0,
      modelRequestsObserved: 0,
      reviewIssuesProducedAsReviewResult: false,
    },
    ...overrides,
  };
}

/** Build a complete factual raw root in which every execution observed its
 * canonical outcome. */
function materializeCompleteRawRoot(rawRoot, options = {}) {
  writeJson(join(rawRoot, "packaged-install-evidence.json"), {
    schemaVersion: 1,
    kind: "rev003-consumer-convergence-packaged-install-evidence",
    package: { path: "/x.deb", sha256: digest64, sizeBytes: 100 },
    binary: { path: "/usr/bin/modus", sha256: digest64, sizeBytes: 100 },
    installExitStatus: 0,
    platform: { os: "linux", arch: "x64" },
  });

  // The product keys the diagnostics export as artifactPaths["runtime-diagnostics"]
  // pointing at a FILE path (the export writes a single json file).
  const positiveFiles = { ...positiveArtifactContents() };
  materializePositiveWithDiagnostics(rawRoot, positiveFiles, options);

  for (const kind of canonicalControlOrder) {
    if (options.omitControls?.includes(kind)) continue;
    materializeExecution({
      rawRoot,
      name: kind,
      artifacts: {
        [`${kind}-control.json`]: controlArtifactContent(kind, options.controlOverrides?.[kind]),
      },
      proofOutcome:
        options.controlOutcomes?.[kind] ?? `${expectedControlStatuses[kind]}_non_probatory`,
      omitResult: options.omitResultControls?.includes(kind) ?? false,
      corruptMeasurement: options.corruptMeasurementControls?.includes(kind) ?? false,
    });
  }
  return rawRoot;
}

function materializePositiveWithDiagnostics(rawRoot, positiveFiles, options) {
  const artifactRoot = join(
    rawRoot,
    "executions",
    "positive",
    "writable",
    "probe-output",
    "artifacts",
  );
  mkdirSync(artifactRoot, { recursive: true });
  const artifactPaths = {};
  const artifactMeasurements = {};
  for (const [name, content] of Object.entries(positiveFiles)) {
    const filePath = writeJson(join(artifactRoot, name), content);
    artifactPaths[name] = filePath;
    artifactMeasurements[name] = measurementOf(filePath);
  }
  const diagnosticsFile = writeJson(
    join(artifactRoot, "runtime-diagnostics.jsonl"),
    runtimeDiagnosticsContent(),
  );
  artifactPaths["runtime-diagnostics"] = diagnosticsFile;
  artifactMeasurements["runtime-diagnostics"] = measurementOf(diagnosticsFile);
  if (options.corruptPositiveMeasurement) {
    artifactMeasurements["boundary-facts.json"] = {
      ...artifactMeasurements["boundary-facts.json"],
      sha256: "0".repeat(64),
    };
  }
  if (options.positiveSymlinkEscape) {
    // Replace the boundary facts artifact with a symlink escaping the root.
    const escapeTarget = writeJson(join(rawRoot, "escaped-secret.json"), { escaped: true });
    rmSync(artifactPaths["boundary-facts.json"], { force: true });
    symlinkSync(escapeTarget, artifactPaths["boundary-facts.json"]);
  }
  if (!options.omitPositiveResult) {
    writeJson(join(rawRoot, "executions", "positive", "writable", "probe-output", "result.json"), {
      schemaVersion: 1,
      kind: "rev003-consumer-convergence-probe-result",
      proofOutcome: options.positiveOutcome ?? "positive_composition_completed_non_probatory",
      artifactPaths,
      artifactMeasurements,
      artifactsMeasuredAtExecution: true,
    });
  }
}

describe("orchestrated assembly — integrated factual fixture", () => {
  it("assembles canonical evidence and classifies proof_pass when every fact is complete", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot);
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("proof_pass");
    expect(outcome.evidencePath).not.toBeNull();
    const document = JSON.parse(readFileSync(outcome.evidencePath, "utf8"));
    const validation = validateRev003ConsumerConvergenceEvidence(document, {
      root: join(rawRoot, "evidence"),
    });
    expect(validation).toEqual({ valid: true, errors: [] });
    // re-measured hashes in the index match the copied bytes
    for (const artifact of document.artifactIndex) {
      const bytes = readFileSync(join(rawRoot, "evidence", artifact.path));
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(artifact.sha256);
      expect(artifact.measuredAtExecution).toBe(true);
    }
    expect(document.negativeControls).toHaveLength(7);
    expect(document.positiveEvidence.packagedTauriLinuxX64.observed).toBe(true);
    // ci result itself passes the result validator
    const resultValidation = validateRev003ConsumerConvergenceCiResult(outcome.result);
    expect(resultValidation).toEqual({ valid: true, errors: [] });
  });

  it("rejects assembly fail-closed when a control artifact is missing", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, { omitControls: ["preparation_stall"] });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("infrastructure_inconclusive");
    expect(outcome.evidencePath).toBeNull();
    expect(outcome.rejectionPath).not.toBeNull();
    const rejection = JSON.parse(readFileSync(outcome.rejectionPath, "utf8"));
    expect(rejection.kind).toBe("rev003-consumer-convergence-assembly-rejection");
    // no evidence document may exist
    expect(outcome.result.claims.consumerConvergenceHomologated).toBe(false);
  });

  it("rejects assembly on artifact measurement mismatch (tampered bytes)", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, { corruptPositiveMeasurement: true });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.evidencePath).toBeNull();
    expect(outcome.result.proofOutcome).toBe("infrastructure_inconclusive");
    const rejection = JSON.parse(readFileSync(outcome.rejectionPath, "utf8"));
    expect(rejection.reason).toContain("sha256");
  });

  it("rejects assembly on symlink escape of an artifact source", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, { positiveSymlinkEscape: true });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.evidencePath).toBeNull();
    const rejection = JSON.parse(readFileSync(outcome.rejectionPath, "utf8"));
    expect(rejection.reason).toContain("escape");
  });

  it("classifies proof_failed when a control violation is factually observed", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, {
      controlOutcomes: { bridge_unavailable: "control_violation" },
      controlOverrides: {
        bridge_unavailable: {
          observedStatus: "control_violation",
          facts: {
            agentRunsObserved: 2,
            modelRequestsObserved: 1,
            reviewIssuesProducedAsReviewResult: false,
          },
        },
      },
    });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("proof_failed");
    expect(outcome.result.inconclusiveOrFailureReason).toContain("bridge_unavailable");
  });

  it("classifies infrastructure_inconclusive when a product result is missing", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, { omitResultControls: ["consumer_cancelled"] });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("infrastructure_inconclusive");
    expect(outcome.result.inconclusiveOrFailureReason).toContain("consumer_cancelled");
  });

  it("never writes a result in the product's name — executions without results stay absent", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, { omitResultControls: ["lease_release_observed"] });
    const outputDir = join(makeTempDir(), "out");
    orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    const missingResultPath = join(
      rawRoot,
      "executions",
      "lease_release_observed",
      "writable",
      "probe-output",
      "result.json",
    );
    let exists = true;
    try {
      readFileSync(missingResultPath);
    } catch {
      exists = false;
    }
    expect(exists).toBe(false);
  });
});

describe("classifyProofOutcome — classification matrix", () => {
  const baseControlStates = canonicalControlOrder.map((kind) => ({
    kind,
    resultSeen: true,
    canonicalObserved: expectedControlStatuses[kind],
    violation: false,
    proofOutcome: `${expectedControlStatuses[kind]}_non_probatory`,
  }));

  function manifestFor({
    positiveCompleted = true,
    controlStates = baseControlStates,
    missing = [],
  }) {
    const executions = {
      positive: {
        resultSeen: positiveCompleted || !missing.includes("positive"),
        result: positiveCompleted
          ? { proofOutcome: "positive_composition_completed_non_probatory" }
          : missing.includes("positive")
            ? null
            : { proofOutcome: "infrastructure_inconclusive" },
      },
    };
    for (const state of controlStates) {
      executions[state.kind] = {
        resultSeen: state.resultSeen && !missing.includes(state.kind),
        result:
          state.resultSeen && !missing.includes(state.kind)
            ? { proofOutcome: state.proofOutcome }
            : null,
      };
    }
    return { executions };
  }

  it("proof_pass only with positive completion + all canonical + assembly acceptance", () => {
    const outcome = classifyProofOutcome({
      manifest: manifestFor({}),
      assembly: { assembled: true },
    });
    expect(outcome.proofOutcome).toBe("proof_pass");
  });

  it("assembly rejection blocks proof_pass even with all executions canonical", () => {
    const outcome = classifyProofOutcome({
      manifest: manifestFor({}),
      assembly: { assembled: false, reason: "canonical validation failed" },
    });
    expect(outcome.proofOutcome).toBe("infrastructure_inconclusive");
  });

  it("positive completion missing blocks proof_pass", () => {
    const outcome = classifyProofOutcome({
      manifest: manifestFor({ positiveCompleted: false }),
      assembly: { assembled: true },
    });
    expect(outcome.proofOutcome).toBe("infrastructure_inconclusive");
  });

  it("one non-canonical control blocks proof_pass without violation", () => {
    const controlStates = baseControlStates.map((state) =>
      state.kind === "preparation_stall"
        ? {
            ...state,
            canonicalObserved: "infrastructure_inconclusive",
            proofOutcome: "infrastructure_inconclusive",
          }
        : state,
    );
    const outcome = classifyProofOutcome({
      manifest: manifestFor({ controlStates }),
      assembly: { assembled: true },
    });
    expect(outcome.proofOutcome).toBe("infrastructure_inconclusive");
  });

  it("control violation with complete evidence yields proof_failed", () => {
    const controlStates = baseControlStates.map((state) =>
      state.kind === "malformed_runtime_payload"
        ? {
            ...state,
            violation: true,
            canonicalObserved: "control_violation",
            proofOutcome: "control_violation",
          }
        : state,
    );
    const outcome = classifyProofOutcome({
      manifest: manifestFor({ controlStates }),
      assembly: { assembled: true },
    });
    expect(outcome.proofOutcome).toBe("proof_failed");
  });

  it("infrastructure_inconclusive never masquerades as pass or failure", () => {
    const outcome = classifyProofOutcome({
      manifest: manifestFor({ missing: ["process_crash_and_restart"] }),
      assembly: { assembled: false, reason: "missing artifact" },
    });
    expect(outcome.proofOutcome).toBe("infrastructure_inconclusive");
  });
});

describe("ci result validator", () => {
  function validResult(outputDir, evidenceFileName = "consumer-convergence-evidence.json") {
    const evidencePath = join(outputDir, evidenceFileName);
    writeJson(evidencePath, { note: "evidence exists for path validation" });
    return {
      schemaVersion: 1,
      kind: "rev003-consumer-convergence-ci-probe-result",
      proofOutcome: "proof_pass",
      externalCorrelation: {
        observationRunId: "ci-123",
        observationAttemptId: "ci-1",
        nonProductiveCorrelationOnly: true,
        provenanceSourceOfTruth: "consumer_convergence_productive_execution_facts",
      },
      rawArtifactRoot: outputDir,
      evidenceDocumentPath: evidencePath,
      assemblyRejectionPath: null,
      executions: Object.fromEntries(
        ["positive", ...canonicalControlOrder].map((name) => [name, { resultSeen: true }]),
      ),
      infrastructureInconclusiveNeverCountsAsProof: true,
      infrastructureInconclusiveBreaksConsecutivePassCounting: true,
      claims: {
        productWideReady: false,
        multiplatformSupport: false,
        rev003Homologated: false,
        consumerConvergenceHomologated: false,
        agentWorkloadSandboxedInRuntime: false,
        temporalStability: false,
      },
    };
  }

  it("accepts a complete valid proof_pass result", () => {
    const outputDir = makeTempDir();
    const validation = validateRev003ConsumerConvergenceCiResult(validResult(outputDir));
    expect(validation).toEqual({ valid: true, errors: [] });
  });

  it("rejects unknown proof outcomes", () => {
    const outputDir = makeTempDir();
    const result = { ...validResult(outputDir), proofOutcome: "probable_pass" };
    expect(validateRev003ConsumerConvergenceCiResult(result).valid).toBe(false);
  });

  it("rejects proof_pass without an existing evidence document", () => {
    const outputDir = makeTempDir();
    const result = validResult(outputDir);
    result.evidenceDocumentPath = join(outputDir, "missing.json");
    const validation = validateRev003ConsumerConvergenceCiResult(result);
    expect(validation.valid).toBe(false);
    expect(validation.errors.join(";")).toContain("evidence");
  });

  it("rejects proof_pass with incomplete executions", () => {
    const outputDir = makeTempDir();
    const result = validResult(outputDir);
    result.executions.consumer_cancelled = { resultSeen: false };
    expect(validateRev003ConsumerConvergenceCiResult(result).valid).toBe(false);
  });

  it("rejects homologation claims even in an otherwise valid result", () => {
    const outputDir = makeTempDir();
    const result = validResult(outputDir);
    result.claims.consumerConvergenceHomologated = true;
    expect(validateRev003ConsumerConvergenceCiResult(result).valid).toBe(false);
  });

  it("rejects malformed correlation ids", () => {
    const outputDir = makeTempDir();
    const result = validResult(outputDir);
    result.externalCorrelation.observationRunId = "123";
    expect(validateRev003ConsumerConvergenceCiResult(result).valid).toBe(false);
  });
});

describe("assembly fail-closed unit behavior", () => {
  it("AssemblyRejection is a distinct error type", () => {
    expect(new AssemblyRejection("x")).toBeInstanceOf(Error);
  });

  it("rejects a manifest missing canonical controls", () => {
    expect(() =>
      assembleConsumerConvergenceEvidence({
        rawArtifactRoot: makeTempDir(),
        runId: "r",
        attemptId: "a",
        packagedInstallEvidencePath: "/dev/null",
        positive: { artifactRoot: "/tmp", artifactPaths: {}, artifactMeasurements: {} },
        controls: [],
      }),
    ).toThrow(AssemblyRejection);
  });
});
