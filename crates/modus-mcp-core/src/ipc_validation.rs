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
    let mut issues = ZodIssues::default();
    let value = zod_trimmed_string(object.get(key), Some(1), None, &mut issues);
    errors.extend(issues.messages);
    value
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

/// Zod issues; `aborted` mirrors Zod v4 non-continuable issues that skip refinements.
#[derive(Default)]
struct ZodIssues {
    messages: Vec<String>,
    aborted: bool,
}

impl ZodIssues {
    fn abort(&mut self, message: String) {
        self.messages.push(message);
        self.aborted = true;
    }

    fn merge(&mut self, other: ZodIssues) {
        self.messages.extend(other.messages);
        self.aborted |= other.aborted;
    }
}

fn js_number_to_string(number: f64) -> String {
    if number == 0.0 {
        return "0".to_string();
    }
    if number < 0.0 {
        return format!("-{}", js_number_to_string(-number));
    }
    let scientific = format!("{number:e}");
    let (mantissa, exponent) = scientific.split_once('e').unwrap_or((&scientific, "0"));
    let digits: String = mantissa.chars().filter(char::is_ascii_digit).collect();
    let k = digits.len() as i32;
    let n = exponent.parse::<i32>().unwrap_or(0) + 1;
    if k <= n && n <= 21 {
        format!("{digits}{}", "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", "0".repeat((-n) as usize))
    } else {
        let sign = if n - 1 < 0 { '-' } else { '+' };
        let magnitude = (n - 1).abs();
        if k == 1 {
            format!("{digits}e{sign}{magnitude}")
        } else {
            format!("{}.{}e{sign}{magnitude}", &digits[..1], &digits[1..])
        }
    }
}

fn js_string_to_number(text: &str) -> f64 {
    let text = js_trim(text);
    if text.is_empty() {
        return 0.0;
    }
    let radix = match text.get(..2) {
        Some("0x" | "0X") => Some(16),
        Some("0o" | "0O") => Some(8),
        Some("0b" | "0B") => Some(2),
        _ => None,
    };
    if let Some(radix) = radix {
        let body = &text[2..];
        if body.is_empty() || !body.chars().all(|character| character.is_digit(radix)) {
            return f64::NAN;
        }
        return body.chars().fold(0.0, |value, character| {
            value * f64::from(radix) + f64::from(character.to_digit(radix).unwrap_or(0))
        });
    }
    let unsigned = text.strip_prefix(['+', '-']).unwrap_or(text);
    if unsigned == "Infinity" {
        return if text.starts_with('-') {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        };
    }
    if !unsigned.starts_with(|character: char| character.is_ascii_digit() || character == '.')
        || !unsigned.chars().all(|character| {
            character.is_ascii_digit() || matches!(character, '.' | 'e' | 'E' | '+' | '-')
        })
    {
        return f64::NAN;
    }
    text.parse::<f64>().unwrap_or(f64::NAN)
}

