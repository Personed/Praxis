import { mkdir, realpath, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import type { BrowserWindow as BrowserWindowType } from "electron";
import { orchestrateHiddenViewProbe } from "../../sidecar/rev003-hidden-view-orchestration";
import type { ReviewExecutionStore } from "../agent/review-execution-store";
import type { ReviewLedgerStore } from "../agent/review-ledger-store";
import {
  cancelKiriRuntimeConsumer,
  type KiriEnsureReadyInput,
  type KiriRuntimeEvent,
  type KiriRuntimeOperation,
  readKiriRuntimeEvents,
  waitForKiriRuntimeReady,
} from "../kiri/runtime-reverse";
import { closeBrowserTab, createBrowserTab } from "./browser-service";
import {
  infrastructureInconclusive,
  ReviewHiddenControlError,
} from "./review-hidden-control-error";
import {
  measureHiddenViewBrowserSurfaceBounds,
  sameMeasuredBrowserBounds,
} from "./review-hidden-view-bounds-measurement";
import { executeHiddenViewDisplayInducibilityPreflight } from "./review-hidden-view-display-preflight";
import { createReviewRunHiddenViewScenarioDriver } from "./review-hidden-view-driver";
import type { HiddenViewRuntimeInputFact } from "./review-hidden-view-execution-facts";
import { validateMeasuredHiddenViewNegativeControls } from "./review-hidden-view-negative-controls";
import {
  type HiddenViewProbeProvenanceManifest,
  validateHiddenViewProbeProvenanceManifest,
} from "./review-hidden-view-probe-provenance";
import { exportHiddenViewRuntimeDiagnostics } from "./review-hidden-view-runtime-diagnostics";
import { exportHiddenViewDriverWindowDisplayDiagnostics } from "./review-hidden-view-window-diagnostics";

type Stores = {
  ledger: Pick<ReviewLedgerStore, "getRun">;
  execution: Pick<ReviewExecutionStore, "getAttempt">;
  conversationExists(sessionId: string): boolean;
};

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

function proofOutcome(error: unknown): "proof_failed" | "infrastructure_inconclusive" {
  const outcome = (error as { proofOutcome?: unknown } | null)?.proofOutcome;
  return outcome === "proof_failed" ? "proof_failed" : "infrastructure_inconclusive";
}

type MeasureInitialBounds = (input: {
  window: BrowserWindowType;
  workspaceId: string;
}) => Promise<{ x: number; y: number; width: number; height: number }>;

function productionMeasureInitialBounds(input: { window: BrowserWindowType; workspaceId: string }) {
  return measureHiddenViewBrowserSurfaceBounds({
    window: input.window,
    workspaceId: input.workspaceId,
    createTab: createBrowserTab,
    closeTab: closeBrowserTab,
  });
}

async function validateMeasuredWindowBounds(
  expected: { x: number; y: number; width: number; height: number },
  input: {
    window: BrowserWindowType;
    workspaceId: string;
    measureInitialBounds: MeasureInitialBounds;
  },
): Promise<void> {
  try {
    const measured = await input.measureInitialBounds({
      window: input.window,
      workspaceId: input.workspaceId,
    });
    if (!sameMeasuredBrowserBounds(measured, expected)) {
      throw new Error(
        `provisioned initialBounds ${JSON.stringify(expected)} do not match renderer-measured browser bounds ${JSON.stringify(measured)}`,
      );
    }
  } catch (error) {
    if (error instanceof ReviewHiddenControlError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw infrastructureInconclusive(`initial bounds are not factually measured: ${detail}`);
  }
}

function eventPayload(payload: unknown): Record<string, unknown> {
  return typeof payload === "object" && payload !== null
    ? (payload as Record<string, unknown>)
    : {};
}

async function verifyRuntimeInputFact(input: {
  runtime: HiddenViewRuntimeInputFact;
  waitForRuntime: (input: KiriEnsureReadyInput) => Promise<KiriRuntimeOperation>;
  cancelRuntimeConsumer: typeof cancelKiriRuntimeConsumer;
  readRuntimeEvents: (operationId: string) => Promise<KiriRuntimeEvent[]>;
}): Promise<KiriRuntimeOperation> {
  const suffix = `${process.pid}-${Date.now()}`;
  const consumerId = `rev003-hidden-view-composer-${suffix}`;
  const requestId = `rev003-hidden-view-composer-ready-${suffix}`;
  let operation: KiriRuntimeOperation | undefined;
  let waitFailure: unknown;
  try {
    operation = await input.waitForRuntime({ ...input.runtime, requestId, consumerId });
  } catch (error) {
    waitFailure = error;
  }

  let cancellation: Awaited<ReturnType<typeof cancelKiriRuntimeConsumer>> | undefined;
  let cancellationFailure: unknown;
  try {
    cancellation = await input.cancelRuntimeConsumer(consumerId);
  } catch (error) {
    cancellationFailure = error;
  }

  if (waitFailure) {
    const detail = waitFailure instanceof Error ? waitFailure.message : String(waitFailure);
    throw infrastructureInconclusive(
      `RuntimeManager readiness/lease could not be verified from the live bridge: ${detail}`,
    );
  }
  if (!operation || operation.state !== "ready" || operation.stage !== "verify_capabilities") {
    throw infrastructureInconclusive(
      "RuntimeManager readiness verification did not return a live ready operation",
    );
  }
  if (
    operation.installationId !== input.runtime.installationId ||
    operation.compatibleProfileKey !== input.runtime.compatibleProfileKey ||
    operation.platform !== input.runtime.platform ||
    operation.ownership !== input.runtime.ownership
  ) {
    throw infrastructureInconclusive(
      "RuntimeManager readiness operation does not match the provenance runtime input fact",
    );
  }
  // RuntimeManager operations are shared and joinable: ensure_ready can return
  // an existing operation whose top-level consumerId belongs to the original
  // consumer while upserting a lease for the joining one. Top-level consumerId
  // equality is therefore an invalid invariant; the factual admission evidence
  // is the operation event journal, which records ensure_ready.started for the
  // original admission and ensure_ready.joined for every consumer that joined
  // the shared operation, each carrying the exact consumerId and requestId.
  let events: KiriRuntimeEvent[];
  try {
    events = await input.readRuntimeEvents(operation.operationId);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw infrastructureInconclusive(
      `RuntimeManager readiness events could not be read for factual verification: ${detail}`,
    );
  }
  const admitted = events.some((event) => {
    if (event.type !== "ensure_ready.started" && event.type !== "ensure_ready.joined") return false;
    const payload = eventPayload(event.payload);
    return payload.consumerId === consumerId && payload.requestId === requestId;
  });
  if (!admitted) {
    throw infrastructureInconclusive(
      "RuntimeManager readiness operation carries no admission event for the composer consumer/request",
    );
  }
  if (cancellationFailure || cancellation?.outcome !== "confirmed_cancelled") {
    const detail =
      cancellationFailure instanceof Error
        ? cancellationFailure.message
        : String(cancellationFailure);
    throw infrastructureInconclusive(
      `RuntimeManager verification lease cancellation was not confirmed${detail ? `: ${detail}` : ""}`,
    );
  }
  const cancellationRecorded = events.some((event) => {
    if (event.type !== "consumer.cancelled") return false;
    const payload = eventPayload(event.payload);
    return payload.consumerId === consumerId;
  });
  if (!cancellationRecorded) {
    throw infrastructureInconclusive(
      "RuntimeManager readiness operation carries no cancellation event for the composer consumer",
    );
  }
  return operation;
}

/** Productive execution composer for the probe-only hidden-view matrix. It
 * does not admit ReviewRuns or fabricate provenance; it validates externally
 * established provenance against live stores, composes the productive runner
 * through the six-scenario driver and invokes the canonical orchestrator. */
export async function composeRev003HiddenViewExecution(input: {
  artifactRoot: string;
  fixtureUrl: string;
  manifest: HiddenViewProbeProvenanceManifest;
  virtualWindow: BrowserWindowType;
  stores: Stores;
  externalCorrelation?: {
    observationRunId: string;
    observationAttemptId: string;
    nonProductiveCorrelationOnly: true;
    provenanceSourceOfTruth: "per_scenario_productive_execution_facts";
  };
  orchestrate?: typeof orchestrateHiddenViewProbe;
  measureInitialBounds?: MeasureInitialBounds;
  executeDisplayPreflight?: typeof executeHiddenViewDisplayInducibilityPreflight;
  runtimeReadiness?: {
    waitForRuntime?: (input: KiriEnsureReadyInput) => Promise<KiriRuntimeOperation>;
    cancelRuntimeConsumer?: typeof cancelKiriRuntimeConsumer;
    readRuntimeEvents?: (operationId: string) => Promise<KiriRuntimeEvent[]>;
  };
}): Promise<{
  evidenceDocumentPath: string;
  evidenceDocument: unknown;
  scenarioFacts: Array<{
    hiddenState: string;
    runId: string;
    attemptId: string;
    captureSessionId: string;
  }>;
  captureSessionArtifactPath: string;
  supportingArtifacts: {
    runtimeDiagnosticsExport: string;
    reviewProvenanceExport: string;
    driverWindowDisplayDiagnostics: string;
    displayInducibilityPreflight: string;
    negativeControlArtifacts: string[];
  };
}> {
  const artifactRoot = resolve(input.artifactRoot);
  await validateHiddenViewProbeProvenanceManifest({
    artifactRoot,
    manifest: input.manifest,
    stores: input.stores,
  });

  const workspaceId = input.manifest.scenarios[0]?.provenance.workspaceId;
  if (!workspaceId) {
    throw infrastructureInconclusive("provenance manifest does not carry a factual workspace");
  }
  await validateMeasuredWindowBounds(input.manifest.initialBounds, {
    window: input.virtualWindow,
    workspaceId,
    measureInitialBounds: input.measureInitialBounds ?? productionMeasureInitialBounds,
  });
  const measuredNegativeControls = await validateMeasuredHiddenViewNegativeControls({
    captureRoot: input.manifest.captureRoot,
    negativeControls: input.manifest.negativeControls,
    scenarioRunIds: new Set(input.manifest.scenarios.map((scenario) => scenario.scope.runId)),
  });
  const waitForRuntime = input.runtimeReadiness?.waitForRuntime ?? waitForKiriRuntimeReady;
  const cancelRuntimeConsumer =
    input.runtimeReadiness?.cancelRuntimeConsumer ?? cancelKiriRuntimeConsumer;
  const readRuntimeEvents =
    input.runtimeReadiness?.readRuntimeEvents ??
    ((operationId: string) => readKiriRuntimeEvents(operationId));
  const runtimeVerification = await verifyRuntimeInputFact({
    runtime: input.manifest.runtime,
    waitForRuntime,
    cancelRuntimeConsumer,
    readRuntimeEvents,
  });

  const displayPreflight = await (
    input.executeDisplayPreflight ?? executeHiddenViewDisplayInducibilityPreflight
  )({ artifactRoot });

  const runtimeOperations: unknown[] = [runtimeVerification];
  const scenarioFacts: Array<{
    hiddenState: string;
    runId: string;
    attemptId: string;
    captureSessionId: string;
  }> = [];
  const captureDirectories: string[] = [];
  const scenarioByState = new Map(
    input.manifest.scenarios.map((entry) => [entry.hiddenState, entry]),
  );
  const driver = createReviewRunHiddenViewScenarioDriver({
    artifactRoot,
    executionForScenario: (hiddenState) => {
      const scenario = scenarioByState.get(hiddenState);
      if (!scenario) {
        throw infrastructureInconclusive(`missing independent execution facts for ${hiddenState}`);
      }
      return {
        scope: scenario.scope,
        attemptId: scenario.attemptId,
        conversationId: input.manifest.primaryConversationId,
        alternateConversationId: input.manifest.alternateConversationId,
        captureRoot: input.manifest.captureRoot,
        runtime: input.manifest.runtime,
        window: input.virtualWindow,
        initialBounds: input.manifest.initialBounds,
        tracePathForScenario: (state) => join(artifactRoot, "traces", `${state}.jsonl`),
      };
    },
  });
  const observingDriver = {
    runScenario: async (plan: Parameters<typeof driver.runScenario>[0]) => {
      const result = await driver.runScenario(plan);
      const scenario = scenarioByState.get(plan.hiddenState);
      if (
        !scenario ||
        result.runId !== scenario.scope.runId ||
        result.attemptId !== scenario.attemptId
      ) {
        throw infrastructureInconclusive(
          `${plan.hiddenState}: driver returned provenance that does not match the validated scenario facts`,
        );
      }
      if (!result.captureSessionId) {
        throw infrastructureInconclusive(
          `${plan.hiddenState}: driver did not return a factual capture session`,
        );
      }
      if (result.runtimeOperation) runtimeOperations.push(result.runtimeOperation);
      scenarioFacts.push({
        hiddenState: plan.hiddenState,
        runId: result.runId,
        attemptId: result.attemptId,
        captureSessionId: result.captureSessionId,
      });
      captureDirectories.push(result.captureDir);
      return result;
    },
  };

  const evidenceRoot = join(artifactRoot, "evidence");
  const evidenceDocumentPath = join(artifactRoot, "rev003-hidden-view-evidence.json");
  let evidenceDocument: unknown;
  try {
    evidenceDocument = await (input.orchestrate ?? orchestrateHiddenViewProbe)({
      evidenceRoot,
      outputPath: evidenceDocumentPath,
      fixtureUrl: input.fixtureUrl,
      reviewRunBrowserDriver: observingDriver,
      ...(input.externalCorrelation ? { externalCorrelation: input.externalCorrelation } : {}),
      negativeControls: measuredNegativeControls,
    });
  } catch (error) {
    if (error instanceof ReviewHiddenControlError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw infrastructureInconclusive(
      `hidden-view execution composition failed before canonical validation: ${detail}`,
    );
  }

  const runtimeDiagnosticsExport = await exportHiddenViewRuntimeDiagnostics({
    artifactRoot,
    operations: runtimeOperations as never,
  });
  const driverWindowDisplayDiagnostics = await exportHiddenViewDriverWindowDisplayDiagnostics({
    artifactRoot,
    virtualWindow: input.virtualWindow,
    fixtureUrl: input.fixtureUrl,
  });
  const reviewProvenanceExport = join("supporting", "review-provenance.json");
  await writeJson(join(artifactRoot, reviewProvenanceExport), {
    schemaVersion: 1,
    kind: "rev003-hidden-view-review-provenance-export",
    validatedAgainstLiveStores: true,
    manifestPresenceAloneDidNotAuthorizeExecution: true,
    validatedAt: new Date().toISOString(),
    manifest: input.manifest,
  });
  const negativeControlArtifact = "supporting/negative-controls.json";
  const negativeControlArtifacts = [negativeControlArtifact];
  await writeJson(join(artifactRoot, negativeControlArtifact), {
    schemaVersion: 1,
    kind: "rev003-hidden-view-negative-control-artifacts",
    measured: true,
    productiveCaptureOwnerCorroborated: true,
    canonicalEvidenceValidatorAcceptedMeasuredMatrix: true,
    matrixCopiedWithoutCorroboration: false,
    negativeControls: measuredNegativeControls,
  });

  const captureSessionIds = scenarioFacts.map((fact) => fact.captureSessionId);
  if (
    captureSessionIds.length !== input.manifest.scenarios.length ||
    new Set(captureSessionIds).size !== input.manifest.scenarios.length
  ) {
    throw infrastructureInconclusive(
      "not every scenario returned a distinct factual capture session",
    );
  }
  if (
    captureDirectories.length !== input.manifest.scenarios.length ||
    new Set(captureDirectories.map((path) => resolve(path))).size !==
      input.manifest.scenarios.length
  ) {
    throw infrastructureInconclusive(
      "not every scenario returned a distinct factual capture directory",
    );
  }
  const realCaptureRoot = await realpath(resolve(input.manifest.captureRoot));
  for (const directory of captureDirectories) {
    const realDirectory = await realpath(resolve(directory));
    const rel = relative(realCaptureRoot, realDirectory);
    if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`)) {
      throw infrastructureInconclusive(
        "scenario capture directory escapes the factual capture root",
      );
    }
  }
  return {
    evidenceDocumentPath,
    evidenceDocument,
    scenarioFacts,
    captureSessionArtifactPath: negativeControlArtifact,
    supportingArtifacts: {
      runtimeDiagnosticsExport,
      reviewProvenanceExport,
      driverWindowDisplayDiagnostics,
      displayInducibilityPreflight: displayPreflight.artifactPath,
      negativeControlArtifacts,
    },
  };
}

export function hiddenViewComposerProofOutcome(
  error: unknown,
): "proof_failed" | "infrastructure_inconclusive" {
  return proofOutcome(error);
}
