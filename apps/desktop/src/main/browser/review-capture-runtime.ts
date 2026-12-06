import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { ReviewExecutionScope } from "../agent/review-execution-store";
import {
  cancelKiriRuntimeConsumer,
  type KiriEnsureReadyInput,
  type KiriRuntimeOperation,
  waitForKiriRuntimeReady,
} from "../kiri/runtime-reverse";
import {
  cancelReviewRunBrowserCapture,
  completeReviewRunBrowserCapture,
  startReviewRunBrowserCapture,
} from "./browser-service";
import { captureDirectory, reviewRunCaptureRegistry } from "./review-capture-owner";

export type ReviewCaptureExecution = {
  getRun(scope: ReviewExecutionScope): { executionStatus: string };
  startAttempt(scope: ReviewExecutionScope, input: { attemptId: string }): unknown;
  finishAttempt(scope: ReviewExecutionScope, attemptId: string, state: string): unknown;
};

export type HiddenViewArtifactFinalizer = {
  finalize(input: {
    captureDirectory: string;
    outputDirectory: string;
    runId: string;
    attemptId: string;
    tracePath?: string;
  }): Promise<unknown>;
};

type ActiveCapture = {
  scope: ReviewExecutionScope;
  attemptId: string;
  captureSessionId: string;
  consumerId: string;
  owningConversationId: string;
  currentConversationId: string;
  captureDirectory: string;
  finalizer?: HiddenViewArtifactFinalizer;
};

/**
 * Coordinates owner-separated capture with the ReviewRun execution lifecycle
 * and the RuntimeManager lease. It starts capture before browser mutation is
 * possible and finalizes capture before the runtime lease is released. This is
 * production lifecycle infrastructure only; probe execution and REV-003 proof
 * remain separate.
 */
export class ReviewRunCaptureCoordinator {
  private readonly active = new Map<string, ActiveCapture>();

  constructor(
    private readonly deps: {
      execution: ReviewCaptureExecution;
      waitForRuntime?: (input: KiriEnsureReadyInput) => Promise<KiriRuntimeOperation>;
      cancelRuntimeConsumer?: (consumerId: string) => Promise<unknown>;
    },
  ) {}

  async begin(input: {
    scope: ReviewExecutionScope;
    attemptId: string;
    tabId: string;
    conversationId: string;
    captureRoot: string;
    runtime: Omit<KiriEnsureReadyInput, "requestId" | "consumerId">;
    finalizer?: HiddenViewArtifactFinalizer;
  }): Promise<{ captureSessionId: string; captureDirectory: string }> {
    const runId = input.scope.runId;
    if (this.active.has(runId)) throw new Error("ReviewRun capture is already active");
    if (this.deps.execution.getRun(input.scope).executionStatus !== "running") {
      throw new Error("ReviewRun capture requires a running ReviewRun");
    }

    const captureSessionId = randomUUID();
    const consumerId = `review-run-capture:${runId}:${input.attemptId}`;
    const directory = captureDirectory(input.captureRoot, runId, captureSessionId);
    let attemptStarted = false;
    let runtimeLeasePotentiallyAcquired = false;
    let captureStarted = false;

    try {
      this.deps.execution.startAttempt(input.scope, { attemptId: input.attemptId });
      attemptStarted = true;
      runtimeLeasePotentiallyAcquired = true;
      const runtime = await (this.deps.waitForRuntime ?? waitForKiriRuntimeReady)({
        ...input.runtime,
        requestId: `review-capture-ready-${runId}-${input.attemptId}`,
        consumerId,
      });
      if (runtime.state !== "ready") {
        throw new Error(`Kiri runtime is not ready for ReviewRun capture (state ${runtime.state})`);
      }
      captureStarted = true;
      startReviewRunBrowserCapture({
        tabId: input.tabId,
        reviewRunId: runId,
        captureSessionId,
        conversationId: input.conversationId,
        captureRoot: input.captureRoot,
      });
      this.active.set(runId, {
        scope: input.scope,
        attemptId: input.attemptId,
        captureSessionId,
        consumerId,
        owningConversationId: input.conversationId,
        currentConversationId: input.conversationId,
        captureDirectory: directory,
        ...(input.finalizer ? { finalizer: input.finalizer } : {}),
      });
      return { captureSessionId, captureDirectory: directory };
    } catch (error) {
      const cleanupErrors: unknown[] = [];
      const attemptCleanup = async (cleanup: () => Promise<unknown> | unknown): Promise<void> => {
        try {
          await cleanup();
        } catch (cleanupError) {
          cleanupErrors.push(cleanupError);
        }
      };
      if (captureStarted) {
        await attemptCleanup(() => cancelReviewRunBrowserCapture(runId));
      }
      if (runtimeLeasePotentiallyAcquired) {
        await attemptCleanup(() =>
          (this.deps.cancelRuntimeConsumer ?? cancelKiriRuntimeConsumer)(consumerId),
        );
      }
      if (attemptStarted) {
        await attemptCleanup(() =>
          this.deps.execution.finishAttempt(input.scope, input.attemptId, "failed"),
        );
      }
      if (cleanupErrors.length > 0) {
        console.warn(
          "[modus] ReviewRun capture cleanup was partial after begin failure.",
          cleanupErrors,
        );
      }
      throw error;
    }
  }

