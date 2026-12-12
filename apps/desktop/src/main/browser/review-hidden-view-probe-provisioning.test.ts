import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { hiddenViewMandatoryNegativeTriggers } from "./review-hidden-view-negative-controls";

let userData: string;
vi.mock("electron", () => ({
  app: {
    getPath: () => userData,
  },
}));

const { getDatabase } = await import("../db/database");
const { recordAgentEvent } = await import("../agent/agent-event-store");
const { createAgentRun, updateAgentRunStatus } = await import("../agent/agent-run-store");
const { createAgentSessionRecord, getAgentSession } = await import("../agent/agent-store");
const { ReviewExecutionStore } = await import("../agent/review-execution-store");
const { ReviewHistoryStore } = await import("../agent/review-history-store");
const { ReviewLedgerStore } = await import("../agent/review-ledger-store");
const { materializeReviewSource } = await import("../agent/review-source-snapshot");
const { canonicalizeReviewSourceSnapshot, persistCanonicalContextSnapshot } = await import(
  "../agent/review-canonical-snapshots"
);
const { upsertWorkspace } = await import("../workspace/workspace-store");
const {
  hiddenViewProbeProvisioningActivated,
  provisionHiddenViewProbeProvenance,
  runRev003HiddenViewProbeProvisioning,
} = await import("./review-hidden-view-probe-provisioning");

const states = [
  "tab_deselected",
  "panel_suppressed_by_overlay",
  "window_minimized",
  "window_hidden",
  "native_set_visible_false",
  "conversation_switched",
] as const;

const roots: string[] = [];
function root() {
  userData ??= mkdtempSync(join(tmpdir(), "rev003-probe-provisioning-userdata-"));
  const path = mkdtempSync(join(tmpdir(), "rev003-probe-provisioning-"));
  roots.push(path);
  return path;
}
afterEach(() => {
  while (roots.length) rmSync(roots.pop() as string, { recursive: true, force: true });
});

function writeNegativeControls(captureRoot: string) {
  return hiddenViewMandatoryNegativeTriggers.map((trigger, index) => {
    const reviewRunId = `negative-run-${index}`;
    const captureSessionId = `negative-capture-${index}`;
    const directory = join(captureRoot, `negative-${trigger}`);
    mkdirSync(directory, { recursive: true });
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
        finalizedBeforeRemoval: trigger !== "container_removed",
      }),
    );
    writeFileSync(
      captureEventsPath,
      `${JSON.stringify({ type: "capture_stopped", reviewRunId, captureSessionId, detail: trigger })}\n`,
    );
    return {
      reviewRunId,
      captureSessionId,
      trigger,
      captureStopped: true,
      ownerStopped: true,
      artifactFinalized: trigger !== "container_removed",
      mandatoryStop: true,
      stopWasCausedByHiddenState: false,
      proofOutcome:
        trigger === "container_removed"
          ? "fail_closed_no_hidden_view_proof"
          : "negative_control_stopped_after_finalization",
      productiveEvidence: {
        measuredAtExecution: true,
        captureOwnerManifestPath,
        captureEventsPath,
      },
    };
  });
}

