use serde_json::{Value, json};

pub const EMPTY_SELECT_OPTION: &str = "\0modus-empty-option";

pub fn encode_select_control_value(value: &str) -> String {
    if value.is_empty() {
        EMPTY_SELECT_OPTION.to_string()
    } else {
        value.to_string()
    }
}

pub fn decode_select_control_value(value: &str) -> String {
    if value == EMPTY_SELECT_OPTION {
        String::new()
    } else {
        value.to_string()
    }
}

pub fn select_control_value(value: Option<&str>, has_empty_option: bool) -> Value {
    match value {
        None => Value::Null,
        Some("") if !has_empty_option => Value::Null,
        Some(value) => json!(encode_select_control_value(value)),
    }
}

fn flatten_options(options: &Value, groups: &Value) -> Vec<Value> {
    let mut flattened = Vec::new();
    if let Some(values) = options.as_array() {
        flattened.extend(values.iter().cloned());
    }
    if let Some(groups) = groups.as_array() {
        for group in groups {
            if let Some(values) = group.get("options").and_then(Value::as_array) {
                flattened.extend(values.iter().cloned());
            }
        }
    }
    flattened
}

pub fn select_control_display_label(
    options: &Value,
    selected: Option<&str>,
    placeholder: &str,
) -> String {
    let Some(selected) = selected else {
        return placeholder.to_string();
    };
    options
        .as_array()
        .and_then(|values| {
            values.iter().find(|entry| {
                entry
                    .get("value")
                    .and_then(Value::as_str)
                    .map(encode_select_control_value)
                    .as_deref()
                    == Some(selected)
            })
        })
        .and_then(|entry| entry.get("label"))
        .and_then(Value::as_str)
        .unwrap_or(selected)
        .to_string()
}

/// Pure selection state for `SelectControl`: flattened options, encoded selected
/// value, and display label. Popup positioning and keyboard interaction remain host concerns.
pub fn select_control_model(
    options: &Value,
    groups: &Value,
    value: Option<&str>,
    placeholder: &str,
) -> Value {
    let flattened = flatten_options(options, groups);
    let has_empty = flattened
        .iter()
        .any(|option| option.get("value").and_then(Value::as_str) == Some(""));
    let selected = select_control_value(value, has_empty);
    let selected_str = selected.as_str();
    json!({
        "hasEmptyOption": has_empty,
        "selectedValue": selected,
        "label": select_control_display_label(&Value::Array(flattened), selected_str, placeholder),
    })
}
