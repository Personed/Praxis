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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SlashCommand {
    pub name: String,
    pub description: String,
    pub prefix: String,
}

pub fn builtin_slash_commands() -> Vec<SlashCommand> {
    vec![
        SlashCommand {
            name: "explain".to_string(),
            description: "Explain without changing code".to_string(),
            prefix: "Explain the following without changing any code:\n\n".to_string(),
        },
        SlashCommand {
            name: "code-review".to_string(),
            description: "Review code instead of editing it".to_string(),
            prefix: "Review the code or diff below instead of editing it. Call out bugs, risks, and concrete improvements:\n\n".to_string(),
        },
        SlashCommand {
            name: "write-tests".to_string(),
            description: "Write or update tests for the target".to_string(),
            prefix: "Write or update tests for the following. Cover edge cases and failure paths:\n\n".to_string(),
        },
        SlashCommand {
            name: "find-bug".to_string(),
            description: "Hunt down the root cause of a bug".to_string(),
            prefix: "Investigate and find the root cause of this bug. Read the relevant code before proposing a fix:\n\n".to_string(),
        },
    ]
}

#[derive(Debug, Clone, Deserialize)]
pub struct SlashMenuInput {
    pub query: String,
    #[serde(default)]
    pub actions: Vec<serde_json::Value>,
    #[serde(default)]
    pub skills: Vec<serde_json::Value>,
    #[serde(default)]
    pub commands: Option<Vec<SlashCommand>>,
}

fn matches_query(name: &str, description: &str, query: &str) -> bool {
    let needle = query.to_lowercase();
    needle.is_empty()
        || name.to_lowercase().contains(&needle)
        || description.to_lowercase().contains(&needle)
}

fn value_text<'a>(value: &'a serde_json::Value, key: &str) -> &'a str {
    value
        .get(key)
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
}

pub fn filter_slash_commands(query: &str, commands: &[SlashCommand]) -> Vec<SlashCommand> {
    commands
        .iter()
        .filter(|command| matches_query(&command.name, &command.description, query))
        .cloned()
        .collect()
}

/// Project slash actions, skills, and commands in the composer display order.
/// Host actions and skill records are opaque JSON values because React-specific
/// callbacks and the evolving `SkillInfo` contract are not portable Rust types;
/// the model only reads `name`, `description`, and `path` while preserving the
/// original object in the projected item.
pub fn build_slash_menu_items(input: &SlashMenuInput) -> Vec<serde_json::Value> {
    let commands = input
        .commands
        .clone()
        .unwrap_or_else(builtin_slash_commands);
    let mut items = Vec::new();

    items.extend(
        input
            .actions
            .iter()
            .filter(|action| {
                matches_query(
                    value_text(action, "name"),
                    value_text(action, "description"),
                    &input.query,
                )
            })
            .cloned(),
    );

    items.extend(
        input
            .skills
            .iter()
            .filter(|skill| {
                matches_query(
                    value_text(skill, "name"),
                    value_text(skill, "description"),
                    &input.query,
                )
            })
            .map(|skill| {
                serde_json::json!({
                    "kind": "skill",
                    "key": format!("skill:{}", value_text(skill, "path")),
                    "name": value_text(skill, "name"),
                    "description": value_text(skill, "description"),
                    "skill": skill,
                })
            }),
    );

    items.extend(
        filter_slash_commands(&input.query, &commands)
            .iter()
            .map(|command| {
                serde_json::json!({
                    "kind": "command",
                    "key": format!("command:{}", command.name),
                    "name": command.name,
                    "description": command.description,
                    "command": command,
                })
            }),
    );

    items
}
