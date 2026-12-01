//! Pure model thinking-state projection ported from `model-service.ts`.
//!
//! The live catalog, native-provider manifest and pi registry remain in Node; callers pass the
//! already-resolved model row, config row, native model entry and catalog reasoning capability as
//! JSON inputs. No IPC channel or writer consumes this module yet.

use serde_json::{Map, Value, json};

use crate::custom_provider::{THINKING_LEVELS, normalize_thinking_level_map};
use crate::registry::truthy;

#[derive(Clone, Copy, Default)]
pub struct ThinkingStateInput<'a> {
    pub model: Option<&'a Value>,
    pub config: Option<&'a Value>,
    pub native_model: Option<&'a Value>,
    pub catalog_capability: Option<&'a Value>,
}

fn field<'a>(value: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    value.and_then(|value| value.get(key))
}

fn str_field<'a>(value: Option<&'a Value>, key: &str) -> Option<&'a str> {
    field(value, key).and_then(Value::as_str)
}

fn normalize_thinking_variant(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn is_openrouter_dynamic_route(model: Option<&Value>) -> bool {
    str_field(model, "provider") == Some("openrouter")
        && matches!(
            str_field(model, "id"),
            Some("openrouter/free" | "openrouter/auto")
        )
}

fn option(value: &str, label: &str, level: &str, wire_value: Option<&str>) -> Value {
    let mut result = Map::new();
    result.insert("value".to_string(), Value::from(value));
    result.insert("label".to_string(), Value::from(label));
    result.insert("level".to_string(), Value::from(level));
    if let Some(wire_value) = wire_value {
        result.insert("wireValue".to_string(), Value::from(wire_value));
    }
    Value::Object(result)
}

fn off_option(label: &str) -> Value {
    option("off", label, "off", None)
}

fn positive_int_string(value: &Value) -> Option<String> {
    let number = value.as_f64()?;
    (number != 0.0 && number.is_finite()).then(|| js_number_string(number))
}

fn js_number_string(value: f64) -> String {
    if value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_991.0 {
        format!("{}", value as i64)
    } else {
        value.to_string()
    }
}

fn locale_number_string(value: f64) -> String {
    if value.fract() != 0.0 || value.abs() > 9_007_199_254_740_991.0 {
        return js_number_string(value);
    }
    let negative = value < 0.0;
    let digits = format!("{}", value.abs() as u64);
    let mut grouped = String::new();
    for (index, ch) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index) % 3 == 0 {
            grouped.push(',');
        }
        grouped.push(ch);
    }
    if negative {
        format!("-{grouped}")
    } else {
        grouped
    }
}

/// `thinkingLevelMapForModel`: a non-empty config JSON string wins over the model's map;
/// invalid JSON falls back to an empty object exactly like `parseJson`.
pub fn thinking_level_map_for_model(
    model: Option<&Value>,
    config: Option<&Value>,
) -> Option<Map<String, Value>> {
    if let Some(encoded) =
        field(config, "thinking_level_map_json").filter(|value| truthy(Some(value)))
    {
        let parsed = encoded
            .as_str()
            .and_then(|text| serde_json::from_str::<Value>(text).ok())
            .unwrap_or_else(|| json!({}));
        return normalize_thinking_level_map(parsed.as_object());
    }
    normalize_thinking_level_map(field(model, "thinkingLevelMap").and_then(Value::as_object))
}

