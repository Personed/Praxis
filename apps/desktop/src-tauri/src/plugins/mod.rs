pub mod adaptive_harness;
pub mod agent_event_page;
pub mod agent_runs;
pub mod agent_sessions;
pub mod agents;
pub mod appearance;
pub mod automations;
pub mod browser_recents;
pub mod checkpoints;
pub mod cdp_policy;
pub mod context_search;
pub mod reviews;
pub mod docs_sources;
pub mod groups_migration;
pub mod electron_migration;
pub mod harness_insights;
pub mod uuid;
pub mod ui_language;
pub mod updater;
pub mod shell_info;
pub mod window_controls;
pub mod window_controls_reverse;
pub mod image_tools;
pub mod file_open;
pub mod startup_metrics;
pub mod personalization;
pub mod rules;
pub mod config_openers;
pub mod files;
pub mod preview;
pub mod markdown_config;
pub mod mcp_config;
pub mod js_json;
pub mod skills;
pub mod git;
pub mod subagent_worktrees;
pub mod subagents;
pub mod permissions;
pub mod plugin_boot_probe;
pub mod review_smoke_probe;
pub mod sidecar_rpc;
pub mod sqlite;
pub mod workspaces;
pub mod workspace_selection;
pub mod project_memory;
pub mod model_config;
pub mod terminal;
pub mod keychain;
pub mod kiri_runtime;
pub mod terminal_owner;

#[cfg(windows)]
pub(crate) fn hide_console_window(command: &mut std::process::Command) {
  use std::os::windows::process::CommandExt;
  // CREATE_NO_WINDOW: packaged helper processes must not flash a console.
  command.creation_flags(0x08000000);
}

#[cfg(not(windows))]
pub(crate) fn hide_console_window(_command: &mut std::process::Command) {}
