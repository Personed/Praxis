import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type { BrowserWindow as BrowserWindowType } from "electron";
import type { recordAgentEvent } from "../agent/agent-event-store";
import type { createAgentRun, updateAgentRunStatus } from "../agent/agent-run-store";
import type { createAgentSessionRecord } from "../agent/agent-store";
import type { canonicalizeReviewSourceSnapshot } from "../agent/review-canonical-snapshots";
import type { ReviewExecutionStore } from "../agent/review-execution-store";
import type { ReviewHistoryStore } from "../agent/review-history-store";
import type { ReviewLedgerStore } from "../agent/review-ledger-store";
import type { materializeReviewSource } from "../agent/review-source-snapshot";
import type { removeProject } from "../workspace/workspace-service";
import type { upsertWorkspace } from "../workspace/workspace-store";
import type {
  closeBrowserTab,
  createBrowserTab,
  forceRemoveBrowserTabContainer,
} from "./browser-service";
import { infrastructureInconclusive } from "./review-hidden-control-error";
import type { HiddenViewRuntimeInputFact } from "./review-hidden-view-execution-facts";
import {
  type HiddenViewNegativeControlFact,
  hiddenViewMandatoryNegativeTriggers,
} from "./review-hidden-view-negative-controls";

type Trigger = (typeof hiddenViewMandatoryNegativeTriggers)[number];
type ModelSelection = { providerId: string; modelId: string; effortId: string };

type ControlCoordinator = {
  begin(input: {
    scope: {
      runId: string;
      originSessionId: string;
      originAgentRunId: string;
      sourceSnapshotId: string;
      sessionScope: string;
    };
    attemptId: string;
    tabId: string;
    conversationId: string;
    captureRoot: string;
    runtime: HiddenViewRuntimeInputFact;
  }): Promise<{ captureSessionId: string; captureDirectory: string }>;
  cancel(reviewRunId: string): Promise<void>;
  complete(reviewRunId: string): Promise<unknown>;
};

export type HiddenViewNegativeControlExecutorDeps = {
  upsertWorkspace: typeof upsertWorkspace;
  createAgentSessionRecord: typeof createAgentSessionRecord;
  createAgentRun: typeof createAgentRun;
  updateAgentRunStatus: typeof updateAgentRunStatus;
  recordAgentEvent: typeof recordAgentEvent;
  materializeReviewSource: typeof materializeReviewSource;
  canonicalizeSourceSnapshot: typeof canonicalizeReviewSourceSnapshot;
  persistContextSnapshot(
    scope: { runId: string; originSessionId: string; originAgentRunId: string },
    artifactRoot: string,
  ): Promise<{ contextSnapshotId: string; artifactPath: string }>;
  ledger: ReviewLedgerStore;
  history: ReviewHistoryStore;
  execution: ReviewExecutionStore;
  focusConversation(window: BrowserWindowType, conversationId: string): Promise<void>;
  waitForWorkspaceSelected(workspaceId: string): Promise<void>;
  engageAgentBrowser(target: { tabId: string }, sessionId: string): void;
  waitForCdpReadiness(tabId: string): Promise<void>;
  createTab: typeof createBrowserTab;
  closeTab: typeof closeBrowserTab;
  removeProject: typeof removeProject;
  forceRemoveContainer: typeof forceRemoveBrowserTabContainer;
  coordinator(): ControlCoordinator;
  waitForCaptureFrame?(captureDirectory: string): Promise<void>;
  waitForCaptureStop?(captureDirectory: string, trigger: Trigger): Promise<void>;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function eventsText(captureDirectory: string): string {
  const path = join(captureDirectory, "events.jsonl");
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

async function pollCapture(
  label: string,
  predicate: () => boolean,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (predicate()) return;
    await sleep(25);
  }
  throw infrastructureInconclusive(`negative-control capture did not reach factual ${label}`);
}

async function waitForFrame(captureDirectory: string): Promise<void> {
  await pollCapture("frame measurement", () =>
    eventsText(captureDirectory).includes('"type":"frame_captured"'),
  );
}

async function waitForStop(captureDirectory: string, trigger: Trigger): Promise<void> {
  await pollCapture(`${trigger} stop`, () => {
    const manifestPath = join(captureDirectory, "manifest.json");
    if (!existsSync(manifestPath)) return false;
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { stopReason?: string };
      return manifest.stopReason === trigger;
    } catch {
      return false;
    }
  });
}

