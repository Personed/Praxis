//! Host-independent active-tool resolution (`active-tool-resolution.ts`).

use crate::tool_filter::{GOAL_TOOL_NAMES, TOOLS_EXPAND_TOOL_NAME};
use crate::tool_registry::{
    ToolDescriptor, is_read_only_safe, matches_selector, resolve_active_tools,
};

pub const MCP_READ_ONLY_ALLOWLIST_SELECTOR: &str = "mcp:read-only-allowlist";
pub const SUBAGENT_TOOL_NAMES: [&str; 1] = ["task"];
pub const WAIT_TOOL_NAME: &str = "wait";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ActiveToolResolutionFacts {
    pub parent_session: bool,
    pub subagent_role: Option<String>,
    pub subagent_tools: Option<Vec<String>>,
    pub subagent_disallowed_tools: Vec<String>,
    pub allowlisted_mcp_names: Vec<String>,
    pub turn_tool_filter_enabled: bool,
    pub goal_tools_active: bool,
    pub subagent_read_only: bool,
}

fn contains(names: &[String], candidate: &str) -> bool {
    names.iter().any(|name| name == candidate)
}

fn disable(names: &mut Vec<String>, candidate: &str) {
    if !contains(names, candidate) {
        names.push(candidate.to_owned());
    }
}

/// Combine the already-resolved host facts exactly like
/// `resolveActiveToolNames(profile, facts, registry)`.
pub fn resolve_active_tool_names(
    entries: &[ToolDescriptor],
    profile: &str,
    facts: &ActiveToolResolutionFacts,
) -> Vec<String> {
    let mut active = resolve_active_tools(entries, profile, &[], &[]);
    let include_allowlisted_mcp = facts.subagent_role.as_deref() == Some("librarian")
        && facts
            .subagent_tools
            .as_ref()
            .is_some_and(|tools| contains(tools, MCP_READ_ONLY_ALLOWLIST_SELECTOR));
    if facts.parent_session {
        let selectors = facts
            .subagent_tools
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .filter(|selector| selector.as_str() != MCP_READ_ONLY_ALLOWLIST_SELECTOR)
            .collect::<Vec<_>>();
        let no_tool_list = facts
            .subagent_tools
            .as_ref()
            .is_none_or(|tools| tools.is_empty());
        active.retain(|name| {
            if contains(&facts.allowlisted_mcp_names, name) {
                return include_allowlisted_mcp;
            }
            no_tool_list
                || selectors
                    .iter()
                    .any(|selector| matches_selector(entries, name, selector))
        });
    }

    let mut disabled = Vec::new();
    if facts.parent_session || !facts.turn_tool_filter_enabled {
        disable(&mut disabled, TOOLS_EXPAND_TOOL_NAME);
    }
    if facts.parent_session || !facts.goal_tools_active {
        for name in GOAL_TOOL_NAMES {
            disable(&mut disabled, name);
        }
    }
    if facts.parent_session {
        for name in SUBAGENT_TOOL_NAMES {
            disable(&mut disabled, name);
        }
        disable(&mut disabled, WAIT_TOOL_NAME);
    }
    if facts.subagent_read_only {
        for name in &active {
            if !is_read_only_safe(entries, name) {
                disable(&mut disabled, name);
            }
        }
    }
    for selector in &facts.subagent_disallowed_tools {
        for name in &active {
            if matches_selector(entries, name, selector) {
                disable(&mut disabled, name);
            }
        }
    }
    active.retain(|name| !contains(&disabled, name));
    active
}
