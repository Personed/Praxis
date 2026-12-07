import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { executeHiddenViewNegativeControls } from "./review-hidden-view-negative-control-executor";
import { validateMeasuredHiddenViewNegativeControls } from "./review-hidden-view-negative-controls";

function writeStop(
  capture: { captureDirectory: string; captureSessionId: string; runId: string },
  trigger: string,
) {
  mkdirSync(capture.captureDirectory, { recursive: true });
  writeFileSync(
    join(capture.captureDirectory, "manifest.json"),
    JSON.stringify({
      reviewRunId: capture.runId,
      captureSessionId: capture.captureSessionId,
      ownerType: "review_run_execution",
      visualComponentOwnsCapture: false,
      viewIsConsumerOnly: true,
      ownerActive: false,
      stopReason: trigger,
      finalizedBeforeRemoval: trigger !== "container_removed",
    }),
  );
  writeFileSync(
    join(capture.captureDirectory, "events.jsonl"),
    `${JSON.stringify({ type: "frame_captured", reviewRunId: capture.runId, captureSessionId: capture.captureSessionId })}\n${JSON.stringify({ type: "capture_stopped", reviewRunId: capture.runId, captureSessionId: capture.captureSessionId, detail: trigger })}\n`,
  );
}

describe("executeHiddenViewNegativeControls", () => {
  it("executes every mandatory trigger with independent run/capture/workspace facts", async () => {
    const artifactRoot = mkdtempSync(join(tmpdir(), "negative-controls-"));
    const captureRoot = join(artifactRoot, "captures");
    mkdirSync(captureRoot, { recursive: true });
    const runs = new Map<string, Record<string, unknown>>();
    const captures = new Map<
      string,
      { captureDirectory: string; captureSessionId: string; runId: string }
    >();
    const tabToRun = new Map<string, string>();
    const workspaceToRun = new Map<string, string>();
    let ids = 0;
    const next = (prefix: string) => `${prefix}-${++ids}`;
    const ledger = {
      admit: (scope: Record<string, unknown>) => {
        runs.set(scope.runId as string, {
          ...scope,
          lifecycleSequence: 0,
          executionStatus: "admitted",
        });
      },
      getRun: (scope: { runId: string }) => runs.get(scope.runId),
      transition: (scope: { runId: string }, input: { change: { type: string } }) => {
        const run = runs.get(scope.runId);
        if (!run) throw new Error("missing run");
        run.lifecycleSequence = (run.lifecycleSequence as number) + 1;
        if (input.change.type === "environment_ready") run.executionStatus = "running";
      },
    };
    const begin = vi.fn(
      async (input: { scope: { runId: string }; tabId: string; captureRoot: string }) => {
        const captureSessionId = next("capture");
        const captureDirectory = join(
          input.captureRoot,
          "review-captures",
          input.scope.runId,
          captureSessionId,
        );
        const capture = {
          captureDirectory,
          captureSessionId,
          runId: input.scope.runId,
        };
        captures.set(input.scope.runId, capture);
        tabToRun.set(input.tabId, input.scope.runId);
        mkdirSync(captureDirectory, { recursive: true });
        writeFileSync(
          join(captureDirectory, "events.jsonl"),
          `${JSON.stringify({ type: "frame_captured", reviewRunId: input.scope.runId, captureSessionId })}\n`,
        );
        return capture;
      },
    );
    const coordinator = () => ({
      begin,
      cancel: vi.fn(async (runId: string) => {
        const capture = captures.get(runId);
        if (capture && !captureDirectoryHasStop(capture.captureDirectory)) {
          writeStop(capture, "cancel_review_run");
        }
      }),
      complete: vi.fn(async (runId: string) => {
        const capture = captures.get(runId);
        if (!capture) throw new Error("missing capture");
        writeStop(capture, "complete_review_run");
      }),
    });
    const captureDirectoryHasStop = (directory: string) =>
      existsSync(join(directory, "manifest.json"));

    const deps = {
      upsertWorkspace: vi.fn((rootPath: string) => {
        const id = next("workspace");
        workspaceToRun.set(id, "");
        return { id, rootPath };
      }),
      createAgentSessionRecord: vi.fn((input: { workspaceId: string }) => ({
        id: next("session"),
        workspaceId: input.workspaceId,
      })),
      createAgentRun: vi.fn(() => ({ id: next("origin-run") })),
      updateAgentRunStatus: vi.fn(),
      recordAgentEvent: vi.fn(),
      materializeReviewSource: vi.fn(async () => ({
        sourceSnapshotId: `sha256:${"a".repeat(64)}`,
      })),
      canonicalizeSourceSnapshot: vi.fn(async (source: { sourceSnapshotId: string }) => source),
      persistContextSnapshot: vi.fn(async () => ({
        contextSnapshotId: `sha256:${"c".repeat(64)}`,
        artifactPath: "context-artifact",
      })),
      ledger,
      history: { getSnapshot: vi.fn(() => ({ entries: [] })) },
      execution: {},
      focusConversation: vi.fn(async () => {}),
      waitForWorkspaceSelected: vi.fn(async () => {}),
      engageAgentBrowser: vi.fn(),
      waitForCdpReadiness: vi.fn(async () => undefined),
      createTab: vi.fn((_window: unknown, input: { workspaceId: string }) => {
        const id = next("tab");
        workspaceToRun.set(input.workspaceId, id);
        return { id };
      }),
      closeTab: vi.fn((tabId: string) => {
        const runId = tabToRun.get(tabId);
        const capture = runId ? captures.get(runId) : undefined;
        if (capture && !captureDirectoryHasStop(capture.captureDirectory)) {
          writeStop(capture, "close_hosting_tab");
        }
      }),
      removeProject: vi.fn(async (workspaceId: string) => {
        const tabId = workspaceToRun.get(workspaceId);
        const runId = tabId ? tabToRun.get(tabId) : undefined;
        const capture = runId ? captures.get(runId) : undefined;
        if (!capture) throw new Error("missing workspace capture");
        writeStop(capture, "close_workspace");
        return [];
      }),
      forceRemoveContainer: vi.fn((tabId: string) => {
        const runId = tabToRun.get(tabId);
        const capture = runId ? captures.get(runId) : undefined;
        if (!capture) throw new Error("missing container capture");
        writeStop(capture, "container_removed");
      }),
      coordinator,
    };

    const controls = await executeHiddenViewNegativeControls({
      artifactRoot,
      captureRoot,
      workspaceParent: join(artifactRoot, "workspaces"),
      runtime: {
        installationId: "installation",
        compatibleProfileKey: "profile",
        platform: "linux-x64",
        ownership: "managed",
      },
      admissionFacts: {
        modelSelection: { providerId: "provider", modelId: "model", effortId: "effort" },
        environmentProfileId: "environment",
        policySnapshotId: "policy",
      },
      window: {} as never,
      deps: deps as never,
    });

    expect(controls.map((control) => control.trigger)).toEqual([
      "close_hosting_tab",
      "close_workspace",
      "cancel_review_run",
      "complete_review_run",
      "container_removed",
    ]);
    expect(new Set(controls.map((control) => control.reviewRunId)).size).toBe(5);
    expect(controls.every((control) => /^[a-z0-9-]+$/.test(control.reviewRunId))).toBe(true);
    expect(new Set(controls.map((control) => control.captureSessionId)).size).toBe(5);
    const focusOrder = deps.focusConversation.mock.invocationCallOrder;
    const selectedOrder = deps.waitForWorkspaceSelected.mock.invocationCallOrder;
    const engageOrder = deps.engageAgentBrowser.mock.invocationCallOrder;
    const readinessOrder = deps.waitForCdpReadiness.mock.invocationCallOrder;
    const captureOrder = begin.mock.invocationCallOrder;
    for (let index = 0; index < controls.length; index += 1) {
      expect(focusOrder[index]).toBeLessThan(selectedOrder[index] as number);
      expect(selectedOrder[index]).toBeLessThan(engageOrder[index] as number);
      expect(engageOrder[index]).toBeLessThan(readinessOrder[index] as number);
      expect(readinessOrder[index]).toBeLessThan(captureOrder[index] as number);
    }
    expect(controls.find((control) => control.trigger === "container_removed")).toMatchObject({
      artifactFinalized: false,
      proofOutcome: "fail_closed_no_hidden_view_proof",
    });
    await expect(
      validateMeasuredHiddenViewNegativeControls({
        captureRoot,
        negativeControls: controls,
        scenarioRunIds: new Set(),
      }),
    ).resolves.toHaveLength(5);
  });

  it("fails closed before capture begin when cdp readiness is not confirmed", async () => {
    const artifactRoot = mkdtempSync(join(tmpdir(), "negative-controls-cdp-readiness-"));
    const captureRoot = join(artifactRoot, "captures");
    const state: Record<string, unknown> = {
      lifecycleSequence: 0,
      executionStatus: "admitted",
    };
    const begin = vi.fn(async () => ({
      captureDirectory: join(captureRoot, "capture-1"),
      captureSessionId: "capture-1",
    }));
    const deps = {
      upsertWorkspace: vi.fn((rootPath: string) => ({ id: "workspace-1", rootPath })),
      createAgentSessionRecord: vi.fn((input: { parentSessionId?: string }) => ({
        id: input.parentSessionId ? "child-1" : "origin-1",
      })),
      createAgentRun: vi.fn(() => ({ id: "agent-run-1" })),
      updateAgentRunStatus: vi.fn(),
      recordAgentEvent: vi.fn(),
      materializeReviewSource: vi.fn(async () => ({
        sourceSnapshotId: `sha256:${"a".repeat(64)}`,
      })),
      canonicalizeSourceSnapshot: vi.fn(async (source: { sourceSnapshotId: string }) => source),
      persistContextSnapshot: vi.fn(async () => ({
        contextSnapshotId: `sha256:${"c".repeat(64)}`,
        artifactPath: "context-artifact",
      })),
      ledger: {
        admit: (scope: Record<string, unknown>) => Object.assign(state, scope),
        getRun: () => state,
        transition: (_scope: unknown, input: { change: { type: string } }) => {
          state.lifecycleSequence = (state.lifecycleSequence as number) + 1;
          if (input.change.type === "environment_ready") state.executionStatus = "running";
        },
      },
      history: { getSnapshot: vi.fn(() => ({ entries: [] })) },
      execution: {},
      focusConversation: vi.fn(async () => {}),
      waitForWorkspaceSelected: vi.fn(async () => {}),
      engageAgentBrowser: vi.fn(),
      waitForCdpReadiness: vi.fn(async () => {
        throw new Error("cdp attach readiness timed out after 3000ms");
      }),
      createTab: vi.fn(() => ({ id: "tab-1" })),
      closeTab: vi.fn(),
      removeProject: vi.fn(async () => []),
      forceRemoveContainer: vi.fn(),
      coordinator: () => ({
        begin,
        cancel: vi.fn(async () => {}),
        complete: vi.fn(async () => {}),
      }),
    };

    const failure = await executeHiddenViewNegativeControls({
      artifactRoot,
      captureRoot,
      workspaceParent: join(artifactRoot, "workspaces"),
      runtime: {
        installationId: "installation",
        compatibleProfileKey: "profile",
        platform: "linux-x64",
        ownership: "managed",
      },
      admissionFacts: {
        modelSelection: { providerId: "provider", modelId: "model", effortId: "effort" },
        environmentProfileId: "environment",
        policySnapshotId: "policy",
      },
      window: {} as never,
      deps: deps as never,
    }).catch((error: unknown) => error);

    // The rejection is classified as infrastructure-inconclusive cdp-readiness
    // failure, and the capture must never have begun.
    expect(String(failure)).toContain("cdp readiness");
    expect(String(failure)).toContain("timed out");
    expect(begin).not.toHaveBeenCalled();
  });

  it("never begins capture while cdp readiness remains pending", async () => {
    const artifactRoot = mkdtempSync(join(tmpdir(), "negative-controls-cdp-pending-"));
    const captureRoot = join(artifactRoot, "captures");
    const state: Record<string, unknown> = {
      lifecycleSequence: 0,
      executionStatus: "admitted",
    };
    const begin = vi.fn(async () => ({
      captureDirectory: join(captureRoot, "capture-1"),
      captureSessionId: "capture-1",
    }));
    let rejectReadiness: (error: Error) => void = () => undefined;
    let readinessSettled = false;
    const readinessGate = new Promise<void>((_resolve, reject) => {
      rejectReadiness = (error) => {
        readinessSettled = true;
        reject(error);
      };
    });
    const deps = {
      upsertWorkspace: vi.fn((rootPath: string) => ({ id: "workspace-1", rootPath })),
      createAgentSessionRecord: vi.fn((input: { parentSessionId?: string }) => ({
        id: input.parentSessionId ? "child-1" : "origin-1",
      })),
      createAgentRun: vi.fn(() => ({ id: "agent-run-1" })),
      updateAgentRunStatus: vi.fn(),
      recordAgentEvent: vi.fn(),
      materializeReviewSource: vi.fn(async () => ({
        sourceSnapshotId: `sha256:${"a".repeat(64)}`,
      })),
      canonicalizeSourceSnapshot: vi.fn(async (source: { sourceSnapshotId: string }) => source),
      persistContextSnapshot: vi.fn(async () => ({
        contextSnapshotId: `sha256:${"c".repeat(64)}`,
        artifactPath: "context-artifact",
      })),
      ledger: {
        admit: (scope: Record<string, unknown>) => Object.assign(state, scope),
        getRun: () => state,
        transition: (_scope: unknown, input: { change: { type: string } }) => {
          state.lifecycleSequence = (state.lifecycleSequence as number) + 1;
          if (input.change.type === "environment_ready") state.executionStatus = "running";
        },
      },
      history: { getSnapshot: vi.fn(() => ({ entries: [] })) },
      execution: {},
      focusConversation: vi.fn(async () => {}),
      waitForWorkspaceSelected: vi.fn(async () => {}),
      engageAgentBrowser: vi.fn(),
      waitForCdpReadiness: vi.fn(async () => readinessGate),
      createTab: vi.fn(() => ({ id: "tab-1" })),
      closeTab: vi.fn(),
      removeProject: vi.fn(async () => []),
      forceRemoveContainer: vi.fn(),
      coordinator: () => ({
        begin,
        cancel: vi.fn(async () => {}),
        complete: vi.fn(async () => {}),
      }),
    };

    const execution = executeHiddenViewNegativeControls({
      artifactRoot,
      captureRoot,
      workspaceParent: join(artifactRoot, "workspaces"),
      runtime: {
        installationId: "installation",
        compatibleProfileKey: "profile",
        platform: "linux-x64",
        ownership: "managed",
      },
      admissionFacts: {
        modelSelection: { providerId: "provider", modelId: "model", effortId: "effort" },
        environmentProfileId: "environment",
        policySnapshotId: "policy",
      },
      window: {} as never,
      deps: deps as never,
    }).catch((error: unknown) => error);

    // While the remote transport readiness is still pending — the exact
    // fire-and-forget attach race — capture coordination must not begin.
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 40));
    expect(readinessSettled).toBe(false);
    expect(begin).not.toHaveBeenCalled();

    rejectReadiness(new Error("remote chromium attach failed"));
    const failure = await execution;
    expect(String(failure)).toContain("cdp readiness");
    expect(begin).not.toHaveBeenCalled();
  });

  it("cancels the capture and closes the tab when frame measurement fails", async () => {
    const artifactRoot = mkdtempSync(join(tmpdir(), "negative-controls-frame-failure-"));
    const captureRoot = join(artifactRoot, "captures");
    const state: Record<string, unknown> = {
      lifecycleSequence: 0,
      executionStatus: "admitted",
    };
    let runId = "";
    const cancel = vi.fn(async () => {});
    const closeTab = vi.fn();
    const deps = {
      upsertWorkspace: vi.fn((rootPath: string) => ({ id: "workspace-1", rootPath })),
      createAgentSessionRecord: vi.fn((input: { parentSessionId?: string }) => ({
        id: input.parentSessionId ? "child-1" : "origin-1",
      })),
      createAgentRun: vi.fn(() => ({ id: "agent-run-1" })),
      updateAgentRunStatus: vi.fn(),
      recordAgentEvent: vi.fn(),
      materializeReviewSource: vi.fn(async () => ({
        sourceSnapshotId: `sha256:${"a".repeat(64)}`,
      })),
      canonicalizeSourceSnapshot: vi.fn(async (source: { sourceSnapshotId: string }) => source),
      persistContextSnapshot: vi.fn(async () => ({
        contextSnapshotId: `sha256:${"c".repeat(64)}`,
        artifactPath: "context-artifact",
      })),
      ledger: {
        admit: (scope: Record<string, unknown>) => Object.assign(state, scope),
        getRun: () => state,
        transition: (_scope: unknown, input: { change: { type: string } }) => {
          state.lifecycleSequence = (state.lifecycleSequence as number) + 1;
          if (input.change.type === "environment_ready") state.executionStatus = "running";
        },
      },
      history: { getSnapshot: vi.fn(() => ({ entries: [] })) },
      execution: {},
      focusConversation: vi.fn(async () => {}),
      waitForWorkspaceSelected: vi.fn(async () => {}),
      engageAgentBrowser: vi.fn(),
      waitForCdpReadiness: vi.fn(async () => undefined),
      createTab: vi.fn(() => ({ id: "tab-1" })),
      closeTab,
      removeProject: vi.fn(async () => []),
      forceRemoveContainer: vi.fn(),
      coordinator: () => ({
        begin: vi.fn(async (input: { scope: { runId: string }; captureRoot: string }) => {
          runId = input.scope.runId;
          return {
            captureDirectory: join(input.captureRoot, "capture-1"),
            captureSessionId: "capture-1",
          };
        }),
        cancel,
        complete: vi.fn(async () => {}),
      }),
      waitForCaptureFrame: vi.fn(async () => {
        throw new Error("frame measurement timed out");
      }),
    };

    await expect(
      executeHiddenViewNegativeControls({
        artifactRoot,
        captureRoot,
        workspaceParent: join(artifactRoot, "workspaces"),
        runtime: {
          installationId: "installation",
          compatibleProfileKey: "profile",
          platform: "linux-x64",
          ownership: "managed",
        },
        admissionFacts: {
          modelSelection: { providerId: "provider", modelId: "model", effortId: "effort" },
          environmentProfileId: "environment",
          policySnapshotId: "policy",
        },
        window: {} as never,
        deps: deps as never,
      }),
    ).rejects.toThrow("frame measurement timed out");

    expect(runId).not.toBe("");
    expect(cancel).toHaveBeenCalledWith(runId);
    expect(closeTab).toHaveBeenCalledWith("tab-1", "workspace-1");
  });
});
