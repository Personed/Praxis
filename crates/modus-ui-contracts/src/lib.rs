//! Pure UI behavior contracts shared by the TypeScript renderer and Rust UI plugins.
//!
//! The first ported contract is the composer keyboard decision machine. It has
//! no DOM, React, Dioxus, or platform dependency; host shells translate their
//! native key events into [`ComposerKeyboardInput`] and execute the returned
//! [`ComposerKeyboardAction`].

use serde::{Deserialize, Serialize};

mod agent_errors;
mod agent_roles;
mod anchored_popup;
mod automation_schedule;
mod avatar_options;
mod centre_out_order;
mod color_format;
mod composer_chrome;
mod composer_misc;
mod composer_models;
mod composer_tokens;
mod conflict_prompt;
mod design_tokens;
mod dictation;
mod diff_state;
mod diff_target;
mod doom_input;
mod doom_protocol;
mod doom_text;
mod files_panel;
mod format_clock;
mod group_error_messages;
mod group_integration;
mod group_room_texts;
pub mod home_ascii;
mod managed_process;
mod message_queue;
mod provider_form;
mod question_draft;
mod search_normalize;
mod select_control;
mod shell_layout;
mod shell_state;
mod subagent_worktree_review;
mod text_catalogs;
mod timeline_blocks;
mod tool_catalog;
mod ui_intl;
mod ui_primitives;

pub use agent_errors::describe_agent_error;
pub use agent_roles::{
    agent_generation_defaults, agent_roles, agent_templates, allocate_unique_group_avatar_shapes,
    capabilities_for_role, derived_role_id, describe_capabilities, effective_capabilities,
    get_agent_role, get_agent_template, group_capability_ids, group_supported_task_kinds,
    has_custom_work_types, normalize_group_member_capabilities, role_id_for_label,
};
pub use anchored_popup::anchored_popup_style;
pub use centre_out_order::centre_out_order;
pub use color_format::css_color_to_monaco_hex;
pub use composer_chrome::{
    ContextTokenView, QueuedPromptItem, QueuedPromptRow, context_token_remove_label,
    context_token_view, queued_attachments_label, queued_prompt_rows,
};
pub use composer_misc::{cycle_composer_mode, is_pickable_model, queued_prompt_preview};
pub use composer_models::{
    COMPOSER_IMAGE_MIME_TYPES, MAX_COMPOSER_IMAGE_BYTES, MAX_COMPOSER_IMAGES, MENTION_TOKEN_SPACER,
    MODEL_RUN_ACTIVE_ERROR, append_composer_images, clamp_slash_active_index,
    composer_image_data_url_payload, composer_image_file_name, composer_images_to_attachments,
    edited_composer_image_name, is_accepted_composer_image_file, is_mention_category_root,
    is_model_run_active_error, mention_editor_parts_snapshot, mention_editor_seed_nodes,
    mention_editor_seed_snapshot, mention_editor_snapshot, mention_replace_start,
    mention_search_request, mention_text_position, normalize_mention_editor_text,
    prompt_bar_models, read_mention_editor_nodes, remove_composer_image, saved_session_effort,
    session_model_save_request, session_model_selectors_state, should_reseed_mention_editor,
    update_composer_image,
};
pub use composer_tokens::{composer_token_content, composer_token_meta, skill_token_content};
pub use conflict_prompt::conflict_resolution_prompt;
pub use group_error_messages::{describe_group_error, group_error_message};
pub use group_integration::{is_group_integration_preview, is_group_integration_record};
pub use message_queue::{
    MESSAGE_QUEUE_EMPTY_LABEL, MessageQueueRow, QueuedMessage, QueuedMessageLabels,
    QueuedMessageStatus, message_queue_rows, move_queued_message, queued_message_labels,
};

pub use avatar_options::{humanize_avatar_option, next_avatar_option};
pub use design_tokens::{color_palette_hex, model_chip_class};
pub use dictation::{
    DICTATION_UNSUPPORTED_REASON, DictationAvailability, DictationEvent, DictationMessage,
    DictationPhase, DictationStopControl, DictationToggleAction, dictation_commit_text,
    dictation_error_message, dictation_insertion, dictation_status_label, dictation_stop_control,
    dictation_toggle_action, format_dictation_clock, initial_dictation_phase,
    is_benign_dictation_error, is_dictation_live, level_from_byte_time_domain,
    level_from_time_domain, merge_transcript, next_dictation_phase, resolve_dictation_availability,
    shared_word_prefix, smooth_level, split_transcript_words,
};
pub use diff_state::{
    prune_expanded_keys, prune_record_keys, split_diff_path, toggle_expanded_key,
};
pub use diff_target::{DiffTarget, diff_target_for_scope, normalize_diff_path};
pub use doom_input::{doom_input_dos_key, doom_input_physical_code};
pub use doom_protocol::{
    doom_keyboard_input, doom_render_size, doom_startup_arguments, doom_volume_from_percent,
};
pub use doom_text::doom_text;
pub use files_panel::{
    FILES_DEFAULT_TREE_WIDTH, FILES_MAX_TREE_WIDTH, FILES_MIN_TREE_WIDTH, FileBreadcrumbModel,
    FileBreadcrumbPart, FileTreeEntry, FileTreeListState, FileViewerInput, FileViewerMode,
    FilesOpenDecision, FilesRevealDecision, FlatFileRow, clamp_tree_width, editable_file_content,
    file_breadcrumb_model, file_name_of, file_row_padding_left, file_tree_list_state,
    file_viewer_mode, files_change_event_matches, files_open_decision, files_reveal_decision,
    files_switch_decision, filter_file_rows, flatten_file_tree, is_files_draft_dirty,
    is_files_watch_echo, is_markdown_path, join_workspace_path, normalize_files_path,
    open_file_affected, parent_files_path, reveal_ancestor_dirs, same_files_path,
};
pub use format_clock::format_clock_core;
pub use managed_process::managed_process_elapsed;
pub use provider_form::{
    ProviderFormError, create_custom_model_row, model_config_to_row, parse_optional_number,
    record_to_key_value_rows, row_protocol, row_thinking_level_map, row_to_model_input,
    slugify_provider_id,
};
pub use question_draft::{initial_question_draft, question_kind};
pub use search_normalize::normalize_search_text;
pub use ui_intl::{format_ui_compact_age, format_ui_relative_time};

pub use automation_schedule::{
    find_missed_automation_occurrences, local_datetime_to_instant, next_automation_occurrence,
};
pub use group_room_texts::{
    files_search_plural_text, files_search_text, group_plural_text, group_text,
    is_legacy_waiting_for_you_body, localize_group_status_body, match_group_status_body,
};
pub use select_control::{
    EMPTY_SELECT_OPTION, decode_select_control_value, encode_select_control_value,
    select_control_display_label, select_control_model, select_control_value,
};
pub use shell_layout::{
    APP_RAIL_WIDTH, NAV_RAIL_COLLAPSED_WIDTH, NAV_RAIL_COMPACT_QUERY, NAV_RAIL_EXPANDED_WIDTH,
    NavRailInput, NavRailLayout, SIDEBAR_PINNED_KEY, app_sidebar_reserved_width, nav_rail_layout,
    parse_sidebar_pinned, serialize_sidebar_pinned,
};
pub use shell_state::{
    clamp_line, close_settings_navigation, initial_primary_navigation,
    is_session_conversation_visible, move_session_before, navigate_primary,
    normalize_primary_destination, order_sessions, question_prompt_display,
    question_prompt_option_label, restore_primary_navigation,
};
pub use subagent_worktree_review::{
    SubagentComposerReplacement, SubagentConflictChoiceModel, SubagentParentGitStatus,
    SubagentWorktreeAction, SubagentWorktreeActionId, SubagentWorktreeActionTargets,
    SubagentWorktreeInfo, SubagentWorktreeReviewCardModel, SubagentWorktreeSession,
    SubagentWorktreeStats, SubagentWorktreeStatsChip, SubagentWorktreeWatchPlan,
    SubagentWorktreeWatchTarget, normalize_subagent_worktree_path,
    should_show_subagent_worktree_review_card, subagent_composer_replacement,
    subagent_conflict_choice_after_apply, subagent_conflict_choice_model,
    subagent_worktree_action_targets, subagent_worktree_apply_blocked_reason,
    subagent_worktree_review_card_model, subagent_worktree_watch_plan,
};
pub use text_catalogs::{settings_plural_text, settings_text, shell_text};
pub use timeline_blocks::{
    TimelineRunSourcesSnapshot, attach_turn_actions, build_timeline_blocks,
    build_visible_timeline_blocks, latest_todos_block, pinned_todos_for_rail,
};
pub use tool_catalog::{
    builtin_tool_catalog, builtin_tool_names, builtin_tool_ui_meta, group_member_tool_names,
    is_goal_tool_name, is_mcp_tool_name, mcp_tool_ui_meta, tool_catalog_data,
    tool_names_for_profile, tool_render_kind, tool_ui_meta,
};
pub use ui_primitives::{
    CollapsibleMotionPreset, DrawPoint, ImageRect, ImageSize, ImageViewerStage, MorphingDialogIds,
    MorphingDialogOpenChange, NativeSurfaceLease, NativeSurfaceSuppression,
    NativeSurfaceSyncAction, STREAMDOWN_MERMAID_FULLSCREEN_SELECTOR,
    collapsible_motion_transitions, image_thumb_natural_size, image_viewer_alt,
    image_viewer_draw_point, image_viewer_export_size, image_viewer_save_name, image_viewer_stage,
    morphing_dialog_ids, morphing_dialog_open_change, morphing_dialog_spring,
    native_surface_sync_action, resolve_morphing_dialog_open,
};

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

#[derive(Debug, Clone, Copy)]
pub struct RunCardToolMeta {
    pub verb: &'static str,
    pub active_verb: Option<&'static str>,
    pub primary_arg_key: Option<&'static str>,
}

const fn rc_meta(
    verb: &'static str,
    active_verb: Option<&'static str>,
    primary_arg_key: Option<&'static str>,
) -> RunCardToolMeta {
    RunCardToolMeta {
        verb,
        active_verb,
        primary_arg_key,
    }
}

/// Serializable display metadata needed by the run-card projection. This mirrors
/// the lookup order of `getToolUiMeta`; MCP tools are dynamic and handled by
/// `run_card_tool_parts`.
pub fn run_card_tool_ui_meta(name: &str) -> Option<RunCardToolMeta> {
    if name.starts_with("mcp_") {
        return None;
    }
    Some(match name {
        "read" => rc_meta("Read", Some("Reading"), Some("path")),
        "bash" => rc_meta("Ran", Some("Running"), Some("command")),
        "edit" => rc_meta("Edited", Some("Editing"), Some("path")),
        "write" => rc_meta("Created", Some("Creating"), Some("path")),
        "grep" => rc_meta("Grepped", Some("Searching"), Some("pattern")),
        "find" => rc_meta("Searched", Some("Searching"), Some("pattern")),
        "ls" => rc_meta("Listed", Some("Listing"), Some("path")),
        "terminal_run" => rc_meta("Terminal", Some("Running"), Some("command")),
        "terminal_read" => rc_meta("Read terminal", None, Some("terminal_id")),
        "terminal_list" => rc_meta("Listed terminals", None, None),
        "terminal_write" => rc_meta("Sent input", None, Some("input")),
        "terminal_kill" => rc_meta("Killed terminal", None, Some("terminal_id")),
        "launch_app" => rc_meta("Launched app", None, Some("path")),
        "fast_codebase" => rc_meta("Fast Codebase", None, Some("query")),
        "visual_write" => rc_meta("Visual", None, Some("title")),
        "todo_write" => rc_meta("Updated to-dos", None, None),
        "plan_write" => rc_meta("Plan", None, Some("title")),
        "ask_user" => rc_meta("Asking", None, None),
        "propose_automation" => rc_meta(
            "Proposed automation",
            Some("Preparing automation"),
            Some("name"),
        ),
        "task" => rc_meta("Started subagent", None, Some("description")),
        "wait" => rc_meta("Waited", None, Some("timeout_ms")),
        "get_goal" => rc_meta("Checked goal", Some("Checking goal"), None),
        "create_goal" => rc_meta("Set goal", Some("Setting goal"), Some("objective")),
        "complete_goal" => rc_meta("Completed goal", Some("Completing goal"), Some("summary")),
        "web_search" => rc_meta("Searched the web", None, Some("query")),
        "web_fetch" => rc_meta("Fetched", None, Some("url")),
        "browser_tabs" => rc_meta("Browser tabs", None, Some("action")),
        "browser_cdp" => rc_meta("Sent CDP", None, Some("method")),
        "browser_events" => rc_meta("Read browser events", None, None),
        "browser_snapshot" => rc_meta("Captured snapshot", None, None),
        "browser_screenshot" => rc_meta("Captured page", None, None),
        _ => return None,
    })
}

fn run_card_tool_parts(name: &str) -> (String, Option<String>, Option<&'static str>) {
    if let Some(rest) = name.strip_prefix("mcp_") {
        return (
            rest.split('_').next().unwrap_or(rest).to_string(),
            None,
            None,
        );
    }
    match run_card_tool_ui_meta(name) {
        Some(meta) => (
            meta.verb.to_string(),
            meta.active_verb.map(ToString::to_string),
            meta.primary_arg_key,
        ),
        None => (name.to_string(), None, None),
    }
}

fn truncate_middle(value: &str, max: usize) -> String {
    if value.chars().count() <= max {
        return value.to_string();
    }
    let half = (max - 1) / 2;
    let prefix: String = value.chars().take(half).collect();
    let suffix_vec: Vec<char> = value.chars().rev().take(half).collect();
    let suffix: String = suffix_vec.iter().rev().collect();
    format!("{prefix}…{suffix}")
}

fn target_label(args: Option<&serde_json::Value>, key: Option<&str>) -> String {
    let (Some(args), Some(key)) = (args, key) else {
        return String::new();
    };
    let raw = match args.get(key) {
        Some(serde_json::Value::String(text)) => text.clone(),
        Some(serde_json::Value::Number(number)) => number.to_string(),
        _ => return String::new(),
    };
    let text = raw.trim();
    if text.is_empty() {
        String::new()
    } else {
        format!(" {}", truncate_middle(text, 44))
    }
}

fn run_card_tool_icon(name: &str) -> &'static str {
    if name.contains("terminal") || name == "bash" {
        "terminal"
    } else if name.contains("browser") || name.contains("web") {
        "globe"
    } else if name.contains("grep") || name.contains("find") || name.contains("search") {
        "search"
    } else if name.contains("write") || name.contains("edit") {
        "pencil"
    } else if name.contains("ls") || name.contains("folder") {
        "folder"
    } else if name.contains("mcp") {
        "cloud"
    } else if name.contains("read") || name.contains("file") {
        "file"
    } else {
        "package"
    }
}

fn rc_string(value: &serde_json::Value, key: &str) -> String {
    value
        .get(key)
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn rc_bool(value: &serde_json::Value, key: &str) -> bool {
    value
        .get(key)
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
}

fn activity_run_step(item: &serde_json::Value) -> Option<serde_json::Value> {
    match item.get("type").and_then(serde_json::Value::as_str)? {
        "tool" => {
            let name = rc_string(item, "name");
            let complete =
                item.get("isComplete").and_then(serde_json::Value::as_bool) == Some(true);
            let error = rc_bool(item, "isError");
            let running = !complete && !error;
            let (verb, active, key) = run_card_tool_parts(&name);
            let verb = if running {
                active.unwrap_or(verb)
            } else {
                verb
            };
            Some(serde_json::json!({
                "id": rc_string(item, "id"),
                "title": format!("{}{}", verb, target_label(item.get("args"), key)),
                "icon": run_card_tool_icon(&name),
                "state": if error { "failed" } else if complete { "done" } else { "running" },
            }))
        }
        "thought" => Some(serde_json::json!({
            "id": rc_string(item, "id"),
            "title": "Thinking",
            "icon": "spark",
            "state": if rc_bool(item, "streaming") { "running" } else { "done" },
        })),
        "compaction" => {
            let status = rc_string(item, "status");
            Some(serde_json::json!({
                "id": rc_string(item, "id"),
                "title": if status == "running" { "Compacting context" } else { "Context compaction" },
                "icon": "package",
                "state": match status.as_str() {
                    "running" => "running",
                    "done" => "done",
                    "aborted" => "skipped",
                    _ => "failed",
                },
            }))
        }
        "todos" => {
            let updating = rc_bool(item, "updating");
            Some(serde_json::json!({
                "id": rc_string(item, "id"),
                "title": if updating { "Updating to-dos" } else { "To-dos updated" },
                "icon": "file",
                "state": if updating { "running" } else { "done" },
            }))
        }
        "subagent" => {
            let status = rc_string(item, "status");
            let task = rc_string(item, "task");
            let kind = rc_string(item, "subagentType");
            let label = if task.is_empty() { kind } else { task };
            Some(serde_json::json!({
                "id": rc_string(item, "id"),
                "title": format!("Subagent · {}", truncate_middle(&label, 44)),
                "icon": "cloud",
                "state": match status.as_str() {
                    "running" => "running",
                    "completed" => "done",
                    "cancelled" | "blocked" => "skipped",
                    _ => "failed",
                },
            }))
        }
        _ => None,
    }
}

/// Read-only projection of the currently running timeline fold for RunCard.
/// Input blocks are opaque timeline JSON; no fabricated phases are inserted.
pub fn project_activity_run_card(
    blocks: &[serde_json::Value],
    now: f64,
) -> Option<serde_json::Value> {
    let fold = blocks.iter().rev().find(|block| {
        block.get("type").and_then(serde_json::Value::as_str) == Some("work-fold")
            && block
                .get("run")
                .and_then(|run| run.get("status"))
                .and_then(serde_json::Value::as_str)
                == Some("running")
    })?;
    let empty = Vec::new();
    let items = fold
        .get("items")
        .and_then(serde_json::Value::as_array)
        .unwrap_or(&empty);
    let mut flattened = Vec::new();
    for item in items {
        if item.get("type").and_then(serde_json::Value::as_str) == Some("work-activity-group") {
            if let Some(nested) = item.get("items").and_then(serde_json::Value::as_array) {
                flattened.extend(nested.iter().cloned());
            }
        } else {
            flattened.push(item.clone());
        }
    }
    let mut steps: Vec<_> = flattened.iter().filter_map(activity_run_step).collect();
    if steps.is_empty()
        || !steps
            .iter()
            .any(|step| step.get("state").and_then(serde_json::Value::as_str) == Some("running"))
    {
        return None;
    }

    let mut assigned = false;
    for step in &mut steps {
        if step.get("state").and_then(serde_json::Value::as_str) == Some("running") {
            if assigned {
                step["state"] = serde_json::Value::String("pending".to_string());
            } else {
                assigned = true;
            }
        }
    }
    let current = steps
        .iter()
        .find(|step| step.get("state").and_then(serde_json::Value::as_str) == Some("running"))
        .map(|step| rc_string(step, "id"));
    let started_at = fold
        .get("run")
        .and_then(|run| run.get("startedAt"))
        .and_then(serde_json::Value::as_f64)
        .unwrap_or(0.0);
    let mut output = serde_json::Map::new();
    if let Some(current) = current {
        output.insert("current".to_string(), serde_json::Value::String(current));
    }
    output.insert(
        "elapsed".to_string(),
        serde_json::json!(0.0_f64.max((now - started_at) / 1000.0)),
    );
    output.insert("startedAt".to_string(), serde_json::json!(started_at));
    output.insert("steps".to_string(), serde_json::Value::Array(steps));
    Some(serde_json::Value::Object(output))
}

pub const AGENT_NAME_REQUIRED: &str = "Give the agent a name.";
pub const AGENT_NAME_TAKEN: &str = "Another agent already has that name.";
pub const AGENT_MODEL_REQUIRED: &str = "Choose a model for this agent.";
pub const AGENT_MODEL_UNAVAILABLE: &str =
    "That model is not available. Connect its provider or choose another.";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentDialogDraft {
    pub name: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub instructions: String,
    #[serde(default)]
    pub model_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentDialogContext {
    pub custom: bool,
    #[serde(default)]
    pub taken_names: Vec<String>,
    #[serde(default)]
    pub available_model_ids: Vec<String>,
    #[serde(default)]
    pub saved_model_id: Option<String>,
}

/// First blocking validation problem of the agent dialog draft, using the same
/// ordering and English IPC-equivalent messages as the renderer model.
pub fn agent_dialog_error(
    draft: &AgentDialogDraft,
    context: &AgentDialogContext,
) -> Option<&'static str> {
    let name = draft.name.trim();
    if name.is_empty() {
        return Some(AGENT_NAME_REQUIRED);
    }
    let key = name.to_lowercase();
    if context
        .taken_names
        .iter()
        .any(|taken| taken.trim().to_lowercase() == key)
    {
        return Some(AGENT_NAME_TAKEN);
    }
    let model_id = draft.model_id.as_str();
    if context.custom && model_id.trim().is_empty() {
        return Some(AGENT_MODEL_REQUIRED);
    }
    if !model_id.is_empty()
        && Some(model_id) != context.saved_model_id.as_deref()
        && !context
            .available_model_ids
            .iter()
            .any(|available| available == model_id)
    {
        return Some(AGENT_MODEL_UNAVAILABLE);
    }
    None
}

/// Whether creating a custom agent requires generated profile instructions
/// before submission.
pub fn needs_profile_generation(instructions: &str, custom: bool) -> bool {
    custom && instructions.trim().is_empty()
}

/// Latest authoritative session run status from newest-first scan of recorded
/// `session.status` events. Events and status payloads are opaque host JSON.
pub fn latest_session_status(events: &[serde_json::Value]) -> serde_json::Value {
    for wrapper in events.iter().rev() {
        let event = wrapper.get("event").unwrap_or(&serde_json::Value::Null);
        if event.get("type").and_then(serde_json::Value::as_str) == Some("session.status") {
            return event
                .get("status")
                .cloned()
                .unwrap_or_else(|| serde_json::json!({ "type": "idle" }));
        }
    }
    serde_json::json!({ "type": "idle" })
}

/// Composer lock/working indicator rule: busy/retry or a prompt still being
/// sent counts unless an abort is already in flight.
pub fn is_chat_running(status: &serde_json::Value, aborting: bool, pending_prompt: bool) -> bool {
    !aborting
        && (status.get("type").and_then(serde_json::Value::as_str) != Some("idle")
            || pending_prompt)
}

fn clip_stage_detail(text: &str) -> String {
    let one_line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if one_line.chars().count() > 80 {
        format!("{}…", one_line.chars().take(79).collect::<String>())
    } else {
        one_line
    }
}

fn string_arg<'a>(args: &'a serde_json::Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|key| {
        args.get(*key)
            .and_then(serde_json::Value::as_str)
            .filter(|value| !value.trim().is_empty())
    })
}

fn base_name(path: &str) -> &str {
    path.split(['\\', '/'])
        .filter(|part| !part.is_empty())
        .last()
        .unwrap_or(path)
}

/// Live stage for one tool call, mirroring `toolStage` in the renderer.
pub fn tool_stage(tool_name: &str, args: &serde_json::Value) -> serde_json::Value {
    match tool_name {
        "bash" => match string_arg(args, &["command", "cmd"]) {
            Some(command) => {
                serde_json::json!({"kind":"runningCommand","command":clip_stage_detail(command)})
            }
            None => serde_json::json!({"kind":"runningTool","tool":"bash"}),
        },
        "edit" | "write" => match string_arg(args, &["path", "file_path", "filePath"]) {
            Some(path) => {
                serde_json::json!({"kind":"editing","file":clip_stage_detail(base_name(path))})
            }
            None => serde_json::json!({"kind":"runningTool","tool":tool_name}),
        },
        "read" => match string_arg(args, &["path", "file_path", "filePath"]) {
            Some(path) => {
                serde_json::json!({"kind":"reading","file":clip_stage_detail(base_name(path))})
            }
            None => serde_json::json!({"kind":"runningTool","tool":tool_name}),
        },
        "grep" | "find" | "ls" => serde_json::json!({"kind":"searching"}),
        "task" => serde_json::json!({"kind":"spawningSubagent"}),
        _ => serde_json::json!({"kind":"runningTool","tool":clip_stage_detail(tool_name)}),
    }
}

fn stage_kind(kind: &str) -> serde_json::Value {
    serde_json::json!({ "kind": kind })
}

/// Derive the live run stage by scanning agent events newest-first to the
/// latest run start. Events remain opaque host JSON.
pub fn current_run_stage(events: &[serde_json::Value]) -> serde_json::Value {
    let mut ended = std::collections::HashSet::new();
    let mut after_tool = false;
    for wrapper in events.iter().rev() {
        let Some(event) = wrapper.get("event") else {
            continue;
        };
        let Some(event_type) = event.get("type").and_then(serde_json::Value::as_str) else {
            continue;
        };
        match event_type {
            "run.started" => {
                return if after_tool {
                    stage_kind("thinking")
                } else {
                    stage_kind("working")
                };
            }
            "tool.ended" => {
                if let Some(id) = event.get("toolCallId").and_then(serde_json::Value::as_str) {
                    ended.insert(id.to_string());
                }
                after_tool = true;
            }
            "tool.started" | "tool.delta" => {
                let id = event
                    .get("toolCallId")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("");
                if !ended.contains(id) {
                    if let Some(mcp) = event.get("mcp") {
                        return serde_json::json!({
                            "kind":"usingMcp",
                            "server":clip_stage_detail(mcp.get("server").and_then(serde_json::Value::as_str).unwrap_or("")),
                            "tool":clip_stage_detail(mcp.get("tool").and_then(serde_json::Value::as_str).unwrap_or("")),
                        });
                    }
                    return tool_stage(
                        event
                            .get("toolName")
                            .and_then(serde_json::Value::as_str)
                            .unwrap_or(""),
                        event.get("args").unwrap_or(&serde_json::Value::Null),
                    );
                }
            }
            "subagent.started" => {
                return if after_tool {
                    stage_kind("thinking")
                } else {
                    stage_kind("spawningSubagent")
                };
            }
            "thinking.delta" | "thinking.completed" => return stage_kind("thinking"),
            "message.delta" => {
                return if after_tool {
                    stage_kind("thinking")
                } else {
                    stage_kind("writing")
                };
            }
            "message.started" => {
                if event.get("role").and_then(serde_json::Value::as_str) == Some("user") {
                    return if after_tool {
                        stage_kind("thinking")
                    } else {
                        stage_kind("working")
                    };
                }
            }
            _ => {}
        }
    }
    if after_tool {
        stage_kind("thinking")
    } else {
        stage_kind("working")
    }
}

fn replace_math_delimiters_outside_code(text: &str) -> String {
    let mut out = String::new();
    let mut pos = 0;
    while pos < text.len() {
        let display = text[pos..].find("\\[").map(|i| (i, 2usize, "\\]"));
        let inline = text[pos..].find("\\(").map(|i| (i, 1usize, "\\)"));
        let Some((offset, kind, closer)) = (match (display, inline) {
            (Some(a), Some(b)) => Some(if a.0 <= b.0 { a } else { b }),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        }) else {
            out.push_str(&text[pos..]);
            break;
        };
        let start = pos + offset;
        let body_start = start + 2;
        let Some(end_offset) = text[body_start..].find(closer) else {
            out.push_str(&text[pos..]);
            break;
        };
        let body_end = body_start + end_offset;
        out.push_str(&text[pos..start]);
        let body = &text[body_start..body_end];
        if kind == 2 {
            out.push_str("$$\n");
            out.push_str(body.trim());
            out.push_str("\n$$");
        } else {
            out.push('$');
            out.push_str(body);
            out.push('$');
        }
        pos = body_end + 2;
    }
    out
}

/// Align LaTeX-style math fences with the `$…$` / `$$…$$` contract while
/// leaving triple-backtick/tilde fenced code blocks untouched.
pub fn normalize_math_delimiters(markdown: &str) -> String {
    if !markdown.contains("\\(") && !markdown.contains("\\[") {
        return markdown.to_string();
    }
    let mut out = String::new();
    let mut pos = 0;
    while pos < markdown.len() {
        let backtick = markdown[pos..].find("```").map(|i| (i, "```"));
        let tilde = markdown[pos..].find("~~~").map(|i| (i, "~~~"));
        let found = match (backtick, tilde) {
            (Some(a), Some(b)) => Some(if a.0 <= b.0 { a } else { b }),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        };
        let Some((start_offset, marker)) = found else {
            out.push_str(&replace_math_delimiters_outside_code(&markdown[pos..]));
            break;
        };
        let fence_start = pos + start_offset;
        let body_start = fence_start + 3;
        let Some(end_offset) = markdown[body_start..].find(marker) else {
            out.push_str(&replace_math_delimiters_outside_code(&markdown[pos..]));
            break;
        };
        let fence_end = body_start + end_offset + 3;
        out.push_str(&replace_math_delimiters_outside_code(
            &markdown[pos..fence_start],
        ));
        out.push_str(&markdown[fence_start..fence_end]);
        pos = fence_end;
    }
    out
}

fn json_id(value: &serde_json::Value, key: &str) -> String {
    value
        .get(key)
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string()
}

/// Newest unresolved permission request, preserving the renderer's Map
/// reinsertion semantics for repeated request ids.
pub fn latest_pending_permission_request(
    events: &[serde_json::Value],
) -> Option<serde_json::Value> {
    let mut pending: Vec<(String, serde_json::Value)> = Vec::new();
    for wrapper in events {
        let Some(event) = wrapper.get("event") else {
            continue;
        };
        match event.get("type").and_then(serde_json::Value::as_str) {
            Some("permission.requested") => {
                if let Some(request) = event.get("request") {
                    let id = json_id(request, "id");
                    pending.retain(|(existing, _)| existing != &id);
                    pending.push((id, request.clone()));
                }
            }
            Some("permission.resolved") => {
                let id = json_id(event, "requestId");
                pending.retain(|(existing, _)| existing != &id);
            }
            _ => {}
        }
    }
    pending.last().map(|(_, request)| request.clone())
}

/// Newest still-unanswered `ask_user` request. Run lifecycle events clear
/// pending requests, and a resolution is final even if replay order is odd.
pub fn latest_pending_question_request(events: &[serde_json::Value]) -> Option<serde_json::Value> {
    let resolved: std::collections::HashSet<String> = events
        .iter()
        .filter_map(|wrapper| wrapper.get("event"))
        .filter(|event| {
            event.get("type").and_then(serde_json::Value::as_str) == Some("question.resolved")
        })
        .map(|event| json_id(event, "requestId"))
        .collect();
    let mut pending: Vec<(String, serde_json::Value)> = Vec::new();
    for wrapper in events {
        let Some(event) = wrapper.get("event") else {
            continue;
        };
        match event.get("type").and_then(serde_json::Value::as_str) {
            Some("run.started")
            | Some("run.completed")
            | Some("run.failed")
            | Some("run.cancelled")
            | Some("run.blocked") => pending.clear(),
            Some("question.requested") => {
                if let Some(request) = event.get("request") {
                    let id = json_id(request, "id");
                    if resolved.contains(&id) {
                        continue;
                    }
                    pending.retain(|(existing, _)| existing != &id);
                    pending.push((id, request.clone()));
                }
            }
            Some("question.resolved") => {
                let id = json_id(event, "requestId");
                pending.retain(|(existing, _)| existing != &id);
            }
            _ => {}
        }
    }
    pending.last().map(|(_, request)| request.clone())
}

/// Whether a child session is actively executing rather than settled/waiting.
pub fn is_subagent_session_live(status: &str) -> bool {
    status == "starting" || status == "running"
}

/// Composer working-rail rule: live sessions plus blocked sessions needing input.
pub fn is_subagent_session_working(status: &str) -> bool {
    is_subagent_session_live(status) || status == "blocked"
}

/// Deterministic subagent color using the renderer's 31-multiplicative UTF-16 hash.
pub fn subagent_color(id: &str) -> &'static str {
    const COLORS: [&str; 6] = [
        "#e05252", "#d97b2b", "#18a058", "#168acd", "#8b5cf6", "#c026d3",
    ];
    let mut hash = 0u32;
    for unit in id.encode_utf16() {
        hash = hash.wrapping_mul(31).wrapping_add(u32::from(unit));
    }
    COLORS[(hash as usize) % COLORS.len()]
}

fn subagent_tool_phrase(name: &str) -> String {
    match name {
        "read" => return "Reading files".to_string(),
        "grep" | "find" => return "Searching the codebase".to_string(),
        "ls" => return "Listing files".to_string(),
        "edit" | "write" => return "Editing files".to_string(),
        "bash" => return "Running commands".to_string(),
        _ => {}
    }
    let mut rest = name;
    if let Some(after_prefix) = name.strip_prefix("mcp_") {
        rest = match after_prefix.find('_') {
            Some(separator) if separator > 0 => &after_prefix[separator + 1..],
            _ => after_prefix,
        };
    }
    let words: Vec<&str> = rest
        .split(['_', ' '])
        .filter(|word| !word.is_empty())
        .collect();
    if words.is_empty() {
        return "Working".to_string();
    }
    let lower = words[0].to_lowercase();
    let stem = if lower.ends_with('e') && lower.chars().count() > 2 {
        lower[..lower.len() - 1].to_string()
    } else {
        lower
    };
    let mut chars = stem.chars();
    let head = match chars.next() {
        Some(first) => format!("{}{}ing", first.to_uppercase(), chars.as_str()),
        None => "Working".to_string(),
    };
    std::iter::once(head)
        .chain(words.iter().skip(1).map(ToString::to_string))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Lower-row copy from authoritative subagent status plus optional live activity.
pub fn subagent_activity_label(status: &str, activity: Option<&serde_json::Value>) -> String {
    if status == "running" {
        let kind = activity
            .and_then(|value| value.get("kind"))
            .and_then(serde_json::Value::as_str);
        if kind.is_none() || kind == Some("thinking") {
            return "Thinking".to_string();
        }
        if kind == Some("writing") {
            return "Writing the response".to_string();
        }
        let name = activity
            .and_then(|value| value.get("name"))
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        return subagent_tool_phrase(name);
    }
    match status {
        "blocked" => "Waiting for approval",
        "failed" => "Subagent stopped",
        "cancelled" => "Stopped",
        _ => "Completed",
    }
    .to_string()
}
fn ui_path_to_slashes(input: &str) -> String {
    input.replace('\\', "/")
}

fn ui_path_is_absolute(input: &str) -> bool {
    input.starts_with('/') || {
        let bytes = input.as_bytes();
        bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'/'
    }
}

fn ui_path_is_windows(input: &str) -> bool {
    let bytes = input.as_bytes();
    (bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'/' || bytes[2] == b'\\'))
        || input.starts_with("\\\\")
        || input.contains('\\')
}

