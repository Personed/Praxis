/** Pure turn-boundary admission/ownership decisions shared with Rust. */

/** A prompt may skip its preflight reservation only when joining the live turn. */
export function shouldReservePromptPreflight(input: {
  isStreaming: boolean;
  delivery: string;
  hasOutputTracker: boolean;
}): boolean {
  return !(input.isStreaming && (input.delivery !== "normal" || input.hasOutputTracker));
}

export type StreamingTurnAdmission = "join" | "join-as-follow-up" | "new-run";

/** Authoritative boundary between joining pi's live turn and opening a new run. */
export function streamingTurnAdmission(input: {
  hasPlanBuildStart: boolean;
  delivery: string;
  isStreaming: boolean;
  hasOutputTracker: boolean;
}): StreamingTurnAdmission {
  if (!input.hasPlanBuildStart && input.delivery !== "normal" && input.isStreaming) return "join";
  if (
    !input.hasPlanBuildStart &&
    input.delivery === "normal" &&
    input.isStreaming &&
    input.hasOutputTracker
  ) {
    return "join-as-follow-up";
  }
  return "new-run";
}

export type PostAbortOwnershipReads = {
  hadActiveRun: boolean;
  activeRunNowMatches: () => boolean;
  outputTrackerCompatible: () => boolean;
  noActiveRunNow: () => boolean;
  noOutputTrackerNow: () => boolean;
  persistedStatus: () => string | undefined;
};

/** Whether abort still owns the session after pi finishes unwinding. */
export function sessionOwnershipAfterAbort(reads: PostAbortOwnershipReads): boolean {
  if (!reads.hadActiveRun) return reads.noActiveRunNow() && reads.noOutputTrackerNow();
  return (
    (reads.activeRunNowMatches() && reads.outputTrackerCompatible()) ||
    (reads.noActiveRunNow() &&
      reads.noOutputTrackerNow() &&
      reads.persistedStatus() === "cancelled")
  );
}

export type ContinuationStopReads = {
  cancelling: boolean;
  persistedStatus: () => string | undefined;
  hasQueuedInput: () => boolean;
};

/** Harness continuations stop before cancellation, non-running rows, or queued input. */
export function shouldStopHarnessContinuation(reads: ContinuationStopReads): boolean {
  return reads.cancelling || reads.persistedStatus() !== "running" || reads.hasQueuedInput();
}

export type IntentGateOwnershipReads = {
  pendingGateOwned: () => boolean;
  preflightReservationHeld: () => boolean;
  signalAborted: () => boolean;
  activeRunMatches: () => boolean;
  persistedStatus: () => string | undefined;
};

/** Whether an answered intent gate still owns the live run it was registered for. */
export function intentGateStillOwnsRun(reads: IntentGateOwnershipReads): boolean {
  return (
    reads.pendingGateOwned() &&
    reads.preflightReservationHeld() &&
    !reads.signalAborted() &&
    reads.activeRunMatches() &&
    reads.persistedStatus() === "running"
  );
}
