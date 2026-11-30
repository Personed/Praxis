//! Pure tool-registry activation, capability and selector decisions
//! (`agent/tools/registry.ts`). Entries are supplied in the registry's
//! insertion order; runtime registration remains with the host.

use crate::js::trim;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ToolDescriptor {
    pub name: String,
    pub profiles: Vec<String>,
    /// `None` derives capabilities from `read_only`/`permission_danger`.
    pub capabilities: Option<Vec<String>>,
    pub read_only: Option<bool>,
    pub permission_danger: String,
}

impl ToolDescriptor {
    fn capability_list(&self) -> Vec<String> {
        if let Some(capabilities) = &self.capabilities {
            return capabilities.clone();
        }
        if self.read_only == Some(false) || self.permission_danger != "safe" {
            vec!["write".to_owned()]
        } else {
            vec!["read".to_owned()]
        }
    }
}

fn push_unique(names: &mut Vec<String>, name: &str) {
    if !names.iter().any(|existing| existing == name) {
        names.push(name.to_owned());
    }
}

/// `registry.resolveActiveTools(profile, overrides)`, preserving Set order.
pub fn resolve_active_tools(
    entries: &[ToolDescriptor],
    profile: &str,
    enable: &[String],
    disable: &[String],
) -> Vec<String> {
    let mut active = Vec::new();
    for entry in entries {
        if entry.profiles.iter().any(|candidate| candidate == profile) {
            push_unique(&mut active, &entry.name);
        }
    }
    for name in enable {
        push_unique(&mut active, name);
    }
    for name in disable {
        active.retain(|existing| existing != name);
    }
    active
}

/// `registry.capabilitiesFor(name)`.
pub fn capabilities_for(entries: &[ToolDescriptor], name: &str) -> Vec<String> {
    entries
        .iter()
        .find(|entry| entry.name == name)
        .map_or_else(|| vec!["write".to_owned()], ToolDescriptor::capability_list)
}

/// `registry.isReadOnlySafe(name)`: write, shell and process capabilities are
/// mutating; every other capability set is read-only-safe.
pub fn is_read_only_safe(entries: &[ToolDescriptor], name: &str) -> bool {
    !capabilities_for(entries, name)
        .iter()
        .any(|capability| matches!(capability.as_str(), "write" | "shell" | "process"))
}

/// `registry.matchesSelector(name, selector)`: exact registered tool names win;
/// otherwise the selector is compared with the tool's capabilities.
pub fn matches_selector(entries: &[ToolDescriptor], name: &str, selector: &str) -> bool {
    let normalized = trim(selector);
    if normalized.is_empty() {
        return false;
    }
    if entries.iter().any(|entry| entry.name == normalized) {
        return name == normalized;
    }
    capabilities_for(entries, name)
        .iter()
        .any(|capability| capability == normalized)
}
