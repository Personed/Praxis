use serde_json::Value;

use crate::selected_thinking_label;

fn truthy(value: &Value, key: &str) -> bool {
    value.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn number_text(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_f64)
        .map(|number| number.to_string())
}

fn string_text(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_string)
}

fn haystack(values: Vec<Option<String>>) -> String {
    values
        .into_iter()
        .flatten()
        .filter(|value| !value.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

pub fn provider_status(provider: &Value) -> &'static str {
    if provider.get("error").is_some_and(|value| !value.is_null()) {
        return "error";
    }
    if truthy(provider, "configured")
        || provider
            .get("enabledModelCount")
            .and_then(Value::as_f64)
            .unwrap_or(0.0)
            > 0.0
    {
        return "connected";
    }
    "available"
}

pub fn normalize_provider_search_value(value: &str) -> String {
    value.trim().to_lowercase()
}

pub fn provider_matches_query(provider: &Value, query: &str) -> bool {
    if query.is_empty() {
        return true;
    }
    let model_count = number_text(provider, "modelCount").unwrap_or_else(|| "0".to_string());
    let enabled_count =
        number_text(provider, "enabledModelCount").unwrap_or_else(|| "0".to_string());
    haystack(vec![
        string_text(provider, "name"),
        string_text(provider, "id"),
        string_text(provider, "source"),
        string_text(provider, "baseUrl"),
        string_text(provider, "authSource"),
        string_text(provider, "authLabel"),
        Some(model_count),
        Some(enabled_count),
    ])
    .contains(&query.to_lowercase())
}

pub fn compare_model_config(a: &Value, b: &Value) -> i32 {
    let a_enabled = truthy(a, "enabled");
    let b_enabled = truthy(b, "enabled");
    if a_enabled != b_enabled {
        return if a_enabled { -1 } else { 1 };
    }
    let a_reasoning = truthy(a, "reasoning");
    let b_reasoning = truthy(b, "reasoning");
    if a_reasoning != b_reasoning {
        return if a_reasoning { -1 } else { 1 };
    }
    let a_name = string_text(a, "name").unwrap_or_default();
    let b_name = string_text(b, "name").unwrap_or_default();
    match a_name.cmp(&b_name) {
        std::cmp::Ordering::Less => -1,
        std::cmp::Ordering::Equal => 0,
        std::cmp::Ordering::Greater => 1,
    }
}

pub fn model_matches_filter(model: &Value, filter: &str) -> bool {
    match filter {
        "enabled" => truthy(model, "enabled"),
        "thinking" => truthy(model, "reasoning"),
        _ => true,
    }
}

pub fn model_matches_query(model: &Value, query: &str) -> bool {
    if query.is_empty() {
        return true;
    }
    let mut values = vec![
        string_text(model, "name"),
        string_text(model, "id"),
        number_text(model, "contextWindow"),
        number_text(model, "maxTokens"),
        string_text(model, "thinkingLevel"),
        string_text(model, "thinkingVariant"),
        Some(selected_thinking_label(model)),
    ];
    if let Some(options) = model.get("thinkingOptions").and_then(Value::as_array) {
        for option in options {
            values.push(string_text(option, "value"));
            values.push(string_text(option, "label"));
        }
    }
    values.push(Some(
        if truthy(model, "reasoning") {
            "thinking reasoning"
        } else {
            "standard"
        }
        .to_string(),
    ));
    haystack(values).contains(&query.to_lowercase())
}
