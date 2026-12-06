import type { BrowserWindow as BrowserWindowType } from "electron";
import type { BrowserBounds } from "../../shared/contracts";
import { ReviewArtifactStore } from "../agent/review-artifact-store";
import type { ReviewExecutionScope, ReviewExecutionStore } from "../agent/review-execution-store";
import { ReviewExecutionStore as ProductionReviewExecutionStore } from "../agent/review-execution-store";
import type { ReviewLifecycleChange, ReviewRun } from "../agent/review-ledger-store";
import { ReviewLedgerStore as ProductionReviewLedgerStore } from "../agent/review-ledger-store";
import type { KiriEnsureReadyInput } from "../kiri/runtime-reverse";
import {
  closeBrowserTab,
  createBrowserTab,
  hideBrowserTab,
  navigateBrowser,
  showBrowserTab,
} from "./browser-service";
import { reviewRunCaptureRegistry } from "./review-capture-owner";
import {
  type HiddenViewArtifactFinalizer,
  ReviewRunCaptureCoordinator,
} from "./review-capture-runtime";
import { ReviewRunHiddenViewRawFinalizer } from "./review-hidden-view-raw-finalizer";

export type ReviewRunBrowserStep =
  | { type: "navigate"; url: string }
  | { type: "hide" }
  | { type: "show"; bounds: BrowserBounds }
  | {
      type: "checkpoint";
      kind: "beforeHidden" | "duringHidden" | "afterHidden";
      frameMarker: number;
    };

type RunnerLifecycle = {
  getRun(
    scope: ReviewExecutionScope,
  ): Pick<ReviewRun, "executionStatus" | "lifecycleSequence" | "workspaceId">;
  transition(
    scope: ReviewExecutionScope,
    input: { id: string; afterSequence: number; change: ReviewLifecycleChange },
  ): unknown;
};

type RunnerCoordinator = {
  begin(input: {
    scope: ReviewExecutionScope;
    attemptId: string;
    tabId: string;
    conversationId: string;
    captureRoot: string;
    runtime: Omit<KiriEnsureReadyInput, "requestId" | "consumerId">;
    finalizer?: HiddenViewArtifactFinalizer;
  }): Promise<{ captureSessionId: string; captureDirectory: string }>;
  complete(reviewRunId: string): Promise<{
    captureDirectory: string;
    packageResult?: unknown;
    artifactReferences?: unknown[];
  }>;
  cancel(reviewRunId: string): Promise<void>;
};

type RunnerDeps = {
  lifecycle: RunnerLifecycle;
  coordinator: RunnerCoordinator;
  createTab(
    window: BrowserWindowType | undefined,
    input: { workspaceId: string; select?: boolean },
  ): { id: string };
  navigate(input: {
    window?: BrowserWindowType;
    workspaceId: string;
    tabId: string;
    url: string;
  }): Promise<unknown>;
  hideTab(tabId: string): void;
  showTab(window: BrowserWindowType, tabId: string, bounds: BrowserBounds): void;
  closeTab(tabId: string): void;
  checkpoint(
    reviewRunId: string,
    kind: "beforeHidden" | "duringHidden" | "afterHidden",
    frameMarker: number,
  ): void;
};

/**
 * Productive browser-runner spine for a ReviewRun that is already admitted and
 * running in the real ledger. Capture starts before the first step mutates the
 * page and is finalized/imported before collection completes. This is not a
 * complete REV-008 runner and produces no hidden-view proof by itself.
 */
export class ReviewRunBrowserRunner {
  constructor(private readonly deps: RunnerDeps) {}

