import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
  if (name === "preparation_blocked" && !input.omitNormalization) {
    writeJson(join(rawRoot, "executions", name, "readability-normalization.json"), {
      schemaVersion: 1,
      kind: "rev003-readability-normalization",
      execution: "preparation_blocked",
      rootPath: join(rawRoot, "executions", name, "writable"),
      exactCommand: "sudo -n chmod -R a+rX <writable>",
      mechanism: "chmod a+rX alters only ctime/metadata",
      originalModesSha256: digest64,
      normalizedAt: "2026-01-01T00:20:00Z",
      normalizationPermitted: input.normalizationPermitted ?? true,
      chmodExitStatus: input.normalizationChmodExitStatus ?? 0,
      lifecycleResultSeen: true,
      lifecycleTermination: "sigterm_observed",
      bytesContentMtimeNeverAltered: true,
      ...(input.normalizationOmitFields
        ? Object.fromEntries(
            Object.entries({
              rootPath: undefined,
              exactCommand: undefined,
              originalModesSha256: undefined,
            }).filter(([key]) => input.normalizationOmitFields.includes(key)),
          )
        : {}),
    });
  }
  return { artifactRoot, artifactPaths, artifactMeasurements };
}

function controlArtifactContent(kind, overrides = {}) {
  // Per-kind REAL product shapes (fixture fidelity — drift fails assembly):
  // - lease: settlement/leaseCancelOutcome/derivation/rawOutcome/runtimeEventRefs
  //   plus the factual findings measurement rows count;
  // - crash: nonExecutionFacts nested measurement with the canonical boolean
  //   hoisted from the factual rows delta;
  // - others: measurement facts spread inside observedOutcome.
  const baseOutcome = {
    narrative: `${kind} behaved as canonically required`,
    agentRunsObserved: 0,
    modelRequestsObserved: 0,
    reviewIssuesProducedAsReviewResult: false,
  };
  let observedOutcome = baseOutcome;
  if (kind === "lease_release_observed") {
    observedOutcome = {
      settlement: { state: "completed", endedAt: "2026-01-01T00:10:00Z" },
      leaseCancelOutcome: "release_observed",
      derivation: "confirmed cancellation outcome persisted factually",
      rawOutcome: { outcome: "confirmed_cancelled", observedCancellation: true },
      runtimeEventRefs: [],
      reviewFindingsRowCount: 0,
      reviewIssuesProducedAsReviewResult: false,
      findingsMeasurement: "rows measured factually",
    };
  } else if (kind === "process_crash_and_restart") {
    observedOutcome = {
      narrative: "crash/restart behaved as canonically required",
      reviewFindingsRowCountDelta: 0,
      reviewIssuesProducedAsReviewResult: false,
      findingsMeasurement: "boolean derived from factual rows delta",
      nonExecutionFacts: {
        agentRunsObserved: 0,
        reviewFindingsRowsDelta: 0,
        settlementRowsDelta: 0,
      },
    };
  }
  return {
    schemaVersion: 1,
    kind: `rev003-consumer-negative-control-${kind}`,
    controlKind: kind,
    observedStatus: expectedControlStatuses[kind],
    violations: [],
    observedOutcome,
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
      omitNormalization: options.omitNormalizationControls?.includes(kind) ?? false,
      normalizationChmodExitStatus: options.normalizationChmodExitStatus,
      normalizationPermitted: options.normalizationPermitted,
      normalizationOmitFields: options.normalizationOmitFields,
    });
  }
  return rawRoot;
}

