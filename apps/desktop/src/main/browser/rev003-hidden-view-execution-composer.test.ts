import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  canonicalizeReviewSourceSnapshot,
  persistCanonicalContextSnapshot,
} from "../agent/review-canonical-snapshots";
import { materializeReviewSource } from "../agent/review-source-snapshot";

const mocks = vi.hoisted(() => ({
  driverRunScenario: vi.fn(),
  driverFactory: vi.fn(),
  runtimeDiagnostics: vi.fn(async () => "supporting/runtime-diagnostics/index.json"),
  windowDiagnostics: vi.fn(async () => "supporting/driver-window-display-diagnostics.json"),
}));

vi.mock("./review-hidden-view-driver", () => ({
  createReviewRunHiddenViewScenarioDriver: mocks.driverFactory,
}));
vi.mock("./review-hidden-view-runtime-diagnostics", () => ({
  exportHiddenViewRuntimeDiagnostics: mocks.runtimeDiagnostics,
}));
vi.mock("./review-hidden-view-window-diagnostics", () => ({
  exportHiddenViewDriverWindowDisplayDiagnostics: mocks.windowDiagnostics,
}));

import { composeRev003HiddenViewExecution } from "./rev003-hidden-view-execution-composer";
import {
  type HiddenViewProbeProvenanceManifest,
  rev003HiddenViewProbeOriginLabel,
  rev003HiddenViewProbeProvenanceKind,
} from "./review-hidden-view-probe-provenance";

const states = [
  "tab_deselected",
  "panel_suppressed_by_overlay",
  "window_minimized",
  "window_hidden",
  "native_set_visible_false",
  "conversation_switched",
];

const negativeTriggers = [
  "close_hosting_tab",
  "close_workspace",
  "cancel_review_run",
  "complete_review_run",
  "container_removed",
] as const;

function measuredNegativeControls(captureRoot: string) {
  return negativeTriggers.map((trigger) => {
    const directory = join(captureRoot, `negative-${trigger}`);
    mkdirSync(directory, { recursive: true });
    const artifactFinalized = trigger !== "container_removed";
    const reviewRunId = `negative-run-${trigger}`;
    const captureSessionId = `negative-capture-${trigger}`;
    const captureOwnerManifestPath = join(directory, "manifest.json");
    const captureEventsPath = join(directory, "events.jsonl");
    writeFileSync(
      captureOwnerManifestPath,
      JSON.stringify({
        reviewRunId,
        captureSessionId,
        ownerType: "review_run_execution",
        visualComponentOwnsCapture: false,
        viewIsConsumerOnly: true,
        ownerActive: false,
        stopReason: trigger,
        finalizedBeforeRemoval: artifactFinalized,
      }),
    );
    writeFileSync(
      captureEventsPath,
      `${JSON.stringify({
        type: "capture_stopped",
        reviewRunId,
        captureSessionId,
        detail: trigger,
      })}\n`,
    );
    return {
      reviewRunId,
      captureSessionId,
      trigger,
      captureStopped: true as const,
      ownerStopped: true as const,
      artifactFinalized,
      mandatoryStop: true as const,
      stopWasCausedByHiddenState: false as const,
      proofOutcome: artifactFinalized
        ? "negative_control_stopped_after_finalization"
        : "fail_closed_no_hidden_view_proof",
      productiveEvidence: {
        measuredAtExecution: true as const,
        captureOwnerManifestPath,
        captureEventsPath,
      },
    };
  });
}

function displayPreflight() {
  return vi.fn(async () => ({
    artifactPath: "supporting/display-inducibility-preflight.json",
    document: { operations: [] },
  }));
}

