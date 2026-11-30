//! Pure browser/composer/navigation/theme utility contracts.

use crate::provider_form;

pub fn compute_browser_view_bounds(rect: &serde_json::Value) -> serde_json::Value {
    let rounded = |key: &str| {
        rect.get(key)
            .and_then(serde_json::Value::as_f64)
            .unwrap_or(0.0)
            .round()
            .max(0.0) as i64
    };
    serde_json::json!({
        "x": rounded("left"),
        "y": rounded("top"),
        "width": rounded("width"),
        "height": rounded("height"),
    })
}

pub fn same_browser_bounds(previous: &serde_json::Value, next: &serde_json::Value) -> bool {
    if previous.is_null() {
        return false;
    }
    ["x", "y", "width", "height"].iter().all(|key| {
        previous.get(key).and_then(serde_json::Value::as_f64)
            == next.get(key).and_then(serde_json::Value::as_f64)
    })
}

pub fn is_composer_draft_empty(draft: &serde_json::Value) -> bool {
    let text_empty = draft
        .get("value")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .trim()
        .is_empty();
    let empty_array = |key: &str| {
        draft
            .get(key)
            .and_then(serde_json::Value::as_array)
            .map_or(0, Vec::len)
            == 0
    };
    let parts_empty = draft
        .get("parts")
        .and_then(serde_json::Value::as_array)
        .into_iter()
        .flatten()
        .all(|part| {
            part.get("type").and_then(serde_json::Value::as_str) == Some("text")
                && part
                    .get("text")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .is_empty()
        });
    text_empty
        && empty_array("images")
        && empty_array("selectedSkills")
        && empty_array("contextItems")
        && parts_empty
}

pub fn plan_ui_restore(
    state: &serde_json::Value,
    workspace_ids: &[String],
    session_ids: &[String],
) -> serde_json::Value {
    let id_is_known = |value: Option<&str>, known: &[String]| {
        value.is_none_or(|id| known.iter().any(|known_id| known_id == id))
    };
    let active_workspace_id = state
        .get("activeWorkspaceId")
        .and_then(serde_json::Value::as_str);
    let active_session_id = state
        .get("activeSessionId")
        .and_then(serde_json::Value::as_str);
    let navigation_ok = id_is_known(active_workspace_id, workspace_ids)
        && id_is_known(active_session_id, session_ids);
    let mut drafts = serde_json::Map::new();
    if let Some(input_drafts) = state.get("drafts").and_then(serde_json::Value::as_object) {
        for (session_id, draft) in input_drafts {
            if session_ids.iter().any(|known_id| known_id == session_id) {
                drafts.insert(session_id.clone(), draft.clone());
            }
        }
    }
    let hero = state
        .get("hero")
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    let hero_has_text = hero
        .get("text")
        .and_then(serde_json::Value::as_str)
        .is_some_and(|text| !text.is_empty());
    serde_json::json!({
        "navigation": if navigation_ok {
            serde_json::json!({
                "activeWorkspaceId": state.get("activeWorkspaceId").cloned().unwrap_or(serde_json::Value::Null),
                "activeSessionId": state.get("activeSessionId").cloned().unwrap_or(serde_json::Value::Null),
            })
        } else {
            serde_json::Value::Null
        },
        "drafts": drafts,
        "hero": if hero_has_text { hero } else { serde_json::Value::Null },
        "layout": {
            "sidebar": state.get("sidebar").cloned().unwrap_or(serde_json::Value::Null),
            "inspector": state.get("inspector").cloned().unwrap_or(serde_json::Value::Null),
            "settingsOpen": state.get("settingsOpen").cloned().unwrap_or(serde_json::Value::Null),
        },
    })
}

pub fn is_navigation_untouched(
    current: &serde_json::Value,
    default_workspace_id: Option<&str>,
) -> bool {
    let current_workspace = current
        .get("workspaceId")
        .and_then(serde_json::Value::as_str);
    let current_session = current.get("sessionId").and_then(serde_json::Value::as_str);
    current_session.is_none()
        && (current_workspace.is_none() || current_workspace == default_workspace_id)
}

pub fn key_value_rows_to_record(rows: &[serde_json::Value]) -> serde_json::Value {
    let mut result = serde_json::Map::new();
    for row in rows {
        let key = row
            .get("key")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim();
        let value = row
            .get("value")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim();
        if !key.is_empty() && !value.is_empty() {
            result.insert(
                key.to_string(),
                serde_json::Value::String(value.to_string()),
            );
        }
    }
    if result.is_empty() {
        serde_json::Value::Null
    } else {
        serde_json::Value::Object(result)
    }
}

pub fn parse_positive_integer(value: Option<&str>) -> Option<u64> {
    let value = value.filter(|value| !value.is_empty())?;
    let parsed = provider_form::js_string_to_number(&value.replace(',', ""));
    if parsed.is_finite() && parsed.fract() == 0.0 && parsed > 0.0 && parsed <= u64::MAX as f64 {
        Some(parsed as u64)
    } else {
        None
    }
}

fn thinking_levels() -> [&'static str; 6] {
    ["off", "minimal", "low", "medium", "high", "xhigh"]
}

fn thinking_map_lookup<'a>(
    map: &'a serde_json::Value,
    level: &str,
) -> Option<&'a serde_json::Value> {
    map.get(level).filter(|value| !value.is_null())
}

fn preset_map_equals(map: &serde_json::Value, preset: &serde_json::Value) -> bool {
    let levels_match = thinking_levels()
        .iter()
        .all(|level| thinking_map_lookup(map, level) == thinking_map_lookup(preset, level));
    let no_unknown_keys = map.as_object().is_some_and(|object| {
        object
            .keys()
            .all(|key| thinking_levels().contains(&key.as_str()))
    });
    levels_match && no_unknown_keys
}

pub fn detect_thinking_preset(map: Option<&serde_json::Value>) -> &'static str {
    let Some(map) = map else {
        return "default";
    };
    let claude = serde_json::json!({
        "minimal": null,
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "max",
    });
    let openai = serde_json::json!({
        "minimal": null,
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
    });
    if preset_map_equals(map, &claude) {
        "claude"
    } else if preset_map_equals(map, &openai) {
        "openai"
    } else {
        "custom"
    }
}

pub fn resolve_theme_preference(
    preference: &str,
    system_prefers_light: bool,
    active_look: &str,
) -> &'static str {
    let resolved = if preference == "system" {
        if system_prefers_light {
            "light"
        } else {
            "dark"
        }
    } else {
        preference
    };
    if resolved == "dark-plus" && active_look == "new" {
        "dark"
    } else if resolved == "light" {
        "light"
    } else if resolved == "dark-plus" {
        "dark-plus"
    } else {
        "dark"
    }
}

pub fn normalize_provider_logo_key(value: &str) -> String {
    let replaced = value
        .trim()
        .to_lowercase()
        .replace('&', " and ")
        .replace('+', " ");
    let mut out = String::new();
    let mut dash = false;
    for ch in replaced.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            dash = false;
        } else if !dash {
            out.push('-');
            dash = true;
        }
    }
    out.trim_matches('-').to_string()
}
