//! Pure harness QA workspace-revision binding.

use std::collections::HashMap;

use serde_json::{Map, Value};

fn nonempty_str(value: Option<&Value>) -> Option<&str> {
    value
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
}

fn object_with_status(item: &Value, status: &str) -> Value {
    let mut projected = item.as_object().cloned().unwrap_or_else(Map::new);
    projected.insert("status".to_owned(), Value::String(status.to_owned()));
    Value::Object(projected)
}

fn object_with_revision(item: &Value, revision: &str) -> Value {
    let mut projected = item.as_object().cloned().unwrap_or_else(Map::new);
    projected.insert("revision".to_owned(), Value::String(revision.to_owned()));
    Value::Object(projected)
}

/// Keeps passing QA evidence valid only for the workspace content observed when
/// the check started, when it ended, and when QA is evaluated.
pub fn bind_run_qa_to_workspace_revision(
    result: &Value,
    events: &[Value],
    workspace_revision: Option<&str>,
) -> Value {
    let mut starts = HashMap::<String, &Value>::new();
    for event in events {
        if event.get("type").and_then(Value::as_str) == Some("tool.started")
            && let Some(tool_call_id) = event.get("toolCallId").and_then(Value::as_str)
        {
            starts.insert(tool_call_id.to_owned(), event);
        }
    }

    let mut invalidated_pass = false;
    let empty_evidence = Vec::new();
    let input_evidence = result
        .get("evidence")
        .and_then(Value::as_array)
        .unwrap_or(&empty_evidence);
    let mut evidence = Vec::with_capacity(input_evidence.len());

    for item in input_evidence {
        if item.get("status").and_then(Value::as_str) != Some("passed") {
            evidence.push(item.clone());
            continue;
        }
        let Some(item_event_id) = nonempty_str(item.get("eventId")) else {
            invalidated_pass = true;
            evidence.push(object_with_status(item, "unavailable"));
            continue;
        };
        let ended = events.iter().find(|event| {
            event.get("type").and_then(Value::as_str) == Some("tool.ended")
                && event.get("eventId").and_then(Value::as_str) == Some(item_event_id)
        });
        let started = ended
            .and_then(|event| event.get("toolCallId").and_then(Value::as_str))
            .and_then(|tool_call_id| starts.get(tool_call_id).copied());
        let current = workspace_revision.filter(|revision| !revision.is_empty());
        let is_current = current.is_some()
            && nonempty_str(started.and_then(|event| event.get("workspaceRevision"))).is_some()
            && nonempty_str(ended.and_then(|event| event.get("workspaceRevision"))).is_some()
            && ended
                .and_then(|event| event.get("sourceStable"))
                .and_then(Value::as_bool)
                == Some(true)
            && started
                .and_then(|event| event.get("workspaceRevision"))
                .and_then(Value::as_str)
                == ended
                    .and_then(|event| event.get("workspaceRevision"))
                    .and_then(Value::as_str)
            && ended
                .and_then(|event| event.get("workspaceRevision"))
                .and_then(Value::as_str)
                == current;
        match current {
            Some(revision) if is_current => {
                evidence.push(object_with_revision(item, revision));
            }
            _ => {
                invalidated_pass = true;
                evidence.push(object_with_status(item, "unavailable"));
            }
        }
    }

    let mut projected = result.as_object().cloned().unwrap_or_else(Map::new);
    if result.get("status").and_then(Value::as_str) == Some("passed") && invalidated_pass {
        projected.insert("status".to_owned(), Value::String("unavailable".to_owned()));
        projected.insert(
            "reasonCode".to_owned(),
            Value::String(
                if result.get("required").and_then(Value::as_bool) == Some(true) {
                    "required_check_unavailable"
                } else {
                    "observed_check_unavailable"
                }
                .to_owned(),
            ),
        );
    }
    projected.insert("evidence".to_owned(), Value::Array(evidence));
    Value::Object(projected)
}