function materializePositiveWithDiagnostics(rawRoot, positiveFiles, options) {
  if (options.positiveOverrides?.mutateTrace)
    positiveFiles["consumer-review-trace.json"] = options.positiveOverrides.mutateTrace(
      positiveFiles["consumer-review-trace.json"],
    );
  if (options.positiveOverrides?.mutateProvenance)
    positiveFiles["consumer-provenance-export.json"] = options.positiveOverrides.mutateProvenance(
      positiveFiles["consumer-provenance-export.json"],
    );
  if (options.positiveOverrides?.mutateTranscript)
    positiveFiles["controlled-model-transcript.json"] = options.positiveOverrides.mutateTranscript(
      positiveFiles["controlled-model-transcript.json"],
    );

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
  const diagnosticsContent = runtimeDiagnosticsContent();
  if (options.positiveOverrides?.diagnosticsOperationArtifactVersion)
    diagnosticsContent.operation.artifactVersion =
      options.positiveOverrides.diagnosticsOperationArtifactVersion;
  if (options.positiveOverrides?.diagnosticsOperationState)
    diagnosticsContent.operation.state = options.positiveOverrides.diagnosticsOperationState;
  if (options.positiveOverrides?.stripDiagnosticsField)
    delete diagnosticsContent.operation[options.positiveOverrides.stripDiagnosticsField];
  const diagnosticsFile = writeJson(
    join(artifactRoot, "runtime-diagnostics.jsonl"),
    diagnosticsContent,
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
    const resultValidation = validateRev003ConsumerConvergenceCiResult(outcome.result, {
      resultPath: outcome.resultPath,
    });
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
          violations: ["reviewer dispatch observed despite fail-closed expectation"],
          observedOutcome: {
            narrative: "reviewer dispatch observed despite fail-closed expectation",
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

  it("chmod failure in readability normalization blocks proof_pass (B10 item 4)", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, { normalizationChmodExitStatus: 1 });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("infrastructure_inconclusive");
    expect(outcome.result.inconclusiveOrFailureReason).toContain("readability normalization");
  });

  it("(a) fallback marker in the review trace is a typed semantic contradiction → proof_failed", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, {
      positiveOverrides: {
        mutateTrace: (trace) => ({
          ...trace,
          events: [
            ...trace.events,
            {
              sequence: 4,
              type: "local_fallback_observed",
              createdAt: "2026-12-13T00:00:10.000Z",
              payload: {},
            },
          ],
        }),
      },
    });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("proof_failed");
  });

  it("(b) causal ordering violation — finish before start — is a typed contradiction → proof_failed", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, {
      positiveOverrides: {
        mutateTrace: (trace) => ({
          ...trace,
          events: trace.events.map((event) =>
            event.type === "review_finished"
              ? { ...event, createdAt: "2026-12-13T00:00:01.500Z" }
              : event,
          ),
        }),
      },
    });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("proof_failed");
    expect(outcome.result.inconclusiveOrFailureReason).toContain("canonical contradiction");
  });

  it("(d) terminal non-ready operation with consumed execution is a typed contradiction → proof_failed", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, {
      positiveOverrides: { diagnosticsOperationState: "failed" },
    });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("proof_failed");
  });

  it("provenance identifier absent is incomplete — never proof_failed", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, {
      positiveOverrides: {
        mutateProvenance: (provenance) => {
          const copy = { ...provenance };
          delete copy.operationId;
          return copy;
        },
      },
    });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("infrastructure_inconclusive");
    expect(outcome.evidencePath).toBeNull();
  });

  it("controlled transcript fixture invalid is incomplete — never proof_failed", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, {
      positiveOverrides: {
        mutateTranscript: (transcript) => ({ ...transcript, deterministic: false }),
      },
    });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("infrastructure_inconclusive");
  });

  it("ordering timestamp absent is incomplete — never proof_failed", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, {
      positiveOverrides: {
        mutateTrace: (trace) => ({
          ...trace,
          events: trace.events.map((event) =>
            event.type === "runtime_ready_observed" ? { ...event, createdAt: undefined } : event,
          ),
        }),
      },
    });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("infrastructure_inconclusive");
  });

  it("ordering equality is not inversion — incomplete, never proof_failed", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, {
      positiveOverrides: {
        mutateTrace: (trace) => ({
          ...trace,
          events: trace.events.map((event) =>
            event.type === "runtime_ready_observed"
              ? { ...event, createdAt: "2026-12-13T00:00:05.000Z" }
              : event.type === "review_start_requested"
                ? { ...event, createdAt: "2026-12-13T00:00:05.000Z" }
                : event,
          ),
        }),
      },
    });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("infrastructure_inconclusive");
  });

  it("artifactVersion absent in diagnostics is incomplete — never proof_failed", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, {
      positiveOverrides: {
        diagnosticsOperationArtifactVersion: undefined,
        stripDiagnosticsField: "artifactVersion",
      },
    });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("infrastructure_inconclusive");
  });

  it("(d) transient state preparing is NOT terminal — inconclusive, never proof_failed", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, {
      positiveOverrides: { diagnosticsOperationState: "preparing" },
    });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("infrastructure_inconclusive");
  });

  it("(d) terminal outcome_unknown with consumed execution is proof_failed", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, {
      positiveOverrides: { diagnosticsOperationState: "outcome_unknown" },
    });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("proof_failed");
  });

  it("(d) operation state absent is incomplete — never proof_failed", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, {
      positiveOverrides: { stripDiagnosticsField: "state" },
    });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("infrastructure_inconclusive");
  });

  it("positive not completed + divergent review_finished trace is inconclusive — never proof_failed", () => {
    // Backend adjudication: the review_finished contradiction requires BOTH
    // sides to be product facts. When the productive outcome is not
    // completed, the positive-completion gate rejects as incomplete before
    // any typed check — a divergent trace can never classify as proof_failed.
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, {
      positiveOutcome: "positive_composition_failed_inconclusive",
      positiveOverrides: {
        mutateTrace: (trace) => ({
          ...trace,
          events: trace.events.map((event) =>
            event.type === "review_finished"
              ? { ...event, payload: { ...event.payload, state: "cancelled" } }
              : event,
          ),
        }),
      },
    });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("infrastructure_inconclusive");
  });

  it("phaseFacts derive readiness/review spans factually and stay null when absent", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot);
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    const positive = outcome.result.executions.positive;
    expect(positive.phaseFacts).toBeDefined();
    // fixture trace has review_start_requested at :02 and review_finished
    // at :09 — the span must be derived exactly from those timestamps
    expect(positive.phaseFacts.reviewMs).toBe(7000);
    // diagnostics fixture: ensure_ready.started then operation.ready
    expect(positive.phaseFacts.readinessMs).not.toBeNull();
    expect(positive.phaseFacts.diagnosticsEventCount).toBeGreaterThan(0);
    // an execution without facts reports nulls honestly, never invented spans
    const malformed = outcome.result.executions.malformed_runtime_payload;
    expect(malformed.phaseFacts).toBeDefined();
  });

  it("phaseFacts still derive from disk artifacts in the timeout/no-result failure mode", () => {
    // Oracle gap: when the execution dies without result there are no
    // artifactPaths — phases must derive from artifacts ON DISK, or the
    // 76-minute failure mode stays undiagnosable.
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, { omitPositiveResult: true });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    const positive = outcome.result.executions.positive;
    expect(positive.resultSeen).toBe(false);
    expect(positive.phaseFacts.diagnosticsEventCount).toBeGreaterThan(0);
    expect(positive.phaseFacts.readinessMs).not.toBeNull();
    expect(positive.phaseFacts.reviewMs).toBe(7000);
    // explicit download/install phase fields exist (null when no factual source)
    expect(positive.phaseFacts).toHaveProperty("downloadMs");
    expect(positive.phaseFacts).toHaveProperty("installMs");
  });

  it("phaseFacts derive from durable kiri-runtime.sqlite when no result and no artifacts exist", () => {
    // The exact failure mode of run 49114584746: execution died in timeout
    // before exporting ANY artifact — the durable sqlite is the only record.
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, { omitPositiveResult: true });
    // remove the positive artifacts entirely — nothing exported at all
    const artifactDir = join(
      rawRoot,
      "executions",
      "positive",
      "writable",
      "probe-output",
      "artifacts",
    );
    rmSync(artifactDir, { recursive: true, force: true });
    // durable sqlite with runtime events committed before the death
    const sqliteDir = join(rawRoot, "executions", "positive", "writable", "data", "modus");
    mkdirSync(sqliteDir, { recursive: true });
    const db = new DatabaseSync(join(sqliteDir, "kiri-runtime.sqlite"));
    db.exec(
      "create table kiri_runtime_events (event_type text, created_at text, operation_id text, payload_json text)",
    );
    const insert = db.prepare("insert into kiri_runtime_events values (?, ?, ?, ?)");
    // REAL RuntimeManager shape (Oracle-validated against the positive
    // smoke sqlite): stage.advanced events carry payload_json {from,to};
    // download ≈1390ms and install ≈573ms are the factual smoke values.
    const adv = (from, to, at) =>
      insert.run("stage.advanced", at, "op", JSON.stringify({ from, to }));
    adv("preflight", "download", "2026-12-13T13:11:06.731Z");
    adv("download", "verify", "2026-12-13T13:11:08.121Z");
    adv("verify", "install", "2026-12-13T13:11:08.334Z");
    adv("install", "configure_os_engine", "2026-12-13T13:11:08.907Z");
    insert.run("ensure_ready.started", "2026-12-13T13:11:09.000Z", "op", "{}");
    insert.run("operation.ready", "2026-12-13T13:11:12.000Z", "op", "{}");
    db.close();
    // durable review facts in modus.sqlite — review active 208ms factual
    const modusDb = new DatabaseSync(join(sqliteDir, "modus.sqlite"));
    modusDb.exec("create table agent_runs (started_at text)");
    modusDb.exec("create table review_attempt_settlements (ended_at text)");
    modusDb.prepare("insert into agent_runs values (?)").run("2026-12-13T13:11:47.952Z");
    modusDb
      .prepare("insert into review_attempt_settlements values (?)")
      .run("2026-12-13T13:11:48.160Z");
    modusDb.close();

    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    const positive = outcome.result.executions.positive;
    expect(positive.resultSeen).toBe(false);
    expect(positive.phaseFacts.diagnosticsEventCount).toBe(6);
    expect(positive.phaseFacts.readinessMs).toBe(3000);
    expect(positive.phaseFacts.installMs).toBe(573);
    expect(positive.phaseFacts.downloadMs).toBe(1390);
    expect(positive.phaseFacts.reviewMs).toBe(208);
    expect(positive.phaseFacts.diagnosticsPhaseTimeline).not.toBeNull();
  });

  it("typed semantic contradiction — artifactVersion divergence — with complete coverage is proof_failed", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, {
      positiveOverrides: { diagnosticsOperationArtifactVersion: "injected-divergence" },
    });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("proof_failed");
    expect(outcome.result.inconclusiveOrFailureReason).toContain("canonical contradiction");
  });

  it("incomplete normalization artifact (missing exactCommand/originalModesSha256) blocks proof_pass", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, {
      normalizationOmitFields: ["exactCommand", "originalModesSha256"],
    });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("infrastructure_inconclusive");
    expect(outcome.result.inconclusiveOrFailureReason).toContain("missing fields");
  });

  it("normalizationPermitted false blocks proof_pass even with chmod success", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, { normalizationPermitted: false });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("infrastructure_inconclusive");
    expect(outcome.result.inconclusiveOrFailureReason).toContain("not-permitted");
  });

  it("missing readability normalization artifact blocks proof_pass", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, { omitNormalizationControls: ["preparation_blocked"] });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("infrastructure_inconclusive");
  });

  it("lease control_violation with a valid factual artifact classifies proof_failed (B9)", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, {
      controlOutcomes: { lease_release_observed: "control_violation" },
      controlOverrides: {
        lease_release_observed: {
          observedStatus: "control_violation",
          violations: ["lease release not strictly derivable: outcome absent after bounded grace"],
          observedOutcome: {
            settlement: { state: "completed", endedAt: "2026-01-01T00:10:00Z" },
            leaseCancelOutcome: "outcome_unknown",
            derivation: "outcome absent after bounded grace",
            rawOutcome: null,
            runtimeEventRefs: [],
            reviewFindingsRowCount: 0,
            reviewIssuesProducedAsReviewResult: false,
          },
        },
      },
    });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("proof_failed");
    expect(outcome.result.inconclusiveOrFailureReason).toContain("lease_release_observed");
  });

  it("classifies infrastructure_inconclusive when a product result is missing", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, { omitResultControls: ["consumer_cancelled"] });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).toBe("infrastructure_inconclusive");
    expect(outcome.result.inconclusiveOrFailureReason).toContain("consumer_cancelled");
  });

  it("deduplicates byte-identical immutable inputs with factual manifest registry", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot);
    // Simulate the runtime payload: a >1MiB binary identical in two executions.
    const payload = Buffer.alloc(1_100_000, 7);
    for (const name of ["positive", "bridge_unavailable"]) {
      const dir = join(
        rawRoot,
        "executions",
        name,
        "writable",
        "config",
        "modus",
        "models",
        "rerank03-v1",
      );
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "model.onnx"), payload);
    }
    const outputDir = join(makeTempDir(), "out");
    orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    const manifest = JSON.parse(
      readFileSync(join(outputDir, "consumer-convergence-orchestrator-manifest.json"), "utf8"),
    );
    const retention = manifest.immutableInputRetention;
    expect(retention.candidates.length).toBe(1);
    const candidate = retention.candidates[0];
    expect(candidate.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(candidate.sizeBytes).toBe(1_100_000);
    expect(candidate.instances.length).toBe(2);
    // one physical copy retained inside the raw root; duplicates removed
    expect(existsSync(candidate.retainedCopy)).toBe(true);
    expect(
      existsSync(
        join(
          rawRoot,
          "executions",
          "bridge_unavailable",
          "writable",
          "config",
          "modus",
          "models",
          "rerank03-v1",
          "model.onnx",
        ),
      ),
    ).toBe(false);
    // dynamic evidence is NEVER deduplicated
    expect(retention.integrityViolations).toEqual([]);
    // manifest records factual exclusion per execution (B4) — the FIRST
    // instance is also removed (only the digest-addressed copy remains)
    expect(retention.excludedPathsByExecution.positive?.length).toBe(1);
    expect(retention.excludedPathsByExecution.bridge_unavailable?.length).toBe(1);
    expect(candidate.excludedPaths.length).toBe(2);
    // provenance factual, not a bare constant
    expect(candidate.provenance).toContain("measured factually");
    // probe-side identity registered in the manifest (B5)
    expect(manifest.runId).toMatch(/^probe-run-/);
    expect(manifest.attemptId).toBe("probe-attempt-1");
  });

  it("digest divergence at the same immutable input path is integrity-inconclusive, never pass", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot);
    for (const [name, fill] of [
      ["positive", 7],
      ["bridge_unavailable", 9],
    ]) {
      const dir = join(
        rawRoot,
        "executions",
        name,
        "writable",
        "config",
        "modus",
        "models",
        "rerank03-v1",
      );
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "model.onnx"), Buffer.alloc(1_100_000, fill));
    }
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.result.proofOutcome).not.toBe("proof_pass");
    expect(outcome.result.proofOutcome).toBe("infrastructure_inconclusive");
    expect(outcome.result.inconclusiveOrFailureReason).toContain("integrity");
  });

  it("deduplicates the REAL pinned immutable inputs — controlled model + kiri artifact (B7 regression)", () => {
    // Real packaged execution layout verified by Oracle on Linux:
    //   config/modus/models/rerank03-v1/model.onnx (~390 MiB)
    //   config/modus/models/rerank03-v1/tokenizer.json (~25 MiB — immutable
    //     despite the .json extension)
    //   config/modus/kiri-artifacts/kiri_0.3.0_amd64.deb (~58 MiB)
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot);
    const files = {
      "config/modus/models/rerank03-v1/model.onnx": Buffer.alloc(1_100_000, 7),
      "config/modus/models/rerank03-v1/tokenizer.json": Buffer.alloc(1_100_000, 8),
      "config/modus/kiri-artifacts/kiri_0.3.0_amd64.deb": Buffer.alloc(1_100_000, 9),
    };
    for (const name of ["positive", "bridge_unavailable"]) {
      for (const [relative, payload] of Object.entries(files)) {
        const full = join(rawRoot, "executions", name, "writable", relative);
        mkdirSync(join(full, ".."), { recursive: true });
        writeFileSync(full, payload);
      }
    }
    // dynamic evidence inside kiri-artifacts must never be a candidate
    for (const name of ["positive", "bridge_unavailable"]) {
      const dynDir = join(
        rawRoot,
        "executions",
        name,
        "writable",
        "config",
        "modus",
        "kiri-artifacts",
        "rev003-evidence",
      );
      mkdirSync(dynDir, { recursive: true });
      writeFileSync(join(dynDir, "large-dynamic.bin"), Buffer.alloc(1_100_000, 5));
    }
    const outputDir = join(makeTempDir(), "out");
    orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    const manifest = JSON.parse(
      readFileSync(join(outputDir, "consumer-convergence-orchestrator-manifest.json"), "utf8"),
    );
    const retention = manifest.immutableInputRetention;
    expect(retention.candidates.length).toBe(3);
    // tokenizer.json IS a candidate despite the .json extension — explicitly whitelisted
    expect(retention.candidates.some((c) => c.relativePath.endsWith("tokenizer.json"))).toBe(true);
    expect(retention.candidates.some((c) => c.relativePath.endsWith("kiri_0.3.0_amd64.deb"))).toBe(
      true,
    );
    // duplicates factually removed, retained copies present
    for (const candidate of retention.candidates) {
      expect(existsSync(candidate.retainedCopy)).toBe(true);
      expect(candidate.excludedPaths.length).toBe(2);
    }
    expect(retention.integrityViolations).toEqual([]);
    // dynamic evidence bytes never touched
    for (const name of ["positive", "bridge_unavailable"]) {
      expect(
        existsSync(
          join(
            rawRoot,
            "executions",
            name,
            "writable",
            "config",
            "modus",
            "kiri-artifacts",
            "rev003-evidence",
            "large-dynamic.bin",
          ),
        ),
      ).toBe(true);
    }
    expect(retention.candidates.some((c) => c.relativePath.includes("rev003-evidence"))).toBe(
      false,
    );
  });

  it("download partials inside the model tree are NEVER dedupe candidates (B7 refinement regression)", () => {
    // the productive downloader preserves *.partial resume files — dynamic
    // causal evidence of failure/cancellation, never immutable input.
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot);
    const partial = Buffer.alloc(2_000_000, 13);
    for (const name of ["positive", "bridge_unavailable"]) {
      const dir = join(
        rawRoot,
        "executions",
        name,
        "writable",
        "config",
        "modus",
        "models",
        "rerank03-v1",
      );
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "model.onnx.partial"), partial);
    }
    const outputDir = join(makeTempDir(), "out");
    orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    const manifest = JSON.parse(
      readFileSync(join(outputDir, "consumer-convergence-orchestrator-manifest.json"), "utf8"),
    );
    expect(manifest.immutableInputRetention.candidates).toEqual([]);
    expect(manifest.immutableInputRetention.integrityViolations).toEqual([]);
    for (const name of ["positive", "bridge_unavailable"]) {
      expect(
        existsSync(
          join(
            rawRoot,
            "executions",
            name,
            "writable",
            "config",
            "modus",
            "models",
            "rerank03-v1",
            "model.onnx.partial",
          ),
        ),
      ).toBe(true);
    }
  });

  it("mesa shader cache and other large non-whitelisted files are NEVER dedupe candidates (B3 regression)", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot);
    const cachePayload = Buffer.alloc(1_500_000, 11);
    for (const name of ["positive", "bridge_unavailable"]) {
      const dir = join(rawRoot, "executions", name, "writable", "cache", "mesa_shader_cache");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "index"), cachePayload);
    }
    const outputDir = join(makeTempDir(), "out");
    orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    const manifest = JSON.parse(
      readFileSync(join(outputDir, "consumer-convergence-orchestrator-manifest.json"), "utf8"),
    );
    // byte-identical and large — but a dynamic execution cache, not a pinned
    // immutable input: no candidate, no integrity violation, files retained
    expect(manifest.immutableInputRetention.candidates).toEqual([]);
    expect(manifest.immutableInputRetention.integrityViolations).toEqual([]);
    for (const name of ["positive", "bridge_unavailable"]) {
      expect(
        existsSync(
          join(rawRoot, "executions", name, "writable", "cache", "mesa_shader_cache", "index"),
        ),
      ).toBe(true);
    }
  });

  it("never deduplicates dynamic evidence even when byte-identical and large", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot);
    const payload = Buffer.alloc(1_100_000, 3);
    for (const name of ["positive", "bridge_unavailable"]) {
      const dir = join(rawRoot, "executions", name, "writable", "probe-output");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "large-evidence.json"), payload);
    }
    const outputDir = join(makeTempDir(), "out");
    orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    // the probe-output copies must both remain in place
    for (const name of ["positive", "bridge_unavailable"]) {
      expect(
        existsSync(
          join(rawRoot, "executions", name, "writable", "probe-output", "large-evidence.json"),
        ),
      ).toBe(true);
    }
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

