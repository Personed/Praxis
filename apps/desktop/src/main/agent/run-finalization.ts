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