fn ui_path_root(input: &str) -> String {
    let path = ui_path_to_slashes(input);
    let bytes = path.as_bytes();
    if bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'/' {
        return path[..3].to_string();
    }
    if path.starts_with("//") {
        let remainder = &path[2..];
        let Some(server_end) = remainder.find('/') else {
            return String::new();
        };
        if server_end == 0 {
            return String::new();
        }
        let share_start = server_end + 1;
        let share = &remainder[share_start..];
        if share.is_empty() {
            return String::new();
        }
        let share_end = share.find('/').unwrap_or(share.len());
        if share_end == 0 {
            return String::new();
        }
        let mut end = 2 + share_start + share_end;
        let has_trailing_slash = path.as_bytes().get(end) == Some(&b'/');
        if has_trailing_slash {
            end += 1;
        }
        let mut root = path[..end].to_string();
        if !has_trailing_slash {
            root.push('/');
        }
        return root;
    }
    if path.starts_with('/') {
        "/".to_string()
    } else {
        String::new()
    }
}

fn ui_path_normalize_slashes(input: &str) -> Option<String> {
    let input = ui_path_to_slashes(input);
    let root = ui_path_root(&input);
    let mut parts: Vec<&str> = Vec::new();
    let rest = if root.len() > input.len() {
        ""
    } else {
        &input[root.len()..]
    };
    for part in rest.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            if parts.pop().is_none() {
                return None;
            }
        } else {
            parts.push(part);
        }
    }
    Some(format!("{}{}", root, parts.join("/")))
}

fn ui_path_join(base: &str, rest: &str) -> String {
    if rest.is_empty() {
        base.to_string()
    } else {
        format!("{}/{}", base.trim_end_matches('/'), rest)
    }
}

/// Resolve a printed search result as a workspace root, file, or outside-workspace link.
pub fn resolve_search_result_target(
    cwd: Option<&str>,
    search_path: Option<&str>,
    result_path: &str,
) -> serde_json::Value {
    let unavailable = || serde_json::json!({ "kind": "unavailable" });
    let cwd = cwd.unwrap_or("").trim();
    let printed_input = result_path.trim();
    if cwd.is_empty() || printed_input.is_empty() {
        return unavailable();
    }
    let is_windows = ui_path_is_windows(cwd);
    let Some(root) = ui_path_normalize_slashes(cwd) else {
        return unavailable();
    };
    if !ui_path_is_absolute(&root) {
        return unavailable();
    }

    let printed = ui_path_to_slashes(printed_input);
    let full = if ui_path_is_absolute(&printed) {
        printed.clone()
    } else {
        let search = ui_path_to_slashes(search_path.unwrap_or("").trim());
        let base = if ui_path_is_absolute(&search) {
            search
        } else {
            ui_path_join(&root, &search)
        };
        ui_path_join(&base, &printed)
    };
    let normalized = ui_path_normalize_slashes(&full);
    let display = if is_windows {
        printed.replace('/', "\\")
    } else {
        printed.clone()
    };
    let Some(normalized) = normalized else {
        return serde_json::json!({ "kind": "outside", "path": display });
    };

    let root_key_source = root.trim_end_matches('/');
    let full_key_source = normalized.trim_end_matches('/');
    let (root_key, full_key) = if is_windows {
        (
            root_key_source.to_lowercase(),
            full_key_source.to_lowercase(),
        )
    } else {
        (root_key_source.to_string(), full_key_source.to_string())
    };
    let inside = full_key == root_key || full_key.starts_with(&format!("{root_key}/"));
    let path = if is_windows {
        normalized.replace('/', "\\")
    } else {
        normalized
    };
    serde_json::json!({
        "kind": if inside { "open" } else { "outside" },
        "path": path,
    })
}
/// App-owned https sentinel for workspace file links.
pub const MODUS_FILE_HREF_PREFIX: &str = "https://modus.workspace/file";

fn href_has_drive_prefix(href: &str, leading_slash: bool) -> bool {
    let bytes = href.as_bytes();
    let offset = usize::from(leading_slash);
    bytes.len() >= offset + 3
        && (!leading_slash || bytes[0] == b'/')
        && bytes[offset].is_ascii_alphabetic()
        && bytes[offset + 1] == b':'
        && (bytes[offset + 2] == b'/' || bytes[offset + 2] == b'\\')
}

/// Whether a Markdown href uses a workspace filesystem path grammar.
pub fn is_workspace_file_href(href: &str) -> bool {
    href.starts_with("file:")
        || href_has_drive_prefix(href, false)
        || href_has_drive_prefix(href, true)
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn percent_decode_utf8(input: &str, plus_as_space: bool) -> Option<String> {
    let bytes = input.as_bytes();
    let mut output = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            if index + 2 >= bytes.len() {
                return None;
            }
            let high = hex_value(bytes[index + 1])?;
            let low = hex_value(bytes[index + 2])?;
            output.push((high << 4) | low);
            index += 3;
        } else if plus_as_space && bytes[index] == b'+' {
            output.push(b' ');
            index += 1;
        } else {
            output.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(output).ok()
}

fn encode_uri_component(input: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut output = String::new();
    for &byte in input.as_bytes() {
        let keep = byte.is_ascii_alphanumeric()
            || matches!(
                byte,
                b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')'
            );
        if keep {
            output.push(char::from(byte));
        } else {
            output.push('%');
            output.push(char::from(HEX[(byte >> 4) as usize]));
            output.push(char::from(HEX[(byte & 0x0f) as usize]));
        }
    }
    output
}

fn strip_line_citation(path: &str) -> String {
    let bytes = path.as_bytes();
    let Some(colon) = path.rfind(':') else {
        return path.to_string();
    };
    let suffix = &path[colon + 1..];
    let valid = if let Some((start, end)) = suffix.split_once('-') {
        !start.is_empty()
            && !end.is_empty()
            && start.bytes().all(|byte| byte.is_ascii_digit())
            && end.bytes().all(|byte| byte.is_ascii_digit())
    } else {
        !suffix.is_empty() && suffix.bytes().all(|byte| byte.is_ascii_digit())
    };
    if valid && colon + 1 < bytes.len() {
        path[..colon].to_string()
    } else {
        path.to_string()
    }
}

/// Normalize a model workspace link target to a filesystem path, dropping line citations.
pub fn workspace_path_from_href(href: &str) -> Option<String> {
    if !is_workspace_file_href(href) {
        return None;
    }
    let mut path = href.to_string();
    if path.starts_with("file:") {
        if path.len() >= 7 && path[..7].eq_ignore_ascii_case("file://") {
            path = path[7..].to_string();
        }
        path = percent_decode_utf8(&path, false).unwrap_or_default();
        if path.starts_with('/') {
            path = path[1..].to_string();
        }
    } else if path.starts_with('/') && href_has_drive_prefix(&path, true) {
        path = path[1..].to_string();
    }
    Some(strip_line_citation(&path))
}

/// Serialize a filesystem path as the app-owned https sentinel.
pub fn to_modus_file_href(path: &str) -> String {
    format!(
        "{MODUS_FILE_HREF_PREFIX}?path={}",
        encode_uri_component(path)
    )
}

fn query_param_decode(input: &str) -> Option<String> {
    percent_decode_utf8(input, true)
}

/// Parse the `path` query parameter from an app-owned sentinel href.
pub fn parse_modus_file_href(href: Option<&str>) -> Option<String> {
    let href = href?;
    if !href.starts_with(MODUS_FILE_HREF_PREFIX) {
        return None;
    }
    let without_fragment = href.split('#').next().unwrap_or(href);
    let query = without_fragment.split('?').nth(1)?;
    for pair in query.split('&') {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        if query_param_decode(key).as_deref() == Some("path") {
            return query_param_decode(value);
        }
    }
    None
}
fn timeline_type(value: &serde_json::Value) -> &str {
    value
        .get("type")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
}

fn timeline_visual_tool(tool: &serde_json::Value) -> bool {
    // `visual_write` is currently the only catalog entry whose `render` capability is `visual`.
    tool.get("name").and_then(serde_json::Value::as_str) == Some("visual_write")
}

fn project_timeline_tool(
    tool: &serde_json::Value,
    transcript_blocks: &mut Vec<serde_json::Value>,
) -> serde_json::Value {
    if !timeline_visual_tool(tool) {
        return tool.clone();
    }
    if tool.get("isError").and_then(serde_json::Value::as_bool) != Some(true) {
        transcript_blocks.push(tool.clone());
    }
    let mut projected = tool.clone();
    if let Some(object) = projected.as_object_mut() {
        object.insert("summaryOnly".to_string(), serde_json::Value::Bool(true));
    }
    projected
}

/// Split the runtime timeline into the durable conversation and its execution record.
pub fn split_timeline_presentation(blocks: &[serde_json::Value]) -> serde_json::Value {
    let mut transcript_blocks = Vec::new();
    let mut activity_blocks = Vec::new();

    for block in blocks {
        match timeline_type(block) {
            "message" => {
                let is_user = block.get("role").and_then(serde_json::Value::as_str) == Some("user");
                let streaming =
                    block.get("streaming").and_then(serde_json::Value::as_bool) == Some(true);
                if is_user || !streaming {
                    transcript_blocks.push(block.clone());
                } else {
                    activity_blocks.push(block.clone());
                }
            }
            "work-fold" => {
                let mut activity_items = Vec::new();
                if let Some(items) = block.get("items").and_then(serde_json::Value::as_array) {
                    for item in items {
                        let item_type = timeline_type(item);
                        if item_type == "message"
                            && item.get("role").and_then(serde_json::Value::as_str) == Some("user")
                        {
                            transcript_blocks.push(item.clone());
                        } else if item_type == "tool" {
                            activity_items
                                .push(project_timeline_tool(item, &mut transcript_blocks));
                        } else if item_type == "work-activity-group" {
                            let mut group = item.clone();
                            if let Some(activities) =
                                item.get("items").and_then(serde_json::Value::as_array)
                            {
                                let projected: Vec<serde_json::Value> = activities
                                    .iter()
                                    .map(|activity| {
                                        if timeline_type(activity) == "tool" {
                                            project_timeline_tool(activity, &mut transcript_blocks)
                                        } else {
                                            activity.clone()
                                        }
                                    })
                                    .collect();
                                if let Some(object) = group.as_object_mut() {
                                    object.insert(
                                        "items".to_string(),
                                        serde_json::Value::Array(projected),
                                    );
                                }
                            }
                            activity_items.push(group);
                        } else {
                            activity_items.push(item.clone());
                        }
                    }
                }
                let mut projected_block = block.clone();
                if let Some(object) = projected_block.as_object_mut() {
                    object.insert(
                        "items".to_string(),
                        serde_json::Value::Array(activity_items),
                    );
                }
                activity_blocks.push(projected_block);
            }
            "tool" => activity_blocks.push(project_timeline_tool(block, &mut transcript_blocks)),
            _ => activity_blocks.push(block.clone()),
        }
    }

    serde_json::json!({
        "transcriptBlocks": transcript_blocks,
        "activityBlocks": activity_blocks,
    })
}
const AGENT_AVATAR_FACES_RS: [&str; 8] = [
    "happy", "curious", "sleepy", "wink", "focused", "cheeky", "calm", "bright",
];
const AGENT_AVATAR_COLORS_RS: [&str; 22] = [
    "red", "orange", "amber", "lime", "green", "teal", "sky", "blue", "violet", "pink", "rose",
    "fuchsia", "indigo", "cyan", "emerald", "yellow", "stone", "slate", "coral", "mint", "grape",
    "navy",
];
pub(crate) const AGENT_AVATAR_SHAPES_RS: [&str; 10] = [
    "circle",
    "squircle",
    "roundedSquare",
    "hexagon",
    "capsule",
    "blob",
    "diamond",
    "shield",
    "triangle",
    "pentagon",
];

/// Deterministic face, color and shape from an id using the renderer's UTF-16 FNV-1a.
pub fn agent_avatar_for_id(id: &str) -> serde_json::Value {
    let mut hash = 0x811c9dc5u32;
    for unit in id.encode_utf16() {
        hash ^= u32::from(unit);
        hash = hash.wrapping_mul(0x01000193);
    }
    let face_index = (hash as usize) % AGENT_AVATAR_FACES_RS.len();
    let color_index =
        ((hash as usize) / AGENT_AVATAR_FACES_RS.len()) % AGENT_AVATAR_COLORS_RS.len();
    let shape_index = ((hash as usize)
        / (AGENT_AVATAR_FACES_RS.len() * AGENT_AVATAR_COLORS_RS.len()))
        % AGENT_AVATAR_SHAPES_RS.len();
    serde_json::json!({
        "avatarFace": AGENT_AVATAR_FACES_RS[face_index],
        "avatarColor": AGENT_AVATAR_COLORS_RS[color_index],
        "avatarShape": AGENT_AVATAR_SHAPES_RS[shape_index],
    })
}

fn avatar_fill(color: &str) -> &'static str {
    match color {
        "red" => "#f87171",
        "orange" => "#fb923c",
        "amber" => "#fbbf24",
        "lime" => "#a3e635",
        "green" => "#4ade80",
        "teal" => "#2dd4bf",
        "sky" => "#38bdf8",
        "blue" => "#60a5fa",
        "violet" => "#a78bfa",
        "pink" => "#f472b6",
        "rose" => "#fb7185",
        "fuchsia" => "#e879f9",
        "indigo" => "#818cf8",
        "cyan" => "#22d3ee",
        "emerald" => "#34d399",
        "yellow" => "#facc15",
        "stone" => "#a8a29e",
        "slate" => "#475569",
        "coral" => "#ff7f6a",
        "mint" => "#6ee7b7",
        "grape" => "#7c3aed",
        "navy" => "#1e3a5f",
        _ => "#60a5fa",
    }
}

/// BoopFace head roundness (0 = square, 100 = round) for each persisted silhouette.
fn avatar_head_roundness(shape: &str) -> u32 {
    match shape {
        "circle" => 100,
        "blob" => 90,
        "capsule" => 80,
        "squircle" => 70,
        "pentagon" => 60,
        "roundedSquare" => 50,
        "shield" => 40,
        "hexagon" => 30,
        "diamond" => 20,
        "triangle" => 10,
        _ => 100,
    }
}

/// Eye color: light eyes on the dark fills, dark eyes on every other fill.
fn avatar_eye_color(color: &str, archived: bool) -> &'static str {
    if !archived && matches!(color, "slate" | "navy" | "grape") {
        "#f8f7f4"
    } else {
        "#1f1e1c"
    }
}

/// BoopFace presentation props after archived/animation state projection.
pub fn agent_avatar_presentation(
    color: &str,
    shape: &str,
    state: &str,
    animated: bool,
) -> serde_json::Value {
    let archived = state == "archived";
    serde_json::json!({
        "fill": if archived { "#71717a" } else { avatar_fill(color) },
        "eyeColor": avatar_eye_color(color, archived),
        "roundness": avatar_head_roundness(shape),
        "state": state,
        "paused": archived || !animated,
    })
}

/// How a persisted face is drawn with BoopFace: signature expression, eye cut,
/// idle gaze and idle time before dozing off (0: never).
pub fn agent_avatar_face_profile(face: &str) -> serde_json::Value {
    let (expression, eye_style, idle_gaze, auto_sleep_ms) = match face {
        "curious" => ("observe", "round", true, 0),
        "sleepy" => ("bored", "round", true, 15000),
        "wink" => ("wink", "round", true, 0),
        "focused" => ("inspect", "sharp", false, 0),
        "cheeky" => ("smug", "round", true, 0),
        "calm" => ("affirm", "round", false, 0),
        "bright" => ("bounce", "round", true, 0),
        _ => ("success", "round", true, 0),
    };
    serde_json::json!({
        "expression": expression,
        "eyeStyle": eye_style,
        "idleGaze": idle_gaze,
        "autoSleepMs": auto_sleep_ms,
    })
}

/// The face drawn for an avatar: a picker seed stands for its face, any other seed keeps the stored face.
pub fn agent_avatar_drawn_face<'a>(face: &'a str, seed: Option<&str>) -> &'a str {
    face_for_avatar_seed(seed).unwrap_or(face)
}

/// The avatar state of a member: archived wins, then room activity; queued displays idle.
pub fn agent_avatar_state(activity: Option<&str>, archived: bool) -> &'static str {
    if archived {
        return "archived";
    }
    if activity == Some("queued") {
        return "idle";
    }
    match activity {
        Some("waiting") => "waiting",
        Some("working") => "working",
        _ => "idle",
    }
}

fn json_nonnull_string<'a>(value: Option<&'a serde_json::Value>) -> Option<&'a str> {
    value
        .filter(|entry| !entry.is_null())
        .and_then(serde_json::Value::as_str)
}

/// A member's avatar: stored face/color/shape or the id-derived default, plus its draw seed.
pub fn member_avatar(member: &serde_json::Value) -> serde_json::Value {
    let agent_id = member
        .get("agentId")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let fallback = agent_avatar_for_id(agent_id);
    let seed = json_nonnull_string(member.get("avatarSeed"))
        .filter(|value| !value.is_empty())
        .unwrap_or(agent_id);
    let face = json_nonnull_string(member.get("avatarFace")).unwrap_or(
        fallback
            .get("avatarFace")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("happy"),
    );
    let color = json_nonnull_string(member.get("avatarColor")).unwrap_or(
        fallback
            .get("avatarColor")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("blue"),
    );
    let shape = json_nonnull_string(member.get("avatarShape")).unwrap_or(
        fallback
            .get("avatarShape")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("circle"),
    );
    serde_json::json!({
        "face": face,
        "color": color,
        "shape": shape,
        "seed": seed,
    })
}
fn finite_json_number(value: Option<&serde_json::Value>) -> Option<f64> {
    value
        .and_then(serde_json::Value::as_f64)
        .filter(|number| number.is_finite())
}

/// Only a fully numeric provider-reported token block counts; anything else is absent.
pub fn read_run_token_usage(value: &serde_json::Value) -> Option<serde_json::Value> {
    let object = value.as_object()?;
    const KEYS: [&str; 5] = ["input", "output", "cacheRead", "cacheWrite", "totalTokens"];
    for key in KEYS {
        finite_json_number(object.get(key))?;
    }
    Some(serde_json::json!({
        "input": object.get("input").cloned().unwrap_or(serde_json::Value::Null),
        "output": object.get("output").cloned().unwrap_or(serde_json::Value::Null),
        "cacheRead": object.get("cacheRead").cloned().unwrap_or(serde_json::Value::Null),
        "cacheWrite": object.get("cacheWrite").cloned().unwrap_or(serde_json::Value::Null),
        "totalTokens": object.get("totalTokens").cloned().unwrap_or(serde_json::Value::Null),
    }))
}

/// Defensively read provider-reported model identity for a settled run.
pub fn read_run_response_model(value: &serde_json::Value) -> Option<serde_json::Value> {
    let object = value.as_object()?;
    let provider = object.get("provider")?.as_str()?;
    let model = object.get("model")?.as_str()?;
    let mut output = serde_json::json!({
        "provider": provider,
        "model": model,
    });
    if let Some(response_model) = object
        .get("responseModel")
        .and_then(serde_json::Value::as_str)
        .filter(|entry| !entry.is_empty())
    {
        output
            .as_object_mut()?
            .insert("responseModel".to_string(), response_model.into());
    }
    Some(output)
}

/// The provider-reported total — never a locally summed component estimate.
pub fn token_usage_total(usage: &serde_json::Value) -> Option<f64> {
    finite_json_number(usage.get("totalTokens"))
}

/// Usage is shown only when the reported total is positive.
pub fn has_positive_token_usage(usage: Option<&serde_json::Value>) -> bool {
    usage
        .and_then(token_usage_total)
        .is_some_and(|total| total > 0.0)
}

/// The footer renders while answer copy, usage, or model metadata exists.
pub fn has_turn_footer_content(
    answer: Option<&str>,
    usage: Option<&serde_json::Value>,
    model_label: Option<&str>,
) -> bool {
    answer.is_some_and(|value| !value.is_empty()) || usage.is_some() || model_label.is_some()
}

/// Effective model label for a turn, preferring provider `responseModel` then requested model.
pub fn resolve_run_model_label(
    models: Option<&[serde_json::Value]>,
    response_model: Option<&serde_json::Value>,
) -> Option<String> {
    let response_model = response_model?;
    let reported = response_model
        .get("responseModel")
        .and_then(serde_json::Value::as_str)
        .filter(|value| !value.is_empty());
    let requested = response_model
        .get("model")
        .and_then(serde_json::Value::as_str)
        .filter(|value| !value.is_empty());
    let effective_id = reported.or(requested)?;
    if let Some(catalog) = models.and_then(|entries| {
        entries
            .iter()
            .find(|model| model.get("id").and_then(serde_json::Value::as_str) == Some(effective_id))
    }) {
        if let Some(name) = catalog.get("name").and_then(serde_json::Value::as_str) {
            return Some(name.to_string());
        }
    }
    let provider = response_model
        .get("provider")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    if provider.is_empty() {
        Some(effective_id.to_string())
    } else {
        Some(format!("{provider}/{effective_id}"))
    }
}

/// Elapsed run clock in the renderer's compact `Ns` / `Nm` / `Nm Ns` form.
pub fn format_elapsed(end: f64, start: f64) -> String {
    let seconds = ((end - start) / 1000.0).round().max(0.0) as u64;
    if seconds < 60 {
        return format!("{seconds}s");
    }
    let minutes = seconds / 60;
    let rest = seconds % 60;
    if rest == 0 {
        format!("{minutes}m")
    } else {
        format!("{minutes}m {rest}s")
    }
}

/// Turn duration from prompt send time when available, otherwise run start time.
pub fn format_run_duration(
    started_at: f64,
    user_message_created_at: Option<f64>,
    completed_at: Option<f64>,
) -> Option<serde_json::Value> {
    let completed_at = completed_at.filter(|value| value.is_finite())?;
    if let Some(prompt_at) = user_message_created_at.filter(|value| value.is_finite()) {
        return Some(serde_json::json!({
            "label": format_elapsed(completed_at, prompt_at),
            "fromPrompt": true,
        }));
    }
    Some(serde_json::json!({
        "label": format_elapsed(completed_at, started_at),
        "fromPrompt": false,
    }))
}

fn cmp_positive_f64_to_rational(
    value: f64,
    numerator: u64,
    denominator: u64,
) -> std::cmp::Ordering {
    let bits = value.to_bits();
    let exponent_bits = ((bits >> 52) & 0x7ff) as i32;
    let fraction = bits & ((1u64 << 52) - 1);
    let mantissa = if exponent_bits == 0 {
        fraction
    } else {
        (1u64 << 52) | fraction
    };
    let exponent = if exponent_bits == 0 {
        -1074
    } else {
        exponent_bits - 1075
    };
    let mut left = (mantissa as u128) * (denominator as u128);
    let mut right = numerator as u128;
    if exponent >= 0 {
        left <<= exponent as u32;
    } else {
        right <<= (-exponent) as u32;
    }
    left.cmp(&right)
}

/// JavaScript `Number.prototype.toFixed(1)` for non-negative finite input,
/// including its exact-decimal round-half-up tie behavior.
pub fn javascript_to_fixed_one_decimal(scaled: f64) -> String {
    let mut tenths = (scaled * 10.0).floor() as u64;
    while cmp_positive_f64_to_rational(scaled, tenths + 1, 10) != std::cmp::Ordering::Less {
        tenths += 1;
    }
    while tenths > 0 && cmp_positive_f64_to_rational(scaled, tenths, 10) == std::cmp::Ordering::Less
    {
        tenths -= 1;
    }
    let rounded =
        if cmp_positive_f64_to_rational(scaled, tenths * 2 + 1, 20) == std::cmp::Ordering::Less {
            tenths
        } else {
            tenths + 1
        };
    format!("{}.{}", rounded / 10, rounded % 10)
}

/// Compact token magnitude for timeline chrome.
pub fn format_token_count(value: f64) -> String {
    if !value.is_finite() || value < 0.0 {
        return String::new();
    }
    if value < 1000.0 {
        return format!("{}", value.round() as u64);
    }
    for (size, suffix) in [(1_000_000_000.0, "B"), (1_000_000.0, "M"), (1_000.0, "k")] {
        if value < size {
            continue;
        }
        let scaled = value / size;
        if scaled >= 100.0 {
            return format!("{}{}", scaled.round() as u64, suffix);
        }
        let text = javascript_to_fixed_one_decimal(scaled);
        let text = text.strip_suffix(".0").unwrap_or(&text);
        return format!("{text}{suffix}");
    }
    format!("{}", value.round() as u64)
}

fn trim_start_offset_js_whitespace(text: &str) -> usize {
    text.char_indices()
        .find(|(_, ch)| !ch.is_whitespace())
        .map_or(text.len(), |(index, _)| index)
}

fn is_js_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn subagent_definition_prefix_len(text: &str) -> Option<usize> {
    const OPEN: &str = "<subagent_definition";
    const CLOSE: &str = "</subagent_definition>";
    let start = trim_start_offset_js_whitespace(text);
    let after_open = text.get(start..)?.strip_prefix(OPEN)?;
    if after_open
        .as_bytes()
        .first()
        .is_some_and(|byte| is_js_word_byte(*byte))
    {
        return None;
    }
    let open_end_relative = after_open.find('>')?;
    let content_start = start + OPEN.len() + open_end_relative + 1;
    if let Some(close_relative) = text.get(content_start..)?.find(CLOSE) {
        Some(content_start + close_relative + CLOSE.len())
    } else {
        Some(text.len())
    }
}

fn extract_visible_subagent_task(rest: &str) -> Option<String> {
    const TASK_OPEN: &str = "<task>";
    const TASK_CLOSE: &str = "</task>";
    let start = trim_start_offset_js_whitespace(rest);
    let after_open = rest.get(start..)?.strip_prefix(TASK_OPEN)?;
    let mut search_from = 0;
    while let Some(relative_close) = after_open.get(search_from..)?.find(TASK_CLOSE) {
        let close_start = search_from + relative_close;
        let close_end = close_start + TASK_CLOSE.len();
        if after_open
            .get(close_end..)
            .is_some_and(|suffix| suffix.trim().is_empty())
        {
            return after_open
                .get(..close_start)
                .map(str::trim)
                .map(str::to_string);
        }
        search_from = close_end;
    }
    Some(after_open.trim().to_string())
}

/// Remove the internal subagent role wrapper and return only the user-visible task.
pub fn visible_subagent_prompt(text: &str) -> String {
    let Some(definition_end) = subagent_definition_prefix_len(text) else {
        return text.to_string();
    };
    let rest = &text[definition_end..];
    extract_visible_subagent_task(rest).unwrap_or_else(|| rest.trim().to_string())
}

/// Maximum accepted avatar seed length.
pub const AGENT_AVATAR_SEED_MAX: usize = 64;
/// Number of eye sets the picker seeds were hashed against (legacy `@tryopenbot/agent-avatar` 0.2.0).
pub const AVATAR_EYE_SET_COUNT: u32 = 27;

const AGENT_FACE_SEEDS_RS: [(&str, &str); 8] = [
    ("happy", "face-happy-9"),
    ("curious", "face-curious-14"),
    ("sleepy", "face-sleepy-2"),
    ("wink", "face-wink-29"),
    ("focused", "face-focused-18"),
    ("cheeky", "face-cheeky-15"),
    ("calm", "face-calm-40"),
    ("bright", "face-bright-46"),
];

/// The seed an agent avatar is drawn with: stored truthy seed, else id.
pub fn agent_avatar_seed(id: &str, avatar_seed: Option<&str>) -> String {
    avatar_seed
        .filter(|seed| !seed.is_empty())
        .unwrap_or(id)
        .to_string()
}

/// Eye-set index chosen by the avatar package's fnv1a + mix hash.
pub fn avatar_eye_index(seed: &str) -> u32 {
    let mut hash = 2166136261u32;
    for unit in format!("{seed}/eyes").encode_utf16() {
        hash ^= u32::from(unit);
        hash = hash.wrapping_mul(16777619);
    }
    let mut h = hash;
    h = (h ^ (h >> 16)).wrapping_mul(73244475);
    h = (h ^ (h >> 13)).wrapping_mul(3266489909);
    (h ^ (h >> 16)) % AVATAR_EYE_SET_COUNT
}

/// Deterministic copy seed for an injected random value in the JavaScript `[0, 1)` contract.
pub fn copy_avatar_seed(id: &str, avatar_seed: Option<&str>, random: f64) -> String {
    let source_eyes = avatar_eye_index(&agent_avatar_seed(id, avatar_seed));
    let options: Vec<&str> = AGENT_FACE_SEEDS_RS
        .iter()
        .map(|(_, seed)| *seed)
        .filter(|seed| avatar_eye_index(seed) != source_eyes)
        .collect();
    let pool: Vec<&str> = if options.is_empty() {
        AGENT_FACE_SEEDS_RS.iter().map(|(_, seed)| *seed).collect()
    } else {
        options
    };
    let index = ((random * pool.len() as f64).floor() as usize).min(pool.len() - 1);
    pool[index].to_string()
}

/// The face a picker seed stands for; none for custom/id-derived seeds.
pub fn face_for_avatar_seed(seed: Option<&str>) -> Option<&'static str> {
    let seed = seed.filter(|value| !value.is_empty())?;
    AGENT_FACE_SEEDS_RS
        .iter()
        .find(|(_, value)| *value == seed)
        .map(|(face, _)| *face)
}

/// Trimmed seed validation: absent/blank is null; bad charset or length is invalid.
pub fn normalize_avatar_seed(value: Option<&str>) -> Result<Option<String>, &'static str> {
    let seed = value.unwrap_or("").trim();
    if seed.is_empty() {
        return Ok(None);
    }
    let valid = seed.len() <= AGENT_AVATAR_SEED_MAX
        && seed
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-');
    if !valid {
        return Err("Invalid avatar seed.");
    }
    Ok(Some(seed.to_string()))
}

