use serde_json::Value;

use crate::group_text;
use crate::{decode_group_error_message, group_room_texts};

/// User-facing text for an `agents:*` error, preserving unknown-code fallback.
pub fn describe_agent_error(input: &str, locale: Option<&str>) -> String {
    let decoded = decode_group_error_message(input);
    let Some(code) = decoded.get("code").and_then(Value::as_str) else {
        return decoded["message"].as_str().unwrap_or("").to_string();
    };
    let key = format!("error.{code}");
    if group_room_texts::group_text_key_exists(&key) {
        group_text(&key, locale, None)
    } else {
        code.to_string()
    }
}