fn js_to_string(value: &Value) -> String {
    match value {
        Value::Null => "null".to_string(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => number
            .as_f64()
            .map_or_else(|| number.to_string(), js_number_to_string),
        Value::String(text) => text.clone(),
        Value::Array(items) => items
            .iter()
            .map(|item| {
                if item.is_null() {
                    String::new()
                } else {
                    js_to_string(item)
                }
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".to_string(),
    }
}

fn js_to_number(value: &Value) -> f64 {
    match value {
        Value::Null => 0.0,
        Value::Bool(flag) => f64::from(u8::from(*flag)),
        Value::Number(number) => number.as_f64().unwrap_or(f64::NAN),
        Value::String(text) => js_string_to_number(text),
        Value::Array(_) => js_string_to_number(&js_to_string(value)),
        Value::Object(_) => f64::NAN,
    }
}

enum JsLength<'a> {
    Text(&'a str),
    Items(usize),
    Unknown(f64),
}

/// Zod length checks also run after a type failure on values with a `length`.
fn js_length(value: Option<&Value>) -> Option<JsLength<'_>> {
    match value? {
        Value::String(text) => Some(JsLength::Text(text)),
        Value::Array(items) => Some(JsLength::Items(items.len())),
        Value::Object(object) => object
            .get("length")
            .map(|length| JsLength::Unknown(js_to_number(length))),
        _ => None,
    }
}

fn zod_max(value: Option<&Value>, maximum: usize, issues: &mut ZodIssues) {
    let message = match js_length(value) {
        Some(JsLength::Text(text)) => {
            let units = text.encode_utf16().count();
            let length = if units > maximum {
                text.chars().count()
            } else {
                units
            };
            (length > maximum)
                .then(|| format!("Too big: expected string to have <={maximum} characters"))
        }
        Some(JsLength::Items(length)) => {
            (length > maximum).then(|| format!("Too big: expected array to have <={maximum} items"))
        }
        Some(JsLength::Unknown(length)) => (length.is_nan() || length > maximum as f64)
            .then(|| format!("Too big: expected unknown to be <={maximum}")),
        None => None,
    };
    issues.messages.extend(message);
}

fn zod_min(value: Option<&Value>, minimum: usize, issues: &mut ZodIssues) {
    let message = match js_length(value) {
        Some(JsLength::Text(text)) => {
            let units = text.encode_utf16().count();
            let length = if units >= minimum && units < minimum * 2 {
                text.chars().count()
            } else {
                units
            };
            (length < minimum)
                .then(|| format!("Too small: expected string to have >={minimum} characters"))
        }
        Some(JsLength::Items(length)) => (length < minimum)
            .then(|| format!("Too small: expected array to have >={minimum} items")),
        Some(JsLength::Unknown(length)) => (length.is_nan() || length < minimum as f64)
            .then(|| format!("Too small: expected unknown to be >={minimum}")),
        None => None,
    };
    issues.messages.extend(message);
}

fn zod_string<'a>(value: Option<&'a Value>, issues: &mut ZodIssues) -> Option<&'a str> {
    match value {
        Some(Value::String(text)) => Some(text),
        other => {
            issues.abort(invalid_type("string", other));
            None
        }
    }
}

/// `z.string().trim()` plus optional `.min()`/`.max()` in schema order.
fn zod_trimmed_string(
    value: Option<&Value>,
    min: Option<usize>,
    max: Option<usize>,
    issues: &mut ZodIssues,
) -> Option<String> {
    let trimmed = zod_string(value, issues).map(|text| js_trim(text).to_string());
    let checked = trimmed
        .as_ref()
        .map(|text| Value::String(text.clone()))
        .or_else(|| value.cloned());
    if let Some(minimum) = min {
        zod_min(checked.as_ref(), minimum, issues);
    }
    if let Some(maximum) = max {
        zod_max(checked.as_ref(), maximum, issues);
    }
    trimmed
}