/// `thinkingOptionsForModel`, with native/catalog lookups already resolved by the caller.
pub fn thinking_options_for_model(
    model: Option<&Value>,
    config: Option<&Value>,
    levels: &[String],
    native_model: Option<&Value>,
    catalog_capability: Option<&Value>,
) -> Vec<Value> {
    if str_field(model, "provider") == Some("antigravity")
        && let Some(variants) = field(native_model, "reasoningVariants").and_then(Value::as_object)
    {
        return variants
            .iter()
            .map(|(key, variant)| {
                let budget = field(Some(variant), "thinkingBudget").and_then(positive_int_string);
                let level = if budget.is_some() {
                    "high".to_string()
                } else {
                    field(Some(variant), "thinkingLevel")
                        .and_then(Value::as_str)
                        .unwrap_or(key)
                        .to_string()
                };
                let value = budget.clone().unwrap_or_else(|| key.clone());
                let label = budget
                    .and_then(|budget| budget.parse::<f64>().ok())
                    .map(|tokens| format!("{} tokens", locale_number_string(tokens)))
                    .unwrap_or_else(|| key.clone());
                let wire = field(Some(variant), "thinkingLevel")
                    .and_then(Value::as_str)
                    .filter(|wire| !wire.is_empty() && *wire != key);
                option(&value, &label, &level, wire)
            })
            .collect();
    }

    if str_field(model, "provider") == Some("antigravity")
        && str_field(native_model, "quotaRoute") == Some("gemini-cli")
    {
        let gemini3 = str_field(native_model, "id").is_some_and(|id| id.starts_with("gemini-3"));
        return vec![option(
            "default",
            &format!("Provider default{}", if gemini3 { " (low)" } else { "" }),
            if gemini3 { "low" } else { "off" },
            None,
        )];
    }

    if field(catalog_capability, "type").and_then(Value::as_str) == Some("options") {
        let options = field(catalog_capability, "options")
            .and_then(Value::as_array)
            .map_or(&[][..], Vec::as_slice);
        return options
            .iter()
            .map(|item| {
                if is_openrouter_dynamic_route(model)
                    && str_field(Some(item), "level") == Some("off")
                {
                    option(
                        str_field(Some(item), "value").unwrap_or_default(),
                        "Provider default",
                        "off",
                        None,
                    )
                } else {
                    item.clone()
                }
            })
            .collect();
    }

    let map = thinking_level_map_for_model(model, config);
    levels
        .iter()
        .map(|level| {
            let mapped = map.as_ref().and_then(|map| map.get(level));
            let mapped = mapped
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty());
            let value = mapped.unwrap_or(level);
            let wire = (value != level).then_some(value);
            let label = if level == "off" && is_openrouter_dynamic_route(model) {
                "Provider default"
            } else {
                value
            };
            option(value, label, level, wire)
        })
        .collect()
}

/// `thinkingBudgetForModel`: only the optional bounds, in insertion order.
pub fn thinking_budget_for_model(catalog_capability: Option<&Value>) -> Option<Map<String, Value>> {
    if field(catalog_capability, "type").and_then(Value::as_str) != Some("budget") {
        return None;
    }
    let mut budget = Map::new();
    for key in ["min", "max"] {
        if let Some(value) = field(catalog_capability, key).filter(|value| !value.is_null()) {
            budget.insert(key.to_string(), value.clone());
        }
    }
    Some(budget)
}

fn js_number_from_string(value: &str) -> f64 {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return 0.0;
    }
    if let Some(hex) = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
    {
        return u64::from_str_radix(hex, 16).map_or(f64::NAN, |value| value as f64);
    }
    match trimmed {
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        _ => trimmed.parse::<f64>().unwrap_or(f64::NAN),
    }
}

fn js_numeric_value(value: Option<&Value>) -> f64 {
    match value {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::String(text)) => js_number_from_string(text),
        Some(Value::Number(number)) => number.as_f64().unwrap_or(f64::NAN),
        Some(Value::Bool(flag)) => usize::from(*flag) as f64,
        Some(_) => f64::NAN,
    }
}

