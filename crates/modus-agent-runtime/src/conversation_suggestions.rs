//! Pure conversation follow-up suggestion projections.
//!
//! Model generation, aborts and timeouts remain in the TypeScript runtime; this
//! module only mirrors transcript reconstruction, prompt composition and output
//! validation from `conversation-suggestions.ts`.

use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value, json};

use crate::js::{
    collapse_whitespace, is_js_whitespace, trim, utf16_len, utf16_prefix, utf16_suffix,
};

const MAX_TRANSCRIPT_MESSAGES: usize = 8;
const MAX_MESSAGE_CHARS: usize = 1_200;
const MAX_LABEL_CHARS: usize = 56;
const MAX_PROMPT_CHARS: usize = 500;

fn string_or_undefined(value: Option<&Value>) -> String {
    value.map_or_else(|| "undefined".to_owned(), crate::js::to_js_string)
}

fn transcript_message_json(message_id: &str, role: &str, text: &str) -> Value {
    json!({ "messageId": message_id, "role": role, "text": text })
}

/// Rebuild the bounded visible transcript from folded message streams.
pub fn conversation_transcript_from_events(events: &[Value]) -> Vec<Value> {
    let mut messages: Vec<Value> = Vec::new();
    let mut positions: HashMap<String, usize> = HashMap::new();
    for wrapper in events {
        let Some(event) = wrapper.get("event").and_then(Value::as_object) else {
            continue;
        };
        match event.get("type").and_then(Value::as_str) {
            Some("message.started") => {
                let message_id = string_or_undefined(event.get("messageId"));
                let role = string_or_undefined(event.get("role"));
                positions.insert(message_id.clone(), messages.len());
                messages.push(transcript_message_json(&message_id, &role, ""));
            }
            Some("message.delta") => {
                let message_id = string_or_undefined(event.get("messageId"));
                if let Some(position) = positions.get(&message_id).copied()
                    && let Some(message) = messages.get_mut(position).and_then(Value::as_object_mut)
                    && let Some(Value::String(text)) = message.get_mut("text")
                {
                    text.push_str(&string_or_undefined(event.get("delta")));
                }
            }
            Some("message.completed") => {
                positions.remove(&string_or_undefined(event.get("messageId")));
            }
            _ => {}
        }
    }
    let mut complete = messages
        .into_iter()
        .filter_map(|mut message| {
            let object = message.as_object_mut()?;
            let text = object
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or_default();
            object.insert("text".to_owned(), Value::String(trim(text).to_owned()));
            (!object
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .is_empty())
            .then_some(message)
        })
        .collect::<Vec<_>>();
    if complete.len() > MAX_TRANSCRIPT_MESSAGES {
        complete.drain(..complete.len() - MAX_TRANSCRIPT_MESSAGES);
    }
    complete
}

/// Compose the bounded transcript prompt sent to the suggestion model.
pub fn build_conversation_suggestions_prompt(messages: &[Value]) -> String {
    let transcript = messages
        .iter()
        .filter_map(Value::as_object)
        .map(|message| {
            let text = message
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let bounded = if utf16_len(text) > MAX_MESSAGE_CHARS {
                format!("…{}", utf16_suffix(text, MAX_MESSAGE_CHARS))
            } else {
                text.to_owned()
            };
            let speaker = if message.get("role").and_then(Value::as_str) == Some("user") {
                "User"
            } else {
                "Assistant"
            };
            format!("{speaker}: {bounded}")
        })
        .collect::<Vec<_>>()
        .join("\n\n");
    format!("Conversation transcript:\n{transcript}\n\nSuggest the next user prompts now.")
}

fn fenced_json_candidate(text: &str) -> Option<&str> {
    let start = text.find("```")?;
    let mut rest = &text[start + 3..];
    if rest.len() >= 4 && rest[..4].eq_ignore_ascii_case("json") {
        rest = &rest[4..];
    }
    let mut byte_start = 0;
    for (index, character) in rest.char_indices() {
        if !is_js_whitespace(character) {
            break;
        }
        byte_start = index + character.len_utf8();
    }
    rest = &rest[byte_start..];
    let end = rest.find("```")?;
    Some(&rest[..end])
}

fn extract_json_array(text: &str) -> Option<Value> {
    let candidate = trim(fenced_json_candidate(text).unwrap_or(text));
    let start = candidate.find('[')?;
    let end = candidate.rfind(']')?;
    if end <= start {
        return None;
    }
    serde_json::from_str(&candidate[start..=end]).ok()
}

fn suggestion_json(index: usize, label: &str, prompt: &str) -> Value {
    let mut object = Map::new();
    object.insert(
        "id".to_owned(),
        Value::String(format!("suggestion-{index}")),
    );
    object.insert("label".to_owned(), Value::String(label.to_owned()));
    object.insert("prompt".to_owned(), Value::String(prompt.to_owned()));
    Value::Object(object)
}

/// Mirror the chat-only host catalog in shared/contextual-ui.ts.
fn chat_layout(value: &Value) -> Option<Value> {
    let layout = value.as_object()?;
    if layout.len() != 3
        || layout.get("version")?.as_f64()? != 1.0
        || layout.get("surface")?.as_str()? != "chat"
    {
        return None;
    }
    let blocks = layout.get("blocks")?.as_array()?;
    if !(1..=2).contains(&blocks.len())
        || (blocks.len() == 2 && blocks[0] == blocks[1])
        || !blocks
            .iter()
            .all(|id| matches!(id.as_str(), Some("tests" | "changes" | "plan")))
    {
        return None;
    }
    Some(json!({"version": 1, "surface": "chat", "blocks": blocks}))
}

/// Valid unique suggestions, capped for the composer; `None` when malformed.
pub fn parse_conversation_suggestions(text: &str) -> Option<Vec<Value>> {
    let value = extract_json_array(text)?;
    let items = value.as_array()?;
    let mut seen = HashSet::new();
    let mut suggestions = Vec::new();
    for item in items {
        let Some(object) = item.as_object() else {
            return None;
        };
        let (Some(label), Some(prompt)) = (
            object.get("label").and_then(Value::as_str),
            object.get("prompt").and_then(Value::as_str),
        ) else {
            return None;
        };
        let collapsed = collapse_whitespace(label);
        let clean_label = trim(&utf16_prefix(trim(&collapsed), MAX_LABEL_CHARS)).to_owned();
        let clean_prompt = trim(&utf16_prefix(trim(prompt), MAX_PROMPT_CHARS)).to_owned();
        if clean_label.is_empty() || clean_prompt.is_empty() || !seen.insert(clean_prompt.clone()) {
            return None;
        }
        let mut suggestion = suggestion_json(suggestions.len() + 1, &clean_label, &clean_prompt);
        if suggestions.is_empty() {
            if let Some(layout) = object.get("ui").and_then(chat_layout) {
                suggestion["ui"] = layout;
            }
        }
        suggestions.push(suggestion);
    }
    (1..=4).contains(&suggestions.len()).then_some(suggestions)
}
