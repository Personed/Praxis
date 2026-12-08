import { createHash } from "node:crypto";
import {
  type AgentSessionEvent,
  estimateTokens as estimatePiMessageTokens,
} from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import activeToolFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/active-tool-resolution.json";
import assistantOutputFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/assistant-output.json";
import compactionPreservationFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/compaction-preservation.json";
import compactionPrunerFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/compaction-pruner.json";
import contextEngineFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/context-engine.json";
import conversationSuggestionsFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/conversation-suggestions.json";
import deliveryCompletionFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/delivery-completion.json";
import intentTurnFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/intent-turn.json";
import orphanFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/orphan-reconciliation.json";
import normalizerFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/pi-event-normalizer.json";
import planBuildAdmissionFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/plan-build-admission.json";
import planBuildFinalizationFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/plan-build-finalization.json";
import planEvidenceFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/plan-evidence.json";
import projectMemoryHintsFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/project-memory-hints.json";
import promptQueueFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/prompt-queue.json";
import qaAbortedProjectionFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/qa-aborted-projection.json";
import qaOutputMetadataFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/qa-output-metadata.json";
import qaReadonlyInspectionFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/qa-readonly-inspection.json";
import qaRevisionBindingFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/qa-revision-binding.json";
import qaScopeFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/qa-scope.json";
import repeatGuardsFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/repeat-guards.json";
import requiredChecksFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/required-checks.json";
import reverseRuntimeContractFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/reverse-runtime-contract.json";
import ruleScopingFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/rule-scoping.json";
import runCancellationFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/run-cancellation.json";
import runFinalizationFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/run-finalization.json";
import runtimeLifecycleSupportFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/runtime-lifecycle-support.json";
import runtimeSessionSupportFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/runtime-session-support.json";
import runtimeSupportFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/runtime-support.json";
import shellCommandFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/shell-command.json";
import streamProjectionFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/stream-event-projection.json";
import subagentPromptFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/subagent-prompt.json";
import taskStateFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/task-state.json";
import textProjectionFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/text-projection.json";
import toolFilterFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/tool-filter.json";
import toolRegistryFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/tool-registry.json";
import toolResultSpillFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/tool-result-spill.json";
import trustedPackageScriptsFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/trusted-package-scripts.json";
import turnActivityFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/turn-activity.json";
import turnBoundaryFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/turn-boundary.json";
import turnContinuationFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/turn-continuation.json";
import turnLaneFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/turn-lane.json";
import turnModelFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/turn-model.json";
import turnTokenBudgetFixture from "../../../../../crates/modus-agent-runtime/tests/fixtures/turn-token-budget.json";
import type { AdaptiveFailureAttempt, ContextUncertaintyScore } from "../../shared/contracts";
import {
  intelligentRuleApplies,
  parseMdcFrontmatter,
  ruleGlobMatches,
} from "../rules/rules-service";
import { resolveActiveToolNames } from "./active-tool-resolution";
import { assistantOutputFromEventPages } from "./assistant-output";
import {
  buildConversationSuggestionsPrompt,
  conversationTranscriptFromEvents,
  parseConversationSuggestions,
} from "./conversation-suggestions";
import {
  calculateCompactionMetrics,
  getCompactionPolicy,
} from "./harness/compaction/compaction-policy";
import {
  appendPreservationToSummary,
  buildPreservationMarkdown,
} from "./harness/compaction/compaction-preservation";
import {
  estimateTokens as estimatePruneTokens,
  identifyPruneCandidates,
  pruneCandidates,
  pruneDuplicateToolResults,
} from "./harness/compaction/compaction-pruner";
import {
  filterPreservedEvidence,
  formatPreservedEvidenceMarkdown,
  type PreservedEvidence,
} from "./harness/compaction/evidence-preservation";
import {
  type ScoreContextCandidatesInput,
  scoreContextCandidates,
  selectUncertaintyReducingIds,
} from "./harness/context-engine";
import { assessDeliveryAcceptance } from "./harness/delivery-acceptance";
import { detectFailureLoop } from "./harness/guards/failure-loop-guard";
import type { RepeatGuardConfig } from "./harness/guards/repeat-guard-config";
import {
  detectRepeatHypothesis,
  type HypothesisRepeatAnalysis,
} from "./harness/guards/repeat-hypothesis-guard";
import {
  detectRepeatTools,
  detectUnproductiveToolRepeat,
  fingerprintToolArgs,
  type RepeatPattern,
  type ToolInvocation,
} from "./harness/guards/repeat-tool-guard";
import {
  capOracleDigest,
  escapeOracleDigestForEnvelope,
  formatOracleFindingsEnvelope,
} from "./harness/oracle-findings";
import {
  bindRunQAtoWorkspaceRevision,
  captureCargoTestOutputMetadata,
  captureGoTestOutputMetadata,
  captureJsTestOutputMetadata,
  capturePytestTestOutputMetadata,
  createCargoTestOutputMetadata,
  createGoTestOutputMetadata,
  createJsTestOutputMetadata,
  createPytestTestOutputMetadata,
  extractShellToolOutputForQA,
  recognizeReadOnlyInspectionCommand,
} from "./harness/qa-evidence";
import { coversChangedPaths, evidencePaths } from "./harness/qa-scope";
import { requestedCheckKinds } from "./harness/required-checks";
import { harnessToolStartedInvalidatesEvidence } from "./harness/task-state";
import { evaluateTodoContinuation } from "./harness/todo-continuation";
import { evaluateToolSpill, type ToolResultPolicy } from "./harness/tools/tool-result-policy";
import { generateSpillPreview } from "./harness/tools/tool-result-preview";
import type { SpilledToolResult } from "./harness/tools/tool-result-storage";
import { previousIntentTurn } from "./intent-turn";
import {
  mayReconcileOrphanedRuns,
  shouldSettleSessionIdleAfterOrphanClosure,
} from "./orphan-reconciliation";
import { normalizePiEvent } from "./pi-event-normalizer";
import { planBuildStartBusyBlocked } from "./plan-build-admission";
import { planBuildCompletionStatus, planBuildQaAcceptsBuilt } from "./plan-build-finalization";
import { projectMemoryHintsForPlatform } from "./project-memory-hints";
import { PromptQueueLedger } from "./prompt-queue-ledger";
import {
  automationRuntimeRequest,
  parseAutomationRuntimeRequest,
  parseRuntimeEvent,
  parseRuntimeRequest,
  ReverseRuntimeContractError,
  type ReverseRuntimeOperation,
  runtimeRequest,
  validateOperationResult,
} from "./reverse-runtime-contract";
import {
  isRunCancellationRequested,
  resolveRunFailure,
  shouldCleanupRunProcessesAfterAbort,
  shouldMarkSessionIdleAfterTurn,
} from "./run-cancellation";
import {
  activeSessionOwnershipForRun,
  classifyTurnTerminalOutcome,
  deliveryAssessmentWithUncertainty,
  resolveExclusiveStartFailure,
  runCancelledEventPayload,
  runCompletedEventPayload,
  runFailedEventPayload,
  runResponseMetadata,
  runtimeErrorEventPayload,
  settledRunChangeScope,
  shouldAttemptTurnEndCapture,
  shouldMarkIntentRunCancelled,
  shouldReemitHarnessQaAfterRestore,
} from "./run-finalization";
import { removeRunOutputTrackerIfOwned } from "./runtime-lifecycle-support";
import {
  parseTrustedPackageScripts,
  planEvidenceFromQA,
  qaEventsWithAbortedToolEnds,
  requiredChecksForRun,
  todoContinuationMessage,
} from "./runtime-qa-helper";
import {
  normalizeWorkspacePathForPlatform,
  setSessionThinkingBudget,
} from "./runtime-session-support";
import { deriveSessionTitle, shouldReplaceSessionTitle } from "./session-title";
import {
  buildTurnImages,
  createContextUsageEvent,
  escapeContextText,
  isSubagentBusy,
  lastAssistantTurnError,
  shouldPersistSubagentUpdate,
  shouldPublishContextUsage,
  subagentUpdateFromChildEvent,
} from "./stream-event-projection";
import { composeSubagentPrompt } from "./subagent-prompt";
import { dedupeToolsByName } from "./tool-dedupe";
import { classifyShellCommand, ToolRegistry } from "./tools/registry";
import {
  compactionPostResumeBlocked,
  compactionPreAdmissionBlocked,
  hasActiveTurnWork,
  shouldRecordProjectMemoryCompaction,
} from "./turn-activity";
import {
  intentGateStillOwnsRun,
  sessionOwnershipAfterAbort,
  shouldReservePromptPreflight,
  shouldStopHarnessContinuation,
  streamingTurnAdmission,
} from "./turn-boundary";
import {
  firstQaTodoContinuationAdmission,
  shouldAdmitPostPromptContinuation,
  shouldContinueAfterThresholdCompaction,
} from "./turn-continuation";
import {
  turnLaneAdmission,
  turnLaneBegin,
  turnLaneFinish,
  turnLaneWaitingFinished,
} from "./turn-lane";
import {
  estimateTurnTokenBudget,
  projectMemoryBlocksFromMessages,
  remainingMemoryTokenBudget,
  rulesBlocksFromSystemPrompt,
} from "./turn-token-budget";
import {
  disallowedToolReason,
  filteredTurnToolNames,
  growOnlyToolNames,
  type TurnToolDecision,
} from "./turn-tool-exposure";
import {
  resolveAgentTurnModel,
  resolveExplicitTurnModel,
  resolveTurnModel,
  type TurnModelDeps,
  userTurnPromptInput,
} from "./user-turn-model";

