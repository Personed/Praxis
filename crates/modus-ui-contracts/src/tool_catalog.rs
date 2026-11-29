use std::sync::OnceLock;

use serde_json::Value;

static TOOL_CATALOG: OnceLock<Value> = OnceLock::new();

fn embedded_catalog() -> &'static Value {
    TOOL_CATALOG.get_or_init(|| {
        serde_json::from_str(include_str!("catalogs/tool_catalog.json"))
            .expect("embedded tool catalog must be valid JSON")
    })
}

fn catalog_key(key: &str) -> Value {
    embedded_catalog().get(key).cloned().unwrap_or(Value::Null)
}

/// Serializable tool catalog data mirrored from the shared TypeScript catalog.
pub fn tool_catalog_data() -> Value {
    embedded_catalog().clone()
}

pub fn builtin_tool_names() -> Value {
    catalog_key("builtin_tool_names")
}

pub fn builtin_tool_catalog() -> Value {
    catalog_key("builtin_tool_catalog")
}

pub fn group_member_tool_names() -> Value {
    catalog_key("group_member_tool_names")
}

pub fn tool_names_for_profile(catalog: &Value, profile: &str) -> Value {
    let Some(entries) = catalog.as_array() else {
        return Value::Array(Vec::new());
    };
    Value::Array(
        entries
            .iter()
            .filter(|entry| {
                entry
                    .get("profiles")
                    .and_then(Value::as_array)
                    .is_some_and(|profiles| {
                        profiles.iter().any(|item| item.as_str() == Some(profile))
                    })
            })
            .filter_map(|entry| entry.get("name").cloned())
            .collect(),
    )
}

pub fn builtin_tool_ui_meta(name: &str) -> Value {
    embedded_catalog()
        .get("builtin_tool_catalog")
        .and_then(Value::as_array)
        .and_then(|entries| {
            entries
                .iter()
                .find(|entry| entry.get("name").and_then(Value::as_str) == Some(name))
        })
        .and_then(|entry| entry.get("ui"))
        .cloned()
        .unwrap_or(Value::Null)
}

pub fn is_goal_tool_name(name: &str) -> bool {
    embedded_catalog()
        .get("goal_tool_names")
        .and_then(Value::as_array)
        .is_some_and(|names| names.iter().any(|item| item.as_str() == Some(name)))
}

pub fn is_mcp_tool_name(name: &str) -> bool {
    name.starts_with("mcp_")
}

pub fn mcp_tool_ui_meta(name: &str) -> Value {
    let rest = name.strip_prefix("mcp_").unwrap_or(name);
    let server = match rest.find('_') {
        Some(separator) if separator > 0 => &rest[..separator],
        _ => rest,
    };
    serde_json::json!({ "verb": server })
}

fn lookup_ui(map_key: &str, name: &str) -> Option<Value> {
    embedded_catalog()
        .get(map_key)
        .and_then(Value::as_object)
        .and_then(|entries| entries.get(name))
        .cloned()
}

fn lookup_constant_ui(constant_key: &str, name_key: &str, name: &str) -> Option<Value> {
    let catalog = embedded_catalog();
    if catalog.get(name_key).and_then(Value::as_str) == Some(name) {
        catalog.get(constant_key).cloned()
    } else {
        None
    }
}

pub fn tool_ui_meta(name: &str) -> Value {
    if is_mcp_tool_name(name) {
        return mcp_tool_ui_meta(name);
    }

    for (constant_key, name_key) in [
        ("todo_tool_ui", "todo_tool_name"),
        ("plan_tool_ui", "plan_tool_name"),
        ("ask_user_tool_ui", "ask_user_tool_name"),
        (
            "automation_proposal_tool_ui",
            "automation_proposal_tool_name",
        ),
        ("wait_tool_ui", "wait_tool_name"),
    ] {
        if let Some(meta) = lookup_constant_ui(constant_key, name_key, name) {
            return meta;
        }
    }

    if is_goal_tool_name(name) {
        if let Some(meta) = lookup_ui("goal_tool_ui", name) {
            return meta;
        }
    }

    let builtin = builtin_tool_ui_meta(name);
    if !builtin.is_null() {
        return builtin;
    }

    for map_key in ["terminal_tool_ui", "app_tool_ui"] {
        if let Some(meta) = lookup_ui(map_key, name) {
            return meta;
        }
    }

    for (constant_key, name_key) in [
        ("fast_codebase_tool_ui", "fast_codebase_tool_name"),
        ("visual_tool_ui", "visual_tool_name"),
    ] {
        if let Some(meta) = lookup_constant_ui(constant_key, name_key, name) {
            return meta;
        }
    }

    for map_key in ["subagent_tool_ui", "web_tool_ui", "browser_tool_ui"] {
        if let Some(meta) = lookup_ui(map_key, name) {
            return meta;
        }
    }

    Value::Null
}

pub fn tool_render_kind(name: &str) -> String {
    tool_ui_meta(name)
        .get("render")
        .and_then(Value::as_str)
        .unwrap_or("flat")
        .to_string()
}