fn object_string_array(value: Option<&serde_json::Value>) -> Vec<String> {
    value
        .and_then(serde_json::Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(serde_json::Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn activity_bool(activity: &serde_json::Value, key: &str) -> bool {
    activity
        .get(key)
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
}

fn activity_with_cursor(
    mut activity: serde_json::Value,
    event_cursor: Option<u64>,
) -> serde_json::Value {
    if let (Some(object), Some(cursor)) = (activity.as_object_mut(), event_cursor) {
        object.insert("eventCursor".to_string(), serde_json::json!(cursor));
    }
    activity
}

fn idle_session_activity() -> serde_json::Value {
    serde_json::json!({
        "running": false,
        "needsInput": false,
        "unread": false,
        "failed": false,
    })
}

fn reset_session_activity(running: bool, unread: bool, failed: bool) -> serde_json::Value {
    serde_json::json!({
        "running": running,
        "needsInput": false,
        "unread": unread,
        "failed": failed,
        "pendingInputRequestIds": [],
        "resolvedInputRequestIds": [],
    })
}

fn request_key_for_activity_event(event: &serde_json::Value) -> Option<String> {
    match event.get("type").and_then(serde_json::Value::as_str) {
        Some("permission.requested") => event
            .get("request")
            .and_then(|request| request.get("id"))
            .and_then(serde_json::Value::as_str)
            .map(|id| format!("permission:{id}")),
        Some("question.requested") => event
            .get("request")
            .and_then(|request| request.get("id"))
            .and_then(serde_json::Value::as_str)
            .map(|id| format!("question:{id}")),
        Some("permission.resolved") => event
            .get("requestId")
            .and_then(serde_json::Value::as_str)
            .map(|id| format!("permission:{id}")),
        Some("question.resolved") => event
            .get("requestId")
            .and_then(serde_json::Value::as_str)
            .map(|id| format!("question:{id}")),
        _ => None,
    }
}

/// Fold one event into the sidebar activity summary for a session.
pub fn reduce_session_activity(
    current: Option<&serde_json::Value>,
    event: &serde_json::Value,
    watched: bool,
) -> serde_json::Value {
    let activity = current.cloned().unwrap_or_else(idle_session_activity);
    let event_cursor = event
        .get("eventCursor")
        .and_then(serde_json::Value::as_u64)
        .filter(|cursor| *cursor <= (i64::MAX as u64));
    if let (Some(cursor), Some(existing)) = (
        event_cursor,
        activity
            .get("eventCursor")
            .and_then(serde_json::Value::as_u64),
    ) {
        if cursor <= existing {
            return activity;
        }
    }
    let event_type = event.get("type").and_then(serde_json::Value::as_str);
    match event_type {
        Some("run.started") => {
            activity_with_cursor(reset_session_activity(true, false, false), event_cursor)
        }
        Some("permission.requested") | Some("question.requested") => {
            let Some(request_key) = request_key_for_activity_event(event) else {
                return activity_with_cursor(activity, event_cursor);
            };
            let pending = object_string_array(activity.get("pendingInputRequestIds"));
            let resolved = object_string_array(activity.get("resolvedInputRequestIds"));
            if resolved.iter().any(|id| id == &request_key)
                || pending.iter().any(|id| id == &request_key)
            {
                return activity_with_cursor(activity, event_cursor);
            }
            let mut next = activity.clone();
            if let Some(object) = next.as_object_mut() {
                let mut pending = pending;
                pending.push(request_key);
                object.insert(
                    "pendingInputRequestIds".to_string(),
                    serde_json::json!(pending),
                );
                object.insert("needsInput".to_string(), serde_json::Value::Bool(true));
                object.insert(
                    "unread".to_string(),
                    serde_json::Value::Bool(if watched {
                        activity_bool(&activity, "unread")
                    } else {
                        true
                    }),
                );
            }
            activity_with_cursor(next, event_cursor)
        }
        Some("permission.resolved") | Some("question.resolved") => {
            let Some(request_key) = request_key_for_activity_event(event) else {
                return activity_with_cursor(activity, event_cursor);
            };
            let pending: Vec<String> = object_string_array(activity.get("pendingInputRequestIds"))
                .into_iter()
                .filter(|id| id != &request_key)
                .collect();
            let mut resolved: Vec<String> =
                object_string_array(activity.get("resolvedInputRequestIds"))
                    .into_iter()
                    .filter(|id| id != &request_key)
                    .collect();
            resolved.push(request_key);
            if resolved.len() > 64 {
                resolved = resolved.split_off(resolved.len() - 64);
            }
            let mut next = activity.clone();
            if let Some(object) = next.as_object_mut() {
                object.insert(
                    "pendingInputRequestIds".to_string(),
                    serde_json::json!(pending.clone()),
                );
                object.insert(
                    "resolvedInputRequestIds".to_string(),
                    serde_json::json!(resolved),
                );
                object.insert(
                    "needsInput".to_string(),
                    serde_json::Value::Bool(!pending.is_empty()),
                );
            }
            activity_with_cursor(next, event_cursor)
        }
        Some("run.completed") => {
            activity_with_cursor(reset_session_activity(false, !watched, false), event_cursor)
        }
        Some("run.failed") => {
            activity_with_cursor(reset_session_activity(false, !watched, true), event_cursor)
        }
        Some("run.cancelled") | Some("run.blocked") => {
            let mut next = activity.clone();
            if let Some(object) = next.as_object_mut() {
                object.insert("running".to_string(), serde_json::Value::Bool(false));
                object.insert("needsInput".to_string(), serde_json::Value::Bool(false));
                object.insert("pendingInputRequestIds".to_string(), serde_json::json!([]));
                object.insert("resolvedInputRequestIds".to_string(), serde_json::json!([]));
            }
            activity_with_cursor(next, event_cursor)
        }
        _ => activity_with_cursor(activity, event_cursor),
    }
}

/// Whether this event can change the sidebar activity summary.
pub fn affects_session_activity(event: &serde_json::Value) -> bool {
    matches!(
        event.get("type").and_then(serde_json::Value::as_str),
        Some(
            "run.started"
                | "run.completed"
                | "run.failed"
                | "run.cancelled"
                | "run.blocked"
                | "permission.requested"
                | "permission.resolved"
                | "question.requested"
                | "question.resolved"
        )
    )
}

/// Apply a durable activity snapshot unless live state is newer.
pub fn session_activity_from_snapshot(
    current: Option<&serde_json::Value>,
    snapshot: &serde_json::Value,
    session_status: &str,
) -> serde_json::Value {
    let snapshot_cursor = snapshot
        .get("eventCursor")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(0);
    if let Some(current) = current {
        let newer = match current
            .get("eventCursor")
            .and_then(serde_json::Value::as_u64)
        {
            None => true,
            Some(cursor) => cursor > snapshot_cursor,
        };
        if newer {
            return current.clone();
        }
    }
    serde_json::json!({
        "running": session_status == "running" || session_status == "starting",
        "needsInput": !object_string_array(snapshot.get("pendingInputRequestIds")).is_empty(),
        "unread": current.and_then(|activity| activity.get("unread")).and_then(serde_json::Value::as_bool).unwrap_or(false),
        "failed": session_status == "failed" || session_status == "error",
        "pendingInputRequestIds": object_string_array(snapshot.get("pendingInputRequestIds")),
        "resolvedInputRequestIds": [],
        "eventCursor": snapshot_cursor,
    })
}

/// Merge durable snapshots for many sessions into the renderer activity map.
pub fn merge_session_activity_snapshots(
    current: &serde_json::Value,
    sessions: &[serde_json::Value],
) -> serde_json::Value {
    let mut next = current.clone();
    for session in sessions {
        let Some(snapshot) = session
            .get("activitySnapshot")
            .filter(|value| !value.is_null())
        else {
            continue;
        };
        let Some(id) = session.get("id").and_then(serde_json::Value::as_str) else {
            continue;
        };
        let status = session
            .get("status")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        let existing = next.get(id);
        let activity = session_activity_from_snapshot(existing, snapshot, status);
        if existing != Some(&activity) {
            if let Some(object) = next.as_object_mut() {
                object.insert(id.to_string(), activity);
            }
        }
    }
    next
}

/// Whether the tool uses one of the rich Search Tool parsers.
pub fn is_search_tool_name(name: &str) -> bool {
    matches!(name, "grep" | "find" | "web_search")
}

fn resolve_files_locale(locale: Option<&str>) -> &'static str {
    let raw = locale.unwrap_or("").trim().to_lowercase().replace('_', "-");
    if raw.starts_with("pt") {
        "pt"
    } else if raw.starts_with("zh") {
        "zh"
    } else {
        "en"
    }
}

fn fill_search_template(template: &str, vars: &[(&str, String)]) -> String {
    let mut output = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(start) = rest.find('{') {
        output.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        let Some(end) = after.find('}') else {
            output.push_str(&rest[start..]);
            return output;
        };
        let name = &after[..end];
        let valid = !name.is_empty()
            && name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_');
        if valid {
            if let Some((_, value)) = vars.iter().find(|(key, _)| *key == name) {
                output.push_str(value);
            } else {
                output.push('{');
                output.push_str(name);
                output.push('}');
            }
        } else {
            output.push('{');
            output.push_str(name);
            output.push('}');
        }
        rest = &after[end + 1..];
    }
    output.push_str(rest);
    output
}

fn files_search_text_rs(key: &str, locale: Option<&str>, vars: &[(&str, String)]) -> String {
    let locale = resolve_files_locale(locale);
    let template = match (locale, key) {
        ("pt", "search.queryIn") => "{pattern} em {path}",
        ("zh", "search.queryIn") => "{path} 中的 {pattern}",
        (_, "search.queryIn") => "{pattern} in {path}",
        ("zh", "search.line") => "第 {line} 行",
        (_, "search.line") => "L{line}",
        ("pt", "search.matches_one") => "{count} ocorrência",
        ("zh", "search.matches_one") => "{count} 处匹配",
        (_, "search.matches_one") => "{count} match",
        ("pt", "search.matches_other") => "{count} ocorrências",
        ("zh", "search.matches_other") => "{count} 处匹配",
        (_, "search.matches_other") => "{count} matches",
        ("pt", "search.dir") => "pasta",
        ("zh", "search.dir") => "目录",
        (_, "search.dir") => "dir",
        _ => key,
    };
    fill_search_template(template, vars)
}

fn js_value_text(value: Option<&serde_json::Value>) -> String {
    match value {
        None | Some(serde_json::Value::Null) => String::new(),
        Some(serde_json::Value::String(text)) => text.clone(),
        Some(serde_json::Value::Bool(value)) => value.to_string(),
        Some(serde_json::Value::Number(value)) => value.to_string(),
        Some(serde_json::Value::Array(values)) => values
            .iter()
            .map(|entry| {
                if entry.is_null() {
                    String::new()
                } else {
                    js_value_text(Some(entry))
                }
            })
            .collect::<Vec<String>>()
            .join(","),
        Some(serde_json::Value::Object(_)) => "[object Object]".to_string(),
    }
}

fn js_value_truthy(value: Option<&serde_json::Value>) -> bool {
    match value {
        None | Some(serde_json::Value::Null) => false,
        Some(serde_json::Value::Bool(value)) => *value,
        Some(serde_json::Value::Number(value)) => value.as_f64().is_some_and(|n| n != 0.0),
        Some(serde_json::Value::String(value)) => !value.is_empty(),
        Some(serde_json::Value::Array(_) | serde_json::Value::Object(_)) => true,
    }
}

/// Query label shown in mono: pattern/query plus where it ran.
pub fn search_query(name: &str, args: Option<&serde_json::Value>, locale: Option<&str>) -> String {
    if name == "web_search" {
        return js_value_text(args.and_then(|value| value.get("query")));
    }
    let pattern = js_value_text(args.and_then(|value| value.get("pattern")));
    let path = args.and_then(|value| value.get("path"));
    if js_value_truthy(path) {
        return files_search_text_rs(
            "search.queryIn",
            locale,
            &[("pattern", pattern), ("path", js_value_text(path))],
        );
    }
    let glob = args.and_then(|value| value.get("glob"));
    if name == "grep" && js_value_truthy(glob) {
        return files_search_text_rs(
            "search.queryIn",
            locale,
            &[("pattern", pattern), ("path", js_value_text(glob))],
        );
    }
    pattern
}

fn split_search_notice(output: &str) -> (String, Option<String>) {
    let trimmed = output.trim_end();
    if !trimmed.ends_with(']') {
        return (trimmed.to_string(), None);
    }
    let Some(start) = trimmed.rfind("\n\n[") else {
        return (trimmed.to_string(), None);
    };
    let notice = &trimmed[start + 3..trimmed.len() - 1];
    if notice.is_empty() || notice.contains('\n') || notice.contains('\r') {
        return (trimmed.to_string(), None);
    }
    (
        trimmed[..start].to_string(),
        Some(notice.trim().to_string()),
    )
}

fn parsed_search_json(
    results: Vec<serde_json::Value>,
    notice: Option<String>,
) -> serde_json::Value {
    let mut object = serde_json::Map::new();
    object.insert("results".to_string(), serde_json::Value::Array(results));
    if let Some(notice) = notice.filter(|value| !value.is_empty()) {
        object.insert("notice".to_string(), serde_json::Value::String(notice));
    }
    serde_json::Value::Object(object)
}

fn empty_search_output(body: &str) -> bool {
    matches!(
        body.trim(),
        "No matches found" | "No files found matching pattern"
    )
}

/// Parse PI grep output into grouped file rows.
pub fn parse_grep_output(output: &str) -> Option<serde_json::Value> {
    let (body, notice) = split_search_notice(output);
    if empty_search_output(&body) {
        return Some(parsed_search_json(Vec::new(), notice));
    }
    if body.trim().is_empty() {
        return None;
    }
    let match_re = regex::Regex::new(r"^(.+?):(\d+): ?(.*)$").ok()?;
    let context_re = regex::Regex::new(r"^(.+?)-(\d+)- ?").ok()?;
    let mut results: Vec<serde_json::Value> = Vec::new();
    for line in body.replace("\r\n", "\n").replace('\r', "\n").split('\n') {
        if line.trim().is_empty() || line.trim() == "--" {
            continue;
        }
        if let Some(captures) = match_re.captures(line) {
            let path = captures.get(1)?.as_str().to_string();
            let line_number = captures.get(2)?.as_str().parse::<u64>().ok()?;
            let text = captures.get(3).map_or("", |m| m.as_str()).to_string();
            let match_line = serde_json::json!({ "line": line_number, "text": text });
            let existing = results.iter_mut().find(|entry| {
                entry.get("path").and_then(serde_json::Value::as_str) == Some(path.as_str())
            });
            if let Some(existing) = existing {
                let matches = existing
                    .get("matches")
                    .and_then(serde_json::Value::as_u64)
                    .unwrap_or(0)
                    + 1;
                existing["matches"] = serde_json::json!(matches);
                if let Some(lines) = existing
                    .get_mut("matchLines")
                    .and_then(serde_json::Value::as_array_mut)
                {
                    lines.push(match_line);
                }
            } else {
                results.push(serde_json::json!({
                    "kind": "file",
                    "path": path,
                    "matches": 1,
                    "line": line_number,
                    "matchLines": [match_line],
                }));
            }
            continue;
        }
        if context_re.is_match(line) {
            continue;
        }
        return None;
    }
    if results.is_empty() {
        return None;
    }
    Some(parsed_search_json(results, notice))
}

/// Parse PI find output: one relative path per line.
pub fn parse_find_output(output: &str) -> Option<serde_json::Value> {
    let (body, notice) = split_search_notice(output);
    if empty_search_output(&body) {
        return Some(parsed_search_json(Vec::new(), notice));
    }
    let prose_re = regex::Regex::new(r"^[A-Za-z]+: ").ok()?;
    let normalized_body = body.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = normalized_body
        .split('\n')
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    if lines.is_empty() {
        return None;
    }
    if lines.iter().any(|line| prose_re.is_match(line)) {
        return None;
    }
    let results = lines
        .into_iter()
        .map(|path| serde_json::json!({ "kind": "file", "path": path }))
        .collect();
    Some(parsed_search_json(results, notice))
}

fn host_of_url(url: &str) -> Option<String> {
    let parsed = url::Url::parse(url).ok()?;
    let raw_host = parsed.host_str()?;
    let host = raw_host.strip_prefix("www.").unwrap_or(raw_host);
    if host.is_empty() {
        None
    } else {
        Some(host.to_string())
    }
}

fn web_result_json(title: &str, url: &str) -> Option<serde_json::Value> {
    let source = host_of_url(url)?;
    let title = if title.trim().is_empty() {
        url.to_string()
    } else {
        title.trim().to_string()
    };
    Some(serde_json::json!({
        "kind": "web",
        "title": title,
        "url": url,
        "source": source,
    }))
}

fn unique_web_results(results: Vec<serde_json::Value>) -> Vec<serde_json::Value> {
    let mut seen = std::collections::HashSet::new();
    results
        .into_iter()
        .filter(|result| {
            seen.insert(
                result
                    .get("url")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("")
                    .to_string(),
            )
        })
        .collect()
}

/// Parse provider text emitted by `web_search`.
pub fn parse_web_search_output(output: &str) -> Option<serde_json::Value> {
    let text = output.trim();
    if text.is_empty() {
        return None;
    }

    if text.starts_with('{') || text.starts_with('[') {
        if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(text) {
            let list = if parsed.is_array() {
                parsed.as_array()
            } else {
                parsed.get("results").and_then(serde_json::Value::as_array)
            };
            if let Some(list) = list {
                let results: Vec<serde_json::Value> = list
                    .iter()
                    .filter_map(|item| {
                        let url = item.get("url").and_then(serde_json::Value::as_str)?;
                        let title = item
                            .get("title")
                            .and_then(serde_json::Value::as_str)
                            .unwrap_or("");
                        web_result_json(title, url)
                    })
                    .collect();
                if !results.is_empty() {
                    return Some(parsed_search_json(unique_web_results(results), None));
                }
            }
        }
    }

    let title_re = regex::Regex::new(r"(?i)^Title:\s*(.*)$").ok()?;
    let url_re = regex::Regex::new(r"(?i)^URL:\s*(\S+)").ok()?;
    let mut results = Vec::new();
    let mut pending_title: Option<String> = None;
    for raw in text.replace("\r\n", "\n").replace('\r', "\n").split('\n') {
        let line = raw.trim();
        if let Some(captures) = title_re.captures(line) {
            pending_title = Some(captures.get(1).map_or("", |m| m.as_str()).to_string());
            continue;
        }
        if let (Some(captures), Some(title)) = (url_re.captures(line), pending_title.take()) {
            if let Some(result) = web_result_json(&title, captures.get(1)?.as_str()) {
                results.push(result);
            }
        }
    }
    if !results.is_empty() {
        return Some(parsed_search_json(unique_web_results(results), None));
    }

    let markdown_re =
        regex::Regex::new(r"(?m)^\s*(?:[-*]|\d+\.)?\s*\[([^\]]+)\]\((https?://[^)\s]+)\)").ok()?;
    for captures in markdown_re.captures_iter(text) {
        if let (Some(title), Some(url)) = (captures.get(1), captures.get(2)) {
            if let Some(result) = web_result_json(title.as_str(), url.as_str()) {
                results.push(result);
            }
        }
    }
    if results.is_empty() {
        None
    } else {
        Some(parsed_search_json(unique_web_results(results), None))
    }
}

/// Dispatch to the parser for grep/find/web_search output.
pub fn parse_search_output(name: &str, output: &str) -> Option<serde_json::Value> {
    match name {
        "grep" => parse_grep_output(output),
        "find" => parse_find_output(output),
        "web_search" => parse_web_search_output(output),
        _ => None,
    }
}

pub fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

fn utf16_slice(text: &str, start: usize, end: usize) -> String {
    String::from_utf16_lossy(
        &text.encode_utf16().collect::<Vec<u16>>()
            [start.min(utf16_len(text))..end.min(utf16_len(text))],
    )
}

/// Truncate a path in the middle so the filename stays visible.
pub fn middle_truncate_path(path: &str, max: usize) -> String {
    if utf16_len(path) <= max {
        return path.to_string();
    }
    let without_trailing = path.trim_end_matches('/');
    let slash = without_trailing.rfind('/');
    let (dir, name) = if let Some(slash) = slash {
        (&path[..slash + 1], &path[slash + 1..])
    } else {
        ("", path)
    };
    let budget = max as isize - utf16_len(name) as isize - 1;
    if budget < 2 || dir.is_empty() {
        let mut result = "…".to_string();
        result.push_str(&utf16_slice(
            path,
            utf16_len(path).saturating_sub(max - 1),
            utf16_len(path),
        ));
        return result;
    }
    let budget = budget as usize;
    let head = budget.div_ceil(2);
    let tail = budget - head;
    let mut result = utf16_slice(dir, 0, head);
    result.push('…');
    if tail > 0 {
        result.push_str(&utf16_slice(
            dir,
            utf16_len(dir).saturating_sub(tail),
            utf16_len(dir),
        ));
    }
    result.push_str(name);
    result
}

/// Right-hand column for a file row: line, localized match count, or dir.
pub fn file_result_meta(result: &serde_json::Value, locale: Option<&str>) -> String {
    let Some(matches) = result.get("matches").and_then(serde_json::Value::as_u64) else {
        if result
            .get("path")
            .and_then(serde_json::Value::as_str)
            .is_some_and(|path| path.ends_with('/'))
        {
            return files_search_text_rs("search.dir", locale, &[]);
        }
        return String::new();
    };
    if matches == 1 {
        if let Some(line) = result.get("line").and_then(serde_json::Value::as_u64) {
            return files_search_text_rs("search.line", locale, &[("line", line.to_string())]);
        }
    }
    let key = if matches == 1 {
        "search.matches_one"
    } else {
        "search.matches_other"
    };
    files_search_text_rs(key, locale, &[("count", matches.to_string())])
}

/// Compact L9 / L9-17 label from a 1-based inclusive line range.
pub fn format_file_line_range(range: Option<&serde_json::Value>) -> Option<String> {
    let from = range?.get("fromLine").and_then(serde_json::Value::as_u64)?;
    let to = range
        .and_then(|value| value.get("toLine"))
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(from);
    if from == to {
        Some(format!("L{from}"))
    } else {
        Some(format!("L{from}-{to}"))
    }
}

fn chip_basename(path: &str) -> String {
    path.split(['\\', '/'])
        .filter(|part| !part.is_empty())
        .last()
        .unwrap_or(path)
        .to_string()
}

fn insert_if_some(
    object: &mut serde_json::Map<String, serde_json::Value>,
    key: &str,
    value: Option<serde_json::Value>,
) {
    if let Some(value) = value {
        object.insert(key.to_string(), value);
    }
}

fn chip_object(kind: &str, label: String) -> serde_json::Map<String, serde_json::Value> {
    serde_json::Map::from_iter([
        ("kind".to_string(), serde_json::json!(kind)),
        ("label".to_string(), serde_json::Value::String(label)),
    ])
}

fn finish_chip(object: serde_json::Map<String, serde_json::Value>) -> Option<serde_json::Value> {
    Some(serde_json::Value::Object(object))
}

/// Display-only chip for a sent user message or optimistic preview.
pub fn context_chip_for(item: &serde_json::Value) -> Option<serde_json::Value> {
    let item_type = item.get("type").and_then(serde_json::Value::as_str)?;
    match item_type {
        "file" => {
            let mut chip = chip_object(
                "file",
                chip_basename(
                    item.get("path")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or(""),
                ),
            );
            insert_if_some(
                &mut chip,
                "detail",
                format_file_line_range(item.get("range")).map(serde_json::Value::String),
            );
            finish_chip(chip)
        }
        "folder" => finish_chip(chip_object(
            "folder",
            format!(
                "{}/",
                chip_basename(
                    item.get("path")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("")
                )
            ),
        )),
        "doc" => finish_chip(chip_object(
            "doc",
            item.get("title")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("")
                .to_string(),
        )),
        "terminal" => {
            let id = item
                .get("terminalId")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            finish_chip(chip_object(
                "terminal",
                format!("terminal:{}", id.chars().take(6).collect::<String>()),
            ))
        }
        "browser" => finish_chip(chip_object("browser", "browser".to_string())),
        "git-diff" => finish_chip(chip_object(
            "git-diff",
            if item.get("mode").and_then(serde_json::Value::as_str) == Some("branch") {
                "Branch".to_string()
            } else {
                "working diff".to_string()
            },
        )),
        "past-chat" => finish_chip(chip_object(
            "past-chat",
            item.get("title")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("")
                .to_string(),
        )),
        "project-summary" => finish_chip(chip_object(
            "project-summary",
            "project summary".to_string(),
        )),
        "recent-changes" => {
            finish_chip(chip_object("recent-changes", "recent changes".to_string()))
        }
        "rules" => finish_chip(chip_object("rules", "project rules".to_string())),
        "search" => finish_chip(chip_object(
            "search",
            format!(
                "search:{}",
                item.get("query")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("")
            ),
        )),
        "design-element" => {
            let element = item.get("element")?;
            let label = element
                .get("label")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            let text = element
                .get("text")
                .and_then(serde_json::Value::as_str)
                .filter(|value| !value.is_empty())
                .map(|value| {
                    if value.chars().count() > 24 {
                        format!(" \"{}…\"", value.chars().take(23).collect::<String>())
                    } else {
                        format!(" \"{value}\"")
                    }
                })
                .unwrap_or_default();
            let detail = element
                .get("source")
                .and_then(|source| {
                    Some(format!(
                        "{}:{}",
                        source.get("file").and_then(serde_json::Value::as_str)?,
                        source.get("line").and_then(serde_json::Value::as_u64)?
                    ))
                })
                .or_else(|| {
                    element
                        .get("domPath")
                        .and_then(serde_json::Value::as_str)
                        .map(str::to_string)
                });
            let mut chip = chip_object("design-element", format!("{label}{text}"));
            insert_if_some(&mut chip, "detail", detail.map(serde_json::Value::String));
            insert_if_some(
                &mut chip,
                "color",
                element
                    .get("color")
                    .and_then(serde_json::Value::as_str)
                    .map(|value| serde_json::Value::String(value.to_string())),
            );
            finish_chip(chip)
        }
        "design-annotation" => {
            let annotation = item.get("annotation")?;
            let width = annotation
                .get("rect")
                .and_then(|rect| rect.get("width"))
                .and_then(serde_json::Value::as_f64)
                .unwrap_or(0.0)
                .round() as u64;
            let height = annotation
                .get("rect")
                .and_then(|rect| rect.get("height"))
                .and_then(serde_json::Value::as_f64)
                .unwrap_or(0.0)
                .round() as u64;
            let mut chip = chip_object(
                "design-annotation",
                annotation
                    .get("label")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("")
                    .to_string(),
            );
            chip.insert(
                "detail".to_string(),
                serde_json::json!(format!("{width}×{height}")),
            );
            insert_if_some(
                &mut chip,
                "color",
                annotation
                    .get("color")
                    .and_then(serde_json::Value::as_str)
                    .map(|value| serde_json::Value::String(value.to_string())),
            );
            finish_chip(chip)
        }
        "excerpt" => {
            let mut chip = chip_object(
                "excerpt",
                chip_basename(
                    item.get("path")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or(""),
                ),
            );
            insert_if_some(
                &mut chip,
                "detail",
                item.get("locator")
                    .and_then(serde_json::Value::as_str)
                    .map(|value| serde_json::Value::String(value.to_string())),
            );
            finish_chip(chip)
        }
        _ => None,
    }
}

/// Build display chips, dropping unknown/removed context kinds instead of holes.
pub fn build_context_chips(items: &[serde_json::Value]) -> Vec<serde_json::Value> {
    items.iter().filter_map(context_chip_for).collect()
}

fn regex_replace_all(pattern: &str, text: &str, replacement: &str) -> String {
    regex::Regex::new(pattern)
        .map(|re| re.replace_all(text, replacement).to_string())
        .unwrap_or_else(|_| text.to_string())
}

/// Plain-text rail preview for a message, bounded by Unicode code points.
pub fn message_preview(content: &str, max_length: usize) -> String {
    let mut text = regex_replace_all(r"\[([^\]]+)\]\([^)]+\)", content, "$1");
    text = regex_replace_all(r"(?m)^#{1,6}\s+", &text, "");
    text = regex_replace_all(r"(?m)^\s*[-*+]\s+", &text, "");
    text = regex_replace_all(r"(?m)^>\s?", &text, "");
    text = regex_replace_all(r"[*_~`]+", &text, "");
    text = regex_replace_all(r"\s+", &text, " ");
    let text = text.trim();
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max_length {
        return text.to_string();
    }
    if max_length <= 3 {
        return chars[..max_length].iter().collect();
    }
    let mut output: String = chars[..max_length - 3].iter().collect();
    output.push_str("...");
    output
}

fn json_f64_copy(
    target: &mut serde_json::Map<String, serde_json::Value>,
    key: &str,
    value: Option<&serde_json::Value>,
) {
    if let Some(value) = value.filter(|entry| entry.is_number()) {
        target.insert(key.to_string(), value.clone());
    }
}

/// User/assistant entries shown in the conversation rail.
pub fn extract_rail_entries(blocks: &[serde_json::Value]) -> Vec<serde_json::Value> {
    let mut seen: std::collections::HashMap<String, u64> = std::collections::HashMap::new();
    let keys: Vec<String> = blocks
        .iter()
        .map(|block| {
            let id = block
                .get("id")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            let n = seen.get(id).copied().unwrap_or(0) + 1;
            seen.insert(id.to_string(), n);
            if n == 1 {
                id.to_string()
            } else {
                format!("{id}#{n}")
            }
        })
        .collect();
    let mut entries: Vec<serde_json::Value> = Vec::new();
    let mut assistant_texts: Vec<String> = Vec::new();
    let mut current_entry: Option<usize> = None;

    for (index, block) in blocks.iter().enumerate() {
        if block.get("type").and_then(serde_json::Value::as_str) != Some("message") {
            continue;
        }
        let content = block
            .get("content")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        if content.trim().is_empty() {
            continue;
        }
        match block.get("role").and_then(serde_json::Value::as_str) {
            Some("user") => {
                let mut object = serde_json::Map::new();
                object.insert(
                    "key".to_string(),
                    serde_json::Value::String(keys.get(index).cloned().unwrap_or_else(|| {
                        format!(
                            "{}:{index}",
                            block
                                .get("id")
                                .and_then(serde_json::Value::as_str)
                                .unwrap_or("")
                        )
                    })),
                );
                object.insert(
                    "userPreview".to_string(),
                    serde_json::Value::String(message_preview(content, 80)),
                );
                json_f64_copy(&mut object, "userCreatedAt", block.get("createdAt"));
                entries.push(serde_json::Value::Object(object));
                assistant_texts.push(String::new());
                current_entry = Some(entries.len() - 1);
            }
            Some("assistant") => {
                let Some(entry_index) = current_entry else {
                    continue;
                };
                if block
                    .get("streaming")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false)
                {
                    continue;
                }
                let combined = if assistant_texts[entry_index].is_empty() {
                    content.to_string()
                } else {
                    format!("{}\n\n{}", assistant_texts[entry_index], content)
                };
                assistant_texts[entry_index] = combined.clone();
                if let Some(object) = entries[entry_index].as_object_mut() {
                    object.insert(
                        "assistantPreview".to_string(),
                        serde_json::Value::String(message_preview(&combined, 80)),
                    );
                    json_f64_copy(object, "assistantCreatedAt", block.get("createdAt"));
                }
            }
            _ => {}
        }
    }
    entries
}

/// Pixel clamp for the rail track height.
pub fn rail_track_height(entry_count: u64, tick_pitch: u64) -> String {
    format!("min(100%, {}px)", entry_count.saturating_mul(tick_pitch))
}

/// Rail entry hit-test from a pointer client Y.
pub fn rail_entry_index_at_client_y(
    client_y: f64,
    track_top: f64,
    track_height: f64,
    entry_count: u64,
) -> Option<u64> {
    if entry_count == 0
        || track_height <= 0.0
        || !client_y.is_finite()
        || !track_top.is_finite()
        || !track_height.is_finite()
    {
        return None;
    }
    let offset = client_y - track_top;
    if offset < 0.0 || offset > track_height {
        return None;
    }
    Some((entry_count - 1).min(((offset / track_height) * entry_count as f64).floor() as u64))
}

/// Vertically clamp the rail preview beside its anchor.
pub fn preview_top_for_anchor(
    anchor_y: f64,
    preview_height: f64,
    viewport_height: f64,
    collision_padding: f64,
) -> f64 {
    let preferred_top = anchor_y - preview_height / 2.0;
    let max_top = collision_padding.max(viewport_height - preview_height - collision_padding);
    preferred_top.max(collision_padding).min(max_top)
}

/// Horizontally clamp the rail preview beside the rail.
pub fn preview_left_for_rail(
    rail_right: f64,
    preview_width: f64,
    viewport_width: f64,
    side_offset: f64,
    collision_padding: f64,
) -> f64 {
    let preferred_left = rail_right + side_offset;
    let max_left = collision_padding.max(viewport_width - preview_width - collision_padding);
    preferred_left.min(max_left)
}

pub fn block_render_keys(blocks: &[serde_json::Value]) -> Vec<String> {
    let mut seen = std::collections::HashMap::<String, u64>::new();
    blocks
        .iter()
        .map(|block| {
            let id = block.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let n = seen.get(id).copied().unwrap_or(0) + 1;
            seen.insert(id.to_string(), n);
            if n == 1 {
                id.to_string()
            } else {
                format!("{id}#{n}")
            }
        })
        .collect()
}

fn timeline_block_type(block: &serde_json::Value) -> &str {
    block.get("type").and_then(|v| v.as_str()).unwrap_or("")
}

fn timeline_block_id(block: &serde_json::Value) -> &str {
    block.get("id").and_then(|v| v.as_str()).unwrap_or("")
}

pub fn segment_turns(blocks: &[serde_json::Value], keys: &[String]) -> Vec<serde_json::Value> {
    let mut turns: Vec<serde_json::Value> = Vec::new();
    for (index, block) in blocks.iter().enumerate() {
        let key = keys
            .get(index)
            .cloned()
            .unwrap_or_else(|| timeline_block_id(block).to_string());
        if turns.is_empty()
            || (timeline_block_type(block) == "message"
                && block.get("role").and_then(|v| v.as_str()) == Some("user"))
        {
            turns.push(serde_json::json!({ "key": key, "blocks": [] }));
        }
        if let Some(turn) = turns.last_mut() {
            if let Some(turn_blocks) = turn.get_mut("blocks").and_then(|v| v.as_array_mut()) {
                turn_blocks.push(serde_json::json!({ "block": block, "key": key }));
            }
        }
    }
    turns
}

fn is_work_anchor(block: &serde_json::Value) -> bool {
    matches!(
        timeline_block_type(block),
        "tool" | "thought" | "todos" | "subagent" | "notice"
    ) || (timeline_block_type(block) == "compaction"
        && block.get("reason").and_then(|v| v.as_str()) != Some("manual"))
}

fn is_work_activity(block: &serde_json::Value) -> bool {
    matches!(
        timeline_block_type(block),
        "tool" | "thought" | "todos" | "subagent" | "compaction"
    )
}

fn tool_groups_in_timeline(name: &str) -> bool {
    !matches!(name, "plan_write" | "ask_user" | "propose_automation")
}

fn is_grouped_work_activity(block: &serde_json::Value) -> bool {
    match timeline_block_type(block) {
        "tool" => tool_groups_in_timeline(block.get("name").and_then(|v| v.as_str()).unwrap_or("")),
        "thought" | "compaction" => true,
        _ => false,
    }
}

pub fn group_work_items(items: &[serde_json::Value]) -> Vec<serde_json::Value> {
    let mut result: Vec<serde_json::Value> = Vec::new();
    for item in items {
        if !is_grouped_work_activity(item) {
            result.push(item.clone());
            continue;
        }
        if let Some(current) = result.last_mut() {
            if timeline_block_type(current) == "work-activity-group" {
                if let Some(group_items) = current.get_mut("items").and_then(|v| v.as_array_mut()) {
                    group_items.push(item.clone());
                    continue;
                }
            }
        }
        result.push(serde_json::json!({
            "id": format!("work-activity:{}", timeline_block_id(item)),
            "type": "work-activity-group",
            "items": [item]
        }));
    }
    result
}

pub fn group_turn_work(blocks: &[serde_json::Value]) -> Vec<serde_json::Value> {
    let mut result = Vec::new();
    let mut index = 0usize;

    while index < blocks.len() {
        let block = &blocks[index];
        if timeline_block_type(block) != "run" {
            result.push(block.clone());
            index += 1;
            continue;
        }

        let run = block.clone();
        index += 1;
        let mut turn_content = Vec::new();
        while index < blocks.len() {
            let next = &blocks[index];
            if timeline_block_type(next) == "run" {
                break;
            }
            let status = run.get("status").and_then(|v| v.as_str()).unwrap_or("");
            if timeline_block_type(next) == "message"
                && next.get("role").and_then(|v| v.as_str()) == Some("user")
                && status != "running"
                && status != "blocked"
            {
                break;
            }
            turn_content.push(next.clone());
            index += 1;
        }

        let status = run.get("status").and_then(|v| v.as_str()).unwrap_or("");
        let active = status == "running" || status == "blocked";
        let mut last_work: i64 = -1;
        for (j, candidate) in turn_content.iter().enumerate() {
            if is_work_anchor(candidate) {
                last_work = j as i64;
            }
        }

        let mut items = Vec::new();
        let mut after = Vec::new();
        for (j, entry) in turn_content.iter().enumerate() {
            if timeline_block_type(entry) == "compaction"
                && entry.get("reason").and_then(|v| v.as_str()) == Some("manual")
            {
                after.push(entry.clone());
                continue;
            }

            if timeline_block_type(entry) == "message"
                && entry.get("role").and_then(|v| v.as_str()) == Some("assistant")
            {
                if entry
                    .get("content")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .is_empty()
                {
                    continue;
                }
                if active || (j as i64) <= last_work {
                    items.push(entry.clone());
                } else {
                    after.push(entry.clone());
                }
                continue;
            }

            if timeline_block_type(entry) == "message"
                && entry.get("role").and_then(|v| v.as_str()) == Some("user")
            {
                items.push(entry.clone());
                continue;
            }

            if is_work_activity(entry)
                || timeline_block_type(entry) == "notice"
                || timeline_block_type(entry) == "message"
            {
                items.push(entry.clone());
            } else {
                after.push(entry.clone());
            }
        }

        if !items.is_empty() || active {
            let run_id = run.get("runId").and_then(|v| v.as_str()).unwrap_or("");
            result.push(serde_json::json!({
                "id": format!("work-fold:{run_id}"),
                "type": "work-fold",
                "run": run,
                "items": group_work_items(&items)
            }));
        }
        result.extend(after);
    }

    result
}

pub fn visible_timeline_blocks(blocks: &[serde_json::Value]) -> Vec<serde_json::Value> {
    blocks
        .iter()
        .filter(|block| match timeline_block_type(block) {
            "thought" => !block
                .get("text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .is_empty(),
            "message" => !block
                .get("content")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .is_empty(),
            _ => true,
        })
        .cloned()
        .collect()
}

pub const MODUS_MODEL_PREFIX: &str = "modus/";
const MODUS_PROVIDER_ID: &str = "modus";

pub fn is_modus_model_id(id: Option<&str>) -> bool {
    id.is_some_and(|value| value.starts_with(MODUS_MODEL_PREFIX))
}

fn model_str<'a>(model: &'a serde_json::Value, key: &str) -> Option<&'a str> {
    model.get(key).and_then(|value| value.as_str())
}

