//! Pure model thinking option, selection, and identity-label contracts.

pub fn model_thinking_options(model: &serde_json::Value) -> Vec<serde_json::Value> {
    if let Some(options) = model
        .get("thinkingOptions")
        .and_then(serde_json::Value::as_array)
    {
        if !options.is_empty() {
            return options.clone();
        }
    }
    let levels = model
        .get("thinkingLevels")
        .and_then(serde_json::Value::as_array)
        .filter(|levels| !levels.is_empty())
        .cloned()
        .unwrap_or_else(|| {
            vec![
                model
                    .get("thinkingLevel")
                    .cloned()
                    .unwrap_or(serde_json::Value::Null),
            ]
        });
    levels
        .into_iter()
        .map(|level| {
            let text = level.as_str().unwrap_or("").to_string();
            serde_json::json!({ "value": text, "label": text, "level": level })
        })
        .collect()
}

pub fn selected_thinking_option(model: &serde_json::Value) -> serde_json::Value {
    let options = model_thinking_options(model);
    let variant = model
        .get("thinkingVariant")
        .and_then(serde_json::Value::as_str);
    let level = model
        .get("thinkingLevel")
        .and_then(serde_json::Value::as_str);
    options
        .iter()
        .find(|option| {
            variant.is_some() && option.get("value").and_then(serde_json::Value::as_str) == variant
        })
        .or_else(|| {
            options.iter().find(|option| {
                level.is_some() && option.get("level").and_then(serde_json::Value::as_str) == level
            })
        })
        .or_else(|| options.first())
        .cloned()
        .unwrap_or_else(|| serde_json::json!({ "value": "off", "label": "off", "level": "off" }))
}

fn js_number(text: Option<&str>) -> Option<f64> {
    let trimmed = text?.trim();
    if trimmed.is_empty() {
        return Some(0.0);
    }
    if let Some(hex) = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
    {
        return u64::from_str_radix(hex, 16).ok().map(|value| value as f64);
    }
    trimmed.parse::<f64>().ok()
}

fn format_integer_en_grouped(value: i64) -> String {
    let negative = value < 0;
    let digits = value.unsigned_abs().to_string();
    let mut groups = Vec::new();
    let mut end = digits.len();
    while end > 3 {
        groups.push(&digits[end - 3..end]);
        end -= 3;
    }
    groups.push(&digits[..end]);
    let mut output = if negative {
        "-".to_string()
    } else {
        String::new()
    };
    output.push_str(&groups.into_iter().rev().collect::<Vec<_>>().join(","));
    output
}

pub fn selected_thinking_label(model: &serde_json::Value) -> String {
    if model
        .get("thinkingBudget")
        .is_some_and(|value| !value.is_null())
    {
        let tokens = js_number(
            model
                .get("thinkingVariant")
                .and_then(serde_json::Value::as_str),
        );
        let level = model
            .get("thinkingLevel")
            .and_then(serde_json::Value::as_str);
        if level != Some("off")
            && tokens.is_some_and(|value| {
                value.fract() == 0.0 && value.abs() <= 9.007_199_254_740_991e15
            })
        {
            return format!(
                "{} tokens",
                format_integer_en_grouped(tokens.unwrap() as i64)
            );
        }
        return "Off".to_string();
    }
    selected_thinking_option(model)
        .get("label")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string()
}

pub fn model_identity_label(model: &serde_json::Value) -> String {
    let name = model
        .get("name")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    if model
        .get("supportsThinking")
        .and_then(serde_json::Value::as_bool)
        != Some(true)
    {
        return name.to_string();
    }
    let thinking = selected_thinking_label(model);
    if thinking.is_empty() || thinking == "Off" {
        name.to_string()
    } else {
        format!("{name} {thinking}")
    }
}