function runtimeReadiness(options?: {
  operationConsumerId?: string;
  events?: (
    admission: { consumerId?: string; requestId?: string } | undefined,
  ) => Array<Record<string, unknown>>;
}) {
  const waitForRuntime = vi.fn(async (input) => ({
    ...input,
    ...(options?.operationConsumerId ? { consumerId: options.operationConsumerId } : {}),
    schemaVersion: 1,
    operationId: "composer-readiness-operation",
    contractRevision: "rev004-runtime",
    state: "ready",
    stage: "verify_capabilities",
    artifactVersion: "artifact",
    artifactDigest: "a".repeat(64),
    manifestSelected: "manifest",
    checkpointId: "checkpoint",
    eventSequence: 1,
    diagnosticRefs: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }));
  const readRuntimeEvents = vi.fn(async () => {
    const admission = waitForRuntime.mock.calls[0]?.[0] as
      | { consumerId?: string; requestId?: string }
      | undefined;
    if (options?.events) return options.events(admission);
    return [
      {
        sequence: 1,
        type: "ensure_ready.started",
        payload: { consumerId: admission?.consumerId, requestId: admission?.requestId },
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        sequence: 2,
        type: "consumer.cancelled",
        payload: { consumerId: admission?.consumerId },
        createdAt: "2026-01-01T00:00:01.000Z",
      },
    ];
  });
  return {
    waitForRuntime,
    cancelRuntimeConsumer: vi.fn(async () => ({ outcome: "confirmed_cancelled" })),
    readRuntimeEvents,
  };
}

async function fixture() {
  const artifactRoot = mkdtempSync(join(tmpdir(), "hidden-composer-"));
  const captureRoot = join(artifactRoot, "captures");
  mkdirSync(captureRoot, { recursive: true });
  const workspace = join(artifactRoot, "workspace");
  const staging = join(artifactRoot, "staging");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(staging, { recursive: true });
  writeFileSync(join(workspace, "fixture.txt"), "canonical composer fixture\n");
  const source = await canonicalizeReviewSourceSnapshot(
    await materializeReviewSource(workspace, staging),
    artifactRoot,
  );
  const contextSnapshotIds = new Map<string, string>();
  for (const [index] of states.entries()) {
    const scope = {
      runId: `review-run-${index}`,
      originSessionId: "origin-session",
      originAgentRunId: "origin-run",
    };
    const snapshot = {
      ...scope,
      originKind: "agent_tool_invocation" as const,
      originMessageId: "origin-message",
      originRequestEventCursor: null,
      eventCursor: 0,
      entryCount: 0,
    };
    const persisted = await persistCanonicalContextSnapshot(
      { readPage: () => ({ snapshot, entries: [], nextCursor: null }) },
      scope,
      artifactRoot,
    );
    contextSnapshotIds.set(scope.runId, persisted.contextSnapshotId);
  }
  const manifest: HiddenViewProbeProvenanceManifest = {
    schemaVersion: 1 as const,
    kind: rev003HiddenViewProbeProvenanceKind,
    probeOriginLabel: rev003HiddenViewProbeOriginLabel,
    primaryConversationId: "conversation-1",
    alternateConversationId: "conversation-2",
    captureRoot,
    initialBounds: { x: 0, y: 0, width: 800, height: 600 },
    runtime: {
      installationId: "installation",
      compatibleProfileKey: "profile",
      platform: "linux-x64",
      ownership: "managed" as const,
    },
    negativeControls: measuredNegativeControls(captureRoot),
    scenarios: states.map((hiddenState, index) => ({
      hiddenState,
      scope: {
        runId: `review-run-${index}`,
        originSessionId: "origin-session",
        originAgentRunId: "origin-run",
        sourceSnapshotId: source.sourceSnapshotId,
        sessionScope: `child-session-${index}`,
      },
      attemptId: `attempt-${index}`,
      provenance: {
        originMessageId: "origin-message",
        workspaceId: "workspace",
        mode: "review",
        modelSelection: { providerId: "provider", modelId: "model", effortId: "effort" },
        environmentProfileId: "environment",
        policySnapshotId: "policy",
      },
    })),
  };
  const stores = {
    ledger: {
      getRun: vi.fn((scope) => ({
        ...scope,
        originMessageId: "origin-message",
        workspaceId: "workspace",
        mode: "review",
        environmentProfileId: "environment",
        policySnapshotId: "policy",
        modelSelection: {
          providerId: "provider",
          modelId: "model",
          effortId: "effort",
          source: "origin-session-probe-controlled",
          fallback: "forbidden",
        },
        sourceSnapshotId: scope.sourceSnapshotId,
        contextSnapshotId: contextSnapshotIds.get(scope.runId),
        childSessionId: scope.sessionScope,
        executionStatus: "running",
      })),
    },
    execution: { getAttempt: vi.fn(() => ({ state: "running" })) },
    conversationExists: vi.fn(() => true),
  };
  return { artifactRoot, captureRoot, manifest, stores };
}

