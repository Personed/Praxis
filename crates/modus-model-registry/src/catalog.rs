//! Bundled/remote model catalog (`catalog/models.json`, schema v2) validation, mirroring
//! `modelCatalogSchema` in `model-catalog-service.ts`. Error text is descriptive, not Zod's.

use serde_json::{Map, Value};

pub const CATALOG_TTL_MS: i64 = 5 * 60_000;
pub const REFRESH_INTERVAL_MS: i64 = 60 * 60_000;
pub const FETCH_TIMEOUT_MS: i64 = 10_000;
pub const MAX_CATALOG_BYTES: u64 = 10 * 1024 * 1024;

/// Pure cache freshness decision; filesystem access stays in the host adapter.
pub fn catalog_is_fresh_at(mtime_ms: f64, now_ms: f64) -> bool {
    now_ms - mtime_ms < CATALOG_TTL_MS as f64
}

/// Pure retry decision for non-OK catalog responses.
pub fn catalog_status_retryable(status: u16) -> bool {
    !(status < 500 && status != 408 && status != 429)
}

/// Pure retry backoff for the bounded three-attempt refresh loop.
pub fn catalog_retry_delay_ms(attempt: u32) -> u64 {
    200 * 2_u64.pow(attempt)
}

pub const CATALOG_SCHEMA_VERSION: i64 = 2;
const TOP_LEVEL_KEYS: [&str; 4] = ["schemaVersion", "generatedAt", "piVersion", "providers"];
const COST_KEYS: [&str; 5] = ["input", "output", "cacheRead", "cacheWrite", "tiers"];
const TIER_KEYS: [&str; 5] = [
    "inputTokensAbove",
    "input",
    "output",
    "cacheRead",
    "cacheWrite",
];
const REASONING_SOURCES: [&str; 2] = ["models.dev", "pi"];

/// A validated catalog. Model objects keep unknown keys (the TS schema is `.passthrough()`).
#[derive(Debug, Clone, PartialEq)]
pub struct ModelCatalog {
    pub generated_at: String,
    pub generated_at_ms: i64,
    pub pi_version: String,
    pub providers: Map<String, Value>,
}

type Check = Result<(), String>;

fn fail<T>(path: &str, message: &str) -> Result<T, String> {
    Err(format!("{path}: {message}"))
}

fn object<'a>(value: &'a Value, path: &str) -> Result<&'a Map<String, Value>, String> {
    value
        .as_object()
        .map_or_else(|| fail(path, "expected object"), Ok)
}

fn strict_keys(object: &Map<String, Value>, allowed: &[&str], path: &str) -> Check {
    match object.keys().find(|key| !allowed.contains(&key.as_str())) {
        Some(key) => fail(path, &format!("unrecognized key \"{key}\"")),
        None => Ok(()),
    }
}

fn string<'a>(
    object: &'a Map<String, Value>,
    key: &str,
    path: &str,
    min: usize,
) -> Result<&'a str, String> {
    match object.get(key).and_then(Value::as_str) {
        Some(text) if text.encode_utf16().count() >= min => Ok(text),
        Some(_) => fail(&format!("{path}.{key}"), "too short"),
        None => fail(&format!("{path}.{key}"), "expected string"),
    }
}

fn number(object: &Map<String, Value>, key: &str, path: &str) -> Result<f64, String> {
    object
        .get(key)
        .and_then(Value::as_f64)
        .map_or_else(|| fail(&format!("{path}.{key}"), "expected number"), Ok)
}

fn is_int(value: f64) -> bool {
    value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_991.0
}

fn positive_int(object: &Map<String, Value>, key: &str, path: &str) -> Check {
    let value = number(object, key, path)?;
    if is_int(value) && value > 0.0 {
        Ok(())
    } else {
        fail(&format!("{path}.{key}"), "expected positive integer")
    }
}

fn string_record(value: Option<&Value>, path: &str, nullable: bool) -> Check {
    let Some(value) = value else { return Ok(()) };
    for (key, entry) in object(value, path)? {
        if !(entry.is_string() || (nullable && entry.is_null())) {
            return fail(&format!("{path}.{key}"), "expected string");
        }
    }
    Ok(())
}