pub fn is_modus_model(model: &serde_json::Value) -> bool {
    match model_str(model, "provider") {
        Some(provider) if !provider.is_empty() => provider == MODUS_PROVIDER_ID,
        _ => is_modus_model_id(model_str(model, "id")),
    }
}

pub fn is_hidden_picker_model(model: &serde_json::Value) -> bool {
    is_modus_model(model)
}

pub fn selectable_models(models: &[serde_json::Value]) -> Vec<serde_json::Value> {
    models
        .iter()
        .filter(|model| !is_hidden_picker_model(model))
        .cloned()
        .collect()
}

fn provider_id_of(model: &serde_json::Value) -> String {
    if let Some(provider) = model_str(model, "provider") {
        if !provider.is_empty() {
            return provider.to_string();
        }
    }
    let id = model_str(model, "id").unwrap_or("");
    match id.find('/') {
        Some(slash) if slash > 0 => id[..slash].to_string(),
        _ => id.to_string(),
    }
}

pub fn build_model_picker_groups(
    models: &[serde_json::Value],
    saved_model_id: Option<&str>,
) -> serde_json::Value {
    let visible = selectable_models(models);
    let mut groups = Vec::<serde_json::Value>::new();
    for model in &visible {
        let provider_id = provider_id_of(model);
        let position = groups.iter().position(|group| {
            group.get("providerId").and_then(|v| v.as_str()) == Some(provider_id.as_str())
        });
        let index = match position {
            Some(index) => index,
            None => {
                let label = model_str(model, "providerName")
                    .filter(|value| !value.is_empty())
                    .unwrap_or(provider_id.as_str());
                groups.push(serde_json::json!({
                    "providerId": provider_id,
                    "label": label,
                    "models": []
                }));
                groups.len() - 1
            }
        };
        if let Some(group_models) = groups[index]
            .get_mut("models")
            .and_then(|v| v.as_array_mut())
        {
            group_models.push(model.clone());
        }
    }
    groups.sort_by(|a, b| {
        let a_label = a.get("label").and_then(|v| v.as_str()).unwrap_or("");
        let b_label = b.get("label").and_then(|v| v.as_str()).unwrap_or("");
        a_label.cmp(b_label).then_with(|| {
            a.get("providerId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .cmp(b.get("providerId").and_then(|v| v.as_str()).unwrap_or(""))
        })
    });

    let mut loose = Vec::new();
    if let Some(saved_id) = saved_model_id.filter(|value| !value.is_empty()) {
        if !visible
            .iter()
            .any(|model| model_str(model, "id") == Some(saved_id))
        {
            let known_name = models
                .iter()
                .find(|model| model_str(model, "id") == Some(saved_id))
                .and_then(|model| model_str(model, "name"))
                .unwrap_or(saved_id);
            loose.push(serde_json::json!({
                "id": saved_id,
                "label": format!("{known_name} (unavailable)")
            }));
        }
    }
    serde_json::json!({ "loose": loose, "groups": groups })
}

fn json_arg_string(args: Option<&serde_json::Value>, key: &str) -> String {
    args.and_then(|value| value.get(key))
        .map(|value| match value {
            serde_json::Value::String(text) => text.clone(),
            serde_json::Value::Null => String::new(),
            other => other.to_string(),
        })
        .unwrap_or_default()
}

fn terminal_primary_arg_is_command(name: &str) -> bool {
    matches!(name, "bash" | "terminal_run")
}

fn terminal_output_is_framed(name: &str) -> bool {
    matches!(name, "terminal_run" | "terminal_read")
}

pub fn terminal_command(name: &str, args: Option<&serde_json::Value>) -> Option<String> {
    if terminal_primary_arg_is_command(name) {
        let command = json_arg_string(args, "command").trim().to_string();
        return if command.is_empty() {
            None
        } else {
            Some(command)
        };
    }
    let id = json_arg_string(args, "terminal_id").trim().to_string();
    if id.is_empty() {
        None
    } else {
        Some(format!("terminal {id}"))
    }
}

fn extract_terminal_status(line: &str) -> Option<String> {
    let inner = line
        .strip_prefix('[')
        .unwrap_or(line)
        .strip_suffix(']')
        .unwrap_or(line.strip_prefix('[').unwrap_or(line));
    if let Some(dash) = inner.split(" — ").nth(1) {
        return dash
            .split(';')
            .next()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
    }
    let parts: Vec<&str> = inner.split(" · ").collect();
    if parts.len() >= 2 {
        let value = parts[1].trim();
        if !value.is_empty() {
            return Some(value.to_string());
        }
    }
    None
}

pub fn parse_terminal_output(
    name: &str,
    args: Option<&serde_json::Value>,
    output: &str,
) -> serde_json::Value {
    let fallback_command = terminal_command(name, args);
    let truncated = output.contains("[earlier output truncated]");
    let re = regex::Regex::new(r"\n?\[earlier output truncated\]").unwrap();
    let cleaned = re.replace_all(output, "").to_string();

    if !terminal_output_is_framed(name) {
        let mut result = serde_json::Map::new();
        if let Some(command) = fallback_command {
            result.insert("command".to_string(), serde_json::Value::String(command));
        }
        result.insert(
            "body".to_string(),
            serde_json::Value::String(cleaned.trim_end().to_string()),
        );
        result.insert("truncated".to_string(), serde_json::Value::Bool(truncated));
        return serde_json::Value::Object(result);
    }

    let lines: Vec<&str> = cleaned.split('\n').collect();
    let mut command = fallback_command;
    let mut status = None;
    let mut body_start = 0usize;

    if lines.first().is_some_and(|line| line.starts_with("$ ")) {
        command = Some(lines[0][2..].trim().to_string());
        body_start = 1;
    }

    if let Some(status_line) = lines.get(body_start) {
        if status_line.starts_with('[') && status_line.to_lowercase().contains("terminal") {
            status = extract_terminal_status(status_line);
            body_start += 1;
            if lines.get(body_start) == Some(&"") {
                body_start += 1;
            }
        }
    }

    let body = lines[body_start.min(lines.len())..]
        .join("\n")
        .trim()
        .to_string();
    let mut result = serde_json::Map::new();
    if let Some(command) = command.filter(|value| !value.is_empty()) {
        result.insert("command".to_string(), serde_json::Value::String(command));
    }
    if let Some(status) = status.filter(|value| !value.is_empty()) {
        result.insert("status".to_string(), serde_json::Value::String(status));
    }
    result.insert(
        "body".to_string(),
        serde_json::Value::String(if body == "(no new output)" {
            String::new()
        } else {
            body
        }),
    );
    result.insert("truncated".to_string(), serde_json::Value::Bool(truncated));
    serde_json::Value::Object(result)
}

pub fn detect_todo_changes(
    previous: &[serde_json::Value],
    next: &[serde_json::Value],
) -> Vec<serde_json::Value> {
    let mut before = std::collections::HashMap::new();
    for todo in previous {
        if let (Some(id), Some(status)) = (
            todo.get("id").and_then(|v| v.as_str()),
            todo.get("status").and_then(|v| v.as_str()),
        ) {
            before.insert(id.to_string(), status.to_string());
        }
    }
    let mut changes = Vec::new();
    for todo in next {
        let Some(id) = todo.get("id").and_then(|v| v.as_str()) else {
            continue;
        };
        let Some(status) = todo.get("status").and_then(|v| v.as_str()) else {
            continue;
        };
        let old_status = before.get(id);
        if old_status != Some(&status.to_string()) {
            let mut change = serde_json::Map::new();
            change.insert("id".to_string(), serde_json::Value::String(id.to_string()));
            change.insert(
                "newStatus".to_string(),
                serde_json::Value::String(status.to_string()),
            );
            if let Some(old_status) = old_status {
                change.insert(
                    "oldStatus".to_string(),
                    serde_json::Value::String(old_status.clone()),
                );
            }
            changes.push(serde_json::Value::Object(change));
        }
    }
    changes
}

pub fn clamp_percent(value: Option<f64>) -> f64 {
    match value {
        Some(value) if value.is_finite() => value.clamp(0.0, 100.0),
        _ => 0.0,
    }
}

pub fn context_usage_percent(usage: Option<&serde_json::Value>) -> Option<f64> {
    let usage = usage?;
    if let Some(percent) = usage.get("percent").and_then(|v| v.as_f64()) {
        if percent.is_finite() {
            return Some(clamp_percent(Some(percent)));
        }
    }
    let tokens = usage.get("tokens").and_then(|v| v.as_f64());
    let window = usage.get("contextWindow").and_then(|v| v.as_f64());
    if let (Some(tokens), Some(window)) = (tokens, window) {
        if tokens.is_finite() && window > 0.0 {
            return Some(clamp_percent(Some(tokens / window * 100.0)));
        }
    }
    None
}

pub fn format_usage_percent(value: Option<f64>) -> String {
    match value {
        Some(value) if value.is_finite() => format!("{}%", value.round() as i64),
        _ => "—".to_string(),
    }
}

pub fn language_for_path(path: Option<&str>) -> Option<&'static str> {
    let ext = path?.rsplit('.').next()?.to_ascii_lowercase();
    match ext.as_str() {
        "ts" | "mts" | "cts" => Some("typescript"),
        "tsx" => Some("tsx"),
        "js" | "mjs" | "cjs" => Some("javascript"),
        "jsx" => Some("jsx"),
        "json" => Some("json"),
        "jsonc" => Some("jsonc"),
        "html" | "htm" => Some("html"),
        "vue" => Some("vue"),
        "svelte" => Some("svelte"),
        "css" => Some("css"),
        "scss" => Some("scss"),
        "less" => Some("less"),
        "md" | "mdx" => Some("markdown"),
        "py" => Some("python"),
        "rs" => Some("rust"),
        "go" => Some("go"),
        "java" => Some("java"),
        "kt" => Some("kotlin"),
        "c" | "h" => Some("c"),
        "cpp" | "hpp" => Some("cpp"),
        "cs" => Some("csharp"),
        "rb" => Some("ruby"),
        "php" => Some("php"),
        "sh" | "bash" | "zsh" => Some("shellscript"),
        "yml" | "yaml" => Some("yaml"),
        "toml" => Some("toml"),
        "sql" => Some("sql"),
        "xml" => Some("xml"),
        "swift" => Some("swift"),
        _ => None,
    }
}

pub fn format_run_elapsed(end: f64, start: f64) -> String {
    let seconds = ((end - start) / 1000.0).round().max(0.0) as u64;
    if seconds < 60 {
        return format!("{seconds}s");
    }
    let minutes = seconds / 60;
    let rest = seconds % 60;
    if rest == 0 {
        format!("{minutes}m")
    } else {
        format!("{minutes}m {rest}s")
    }
}

pub fn format_work_status_elapsed(seconds: f64) -> String {
    let tenths = (seconds.max(0.0) * 10.0).round() as u64;
    if tenths < 600 {
        return format!("{:.1}s", tenths as f64 / 10.0);
    }
    let minutes = tenths / 600;
    let rest = (tenths - minutes * 600) as f64 / 10.0;
    format!("{minutes}m {:04.1}s", rest)
}

fn normalize_to_lf(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}

fn diff_text_lines(content: &str) -> Vec<String> {
    let normalized = normalize_to_lf(content);
    if normalized.is_empty() {
        return Vec::new();
    }
    let mut lines = normalized
        .split('\n')
        .map(str::to_string)
        .collect::<Vec<_>>();
    if lines.last().is_some_and(|line| line.is_empty()) {
        lines.pop();
    }
    lines
}

fn diff_json_line(
    kind: &str,
    old_line: Option<usize>,
    new_line: Option<usize>,
    text: &str,
) -> serde_json::Value {
    let mut line = serde_json::Map::new();
    line.insert(
        "kind".to_string(),
        serde_json::Value::String(kind.to_string()),
    );
    if let Some(new_line) = new_line {
        line.insert("newLine".to_string(), serde_json::json!(new_line));
    }
    if let Some(old_line) = old_line {
        line.insert("oldLine".to_string(), serde_json::json!(old_line));
    }
    line.insert(
        "text".to_string(),
        serde_json::Value::String(text.to_string()),
    );
    serde_json::Value::Object(line)
}

fn diff_cap_lines(
    lines: Vec<serde_json::Value>,
    max_lines: usize,
) -> (Vec<serde_json::Value>, bool, usize) {
    if lines.len() <= max_lines {
        return (lines, false, 0);
    }
    let hidden = lines.len() - max_lines;
    (lines.into_iter().take(max_lines).collect(), true, hidden)
}

fn diff_options(options: Option<&serde_json::Value>) -> (usize, usize) {
    let context = options
        .and_then(|value| value.get("context"))
        .and_then(serde_json::Value::as_u64)
        .map(|value| value as usize)
        .unwrap_or(3);
    let max_lines = options
        .and_then(|value| value.get("maxLines"))
        .and_then(serde_json::Value::as_u64)
        .map(|value| value as usize)
        .unwrap_or(600);
    (context, max_lines)
}

fn append_patch_hunks(
    lines: &mut Vec<serde_json::Value>,
    counts: &mut (usize, usize),
    old_text: &str,
    new_text: &str,
    context: usize,
) {
    let old_normalized = normalize_to_lf(old_text);
    let new_normalized = normalize_to_lf(new_text);
    let diff = similar::TextDiff::from_lines(old_normalized.as_str(), new_normalized.as_str());
    for (hunk_index, group) in diff.grouped_ops(context).iter().enumerate() {
        if hunk_index > 0 {
            lines.push(diff_json_line("gap", None, None, "⋯"));
        }
        for op in group {
            for change in diff.iter_changes(op) {
                let value = change.value();
                let text = value.strip_suffix('\n').unwrap_or(value);
                match change.tag() {
                    similar::ChangeTag::Equal => lines.push(diff_json_line(
                        "context",
                        change.old_index().map(|index| index + 1),
                        change.new_index().map(|index| index + 1),
                        text,
                    )),
                    similar::ChangeTag::Insert => {
                        lines.push(diff_json_line(
                            "add",
                            None,
                            change.new_index().map(|index| index + 1),
                            text,
                        ));
                        counts.0 += 1;
                    }
                    similar::ChangeTag::Delete => {
                        lines.push(diff_json_line(
                            "del",
                            change.old_index().map(|index| index + 1),
                            None,
                            text,
                        ));
                        counts.1 += 1;
                    }
                }
            }
        }
    }
}

fn inline_diff_result(
    lines: Vec<serde_json::Value>,
    added: usize,
    removed: usize,
    max_lines: usize,
) -> serde_json::Value {
    let (lines, truncated, hidden_line_count) = diff_cap_lines(lines, max_lines);
    serde_json::json!({
        "lines": lines,
        "added": added,
        "removed": removed,
        "truncated": truncated,
        "hiddenLineCount": hidden_line_count,
    })
}

pub fn compute_edit_inline_diff(
    edits: &[serde_json::Value],
    options: Option<&serde_json::Value>,
) -> serde_json::Value {
    let (context, max_lines) = diff_options(options);
    let mut lines = Vec::new();
    let mut counts = (0usize, 0usize);
    for (edit_index, edit) in edits.iter().enumerate() {
        let Some(old_text) = edit.get("oldText").and_then(serde_json::Value::as_str) else {
            continue;
        };
        let Some(new_text) = edit.get("newText").and_then(serde_json::Value::as_str) else {
            continue;
        };
        if edit_index > 0 && !lines.is_empty() {
            lines.push(diff_json_line("gap", None, None, "⋯"));
        }
        append_patch_hunks(&mut lines, &mut counts, old_text, new_text, context);
    }
    inline_diff_result(lines, counts.0, counts.1, max_lines)
}

pub fn compute_write_inline_diff(
    content: &str,
    options: Option<&serde_json::Value>,
) -> serde_json::Value {
    let (_, max_lines) = diff_options(options);
    let source_lines = diff_text_lines(content);
    let lines = source_lines
        .iter()
        .enumerate()
        .map(|(index, text)| diff_json_line("add", None, Some(index + 1), text))
        .collect::<Vec<_>>();
    inline_diff_result(lines, source_lines.len(), 0, max_lines)
}

fn read_diff_edits(args: &serde_json::Value) -> Vec<serde_json::Value> {
    args.get("edits")
        .and_then(serde_json::Value::as_array)
        .map(|edits| {
            edits
                .iter()
                .filter(|edit| {
                    edit.get("oldText")
                        .and_then(serde_json::Value::as_str)
                        .is_some()
                        && edit
                            .get("newText")
                            .and_then(serde_json::Value::as_str)
                            .is_some()
                })
                .cloned()
                .collect()
        })
        .unwrap_or_default()
}

pub fn inline_diff_from_tool_args(
    name: &str,
    args: Option<&serde_json::Value>,
    options: Option<&serde_json::Value>,
) -> Option<serde_json::Value> {
    let args = args?;
    if !args.is_object() {
        return None;
    }
    match name {
        "edit" => {
            let edits = read_diff_edits(args);
            if edits.is_empty() {
                None
            } else {
                Some(compute_edit_inline_diff(&edits, options))
            }
        }
        "write" => args
            .get("content")
            .and_then(serde_json::Value::as_str)
            .map(|content| compute_write_inline_diff(content, options)),
        _ => None,
    }
}

pub fn tool_target_path(args: Option<&serde_json::Value>) -> Option<String> {
    args?
        .get("path")
        .and_then(serde_json::Value::as_str)
        .filter(|path| !path.trim().is_empty())
        .map(str::to_string)
}

pub fn file_ref_core(text: &str) -> String {
    text.trim().to_string()
}

pub fn looks_like_file_ref(text: &str) -> bool {
    let core = file_ref_core(text);
    if core.is_empty() || core.chars().any(char::is_whitespace) {
        return false;
    }
    core.contains('.') || core.contains('/') || core.contains('\\')
}

pub fn class_names(values: &[serde_json::Value]) -> String {
    values
        .iter()
        .filter_map(serde_json::Value::as_str)
        .filter(|value| !value.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn width_tier(width: f64, md: f64, lg: f64) -> &'static str {
    if !(width > 0.0) {
        return "lg";
    }
    if width < md {
        return "sm";
    }
    if width < lg {
        return "md";
    }
    "lg"
}

#[derive(Default)]
pub struct SessionScrollMemory {
    positions: std::collections::HashMap<String, f64>,
}

impl SessionScrollMemory {
    pub fn remember(&mut self, session_id: &str, scroll_top: f64) {
        if session_id.is_empty() {
            return;
        }
        self.positions
            .insert(session_id.to_string(), scroll_top.max(0.0));
    }

    pub fn read(&self, session_id: &str) -> Option<f64> {
        self.positions.get(session_id).copied()
    }
}

const GROUP_ERROR_CODES: &[&str] = &[
    "group-not-found",
    "workspace-not-found",
    "session-not-found",
    "message-not-found",
    "task-not-found",
    "decision-not-found",
    "workspace-mismatch",
    "already-in-group",
    "subagent-session",
    "archived-session",
    "not-a-member",
    "invalid-value",
    "not-owner",
    "not-reviewer",
    "task-taken",
    "invalid-transition",
    "verification-required",
    "permission-denied",
    "stale-task",
    "dependency-cycle",
    "invalid-dependency",
    "stale-evidence",
    "self-review",
    "ambiguous-member",
    "no-git-project",
    "branch-checked-out",
    "call-alone",
    "invalid-text",
    "limit-reached",
    "not-coordinator",
    "coordinator-off",
    "agent-not-found",
    "agent-name-taken",
    "agent-avatar-shape-taken",
    "group-project-required",
    "member-archived",
    "group-min-members",
    "group-max-members",
    "agent-model-required",
    "agent-model-unavailable",
    "session-read-only",
];

pub fn is_group_error_code(value: &str) -> bool {
    GROUP_ERROR_CODES.contains(&value)
}

pub fn decode_group_error_message(input: &str) -> serde_json::Value {
    let prefix = regex::Regex::new(r"\[group-error:([a-z-]+)\]\s*").unwrap();
    let electron_prefix =
        regex::Regex::new(r"^Error invoking remote method '[^']+': (?:\w*Error: )?").unwrap();
    let (code, message) = if let Some(found) = prefix.captures(input) {
        let whole = found.get(0).unwrap();
        let code = found.get(1).unwrap().as_str();
        (
            if is_group_error_code(code) {
                Some(code.to_string())
            } else {
                None
            },
            input[whole.end()..].to_string(),
        )
    } else {
        (None, input.to_string())
    };
    let message = electron_prefix.replace(&message, "").to_string();
    serde_json::json!({ "code": code, "message": message })
}

pub fn rects_overlap(a: &serde_json::Value, b: &serde_json::Value) -> bool {
    let get = |rect: &serde_json::Value, key: &str| {
        rect.get(key)
            .and_then(serde_json::Value::as_f64)
            .unwrap_or(0.0)
    };
    get(a, "left") < get(b, "right")
        && get(a, "right") > get(b, "left")
        && get(a, "top") < get(b, "bottom")
        && get(a, "bottom") > get(b, "top")
}

fn json_f64_exact(value: f64) -> serde_json::Value {
    if value.fract() == 0.0 && value.is_finite() {
        serde_json::Value::from(value as i64)
    } else {
        serde_json::Value::from(value)
    }
}

pub fn normalized_drag_box(
    origin_x: f64,
    origin_y: f64,
    client_x: f64,
    client_y: f64,
) -> serde_json::Value {
    serde_json::json!({
        "left": json_f64_exact(origin_x.min(client_x)),
        "top": json_f64_exact(origin_y.min(client_y)),
        "right": json_f64_exact(origin_x.max(client_x)),
        "bottom": json_f64_exact(origin_y.max(client_y)),
    })
}

pub fn drag_box_meets_minimum(box_rect: &serde_json::Value, minimum: Option<f64>) -> bool {
    let minimum = minimum.unwrap_or(4.0);
    let get = |key: &str| {
        box_rect
            .get(key)
            .and_then(serde_json::Value::as_f64)
            .unwrap_or(0.0)
    };
    get("right") - get("left") >= minimum && get("bottom") - get("top") >= minimum
}

fn agent_event_type(event: &serde_json::Value) -> Option<&str> {
    event.get("type").and_then(serde_json::Value::as_str)
}

fn agent_fold_key(event: &serde_json::Value) -> Option<String> {
    if let Some(run_id) = event.get("runId").and_then(serde_json::Value::as_str) {
        return Some(format!("{}:{run_id}", agent_event_type(event)?));
    }
    let event_type = agent_event_type(event)?;
    match event_type {
        "message.started" | "message.completed" | "message.delta" | "thinking.delta" => event
            .get("messageId")
            .and_then(serde_json::Value::as_str)
            .map(|id| format!("{event_type}:{id}")),
        "tool.output" | "tool.delta" => event
            .get("toolCallId")
            .and_then(serde_json::Value::as_str)
            .map(|id| format!("{event_type}:{id}")),
        "session.status" => event
            .get("sessionId")
            .and_then(serde_json::Value::as_str)
            .map(|id| format!("{event_type}:{id}")),
        _ => None,
    }
}

fn agent_event_cursor(item: &serde_json::Value) -> Option<i64> {
    item.get("event")
        .and_then(|event| event.get("eventCursor"))
        .and_then(serde_json::Value::as_i64)
}

fn agent_cursor_range(item: &serde_json::Value) -> Option<(i64, i64)> {
    if let Some(range) = item.get("sourceCursorRange") {
        let first = range.get("first").and_then(serde_json::Value::as_i64)?;
        let last = range.get("last").and_then(serde_json::Value::as_i64)?;
        return Some((first, last));
    }
    agent_event_cursor(item).map(|cursor| (cursor, cursor))
}

fn json_object_merge(base: &serde_json::Value, overlay: &serde_json::Value) -> serde_json::Value {
    let mut out = base.as_object().cloned().unwrap_or_default();
    if let Some(overlay) = overlay.as_object() {
        for (key, value) in overlay {
            out.insert(key.clone(), value.clone());
        }
    }
    serde_json::Value::Object(out)
}

fn json_set(item: &serde_json::Value, key: &str, value: serde_json::Value) -> serde_json::Value {
    let mut out = item.as_object().cloned().unwrap_or_default();
    out.insert(key.to_string(), value);
    serde_json::Value::Object(out)
}

fn fold_agent_event_into(
    previous: &serde_json::Value,
    next: &serde_json::Value,
) -> serde_json::Value {
    if previous
        .get("optimistic")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
        && !next
            .get("optimistic")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false)
    {
        return next.clone();
    }
    if !previous
        .get("optimistic")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
        && next
            .get("optimistic")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false)
    {
        return previous.clone();
    }
    let prev = previous
        .get("event")
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    let cur = next
        .get("event")
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    let previous_range = agent_cursor_range(previous);
    let next_range = agent_cursor_range(next);
    let source_cursor_range = match (previous_range, next_range) {
        (Some((pf, pl)), Some((nf, nl))) => Some((pf.min(nf), pl.max(nl))),
        (Some(range), None) | (None, Some(range)) => Some(range),
        (None, None) => None,
    };
    let with_end = |item: &serde_json::Value| {
        let mut out = item.clone();
        if let Some((first, last)) = source_cursor_range {
            out = json_set(
                &out,
                "sourceCursorRange",
                serde_json::json!({"first": first, "last": last}),
            );
        }
        if let Some(created_at) = next.get("createdAt") {
            out = json_set(&out, "updatedAt", created_at.clone());
        }
        out
    };
    let prev_type = agent_event_type(&prev);
    let cur_type = agent_event_type(&cur);
    let accumulated = matches!(
        (prev_type, cur_type),
        (Some("message.delta"), Some("message.delta"))
            | (Some("thinking.delta"), Some("thinking.delta"))
            | (Some("tool.output"), Some("tool.output"))
    );
    if accumulated {
        if let (Some((pf, pl)), Some((nf, nl))) = (previous_range, next_range) {
            if nf <= pf && nl >= pl {
                return with_end(next);
            }
            if pf <= nf && pl >= nl {
                return with_end(previous);
            }
        }
    }
    if matches!(
        (prev_type, cur_type),
        (Some("message.delta"), Some("message.delta"))
            | (Some("thinking.delta"), Some("thinking.delta"))
    ) {
        let mut event = json_object_merge(&prev, &cur);
        let delta = format!(
            "{}{}",
            prev.get("delta")
                .and_then(serde_json::Value::as_str)
                .unwrap_or(""),
            cur.get("delta")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("")
        );
        event = json_set(&event, "delta", serde_json::Value::String(delta));
        let merged = json_set(previous, "event", event);
        return with_end(&merged);
    }
    if prev_type == Some("tool.output") && cur_type == Some("tool.output") {
        let mut event = json_object_merge(&prev, &cur);
        let output = format!(
            "{}{}",
            prev.get("output")
                .and_then(serde_json::Value::as_str)
                .unwrap_or(""),
            cur.get("output")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("")
        );
        event = json_set(&event, "output", serde_json::Value::String(output));
        let merged = json_set(previous, "event", event);
        return with_end(&merged);
    }
    next.clone()
}

pub fn append_agent_events(
    events: &[serde_json::Value],
    next_items: &[serde_json::Value],
) -> Vec<serde_json::Value> {
    let mut result = events.to_vec();
    let mut index_by_key = std::collections::HashMap::<String, usize>::new();
    for (index, entry) in result.iter().enumerate() {
        if let Some(event) = entry.get("event") {
            if let Some(key) = agent_fold_key(event) {
                index_by_key.insert(key, index);
            }
        }
    }
    for item in next_items {
        let key = item.get("event").and_then(agent_fold_key);
        if let Some(key) = key {
            if let Some(at) = index_by_key.get(&key).copied() {
                result[at] = fold_agent_event_into(&result[at], item);
                continue;
            }
            index_by_key.insert(key, result.len());
        }
        result.push(item.clone());
    }
    result
}

pub fn fold_agent_events(items: &[serde_json::Value]) -> Vec<serde_json::Value> {
    append_agent_events(&[], items)
}

fn cursor_in_ranges(cursor: i64, ranges: Option<&Vec<(i64, i64)>>) -> bool {
    ranges.is_some_and(|ranges| {
        ranges
            .iter()
            .any(|(first, last)| cursor >= *first && cursor <= *last)
    })
}

fn unique_items_against_existing(
    events: &[serde_json::Value],
    next_items: &[serde_json::Value],
) -> Vec<serde_json::Value> {
    let mut known_ids = events
        .iter()
        .filter_map(|item| {
            item.get("id")
                .and_then(serde_json::Value::as_str)
                .map(str::to_string)
        })
        .collect::<std::collections::HashSet<_>>();
    let mut ranges_by_key = std::collections::HashMap::<String, Vec<(i64, i64)>>::new();
    for item in events {
        let Some(event) = item.get("event") else {
            continue;
        };
        let Some(key) = agent_fold_key(event) else {
            continue;
        };
        let Some(range) = agent_cursor_range(item) else {
            continue;
        };
        ranges_by_key.entry(key).or_default().push(range);
    }
    next_items
        .iter()
        .filter(|item| {
            let id = item
                .get("id")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            if known_ids.contains(id) {
                return false;
            }
            known_ids.insert(id.to_string());
            let key = item.get("event").and_then(agent_fold_key);
            let cursor = agent_event_cursor(item);
            !(key.is_some()
                && cursor.is_some_and(|cursor| {
                    cursor_in_ranges(cursor, key.as_ref().and_then(|key| ranges_by_key.get(key)))
                }))
        })
        .cloned()
        .collect()
}

pub fn append_unique_agent_events(
    events: &[serde_json::Value],
    next_items: &[serde_json::Value],
) -> Vec<serde_json::Value> {
    let unique = unique_items_against_existing(events, next_items);
    append_agent_events(events, &unique)
}

pub fn prepend_agent_event_page(
    current: &[serde_json::Value],
    older: &[serde_json::Value],
) -> Vec<serde_json::Value> {
    let mut combined = unique_items_against_existing(current, older);
    combined.extend(current.iter().cloned());
    fold_agent_events(&combined)
}

pub fn distance_from_bottom(scroll_height: f64, client_height: f64, scroll_top: f64) -> f64 {
    scroll_height - client_height - scroll_top
}

pub fn can_scroll(scroll_height: f64, client_height: f64) -> bool {
    scroll_height - client_height > 1.0
}

pub fn should_show_scroll_to_latest(distance: f64, viewport_height: f64) -> bool {
    viewport_height > 0.0 && distance > viewport_height
}

pub fn should_auto_follow(working: bool, user_scrolled: bool) -> bool {
    working && !user_scrolled
}

pub fn should_pin_on_end(was_working: bool, working: bool, user_scrolled: bool) -> bool {
    was_working && !working && !user_scrolled
}

fn nonempty_json_array<'a>(value: Option<&'a serde_json::Value>) -> Option<&'a serde_json::Value> {
    value.filter(|value| value.as_array().is_some_and(|items| !items.is_empty()))
}

pub fn optimistic_user_prompt_events(input: &serde_json::Value) -> Vec<serde_json::Value> {
    let created_at = input
        .get("createdAt")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string();
    let session_id = input
        .get("sessionId")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let user_message_id = input
        .get("userMessageId")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let context_items = nonempty_json_array(input.get("contextItems"));
    let context_chips = nonempty_json_array(input.get("contextChips"))
        .cloned()
        .or_else(|| {
            context_items.map(|items| {
                serde_json::Value::Array(build_context_chips(
                    items.as_array().map(Vec::as_slice).unwrap_or(&[]),
                ))
            })
        });
    let mut started = serde_json::json!({
        "type": "message.started",
        "sessionId": session_id,
        "messageId": user_message_id,
        "role": "user",
    });
    for key in ["attachments", "skills", "contextItems"] {
        if let Some(value) = nonempty_json_array(input.get(key)) {
            started = json_set(&started, key, value.clone());
        }
    }
    if let Some(chips) = context_chips {
        started = json_set(&started, "contextChips", chips);
    }
    let item = |id: String, event: serde_json::Value| {
        serde_json::json!({
            "id": id,
            "event": event,
            "createdAt": created_at,
            "optimistic": true,
        })
    };
    vec![
        item(format!("optimistic:{user_message_id}:started"), started),
        item(
            format!("optimistic:{user_message_id}:delta"),
            serde_json::json!({
                "type": "message.delta",
                "sessionId": session_id,
                "messageId": user_message_id,
                "delta": input.get("message").and_then(serde_json::Value::as_str).unwrap_or(""),
            }),
        ),
        item(
            format!("optimistic:{user_message_id}:completed"),
            serde_json::json!({
                "type": "message.completed",
                "sessionId": session_id,
                "messageId": user_message_id,
            }),
        ),
        item(
            format!("optimistic:{session_id}:status"),
            serde_json::json!({
                "type": "session.status",
                "sessionId": session_id,
                "status": { "type": "busy" },
            }),
        ),
    ]
}

