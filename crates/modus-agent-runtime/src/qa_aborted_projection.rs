//! Pure QA event projection for interrupted check executions.

use serde_json::{Map, Value};

use crate::js;

fn same_value_zero(left: Option<&Value>, right: Option<&Value>) -> bool {
    match (left, right) {
        (None, None) => true,
        (Some(Value::Null), Some(Value::Null)) => true,
        (Some(Value::Bool(left)), Some(Value::Bool(right))) => left == right,
        (Some(Value::Number(left)), Some(Value::Number(right))) => {
            left.as_f64().is_some_and(|left| {
                right
                    .as_f64()
                    .is_some_and(|right| left == right || (left.is_nan() && right.is_nan()))
            })
        }
        (Some(Value::String(left)), Some(Value::String(right))) => left == right,
        _ => false,
    }
}

fn copy_field(output: &mut Map<String, Value>, event: &Value, key: &str) {
    if let Some(value) = js::prop(event, key) {
        output.insert(key.to_owned(), value.clone());
    }
}

/// Adds synthetic failed `tool.ended` rows for started checks that never ended
/// before abort/cancel. Input events are copied first, exactly as the runtime's
/// readonly-to-mutable projection does.
pub fn qa_events_with_aborted_tool_ends(events: &[Value], aborted: Option<&Value>) -> Vec<Value> {
    let mut projected = events.to_vec();
    if !js::truthy(aborted) {
        return projected;
    }
    let ended_call_ids = projected
        .iter()
        .filter(|event| js::prop(event, "type").and_then(Value::as_str) == Some("tool.ended"))
        .map(|event| js::prop(event, "toolCallId").cloned())
        .collect::<Vec<_>>();
    let starts = projected.clone();
    for event in starts {
        if js::prop(&event, "type").and_then(Value::as_str) != Some("tool.started")
            || ended_call_ids
                .iter()
                .any(|ended| same_value_zero(js::prop(&event, "toolCallId"), ended.as_ref()))
            || !js::truthy(js::prop(&event, "checkName"))
        {
            continue;
        }
        let mut ended = Map::new();
        ended.insert("type".to_owned(), Value::String("tool.ended".to_owned()));
        for key in ["sessionId", "runId", "toolCallId", "toolName", "checkName"] {
            copy_field(&mut ended, &event, key);
        }
        if js::truthy(js::prop(&event, "paths"))
            && let Some(paths) = js::prop(&event, "paths")
        {
            ended.insert("paths".to_owned(), paths.clone());
        }
        ended.insert("error".to_owned(), Value::Bool(true));
        ended.insert("aborted".to_owned(), Value::Bool(true));
        projected.push(Value::Object(ended));
    }
    projected
}
