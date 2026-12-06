import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  waitForKiriRuntimeReady: vi.fn(),
  readKiriRuntimeEvents: vi.fn(),
  cancelKiriRuntimeConsumer: vi.fn(),
  createAgentSession: vi.fn(),
  getDatabase: vi.fn(),
  getModelRegistry: vi.fn(),
  loaderOptions: undefined as Record<string, unknown> | undefined,
  readDiff: vi.fn(),
  resolveActiveTools: vi.fn(),
  getCustomToolDefinitions: vi.fn(),
  reload: vi.fn(),
  userDataPath: "",
  sqlRuns: [] as Array<{ sql: string; params: unknown[] }>,
}));

vi.mock("@earendil-works/pi-coding-agent", () => ({
  createAgentSession: mocks.createAgentSession,
  DefaultResourceLoader: class {
    constructor(options: Record<string, unknown>) {
      mocks.loaderOptions = options;
    }

    async reload() {
      mocks.reload();
    }
  },
  SessionManager: { inMemory: () => ({}) },
  SettingsManager: { inMemory: () => ({}) },
}));

vi.mock("electron", () => ({
  app: { getPath: () => mocks.userDataPath },
}));

vi.mock("../db/database", () => ({
  getDatabase: mocks.getDatabase,
}));

vi.mock("../git/git-service", () => ({
  readDiff: mocks.readDiff,
}));

vi.mock("./model-service", () => ({
  findModel: (id: string) => ({ id }),
  getDefaultModel: () => undefined,
  getModelRegistry: mocks.getModelRegistry,
  isUsableModelId: () => true,
}));

vi.mock("./tools/registry", () => ({
  toolRegistry: {
    resolveActiveTools: mocks.resolveActiveTools,
    getCustomToolDefinitions: mocks.getCustomToolDefinitions,
  },
}));

vi.mock("../kiri/runtime-reverse", () => ({
  waitForKiriRuntimeReady: mocks.waitForKiriRuntimeReady,
  readKiriRuntimeEvents: mocks.readKiriRuntimeEvents,
  cancelKiriRuntimeConsumer: mocks.cancelKiriRuntimeConsumer,
}));

import { startAgentReview } from "./review-service";

