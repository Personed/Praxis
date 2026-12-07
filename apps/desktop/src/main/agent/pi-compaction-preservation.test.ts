import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AssistantMessage, createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const electronUserData = mkdtempSync(join(tmpdir(), "x1-electron-"));
vi.mock("electron", () => ({
  app: { getPath: () => electronUserData },
}));

import {
  appendPreservationToSummary,
  buildPreservationMarkdown,
} from "./harness/compaction/compaction-preservation";
import { resetFeatureFlagOverrides, setFeatureFlagOverrides } from "./harness/feature-flags";
import { HarnessObserver } from "./harness/observability/harness-observer";
import { createModusCompactionExtension } from "./pi-compaction-extension";

const { getDatabase } = await import("../db/database");
const { recordAgentEvent, getAgentRunPrompt } = await import("./agent-event-store");
const { createAgentRun } = await import("./agent-run-store");
const { extractCompactionPreservation } = await import("./compaction-preservation-extraction");

function makeTaskState(overrides?: Record<string, unknown>) {
  return {
    version: 1 as const,
    sessionId: "s1",
    runId: "r1",
    workspaceId: "w1",
    goalMessageId: "g1",
    classification: {
      taskType: "implementation",
      complexity: "simple",
      risk: "low",
      confidence: "high",
      reasons: [],
    },
    phase: "executing",
    verificationStatus: "not_required",
    criteria: [
      {
        criterionId: "crit-tests",
        source: "check" as const,
        status: "verified" as const,
        evidenceEventIds: [],
      },
      {
        criterionId: "crit-lint",
        source: "check" as const,
        status: "failed" as const,
        evidenceEventIds: [],
      },
    ],
    constraintRefs: [],
    openQuestionRefs: [],
    todoIds: [],
    hypothesisRefs: [],
    evidenceRefs: [],
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

/** Canned offline stream implementing the pi-ai StreamFn contract. */
function makeStreamFn(text: string, calls?: unknown[][]) {
  return (
    model: { api: string; provider: string; id: string },
    context: unknown,
    options: unknown,
  ) => {
    calls?.push([model, context, options]);
    const stream = createAssistantMessageEventStream();
    const message: AssistantMessage = {
      role: "assistant",
      api: model.api as never,
      provider: model.provider,
      model: model.id,
      content: [{ type: "text", text }],
      stopReason: "stop",
      usage: {
        input: 10,
        output: 5,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 15,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      timestamp: Date.now(),
    };
    queueMicrotask(() => {
      try {
        stream.push({
          type: "start",
          partial: { ...message, content: [{ type: "text", text: "" }] },
        });
        stream.push({
          type: "text_delta",
          contentIndex: 0,
          delta: text,
          partial: { ...message, content: [{ type: "text", text }] },
        });
        stream.push({ type: "done", reason: "stop", message });
      } catch {
        // stream may already be closed on abort
      }
    });
    return stream;
  };
}

describe("buildPreservationMarkdown", () => {
  it("renders all populated sections with deterministic structure", () => {
    const block = buildPreservationMarkdown({
      objective: "Migrar o projeto para Rust",
      taskState: makeTaskState() as never,
      decisions: ["usar sessões efêmeras — boundary tool_guard"],
      activeErrors: ["estratégia shell-write — hipótese h1 — permission denied"],
      evidence: ["tests passaram em abc123"],
      spillIds: ["spill-1", "spill-2"],
    });
    expect(block).toContain("Objetivo: Migrar o projeto para Rust");
    expect(block).toContain("### Critérios de aceitação");
    expect(block).toContain("[verificado] crit-tests");
    expect(block).toContain("[falhou] crit-lint");
    expect(block).toContain("### Decisões tomadas");
    expect(block).toContain("usar sessões efêmeras");
    expect(block).toContain("### Falhas recentes do run");
    expect(block).toContain("permission denied");
    expect(block).toContain("### Referências spill recuperáveis");
    expect(block).toContain("spill-1");
    expect(block).toContain("retrieve_spilled_tool_result");
    expect(block).not.toContain("retrieve_spill ");
  });

  it("renders revision and evidence references from the task state", () => {
    const block = buildPreservationMarkdown({
      taskState: makeTaskState({
        revision: "rev-abc123",
        evidenceRefs: [
          {
            eventId: "evt-77",
            kind: "check",
            status: "passed",
            criterionId: "crit-tests",
            revision: "rev-abc123",
          },
        ],
      }) as never,
    });
    expect(block).toContain("rev-abc123");
    expect(block).toContain("evt-77");
    expect(block).toContain("crit-tests");
  });

  it("never truncates acceptance criteria beyond 12 items", () => {
    const criteria = Array.from({ length: 20 }, (_, i) => ({
      criterionId: `crit-${i}`,
      source: "check" as const,
      status: "pending" as const,
      evidenceEventIds: [],
    }));
    const block = buildPreservationMarkdown({
      taskState: makeTaskState({ criteria }) as never,
    });
    for (let i = 0; i < 20; i++) {
      expect(block).toContain(`crit-${i}`);
    }
    expect(block).not.toContain("omitidos");
  });

  it("never truncates recoverable spill ids beyond 12 items", () => {
    const spillIds = Array.from({ length: 15 }, (_, i) => `spill-${i}`);
    const block = buildPreservationMarkdown({ spillIds });
    for (let i = 0; i < 15; i++) {
      expect(block).toContain(`spill-${i}`);
    }
  });

  it("never truncates decisions, errors or evidence beyond 12 items", () => {
    const many = Array.from({ length: 14 }, (_, i) => `item-${i}`);
    const block = buildPreservationMarkdown({
      decisions: many,
      activeErrors: many,
      evidence: many,
    });
    for (let i = 0; i < 14; i++) {
      expect((block.match(new RegExp(`item-${i}`, "g")) ?? []).length).toBeGreaterThanOrEqual(3);
    }
  });

  it("renders criterion descriptions and never clips long content", () => {
    const longSuffix = "x".repeat(400);
    const block = buildPreservationMarkdown({
      objective: `objetivo com sufixo longo ${longSuffix}`,
      taskState: makeTaskState({
        criteria: [
          {
            criterionId: "opaque:plan-criterion:0",
            source: "plan" as const,
            status: "pending" as const,
            evidenceEventIds: [],
          },
        ],
      }) as never,
      criterionDescriptions: {
        "opaque:plan-criterion:0": `descrição durável do critério ${longSuffix}`,
      },
      decisions: [`decisão longa ${longSuffix}`],
    });
    expect(block).toContain("descrição durável do critério");
    expect(block).toContain(longSuffix);
    expect(block).not.toContain("…");
  });

  it("renders nothing when input is empty", () => {
    expect(buildPreservationMarkdown({})).toBe("");
    expect(appendPreservationToSummary("native", {})).toBe("native");
  });

  it("appends the block after the native summary without altering it", () => {
    const combined = appendPreservationToSummary("NATIVE-SUMMARY-EXACT", {
      spillIds: ["spill-9"],
    });
    expect(combined.startsWith("NATIVE-SUMMARY-EXACT")).toBe(true);
    expect(combined).toContain("spill-9");
  });
});

describe("session_before_compact preservation handler (real compact, controlled stream)", () => {
  const observer = HarnessObserver.getInstance();

  beforeEach(() => {
    resetFeatureFlagOverrides();
  });

  afterEach(() => {
    resetFeatureFlagOverrides();
  });

  function setupExtension(scopeOverrides?: {
    preservation?: () => object | undefined;
    sessionId?: string;
    streamText?: string;
    streamCalls?: unknown[][];
    omitStream?: boolean;
  }) {
    const handlers = new Map<string, (event: never, ctx: never) => unknown>();
    const pi = {
      on: (event: string, handler: (event: never, ctx: never) => unknown) => {
        handlers.set(event, handler);
      },
    };
    const observerSessionToken = observer.beginSession(scopeOverrides?.sessionId ?? "s1");
    const scope: Record<string, unknown> = {
      sessionId: scopeOverrides?.sessionId ?? "s1",
      runId: "r1",
      observerSessionToken,
      ...(scopeOverrides?.preservation ? { preservation: scopeOverrides.preservation } : {}),
      ...(scopeOverrides?.omitStream
        ? {}
        : {
            streamFn: () =>
              makeStreamFn(
                scopeOverrides?.streamText ?? "NATIVE-LLM-SUMMARY",
                scopeOverrides?.streamCalls,
              ),
            thinkingLevel: () => "medium",
          }),
    };
    createModusCompactionExtension(() => scope as never)(pi as never);
    return { handlers };
  }

  function makeCtx(authEnv?: Record<string, string>) {
    const model = { id: "claude-sonnet-4-5", contextWindow: 200_000, provider: "anthropic" };
    return {
      model,
      signal: undefined,
      modelRegistry: {
        getApiKeyAndHeaders: vi.fn(async () => ({
          ok: true,
          apiKey: "k",
          headers: {},
          ...(authEnv ? { env: authEnv } : {}),
        })),
      },
    };
  }

  function makeEvent() {
    return {
      type: "session_before_compact" as const,
      preparation: {
        firstKeptEntryId: "entry-4",
        tokensBefore: 42_000,
        isSplitTurn: false,
        fileOps: { read: [], written: [], edited: [] },
        settings: { enabled: true, reserveTokens: 16_384, keepRecentTokens: 20_000 },
        messagesToSummarize: [
          {
            role: "user" as const,
            content: [{ type: "text" as const, text: "turn one" }],
            timestamp: Date.now(),
          },
        ],
        turnPrefixMessages: [],
      },
      branchEntries: [],
      customInstructions: undefined,
      reason: "threshold" as const,
      willRetry: false,
      signal: new AbortController().signal,
    };
  }

  it("returns real native summary plus structured preservation block", async () => {
    setFeatureFlagOverrides({ MODUS_COMPACTION_PRUNING: true });
    const streamCalls: unknown[][] = [];
    const { handlers } = setupExtension({
      streamCalls,
      preservation: () => ({
        taskState: makeTaskState(),
        decisions: ["decisão A"],
        spillIds: ["spill-1"],
      }),
    });
    const handler = handlers.get("session_before_compact");
    expect(handler).toBeDefined();
    const result = (await handler?.(makeEvent() as never, makeCtx() as never)) as {
      compaction: {
        summary: string;
        firstKeptEntryId: string;
        tokensBefore: number;
        details: Record<string, unknown>;
      };
    };

    // The summary text really came through pi-ai streaming machinery.
    expect(result.compaction.summary.startsWith("NATIVE-LLM-SUMMARY")).toBe(true);
    expect(result.compaction.summary).toContain("### Critérios de aceitação");
    expect(result.compaction.summary).toContain("decisão A");
    expect(result.compaction.summary).toContain("spill-1");
    expect(result.compaction.firstKeptEntryId).toBe("entry-4");
    expect(result.compaction.tokensBefore).toBe(42_000);
    expect(result.compaction.details.modusPreservation).toBe(true);
    // The stream function was actually invoked for the summarization call.
    expect(streamCalls.length).toBe(1);
  });

  it("fails open when stream function or thinking level is unavailable", async () => {
    setFeatureFlagOverrides({ MODUS_COMPACTION_PRUNING: true });
    const { handlers } = setupExtension({
      omitStream: true,
      preservation: () => ({ spillIds: ["spill-1"] }),
    });
    const handler = handlers.get("session_before_compact");
    expect(await handler?.(makeEvent() as never, makeCtx() as never)).toBeUndefined();
  });

  it("fails open to native compaction when the flag is disabled", async () => {
    const { handlers } = setupExtension({
      preservation: () => ({ spillIds: ["spill-1"] }),
    });
    const handler = handlers.get("session_before_compact");
    expect(await handler?.(makeEvent() as never, makeCtx() as never)).toBeUndefined();
  });

  it("fails open when no preservation content is available", async () => {
    setFeatureFlagOverrides({ MODUS_COMPACTION_PRUNING: true });
    const { handlers } = setupExtension({ preservation: () => undefined });
    const handler = handlers.get("session_before_compact");
    expect(await handler?.(makeEvent() as never, makeCtx() as never)).toBeUndefined();
  });

  it("fails open when the observer session is stale", async () => {
    setFeatureFlagOverrides({ MODUS_COMPACTION_PRUNING: true });
    const { handlers } = setupExtension({
      preservation: () => ({ spillIds: ["spill-1"] }),
    });
    observer.releaseSession("s1");
    const handler = handlers.get("session_before_compact");
    expect(await handler?.(makeEvent() as never, makeCtx() as never)).toBeUndefined();
  });

  it("fails open when the summarization stream errors", async () => {
    setFeatureFlagOverrides({ MODUS_COMPACTION_PRUNING: true });
    const handlers = new Map<string, (event: never, ctx: never) => unknown>();
    const pi = {
      on: (event: string, handler: (event: never, ctx: never) => unknown) => {
        handlers.set(event, handler);
      },
    };
    const token = observer.beginSession("s1");
    createModusCompactionExtension(
      () =>
        ({
          sessionId: "s1",
          runId: "r1",
          observerSessionToken: token,
          preservation: () => ({ spillIds: ["spill-1"] }),
          streamFn: () => {
            throw new Error("model unavailable");
          },
          thinkingLevel: () => "medium",
        }) as never,
    )(pi as never);
    const handler = handlers.get("session_before_compact");
    expect(await handler?.(makeEvent() as never, makeCtx() as never)).toBeUndefined();
  });
});

function insertSession(sessionId: string, workspaceId: string) {
  const now = new Date().toISOString();
  const db = getDatabase();
  db.prepare(
    `insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at)
     values (?, ?, ?, ?, ?, ?)`,
  ).run(workspaceId, `root-${sessionId}`, "repo", 1, now, now);
  db.prepare(
    `insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, ?)`,
  ).run(sessionId, workspaceId, "session", "cwd", "idle", now, now);
}

function insertRun(sessionId: string, _runId: string, prompt: string): string {
  return createAgentRun({ sessionId, prompt }).id;
}

describe("extraction durability and scoping", () => {
  beforeEach(() => {
    resetFeatureFlagOverrides();
  });

  afterEach(() => {
    resetFeatureFlagOverrides();
  });

  it("resolves the objective from the durable agent_runs prompt", () => {
    const sessionId = `xs-${crypto.randomUUID()}`;
    const runId = `xr-${crypto.randomUUID()}`;
    insertSession(sessionId, `xw-${sessionId}`);
    const realRunId = insertRun(sessionId, runId, "OBJETIVO DURÁVEL DA RUN");
    expect(getAgentRunPrompt(realRunId)).toBe("OBJETIVO DURÁVEL DA RUN");
    const extracted = extractCompactionPreservation({ sessionId, runId: realRunId });
    expect(extracted?.objective).toBe("OBJETIVO DURÁVEL DA RUN");
  });

  it("scopes decisions and failures to the current run only", () => {
    const sessionId = `xs-${crypto.randomUUID()}`;
    const runA = `xr-a-${crypto.randomUUID()}`;
    const runB = `xr-b-${crypto.randomUUID()}`;
    insertSession(sessionId, `xw-${sessionId}`);
    const realRunA = insertRun(sessionId, runA, "run A prompt");
    const realRunB = insertRun(sessionId, runB, "run B prompt");
    recordAgentEvent({
      type: "harness.decision",
      sessionId,
      runId: realRunA,
      decision: { action: "decisão da run A" },
      boundary: "tool_guard",
    } as never);
    recordAgentEvent({
      type: "harness.decision",
      sessionId,
      runId: realRunB,
      decision: { action: "decisão da run B" },
      boundary: "tool_guard",
    } as never);

    const extractedA = extractCompactionPreservation({ sessionId, runId: realRunA });
    expect(extractedA?.decisions?.join(" ")).toContain("decisão da run A");
    expect(extractedA?.decisions?.join(" ") ?? "").not.toContain("decisão da run B");
  });

  it("preserves failure reasonCode, revision and evidence refs, populating evidence", () => {
    const sessionId = `xs-${crypto.randomUUID()}`;
    const runId = `xr-${crypto.randomUUID()}`;
    insertSession(sessionId, `xw-${sessionId}`);
    const realRunIdF = insertRun(sessionId, runId, "prompt");
    recordAgentEvent({
      type: "harness.failure",
      sessionId,
      runId: realRunIdF,
      attempt: {
        strategyCode: "shell-write",
        hypothesisCode: "h1",
        reasonCode: "permission-denied",
        revision: "rev-999",
        reason: "write blocked",
        evidenceEventIds: ["evt-a", "evt-b"],
      },
    } as never);

    const extracted = extractCompactionPreservation({ sessionId, runId: realRunIdF });
    const errors = extracted?.activeErrors?.join(" ") ?? "";
    expect(errors).toContain("shell-write");
    expect(errors).toContain("permission-denied");
    expect(errors).toContain("rev-999");
    expect(errors).toContain("evt-a");
    expect(extracted?.evidence?.join(" ") ?? "").toContain("evt-a");
    expect(extracted?.evidence?.join(" ") ?? "").toContain("evt-b");
  });

  it("resolves plan criterion descriptions with fingerprint validation through durable extraction", async () => {
    const { taskPlanFingerprint } = await import("./harness/task-state");
    const sessionId = `xs-${crypto.randomUUID()}`;
    const workspaceId = `xw-${sessionId}`;
    insertSession(sessionId, workspaceId);
    const longText = `critério de aceitação com texto extenso ${"y".repeat(400)}`;
    const plan = {
      id: `plan${crypto.randomUUID().replace(/-/g, "")}`,
      hash: "hash-1",
      spec: {
        requirements: [],
        acceptanceCriteria: [
          {
            id: "ac0",
            requirementId: "r0",
            description: longText,
            todoIds: [],
            requiredCheckKinds: [],
          },
        ],
        assumptions: [],
        openQuestions: [],
      },
      todos: [],
    };
    const runId = insertRun(sessionId, "ignored", "prompt");
    recordAgentEvent({ type: "plan.updated", sessionId, plan } as never);

    const fingerprint = taskPlanFingerprint(plan as never);
    const now = new Date().toISOString();
    const state = {
      version: 1,
      sessionId,
      runId,
      workspaceId,
      goalMessageId: "g1",
      planId: plan.id,
      planFingerprint: fingerprint,
      classification: {
        taskType: "implementation",
        complexity: "simple",
        risk: "low",
        confidence: "high",
        reasons: [],
      },
      phase: "executing",
      verificationStatus: "not_required",
      criteria: [
        {
          criterionId: "opaque:plan-criterion:0",
          source: "plan",
          status: "pending",
          evidenceEventIds: [],
        },
      ],
      constraintRefs: [],
      openQuestionRefs: [],
      todoIds: [],
      hypothesisRefs: [],
      evidenceRefs: [],
      updatedAt: now,
    };
    recordAgentEvent({ type: "harness.task_state", sessionId, runId, state } as never);

    const extracted = extractCompactionPreservation({ sessionId, runId, workspaceId });
    expect(extracted?.criterionDescriptions?.["opaque:plan-criterion:0"]).toBe(longText);

    const rendered = buildPreservationMarkdown(extracted ?? {});
    expect(rendered).toContain(longText);

    // A fingerprint mismatch must NOT resolve descriptions.
    recordAgentEvent({
      type: "harness.task_state",
      sessionId,
      runId,
      state: { ...state, planFingerprint: "0".repeat(64), updatedAt: new Date().toISOString() },
    } as never);
    const mismatched = extractCompactionPreservation({ sessionId, runId, workspaceId });
    expect(mismatched?.criterionDescriptions?.["opaque:plan-criterion:0"]).toBeUndefined();

    // Absent fingerprint must also refuse resolution (no verifiable provenance).
    const stateNoFp = { ...state, updatedAt: new Date().toISOString() } as Record<string, unknown>;
    delete stateNoFp.planFingerprint;
    recordAgentEvent({
      type: "harness.task_state",
      sessionId,
      runId,
      state: stateNoFp,
    } as never);
    const absent = extractCompactionPreservation({ sessionId, runId, workspaceId });
    expect(absent?.criterionDescriptions?.["opaque:plan-criterion:0"]).toBeUndefined();
  });

  it("omits spill references when the retrieval flag is off and includes them when on", async () => {
    const { ToolResultStorage } = await import("./harness/tools/tool-result-storage");
    const sessionId = `xs-${crypto.randomUUID()}`;
    const runId = `xr-${crypto.randomUUID()}`;
    const workspaceId = `xw-${sessionId}`;
    insertSession(sessionId, workspaceId);
    const realRunIdS = insertRun(sessionId, runId, "prompt");

    const storage = ToolResultStorage.getInstance();
    const spilled = storage.spillResult({
      sessionId,
      workspaceId,
      runId: realRunIdS,
      toolName: "bash",
      content: "x".repeat(100),
      spillReason: "byte_limit_exceeded",
    } as never);
    const spillId = spilled.id;

    setFeatureFlagOverrides({ MODUS_TOOL_RESULT_SPILL: false });
    const offExtraction = extractCompactionPreservation({
      sessionId,
      runId: realRunIdS,
      workspaceId,
    });
    expect(offExtraction?.spillIds ?? []).not.toContain(spillId);

    setFeatureFlagOverrides({ MODUS_TOOL_RESULT_SPILL: true });
    const onExtraction = extractCompactionPreservation({
      sessionId,
      runId: realRunIdS,
      workspaceId,
    });
    expect(onExtraction?.spillIds ?? []).toContain(spillId);
  });
});

describe("SDK-path integration: real AgentSession compaction orchestration and file-backed restart", () => {
  beforeEach(() => {
    resetFeatureFlagOverrides();
  });

  afterEach(() => {
    resetFeatureFlagOverrides();
  });

  it("persists the structured block through real compaction and survives a file-backed restart", async () => {
    setFeatureFlagOverrides({
      MODUS_COMPACTION_PRUNING: true,
      MODUS_TOOL_RESULT_SPILL: true,
    });

    // Seed durable harness state for the session/run the extraction will read.
    const sessionId = `sdk-${crypto.randomUUID()}`;
    const runId = `run-${crypto.randomUUID()}`;
    const workspaceId = `ws-${sessionId}`;
    insertSession(sessionId, workspaceId);
    const sdkRunId = insertRun(sessionId, runId, "OBJETIVO SDK REAL");
    const longCriterion = `critério durável extenso ${"z".repeat(400)}`;
    const plan = {
      id: `plan${crypto.randomUUID().replace(/-/g, "")}`,
      hash: "hash-sdk",
      spec: {
        requirements: [],
        acceptanceCriteria: [
          {
            id: "ac0",
            requirementId: "r0",
            description: longCriterion,
            todoIds: [],
            requiredCheckKinds: [],
          },
        ],
        assumptions: [],
        openQuestions: [],
      },
      todos: [],
    };
    recordAgentEvent({ type: "plan.updated", sessionId, plan } as never);
    const { taskPlanFingerprint } = await import("./harness/task-state");
    const taskState = makeTaskState({
      sessionId,
      runId: sdkRunId,
      workspaceId,
      revision: "rev-sdk-1",
      planId: plan.id,
      planFingerprint: taskPlanFingerprint(plan as never),
      criteria: [
        {
          criterionId: "opaque:plan-criterion:0",
          source: "plan",
          status: "pending",
          evidenceEventIds: [],
        },
      ],
      evidenceRefs: [
        {
          eventId: "evt-sdk-1",
          kind: "check",
          status: "passed",
          criterionId: "opaque:plan-criterion:0",
        },
      ],
    });
    recordAgentEvent({
      type: "harness.task_state",
      sessionId,
      runId: sdkRunId,
      state: { ...taskState, updatedAt: new Date().toISOString() },
    } as never);
    recordAgentEvent({
      type: "harness.decision",
      sessionId,
      runId: sdkRunId,
      decision: { action: "decisão sdk" },
      boundary: "tool_guard",
    } as never);

    const observer = HarnessObserver.getInstance();
    const observerSessionToken = observer.beginSession(sessionId);

    const tmp = mkdtempSync(join(tmpdir(), "x1-sdk-"));
    try {
      // File-backed session: create, compact, close; then reopen from disk.
      const sessionDir = join(tmp, "sessions");
      const cwd = tmp;

      const offlineModelDef = {
        id: "offline-model",
        provider: "mock",
        api: "openai-completions",
        baseUrl: "http://offline.invalid",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 100_000,
        maxTokens: 1000,
      };
      const buildSession = async (manager: SessionManager) => {
        const settingsManager = SettingsManager.inMemory({
          compaction: { keepRecentTokens: 10 },
        } as never);
        const { AuthStorage, ModelRegistry } = await import("@earendil-works/pi-coding-agent");
        const authStorage = AuthStorage.inMemory({
          mock: { type: "api_key", key: "offline-test-only" },
        });
        const modelRegistry = ModelRegistry.inMemory(authStorage);
        const scope = {
          sessionId,
          runId: sdkRunId,
          observerSessionToken,
          streamFn: undefined as unknown,
          thinkingLevel: undefined as unknown,
          preservation: () =>
            extractCompactionPreservation({ sessionId, runId: sdkRunId, workspaceId }),
        };
        const resourceLoader = new DefaultResourceLoader({
          cwd,
          agentDir: cwd,
          settingsManager,
          extensionFactories: [createModusCompactionExtension(() => scope as never)],
        });
        await resourceLoader.reload();
        const { session } = await createAgentSession({
          cwd,
          sessionManager: manager,
          settingsManager,
          resourceLoader,
          authStorage,
          modelRegistry,
          model: offlineModelDef as never,
        });
        // Native fidelity wiring identical to production: the session's own
        // stream function and thinking level feed the compaction LLM call.
        scope.streamFn = () => session.agent.streamFn;
        scope.thinkingLevel = () => session.thinkingLevel;
        return session;
      };

      const manager1 = SessionManager.create(cwd, sessionDir);
      const session = await buildSession(manager1);

      // Drive the whole LLM surface offline: custom provider with streamSimple.
      session.agent.streamFn = makeStreamFn("NATIVE-REAL-SUMMARY") as never;
      expect(session.thinkingLevel).toBeDefined();

      // Multi-turn through the real prompt path: the agent loop consumes the
      // offline stream and persists real user/assistant history entries.
      expect(session.model?.id).toBe("offline-model");
      await session.prompt("turn one: implement the feature");
      await session.prompt("turn two: continue the implementation");
      await session.prompt("turn three: finish and verify");

      // Real orchestration: AgentSession.compact() emits session_before_compact,
      // consumes our hook result and persists it through the real session manager.
      let compactionResult: Awaited<ReturnType<typeof session.compact>> | undefined;
      let orchestrationError: unknown;
      try {
        compactionResult = await session.compact();
      } catch (error) {
        orchestrationError = error;
      }

      if (orchestrationError) {
        // The SDK may refuse compaction when history is too short; in that
        // case drive the hook through the runner with a real preparation.
        throw orchestrationError;
      }
      expect(compactionResult).toBeDefined();
      expect(compactionResult?.summary).toContain("NATIVE-REAL-SUMMARY");
      expect(compactionResult?.summary).toContain("OBJETIVO SDK REAL");
      expect(compactionResult?.summary).toContain("### Critérios de aceitação");
      expect(compactionResult?.summary).toContain("critério durável extenso");
      expect(compactionResult?.summary).toContain("z".repeat(400));
      expect(compactionResult?.summary).toContain("decisão sdk");
      expect(compactionResult?.summary).toContain("rev-sdk-1");
      expect(compactionResult?.summary).toContain("evt-sdk-1");

      // Restart: abandon both the session and its manager, recreate the
      // manager from the same file and confirm the persisted structured block.
      const sessionFile = manager1.getSessionFile?.() as string | undefined;
      expect(typeof sessionFile).toBe("string");

      const manager2 = SessionManager.open(sessionFile as string, sessionDir, cwd);
      const entries = manager2.getEntries?.() as Array<{ type: string; summary?: string }>;
      const compactionEntries = entries.filter((entry) => entry.type === "compaction");
      expect(compactionEntries.length).toBeGreaterThan(0);
      const persistedSummary = compactionEntries.at(-1)?.summary ?? "";
      expect(persistedSummary).toContain("OBJETIVO SDK REAL");
      expect(persistedSummary).toContain("critério durável extenso");
      expect(persistedSummary).toContain("z".repeat(400));
      expect(persistedSummary).toContain("decisão sdk");

      // Durable extraction still resolves after restart (same stores).
      const reextracted = extractCompactionPreservation({
        sessionId,
        runId: sdkRunId,
        workspaceId,
      });
      expect(reextracted?.objective).toBe("OBJETIVO SDK REAL");
      expect(reextracted?.taskState?.revision).toBe("rev-sdk-1");
    } finally {
      observer.releaseSession(sessionId);
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 60_000);
});
