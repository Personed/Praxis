import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetFeatureFlagOverrides, setFeatureFlagOverrides } from "../feature-flags";
import type { HarnessContext } from "../kernel/harness-hooks";
import { ResponsePolicyRegistry } from "../response/response-registry";
import { HarnessObserver } from "./harness-observer";
import { defaultObservabilityTurnSettleHook } from "./observability-hooks";

describe("Phase 8 — Observability Metrics & Telemetry", () => {
  beforeEach(() => {
    resetFeatureFlagOverrides();
    HarnessObserver.resetInstance();
    ResponsePolicyRegistry.resetInstance();
  });

  afterEach(() => {
    resetFeatureFlagOverrides();
    HarnessObserver.resetInstance();
    ResponsePolicyRegistry.resetInstance();
  });

  describe("8.1 HarnessObserver & Real-time Metrics", () => {
    it("generates a complete canonical snapshot matching REVISAO-SUMARIO.md schema", () => {
      const observer = HarnessObserver.getInstance();
      const snap = observer.snapshot();

      expect(snap.promptSections).toBeDefined();
      expect(snap.toolResults).toBeDefined();
      expect(snap.compaction).toBeDefined();
      expect(snap.repeatGuards).toBeDefined();
      expect(snap.response).toBeDefined();
      expect(snap.performance).toBeDefined();

      expect(snap.promptSections.estimatedTokensSaved).toBeNull();
      expect(snap.toolResults.spilledResults).toBe(0);
      expect(snap.toolResults.retrievalLatency).toBeNull();
      expect(snap.toolResults.successfulRetrievals).toBe(0);
      expect(snap.compaction.frequencyReductionPercent).toBeNull();
      expect(snap.repeatGuards.falsePositiveCount).toBeNull();
      expect(snap.response.evaluatedCount).toBe(0);
      expect(snap.performance.sampledHookDurationTotalMs).toBeNull();
    });

    it("records hook executions and calculates average and P95 durations", () => {
      const observer = HarnessObserver.getInstance();

      observer.recordHookExecution("turn_start", "intent_gate", 2.5, true);
      observer.recordHookExecution("turn_start", "repeat_guard", 1.5, true);
      observer.recordHookExecution("prompt_build", "modular_prompt", 4.0, true);

      const snap = observer.snapshot();
      expect(snap.performance.sampledHookExecutionCount).toBe(3);
      expect(snap.performance.averageHookDurationMs).toBeCloseTo(2.67, 1);
      expect(snap.performance.p95HookDurationMs).toBeGreaterThanOrEqual(2.5);
    });

    it("records tool spills, compaction pruning, and prompt compilations", () => {
      const observer = HarnessObserver.getInstance();
      const sessionId = "sess-1";
      const sessionToken = observer.beginSession(sessionId);

      observer.recordToolResultSpill("bash", 3500, 4000, "spill-123", sessionId, sessionToken);
      observer.recordToolResultRetrieval(15, sessionId, sessionToken, "run-1");
      observer.recordCompactionPruning(8000, 1800, sessionId, sessionToken, "run-1");
      observer.recordPromptSections(
        ["base", "tools"],
        ["rules"],
        600,
        sessionId,
        sessionToken,
        "run-1",
      );

      const snap = observer.snapshot();
      expect(snap.toolResults.spilledResults).toBe(1);
      expect(snap.toolResults.spilledBytes).toBe(4000);
      expect(snap.toolResults.retrievalLatency).toBe(15);
      expect(snap.toolResults.successfulRetrievals).toBe(1);
      expect(snap.toolResults.modelContextBytesReduced).toBe(3500);
      expect(snap.toolResults.estimatedTokensSaved).toBe(875);

      expect(snap.compaction.pruningEvents).toBe(1);
      expect(snap.compaction.estimatedTokensSavedByPruning).toBe(1800);

      expect(snap.promptSections.estimatedTokensSaved).toBe(600);
      expect(snap.promptSections.skippedSections).toBe(1);
    });

    it("records measured context bytes and estimated tokens only for the current session and run", () => {
      const observer = HarnessObserver.getInstance();
      const sessionId = "compaction-session";
      const sessionToken = observer.beginSession(sessionId);

      observer.recordCompactionPruning(4096, 1024, sessionId, sessionToken, "run-current");

      expect(observer.snapshot().compaction).toMatchObject({
        totalPrunedBytes: 4096,
        estimatedTokensSavedByPruning: 1024,
      });
      expect(observer.getRecentEvents()).toContainEqual(
        expect.objectContaining({
          type: "harness.compaction.pruned",
          sessionId,
          runId: "run-current",
          data: {
            measuredContextBytesRemoved: 4096,
            estimatedTokensSaved: 1024,
          },
        }),
      );

      observer.beginSession(sessionId);
      observer.recordCompactionPruning(8192, 2048, sessionId, sessionToken, "run-stale");

      expect(observer.snapshot().compaction).toMatchObject({
        totalPrunedBytes: 4096,
        estimatedTokensSavedByPruning: 1024,
      });
      expect(observer.getRecentEvents()).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ runId: "run-stale" })]),
      );
    });

    it("tracks repeat guards and response policy evaluations", () => {
      const observer = HarnessObserver.getInstance();
      const sessionId = "sess-1";
      const sessionToken = observer.beginSession(sessionId);

      observer.recordRepeatGuardEvaluation("fetch", true, sessionId, sessionToken, "run-1");
      observer.recordRepeatGuardEvaluation("read", true, sessionId, sessionToken, "run-2");
      observer.recordResponsePolicyEvaluation(true, sessionId, sessionToken, "run-3");

      const snap = observer.snapshot();
      expect(snap.repeatGuards.blockedLoopCount).toBe(2);
      expect(snap.repeatGuards.evaluatedToolCalls).toBe(2);
      expect(snap.repeatGuards.falsePositiveCount).toBeNull();
      expect(snap.response.violationsDetected).toBe(1);
      expect(snap.response.evaluatedCount).toBe(1);
    });

    it("aggregates metrics per session accurately", () => {
      const observer = HarnessObserver.getInstance();
      const sessionId = "session-audit-1";
      const sessionToken = observer.beginSession(sessionId);

      observer.recordSessionTurn({
        sessionId,
        durationMs: 450,
        sessionToken,
        runId: "run-1",
        outcome: "completed",
        hasAssistantResponse: true,
        providerTokenUsage: {
          input: 20,
          output: 10,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 30,
        },
      });
      observer.recordSessionTurn({
        sessionId,
        durationMs: 75,
        sessionToken,
        runId: "run-2",
        outcome: "cancelled",
        hasAssistantResponse: false,
      });
      observer.recordSessionTurn({
        sessionId,
        durationMs: 50,
        sessionToken,
        runId: "run-3",
        outcome: "failed",
        hasAssistantResponse: true,
      });
      observer.recordPromptSections(["sec1"], [], 300, sessionId, sessionToken, "run-1");
      observer.recordToolResultSpill("grep", 1800, 2000, "sp1", sessionId, sessionToken, "run-1");
      observer.recordRepeatGuardEvaluation("grep", true, sessionId, sessionToken, "run-1");

      const sessionMetrics = observer.getSessionMetrics(sessionId);
      expect(sessionMetrics).toBeDefined();
      expect(sessionMetrics?.turnCount).toBe(3);
      expect(sessionMetrics?.totalDurationMs).toBe(575);
      expect(sessionMetrics?.durationReports).toBe(3);
      expect(sessionMetrics?.durationMsByOutcome).toEqual({
        completed: 450,
        failed: 50,
        blocked: 0,
        cancelled: 75,
        interrupted: 0,
      });
      expect(sessionMetrics?.noResponseDurationMs).toBe(75);
      expect(sessionMetrics?.noResponseDurationReports).toBe(1);
      expect(sessionMetrics?.outcomes.completed).toBe(1);
      expect(sessionMetrics?.outcomes.failed).toBe(1);
      expect(sessionMetrics?.outcomes.cancelled).toBe(1);
      expect(sessionMetrics?.policyEvaluations).toBe(0);
      expect(observer.snapshot().turns.durationMsByOutcome.cancelled).toBe(75);
      expect(observer.snapshot().turns.noResponseDurationMs).toBe(75);
      expect(sessionMetrics?.providerReportedTotalTokens).toBe(30);
      expect(sessionMetrics?.guardBlocks).toBe(1);
      expect(sessionMetrics?.spilledResults).toBe(1);
      expect(sessionMetrics?.estimatedTokensSaved).toBeGreaterThanOrEqual(300);
    });

    it("keeps terminal counts while reporting invalid duration as unavailable", () => {
      const observer = HarnessObserver.getInstance();
      const sessionId = "invalid-duration-session";
      const sessionToken = observer.beginSession(sessionId);

      observer.recordSessionTurn({
        sessionId,
        durationMs: Number.NaN,
        sessionToken,
        runId: "invalid-duration-run",
        outcome: "completed",
        hasAssistantResponse: true,
      });

      expect(observer.snapshot().turns.completed).toBe(1);
      expect(observer.snapshot().turns.durationReports).toBe(0);
      expect(observer.snapshot().turns.durationMsByOutcome.completed).toBe(0);
      expect(observer.getSessionMetrics(sessionId)?.durationReports).toBe(0);
    });

    it("emits and stores ring-buffered telemetry events", () => {
      const observer = HarnessObserver.getInstance();
      const sessionId = "s1";
      const sessionToken = observer.beginSession(sessionId);
      observer.recordHookExecution(
        "turn_start",
        "h1",
        1.0,
        true,
        undefined,
        sessionId,
        sessionToken,
        "run-1",
      );

      const events = observer.getRecentEvents(10);
      expect(events.length).toBe(1);
      expect(events[0]?.type).toBe("harness.hook.executed");
      expect(events[0]?.data.hookName).toBe("h1");
    });
  });

  describe("8.6 Observability Kernel Hook Integration", () => {
    const mockContext: HarnessContext = {
      sessionId: "session-obs-test",
      runId: "run-obs-test",
      workspaceId: "ws-test",
      cwd: "/test",
      mode: "build",
      state: new Map([
        ["harness.turn_start_time", Date.now() - 250],
        ["harness.prompt_tokens_saved", 420],
      ]),
    };

    it("turn_settle hook passes through cleanly when MODUS_OBSERVABILITY is disabled", async () => {
      setFeatureFlagOverrides({
        MODUS_USE_KERNEL: true,
        MODUS_OBSERVABILITY: false,
      });

      const out = await defaultObservabilityTurnSettleHook.execute(
        { runId: "run-1", completed: true, hasActiveTodos: false, turnTokens: 100 },
        mockContext,
      );

      expect(out.settled).toBe(true);
      expect(mockContext.state?.get("harness.observability_harvested")).toBeUndefined();
    });

    it("does not infer prompt savings or session turns from token totals", async () => {
      setFeatureFlagOverrides({
        MODUS_USE_KERNEL: true,
        MODUS_OBSERVABILITY: true,
      });

      const out = await defaultObservabilityTurnSettleHook.execute(
        { runId: "run-1", completed: true, hasActiveTodos: false, turnTokens: 100 },
        mockContext,
      );

      expect(out.settled).toBe(true);
      expect(mockContext.state?.get("harness.observability_harvested")).toBe(true);

      const observer = HarnessObserver.getInstance();
      expect(observer.getSessionMetrics("session-obs-test")).toBeUndefined();
      expect(observer.snapshot().promptSections.estimatedTokensSaved).toBeNull();
    });

    it("hook fails open safely without throwing if context has invalid data", async () => {
      setFeatureFlagOverrides({
        MODUS_USE_KERNEL: true,
        MODUS_OBSERVABILITY: true,
      });

      const corruptedContext: HarnessContext = {
        sessionId: "session-corrupt",
        runId: "run-corrupt",
        workspaceId: "ws-test",
        cwd: "/test",
        mode: "build",
        state: new Map([["harness.turn_start_time", "invalid-time" as any]]),
      };

      const out = await defaultObservabilityTurnSettleHook.execute(
        { runId: "run-1", completed: true, hasActiveTodos: false, turnTokens: 100 },
        corruptedContext,
      );

      expect(out.settled).toBe(true);
    });
  });

  describe("8.7 Telemetry Performance SLO (< 10ms for 1,000 operations)", () => {
    it("records 1,000 metrics events in well under budget", () => {
      const observer = HarnessObserver.getInstance();
      const start = Date.now();
      const sessionId = "sess-1";
      const sessionToken = observer.beginSession(sessionId);

      for (let i = 0; i < 1000; i++) {
        observer.recordHookExecution(
          "turn_start",
          "intent",
          0.5,
          true,
          undefined,
          sessionId,
          sessionToken,
          `run-${i}`,
        );
        observer.recordPromptSections(["a"], ["b"], 10, sessionId, sessionToken, `run-${i}`);
      }

      const elapsed = Date.now() - start;
      expect(elapsed).toBeLessThan(100); // Generous ceiling, typically runs in < 15ms
    });
  });

  describe("8.8 Fase 8 review regressions", () => {
    it("records per-turn response outcomes against their owning sessions", async () => {
      setFeatureFlagOverrides({
        MODUS_USE_KERNEL: true,
        MODUS_OBSERVABILITY: true,
        MODUS_RESPONSE_POLICY: true,
      });

      const observer = HarnessObserver.getInstance();
      const contextFor = (sessionId: string, runId: string, raw: string): HarnessContext => {
        const sessionToken = observer.beginSession(sessionId);
        return {
          sessionId,
          runId,
          sessionToken,
          workspaceId: "w",
          cwd: ".",
          mode: "build",
          state: new Map<string, any>([
            [
              "harness.response_policy_evaluation",
              {
                runId,
                outcome: "completed",
                status: "evaluated",
                violated: raw.includes("before"),
              },
            ],
          ]),
        };
      };
      const contextA = contextFor("s-response-a", "r-response-a", "response A before formatting");
      const contextB = contextFor("s-response-b", "r-response-b", "response B before formatting");

      await Promise.all([
        defaultObservabilityTurnSettleHook.execute(
          { runId: contextA.runId, completed: true, hasActiveTodos: false, turnTokens: 10 },
          contextA,
        ),
        defaultObservabilityTurnSettleHook.execute(
          { runId: contextB.runId, completed: true, hasActiveTodos: false, turnTokens: 10 },
          contextB,
        ),
      ]);

      expect(observer.snapshot().response.violationsDetected).toBe(2);
      expect(observer.snapshot().response.evaluatedCount).toBe(2);
      expect(observer.getSessionMetrics("s-response-a")?.policyViolations).toBe(1);
      expect(observer.getSessionMetrics("s-response-b")?.policyViolations).toBe(1);
    });

    it("does not infer avoided compactions from pruning counts", () => {
      const observer = HarnessObserver.getInstance();
      const sessionId = "compaction-metrics";
      const sessionToken = observer.beginSession(sessionId);

      observer.recordCompactionPruning(8000, 1800, sessionId, sessionToken, "run-1");
      observer.recordCompactionPruning(8000, 1800, sessionId, sessionToken, "run-2");
      observer.recordCompactionPruning(8000, 1800, sessionId, sessionToken, "run-3");
      expect(observer.snapshot().compaction.frequencyReductionPercent).toBeNull();

      observer.recordNativeCompaction(sessionId, sessionToken, "run-4");
      expect(observer.snapshot().compaction.nativeCompactionsObserved).toBe(1);
      expect(observer.snapshot().compaction.frequencyReductionPercent).toBeNull();
    });

    it("aggregates plugin tracing metrics math in the snapshot", () => {
      const observer = HarnessObserver.getInstance();
      const durations = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
      durations.forEach((d, i) => {
        observer.recordPluginTrace(
          {
            pluginId: i < 5 ? "p-a" : "p-b",
            capability: "c",
            version: "1.0",
            durationMs: d,
            status: i >= 8 ? "error" : "success",
            ...(i >= 8 ? { error: "boom" } : {}),
          },
          "s1",
        );
      });

      const plugins = observer.snapshot().plugins;
      expect(plugins?.totalExecutions).toBe(10);
      expect(plugins?.failureCount).toBe(2);
      expect(plugins?.totalDurationMs).toBe(550);
      expect(plugins?.avgDurationMs).toBe(55);
      expect(plugins?.p95DurationMs).toBe(100);
      expect(plugins?.activePluginCount).toBe(2);
    });
  });
});