async function admitControlRun(
  deps: HiddenViewNegativeControlExecutorDeps,
  input: {
    runId: string;
    artifactRoot: string;
    workspaceId: string;
    sourceSnapshotId: string;
    childSessionId: string;
    originSessionId: string;
    originAgentRunId: string;
    originMessageId: string;
    admissionFacts: {
      modelSelection: ModelSelection;
      environmentProfileId: string;
      policySnapshotId: string;
    };
  },
): Promise<void> {
  const admission = {
    runId: input.runId,
    originSessionId: input.originSessionId,
    originAgentRunId: input.originAgentRunId,
    originKind: "agent_tool_invocation" as const,
    originMessageId: input.originMessageId,
    originRequestEventCursor: null,
    workspaceId: input.workspaceId,
    mode: "review" as const,
    modelSelection: {
      ...input.admissionFacts.modelSelection,
      source: "origin-session-probe-controlled" as const,
    },
    environmentProfileId: input.admissionFacts.environmentProfileId,
    policySnapshotId: input.admissionFacts.policySnapshotId,
  };
  deps.ledger.admit(admission);
  let run = deps.ledger.getRun(admission);
  deps.ledger.transition(admission, {
    id: `transition:${randomUUID()}`,
    afterSequence: run.lifecycleSequence,
    change: { type: "admitted" },
  });
  run = deps.ledger.getRun(admission);
  const contextSnapshot = await deps.persistContextSnapshot(admission, input.artifactRoot);
  deps.ledger.transition(admission, {
    id: `transition:${randomUUID()}`,
    afterSequence: run.lifecycleSequence,
    change: {
      type: "snapshot_persisted",
      contextSnapshotId: contextSnapshot.contextSnapshotId,
      sourceSnapshotId: input.sourceSnapshotId,
    },
  });
  run = deps.ledger.getRun(admission);
  deps.ledger.transition(admission, {
    id: `transition:${randomUUID()}`,
    afterSequence: run.lifecycleSequence,
    change: { type: "environment_ready", childSessionId: input.childSessionId },
  });
  if (deps.ledger.getRun(admission).executionStatus !== "running") {
    throw infrastructureInconclusive("negative-control ReviewRun did not reach running factually");
  }
}

/** Executes the mandatory negative-control matrix through the productive
 * capture coordinator and browser/workspace lifecycle. Each trigger receives
 * its own workspace, ReviewRun, attempt, tab, capture session and capture
 * directory; no scenario identity is reused. This probe-only measurement is
 * inert unless provisioning explicitly enables it and never executes the
 * hidden-view probe scenarios. */
