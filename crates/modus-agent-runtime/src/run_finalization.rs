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

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TurnTerminalOutcome {
    Cancelled,
    Inactive,
    ModelError { turn_error: String },
    CompletionCandidate,
    MissingOutputError,
}

/// Initial terminal classification after pi's turn loop exits. Cancellation and
/// assistant-error probes stay lazy so inactive rows do not perform extra reads.
pub fn classify_turn_terminal_outcome(
    persisted_status: Option<&str>,
    cancellation_requested: impl FnOnce() -> bool,
    turn_error: impl FnOnce() -> Option<String>,
    has_visible_output: bool,
) -> TurnTerminalOutcome {
    if persisted_status == Some("cancelled") {
        return TurnTerminalOutcome::Cancelled;
    }
    if persisted_status != Some("running") {
        return TurnTerminalOutcome::Inactive;
    }
    if cancellation_requested() {
        return TurnTerminalOutcome::Cancelled;
    }
    if let Some(turn_error) = turn_error().filter(|message| !message.is_empty()) {
        return TurnTerminalOutcome::ModelError { turn_error };
    }
    if has_visible_output {
        TurnTerminalOutcome::CompletionCandidate
    } else {
        TurnTerminalOutcome::MissingOutputError
    }
}

/// Terminal run-event metadata: include usage only after the provider reported it.
pub fn run_response_metadata(
    has_reported_usage: bool,
    token_usage: &serde_json::Value,
    response_model: Option<&serde_json::Value>,
) -> serde_json::Value {
    let mut metadata = serde_json::Map::new();
    if has_reported_usage {
        metadata.insert("tokenUsage".to_owned(), token_usage.clone());
    }
    if let Some(response_model) = response_model {
        metadata.insert("responseModel".to_owned(), response_model.clone());
    }
    serde_json::Value::Object(metadata)
}