function deps(workspaceId: string) {
  const sessions = new Map<string, { id: string; parentSessionId?: string }>();
  const runs = new Map<string, unknown>();
  const reviews = new Map<string, Record<string, unknown>>();
  let sessionCounter = 0;
  const events: unknown[] = [];
  const statusUpdates: unknown[] = [];
  const ledger = {
    admit(input: Record<string, unknown>) {
      reviews.set(input.runId as string, {
        ...input,
        executionStatus: "queued",
        lifecycleSequence: 1,
        modelSelection: {
          ...(input.modelSelection as object),
          source: "origin-session-probe-controlled",
          fallback: "forbidden",
        },
        contextSnapshotId: null,
        sourceSnapshotId: null,
        childSessionId: null,
      });
    },
    getRun(scope: Record<string, unknown>) {
      const run = reviews.get(scope.runId as string);
      if (!run) throw new Error("Review origin is unavailable in the requested scope");
      return run;
    },
    transition(
      scope: Record<string, unknown>,
      input: { afterSequence: number; change: Record<string, unknown> },
    ) {
      const run = reviews.get(scope.runId as string) as Record<string, unknown>;
      if (!run || run.lifecycleSequence !== input.afterSequence) throw new Error("stale");
      if (input.change.type === "admitted") run.executionStatus = "snapshotting";
      if (input.change.type === "snapshot_persisted") {
        run.executionStatus = "preparing";
        run.contextSnapshotId = input.change.contextSnapshotId;
        run.sourceSnapshotId = input.change.sourceSnapshotId;
      }
      if (input.change.type === "environment_ready") {
        run.executionStatus = "running";
        run.childSessionId = input.change.childSessionId;
      }
      run.lifecycleSequence = (run.lifecycleSequence as number) + 1;
    },
  };
  const historyStore = {
    getSnapshot: vi.fn((scope: Record<string, unknown>) => ({
      ...scope,
      originMessageId: "origin-message",
      eventCursor: events.length,
      entryCount: 0,
    })),
    readPage: vi.fn((scope: Record<string, unknown>) => ({
      snapshot: {
        ...scope,
        originMessageId: "origin-message",
        eventCursor: events.length,
        entryCount: 0,
      },
      entries: [],
      nextCursor: null,
    })),
  };
  return {
    events,
    statusUpdates,
    deps: {
      upsertWorkspace: vi.fn((rootPath: string) => ({
        id: workspaceId,
        rootPath,
        displayName: "workspace",
        isGitRepository: false,
        lastOpenedAt: "now",
        pinned: false,
      })),
      createAgentSessionRecord: vi.fn((input: { parentSessionId?: string }) => {
        const id = `session-${++sessionCounter}`;
        sessions.set(id, {
          id,
          ...(input.parentSessionId ? { parentSessionId: input.parentSessionId } : {}),
        });
        return { id };
      }),
      createAgentRun: vi.fn((input: { sessionId: string; userMessageId?: string }) => {
        const id = "origin-agent-run";
        runs.set(id, input);
        return { id, sessionId: input.sessionId };
      }),
      updateAgentRunStatus: vi.fn((runId: string, status: string) => {
        statusUpdates.push({ runId, status });
        return undefined;
      }),
      recordAgentEvent: vi.fn((event: unknown) => {
        events.push(event);
        return events.length;
      }),
      materializeReviewSource,
      canonicalizeSourceSnapshot: canonicalizeReviewSourceSnapshot,
      persistContextSnapshot: (scope: never, artifactRoot: string) =>
        persistCanonicalContextSnapshot(historyStore as never, scope, artifactRoot),
      ledger,
      history: historyStore,
      execution: {
        getAttempt: vi.fn(() => {
          throw new Error("Review attempt is unavailable in the requested scope");
        }),
      },
      conversationExists: (sessionId: string) => sessions.has(sessionId),
      measureInitialBounds: vi.fn(async () => ({ x: 0, y: 0, width: 800, height: 600 })),
      waitForWorkspaceSelected: vi.fn(async () => undefined),
      focusConversation: vi.fn(async () => undefined),
      engageAgentBrowser: vi.fn(),
      waitForCdpReadiness: vi.fn(async () => undefined),
      runtimeInput: () => ({
        installationId: "installation",
        compatibleProfileKey: "profile",
        platform: "linux-x64",
        ownership: "managed",
      }),
    },
  };
}

