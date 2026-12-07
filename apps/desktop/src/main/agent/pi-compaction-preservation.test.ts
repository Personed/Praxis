import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { beforeEach, describe, expect, it, vi } from "vitest";

const compactMock = vi.hoisted(() => vi.fn());

vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return { ...original, compact: compactMock };
});

import {
  appendPreservationToSummary,
  buildPreservationMarkdown,
} from "./harness/compaction/compaction-preservation";
import { resetFeatureFlagOverrides, setFeatureFlagOverrides } from "./harness/feature-flags";
import { HarnessObserver } from "./harness/observability/harness-observer";
import { createModusCompactionExtension } from "./pi-compaction-extension";

function makeTaskState() {
  return {
    version: 1 as const,
    sessionId: "s1",
    runId: "r1",
    workspaceId: "w1",
    goalMessageId: "g1",
    classification: { taskType: "build" },
    phase: "build",
    verificationStatus: "pending",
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
    expect(block).toContain("### Erros ativos");
    expect(block).toContain("permission denied");
    expect(block).toContain("### Referências spill recuperáveis");
    expect(block).toContain("spill-1");
    expect(block).toContain("retrieve_spill");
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

describe("session_before_compact preservation handler", () => {
  const observer = HarnessObserver.getInstance();

  beforeEach(() => {
    resetFeatureFlagOverrides();
    compactMock.mockReset();
  });

  function setupExtension(scopeOverrides?: {
    preservation?: () => object | undefined;
    sessionId?: string;
  }) {
    const handlers = new Map<string, (event: never, ctx: never) => unknown>();
    const pi = {
      on: (event: string, handler: (event: never, ctx: never) => unknown) => {
        handlers.set(event, handler);
      },
    };
    const observerSessionToken = observer.beginSession(scopeOverrides?.sessionId ?? "s1");
    const scope = {
      sessionId: scopeOverrides?.sessionId ?? "s1",
      runId: "r1",
      observerSessionToken,
      ...(scopeOverrides?.preservation
        ? {
            preservation: scopeOverrides.preservation as () =>
              | import("./harness/compaction/compaction-preservation").CompactionPreservationInput
              | undefined,
          }
        : {}),
    };
    createModusCompactionExtension(() => scope)(pi as never);
    return { handlers };
  }

  function makeCtx() {
    const model = { id: "claude-sonnet-4-5", contextWindow: 200_000, provider: "anthropic" };
    return {
      model,
      signal: undefined,
      modelRegistry: {
        getApiKeyAndHeaders: vi.fn(async () => ({ ok: true, apiKey: "k", headers: {} })),
      },
    };
  }

  function makeEvent() {
    return {
      type: "session_before_compact" as const,
      preparation: { firstKeptEntryId: "entry-4", tokensBefore: 42_000, messagesToSummarize: [] },
      branchEntries: [],
      customInstructions: undefined,
      reason: "threshold" as const,
      willRetry: false,
      signal: new AbortController().signal,
    };
  }

  it("returns native summary plus structured preservation block for a scoped session", async () => {
    setFeatureFlagOverrides({ MODUS_COMPACTION_PRUNING: true });
    compactMock.mockResolvedValue({
      summary: "NATIVE-LLM-SUMMARY",
      firstKeptEntryId: "entry-4",
      tokensBefore: 42_000,
      details: { readFiles: [], modifiedFiles: [] },
    });
    const { handlers } = setupExtension({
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

    expect(result.compaction.summary.startsWith("NATIVE-LLM-SUMMARY")).toBe(true);
    expect(result.compaction.summary).toContain("### Critérios de aceitação");
    expect(result.compaction.summary).toContain("decisão A");
    expect(result.compaction.summary).toContain("spill-1");
    expect(result.compaction.firstKeptEntryId).toBe("entry-4");
    expect(result.compaction.tokensBefore).toBe(42_000);
    expect(result.compaction.details.modusPreservation).toBe(true);
    // Native summarization ran with the same preparation — fidelity proof.
    expect(compactMock).toHaveBeenCalledTimes(1);
    expect(compactMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ firstKeptEntryId: "entry-4" }),
    );
  });

  it("fails open to native compaction when the flag is disabled", async () => {
    const { handlers } = setupExtension({
      preservation: () => ({ spillIds: ["spill-1"] }),
    });
    const handler = handlers.get("session_before_compact");
    const result = await handler?.(makeEvent() as never, makeCtx() as never);
    expect(result).toBeUndefined();
    expect(compactMock).not.toHaveBeenCalled();
  });

  it("fails open when no preservation content is available", async () => {
    setFeatureFlagOverrides({ MODUS_COMPACTION_PRUNING: true });
    const { handlers } = setupExtension({ preservation: () => undefined });
    const handler = handlers.get("session_before_compact");
    expect(await handler?.(makeEvent() as never, makeCtx() as never)).toBeUndefined();
    expect(compactMock).not.toHaveBeenCalled();
  });

  it("fails open when the observer session is stale", async () => {
    setFeatureFlagOverrides({ MODUS_COMPACTION_PRUNING: true });
    const { handlers } = setupExtension({
      preservation: () => ({ spillIds: ["spill-1"] }),
    });
    observer.releaseSession("s1");
    const handler = handlers.get("session_before_compact");
    expect(await handler?.(makeEvent() as never, makeCtx() as never)).toBeUndefined();
    expect(compactMock).not.toHaveBeenCalled();
  });

  it("fails open when the native summarization itself fails", async () => {
    setFeatureFlagOverrides({ MODUS_COMPACTION_PRUNING: true });
    compactMock.mockRejectedValue(new Error("model unavailable"));
    const { handlers } = setupExtension({
      preservation: () => ({ spillIds: ["spill-1"] }),
    });
    const handler = handlers.get("session_before_compact");
    expect(await handler?.(makeEvent() as never, makeCtx() as never)).toBeUndefined();
  });
});

describe("multi-turn compaction and restart survival through a real AgentSession", () => {
  beforeEach(() => {
    resetFeatureFlagOverrides();
    compactMock.mockReset();
  });

  it("preserves structured state accumulated over multiple turns and survives session reload", async () => {
    setFeatureFlagOverrides({ MODUS_COMPACTION_PRUNING: true });
    compactMock.mockResolvedValue({
      summary: "RESUMO-NARRATIVO-NATIVO multi-turn",
      firstKeptEntryId: "entry_kept",
      tokensBefore: 91_000,
      details: { readFiles: [], modifiedFiles: ["src/app.ts"] },
    });

    // The production extension factory, fed by a scope shaped like the
    // runtime's: state accumulated across several turns of work.
    const observer = HarnessObserver.getInstance();
    const observerSessionToken = observer.beginSession("s-multi");
    const scope = {
      sessionId: "s-multi",
      runId: "run-multi",
      observerSessionToken,
      preservation: () => ({
        taskState: {
          ...makeTaskState(),
          sessionId: "s-multi",
          runId: "run-multi",
        },
        decisions: [
          "turn 1: escolher abordagem incremental — boundary intent_gate",
          "turn 3: adiar migração de IPC — boundary plan_review",
        ],
        activeErrors: ["turn 2: estratégia shell-write — permission denied"],
        spillIds: ["spill-turn2-output", "spill-turn3-build-log"],
      }),
    };

    const sessionManager = SessionManager.inMemory();
    const settingsManager = SettingsManager.inMemory();
    const resourceLoader = new DefaultResourceLoader({
      cwd: process.cwd(),
      agentDir: process.cwd(),
      settingsManager,
      extensionFactories: [createModusCompactionExtension(() => scope as never)],
    });
    await resourceLoader.reload();

    const { session } = await createAgentSession({
      cwd: process.cwd(),
      sessionManager,
      settingsManager,
      resourceLoader,
    });

    const runner = (
      session as never as { _extensionRunner: { emit: (event: unknown) => Promise<never> } }
    )._extensionRunner;

    // Multi-turn preparation: several user/assistant turns in the summarize span.
    const turn = (role: string, text: string) => ({
      role,
      content: [{ type: "text", text }],
      timestamp: Date.now(),
    });
    const preparation = {
      messagesToSummarize: [
        turn("user", "migre o componente para Rust"),
        turn("assistant", "vou começar pelo módulo de terminal"),
        turn("user", "o build falhou com permission denied"),
        turn("assistant", "ajustei a estratégia de escrita"),
        turn("user", "agora rode os testes"),
      ],
      turnPrefixMessages: [],
      previousSummary: undefined,
      fileOps: [],
      tokensBefore: 91_000,
      firstKeptEntryId: "entry_kept",
      settings: settingsManager.getCompactionSettings(),
    };

    const result = (await runner.emit({
      type: "session_before_compact",
      preparation,
      branchEntries: [],
      reason: "threshold",
      willRetry: false,
      signal: new AbortController().signal,
    })) as {
      compaction: { summary: string; firstKeptEntryId: string; tokensBefore: number };
    };

    // The real runner routed the event to the production handler, and the
    // result carries native narrative plus every structured section.
    expect(result.compaction.summary.startsWith("RESUMO-NARRATIVO-NATIVO multi-turn")).toBe(true);
    expect(result.compaction.summary).toContain("### Critérios de aceitação");
    expect(result.compaction.summary).toContain("turn 1: escolher abordagem incremental");
    expect(result.compaction.summary).toContain("turn 3: adiar migração de IPC");
    expect(result.compaction.summary).toContain("permission denied");
    expect(result.compaction.summary).toContain("spill-turn2-output");
    expect(result.compaction.summary).toContain("spill-turn3-build-log");

    // Persist exactly like production does after a successful compaction.
    sessionManager.appendCompaction(
      result.compaction.summary,
      result.compaction.firstKeptEntryId,
      result.compaction.tokensBefore,
      undefined,
      true,
    );

    // RESTART: a new AgentSession over the same session store — the reloaded
    // context must still carry the structured preservation block.
    const resourceLoader2 = new DefaultResourceLoader({
      cwd: process.cwd(),
      agentDir: process.cwd(),
      settingsManager,
      extensionFactories: [],
    });
    await resourceLoader2.reload();
    const { session: resumed } = await createAgentSession({
      cwd: process.cwd(),
      sessionManager,
      settingsManager,
      resourceLoader: resourceLoader2,
    });

    const entries = resumed.sessionManager.getEntries();
    const compactionEntry = entries.find((entry) => entry.type === "compaction") as
      | { summary?: string }
      | undefined;
    expect(compactionEntry).toBeDefined();
    expect(compactionEntry?.summary).toContain("### Critérios de aceitação");
    expect(compactionEntry?.summary).toContain("spill-turn3-build-log");
    expect(compactionEntry?.summary).toContain("Estado estruturado preservado");

    observer.releaseSession("s-multi");
  });
});

describe("extractCompactionPreservation", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("assembles task state, decisions, failures and spill ids from durable stores", async () => {
    vi.doMock("./agent-event-store", () => ({
      getLatestHarnessTaskState: vi.fn(() => makeTaskState()),
      getSessionHarnessCompactionSignals: vi.fn(() => [
        {
          type: "harness.decision",
          createdAt: "t1",
          payload: {
            decision: { action: "spawn specialist", rationale: "gap detectado" },
            boundary: "intent_gate",
          },
        },
        {
          type: "harness.failure",
          createdAt: "t2",
          payload: {
            attempt: { strategyCode: "shell-write", hypothesisCode: "h1", reason: "denied" },
          },
        },
      ]),
    }));
    vi.doMock("./harness/tools/tool-result-storage", () => ({
      ToolResultStorage: {
        getInstance: () => ({
          listSpills: () => [{ id: "spill-a" }, { id: "spill-b" }],
        }),
      },
    }));
    const { extractCompactionPreservation } = await import("./compaction-preservation-extraction");
    const result = extractCompactionPreservation({
      sessionId: "s1",
      runId: "r1",
      workspaceId: "w1",
    });
    expect(result?.taskState).toBeDefined();
    expect(result?.decisions?.[0]).toContain("spawn specialist");
    expect(result?.decisions?.[0]).toContain("intent_gate");
    expect(result?.activeErrors?.[0]).toContain("shell-write");
    expect(result?.activeErrors?.[0]).toContain("denied");
    expect(result?.spillIds).toEqual(["spill-a", "spill-b"]);
    vi.doUnmock("./agent-event-store");
    vi.doUnmock("./harness/tools/tool-result-storage");
  });

  it("returns undefined when every source is empty", async () => {
    vi.doMock("./agent-event-store", () => ({
      getLatestHarnessTaskState: vi.fn(() => undefined),
      getSessionHarnessCompactionSignals: vi.fn(() => []),
    }));
    vi.doMock("./harness/tools/tool-result-storage", () => ({
      ToolResultStorage: { getInstance: () => ({ listSpills: () => [] }) },
    }));
    const { extractCompactionPreservation } = await import("./compaction-preservation-extraction");
    expect(
      extractCompactionPreservation({ sessionId: "s1", runId: "r1", workspaceId: "w1" }),
    ).toBeUndefined();
    vi.doUnmock("./agent-event-store");
    vi.doUnmock("./harness/tools/tool-result-storage");
  });

  it("degrades per-source when a store throws", async () => {
    vi.doMock("./agent-event-store", () => ({
      getLatestHarnessTaskState: vi.fn(() => {
        throw new Error("db down");
      }),
      getSessionHarnessCompactionSignals: vi.fn(() => {
        throw new Error("db down");
      }),
    }));
    vi.doMock("./harness/tools/tool-result-storage", () => ({
      ToolResultStorage: { getInstance: () => ({ listSpills: () => [{ id: "spill-z" }] }) },
    }));
    const { extractCompactionPreservation } = await import("./compaction-preservation-extraction");
    const result = extractCompactionPreservation({
      sessionId: "s1",
      runId: "r1",
      workspaceId: "w1",
    });
    expect(result?.spillIds).toEqual(["spill-z"]);
    expect(result?.taskState).toBeUndefined();
    vi.doUnmock("./agent-event-store");
    vi.doUnmock("./harness/tools/tool-result-storage");
  });
});
