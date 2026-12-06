import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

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

function fixture() {
  const artifactRoot = mkdtempSync(join(tmpdir(), "hidden-composer-"));
  const captureRoot = join(artifactRoot, "captures");
  mkdirSync(captureRoot, { recursive: true });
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
    stopContract: { closeHostingTabStopsCapture: true },
    negativeControls: [{ captureSessionId: "negative-capture" }],
    scenarios: states.map((hiddenState, index) => ({
      hiddenState,
      scope: {
        runId: `review-run-${index}`,
        originSessionId: "origin-session",
        originAgentRunId: "origin-run",
        sourceSnapshotId: `source-snapshot-${index}`,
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
          source: "origin-session-user-selection",
          fallback: "forbidden",
        },
        sourceSnapshotId: scope.sourceSnapshotId,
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
    const { artifactRoot, captureRoot, manifest, stores } = fixture();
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
      virtualWindow: {} as never,
      stores: stores as never,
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
    expect(input.runId).toBeUndefined();
    expect(input.attemptId).toBeUndefined();
    expect(input.externalCorrelation).toMatchObject({
      observationRunId: "ci-1",
      nonProductiveCorrelationOnly: true,
      provenanceSourceOfTruth: "per_scenario_productive_execution_facts",
    });
    expect(result.reviewRunIds).toHaveLength(6);
    expect(result.captureSessionIds).toHaveLength(6);
    expect(new Set(result.captureSessionIds).size).toBe(6);
    expect(result.supportingArtifacts.negativeControlArtifacts).toEqual([
      "supporting/negative-controls.json",
    ]);
  });

  it("rejects driver provenance that diverges from the validated scenario facts", async () => {
    const { artifactRoot, captureRoot, manifest, stores } = fixture();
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
        virtualWindow: {} as never,
        stores: stores as never,
        orchestrate: orchestrate as never,
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
  });
});
