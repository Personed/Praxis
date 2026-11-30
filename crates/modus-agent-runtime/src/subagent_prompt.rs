//! Pure subagent prompt composition.

use crate::js;

/// Composes the model-facing subagent prompt, or returns the raw prompt when
/// the definition body is empty after JavaScript `trim` semantics.
pub fn compose_subagent_prompt(prompt: &str, subagent: Option<(&str, &str)>) -> String {
    let Some((name, body)) = subagent else {
        return prompt.to_owned();
    };
    let body = js::trim(body);
    if body.is_empty() {
        return prompt.to_owned();
    }
    format!(
        "<subagent_definition name=\"{name}\">\n{body}\n</subagent_definition>\n\n<task>\n{prompt}\n</task>"
    )
}
