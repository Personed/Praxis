//! Small pure UI value helpers shared with the renderer.

pub fn tool_target_path(args: Option<&serde_json::Value>) -> Option<String> {
    args?
        .get("path")
        .and_then(serde_json::Value::as_str)
        .filter(|path| !path.trim().is_empty())
        .map(str::to_string)
}

pub fn file_ref_core(text: &str) -> String {
    text.trim().to_string()
}

pub fn looks_like_file_ref(text: &str) -> bool {
    let core = file_ref_core(text);
    if core.is_empty() || core.chars().any(char::is_whitespace) {
        return false;
    }
    core.contains('.') || core.contains('/') || core.contains('\\')
}

pub fn class_names(values: &[serde_json::Value]) -> String {
    values
        .iter()
        .filter_map(serde_json::Value::as_str)
        .filter(|value| !value.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn width_tier(width: f64, md: f64, lg: f64) -> &'static str {
    if !(width > 0.0) {
        return "lg";
    }
    if width < md {
        return "sm";
    }
    if width < lg {
        return "md";
    }
    "lg"
}
