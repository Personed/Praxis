use serde_json::Value;

use crate::group_room_texts;
use crate::{decode_group_error_message, group_text};

/// Readable message of a group error code in the room locale.
pub fn group_error_message(code: &str, locale: Option<&str>) -> String {
    let key = format!("error.{code}");
    if group_room_texts::group_text_key_exists(&key) {
        group_text(&key, locale, None)
    } else {
        code.to_string()
    }
}

/// User-facing text for a group IPC error, preserving unknown-code fallback.
pub fn describe_group_error(input: &str, locale: Option<&str>) -> String {
    let decoded = decode_group_error_message(input);
    if let Some(code) = decoded.get("code").and_then(Value::as_str) {
        group_error_message(code, locale)
    } else {
        decoded["message"].as_str().unwrap_or("").to_string()
    }
}