pub fn turn_model_for_pane(default_model: &str, session_model: Option<&str>) -> String {
    match session_model {
        Some(model) if !model.is_empty() => model.to_string(),
        _ => default_model.to_string(),
    }
}

pub fn can_submit_prompt_for_session(
    workspace_present: bool,
    session_workspace_id: &str,
    model_id: Option<&str>,
) -> bool {
    model_id.is_some_and(|model| !model.is_empty())
        && (workspace_present || session_workspace_id == "modus-inbox-chats")
}

pub fn can_submit_chat_composer(input: &serde_json::Value) -> bool {
    let blocked = |key: &str| {
        input
            .get(key)
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false)
    };
    !blocked("branchBlocked")
        && !blocked("modelBlocked")
        && can_submit_prompt_for_session(
            input
                .get("workspace")
                .is_some_and(|workspace| !workspace.is_null()),
            input
                .get("sessionWorkspaceId")
                .and_then(serde_json::Value::as_str)
                .unwrap_or(""),
            input.get("modelId").and_then(serde_json::Value::as_str),
        )
}

pub fn plan_source_projection(plan: &serde_json::Value) -> serde_json::Value {
    let mut out = serde_json::Map::new();
    for key in ["title", "overview", "content"] {
        out.insert(
            key.to_string(),
            plan.get(key).cloned().unwrap_or(serde_json::Value::Null),
        );
    }
    let todos = plan
        .get("todos")
        .and_then(serde_json::Value::as_array)
        .map(|todos| {
            todos
                .iter()
                .map(|todo| {
                    serde_json::json!({
                        "id": todo.get("id").cloned().unwrap_or(serde_json::Value::Null),
                        "content": todo.get("content").cloned().unwrap_or(serde_json::Value::Null),
                        "acceptanceCriterionIds": todo.get("acceptanceCriterionIds").cloned().unwrap_or_else(|| serde_json::json!([])),
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    out.insert("todos".to_string(), serde_json::Value::Array(todos));
    if let Some(spec) = plan.get("spec").filter(|spec| !spec.is_null()) {
        let mut projected = serde_json::Map::new();
        for key in [
            "requirements",
            "acceptanceCriteria",
            "assumptions",
            "openQuestions",
        ] {
            projected.insert(
                key.to_string(),
                spec.get(key).cloned().unwrap_or(serde_json::Value::Null),
            );
        }
        projected.insert(
            "evidence".to_string(),
            spec.get("evidence")
                .cloned()
                .unwrap_or_else(|| serde_json::json!([])),
        );
        out.insert("spec".to_string(), serde_json::Value::Object(projected));
    }
    serde_json::Value::Object(out)
}

fn json_array(value: Option<&serde_json::Value>) -> Vec<serde_json::Value> {
    value
        .and_then(serde_json::Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn json_object(value: &serde_json::Value) -> serde_json::Map<String, serde_json::Value> {
    value.as_object().cloned().unwrap_or_default()
}

fn draft_parts_or_default(draft: &serde_json::Value) -> Vec<serde_json::Value> {
    if let Some(parts) = draft.get("parts").and_then(serde_json::Value::as_array) {
        return parts.clone();
    }
    let mut parts = json_array(draft.get("contextItems"))
        .into_iter()
        .map(|item| serde_json::json!({ "type": "context", "item": item }))
        .collect::<Vec<_>>();
    let value = draft
        .get("value")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    if !value.is_empty() {
        parts.push(serde_json::json!({ "type": "text", "text": format!("{value}\n") }));
    }
    parts
}

fn set_json_key(
    value: &serde_json::Value,
    key: &str,
    item: serde_json::Value,
) -> serde_json::Value {
    let mut out = json_object(value);
    out.insert(key.to_string(), item);
    serde_json::Value::Object(out)
}

pub fn create_empty_chat_composer_draft() -> serde_json::Value {
    serde_json::json!({
        "value": "",
        "images": [],
        "selectedSkills": [],
        "contextItems": [],
        "mode": "build",
    })
}

pub fn add_context_item_to_draft(
    draft: &serde_json::Value,
    item: &serde_json::Value,
) -> serde_json::Value {
    let Some(key) = context_item_key(item) else {
        return draft.clone();
    };
    let context_items = json_array(draft.get("contextItems"));
    if context_items
        .iter()
        .any(|context_item| context_item_key(context_item).as_deref() == Some(key.as_str()))
    {
        return draft.clone();
    }
    let mut next_items = context_items;
    next_items.push(item.clone());
    let mut parts = draft_parts_or_default(draft);
    parts.push(serde_json::json!({ "type": "context", "item": item }));
    let out = set_json_key(draft, "contextItems", serde_json::Value::Array(next_items));
    set_json_key(&out, "parts", serde_json::Value::Array(parts))
}

pub fn add_design_annotation_to_draft(
    draft: &serde_json::Value,
    event: &serde_json::Value,
) -> serde_json::Value {
    let annotation = event
        .get("annotation")
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    let annotation_id = annotation
        .get("id")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let item = serde_json::json!({ "type": "design-annotation", "annotation": annotation });
    let context_items = json_array(draft.get("contextItems"));
    let exists = context_items.iter().any(|context_item| {
        context_item.get("type").and_then(serde_json::Value::as_str) == Some("design-annotation")
            && context_item
                .get("annotation")
                .and_then(|annotation| annotation.get("id"))
                .and_then(serde_json::Value::as_str)
                == Some(annotation_id)
    });
    let next_context_items = if exists {
        context_items.clone()
    } else {
        let mut items = context_items.clone();
        items.push(item.clone());
        items
    };
    let images = json_array(draft.get("images"));
    let screenshot = annotation
        .get("screenshotDataUrl")
        .and_then(serde_json::Value::as_str);
    let image_exists = images
        .iter()
        .any(|image| image.get("id").and_then(serde_json::Value::as_str) == Some(annotation_id));
    let next_images = if screenshot.is_some() && !image_exists {
        let mut next = images;
        next.push(serde_json::json!({
            "id": annotation_id,
            "name": format!("{}.png", annotation.get("label").and_then(serde_json::Value::as_str).unwrap_or("")),
            "mimeType": "image/png",
            "dataUrl": screenshot.unwrap_or(""),
        }));
        next
    } else {
        images
    };
    let text = annotation
        .get("seedText")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty());
    let draft_value = draft
        .get("value")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let next_value = if let Some(text) = text {
        if draft_value.trim().is_empty() {
            text.to_string()
        } else {
            format!("{}\n{}", draft_value.trim_end(), text)
        }
    } else {
        draft_value.to_string()
    };
    let next_parts = if exists {
        json_array(draft.get("parts"))
    } else {
        let mut parts = draft_parts_or_default(draft);
        parts.push(serde_json::json!({ "type": "context", "item": item }));
        if let Some(text) = text {
            parts.push(serde_json::json!({ "type": "text", "text": text }));
        }
        parts
    };
    let mut out = json_object(draft);
    out.insert(
        "contextItems".to_string(),
        serde_json::Value::Array(next_context_items),
    );
    out.insert("images".to_string(), serde_json::Value::Array(next_images));
    out.insert("value".to_string(), serde_json::Value::String(next_value));
    if exists {
        if let Some(parts) = draft.get("parts") {
            out.insert("parts".to_string(), parts.clone());
        } else {
            out.remove("parts");
        }
    } else {
        out.insert("parts".to_string(), serde_json::Value::Array(next_parts));
    }
    serde_json::Value::Object(out)
}

fn find_design_part_item<'a>(
    element_id: &str,
    index: usize,
    candidates: &'a [serde_json::Value],
) -> Option<&'a serde_json::Value> {
    let multi_id = format!("{element_id}:{index}");
    let single_id = if index == 0 { element_id } else { "" };
    candidates.iter().find(|candidate| {
        let id = candidate
            .get("element")
            .and_then(|element| element.get("id"))
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        id == multi_id || (!single_id.is_empty() && id == single_id)
    })
}

pub fn add_design_element_to_draft(
    draft: &serde_json::Value,
    event: &serde_json::Value,
) -> serde_json::Value {
    let element = event
        .get("element")
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    let source_elements = element
        .get("elements")
        .and_then(serde_json::Value::as_array)
        .cloned()
        .unwrap_or_else(|| vec![element.clone()]);
    let referenced_indices: Vec<usize> = if let Some(content_parts) = element
        .get("contentParts")
        .and_then(serde_json::Value::as_array)
    {
        let mut indices = Vec::new();
        for part in content_parts {
            if part.get("type").and_then(serde_json::Value::as_str) != Some("element") {
                continue;
            }
            let Some(index) = part
                .get("index")
                .and_then(serde_json::Value::as_u64)
                .map(|index| index as usize)
            else {
                continue;
            };
            if !indices.contains(&index) && source_elements.get(index).is_some() {
                indices.push(index);
            }
        }
        indices
    } else {
        (0..source_elements.len()).collect()
    };

    let element_id = element
        .get("id")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let has_multiple_sources = element
        .get("elements")
        .and_then(serde_json::Value::as_array)
        .is_some_and(|elements| !elements.is_empty());
    let mut design_items = Vec::new();
    if has_multiple_sources {
        for (position, source_index) in referenced_indices.iter().enumerate() {
            let Some(part) = source_elements.get(*source_index) else {
                continue;
            };
            let mut projected = json_object(part);
            projected.insert(
                "id".to_string(),
                serde_json::Value::String(format!("{element_id}:{source_index}")),
            );
            for key in ["tabId", "url"] {
                if let Some(value) = element.get(key) {
                    projected.insert(key.to_string(), value.clone());
                }
            }
            if position == 0 && referenced_indices.len() > 1 {
                let nested = referenced_indices
                    .iter()
                    .filter_map(|item_index| source_elements.get(*item_index).cloned())
                    .collect::<Vec<_>>();
                projected.insert("elements".to_string(), serde_json::Value::Array(nested));
            }
            if position == 0 {
                if let Some(screenshot) = element.get("screenshotDataUrl") {
                    projected.insert("screenshotDataUrl".to_string(), screenshot.clone());
                }
            }
            design_items.push(serde_json::json!({
                "type": "design-element",
                "element": serde_json::Value::Object(projected),
            }));
        }
    } else if !referenced_indices.is_empty() {
        design_items.push(serde_json::json!({
            "type": "design-element",
            "element": element.clone(),
        }));
    }

    let context_items = json_array(draft.get("contextItems"));
    let existing_ids: std::collections::HashSet<String> = context_items
        .iter()
        .filter(|item| {
            item.get("type").and_then(serde_json::Value::as_str) == Some("design-element")
        })
        .filter_map(|item| {
            item.get("element")
                .and_then(|element| element.get("id"))
                .and_then(serde_json::Value::as_str)
                .map(str::to_string)
        })
        .collect();
    let item_id = |item: &serde_json::Value| {
        item.get("element")
            .and_then(|element| element.get("id"))
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_string()
    };
    let inserted_items = design_items
        .iter()
        .filter(|item| !existing_ids.contains(&item_id(item)))
        .cloned()
        .collect::<Vec<_>>();
    let mut next_context_items = context_items.clone();
    next_context_items.extend(inserted_items.iter().cloned());

    let images = json_array(draft.get("images"));
    let screenshot = element
        .get("screenshotDataUrl")
        .and_then(serde_json::Value::as_str);
    let image_exists = images
        .iter()
        .any(|image| image.get("id").and_then(serde_json::Value::as_str) == Some(element_id));
    let next_images = if screenshot.is_some() && !image_exists {
        let mut next = images;
        next.push(serde_json::json!({
            "id": element_id,
            "name": format!("{}.png", element.get("label").and_then(serde_json::Value::as_str).unwrap_or("")),
            "mimeType": "image/png",
            "dataUrl": screenshot.unwrap_or(""),
        }));
        next
    } else {
        images
    };

    let text = event
        .get("seedText")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty());
    let draft_value = draft
        .get("value")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let next_value = if let Some(text) = text {
        if draft_value.trim().is_empty() {
            text.to_string()
        } else {
            format!("{}\n{}", draft_value.trim_end(), text)
        }
    } else {
        draft_value.to_string()
    };

    let design_parts = element
        .get("contentParts")
        .and_then(serde_json::Value::as_array)
        .map(|content_parts| {
            let mut parts = Vec::new();
            for part in content_parts {
                match part.get("type").and_then(serde_json::Value::as_str) {
                    Some("text") => {
                        let text = part
                            .get("text")
                            .and_then(serde_json::Value::as_str)
                            .unwrap_or("");
                        if !text.is_empty() {
                            parts.push(serde_json::json!({ "type": "text", "text": text }));
                        }
                    }
                    Some("element") => {
                        let Some(index) = part
                            .get("index")
                            .and_then(serde_json::Value::as_u64)
                            .map(|index| index as usize)
                        else {
                            continue;
                        };
                        let item = find_design_part_item(element_id, index, &inserted_items)
                            .or_else(|| find_design_part_item(element_id, index, &design_items))
                            .or_else(|| {
                                if index == 0 {
                                    inserted_items.first().or_else(|| design_items.first())
                                } else {
                                    None
                                }
                            });
                        if let Some(item) = item {
                            parts.push(serde_json::json!({ "type": "context", "item": item }));
                        }
                    }
                    _ => {}
                }
            }
            parts
        });
    let next_parts = if design_parts.as_ref().is_some_and(|parts| !parts.is_empty()) {
        let mut parts = draft_parts_or_default(draft);
        parts.extend(design_parts.unwrap_or_default());
        Some(parts)
    } else {
        draft
            .get("parts")
            .and_then(serde_json::Value::as_array)
            .cloned()
    };

    let mut out = json_object(draft);
    out.insert(
        "contextItems".to_string(),
        serde_json::Value::Array(next_context_items),
    );
    out.insert("images".to_string(), serde_json::Value::Array(next_images));
    out.insert("value".to_string(), serde_json::Value::String(next_value));
    if let Some(parts) = next_parts {
        out.insert("parts".to_string(), serde_json::Value::Array(parts));
    } else {
        out.remove("parts");
    }
    serde_json::Value::Object(out)
}

pub fn design_event_to_prompt_input(event: &serde_json::Value) -> serde_json::Value {
    let draft =
        if event.get("type").and_then(serde_json::Value::as_str) == Some("browser.design-select") {
            add_design_element_to_draft(&create_empty_chat_composer_draft(), event)
        } else {
            add_design_annotation_to_draft(&create_empty_chat_composer_draft(), event)
        };
    let parts = draft.get("parts").and_then(serde_json::Value::as_array);
    let has_inline_text = parts.is_some_and(|parts| {
        parts.iter().any(|part| {
            part.get("type").and_then(serde_json::Value::as_str) == Some("text")
                && !part
                    .get("text")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .is_empty()
        })
    });
    let draft_value = draft
        .get("value")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let images = json_array(draft.get("images"));
    let message = if !draft_value.trim().is_empty() || has_inline_text {
        message_from_parts(parts.map(Vec::as_slice), draft_value.trim())
    } else if !images.is_empty() {
        "See the selected design context.".to_string()
    } else {
        "Use the selected design context.".to_string()
    };
    let attachments = images
        .iter()
        .map(|image| {
            let data_url = image
                .get("dataUrl")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            let data_start = data_url.find(',').map(|index| index + 1).unwrap_or(0);
            serde_json::json!({
                "type": "image",
                "data": &data_url[data_start..],
                "mimeType": image.get("mimeType").cloned().unwrap_or(serde_json::Value::Null),
                "name": image.get("name").cloned().unwrap_or(serde_json::Value::Null),
            })
        })
        .collect::<Vec<_>>();
    let mut out = serde_json::json!({
        "message": message,
        "context": draft.get("contextItems").cloned().unwrap_or_else(|| serde_json::json!([])),
        "mode": draft.get("mode").cloned().unwrap_or_else(|| serde_json::json!("build")),
    });
    if !attachments.is_empty() {
        out = json_set(&out, "attachments", serde_json::Value::Array(attachments));
    }
    out
}

pub fn trim_incomplete_trailing_tag(html: &str) -> String {
    let Some(open) = html.rfind('<') else {
        return html.to_string();
    };
    if html[open..].contains('>') {
        return html.to_string();
    }
    html[..open].to_string()
}

pub fn begin_resize_gesture(state: &mut serde_json::Value) {
    if let Some(style) = state
        .get_mut("cursorHost")
        .and_then(|host| host.get_mut("style"))
        .and_then(serde_json::Value::as_object_mut)
    {
        style.insert("cursor".to_string(), serde_json::json!("col-resize"));
        style.insert("userSelect".to_string(), serde_json::json!("none"));
    }
    if let Some(dataset) = state
        .get_mut("handle")
        .and_then(|handle| handle.get_mut("dataset"))
        .and_then(serde_json::Value::as_object_mut)
    {
        dataset.insert("resizing".to_string(), serde_json::json!(""));
    }
}

pub fn end_resize_gesture(state: &mut serde_json::Value) {
    if let Some(style) = state
        .get_mut("cursorHost")
        .and_then(|host| host.get_mut("style"))
        .and_then(serde_json::Value::as_object_mut)
    {
        style.insert("cursor".to_string(), serde_json::json!(""));
        style.insert("userSelect".to_string(), serde_json::json!(""));
    }
    if let Some(dataset) = state
        .get_mut("handle")
        .and_then(|handle| handle.get_mut("dataset"))
        .and_then(serde_json::Value::as_object_mut)
    {
        dataset.remove("resizing");
    }
}

fn motion_duration_seconds(name: &str) -> Option<f64> {
    match name {
        "instant" => Some(0.08),
        "fast" => Some(0.12),
        "base" => Some(0.16),
        "slow" => Some(0.2),
        "emphasized" => Some(0.28),
        _ => None,
    }
}

fn motion_ease_curve(name: &str) -> Option<[f64; 4]> {
    match name {
        "standard" => Some([0.22, 1.0, 0.36, 1.0]),
        "emphasized" => Some([0.16, 1.0, 0.3, 1.0]),
        "exit" => Some([0.4, 0.0, 1.0, 1.0]),
        "gentle" => Some([0.25, 0.1, 0.25, 1.0]),
        "inOut" => Some([0.42, 0.0, 0.58, 1.0]),
        "linear" => Some([0.0, 0.0, 1.0, 1.0]),
        _ => None,
    }
}

fn motion_number(value: f64) -> serde_json::Value {
    json_f64_exact(value)
}

fn motion_ease_json(name: &str) -> serde_json::Value {
    serde_json::Value::Array(
        motion_ease_curve(name)
            .unwrap_or([0.0, 0.0, 1.0, 1.0])
            .into_iter()
            .map(motion_number)
            .collect(),
    )
}

pub fn motion_layout_snap() -> serde_json::Value {
    serde_json::json!({ "duration": 0 })
}

pub fn motion_reduced_fade() -> serde_json::Value {
    serde_json::json!({
        "duration": 0.12,
        "ease": motion_ease_json("linear"),
        "layout": motion_layout_snap(),
    })
}

pub fn motion_reduced_swap_fade() -> serde_json::Value {
    serde_json::json!({
        "duration": 0.06,
        "ease": motion_ease_json("linear"),
        "layout": motion_layout_snap(),
    })
}

pub fn motion_tween(
    duration: &str,
    ease: &str,
    extra: Option<&serde_json::Value>,
) -> serde_json::Value {
    let base = serde_json::json!({
        "duration": motion_number(motion_duration_seconds(duration).unwrap_or(0.16)),
        "ease": motion_ease_json(ease),
    });
    extra.map_or(base.clone(), |extra| json_object_merge(&base, extra))
}

pub fn motion_transition(transition: &serde_json::Value, reduced: bool) -> serde_json::Value {
    if reduced {
        motion_reduced_fade()
    } else {
        transition.clone()
    }
}

pub fn motion_offset(value: f64, reduced: bool, rest: Option<f64>) -> f64 {
    if reduced { rest.unwrap_or(0.0) } else { value }
}

fn is_motion_movement_key(key: &str) -> bool {
    matches!(
        key,
        "x" | "y"
            | "z"
            | "translateX"
            | "translateY"
            | "translateZ"
            | "scale"
            | "scaleX"
            | "scaleY"
            | "rotate"
            | "rotateX"
            | "rotateY"
            | "rotateZ"
            | "skew"
            | "skewX"
            | "skewY"
            | "height"
            | "width"
            | "top"
            | "left"
            | "right"
            | "bottom"
            | "filter"
    )
}

pub fn reduced_motion_target(target: &serde_json::Value, reduced: bool) -> serde_json::Value {
    if !reduced {
        return target.clone();
    }
    let mut out = serde_json::Map::new();
    for (key, value) in target.as_object().cloned().unwrap_or_default() {
        if key == "transition" || is_motion_movement_key(&key) {
            continue;
        }
        out.insert(key, value);
    }
    serde_json::Value::Object(out)
}

fn motion_preset_json(
    initial: serde_json::Value,
    animate: serde_json::Value,
    exit: serde_json::Value,
    transition: serde_json::Value,
) -> serde_json::Value {
    serde_json::json!({
        "initial": initial,
        "animate": animate,
        "exit": exit,
        "transition": transition,
    })
}

fn reduced_motion_preset(preset: &serde_json::Value) -> serde_json::Value {
    serde_json::json!({
        "initial": reduced_motion_target(preset.get("initial").unwrap_or(&serde_json::Value::Null), true),
        "animate": reduced_motion_target(preset.get("animate").unwrap_or(&serde_json::Value::Null), true),
        "exit": reduced_motion_target(preset.get("exit").unwrap_or(&serde_json::Value::Null), true),
        "transition": motion_reduced_fade(),
    })
}

pub fn motion_preset(name: &str, reduced: bool) -> serde_json::Value {
    let preset = match name {
        "fade" => motion_preset_json(
            serde_json::json!({"opacity":0}),
            serde_json::json!({"opacity":1}),
            serde_json::json!({"opacity":0}),
            motion_tween("base", "standard", None),
        ),
        "fadeUp" => motion_preset_json(
            serde_json::json!({"opacity":0,"y":4}),
            serde_json::json!({"opacity":1,"y":0}),
            serde_json::json!({"opacity":0,"y":-3}),
            motion_tween("base", "standard", None),
        ),
        "fadeDown" => motion_preset_json(
            serde_json::json!({"opacity":0,"y":-4}),
            serde_json::json!({"opacity":1,"y":0}),
            serde_json::json!({"opacity":0,"y":-4}),
            motion_tween("base", "standard", None),
        ),
        "pop" => motion_preset_json(
            serde_json::json!({"opacity":0,"scale":0.96}),
            serde_json::json!({"opacity":1,"scale":1}),
            serde_json::json!({"opacity":0,"scale":0.96}),
            motion_tween("fast", "standard", None),
        ),
        "slideInLeft" => motion_preset_json(
            serde_json::json!({"opacity":0,"x":-24}),
            serde_json::json!({"opacity":1,"x":0}),
            serde_json::json!({"opacity":0,"x":-24}),
            motion_tween("base", "standard", None),
        ),
        _ => serde_json::Value::Null,
    };
    if reduced {
        reduced_motion_preset(&preset)
    } else {
        preset
    }
}

pub fn nav_rail_motion(reduced: bool) -> serde_json::Value {
    if reduced {
        serde_json::json!({
            "width": motion_layout_snap(),
            "content": motion_reduced_fade(),
            "offsetX": 0,
            "sheetOffsetX": 0,
            "reduced": true,
        })
    } else {
        serde_json::json!({
            "width": motion_tween("slow", "standard", None),
            "content": motion_tween("base", "standard", None),
            "offsetX": -4,
            "sheetOffsetX": -24,
            "reduced": false,
        })
    }
}

fn queued_prompt_motion_full() -> serde_json::Value {
    let layouted = motion_tween(
        "base",
        "standard",
        Some(&serde_json::json!({ "layout": motion_tween("base", "standard", None) })),
    );
    serde_json::json!({
        "strip": motion_preset_json(
            serde_json::json!({"opacity":0,"y":6}),
            serde_json::json!({"opacity":1,"y":0}),
            serde_json::json!({"opacity":0,"y":6}),
            layouted.clone(),
        ),
        "item": motion_preset_json(
            serde_json::json!({"opacity":0,"y":4}),
            serde_json::json!({"opacity":1,"y":0}),
            serde_json::json!({"opacity":0,"y":-4}),
            layouted,
        ),
    })
}

pub fn queued_prompt_motion(reduced: bool) -> serde_json::Value {
    let full = queued_prompt_motion_full();
    if !reduced {
        return full;
    }
    serde_json::json!({
        "strip": reduced_motion_preset(full.get("strip").unwrap_or(&serde_json::Value::Null)),
        "item": reduced_motion_preset(full.get("item").unwrap_or(&serde_json::Value::Null)),
    })
}

pub fn swap_motion_transition(transition: &serde_json::Value, reduced: bool) -> serde_json::Value {
    if reduced {
        motion_reduced_swap_fade()
    } else {
        transition.clone()
    }
}

pub fn image_viewer_motion(reduced: bool) -> serde_json::Value {
    let full = serde_json::json!({
        "backdrop": motion_preset_json(
            serde_json::json!({"opacity":0}),
            serde_json::json!({"opacity":1}),
            serde_json::json!({"opacity":0}),
            motion_tween("slow", "standard", None),
        ),
        "stage": motion_preset_json(
            serde_json::json!({"opacity":0,"scale":0.98}),
            serde_json::json!({"opacity":1,"scale":1}),
            serde_json::json!({"opacity":0,"scale":0.98}),
            motion_tween("slow", "emphasized", None),
        ),
        "toolbar": motion_preset_json(
            serde_json::json!({"opacity":0,"y":-4}),
            serde_json::json!({"opacity":1,"y":0}),
            serde_json::json!({"opacity":0}),
            motion_tween("base", "standard", Some(&serde_json::json!({"delay":0.04}))),
        ),
    });
    if !reduced {
        return full;
    }
    serde_json::json!({
        "backdrop": reduced_motion_preset(full.get("backdrop").unwrap_or(&serde_json::Value::Null)),
        "stage": reduced_motion_preset(full.get("stage").unwrap_or(&serde_json::Value::Null)),
        "toolbar": reduced_motion_preset(full.get("toolbar").unwrap_or(&serde_json::Value::Null)),
    })
}

pub fn composer_image_chip_motion(reduced: bool) -> serde_json::Value {
    let full = motion_preset_json(
        serde_json::json!({"opacity":0,"scale":0.92}),
        serde_json::json!({"opacity":1,"scale":1}),
        serde_json::json!({"opacity":0,"scale":0.92}),
        motion_tween("base", "standard", None),
    );
    if reduced {
        reduced_motion_preset(&full)
    } else {
        full
    }
}

pub fn panel_width_motion(full: &serde_json::Value, reduced: bool) -> serde_json::Value {
    if reduced {
        serde_json::json!({
            "width": motion_layout_snap(),
            "content": motion_reduced_fade(),
            "reduced": true,
        })
    } else {
        serde_json::json!({
            "width": full.get("width").cloned().unwrap_or(serde_json::Value::Null),
            "content": full.get("content").cloned().unwrap_or(serde_json::Value::Null),
            "reduced": false,
        })
    }
}

pub fn motion_css_var(kind: &str, name: &str) -> String {
    let mut kebab = String::new();
    for ch in name.chars() {
        if ch.is_ascii_uppercase() {
            kebab.push('-');
            kebab.push(ch.to_ascii_lowercase());
        } else {
            kebab.push(ch);
        }
    }
    format!("--motion-{kind}-{kebab}")
}

pub fn motion_css_value(kind: &str, name: &str) -> String {
    if kind == "duration" {
        let seconds = motion_duration_seconds(name).unwrap_or(0.0);
        return format!("{}ms", (seconds * 1000.0).round() as i64);
    }
    if name == "linear" {
        return "linear".to_string();
    }
    let curve = motion_ease_curve(name).unwrap_or([0.0, 0.0, 1.0, 1.0]);
    let text = curve
        .into_iter()
        .map(|value| {
            if value.fract() == 0.0 {
                format!("{}", value as i64)
            } else {
                format!("{value}")
            }
        })
        .collect::<Vec<_>>()
        .join(", ");
    format!("cubic-bezier({text})")
}

pub fn timeline_preview_motion(reduced: bool) -> serde_json::Value {
    if reduced {
        serde_json::json!({
            "initial": {"opacity":0},
            "animate": {"opacity":1},
            "exit": {"opacity":0},
            "transition": json_object_merge(
                &motion_reduced_fade(),
                &serde_json::json!({"x": motion_layout_snap(), "y": motion_layout_snap()}),
            ),
        })
    } else {
        serde_json::json!({
            "initial": {"opacity":0,"scale":0.985},
            "animate": {"opacity":1,"scale":1},
            "exit": {"opacity":0,"scale":0.99},
            "transition": motion_tween("fast", "standard", None),
        })
    }
}

pub fn next_streaming_index(text: &str, index: usize, elapsed: f64) -> usize {
    const REVEAL_WINDOW_MS: f64 = 280.0;
    let text_len = utf16_len(text);
    let backlog = text_len.saturating_sub(index);
    if backlog == 0 {
        return text_len;
    }
    let share = (elapsed.max(0.0) / REVEAL_WINDOW_MS).min(1.0);
    let target = index + ((backlog as f64) * share).ceil().max(1.0) as usize;
    if target >= text_len {
        return text_len;
    }
    let target_character = target - 1;
    let mut utf16_position = 0usize;
    for (_byte_index, segment) in
        unicode_segmentation::UnicodeSegmentation::grapheme_indices(text, true)
    {
        let segment_len = utf16_len(segment);
        let segment_start = utf16_position;
        let segment_end = segment_start + segment_len;
        if segment_start <= target_character && target_character < segment_end {
            return segment_end;
        }
        utf16_position = segment_end;
    }
    target
}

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

pub fn is_change_scope(value: &str) -> bool {
    matches!(
        value,
        "unstaged" | "staged" | "commit" | "branch" | "last-turn" | "all-commits"
    )
}

pub fn change_badge(change: &serde_json::Value) -> &'static str {
    if change
        .get("untracked")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
    {
        return "new";
    }
    let code = change
        .get("status")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .replace(char::is_whitespace, "");
    for (letter, badge) in [
        ("A", "new"),
        ("D", "deleted"),
        ("R", "renamed"),
        ("C", "copied"),
    ] {
        if code.contains(letter) {
            return badge;
        }
    }
    "modified"
}

pub fn split_change_path(path: &str) -> serde_json::Value {
    let normalized = path.replace('\\', "/");
    if let Some(slash) = normalized.rfind('/') {
        serde_json::json!({
            "dir": &normalized[..=slash],
            "name": &normalized[slash + 1..],
        })
    } else {
        serde_json::json!({ "dir": "", "name": normalized })
    }
}

#[derive(Default)]
struct ChangeDirAccumulator {
    dirs: std::collections::BTreeMap<String, ChangeDirAccumulator>,
    files: Vec<serde_json::Value>,
}

fn materialize_change_dir(dir: &ChangeDirAccumulator, prefix: &str) -> Vec<serde_json::Value> {
    let mut dir_nodes = Vec::new();
    for (name, child) in &dir.dirs {
        let mut compact_name = name.clone();
        let mut compact_prefix = if prefix.is_empty() {
            name.clone()
        } else {
            format!("{prefix}/{name}")
        };
        let mut node = child;
        while node.dirs.len() == 1 && node.files.is_empty() {
            let (only_name, only_child) = node.dirs.iter().next().expect("one child dir");
            compact_name = format!("{compact_name}/{only_name}");
            compact_prefix = format!("{compact_prefix}/{only_name}");
            node = only_child;
        }
        dir_nodes.push(serde_json::json!({
            "kind": "dir",
            "name": compact_name,
            "path": compact_prefix,
            "children": materialize_change_dir(node, &compact_prefix),
        }));
    }
    let mut files = dir.files.clone();
    files.sort_by(|a, b| {
        a.get("path")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .cmp(
                b.get("path")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
            )
    });
    let file_nodes = files
        .into_iter()
        .map(|change| serde_json::json!({ "kind": "file", "change": change }))
        .collect::<Vec<_>>();
    dir_nodes.extend(file_nodes);
    dir_nodes
}

pub fn build_change_tree(changes: &[serde_json::Value]) -> Vec<serde_json::Value> {
    let mut root = ChangeDirAccumulator::default();
    for change in changes {
        let path = change
            .get("path")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        let mut segments = path
            .replace('\\', "/")
            .split('/')
            .filter(|segment| !segment.is_empty())
            .map(str::to_string)
            .collect::<Vec<_>>();
        if segments.pop().is_none() {
            continue;
        }
        let mut cursor = &mut root;
        for segment in segments {
            cursor = cursor.dirs.entry(segment).or_default();
        }
        cursor.files.push(change.clone());
    }
    materialize_change_dir(&root, "")
}

pub fn flatten_change_tree(
    nodes: &[serde_json::Value],
    collapsed: &[String],
    depth: u64,
) -> Vec<serde_json::Value> {
    let mut rows = Vec::new();
    for node in nodes {
        if node.get("kind").and_then(serde_json::Value::as_str) == Some("file") {
            rows.push(serde_json::json!({
                "kind": "file",
                "change": node.get("change").cloned().unwrap_or(serde_json::Value::Null),
                "depth": depth,
            }));
            continue;
        }
        let path = node
            .get("path")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        rows.push(serde_json::json!({
            "kind": "dir",
            "name": node.get("name").cloned().unwrap_or(serde_json::Value::Null),
            "path": path,
            "depth": depth,
        }));
        if !collapsed
            .iter()
            .any(|collapsed_path| collapsed_path == path)
        {
            let children = node
                .get("children")
                .and_then(serde_json::Value::as_array)
                .cloned()
                .unwrap_or_default();
            rows.extend(flatten_change_tree(&children, collapsed, depth + 1));
        }
    }
    rows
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

fn provider_logo_alias(key: &str) -> Option<&'static str> {
    Some(match key {
        "amazon-bedrock" => "amazon-bedrock",
        "aws-bedrock" => "amazon-bedrock",
        "azure-openai-responses" => "azure",
        "bedrock" => "amazon-bedrock",
        "cloudflare" => "cloudflare-workers-ai",
        "copilot" => "github-copilot",
        "fireworks" => "fireworks-ai",
        "gemini" => "google",
        "github-copilot" => "github-copilot",
        "google" => "google",
        "google-gemini" => "google",
        "hugging-face" => "huggingface",
        "huggingface" => "huggingface",
        "kimi-coding" => "kimi-for-coding",
        "llmstudio" => "lmstudio",
        "lm-studio" => "lmstudio",
        "moonshot" => "moonshotai",
        "open-code" => "opencode",
        "open-code-go" => "opencode-go",
        "openai-codex" => "openai",
        "together" => "togetherai",
        "together-ai" => "togetherai",
        "vercel-ai-gateway" => "vercel",
        "xiaomi-token-plan-ams" => "xiaomi",
        "xiaomi-token-plan-cn" => "xiaomi",
        "xiaomi-token-plan-sgp" => "xiaomi",
        "zai-coding-cn" => "zai-coding-plan",
        "zhipu" => "zhipuai",
        _ => return None,
    })
}

fn provider_logo_color_value(key: &str) -> Option<&'static str> {
    Some(match key {
        "amazon-bedrock" => "#ff9900",
        "modus" => "#863ff5",
        "anthropic" => "#d4a27f",
        "cerebras" => "#f05a28",
        "cloudflare" => "#f38020",
        "cloudflare-ai-gateway" => "#f38020",
        "cloudflare-workers-ai" => "#f38020",
        "deepseek" => "#4d8cff",
        "fireworks-ai" => "#ffb020",
        "google" => "#8ab4f8",
        "groq" => "#ff5a1f",
        "mistral" => "#ff7000",
        "openai" => "#10a37f",
        "openai-codex" => "var(--color-fg)",
        "openrouter" => "#8b8cff",
        "perplexity" => "#20b8cd",
        "vercel" => "var(--color-fg)",
        "xai" => "var(--color-fg)",
        "zai" => "#7dd3fc",
        _ => return None,
    })
}

pub fn resolve_provider_logo(
    available: &[String],
    provider: &str,
    name: Option<&str>,
) -> Option<String> {
    let provider_key = normalize_provider_logo_key(provider);
    let name_key = normalize_provider_logo_key(name.unwrap_or(""));
    let candidates = [
        provider_key.clone(),
        provider_logo_alias(&provider_key).unwrap_or("").to_string(),
        name_key.clone(),
        provider_logo_alias(&name_key).unwrap_or("").to_string(),
    ];
    for candidate in candidates
        .into_iter()
        .filter(|candidate| !candidate.is_empty())
    {
        if available.iter().any(|logo| logo == &candidate) {
            return Some(candidate);
        }
    }
    available
        .iter()
        .any(|logo| logo == "synthetic")
        .then(|| "synthetic".to_string())
}

pub fn provider_logo_fallback_label(provider: &str, name: Option<&str>) -> String {
    let source = name
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| provider.trim());
    source
        .chars()
        .next()
        .unwrap_or_default()
        .to_uppercase()
        .to_string()
}

pub fn hex_luminance(color: &str) -> Option<f64> {
    let raw = color.trim();
    let hex_part = raw.strip_prefix('#')?;
    let expanded = if hex_part.len() == 3 && hex_part.chars().all(|ch| ch.is_ascii_hexdigit()) {
        hex_part
            .chars()
            .map(|ch| format!("{ch}{ch}"))
            .collect::<String>()
    } else {
        hex_part.to_string()
    };
    if expanded.len() != 6 || !expanded.chars().all(|ch| ch.is_ascii_hexdigit()) {
        return None;
    }
    let channel = |offset: usize| {
        let value = u8::from_str_radix(&expanded[offset..offset + 2], 16).ok()? as f64 / 255.0;
        Some(if value <= 0.03928 {
            value / 12.92
        } else {
            ((value + 0.055) / 1.055).powf(2.4)
        })
    };
    let r = channel(0)?;
    let g = channel(2)?;
    let b = channel(4)?;
    Some(0.2126 * r + 0.7152 * g + 0.0722 * b)
}

pub fn resolve_provider_logo_fill(color: &str) -> String {
    if color.starts_with("var(") || color == "currentColor" {
        return color.to_string();
    }
    if let Some(luminance) = hex_luminance(color) {
        if luminance > 0.85 || luminance < 0.08 {
            return "var(--color-fg)".to_string();
        }
    }
    color.to_string()
}

pub fn provider_logo_color(provider: &str, logo_key: &str) -> String {
    let key = normalize_provider_logo_key(provider);
    let raw = provider_logo_color_value(&key)
        .or_else(|| provider_logo_color_value(logo_key))
        .unwrap_or("currentColor");
    resolve_provider_logo_fill(raw)
}

fn update_action(id: &str, label: &str) -> serde_json::Value {
    serde_json::json!({ "id": id, "label": label })
}

pub fn update_toast_content(state: &serde_json::Value) -> serde_json::Value {
    let status = state
        .get("status")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let version = state
        .get("version")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    match status {
        "idle" | "checking" => serde_json::Value::Null,
        "available" => {
            let action =
                if state.get("action").and_then(serde_json::Value::as_str) == Some("install") {
                    update_action("install", "Install")
                } else {
                    update_action("openReleasePage", "Download")
                };
            serde_json::json!({
                "title": format!("New version {version} available"),
                "tone": "info",
                "actions": [action],
                "dismissible": true,
                "breathe": true,
            })
        }
        "downloading" => serde_json::json!({
            "title": format!("Downloading {version}"),
            "progress": state.get("percent").cloned().unwrap_or(serde_json::Value::Null),
            "tone": "info",
            "actions": [],
            "dismissible": false,
        }),
        "ready" | "installing" => serde_json::json!({
            "title": "Restarting to update…",
            "busy": true,
            "tone": "info",
            "actions": [],
            "dismissible": false,
        }),
        "waiting-for-agents" => serde_json::json!({
            "title": "Restarts when the agent finishes",
            "detail": format!("Version {version} is ready."),
            "tone": "info",
            "actions": [update_action("restartNow", "Restart now")],
            "dismissible": false,
        }),
        "failed" => {
            if state
                .get("appliesOnQuit")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false)
            {
                return serde_json::json!({
                    "title": "The update will be applied when Modus closes",
                    "detail": format!("Version {version} is ready."),
                    "tone": "info",
                    "actions": [],
                    "dismissible": true,
                });
            }
            let page_only = state.get("action").and_then(serde_json::Value::as_str)
                == Some("download-page")
                || !state
                    .get("retryable")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false);
            let actions = if page_only {
                vec![update_action("openReleasePage", "Download")]
            } else {
                vec![update_action("retry", "Try again")]
            };
            let mut result = serde_json::json!({
                "title": format!("Couldn't update to {version}"),
                "tone": "danger",
                "actions": actions,
                "dismissible": true,
            });
            if page_only {
                result["detail"] =
                    serde_json::Value::String("Download it from the release page.".to_string());
            }
            result
        }
        _ => serde_json::Value::Null,
    }
}