// Shared with crates/modus-agent-runtime/tests/parity.rs so the Rust port and
// the TypeScript runtime helpers are held to the same expectations.

// biome-ignore lint/suspicious/noExplicitAny: heterogeneous fixture rows shared with the Rust tests.
type Row = Record<string, any>;

afterEach(() => {
  vi.restoreAllMocks();
});

function outcome(fn: () => unknown): Row {
  try {
    const value = fn();
    return { result: value === undefined ? "undefined" : value };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

function deps(row: Row): TurnModelDeps {
  return {
    defaultModelId: () => row.deps.defaultModelId,
    isUsable: (id) => (row.deps.usable as string[]).includes(id),
  };
}

const expectedOutcome = (row: Row): Row =>
  "error" in row ? { error: row.error } : { result: row.result };

const SPECIAL_NUMBER_TAG = "$number";

function encodeSpecialNumbers(value: unknown): unknown {
  if (typeof value === "number") {
    if (Number.isNaN(value)) return { [SPECIAL_NUMBER_TAG]: "NaN" };
    if (value === Number.POSITIVE_INFINITY) return { [SPECIAL_NUMBER_TAG]: "Infinity" };
    if (value === Number.NEGATIVE_INFINITY) return { [SPECIAL_NUMBER_TAG]: "-Infinity" };
    if (Object.is(value, -0)) return { [SPECIAL_NUMBER_TAG]: "-0" };
    return value;
  }
  if (Array.isArray(value)) return value.map(encodeSpecialNumbers);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, encodeSpecialNumbers(item)]),
    );
  }
  return value;
}

function decodeSpecialNumbers(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeSpecialNumbers);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const tag = record[SPECIAL_NUMBER_TAG];
    if (typeof tag === "string" && Object.keys(record).length === 1) {
      if (tag === "NaN") return Number.NaN;
      if (tag === "Infinity") return Number.POSITIVE_INFINITY;
      if (tag === "-Infinity") return Number.NEGATIVE_INFINITY;
      if (tag === "-0") return -0;
    }
    return Object.fromEntries(
      Object.entries(record).map(([key, item]) => [key, decodeSpecialNumbers(item)]),
    );
  }
  return value;
}

function decodeRepeatGuardValues(
  value: unknown,
  rootRef: { current: unknown } = { current: undefined },
  isRoot = true,
): unknown {
  if (Array.isArray(value)) {
    const output: unknown[] = [];
    if (isRoot) rootRef.current = output;
    for (const item of value) output.push(decodeRepeatGuardValues(item, rootRef, false));
    return output;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (record.$arg === "undefined" && Object.keys(record).length === 1) return undefined;
    if (record.$arg === "circular" && Object.keys(record).length === 1) return rootRef.current;
    if (record.$arg === "bigint" && typeof record.value === "string") return BigInt(record.value);
    const tag = record[SPECIAL_NUMBER_TAG];
    if (typeof tag === "string" && Object.keys(record).length === 1) {
      if (tag === "NaN") return Number.NaN;
      if (tag === "Infinity") return Number.POSITIVE_INFINITY;
      if (tag === "-Infinity") return Number.NEGATIVE_INFINITY;
      if (tag === "-0") return -0;
    }
    const output: Record<string, unknown> = {};
    if (isRoot) rootRef.current = output;
    for (const [key, item] of Object.entries(record)) {
      output[key] = decodeRepeatGuardValues(item, rootRef, false);
    }
    return output;
  }
  return value;
}

