//! Pure UI behavior contracts shared by the TypeScript renderer and Rust UI plugins.
//!
//! The first ported contract is the composer keyboard decision machine. It has
//! no DOM, React, Dioxus, or platform dependency; host shells translate their
//! native key events into [`ComposerKeyboardInput`] and execute the returned
//! [`ComposerKeyboardAction`].

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ComposerKeyboardInput {
    pub key: String,
    pub ctrl_key: bool,
    pub meta_key: bool,
    pub alt_key: bool,
    pub shift_key: bool,
    pub composing: bool,
    pub slash_open: bool,
    pub slash_selection_available: bool,
    pub mention_open: bool,
    pub mention_selection_available: bool,
    pub at_mention_category_root: bool,
    pub value_empty: bool,
    pub has_selected_skills: bool,
    pub has_context_items: bool,
    pub can_cancel: bool,
    pub can_abort: bool,
    pub is_running: bool,
    pub submitting: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum ComposerKeyboardAction {
    None,
    CycleMode,
    SlashMove { delta: i8 },
    RemoveLastSkill,
    RemoveLastContext,
    SlashDismiss,
    SlashSelect,
    MentionMove { delta: i8 },
    MentionBackToRoot,
    MentionDismiss,
    MentionSelect,
    Cancel,
    Abort,
    Send { steer: bool },
}

pub fn resolve_composer_keyboard_action(input: &ComposerKeyboardInput) -> ComposerKeyboardAction {
    if input.composing {
        return ComposerKeyboardAction::None;
    }

    // Shift+Tab rotates Build and Plan only while no completion menu owns Tab.
    if input.key == "Tab" && input.shift_key && !input.slash_open && !input.mention_open {
        return ComposerKeyboardAction::CycleMode;
    }

    if input.slash_open && input.key == "ArrowDown" {
        return ComposerKeyboardAction::SlashMove { delta: 1 };
    }

    // Token removal wins over the remaining slash/mention keyboard routes.
    if input.value_empty && input.key == "Backspace" {
        if input.has_selected_skills {
            return ComposerKeyboardAction::RemoveLastSkill;
        }
        if input.has_context_items {
            return ComposerKeyboardAction::RemoveLastContext;
        }
    }

    if input.slash_open && input.key == "ArrowUp" {
        return ComposerKeyboardAction::SlashMove { delta: -1 };
    }

    if input.slash_open && input.key == "Escape" {
        return ComposerKeyboardAction::SlashDismiss;
    }

    if input.slash_open
        && (input.key == "Enter" || input.key == "Tab")
        && input.slash_selection_available
    {
        return ComposerKeyboardAction::SlashSelect;
    }

    if input.mention_open && input.key == "ArrowDown" {
        return ComposerKeyboardAction::MentionMove { delta: 1 };
    }

    if input.mention_open && input.key == "ArrowUp" {
        return ComposerKeyboardAction::MentionMove { delta: -1 };
    }

    if input.mention_open && input.at_mention_category_root && input.key == "Backspace" {
        return ComposerKeyboardAction::MentionBackToRoot;
    }

    if input.mention_open && input.key == "Escape" {
        return ComposerKeyboardAction::MentionDismiss;
    }

    if input.mention_open
        && (input.key == "Enter" || input.key == "Tab")
        && input.mention_selection_available
    {
        return ComposerKeyboardAction::MentionSelect;
    }

    if input.key == "Escape" && input.can_cancel && !input.submitting {
        return ComposerKeyboardAction::Cancel;
    }

    if input.key == "Escape" && input.is_running && input.can_abort {
        return ComposerKeyboardAction::Abort;
    }

    if input.ctrl_key
        && !input.meta_key
        && !input.alt_key
        && !input.shift_key
        && input.key.eq_ignore_ascii_case("g")
        && input.is_running
        && input.can_abort
    {
        return ComposerKeyboardAction::Abort;
    }

    if input.key == "Enter" && !input.shift_key {
        return ComposerKeyboardAction::Send {
            steer: input.ctrl_key && input.is_running,
        };
    }

    ComposerKeyboardAction::None
}

fn string_field<'a>(value: &'a serde_json::Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(serde_json::Value::as_str)
}

fn required_string_field<'a>(value: &'a serde_json::Value, key: &str) -> Option<&'a str> {
    string_field(value, key)
}

fn number_field(value: &serde_json::Value, key: &str) -> String {
    value
        .get(key)
        .and_then(serde_json::Value::as_number)
        .map_or_else(String::new, ToString::to_string)
}

fn nested_number_field(value: &serde_json::Value, object: &str, key: &str) -> String {
    value
        .get(object)
        .filter(|nested| !nested.is_null())
        .map_or_else(String::new, |nested| number_field(nested, key))
}

/// Stable identity key for composer context items.
///
/// `ContextItem` is a broad host contract whose variants keep evolving, so the
/// Rust boundary accepts JSON values and reads only the identity fields used by
/// the renderer contract. Returns `None` when a required identity field is
/// absent or has the wrong JSON type.
pub fn context_item_key(item: &serde_json::Value) -> Option<String> {
    let item_type = string_field(item, "type")?;

    match item_type {
        "file" => Some(format!(
            "file:{}:{}:{}",
            required_string_field(item, "path")?,
            nested_number_field(item, "range", "fromLine"),
            nested_number_field(item, "range", "toLine")
        )),
        "folder" => Some(format!("folder:{}", required_string_field(item, "path")?)),
        "doc" => Some(format!("doc:{}", required_string_field(item, "docId")?)),
        "terminal" => Some(format!(
            "terminal:{}:{}:{}",
            required_string_field(item, "terminalId")?,
            nested_number_field(item, "range", "fromLine"),
            nested_number_field(item, "range", "toLine")
        )),
        "git-diff" => Some(format!(
            "git-diff:{}:{}",
            required_string_field(item, "mode")?,
            string_field(item, "base").unwrap_or("")
        )),
        "recent-changes" => Some(format!("recent-changes:{}", number_field(item, "limit"))),
        "search" => Some(format!("search:{}", required_string_field(item, "query")?)),
        "design-element" => Some(format!(
            "design-element:{}",
            required_string_field(item.get("element")?, "id")?
        )),
        "design-annotation" => Some(format!(
            "design-annotation:{}",
            required_string_field(item.get("annotation")?, "id")?
        )),
        "excerpt" => Some(format!(
            "excerpt:{}:{}:{}",
            required_string_field(item, "path")?,
            string_field(item, "locator").unwrap_or(""),
            string_field(item, "text")?
        )),
        _ => Some(item_type.to_string()),
    }
}