  async run(input: {
    scope: ReviewExecutionScope;
    attemptId: string;
    conversationId: string;
    captureRoot: string;
    runtime: Omit<KiriEnsureReadyInput, "requestId" | "consumerId">;
    steps: ReviewRunBrowserStep[];
    window: BrowserWindowType;
    initialBounds: BrowserBounds;
    finalizer?: HiddenViewArtifactFinalizer;
    hiddenView?: {
      hiddenState: string;
      tracePath: string;
    };
  }): Promise<{
    tabId: string;
    captureSessionId: string;
    captureDirectory: string;
    packageResult?: unknown;
    artifactReferences?: unknown[];
  }> {
    const initialRun = this.deps.lifecycle.getRun(input.scope);
    if (initialRun.executionStatus !== "running") {
      throw new Error("ReviewRun browser execution requires a running ReviewRun");
    }

    let tabId: string | undefined;
    let tabClosed = false;
    let captureActive = false;
    let completionAttempted = false;
    let captureCompleted = false;
    let executionSettled = false;
    try {
      const tab = this.deps.createTab(input.window, {
        workspaceId: initialRun.workspaceId,
        select: true,
      });
      tabId = tab.id;
      this.deps.showTab(input.window, tabId, input.initialBounds);
      const finalizer =
        input.finalizer ??
        (input.hiddenView ? new ReviewRunHiddenViewRawFinalizer(input.hiddenView) : undefined);
      const capture = await this.deps.coordinator.begin({
        scope: input.scope,
        attemptId: input.attemptId,
        tabId,
        conversationId: input.conversationId,
        captureRoot: input.captureRoot,
        runtime: input.runtime,
        ...(finalizer ? { finalizer } : {}),
      });
      captureActive = true;

      for (const step of input.steps) {
        await this.executeStep(
          step,
          input.window,
          initialRun.workspaceId,
          tabId,
          input.scope.runId,
        );
      }

      completionAttempted = true;
      const completion = await this.deps.coordinator.complete(input.scope.runId);
      captureActive = false;
      captureCompleted = true;
      this.transition(input.scope, { type: "execution_settled" });
      executionSettled = true;
      this.closeTab(tabId);
      tabClosed = true;
      this.transition(input.scope, { type: "collection_completed" });
      return {
        tabId,
        captureSessionId: capture.captureSessionId,
        captureDirectory: completion.captureDirectory,
        ...(completion.packageResult !== undefined
          ? { packageResult: completion.packageResult }
          : {}),
        ...(completion.artifactReferences !== undefined
          ? { artifactReferences: completion.artifactReferences }
          : {}),
      };
    } catch (error) {
      if (captureActive && !completionAttempted) {
        await this.deps.coordinator.cancel(input.scope.runId).catch((cancelError) => {
          console.warn(
            "[modus] Could not cancel ReviewRun browser capture after failure.",
            cancelError,
          );
        });
        captureActive = false;
      }
      if (!captureCompleted) {
        this.transitionBestEffort(input.scope, {
          type: "execution_infrastructure_failed",
          reasonCode: "browser_runner_failed",
        });
      } else if (executionSettled) {
        this.transitionBestEffort(input.scope, {
          type: "collection_failed",
          reasonCode: "browser_runner_collection_failed",
        });
      }
      throw error;
    } finally {
      if (tabId && !tabClosed) {
        try {
          this.closeTab(tabId);
        } catch (closeError) {
          console.warn("[modus] Could not close ReviewRun browser tab.", closeError);
        }
      }
    }
  }

  private async executeStep(
    step: ReviewRunBrowserStep,
    window: BrowserWindowType | undefined,
    workspaceId: string,
    tabId: string,
    reviewRunId: string,
  ): Promise<void> {
    switch (step.type) {
      case "navigate":
        if (window) {
          await this.deps.navigate({ window, workspaceId, tabId, url: step.url });
        } else {
          await this.deps.navigate({ workspaceId, tabId, url: step.url });
        }
        return;
      case "hide":
        this.deps.hideTab(tabId);
        return;
      case "show":
        if (!window) throw new Error("ReviewRun browser show step requires the host window");
        this.deps.showTab(window, tabId, step.bounds);
        return;
      case "checkpoint":
        this.deps.checkpoint(reviewRunId, step.kind, step.frameMarker);
        return;
    }
  }

  private closeTab(tabId: string): void {
    this.deps.closeTab(tabId);
  }

  private transition(scope: ReviewExecutionScope, change: ReviewLifecycleChange): void {
    const run = this.deps.lifecycle.getRun(scope);
    this.deps.lifecycle.transition(scope, {
      id: `review-browser-runner-${scope.runId}-${change.type}-${run.lifecycleSequence + 1}`,
      afterSequence: run.lifecycleSequence,
      change,
    });
  }

  private transitionBestEffort(scope: ReviewExecutionScope, change: ReviewLifecycleChange): void {
    try {
      this.transition(scope, change);
    } catch (transitionError) {
      console.warn(
        "[modus] Could not record ReviewRun browser-runner lifecycle failure.",
        transitionError,
      );
    }
  }
}

export function createReviewRunBrowserRunner(input: {
  artifactRoot: string;
  lifecycle?: RunnerLifecycle;
  execution?: ReviewExecutionStore;
  coordinator?: RunnerCoordinator;
}): ReviewRunBrowserRunner {
  const execution = input.execution ?? new ProductionReviewExecutionStore();
  return new ReviewRunBrowserRunner({
    lifecycle: input.lifecycle ?? new ProductionReviewLedgerStore(),
    coordinator:
      input.coordinator ??
      new ReviewRunCaptureCoordinator({
        execution,
        artifactStore: new ReviewArtifactStore(input.artifactRoot),
      }),
    createTab: createBrowserTab,
    navigate: navigateBrowser,
    hideTab: hideBrowserTab,
    showTab: showBrowserTab,
    closeTab: closeBrowserTab,
    checkpoint: (reviewRunId, kind, frameMarker) =>
      reviewRunCaptureRegistry.checkpointForRun(reviewRunId, kind, frameMarker),
  });
}
