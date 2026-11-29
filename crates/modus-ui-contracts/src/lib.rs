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

pub const MENTION_PAGE_SIZE: usize = 3;
pub const MENTION_ROOT_FILE_MATCHES: usize = 3;

/// Active when the text immediately before the caret ends in `@token`.
/// Returned indexes are byte offsets; the shared renderer contract exercises
/// ASCII input, where they match JavaScript string indexes.
pub fn get_mention_query(value: &str) -> Option<(usize, String)> {
    for (index, _) in value.match_indices('@') {
        let before_ok = value[..index]
            .chars()
            .next_back()
            .map_or(true, char::is_whitespace);
        let query = &value[index + 1..];
        if before_ok && !query.chars().any(char::is_whitespace) {
            return Some((index, query.to_string()));
        }
    }
    None
}

fn row_is_selectable_value(row: &serde_json::Value) -> bool {
    row.get("row").and_then(serde_json::Value::as_str) != Some("header")
}

pub fn row_is_selectable(row: &serde_json::Value) -> bool {
    row_is_selectable_value(row)
}

pub fn is_mention_menu_open(ready: bool, view: &str, rows: &[serde_json::Value]) -> bool {
    ready && (view != "root" || rows.iter().any(row_is_selectable_value))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MentionRowsInput {
    pub view: String,
    pub query: String,
    #[serde(default)]
    pub results: Vec<serde_json::Value>,
    #[serde(default)]
    pub expanded: bool,
    #[serde(default)]
    pub workspace_id: Option<String>,
}

fn suggestion_row(item: &serde_json::Value) -> serde_json::Value {
    let mut row = serde_json::Map::new();
    row.insert(
        "row".to_string(),
        serde_json::Value::String("add".to_string()),
    );
    for key in ["id", "label"] {
        row.insert(
            key.to_string(),
            item.get(key).cloned().unwrap_or(serde_json::Value::Null),
        );
    }
    if let Some(detail) = item.get("detail") {
        row.insert("detail".to_string(), detail.clone());
    }
    for key in ["type", "item"] {
        let output_key = if key == "type" { "icon" } else { key };
        row.insert(
            output_key.to_string(),
            item.get(key).cloned().unwrap_or(serde_json::Value::Null),
        );
    }
    serde_json::Value::Object(row)
}

fn root_nav_row(label: &str, icon: &str, target: &str) -> serde_json::Value {
    serde_json::json!({
        "row": "nav",
        "id": format!("nav:{target}"),
        "label": label,
        "icon": icon,
        "target": target,
    })
}

/// Project mention search results and navigation state into flat menu rows.
/// Suggestions and context items are opaque JSON because their host contract
/// is broad; this port preserves row ordering, paging, and labels exactly.
pub fn build_mention_rows(input: &MentionRowsInput) -> Vec<serde_json::Value> {
    let needle = input.query.to_lowercase();
    if input.view == "root" {
        let mut out = Vec::new();
        let branch = serde_json::json!({
            "row": "add",
            "id": "branch",
            "label": "Branch",
            "detail": "Use current branch diff as context",
            "icon": "git-diff",
            "item": { "type": "git-diff", "mode": "branch" },
        });
        let browser_item = match &input.workspace_id {
            Some(workspace_id) => {
                serde_json::json!({ "type": "browser", "workspaceId": workspace_id })
            }
            None => serde_json::json!({ "type": "browser" }),
        };
        let browser = serde_json::json!({
            "row": "add",
            "id": "browser",
            "label": "Browser",
            "detail": "Enable browser tools",
            "icon": "browser",
            "item": browser_item,
        });
        for entry in [branch, browser] {
            if needle.is_empty() || value_text(&entry, "label").to_lowercase().contains(&needle) {
                out.push(entry);
            }
        }
        for item in input.results.iter().take(MENTION_ROOT_FILE_MATCHES) {
            out.push(suggestion_row(item));
        }
        for (label, icon, target) in [
            ("Files & Folders", "folder", "file"),
            ("Past Chats", "past-chat", "past-chat"),
        ] {
            if needle.is_empty() || label.to_lowercase().contains(&needle) {
                out.push(root_nav_row(label, icon, target));
            }
        }
        return out;
    }

    let header = if input.view == "past-chat" {
        "Past Chats"
    } else {
        "Files & Folders"
    };
    let mut out = vec![serde_json::json!({"row":"header","id":"header","label":header})];
    let shown: Vec<_> = if input.expanded {
        input.results.iter().collect()
    } else {
        input.results.iter().take(MENTION_PAGE_SIZE).collect()
    };
    for item in shown {
        out.push(suggestion_row(item));
    }
    if !input.expanded && input.results.len() > MENTION_PAGE_SIZE {
        out.push(serde_json::json!({
            "row": "more",
            "id": "more",
            "label": format!("Show {} more", input.results.len() - MENTION_PAGE_SIZE),
        }));
    }
    out
}

pub fn normalize_mention_active_index(rows: &[serde_json::Value], index: isize) -> isize {
    if index >= 0
        && rows
            .get(index as usize)
            .is_some_and(row_is_selectable_value)
    {
        return index;
    }
    rows.iter()
        .position(row_is_selectable_value)
        .map_or(-1, |index| index as isize)
}

pub fn move_mention_active_index(rows: &[serde_json::Value], index: usize, delta: isize) -> usize {
    let count = rows.len();
    if count == 0 {
        return 0;
    }
    let mut next = index as isize;
    for _ in 0..count {
        next = (next + delta).rem_euclid(count as isize);
        if rows.get(next as usize).is_some_and(row_is_selectable_value) {
            return next as usize;
        }
    }
    index
}

fn non_empty_string_field<'a>(value: &'a serde_json::Value, key: &str) -> Option<&'a str> {
    value
        .get(key)
        .and_then(serde_json::Value::as_str)
        .filter(|text| !text.is_empty())
}

