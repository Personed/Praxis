/** Pure PlanBuild admission decisions shared with the Rust runtime foundation. */

export type PlanBuildStartBusyReads = {
  currentRunExists: boolean;
  isRetryRun: boolean;
  preflightReserved: () => boolean;
  pendingIntentGate: () => boolean;
  streaming: () => boolean;
  compacting: () => boolean;
  outputTrackerReserved: () => boolean;
  planBuilding: () => boolean;
  persistedStatus: () => string | undefined;
};

/** Whether a validated PlanBuild start still faces incompatible live work. */
export function planBuildStartBusyBlocked(reads: PlanBuildStartBusyReads): boolean {
  return Boolean(
    (reads.currentRunExists && !reads.isRetryRun) ||
      reads.preflightReserved() ||
      reads.pendingIntentGate() ||
      (reads.streaming() && !reads.isRetryRun) ||
      (reads.compacting() && !reads.isRetryRun) ||
      (reads.outputTrackerReserved() && !reads.isRetryRun) ||
      (reads.planBuilding() && !reads.isRetryRun) ||
      (reads.persistedStatus() === "running" && !reads.isRetryRun),
  );
}
