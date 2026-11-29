use serde_json::{Value, json};

/// Doom internal key value for a browser physical `KeyboardEvent.code`.
pub fn doom_input_dos_key(code: &str) -> Value {
    let special = match code {
        "Escape" => Some(256),
        "Enter" => Some(257),
        "Tab" => Some(258),
        "Backspace" => Some(259),
        "ArrowRight" => Some(68),
        "ArrowLeft" => Some(65),
        "ArrowDown" => Some(83),
        "ArrowUp" => Some(87),
        "ShiftLeft" => Some(340),
        "ShiftRight" => Some(344),
        "ControlLeft" => Some(341),
        "ControlRight" => Some(345),
        "AltLeft" => Some(342),
        "AltRight" => Some(346),
        "Space" => Some(32),
        _ => None,
    };
    if let Some(key) = special {
        return json!(key);
    }
    let bytes = code.as_bytes();
    if bytes.len() == 4 && bytes.starts_with(b"Key") && bytes[3].is_ascii_uppercase() {
        return json!(bytes[3] as i64);
    }
    if bytes.len() == 6 && bytes.starts_with(b"Digit") && bytes[5].is_ascii_digit() {
        return json!(bytes[5] as i64);
    }
    if let Some(number) = code
        .strip_prefix('F')
        .and_then(|rest| rest.parse::<i64>().ok())
        && (1..=12).contains(&number)
        && code.len() == if number < 10 { 2 } else { 3 }
    {
        return json!(289 + number);
    }
    Value::Null
}

/// Physical-code fallback used by WebView2/accessibility keyboard events.
pub fn doom_input_physical_code(code: &str, key: &str) -> String {
    if !code.is_empty() {
        return code.to_string();
    }
    let bytes = key.as_bytes();
    if bytes.len() == 1 && bytes[0].is_ascii_alphabetic() {
        return format!("Key{}", bytes[0].to_ascii_uppercase() as char);
    }
    if bytes.len() == 1 && bytes[0].is_ascii_digit() {
        return format!("Digit{}", bytes[0] as char);
    }
    if key == " " {
        return "Space".to_string();
    }
    match key {
        "Control" => "ControlLeft".to_string(),
        "Shift" => "ShiftLeft".to_string(),
        "Alt" => "AltLeft".to_string(),
        _ => key.to_string(),
    }
}
