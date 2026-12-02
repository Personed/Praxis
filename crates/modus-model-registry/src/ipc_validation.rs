//! Pure validation/normalization for model/provider IPC payloads.
//!
//! Mirrors the small Zod schemas in `apps/desktop/src/main/ipc/schemas-part-03.ts`.
//! These functions are not routed to production IPC: they return the same normalized
//! object shape and the same user-facing Zod issue messages for JSON-representable input.

use serde_json::{Map, Value};

/// ECMAScript WhiteSpace + LineTerminator (`String.prototype.trim`).
fn is_js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\u{0009}'
            | '\u{000A}'
            | '\u{000B}'
            | '\u{000C}'
            | '\u{000D}'
            | '\u{0020}'
            | '\u{00A0}'
            | '\u{1680}'
            | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
}

fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_whitespace)
}

fn type_name(value: Option<&Value>) -> &'static str {
    match value {
        None => "undefined",
        Some(Value::Null) => "null",
        Some(Value::Bool(_)) => "boolean",
        Some(Value::Number(_)) => "number",
        Some(Value::String(_)) => "string",
        Some(Value::Array(_)) => "array",
        Some(Value::Object(_)) => "object",
    }
}

fn invalid_type(expected: &str, value: Option<&Value>) -> String {
    format!(
        "Invalid input: expected {expected}, received {}",
        type_name(value)
    )
}

fn object_input(input: &Value) -> Result<&Map<String, Value>, Vec<String>> {
    input
        .as_object()
        .ok_or_else(|| vec![invalid_type("object", Some(input))])
}

