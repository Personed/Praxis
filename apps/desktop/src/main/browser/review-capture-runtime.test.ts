import { beforeEach, describe, expect, it, vi } from "vitest";

const browserService = vi.hoisted(() => ({
  startReviewRunBrowserCapture: vi.fn(),
  completeReviewRunBrowserCapture: vi.fn().mockResolvedValue(undefined),
  cancelReviewRunBrowserCapture: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./browser-service", () => browserService);

import type { ReviewExecutionScope } from "../agent/review-execution-store";
import { reviewRunCaptureRegistry } from "./review-capture-owner";
import { ReviewRunCaptureCoordinator } from "./review-capture-runtime";

const scope: ReviewExecutionScope = {
  runId: "review-run-1",
  originSessionId: "origin-session-1",
  originAgentRunId: "origin-run-1",
  sourceSnapshotId: "source-snapshot-1",
  sessionScope: "child-session-1",
};

const runtimeInput = {
  installationId: "praxis-kiri-runtime",
  compatibleProfileKey: "linux-x64/reviewer-profile-v1",
  platform: "linux-x64",
  ownership: "managed" as const,
};

function readyOperation() {
  return {
    schemaVersion: 1 as const,
    requestId: "request",
    operationId: "operation-1",
    installationId: "praxis-kiri-runtime",
    consumerId: "consumer",
    contractRevision: "rev004-contract-v1",
    state: "ready",
    stage: "verify_capabilities",
    platform: "linux-x64",
    artifactVersion: "1.0.0",
    artifactDigest: "a".repeat(64),
    manifestSelected: "manifest",
    ownership: "managed" as const,
    checkpointId: "checkpoint",
    eventSequence: 1,
    diagnosticRefs: [],
    compatibleProfileKey: runtimeInput.compatibleProfileKey,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function execution(events: string[]) {
  return {
    getRun: vi.fn().mockReturnValue({ executionStatus: "running" }),
    startAttempt: vi.fn(() => events.push("start-attempt")),
    finishAttempt: vi.fn(() => events.push("finish-attempt")),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  browserService.startReviewRunBrowserCapture.mockReset().mockImplementation(() => undefined);
  browserService.completeReviewRunBrowserCapture.mockReset().mockResolvedValue(undefined);
  browserService.cancelReviewRunBrowserCapture.mockReset().mockResolvedValue(undefined);
});

describe("ReviewRunCaptureCoordinator", () => {
  it("orders attempt start, runtime readiness and capture start before activation", async () => {
    const events: string[] = [];
    const coordinator = new ReviewRunCaptureCoordinator({
      execution: execution(events),
      waitForRuntime: vi.fn(async () => {
        events.push("runtime-ready");
        return readyOperation();
      }),
      cancelRuntimeConsumer: vi.fn(async () => {
        events.push("cancel-runtime");
      }),
    });
    browserService.startReviewRunBrowserCapture.mockImplementation(() =>
      events.push("capture-start"),
    );

    await coordinator.begin({
      scope,
      attemptId: "attempt-1",
      tabId: "tab-1",
      conversationId: "conversation-1",
      captureRoot: "/tmp/captures",
      runtime: runtimeInput,
    });

    expect(events).toEqual(["start-attempt", "runtime-ready", "capture-start"]);
    expect(browserService.startReviewRunBrowserCapture).toHaveBeenCalledWith(
      expect.objectContaining({
        reviewRunId: scope.runId,
        tabId: "tab-1",
        conversationId: "conversation-1",
      }),
    );
  });

  it("finalizes capture before settling the attempt and releasing the runtime lease", async () => {
    const events: string[] = [];
    const coordinator = new ReviewRunCaptureCoordinator({
      execution: execution(events),
      waitForRuntime: vi.fn(async () => readyOperation()),
      cancelRuntimeConsumer: vi.fn(async () => {
        events.push("cancel-runtime");
      }),
    });
    browserService.completeReviewRunBrowserCapture.mockImplementation(async () => {
      events.push("capture-finalized");
    });
    await coordinator.begin({
      scope,
      attemptId: "attempt-1",
      tabId: "tab-1",
      conversationId: "conversation-1",
      captureRoot: "/tmp/captures",
      runtime: runtimeInput,
    });
    events.length = 0;

    await coordinator.complete(scope.runId);

    expect(events).toEqual(["capture-finalized", "finish-attempt", "cancel-runtime"]);
  });

  it("cancels a potentially acquired lease when runtime readiness fails", async () => {
    const events: string[] = [];
    const cancelRuntimeConsumer = vi.fn(async () => {
      events.push("cancel-runtime");
    });
    const coordinator = new ReviewRunCaptureCoordinator({
      execution: execution(events),
      waitForRuntime: vi.fn(async () => {
        throw new Error("readiness timeout");
      }),
      cancelRuntimeConsumer,
    });

    await expect(
      coordinator.begin({
        scope,
        attemptId: "attempt-1",
        tabId: "tab-1",
        conversationId: "conversation-1",
        captureRoot: "/tmp/captures",
        runtime: runtimeInput,
      }),
    ).rejects.toThrow("readiness timeout");

    expect(cancelRuntimeConsumer).toHaveBeenCalledOnce();
    expect(events).toContain("finish-attempt");
  });

  it("attempts lease cancellation and attempt settlement when capture cleanup also fails", async () => {
    const events: string[] = [];
    const cancelRuntimeConsumer = vi.fn(async () => {
      events.push("cancel-runtime");
    });
    const finishAttempt = vi.fn(() => events.push("finish-attempt"));
    const coordinator = new ReviewRunCaptureCoordinator({
      execution: {
        getRun: vi.fn().mockReturnValue({ executionStatus: "running" }),
        startAttempt: vi.fn(() => events.push("start-attempt")),
        finishAttempt,
      },
      waitForRuntime: vi.fn(async () => readyOperation()),
      cancelRuntimeConsumer,
    });
    browserService.startReviewRunBrowserCapture.mockImplementation(() => {
      throw new Error("capture start failed");
    });
    browserService.cancelReviewRunBrowserCapture.mockRejectedValueOnce(
      new Error("capture cleanup failed"),
    );

    await expect(
      coordinator.begin({
        scope,
        attemptId: "attempt-1",
        tabId: "tab-1",
        conversationId: "conversation-1",
        captureRoot: "/tmp/captures",
        runtime: runtimeInput,
      }),
    ).rejects.toThrow("capture start failed");

    expect(browserService.cancelReviewRunBrowserCapture).toHaveBeenCalledOnce();
    expect(cancelRuntimeConsumer).toHaveBeenCalledOnce();
    expect(finishAttempt).toHaveBeenCalledOnce();
    expect(events).toEqual(["start-attempt", "cancel-runtime", "finish-attempt"]);
  });

  it("records conversation switching as hidden without stopping the capture session", async () => {
    const events: string[] = [];
    const coordinator = new ReviewRunCaptureCoordinator({
      execution: execution(events),
      waitForRuntime: vi.fn(async () => readyOperation()),
    });
    const spy = vi.spyOn(reviewRunCaptureRegistry, "recordConversationSwitch");
    await coordinator.begin({
      scope,
      attemptId: "attempt-1",
      tabId: "tab-1",
      conversationId: "conversation-1",
      captureRoot: "/tmp/captures",
      runtime: runtimeInput,
    });

    coordinator.recordConversationSwitch(scope.runId, "conversation-2");
    expect(spy).toHaveBeenCalledWith(scope.runId, {
      nextConversationId: "conversation-2",
      hidden: true,
    });
    coordinator.recordConversationSwitch(scope.runId, "conversation-1");
    expect(spy).toHaveBeenLastCalledWith(scope.runId, {
      nextConversationId: "conversation-1",
      hidden: false,
    });
  });
});
