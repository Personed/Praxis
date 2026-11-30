//! Pure row <-> config mapping for the custom provider form
//! (`features/settings/provider-form-mapping.ts`).
//!
//! Host-bound pieces stay outside: row ids come from a caller-supplied
//! generator (the renderer uses `crypto.randomUUID()`), and validation errors
//! are returned as settings-catalog keys plus params instead of localized text.

use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::session_view_contracts::{js_value_text, js_value_truthy};
use crate::{detect_thinking_preset, key_value_rows_to_record, parse_positive_integer};

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ProviderFormError {
    pub key: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub params: Option<Map<String, Value>>,
}

const CUSTOM_THINKING_FIELDS: [(&str, &str); 5] = [
    ("minimal", "thinkingMinimal"),
    ("low", "thinkingLow"),
    ("medium", "thinkingMedium"),
    ("high", "thinkingHigh"),
    ("xhigh", "thinkingXHigh"),
];

fn claude_effort_map() -> Value {
    json!({ "minimal": null, "low": "low", "medium": "medium", "high": "high", "xhigh": "max" })
}

fn openai_effort_map() -> Value {
    json!({ "minimal": null, "low": "low", "medium": "medium", "high": "high", "xhigh": "xhigh" })
}

/// `String.prototype.trim`: ECMAScript WhiteSpace plus LineTerminator.
pub(crate) fn js_trim(text: &str) -> &str {
    let is_js_space = |ch: char| {
        matches!(
            ch,
            '\u{9}'
                | '\u{a}'
                | '\u{b}'
                | '\u{c}'
                | '\u{d}'
                | ' '
                | '\u{a0}'
                | '\u{1680}'
                | '\u{2000}'
                ..='\u{200a}'
                    | '\u{2028}'
                    | '\u{2029}'
                    | '\u{202f}'
                    | '\u{205f}'
                    | '\u{3000}'
                    | '\u{feff}'
        )
    };
    text.trim_matches(is_js_space)
}

/// `Number(text)` for string inputs (`StringToNumber`).
pub(crate) fn js_string_to_number(text: &str) -> f64 {
    let trimmed = js_trim(text);
    if trimmed.is_empty() {
        return 0.0;
    }
    for (prefix, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] {
        let lower = trimmed.get(..2).map(str::to_ascii_lowercase);
        if lower.as_deref() == Some(prefix) {
            let digits = &trimmed[2..];
            if digits.is_empty() {
                return f64::NAN;
            }
            return digits
                .chars()
                .try_fold(0.0_f64, |acc, ch| {
                    ch.to_digit(radix)
                        .map(|digit| acc * f64::from(radix) + f64::from(digit))
                })
                .unwrap_or(f64::NAN);
        }
    }
    let unsigned = trimmed.trim_start_matches(['+', '-']);
    if trimmed.len() - unsigned.len() > 1 {
        return f64::NAN;
    }
    if unsigned == "Infinity" {
        return if trimmed.starts_with('-') {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        };
    }
    let is_decimal_literal = unsigned
        .chars()
        .all(|ch| ch.is_ascii_digit() || matches!(ch, '.' | 'e' | 'E' | '+' | '-'));
    if !is_decimal_literal {
        return f64::NAN;
    }
    trimmed.parse::<f64>().unwrap_or(f64::NAN)
}

/// `Number.prototype.toString()` (radix 10) for finite and non-finite values.
pub(crate) fn js_number_to_string(value: f64) -> String {
    if value.is_nan() {
        return "NaN".to_string();
    }
    if value == 0.0 {
        return "0".to_string();
    }
    if value.is_infinite() {
        return if value > 0.0 { "Infinity" } else { "-Infinity" }.to_string();
    }
    let sign = if value < 0.0 { "-" } else { "" };
    let exp_form = format!("{:e}", value.abs());
    let (mantissa, exponent) = exp_form.split_once('e').expect("LowerExp has exponent");
    let digits: String = mantissa.chars().filter(char::is_ascii_digit).collect();
    let k = digits.len() as i32;
    let n = exponent.parse::<i32>().expect("integer exponent") + 1;
    let body = if k <= n && n <= 21 {
        format!("{digits}{}", "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", "0".repeat((-n) as usize))
    } else {
        let exponent = n - 1;
        let exponent_sign = if exponent < 0 { '-' } else { '+' };
        let tail = if k == 1 {
            String::new()
        } else {
            format!(".{}", &digits[1..])
        };
        format!("{}{tail}e{exponent_sign}{}", &digits[..1], exponent.abs())
    };
    format!("{sign}{body}")
}