pub fn normalize_plan(plan: &serde_json::Value) -> serde_json::Value {
    if plan.get("blocks").is_some()
        && plan.get("todos").is_some()
        && plan.get("buildStatus").is_some()
        && plan.get("overview").is_some()
    {
        return plan.clone();
    }
    let mut result = plan.clone();
    if result.get("blocks").is_none() {
        result["blocks"] = serde_json::json!([{ "type": "markdown", "content": plan.get("content").cloned().unwrap_or(serde_json::Value::Null) }]);
    }
    if result.get("overview").is_none() {
        result["overview"] = serde_json::Value::String(String::new());
    }
    if result.get("todos").is_none() {
        result["todos"] = serde_json::json!([]);
    }
    if result.get("buildStatus").is_none() {
        result["buildStatus"] = serde_json::Value::String("not_built".to_string());
    }
    result
}

pub fn effective_build_status(
    plan: &serde_json::Value,
    session_working: bool,
) -> serde_json::Value {
    let status = plan
        .get("buildStatus")
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    if status.as_str() == Some("building") && !session_working {
        serde_json::Value::String("not_built".to_string())
    } else {
        status
    }
}

fn required_check_label(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "tests" => "Tests",
        "typecheck" => "Typecheck",
        "lint" => "Lint",
        "build" => "Build",
        _ => return None,
    })
}

fn evidence_string<'a>(item: &'a serde_json::Value, key: &str) -> Option<&'a str> {
    item.get(key).and_then(serde_json::Value::as_str)
}

pub fn criterion_evidence_status(
    status: &str,
    evidence: &[serde_json::Value],
    required_check_kinds: &[String],
    current_workspace_revision: Option<&str>,
) -> &'static str {
    if status != "passed" {
        return match status {
            "failed" => "failed",
            "skipped" => "skipped",
            "blocked" => "blocked",
            _ => "pending",
        };
    }
    let latest_run_id = evidence
        .last()
        .and_then(|item| evidence_string(item, "runId"));
    let Some(latest_run_id) = latest_run_id else {
        return "unverified";
    };
    if evidence
        .iter()
        .any(|item| evidence_string(item, "runId") != Some(latest_run_id))
    {
        return "unverified";
    }
    if evidence
        .iter()
        .any(|item| evidence_string(item, "status") != Some("passed"))
    {
        if evidence
            .iter()
            .any(|item| evidence_string(item, "status") == Some("failed"))
        {
            return "failed";
        }
        if evidence
            .iter()
            .any(|item| evidence_string(item, "status") == Some("skipped"))
        {
            return "skipped";
        }
        return "unverified";
    }
    if !required_check_kinds.is_empty()
        && (current_workspace_revision.is_none()
            || evidence
                .iter()
                .any(|item| evidence_string(item, "revision") != current_workspace_revision))
    {
        return "unverified";
    }
    for kind in required_check_kinds {
        let Some(label) = required_check_label(kind) else {
            return "unverified";
        };
        let has_evidence = evidence.iter().any(|item| {
            evidence_string(item, "kind") == Some("check")
                && evidence_string(item, "label") == Some(label)
                && evidence_string(item, "runId") == Some(latest_run_id)
                && evidence_string(item, "status") == Some("passed")
        });
        if !has_evidence {
            return "unverified";
        }
    }
    "passed"
}

pub fn branch_menu_groups(
    locals: &[serde_json::Value],
    remotes: &[serde_json::Value],
    current: Option<&str>,
    busy: Option<&str>,
) -> Vec<serde_json::Value> {
    let mut local_items = Vec::new();
    for branch in locals {
        let name = branch
            .get("name")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        let mut item = serde_json::json!({
            "value": format!("local:{name}"),
            "label": if busy == Some(name) { format!("{name}…") } else { name.to_string() },
        });
        if branch
            .get("worktreePath")
            .and_then(serde_json::Value::as_str)
            .is_some()
        {
            item["meta"] = serde_json::Value::String("worktree".to_string());
        }
        if current == Some(name) {
            item["current"] = serde_json::Value::Bool(true);
        }
        local_items.push(item);
    }
    if local_items.is_empty() {
        local_items.push(serde_json::json!({
            "value": "local:none",
            "label": "No local branches",
            "disabled": true,
        }));
    }
    let mut groups = vec![serde_json::json!({ "label": "Local", "items": local_items })];
    if !remotes.is_empty() {
        groups.push(serde_json::json!({
            "label": "Remote",
            "items": remotes.iter().map(|branch| {
                let name = branch.get("name").and_then(serde_json::Value::as_str).unwrap_or("");
                serde_json::json!({
                    "value": format!("remote:{name}"),
                    "label": name,
                    "meta": "remote",
                })
            }).collect::<Vec<_>>(),
        }));
    }
    let worktrees = locals
        .iter()
        .filter(|branch| {
            branch
                .get("worktreePath")
                .and_then(serde_json::Value::as_str)
                .is_some()
        })
        .map(|branch| {
            let name = branch
                .get("name")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            serde_json::json!({
                "value": format!("worktree:{name}"),
                "label": name,
                "meta": "linked",
            })
        })
        .collect::<Vec<_>>();
    if !worktrees.is_empty() {
        groups.push(serde_json::json!({ "label": "Worktrees", "items": worktrees }));
    }
    groups
}

pub fn branch_name_from_value(value: &str) -> Option<String> {
    if value.ends_with(":none") {
        return None;
    }
    for prefix in ["local:", "remote:", "worktree:"] {
        if let Some(name) = value.strip_prefix(prefix) {
            return (!name.is_empty()).then(|| name.to_string());
        }
    }
    (!value.is_empty()).then(|| value.to_string())
}

fn utf16_prefix(text: &str, length: usize) -> String {
    let mut units = 0usize;
    let mut end = text.len();
    for (byte_index, ch) in text.char_indices() {
        if units >= length {
            end = byte_index;
            break;
        }
        units += ch.len_utf16();
        if units > length {
            end = byte_index + ch.len_utf8();
            break;
        }
    }
    if units < length {
        end = text.len();
    }
    text[..end].to_string()
}

fn short_member_id(session_id: &str, length: usize) -> String {
    let compact = session_id
        .chars()
        .filter(|ch| ch.is_alphanumeric())
        .collect::<String>()
        .to_lowercase();
    let source = if compact.is_empty() {
        session_id.to_string()
    } else {
        compact
    };
    utf16_prefix(&source, length)
}

pub fn member_label_text(label: &serde_json::Value) -> String {
    let title = label
        .get("title")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    if let Some(suffix) = label.get("suffix").and_then(serde_json::Value::as_str) {
        format!("{title} · {suffix}")
    } else {
        title.to_string()
    }
}

pub fn member_labels(members: &[serde_json::Value]) -> serde_json::Value {
    let mut by_title: std::collections::BTreeMap<String, Vec<(String, String)>> =
        std::collections::BTreeMap::new();
    for member in members {
        let session_id = member
            .get("sessionId")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_string();
        let raw_title = member
            .get("title")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim();
        let title = if raw_title.is_empty() {
            session_id.clone()
        } else {
            raw_title.to_string()
        };
        by_title
            .entry(title.to_lowercase())
            .or_default()
            .push((session_id, title));
    }
    let mut labels = serde_json::Map::new();
    for same in by_title.values() {
        if same.len() == 1 {
            let (session_id, title) = &same[0];
            labels.insert(session_id.clone(), serde_json::json!({ "title": title }));
            continue;
        }
        let longest = same
            .iter()
            .map(|(session_id, _)| session_id.encode_utf16().count())
            .max()
            .unwrap_or(0);
        let mut length = 4usize;
        while length < longest {
            let mut prefixes = std::collections::BTreeSet::new();
            for (session_id, _) in same {
                prefixes.insert(short_member_id(session_id, length));
            }
            if prefixes.len() == same.len() {
                break;
            }
            length += 1;
        }
        for (session_id, title) in same {
            labels.insert(
                session_id.clone(),
                serde_json::json!({
                    "title": title,
                    "suffix": short_member_id(session_id, length),
                }),
            );
        }
    }
    serde_json::Value::Object(labels)
}

fn byte_index_for_utf16(text: &str, utf16_index: usize) -> Option<usize> {
    if utf16_index == 0 {
        return Some(0);
    }
    let mut units = 0usize;
    for (byte_index, ch) in text.char_indices() {
        if units == utf16_index {
            return Some(byte_index);
        }
        units += ch.len_utf16();
        if units == utf16_index {
            return Some(byte_index + ch.len_utf8());
        }
        if units > utf16_index {
            return None;
        }
    }
    (units == utf16_index).then_some(text.len())
}

pub fn active_mention_query(text: &str, caret_index: usize) -> serde_json::Value {
    let Some(byte_end) = byte_index_for_utf16(text, caret_index) else {
        return serde_json::Value::Null;
    };
    let before = &text[..byte_end];
    let mut token_start = before.len();
    for (byte_index, ch) in before.char_indices().rev() {
        if !ch.is_whitespace() && ch != '@' {
            token_start = byte_index;
            continue;
        }
        if ch != '@' {
            return serde_json::Value::Null;
        }
        let starts_token = byte_index == 0
            || before[..byte_index]
                .chars()
                .next_back()
                .is_some_and(char::is_whitespace);
        if !starts_token {
            return serde_json::Value::Null;
        }
        let query = &before[token_start..];
        return serde_json::json!({
            "start": utf16_len(&before[..byte_index]),
            "query": query,
        });
    }
    serde_json::Value::Null
}

fn mention_suggestion(
    member: &serde_json::Value,
    duplicate_title: bool,
    suffix: Option<&str>,
    rank: isize,
) -> serde_json::Value {
    let session_id = member
        .get("sessionId")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string();
    let raw_title = member
        .get("title")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .trim();
    let title = if raw_title.is_empty() {
        session_id.clone()
    } else {
        raw_title.to_string()
    };
    let insert = if duplicate_title {
        session_id.clone()
    } else {
        title.clone()
    };
    let mut result = serde_json::json!({
        "sessionId": session_id,
        "title": title,
        "insert": insert,
        "duplicateTitle": duplicate_title,
        "rank": rank,
    });
    if duplicate_title {
        if let Some(suffix) = suffix {
            result["suffix"] = serde_json::Value::String(suffix.to_string());
        }
    }
    result
}

pub fn mention_suggestions(query: &str, members: &[serde_json::Value]) -> Vec<serde_json::Value> {
    let labels = member_labels(members);
    let mut counts: std::collections::BTreeMap<String, usize> = std::collections::BTreeMap::new();
    for member in members {
        let key = member
            .get("title")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim()
            .to_lowercase();
        *counts.entry(key).or_default() += 1;
    }
    let needle = query.to_lowercase();
    let mut rows: Vec<(usize, serde_json::Value, isize, bool)> = members
        .iter()
        .enumerate()
        .map(|(index, member)| {
            let session_id = member
                .get("sessionId")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("")
                .to_string();
            let raw_title = member
                .get("title")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("")
                .trim();
            let title = if raw_title.is_empty() {
                session_id.clone()
            } else {
                raw_title.to_string()
            };
            let count_key = raw_title.to_lowercase();
            let duplicate_title = counts.get(&count_key).copied().unwrap_or(0) > 1;
            let title_key = title.to_lowercase();
            let rank = title_key
                .find(&needle)
                .map(|pos| utf16_len(&title_key[..pos]) as isize)
                .unwrap_or(-1);
            let session_prefix = session_id.to_lowercase().starts_with(&needle);
            let suffix = labels
                .get(&session_id)
                .and_then(|label| label.get("suffix"))
                .and_then(serde_json::Value::as_str);
            (
                index,
                mention_suggestion(member, duplicate_title, suffix, rank),
                rank,
                session_prefix,
            )
        })
        .filter(|(_, _, rank, session_prefix)| *rank >= 0 || *session_prefix)
        .collect();
    rows.sort_by_key(|(index, _, rank, _)| (if *rank < 0 { 1 } else { *rank }, *index));
    rows.into_iter()
        .map(|(_, mut item, _, _)| {
            if let serde_json::Value::Object(map) = &mut item {
                map.remove("rank");
            }
            item
        })
        .collect()
}

#[derive(Clone)]
struct MentionHandle {
    handle: String,
    session_ids: Vec<String>,
    label: String,
}

fn mention_handles(members: &[serde_json::Value]) -> Vec<MentionHandle> {
    let labels = member_labels(members);
    let mut title_handles: Vec<(String, MentionHandle)> = Vec::new();
    for member in members {
        let session_id = member
            .get("sessionId")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_string();
        let title = member
            .get("title")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if title.is_empty() {
            continue;
        }
        let key = title.to_lowercase();
        if let Some((_, handle)) = title_handles
            .iter_mut()
            .find(|(existing, _)| *existing == key)
        {
            handle.session_ids.push(session_id);
        } else {
            title_handles.push((
                key,
                MentionHandle {
                    handle: title.clone(),
                    session_ids: vec![session_id],
                    label: title,
                },
            ));
        }
    }
    let mut handles: Vec<MentionHandle> = title_handles
        .into_iter()
        .map(|(_, handle)| handle)
        .collect();
    for member in members {
        let session_id = member
            .get("sessionId")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_string();
        let fallback = member
            .get("title")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim();
        let label = labels
            .get(&session_id)
            .map(member_label_text)
            .unwrap_or_else(|| {
                if fallback.is_empty() {
                    session_id.clone()
                } else {
                    fallback.to_string()
                }
            });
        handles.push(MentionHandle {
            handle: session_id.clone(),
            session_ids: vec![session_id],
            label,
        });
    }
    handles.sort_by(|a, b| utf16_len(&b.handle).cmp(&utf16_len(&a.handle)));
    handles
}

fn chars_equal_insensitive(left: char, right: char) -> bool {
    left.to_lowercase().eq(right.to_lowercase())
}

fn mention_match_end(text: &str, at: usize, handle: &str) -> Option<usize> {
    if text.as_bytes().get(at) != Some(&b'@') {
        return None;
    }
    let mut cursor = at + 1;
    for expected in handle.chars() {
        let actual = text.get(cursor..)?.chars().next()?;
        if !chars_equal_insensitive(actual, expected) {
            return None;
        }
        cursor += actual.len_utf8();
    }
    if text[cursor..]
        .chars()
        .next()
        .is_some_and(|ch| ch.is_alphanumeric() || matches!(ch, '_' | '-'))
    {
        return None;
    }
    Some(cursor)
}

fn split_mentions_in_text(text: &str, members: &[serde_json::Value]) -> Vec<serde_json::Value> {
    let mut taken: Vec<(usize, usize, MentionHandle)> = Vec::new();
    for handle in mention_handles(members) {
        if handle.handle.trim().is_empty() {
            continue;
        }
        for (at, ch) in text.char_indices() {
            if ch != '@' {
                continue;
            }
            let Some(end) = mention_match_end(text, at, &handle.handle) else {
                continue;
            };
            if taken
                .iter()
                .any(|(start, taken_end, _)| at < *taken_end && end > *start)
            {
                continue;
            }
            taken.push((at, end, handle.clone()));
        }
    }
    taken.sort_by_key(|(start, _, _)| *start);
    let mut segments = Vec::new();
    let mut cursor = 0usize;
    for (start, end, handle) in taken {
        if start > cursor {
            segments.push(serde_json::json!({ "kind": "text", "text": &text[cursor..start] }));
        }
        segments.push(serde_json::json!({
            "kind": "mention",
            "text": &text[start..end],
            "sessionIds": handle.session_ids,
            "label": handle.label,
        }));
        cursor = end;
    }
    if cursor < text.len() {
        segments.push(serde_json::json!({ "kind": "text", "text": &text[cursor..] }));
    }
    segments
}

pub fn split_mentions(text: &str, members: &[serde_json::Value]) -> Vec<serde_json::Value> {
    split_mentions_in_text(text, members)
}

pub fn mention_href(session_ids: &[String]) -> String {
    let encoded = session_ids
        .iter()
        .map(|id| encode_uri_component(id))
        .collect::<Vec<_>>()
        .join(",");
    format!("https://modus.workspace/mention?id={encoded}")
}

pub fn is_mention_href(href: Option<&str>) -> bool {
    href.is_some_and(|value| value.starts_with("https://modus.workspace/mention?"))
}

fn escape_markdown_label(text: &str) -> String {
    let mut escaped = String::new();
    for ch in text.chars() {
        if matches!(ch, '[' | ']' | '\\') {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    escaped
}
fn find_code_end(markdown: &str, start: usize) -> Option<usize> {
    let rest = markdown.get(start..)?;
    if rest.starts_with("```") {
        let search_from = start + 3;
        if let Some(relative) = markdown.get(search_from..)?.find("```") {
            Some(search_from + relative + 3)
        } else {
            Some(markdown.len())
        }
    } else if rest.starts_with('`') {
        let mut cursor = start + 1;
        for (relative, ch) in markdown.get(start + 1..)?.char_indices() {
            if ch == '`' {
                return Some(start + 1 + relative + 1);
            }
            if ch == '\n' {
                return None;
            }
            cursor = start + 1 + relative;
        }
        let _ = cursor;
        None
    } else {
        None
    }
}

fn markdown_code_parts(markdown: &str) -> Vec<(String, bool)> {
    let mut parts = Vec::new();
    let mut plain_start = 0usize;
    let mut cursor = 0usize;
    while cursor < markdown.len() {
        let Some(ch) = markdown[cursor..].chars().next() else {
            break;
        };
        if ch != '`' {
            cursor += ch.len_utf8();
            continue;
        }
        if let Some(end) = find_code_end(markdown, cursor) {
            if plain_start < cursor {
                parts.push((markdown[plain_start..cursor].to_string(), false));
            }
            parts.push((markdown[cursor..end].to_string(), true));
            cursor = end;
            plain_start = end;
        } else {
            cursor += ch.len_utf8();
        }
    }
    if plain_start < markdown.len() {
        parts.push((markdown[plain_start..].to_string(), false));
    }
    parts
}

pub fn link_mentions_in_markdown(markdown: &str, members: &[serde_json::Value]) -> String {
    markdown_code_parts(markdown)
        .into_iter()
        .map(|(part, is_code)| {
            if is_code {
                part
            } else {
                split_mentions_in_text(&part, members)
                    .into_iter()
                    .map(|segment| {
                        if segment.get("kind").and_then(serde_json::Value::as_str)
                            == Some("mention")
                        {
                            let label = segment
                                .get("label")
                                .and_then(serde_json::Value::as_str)
                                .unwrap_or("");
                            let ids = segment
                                .get("sessionIds")
                                .and_then(serde_json::Value::as_array)
                                .map(|ids| {
                                    ids.iter()
                                        .filter_map(serde_json::Value::as_str)
                                        .map(str::to_string)
                                        .collect::<Vec<_>>()
                                })
                                .unwrap_or_default();
                            format!(
                                "[@{}]({})",
                                escape_markdown_label(label),
                                mention_href(&ids)
                            )
                        } else {
                            segment
                                .get("text")
                                .and_then(serde_json::Value::as_str)
                                .unwrap_or("")
                                .to_string()
                        }
                    })
                    .collect::<String>()
            }
        })
        .collect()
}

fn fold_without_diacritics(text: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    text.nfd()
        .filter(|ch| !unicode_normalization::char::is_combining_mark(*ch))
        .collect()
}

pub fn filter_settings_nav(items: &[serde_json::Value], query: &str) -> Vec<serde_json::Value> {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return items.to_vec();
    }
    let needle_folded = fold_without_diacritics(&needle);
    items
        .iter()
        .filter(|item| {
            let label_lower = item
                .get("label")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("")
                .to_lowercase();
            label_lower.contains(&needle)
                || fold_without_diacritics(&label_lower).contains(&needle_folded)
        })
        .cloned()
        .collect()
}

pub fn group_settings_nav(
    items: &[serde_json::Value],
    groups: &[serde_json::Value],
) -> Vec<serde_json::Value> {
    groups
        .iter()
        .map(|group| {
            let id = group
                .get("id")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            let grouped = items
                .iter()
                .filter(|item| item.get("group").and_then(serde_json::Value::as_str) == Some(id))
                .cloned()
                .collect::<Vec<_>>();
            serde_json::json!({ "group": group, "items": grouped })
        })
        .collect()
}

pub fn has_live_files_watch(watch: bool, unwatch: bool, on_changed: bool) -> bool {
    watch && unwatch && on_changed
}

pub fn should_skip_pdf_refit(last_fit_width: f64, fit_width: f64, epsilon: f64) -> bool {
    last_fit_width > 0.0 && (fit_width - last_fit_width).abs() < epsilon
}

pub fn group_provider_models(
    models: &[serde_json::Value],
    labels: &serde_json::Value,
) -> Vec<serde_json::Value> {
    let enabled = models
        .iter()
        .filter(|model| model.get("enabled").and_then(serde_json::Value::as_bool) == Some(true))
        .cloned()
        .collect::<Vec<_>>();
    let thinking = models
        .iter()
        .filter(|model| {
            model.get("enabled").and_then(serde_json::Value::as_bool) != Some(true)
                && model.get("reasoning").and_then(serde_json::Value::as_bool) == Some(true)
        })
        .cloned()
        .collect::<Vec<_>>();
    let standard = models
        .iter()
        .filter(|model| {
            model.get("enabled").and_then(serde_json::Value::as_bool) != Some(true)
                && model.get("reasoning").and_then(serde_json::Value::as_bool) != Some(true)
        })
        .cloned()
        .collect::<Vec<_>>();
    [
        ("enabled", enabled),
        ("thinking", thinking),
        ("standard", standard),
    ]
    .into_iter()
    .filter(|(_, models)| !models.is_empty())
    .map(|(id, models)| {
        serde_json::json!({
            "id": id,
            "title": labels.get(format!("{id}Title")).cloned().unwrap_or(serde_json::Value::Null),
            "description": labels.get(format!("{id}Description")).cloned().unwrap_or(serde_json::Value::Null),
            "models": models,
        })
    })
    .collect()
}

pub fn restore_queued_to_draft(
    draft: &serde_json::Value,
    restored: &[serde_json::Value],
    id_base: u64,
) -> serde_json::Value {
    if restored.is_empty() {
        return draft.clone();
    }
    let mut result = draft.clone();
    let queued_text = restored
        .iter()
        .filter_map(|item| item.get("text").and_then(serde_json::Value::as_str))
        .filter(|text| !text.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    let draft_value = draft
        .get("value")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let value = [queued_text.as_str(), draft_value]
        .into_iter()
        .filter(|text| !text.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    let mut images = Vec::new();
    for (item_index, item) in restored.iter().enumerate() {
        let attachments = item
            .get("attachments")
            .and_then(serde_json::Value::as_array)
            .cloned()
            .unwrap_or_default();
        for (index, image) in attachments.iter().enumerate() {
            let mime_type = image
                .get("mimeType")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            let data = image
                .get("data")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            images.push(serde_json::json!({
                "id": format!("restored-{id_base}-{item_index}-{index}"),
                "name": image.get("name").and_then(serde_json::Value::as_str).unwrap_or(&format!("image-{}", index + 1)),
                "mimeType": mime_type,
                "dataUrl": format!("data:{mime_type};base64,{data}"),
            }));
        }
    }
    if let Some(existing) = draft.get("images").and_then(serde_json::Value::as_array) {
        images.extend(existing.iter().cloned());
    }
    if let Some(parts) = draft.get("parts").and_then(serde_json::Value::as_array) {
        let mut next_parts = parts.clone();
        if !next_parts.is_empty() && !queued_text.is_empty() {
            if next_parts[0]
                .get("type")
                .and_then(serde_json::Value::as_str)
                == Some("text")
            {
                let first_text = next_parts[0]
                    .get("text")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("");
                next_parts[0]["text"] = serde_json::Value::String(
                    [queued_text.as_str(), first_text]
                        .into_iter()
                        .filter(|text| !text.is_empty())
                        .collect::<Vec<_>>()
                        .join("\n\n"),
                );
            } else {
                next_parts.insert(
                    0,
                    serde_json::json!({ "type": "text", "text": format!("{queued_text}\n\n") }),
                );
            }
        }
        result["parts"] = serde_json::Value::Array(next_parts);
    }
    result["value"] = serde_json::Value::String(value);
    result["images"] = serde_json::Value::Array(images);
    result
}

pub fn lookup_model<'a>(
    models: &'a [serde_json::Value],
    model_id: Option<&str>,
) -> Option<&'a serde_json::Value> {
    let model_id = model_id?;
    if model_id.is_empty() || models.is_empty() {
        return None;
    }
    models
        .iter()
        .find(|model| model.get("id").and_then(serde_json::Value::as_str) == Some(model_id))
}

pub fn model_thinking_options(model: &serde_json::Value) -> Vec<serde_json::Value> {
    if let Some(options) = model
        .get("thinkingOptions")
        .and_then(serde_json::Value::as_array)
    {
        if !options.is_empty() {
            return options.clone();
        }
    }
    let levels = model
        .get("thinkingLevels")
        .and_then(serde_json::Value::as_array)
        .filter(|levels| !levels.is_empty())
        .cloned()
        .unwrap_or_else(|| {
            vec![
                model
                    .get("thinkingLevel")
                    .cloned()
                    .unwrap_or(serde_json::Value::Null),
            ]
        });
    levels
        .into_iter()
        .map(|level| {
            let text = level.as_str().unwrap_or("").to_string();
            serde_json::json!({ "value": text, "label": text, "level": level })
        })
        .collect()
}

pub fn selected_thinking_option(model: &serde_json::Value) -> serde_json::Value {
    let options = model_thinking_options(model);
    let variant = model
        .get("thinkingVariant")
        .and_then(serde_json::Value::as_str);
    let level = model
        .get("thinkingLevel")
        .and_then(serde_json::Value::as_str);
    options
        .iter()
        .find(|option| {
            variant.is_some() && option.get("value").and_then(serde_json::Value::as_str) == variant
        })
        .or_else(|| {
            options.iter().find(|option| {
                level.is_some() && option.get("level").and_then(serde_json::Value::as_str) == level
            })
        })
        .or_else(|| options.first())
        .cloned()
        .unwrap_or_else(|| serde_json::json!({ "value": "off", "label": "off", "level": "off" }))
}

fn js_number(text: Option<&str>) -> Option<f64> {
    let trimmed = text?.trim();
    if trimmed.is_empty() {
        return Some(0.0);
    }
    if let Some(hex) = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
    {
        return u64::from_str_radix(hex, 16).ok().map(|value| value as f64);
    }
    trimmed.parse::<f64>().ok()
}

fn format_integer_en_grouped(value: i64) -> String {
    let negative = value < 0;
    let digits = value.unsigned_abs().to_string();
    let mut groups = Vec::new();
    let mut end = digits.len();
    while end > 3 {
        groups.push(&digits[end - 3..end]);
        end -= 3;
    }
    groups.push(&digits[..end]);
    let mut output = if negative {
        "-".to_string()
    } else {
        String::new()
    };
    output.push_str(&groups.into_iter().rev().collect::<Vec<_>>().join(","));
    output
}

pub fn selected_thinking_label(model: &serde_json::Value) -> String {
    if model
        .get("thinkingBudget")
        .is_some_and(|value| !value.is_null())
    {
        let tokens = js_number(
            model
                .get("thinkingVariant")
                .and_then(serde_json::Value::as_str),
        );
        let level = model
            .get("thinkingLevel")
            .and_then(serde_json::Value::as_str);
        if level != Some("off")
            && tokens.is_some_and(|value| {
                value.fract() == 0.0 && value.abs() <= 9.007_199_254_740_991e15
            })
        {
            return format!(
                "{} tokens",
                format_integer_en_grouped(tokens.unwrap() as i64)
            );
        }
        return "Off".to_string();
    }
    selected_thinking_option(model)
        .get("label")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string()
}

pub fn model_identity_label(model: &serde_json::Value) -> String {
    let name = model
        .get("name")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    if model
        .get("supportsThinking")
        .and_then(serde_json::Value::as_bool)
        != Some(true)
    {
        return name.to_string();
    }
    let thinking = selected_thinking_label(model);
    if thinking.is_empty() || thinking == "Off" {
        name.to_string()
    } else {
        format!("{name} {thinking}")
    }
}

pub fn resolve_group_room_locale(tag: Option<&str>) -> &'static str {
    let raw = tag.unwrap_or("").trim().to_lowercase().replace('_', "-");
    if raw.starts_with("pt") {
        "pt"
    } else if raw.starts_with("zh") {
        "zh"
    } else {
        "en"
    }
}