describe("review-service Pi SDK runtime wiring", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loaderOptions = undefined;
    mocks.userDataPath = "";
    mocks.sqlRuns.length = 0;
    mocks.readDiff.mockImplementation(async (_cwd: string, _ref: unknown, mode: string) => ({
      diff: `${mode} change`,
    }));
    mocks.getDatabase.mockReturnValue({
      prepare: (sql: string) => ({
        run: (...params: unknown[]) => mocks.sqlRuns.push({ sql, params }),
      }),
      exec: vi.fn(),
      isTransaction: false,
    });
    mocks.getModelRegistry.mockReturnValue({ authStorage: {} });
    mocks.waitForKiriRuntimeReady.mockReset().mockResolvedValue({
      state: "ready",
      stage: "verify_capabilities",
      operationId: "operation-ready",
      artifactVersion: "0.3.0",
      artifactDigest: "a".repeat(64),
      manifestSelected: "matrix#linux-x64",
      diagnosticRefs: [],
    });
    mocks.readKiriRuntimeEvents
      .mockReset()
      .mockResolvedValue([{ sequence: 1, type: "operation.ready", payload: {}, createdAt: "now" }]);
    mocks.cancelKiriRuntimeConsumer.mockReset().mockResolvedValue({});
    mocks.resolveActiveTools.mockReturnValue(["review-tool"]);
    mocks.getCustomToolDefinitions.mockReturnValue(["review-custom-tool"]);
    mocks.createAgentSession.mockResolvedValue({
      session: {
        subscribe: () => () => {},
        prompt: vi.fn(),
        dispose: vi.fn(),
      },
    });
  });

  it("disables Pi extension discovery on the productive review path", async () => {
    const userDataPath = await mkdtemp(join(tmpdir(), "modus-review-runtime-"));
    mocks.userDataPath = userDataPath;

    try {
      await startAgentReview({ cwd: userDataPath, modelId: "chosen-model" });

      expect(mocks.reload).toHaveBeenCalledOnce();
      expect(mocks.loaderOptions).toMatchObject({
        cwd: userDataPath,
        agentDir: join(userDataPath, "pi-agent"),
        noExtensions: true,
      });
      expect(mocks.createAgentSession).toHaveBeenCalledWith(
        expect.objectContaining({
          model: { id: "chosen-model" },
          tools: ["review-tool"],
          customTools: ["review-custom-tool"],
        }),
      );
      expect(mocks.resolveActiveTools).toHaveBeenCalledExactlyOnceWith("review");
      expect(mocks.getCustomToolDefinitions).toHaveBeenCalledExactlyOnceWith("review");
    } finally {
      await rm(userDataPath, { recursive: true, force: true });
    }
  });

  it("keeps Pi behind readiness and releases only this review's lease on completion", async () => {
    const userDataPath = await mkdtemp(join(tmpdir(), "modus-review-runtime-"));
    mocks.userDataPath = userDataPath;
    const preparation = Promise.withResolvers<{ state: string; stage: string }>();
    mocks.waitForKiriRuntimeReady.mockReturnValueOnce(preparation.promise);

    try {
      const first = startAgentReview({
        cwd: userDataPath,
        sessionId: "session",
        modelId: "chosen-model",
      });
      await vi.waitFor(() => expect(mocks.waitForKiriRuntimeReady).toHaveBeenCalledTimes(1));
      expect(mocks.createAgentSession).not.toHaveBeenCalled();
      const second = await startAgentReview({
        cwd: userDataPath,
        sessionId: "session",
        modelId: "chosen-model",
      });
      expect(mocks.cancelKiriRuntimeConsumer).toHaveBeenCalledExactlyOnceWith(
        `agent-review:${second.id}`,
        expect.any(AbortSignal),
      );

      preparation.resolve({ state: "ready", stage: "verify_capabilities" });
      const completed = await first;
      expect(completed.status).toBe("completed");
      expect(completed.id).not.toBe(second.id);
      expect(mocks.cancelKiriRuntimeConsumer).toHaveBeenLastCalledWith(
        `agent-review:${completed.id}`,
        expect.any(AbortSignal),
      );
    } finally {
      preparation.resolve({ state: "ready", stage: "verify_capabilities" });
      await rm(userDataPath, { recursive: true, force: true });
    }
  });

  it("reports a system-action checkpoint before starting Pi and drops the waiting lease", async () => {
    mocks.waitForKiriRuntimeReady.mockResolvedValueOnce({
      state: "reboot_required",
      stage: "configure_os_engine",
      operationId: "operation-reboot",
      artifactVersion: "0.3.0",
      artifactDigest: "a".repeat(64),
      manifestSelected: "matrix#linux-x64",
      diagnosticRefs: [],
    });
    const result = await startAgentReview({ cwd: "/fixture", modelId: "chosen-model" });

    expect(result).toMatchObject({
      status: "failed",
      summary: expect.stringContaining("reboot_required"),
    });
    expect(mocks.createAgentSession).not.toHaveBeenCalled();
    expect(mocks.cancelKiriRuntimeConsumer).toHaveBeenCalledExactlyOnceWith(
      `agent-review:${result.id}`,
      expect.any(AbortSignal),
    );
  });

  it("classifies an observed permission blocker as preparation_blocked with durable event refs", async () => {
    mocks.waitForKiriRuntimeReady.mockResolvedValueOnce({
      state: "needs_system_action",
      stage: "install",
      operationId: "operation-blocked",
      artifactVersion: "0.3.0",
      artifactDigest: "a".repeat(64),
      manifestSelected: "matrix#linux-x64",
      diagnosticRefs: ["diag-permission"],
    });
    mocks.readKiriRuntimeEvents.mockResolvedValueOnce([
      {
        sequence: 4,
        type: "operation.needs_system_action",
        payload: { code: "PRX_ENV_PERMISSION_REQUIRED", diagnosticId: "diag-permission" },
        createdAt: "now",
      },
    ]);

    const result = await startAgentReview({ cwd: "/fixture", modelId: "chosen-model" });

    expect(result.status).toBe("failed");
    expect(result.summary).toContain("preparation is blocked");
    expect(mocks.createAgentSession).not.toHaveBeenCalled();
    const update = mocks.sqlRuns.find((row) =>
      row.sql.includes("update agent_review_runtime_provenance"),
    );
    expect(update?.params[10]).toBe("preparation_blocked");
    expect(JSON.parse(String(update?.params[4]))).toEqual([
      { sequence: 4, type: "operation.needs_system_action" },
    ]);
  });

  it("uses a bounded probe-controlled consumer wait as preparation_timeout", async () => {
    const previous = process.env.MODUS_REV003_CONSUMER_PROBE;
    process.env.MODUS_REV003_CONSUMER_PROBE = "1";
    mocks.waitForKiriRuntimeReady.mockImplementationOnce(
      (_input: unknown, _signal: unknown, waitOverrideMs?: number) => {
        expect(waitOverrideMs).toBe(100);
        return Promise.reject(new Error("Kiri preparation did not settle before the deadline."));
      },
    );
    try {
      const result = await startAgentReview({
        cwd: "/fixture",
        modelId: "chosen-model",
        rev003ProbePreparationTimeoutMs: 100,
      });
      expect(result.status).toBe("failed");
      expect(result.summary).toContain("did not settle before the deadline");
      const update = mocks.sqlRuns.find((row) =>
        row.sql.includes("update agent_review_runtime_provenance"),
      );
      expect(update?.params[10]).toBe("preparation_timeout");
    } finally {
      if (previous === undefined) delete process.env.MODUS_REV003_CONSUMER_PROBE;
      else process.env.MODUS_REV003_CONSUMER_PROBE = previous;
    }
  });

  it("rejects probe timeout control outside the probe boundary before reading the workspace", async () => {
    await expect(
      startAgentReview({
        cwd: "/fixture",
        modelId: "chosen-model",
        rev003ProbePreparationTimeoutMs: 100,
      }),
    ).rejects.toThrow(/outside probe mode/);
    expect(mocks.readDiff).not.toHaveBeenCalled();
  });
});
