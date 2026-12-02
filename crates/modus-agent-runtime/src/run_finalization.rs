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

/// Delivery uncertainty downgrades only accepted delivery; tracked failures stay authoritative.
pub fn delivery_assessment_with_uncertainty(
    assessment: &serde_json::Value,
    delivery_uncertain: bool,
) -> serde_json::Value {
    if !delivery_uncertain {
        return assessment.clone();
    }
    let mut adjusted = assessment.clone();
    if let Some(object) = adjusted.as_object_mut() {
        if object.get("status").and_then(serde_json::Value::as_str) == Some("accepted") {
            object.insert(
                "status".to_owned(),
                serde_json::Value::String("unverified".to_owned()),
            );
        }
        if let Some(serde_json::Value::Array(reason_codes)) = object.get_mut("reasonCodes") {
            reason_codes.push(serde_json::Value::String(
                "instruction_delivery_unobserved".to_owned(),
            ));
        }
    }
    adjusted
}

fn append_metadata(
    object: &mut serde_json::Map<String, serde_json::Value>,
    metadata: &serde_json::Value,
) {
    if let Some(metadata) = metadata.as_object() {
        for (key, value) in metadata {
            object.insert(key.clone(), value.clone());
        }
    }
}

/// Exact terminal `run.completed` payload; a diff is attached only when nonempty.
pub fn run_completed_event_payload(
    session_id: &str,
    run_id: &str,
    delivery: &serde_json::Value,
    changes: Option<&serde_json::Value>,
    metadata: &serde_json::Value,
) -> serde_json::Value {
    let mut object = serde_json::Map::new();
    object.insert(
        "type".to_owned(),
        serde_json::Value::String("run.completed".to_owned()),
    );
    object.insert(
        "sessionId".to_owned(),
        serde_json::Value::String(session_id.to_owned()),
    );
    object.insert(
        "runId".to_owned(),
        serde_json::Value::String(run_id.to_owned()),
    );
    object.insert("delivery".to_owned(), delivery.clone());
    if changes
        .and_then(|value| value.get("fileCount"))
        .and_then(serde_json::Value::as_f64)
        .is_some_and(|file_count| file_count > 0.0)
    {
        object.insert(
            "changes".to_owned(),
            changes.expect("checked above").clone(),
        );
    }
    append_metadata(&mut object, metadata);
    serde_json::Value::Object(object)
}

/// Exact terminal `run.failed` payload.
pub fn run_failed_event_payload(
    session_id: &str,
    run_id: &str,
    message: &str,
    metadata: &serde_json::Value,
) -> serde_json::Value {
    let mut object = serde_json::Map::new();
    object.insert(
        "type".to_owned(),
        serde_json::Value::String("run.failed".to_owned()),
    );
    object.insert(
        "sessionId".to_owned(),
        serde_json::Value::String(session_id.to_owned()),
    );
    object.insert(
        "runId".to_owned(),
        serde_json::Value::String(run_id.to_owned()),
    );
    object.insert(
        "message".to_owned(),
        serde_json::Value::String(message.to_owned()),
    );
    append_metadata(&mut object, metadata);
    serde_json::Value::Object(object)
}

/// Settled QA scope from the best-effort workspace diff.
pub fn settled_run_change_scope(changes: Option<&serde_json::Value>) -> serde_json::Value {
    let changed_scope_known = changes.is_some_and(|changes| {
        !changes
            .get("truncated")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false)
    });
    let changed_paths = changes
        .and_then(|changes| changes.get("files"))
        .and_then(serde_json::Value::as_array)
        .map(|files| {
            files
                .iter()
                .filter_map(|file| file.get("path").and_then(serde_json::Value::as_str))
                .map(|path| serde_json::Value::String(path.to_owned()))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    serde_json::json!({
        "changedScopeKnown": changed_scope_known,
        "changedPaths": changed_paths,
    })
}

/// QA is re-emitted only when the newest restore row differs from the row QA last saw.
pub fn should_reemit_harness_qa_after_restore(
    latest_restore_row_id: Option<u64>,
    last_qa_restore_row_id: Option<u64>,
) -> bool {
    latest_restore_row_id != last_qa_restore_row_id
}

/// Exact terminal `run.cancelled` payload.
pub fn run_cancelled_event_payload(
    session_id: &str,
    run_id: &str,
    metadata: &serde_json::Value,
) -> serde_json::Value {
    let mut object = serde_json::Map::new();
    object.insert(
        "type".to_owned(),
        serde_json::Value::String("run.cancelled".to_owned()),
    );
    object.insert(
        "sessionId".to_owned(),
        serde_json::Value::String(session_id.to_owned()),
    );
    object.insert(
        "runId".to_owned(),
        serde_json::Value::String(run_id.to_owned()),
    );
    append_metadata(&mut object, metadata);
    serde_json::Value::Object(object)
}

/// Exact terminal companion `runtime.error` payload.
pub fn runtime_error_event_payload(session_id: &str, message: &str) -> serde_json::Value {
    let mut object = serde_json::Map::new();
    object.insert(
        "type".to_owned(),
        serde_json::Value::String("runtime.error".to_owned()),
    );
    object.insert(
        "sessionId".to_owned(),
        serde_json::Value::String(session_id.to_owned()),
    );
    object.insert(
        "message".to_owned(),
        serde_json::Value::String(message.to_owned()),
    );
    serde_json::Value::Object(object)
}

/// Turn-end checkpoint capture starts at most once, only for a live persisted run.
pub fn should_attempt_turn_end_capture(
    has_run_checkpoint: bool,
    turn_end_attempted: bool,
    run_exists: impl FnOnce() -> bool,
) -> bool {
    if !has_run_checkpoint || turn_end_attempted {
        return false;
    }
    run_exists()
}