function arrangeDriver(captureRoot: string, corruptFirstRun = false) {
  const indices = new Map(states.map((state, index) => [state, index]));
  mocks.driverRunScenario.mockReset();
  mocks.driverFactory.mockReset();
  mocks.driverFactory.mockReturnValue({
    runScenario: mocks.driverRunScenario.mockImplementation(async (plan) => {
      const index = indices.get(plan.hiddenState) ?? 0;
      const captureDir = join(captureRoot, `scenario-${index}`);
      mkdirSync(captureDir, { recursive: true });
      return {
        captureDir,
        tracePath: join(captureDir, "trace.jsonl"),
        runId: corruptFirstRun && index === 0 ? "wrong-run" : `review-run-${index}`,
        attemptId: `attempt-${index}`,
        runtimeOperation: { operationId: `operation-${index}` },
        captureSessionId: `capture-${index}`,
      };
    }),
  });
}

describe("composeRev003HiddenViewExecution", () => {
  it("passes per-scenario provenance to the canonical orchestrator without global productive identity", async () => {
    const { artifactRoot, captureRoot, manifest, stores } = await fixture();
    arrangeDriver(captureRoot);
    const orchestrate = vi.fn(async (input) => {
      for (const hiddenState of states) {
        await input.reviewRunBrowserDriver.runScenario({
          hiddenState,
          fixtureUrl: input.fixtureUrl,
        });
      }
      return { scenarios: [] };
    });
    const result = await composeRev003HiddenViewExecution({
      artifactRoot,
      fixtureUrl: "http://127.0.0.1/fixture/index.html",
      manifest,
      virtualWindow: { getBounds: () => manifest.initialBounds } as never,
      measureInitialBounds: vi.fn(async () => manifest.initialBounds),
      stores: stores as never,
      runtimeReadiness: runtimeReadiness() as never,
      executeDisplayPreflight: displayPreflight() as never,
      externalCorrelation: {
        observationRunId: "ci-1",
        observationAttemptId: "ci-attempt-1",
        nonProductiveCorrelationOnly: true,
        provenanceSourceOfTruth: "per_scenario_productive_execution_facts",
      },
      orchestrate: orchestrate as never,
    });
    expect(orchestrate).toHaveBeenCalledOnce();
    const input = orchestrate.mock.calls[0]?.[0];
    expect("stopContract" in input).toBe(false);
    expect(input.runId).toBeUndefined();
    expect(input.attemptId).toBeUndefined();
    expect(input.externalCorrelation).toMatchObject({
      observationRunId: "ci-1",
      nonProductiveCorrelationOnly: true,
      provenanceSourceOfTruth: "per_scenario_productive_execution_facts",
    });
    expect(result.scenarioFacts).toHaveLength(6);
    expect(new Set(result.scenarioFacts.map((fact) => fact.captureSessionId)).size).toBe(6);
    expect(result.scenarioFacts[0]).toMatchObject({
      hiddenState: "tab_deselected",
      runId: "review-run-0",
      attemptId: "attempt-0",
      captureSessionId: "capture-0",
    });
    expect(result.supportingArtifacts.displayInducibilityPreflight).toBe(
      "supporting/display-inducibility-preflight.json",
    );
    expect(result.supportingArtifacts.negativeControlArtifacts).toEqual([
      "supporting/negative-controls.json",
    ]);
  });

  it("rejects bounds that do not match the measured virtual window surface", async () => {
    const { artifactRoot, captureRoot, manifest, stores } = await fixture();
    arrangeDriver(captureRoot);
    await expect(
      composeRev003HiddenViewExecution({
        artifactRoot,
        fixtureUrl: "http://127.0.0.1/fixture/index.html",
        manifest,
        virtualWindow: {
          getBounds: () => ({ x: 0, y: 0, width: 801, height: 600 }),
        } as never,
        measureInitialBounds: vi.fn(async () => ({ x: 0, y: 0, width: 801, height: 600 })),
        stores: stores as never,
        runtimeReadiness: runtimeReadiness() as never,
        executeDisplayPreflight: displayPreflight() as never,
        orchestrate: vi.fn() as never,
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    expect(mocks.driverRunScenario).not.toHaveBeenCalled();
  });

  it("rejects a negative-control matrix without productive owner corroboration", async () => {
    const { artifactRoot, captureRoot, manifest, stores } = await fixture();
    arrangeDriver(captureRoot);
    writeFileSync(
      join(captureRoot, "negative-close_hosting_tab", "manifest.json"),
      JSON.stringify({ reviewRunId: "fabricated" }),
    );
    await expect(
      composeRev003HiddenViewExecution({
        artifactRoot,
        fixtureUrl: "http://127.0.0.1/fixture/index.html",
        manifest,
        virtualWindow: { getBounds: () => manifest.initialBounds } as never,
        measureInitialBounds: vi.fn(async () => manifest.initialBounds),
        stores: stores as never,
        runtimeReadiness: runtimeReadiness() as never,
        executeDisplayPreflight: displayPreflight() as never,
        orchestrate: vi.fn() as never,
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    expect(mocks.driverRunScenario).not.toHaveBeenCalled();
  });

  it("rejects runtime input when live readiness or lease cancellation is unconfirmed", async () => {
    const { artifactRoot, captureRoot, manifest, stores } = await fixture();
    arrangeDriver(captureRoot);
    const readiness = runtimeReadiness();
    readiness.cancelRuntimeConsumer.mockResolvedValue({ outcome: "outcome_unknown" });
    await expect(
      composeRev003HiddenViewExecution({
        artifactRoot,
        fixtureUrl: "http://127.0.0.1/fixture/index.html",
        manifest,
        virtualWindow: { getBounds: () => manifest.initialBounds } as never,
        measureInitialBounds: vi.fn(async () => manifest.initialBounds),
        stores: stores as never,
        runtimeReadiness: readiness as never,
        executeDisplayPreflight: displayPreflight() as never,
        orchestrate: vi.fn() as never,
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    expect(mocks.driverRunScenario).not.toHaveBeenCalled();
  });

  it("runs the display preflight before the matrix and fails closed when it is inconclusive", async () => {
    const { artifactRoot, captureRoot, manifest, stores } = await fixture();
    arrangeDriver(captureRoot);
    const orchestrate = vi.fn(async () => ({}));
    const executeDisplayPreflight = vi.fn(async () => {
      throw Object.assign(new Error("display transition unconfirmed"), {
        proofOutcome: "infrastructure_inconclusive",
      });
    });
    await expect(
      composeRev003HiddenViewExecution({
        artifactRoot,
        fixtureUrl: "http://127.0.0.1/fixture/index.html",
        manifest,
        virtualWindow: { getBounds: () => manifest.initialBounds } as never,
        measureInitialBounds: vi.fn(async () => manifest.initialBounds),
        stores: stores as never,
        runtimeReadiness: runtimeReadiness() as never,
        executeDisplayPreflight: executeDisplayPreflight as never,
        orchestrate: orchestrate as never,
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    expect(executeDisplayPreflight).toHaveBeenCalledOnce();
    expect(mocks.driverRunScenario).not.toHaveBeenCalled();
    expect(orchestrate).not.toHaveBeenCalled();
  });

  it("accepts a joined consumer whose top-level operation consumerId differs when events prove admission", async () => {
    const { artifactRoot, captureRoot, manifest, stores } = await fixture();
    arrangeDriver(captureRoot);
    const readiness = runtimeReadiness({
      operationConsumerId: "original-consumer-not-the-composer",
      events: (admission) => [
        {
          sequence: 1,
          type: "ensure_ready.started",
          payload: {
            consumerId: "original-consumer-not-the-composer",
            requestId: "original-request",
          },
          createdAt: "2026-01-01T00:00:00.000Z",
        },
        {
          sequence: 2,
          type: "ensure_ready.joined",
          payload: { consumerId: admission?.consumerId, requestId: admission?.requestId },
          createdAt: "2026-01-01T00:00:00.500Z",
        },
        {
          sequence: 3,
          type: "consumer.cancelled",
          payload: { consumerId: admission?.consumerId },
          createdAt: "2026-01-01T00:00:01.000Z",
        },
      ],
    });
    const orchestrate = vi.fn(async (input) => {
      for (const hiddenState of states) {
        await input.reviewRunBrowserDriver.runScenario({
          hiddenState,
          fixtureUrl: input.fixtureUrl,
        });
      }
      return { scenarios: [] };
    });
    const result = await composeRev003HiddenViewExecution({
      artifactRoot,
      fixtureUrl: "http://127.0.0.1/fixture/index.html",
      manifest,
      virtualWindow: { getBounds: () => manifest.initialBounds } as never,
      measureInitialBounds: vi.fn(async () => manifest.initialBounds),
      stores: stores as never,
      runtimeReadiness: readiness as never,
      executeDisplayPreflight: displayPreflight() as never,
      orchestrate: orchestrate as never,
    });
    expect(result.scenarioFacts).toHaveLength(6);
    expect(readiness.readRuntimeEvents).toHaveBeenCalledWith("composer-readiness-operation");
  });

  it("fails infrastructure_inconclusive before the driver when no admission event matches", async () => {
    const { artifactRoot, captureRoot, manifest, stores } = await fixture();
    arrangeDriver(captureRoot);
    const readiness = runtimeReadiness({
      operationConsumerId: "original-consumer-not-the-composer",
      events: () => [
        {
          sequence: 1,
          type: "ensure_ready.started",
          payload: {
            consumerId: "original-consumer-not-the-composer",
            requestId: "original-request",
          },
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    const orchestrate = vi.fn();
    await expect(
      composeRev003HiddenViewExecution({
        artifactRoot,
        fixtureUrl: "http://127.0.0.1/fixture/index.html",
        manifest,
        virtualWindow: { getBounds: () => manifest.initialBounds } as never,
        measureInitialBounds: vi.fn(async () => manifest.initialBounds),
        stores: stores as never,
        runtimeReadiness: readiness as never,
        executeDisplayPreflight: displayPreflight() as never,
        orchestrate: orchestrate as never,
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    expect(mocks.driverRunScenario).not.toHaveBeenCalled();
    expect(orchestrate).not.toHaveBeenCalled();
  });

  it("fails infrastructure_inconclusive before the driver when the cancellation event is absent", async () => {
    const { artifactRoot, captureRoot, manifest, stores } = await fixture();
    arrangeDriver(captureRoot);
    const readiness = runtimeReadiness({
      events: (admission) => [
        {
          sequence: 1,
          type: "ensure_ready.started",
          payload: { consumerId: admission?.consumerId, requestId: admission?.requestId },
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    const orchestrate = vi.fn();
    await expect(
      composeRev003HiddenViewExecution({
        artifactRoot,
        fixtureUrl: "http://127.0.0.1/fixture/index.html",
        manifest,
        virtualWindow: { getBounds: () => manifest.initialBounds } as never,
        measureInitialBounds: vi.fn(async () => manifest.initialBounds),
        stores: stores as never,
        runtimeReadiness: readiness as never,
        executeDisplayPreflight: displayPreflight() as never,
        orchestrate: orchestrate as never,
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    expect(mocks.driverRunScenario).not.toHaveBeenCalled();
    expect(orchestrate).not.toHaveBeenCalled();
  });

  it("rejects driver provenance that diverges from the validated scenario facts", async () => {
    const { artifactRoot, captureRoot, manifest, stores } = await fixture();
    arrangeDriver(captureRoot, true);
    const orchestrate = vi.fn(async (input) => {
      await input.reviewRunBrowserDriver.runScenario({
        hiddenState: "tab_deselected",
        fixtureUrl: input.fixtureUrl,
      });
      return {};
    });
    await expect(
      composeRev003HiddenViewExecution({
        artifactRoot,
        fixtureUrl: "http://127.0.0.1/fixture/index.html",
        manifest,
        virtualWindow: { getBounds: () => manifest.initialBounds } as never,
        measureInitialBounds: vi.fn(async () => manifest.initialBounds),
        stores: stores as never,
        runtimeReadiness: runtimeReadiness() as never,
        executeDisplayPreflight: displayPreflight() as never,
        orchestrate: orchestrate as never,
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
  });
});
