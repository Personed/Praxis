import { afterEach, describe, expect, it, vi } from "vitest";
import { getActiveAgentRun } from "../agent-run-store";
import { getAgentSession } from "../agent-store";
import { resetFeatureFlagOverrides, setFeatureFlagOverrides } from "../harness/feature-flags";
import { prepareReviewContextInvocation } from "../review-context-invocation";
import { toolRegistry } from "./registry";
import {
  registerSubagentTools,
  resolveTaskMode,
  resolveTaskModelId,
  resolveTaskRoute,
} from "./subagent-tools";
import { setAgentToolContext } from "./tool-context";

vi.mock("../model-service", () => ({ listModels: () => [] }));

const reviewContextMocks = vi.hoisted(() => ({
  prepare: vi.fn(),
}));

vi.mock("../review-context-invocation", () => ({
  defaultReviewContextArtifactRoot: () => "/review-artifacts",
  prepareReviewContextInvocation: reviewContextMocks.prepare,
}));

vi.mock("../agent-store", () => ({
  getAgentSession: vi.fn(),
}));

vi.mock("../agent-run-store", () => ({
  getActiveAgentRun: vi.fn(() => ({ id: "run-current" })),
}));

afterEach(() => {
  resetFeatureFlagOverrides();
  reviewContextMocks.prepare.mockReset();
  vi.mocked(getAgentSession).mockReset();
  vi.mocked(getActiveAgentRun).mockReset();
  vi.mocked(getActiveAgentRun).mockReturnValue({ id: "run-current" } as never);
});

describe("resolveTaskModelId", () => {
  const available = [{ id: "openai/gpt-5.5" }, { id: "minimax/m3" }];

  it("resolves catalog ids and rejects unknown ones", () => {
    expect(resolveTaskModelId(undefined, available)).toBeUndefined();
    expect(resolveTaskModelId("inherit", available)).toBeUndefined();
    expect(resolveTaskModelId("openai/gpt-5.5", available)).toBe("openai/gpt-5.5");
    expect(() => resolveTaskModelId("missing/model", available)).toThrow(/not available/);
  });
});

