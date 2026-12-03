//! Pure Task State evidence-invalidation decisions.

use serde_json::Value;

/// Whether starting a tool with these capabilities must invalidate previously
/// verified task evidence. Write, shell and process capabilities are potentially
/// mutating; read/network-only tools are not. Dynamic tool input can only make
/// the decision stricter, never override a mutating capability back to read-only.
pub fn harness_tool_started_invalidates_evidence(
    capabilities: &[String],
    tool_name: Option<&str>,
    args: Option<&Value>,
) -> bool {
    if capabilities
        .iter()
        .any(|capability| matches!(capability.as_str(), "write" | "shell" | "process"))
    {
        return true;
    }
    if tool_name == Some("browser_tabs") {
        let action = args.and_then(|args| args.get("action"));
        return !matches!(action, Some(Value::String(action)) if action == "list");
    }
    false
}
