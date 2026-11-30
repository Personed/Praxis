//! Pure turn-activity and compaction gates of the agent runtime.

pub type BoolRead<'a> = Box<dyn FnMut() -> bool + 'a>;
pub type StatusRead<'a> = Box<dyn FnMut() -> Option<String> + 'a>;

/// Lazily read compaction inputs. Read order is part of the host contract.
pub struct CompactionGateReads<'a> {
    pub plan_build_reserved: BoolRead<'a>,
    pub preflight_reserved: BoolRead<'a>,
    pub output_tracker_reserved: BoolRead<'a>,
    pub pending_intent_gate: BoolRead<'a>,
    pub active_run: BoolRead<'a>,
    pub persisted_status: StatusRead<'a>,
    pub streaming: BoolRead<'a>,
    pub compacting: BoolRead<'a>,
    pub preflight_reservation_matches: BoolRead<'a>,
    pub idle: BoolRead<'a>,
}

/// Shared lazy busy/reserved gate; read order is part of the contract.
pub fn session_busy_or_reserved(reads: &mut CompactionGateReads<'_>) -> bool {
    (reads.plan_build_reserved)()
        || (reads.preflight_reserved)()
        || (reads.output_tracker_reserved)()
        || (reads.pending_intent_gate)()
        || (reads.active_run)()
        || (reads.persisted_status)().as_deref() == Some("running")
        || (reads.streaming)()
        || (reads.compacting)()
}

/// First cheap/manual compaction gate.
pub fn compaction_pre_admission_blocked(reads: &mut CompactionGateReads<'_>) -> bool {
    session_busy_or_reserved(reads)
}

/// Post-resume gate, whose persisted/live read order differs from pre-admission.
pub fn compaction_post_resume_blocked(reads: &mut CompactionGateReads<'_>) -> bool {
    !(reads.preflight_reservation_matches)()
        || (reads.plan_build_reserved)()
        || (reads.active_run)()
        || (reads.output_tracker_reserved)()
        || (reads.pending_intent_gate)()
        || (reads.persisted_status)().as_deref() == Some("running")
        || (reads.streaming)()
        || (reads.compacting)()
        || !(reads.idle)()
}

pub struct ActiveTurnReads<'a> {
    pub output_tracker_reserved: BoolRead<'a>,
    pub preflight_reserved: BoolRead<'a>,
    pub running_background_task: BoolRead<'a>,
    pub streaming_or_compacting_runtime: BoolRead<'a>,
}

/// Cross-runtime busy signal used by updater admission; scan lazily.
pub fn has_active_turn_work(reads: &mut ActiveTurnReads<'_>) -> bool {
    (reads.output_tracker_reserved)()
        || (reads.preflight_reserved)()
        || (reads.running_background_task)()
        || (reads.streaming_or_compacting_runtime)()
}

/// Project Memory records only a compaction that actually completed.
pub fn should_record_project_memory_compaction(
    aborted: bool,
    will_retry: bool,
    failed: bool,
) -> bool {
    !(aborted || will_retry || failed)
}
