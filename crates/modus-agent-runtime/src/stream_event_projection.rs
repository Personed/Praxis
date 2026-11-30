//! Pure stream/event projections of the agent runtime.

use serde_json::{Map, Value};

use crate::js;

/// Maps prompt image attachments to pi's image content shape.
pub fn build_turn_images(input: &Value) -> Value {
    let images = input
        .get("attachments")
        .and_then(Value::as_array)
        .map(|attachments| {
            attachments
                .iter()
                .map(|attachment| {
                    let mut image = Map::new();
                    image.insert("type".to_owned(), Value::String("image".to_owned()));
                    if let Some(data) = attachment.get("data") {
                        image.insert("data".to_owned(), data.clone());
                    }
                    if let Some(mime_type) = attachment.get("mimeType") {
                        image.insert("mimeType".to_owned(), mime_type.clone());
                    }
                    Value::Object(image)
                })
                .collect()
        })
        .unwrap_or_default();
    Value::Array(images)
}

/// The authoritative end-of-turn error from pi's assistant message log.
pub fn last_assistant_turn_error(messages: &[Value]) -> Option<String> {
    for message in messages.iter().rev() {
        if message.get("role").and_then(Value::as_str) != Some("assistant") {
            continue;
        }
        if message.get("stopReason").and_then(Value::as_str) != Some("error") {
            return None;
        }
        return match message.get("errorMessage").and_then(Value::as_str) {
            Some(error) if !js::trim(error).is_empty() => Some(error.to_owned()),
            _ => Some("The model returned an error without additional details.".to_owned()),
        };
    }
    None
}

fn copy_field(object: &mut Map<String, Value>, usage: &Value, key: &str) {
    if let Some(value) = usage.get(key) {
        object.insert(key.to_owned(), value.clone());
    }
}

/// Projects a context-usage snapshot into the renderer event, dropping extra fields.
pub fn create_context_usage_event(session_id: &str, usage: Option<&Value>) -> Value {
    let Some(usage) = usage else {
        return Value::Null;
    };
    let mut usage_out = Map::new();
    copy_field(&mut usage_out, usage, "tokens");
    copy_field(&mut usage_out, usage, "contextWindow");
    copy_field(&mut usage_out, usage, "percent");

    let mut event = Map::new();
    event.insert(
        "type".to_owned(),
        Value::String("context.updated".to_owned()),
    );
    event.insert("sessionId".to_owned(), Value::String(session_id.to_owned()));
    event.insert("usage".to_owned(), Value::Object(usage_out));
    Value::Object(event)
}

/// Pi events after which the runtime publishes a fresh context usage snapshot.
pub fn should_publish_context_usage(event_type: &str) -> bool {
    matches!(
        event_type,
        "agent_end" | "message_end" | "tool_execution_end" | "compaction_end"
    )
}

fn insert_string(object: &mut Map<String, Value>, key: &str, value: &str) {
    object.insert(key.to_owned(), Value::String(value.to_owned()));
}

/// Projects a child-session event into the parent's subagent update event.
pub fn subagent_update_from_child_event(parent_session_id: &str, event: &Value) -> Value {
    let event_type = event.get("type").and_then(Value::as_str).unwrap_or("");
    let (status, activity) = match event_type {
        "run.started" => ("running", None),
        "run.completed" => ("completed", None),
        "run.failed" => ("failed", None),
        "run.blocked" => ("blocked", None),
        "run.cancelled" => ("cancelled", None),
        "tool.started" | "tool.delta" => {
            let mut activity = Map::new();
            insert_string(&mut activity, "kind", "tool");
            if let Some(tool_name) = event.get("toolName") {
                activity.insert("name".to_owned(), tool_name.clone());
            }
            ("running", Some(Value::Object(activity)))
        }
        "thinking.delta" => {
            let mut activity = Map::new();
            insert_string(&mut activity, "kind", "thinking");
            ("running", Some(Value::Object(activity)))
        }
        "message.delta" => {
            let mut activity = Map::new();
            insert_string(&mut activity, "kind", "writing");
            ("running", Some(Value::Object(activity)))
        }
        _ => return Value::Null,
    };

    let mut update = Map::new();
    insert_string(&mut update, "type", "subagent.updated");
    insert_string(&mut update, "sessionId", parent_session_id);
    if let Some(child_session_id) = event.get("sessionId") {
        update.insert("childSessionId".to_owned(), child_session_id.clone());
    }
    insert_string(&mut update, "status", status);
    if let Some(activity) = activity {
        update.insert("activity".to_owned(), activity);
    }
    Value::Object(update)
}

/// Child events that are durable enough to persist for replay/resume.
pub fn should_persist_subagent_update(event_type: &str) -> bool {
    matches!(
        event_type,
        "run.started"
            | "run.completed"
            | "run.failed"
            | "run.blocked"
            | "run.cancelled"
            | "tool.started"
    )
}

/// Subagent session statuses that still count as active work.
pub fn is_subagent_busy(status: &str) -> bool {
    matches!(status, "starting" | "running" | "blocked")
}

/// Escapes text placed inside a model-facing XML-ish context tag.
pub fn escape_context_text(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}