describe("resolveTaskRoute", () => {
  it("routes high-confidence specialist work and leaves simple or low-confidence work generic", () => {
    expect(
      resolveTaskRoute({
        text: "Review the authentication changes",
        mode: "build",
        contextPaths: [],
        changedPaths: [],
      }),
    ).toMatchObject({
      role: "reviewer",
      classification: { confidence: "high", complexity: "moderate" },
    });
    expect(
      resolveTaskRoute({ text: "Fix this typo", mode: "build", contextPaths: [], changedPaths: [] })
        .role,
    ).toBeUndefined();
    expect(
      resolveTaskRoute({ text: "Handle this", mode: "build", contextPaths: [], changedPaths: [] })
        .role,
    ).toBeUndefined();
  });

  it("uses only the owning tool profile to determine mode", () => {
    expect(resolveTaskMode("chat")).toBe("build");
    expect(resolveTaskMode("plan")).toBe("plan");
  });

  it("does not dispatch merely by resolving a route", () => {
    const dispatch = vi.fn();
    const route = resolveTaskRoute({
      text: "Research the latest API docs",
      mode: "build",
      contextPaths: [],
      changedPaths: [],
    });
    expect(route.role).toBe("librarian");
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe("task routing event and explicit roles", () => {
  it("keeps explicit role names exactly and emits only typed, redacted route metadata", async () => {
    const dispatch = vi.fn(async () => ({ session: { id: "child-session" } }));
    registerSubagentTools({ runSubagent: dispatch } as never);
    const events: unknown[] = [];
    setAgentToolContext({
      workspaceId: "workspace",
      cwd: process.cwd(),
      sessionId: "parent-session",
      profile: "chat",
      window: {} as never,
      emit: (event) => events.push(event),
    });
    const taskTool = toolRegistry
      .getCustomToolDefinitions("chat")
      .find((item) => item.name === "task");
    expect(taskTool).toBeDefined();
    const call = taskTool?.execute as (...args: unknown[]) => Promise<unknown>;

    await call(
      "task-1",
      {
        description: "Review auth",
        prompt: "PRIVATE TASK PROMPT",
        subagent: "reviewer",
      },
      new AbortController().signal,
      undefined,
      { cwd: process.cwd() },
    );

    expect(dispatch).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        subagentType: "reviewer",
        subagent: expect.objectContaining({ readOnly: true }),
      }),
    );
    const event = events.find((item) => (item as { type?: string }).type === "harness.route");
    expect(event).toEqual({
      type: "harness.route",
      sessionId: "parent-session",
      runId: "run-current",
      taskType: "reviewer",
      selectedRole: "reviewer",
      reasonCodes: ["explicit_subagent"],
    });
    expect(JSON.stringify(event)).not.toContain("PRIVATE TASK PROMPT");
    expect(prepareReviewContextInvocation).not.toHaveBeenCalled();
    expect((dispatch.mock.calls[0] as unknown[] | undefined)?.[1]).not.toHaveProperty(
      "reviewContextBundle",
    );
  });

  it("passes a factual review context reference only for reviewer when the flag is enabled", async () => {
    setFeatureFlagOverrides({ MODUS_REVIEW_CONTEXT_BUNDLE: true });
    vi.mocked(getActiveAgentRun).mockReturnValue({
      id: "run-current",
      userMessageId: "user-message",
    } as never);
    vi.mocked(getAgentSession).mockReturnValue({
      id: "parent-session",
      workspaceId: "workspace",
      cwd: process.cwd(),
    } as never);
    const markEnvironmentReady = vi.fn();
    const markPreparationFailed = vi.fn();
    reviewContextMocks.prepare.mockResolvedValue({
      reference: {
        artifactRoot: "/review-artifacts",
        contextSnapshotId: `sha256:${"a".repeat(64)}`,
      },
      runId: "review-run",
      markEnvironmentReady,
      markPreparationFailed,
      markSnapshotFailed: vi.fn(),
    });
    const dispatch = vi.fn(async () => ({ session: { id: "child-session" } }));
    registerSubagentTools({ runSubagent: dispatch } as never);
    setAgentToolContext({
      workspaceId: "workspace",
      cwd: process.cwd(),
      sessionId: "parent-session",
      profile: "chat",
      mode: "build",
      modelId: "openai/gpt-5.5",
      window: {} as never,
      emit: () => {},
    });
    const taskTool = toolRegistry
      .getCustomToolDefinitions("chat")
      .find((item) => item.name === "task");
    const call = taskTool?.execute as (...args: unknown[]) => Promise<unknown>;

    await call(
      "task-context",
      { description: "Review auth", prompt: "Review current changes", subagent: "reviewer" },
      new AbortController().signal,
      undefined,
      { cwd: process.cwd() },
    );

    expect(reviewContextMocks.prepare).toHaveBeenCalledWith(
      expect.objectContaining({
        artifactRoot: "/review-artifacts",
        workspaceRoot: process.cwd(),
        workspaceId: "workspace",
        originSessionId: "parent-session",
        originAgentRunId: "run-current",
        originMessageId: "user-message",
        mode: "build",
        objective: "Review current changes",
        childModelId: "openai/gpt-5.5",
      }),
    );
    const input = (dispatch.mock.calls[0] as unknown[] | undefined)?.[1] as Record<string, unknown>;
    expect(input.reviewContextBundle).toEqual({
      artifactRoot: "/review-artifacts",
      contextSnapshotId: `sha256:${"a".repeat(64)}`,
    });
    expect(markEnvironmentReady).toHaveBeenCalledWith("child-session");
    expect(markPreparationFailed).not.toHaveBeenCalled();
  });

  it("marks preparation failed when a context-enabled reviewer dispatch is rejected", async () => {
    setFeatureFlagOverrides({ MODUS_REVIEW_CONTEXT_BUNDLE: true });
    vi.mocked(getActiveAgentRun).mockReturnValue({
      id: "run-current",
      userMessageId: "user-message",
    } as never);
    vi.mocked(getAgentSession).mockReturnValue({
      id: "parent-session",
      workspaceId: "workspace",
      cwd: process.cwd(),
    } as never);
    const markPreparationFailed = vi.fn();
    reviewContextMocks.prepare.mockResolvedValue({
      reference: {
        artifactRoot: "/review-artifacts",
        contextSnapshotId: `sha256:${"a".repeat(64)}`,
      },
      runId: "review-run",
      markEnvironmentReady: vi.fn(),
      markPreparationFailed,
      markSnapshotFailed: vi.fn(),
    });
    const rejection = new Error("invalid bundle");
    const dispatch = vi.fn(async () => {
      throw rejection;
    });
    registerSubagentTools({ runSubagent: dispatch } as never);
    setAgentToolContext({
      workspaceId: "workspace",
      cwd: process.cwd(),
      sessionId: "parent-session",
      profile: "chat",
      mode: "build",
      modelId: "openai/gpt-5.5",
      window: {} as never,
      emit: () => {},
    });
    const taskTool = toolRegistry
      .getCustomToolDefinitions("chat")
      .find((item) => item.name === "task");
    const call = taskTool?.execute as (...args: unknown[]) => Promise<unknown>;

    await expect(
      call(
        "task-context-failure",
        { description: "Review auth", prompt: "Review current changes", subagent: "reviewer" },
        new AbortController().signal,
        undefined,
        { cwd: process.cwd() },
      ),
    ).rejects.toBe(rejection);
    expect(markPreparationFailed).toHaveBeenCalledOnce();
  });

  it("fails closed for unknown explicit names without dispatching or emitting a route", async () => {
    const dispatch = vi.fn(async () => ({ session: { id: "child-session" } }));
    registerSubagentTools({ runSubagent: dispatch } as never);
    const events: unknown[] = [];
    setAgentToolContext({
      workspaceId: "workspace",
      cwd: process.cwd(),
      sessionId: "parent-session",
      profile: "chat",
      window: {} as never,
      emit: (event) => events.push(event),
    });
    const taskTool = toolRegistry
      .getCustomToolDefinitions("chat")
      .find((item) => item.name === "task");
    const call = taskTool?.execute as (...args: unknown[]) => Promise<unknown>;

    await expect(
      call(
        "task-2",
        {
          description: "Do work",
          prompt: "Task details",
          subagent: "not-a-known-profile",
        },
        new AbortController().signal,
        undefined,
        { cwd: process.cwd() },
      ),
    ).rejects.toThrow(/Unknown subagent: not-a-known-profile/);

    expect(dispatch).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("preserves the contractual generic fallback only when subagent is omitted", async () => {
    setFeatureFlagOverrides({ MODUS_REVIEW_CONTEXT_BUNDLE: true });
    const dispatch = vi.fn(async () => ({ session: { id: "child-session" } }));
    registerSubagentTools({ runSubagent: dispatch } as never);
    setAgentToolContext({
      workspaceId: "workspace",
      cwd: process.cwd(),
      sessionId: "parent-session",
      profile: "chat",
      window: {} as never,
      emit: () => {},
    });
    const taskTool = toolRegistry
      .getCustomToolDefinitions("chat")
      .find((item) => item.name === "task");
    const call = taskTool?.execute as (...args: unknown[]) => Promise<unknown>;

    await call(
      "task-generic",
      { description: "Handle this", prompt: "Low confidence generic work." },
      new AbortController().signal,
      undefined,
      { cwd: process.cwd() },
    );

    expect(dispatch).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ subagentType: "task" }),
    );
    expect((dispatch.mock.calls[0] as unknown[] | undefined)?.[1]).not.toHaveProperty("subagent");
    expect((dispatch.mock.calls[0] as unknown[] | undefined)?.[1]).not.toHaveProperty(
      "reviewContextBundle",
    );
    expect(prepareReviewContextInvocation).not.toHaveBeenCalled();
  });

  it.each([
    "explor",
    "reviewerr",
    "oraclee",
  ])("fails closed for near-miss explicit subagent typo %s", async (subagent) => {
    const dispatch = vi.fn(async () => ({ session: { id: "child-session" } }));
    registerSubagentTools({ runSubagent: dispatch } as never);
    setAgentToolContext({
      workspaceId: "workspace",
      cwd: process.cwd(),
      sessionId: "parent-session",
      profile: "chat",
      window: {} as never,
      emit: () => {},
    });
    const taskTool = toolRegistry
      .getCustomToolDefinitions("chat")
      .find((item) => item.name === "task");
    const call = taskTool?.execute as (...args: unknown[]) => Promise<unknown>;

    await expect(
      call(
        `task-${subagent}`,
        { description: "Do work", prompt: "Task details", subagent },
        new AbortController().signal,
        undefined,
        { cwd: process.cwd() },
      ),
    ).rejects.toThrow(/Unknown subagent/);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("uses an inferred built-in only when task is explicitly invoked and emits no task text", async () => {
    const dispatch = vi.fn(async () => ({ session: { id: "child-session" } }));
    registerSubagentTools({ runSubagent: dispatch } as never);
    const events: unknown[] = [];
    setAgentToolContext({
      workspaceId: "workspace",
      cwd: process.cwd(),
      sessionId: "parent-session",
      profile: "chat",
      window: {} as never,
      emit: (event) => events.push(event),
    });
    expect(dispatch).not.toHaveBeenCalled();
    const taskTool = toolRegistry
      .getCustomToolDefinitions("chat")
      .find((item) => item.name === "task");
    const call = taskTool?.execute as (...args: unknown[]) => Promise<unknown>;

    await call(
      "task-3",
      {
        description: "Research API docs",
        prompt: "SECRET: research these docs",
      },
      new AbortController().signal,
      undefined,
      { cwd: process.cwd() },
    );

    expect(dispatch).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        subagentType: "librarian",
        subagent: expect.objectContaining({ readOnly: true }),
      }),
    );
    const event = events.find((item) => (item as { type?: string }).type === "harness.route");
    expect(event).toMatchObject({
      type: "harness.route",
      taskType: "librarian",
      selectedRole: "librarian",
    });
    expect(JSON.stringify(event)).not.toContain("SECRET");
  });
});
