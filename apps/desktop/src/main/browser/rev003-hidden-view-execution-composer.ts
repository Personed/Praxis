import { mkdir, realpath, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import type { BrowserWindow as BrowserWindowType } from "electron";
import { orchestrateHiddenViewProbe } from "../../sidecar/rev003-hidden-view-orchestration";
import type { ReviewExecutionStore } from "../agent/review-execution-store";
import type { ReviewLedgerStore } from "../agent/review-ledger-store";
import {
  infrastructureInconclusive,
  ReviewHiddenControlError,
} from "./review-hidden-control-error";
import { createReviewRunHiddenViewScenarioDriver } from "./review-hidden-view-driver";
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
}): Promise<{
  evidenceDocumentPath: string;
  evidenceDocument: unknown;
  reviewRunIds: string[];
  captureSessionIds: string[];
  captureSessionArtifactPath: string;
  supportingArtifacts: {
    runtimeDiagnosticsExport: string;
    reviewProvenanceExport: string;
    driverWindowDisplayDiagnostics: string;
    negativeControlArtifacts: string[];
  };
}> {
  const artifactRoot = resolve(input.artifactRoot);
  await validateHiddenViewProbeProvenanceManifest({
    artifactRoot,
    manifest: input.manifest,
    stores: input.stores,
  });

  const runtimeOperations: unknown[] = [];
  const captureSessionIds: string[] = [];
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
      if (result.runtimeOperation) runtimeOperations.push(result.runtimeOperation);
      if (result.captureSessionId) captureSessionIds.push(result.captureSessionId);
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
      stopContract: input.manifest.stopContract,
      negativeControls: input.manifest.negativeControls,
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
    negativeControls: input.manifest.negativeControls,
  });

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
    reviewRunIds: input.manifest.scenarios.map((scenario) => scenario.scope.runId),
    captureSessionIds,
    captureSessionArtifactPath: negativeControlArtifact,
    supportingArtifacts: {
      runtimeDiagnosticsExport,
      reviewProvenanceExport,
      driverWindowDisplayDiagnostics,
      negativeControlArtifacts,
    },
  };
}

export function hiddenViewComposerProofOutcome(
  error: unknown,
): "proof_failed" | "infrastructure_inconclusive" {
  return proofOutcome(error);
}
