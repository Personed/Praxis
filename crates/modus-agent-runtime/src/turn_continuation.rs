//! Pure post-prompt continuation gates of the agent runtime.

/// Bound preventing compact→continue loops after PI threshold compaction.
pub const MAX_THRESHOLD_CONTINUES: u32 = 2;

/// Whether a threshold compaction may immediately re-prompt inside the same run.
pub fn should_continue_after_threshold_compaction(
    still_running: bool,
    cwd_moved: bool,
    compact_present: bool,
    compact_reason: Option<&str>,
    compact_will_retry: bool,
    compact_aborted: bool,
    threshold_continues: u32,
) -> bool {
    still_running
        && !cwd_moved
        && compact_present
        && compact_reason == Some("threshold")
        && !compact_will_retry
        && !compact_aborted
        && threshold_continues < MAX_THRESHOLD_CONTINUES
}

/// Whether a settled visible-output turn may enter the first QA/todo continuation evaluation.
pub fn should_admit_post_prompt_continuation(
    settled_status: Option<&str>,
    has_visible_output: bool,
    turn_error: Option<&str>,
    cancelling: bool,
    continuation_started: bool,
    cwd_moved: bool,
) -> bool {
    settled_status == Some("running")
        && has_visible_output
        && !turn_error.is_some_and(|message| !message.is_empty())
        && !cancelling
        && !continuation_started
        && !cwd_moved
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FirstQaTodoContinuationAdmission {
    pub qa_needs_continuation: bool,
    pub start_continuation: bool,
    pub reason_code: Option<&'static str>,
}

/// Composes the first bounded QA/todo continuation decision from already-read host facts.
pub fn first_qa_todo_continuation_admission(
    todo_decision_action: &str,
    has_queued_input: bool,
    continuation_attempt: u32,
    eligible_script_count: usize,
    qa_required: bool,
    qa_status: &str,
    adaptive_action: Option<&str>,
) -> FirstQaTodoContinuationAdmission {
    let todo_needs_continuation = todo_decision_action == "continue";
    let qa_needs_continuation = todo_decision_action != "blocked"
        && !has_queued_input
        && continuation_attempt < 1
        && eligible_script_count > 0
        && qa_required
        && matches!(qa_status, "missing" | "unavailable" | "failed");
    let avoid_retry = adaptive_action == Some("avoid_retry");
    let start_continuation = (todo_needs_continuation || qa_needs_continuation)
        && (!avoid_retry || qa_status == "failed");
    FirstQaTodoContinuationAdmission {
        qa_needs_continuation,
        start_continuation,
        reason_code: if start_continuation {
            Some(if todo_needs_continuation {
                "actionable_todos"
            } else if qa_status == "failed" {
                "failed_qa"
            } else {
                "missing_qa"
            })
        } else {
            None
        },
    }
}
