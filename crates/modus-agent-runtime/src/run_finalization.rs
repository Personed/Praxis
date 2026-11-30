//! Pure run-finalization decisions of the agent runtime.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExclusiveStartFailureResolution {
    PreserveStarted,
    Ignore,
    Cancelled,
    Failed,
}

/// Resolution for a failed exclusive/PlanBuild start; persisted state stays lazy.
pub fn resolve_exclusive_start_failure(
    preserve_started_delivery_for_retry: bool,
    has_started_row: bool,
    persisted_status: impl FnOnce() -> Option<String>,
    cancelling: impl FnOnce() -> bool,
) -> ExclusiveStartFailureResolution {
    if preserve_started_delivery_for_retry && has_started_row {
        return ExclusiveStartFailureResolution::PreserveStarted;
    }
    if persisted_status().as_deref() != Some("running") {
        return ExclusiveStartFailureResolution::Ignore;
    }
    if cancelling() {
        ExclusiveStartFailureResolution::Cancelled
    } else {
        ExclusiveStartFailureResolution::Failed
    }
}

/// Whether cancellation cleanup owns the active session for this run.
pub fn active_session_ownership_for_run(
    tracker_owned: bool,
    active_run_matches: impl FnOnce() -> bool,
) -> bool {
    tracker_owned && active_run_matches()
}

/// A cancelled intent run only emits/updates when the durable row is still running.
pub fn should_mark_intent_run_cancelled(persisted_status: Option<&str>) -> bool {
    persisted_status == Some("running")
}