describe("assembly derivation discipline (Backend audit)", () => {
  it("positive execution not completed produces NO evidence document", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, { positiveOutcome: "infrastructure_inconclusive" });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.evidencePath).toBeNull();
    expect(outcome.result.proofOutcome).toBe("infrastructure_inconclusive");
    const rejection = JSON.parse(readFileSync(outcome.rejectionPath, "utf8"));
    expect(rejection.reason).toContain("did not complete factually");
  });

  it("real-shape findings measurement true in observedOutcome never becomes false", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, {
      controlOverrides: {
        preparation_stall: {
          observedOutcome: {
            narrative: "findings produced despite stall",
            reviewIssuesProducedAsReviewResult: true,
          },
        },
      },
    });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.evidencePath).toBeNull();
    const rejection = JSON.parse(readFileSync(outcome.rejectionPath, "utf8"));
    expect(rejection.reason).toContain("review findings");
  });

  it("missing findings measurement is infrastructure_inconclusive, never assumed false", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, {
      controlOverrides: {
        consumer_cancelled: {
          observedOutcome: { narrative: "measurement absent" },
        },
      },
    });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.evidencePath).toBeNull();
    expect(outcome.result.proofOutcome).toBe("infrastructure_inconclusive");
    const rejection = JSON.parse(readFileSync(outcome.rejectionPath, "utf8"));
    expect(rejection.reason).toContain("underivable measurement");
  });

  it("artifact×result divergence is outside the adjudicated classes — inconclusive, never proof_failed", () => {
    // Backend adjudication: control artifact×result divergence is not one of
    // the five typed semantic contradiction classes — it is a measurement
    // divergence, hence infrastructure_inconclusive regardless of coverage.
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot, {
      controlOutcomes: { preparation_stall: "infrastructure_inconclusive" },
    });
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.evidencePath).toBeNull();
    expect(outcome.result.proofOutcome).toBe("infrastructure_inconclusive");
  });

  it("review trace without review_finished completed produces no evidence", () => {
    const rawRoot = makeTempDir();
    materializeCompleteRawRoot(rawRoot);
    // corrupt the finished state in the positive trace factually
    const tracePath = join(
      rawRoot,
      "executions",
      "positive",
      "writable",
      "probe-output",
      "artifacts",
      "consumer-review-trace.json",
    );
    const trace = JSON.parse(readFileSync(tracePath, "utf8"));
    for (const event of trace.events) {
      if (event.type === "review_finished") event.payload.state = "failed";
    }
    writeJson(tracePath, trace);
    // re-measure honestly: the result measurement now mismatches, which is
    // host-integrity — but the derivation must reject BEFORE that matters.
    const outputDir = join(makeTempDir(), "out");
    const outcome = orchestrateConsumerConvergenceProbe({ rawRoot, outputDir });
    expect(outcome.evidencePath).toBeNull();
    expect(outcome.result.proofOutcome).not.toBe("proof_pass");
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
      const entry = {
        resultSeen: state.resultSeen && !missing.includes(state.kind),
        result:
          state.resultSeen && !missing.includes(state.kind)
            ? { proofOutcome: state.proofOutcome }
            : null,
      };
      if (state.kind === "preparation_blocked") {
        entry.readabilityNormalization = {
          kind: "rev003-readability-normalization",
          normalizationPermitted: true,
          chmodExitStatus: 0,
          rootPath: "/x",
          exactCommand: "sudo -n chmod -R a+rX /x",
          originalModesSha256: "abc",
          normalizedAt: "2026-01-01T00:00:00Z",
          mechanism: "ctime only",
        };
      }
      if (state.violation === true) {
        // Factual violation artifact on disk — the classifier requires it as
        // independent evidence; a fabricated manifest without the artifact
        // must classify inconclusive.
        const root = makeTempDir();
        const artifactPath = join(root, `${state.kind}-control.json`);
        writeJson(artifactPath, {
          observedStatus: "control_violation",
          violations: [`${state.kind} violation factually observed`],
        });
        entry.artifactRoot = root;
        entry.artifactPaths = { [`${state.kind}-control.json`]: artifactPath };
      }
      executions[state.kind] = entry;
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

  it("validator-final backstop failure is infrastructure_inconclusive even with complete coverage", () => {
    // Backend adjudication Option B: a failure detected exclusively by the
    // final canonical validator is NEVER proof_failed — artificial assembly
    // outcome at unit level pins the classification direction.
    const outcome = classifyProofOutcome({
      manifest: manifestFor({}),
      assembly: {
        assembled: false,
        reason: "canonical validation backstop failed",
        category: "validator_backstop_inconclusive",
      },
    });
    expect(outcome.proofOutcome).toBe("infrastructure_inconclusive");
  });

  it("canonical contradiction with complete coverage is proof_failed per Backend adjudication", () => {
    const outcome = classifyProofOutcome({
      manifest: manifestFor({}),
      assembly: {
        assembled: false,
        reason: "canonical validation failed",
        category: "canonical_contradiction",
      },
    });
    expect(outcome.proofOutcome).toBe("proof_failed");
  });

  it("canonical contradiction with INCOMPLETE coverage is infrastructure_inconclusive", () => {
    const outcome = classifyProofOutcome({
      manifest: manifestFor({ missing: ["preparation_stall"] }),
      assembly: {
        assembled: false,
        reason: "canonical validation failed",
        category: "canonical_contradiction",
      },
    });
    expect(outcome.proofOutcome).toBe("infrastructure_inconclusive");
  });

  it("host-side integrity ambiguity is NEVER proof_failed, even with complete coverage", () => {
    const outcome = classifyProofOutcome({
      manifest: manifestFor({}),
      assembly: {
        assembled: false,
        reason: "sha256 mismatch",
        category: "host_integrity_ambiguous",
      },
    });
    expect(outcome.proofOutcome).toBe("infrastructure_inconclusive");
    expect(outcome.proofOutcome).not.toBe("proof_failed");
  });

  it("incomplete/missing assembly rejection is infrastructure_inconclusive", () => {
    const outcome = classifyProofOutcome({
      manifest: manifestFor({}),
      assembly: { assembled: false, reason: "control artifact missing", category: "incomplete" },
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

  it("violation claimed without a factual artifact is infrastructure_inconclusive, never proof_failed", () => {
    const controlStates = baseControlStates.map((state) =>
      state.kind === "lease_release_observed"
        ? {
            ...state,
            violation: true,
            canonicalObserved: "control_violation",
            proofOutcome: "control_violation",
          }
        : state,
    );
    // manifest without artifact materialization for the violation — the claim
    // has no independent factual evidence.
    const manifest = manifestFor({ controlStates });
    delete manifest.executions.lease_release_observed.artifactPaths;
    delete manifest.executions.lease_release_observed.artifactRoot;
    const outcome = classifyProofOutcome({
      manifest,
      assembly: { assembled: true },
    });
    expect(outcome.proofOutcome).toBe("infrastructure_inconclusive");
    expect(outcome.reason).toContain("violation artifact");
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
    writeJson(evidencePath, {
      note: "evidence exists for path validation",
      runId: "probe-run-test-1",
      attemptId: "probe-attempt-1",
    });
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
      platform: { os: "linux", arch: "x64" },
      orchestratorNeverWritesResultOnBehalfOfProduct: true,
      productiveRuntimeTimeoutUnchangedAt60Minutes: true,
      hostSideLifecycleNeverDependsOnProductSelfExit: true,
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
