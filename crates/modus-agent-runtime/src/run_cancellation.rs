//! Pure cancellation-state decisions of the agent runtime.

/// Mirrors JavaScript `||` short-circuiting: a live cancellation never reads persisted state.
pub fn is_run_cancellation_requested(
    cancelling: bool,
    persisted_status: impl FnOnce() -> Option<String>,
) -> bool {
    if cancelling {
        return true;
    }
    persisted_status().as_deref() == Some("cancelled")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RunFailureResolution {
    Missing,
    Cancelled,
    Failed,
}

/// How the turn failure path resolves after re-reading the durable run row.
pub fn resolve_run_failure(
    run_exists: bool,
    persisted_status: Option<&str>,
    cancelling: bool,
) -> RunFailureResolution {
    if !run_exists {
        return RunFailureResolution::Missing;
    }
    if persisted_status == Some("cancelled") || cancelling {
        return RunFailureResolution::Cancelled;
    }
    RunFailureResolution::Failed
}

/// Mirrors the lazy persisted-row read used after aborting a session tree.
pub fn should_cleanup_run_processes_after_abort(
    has_active_run: bool,
    runtime_was_loaded: bool,
    persisted_status: impl FnOnce() -> Option<String>,
) -> bool {
    has_active_run && (runtime_was_loaded || persisted_status().as_deref() == Some("cancelled"))
}

/// The finalizer may idle the session unless a terminal error/cancel state won.
pub fn should_mark_session_idle_after_turn(persisted_status: Option<&str>) -> bool {
    persisted_status != Some("error") && persisted_status != Some("cancelled")
}
