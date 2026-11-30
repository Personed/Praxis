//! Host-independent gates for closing durable runs left open by a dead process.

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct OrphanReconciliationFacts {
    pub plan_build_reserved: bool,
    pub preflight_reserved: bool,
    pub is_streaming: bool,
    pub is_compacting: bool,
}

pub fn may_reconcile_orphaned_runs(facts: OrphanReconciliationFacts) -> bool {
    !facts.plan_build_reserved
        && !facts.preflight_reserved
        && !facts.is_streaming
        && !facts.is_compacting
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OrphanIdleSettlementFacts {
    pub has_output_tracker: bool,
    pub is_streaming: bool,
    pub is_compacting: bool,
    pub persisted_status: Option<String>,
    pub open_run_count: usize,
}

pub fn should_settle_session_idle_after_orphan_closure(facts: &OrphanIdleSettlementFacts) -> bool {
    !facts.has_output_tracker
        && !facts.is_streaming
        && !facts.is_compacting
        && facts.persisted_status.as_deref() == Some("running")
        && facts.open_run_count == 0
}
