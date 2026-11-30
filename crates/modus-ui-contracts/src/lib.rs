//! Pure UI behavior contracts shared by the TypeScript renderer and Rust UI plugins.
//!
//! The first ported contract is the composer keyboard decision machine. It has
//! no DOM, React, Dioxus, or platform dependency; host shells translate their
//! native key events into [`ComposerKeyboardInput`] and execute the returned
//! [`ComposerKeyboardAction`].

mod agent_errors;
mod agent_events;
mod agent_roles;
mod agent_status;
mod anchored_popup;
mod approval_projects;
mod auto_scroll;
mod automation_schedule;
mod avatar_options;
mod branch_menu;
mod centre_out_order;
mod change_tree;
mod color_format;
mod commit_decorations;
mod composer_chrome;
mod composer_draft;
mod composer_input;
mod composer_misc;
mod composer_models;
mod composer_tokens;
mod conflict_prompt;
mod conversation_presentation;
mod design_tokens;
mod dictation;
mod diff_state;
mod diff_target;
mod doom_input;
mod doom_protocol;
mod doom_text;
mod drag_geometry;
mod files_panel;
mod files_provider;
mod format_clock;
mod group_error_messages;
mod group_integration;
mod group_room_texts;
pub mod home_ascii;
mod inline_diff;
mod locale_catalog;
mod managed_process;
mod markdown_math;
mod member_labels;
mod mentions;
mod message_queue;
mod model_picker;
mod model_thinking;
mod motion_contracts;
mod permission_describe;
mod plan_status;
mod provider_catalog;
mod provider_form;
mod provider_logo;
mod provider_model_groups;
mod question_draft;
mod run_stage;
mod run_state;
mod runtime_state;
mod search_normalize;
mod select_control;
mod session_ui_state;
mod settings_nav;
mod shell_layout;
mod shell_state;
mod streaming_index;
mod subagent_state;
mod subagent_worktree_review;
mod terminal_output;
mod text_catalogs;
mod timeline_blocks;
mod tool_catalog;
mod ui_intl;
mod ui_misc;
mod ui_primitives;
mod ui_state_utils;
mod update_toast;
mod workspace_links;

pub use agent_errors::describe_agent_error;
use agent_events::json_set;
pub use agent_events::{
    append_agent_events, append_unique_agent_events, fold_agent_events, prepend_agent_event_page,
};
pub use agent_roles::{
    agent_generation_defaults, agent_roles, agent_templates, allocate_unique_group_avatar_shapes,
    capabilities_for_role, derived_role_id, describe_capabilities, effective_capabilities,
    get_agent_role, get_agent_template, group_capability_ids, group_supported_task_kinds,
    has_custom_work_types, normalize_group_member_capabilities, role_id_for_label,
};
pub use agent_status::{
    retry_status_info, retry_status_working_label, retry_status_working_suffix,
};
pub use anchored_popup::anchored_popup_style;
pub use approval_projects::{approval_project_label, approval_project_tabs};
pub use centre_out_order::centre_out_order;
pub use change_tree::{
    build_change_tree, change_badge, flatten_change_tree, is_change_scope, split_change_path,
};
pub use color_format::css_color_to_monaco_hex;
pub use commit_decorations::{CommitTipDecorations, commit_decorations};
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
pub use model_picker::{
    MODUS_MODEL_PREFIX, build_model_picker_groups, is_hidden_picker_model, is_modus_model,
    is_modus_model_id, selectable_models,
};
pub use terminal_output::{parse_terminal_output, terminal_command};
pub use ui_misc::{class_names, file_ref_core, looks_like_file_ref, tool_target_path, width_tier};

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
pub use provider_catalog::{
    compare_model_config, model_matches_filter, model_matches_query,
    normalize_provider_search_value, provider_matches_query, provider_status,
};
pub use provider_form::{
    ProviderFormError, create_custom_model_row, model_config_to_row, parse_optional_number,
    record_to_key_value_rows, row_protocol, row_thinking_level_map, row_to_model_input,
    slugify_provider_id,
};
pub use provider_model_groups::{ProviderModelGroupText, group_provider_models_with_text};
pub use question_draft::{initial_question_draft, question_kind};
pub use run_stage::{RunStage, RunStageText, current_run_stage, run_stage_text, tool_stage};
pub use search_normalize::normalize_search_text;
pub use ui_intl::{format_ui_compact_age, format_ui_relative_time};

pub use auto_scroll::{
    can_scroll, distance_from_bottom, should_auto_follow, should_pin_on_end,
    should_show_scroll_to_latest,
};
pub use automation_schedule::{
    find_missed_automation_occurrences, local_datetime_to_instant, next_automation_occurrence,
};
pub use branch_menu::branch_menu_groups;
pub use composer_draft::*;
pub use composer_input::*;
pub use conversation_presentation::*;
pub use drag_geometry::{drag_box_meets_minimum, normalized_drag_box, rects_overlap};
pub use files_provider::{
    group_provider_models, has_live_files_watch, lookup_model, restore_queued_to_draft,
    should_skip_pdf_refit,
};
pub use group_room_texts::{
    files_search_plural_text, files_search_text, group_plural_text, group_text,
    is_legacy_waiting_for_you_body, localize_group_status_body, match_group_status_body,
};
use inline_diff::nonempty_json_array;
pub use inline_diff::{
    compute_edit_inline_diff, compute_write_inline_diff, inline_diff_from_tool_args,
};
pub use locale_catalog::*;
pub use markdown_math::*;
pub use member_labels::{branch_name_from_value, member_label_text, member_labels};
pub use mentions::{
    active_mention_query, is_mention_href, link_mentions_in_markdown, mention_href,
    mention_suggestions, split_mentions,
};
pub use model_thinking::{
    model_identity_label, model_thinking_options, selected_thinking_label, selected_thinking_option,
};
pub use motion_contracts::{
    begin_resize_gesture, composer_image_chip_motion, end_resize_gesture, image_viewer_motion,
    motion_css_value, motion_css_var, motion_layout_snap, motion_offset, motion_preset,
    motion_reduced_fade, motion_reduced_swap_fade, motion_transition, motion_tween,
    nav_rail_motion, panel_width_motion, queued_prompt_motion, reduced_motion_target,
    swap_motion_transition, timeline_preview_motion, trim_incomplete_trailing_tag,
};
pub use permission_describe::{describe_tool_call, edit_diff};
pub use plan_status::{criterion_evidence_status, effective_build_status, normalize_plan};
pub use provider_logo::{
    hex_luminance, provider_logo_color, provider_logo_fallback_label, resolve_provider_logo,
    resolve_provider_logo_fill,
};
pub use run_state::*;
pub use runtime_state::{has_pending_downloaded_update, terminal_resize_dimensions};
pub use select_control::{
    EMPTY_SELECT_OPTION, decode_select_control_value, encode_select_control_value,
    select_control_display_label, select_control_model, select_control_value,
};
pub use session_ui_state::{SessionScrollMemory, decode_group_error_message, is_group_error_code};
pub use settings_nav::{filter_settings_nav, group_settings_nav};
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
pub use streaming_index::next_streaming_index;
pub use subagent_state::*;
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
pub use ui_state_utils::{
    compute_browser_view_bounds, detect_thinking_preset, is_composer_draft_empty,
    is_navigation_untouched, key_value_rows_to_record, normalize_provider_logo_key,
    parse_positive_integer, plan_ui_restore, resolve_theme_preference, same_browser_bounds,
};
pub use update_toast::update_toast_content;
pub use workspace_links::*;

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
