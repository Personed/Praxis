//! Turn tool exposure and refusal decisions.
//!
//! Port of the pure helpers in `apps/desktop/src/main/agent/pi-sdk-runtime.ts`:
//! `growOnlyToolNames`, `filteredTurnToolNames` and `disallowedToolReason`.
//! The functions preserve JavaScript array ordering semantics, including
//! duplicates already present in the inputs.

pub const CORE_TOOL_NAMES: [&str; 8] = [
    "read",
    "bash",
    "terminal_run",
    "edit",
    "write",
    "grep",
    "find",
    "ls",
];
pub const TOOLS_EXPAND_TOOL_NAME: &str = "tools_expand";
pub const GOAL_TOOL_NAMES: [&str; 3] = ["get_goal", "create_goal", "complete_goal"];

/// RERANK-03 local tool filter decision for one turn. `selection` metadata is
/// host-owned and intentionally not needed to compute exposure.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TurnToolDecision {
    Off,
    Fallback,
    On { selected: Vec<String> },
}

/// Tools exposed to the model for a session grow monotonically: prior names
/// stay in their original order, and newly allowed names append in the order
/// supplied by the runtime. Like the TypeScript implementation, duplicates in
/// `allowed` are not collapsed when they were not already present.
pub fn grow_only_tool_names(previous: Option<&[String]>, allowed: &[String]) -> Vec<String> {
    let Some(previous) = previous else {
        return allowed.to_vec();
    };
    let mut exposed = previous.to_vec();
    for name in allowed {
        if !previous.iter().any(|existing| existing == name) {
            exposed.push(name.clone());
        }
    }
    exposed
}

/// Tools a turn proposes to expose before [`grow_only_tool_names`]. In `on`
/// mode the ranked selection is additive to core tools, `tools_expand` and the
/// goal tools; input order and duplicates from `allowed` are preserved.
pub fn filtered_turn_tool_names(allowed: &[String], decision: &TurnToolDecision) -> Vec<String> {
    let TurnToolDecision::On { selected } = decision else {
        return allowed.to_vec();
    };
    allowed
        .iter()
        .filter(|name| {
            CORE_TOOL_NAMES.contains(&name.as_str())
                || name.as_str() == TOOLS_EXPAND_TOOL_NAME
                || GOAL_TOOL_NAMES.contains(&name.as_str())
                || selected.iter().any(|candidate| candidate == *name)
        })
        .cloned()
        .collect()
}

/// Refusal text for a tool that is exposed but not allowed this turn.
/// `allowed` must be in the user-visible order of the TypeScript `Set`.
pub fn disallowed_tool_reason(
    tool_name: &str,
    profile: &str,
    allowed: &[String],
    allowed_outside_plan: &[String],
) -> String {
    if profile == "plan"
        && allowed_outside_plan
            .iter()
            .any(|name| name.as_str() == tool_name)
    {
        return format!(
            "Blocked {tool_name}: Plan Mode is read-only. Use {} to research and write the plan, or ask the user to switch to Build mode.",
            allowed.join(", ")
        );
    }
    format!("{tool_name} is not available in this turn. Use the tools this turn allows.")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_owned()).collect()
    }

    #[test]
    fn duplicate_newly_allowed_tools_follow_javascript_filter_semantics() {
        assert_eq!(
            grow_only_tool_names(Some(&[]), &names(&["custom", "custom"])),
            names(&["custom", "custom"])
        );
    }

    #[test]
    fn filtered_selection_preserves_allowed_order() {
        assert_eq!(
            filtered_turn_tool_names(
                &names(&["write", "custom", "read", "create_goal", "custom"]),
                &TurnToolDecision::On {
                    selected: names(&["custom"])
                },
            ),
            names(&["write", "custom", "read", "create_goal", "custom"])
        );
    }
}