fn inline_part_label(part: &serde_json::Value) -> Option<String> {
    match part.get("type").and_then(serde_json::Value::as_str) {
        Some("context") => {
            let item = part.get("item")?;
            match item.get("type").and_then(serde_json::Value::as_str) {
                Some("design-element") => {
                    let element = item.get("element")?;
                    for key in ["componentName", "tagName", "label"] {
                        if let Some(label) = non_empty_string_field(element, key) {
                            return Some(label.to_string());
                        }
                    }
                    if element.get("label").is_some() {
                        Some(String::new())
                    } else {
                        None
                    }
                }
                Some("design-annotation") => item
                    .get("annotation")
                    .and_then(|annotation| annotation.get("label"))
                    .and_then(serde_json::Value::as_str)
                    .map(ToString::to_string),
                _ => Some(String::new()),
            }
        }
        Some("skill") => part
            .get("skill")
            .and_then(|skill| skill.get("name"))
            .and_then(serde_json::Value::as_str)
            .map(|name| format!("skill:{name}")),
        _ => None,
    }
}

/// Serialize editor text/token parts to the model-facing prompt body.
pub fn message_from_parts(parts: Option<&[serde_json::Value]>, fallback: &str) -> String {
    if parts.is_none_or(<[serde_json::Value]>::is_empty) {
        return fallback.to_string();
    }
    let mut output = String::new();
    for part in parts.unwrap_or(&[]) {
        if part.get("type").and_then(serde_json::Value::as_str) == Some("text") {
            output.push_str(
                part.get("text")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
            );
            continue;
        }
        match inline_part_label(part) {
            Some(label) if label.is_empty() => {}
            Some(label) => {
                output.push('[');
                output.push_str(&label);
                output.push(']');
            }
            None => output.push_str("[context]"),
        }
    }
    output.replace('\u{a0}', " ").trim().to_string()
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposerSubmissionInput {
    pub draft: serde_json::Value,
    #[serde(default)]
    pub context_items: Vec<serde_json::Value>,
    #[serde(default)]
    pub attachments: Vec<serde_json::Value>,
    #[serde(default)]
    pub delivery: Option<String>,
    pub mode: String,
    pub can_submit: bool,
    pub submission_in_flight: bool,
    pub model_selected: bool,
}

/// Build the exact composer submission payload, or `None` when the state must
/// not submit. Context, image, and skill records remain opaque host JSON.
pub fn build_composer_submission(input: &ComposerSubmissionInput) -> Option<serde_json::Value> {
    let draft = &input.draft;
    let value = draft.get("value").and_then(serde_json::Value::as_str)?;
    let has_text = !value.trim().is_empty();
    let has_images = draft
        .get("images")
        .and_then(serde_json::Value::as_array)
        .is_some_and(|images| !images.is_empty());
    let selected_skills = draft
        .get("selectedSkills")
        .and_then(serde_json::Value::as_array)
        .cloned()
        .unwrap_or_default();
    let has_selected_skills = !selected_skills.is_empty();
    let has_content =
        has_text || has_images || !input.context_items.is_empty() || has_selected_skills;
    if !has_content || !input.can_submit || input.submission_in_flight || !input.model_selected {
        return None;
    }

    let message = if has_text {
        let parts = draft
            .get("parts")
            .and_then(serde_json::Value::as_array)
            .map(Vec::as_slice);
        message_from_parts(parts, value.trim())
    } else if has_selected_skills {
        "Use the selected skill(s).".to_string()
    } else if has_images {
        "See the attached image(s).".to_string()
    } else {
        "Use the selected context.".to_string()
    };

    let mut payload = serde_json::Map::new();
    payload.insert("message".to_string(), serde_json::Value::String(message));
    payload.insert(
        "contextItems".to_string(),
        serde_json::Value::Array(input.context_items.clone()),
    );
    if let Some(delivery) = &input.delivery {
        payload.insert(
            "delivery".to_string(),
            serde_json::Value::String(delivery.clone()),
        );
    }
    if !input.attachments.is_empty() {
        payload.insert(
            "attachments".to_string(),
            serde_json::Value::Array(input.attachments.clone()),
        );
    }
    if !selected_skills.is_empty() {
        payload.insert(
            "skills".to_string(),
            serde_json::Value::Array(selected_skills),
        );
    }
    payload.insert(
        "mode".to_string(),
        serde_json::Value::String(input.mode.clone()),
    );
    Some(serde_json::Value::Object(payload))
}
