use regex::Regex;
use std::sync::OnceLock;

/// User-visible task text after stripping the internal subagent role definition.
pub fn visible_subagent_prompt(text: &str) -> String {
    static DEFINITION: OnceLock<Regex> = OnceLock::new();
    static TASK: OnceLock<Regex> = OnceLock::new();
    let definition = DEFINITION.get_or_init(|| {
        Regex::new(r"(?s)^\s*<subagent_definition[^>]*>.*?(?:</subagent_definition>|$)").unwrap()
    });
    if !definition.is_match(text) {
        return text.to_string();
    }
    let rest = definition.replace(text, "");
    let task =
        TASK.get_or_init(|| Regex::new(r"(?s)^\s*<task>\s*(.*?)\s*(?:</task>\s*)?$").unwrap());
    task.captures(&rest)
        .and_then(|captures| captures.get(1))
        .map_or_else(
            || rest.trim().to_string(),
            |value| value.as_str().trim().to_string(),
        )
}