/// `budgetThinkingOption`, including JavaScript's `Number(null) === 0` edge case.
pub fn budget_thinking_option(
    value: Option<&Value>,
    budget: Option<&Map<String, Value>>,
) -> Option<Value> {
    if value.and_then(Value::as_str) == Some("off") {
        return Some(off_option("Off"));
    }
    let tokens = js_numeric_value(value);
    let integer = tokens.fract() == 0.0 && tokens.abs() <= 9_007_199_254_740_991.0;
    let below_min = budget
        .and_then(|budget| budget.get("min"))
        .and_then(Value::as_f64)
        .is_some_and(|min| tokens < min);
    let above_max = budget
        .and_then(|budget| budget.get("max"))
        .and_then(Value::as_f64)
        .is_some_and(|max| tokens > max);
    if !integer || tokens < 0.0 || tokens.is_nan() || below_min || above_max {
        return None;
    }
    Some(option(
        &js_number_string(tokens),
        &format!("{} tokens", locale_number_string(tokens)),
        "high",
        None,
    ))
}

pub fn clamp_thinking_variant(value: Option<&Value>, options: &[Value]) -> Value {
    let normalized = normalize_thinking_variant(value);
    options
        .iter()
        .find(|option| str_field(Some(option), "value").map(str::to_string) == normalized)
        .or_else(|| {
            options
                .iter()
                .find(|option| str_field(Some(option), "value") == Some("off"))
        })
        .or_else(|| options.first())
        .cloned()
        .unwrap_or_else(|| option("off", "off", "off", None))
}

pub fn selected_thinking_option(variant: Option<&Value>, level: &str, options: &[Value]) -> Value {
    let normalized = normalize_thinking_variant(variant);
    options
        .iter()
        .find(|option| str_field(Some(option), "value").map(str::to_string) == normalized)
        .or_else(|| {
            options
                .iter()
                .find(|option| str_field(Some(option), "level") == Some(level))
        })
        .cloned()
        .unwrap_or_else(|| clamp_thinking_variant(None, options))
}

/// `thinkingLevelsForModel`, including the pi-ai fallback level rules.
pub fn thinking_levels_for_model(
    model: Option<&Value>,
    config: Option<&Value>,
    native_model: Option<&Value>,
    catalog_capability: Option<&Value>,
) -> Vec<String> {
    if str_field(model, "provider") == Some("antigravity") && native_model.is_some() {
        if !truthy(field(native_model, "reasoningSupported")) {
            return vec!["off".to_string()];
        }
        if let Some(variants) = field(native_model, "reasoningVariants").and_then(Value::as_object)
        {
            let mut levels = Vec::new();
            for variant in variants.values() {
                let level = if truthy(field(Some(variant), "thinkingBudget")) {
                    "high"
                } else {
                    field(Some(variant), "thinkingLevel")
                        .and_then(Value::as_str)
                        .unwrap_or("low")
                };
                if !levels.iter().any(|existing| existing == level) {
                    levels.push(level.to_string());
                }
            }
            return levels;
        }
        if str_field(native_model, "quotaRoute") == Some("gemini-cli") {
            return vec![if str_field(native_model, "id")
                .is_some_and(|id| id.starts_with("gemini-3"))
            {
                "low".to_string()
            } else {
                "off".to_string()
            }];
        }
    }

    let reasoning = truthy(field(config, "reasoning"))
        || truthy(field(model, "reasoning"))
        || (model.is_none() && config.is_none());
    if !reasoning {
        return vec!["off".to_string()];
    }

    match field(catalog_capability, "type").and_then(Value::as_str) {
        Some("options") => {
            let mut levels = Vec::new();
            for option in field(catalog_capability, "options")
                .and_then(Value::as_array)
                .map_or(&[][..], Vec::as_slice)
            {
                if let Some(level) = str_field(Some(option), "level")
                    && !levels.iter().any(|existing| existing == level)
                {
                    levels.push(level.to_string());
                }
            }
            return levels;
        }
        Some("budget") => return vec!["off".to_string(), "high".to_string()],
        _ => {}
    }

    if let Some(map) = thinking_level_map_for_model(model, config) {
        return THINKING_LEVELS
            .iter()
            .copied()
            .filter_map(|level| {
                let mapped = map.get(level);
                if mapped == Some(&Value::Null) {
                    return None;
                }
                if level == "xhigh" && mapped.is_none() {
                    return None;
                }
                Some(level.to_string())
            })
            .collect();
    }

    if model.is_none() {
        return THINKING_LEVELS
            .iter()
            .map(|level| (*level).to_string())
            .collect();
    }

    if !truthy(field(model, "reasoning")) {
        return vec!["off".to_string()];
    }
    let map = field(model, "thinkingLevelMap").and_then(Value::as_object);
    THINKING_LEVELS
        .iter()
        .copied()
        .filter_map(|level| {
            let mapped = map.and_then(|map| map.get(level));
            if mapped == Some(&Value::Null) {
                return None;
            }
            if matches!(level, "xhigh" | "max") && mapped.is_none() {
                return None;
            }
            Some(level.to_string())
        })
        .collect()
}

