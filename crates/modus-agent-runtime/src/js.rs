//! JavaScript value semantics needed for exact TypeScript parity on JSON values.

use serde_json::{Map, Number, Value};

/// JavaScript truthiness of a JSON value (`undefined` is represented by `None`).
pub fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Number(number)) => number.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        Some(Value::String(text)) => !text.is_empty(),
        Some(Value::Array(_) | Value::Object(_)) => true,
    }
}

/// Property read on a value that is not `null`/`undefined` (`value.key`).
pub fn prop<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    match value {
        Value::Object(map) => map.get(key),
        _ => None,
    }
}

/// `Number.prototype.toString()` (radix 10).
pub fn number_to_string(value: f64) -> String {
    if value.is_nan() {
        return "NaN".to_owned();
    }
    if value == 0.0 {
        return "0".to_owned();
    }
    if value.is_infinite() {
        return if value > 0.0 { "Infinity" } else { "-Infinity" }.to_owned();
    }
    let sign = if value < 0.0 { "-" } else { "" };
    // Rust's `{:e}` prints the shortest round-tripping digits, like V8.
    let formatted = format!("{:e}", value.abs());
    let (mantissa, exponent) = formatted.split_once('e').expect("exponent form");
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let k = digits.len() as i64;
    let n = exponent.parse::<i64>().expect("exponent") + 1;
    let body = if k <= n && n <= 21 {
        format!("{digits}{}", "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", "0".repeat((-n) as usize))
    } else {
        let e = n - 1;
        let exp_sign = if e < 0 { '-' } else { '+' };
        if k == 1 {
            format!("{digits}e{exp_sign}{}", e.abs())
        } else {
            format!("{}.{}e{exp_sign}{}", &digits[..1], &digits[1..], e.abs())
        }
    };
    format!("{sign}{body}")
}

fn json_number_to_string(number: &Number) -> String {
    if let Some(n) = number.as_i64()
        && n.unsigned_abs() <= (1 << 53)
    {
        return n.to_string();
    }
    number_to_string(number.as_f64().unwrap_or(f64::NAN))
}

/// A JavaScript number as its JSON wire value: integral safe values stay
/// integers, non-finite values become `null` (what `JSON.stringify` emits).
pub fn number_value(value: f64) -> Value {
    if !value.is_finite() {
        return Value::Null;
    }
    if value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_992.0 {
        return Value::Number(Number::from(value as i64));
    }
    Number::from_f64(value).map_or(Value::Null, Value::Number)
}

/// `String(value)` for a JSON value.
pub fn to_js_string(value: &Value) -> String {
    match value {
        Value::Null => "null".to_owned(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => json_number_to_string(number),
        Value::String(text) => text.clone(),
        Value::Array(items) => items
            .iter()
            .map(|item| match item {
                Value::Null => String::new(),
                other => to_js_string(other),
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".to_owned(),
    }
}

/// ECMAScript WhiteSpace + LineTerminator (`String.prototype.trim`, regex `\s`).
pub fn is_js_whitespace(c: char) -> bool {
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

/// `String.prototype.trim`.
pub fn trim(text: &str) -> &str {
    text.trim_matches(is_js_whitespace)
}

/// `text.replace(/\s+/g, " ")`.
pub fn collapse_whitespace(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_run = false;
    for c in text.chars() {
        if is_js_whitespace(c) {
            if !in_run {
                out.push(' ');
                in_run = true;
            }
        } else {
            out.push(c);
            in_run = false;
        }
    }
    out
}

/// JavaScript `string.length` (UTF-16 code units).
pub fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// `string.slice(0, end)` in UTF-16 units. A surrogate pair split at `end`
/// leaves a lone surrogate in JavaScript; Rust strings cannot hold one, so it
/// becomes U+FFFD (what a renderer displays for it anyway).
pub fn utf16_prefix(text: &str, end: usize) -> String {
    let units: Vec<u16> = text.encode_utf16().take(end).collect();
    String::from_utf16_lossy(&units)
}

/// `string.slice(-count)` in UTF-16 units, with the same lone-surrogate
/// replacement caveat as [`utf16_prefix`].
pub fn utf16_suffix(text: &str, count: usize) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let start = units.len().saturating_sub(count);
    String::from_utf16_lossy(&units[start..])
}

/// ECMAScript "array index" property key: canonical integer in `0..2^32-1`.
pub fn array_index(key: &str) -> Option<u32> {
    if key.is_empty() || (key.len() > 1 && key.starts_with('0')) {
        return None;
    }
    if !key.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    key.parse::<u32>().ok().filter(|index| *index != u32::MAX)
}

/// `container[key]` where `key` is already a property-key string.
pub fn index_property<'a>(container: &'a Value, key: &str) -> Option<&'a Value> {
    match container {
        Value::Array(items) => array_index(key).and_then(|index| items.get(index as usize)),
        Value::Object(map) => map.get(key),
        _ => None,
    }
}

/// Own enumerable keys in JavaScript order: array indices ascending, then the
/// remaining keys in insertion order.
pub fn ordered_keys(map: &Map<String, Value>) -> Vec<&String> {
    let mut indices: Vec<(u32, &String)> = map
        .keys()
        .filter_map(|key| array_index(key).map(|index| (index, key)))
        .collect();
    indices.sort_by_key(|(index, _)| *index);
    let mut keys: Vec<&String> = indices.into_iter().map(|(_, key)| key).collect();
    keys.extend(map.keys().filter(|key| array_index(key).is_none()));
    keys
}

fn quote_into(text: &str, out: &mut String) {
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{0008}' => out.push_str("\\b"),
            '\u{000C}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

fn stringify_into(value: &Value, indent: &str, depth: usize, out: &mut String) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(flag) => out.push_str(if *flag { "true" } else { "false" }),
        Value::Number(number) => {
            let text = json_number_to_string(number);
            let finite = number.as_f64().is_some_and(f64::is_finite);
            out.push_str(if finite { &text } else { "null" });
        }
        Value::String(text) => quote_into(text, out),
        Value::Array(items) if items.is_empty() => out.push_str("[]"),
        Value::Object(map) if map.is_empty() => out.push_str("{}"),
        Value::Array(items) => {
            out.push('[');
            for (position, item) in items.iter().enumerate() {
                if position > 0 {
                    out.push(',');
                }
                newline(indent, depth + 1, out);
                stringify_into(item, indent, depth + 1, out);
            }
            newline(indent, depth, out);
            out.push(']');
        }
        Value::Object(map) => {
            out.push('{');
            for (position, key) in ordered_keys(map).into_iter().enumerate() {
                if position > 0 {
                    out.push(',');
                }
                newline(indent, depth + 1, out);
                quote_into(key, out);
                out.push(':');
                if !indent.is_empty() {
                    out.push(' ');
                }
                stringify_into(&map[key.as_str()], indent, depth + 1, out);
            }
            newline(indent, depth, out);
            out.push('}');
        }
    }
}

