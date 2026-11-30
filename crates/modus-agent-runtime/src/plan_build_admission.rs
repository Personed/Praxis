//! Pure PlanBuild admission decisions of the agent runtime.

use crate::turn_activity::{BoolRead, StatusRead};

pub struct PlanBuildStartBusyReads<'a> {
    pub current_run_exists: bool,
    pub is_retry_run: bool,
    pub preflight_reserved: BoolRead<'a>,
    pub pending_intent_gate: BoolRead<'a>,
    pub streaming: BoolRead<'a>,
    pub compacting: BoolRead<'a>,
    pub output_tracker_reserved: BoolRead<'a>,
    pub plan_building: BoolRead<'a>,
    pub persisted_status: StatusRead<'a>,
}

/// Whether a validated PlanBuild start still faces incompatible live work.
pub fn plan_build_start_busy_blocked(reads: &mut PlanBuildStartBusyReads<'_>) -> bool {
    (reads.current_run_exists && !reads.is_retry_run)
        || (reads.preflight_reserved)()
        || (reads.pending_intent_gate)()
        || ((reads.streaming)() && !reads.is_retry_run)
        || ((reads.compacting)() && !reads.is_retry_run)
        || ((reads.output_tracker_reserved)() && !reads.is_retry_run)
        || ((reads.plan_building)() && !reads.is_retry_run)
        || ((reads.persisted_status)().as_deref() == Some("running") && !reads.is_retry_run)
}
