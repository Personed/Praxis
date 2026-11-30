//! Small pure runtime support helpers.

use std::collections::HashMap;

use serde_json::Value;

/// Dedupes tool objects by `name` with JavaScript `Map` semantics: a later
/// duplicate replaces the value but keeps the first insertion position.
pub fn dedupe_tools_by_name(tools: &[Value]) -> Vec<Value> {
    let mut positions = HashMap::<String, usize>::new();
    let mut deduped = Vec::<Value>::new();
    for tool in tools {
        let name = tool.get("name").and_then(Value::as_str).unwrap_or("");
        if let Some(index) = positions.get(name).copied() {
            deduped[index] = tool.clone();
        } else {
            positions.insert(name.to_owned(), deduped.len());
            deduped.push(tool.clone());
        }
    }
    deduped
}

/// Formats the bounded continuation prompt for unfinished to-dos/QA.
pub fn todo_continuation_message(eligible_scripts: &[String], include_qa: bool) -> String {
    let todo = "Continue the remaining actionable to-dos from the current list. Update their statuses as work completes.";
    if !include_qa || eligible_scripts.is_empty() {
        return format!(
            "{todo} This is the single bounded continuation for this user turn; do not request another continuation."
        );
    }
    format!(
        "{todo} Required QA is still unverified. Eligible existing project check scripts: {}. Run only these named scripts through the current tool permission flow. This is the single bounded continuation for this user turn; do not request another continuation.",
        eligible_scripts.join(", ")
    )
}