/// `String(value)` for JSON-representable values.
fn js_string(value: &Value) -> String {
    match value {
        Value::Number(number) => number
            .as_f64()
            .map_or_else(|| number.to_string(), js_number_to_string),
        other => js_value_text(Some(other)),
    }
}

/// A JS number as JSON, emitting integral values as JSON integers.
fn js_number_json(value: f64) -> Value {
    if value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_991.0 {
        json!(value as i64)
    } else {
        json!(value)
    }
}

fn is_array_index(key: &str) -> bool {
    key.parse::<u32>()
        .is_ok_and(|index| index != u32::MAX && index.to_string() == key)
}

/// `Object.entries` ordering: array-index keys ascending, then insertion order.
fn js_object_entries(object: &Map<String, Value>) -> Vec<(&String, &Value)> {
    let mut indices: Vec<_> = object
        .iter()
        .filter(|(key, _)| is_array_index(key))
        .collect();
    indices.sort_by_key(|(key, _)| key.parse::<u32>().expect("array index"));
    indices.extend(object.iter().filter(|(key, _)| !is_array_index(key)));
    indices
}

fn str_field<'a>(row: &'a Value, key: &str) -> &'a str {
    row.get(key).and_then(Value::as_str).unwrap_or("")
}

fn non_nullish(value: Option<&Value>) -> Option<&Value> {
    value.filter(|value| !value.is_null())
}

/// `createCustomModelRow()` with the host-generated row id injected.
pub fn create_custom_model_row(row_id: &str) -> Value {
    json!({
        "rowId": row_id,
        "id": "",
        "name": "",
        "api": "",
        "baseUrl": "",
        "contextWindow": "128000",
        "maxTokens": "16384",
        "reasoning": false,
        "imageInput": false,
        "costInput": "",
        "costOutput": "",
        "costCacheRead": "",
        "costCacheWrite": "",
        "headers": [],
        "thinkingFormat": "none",
        "supportsUsageInStreaming": false,
        "adaptiveThinking": false,
        "allowEmptySignature": false,
        "thinkingPreset": "default",
        "thinkingOff": "",
        "thinkingMinimal": "",
        "thinkingLow": "low",
        "thinkingMedium": "medium",
        "thinkingHigh": "high",
        "thinkingXHigh": "xhigh",
    })
}

/// `recordToKeyValueRows`: one editable row per header entry.
pub fn record_to_key_value_rows(
    record: Option<&Value>,
    next_row_id: &mut dyn FnMut() -> String,
) -> Value {
    let Some(Value::Object(record)) = non_nullish(record) else {
        return json!([]);
    };
    Value::Array(
        js_object_entries(record)
            .into_iter()
            .map(|(key, value)| json!({ "rowId": next_row_id(), "key": key, "value": value }))
            .collect(),
    )
}

