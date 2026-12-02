//! Pure reverse-RPC endpoint configuration parsing.

use serde_json::{Value, json};

fn js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\u{0009}'
            | '\u{000a}'
            | '\u{000b}'
            | '\u{000c}'
            | '\u{000d}'
            | '\u{0020}'
            | '\u{00a0}'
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
    for (prefix, radix) in [
        ("0x", 16),
        ("0X", 16),
        ("0o", 8),
        ("0O", 8),
        ("0b", 2),
        ("0B", 2),
    ] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            return unsigned_radix(rest, radix);
        }
    }
    let negative = trimmed.starts_with('-');
    let unsigned = trimmed
        .strip_prefix('-')
        .or_else(|| trimmed.strip_prefix('+'))
        .unwrap_or(trimmed);
    if unsigned == "Infinity" {
        return Some(if negative {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        });
    }
    if trimmed
        .bytes()
        .all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'e' | b'E' | b'+' | b'-'))
    {
        return trimmed.parse::<f64>().ok();
    }
    None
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
