//! Response parsers for provider usage endpoints and Codex rate-limit payloads
//! (`provider-limits-service.ts`). Fetching, caching and the Codex subprocess stay in Node.

use serde_json::{Map, Value, json};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

use crate::{js_number, js_number_string};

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

fn iso8601_ms(ms: i64) -> Option<String> {
    let seconds = ms.div_euclid(1_000);
    let millis = ms.rem_euclid(1_000);
    let time = OffsetDateTime::from_unix_timestamp(seconds).ok()?;
    Some(format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        time.year(),
        time.month() as u8,
        time.day(),
        time.hour(),
        time.minute(),
        time.second(),
        millis
    ))
}

fn reset_at_iso(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::Number(number) => {
            let seconds = number.as_f64()?;
            if !seconds.is_finite() {
                return None;
            }
            iso8601_ms((seconds * 1_000.0).trunc() as i64)
        }
        Value::String(text) => {
            let parsed = OffsetDateTime::parse(text, &Rfc3339).ok()?;
            iso8601_ms(parsed.unix_timestamp() * 1_000 + i64::from(parsed.millisecond()))
        }
        _ => None,
    }
}

/// `parseCodexRateLimits`: normalize the primary/secondary windows from the Codex app-server payload.
pub fn parse_codex_rate_limits(payload: &Value) -> Option<Vec<Value>> {
    let object = payload.as_object()?;
    let limits = object
        .get("rateLimits")
        .and_then(Value::as_object)
        .unwrap_or(object);
    let mut metrics = Vec::new();
    for (id, label) in [("primary", "Primary"), ("secondary", "Secondary")] {
        let Some(raw) = limits.get(id).and_then(Value::as_object) else {
            continue;
        };
        let Some(used) = usage_number(raw.get("usedPercent")) else {
            continue;
        };
        if used > 100.0 {
            continue;
        }
        let mut metric = json!({
          "id": id, "label": label, "kind": "rate-limit", "value": js_number(used), "unit": "%",
        });
        if let Some(window) = raw.get("windowDurationMins").and_then(Value::as_f64) {
            if window.is_finite() {
                metric["window"] = Value::String(format!("{} minutes", js_number_string(window)));
            }
        }
        if let Some(reset_at) = reset_at_iso(raw.get("resetsAt")) {
            metric["resetAt"] = Value::String(reset_at);
        }
        metrics.push(metric);
    }
    (!metrics.is_empty()).then_some(metrics)
}