/// `modelConfigToRow`: map a stored custom model config back into an editable row.
///
/// `next_row_id` is called in renderer order: the discarded default row id,
/// the model row id, then one id per header row.
pub fn model_config_to_row(model: &Value, next_row_id: &mut dyn FnMut() -> String) -> Value {
    let mut row = create_custom_model_row(&next_row_id());
    let row_object = row.as_object_mut().expect("row object");
    let map = non_nullish(model.get("thinkingLevelMap"));
    let empty = Value::Object(Map::new());
    let compat = non_nullish(model.get("compat")).unwrap_or(&empty);
    let cost = non_nullish(model.get("cost"));
    let text_or = |value: Option<&Value>, fallback: &str| {
        non_nullish(value).map_or_else(|| fallback.to_string(), js_string)
    };
    let map_level = |level: &str| {
        non_nullish(map.and_then(|map| map.get(level)))
            .cloned()
            .unwrap_or_else(|| json!(""))
    };
    let cost_field = |key: &str| json!(text_or(cost.and_then(|cost| cost.get(key)), ""));
    let image_input = non_nullish(model.get("input"))
        .and_then(Value::as_array)
        .is_some_and(|input| input.iter().any(|kind| kind == "image"));
    let compat_truthy = |key: &str| json!(js_value_truthy(compat.get(key)));
    let or_empty = |key: &str| {
        non_nullish(model.get(key))
            .cloned()
            .unwrap_or_else(|| json!(""))
    };

    row_object.insert("rowId".to_string(), json!(next_row_id()));
    for key in ["id", "name", "reasoning"] {
        match model.get(key) {
            Some(value) => row_object.insert(key.to_string(), value.clone()),
            None => row_object.remove(key),
        };
    }
    let fields = [
        ("api", or_empty("api")),
        ("baseUrl", or_empty("baseUrl")),
        (
            "contextWindow",
            json!(text_or(model.get("contextWindow"), "128000")),
        ),
        ("maxTokens", json!(text_or(model.get("maxTokens"), "16384"))),
        ("imageInput", json!(image_input)),
        ("costInput", cost_field("input")),
        ("costOutput", cost_field("output")),
        ("costCacheRead", cost_field("cacheRead")),
        ("costCacheWrite", cost_field("cacheWrite")),
        (
            "headers",
            record_to_key_value_rows(model.get("headers"), next_row_id),
        ),
        (
            "thinkingFormat",
            compat
                .get("thinkingFormat")
                .filter(|format| format.is_string())
                .cloned()
                .unwrap_or_else(|| json!("none")),
        ),
        (
            "supportsUsageInStreaming",
            compat_truthy("supportsUsageInStreaming"),
        ),
        ("adaptiveThinking", compat_truthy("forceAdaptiveThinking")),
        ("allowEmptySignature", compat_truthy("allowEmptySignature")),
        ("thinkingPreset", json!(detect_thinking_preset(map))),
        ("thinkingOff", map_level("off")),
    ];
    for (key, value) in fields {
        row_object.insert(key.to_string(), value);
    }
    for (level, field) in CUSTOM_THINKING_FIELDS {
        row_object.insert(field.to_string(), map_level(level));
    }
    row
}

/// `rowThinkingLevelMap`: the thinking map a row persists, or `None` for the
/// provider default / non-reasoning models.
pub fn row_thinking_level_map(row: &Value) -> Option<Value> {
    if !js_value_truthy(row.get("reasoning")) {
        return None;
    }
    match row.get("thinkingPreset").and_then(Value::as_str) {
        Some("default") => None,
        Some("claude") => Some(claude_effort_map()),
        Some("openai") => Some(openai_effort_map()),
        _ => {
            let mut values = Map::new();
            let off = js_trim(str_field(row, "thinkingOff"));
            if !off.is_empty() {
                values.insert("off".to_string(), json!(off));
            }
            for (level, field) in CUSTOM_THINKING_FIELDS {
                let value = js_trim(str_field(row, field));
                let value = if value.is_empty() {
                    Value::Null
                } else {
                    json!(value)
                };
                values.insert(level.to_string(), value);
            }
            Some(Value::Object(values))
        }
    }
}

/// `rowProtocol`: the row API override beats the provider protocol.
pub fn row_protocol(row: &Value, provider_api: &str) -> String {
    let api = js_trim(str_field(row, "api"));
    if api.is_empty() { provider_api } else { api }.to_string()
}

/// `parseOptionalNumber`: blank is `None`; negative or non-finite values fail
/// with the `settings.providers.invalidNumber` catalog key.
pub fn parse_optional_number(value: &str) -> Result<Option<f64>, ProviderFormError> {
    if js_trim(value).is_empty() {
        return Ok(None);
    }
    let next = js_string_to_number(&value.replace(',', ""));
    if !next.is_finite() || next < 0.0 {
        let mut params = Map::new();
        params.insert("value".to_string(), json!(value));
        return Err(ProviderFormError {
            key: "settings.providers.invalidNumber",
            params: Some(params),
        });
    }
    Ok(Some(next))
}

