import { beforeEach, describe, expect, it, vi } from "vitest";

import { startReviewerExecution } from "./review-execution-service";

const reviewContextMocks = vi.hoisted(() => ({
  prepare: vi.fn(),
}));

vi.mock("./review-context-invocation", () => ({
  defaultReviewContextArtifactRoot: () => "/review-artifacts",
  prepareReviewContextInvocation: reviewContextMocks.prepare,
}));

beforeEach(() => {
  reviewContextMocks.prepare.mockReset();
});

const reviewer = {
  name: "reviewer",
  description: "Review code",
  model: "inherit",
  readOnly: true,
  isolation: "shared" as const,
  source: "builtin" as const,
  body: "Review only.",
};

function input(origin: Parameters<typeof startReviewerExecution>[0]["origin"]) {
  const runSubagent = vi.fn(async () => ({ session: { id: "child" } }));
  return {
    window: {} as never,
    runtime: { runSubagent } as never,
    runSubagent,
    parentSessionId: "parent",
    workspaceId: "workspace",
    workspaceRoot: "/workspace",
    mode: "review",
    objective: "Review current changes",
    task: "Review current changes",
    childModelId: "mock/model",
    reviewer,
    origin,
  };
}

describe("review execution service", () => {
  it("admits and dispatches a workspace action without fabricating an agent run or message", async () => {
    reviewContextMocks.prepare.mockResolvedValue({
      reference: {
        artifactRoot: "/review-artifacts",
        contextSnapshotId: `sha256:${"a".repeat(64)}`,
        reviewRunId: "review-run",
      },
      runId: "review-run",
      markPreparationFailed: vi.fn(),
      markSnapshotFailed: vi.fn(),
    });
    const request = input({ kind: "workspace_review_action", requestEventCursor: 41 });

    const started = await startReviewerExecution(request);

    expect(started).toEqual({
      session: { id: "child" },
      reviewRunId: "review-run",
      contextSnapshotId: `sha256:${"a".repeat(64)}`,
    });
    expect(reviewContextMocks.prepare).toHaveBeenCalledWith(
      expect.objectContaining({
        originKind: "workspace_review_action",
        originAgentRunId: null,
        originMessageId: null,
        originRequestEventCursor: 41,
      }),
    );
    const dispatch = request.runSubagent;
    expect(dispatch).toHaveBeenCalledWith(
      request.window,
      expect.objectContaining({
        parentSessionId: "parent",
        subagentType: "reviewer",
        reviewContextBundle: {
          artifactRoot: "/review-artifacts",
          contextSnapshotId: `sha256:${"a".repeat(64)}`,
          reviewRunId: "review-run",
        },
      }),
    );
  });

  it("marks preparation failed when dispatch is rejected", async () => {
    const markPreparationFailed = vi.fn();
    reviewContextMocks.prepare.mockResolvedValue({
      reference: {
        artifactRoot: "/review-artifacts",
        contextSnapshotId: `sha256:${"a".repeat(64)}`,
        reviewRunId: "review-run",
      },
      runId: "review-run",
      markPreparationFailed,
      markSnapshotFailed: vi.fn(),
    });
    const request = input({
      kind: "agent_tool_invocation",
      agentRunId: "agent-run",
      messageId: "message",
    });
    request.runSubagent.mockRejectedValue(new Error("dispatch rejected"));

    await expect(startReviewerExecution(request)).rejects.toThrow("dispatch rejected");
    expect(markPreparationFailed).toHaveBeenCalledOnce();
  });
});
