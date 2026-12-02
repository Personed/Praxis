import type { AgentResponseModel, AgentRunTokenUsage } from "../../shared/contracts";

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