describe("hidden-view probe provenance provisioning", () => {
  it("establishes six independent running ReviewRun scopes through productive ports", async () => {
    const dir = root();
    const artifactRoot = join(dir, "artifacts");
    const captureRoot = join(artifactRoot, "captures");
    mkdirSync(captureRoot, { recursive: true });
    const negativeControls = writeNegativeControls(captureRoot);
    const workspaceRoot = join(dir, "workspace");
    mkdirSync(workspaceRoot, { recursive: true });
    writeFileSync(join(workspaceRoot, "fixture.txt"), "factual source\n");
    const harness = deps("workspace-1");
    const outputPath = join(dir, "provenance.json");

    const manifest = await provisionHiddenViewProbeProvenance({
      artifactRoot,
      workspaceRoot,
      outputPath,
      negativeControls,
      virtualWindow: { getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }) } as never,
      deps: harness.deps as never,
    });

    expect(manifest.scenarios).toHaveLength(6);
    expect(new Set(manifest.scenarios.map((scenario) => scenario.scope.runId)).size).toBe(6);
    expect(new Set(manifest.scenarios.map((scenario) => scenario.attemptId)).size).toBe(6);
    expect(new Set(manifest.scenarios.map((scenario) => scenario.scope.sessionScope)).size).toBe(6);
    expect(manifest.scenarios.map((scenario) => scenario.hiddenState)).toEqual([...states]);
    expect(manifest.probeOriginLabel).toBe("rev003-hidden-view-probe-no-user-workload");
    expect("stopContract" in manifest).toBe(false);
    expect(manifest.scenarios[0]?.provenance.modelSelection).toEqual({
      providerId: "rev003-probe-controlled-no-user-workload",
      modelId: "no-model-execution",
      effortId: "not-applicable",
    });
    expect(manifest.scenarios[0]?.provenance.environmentProfileId).toBe(
      "rev003-hidden-view-probe-environment:linux-x64",
    );
    expect(manifest.scenarios[0]?.provenance.policySnapshotId).toBe(
      "rev003-hidden-view-probe-policy:profile",
    );
    expect(manifest.negativeControls).toHaveLength(5);
    expect(JSON.parse(readFileSync(outputPath, "utf8")).scenarios).toHaveLength(6);
    expect(harness.statusUpdates).toEqual([{ runId: "origin-agent-run", status: "cancelled" }]);
    expect(harness.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "message.started", role: "user" }),
        expect.objectContaining({ type: "run.started", runId: "origin-agent-run" }),
        expect.objectContaining({ type: "run.cancelled", runId: "origin-agent-run" }),
      ]),
    );
    expect(harness.deps.createAgentSessionRecord).toHaveBeenCalledTimes(9);
    expect(harness.deps.waitForWorkspaceSelected).toHaveBeenCalledWith("workspace-1");
    expect(harness.deps.focusConversation).toHaveBeenCalledWith(expect.anything(), "session-2");
    expect(harness.deps.focusConversation.mock.invocationCallOrder[0]).toBeLessThan(
      harness.deps.measureInitialBounds.mock.invocationCallOrder[0] ?? 0,
    );
    // imported controls never defocus the primary conversation, so there is no
    // redundant re-focus — the initial focus is the only one.
    expect(harness.deps.focusConversation).toHaveBeenCalledTimes(1);
    const importedMeasurementOrder =
      harness.deps.measureInitialBounds.mock.invocationCallOrder[0] ?? 0;
    const importedWaitOrders = harness.deps.waitForWorkspaceSelected.mock.invocationCallOrder;
    const lastImportedWaitBeforeMeasurement = Math.max(
      ...importedWaitOrders.filter((o) => o < importedMeasurementOrder),
    );
    expect(lastImportedWaitBeforeMeasurement).toBeGreaterThan(
      harness.deps.focusConversation.mock.invocationCallOrder[0] ?? 0,
    );
    expect(lastImportedWaitBeforeMeasurement).toBeLessThan(importedMeasurementOrder);
    const measurementOrder = harness.deps.measureInitialBounds.mock.invocationCallOrder[0] ?? 0;
    const scenarioProvisioningOrders =
      harness.deps.createAgentSessionRecord.mock.invocationCallOrder;
    expect(scenarioProvisioningOrders).toHaveLength(9);
    for (const order of scenarioProvisioningOrders) {
      expect(order).toBeLessThan(measurementOrder);
    }
    const measurementInput = (
      harness.deps.measureInitialBounds.mock.calls as unknown as Array<
        [{ onMeasurementTabCreated?: (tabId: string) => void }]
      >
    )[0]?.[0];
    expect(measurementInput).toBeDefined();
    measurementInput?.onMeasurementTabCreated?.("measurement-tab");
    expect(harness.deps.engageAgentBrowser).toHaveBeenCalledWith(
      { tabId: "measurement-tab" },
      "session-2",
    );
  });

  it("composes through the productive stores against a real SQLite workspace chain", async () => {
    const dir = root();
    const artifactRoot = join(dir, "artifacts");
    const captureRoot = join(artifactRoot, "captures");
    mkdirSync(captureRoot, { recursive: true });
    const negativeControls = writeNegativeControls(captureRoot);
    const workspaceRoot = join(dir, "workspace");
    mkdirSync(workspaceRoot, { recursive: true });
    writeFileSync(join(workspaceRoot, "fixture.txt"), "factual source\n");
    const outputPath = join(dir, "provenance.json");
    const db = getDatabase();

    const manifest = await provisionHiddenViewProbeProvenance({
      artifactRoot,
      workspaceRoot,
      outputPath,
      negativeControls,
      virtualWindow: { getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }) } as never,
      deps: {
        upsertWorkspace,
        createAgentSessionRecord,
        createAgentRun,
        updateAgentRunStatus,
        recordAgentEvent,
        materializeReviewSource,
        canonicalizeSourceSnapshot: canonicalizeReviewSourceSnapshot,
        persistContextSnapshot: (scope, artifactRoot) =>
          persistCanonicalContextSnapshot(new ReviewHistoryStore(db), scope, artifactRoot),
        ledger: new ReviewLedgerStore(db),
        history: new ReviewHistoryStore(db),
        execution: new ReviewExecutionStore(db),
        conversationExists: (sessionId) => getAgentSession(sessionId) !== undefined,
        measureInitialBounds: vi.fn(async () => ({ x: 0, y: 0, width: 800, height: 600 })),
        waitForWorkspaceSelected: vi.fn(async () => undefined),
        focusConversation: vi.fn(async () => undefined),
        engageAgentBrowser: vi.fn(),
        waitForCdpReadiness: vi.fn(async () => undefined),
        runtimeInput: () => ({
          installationId: "installation",
          compatibleProfileKey: "profile",
          platform: "linux-x64",
          ownership: "managed",
        }),
      },
    });

    const ledger = new ReviewLedgerStore(db);
    expect(manifest.scenarios).toHaveLength(6);
    for (const scenario of manifest.scenarios) {
      const run = ledger.getRun({
        runId: scenario.scope.runId,
        originSessionId: scenario.scope.originSessionId,
        originAgentRunId: scenario.scope.originAgentRunId,
      });
      expect(run.executionStatus).toBe("running");
      expect(run.childSessionId).toBe(scenario.scope.sessionScope);
      expect(run.sourceSnapshotId).toBe(scenario.scope.sourceSnapshotId);
      expect(getAgentSession(scenario.scope.sessionScope)?.parentSessionId).toBe(
        scenario.scope.originSessionId,
      );
    }
  });

  it("measures initial bounds only after negative controls and scenario provisioning have settled", async () => {
    const dir = root();
    const artifactRoot = join(dir, "artifacts");
    const captureRoot = join(artifactRoot, "captures");
    mkdirSync(captureRoot, { recursive: true });
    const workspaceRoot = join(dir, "workspace");
    mkdirSync(workspaceRoot, { recursive: true });
    writeFileSync(join(workspaceRoot, "fixture.txt"), "factual source\n");
    const harness = deps("workspace-1");
    const executeNegativeControls = vi.fn(async ({ captureRoot: controlCaptureRoot }: never) => {
      return writeNegativeControls(controlCaptureRoot as string);
    });
    (harness.deps as Record<string, unknown>).executeNegativeControls = executeNegativeControls;
    const outputPath = join(dir, "provenance.json");

    const manifest = await provisionHiddenViewProbeProvenance({
      artifactRoot,
      workspaceRoot,
      outputPath,
      executeNegativeControls: true,
      virtualWindow: { getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }) } as never,
      deps: harness.deps as never,
    });

    expect(manifest.scenarios).toHaveLength(6);
    expect(executeNegativeControls).toHaveBeenCalledTimes(1);
    const measurementOrder = harness.deps.measureInitialBounds.mock.invocationCallOrder[0] ?? 0;
    const executorOrder = executeNegativeControls.mock.invocationCallOrder[0] ?? 0;
    expect(executorOrder).toBeLessThan(measurementOrder);
    for (const order of harness.deps.createAgentSessionRecord.mock.invocationCallOrder) {
      expect(order).toBeLessThan(measurementOrder);
    }
    const refocusOrders = harness.deps.focusConversation.mock.invocationCallOrder;
    expect(refocusOrders).toHaveLength(2);
    const lastRefocusBeforeMeasurement = Math.max(
      ...refocusOrders.filter((o) => o < measurementOrder),
    );
    expect(lastRefocusBeforeMeasurement).toBeGreaterThan(executorOrder);
    expect(lastRefocusBeforeMeasurement).toBeGreaterThan(
      Math.max(...harness.deps.createAgentSessionRecord.mock.invocationCallOrder),
    );
    const waitOrders = harness.deps.waitForWorkspaceSelected.mock.invocationCallOrder;
    const lastWaitBeforeMeasurement = Math.max(...waitOrders.filter((o) => o < measurementOrder));
    expect(lastWaitBeforeMeasurement).toBeGreaterThan(lastRefocusBeforeMeasurement);
    expect(lastWaitBeforeMeasurement).toBeLessThan(measurementOrder);
    expect(manifest.initialBounds).toEqual({ x: 0, y: 0, width: 800, height: 600 });
  });

  it("stays fail-closed when the executor returns malformed negative controls", async () => {
    const dir = root();
    const workspaceRoot = join(dir, "workspace");
    mkdirSync(workspaceRoot, { recursive: true });
    writeFileSync(join(workspaceRoot, "fixture.txt"), "factual source\n");
    const harness = deps("workspace-1");
    (harness.deps as Record<string, unknown>).executeNegativeControls = vi.fn(async () => []);
    const outputPath = join(dir, "provenance.json");

    await expect(
      provisionHiddenViewProbeProvenance({
        artifactRoot: join(dir, "artifacts"),
        workspaceRoot,
        outputPath,
        executeNegativeControls: true,
        virtualWindow: { getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }) } as never,
        deps: harness.deps as never,
      }),
    ).rejects.toThrow();
    expect(harness.deps.measureInitialBounds).not.toHaveBeenCalled();
  });

  it("keeps measurement and provenance pending when the renderer never confirms the conversation", async () => {
    const dir = root();
    const workspaceRoot = join(dir, "workspace");
    mkdirSync(workspaceRoot, { recursive: true });
    writeFileSync(join(workspaceRoot, "fixture.txt"), "factual source\n");
    const harness = deps("workspace-1");
    harness.deps.focusConversation.mockRejectedValueOnce(new Error("conversation unconfirmed"));
    const outputPath = join(dir, "provenance.json");

    await expect(
      provisionHiddenViewProbeProvenance({
        artifactRoot: join(dir, "artifacts"),
        workspaceRoot,
        outputPath,
        virtualWindow: {} as never,
        deps: harness.deps as never,
      }),
    ).rejects.toThrow(/conversation unconfirmed/);
    expect(harness.deps.measureInitialBounds).not.toHaveBeenCalled();
  });

  it("rejects stopContract/admission inputs and malformed negative controls fail closed", async () => {
    const dir = root();
    const artifactRoot = join(dir, "artifacts");
    const captureRoot = join(artifactRoot, "captures");
    mkdirSync(captureRoot, { recursive: true });
    const workspaceRoot = join(dir, "workspace");
    mkdirSync(workspaceRoot, { recursive: true });
    const harness = deps("workspace-negative");
    const base = {
      artifactRoot,
      workspaceRoot,
      outputPath: join(dir, "provenance.json"),
      negativeControls: writeNegativeControls(captureRoot),
      virtualWindow: { getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }) } as never,
      deps: harness.deps as never,
    };

    await expect(
      provisionHiddenViewProbeProvenance({
        ...base,
        stopContract: { closeHostingTabStopsCapture: true },
      } as never),
    ).rejects.toThrow(/stopContract input is forbidden/);
    await expect(
      provisionHiddenViewProbeProvenance({
        ...base,
        admissionFacts: {
          modelSelection: { providerId: "provider", modelId: "model", effortId: "effort" },
          environmentProfileId: "environment",
          policySnapshotId: "policy",
        },
      } as never),
    ).rejects.toThrow(/admission facts input is forbidden/);
    await expect(
      provisionHiddenViewProbeProvenance({ ...base, negativeControls: [] }),
    ).rejects.toThrow(/negative-control matrix is absent/);
  });

  it("rejects a workspace inside an ancestor git repository fail-closed", async () => {
    const dir = root();
    const artifactRoot = join(dir, "artifacts");
    const captureRoot = join(artifactRoot, "captures");
    mkdirSync(captureRoot, { recursive: true });
    const ancestor = join(dir, "ancestor-repo");
    const workspaceRoot = join(ancestor, "workspace");
    mkdirSync(workspaceRoot, { recursive: true });
    execFileSync("git", ["init"], { cwd: ancestor, stdio: "ignore" });
    const harness = deps("workspace-inside-ancestor");

    await expect(
      provisionHiddenViewProbeProvenance({
        artifactRoot,
        workspaceRoot,
        outputPath: join(dir, "provenance.json"),
        negativeControls: writeNegativeControls(captureRoot),
        virtualWindow: { getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }) } as never,
        deps: harness.deps as never,
      }),
    ).rejects.toThrow(/inside an ancestor git repository/);
  });

  it("is inert outside explicit provisioning mode and requires factual input paths", async () => {
    expect(hiddenViewProbeProvisioningActivated({})).toBe(false);
    expect(
      hiddenViewProbeProvisioningActivated({ MODUS_REV003_HIDDEN_VIEW_PROBE_PROVISION: "1" }),
    ).toBe(true);
    await runRev003HiddenViewProbeProvisioning({}, { virtualWindow: {} as never });
    await expect(
      runRev003HiddenViewProbeProvisioning(
        { MODUS_REV003_HIDDEN_VIEW_PROBE_PROVISION: "1" },
        { virtualWindow: {} as never },
      ),
    ).rejects.toThrow(/requires artifact\/workspace\/output/);
  });
});