fn validate_cost(value: Option<&Value>, path: &str) -> Check {
    let cost = object(value.unwrap_or(&Value::Null), path)?;
    for key in ["input", "output", "cacheRead", "cacheWrite"] {
        number(cost, key, path)?;
    }
    if let Some(tiers) = cost.get("tiers") {
        let tiers = tiers
            .as_array()
            .map_or_else(|| fail(&format!("{path}.tiers"), "expected array"), Ok)?;
        for (index, tier) in tiers.iter().enumerate() {
            let tier_path = format!("{path}.tiers.{index}");
            let tier = object(tier, &tier_path)?;
            strict_keys(tier, &TIER_KEYS, &tier_path)?;
            if number(tier, "inputTokensAbove", &tier_path)? < 0.0 {
                return fail(
                    &format!("{tier_path}.inputTokensAbove"),
                    "expected non-negative number",
                );
            }
            for key in ["input", "output", "cacheRead", "cacheWrite"] {
                number(tier, key, &tier_path)?;
            }
        }
    }
    strict_keys(cost, &COST_KEYS, path)
}

fn validate_reasoning_capability(value: Option<&Value>, path: &str) -> Check {
    let Some(value) = value else { return Ok(()) };
    let capability = object(value, path)?;
    let source = string(capability, "source", path, 0)?;
    if !REASONING_SOURCES.contains(&source) {
        return fail(&format!("{path}.source"), "invalid option");
    }
    match capability.get("type").and_then(Value::as_str) {
        Some("options") => {
            strict_keys(capability, &["type", "source", "options"], path)?;
            let options = capability
                .get("options")
                .and_then(Value::as_array)
                .filter(|items| !items.is_empty());
            let options = options.map_or_else(
                || fail(&format!("{path}.options"), "expected non-empty array"),
                Ok,
            )?;
            for (index, option) in options.iter().enumerate() {
                let option_path = format!("{path}.options.{index}");
                let option = object(option, &option_path)?;
                strict_keys(
                    option,
                    &["value", "label", "level", "wireValue"],
                    &option_path,
                )?;
                string(option, "value", &option_path, 1)?;
                string(option, "label", &option_path, 1)?;
                let level = string(option, "level", &option_path, 0)?;
                if !crate::custom_provider::THINKING_LEVELS.contains(&level) {
                    return fail(&format!("{option_path}.level"), "invalid option");
                }
                if option.contains_key("wireValue") {
                    string(option, "wireValue", &option_path, 1)?;
                }
            }
            Ok(())
        }
        Some("budget") => {
            strict_keys(capability, &["type", "source", "min", "max"], path)?;
            let bound = |key: &str, positive: bool| -> Result<Option<f64>, String> {
                let Some(value) = capability.get(key) else {
                    return Ok(None);
                };
                let value = value
                    .as_f64()
                    .map_or_else(|| fail(&format!("{path}.{key}"), "expected number"), Ok)?;
                if !is_int(value) || value < 0.0 || (positive && value == 0.0) {
                    return fail(&format!("{path}.{key}"), "out of range");
                }
                Ok(Some(value))
            };
            let min = bound("min", false)?;
            let max = bound("max", true)?;
            if let (Some(min), Some(max)) = (min, max)
                && min > max
            {
                return fail(path, "Reasoning budget minimum must not exceed its maximum");
            }
            Ok(())
        }
        _ => fail(&format!("{path}.type"), "invalid discriminator"),
    }
}

fn validate_model(value: &Value, provider: &str, path: &str) -> Check {
    let model = object(value, path)?;
    for key in ["id", "name", "api", "provider"] {
        string(model, key, path, 1)?;
    }
    string(model, "baseUrl", path, 0)?;
    if !model.get("reasoning").is_some_and(Value::is_boolean) {
        return fail(&format!("{path}.reasoning"), "expected boolean");
    }
    validate_reasoning_capability(
        model.get("reasoningCapability"),
        &format!("{path}.reasoningCapability"),
    )?;
    string_record(
        model.get("thinkingLevelMap"),
        &format!("{path}.thinkingLevelMap"),
        true,
    )?;
    let input = model.get("input").and_then(Value::as_array);
    let input = input.map_or_else(|| fail(&format!("{path}.input"), "expected array"), Ok)?;
    if input
        .iter()
        .any(|kind| !matches!(kind.as_str(), Some("text" | "image")))
    {
        return fail(&format!("{path}.input"), "invalid option");
    }
    validate_cost(model.get("cost"), &format!("{path}.cost"))?;
    positive_int(model, "contextWindow", path)?;
    positive_int(model, "maxTokens", path)?;
    string_record(model.get("headers"), &format!("{path}.headers"), false)?;
    if let Some(compat) = model.get("compat") {
        object(compat, &format!("{path}.compat"))?;
    }
    let model_provider = string(model, "provider", path, 1)?;
    if model_provider != provider {
        return fail(
            &format!("{path}.provider"),
            &format!("Model provider {model_provider} does not match catalog provider {provider}"),
        );
    }
    Ok(())
}

