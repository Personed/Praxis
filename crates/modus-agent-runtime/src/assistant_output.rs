//! Pure assistant output projection.

use serde_json::Value;

use crate::js;

fn strict_json_equal(left: Option<&Value>, right: Option<&Value>) -> bool {
    match (left, right) {
        (None, None) => true,
        (Some(Value::Null), Some(Value::Null)) => true,
        (Some(Value::Bool(left)), Some(Value::Bool(right))) => left == right,
        (Some(Value::Number(left)), Some(Value::Number(right))) => left
            .as_f64()
            .is_some_and(|left| right.as_f64().is_some_and(|right| left == right)),
        (Some(Value::String(left)), Some(Value::String(right))) => left == right,
        _ => false,
    }
}

fn to_js_string_or_undefined(value: Option<&Value>) -> String {
    value.map_or_else(|| "undefined".to_owned(), js::to_js_string)
}

/// Reconstructs the newest assistant message from ordered event pages, using
/// JavaScript property, concatenation, equality, trim, and truthiness semantics.
pub fn assistant_output_from_event_pages(pages: &[Vec<Value>]) -> Option<String> {
    let mut last_assistant_message_id: Option<Value> = None;
    let mut last_assistant_text = String::new();
    for events in pages {
        for event in events {
            let event_type = js::prop(event, "type").and_then(Value::as_str);
            if event_type == Some("message.started")
                && js::prop(event, "role").and_then(Value::as_str) == Some("assistant")
            {
                last_assistant_message_id = js::prop(event, "messageId").cloned();
                last_assistant_text.clear();
            } else if event_type == Some("message.delta")
                && strict_json_equal(
                    js::prop(event, "messageId"),
                    last_assistant_message_id.as_ref(),
                )
            {
                last_assistant_text.push_str(&to_js_string_or_undefined(js::prop(event, "delta")));
            }
        }
    }
    let output = if js::truthy(last_assistant_message_id.as_ref()) {
        js::trim(&last_assistant_text).to_owned()
    } else {
        String::new()
    };
    if output.is_empty() {
        None
    } else {
        Some(output)
    }
}
