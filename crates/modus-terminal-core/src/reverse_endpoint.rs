//! Pure reverse-RPC endpoint configuration parsing.

use serde_json::{Value, json};

fn js_whitespace(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

fn unsigned_radix(rest: &str, radix: u32) -> Option<f64> {
    if rest.is_empty() || rest.starts_with('+') || rest.starts_with('-') {
        return None;
    }
    u128::from_str_radix(rest, radix)
        .ok()
        .map(|value| value as f64)
}

fn js_number(text: &str) -> Option<f64> {
    let trimmed = text.trim_matches(js_whitespace);
    if trimmed.is_empty() {
        return Some(0.0);
    }
    let (sign, body) = if let Some(rest) = trimmed.strip_prefix('-') {
        (-1.0, rest)
    } else {
        (1.0, trimmed.strip_prefix('+').unwrap_or(trimmed))
    };
    if body == "Infinity" {
        return Some(sign * f64::INFINITY);
    }
    for (prefix, radix) in [
        ("0x", 16),
        ("0X", 16),
        ("0o", 8),
        ("0O", 8),
        ("0b", 2),
        ("0B", 2),
    ] {
        if let Some(rest) = body.strip_prefix(prefix) {
            return unsigned_radix(rest, radix).map(|value| sign * value);
        }
    }
    if body.is_empty()
        || !body
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'e' | b'E' | b'+' | b'-'))
    {
        return None;
    }
    body.parse::<f64>().ok().map(|value| sign * value)
}

/// `terminalReverseEndpointFromEnv`: missing endpoint, normalized endpoint, or invalid-port error.
pub fn terminal_reverse_endpoint_from_env(port_value: Option<&str>, token: Option<&str>) -> Value {
    let (Some(port_value), Some(token)) = (port_value, token) else {
        return Value::Null;
    };
    if port_value.is_empty() || token.is_empty() {
        return Value::Null;
    }
    let port = js_number(port_value).unwrap_or(f64::NAN);
    if port.fract() != 0.0 || !port.is_finite() || port <= 0.0 || port > 65_535.0 {
        return json!({ "error": format!("Invalid MODUS_TERMINAL_REVERSE_PORT: {port_value}") });
    }
    json!({ "port": port as u16, "token": token })
}