fn required_non_empty_string(
    object: &Map<String, Value>,
    key: &str,
    errors: &mut Vec<String>,
) -> Option<String> {
    match object.get(key) {
        Some(Value::String(value)) => {
            let trimmed = js_trim(value);
            if trimmed.is_empty() {
                errors.push("Too small: expected string to have >=1 characters".to_string());
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        other => {
            errors.push(invalid_type("string", other));
            None
        }
    }
}

fn optional_true(object: &Map<String, Value>, key: &str, errors: &mut Vec<String>) -> Option<bool> {
    match object.get(key) {
        None => None,
        Some(Value::Bool(true)) => Some(true),
        Some(_) => {
            errors.push("Invalid input: expected true".to_string());
            None
        }
    }
}

fn optional_string_max(
    object: &Map<String, Value>,
    key: &str,
    max_code_points: usize,
    errors: &mut Vec<String>,
) -> Option<String> {
    match object.get(key) {
        None => None,
        Some(Value::String(value)) => {
            if value.chars().count() > max_code_points {
                errors.push(format!(
                    "Too big: expected string to have <={max_code_points} characters"
                ));
                None
            } else {
                Some(value.clone())
            }
        }
        other => {
            errors.push(invalid_type("string", other));
            None
        }
    }
}

/// `providerAuthOperationSchema`: `{ operationId: nonEmptyString }`, with unknown keys stripped.
pub fn parse_provider_auth_operation_input(input: &Value) -> Result<Value, Vec<String>> {
    let object = object_input(input)?;
    let mut errors = Vec::new();
    let operation_id = required_non_empty_string(object, "operationId", &mut errors);
    if !errors.is_empty() {
        return Err(errors);
    }
    let mut output = Map::new();
    output.insert(
        "operationId".to_string(),
        Value::String(operation_id.unwrap()),
    );
    Ok(Value::Object(output))
}

/// `providerAuthResponseSchema`: operation id plus optional untrimmed `value` capped at 20,000
/// Zod characters (Unicode code points in Zod 4), with unknown keys stripped.
pub fn parse_provider_auth_response_input(input: &Value) -> Result<Value, Vec<String>> {
    let object = object_input(input)?;
    let mut errors = Vec::new();
    let operation_id = required_non_empty_string(object, "operationId", &mut errors);
    let value = optional_string_max(object, "value", 20_000, &mut errors);
    if !errors.is_empty() {
        return Err(errors);
    }
    let mut output = Map::new();
    output.insert(
        "operationId".to_string(),
        Value::String(operation_id.unwrap()),
    );
    if let Some(value) = value {
        output.insert("value".to_string(), Value::String(value));
    }
    Ok(Value::Object(output))
}

/// `providerAuthStartSchema`: provider plus optional literal `riskAcknowledged: true`, followed
/// by the Antigravity acknowledgement refinement. Unknown keys are stripped.
pub fn parse_provider_auth_start_input(input: &Value) -> Result<Value, Vec<String>> {
    let object = object_input(input)?;
    let mut errors = Vec::new();
    let provider = required_non_empty_string(object, "provider", &mut errors);
    let risk_acknowledged = optional_true(object, "riskAcknowledged", &mut errors);
    if errors.is_empty()
        && provider.as_deref() == Some("antigravity")
        && risk_acknowledged != Some(true)
    {
        errors.push("Antigravity sign-in requires risk acknowledgement.".to_string());
    }
    if !errors.is_empty() {
        return Err(errors);
    }
    let mut output = Map::new();
    output.insert("provider".to_string(), Value::String(provider.unwrap()));
    if risk_acknowledged == Some(true) {
        output.insert("riskAcknowledged".to_string(), Value::Bool(true));
    }
    Ok(Value::Object(output))
}

fn optional_string(
    object: &Map<String, Value>,
    key: &str,
    trim: bool,
    errors: &mut Vec<String>,
) -> Option<String> {
    match object.get(key) {
        None => None,
        Some(Value::String(value)) => Some(if trim {
            js_trim(value).to_string()
        } else {
            value.clone()
        }),
        other => {
            errors.push(invalid_type("string", other));
            None
        }
    }
}

fn required_boolean(
    object: &Map<String, Value>,
    key: &str,
    errors: &mut Vec<String>,
) -> Option<bool> {
    match object.get(key) {
        Some(Value::Bool(value)) => Some(*value),
        other => {
            errors.push(invalid_type("boolean", other));
            None
        }
    }
}

fn optional_non_empty_string_array(
    object: &Map<String, Value>,
    key: &str,
    errors: &mut Vec<String>,
) -> Option<Vec<String>> {
    let Some(value) = object.get(key) else {
        return None;
    };
    let Some(items) = value.as_array() else {
        errors.push(invalid_type("array", Some(value)));
        return None;
    };
    let mut output = Vec::with_capacity(items.len());
    for item in items {
        match item {
            Value::String(item) => {
                let trimmed = js_trim(item);
                if trimmed.is_empty() {
                    errors.push("Too small: expected string to have >=1 characters".to_string());
                } else {
                    output.push(trimmed.to_string());
                }
            }
            other => errors.push(invalid_type("string", Some(other))),
        }
    }
    Some(output)
}

/// `setProviderModelsEnabledSchema`: provider plus required boolean, with unknown keys stripped.
pub fn parse_set_provider_models_enabled_input(input: &Value) -> Result<Value, Vec<String>> {
    let object = object_input(input)?;
    let mut errors = Vec::new();
    let provider = required_non_empty_string(object, "provider", &mut errors);
    let enabled = required_boolean(object, "enabled", &mut errors);
    if !errors.is_empty() {
        return Err(errors);
    }
    let mut output = Map::new();
    output.insert("provider".to_string(), Value::String(provider.unwrap()));
    output.insert("enabled".to_string(), Value::Bool(enabled.unwrap()));
    Ok(Value::Object(output))
}

/// `configureProviderSchema`: provider, optional untrimmed API key, optional trimmed base URL,
/// and optional trimmed non-empty enabled model ids. Unknown keys are stripped.
pub fn parse_configure_provider_input(input: &Value) -> Result<Value, Vec<String>> {
    let object = object_input(input)?;
    let mut errors = Vec::new();
    let provider = required_non_empty_string(object, "provider", &mut errors);
    let api_key = optional_string(object, "apiKey", false, &mut errors);
    let base_url = optional_string(object, "baseUrl", true, &mut errors);
    let enabled_model_ids = optional_non_empty_string_array(object, "enabledModelIds", &mut errors);
    if !errors.is_empty() {
        return Err(errors);
    }
    let mut output = Map::new();
    output.insert("provider".to_string(), Value::String(provider.unwrap()));
    if let Some(api_key) = api_key {
        output.insert("apiKey".to_string(), Value::String(api_key));
    }
    if let Some(base_url) = base_url {
        output.insert("baseUrl".to_string(), Value::String(base_url));
    }
    if let Some(enabled_model_ids) = enabled_model_ids {
        output.insert(
            "enabledModelIds".to_string(),
            Value::Array(enabled_model_ids.into_iter().map(Value::String).collect()),
        );
    }
    Ok(Value::Object(output))
}

fn optional_boolean(
    object: &Map<String, Value>,
    key: &str,
    errors: &mut Vec<String>,
) -> Option<bool> {
    match object.get(key) {
        None => None,
        Some(Value::Bool(value)) => Some(*value),
        other => {
            errors.push(invalid_type("boolean", other));
            None
        }
    }
}

fn optional_non_empty_string(
    object: &Map<String, Value>,
    key: &str,
    errors: &mut Vec<String>,
) -> Option<String> {
    match object.get(key) {
        None => None,
        Some(Value::String(value)) => {
            let trimmed = js_trim(value);
            if trimmed.is_empty() {
                errors.push("Too small: expected string to have >=1 characters".to_string());
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        other => {
            errors.push(invalid_type("string", other));
            None
        }
    }
}

const THINKING_LEVEL_ENUM_ERROR: &str = "Invalid option: expected one of \"off\"|\"minimal\"|\"low\"|\"medium\"|\"high\"|\"xhigh\"|\"max\"";

fn optional_thinking_level(
    object: &Map<String, Value>,
    errors: &mut Vec<String>,
) -> Option<String> {
    match object.get("thinkingLevel") {
        None => None,
        Some(Value::String(value))
            if matches!(
                value.as_str(),
                "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
            ) =>
        {
            Some(value.clone())
        }
        Some(_) => {
            errors.push(THINKING_LEVEL_ENUM_ERROR.to_string());
            None
        }
    }
}

fn optional_int_range(
    object: &Map<String, Value>,
    key: &str,
    min: f64,
    max: f64,
    errors: &mut Vec<String>,
) -> Option<f64> {
    let Some(raw) = object.get(key) else {
        return None;
    };
    let Some(number) = raw.as_f64() else {
        errors.push(invalid_type("number", Some(raw)));
        return None;
    };
    if number.fract() != 0.0 {
        errors.push("Invalid input: expected int, received number".to_string());
        return None;
    }
    const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;
    if number > MAX_SAFE_INTEGER {
        errors.push("Too big: expected int to be <=9007199254740991".to_string());
    }
    if number < -MAX_SAFE_INTEGER {
        errors.push("Too small: expected int to be >=-9007199254740991".to_string());
    }
    if number < min {
        errors.push(format!("Too small: expected number to be >={}", min as u64));
    }
    if number > max {
        errors.push(format!("Too big: expected number to be <={}", max as u64));
    }
    Some(number)
}

/// `updateModelConfigSchema`: per-model configuration patch validation/normalization.
/// Unknown keys are stripped and output keys follow schema order.
pub fn parse_update_model_config_input(input: &Value) -> Result<Value, Vec<String>> {
    let object = object_input(input)?;
    let mut errors = Vec::new();
    let model = required_non_empty_string(object, "model", &mut errors);
    let enabled = optional_boolean(object, "enabled", &mut errors);
    let thinking_level = optional_thinking_level(object, &mut errors);
    let thinking_variant = optional_non_empty_string(object, "thinkingVariant", &mut errors);
    let context_window =
        optional_int_range(object, "contextWindow", 1_000.0, 10_000_000.0, &mut errors);
    let max_tokens = optional_int_range(object, "maxTokens", 1.0, 1_000_000.0, &mut errors);
    if !errors.is_empty() {
        return Err(errors);
    }
    let mut output = Map::new();
    output.insert("model".to_string(), Value::String(model.unwrap()));
    if let Some(enabled) = enabled {
        output.insert("enabled".to_string(), Value::Bool(enabled));
    }
    if let Some(thinking_level) = thinking_level {
        output.insert("thinkingLevel".to_string(), Value::String(thinking_level));
    }
    if let Some(thinking_variant) = thinking_variant {
        output.insert(
            "thinkingVariant".to_string(),
            Value::String(thinking_variant),
        );
    }
    if let Some(context_window) = context_window {
        output.insert(
            "contextWindow".to_string(),
            crate::js_number(context_window),
        );
    }
    if let Some(max_tokens) = max_tokens {
        output.insert("maxTokens".to_string(), crate::js_number(max_tokens));
    }
    Ok(Value::Object(output))
}

fn js_array_index(key: &str) -> Option<u32> {
    if key.is_empty()
        || (key.len() > 1 && key.starts_with('0'))
        || !key.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let value = key.parse::<u32>().ok()?;
    (value < u32::MAX).then_some(value)
}

fn js_property_order(object: &Map<String, Value>) -> Vec<&str> {
    let mut indexed: Vec<(u32, &str)> = object
        .keys()
        .filter_map(|key| js_array_index(key).map(|index| (index, key.as_str())))
        .collect();
    indexed.sort_by_key(|(index, _)| *index);
    indexed
        .into_iter()
        .map(|(_, key)| key)
        .chain(
            object
                .keys()
                .filter(|key| js_array_index(key).is_none())
                .map(String::as_str),
        )
        .collect()
}

fn quoted_key(key: &str) -> String {
    serde_json::to_string(key).unwrap_or_else(|_| format!("\"{key}\""))
}

/// `limitsCodexEnabledSchema`: strict `{ enabled: boolean }` validation.
pub fn parse_limits_codex_enabled_input(input: &Value) -> Result<Value, Vec<String>> {
    let object = object_input(input)?;
    let mut errors = Vec::new();
    let enabled = match object.get("enabled") {
        Some(Value::Bool(value)) => Some(*value),
        other => {
            errors.push(invalid_type("boolean", other));
            None
        }
    };
    let unknown: Vec<&str> = js_property_order(object)
        .into_iter()
        .filter(|key| *key != "enabled")
        .collect();
    if unknown.len() == 1 {
        errors.push(format!("Unrecognized key: {}", quoted_key(unknown[0])));
    } else if !unknown.is_empty() {
        let keys = unknown
            .iter()
            .map(|key| quoted_key(key))
            .collect::<Vec<_>>()
            .join(", ");
        errors.push(format!("Unrecognized keys: {keys}"));
    }
    if !errors.is_empty() {
        return Err(errors);
    }
    let mut output = Map::new();
    output.insert("enabled".to_string(), Value::Bool(enabled.unwrap()));
    Ok(Value::Object(output))
}
