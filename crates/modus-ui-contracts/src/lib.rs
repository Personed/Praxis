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
mod personalization_settings;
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
mod session_view_contracts;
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
    CHANGE_SCOPES, build_change_tree, change_badge, change_scope_meta, flatten_change_tree,
    is_change_scope, split_change_path,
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
pub use personalization_settings::{
    personalization_dirty, personalization_edit_clears_message, personalization_initial_draft,
    personalization_save_accepted, personalization_save_disabled, personalization_status_keys,
    personalization_textarea_value,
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
    preview_request_key, prune_expanded_keys, prune_record_keys, split_diff_path,
    toggle_expanded_key,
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
pub use session_view_contracts::*;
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