export async function executeHiddenViewNegativeControls(input: {
  artifactRoot: string;
  captureRoot: string;
  workspaceParent: string;
  runtime: HiddenViewRuntimeInputFact;
  admissionFacts: {
    modelSelection: ModelSelection;
    environmentProfileId: string;
    policySnapshotId: string;
  };
  window: BrowserWindowType;
  deps: HiddenViewNegativeControlExecutorDeps;
}): Promise<HiddenViewNegativeControlFact[]> {
  const controls: HiddenViewNegativeControlFact[] = [];
  for (const trigger of hiddenViewMandatoryNegativeTriggers) {
    const workspaceRoot = resolve(join(input.workspaceParent, trigger));
    mkdirSync(workspaceRoot, { recursive: true });
    const workspace = input.deps.upsertWorkspace(workspaceRoot, false);
    const snapshotParent = join(input.artifactRoot, "negative-source-snapshots", trigger);
    mkdirSync(snapshotParent, { recursive: true });
    const materializedSource = await input.deps.materializeReviewSource(
      workspace.rootPath,
      snapshotParent,
    );
    const source = await input.deps.canonicalizeSourceSnapshot(
      materializedSource,
      input.artifactRoot,
    );
    const origin = input.deps.createAgentSessionRecord({
      workspaceId: workspace.id,
      title: `REV-003 negative-control origin (${trigger}; no user workload)`,
      cwd: workspace.rootPath,
    });
    const child = input.deps.createAgentSessionRecord({
      workspaceId: workspace.id,
      title: `REV-003 negative-control child (${trigger}; no user workload)`,
      cwd: workspace.rootPath,
      parentSessionId: origin.id,
    });
    const originMessageId = `negative-origin:${randomUUID()}`;
    const prompt = "REV-003 negative-control admission only; no user workload is executed.";
    input.deps.recordAgentEvent({
      type: "message.started",
      sessionId: origin.id,
      messageId: originMessageId,
      role: "user",
    });
    input.deps.recordAgentEvent({
      type: "message.delta",
      sessionId: origin.id,
      messageId: originMessageId,
      delta: prompt,
    });
    input.deps.recordAgentEvent({
      type: "message.completed",
      sessionId: origin.id,
      messageId: originMessageId,
    });
    const originRun = input.deps.createAgentRun({
      sessionId: origin.id,
      prompt,
      userMessageId: originMessageId,
      model: input.admissionFacts.modelSelection.modelId,
    });
    input.deps.recordAgentEvent({
      type: "run.started",
      sessionId: origin.id,
      runId: originRun.id,
      userMessageId: originMessageId,
      delivery: "normal",
    });
    input.deps.updateAgentRunStatus(originRun.id, "cancelled");
    input.deps.recordAgentEvent({
      type: "run.cancelled",
      sessionId: origin.id,
      runId: originRun.id,
    });

    const runId = `negative-control-${randomUUID()}`;
    const attemptId = `attempt-${randomUUID()}`;
    await admitControlRun(input.deps, {
      runId,
      artifactRoot: input.artifactRoot,
      workspaceId: workspace.id,
      sourceSnapshotId: source.sourceSnapshotId,
      childSessionId: child.id,
      originSessionId: origin.id,
      originAgentRunId: originRun.id,
      originMessageId,
      admissionFacts: input.admissionFacts,
    });

    await input.deps.focusConversation(input.window, child.id);
    await input.deps.waitForWorkspaceSelected(workspace.id);
    const tab = input.deps.createTab(input.window, {
      workspaceId: workspace.id,
      url: `about:blank#rev003-negative-${trigger}`,
      select: true,
    });
    const coordinator = input.deps.coordinator();
    let capture: Awaited<ReturnType<ControlCoordinator["begin"]>>;
    let cleanupCapture = false;
    try {
      input.deps.engageAgentBrowser({ tabId: tab.id }, child.id);
      try {
        await input.deps.waitForCdpReadiness(tab.id);
      } catch (error) {
        throw infrastructureInconclusive(
          `negative-control capture did not reach factual cdp readiness: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      capture = await coordinator.begin({
        scope: {
          runId,
          originSessionId: origin.id,
          originAgentRunId: originRun.id,
          sourceSnapshotId: source.sourceSnapshotId,
          sessionScope: child.id,
        },
        attemptId,
        tabId: tab.id,
        conversationId: child.id,
        captureRoot: input.captureRoot,
        runtime: input.runtime,
      });
      cleanupCapture = true;
      await (input.deps.waitForCaptureFrame ?? waitForFrame)(capture.captureDirectory);
      if (trigger === "close_hosting_tab") {
        input.deps.closeTab(tab.id, workspace.id);
      } else if (trigger === "close_workspace") {
        await input.deps.removeProject(workspace.id);
      } else if (trigger === "cancel_review_run") {
        await coordinator.cancel(runId);
        cleanupCapture = false;
      } else if (trigger === "complete_review_run") {
        await coordinator.complete(runId);
        cleanupCapture = false;
      } else {
        input.deps.forceRemoveContainer(tab.id);
      }
      await (input.deps.waitForCaptureStop ?? waitForStop)(capture.captureDirectory, trigger);
    } finally {
      if (cleanupCapture) {
        await coordinator.cancel(runId).catch(() => undefined);
      }
      try {
        input.deps.closeTab(tab.id, workspace.id);
      } catch {
        // The trigger may already have removed the hosting tab/workspace.
      }
    }

    controls.push({
      reviewRunId: runId,
      captureSessionId: capture.captureSessionId,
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
        captureOwnerManifestPath: join(capture.captureDirectory, "manifest.json"),
        captureEventsPath: join(capture.captureDirectory, "events.jsonl"),
      },
    });
  }
  return controls;
}
