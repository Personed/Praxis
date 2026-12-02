import type {
  AgentEvent,
  AgentResponseModel,
  AgentRunTokenUsage,
  HarnessDeliveryAssessment,
  WorkingChangeStats,
} from "../../shared/contracts";

/** Pure run-finalization decisions shared with the Rust runtime foundation. */

export type ExclusiveStartFailureResolution =
  | "preserve-started"
  | "ignore"
  | "cancelled"
  | "failed";

/** Resolution for a failed exclusive/PlanBuild start; persisted state stays lazy. */
export function resolveExclusiveStartFailure(input: {
  preserveStartedDeliveryForRetry?: boolean | undefined;
  hasStartedRow: boolean;
  persistedStatus: () => string | undefined;
  cancelling: () => boolean;
}): ExclusiveStartFailureResolution {
  if (input.preserveStartedDeliveryForRetry && input.hasStartedRow) return "preserve-started";
  if (input.persistedStatus() !== "running") return "ignore";
  return input.cancelling() ? "cancelled" : "failed";
}

/** Whether cancellation cleanup owns the active session for this run. */
export function activeSessionOwnershipForRun(
  trackerOwned: boolean,
  activeRunMatches: () => boolean,
): boolean {
  return trackerOwned && activeRunMatches();
}

/** A cancelled intent run only emits/updates when the durable row is still running. */
export function shouldMarkIntentRunCancelled(persistedStatus: string | undefined): boolean {
  return persistedStatus === "running";
}

export type TurnTerminalOutcome =
  | { kind: "cancelled" }
  | { kind: "inactive" }
  | { kind: "model-error"; turnError: string }
  | { kind: "completion-candidate" }
  | { kind: "missing-output-error" };

/**
 * Initial terminal classification after pi's turn loop exits. Cancellation and
 * assistant-error probes stay lazy so inactive rows do not perform extra reads.
 */
export function classifyTurnTerminalOutcome(input: {
  persistedStatus: string | undefined;
  cancellationRequested: () => boolean;
  turnError: () => string | undefined;
  hasVisibleOutput: boolean;
}): TurnTerminalOutcome {
  if (input.persistedStatus === "cancelled") return { kind: "cancelled" };
  if (input.persistedStatus !== "running") return { kind: "inactive" };
  if (input.cancellationRequested()) return { kind: "cancelled" };
  const turnError = input.turnError();
  if (turnError) return { kind: "model-error", turnError };
  return input.hasVisibleOutput
    ? { kind: "completion-candidate" }
    : { kind: "missing-output-error" };
}

/** Terminal run-event metadata: include usage only after the provider reported it. */
export function runResponseMetadata(input: {
  hasReportedUsage: boolean;
  tokenUsage: AgentRunTokenUsage;
  responseModel?: AgentResponseModel | undefined;
}): { tokenUsage?: AgentRunTokenUsage; responseModel?: AgentResponseModel } {
  return {
    ...(input.hasReportedUsage ? { tokenUsage: input.tokenUsage } : {}),
    ...(input.responseModel ? { responseModel: input.responseModel } : {}),
  };
}

/** Delivery uncertainty downgrades only accepted delivery; tracked failures stay authoritative. */
export function deliveryAssessmentWithUncertainty(input: {
  assessment: HarnessDeliveryAssessment;
  deliveryUncertain?: boolean | undefined;
}): HarnessDeliveryAssessment {
  if (!input.deliveryUncertain) return input.assessment;
  return {
    status: input.assessment.status === "accepted" ? "unverified" : input.assessment.status,
    reasonCodes: [...input.assessment.reasonCodes, "instruction_delivery_unobserved"],
  };
}

type RunResponseMetadataPayload = {
  tokenUsage?: AgentRunTokenUsage;
  responseModel?: AgentResponseModel;
};

/** Exact terminal `run.completed` payload; a diff is attached only when nonempty. */
export function runCompletedEventPayload(input: {
  sessionId: string;
  runId: string;
  delivery: HarnessDeliveryAssessment;
  changes?: WorkingChangeStats | undefined;
  metadata: RunResponseMetadataPayload;
}): Extract<AgentEvent, { type: "run.completed" }> {
  return {
    type: "run.completed",
    sessionId: input.sessionId,
    runId: input.runId,
    delivery: input.delivery,
    ...(input.changes && input.changes.fileCount > 0 ? { changes: input.changes } : {}),
    ...input.metadata,
  };
}

/** Exact terminal `run.failed` payload. */
export function runFailedEventPayload(input: {
  sessionId: string;
  runId: string;
  message: string;
  metadata?: RunResponseMetadataPayload | undefined;
}): Extract<AgentEvent, { type: "run.failed" }> {
  return {
    type: "run.failed",
    sessionId: input.sessionId,
    runId: input.runId,
    message: input.message,
    ...input.metadata,
  };
}

/** Settled QA scope from the best-effort workspace diff. */
export function settledRunChangeScope(changes: WorkingChangeStats | undefined): {
  changedPaths: string[];
  changedScopeKnown: boolean;
} {
  return {
    changedScopeKnown: changes !== undefined && !changes.truncated,
    changedPaths: changes?.files.map((file) => file.path) ?? [],
  };
}

/** QA is re-emitted only when the newest restore row differs from the row QA last saw. */
export function shouldReemitHarnessQaAfterRestore(input: {
  latestRestoreRowId?: number | undefined;
  lastQaRestoreRowId?: number | undefined;
}): boolean {
  return input.latestRestoreRowId !== input.lastQaRestoreRowId;
}

/** Exact terminal `run.cancelled` payload. */
export function runCancelledEventPayload(input: {
  sessionId: string;
  runId: string;
  metadata?: RunResponseMetadataPayload | undefined;
}): Extract<AgentEvent, { type: "run.cancelled" }> {
  return {
    type: "run.cancelled",
    sessionId: input.sessionId,
    runId: input.runId,
    ...input.metadata,
  };
}

/** Exact terminal companion `runtime.error` payload. */
export function runtimeErrorEventPayload(input: {
  sessionId: string;
  message: string;
}): Extract<AgentEvent, { type: "runtime.error" }> {
  return { type: "runtime.error", sessionId: input.sessionId, message: input.message };
}

/** Turn-end checkpoint capture starts at most once, only for a live persisted run. */
export function shouldAttemptTurnEndCapture(input: {
  hasRunCheckpoint: boolean;
  turnEndAttempted: boolean;
  runExists: () => boolean;
}): boolean {
  if (!input.hasRunCheckpoint || input.turnEndAttempted) return false;
  return input.runExists();
}
