/** Pure turn-activity and compaction gates shared with the Rust runtime foundation. */

export type SessionBusyReads = {
  planBuildReserved: () => boolean;
  preflightReserved: () => boolean;
  outputTrackerReserved: () => boolean;
  pendingIntentGate: () => boolean;
  activeRun: () => boolean;
  persistedStatus: () => string | undefined;
  streaming: () => boolean;
  compacting: () => boolean;
};

export type CompactionGateReads = SessionBusyReads;

export type CompactionPostResumeReads = CompactionGateReads & {
  preflightReservationMatches: () => boolean;
  idle: () => boolean;
};

/** Shared lazy busy/reserved gate; read order is part of the contract. */
export function sessionBusyOrReserved(reads: SessionBusyReads): boolean {
  return Boolean(
    reads.planBuildReserved() ||
      reads.preflightReserved() ||
      reads.outputTrackerReserved() ||
      reads.pendingIntentGate() ||
      reads.activeRun() ||
      reads.persistedStatus() === "running" ||
      reads.streaming() ||
      reads.compacting(),
  );
}

/** First cheap/manual compaction gate. */
export function compactionPreAdmissionBlocked(reads: CompactionGateReads): boolean {
  return sessionBusyOrReserved(reads);
}

/** Post-resume gate, whose persisted/live read order differs from pre-admission. */
export function compactionPostResumeBlocked(reads: CompactionPostResumeReads): boolean {
  return Boolean(
    !reads.preflightReservationMatches() ||
      reads.planBuildReserved() ||
      reads.activeRun() ||
      reads.outputTrackerReserved() ||
      reads.pendingIntentGate() ||
      reads.persistedStatus() === "running" ||
      reads.streaming() ||
      reads.compacting() ||
      !reads.idle(),
  );
}

export type ActiveTurnReads = {
  outputTrackerReserved: () => boolean;
  preflightReserved: () => boolean;
  runningBackgroundTask: () => boolean;
  streamingOrCompactingRuntime: () => boolean;
};

/** Cross-runtime busy signal used by updater admission; scan lazily. */
export function hasActiveTurnWork(reads: ActiveTurnReads): boolean {
  return (
    reads.outputTrackerReserved() ||
    reads.preflightReserved() ||
    reads.runningBackgroundTask() ||
    reads.streamingOrCompactingRuntime()
  );
}

/** Project Memory records only a compaction that actually completed. */
export function shouldRecordProjectMemoryCompaction(input: {
  aborted: boolean;
  willRetry: boolean;
  failed: boolean;
}): boolean {
  return !(input.aborted || input.willRetry || input.failed);
}