pub fn lookup_catalog_text(
    english: &serde_json::Value,
    localized: Option<&serde_json::Value>,
    key: &str,
) -> String {
    if let Some(value) = localized
        .and_then(|table| table.get(key))
        .and_then(serde_json::Value::as_str)
        .filter(|value| !value.is_empty())
    {
        return value.to_string();
    }
    english
        .get(key)
        .and_then(serde_json::Value::as_str)
        .unwrap_or(key)
        .to_string()
}

pub fn fill_catalog_text(template: &str, vars: Option<&serde_json::Value>) -> String {
    let Some(vars) = vars.and_then(serde_json::Value::as_object) else {
        return template.to_string();
    };
    regex::Regex::new(r"\{(\w+)\}")
        .expect("placeholder regex")
        .replace_all(template, |captures: &regex::Captures<'_>| {
            let whole = captures.get(0).expect("whole").as_str();
            let name = captures.get(1).expect("name").as_str();
            vars.get(name)
                .and_then(|value| {
                    value
                        .as_str()
                        .map(ToOwned::to_owned)
                        .or_else(|| value.as_f64().map(|v| v.to_string()))
                })
                .unwrap_or_else(|| whole.to_string())
        })
        .into_owned()
}

fn strip_one_at(name: &str) -> &str {
    name.strip_prefix('@').unwrap_or(name)
}

fn room_label(locale: &str, key: &str) -> &'static str {
    match (locale, key) {
        ("pt", "thinking") => "Pensando…",
        ("pt", "waitingOnModel") => "Aguardando o modelo…",
        ("pt", "exploring") => "Explorando…",
        ("pt", "reading") => "Lendo arquivos…",
        ("pt", "runningTests") => "Executando testes…",
        ("pt", "reviewing") => "Revisando…",
        ("pt", "writing") => "Escrevendo…",
        ("pt", "implementing") => "Implementando…",
        ("pt", "working") => "Trabalhando…",
        ("pt", "queued") => "Na fila…",
        ("pt", "waiting") => "Aguardando…",
        ("pt", "waitingForYou") => "Aguardando você…",
        ("pt", "stillWorking") => "Ainda trabalhando…",
        ("pt", "ready") => "Pronto para você",
        ("pt", "done") => "Concluído",
        ("pt", "failed") => "Falhou",
        ("pt", "stopped") => "Parado",
        ("zh", "thinking") => "思考中…",
        ("zh", "waitingOnModel") => "等待模型…",
        ("zh", "exploring") => "探索中…",
        ("zh", "reading") => "读取文件…",
        ("zh", "runningTests") => "运行测试…",
        ("zh", "reviewing") => "审查中…",
        ("zh", "writing") => "撰写中…",
        ("zh", "implementing") => "实现中…",
        ("zh", "working") => "工作中…",
        ("zh", "queued") => "排队中…",
        ("zh", "waiting") => "等待中…",
        ("zh", "waitingForYou") => "等待你…",
        ("zh", "stillWorking") => "仍在工作…",
        ("zh", "ready") => "等待你确认",
        ("zh", "done") => "完成",
        ("zh", "failed") => "失败",
        ("zh", "stopped") => "已停止",
        (_, "thinking") => "Thinking…",
        (_, "waitingOnModel") => "Waiting on model…",
        (_, "exploring") => "Exploring…",
        (_, "reading") => "Reading files…",
        (_, "runningTests") => "Running tests…",
        (_, "reviewing") => "Reviewing…",
        (_, "writing") => "Writing…",
        (_, "implementing") => "Implementing…",
        (_, "working") => "Working…",
        (_, "queued") => "Queued…",
        (_, "waiting") => "Waiting…",
        (_, "waitingForYou") => "Waiting for you…",
        (_, "stillWorking") => "Still working…",
        (_, "ready") => "Ready for you",
        (_, "done") => "Done",
        (_, "failed") => "Failed",
        (_, "stopped") => "Stopped",
        _ => "",
    }
}

pub fn group_room_label(key: &str, locale: Option<&str>) -> String {
    room_label(resolve_group_room_locale(locale), key).to_string()
}

pub fn group_waiting_for_agent_label(name: &str, locale: Option<&str>) -> String {
    let stripped = strip_one_at(name).trim();
    let clean = if stripped.is_empty() { "…" } else { stripped };
    match resolve_group_room_locale(locale) {
        "pt" => format!("Aguardando @{clean}…"),
        "zh" => format!("等待 @{clean}…"),
        _ => format!("Waiting for @{clean}…"),
    }
}

pub fn group_agent_working_label(names: &[String], locale: Option<&str>) -> String {
    let catalog = resolve_group_room_locale(locale);
    let cleaned: Vec<String> = names
        .iter()
        .map(|name| strip_one_at(name).trim().to_string())
        .filter(|name| !name.is_empty())
        .collect();
    if cleaned.is_empty() {
        return group_room_label("working", locale);
    }
    if cleaned.len() == 1 {
        return match catalog {
            "pt" => format!("{} está a trabalhar…", cleaned[0]),
            "zh" => format!("{} 工作中…", cleaned[0]),
            _ => format!("{} is working…", cleaned[0]),
        };
    }
    let last = cleaned.last().expect("nonempty names");
    let first = cleaned[..cleaned.len() - 1].join(", ");
    let list = match catalog {
        "zh" => cleaned.join("、"),
        "pt" => format!("{first} e {last}"),
        _ => format!("{first} and {last}"),
    };
    match catalog {
        "pt" => format!("{list} estão a trabalhar…"),
        "zh" => format!("{list} 工作中…"),
        _ => format!("{list} are working…"),
    }
}

pub fn thinking_state_key_from_live(input: &serde_json::Value) -> &'static str {
    if input
        .get("stillWorking")
        .and_then(serde_json::Value::as_bool)
        == Some(true)
    {
        return "stillWorking";
    }
    let phase = input
        .get("phase")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .trim()
        .to_lowercase();
    let activity = input
        .get("activity")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_lowercase();
    let presence = input
        .get("presenceState")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_lowercase();
    if presence == "waiting_for_agent" || phase == "waiting" {
        return "waiting";
    }
    if presence == "blocked" || phase.contains("waiting for you") {
        return "waitingForYou";
    }
    if presence == "queued" || phase == "queued" {
        return "queued";
    }
    if regex::Regex::new(r"test|vitest|jest|pytest|spec")
        .expect("test regex")
        .is_match(&activity)
        || phase.contains("test")
    {
        return "runningTests";
    }
    if presence == "exploring" || phase.starts_with("explor") {
        return "exploring";
    }
    if presence == "reviewing" || phase.starts_with("review") {
        return "reviewing";
    }
    if presence == "running_tool" || phase.starts_with("implement") || phase == "working" {
        if regex::Regex::new(r"read|search|list|find|grep|glob")
            .expect("explore regex")
            .is_match(&activity)
        {
            return "exploring";
        }
        if activity.contains("read") {
            return "reading";
        }
        if regex::Regex::new(r"edit|writ|patch|bash|run|implement")
            .expect("implement regex")
            .is_match(&activity)
        {
            return "implementing";
        }
        return "working";
    }
    if presence == "writing" || phase.starts_with("writ") {
        return "writing";
    }
    if phase.starts_with("read")
        || regex::Regex::new(r"read|file")
            .expect("read regex")
            .is_match(&activity)
    {
        return "reading";
    }
    if phase == "done" {
        return "done";
    }
    if phase == "failed" {
        return "failed";
    }
    if phase == "stopped" {
        return "stopped";
    }
    "waitingOnModel"
}

pub fn group_status_label(key: &str, locale: Option<&str>) -> String {
    if matches!(key, "queued" | "waitingForYou" | "failed") {
        let label = group_room_label(key, locale);
        return label.strip_suffix('…').unwrap_or(&label).to_string();
    }
    match (resolve_group_room_locale(locale), key) {
        ("pt", "completed") => "Concluído",
        ("pt", "cancelled") => "Cancelado",
        ("pt", "interrupted") => "Interrompido",
        ("zh", "completed") => "已完成",
        ("zh", "cancelled") => "已取消",
        ("zh", "interrupted") => "已中断",
        (_, "completed") => "Completed",
        (_, "cancelled") => "Cancelled",
        (_, "interrupted") => "Interrupted",
        _ => key,
    }
    .to_string()
}

pub fn group_model_count_label(count: f64, locale: Option<&str>) -> String {
    let count = if count.fract() == 0.0 {
        (count as i64).to_string()
    } else {
        count.to_string()
    };
    match resolve_group_room_locale(locale) {
        "pt" => format!("{count} modelos"),
        "zh" => format!("{count} 个模型"),
        _ => format!("{count} models"),
    }
}

pub fn group_member_card_text(key: &str, locale: Option<&str>) -> String {
    match (resolve_group_room_locale(locale), key) {
        ("pt", "waitingForTurn") => "Aguardando a vez",
        ("pt", "workingOnTask") => "Trabalhando na tarefa",
        ("pt", "writingReply") => "Escrevendo uma resposta",
        ("pt", "retryTask") => "Tentar de novo",
        ("pt", "resumeTask") => "Retomar tarefa",
        ("pt", "sending") => "Enviando…",
        ("zh", "waitingForTurn") => "等待轮到它",
        ("zh", "workingOnTask") => "正在处理任务",
        ("zh", "writingReply") => "正在撰写回复",
        ("zh", "retryTask") => "重试任务",
        ("zh", "resumeTask") => "继续任务",
        ("zh", "sending") => "发送中…",
        (_, "waitingForTurn") => "Waiting for its turn",
        (_, "workingOnTask") => "Working on the task",
        (_, "writingReply") => "Writing a reply",
        (_, "retryTask") => "Retry task",
        (_, "resumeTask") => "Resume task",
        (_, "sending") => "Sending…",
        _ => key,
    }
    .to_string()
}

pub fn group_model_chip_text(key: &str, locale: Option<&str>) -> String {
    match (resolve_group_room_locale(locale), key) {
        ("pt", "model") => "Modelo",
        ("pt", "leadDefault") => "Lead responde por padrão",
        ("pt", "noLead") => "Sem Lead: a sala escolhe quem responde",
        ("pt", "defaultModel") => "Modelo padrão",
        ("pt", "coordinatorLead") => "Modo coordenador: o Lead responde",
        ("pt", "replyAuthor") => "A resposta vai para o autor da mensagem",
        ("pt", "archived") => "Arquivado",
        ("pt", "leadArchived") => "Lead arquivado",
        ("pt", "noTarget") => "Sem destinatário",
        ("pt", "nobody") => "Ninguém vai responder",
        ("pt", "archivedHint") => "Mencione um membro ativo ou desarquive o agente",
        ("pt", "leadArchivedHint") => "Mencione um membro ativo ou desarquive o Lead",
        ("pt", "noTargetHint") => "O autor não está mais na sala. Mencione um membro ativo",
        ("pt", "noLeadRequiredHint") => "Defina um Lead ou mencione um membro ativo",
        ("pt", "archivedSkipped") => "Arquivado, não será acordado",
        ("zh", "model") => "模型",
        ("zh", "leadDefault") => "默认由 Lead 回答",
        ("zh", "noLead") => "没有 Lead：由群组决定谁回答",
        ("zh", "defaultModel") => "默认模型",
        ("zh", "coordinatorLead") => "协调模式：由 Lead 回答",
        ("zh", "replyAuthor") => "回复将发给该消息的作者",
        ("zh", "archived") => "已归档",
        ("zh", "leadArchived") => "Lead 已归档",
        ("zh", "noTarget") => "没有接收者",
        ("zh", "nobody") => "没有人会回答",
        ("zh", "archivedHint") => "请提及一位活跃成员，或取消归档该智能体",
        ("zh", "leadArchivedHint") => "请提及一位活跃成员，或取消归档 Lead",
        ("zh", "noTargetHint") => "作者已不在群组中。请提及一位活跃成员",
        ("zh", "noLeadRequiredHint") => "请设置 Lead 或提及一位活跃成员",
        ("zh", "archivedSkipped") => "已归档，不会被唤醒",
        (_, "model") => "Model",
        (_, "leadDefault") => "Lead answers by default",
        (_, "noLead") => "No Lead: the room picks who answers",
        (_, "defaultModel") => "Default model",
        (_, "coordinatorLead") => "Coordinator mode: the Lead answers",
        (_, "replyAuthor") => "Reply goes to the message author",
        (_, "archived") => "Archived",
        (_, "leadArchived") => "Lead archived",
        (_, "noTarget") => "No recipient",
        (_, "nobody") => "Nobody will answer",
        (_, "archivedHint") => "Mention an active member or unarchive the agent",
        (_, "leadArchivedHint") => "Mention an active member or unarchive the Lead",
        (_, "noTargetHint") => "The author is no longer in the room. Mention an active member",
        (_, "noLeadRequiredHint") => "Set a Lead or mention an active member",
        (_, "archivedSkipped") => "Archived, will not be woken",
        _ => key,
    }
    .to_string()
}

pub fn add_to_chat_shortcut(platform: &str) -> &'static str {
    if regex::Regex::new(r"Mac|iPhone|iPad")
        .expect("platform regex")
        .is_match(platform)
    {
        "⌘L"
    } else {
        "Ctrl+L"
    }
}

pub fn normalize_excerpt_text(text: &str) -> String {
    regex::Regex::new(r"\s+")
        .expect("whitespace regex")
        .replace_all(text, " ")
        .trim()
        .to_string()
}

pub fn add_to_chat_widget_position(left: f64, top: f64, viewport_width: f64) -> serde_json::Value {
    serde_json::json!({
        "left": left.max(8.0).min(viewport_width - 140.0),
        "top": (top - 32.0).max(8.0),
    })
}

pub fn page_locator(page: Option<&str>) -> String {
    page.filter(|page| !page.is_empty())
        .map(|page| format!("p.{page}"))
        .unwrap_or_default()
}

fn manifest_string(manifest: &serde_json::Value, table: &str, key: &str) -> Option<String> {
    manifest
        .get(table)
        .and_then(|entries| entries.get(key))
        .and_then(serde_json::Value::as_str)
        .map(ToOwned::to_owned)
}

pub fn material_icon_id_for_file(relative_path: &str, manifest: &serde_json::Value) -> String {
    let normalized = relative_path.replace('\\', "/").to_lowercase();
    let name = normalized.rsplit('/').next().unwrap_or(normalized.as_str());
    if let Some(by_name) = manifest_string(manifest, "fileNames", name)
        .or_else(|| manifest_string(manifest, "fileNames", &normalized))
    {
        if !by_name.is_empty() {
            return by_name;
        }
    }
    let parts: Vec<&str> = name.split('.').collect();
    for index in 1..parts.len() {
        let suffix = parts[index..].join(".");
        if let Some(by_extension) = manifest_string(manifest, "fileExtensions", &suffix) {
            if !by_extension.is_empty() {
                return by_extension;
            }
        }
    }
    manifest
        .get("file")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string()
}

pub fn material_icon_id_for_entry(
    kind: &str,
    name: &str,
    relative_path: &str,
    expanded: bool,
    manifest: &serde_json::Value,
) -> String {
    let lower_name = name.to_lowercase();
    if kind == "directory" {
        if expanded {
            return manifest_string(manifest, "folderNamesExpanded", &lower_name)
                .or_else(|| {
                    manifest
                        .get("folderExpanded")
                        .and_then(serde_json::Value::as_str)
                        .map(ToOwned::to_owned)
                })
                .unwrap_or_default();
        }
        return manifest_string(manifest, "folderNames", &lower_name)
            .or_else(|| {
                manifest
                    .get("folder")
                    .and_then(serde_json::Value::as_str)
                    .map(ToOwned::to_owned)
            })
            .unwrap_or_default();
    }
    material_icon_id_for_file(relative_path, manifest)
}

pub fn material_icon_file_name(id: &str, manifest: &serde_json::Value) -> String {
    manifest
        .get("iconDefinitions")
        .and_then(|definitions| definitions.get(id))
        .and_then(|definition| definition.get("iconPath"))
        .and_then(serde_json::Value::as_str)
        .and_then(|path| path.rsplit('/').next())
        .unwrap_or("")
        .to_string()
}

pub fn clip_fade_clipped(scroll_height: f64, client_height: f64) -> bool {
    scroll_height - client_height > 1.0
}

pub fn scroll_fade_edges(
    scroll_top: f64,
    scroll_height: f64,
    client_height: f64,
) -> serde_json::Value {
    serde_json::json!({
        "top": scroll_top > 1.0,
        "bottom": scroll_height - client_height - scroll_top > 1.0,
    })
}

pub fn ui_icon_size(name: &str) -> f64 {
    match name {
        "xs" => 12.0,
        "sm" => 14.0,
        "md" => 16.0,
        "lg" => 18.0,
        "rail" => 20.0,
        _ => 0.0,
    }
}

pub fn ui_icon_stroke(name: &str) -> f64 {
    match name {
        "xs" => 2.0,
        "sm" => 1.8,
        "md" => 1.7,
        "lg" => 1.6,
        "rail" => 1.65,
        _ => 0.0,
    }
}

pub fn utf8_byte_length_limited(value: &str, maximum: usize) -> Option<usize> {
    let units: Vec<u16> = value.encode_utf16().collect();
    if units.len() > maximum {
        return None;
    }
    let mut bytes = 0usize;
    let mut index = 0usize;
    while index < units.len() {
        let code = units[index] as u32;
        if code < 0x80 {
            bytes += 1;
        } else if code < 0x800 {
            bytes += 2;
        } else if (0xd800..=0xdbff).contains(&code) && index + 1 < units.len() {
            let next = units[index + 1] as u32;
            if (0xdc00..=0xdfff).contains(&next) {
                bytes += 4;
                index += 1;
            } else {
                bytes += 3;
            }
        } else {
            bytes += 3;
        }
        if bytes > maximum {
            return None;
        }
        index += 1;
    }
    Some(bytes)
}

pub fn clean_source_url(raw: &str) -> String {
    let cleaned =
        raw.trim_end_matches(|ch| matches!(ch, ')' | ',' | '.' | ';' | '!' | '?' | ']' | '}'));
    let Ok(url) = url::Url::parse(cleaned) else {
        return String::new();
    };
    if (url.scheme() != "https" && url.scheme() != "http")
        || matches!(
            url.host_str().unwrap_or(""),
            "localhost" | "127.0.0.1" | "0.0.0.0" | "[::1]"
        )
    {
        return String::new();
    }
    url.to_string()
}

pub fn source_urls(value: &str) -> Result<Vec<String>, &'static str> {
    let pattern = regex::Regex::new(r#"(?i)https?://[^\s<>'"`]+"#).expect("url regex");
    let mut found = Vec::new();
    for (index, capture) in pattern.find_iter(value).enumerate() {
        if index + 1 > 64 {
            return Err("limit");
        }
        let url = clean_source_url(capture.as_str());
        if !url.is_empty() {
            found.push(url);
        }
    }
    Ok(found)
}

pub fn integration_name(tool_name: &str) -> String {
    let normalized = tool_name.to_lowercase();
    if normalized.contains("github") {
        return "GitHub".to_string();
    }
    if normalized.contains("composio") {
        return "Composio".to_string();
    }
    for known in [
        "dropbox", "drive", "gmail", "google", "linear", "notion", "outlook", "slack", "teams",
    ] {
        if normalized.contains(known) {
            let mut chars = known.chars();
            return chars
                .next()
                .map(|first| first.to_uppercase().collect::<String>() + chars.as_str())
                .unwrap_or_default();
        }
    }
    if normalized.starts_with("mcp__") {
        let provider = tool_name
            .split("__")
            .nth(1)
            .unwrap_or("")
            .replace(['-', '_'], " ")
            .trim()
            .to_string();
        if provider.is_empty() {
            return "MCP".to_string();
        }
        let mut output = String::new();
        let mut previous_word = false;
        for ch in provider.chars() {
            if ch.is_alphabetic() {
                if previous_word {
                    output.push(ch);
                } else {
                    output.extend(ch.to_uppercase());
                }
                previous_word = true;
            } else {
                output.push(ch);
                previous_word = ch.is_alphanumeric() || ch == '_';
            }
        }
        return output;
    }
    String::new()
}

pub fn is_external_source_tool(tool_name: &str) -> bool {
    let normalized = tool_name.to_lowercase();
    [
        "web",
        "search",
        "browser",
        "fetch",
        "http",
        "github",
        "composio",
        "mcp__",
        "notion",
        "linear",
        "slack",
        "drive",
        "dropbox",
        "gmail",
        "outlook",
        "teams",
        "documentation",
        "docs",
    ]
    .iter()
    .any(|part| normalized.contains(part))
}

pub fn is_file_read_tool(tool_name: &str) -> bool {
    regex::Regex::new(
        r"(?i)(?:^|[._:/-])(read|open|load|cat|grep|glob|list|view|search)(?:$|[._:/-])",
    )
    .expect("file read tool regex")
    .is_match(tool_name)
}

pub fn source_kind_for_url(href: &str) -> &'static str {
    let hostname = url::Url::parse(href)
        .ok()
        .and_then(|url| url.host_str().map(str::to_lowercase))
        .unwrap_or_default();
    if hostname == "github.com" || hostname.ends_with(".github.com") {
        return "github";
    }
    if hostname.starts_with("docs.")
        || hostname.starts_with("developer.")
        || hostname.starts_with("developers.")
        || hostname == "react.dev"
        || hostname == "nodejs.org"
        || hostname == "docs.rs"
        || hostname.contains("readthedocs")
        || hostname.contains("documentation")
    {
        return "documentation";
    }
    "url"
}

pub fn source_basename(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    let normalized = normalized.strip_suffix('/').unwrap_or(&normalized);
    let base = normalized.rsplit('/').next().unwrap_or(normalized);
    if base.is_empty() {
        normalized.to_string()
    } else {
        base.to_string()
    }
}

pub fn run_source_key(source: &serde_json::Value) -> String {
    let kind = source
        .get("kind")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    if let Some(href) = source
        .get("href")
        .and_then(serde_json::Value::as_str)
        .filter(|v| !v.is_empty())
    {
        return format!("{kind}:{href}");
    }
    if let Some(path) = source
        .get("path")
        .and_then(serde_json::Value::as_str)
        .filter(|v| !v.is_empty())
    {
        return format!("file:{path}");
    }
    format!(
        "{kind}:{}:{}",
        source
            .get("label")
            .and_then(serde_json::Value::as_str)
            .unwrap_or(""),
        source
            .get("detail")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
    )
}

const MAX_ACTIVE_TOOL_CALLS: usize = 256;
const MAX_ARGUMENT_SCAN_BYTES_PER_CALL: usize = 256 * 1024;
const MAX_ARGUMENT_SCAN_NODES_PER_CALL: usize = 16_384;
const MAX_ARGUMENT_SCAN_DEPTH: usize = 64;
const MAX_TOTAL_SOURCE_SCAN_BYTES: usize = 8 * 1024 * 1024;
const MAX_ACTIVE_ARGUMENT_REFERENCE_BYTES: usize = 256 * 1024;
const MAX_ACTIVE_CALL_METADATA_BYTES: usize = 256 * 1024;
const MAX_TOOL_IDENTITY_BYTES: usize = 4096;
const MAX_ACTIVE_TOOL_OUTPUT_BYTES: usize = 1024 * 1024;
const MAX_RETAINED_SOURCE_BYTES: usize = 256 * 1024;
const MAX_ARGUMENT_REFERENCES_PER_CALL: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunSourceError {
    Limit,
    Attribution,
}

impl RunSourceError {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Limit => "limit",
            Self::Attribution => "attribution",
        }
    }
}

fn utf8_len_within(value: &str, maximum: i64) -> Option<usize> {
    if maximum < 0 {
        return None;
    }
    utf8_byte_length_limited(value, maximum as usize)
}

struct ArgumentScan {
    paths: Vec<String>,
    urls: Vec<String>,
    scanned_bytes: usize,
    reference_bytes: usize,
    visited_nodes: usize,
}

impl ArgumentScan {
    fn add_scan_bytes(&mut self, bytes: usize) -> Result<(), RunSourceError> {
        self.scanned_bytes += bytes;
        if self.scanned_bytes > MAX_ARGUMENT_SCAN_BYTES_PER_CALL {
            return Err(RunSourceError::Limit);
        }
        Ok(())
    }

    fn add_reference(&mut self, value: String, urls: bool) -> Result<(), RunSourceError> {
        let bytes = utf8_byte_length_limited(&value, MAX_ACTIVE_ARGUMENT_REFERENCE_BYTES)
            .ok_or(RunSourceError::Limit)?;
        let target_len = if urls {
            self.urls.len()
        } else {
            self.paths.len()
        };
        if target_len >= MAX_ARGUMENT_REFERENCES_PER_CALL {
            return Err(RunSourceError::Limit);
        }
        self.reference_bytes += bytes;
        if self.reference_bytes > MAX_ACTIVE_ARGUMENT_REFERENCE_BYTES {
            return Err(RunSourceError::Limit);
        }
        if urls {
            self.urls.push(value);
        } else {
            self.paths.push(value);
        }
        Ok(())
    }
}

fn scan_argument_value(
    value: &serde_json::Value,
    key: &str,
    depth: usize,
    track_paths: bool,
    track_urls: bool,
    scan: &mut ArgumentScan,
) -> Result<(), RunSourceError> {
    scan.visited_nodes += 1;
    if scan.visited_nodes > MAX_ARGUMENT_SCAN_NODES_PER_CALL || depth > MAX_ARGUMENT_SCAN_DEPTH {
        return Err(RunSourceError::Limit);
    }
    scan.add_scan_bytes(8)?;

    match value {
        serde_json::Value::String(text) => {
            let remaining = MAX_ARGUMENT_SCAN_BYTES_PER_CALL as i64 - scan.scanned_bytes as i64;
            let bytes = utf8_len_within(text, remaining).ok_or(RunSourceError::Limit)?;
            scan.add_scan_bytes(bytes)?;
            if track_paths
                && regex::Regex::new(r"(?i)^(?:path|file|filepath|file_path|absolute_path|target)$")
                    .expect("path key regex")
                    .is_match(key)
            {
                let path = text.trim();
                if !path.is_empty()
                    && !regex::Regex::new(r"(?i)^(?:https?:|file:)")
                        .expect("path scheme regex")
                        .is_match(path)
                {
                    scan.add_reference(path.to_string(), false)?;
                }
            }
            if track_urls {
                for url in source_urls(text).map_err(|_| RunSourceError::Limit)? {
                    scan.add_reference(url, true)?;
                }
            }
        }
        serde_json::Value::Null | serde_json::Value::Bool(_) | serde_json::Value::Number(_) => {
            scan.add_scan_bytes(8)?;
        }
        serde_json::Value::Array(items) => {
            if items.len() > MAX_ARGUMENT_SCAN_NODES_PER_CALL - scan.visited_nodes {
                return Err(RunSourceError::Limit);
            }
            for item in items {
                scan_argument_value(item, key, depth + 1, track_paths, track_urls, scan)?;
            }
        }
        serde_json::Value::Object(map) => {
            for (child_key, child) in map {
                let remaining = MAX_ARGUMENT_SCAN_BYTES_PER_CALL as i64 - scan.scanned_bytes as i64;
                let key_bytes =
                    utf8_len_within(child_key, remaining).ok_or(RunSourceError::Limit)?;
                scan.add_scan_bytes(key_bytes)?;
                scan_argument_value(child, child_key, depth + 1, track_paths, track_urls, scan)?;
            }
        }
    }
    Ok(())
}

pub fn collect_argument_references(
    args: &serde_json::Value,
    track_paths: bool,
    track_urls: bool,
) -> Result<serde_json::Value, RunSourceError> {
    let mut scan = ArgumentScan {
        paths: Vec::new(),
        urls: Vec::new(),
        scanned_bytes: 0,
        reference_bytes: 0,
        visited_nodes: 0,
    };
    scan_argument_value(args, "", 0, track_paths, track_urls, &mut scan)?;
    Ok(serde_json::json!({
        "paths": scan.paths,
        "urls": scan.urls,
        "scannedBytes": scan.scanned_bytes,
        "referenceBytes": scan.reference_bytes,
    }))
}

#[derive(Clone)]
struct SourceToolCall {
    run_id: Option<String>,
    tool_name: String,
    paths: Vec<String>,
    urls: Vec<String>,
    output: String,
    tracks_output: bool,
    completed_successfully: bool,
    retained_metadata_bytes: usize,
    retained_reference_bytes: usize,
    retained_output_bytes: usize,
}

pub struct RunSourceCollector {
    target_run_id: String,
    calls: std::collections::HashMap<String, SourceToolCall>,
    active_call_run_ids: std::collections::HashMap<String, Option<String>>,
    sources: Vec<(String, serde_json::Value)>,
    source_keys: std::collections::HashSet<String>,
    active_run_id: Option<String>,
    failure: Option<RunSourceError>,
    scanned_bytes: usize,
    active_metadata_bytes: usize,
    active_reference_bytes: usize,
    active_output_bytes: usize,
    retained_source_bytes: usize,
}

impl RunSourceCollector {
    pub fn new(target_run_id: &str) -> Result<Self, RunSourceError> {
        if utf8_byte_length_limited(target_run_id, MAX_TOOL_IDENTITY_BYTES).is_none() {
            return Err(RunSourceError::Limit);
        }
        Ok(Self {
            target_run_id: target_run_id.to_string(),
            calls: std::collections::HashMap::new(),
            active_call_run_ids: std::collections::HashMap::new(),
            sources: Vec::new(),
            source_keys: std::collections::HashSet::new(),
            active_run_id: None,
            failure: None,
            scanned_bytes: 0,
            active_metadata_bytes: 0,
            active_reference_bytes: 0,
            active_output_bytes: 0,
            retained_source_bytes: 0,
        })
    }

    fn assert_run_scan_budget(&mut self, bytes: usize) -> Result<(), RunSourceError> {
        self.scanned_bytes += bytes;
        if self.scanned_bytes > MAX_TOTAL_SOURCE_SCAN_BYTES {
            return Err(RunSourceError::Limit);
        }
        Ok(())
    }

    fn release_call(&mut self, tool_call_id: &str) {
        if let Some(call) = self.calls.remove(tool_call_id) {
            self.active_metadata_bytes = self
                .active_metadata_bytes
                .saturating_sub(call.retained_metadata_bytes);
            self.active_reference_bytes = self
                .active_reference_bytes
                .saturating_sub(call.retained_reference_bytes);
            self.active_output_bytes = self
                .active_output_bytes
                .saturating_sub(call.retained_output_bytes);
        }
        self.active_call_run_ids.remove(tool_call_id);
    }

    fn add_source(&mut self, source: serde_json::Value) -> Result<(), RunSourceError> {
        let mut source_bytes = 0usize;
        for key in ["kind", "label", "href", "path", "detail"] {
            let value = source
                .get(key)
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            let remaining = MAX_RETAINED_SOURCE_BYTES as i64 - source_bytes as i64;
            let bytes = utf8_len_within(value, remaining).ok_or(RunSourceError::Limit)?;
            source_bytes += bytes;
        }
        let key = run_source_key(&source);
        if self.source_keys.contains(&key) || self.sources.len() >= 24 {
            return Ok(());
        }
        let remaining = MAX_RETAINED_SOURCE_BYTES as i64 - source_bytes as i64;
        let key_bytes = utf8_len_within(&key, remaining).ok_or(RunSourceError::Limit)?;
        let retained_bytes = source_bytes + key_bytes + 32;
        if self.retained_source_bytes + retained_bytes > MAX_RETAINED_SOURCE_BYTES {
            return Err(RunSourceError::Limit);
        }
        let mut stored = source;
        if let Some(object) = stored.as_object_mut() {
            object.insert("id".to_string(), serde_json::Value::String(key.clone()));
        }
        self.source_keys.insert(key.clone());
        self.sources.push((key, stored));
        self.retained_source_bytes += retained_bytes;
        Ok(())
    }

    fn add_completed_call_sources(&mut self, call: &SourceToolCall) -> Result<(), RunSourceError> {
        if call.run_id.as_deref() != Some(self.target_run_id.as_str())
            || !call.completed_successfully
        {
            return Ok(());
        }
        let integration = integration_name(&call.tool_name);
        if !integration.is_empty() {
            let action = regex::Regex::new(r"(?i)^mcp__[^_]+__")
                .expect("mcp action prefix regex")
                .replace(&call.tool_name, "")
                .to_string();
            let action = regex::Regex::new(r"(?i)^(?:composio[_:.-]?)")
                .expect("composio action prefix regex")
                .replace(&action, "")
                .to_string();
            let action = regex::Regex::new(r"[._-]+")
                .expect("action separator regex")
                .replace_all(&action, " ")
                .trim()
                .to_string();
            let mut source = serde_json::json!({
                "id": "",
                "kind": if integration == "GitHub" { "github" } else { "connection" },
                "label": integration,
            });
            if !action.is_empty() {
                source["detail"] = serde_json::Value::String(action);
            }
            self.add_source(source)?;
        }

        if is_file_read_tool(&call.tool_name) {
            for path in &call.paths {
                self.add_source(serde_json::json!({
                    "id": "",
                    "kind": "file",
                    "label": source_basename(path),
                    "path": path,
                }))?;
            }
        }

        if is_external_source_tool(&call.tool_name) {
            let mut urls = source_urls(&call.output).map_err(|_| RunSourceError::Limit)?;
            urls.extend(call.urls.iter().cloned());
            for href in urls {
                let hostname = url::Url::parse(&href)
                    .ok()
                    .and_then(|parsed| parsed.host_str().map(str::to_lowercase))
                    .unwrap_or_default();
                self.add_source(serde_json::json!({
                    "id": "",
                    "kind": source_kind_for_url(&href),
                    "label": hostname,
                    "href": href,
                }))?;
            }
        }
        Ok(())
    }