  recordConversationSwitch(reviewRunId: string, nextConversationId: string): void {
    const capture = this.requireActive(reviewRunId);
    if (!nextConversationId || nextConversationId === capture.currentConversationId) return;
    capture.currentConversationId = nextConversationId;
    reviewRunCaptureRegistry.recordConversationSwitch(reviewRunId, {
      nextConversationId,
      hidden: nextConversationId !== capture.owningConversationId,
    });
  }

  async complete(
    reviewRunId: string,
  ): Promise<{ captureDirectory: string; packageResult?: unknown }> {
    const capture = this.requireActive(reviewRunId);
    let packageResult: unknown;
    try {
      await completeReviewRunBrowserCapture(reviewRunId);
      if (capture.finalizer) {
        packageResult = await capture.finalizer.finalize({
          captureDirectory: capture.captureDirectory,
          outputDirectory: join(capture.captureDirectory, "packaged"),
          runId: reviewRunId,
          attemptId: capture.attemptId,
        });
      }
      this.finishAttempt(capture.scope, capture.attemptId, "completed");
      return {
        captureDirectory: capture.captureDirectory,
        ...(packageResult !== undefined ? { packageResult } : {}),
      };
    } catch (error) {
      this.finishAttempt(capture.scope, capture.attemptId, "failed");
      throw error;
    } finally {
      await this.cancelRuntime(capture.consumerId);
      this.active.delete(reviewRunId);
    }
  }

  async cancel(reviewRunId: string): Promise<void> {
    const capture = this.requireActive(reviewRunId);
    try {
      await cancelReviewRunBrowserCapture(reviewRunId);
      this.finishAttempt(capture.scope, capture.attemptId, "cancelled");
    } finally {
      await this.cancelRuntime(capture.consumerId);
      this.active.delete(reviewRunId);
    }
  }

  private requireActive(reviewRunId: string): ActiveCapture {
    const capture = this.active.get(reviewRunId);
    if (!capture) throw new Error("ReviewRun capture is not active");
    return capture;
  }

  private finishAttempt(scope: ReviewExecutionScope, attemptId: string, state: string): void {
    try {
      this.deps.execution.finishAttempt(scope, attemptId, state);
    } catch (error) {
      console.warn("[modus] Could not settle ReviewRun capture attempt.", error);
    }
  }

  private async cancelRuntime(consumerId: string): Promise<void> {
    await (this.deps.cancelRuntimeConsumer ?? cancelKiriRuntimeConsumer)(consumerId).catch(
      (error) => {
        console.warn("[modus] Could not release ReviewRun capture runtime lease.", error);
      },
    );
  }
}