fn newline(indent: &str, depth: usize, out: &mut String) {
    if !indent.is_empty() {
        out.push('\n');
        out.push_str(&indent.repeat(depth));
    }
}

/// `JSON.stringify(value, null, indent)` for a JSON value (`indent` = `""`
/// for the compact form). `JSON.stringify(undefined)` is `None` at call sites.
pub fn json_stringify(value: &Value, indent: &str) -> String {
    let mut out = String::new();
    stringify_into(value, indent, 0, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn number_to_string_matches_v8() {
        let cases = [
            (1.0, "1"),
            (-1.5, "-1.5"),
            (0.1, "0.1"),
            (1e21, "1e+21"),
            (1.5e21, "1.5e+21"),
            (123456789012345680000.0, "123456789012345680000"),
            (1e-6, "0.000001"),
            (1e-7, "1e-7"),
            (1.25e-7, "1.25e-7"),
            (5e-324, "5e-324"),
            (f64::MAX, "1.7976931348623157e+308"),
            (-0.0, "0"),
            (f64::NAN, "NaN"),
            (f64::INFINITY, "Infinity"),
            (0.000123, "0.000123"),
            (100.0, "100"),
            (2.5e20, "250000000000000000000"),
        ];
        for (value, expected) in cases {
            assert_eq!(number_to_string(value), expected, "{value:?}");
        }
    }

    #[test]
    fn js_string_matches_string_constructor() {
        assert_eq!(
            to_js_string(&json!([1, null, [2, "a"], true, {}])),
            "1,,2,a,true,[object Object]"
        );
        assert_eq!(
            to_js_string(&json!(12345678901234567890u64)),
            "12345678901234567000"
        );
        assert_eq!(to_js_string(&json!(null)), "null");
    }

    #[test]
    fn json_stringify_matches_v8_layout_and_key_order() {
        let value: Value = serde_json::from_str(
            r#"{"b":1,"10":2,"2":3,"01":4,"4294967295":5,"4294967294":6,"nested":{"x":[],"y":{}},"list":[1.0,1e21,"\u0001\n\u2028"]}"#,
        )
        .unwrap();
        assert_eq!(
            json_stringify(&value, "  "),
            "{\n  \"2\": 3,\n  \"10\": 2,\n  \"4294967294\": 6,\n  \"b\": 1,\n  \"01\": 4,\n  \"4294967295\": 5,\n  \"nested\": {\n    \"x\": [],\n    \"y\": {}\n  },\n  \"list\": [\n    1,\n    1e+21,\n    \"\\u0001\\n\u{2028}\"\n  ]\n}"
        );
        assert_eq!(
            json_stringify(&json!({"a": [1, {"b": null}]}), ""),
            r#"{"a":[1,{"b":null}]}"#
        );
    }

    #[test]
    fn whitespace_helpers_use_ecmascript_sets() {
        assert_eq!(trim("\u{FEFF}\u{3000} a \u{0085}"), "a \u{0085}");
        assert_eq!(collapse_whitespace("a \t\n b\u{00A0}\u{2029}c"), "a b c");
        assert_eq!(utf16_len("😀a"), 3);
        assert_eq!(utf16_prefix("a😀", 2), "a\u{FFFD}");
    }
}
