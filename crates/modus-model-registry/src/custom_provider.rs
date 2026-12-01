use serde_json::{Map, Value};

use crate::js_number;

fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{000B}' | '\u{000C}' | '\r' | ' ' | '\u{00A0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
}

fn js_trim(value: &str) -> &str {
    value.trim_matches(is_js_space)
}

pub const THINKING_LEVELS: [&str; 7] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
pub const DEFAULT_CUSTOM_API: &str = "openai-completions";
pub const DEFAULT_CONTEXT_WINDOW: f64 = 128_000.0;
pub const DEFAULT_MAX_TOKENS: f64 = 16_384.0;

const CLIENT_USER_AGENT: &str = "Modus/0.1.0";
const STAINLESS_BLANK_HEADERS: [&str; 8] = [
    "X-Stainless-Arch",
    "X-Stainless-Lang",
    "X-Stainless-OS",
    "X-Stainless-Package-Version",
    "X-Stainless-Retry-Count",
    "X-Stainless-Runtime",
    "X-Stainless-Runtime-Version",
    "X-Stainless-Timeout",
];

/// Every header key Modus manages for fingerprint stripping (`MANAGED_CLIENT_HEADER_KEYS`).
pub const MANAGED_CLIENT_HEADER_KEYS: [&str; 10] = [
    "User-Agent",
    "X-Stainless-Arch",
    "X-Stainless-Lang",
    "X-Stainless-OS",
    "X-Stainless-Package-Version",
    "X-Stainless-Retry-Count",
    "X-Stainless-Runtime",
    "X-Stainless-Runtime-Version",
    "X-Stainless-Timeout",
    "x-goog-api-client",
];

const PROVIDER_ID_ERROR: &str =
    "Provider id must use lowercase letters, numbers, dashes, or underscores.";

/// `sanitizeProviderId`: `^[a-z0-9][a-z0-9-_]*$` after `trim().toLowerCase()`.
pub fn sanitize_provider_id(value: &str) -> Result<String, String> {
    let provider = js_trim(value).to_lowercase();
    let mut chars = provider.chars();
    let valid = chars
        .next()
        .is_some_and(|first| first.is_ascii_lowercase() || first.is_ascii_digit())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_');
    if valid {
        Ok(provider)
    } else {
        Err(PROVIDER_ID_ERROR.to_string())
    }
}

/// `sanitizeHeaders`: trims keys/values, drops empty pairs, `None` when nothing remains.
/// Like the TS version, a later duplicate trimmed key overwrites an earlier one in place.
pub fn sanitize_headers(headers: Option<&Map<String, Value>>) -> Option<Map<String, Value>> {
    let mut result = Map::new();
    for (key, value) in headers? {
        let key = js_trim(key);
        let value = value.as_str().map(js_trim).unwrap_or_default();
        if !key.is_empty() && !value.is_empty() {
            result.insert(key.to_string(), Value::String(value.to_string()));
        }
    }
    (!result.is_empty()).then_some(result)
}

/// `clientHeaderOverridesFor`: fingerprint overrides for a custom provider protocol.
pub fn client_header_overrides_for(api: Option<&str>) -> Option<Map<String, Value>> {
    let blank: &[&str] = match api? {
        "openai-completions" | "openai-responses" | "anthropic-messages" => {
            &STAINLESS_BLANK_HEADERS
        }
        "google-generative-ai" => &["x-goog-api-client"],
        _ => return None,
    };
    let mut overrides = Map::new();
    overrides.insert(
        "User-Agent".to_string(),
        Value::String(CLIENT_USER_AGENT.to_string()),
    );
    for key in blank {
        overrides.insert((*key).to_string(), Value::String(String::new()));
    }
    Some(overrides)
}

/// `applyClientHeaderOverrides`: `{ ...overrides, ...headers }`, or `headers` when no overrides apply.
pub fn apply_client_header_overrides(
    api: Option<&str>,
    headers: Option<Map<String, Value>>,
) -> Option<Map<String, Value>> {
    let Some(mut merged) = client_header_overrides_for(api) else {
        return headers;
    };
    for (key, value) in headers.unwrap_or_default() {
        merged.insert(key, value);
    }
    Some(merged)
}

/// `normalizeThinkingLevelMap`: known levels only (canonical order), trimmed non-empty strings or
/// `null`, with the legacy `{ off: null, minimal: "minimal" }` default migrated to `{ minimal: null }`.
pub fn normalize_thinking_level_map(
    input: Option<&Map<String, Value>>,
) -> Option<Map<String, Value>> {
    let input = input?;
    let mut next = Map::new();
    for level in THINKING_LEVELS {
        match input.get(level) {
            None => {}
            Some(Value::Null) => {
                next.insert(level.to_string(), Value::Null);
            }
            Some(Value::String(value)) => {
                let trimmed = js_trim(value);
                if !trimmed.is_empty() {
                    next.insert(level.to_string(), Value::String(trimmed.to_string()));
                }
            }
            Some(_) => {}
        }
    }
    if next.get("off") == Some(&Value::Null)
        && next.get("minimal").and_then(Value::as_str) == Some("minimal")
    {
        next.shift_remove("off");
        next.insert("minimal".to_string(), Value::Null);
    }
    (!next.is_empty()).then_some(next)
}

/// `normalizeModelInputKinds`: defaults to `["text"]`, always includes `text`, keeps `text`/`image`.
pub fn normalize_model_input_kinds(input: Option<&[Value]>) -> Vec<String> {
    let mut values: Vec<&str> = Vec::new();
    match input.filter(|items| !items.is_empty()) {
        Some(items) => {
            for item in items.iter().filter_map(Value::as_str) {
                if !values.contains(&item) {
                    values.push(item);
                }
            }
        }
        None => values.push("text"),
    }
    if !values.contains(&"text") {
        values.push("text");
    }
    values
        .into_iter()
        .filter(|kind| matches!(*kind, "text" | "image"))
        .map(str::to_string)
        .collect()
}

/// `sanitizeNonNegativeNumber`: finite, non-negative numbers only.
pub fn sanitize_non_negative_number(value: Option<&Value>) -> Option<f64> {
    value
        .and_then(Value::as_f64)
        .filter(|number| number.is_finite() && *number >= 0.0)
}

/// `normalizeCost`: each field sanitized, defaulting to 0.
pub fn normalize_cost(cost: Option<&Map<String, Value>>) -> Map<String, Value> {
    let mut result = Map::new();
    for key in ["input", "output", "cacheRead", "cacheWrite"] {
        let value =
            sanitize_non_negative_number(cost.and_then(|cost| cost.get(key))).unwrap_or(0.0);
        result.insert(key.to_string(), js_number(value));
    }
    result
}
