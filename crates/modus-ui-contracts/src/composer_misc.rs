use regex::Regex;
use serde_json::Value;
use std::sync::OnceLock;

/// Composer mode cycling: build becomes plan; every other mode returns to build.
pub fn cycle_composer_mode(mode: &str) -> &'static str {
    if mode == "build" { "plan" } else { "build" }
}

/// One-line queued prompt preview: whitespace collapsed, then trimmed.
pub fn queued_prompt_preview(text: &str) -> String {
    static WHITESPACE: OnceLock<Regex> = OnceLock::new();
    let whitespace = WHITESPACE.get_or_init(|| Regex::new(r"\s+").unwrap());
    whitespace.replace_all(text, " ").trim().to_string()
}

fn truthy_text(value: Option<&Value>) -> Option<&str> {
    value
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
}

fn is_hidden_picker_model(model: &Value) -> bool {
    let id = model.get("id").and_then(Value::as_str).unwrap_or("");
    match truthy_text(model.get("provider")) {
        Some(provider) => provider == "modus",
        None => id.starts_with("modus/"),
    }
}

/// Whether a stored model id can be picked in the session composer.
pub fn is_pickable_model(models: &[Value], model_id: &str) -> bool {
    models.iter().any(|model| {
        model.get("id").and_then(Value::as_str) == Some(model_id)
            && !is_hidden_picker_model(model)
            && model.get("available").and_then(Value::as_bool) == Some(true)
            && model.get("enabled").and_then(Value::as_bool) == Some(true)
    })
}