    pub fn append(&mut self, items: &[serde_json::Value]) -> Result<(), RunSourceError> {
        if let Some(error) = self.failure {
            return Err(error);
        }
        let result = self.append_inner(items);
        if let Err(error) = result {
            self.failure = Some(error);
        }
        result
    }

    fn append_inner(&mut self, items: &[serde_json::Value]) -> Result<(), RunSourceError> {
        for item in items {
            let event = item.get("event").unwrap_or(item);
            let event_type = event
                .get("type")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            match event_type {
                "run.started" => {
                    let run_id = event
                        .get("runId")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("");
                    if utf8_byte_length_limited(run_id, MAX_TOOL_IDENTITY_BYTES).is_none() {
                        return Err(RunSourceError::Limit);
                    }
                    self.active_run_id = Some(run_id.to_string());
                }
                "run.completed" | "run.failed" | "run.blocked" | "run.cancelled" => {
                    let run_id = event
                        .get("runId")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("");
                    if self.active_run_id.as_deref() == Some(run_id) {
                        self.active_run_id = None;
                    }
                    let release: Vec<String> = self
                        .active_call_run_ids
                        .iter()
                        .filter(|(_, active)| active.as_deref() == Some(run_id))
                        .map(|(id, _)| id.clone())
                        .collect();
                    for tool_call_id in release {
                        self.release_call(&tool_call_id);
                    }
                }
                "tool.started" => {
                    let tool_call_id = event
                        .get("toolCallId")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("");
                    let explicit_run_id = event.get("runId").and_then(serde_json::Value::as_str);
                    let run_id = explicit_run_id
                        .map(ToOwned::to_owned)
                        .or_else(|| self.active_run_id.clone());
                    let tool_call_id_bytes =
                        utf8_byte_length_limited(tool_call_id, MAX_TOOL_IDENTITY_BYTES)
                            .ok_or(RunSourceError::Limit)?;
                    let run_id_bytes = run_id
                        .as_deref()
                        .map(|value| {
                            utf8_byte_length_limited(value, MAX_TOOL_IDENTITY_BYTES)
                                .ok_or(RunSourceError::Limit)
                        })
                        .transpose()?
                        .unwrap_or(0);
                    if self.active_call_run_ids.contains_key(tool_call_id) {
                        return Err(RunSourceError::Attribution);
                    }
                    if self.active_call_run_ids.len() >= MAX_ACTIVE_TOOL_CALLS {
                        return Err(RunSourceError::Limit);
                    }
                    self.active_call_run_ids
                        .insert(tool_call_id.to_string(), run_id.clone());
                    if run_id.as_deref() != Some(self.target_run_id.as_str()) {
                        continue;
                    }

                    let tool_name = event
                        .get("toolName")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("");
                    let tool_name_bytes =
                        utf8_byte_length_limited(tool_name, MAX_TOOL_IDENTITY_BYTES)
                            .ok_or(RunSourceError::Limit)?;
                    let retained_metadata_bytes =
                        tool_call_id_bytes + tool_name_bytes + run_id_bytes;
                    if self.active_metadata_bytes + retained_metadata_bytes
                        > MAX_ACTIVE_CALL_METADATA_BYTES
                    {
                        return Err(RunSourceError::Limit);
                    }

                    let tracks_paths = is_file_read_tool(tool_name);
                    let tracks_urls = is_external_source_tool(tool_name);
                    let references = if (tracks_paths || tracks_urls) && event.get("args").is_some()
                    {
                        collect_argument_references(
                            event.get("args").expect("checked"),
                            tracks_paths,
                            tracks_urls,
                        )?
                    } else {
                        serde_json::json!({"paths": [], "urls": [], "scannedBytes": 0, "referenceBytes": 0})
                    };
                    let scanned = references["scannedBytes"].as_u64().unwrap_or(0) as usize;
                    let reference_bytes =
                        references["referenceBytes"].as_u64().unwrap_or(0) as usize;
                    self.assert_run_scan_budget(scanned)?;
                    if self.active_reference_bytes + reference_bytes
                        > MAX_ACTIVE_ARGUMENT_REFERENCE_BYTES
                    {
                        return Err(RunSourceError::Limit);
                    }
                    self.active_metadata_bytes += retained_metadata_bytes;
                    self.active_reference_bytes += reference_bytes;
                    self.calls.insert(
                        tool_call_id.to_string(),
                        SourceToolCall {
                            run_id,
                            tool_name: tool_name.to_string(),
                            paths: references["paths"]
                                .as_array()
                                .cloned()
                                .unwrap_or_default()
                                .into_iter()
                                .filter_map(|v| v.as_str().map(str::to_string))
                                .collect(),
                            urls: references["urls"]
                                .as_array()
                                .cloned()
                                .unwrap_or_default()
                                .into_iter()
                                .filter_map(|v| v.as_str().map(str::to_string))
                                .collect(),
                            output: String::new(),
                            tracks_output: tracks_urls,
                            completed_successfully: false,
                            retained_metadata_bytes,
                            retained_reference_bytes: reference_bytes,
                            retained_output_bytes: 0,
                        },
                    );
                }
                "tool.output" => {
                    let tool_call_id = event
                        .get("toolCallId")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("");
                    if utf8_byte_length_limited(tool_call_id, MAX_TOOL_IDENTITY_BYTES).is_none() {
                        return Err(RunSourceError::Limit);
                    }
                    if !matches!(
                        self.active_call_run_ids.get(tool_call_id),
                        Some(Some(run_id)) if run_id == &self.target_run_id
                    ) {
                        continue;
                    }
                    if !self
                        .calls
                        .get(tool_call_id)
                        .map(|call| call.tracks_output)
                        .unwrap_or(false)
                    {
                        continue;
                    }
                    let output = event
                        .get("output")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("");
                    let remaining =
                        MAX_ACTIVE_TOOL_OUTPUT_BYTES as i64 - self.active_output_bytes as i64;
                    let bytes = utf8_len_within(output, remaining).ok_or(RunSourceError::Limit)?;
                    self.assert_run_scan_budget(bytes)?;
                    self.active_output_bytes += bytes;
                    let call = self.calls.get_mut(tool_call_id).expect("active call");
                    call.retained_output_bytes += bytes;
                    call.output.push_str(output);
                }
                "tool.ended" => {
                    let tool_call_id = event
                        .get("toolCallId")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("");
                    if utf8_byte_length_limited(tool_call_id, MAX_TOOL_IDENTITY_BYTES).is_none() {
                        return Err(RunSourceError::Limit);
                    }
                    let Some(started_run_id) = self.active_call_run_ids.get(tool_call_id).cloned()
                    else {
                        continue;
                    };
                    let event_run_id = event.get("runId").and_then(serde_json::Value::as_str);
                    if event_run_id.is_some() && event_run_id != started_run_id.as_deref() {
                        return Err(RunSourceError::Attribution);
                    }
                    if started_run_id.as_deref() != Some(self.target_run_id.as_str()) {
                        self.active_call_run_ids.remove(tool_call_id);
                        continue;
                    }
                    if !self.calls.contains_key(tool_call_id) {
                        self.active_call_run_ids.remove(tool_call_id);
                        continue;
                    }
                    let (previous_tool_name, previous_run_id, next_tool_name) = {
                        let call = self.calls.get(tool_call_id).expect("checked");
                        (
                            call.tool_name.clone(),
                            call.run_id.clone(),
                            event
                                .get("toolName")
                                .and_then(serde_json::Value::as_str)
                                .unwrap_or(&call.tool_name)
                                .to_string(),
                        )
                    };
                    let previous_tool_name_bytes =
                        utf8_byte_length_limited(&previous_tool_name, MAX_TOOL_IDENTITY_BYTES)
                            .ok_or(RunSourceError::Limit)?;
                    let next_tool_name_bytes =
                        utf8_byte_length_limited(&next_tool_name, MAX_TOOL_IDENTITY_BYTES)
                            .ok_or(RunSourceError::Limit)?;
                    let previous_run_id_bytes = previous_run_id
                        .as_deref()
                        .map(|value| {
                            utf8_byte_length_limited(value, MAX_TOOL_IDENTITY_BYTES)
                                .ok_or(RunSourceError::Limit)
                        })
                        .transpose()?
                        .unwrap_or(0);
                    let next_run_id_bytes = started_run_id
                        .as_deref()
                        .map(|value| {
                            utf8_byte_length_limited(value, MAX_TOOL_IDENTITY_BYTES)
                                .ok_or(RunSourceError::Limit)
                        })
                        .transpose()?
                        .unwrap_or(0);
                    let metadata_delta = next_tool_name_bytes as i64
                        - previous_tool_name_bytes as i64
                        + next_run_id_bytes as i64
                        - previous_run_id_bytes as i64;
                    if self.active_metadata_bytes as i64 + metadata_delta
                        > MAX_ACTIVE_CALL_METADATA_BYTES as i64
                    {
                        return Err(RunSourceError::Limit);
                    }
                    self.active_metadata_bytes =
                        (self.active_metadata_bytes as i64 + metadata_delta) as usize;
                    {
                        let call = self.calls.get_mut(tool_call_id).expect("checked");
                        call.retained_metadata_bytes =
                            (call.retained_metadata_bytes as i64 + metadata_delta) as usize;
                        call.run_id = started_run_id.clone();
                        call.tool_name = next_tool_name;
                        call.completed_successfully = !event
                            .get("isError")
                            .and_then(serde_json::Value::as_bool)
                            .unwrap_or(false)
                            && !event
                                .get("aborted")
                                .and_then(serde_json::Value::as_bool)
                                .unwrap_or(false)
                            && !event
                                .get("skipped")
                                .and_then(serde_json::Value::as_bool)
                                .unwrap_or(false);
                    }
                    let call = self.calls.get(tool_call_id).expect("checked").clone();
                    let add_result = self.add_completed_call_sources(&call);
                    self.release_call(tool_call_id);
                    add_result?;
                }
                _ => {}
            }
        }
        Ok(())
    }

    pub fn finish(&self) -> Result<Vec<serde_json::Value>, RunSourceError> {
        if let Some(error) = self.failure {
            return Err(error);
        }
        Ok(self
            .sources
            .iter()
            .map(|(_, source)| source.clone())
            .collect())
    }
}

pub fn collect_run_sources(
    items: &[serde_json::Value],
    target_run_id: &str,
) -> Result<Vec<serde_json::Value>, RunSourceError> {
    let mut collector = RunSourceCollector::new(target_run_id)?;
    collector.append(items)?;
    collector.finish()
}

pub fn split_command_line(line: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut has_token = false;
    for ch in line.chars() {
        if let Some(active_quote) = quote {
            if ch == active_quote {
                quote = None;
            } else {
                current.push(ch);
            }
            continue;
        }
        if ch == '"' || ch == '\'' {
            quote = Some(ch);
            has_token = true;
            continue;
        }
        if ch.is_whitespace() {
            if has_token {
                parts.push(std::mem::take(&mut current));
                has_token = false;
            }
            continue;
        }
        current.push(ch);
        has_token = true;
    }
    if has_token {
        parts.push(current);
    }
    parts
}

pub fn join_command_line(parts: &[String]) -> String {
    let literal_double_quote = "\"'\"'\"";
    parts
        .iter()
        .map(|part| {
            if part.is_empty() {
                return "\"\"".to_string();
            }
            if part
                .chars()
                .any(|ch| ch.is_whitespace() || ch == '"' || ch == '\'')
            {
                format!("\"{}\"", part.replace('"', literal_double_quote))
            } else {
                part.clone()
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn windows_build(system_version: &str) -> Option<f64> {
    let captures = regex::Regex::new(r"^(\d+)\.(\d+)\.(\d+)")
        .expect("windows version regex")
        .captures(system_version.trim())?;
    let major = captures.get(1)?.as_str().parse::<f64>().ok()?;
    let minor = captures.get(2)?.as_str().parse::<f64>().ok()?;
    let build = captures.get(3)?.as_str().parse::<f64>().ok()?;
    if !(major.fract() == 0.0 && minor.fract() == 0.0 && build.fract() == 0.0) {
        return None;
    }
    if major > 10.0 {
        return Some(9_007_199_254_740_991.0);
    }
    if major != 10.0 || minor != 0.0 {
        return None;
    }
    Some(build)
}

pub fn resolve_window_appearance(platform: &str, system_version: &str) -> serde_json::Value {
    if platform == "darwin" {
        return serde_json::json!({"chrome":"macos","glass":"native"});
    }
    if platform == "win32" {
        return serde_json::json!({
            "chrome":"windows-overlay",
            "glass": if windows_build(system_version).unwrap_or(0.0) >= 22_621.0 { "native" } else { "solid" },
        });
    }
    serde_json::json!({"chrome":"system","glass":"solid"})
}

pub fn theme_source_for(theme: &str) -> &'static str {
    match theme {
        "system" => "system",
        "light" => "light",
        _ => "dark",
    }
}

pub fn appearance_effective_theme(theme: &str, os_dark: bool) -> &'static str {
    if theme == "system" {
        return if os_dark { "dark" } else { "light" };
    }
    if theme == "light" { "light" } else { "dark" }
}

pub fn effective_transparency(preferences: &serde_json::Value) -> String {
    let transparency = preferences
        .get("transparency")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("sidebar");
    let chosen = preferences
        .get("transparencyChosen")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
        || transparency != "sidebar";
    if chosen {
        transparency.to_string()
    } else {
        "full".to_string()
    }
}

pub fn apply_appearance_input(
    preferences: &serde_json::Value,
    input: &serde_json::Value,
) -> serde_json::Value {
    let chosen = preferences
        .get("transparencyChosen")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
        || input.get("transparency").is_some();
    let theme = input
        .get("theme")
        .and_then(serde_json::Value::as_str)
        .or_else(|| preferences.get("theme").and_then(serde_json::Value::as_str))
        .unwrap_or("dark");
    let transparency = input
        .get("transparency")
        .and_then(serde_json::Value::as_str)
        .or_else(|| {
            preferences
                .get("transparency")
                .and_then(serde_json::Value::as_str)
        })
        .unwrap_or("sidebar");
    let mut output = serde_json::json!({
        "theme": theme,
        "transparency": transparency,
        "look": "new",
    });
    if chosen {
        output["transparencyChosen"] = serde_json::Value::Bool(true);
    }
    output
}

pub fn resolve_appearance(
    window: &serde_json::Value,
    preferences: &serde_json::Value,
    os: &serde_json::Value,
) -> serde_json::Value {
    let theme = preferences
        .get("theme")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("dark");
    let transparency = effective_transparency(preferences);
    let os_dark = os
        .get("dark")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    let effective_theme = appearance_effective_theme(theme, os_dark);
    let supported = window.get("glass").and_then(serde_json::Value::as_str) == Some("native");
    let blocked_by: Option<&str> = if !supported {
        Some("platform")
    } else if os
        .get("reducedTransparency")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
    {
        Some("os-reduced-transparency")
    } else if os
        .get("highContrast")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
    {
        Some("os-high-contrast")
    } else if transparency == "off" {
        Some("user")
    } else {
        None
    };
    let glass = blocked_by.is_none();
    let material = if !glass {
        "none"
    } else if window.get("chrome").and_then(serde_json::Value::as_str) == Some("macos") {
        "vibrancy"
    } else {
        "acrylic"
    };
    serde_json::json!({
        "theme": theme,
        "transparency": transparency,
        "look": "new",
        "effectiveTheme": effective_theme,
        "glassMode": if glass { transparency.as_str() } else { "off" },
        "glass": glass,
        "material": material,
        "blockedBy": blocked_by,
        "os": os,
    })
}

pub fn solid_window_background(effective_theme: &str) -> &'static str {
    if effective_theme == "light" {
        "#f3f1ec"
    } else {
        "#1f1e1c"
    }
}

pub fn window_symbol_color(effective_theme: &str) -> &'static str {
    if effective_theme == "light" {
        "#1f1e1c"
    } else {
        "#f3f1ec"
    }
}

fn canonical_ui_locale_tag(tag: &str) -> Option<String> {
    let raw = tag.trim().replace('_', "-");
    if raw.is_empty()
        || !regex::Regex::new(r"^[A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*$")
            .expect("locale tag regex")
            .is_match(&raw)
    {
        return None;
    }
    let mut parts = Vec::new();
    for (index, part) in raw.split('-').enumerate() {
        let part = if index == 0 {
            part.to_lowercase()
        } else if part.len() == 2 && part.chars().all(|ch| ch.is_ascii_alphabetic()) {
            part.to_uppercase()
        } else if part.len() == 4 && part.chars().all(|ch| ch.is_ascii_alphabetic()) {
            let mut chars = part.chars();
            chars
                .next()
                .map(|first| {
                    first.to_uppercase().collect::<String>() + &chars.as_str().to_lowercase()
                })
                .unwrap_or_default()
        } else {
            part.to_string()
        };
        parts.push(part);
    }
    Some(parts.join("-"))
}

fn ui_language_of(tag: &str) -> String {
    tag.split('-').next().unwrap_or("").to_lowercase()
}

fn ui_language_intl_locale(id: &str) -> &'static str {
    if id == "pt-BR" { "pt-BR" } else { "en-US" }
}

pub fn match_system_language(system_locales: &[String]) -> serde_json::Value {
    for entry in system_locales {
        let Some(tag) = canonical_ui_locale_tag(entry) else {
            continue;
        };
        if tag.eq_ignore_ascii_case("en") {
            return serde_json::json!({"language":"en","osTag":tag});
        }
        if tag.eq_ignore_ascii_case("pt-BR") {
            return serde_json::json!({"language":"pt-BR","osTag":tag});
        }
        match ui_language_of(&tag).as_str() {
            "en" => return serde_json::json!({"language":"en","osTag":tag}),
            "pt" => return serde_json::json!({"language":"pt-BR","osTag":tag}),
            _ => {}
        }
    }
    serde_json::json!({"language":"en"})
}

fn os_tag_for_language(id: &str, system_locales: &[String]) -> Option<String> {
    for entry in system_locales {
        let Some(tag) = canonical_ui_locale_tag(entry) else {
            continue;
        };
        if ui_language_of(&tag) == ui_language_of(id) {
            return Some(tag);
        }
    }
    None
}

pub fn resolve_ui_language(preference: &str, system_locales: &[String]) -> serde_json::Value {
    if preference != "system" {
        let intl = os_tag_for_language(preference, system_locales)
            .unwrap_or_else(|| ui_language_intl_locale(preference).to_string());
        return serde_json::json!({
            "preference": preference,
            "language": preference,
            "intlLocale": intl,
            "systemLocales": system_locales,
        });
    }
    let matched = match_system_language(system_locales);
    let language = matched["language"].as_str().unwrap_or("en").to_string();
    let intl = matched
        .get("osTag")
        .and_then(serde_json::Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| ui_language_intl_locale(&language).to_string());
    serde_json::json!({
        "preference": preference,
        "language": language,
        "intlLocale": intl,
        "systemLocales": system_locales,
    })
}

pub fn build_plan_message(plan: &serde_json::Value) -> String {
    let title = plan
        .get("title")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let path = plan
        .get("path")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let todo_lines = plan
        .get("todos")
        .and_then(serde_json::Value::as_array)
        .cloned()
        .unwrap_or_default()
        .iter()
        .enumerate()
        .map(|(index, todo)| {
            format!(
                "{}. {}",
                index + 1,
                todo.get("content")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("")
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        "Build the approved plan \"{title}\". Read the full plan at {path} as the single\nsource of truth, then implement it end-to-end and verify against its acceptance criteria\nbefore reporting done.\n\nTo-dos:\n{todo_lines}"
    )
}

pub fn approval_mode_meta() -> serde_json::Value {
    serde_json::json!([
        {"id":"request-approval","label":"Request approval","description":"Ask before edits, commands, and other risky actions."},
        {"id":"auto","label":"Auto","description":"Only ask for high-risk actions like deletes and git pushes."},
        {"id":"full-access","label":"Full access","description":"Never ask. Unrestricted access to your files."},
    ])
}

pub fn approval_action_risk(action: &str) -> &'static str {
    if action == "file.delete" || action == "git.write" {
        "high"
    } else {
        "medium"
    }
}

pub fn approval_should_prompt(mode: &str, action: &str, dangerous: bool) -> bool {
    if !dangerous || mode == "full-access" {
        return false;
    }
    if mode == "auto" {
        return approval_action_risk(action) == "high";
    }
    true
}

pub fn is_approval_mode(value: &str) -> bool {
    matches!(value, "request-approval" | "auto" | "full-access")
}

fn main_text_en(key: &str) -> String {
    match key {
        "main.menu.about" => "About {app}".to_string(),
        "main.menu.services" => "Services".to_string(),
        "main.menu.hide" => "Hide {app}".to_string(),
        "main.menu.hideOthers" => "Hide Others".to_string(),
        "main.menu.unhide" => "Show All".to_string(),
        "main.menu.quit" => "Quit {app}".to_string(),
        "main.menu.file" => "File".to_string(),
        "main.menu.close" => "Close Window".to_string(),
        "main.menu.edit" => "Edit".to_string(),
        "main.menu.undo" => "Undo".to_string(),
        "main.menu.redo" => "Redo".to_string(),
        "main.menu.cut" => "Cut".to_string(),
        "main.menu.copy" => "Copy".to_string(),
        "main.menu.paste" => "Paste".to_string(),
        "main.menu.pasteAndMatchStyle" => "Paste and Match Style".to_string(),
        "main.menu.delete" => "Delete".to_string(),
        "main.menu.selectAll" => "Select All".to_string(),
        "main.menu.view" => "View".to_string(),
        "main.menu.reload" => "Reload".to_string(),
        "main.menu.forceReload" => "Force Reload".to_string(),
        "main.menu.toggleDevTools" => "Toggle Developer Tools".to_string(),
        "main.menu.resetZoom" => "Actual Size".to_string(),
        "main.menu.zoomIn" => "Zoom In".to_string(),
        "main.menu.zoomOut" => "Zoom Out".to_string(),
        "main.menu.toggleFullScreen" => "Toggle Full Screen".to_string(),
        "main.menu.window" => "Window".to_string(),
        "main.menu.minimize" => "Minimize".to_string(),
        "main.menu.zoom" => "Zoom".to_string(),
        "main.menu.front" => "Bring All to Front".to_string(),
        "main.menu.help" => "Help".to_string(),
        "main.dialog.openWorkspaceTitle" => "Open Modus Workspace".to_string(),
        "main.dialog.pngImage" => "PNG Image".to_string(),
        "main.notification.defaultTitle" => "Modus agent".to_string(),
        "main.notification.finished" => "Agent finished its task.".to_string(),
        "main.notification.failed" => "Agent run failed: {message}".to_string(),
        "main.notification.permission" => "Agent needs permission: {reason}".to_string(),
        "main.notification.question" => "The agent is waiting for your answer.".to_string(),
        "main.about.modelAttribution" => "Tool search model: RERANK-03 weights, modified from IBM Granite Embedding (ibm-granite/granite-embedding-97m-multilingual-r2, Copyright IBM), Apache License 2.0. Downloaded on demand with its LICENSE and NOTICE.".to_string(),
        _ => key.to_string(),
    }
}

fn main_text_pt(key: &str) -> String {
    match key {
        "main.menu.about" => "Sobre o {app}".to_string(),
        "main.menu.services" => "Serviços".to_string(),
        "main.menu.hide" => "Ocultar {app}".to_string(),
        "main.menu.hideOthers" => "Ocultar Outros".to_string(),
        "main.menu.unhide" => "Mostrar Tudo".to_string(),
        "main.menu.quit" => "Encerrar {app}".to_string(),
        "main.menu.file" => "Arquivo".to_string(),
        "main.menu.close" => "Fechar Janela".to_string(),
        "main.menu.edit" => "Editar".to_string(),
        "main.menu.undo" => "Desfazer".to_string(),
        "main.menu.redo" => "Refazer".to_string(),
        "main.menu.cut" => "Recortar".to_string(),
        "main.menu.copy" => "Copiar".to_string(),
        "main.menu.paste" => "Colar".to_string(),
        "main.menu.pasteAndMatchStyle" => "Colar e Manter Estilo".to_string(),
        "main.menu.delete" => "Apagar".to_string(),
        "main.menu.selectAll" => "Selecionar Tudo".to_string(),
        "main.menu.view" => "Visualizar".to_string(),
        "main.menu.reload" => "Recarregar".to_string(),
        "main.menu.forceReload" => "Forçar Recarregamento".to_string(),
        "main.menu.toggleDevTools" => "Ferramentas do Desenvolvedor".to_string(),
        "main.menu.resetZoom" => "Tamanho Real".to_string(),
        "main.menu.zoomIn" => "Aumentar Zoom".to_string(),
        "main.menu.zoomOut" => "Diminuir Zoom".to_string(),
        "main.menu.toggleFullScreen" => "Tela Cheia".to_string(),
        "main.menu.window" => "Janela".to_string(),
        "main.menu.minimize" => "Minimizar".to_string(),
        "main.menu.zoom" => "Zoom".to_string(),
        "main.menu.front" => "Trazer Tudo para a Frente".to_string(),
        "main.menu.help" => "Ajuda".to_string(),
        "main.dialog.openWorkspaceTitle" => "Abrir workspace do Modus".to_string(),
        "main.dialog.pngImage" => "Imagem PNG".to_string(),
        "main.notification.defaultTitle" => "Agente do Modus".to_string(),
        "main.notification.finished" => "O agente terminou a tarefa.".to_string(),
        "main.notification.failed" => "A execução do agente falhou: {message}".to_string(),
        "main.notification.permission" => "O agente precisa de permissão: {reason}".to_string(),
        "main.notification.question" => "O agente está aguardando sua resposta.".to_string(),
        "main.about.modelAttribution" => "Modelo de busca de ferramentas: pesos RERANK-03, modificados a partir do IBM Granite Embedding (ibm-granite/granite-embedding-97m-multilingual-r2, Copyright IBM), Licença Apache 2.0. Baixado sob demanda com seus arquivos LICENSE e NOTICE.".to_string(),
        _ => String::new(),
    }
}

pub fn main_text(key: &str, locale: Option<&str>, vars: Option<&serde_json::Value>) -> String {
    let localized = if resolve_group_room_locale(locale) == "pt" {
        main_text_pt(key)
    } else {
        String::new()
    };
    let template = if localized.is_empty() {
        main_text_en(key)
    } else {
        localized
    };
    fill_catalog_text(&template, vars)
}

pub fn modus_text(key: &str, locale: Option<&str>, vars: Option<&serde_json::Value>) -> String {
    let template = match (key, resolve_group_room_locale(locale)) {
        ("modus.modelNotFound", "pt") => {
            "Este modelo não está mais disponível. Escolha outro provedor.".to_string()
        }
        ("modus.modelNotFound", "zh") => "此模型已不可用。请选择其他提供商。".to_string(),
        ("modus.modelNotFound", _) => {
            "This model is no longer available. Choose another provider.".to_string()
        }
        _ => key.to_string(),
    };
    fill_catalog_text(&template, vars)
}

fn permission_trimmed_string(value: &serde_json::Value) -> Option<String> {
    let text = value.as_str()?;
    if text.trim().is_empty() {
        None
    } else {
        Some(text.to_string())
    }
}

fn permission_record(value: &serde_json::Value) -> serde_json::Map<String, serde_json::Value> {
    value
        .as_object()
        .cloned()
        .unwrap_or_else(serde_json::Map::new)
}

fn permission_in_tab(view_id: Option<String>) -> String {
    view_id
        .map(|id| format!(" in tab {id}"))
        .unwrap_or_else(|| " in the active tab".to_string())
}

fn permission_json_details(value: &serde_json::Value) -> String {
    serde_json::to_string_pretty(value).unwrap_or_else(|_| "null".to_string())
}

fn permission_prefix_lines(text: &str, prefix: &str) -> Vec<String> {
    text.split('\n')
        .map(|line| format!("{prefix}{line}"))
        .collect()
}

pub fn edit_diff(input: &serde_json::Value) -> String {
    let mut pairs = Vec::new();
    let mut push_pair = |value: &serde_json::Value| {
        let item = permission_record(value);
        let old_text = item
            .get("oldText")
            .or_else(|| item.get("old_string"))
            .or_else(|| item.get("oldString"))
            .and_then(|value| value.as_str());
        let new_text = item
            .get("newText")
            .or_else(|| item.get("new_string"))
            .or_else(|| item.get("newString"))
            .and_then(|value| value.as_str());
        if old_text.is_some() || new_text.is_some() {
            pairs.push((
                old_text.unwrap_or("").to_string(),
                new_text.unwrap_or("").to_string(),
            ));
        }
    };
    if let Some(edits) = input.get("edits").and_then(|value| value.as_array()) {
        for edit in edits {
            push_pair(edit);
        }
    } else {
        push_pair(input);
    }
    if pairs.is_empty() {
        return permission_json_details(input);
    }
    pairs
        .iter()
        .map(|(old_text, new_text)| {
            let mut lines = vec!["@@".to_string()];
            lines.extend(permission_prefix_lines(old_text, "-"));
            lines.extend(permission_prefix_lines(new_text, "+"));
            lines.join("\n")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn permission_description(summary: String, details: Option<String>) -> serde_json::Value {
    let mut output = serde_json::Map::new();
    output.insert("summary".to_string(), serde_json::Value::String(summary));
    if let Some(details) = details {
        output.insert("details".to_string(), serde_json::Value::String(details));
    }
    serde_json::Value::Object(output)
}

fn describe_cdp_call(input: &serde_json::Map<String, serde_json::Value>) -> serde_json::Value {
    let method = input
        .get("method")
        .and_then(permission_trimmed_string)
        .unwrap_or_else(|| "unknown method".to_string());
    let params = input
        .get("params")
        .map(permission_record)
        .unwrap_or_else(serde_json::Map::new);
    let tab = permission_in_tab(input.get("viewId").and_then(permission_trimmed_string));
    let params_value = serde_json::Value::Object(params);
    if method == "Runtime.evaluate" {
        if let Some(expression) = params_value
            .get("expression")
            .and_then(|value| value.as_str())
        {
            return permission_description(
                format!("Run JavaScript{tab}"),
                Some(expression.to_string()),
            );
        }
    }
    if method == "Runtime.callFunctionOn" {
        if let Some(declaration) = params_value
            .get("functionDeclaration")
            .and_then(|value| value.as_str())
        {
            return permission_description(
                format!("Run JavaScript{tab}"),
                Some(declaration.to_string()),
            );
        }
    }
    if method == "Page.navigate" {
        if let Some(url) = params_value.get("url").and_then(permission_trimmed_string) {
            return permission_description(format!("Open {url}{tab}"), None);
        }
    }
    if method.starts_with("Input.") {
        return permission_description(
            format!("Send input to the page{tab}"),
            Some(permission_json_details(&params_value)),
        );
    }
    permission_description(
        format!("Send browser command {method}{tab}"),
        Some(permission_json_details(&params_value)),
    )
}

pub fn describe_tool_call(tool_name: &str, raw_input: &serde_json::Value) -> serde_json::Value {
    let input = permission_record(raw_input);
    if tool_name == "browser_cdp" {
        return describe_cdp_call(&input);
    }
    if tool_name == "browser_tabs" {
        let action = input.get("action").and_then(permission_trimmed_string);
        if action.as_deref() == Some("new") {
            let suffix = input
                .get("url")
                .and_then(|value| value.as_str())
                .map(|url| format!(" at {url}"))
                .unwrap_or_default();
            return permission_description(format!("Open a new tab{suffix}"), None);
        }
        if action.as_deref() == Some("close") {
            let view_id = input
                .get("viewId")
                .and_then(permission_trimmed_string)
                .unwrap_or_else(|| "(active)".to_string());
            return permission_description(format!("Close tab {view_id}"), None);
        }
        if action.as_deref() == Some("select") {
            let view_id = input
                .get("viewId")
                .and_then(permission_trimmed_string)
                .unwrap_or_else(|| "(active)".to_string());
            return permission_description(format!("Switch to tab {view_id}"), None);
        }
        return permission_description("List browser tabs".to_string(), None);
    }
    if let Some(command) = input.get("command").and_then(permission_trimmed_string) {
        return permission_description("Run a shell command".to_string(), Some(command));
    }
    if let Some(path) = input.get("path").and_then(permission_trimmed_string) {
        if tool_name == "write" {
            let content = input
                .get("content")
                .and_then(|value| value.as_str())
                .unwrap_or("");
            return permission_description(format!("Write file {path}"), Some(content.to_string()));
        }
        if tool_name == "edit" {
            return permission_description(
                format!("Edit file {path}"),
                Some(edit_diff(&serde_json::Value::Object(input))),
            );
        }
        return permission_description(format!("Use {tool_name} on {path}"), None);
    }
    permission_description(
        format!("Use tool {tool_name}"),
        Some(permission_json_details(&serde_json::Value::Object(input))),
    )
}

pub fn has_pending_downloaded_update(state: &serde_json::Value) -> bool {
    match state.get("status").and_then(|value| value.as_str()) {
        Some("ready") | Some("waiting-for-agents") | Some("installing") => true,
        Some("failed") => state
            .get("appliesOnQuit")
            .and_then(|value| value.as_bool())
            .unwrap_or(false),
        _ => false,
    }
}

fn terminal_resize_dimension(value: Option<f64>, min: f64, max: f64) -> i64 {
    match value {
        Some(value) if value.is_finite() => value.round().clamp(min, max) as i64,
        _ => min as i64,
    }
}

pub fn terminal_resize_dimensions(cols: Option<f64>, rows: Option<f64>) -> serde_json::Value {
    serde_json::json!({
        "cols": terminal_resize_dimension(cols, 20.0, 500.0),
        "rows": terminal_resize_dimension(rows, 5.0, 200.0),
    })
}
