//! Response parsers for provider usage endpoints (`parseOpenRouter` / `parseDeepSeek` in
//! `provider-limits-service.ts`). Fetching, caching and the Codex subprocess stay in Node.

use serde_json::{Map, Value, json};

use crate::js_number;

/// JS `Number(string)` for the inputs these APIs return; `None` where JS yields `NaN`.
fn js_string_to_number(text: &str) -> Option<f64> {
    let trimmed = text.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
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
            return u128::from_str_radix(rest, radix)
                .ok()
                .map(|value| value as f64)
                .filter(|_| !rest.starts_with('+'));
        }
    }
    let body = trimmed.trim_start_matches(['+', '-']);
    if body.is_empty() || trimmed.len() - body.len() > 1 {
        return None;
    }
    if body == "Infinity" {
        return Some(f64::INFINITY);
    }
    if !body
        .bytes()
        .all(|byte| byte.is_ascii_digit() || matches!(byte, b'.' | b'e' | b'E' | b'+' | b'-'))
    {
        return None;
    }
    trimmed.parse::<f64>().ok()
}

/// `number`: finite, non-negative numbers or numeric strings.
pub fn usage_number(value: Option<&Value>) -> Option<f64> {
    let parsed = match value? {
        Value::Number(number) => number.as_f64()?,
        Value::String(text) => js_string_to_number(text)?,
        _ => return None,
    };
    (parsed.is_finite() && parsed >= 0.0).then_some(parsed)
}

pub fn parse_openrouter(body: &Value) -> Option<Vec<Value>> {
    let data = body.get("data")?.as_object()?;
    let usage = usage_number(data.get("usage"));
    let limit = usage_number(data.get("limit"));
    let remaining = usage_number(data.get("limit_remaining"));
    if usage.is_none() && limit.is_none() && remaining.is_none() {
        return None;
    }
    let mut metrics = Vec::new();
    if let Some(usage) = usage {
        metrics.push(json!({ "id": "usage", "label": "Key usage", "kind": "usage", "value": js_number(usage), "unit": "USD" }));
    }
    if let Some(limit) = limit {
        let mut metric = json!({
          "id": "budget", "label": "Key budget", "kind": "budget",
          "value": js_number(limit), "unit": "USD", "limit": js_number(limit),
        });
        if let Some(remaining) = remaining {
            metric["remaining"] = js_number(remaining);
        }
        metrics.push(metric);
    }
    Some(metrics)
}

pub fn parse_deepseek(body: &Value) -> Option<Vec<Value>> {
    let entries = body.as_object()?.get("balance_infos")?.as_array()?;
    let entry: &Map<String, Value> = entries.iter().filter_map(Value::as_object).find(|item| {
        item.get("currency").is_some_and(Value::is_string)
            && usage_number(item.get("total_balance")).is_some()
    })?;
    let value = usage_number(entry.get("total_balance"))?;
    let currency = entry
        .get("currency")
        .and_then(Value::as_str)
        .filter(|currency| {
            currency.len() == 3 && currency.bytes().all(|byte| byte.is_ascii_uppercase())
        })?;
    Some(vec![json!({
      "id": "balance", "label": "Account balance", "kind": "balance", "value": js_number(value), "unit": currency,
    })])
}