/// `rowToModelInput`: the `CustomProviderModelInput` sent to the main process.
/// Optional fields are omitted exactly where the renderer leaves them undefined.
pub fn row_to_model_input(row: &Value, provider_api: &str) -> Result<Value, ProviderFormError> {
    let id = js_trim(str_field(row, "id"));
    if id.is_empty() {
        return Err(ProviderFormError {
            key: "settings.providers.modelIdRequired",
            params: None,
        });
    }
    let protocol = row_protocol(row, provider_api);
    let is_openai_completions = protocol == "openai-completions";
    let is_anthropic = protocol == "anthropic-messages";
    let thinking_level_map = row_thinking_level_map(row);

    let mut cost = Map::new();
    for (key, field) in [
        ("input", "costInput"),
        ("output", "costOutput"),
        ("cacheRead", "costCacheRead"),
        ("cacheWrite", "costCacheWrite"),
    ] {
        if let Some(value) = parse_optional_number(str_field(row, field))? {
            cost.insert(key.to_string(), js_number_json(value));
        }
    }

    let mut output = Map::new();
    output.insert("id".to_string(), json!(id));
    let name = js_trim(str_field(row, "name"));
    let name = if name.is_empty() { id } else { name };
    output.insert("name".to_string(), json!(name));
    for key in ["api", "baseUrl"] {
        let value = js_trim(str_field(row, key));
        if !value.is_empty() {
            output.insert(key.to_string(), json!(value));
        }
    }
    for key in ["contextWindow", "maxTokens"] {
        if let Some(value) = parse_positive_integer(row.get(key).and_then(Value::as_str)) {
            output.insert(key.to_string(), json!(value));
        }
    }
    if let Some(value) = row.get("reasoning") {
        output.insert("reasoning".to_string(), value.clone());
    }
    let input = if js_value_truthy(row.get("imageInput")) {
        json!(["text", "image"])
    } else {
        json!(["text"])
    };
    output.insert("input".to_string(), input);
    if !cost.is_empty() {
        output.insert("cost".to_string(), Value::Object(cost));
    }
    let headers = row
        .get("headers")
        .and_then(Value::as_array)
        .map_or(Value::Null, |rows| key_value_rows_to_record(rows));
    if !headers.is_null() {
        output.insert("headers".to_string(), headers);
    }
    if let Some(map) = thinking_level_map {
        output.insert("thinkingLevelMap".to_string(), map);
    }

    let mut compatibility = Map::new();
    let thinking_format = if is_openai_completions && js_value_truthy(row.get("reasoning")) {
        row.get("thinkingFormat").cloned().unwrap_or(Value::Null)
    } else {
        json!("none")
    };
    compatibility.insert("thinkingFormat".to_string(), thinking_format);
    if let Some(value) = row.get("supportsUsageInStreaming") {
        compatibility.insert("supportsUsageInStreaming".to_string(), value.clone());
    }
    if is_anthropic && js_value_truthy(row.get("adaptiveThinking")) {
        compatibility.insert("forceAdaptiveThinking".to_string(), json!(true));
    }
    if is_anthropic && js_value_truthy(row.get("allowEmptySignature")) {
        compatibility.insert("allowEmptySignature".to_string(), json!(true));
    }
    output.insert("compatibility".to_string(), Value::Object(compatibility));
    Ok(Value::Object(output))
}

/// `slugifyProviderId`: lowercase ASCII alphanumerics joined by single dashes.
pub fn slugify_provider_id(name: &str) -> String {
    let lowered = js_trim(name).to_lowercase();
    let mut slug = String::new();
    let mut pending_dash = false;
    for ch in lowered.chars() {
        if ch.is_ascii_lowercase() || ch.is_ascii_digit() {
            if pending_dash && !slug.is_empty() {
                slug.push('-');
            }
            pending_dash = false;
            slug.push(ch);
        } else {
            pending_dash = true;
        }
    }
    slug
}