/// Scalar `cwdSchema`/`nonEmptyString`. `None` represents JavaScript `undefined`.
pub fn parse_cwd_input(input: Option<&Value>) -> Result<Value, Vec<String>> {
    let mut issues = ZodIssues::default();
    let cwd = zod_trimmed_string(input, Some(1), None, &mut issues);
    if !issues.messages.is_empty() {
        return Err(issues.messages);
    }
    Ok(Value::String(cwd.unwrap()))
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

fn parse_server_name(object: &Map<String, Value>, issues: &mut ZodIssues) -> Option<String> {
    let mut field = ZodIssues::default();
    let name = zod_trimmed_string(object.get("name"), Some(1), Some(64), &mut field);
    if let Some(name) = name.as_deref().filter(|_| !field.aborted)
        && !ascii_word_name_valid(name)
    {
        field
            .messages
            .push("Server names may use letters, numbers, dot, dash and underscore.".to_string());
    }
    issues.merge(field);
    name
}

fn optional_enum(
    object: &Map<String, Value>,
    key: &str,
    allowed: &[&str],
    issues: &mut ZodIssues,
) -> Option<String> {
    match object.get(key) {
        None => None,
        Some(Value::String(value)) if allowed.contains(&value.as_str()) => Some(value.clone()),
        _ => {
            let expected = allowed
                .iter()
                .map(|option| format!("\"{option}\""))
                .collect::<Vec<_>>()
                .join("|");
            issues.abort(format!("Invalid option: expected one of {expected}"));
            None
        }
    }
}

fn parse_transport(object: &Map<String, Value>, issues: &mut ZodIssues) -> Option<String> {
    match object.get("transport") {
        Some(Value::String(value)) if matches!(value.as_str(), "stdio" | "http") => {
            Some(value.clone())
        }
        _ => {
            issues.abort("Invalid option: expected one of \"stdio\"|\"http\"".to_string());
            None
        }
    }
}

/// `z.array(z.string()).max(64)`.
fn optional_string_array(
    object: &Map<String, Value>,
    key: &str,
    max: usize,
    issues: &mut ZodIssues,
) -> Option<Vec<Value>> {
    let raw = object.get(key)?;
    let Value::Array(items) = raw else {
        issues.abort(invalid_type("array", Some(raw)));
        zod_max(Some(raw), max, issues);
        return None;
    };
    for item in items {
        zod_string(Some(item), issues);
    }
    zod_max(Some(raw), max, issues);
    Some(items.clone())
}

/// `z.record(z.string(), z.string())`; `__proto__` is not an own data key in JS output.
fn optional_string_record(
    object: &Map<String, Value>,
    key: &str,
    issues: &mut ZodIssues,
) -> Option<Map<String, Value>> {
    let raw = object.get(key)?;
    let Value::Object(record) = raw else {
        issues.abort(invalid_type("record", Some(raw)));
        return None;
    };
    let mut valid = true;
    let mut output = Map::new();
    for key in js_property_order(record) {
        if key == "__proto__" {
            continue;
        }
        match &record[key] {
            Value::String(value) => {
                output.insert(key.to_string(), Value::String(value.clone()));
            }
            other => {
                valid = false;
                issues.abort(invalid_type("string", Some(other)));
            }
        }
    }
    valid.then_some(output)
}

/// `mcpReadOnlyToolAllowlistSchema`.
fn optional_tool_allowlist(
    object: &Map<String, Value>,
    issues: &mut ZodIssues,
) -> Option<Vec<String>> {
    let raw = object.get("readOnlyToolAllowlist")?;
    let Value::Array(items) = raw else {
        issues.abort(invalid_type("array", Some(raw)));
        zod_max(Some(raw), 100, issues);
        return None;
    };
    let mut scope = ZodIssues::default();
    let mut names = Vec::new();
    for item in items {
        let mut element = ZodIssues::default();
        let name = zod_string(Some(item), &mut element);
        zod_max(Some(item), 256, &mut element);
        if let Some(name) = name.filter(|_| !element.aborted) {
            if js_trim(name).is_empty() {
                element
                    .messages
                    .push("Tool names cannot be empty.".to_string());
            }
            names.push(name.to_string());
        }
        scope.merge(element);
    }
    zod_max(Some(raw), 100, &mut scope);
    if !scope.aborted {
        let mut seen = std::collections::HashSet::new();
        if !names.iter().all(|name| seen.insert(name.as_str())) {
            scope
                .messages
                .push("Tool names must be unique.".to_string());
        }
    }
    let valid = scope.messages.is_empty();
    issues.merge(scope);
    valid.then_some(names)
}

/// `mcpUpsertSchema`: custom MCP server upsert payload validation/normalization.
/// Unknown keys are stripped and output keys follow schema order.
pub fn parse_mcp_upsert_input(input: Option<&Value>) -> Result<Value, Vec<String>> {
    let object = object_input(input)?;
    let mut issues = ZodIssues::default();

    let cwd = zod_trimmed_string(object.get("cwd"), Some(1), None, &mut issues);
    let name = parse_server_name(object, &mut issues);
    let original_name = object
        .get("originalName")
        .and_then(|value| zod_trimmed_string(Some(value), Some(1), None, &mut issues));
    let scope = optional_enum(object, "scope", &["user", "project"], &mut issues);
    let transport = parse_transport(object, &mut issues);
    let command = object
        .get("command")
        .and_then(|value| zod_trimmed_string(Some(value), None, None, &mut issues));
    let args = optional_string_array(object, "args", 64, &mut issues);
    let env = optional_string_record(object, "env", &mut issues);
    let url = object
        .get("url")
        .and_then(|value| zod_trimmed_string(Some(value), None, None, &mut issues));
    let headers = optional_string_record(object, "headers", &mut issues);
    let allowlist = optional_tool_allowlist(object, &mut issues);
    let enabled = match object.get("enabled") {
        Some(Value::Bool(value)) => Some(*value),
        other => {
            issues.abort(invalid_type("boolean", other));
            None
        }
    };

    if !issues.aborted {
        if transport.as_deref() == Some("stdio")
            && command
                .as_deref()
                .is_none_or(|value| js_trim(value).is_empty())
        {
            issues
                .messages
                .push("Local servers need a command.".to_string());
        }
        if transport.as_deref() == Some("http")
            && !url
                .as_deref()
                .is_some_and(|value| value.starts_with("http://") || value.starts_with("https://"))
        {
            issues
                .messages
                .push("Remote servers need an http(s) URL.".to_string());
        }
    }

    if !issues.messages.is_empty() {
        return Err(issues.messages);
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
        output.insert("args".to_string(), Value::Array(value));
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
