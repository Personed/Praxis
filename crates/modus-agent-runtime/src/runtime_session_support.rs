//! Small pure session/workspace support helpers.

use serde_json::{Number, Value};

/// Normalizes a workspace path for exact changed-file comparisons. Windows
/// comparisons use JavaScript Unicode `toLowerCase` semantics.
pub fn normalize_workspace_path_for_platform(path: &str, platform: &str) -> String {
    let normalized = path.replace('\\', "/");
    let mut without_current_dir = normalized.as_str();
    while let Some(rest) = without_current_dir.strip_prefix("./") {
        without_current_dir = rest;
    }
    if platform == "win32" {
        without_current_dir.to_lowercase()
    } else {
        without_current_dir.to_owned()
    }
}

/// Applies the optional high-thinking budget with exact delete-vs-replace
/// JavaScript object semantics.
pub fn set_session_thinking_budget(session: &mut Value, budget: Option<f64>) {
    let Some(agent) = session.get_mut("agent").and_then(Value::as_object_mut) else {
        return;
    };
    let budget_number = budget.and_then(|budget| {
        if budget.fract() == 0.0 && budget >= i64::MIN as f64 && budget <= i64::MAX as f64 {
            Some(Number::from(budget as i64))
        } else {
            Number::from_f64(budget)
        }
    });
    if let Some(budget) = budget_number {
        let mut budgets = serde_json::Map::new();
        budgets.insert("high".to_owned(), Value::Number(budget));
        agent.insert("thinkingBudgets".to_owned(), Value::Object(budgets));
    } else {
        agent.remove("thinkingBudgets");
    }
}
