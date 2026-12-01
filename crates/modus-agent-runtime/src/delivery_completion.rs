//! Pure delivery-completion and bounded todo-continuation decisions.

use serde_json::{Map, Value};

use crate::js::{trim, utf16_prefix};

fn bool_value(value: Option<&Value>) -> bool {
    value.and_then(Value::as_bool) == Some(true)
}

fn status_is(value: &Value, statuses: &[&str]) -> bool {
    value
        .get("status")
        .and_then(Value::as_str)
        .is_some_and(|status| statuses.contains(&status))
}

fn object_result(pairs: &[(&str, Value)]) -> Value {
    let mut object = Map::new();
    for (key, value) in pairs {
        object.insert((*key).to_owned(), value.clone());
    }
    Value::Object(object)
}

/// Decides whether a completed turn may run one bounded continuation for
/// actionable todos, or must stop/report a blocked todo.
pub fn evaluate_todo_continuation(input: &Value) -> Value {
    if bool_value(input.get("aborted")) {
        return object_result(&[
            ("action", Value::String("stop".to_owned())),
            ("reason", Value::String("run_aborted".to_owned())),
        ]);
    }
    if input.get("outcome").and_then(Value::as_str) != Some("completed") {
        return object_result(&[
            ("action", Value::String("stop".to_owned())),
            ("reason", Value::String("run_not_completed".to_owned())),
        ]);
    }
    if bool_value(input.get("hasQueuedInput")) {
        return object_result(&[
            ("action", Value::String("stop".to_owned())),
            ("reason", Value::String("queued_input".to_owned())),
        ]);
    }

    let empty_todos = Vec::new();
    let todos = input
        .get("todos")
        .and_then(Value::as_array)
        .unwrap_or(&empty_todos);
    if let Some(blocked) = todos.iter().find(|todo| status_is(todo, &["blocked"])) {
        let reason = blocked
            .get("blockedReason")
            .and_then(Value::as_str)
            .map(trim)
            .filter(|reason| !reason.is_empty())
            .unwrap_or("Todo requires user input.");
        return object_result(&[
            ("action", Value::String("blocked".to_owned())),
            ("reason", Value::String(utf16_prefix(reason, 240))),
        ]);
    }

    let has_actionable_work = todos
        .iter()
        .any(|todo| status_is(todo, &["pending", "in_progress"]));
    if !has_actionable_work {
        return object_result(&[
            ("action", Value::String("stop".to_owned())),
            ("reason", Value::String("all_todos_complete".to_owned())),
        ]);
    }
    if input.get("attempts").and_then(Value::as_f64).unwrap_or(0.0) >= 1.0 {
        return object_result(&[
            ("action", Value::String("stop".to_owned())),
            ("reason", Value::String("max_attempts".to_owned())),
        ]);
    }
    object_result(&[
        ("action", Value::String("continue".to_owned())),
        ("reason", Value::String("actionable_todos".to_owned())),
    ])
}

fn push_reason(
    reasons: &mut Vec<(&'static str, &'static str)>,
    status: &'static str,
    code: &'static str,
) {
    reasons.push((status, code));
}

/// Assesses formal tracked delivery requirements. Acceptance alone does not
/// establish freeform semantic completion.
pub fn assess_delivery_acceptance(input: &Value) -> Value {
    let mut reasons: Vec<(&'static str, &'static str)> = Vec::new();
    let empty_evidence = Vec::new();
    let qa = input.get("qa").unwrap_or(&Value::Null);
    let evidence = qa
        .get("evidence")
        .and_then(Value::as_array)
        .unwrap_or(&empty_evidence);
    let mut qa_statuses = Vec::with_capacity(evidence.len() + 1);
    if let Some(status) = qa.get("status").and_then(Value::as_str) {
        qa_statuses.push(status);
    }
    qa_statuses.extend(
        evidence
            .iter()
            .filter_map(|item| item.get("status").and_then(Value::as_str)),
    );

    if qa_statuses
        .iter()
        .any(|status| ["failed", "timed_out"].contains(status))
    {
        push_reason(&mut reasons, "verification_failed", "qa_failed");
    } else if qa_statuses
        .iter()
        .any(|status| !["passed", "not_required"].contains(status))
        || (bool_value(qa.get("required"))
            && qa.get("status").and_then(Value::as_str) == Some("not_required"))
    {
        push_reason(&mut reasons, "unverified", "qa_unverified");
    }

    if bool_value(input.get("verificationRequired"))
        && !evidence.iter().any(|item| {
            item.get("kind").and_then(Value::as_str) == Some("check")
                && item.get("status").and_then(Value::as_str) == Some("passed")
                && item
                    .get("eventId")
                    .and_then(Value::as_str)
                    .is_some_and(|event_id| !event_id.is_empty())
        })
    {
        push_reason(&mut reasons, "unverified", "verification_gate_unverified");
    }

    let empty_todos = Vec::new();
    let todos = input
        .get("todos")
        .and_then(Value::as_array)
        .unwrap_or(&empty_todos);
    if todos.iter().any(|todo| status_is(todo, &["blocked"])) {
        push_reason(&mut reasons, "blocked", "todo_blocked");
    }
    if todos
        .iter()
        .any(|todo| status_is(todo, &["pending", "in_progress", "cancelled"]))
    {
        push_reason(&mut reasons, "incomplete", "todo_incomplete");
    }

    let empty_criteria = Vec::new();
    let criteria = input
        .get("criteria")
        .and_then(Value::as_array)
        .unwrap_or(&empty_criteria);
    if criteria
        .iter()
        .any(|criterion| status_is(criterion, &["failed"]))
    {
        push_reason(&mut reasons, "verification_failed", "criterion_failed");
    }
    if criteria
        .iter()
        .any(|criterion| status_is(criterion, &["blocked"]))
    {
        push_reason(&mut reasons, "blocked", "criterion_blocked");
    }
    if criteria
        .iter()
        .any(|criterion| status_is(criterion, &["pending"]))
    {
        push_reason(&mut reasons, "incomplete", "criterion_incomplete");
    }
    if criteria
        .iter()
        .any(|criterion| status_is(criterion, &["unknown"]))
    {
        push_reason(&mut reasons, "unverified", "criterion_unverified");
    }
    if todos.is_empty() && criteria.is_empty() {
        push_reason(&mut reasons, "unverified", "no_tracked_requirements");
    }

    let status = ["verification_failed", "blocked", "incomplete", "unverified"]
        .into_iter()
        .find(|candidate| reasons.iter().any(|(status, _)| status == candidate));
    match status {
        Some(status) => object_result(&[
            ("status", Value::String(status.to_owned())),
            (
                "reasonCodes",
                Value::Array(
                    reasons
                        .iter()
                        .map(|(_, code)| Value::String((*code).to_owned()))
                        .collect(),
                ),
            ),
        ]),
        None => object_result(&[
            ("status", Value::String("accepted".to_owned())),
            (
                "reasonCodes",
                Value::Array(vec![Value::String(
                    "tracked_requirements_satisfied".to_owned(),
                )]),
            ),
        ]),
    }
}