/// `parseModelCatalog`: validates a decoded catalog document.
pub fn parse_model_catalog(value: &Value) -> Result<ModelCatalog, String> {
    let root = object(value, "catalog")?;
    if root.get("schemaVersion").and_then(Value::as_f64) != Some(CATALOG_SCHEMA_VERSION as f64) {
        return fail("catalog.schemaVersion", "expected 2");
    }
    let generated_at = string(root, "generatedAt", "catalog", 0)?;
    let generated_at_ms = parse_iso_datetime_ms(generated_at)
        .map_or_else(|| fail("catalog.generatedAt", "invalid ISO datetime"), Ok)?;
    let pi_version = string(root, "piVersion", "catalog", 1)?;
    let providers = object(
        root.get("providers").unwrap_or(&Value::Null),
        "catalog.providers",
    )?;
    for (provider, models) in providers {
        let path = format!("catalog.providers.{provider}");
        let models = models.as_array().filter(|items| !items.is_empty());
        let models = models.map_or_else(|| fail(&path, "expected non-empty array"), Ok)?;
        for (index, model) in models.iter().enumerate() {
            validate_model(model, provider, &format!("{path}.{index}"))?;
        }
    }
    strict_keys(root, &TOP_LEVEL_KEYS, "catalog")?;
    Ok(ModelCatalog {
        generated_at: generated_at.to_string(),
        generated_at_ms,
        pi_version: pi_version.to_string(),
        providers: providers.clone(),
    })
}

/// `applyCatalog` guard: a catalog older than the active one is ignored.
pub fn should_apply_catalog(current: &ModelCatalog, next: &ModelCatalog) -> bool {
    next.generated_at_ms >= current.generated_at_ms
}

fn digits(text: &str) -> Option<i64> {
    (!text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit()))
        .then(|| text.parse().ok())?
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let year_of_era = year - era * 400;
    let day_of_year = (153 * (month + if month > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

/// Zod v4 `z.string().datetime()` (UTC `Z` only, required seconds, optional fraction) to epoch milliseconds,
/// truncating extra fraction digits like `Date.parse`.
pub fn parse_iso_datetime_ms(text: &str) -> Option<i64> {
    let (date, time) = text.strip_suffix('Z')?.split_once('T')?;
    let mut date_parts = date.split('-');
    let (year, month, day) = (date_parts.next()?, date_parts.next()?, date_parts.next()?);
    if date_parts.next().is_some() || year.len() != 4 || month.len() != 2 || day.len() != 2 {
        return None;
    }
    let (year, month, day) = (digits(year)?, digits(month)?, digits(day)?);
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let month_days = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if !(1..=12).contains(&month) || day < 1 || day > month_days[(month - 1) as usize] {
        return None;
    }
    let (clock, fraction) = match time.split_once('.') {
        Some((clock, fraction)) => (clock, Some(fraction)),
        None => (time, None),
    };
    let clock_parts: Vec<&str> = clock.split(':').collect();
    if clock_parts.len() != 3 || clock_parts.iter().any(|part| part.len() != 2) {
        return None;
    }
    let hour = digits(clock_parts[0])?;
    let minute = digits(clock_parts[1])?;
    let second = digits(clock_parts[2])?;
    if hour > 23 || minute > 59 || second > 59 {
        return None;
    }
    let millis = match fraction {
        Some(fraction) => {
            digits(fraction)?;
            format!("{fraction:0<3}")[..3].parse::<i64>().ok()?
        }
        None => 0,
    };
    Some(
        ((days_from_civil(year, month, day) * 24 + hour) * 60 + minute) * 60_000
            + second * 1000
            + millis,
    )
}
