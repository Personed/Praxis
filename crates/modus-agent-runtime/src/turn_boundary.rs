//! Pure turn-boundary admission and ownership decisions of the agent runtime.

pub type BoolRead<'a> = Box<dyn FnMut() -> bool + 'a>;
pub type StatusRead<'a> = Box<dyn FnMut() -> Option<String> + 'a>;

/// A prompt may skip its preflight reservation only when joining the live turn.
pub fn should_reserve_prompt_preflight(
    is_streaming: bool,
    delivery: &str,
    has_output_tracker: bool,
) -> bool {
    !(is_streaming && (delivery != "normal" || has_output_tracker))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StreamingTurnAdmission {
    Join,
    JoinAsFollowUp,
    NewRun,
}

/// Authoritative boundary between joining pi's live turn and opening a new run.
pub fn streaming_turn_admission(
    has_plan_build_start: bool,
    delivery: &str,
    is_streaming: bool,
    has_output_tracker: bool,
) -> StreamingTurnAdmission {
    if !has_plan_build_start && delivery != "normal" && is_streaming {
        return StreamingTurnAdmission::Join;
    }
    if !has_plan_build_start && delivery == "normal" && is_streaming && has_output_tracker {
        return StreamingTurnAdmission::JoinAsFollowUp;
    }
    StreamingTurnAdmission::NewRun
}

pub struct PostAbortOwnershipReads<'a> {
    pub had_active_run: bool,
    pub active_run_now_matches: BoolRead<'a>,
    pub output_tracker_compatible: BoolRead<'a>,
    pub no_active_run_now: BoolRead<'a>,
    pub no_output_tracker_now: BoolRead<'a>,
    pub persisted_status: StatusRead<'a>,
}

/// Whether abort still owns the session after pi finishes unwinding.
pub fn session_ownership_after_abort(reads: &mut PostAbortOwnershipReads<'_>) -> bool {
    if !reads.had_active_run {
        return (reads.no_active_run_now)() && (reads.no_output_tracker_now)();
    }
    ((reads.active_run_now_matches)() && (reads.output_tracker_compatible)())
        || ((reads.no_active_run_now)()
            && (reads.no_output_tracker_now)()
            && (reads.persisted_status)().as_deref() == Some("cancelled"))
}

pub struct ContinuationStopReads<'a> {
    pub cancelling: bool,
    pub persisted_status: StatusRead<'a>,
    pub has_queued_input: BoolRead<'a>,
}

/// Harness continuations stop before cancellation, non-running rows, or queued input.
pub fn should_stop_harness_continuation(reads: &mut ContinuationStopReads<'_>) -> bool {
    reads.cancelling
        || (reads.persisted_status)().as_deref() != Some("running")
        || (reads.has_queued_input)()
}

pub struct IntentGateOwnershipReads<'a> {
    pub pending_gate_owned: BoolRead<'a>,
    pub preflight_reservation_held: BoolRead<'a>,
    pub signal_aborted: BoolRead<'a>,
    pub active_run_matches: BoolRead<'a>,
    pub persisted_status: StatusRead<'a>,
}

/// Whether an answered intent gate still owns the live run it was registered for.
pub fn intent_gate_still_owns_run(reads: &mut IntentGateOwnershipReads<'_>) -> bool {
    (reads.pending_gate_owned)()
        && (reads.preflight_reservation_held)()
        && !(reads.signal_aborted)()
        && (reads.active_run_matches)()
        && (reads.persisted_status)().as_deref() == Some("running")
}
