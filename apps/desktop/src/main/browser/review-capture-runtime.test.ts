import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

const browserService = vi.hoisted(() => ({
  startReviewRunBrowserCapture: vi.fn(),
  completeReviewRunBrowserCapture: vi.fn().mockResolvedValue(undefined),
  cancelReviewRunBrowserCapture: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./browser-service", () => browserService);

import type { ReviewExecutionScope } from "../agent/review-execution-store";
import { reviewRunCaptureRegistry } from "./review-capture-owner";
import { type ReviewArtifactImporter, ReviewRunCaptureCoordinator } from "./review-capture-runtime";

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

function writeEvidencePackage(outputDirectory: string) {
  mkdirSync(outputDirectory, { recursive: true });
  const artifact = (name: string, content: string) => {
    writeFileSync(join(outputDirectory, name), content);
    return {
      artifactRef: `artifact-${name.replaceAll(".", "-")}`,
      path: name,
      sha256: createHash("sha256").update(content).digest("hex"),
      sizeBytes: Buffer.byteLength(content),
      measuredAtExecution: true,
    };
  };
  return {
    video: artifact("video.mp4", "video"),
    trace: artifact("trace.jsonl", "trace"),
    screenshot: artifact("screenshot.png", "screenshot"),
    eventLog: artifact("events.jsonl", "events"),
    manifest: artifact("execution-manifest.json", "{}"),
  };
}

async function beginWithFinalizer(
  coordinator: ReviewRunCaptureCoordinator,
  captureRoot: string,
  finalizer: { finalize: (input: { outputDirectory: string }) => Promise<unknown> },
) {
  await coordinator.begin({
    scope,
    attemptId: "attempt-1",
    tabId: "tab-1",
    conversationId: "conversation-1",
    captureRoot,
    runtime: runtimeInput,
    finalizer,
  });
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

    const completed = await coordinator.complete(scope.runId);

    expect(events).toEqual(["capture-finalized", "finish-attempt", "cancel-runtime"]);
    expect(completed.runtimeOperation).toMatchObject({
      operationId: "operation-1",
      state: "ready",
    });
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

  it("requires artifact storage before activating a finalizer-backed capture", async () => {
    const events: string[] = [];
    const coordinator = new ReviewRunCaptureCoordinator({
      execution: execution(events),
      waitForRuntime: vi.fn(async () => readyOperation()),
    });

    await expect(
      coordinator.begin({
        scope,
        attemptId: "attempt-1",
        tabId: "tab-1",
        conversationId: "conversation-1",
        captureRoot: "/tmp/captures",
        runtime: runtimeInput,
        finalizer: { finalize: vi.fn(async () => ({})) },
      }),
    ).rejects.toThrow("requires a ReviewArtifactStore");
    expect(events).toEqual([]);
  });

  it("imports packaged hidden-view artifacts before settling the attempt", async () => {
    const events: string[] = [];
    const root = mkdtempSync(join(tmpdir(), "review-capture-package-"));
    const artifactStore = {
      importArtifact: vi.fn<ReviewArtifactImporter["importArtifact"]>(
        async (_scope, input, source) => {
          events.push(`import:${input.kind}`);
          if (input.kind === "video") {
            const chunks: Uint8Array[] = [];
            for await (const chunk of source(2)) chunks.push(chunk);
            expect(Buffer.concat(chunks).toString()).toBe("deo");
          }
          return input;
        },
      ),
    };
    const coordinator = new ReviewRunCaptureCoordinator({
      execution: execution(events),
      waitForRuntime: vi.fn(async () => readyOperation()),
      cancelRuntimeConsumer: vi.fn(async () => {
        events.push("cancel-runtime");
      }),
      artifactStore,
    });
    const finalizer = {
      scenarioId: "window_minimized",
      capturePolicyId: "review-capture-v1",
      finalize: vi.fn(async ({ outputDirectory }: { outputDirectory: string }) => {
        events.push("finalize-package");
        mkdirSync(outputDirectory, { recursive: true });
        const artifact = (name: string, content: string) => {
          writeFileSync(join(outputDirectory, name), content);
          return {
            artifactRef: `artifact-${name.replaceAll(".", "-")}`,
            path: name,
            sha256: createHash("sha256").update(content).digest("hex"),
            sizeBytes: Buffer.byteLength(content),
            measuredAtExecution: true,
          };
        };
        return {
          evidencePackage: {
            video: artifact("video.mp4", "video"),
            trace: artifact("trace.jsonl", "trace"),
            screenshot: artifact("screenshot.png", "screenshot"),
            eventLog: artifact("events.jsonl", "events"),
            manifest: artifact("execution-manifest.json", "{}"),
          },
        };
      }),
    };
    browserService.completeReviewRunBrowserCapture.mockImplementation(async () => {
      events.push("capture-finalized");
    });
    await coordinator.begin({
      scope,
      attemptId: "attempt-1",
      tabId: "tab-1",
      conversationId: "conversation-1",
      captureRoot: root,
      runtime: runtimeInput,
      finalizer,
    });
    events.length = 0;

    const completed = await coordinator.complete(scope.runId);

    expect(events).toEqual([
      "capture-finalized",
      "finalize-package",
      "import:video",
      "import:trace",
      "import:screenshot",
      "import:event-log",
      "import:manifest",
      "finish-attempt",
      "cancel-runtime",
    ]);
    expect(completed.artifactReferences).toHaveLength(5);
    expect(artifactStore.importArtifact).toHaveBeenCalledWith(
      scope,
      expect.objectContaining({
        attemptId: "attempt-1",
        kind: "video",
        mediaType: "video/mp4",
        completeness: "complete",
        scenarioId: "window_minimized",
        capturePolicyId: "review-capture-v1",
      }),
      expect.anything(),
      expect.objectContaining({ maxBytes: expect.any(Number) }),
    );
  });

  it.each([
    [
      "path escape",
      (pkg: ReturnType<typeof writeEvidencePackage>) => {
        pkg.video.path = "../outside.mp4";
      },
    ],
    [
      "invalid hash metadata",
      (pkg: ReturnType<typeof writeEvidencePackage>) => {
        pkg.video.sha256 = "bad";
      },
    ],
    [
      "invalid size metadata",
      (pkg: ReturnType<typeof writeEvidencePackage>) => {
        pkg.video.sizeBytes = 0;
      },
    ],
    [
      "duplicate artifactRef",
      (pkg: ReturnType<typeof writeEvidencePackage>) => {
        pkg.trace.artifactRef = pkg.video.artifactRef;
      },
    ],
  ])("validates %s before the first artifact import", async (_label, mutate) => {
    const root = mkdtempSync(join(tmpdir(), "review-capture-negative-"));
    const artifactStore = { importArtifact: vi.fn(async (_scope, input) => input) };
    const coordinator = new ReviewRunCaptureCoordinator({
      execution: execution([]),
      waitForRuntime: vi.fn(async () => readyOperation()),
      artifactStore,
    });
    const finalizer = {
      finalize: vi.fn(async ({ outputDirectory }: { outputDirectory: string }) => {
        const evidencePackage = writeEvidencePackage(outputDirectory);
        mutate(evidencePackage);
        return { evidencePackage };
      }),
    };
    await beginWithFinalizer(coordinator, root, finalizer);

    await expect(coordinator.complete(scope.runId)).rejects.toThrow();
    expect(artifactStore.importArtifact).not.toHaveBeenCalled();
  });

  it.each([
    "inside",
    "outside",
  ])("rejects a symlink targeting %s the export before import", async (target) => {
    const root = mkdtempSync(join(tmpdir(), "review-capture-symlink-"));
    const outside = join(root, "outside.bin");
    writeFileSync(outside, "outside");
    const artifactStore = { importArtifact: vi.fn(async (_scope, input) => input) };
    const coordinator = new ReviewRunCaptureCoordinator({
      execution: execution([]),
      waitForRuntime: vi.fn(async () => readyOperation()),
      artifactStore,
    });
    const finalizer = {
      finalize: vi.fn(async ({ outputDirectory }: { outputDirectory: string }) => {
        const evidencePackage = writeEvidencePackage(outputDirectory);
        rmSync(join(outputDirectory, "video.mp4"));
        const linkTarget = target === "inside" ? join(outputDirectory, "trace.jsonl") : outside;
        symlinkSync(linkTarget, join(outputDirectory, "video.mp4"));
        return { evidencePackage };
      }),
    };
    await beginWithFinalizer(coordinator, root, finalizer);

    await expect(coordinator.complete(scope.runId)).rejects.toThrow(/indirect or escapes/);
    expect(artifactStore.importArtifact).not.toHaveBeenCalled();
  });

  it.each(["video", "trace"])("imports the remaining evidence when the %s fails", async (kind) => {
    const root = mkdtempSync(join(tmpdir(), "review-capture-partial-"));
    const events: string[] = [];
    const executionStore = execution(events);
    const artifactStore = {
      importArtifact: vi.fn(async (_scope, input) => {
        events.push(`import:${input.kind}`);
        if (input.kind === kind) throw new Error("artifact write failed");
        return input;
      }),
    };
    const coordinator = new ReviewRunCaptureCoordinator({
      execution: executionStore,
      waitForRuntime: vi.fn(async () => readyOperation()),
      cancelRuntimeConsumer: vi.fn(async () => events.push("cancel-runtime")),
      artifactStore,
    });
    const finalizer = {
      finalize: vi.fn(async ({ outputDirectory }: { outputDirectory: string }) => ({
        evidencePackage: writeEvidencePackage(outputDirectory),
      })),
    };
    await beginWithFinalizer(coordinator, root, finalizer);
    events.length = 0;

    await expect(coordinator.complete(scope.runId)).rejects.toThrow("artifact write failed");
    expect(events).toEqual([
      "import:video",
      "import:trace",
      "import:screenshot",
      "import:event-log",
      "import:manifest",
      "finish-attempt",
      "cancel-runtime",
    ]);
    expect(executionStore.finishAttempt).toHaveBeenCalledWith(scope, "attempt-1", "failed");
  });

  it("imports raw measured hidden-view artifacts without requiring production video encoding", async () => {
    const root = mkdtempSync(join(tmpdir(), "review-capture-raw-"));
    const events: string[] = [];
    const artifactStore = {
      importArtifact: vi.fn(async (_scope, input) => {
        events.push(`import:${input.kind}`);
        return input;
      }),
    };
    const coordinator = new ReviewRunCaptureCoordinator({
      execution: execution(events),
      waitForRuntime: vi.fn(async () => readyOperation()),
      cancelRuntimeConsumer: vi.fn(async () => events.push("cancel-runtime")),
      artifactStore,
    });
    const finalizer = {
      finalize: vi.fn(async ({ outputDirectory }: { outputDirectory: string }) => {
        mkdirSync(outputDirectory, { recursive: true });
        const artifact = (name: string, content: string, artifactRef: string, kind: string) => {
          writeFileSync(join(outputDirectory, name), content);
          return {
            artifactRef,
            kind,
            mediaType:
              kind === "frame"
                ? "image/png"
                : kind.includes("manifest")
                  ? "application/json"
                  : "application/x-ndjson",
            path: name,
            sha256: createHash("sha256").update(content).digest("hex"),
            sizeBytes: Buffer.byteLength(content),
            measuredAtExecution: true,
          };
        };
        return {
          rawEvidencePackage: {
            artifacts: [
              artifact("index.jsonl", "index", "raw-frame-index", "frame-index"),
              artifact("events.jsonl", "events", "raw-event-log", "event-log"),
              artifact("owner-manifest.json", "{}", "raw-owner-manifest", "owner-manifest"),
              artifact("trace.jsonl", "trace", "raw-cdp-trace", "trace"),
              artifact("000001.png", "frame-one", "raw-frame-000001", "frame"),
              artifact("production-manifest.json", "{}", "raw-production-manifest", "manifest"),
            ],
          },
        };
      }),
    };
    await beginWithFinalizer(coordinator, root, finalizer);
    events.length = 0;

    await coordinator.complete(scope.runId);

    expect(events).toEqual([
      "import:frame-index",
      "import:event-log",
      "import:owner-manifest",
      "import:trace",
      "import:frame",
      "import:manifest",
      "finish-attempt",
      "cancel-runtime",
    ]);
    expect(artifactStore.importArtifact).toHaveBeenCalledTimes(6);
  });

  it("rejects a raw package missing required artifact kinds before the first import", async () => {
    const root = mkdtempSync(join(tmpdir(), "review-capture-raw-missing-"));
    const artifactStore = { importArtifact: vi.fn(async (_scope, input) => input) };
    const coordinator = new ReviewRunCaptureCoordinator({
      execution: execution([]),
      waitForRuntime: vi.fn(async () => readyOperation()),
      artifactStore,
    });
    const finalizer = {
      finalize: vi.fn(async ({ outputDirectory }: { outputDirectory: string }) => {
        mkdirSync(outputDirectory, { recursive: true });
        const artifact = (name: string, artifactRef: string, kind: string) => {
          writeFileSync(join(outputDirectory, name), kind);
          return {
            artifactRef,
            kind,
            mediaType: "application/x-ndjson",
            path: name,
            sha256: createHash("sha256").update(kind).digest("hex"),
            sizeBytes: Buffer.byteLength(kind),
          };
        };
        return {
          rawEvidencePackage: {
            artifacts: [
              artifact("index.jsonl", "raw-frame-index", "frame-index"),
              artifact("events.jsonl", "raw-event-log", "event-log"),
            ],
          },
        };
      }),
    };
    await beginWithFinalizer(coordinator, root, finalizer);

    await expect(coordinator.complete(scope.runId)).rejects.toThrow("missing owner-manifest");
    expect(artifactStore.importArtifact).not.toHaveBeenCalled();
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
    });
    coordinator.recordConversationSwitch(scope.runId, "conversation-1");
    expect(spy).toHaveBeenLastCalledWith(scope.runId, {
      nextConversationId: "conversation-1",
    });
  });
});