fn clamp_thinking_level(value: &str, levels: &[String]) -> String {
    if levels.iter().any(|level| level == value) {
        value.to_string()
    } else {
        levels.first().cloned().unwrap_or_else(|| "off".to_string())
    }
}

fn state_object(
    levels: Vec<String>,
    options: Vec<Value>,
    selected: Value,
    budget: Option<Map<String, Value>>,
    budget_before_selected: bool,
) -> Value {
    let mut state = Map::new();
    state.insert("levels".to_string(), Value::from(levels));
    state.insert("options".to_string(), Value::from(options));
    if budget_before_selected {
        if let Some(budget) = budget {
            state.insert("budget".to_string(), Value::Object(budget));
        }
        state.insert("selected".to_string(), selected);
    } else {
        state.insert("selected".to_string(), selected);
    }
    Value::Object(state)
}

/// `thinkingStateForModel` as a pure projection. The result is the JSON-visible object:
/// JavaScript `undefined` fields (notably `budget`) are omitted.
pub fn thinking_state_for_model(input: ThinkingStateInput<'_>) -> Value {
    let levels = thinking_levels_for_model(
        input.model,
        input.config,
        input.native_model,
        input.catalog_capability,
    );
    let budget = thinking_budget_for_model(input.catalog_capability);

    if str_field(input.model, "provider") == Some("antigravity")
        && field(input.native_model, "reasoningVariants")
            .and_then(Value::as_object)
            .is_some()
    {
        let options = thinking_options_for_model(
            input.model,
            input.config,
            &levels,
            input.native_model,
            input.catalog_capability,
        );
        let variant = field(input.config, "thinking_variant");
        let selected = if variant
            .and_then(Value::as_str)
            .is_some_and(|value| !value.is_empty())
        {
            let level = clamp_thinking_level(
                str_field(input.config, "thinking_level").unwrap_or("off"),
                &levels,
            );
            selected_thinking_option(variant, &level, &options)
        } else {
            options.last().cloned().unwrap_or_else(|| off_option("off"))
        };
        return state_object(levels, options, selected, None, false);
    }

    if let Some(budget) = budget {
        let selected = if str_field(input.config, "thinking_level") == Some("off") {
            budget_thinking_option(Some(&Value::from("off")), Some(&budget))
        } else {
            budget_thinking_option(field(input.config, "thinking_variant"), Some(&budget))
        };
        return state_object(
            levels,
            vec![off_option("Off")],
            selected.unwrap_or_else(|| off_option("Off")),
            Some(budget),
            true,
        );
    }

    let options = thinking_options_for_model(
        input.model,
        input.config,
        &levels,
        input.native_model,
        input.catalog_capability,
    );
    let level = clamp_thinking_level(
        str_field(input.config, "thinking_level").unwrap_or("off"),
        &levels,
    );
    let selected =
        selected_thinking_option(field(input.config, "thinking_variant"), &level, &options);
    state_object(levels, options, selected, None, false)
}
