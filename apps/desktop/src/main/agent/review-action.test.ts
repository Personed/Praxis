import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAgent: vi.fn(),
  getAgentSession: vi.fn(),
  recordWorkspaceReviewRequest: vi.fn(),
  resolveAvailableSubagent: vi.fn(),
  startReviewerExecution: vi.fn(),
}));

vi.mock("../agents/agents-store", () => ({ getAgent: mocks.getAgent }));
vi.mock("./agent-store", () => ({ getAgentSession: mocks.getAgentSession }));
vi.mock("./review-execution-service", () => ({
  startReviewerExecution: mocks.startReviewerExecution,
}));
vi.mock("./review-request", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./review-request")>()),
  recordWorkspaceReviewRequest: mocks.recordWorkspaceReviewRequest,
}));
vi.mock("./subagents-config", () => ({ resolveAvailableSubagent: mocks.resolveAvailableSubagent }));

import {
  startWorkspaceReviewAction,
  WORKSPACE_REVIEW_MODE,
  WORKSPACE_REVIEW_OBJECTIVE,
} from "./review-action";

const reviewer = {
  name: "reviewer",
  role: "reviewer",
  description: "Review code",
  model: "inherit",
  readOnly: true,
  tools: ["read"],
  disallowedTools: ["write"],
  isolation: "shared" as const,
  source: "builtin" as const,
  body: "Review only.",
};

function deps(model = "provider/default") {
  return {
    defaultModelId: () => model,
    isUsable: () => true,
  };
}

function input(overrides: Record<string, unknown> = {}) {
  const runtime = {
    ensure: vi.fn(async () => ({ id: "session", model: "provider/restored" })),
    runSubagent: vi.fn(),
  };
  return {
    window: {} as never,
    runtime,
    sessionId: "session",
    cwd: "/workspace",
    turnModelDeps: deps(),
    ...overrides,
  } as unknown as Parameters<typeof startWorkspaceReviewAction>[0];
}

describe("workspace review action admission", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveAvailableSubagent.mockReturnValue(reviewer);
    mocks.recordWorkspaceReviewRequest.mockReturnValue({
      requestId: "request",
      eventCursor: 41,
      event: {
        type: "review.requested",
        sessionId: "session",
        requestId: "request",
        workspaceId: "workspace",
        cwd: "/workspace",
        mode: WORKSPACE_REVIEW_MODE,
        objective: WORKSPACE_REVIEW_OBJECTIVE,
      },
    });
    mocks.startReviewerExecution.mockResolvedValue({
      session: { id: "child" },
      reviewRunId: "review-run",
      contextSnapshotId: `sha256:${"a".repeat(64)}`,
    });
  });

  it("records the factual action and dispatches the shared REV service with the session model", async () => {
    mocks.getAgentSession.mockReturnValue({
      id: "session",
      workspaceId: "workspace",
      model: "provider/session-model",
    });
    const onRequest = vi.fn();

    const admission = await startWorkspaceReviewAction({ ...input(), onRequest });

    expect(mocks.recordWorkspaceReviewRequest).toHaveBeenCalledWith(
      {
        sessionId: "session",
        workspaceId: "workspace",
        cwd: "/workspace",
        mode: WORKSPACE_REVIEW_MODE,
        objective: WORKSPACE_REVIEW_OBJECTIVE,
      },
      {},
    );
    expect(onRequest).toHaveBeenCalledOnce();
    expect(mocks.startReviewerExecution).toHaveBeenCalledWith(
      expect.objectContaining({
        parentSessionId: "session",
        workspaceId: "workspace",
        workspaceRoot: "/workspace",
        mode: WORKSPACE_REVIEW_MODE,
        objective: WORKSPACE_REVIEW_OBJECTIVE,
        childModelId: "provider/session-model",
        origin: { kind: "workspace_review_action", requestEventCursor: 41 },
      }),
    );
    expect(admission).toEqual({
      reviewId: "review-run",
      sessionId: "session",
      workspaceId: "workspace",
      cwd: "/workspace",
      childSessionId: "child",
      contextSnapshotId: `sha256:${"a".repeat(64)}`,
      status: "admitted",
    });
  });

  it("preserves a linked session model over the linked agent model", async () => {
    mocks.getAgentSession.mockReturnValue({
      id: "session",
      workspaceId: "workspace",
      agentId: "agent",
      model: "provider/session-model",
    });
    mocks.getAgent.mockReturnValue({ modelId: "provider/agent-model" });

    await startWorkspaceReviewAction(input());

    expect(mocks.startReviewerExecution).toHaveBeenCalledWith(
      expect.objectContaining({ childModelId: "provider/session-model" }),
    );
  });

  it("restores an unlinked legacy session before choosing the inherited review model", async () => {
    mocks.getAgentSession.mockReturnValue({ id: "session", workspaceId: "workspace" });
    const request = input();

    await startWorkspaceReviewAction(request);

    expect(request.runtime.ensure).toHaveBeenCalledWith(request.window, "session");
    expect(mocks.startReviewerExecution).toHaveBeenCalledWith(
      expect.objectContaining({ childModelId: "provider/restored" }),
    );
  });

  it("uses the configured default only when the linked agent has no explicit model", async () => {
    mocks.getAgentSession.mockReturnValue({
      id: "session",
      workspaceId: "workspace",
      agentId: "agent",
    });
    mocks.getAgent.mockReturnValue({ modelId: null });

    await startWorkspaceReviewAction(input());

    expect(mocks.startReviewerExecution).toHaveBeenCalledWith(
      expect.objectContaining({ childModelId: "provider/default" }),
    );
  });

  it("fails closed for a different workspace or missing session before recording a request", async () => {
    mocks.getAgentSession.mockReturnValue({ id: "session", workspaceId: "workspace" });

    await expect(
      startWorkspaceReviewAction(input({ workspaceId: "other-workspace" })),
    ).rejects.toThrow(/does not belong/);
    mocks.getAgentSession.mockReturnValue(undefined);
    await expect(startWorkspaceReviewAction(input())).rejects.toThrow(/Unknown agent session/);
    expect(mocks.recordWorkspaceReviewRequest).not.toHaveBeenCalled();
    expect(mocks.startReviewerExecution).not.toHaveBeenCalled();
  });

  it("does not fall back to the default when the stored session model is unavailable", async () => {
    mocks.getAgentSession.mockReturnValue({
      id: "session",
      workspaceId: "workspace",
      model: "provider/removed",
    });
    const request = input({
      turnModelDeps: {
        defaultModelId: () => "provider/default",
        isUsable: () => false,
      },
    });

    await expect(startWorkspaceReviewAction(request)).rejects.toThrow(
      "Selected model is unavailable: provider/removed",
    );
    expect(mocks.recordWorkspaceReviewRequest).not.toHaveBeenCalled();
    expect(mocks.startReviewerExecution).not.toHaveBeenCalled();
  });

  it("uses an explicit reviewer profile model when configured", async () => {
    mocks.getAgentSession.mockReturnValue({
      id: "session",
      workspaceId: "workspace",
      model: "provider/session-model",
    });
    mocks.resolveAvailableSubagent.mockReturnValue({ ...reviewer, model: "provider/reviewer" });

    await startWorkspaceReviewAction(input());

    expect(mocks.startReviewerExecution).toHaveBeenCalledWith(
      expect.objectContaining({ childModelId: "provider/reviewer" }),
    );
  });
});
