//! Pure previous-turn extraction for the intent gate.

use serde_json::{Map, Value};

use crate::js;

/// Extracts the previous raw user prompt and newest assistant text, stopping at
/// the newest user message and preserving JavaScript trim/truthiness semantics.
pub fn previous_intent_turn(
    previous_user_prompt: impl FnOnce() -> Option<String>,
    messages: &[Value],
) -> Value {
    let mut turn = Map::new();
    if let Some(user_text) = previous_user_prompt()
        && !user_text.is_empty()
    {
        turn.insert("userText".to_owned(), Value::String(user_text));
    }

    for message in messages.iter().rev() {
        let role = message.get("role").and_then(Value::as_str);
        if role == Some("user") {
            break;
        }
        if role != Some("assistant") {
            continue;
        }
        let text = match message.get("content") {
            Some(Value::Array(parts)) => parts
                .iter()
                .map(|part| {
                    if part.get("type").and_then(Value::as_str) == Some("text") {
                        part.get("text").and_then(Value::as_str).unwrap_or("")
                    } else {
                        ""
                    }
                })
                .collect::<String>(),
            Some(Value::String(text)) => text.clone(),
            _ => String::new(),
        };
        if !js::trim(&text).is_empty() {
            turn.insert("assistantText".to_owned(), Value::String(text));
            break;
        }
    }
    Value::Object(turn)
}
