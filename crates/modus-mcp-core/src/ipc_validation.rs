//! Pure MCP IPC input validation/normalization ported from Zod schemas.
//!
//! These functions only mirror schema behavior. They do not route IPC, touch MCP
//! writers, live connections, processes, or production state.

use serde_json::{Map, Number, Value};

use crate::js_trim;

fn js_number(value: f64) -> Value {
    if value == 0.0 && value.is_sign_negative() {
        return Number::from_f64(value).map_or(Value::Null, Value::Number);
    }
    if value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_991.0 {
        Value::Number(Number::from(value as i64))
    } else {
        Number::from_f64(value).map_or(Value::Null, Value::Number)
    }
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

fn object_input(input: Option<&Value>) -> Result<&Map<String, Value>, Vec<String>> {
    match input {
        Some(Value::Object(object)) => Ok(object),
        other => Err(vec![invalid_type("object", other)]),
    }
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

fn required_string(
    object: &Map<String, Value>,
    key: &str,
    errors: &mut Vec<String>,
) -> Option<String> {
    match object.get(key) {
        Some(Value::String(value)) => Some(value.clone()),
        other => {
            errors.push(invalid_type("string", other));
            None
        }
    }
}

fn optional_string(
    object: &Map<String, Value>,
    key: &str,
    errors: &mut Vec<String>,
) -> Option<String> {
    match object.get(key) {
        None => None,
        Some(Value::String(value)) => Some(value.clone()),
        other => {
            errors.push(invalid_type("string", other));
            None
        }
    }
}

fn optional_trimmed_string(
    object: &Map<String, Value>,
    key: &str,
    errors: &mut Vec<String>,
) -> Option<String> {
    match object.get(key) {
        None => None,
        Some(Value::String(value)) => Some(js_trim(value).to_string()),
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

fn js_array_index(key: &str) -> Option<u32> {
    if key.is_empty()
        || (key.len() > 1 && key.starts_with('0'))
        || !key.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    let value = key.parse::<u32>().ok()?;
    (value < u32::MAX).then_some(value)
}

fn js_property_order(object: &Map<String, Value>) -> Vec<&str> {
    let mut integer_keys = object
        .keys()
        .filter_map(|key| js_array_index(key).map(|index| (index, key.as_str())))
        .collect::<Vec<_>>();
    integer_keys.sort_by_key(|(index, _)| *index);
    integer_keys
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
    format!("\"{key}\"")
}

fn strict_unknown_key_errors(
    object: &Map<String, Value>,
    allowed: &[&str],
    errors: &mut Vec<String>,
) {
    let unknown = js_property_order(object)
        .into_iter()
        .filter(|key| !allowed.contains(key))
        .collect::<Vec<_>>();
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
}

/// Scalar `cwdSchema`/`nonEmptyString`. `None` represents JavaScript `undefined`.
pub fn parse_cwd_input(input: Option<&Value>) -> Result<Value, Vec<String>> {
    match input {
        Some(Value::String(value)) => {
            let trimmed = js_trim(value);
            if trimmed.is_empty() {
                Err(vec![
                    "Too small: expected string to have >=1 characters".to_string(),
                ])
            } else {
                Ok(Value::String(trimmed.to_string()))
            }
        }
        other => Err(vec![invalid_type("string", other)]),
    }
}

fn parse_fingerprint(object: &Map<String, Value>, errors: &mut Vec<String>) -> Option<String> {
    match object.get("expectedFingerprint") {
        Some(Value::String(value)) => {
            let valid = value.len() == 64
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte));
            if valid {
                Some(value.clone())
            } else {
                errors.push("Invalid string: must match pattern /^[a-f0-9]{64}$/".to_string());
                None
            }
        }
        other => {
            errors.push(invalid_type("string", other));
            None
        }
    }
}

/// `mcpApproveSchema`: strict approval payload validation/normalization.
pub fn parse_mcp_approve_input(input: Option<&Value>) -> Result<Value, Vec<String>> {
    let object = object_input(input)?;
    let mut errors = Vec::new();
    let cwd = required_non_empty_string(object, "cwd", &mut errors);
    let name = required_non_empty_string(object, "name", &mut errors);
    let fingerprint = parse_fingerprint(object, &mut errors);
    strict_unknown_key_errors(object, &["cwd", "name", "expectedFingerprint"], &mut errors);
    if !errors.is_empty() {
        return Err(errors);
    }
    let mut output = Map::new();
    output.insert("cwd".to_string(), Value::String(cwd.unwrap()));
    output.insert("name".to_string(), Value::String(name.unwrap()));
    output.insert(
        "expectedFingerprint".to_string(),
        Value::String(fingerprint.unwrap()),
    );
    Ok(Value::Object(output))
}

fn required_nonnegative_int(
    object: &Map<String, Value>,
    key: &str,
    errors: &mut Vec<String>,
) -> Option<f64> {
    let Some(raw) = object.get(key) else {
        errors.push(invalid_type("number", None));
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
    if number < 0.0 {
        errors.push("Too small: expected number to be >=0".to_string());
    }
    Some(number)
}

fn parse_config_file_object(input: &Value, errors: &mut Vec<String>) -> Option<Map<String, Value>> {
    let Some(object) = input.as_object() else {
        errors.push(invalid_type("object", Some(input)));
        return None;
    };
    let path = required_string(object, "path", errors);
    let seq = required_nonnegative_int(object, "seq", errors);
    let exists = required_boolean(object, "exists", errors);
    let text = optional_string(object, "text", errors);
    let read_error = optional_string(object, "readError", errors);
    strict_unknown_key_errors(
        object,
        &["path", "seq", "exists", "text", "readError"],
        errors,
    );
    let mut output = Map::new();
    if let Some(path) = path {
        output.insert("path".to_string(), Value::String(path));
    }
    if let Some(seq) = seq {
        output.insert("seq".to_string(), js_number(seq));
    }
    if let Some(exists) = exists {
        output.insert("exists".to_string(), Value::Bool(exists));
    }
    if let Some(text) = text {
        output.insert("text".to_string(), Value::String(text));
    }
    if let Some(read_error) = read_error {
        output.insert("readError".to_string(), Value::String(read_error));
    }
    Some(output)
}

/// `mcpConfigFilesSchema`: strict config-file snapshot array validation/normalization.
pub fn parse_mcp_config_files_input(input: Option<&Value>) -> Result<Value, Vec<String>> {
    let Some(items) = input.and_then(Value::as_array) else {
        return Err(vec![invalid_type("array", input)]);
    };
    let mut errors = Vec::new();
    let mut output = Vec::new();
    for item in items {
        if let Some(object) = parse_config_file_object(item, &mut errors) {
            output.push(Value::Object(object));
        }
    }
    if items.len() < 2 {
        errors.push("Too small: expected array to have exactly 2 items".to_string());
    } else if items.len() > 2 {
        errors.push("Too big: expected array to have exactly 2 items".to_string());
    }
    if !errors.is_empty() {
        return Err(errors);
    }
    Ok(Value::Array(output))
}

fn ascii_word_name_valid(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b'-'))
}

fn parse_server_name(
    object: &Map<String, Value>,
    errors: &mut Vec<String>,
) -> (Option<String>, bool) {
    match object.get("name") {
        Some(Value::String(raw)) => {
            let value = js_trim(raw);
            let chars = value.chars().count();
            if chars < 1 {
                errors.push("Too small: expected string to have >=1 characters".to_string());
            }
            if chars > 64 {
                errors.push("Too big: expected string to have <=64 characters".to_string());
            }
            if !ascii_word_name_valid(value) {
                errors.push(
                    "Server names may use letters, numbers, dot, dash and underscore.".to_string(),
                );
            }
            (Some(value.to_string()), false)
        }
        other => {
            errors.push(invalid_type("string", other));
            (None, true)
        }
    }
}

fn optional_enum(
    object: &Map<String, Value>,
    key: &str,
    allowed: &[&str],
    error: &str,
    errors: &mut Vec<String>,
) -> (Option<String>, bool) {
    match object.get(key) {
        None => (None, false),
        Some(Value::String(value)) if allowed.contains(&value.as_str()) => {
            (Some(value.clone()), false)
        }
        Some(_) => {
            errors.push(error.to_string());
            (None, true)
        }
    }
}

fn parse_transport(
    object: &Map<String, Value>,
    errors: &mut Vec<String>,
) -> (Option<String>, bool) {
    match object.get("transport") {
        Some(Value::String(value)) if matches!(value.as_str(), "stdio" | "http") => {
            (Some(value.clone()), false)
        }
        _ => {
            errors.push("Invalid option: expected one of \"stdio\"|\"http\"".to_string());
            (None, true)
        }
    }
}

fn optional_string_array(
    object: &Map<String, Value>,
    key: &str,
    max: usize,
    errors: &mut Vec<String>,
) -> (Option<Vec<String>>, bool) {
    let Some(raw) = object.get(key) else {
        return (None, false);
    };
    let Some(items) = raw.as_array() else {
        errors.push(invalid_type("array", Some(raw)));
        return (None, true);
    };
    let mut structural_invalid = false;
    let mut output = Vec::new();
    for item in items {
        match item {
            Value::String(value) => output.push(value.clone()),
            other => {
                errors.push(invalid_type("string", Some(other)));
                structural_invalid = true;
            }
        }
    }
    if items.len() > max {
        errors.push(format!("Too big: expected array to have <={max} items"));
    }
    (Some(output), structural_invalid)
}

fn optional_string_record(
    object: &Map<String, Value>,
    key: &str,
    errors: &mut Vec<String>,
) -> (Option<Map<String, Value>>, bool) {
    let Some(raw) = object.get(key) else {
        return (None, false);
    };
    let Some(record) = raw.as_object() else {
        errors.push(invalid_type("record", Some(raw)));
        return (None, true);
    };
    let mut structural_invalid = false;
    let mut output = Map::new();
    for key in js_property_order(record) {
        match &record[key] {
            Value::String(value) => {
                output.insert(key.to_string(), Value::String(value.clone()));
            }
            other => {
                errors.push(invalid_type("string", Some(other)));
                structural_invalid = true;
            }
        }
    }
    (Some(output), structural_invalid)
}

fn optional_tool_allowlist(
    object: &Map<String, Value>,
    errors: &mut Vec<String>,
) -> (Option<Vec<String>>, bool) {
    let Some(raw) = object.get("readOnlyToolAllowlist") else {
        return (None, false);
    };
    let Some(items) = raw.as_array() else {
        errors.push(invalid_type("array", Some(raw)));
        return (None, true);
    };
    let mut structural_invalid = false;
    let mut output = Vec::new();
    for item in items {
        match item {
            Value::String(value) => {
                if value.chars().count() > 256 {
                    errors.push("Too big: expected string to have <=256 characters".to_string());
                }
                if js_trim(value).is_empty() {
                    errors.push("Tool names cannot be empty.".to_string());
                }
                output.push(value.clone());
            }
            other => {
                errors.push(invalid_type("string", Some(other)));
                structural_invalid = true;
            }
        }
    }
    if items.len() > 100 {
        errors.push("Too big: expected array to have <=100 items".to_string());
    }
    let mut unique = true;
    for (index, item) in output.iter().enumerate() {
        if output[..index].contains(item) {
            unique = false;
            break;
        }
    }
    if !structural_invalid && !unique {
        errors.push("Tool names must be unique.".to_string());
    }
    (Some(output), structural_invalid)
}

/// `mcpUpsertSchema`: custom MCP server upsert payload validation/normalization.
/// Unknown keys are stripped and output keys follow schema order.
pub fn parse_mcp_upsert_input(input: Option<&Value>) -> Result<Value, Vec<String>> {
    let object = object_input(input)?;
    let mut errors = Vec::new();
    let mut structural_invalid = false;

    let cwd = required_non_empty_string(object, "cwd", &mut errors);
    if !matches!(object.get("cwd"), Some(Value::String(_))) {
        structural_invalid = true;
    }
    let (name, invalid) = parse_server_name(object, &mut errors);
    structural_invalid |= invalid;
    let original_name = optional_non_empty_string(object, "originalName", &mut errors);
    if object
        .get("originalName")
        .is_some_and(|value| !value.is_string())
    {
        structural_invalid = true;
    }
    let (scope, invalid) = optional_enum(
        object,
        "scope",
        &["user", "project"],
        "Invalid option: expected one of \"user\"|\"project\"",
        &mut errors,
    );
    structural_invalid |= invalid;
    let (transport, invalid) = parse_transport(object, &mut errors);
    structural_invalid |= invalid;
    let command = optional_trimmed_string(object, "command", &mut errors);
    if object
        .get("command")
        .is_some_and(|value| !value.is_string())
    {
        structural_invalid = true;
    }
    let (args, invalid) = optional_string_array(object, "args", 64, &mut errors);
    structural_invalid |= invalid;
    let (env, invalid) = optional_string_record(object, "env", &mut errors);
    structural_invalid |= invalid;
    let url = optional_trimmed_string(object, "url", &mut errors);
    if object.get("url").is_some_and(|value| !value.is_string()) {
        structural_invalid = true;
    }
    let (headers, invalid) = optional_string_record(object, "headers", &mut errors);
    structural_invalid |= invalid;
    let (allowlist, invalid) = optional_tool_allowlist(object, &mut errors);
    structural_invalid |= invalid;
    let enabled = required_boolean(object, "enabled", &mut errors);
    if !matches!(object.get("enabled"), Some(Value::Bool(_))) {
        structural_invalid = true;
    }

    if !structural_invalid {
        if transport.as_deref() == Some("stdio") && command.as_deref().is_none_or(str::is_empty) {
            errors.push("Local servers need a command.".to_string());
        }
        if transport.as_deref() == Some("http")
            && !url
                .as_deref()
                .is_some_and(|value| value.starts_with("http://") || value.starts_with("https://"))
        {
            errors.push("Remote servers need an http(s) URL.".to_string());
        }
    }

    if !errors.is_empty() {
        return Err(errors);
    }
    let mut output = Map::new();
    output.insert("cwd".to_string(), Value::String(cwd.unwrap()));
    output.insert("name".to_string(), Value::String(name.unwrap()));
    if let Some(value) = original_name {
        output.insert("originalName".to_string(), Value::String(value));
    }
    if let Some(value) = scope {
        output.insert("scope".to_string(), Value::String(value));
    }
    output.insert("transport".to_string(), Value::String(transport.unwrap()));
    if let Some(value) = command {
        output.insert("command".to_string(), Value::String(value));
    }
    if let Some(value) = args {
        output.insert(
            "args".to_string(),
            Value::Array(value.into_iter().map(Value::String).collect()),
        );
    }
    if let Some(value) = env {
        output.insert("env".to_string(), Value::Object(value));
    }
    if let Some(value) = url {
        output.insert("url".to_string(), Value::String(value));
    }
    if let Some(value) = headers {
        output.insert("headers".to_string(), Value::Object(value));
    }
    if let Some(value) = allowlist {
        output.insert(
            "readOnlyToolAllowlist".to_string(),
            Value::Array(value.into_iter().map(Value::String).collect()),
        );
    }
    output.insert("enabled".to_string(), Value::Bool(enabled.unwrap()));
    Ok(Value::Object(output))
}