describe("agent runtime Rust parity fixtures", () => {
  it("scores and selects uncertainty-reducing context exactly like the fixtures", () => {
    for (const row of contextEngineFixture.scoreCases as Row[]) {
      const input = decodeSpecialNumbers(row.input) as ScoreContextCandidatesInput;
      expect(encodeSpecialNumbers(scoreContextCandidates(input)), row.name).toEqual(row.expected);
    }
    for (const row of contextEngineFixture.selectionCases as Row[]) {
      const scores = decodeSpecialNumbers(row.scores) as ContextUncertaintyScore[];
      const candidateTokens = new Map(
        decodeSpecialNumbers(row.candidateTokens) as [string, number][],
      );
      expect(
        selectUncertaintyReducingIds(
          scores,
          decodeSpecialNumbers(row.tokenBudget) as number,
          candidateTokens,
        ),
        row.name,
      ).toEqual(row.expected);
    }
  });
  it("normalizes pi events exactly like the fixtures", () => {
    for (const testCase of normalizerFixture.cases as Row[]) {
      vi.spyOn(Date, "now").mockReturnValue(testCase.nowMs);
      const state = { nextFallbackId: 0, activeMessageIds: {}, idPrefix: testCase.idPrefix };
      for (const [index, step] of (testCase.steps as Row[]).entries()) {
        const run = () =>
          normalizePiEvent(testCase.sessionId, step.event as AgentSessionEvent, state, step.runId);
        const label = `${testCase.name} step ${index}`;
        if (step.throws) {
          expect(run, label).toThrow(TypeError);
        } else {
          expect(JSON.stringify(run()), label).toBe(JSON.stringify(step.expected));
        }
      }
    }
  });

  it("resolves turn models exactly like the fixtures", () => {
    for (const row of turnModelFixture.resolveTurnModel as Row[]) {
      expect(outcome(() => resolveTurnModel(row.candidate, deps(row)))).toEqual(
        expectedOutcome(row),
      );
    }
    for (const row of turnModelFixture.resolveExplicitTurnModel as Row[]) {
      expect(outcome(() => resolveExplicitTurnModel(row.candidate, deps(row)))).toEqual(
        expectedOutcome(row),
      );
    }
    for (const row of turnModelFixture.resolveAgentTurnModel as Row[]) {
      expect(
        outcome(() =>
          resolveAgentTurnModel(
            row.agentModelId,
            row.sessionModelId,
            row.isAgentSession,
            deps(row),
          ),
        ),
      ).toEqual(expectedOutcome(row));
    }
    for (const row of turnModelFixture.userTurnPromptInput as Row[]) {
      expect(
        JSON.stringify(
          userTurnPromptInput(row.parsed, "turnModelId" in row ? row.turnModelId : undefined),
        ),
      ).toBe(JSON.stringify(row.expected));
    }
  });

  it("resolves active session tools exactly like the fixtures", () => {
    const registry = new ToolRegistry(activeToolFixture.entries as never);
    for (const row of activeToolFixture.resolveActiveToolNames as Row[]) {
      expect(resolveActiveToolNames(row.profile, row.facts, registry), row.name).toEqual(
        row.expected,
      );
    }
  });

  it("applies TaskState tool invalidation decisions exactly like the fixtures", () => {
    for (const row of taskStateFixture.toolStartedInvalidatesEvidence as Row[]) {
      expect(
        harnessToolStartedInvalidatesEvidence(row.capabilities, {
          ...(row.toolName !== undefined ? { toolName: row.toolName } : {}),
          ...(row.args !== undefined ? { args: row.args } : {}),
        }),
        row.name,
      ).toBe(row.expected);
    }
  });

  it("resolves tool registry decisions exactly like the fixtures", () => {
    const registry = new ToolRegistry(toolRegistryFixture.entries as never);
    for (const row of toolRegistryFixture.resolveActiveTools as Row[]) {
      expect(
        registry.resolveActiveTools(row.profile, { enable: row.enable, disable: row.disable }),
        row.name,
      ).toEqual(row.expected);
    }
    for (const row of toolRegistryFixture.capabilitiesFor as Row[]) {
      expect(registry.capabilitiesFor(row.tool), row.name).toEqual(row.expected);
    }
    for (const row of toolRegistryFixture.isReadOnlySafe as Row[]) {
      expect(registry.isReadOnlySafe(row.tool), row.name).toBe(row.expected);
    }
    for (const row of toolRegistryFixture.matchesSelector as Row[]) {
      expect(registry.matchesSelector(row.tool, row.selector), row.name).toBe(row.expected);
    }
  });

  it("applies run finalization decisions exactly like the fixtures", () => {
    for (const row of runFinalizationFixture.exclusiveStartFailure as Row[]) {
      const order: string[] = [];
      expect(
        resolveExclusiveStartFailure({
          preserveStartedDeliveryForRetry: row.preserveStartedDeliveryForRetry,
          hasStartedRow: row.hasStartedRow,
          persistedStatus: () => {
            order.push("persistedStatus");
            return row.persistedStatus;
          },
          cancelling: () => {
            order.push("cancelling");
            return row.cancelling ?? false;
          },
        }),
        row.name,
      ).toBe(row.expected);
      expect(order, row.name).toEqual(row.order);
    }
    for (const row of runFinalizationFixture.ownership as Row[]) {
      const order: string[] = [];
      expect(
        activeSessionOwnershipForRun(row.trackerOwned, () => {
          order.push("activeRunMatches");
          return row.activeRunMatches;
        }),
        row.name,
      ).toBe(row.expected);
      expect(order, row.name).toEqual(row.order);
    }
    for (const row of runFinalizationFixture.intentCancelled as Row[]) {
      expect(shouldMarkIntentRunCancelled(row.persistedStatus), row.name).toBe(row.expected);
    }
    for (const row of runFinalizationFixture.responseMetadata as Row[]) {
      expect(
        runResponseMetadata({
          hasReportedUsage: row.hasReportedUsage,
          tokenUsage: row.tokenUsage,
          responseModel: row.responseModel,
        }),
        row.name,
      ).toEqual(row.expected);
    }
    for (const row of runFinalizationFixture.deliveryUncertainty as Row[]) {
      expect(
        deliveryAssessmentWithUncertainty({
          assessment: row.assessment,
          deliveryUncertain: row.deliveryUncertain,
        }),
        row.name,
      ).toEqual(row.expected);
    }
    for (const row of runFinalizationFixture.terminalPayloads as Row[]) {
      const actual =
        row.kind === "completed"
          ? runCompletedEventPayload({
              sessionId: row.sessionId,
              runId: row.runId,
              delivery: row.delivery,
              changes: row.changes,
              metadata: row.metadata,
            })
          : runFailedEventPayload({
              sessionId: row.sessionId,
              runId: row.runId,
              message: row.message,
              metadata: row.metadata,
            });
      expect(actual, row.name).toEqual(row.expected);
    }
    for (const row of runFinalizationFixture.turnEndCapture as Row[]) {
      const order: string[] = [];
      expect(
        shouldAttemptTurnEndCapture({
          hasRunCheckpoint: row.hasRunCheckpoint,
          turnEndAttempted: row.turnEndAttempted,
          runExists: () => {
            order.push("runExists");
            return row.runExists;
          },
        }),
        row.name,
      ).toBe(row.expected);
      expect(order, row.name).toEqual(row.order);
    }
    for (const row of runFinalizationFixture.settledChangeScope as Row[]) {
      expect(settledRunChangeScope(row.changes), row.name).toEqual(row.expected);
    }
    for (const row of runFinalizationFixture.qaReemitAfterRestore as Row[]) {
      expect(
        shouldReemitHarnessQaAfterRestore({
          latestRestoreRowId: row.latestRestoreRowId,
          lastQaRestoreRowId: row.lastQaRestoreRowId,
        }),
        row.name,
      ).toBe(row.expected);
    }
    for (const row of runFinalizationFixture.terminalOrderPayloads as Row[]) {
      const actual =
        row.kind === "cancelled"
          ? runCancelledEventPayload({
              sessionId: row.sessionId,
              runId: row.runId,
              metadata: row.metadata,
            })
          : runtimeErrorEventPayload({ sessionId: row.sessionId, message: row.message });
      expect(actual, row.name).toEqual(row.expected);
    }
    for (const row of runFinalizationFixture.terminalOutcome as Row[]) {
      const order: string[] = [];
      expect(
        classifyTurnTerminalOutcome({
          persistedStatus: row.persistedStatus,
          cancellationRequested: () => {
            order.push("cancellationRequested");
            return row.cancellationRequested ?? false;
          },
          turnError: () => {
            order.push("turnError");
            return row.turnError;
          },
          hasVisibleOutput: row.hasVisibleOutput ?? false,
        }),
        row.name,
      ).toEqual(row.expected);
      expect(order, row.name).toEqual(row.order);
    }
  });

  it("applies PlanBuild admission decisions exactly like the fixtures", () => {
    for (const row of planBuildAdmissionFixture.planBuildStartBusy as Row[]) {
      const order: string[] = [];
      const boolRead = (name: string) => () => {
        order.push(name);
        return row.values[name] ?? false;
      };
      expect(
        planBuildStartBusyBlocked({
          currentRunExists: row.currentRunExists,
          isRetryRun: row.isRetryRun,
          preflightReserved: boolRead("preflightReserved"),
          pendingIntentGate: boolRead("pendingIntentGate"),
          streaming: boolRead("streaming"),
          compacting: boolRead("compacting"),
          outputTrackerReserved: boolRead("outputTrackerReserved"),
          planBuilding: boolRead("planBuilding"),
          persistedStatus: () => {
            order.push("persistedStatus");
            return row.values.persistedStatus;
          },
        }),
        row.name,
      ).toBe(row.expected);
      expect(order, row.name).toEqual(row.order);
    }
  });

  it("applies PlanBuild completion decisions exactly like the fixtures", () => {
    for (const row of planBuildFinalizationFixture.completionStatus as Row[]) {
      expect(
        planBuildCompletionStatus({
          hasChanges: row.hasChanges,
          truncated: row.truncated,
          fileCount: row.fileCount,
          sourceWritePaths: row.sourceWritePaths,
          changedPaths: row.changedPaths,
          platform: row.platform,
        }),
        row.name,
      ).toBe(row.expected);
    }
    for (const row of planBuildFinalizationFixture.qaAcceptsBuilt as Row[]) {
      expect(planBuildQaAcceptsBuilt(row.qa ?? undefined), row.name).toBe(row.expected);
    }
  });

  it("applies turn boundary decisions exactly like the fixtures", () => {
    for (const row of turnBoundaryFixture.preflight as Row[]) {
      expect(
        shouldReservePromptPreflight({
          isStreaming: row.isStreaming,
          delivery: row.delivery,
          hasOutputTracker: row.hasOutputTracker,
        }),
        row.name,
      ).toBe(row.expected);
    }
    for (const row of turnBoundaryFixture.streamingAdmission as Row[]) {
      expect(
        streamingTurnAdmission({
          hasPlanBuildStart: row.hasPlanBuildStart,
          delivery: row.delivery,
          isStreaming: row.isStreaming,
          hasOutputTracker: row.hasOutputTracker,
        }),
        row.name,
      ).toBe(row.expected);
    }
    const boolRead = (row: Row, key: string, order: string[]) => () => {
      order.push(key);
      return row.values[key] ?? false;
    };
    const statusRead = (row: Row, order: string[]) => () => {
      order.push("persistedStatus");
      return row.values.persistedStatus;
    };
    for (const row of turnBoundaryFixture.postAbort as Row[]) {
      const order: string[] = [];
      expect(
        sessionOwnershipAfterAbort({
          hadActiveRun: row.hadActiveRun,
          activeRunNowMatches: boolRead(row, "activeRunNowMatches", order),
          outputTrackerCompatible: boolRead(row, "outputTrackerCompatible", order),
          noActiveRunNow: boolRead(row, "noActiveRunNow", order),
          noOutputTrackerNow: boolRead(row, "noOutputTrackerNow", order),
          persistedStatus: statusRead(row, order),
        }),
        row.name,
      ).toBe(row.expected);
      expect(order, row.name).toEqual(row.order);
    }
    for (const row of turnBoundaryFixture.continuation as Row[]) {
      const order: string[] = [];
      expect(
        shouldStopHarnessContinuation({
          cancelling: row.cancelling,
          persistedStatus: statusRead(row, order),
          hasQueuedInput: boolRead(row, "hasQueuedInput", order),
        }),
        row.name,
      ).toBe(row.expected);
      expect(order, row.name).toEqual(row.order);
    }
    for (const row of turnBoundaryFixture.intentGate as Row[]) {
      const order: string[] = [];
      expect(
        intentGateStillOwnsRun({
          pendingGateOwned: boolRead(row, "pendingGateOwned", order),
          preflightReservationHeld: boolRead(row, "preflightReservationHeld", order),
          signalAborted: boolRead(row, "signalAborted", order),
          activeRunMatches: boolRead(row, "activeRunMatches", order),
          persistedStatus: statusRead(row, order),
        }),
        row.name,
      ).toBe(row.expected);
      expect(order, row.name).toEqual(row.order);
    }
  });

  it("applies turn activity and compaction gates exactly like the fixtures", () => {
    const compactionReads = (row: Row, order: string[]) => {
      const boolRead = (name: string) => () => {
        order.push(name);
        return row.values[name] ?? false;
      };
      return {
        planBuildReserved: boolRead("planBuildReserved"),
        preflightReserved: boolRead("preflightReserved"),
        outputTrackerReserved: boolRead("outputTrackerReserved"),
        pendingIntentGate: boolRead("pendingIntentGate"),
        activeRun: boolRead("activeRun"),
        persistedStatus: () => {
          order.push("persistedStatus");
          return row.values.persistedStatus;
        },
        streaming: boolRead("streaming"),
        compacting: boolRead("compacting"),
        preflightReservationMatches: boolRead("preflightReservationMatches"),
        idle: boolRead("idle"),
      };
    };
    for (const row of turnActivityFixture.compactionPre as Row[]) {
      const order: string[] = [];
      expect(compactionPreAdmissionBlocked(compactionReads(row, order)), row.name).toBe(
        row.expected,
      );
      expect(order, row.name).toEqual(row.order);
    }
    for (const row of turnActivityFixture.compactionPost as Row[]) {
      const order: string[] = [];
      expect(compactionPostResumeBlocked(compactionReads(row, order)), row.name).toBe(row.expected);
      expect(order, row.name).toEqual(row.order);
    }
    for (const row of turnActivityFixture.activeTurns as Row[]) {
      const order: string[] = [];
      const boolRead = (name: string) => () => {
        order.push(name);
        return row.values[name] ?? false;
      };
      expect(
        hasActiveTurnWork({
          outputTrackerReserved: boolRead("outputTrackerReserved"),
          preflightReserved: boolRead("preflightReserved"),
          runningBackgroundTask: boolRead("runningBackgroundTask"),
          streamingOrCompactingRuntime: boolRead("streamingOrCompactingRuntime"),
        }),
        row.name,
      ).toBe(row.expected);
      expect(order, row.name).toEqual(row.order);
    }
    for (const row of turnActivityFixture.projectMemory as Row[]) {
      expect(
        shouldRecordProjectMemoryCompaction({
          aborted: row.aborted,
          willRetry: row.willRetry,
          failed: row.failed,
        }),
        row.name,
      ).toBe(row.expected);
    }
  });

  it("applies run cancellation decisions exactly like the fixtures", () => {
    for (const row of runCancellationFixture.cancellationRequested as Row[]) {
      let persistedCalls = 0;
      const actual = isRunCancellationRequested(row.cancelling, () => {
        persistedCalls += 1;
        return row.persistedStatus;
      });
      expect(actual, row.name).toBe(row.expected);
      expect(persistedCalls, row.name).toBe(row.persistedCalls);
    }
    for (const row of runCancellationFixture.resolveRunFailure as Row[]) {
      expect(
        resolveRunFailure({
          runExists: row.runExists,
          persistedStatus: row.persistedStatus,
          cancelling: row.cancelling,
        }),
        row.name,
      ).toBe(row.expected);
    }
    for (const row of runCancellationFixture.cleanupAfterAbort as Row[]) {
      let persistedCalls = 0;
      const actual = shouldCleanupRunProcessesAfterAbort({
        hasActiveRun: row.hasActiveRun,
        runtimeWasLoaded: row.runtimeWasLoaded,
        persistedStatus: () => {
          persistedCalls += 1;
          return row.persistedStatus;
        },
      });
      expect(actual, row.name).toBe(row.expected);
      expect(persistedCalls, row.name).toBe(row.persistedCalls);
    }
    for (const row of runCancellationFixture.markIdle as Row[]) {
      expect(shouldMarkSessionIdleAfterTurn(row.persistedStatus), row.name).toBe(row.expected);
    }
  });

  it("applies post-prompt continuation gates exactly like the fixtures", () => {
    for (const row of turnContinuationFixture.thresholdCompaction as Row[]) {
      expect(
        shouldContinueAfterThresholdCompaction({
          stillRunning: row.stillRunning,
          cwdMoved: row.cwdMoved,
          compact: row.compact,
          thresholdContinues: row.thresholdContinues,
        }),
        row.name,
      ).toBe(row.expected);
    }
    for (const row of turnContinuationFixture.postPromptAdmission as Row[]) {
      expect(
        shouldAdmitPostPromptContinuation({
          settledStatus: row.settledStatus,
          hasVisibleOutput: row.hasVisibleOutput,
          turnError: row.turnError,
          cancelling: row.cancelling,
          continuationStarted: row.continuationStarted,
          cwdMoved: row.cwdMoved,
        }),
        row.name,
      ).toBe(row.expected);
    }
    for (const row of turnContinuationFixture.firstQaTodoAdmission as Row[]) {
      expect(
        firstQaTodoContinuationAdmission({
          todoDecisionAction: row.todoDecisionAction,
          hasQueuedInput: row.hasQueuedInput,
          continuationAttempt: row.continuationAttempt,
          eligibleScriptCount: row.eligibleScriptCount,
          qaRequired: row.qaRequired,
          qaStatus: row.qaStatus,
          adaptiveAction: row.adaptiveAction,
        }),
        row.name,
      ).toEqual(row.expected);
    }
  });

  it("admits prompts to the turn lane exactly like the fixtures", () => {
    for (const row of turnLaneFixture.turnLaneAdmission as Row[]) {
      expect(turnLaneAdmission(row.facts), row.name).toBe(row.expected);
    }
    for (const row of turnLaneFixture.turnLaneBegin as Row[]) {
      expect(turnLaneBegin(row.lane, row.admission), row.name).toEqual(row.expected);
    }
    for (const row of turnLaneFixture.turnLaneWaitingFinished as Row[]) {
      expect(turnLaneWaitingFinished(row.lane), row.name).toEqual(row.expected);
    }
    for (const row of turnLaneFixture.turnLaneFinish as Row[]) {
      expect(turnLaneFinish(row.lane, row.sameEntry), row.name).toEqual(row.expected);
    }
  });

  it("applies orphan reconciliation gates exactly like the fixtures", () => {
    for (const row of orphanFixture.mayReconcile as Row[]) {
      expect(mayReconcileOrphanedRuns(row.facts), row.name).toBe(row.expected);
    }
    for (const row of orphanFixture.settleIdle as Row[]) {
      expect(shouldSettleSessionIdleAfterOrphanClosure(row.facts), row.name).toBe(row.expected);
    }
  });

  it("runs the prompt queue ledger exactly like the fixtures", () => {
    for (const scenario of promptQueueFixture.scenarios as Row[]) {
      const notifications: string[][] = [];
      const ledger = new PromptQueueLedger<string, object>((items) => {
        notifications.push(items.map((item) => item.id));
      });
      const messages = new Map<string, object>();
      const held: object[] = [];
      const message = (handle: string, role = "user"): object => {
        let value = messages.get(handle);
        if (!value) {
          value = { role: "user", content: [{ type: "text", text: handle }] };
          messages.set(handle, value);
        }
        return role === "user" ? value : { ...value, role };
      };
      for (const [index, operation] of (scenario.operations as Row[]).entries()) {
        const label = `${scenario.name} operation ${index} (${operation.op})`;
        switch (operation.op as string) {
          case "add": {
            const run = () =>
              ledger.add(
                {
                  id: operation.id,
                  delivery: operation.delivery,
                  text: operation.text,
                  imageCount: operation.imageCount,
                },
                operation.payload,
              );
            if (operation.expectError) {
              expect(run, label).toThrow(operation.expectError);
            } else {
              run();
            }
            break;
          }
          case "beginCapture": {
            const entry = ledger.find(operation.id);
            expect(entry, label).toBeDefined();
            if (entry) ledger.beginCapture(entry, () => {});
            break;
          }
          case "endCapture": {
            const entry = ledger.find(operation.id);
            expect(entry, label).toBeDefined();
            if (entry) ledger.endCapture(entry);
            break;
          }
          case "capture": {
            const captured = ledger.capture(operation.delivery, message(operation.message));
            if (captured) held.push(message(operation.message));
            expect(captured, label).toBe(operation.expected);
            break;
          }
          case "externalRemove": {
            const index = held.indexOf(message(operation.message));
            expect(index, label).not.toBe(-1);
            held.splice(index, 1);
            break;
          }
          case "remove": {
            const removed = ledger.removeWith(operation.id, (entry) => {
              if (!entry.message) return false;
              const index = held.indexOf(entry.message);
              if (index === -1) return false;
              held.splice(index, 1);
              return true;
            });
            expect(removed, label).toBe(operation.expected);
            break;
          }
          case "consume": {
            expect(
              ledger.consume(message(operation.message, operation.role ?? "user")) ?? null,
              label,
            ).toBe(operation.expected ?? null);
            break;
          }
          case "reconcile":
            ledger.reconcile((candidate) => held.includes(candidate));
            break;
          case "drain":
            expect(ledger.drain(), label).toEqual(operation.expected);
            break;
          case "clear":
            expect(ledger.clear(), label).toBe(operation.expected);
            break;
          case "drop": {
            const entry = ledger.find(operation.id);
            expect(Boolean(entry), label).toBe(operation.expected);
            if (entry) ledger.drop(entry);
            break;
          }
          case "expectItems":
            expect(
              ledger.items().map((item) => item.id),
              label,
            ).toEqual(operation.expected);
            break;
          default:
            throw new Error(`unknown prompt queue fixture operation ${operation.op}`);
        }
      }
      expect(notifications, scenario.name).toEqual(scenario.notifications);
    }
  });

  it("projects stream events exactly like the fixtures", () => {
    for (const row of streamProjectionFixture.buildTurnImages as Row[]) {
      expect(JSON.stringify(buildTurnImages(row.input)), row.name).toBe(
        JSON.stringify(row.expected),
      );
    }
    for (const row of streamProjectionFixture.lastAssistantTurnError as Row[]) {
      const actual = lastAssistantTurnError({ state: { messages: row.messages } });
      if (row.expected === null) {
        expect(actual, row.name).toBeUndefined();
      } else {
        expect(actual, row.name).toBe(row.expected);
      }
    }
    for (const row of streamProjectionFixture.createContextUsageEvent as Row[]) {
      const actual = createContextUsageEvent(row.sessionId, {
        getContextUsage: () => row.usage ?? undefined,
      });
      expect(actual ?? null, row.name).toEqual(row.expected);
    }
    for (const row of streamProjectionFixture.shouldPublishContextUsage as Row[]) {
      expect(shouldPublishContextUsage({ type: row.type })).toBe(row.expected);
    }
    for (const row of streamProjectionFixture.subagentUpdateFromChildEvent as Row[]) {
      const actual = subagentUpdateFromChildEvent(row.parentSessionId, row.event as never);
      expect(JSON.stringify(actual ?? null), row.name).toBe(JSON.stringify(row.expected));
    }
    for (const row of streamProjectionFixture.shouldPersistSubagentUpdate as Row[]) {
      expect(shouldPersistSubagentUpdate({ type: row.type } as never)).toBe(row.expected);
    }
    for (const row of streamProjectionFixture.isSubagentBusy as Row[]) {
      expect(isSubagentBusy(row.status)).toBe(row.expected);
    }
    for (const row of streamProjectionFixture.escapeContextText as Row[]) {
      expect(escapeContextText(row.input)).toBe(row.expected);
    }
  });

  it("composes subagent prompts exactly like the fixtures", () => {
    for (const row of subagentPromptFixture.composeSubagentPrompt as Row[]) {
      expect(composeSubagentPrompt(row.input), row.name).toBe(row.expected);
    }
  });

  it("extracts previous intent turns exactly like the fixtures", () => {
    for (const row of intentTurnFixture.previousIntentTurn as Row[]) {
      const actual = previousIntentTurn({
        previousUserPrompt: () => row.previousUserPrompt ?? undefined,
        messages: row.messages,
      });
      expect(JSON.stringify(actual), row.name).toBe(JSON.stringify(row.expected));
    }
  });

  it("applies runtime support helpers exactly like the fixtures", () => {
    for (const row of runtimeSupportFixture.dedupeToolsByName as Row[]) {
      expect(dedupeToolsByName(row.input), row.name).toEqual(row.expected);
    }
    for (const row of runtimeSupportFixture.todoContinuationMessage as Row[]) {
      expect(todoContinuationMessage(row.eligibleScripts, row.includeQA), row.name).toBe(
        row.expected,
      );
    }
  });

  it("applies runtime lifecycle support helpers exactly like the fixtures", () => {
    for (const row of runtimeLifecycleSupportFixture.removeRunOutputTrackerIfOwned as Row[]) {
      const owners = new Map<string, object>();
      const ownerFor = (label: string): object => {
        let owner = owners.get(label);
        if (!owner) {
          owner = { label };
          owners.set(label, owner);
        }
        return owner;
      };
      const trackers = new Map<string, object>(
        row.entries.map((entry: Row) => [entry.sessionId, ownerFor(entry.owner)]),
      );
      expect(
        removeRunOutputTrackerIfOwned(trackers, row.sessionId, ownerFor(row.owner)),
        row.name,
      ).toBe(row.expected);
      expect(
        row.expectedEntries.every(
          (entry: Row) => trackers.get(entry.sessionId) === ownerFor(entry.owner),
        ),
        row.name,
      ).toBe(true);
      expect(trackers.size, row.name).toBe(row.expectedEntries.length);
    }
  });

  it("applies runtime session support helpers exactly like the fixtures", () => {
    for (const row of runtimeSessionSupportFixture.normalizeWorkspacePathForPlatform as Row[]) {
      expect(normalizeWorkspacePathForPlatform(row.path, row.platform), row.name).toBe(
        row.expected,
      );
    }
    for (const row of runtimeSessionSupportFixture.setSessionThinkingBudget as Row[]) {
      const session = structuredClone(row.session);
      setSessionThinkingBudget(session, row.budget ?? undefined);
      expect(session, row.name).toEqual(row.expected);
    }
  });

  it("projects conversation suggestions exactly like the fixtures", () => {
    for (const row of conversationSuggestionsFixture.transcript as Row[]) {
      expect(conversationTranscriptFromEvents(row.events), row.name).toEqual(row.expected);
    }
    for (const row of conversationSuggestionsFixture.prompt as Row[]) {
      expect(buildConversationSuggestionsPrompt(row.messages), row.name).toBe(row.expected);
    }
    for (const row of conversationSuggestionsFixture.parse as Row[]) {
      expect(parseConversationSuggestions(row.input) ?? null, row.name).toEqual(row.expected);
    }
  });

  it("projects assistant output exactly like the fixtures", () => {
    for (const row of assistantOutputFixture.assistantOutputFromEventPages as Row[]) {
      expect(assistantOutputFromEventPages(row.pages), row.name).toBe(row.expected ?? undefined);
    }
  });

  it("extracts project memory hints exactly like the fixtures", () => {
    for (const row of projectMemoryHintsFixture.projectMemoryHintsForPlatform as Row[]) {
      expect(
        projectMemoryHintsForPlatform(row.items, row.cwd, row.platform, row.processCwd),
        row.name,
      ).toEqual(row.expected);
    }
  });

  it("normalizes QA scopes exactly like the fixtures", () => {
    for (const row of qaScopeFixture.coversChangedPaths as Row[]) {
      expect(
        coversChangedPaths(row.eventPaths ?? undefined, row.changedPaths, row.fullProject),
        row.name,
      ).toBe(row.expected);
    }
    for (const row of qaScopeFixture.evidencePaths as Row[]) {
      expect(evidencePaths(row.eventPaths ?? undefined), row.name).toEqual(
        row.expected ?? undefined,
      );
    }
  });

  it("evaluates delivery completion exactly like the fixtures", () => {
    for (const row of deliveryCompletionFixture.evaluateTodoContinuation as Row[]) {
      expect(evaluateTodoContinuation(row.input as never), row.name).toEqual(row.expected);
    }
    for (const row of deliveryCompletionFixture.assessDeliveryAcceptance as Row[]) {
      expect(assessDeliveryAcceptance(row.input as never), row.name).toEqual(row.expected);
    }
  });

  it("projects session titles and Oracle text exactly like the fixtures", () => {
    for (const row of textProjectionFixture.shouldReplaceSessionTitle as Row[]) {
      expect(shouldReplaceSessionTitle(row.title), row.name).toBe(row.expected);
    }
    for (const row of textProjectionFixture.deriveSessionTitle as Row[]) {
      expect(deriveSessionTitle(row.prompt), row.name).toBe(row.expected);
    }
    for (const row of textProjectionFixture.capOracleDigest as Row[]) {
      expect(capOracleDigest(row.text, row.maxBytes), row.name).toBe(row.expected);
    }
    for (const row of textProjectionFixture.escapeOracleDigestForEnvelope as Row[]) {
      expect(escapeOracleDigestForEnvelope(row.digest), row.name).toBe(row.expected);
    }
    for (const row of textProjectionFixture.formatOracleFindingsEnvelope as Row[]) {
      expect(formatOracleFindingsEnvelope(row.digest) ?? null, row.name).toBe(row.expected);
    }
  });

  it("projects aborted QA tool endings exactly like the fixtures", () => {
    for (const row of qaAbortedProjectionFixture.qaEventsWithAbortedToolEnds as Row[]) {
      expect(qaEventsWithAbortedToolEnds(row.events, row.aborted), row.name).toEqual(row.expected);
    }
  });

  it("binds QA evidence to workspace revisions exactly like the fixtures", () => {
    for (const row of qaRevisionBindingFixture.bindRunQAtoWorkspaceRevision as Row[]) {
      expect(
        bindRunQAtoWorkspaceRevision({
          result: row.result,
          events: row.events,
          workspaceRevision: row.workspaceRevision,
        }),
        row.name,
      ).toEqual(row.expected);
    }
  });

  it("parses trusted package scripts exactly like the fixtures", () => {
    for (const row of trustedPackageScriptsFixture.parseTrustedPackageScripts as Row[]) {
      expect(parseTrustedPackageScripts(row.content), row.name).toEqual(row.expected ?? undefined);
    }
  });

  it("projects plan evidence exactly like the fixtures", () => {
    for (const row of planEvidenceFixture.planEvidenceFromQA as Row[]) {
      const expected = row.expected.map((entry: Row) => ({
        ...entry,
        ...(typeof entry.id === "string" && entry.id.startsWith("HASH:")
          ? {
              id: createHash("sha256")
                .update(entry.id.slice("HASH:".length), "utf8")
                .digest("hex")
                .slice(0, 16),
            }
          : {}),
      }));
      expect(planEvidenceFromQA(row.plan, row.qa), row.name).toEqual(expected);
    }
  });

  it("resolves required checks exactly like the fixtures", () => {
    for (const row of requiredChecksFixture.requestedCheckKinds as Row[]) {
      expect(requestedCheckKinds(row.message), row.name).toEqual(row.expected);
      expect(requestedCheckKinds(row.message, true), row.name).toEqual(row.expectedProhibited);
    }
    for (const row of requiredChecksFixture.requiredChecksForRun as Row[]) {
      expect(
        requiredChecksForRun(
          {
            message: row.message,
            sessionId: "session-1",
            context: [],
            delivery: "normal",
            ...(row.mode ? { mode: row.mode } : {}),
          },
          row.plan ?? undefined,
        ),
        row.name,
      ).toEqual(row.expected);
    }
  });

  it("classifies shell command risk exactly like the fixtures", () => {
    for (const row of shellCommandFixture.classifyShellCommand as Row[]) {
      expect(classifyShellCommand(row.command), row.name).toEqual(row.expected);
    }
  });

  it("validates reverse runtime operations and events exactly like the fixtures", () => {
    const errorCode = (run: () => unknown): string => {
      try {
        run();
      } catch (error) {
        if (error instanceof ReverseRuntimeContractError) return error.code;
        throw error;
      }
      throw new Error("Expected contract error");
    };

    for (const row of reverseRuntimeContractFixture.requests as Row[]) {
      const operation = row.operation as ReverseRuntimeOperation;
      expect(runtimeRequest(operation, row.params), row.name).toEqual({
        operation: row.operation,
        params: row.params,
      });
      expect(
        parseRuntimeRequest({ operation: row.operation, params: row.params }),
        `${row.name} round trip`,
      ).toEqual(runtimeRequest(operation, row.params));
    }
    for (const row of reverseRuntimeContractFixture.invalidRequests as Row[]) {
      expect(
        errorCode(() => parseRuntimeRequest(row.input)),
        row.name,
      ).toBe(row.error);
    }

    for (const row of reverseRuntimeContractFixture.operationResults as Row[]) {
      expect(
        () => validateOperationResult(row.operation as ReverseRuntimeOperation, row.value),
        row.name,
      ).not.toThrow();
    }
    for (const row of reverseRuntimeContractFixture.invalidOperationResults as Row[]) {
      expect(
        errorCode(() =>
          validateOperationResult(row.operation as ReverseRuntimeOperation, row.value),
        ),
        row.name,
      ).toBe(row.error);
    }
    for (const row of reverseRuntimeContractFixture.events as Row[]) {
      expect(parseRuntimeEvent(row.input), row.name).toEqual(row.input);
    }
    for (const row of reverseRuntimeContractFixture.invalidEvents as Row[]) {
      expect(
        errorCode(() => parseRuntimeEvent(row.input)),
        row.name,
      ).toBe(row.error);
    }
    for (const row of reverseRuntimeContractFixture.automationEnvelopes as Row[]) {
      const actual = automationRuntimeRequest(
        row.operation as ReverseRuntimeOperation,
        row.correlation,
        row.params,
      );
      expect(actual, row.name).toEqual(row.expected);
      expect(parseAutomationRuntimeRequest(actual), `${row.name} round trip`).toEqual(actual);
    }
    for (const row of reverseRuntimeContractFixture.invalidAutomationEnvelopes as Row[]) {
      expect(
        errorCode(() =>
          row.mode === "parse"
            ? parseAutomationRuntimeRequest(row.input)
            : automationRuntimeRequest(
                row.operation as ReverseRuntimeOperation,
                row.correlation,
                row.params,
              ),
        ),
        row.name,
      ).toBe(row.error);
    }
  });

  it("applies turn tool exposure decisions exactly like the fixtures", () => {
    for (const row of toolFilterFixture.growOnlyToolNames as Row[]) {
      expect(growOnlyToolNames(row.previous, row.allowed), row.name).toEqual(row.expected);
    }
    for (const row of toolFilterFixture.filteredTurnToolNames as Row[]) {
      const decision = (
        row.mode === "on" ? { mode: "on", selected: row.selected } : { mode: row.mode }
      ) as TurnToolDecision;
      expect(filteredTurnToolNames(row.allowed, decision), row.name).toEqual(row.expected);
    }
    for (const row of toolFilterFixture.disallowedToolReason as Row[]) {
      expect(
        disallowedToolReason(row.toolName, {
          profile: row.profile,
          allowed: new Set(row.allowed),
          allowedOutsidePlan: new Set(row.allowedOutsidePlan),
        }),
        row.name,
      ).toBe(row.expected);
    }
  });

  it("extracts QA shell output shapes exactly like the fixtures", () => {
    for (const row of qaOutputMetadataFixture.extractionCases as Row[]) {
      expect(extractShellToolOutputForQA(row.input as never), row.name).toEqual(row.expected);
    }
  });

  it("creates JS, cargo, pytest and go QA output metadata exactly like the fixtures", () => {
    for (const row of qaOutputMetadataFixture.jsCases as Row[]) {
      expect(createJsTestOutputMetadata(row.capture, row.output), row.name).toEqual(row.expected);
    }
    for (const row of qaOutputMetadataFixture.cargoCases as Row[]) {
      expect(createCargoTestOutputMetadata(row.capture, row.output), row.name).toEqual(
        row.expected,
      );
    }
    for (const row of qaOutputMetadataFixture.pytestCases as Row[]) {
      expect(createPytestTestOutputMetadata(row.capture, row.output), row.name).toEqual(
        row.expected,
      );
    }
    for (const row of qaOutputMetadataFixture.goCases as Row[]) {
      expect(createGoTestOutputMetadata(row.capture, row.output), row.name).toEqual(row.expected);
    }
  });

  it("captures JS, cargo, pytest and go QA output metadata exactly like the fixtures", () => {
    for (const row of qaOutputMetadataFixture.captureJsCases as Row[]) {
      expect(captureJsTestOutputMetadata(row.input as never), row.name).toEqual(row.expected);
    }
    for (const row of qaOutputMetadataFixture.captureCargoCases as Row[]) {
      expect(captureCargoTestOutputMetadata(row.input as never), row.name).toEqual(row.expected);
    }
    for (const row of qaOutputMetadataFixture.capturePytestCases as Row[]) {
      expect(capturePytestTestOutputMetadata(row.input as never), row.name).toEqual(row.expected);
    }
    for (const row of qaOutputMetadataFixture.captureGoCases as Row[]) {
      expect(captureGoTestOutputMetadata(row.input as never), row.name).toEqual(row.expected);
    }
  });

  it("recognizes read-only inspection commands exactly like the fixtures", () => {
    for (const row of qaReadonlyInspectionFixture.cases as Row[]) {
      expect(
        recognizeReadOnlyInspectionCommand(row.input.toolName, row.input.command),
        row.name,
      ).toBe(row.expected);
    }
  });

  it("matches rule globs exactly like the fixtures", () => {
    for (const row of ruleScopingFixture.globCases as Row[]) {
      expect(ruleGlobMatches(row.patterns, row.path), row.name).toBe(row.expected);
    }
  });

  it("applies intelligent rule descriptions exactly like the fixtures", () => {
    for (const row of ruleScopingFixture.intelligentCases as Row[]) {
      expect(intelligentRuleApplies(row.description, row.query), row.name).toBe(row.expected);
    }
  });

  it("parses mdc frontmatter exactly like the fixtures", () => {
    for (const row of ruleScopingFixture.frontmatterCases as Row[]) {
      const parsed = parseMdcFrontmatter(row.text);
      expect(parsed, row.name).toEqual(row.expected);
      expect(Object.keys(parsed.data), `${row.name} key order`).toEqual(row.expectedKeyOrder);
    }
  });

  it("filters and formats compaction evidence exactly like the fixtures", () => {
    for (const row of compactionPreservationFixture.evidenceFilterCases as Row[]) {
      const items = decodeSpecialNumbers(row.items) as PreservedEvidence[];
      const actual = filterPreservedEvidence(
        items,
        (row.allowedCategories ?? undefined) as never,
        decodeSpecialNumbers(row.customRules ?? undefined) as never,
      );
      expect(
        actual.map((item) => item.id),
        row.name,
      ).toEqual(row.expectedIds);
    }
    for (const row of compactionPreservationFixture.evidenceFormatCases as Row[]) {
      const evidence = decodeSpecialNumbers(row.evidence) as PreservedEvidence[];
      expect(formatPreservedEvidenceMarkdown(evidence), row.name).toBe(row.expected);
    }
  });

  it("renders compaction preservation markdown exactly like the fixtures", () => {
    for (const row of compactionPreservationFixture.preservationCases as Row[]) {
      expect(buildPreservationMarkdown(row.input as never), `${row.name} markdown`).toBe(
        row.expectedMarkdown,
      );
      expect(
        appendPreservationToSummary(row.nativeSummary, row.input as never),
        `${row.name} appended`,
      ).toBe(row.expectedAppended);
    }
  });

  it("evaluates tool result spill policy exactly like the fixtures", () => {
    for (const row of toolResultSpillFixture.evaluationCases as Row[]) {
      expect(evaluateToolSpill(row.toolName, row.output, row.customPolicy), row.name).toEqual(
        row.expected,
      );
    }
  });

  it("generates tool result spill previews exactly like the fixtures", () => {
    for (const row of toolResultSpillFixture.previewCases as Row[]) {
      const record = {
        id: row.id,
        sessionId: "session",
        runId: "run",
        workspaceId: "workspace",
        toolName: "bash",
        fullContent: row.fullContent,
        contentHash: "hash",
        sizeBytes: row.sizeBytes,
        lineCount: row.fullContent.split("\n").length,
        spilledAt: "2026-01-01T00:00:00.000Z",
        lastAccessedAt: 0,
        isError: false,
        spillReason: "byte_limit_exceeded",
      } as SpilledToolResult;
      const actual = generateSpillPreview(record, row.policy as ToolResultPolicy);
      const comparable = row.expectedContainsLoneSurrogate
        ? new TextDecoder().decode(new TextEncoder().encode(actual))
        : actual;
      expect(comparable, row.name).toBe(row.expected);
    }
  });

  it("fingerprints tool arguments exactly like the fixtures", () => {
    for (const row of repeatGuardsFixture.fingerprintCases as Row[]) {
      const args = decodeRepeatGuardValues(row.args);
      expect(fingerprintToolArgs(args), row.name).toBe(row.expected);
    }
  });

  it("detects repeat tools exactly like the fixtures", () => {
    for (const row of repeatGuardsFixture.repeatToolsCases as Row[]) {
      const actual = detectRepeatTools(
        decodeRepeatGuardValues(row.invocations) as ToolInvocation[],
        decodeRepeatGuardValues(row.configOverrides) as Partial<RepeatGuardConfig> | undefined,
        decodeRepeatGuardValues(row.now) as number,
      );
      expect(actual, row.name).toEqual(row.expected);
    }
  });

  it("detects unproductive tool repeats exactly like the fixtures", () => {
    for (const row of repeatGuardsFixture.unproductiveCases as Row[]) {
      const actual = detectUnproductiveToolRepeat(
        decodeRepeatGuardValues(row.invocations) as ToolInvocation[],
        row.toolName,
        decodeRepeatGuardValues(row.args),
        decodeRepeatGuardValues(row.configOverrides) as Partial<RepeatGuardConfig> | undefined,
        decodeRepeatGuardValues(row.now) as number,
      );
      expect(actual ?? null, row.name).toEqual(row.expected);
    }
  });

  it("detects repeat hypotheses exactly like the fixtures", () => {
    for (const row of repeatGuardsFixture.hypothesisCases as Row[]) {
      const actual = detectRepeatHypothesis(
        decodeRepeatGuardValues(row.attempts) as AdaptiveFailureAttempt[],
        decodeRepeatGuardValues(row.configOverrides) as Partial<RepeatGuardConfig> | undefined,
      );
      expect(actual, row.name).toEqual(row.expected);
    }
  });

  it("detects failure loops exactly like the fixtures", () => {
    for (const row of repeatGuardsFixture.failureLoopCases as Row[]) {
      const input: Row = {
        attempts: decodeRepeatGuardValues(row.attempts) as AdaptiveFailureAttempt[],
        repeatTools: decodeRepeatGuardValues(row.repeatTools) as RepeatPattern[],
        configOverrides: decodeRepeatGuardValues(row.configOverrides),
      };
      if ("hypothesisAnalysis" in row) {
        input.hypothesisAnalysis = decodeRepeatGuardValues(
          row.hypothesisAnalysis,
        ) as HypothesisRepeatAnalysis;
      }
      expect(
        detectFailureLoop(input as Parameters<typeof detectFailureLoop>[0]) ?? null,
        row.name,
      ).toEqual(row.expected);
    }
  });

  it("resolves compaction policies and metrics exactly like the fixtures", () => {
    for (const row of turnTokenBudgetFixture.compactionPolicy as Row[]) {
      expect(JSON.stringify(getCompactionPolicy(row.modelId, row.contextWindow)), row.name).toBe(
        JSON.stringify(row.expected),
      );
    }
    for (const row of turnTokenBudgetFixture.compactionMetrics as Row[]) {
      expect(
        JSON.stringify(calculateCompactionMetrics(row.policy, row.currentTokens)),
        row.name,
      ).toBe(JSON.stringify(row.expected));
    }
  });

  it("extracts rule and memory envelopes exactly like the fixtures", () => {
    for (const row of turnTokenBudgetFixture.rulesBlocks as Row[]) {
      expect(rulesBlocksFromSystemPrompt(row.systemPrompt), row.name).toEqual(row.expected);
    }
    for (const row of turnTokenBudgetFixture.projectMemoryBlocks as Row[]) {
      expect(projectMemoryBlocksFromMessages(row.messages), row.name).toEqual(row.expected);
    }
  });

  it("estimates pi messages and memory budget exactly like the fixtures", () => {
    for (const row of turnTokenBudgetFixture.piMessageTokens as Row[]) {
      expect(estimatePiMessageTokens(row.message), row.name).toBe(row.expected);
    }
    for (const row of turnTokenBudgetFixture.remainingMemoryBudget as Row[]) {
      expect(
        remainingMemoryTokenBudget(row.estimate, row.requestedMemoryBudgetTokens),
        row.name,
      ).toBe(row.expected);
    }
  });

  it("estimates aggregate turn token budgets exactly like the fixtures", () => {
    for (const row of turnTokenBudgetFixture.estimateTurnTokenBudget as Row[]) {
      expect(JSON.stringify(estimateTurnTokenBudget(row.input)), row.name).toBe(
        JSON.stringify(row.expected),
      );
    }
  });

  it("prunes duplicate tool results exactly like the fixtures", () => {
    for (const row of compactionPrunerFixture.duplicateCases as Row[]) {
      const actual =
        "allowedToolNames" in row
          ? pruneDuplicateToolResults(row.messages, new Set(row.allowedToolNames))
          : pruneDuplicateToolResults(row.messages);
      expect(JSON.stringify(actual.messages), row.name).toBe(JSON.stringify(row.expected.messages));
      expect(actual.prunedCount, row.name).toBe(row.expected.prunedCount);
      expect(actual.measuredContextBytesRemoved, row.name).toBe(
        row.expected.measuredContextBytesRemoved,
      );
      expect(actual.estimatedTokensSaved, row.name).toBe(row.expected.estimatedTokensSaved);
    }
  });

  it("estimates prune tokens exactly like the fixtures", () => {
    for (const row of compactionPrunerFixture.estimateCases as Row[]) {
      expect(estimatePruneTokens(row.text), row.text).toBe(row.expected);
    }
  });

  it("identifies structural prune candidates exactly like the fixtures", () => {
    for (const row of compactionPrunerFixture.identifyCases as Row[]) {
      vi.spyOn(Date, "now").mockReturnValue(row.nowMs);
      const options: { minCandidateBytes?: number; neverPrunePaths?: string[] } = {};
      if ("minCandidateBytes" in row) options.minCandidateBytes = row.minCandidateBytes;
      if ("neverPrunePaths" in row) options.neverPrunePaths = row.neverPrunePaths;
      expect(JSON.stringify(identifyPruneCandidates(row.messages, options)), row.name).toBe(
        JSON.stringify(row.expected),
      );
    }
  });

  it("selects structural prune candidates exactly like the fixtures", () => {
    for (const row of compactionPrunerFixture.pruneCases as Row[]) {
      const actual = pruneCandidates(row.candidates, row.targetTokensToSave);
      expect(actual.prunedIds, row.name).toEqual(row.expected.prunedIds);
      expect(actual.savedBytes, row.name).toBe(row.expected.savedBytes);
      expect(actual.savedTokens, row.name).toBe(row.expected.savedTokens);
      expect([...actual.replacements.entries()], row.name).toEqual(row.expected.replacementEntries);
    }
  });
});
