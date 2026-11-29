use serde_json::Value;

use crate::settings_text;

pub fn normalize_primary_destination(value: &Value) -> String {
    match value.as_str() {
        Some("settings") => "settings".to_string(),
        Some("automations") => "automations".to_string(),
        _ => "direct-messages".to_string(),
    }
}

pub fn is_session_conversation_visible(
    destination: &str,
    active_session_id: Option<&str>,
    session_id: &str,
) -> bool {
    destination == "direct-messages" && active_session_id == Some(session_id)
}

pub fn initial_primary_navigation() -> Value {
    serde_json::json!({
        "active": "direct-messages",
        "settingsReturnTo": "direct-messages",
    })
}

fn navigation_value(active: &str, settings_return_to: &str) -> Value {
    serde_json::json!({
        "active": active,
        "settingsReturnTo": settings_return_to,
    })
}

fn navigation_parts(current: &Value) -> (&str, &str) {
    (
        current["active"].as_str().unwrap_or("direct-messages"),
        current["settingsReturnTo"]
            .as_str()
            .unwrap_or("direct-messages"),
    )
}

pub fn navigate_primary(current: &Value, destination: &str) -> Value {
    let (active, settings_return_to) = navigation_parts(current);
    if destination == "settings" {
        return navigation_value(
            "settings",
            if active == "settings" {
                settings_return_to
            } else {
                active
            },
        );
    }
    navigation_value(destination, settings_return_to)
}

pub fn close_settings_navigation(current: &Value) -> Value {
    let (active, settings_return_to) = navigation_parts(current);
    if active != "settings" {
        return navigation_value(active, settings_return_to);
    }
    navigation_value(settings_return_to, settings_return_to)
}

pub fn restore_primary_navigation(current: &Value, restored: &Value) -> Value {
    let primary = navigate_primary(current, "direct-messages");
    if restored["settingsOpen"].as_bool().unwrap_or(false) {
        navigate_primary(&primary, "settings")
    } else {
        primary
    }
}

pub fn order_sessions(sessions: &Value, order: &Value) -> Value {
    let Some(session_rows) = sessions.as_array() else {
        return Value::Array(Vec::new());
    };
    let mut ranks = std::collections::HashMap::new();
    if let Some(ids) = order.as_array() {
        for (index, id) in ids.iter().enumerate() {
            if let Some(id) = id.as_str() {
                ranks.insert(id.to_string(), index as i64);
            }
        }
    }
    let mut rows = session_rows.clone();
    rows.sort_by_key(|row| {
        row.get("id")
            .and_then(Value::as_str)
            .and_then(|id| ranks.get(id).copied())
            .unwrap_or(-1)
    });
    Value::Array(rows)
}

pub fn move_session_before(ids: &Value, source: &str, before: Option<&str>) -> Value {
    let Some(rows) = ids.as_array() else {
        return Value::Array(Vec::new());
    };
    let values: Vec<String> = rows
        .iter()
        .filter_map(|item| item.as_str().map(str::to_string))
        .collect();
    if Some(source) == before || !values.iter().any(|id| id == source) {
        return Value::Array(values.into_iter().map(Value::String).collect());
    }
    let mut next: Vec<String> = values.into_iter().filter(|id| id != source).collect();
    let index = before
        .and_then(|target| next.iter().position(|id| id == target))
        .unwrap_or(next.len());
    next.insert(index, source.to_string());
    Value::Array(next.into_iter().map(Value::String).collect())
}

pub fn clamp_line(line: f64, line_count: f64) -> i64 {
    let last = line_count.floor().max(1.0) as i64;
    if !line.is_finite() {
        return 1;
    }
    (line.floor() as i64).clamp(1, last)
}

fn prompt_text_for(
    id: &str,
) -> Option<(
    &'static str,
    &'static str,
    &'static [(&'static str, &'static str)],
)> {
    match id {
        "intent-clarification" => Some((
            "settings.question.clarify.header",
            "settings.question.clarify.detail",
            &[
                (
                    "Use a conservative default",
                    "settings.question.clarify.useDefault",
                ),
                ("Cancel this turn", "settings.question.clarify.cancelTurn"),
            ],
        )),
        "intent-confirmation" => Some((
            "settings.question.confirm.header",
            "settings.question.confirm.detail",
            &[
                ("Proceed", "settings.question.confirm.proceed"),
                ("Cancel", "settings.question.confirm.cancel"),
            ],
        )),
        _ => None,
    }
}

fn known_prompt<'a>(
    question: &'a Value,
) -> Option<(
    &'static str,
    &'static str,
    &'static [(&'static str, &'static str)],
)> {
    let id = question["id"].as_str()?;
    let (header_key, detail_key, options) = prompt_text_for(id)?;
    let english_header = settings_text(header_key, Some("en"), None);
    if question["header"].as_str() != Some(english_header.as_str()) {
        return None;
    }
    Some((header_key, detail_key, options))
}

pub fn question_prompt_display(question: &Value, locale: Option<&str>) -> Value {
    let header = question["header"].as_str().unwrap_or("");
    let detail = question.get("detail").cloned().unwrap_or(Value::Null);
    let Some((header_key, detail_key, _)) = known_prompt(question) else {
        return serde_json::json!({ "header": header, "detail": detail });
    };

    let original_detail = question["detail"].as_str().unwrap_or("");
    let english_detail = settings_text(detail_key, Some("en"), None);
    let detail = if !original_detail.is_empty() && original_detail == english_detail {
        Value::String(settings_text(detail_key, locale, None))
    } else {
        detail
    };
    serde_json::json!({
        "header": settings_text(header_key, locale, None),
        "detail": detail,
    })
}

pub fn question_prompt_option_label(question: &Value, label: &str, locale: Option<&str>) -> String {
    let Some((_, _, options)) = known_prompt(question) else {
        return label.to_string();
    };
    options
        .iter()
        .find(|(source, _)| *source == label)
        .map(|(_, key)| settings_text(key, locale, None))
        .unwrap_or_else(|| label.to_string())
}
