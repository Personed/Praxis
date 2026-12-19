mod plugins;
mod security_runtime_probe;

use modus_plugin_core::PluginHost;
use modus_terminal_core::rollout_policy::{TerminalOwnerMode, terminal_owner_rollout_decision};
use plugins::checkpoints::{CAPABILITY_LIST as CHECKPOINTS_CAPABILITY_LIST, CAPABILITY_RESTORE as CHECKPOINTS_CAPABILITY_RESTORE, CHECKPOINTS_PLUGIN_ID, CheckpointsPlugin};
use plugins::reviews::{CAPABILITY_LIST as REVIEWS_CAPABILITY_LIST, REVIEWS_PLUGIN_ID, ReviewsPlugin};
use plugins::agent_event_page::{AGENT_EVENT_PAGE_PLUGIN_ID, AgentEventPagePlugin, CAPABILITY_LIST_PAGE as AGENT_EVENT_PAGE_CAPABILITY};
use plugins::agent_runs::{AGENT_RUNS_PLUGIN_ID, AgentRunsPlugin, CAPABILITY_LIST as AGENT_RUNS_CAPABILITY_LIST};
use plugins::agent_sessions::{
  AGENT_SESSIONS_PLUGIN_ID, AgentSessionsPlugin,
  CAPABILITY_LIST as AGENT_SESSIONS_CAPABILITY_LIST,
  CAPABILITY_ARCHIVE as AGENT_SESSIONS_CAPABILITY_ARCHIVE,
  CAPABILITY_ARCHIVE_WORKSPACE_CHATS as AGENT_SESSIONS_CAPABILITY_ARCHIVE_WORKSPACE_CHATS,
  CAPABILITY_LIST_ARCHIVED as AGENT_SESSIONS_CAPABILITY_LIST_ARCHIVED,
  CAPABILITY_PIN as AGENT_SESSIONS_CAPABILITY_PIN,
  CAPABILITY_RENAME as AGENT_SESSIONS_CAPABILITY_RENAME,
  CAPABILITY_RESTORE as AGENT_SESSIONS_CAPABILITY_RESTORE,
  CAPABILITY_BRANCH_STATE as AGENT_SESSIONS_CAPABILITY_BRANCH_STATE,
};
use plugins::subagent_worktrees::{
  CAPABILITY_ABORT_APPLY as SUBAGENT_WORKTREES_CAPABILITY_ABORT_APPLY,
  CAPABILITY_APPLY as SUBAGENT_WORKTREES_CAPABILITY_APPLY,
  CAPABILITY_CLEANUP as SUBAGENT_WORKTREES_CAPABILITY_CLEANUP, SUBAGENT_WORKTREES_PLUGIN_ID,
  SubagentWorktreesPlugin,
};
use plugins::agents::{
  AGENTS_PLUGIN_ID, AgentsPlugin, CAPABILITY_ARCHIVE as AGENTS_CAPABILITY_ARCHIVE,
  CAPABILITY_LIST as AGENTS_CAPABILITY_LIST, CAPABILITY_OPEN_CHAT as AGENTS_CAPABILITY_OPEN_CHAT,
};
use plugins::context_search::{
  CAPABILITY_SEARCH as CONTEXT_CAPABILITY_SEARCH, CONTEXT_SEARCH_PLUGIN_ID, ContextSearchPlugin,
};
use plugins::docs_sources::{
  CAPABILITY_ADD as DOCS_SOURCES_CAPABILITY_ADD, CAPABILITY_LIST as DOCS_SOURCES_CAPABILITY_LIST,
  CAPABILITY_SEARCH as DOCS_SOURCES_CAPABILITY_SEARCH, DOCS_SOURCES_PLUGIN_ID, DocsSourcesPlugin,
};
use plugins::groups_migration::{
  CAPABILITY_DISMISS as GROUPS_MIGRATION_CAPABILITY_DISMISS,
  CAPABILITY_NOTICE as GROUPS_MIGRATION_CAPABILITY_NOTICE,
  CAPABILITY_TRANSCRIPT as GROUPS_MIGRATION_CAPABILITY_TRANSCRIPT,
  GROUPS_MIGRATION_PLUGIN_ID, GroupsMigrationPlugin,
};
use plugins::browser_recents::{
  BROWSER_RECENTS_PLUGIN_ID, BrowserRecentsPlugin,
  CAPABILITY_DELETE as BROWSER_RECENTS_CAPABILITY_DELETE,
  CAPABILITY_LIST as BROWSER_RECENTS_CAPABILITY_LIST,
};
use plugins::appearance::{
  APPEARANCE_PLUGIN_ID, AppearancePlugin,
  CAPABILITY_GET_STATE as APPEARANCE_CAPABILITY_GET_STATE,
  CAPABILITY_SET as APPEARANCE_CAPABILITY_SET,
};
use plugins::automations::{
  AUTOMATIONS_PLUGIN_ID, AutomationsPlugin,
  CAPABILITY_DELETE as AUTOMATIONS_CAPABILITY_DELETE,
  CAPABILITY_GET as AUTOMATIONS_CAPABILITY_GET,
  CAPABILITY_HISTORY as AUTOMATIONS_CAPABILITY_HISTORY,
  CAPABILITY_LIST as AUTOMATIONS_CAPABILITY_LIST,
  CAPABILITY_SET_ENABLED as AUTOMATIONS_CAPABILITY_SET_ENABLED,
  CAPABILITY_CREATE as AUTOMATIONS_CAPABILITY_CREATE,
  CAPABILITY_UPDATE as AUTOMATIONS_CAPABILITY_UPDATE,
  CAPABILITY_NEXT_OCCURRENCE as AUTOMATIONS_CAPABILITY_NEXT_OCCURRENCE,
  UNDEFINED_INPUT_KEY as AUTOMATIONS_UNDEFINED_INPUT_KEY,
};
use plugins::ui_language::{
  CAPABILITY_GET_STATE as UI_LANGUAGE_CAPABILITY_GET_STATE,
  CAPABILITY_SET as UI_LANGUAGE_CAPABILITY_SET, UI_LANGUAGE_PLUGIN_ID, UiLanguagePlugin,
};
use plugins::file_open::{
  CAPABILITY_OPEN as FILE_CAPABILITY_OPEN, FILE_OPEN_PLUGIN_ID, FileOpenPlugin,
};
use plugins::image_tools::{
  CAPABILITY_SAVE_IMAGE, CAPABILITY_WRITE_IMAGE, IMAGE_TOOLS_PLUGIN_ID, ImageToolsPlugin,
};
use plugins::files::{
  CAPABILITY_LIST as FILES_CAPABILITY_LIST, CAPABILITY_READ as FILES_CAPABILITY_READ,
  CAPABILITY_UNWATCH as FILES_CAPABILITY_UNWATCH, CAPABILITY_WATCH as FILES_CAPABILITY_WATCH,
  CAPABILITY_WATCH_STATUS as FILES_CAPABILITY_WATCH_STATUS, CAPABILITY_WRITE as FILES_CAPABILITY_WRITE,
  FILES_PLUGIN_ID, FilesPlugin,
};
use plugins::preview::{CAPABILITY_READ as PREVIEW_CAPABILITY_READ, PREVIEW_PLUGIN_ID, PreviewPlugin};
use plugins::skills::{
  CAPABILITY_CREATE as SKILLS_CAPABILITY_CREATE, CAPABILITY_GET as SKILLS_CAPABILITY_GET,
  CAPABILITY_LIST as SKILLS_CAPABILITY_LIST, SKILLS_PLUGIN_ID, SkillsPlugin,
};
use plugins::git::{
  CAPABILITY_BRANCHES as GIT_CAPABILITY_BRANCHES, CAPABILITY_CHECKOUT as GIT_CAPABILITY_CHECKOUT,
  CAPABILITY_DIFF_STATS as GIT_CAPABILITY_DIFF_STATS,
  CAPABILITY_DIFF_SESSION_STATS as GIT_CAPABILITY_DIFF_SESSION_STATS,
  CAPABILITY_RUN_WORKSPACE_REVISION as GIT_CAPABILITY_RUN_WORKSPACE_REVISION,
  CAPABILITY_DIFF_READ as GIT_CAPABILITY_DIFF_READ,
  CAPABILITY_DIFF_STATUS as GIT_CAPABILITY_DIFF_STATUS,
  CAPABILITY_DIFF_STAGE as GIT_CAPABILITY_DIFF_STAGE, CAPABILITY_DIFF_UNSTAGE as GIT_CAPABILITY_DIFF_UNSTAGE,
  CAPABILITY_DIFF_DISCARD_UNSTAGED as GIT_CAPABILITY_DIFF_DISCARD_UNSTAGED,
  CAPABILITY_DIFF_COMMIT_OR_PUSH as GIT_CAPABILITY_DIFF_COMMIT_OR_PUSH,
  CAPABILITY_DIFF_FILE_PATCH as GIT_CAPABILITY_DIFF_FILE_PATCH,
  CAPABILITY_DIFF_REVIEW as GIT_CAPABILITY_DIFF_REVIEW,
  CAPABILITY_INIT as GIT_CAPABILITY_INIT,
  CAPABILITY_IS_REPOSITORY as GIT_CAPABILITY_IS_REPOSITORY, CAPABILITY_LOG as GIT_CAPABILITY_LOG,
  CAPABILITY_UNWATCH as GIT_CAPABILITY_UNWATCH, CAPABILITY_WATCH as GIT_CAPABILITY_WATCH,
  GIT_PLUGIN_ID, GitPlugin,
};
use plugins::subagents::{
  CAPABILITY_CREATE as SUBAGENTS_CAPABILITY_CREATE,
  CAPABILITY_DELETE as SUBAGENTS_CAPABILITY_DELETE, CAPABILITY_GET as SUBAGENTS_CAPABILITY_GET,
  CAPABILITY_LIST as SUBAGENTS_CAPABILITY_LIST, CAPABILITY_UPDATE as SUBAGENTS_CAPABILITY_UPDATE,
  SUBAGENTS_PLUGIN_ID, SubagentsPlugin,
};
use plugins::mcp_config::{
  CAPABILITY_DELETE as MCP_CAPABILITY_DELETE, CAPABILITY_ENTRY as MCP_CAPABILITY_ENTRY,
  CAPABILITY_SET_ENABLED as MCP_CAPABILITY_SET_ENABLED, CAPABILITY_UPSERT as MCP_CAPABILITY_UPSERT,
  CAPABILITY_SYNC as MCP_CAPABILITY_SYNC, CAPABILITY_APPROVE as MCP_CAPABILITY_APPROVE,
  MCP_CONFIG_PLUGIN_ID, McpConfigPlugin,
};
use plugins::config_openers::{
  CAPABILITY_MCP_OPEN_CONFIG, CAPABILITY_SKILLS_OPEN_DIR, CAPABILITY_SUBAGENTS_OPEN_DIR,
  CONFIG_OPENERS_PLUGIN_ID, ConfigOpenersPlugin,
};
use plugins::personalization::{
  CAPABILITY_GET as PERSONALIZATION_CAPABILITY_GET, CAPABILITY_OPEN as PERSONALIZATION_CAPABILITY_OPEN,
  CAPABILITY_SAVE as PERSONALIZATION_CAPABILITY_SAVE, PERSONALIZATION_PLUGIN_ID, PersonalizationPlugin,
};
use plugins::rules::{
  CAPABILITY_GET_AGENTS as RULES_CAPABILITY_GET_AGENTS, CAPABILITY_LIST as RULES_CAPABILITY_LIST,
  CAPABILITY_SAVE_AGENTS as RULES_CAPABILITY_SAVE_AGENTS, RULES_PLUGIN_ID, RulesPlugin,
};
use plugins::startup_metrics::{
  CAPABILITY_RECORD as STARTUP_CAPABILITY_RECORD, STARTUP_METRICS_PLUGIN_ID, StartupMetricsPlugin,
};
use plugins::model_config::{
  CAPABILITY_CUSTOM_PROVIDER_CONFIG as MODEL_CONFIG_CAPABILITY_CUSTOM_PROVIDER_CONFIG,
  CAPABILITY_PROVIDER_CONNECTION_METHODS as MODEL_CONFIG_CAPABILITY_PROVIDER_CONNECTION_METHODS,
  MODEL_CONFIG_PLUGIN_ID, ModelConfigPlugin,
};
use plugins::terminal::{
  CAPABILITY_CREATE as TERMINAL_CAPABILITY_CREATE, CAPABILITY_KILL as TERMINAL_CAPABILITY_KILL,
  CAPABILITY_LIST as TERMINAL_CAPABILITY_LIST, CAPABILITY_REMOVE as TERMINAL_CAPABILITY_REMOVE,
  CAPABILITY_RESIZE as TERMINAL_CAPABILITY_RESIZE, CAPABILITY_WRITE as TERMINAL_CAPABILITY_WRITE,
  TERMINAL_PLUGIN_ID, TerminalPlugin,
};
use plugins::adaptive_harness::{
  ADAPTIVE_HARNESS_PLUGIN_ID, AdaptiveHarnessPlugin, CAPABILITY_FAILURE_BLACKLIST_CLEAR as HARNESS_CAPABILITY_FAILURE_BLACKLIST_CLEAR,
  CAPABILITY_FAILURE_BLACKLIST_LIST as HARNESS_CAPABILITY_FAILURE_BLACKLIST_LIST,
  CAPABILITY_INSIGHTS_GET as HARNESS_CAPABILITY_INSIGHTS_GET, CAPABILITY_PROMOTIONS_LIST as HARNESS_CAPABILITY_PROMOTIONS_LIST,
  CAPABILITY_PROMOTIONS_PROMOTE as HARNESS_CAPABILITY_PROMOTIONS_PROMOTE,
  CAPABILITY_PROMOTIONS_REJECT as HARNESS_CAPABILITY_PROMOTIONS_REJECT,
};
use plugins::project_memory::{
  CAPABILITY_DELETE as PROJECT_MEMORY_CAPABILITY_DELETE,
  CAPABILITY_MARK_OBSOLETE as PROJECT_MEMORY_CAPABILITY_MARK_OBSOLETE,
  CAPABILITY_SET_ENABLED as PROJECT_MEMORY_CAPABILITY_SET_ENABLED,
  CAPABILITY_SNAPSHOT as PROJECT_MEMORY_CAPABILITY_SNAPSHOT,
  CAPABILITY_VERIFY as PROJECT_MEMORY_CAPABILITY_VERIFY, PROJECT_MEMORY_PLUGIN_ID, ProjectMemoryPlugin,
};
use plugins::workspaces::{
  CAPABILITY_ENSURE_CHATS as WORKSPACE_CAPABILITY_ENSURE_CHATS,
  CAPABILITY_LIST as WORKSPACE_CAPABILITY_LIST, CAPABILITY_OPEN as WORKSPACE_CAPABILITY_OPEN,
  CAPABILITY_PIN as WORKSPACE_CAPABILITY_PIN,
  CAPABILITY_RENAME as WORKSPACE_CAPABILITY_RENAME, CAPABILITY_REVEAL as WORKSPACE_CAPABILITY_REVEAL,
  CAPABILITY_SELECT as WORKSPACE_CAPABILITY_SELECT,
  WORKSPACES_PLUGIN_ID, WorkspacesPlugin,
};
use plugins::permissions::{
  CAPABILITY_CLEAR_PROJECT_MODE as PERMISSIONS_CAPABILITY_CLEAR_PROJECT_MODE,
  CAPABILITY_GET_ADAPTIVE_AUTO_SPAWN as PERMISSIONS_CAPABILITY_GET_ADAPTIVE_AUTO_SPAWN,
  CAPABILITY_GET_ASK_MISSING_TARGET as PERMISSIONS_CAPABILITY_GET_ASK_MISSING_TARGET,
  CAPABILITY_GET_MODE as PERMISSIONS_CAPABILITY_GET_MODE,
  CAPABILITY_LIST_DECISIONS as PERMISSIONS_CAPABILITY_LIST_DECISIONS,
  CAPABILITY_SET_ADAPTIVE_AUTO_SPAWN as PERMISSIONS_CAPABILITY_SET_ADAPTIVE_AUTO_SPAWN,
  CAPABILITY_SET_ASK_MISSING_TARGET as PERMISSIONS_CAPABILITY_SET_ASK_MISSING_TARGET,
  CAPABILITY_SET_MODE as PERMISSIONS_CAPABILITY_SET_MODE,
  PERMISSIONS_PLUGIN_ID, PermissionsPlugin,
};
use plugins::shell_info::{
  CAPABILITY_APP_VERSION, CAPABILITY_SECURITY_STATE, SHELL_INFO_PLUGIN_ID, ShellInfoPlugin,
};
use plugins::window_controls::{
  CAPABILITY_CLOSE as WINDOW_CAPABILITY_CLOSE,
  CAPABILITY_GET_STATE as WINDOW_CAPABILITY_GET_STATE,
  CAPABILITY_MINIMIZE as WINDOW_CAPABILITY_MINIMIZE,
  CAPABILITY_TOGGLE_MAXIMIZE as WINDOW_CAPABILITY_TOGGLE_MAXIMIZE, WINDOW_CONTROLS_PLUGIN_ID,
  WindowControlsPlugin,
};
use plugins::updater::{
  CAPABILITY_CHECK, CAPABILITY_DISMISS, CAPABILITY_GET_STATE, CAPABILITY_INSTALL,
  CAPABILITY_OPEN_RELEASE, CAPABILITY_RESTART, CAPABILITY_SAVE_UI_STATE,
  CAPABILITY_TAKE_RESTORED_UI_STATE, UPDATE_PLUGIN_ID, UpdateRuntime, UpdaterPlugin,
};
use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{Emitter, Manager};

struct SidecarState {
  child: Mutex<Option<Child>>,
}

struct TerminalOwnerState {
  runtime: Mutex<Option<plugins::terminal_owner::TerminalOwnerRuntime>>,
}

struct KeychainState {
  #[allow(dead_code)]
  server: modus_reverse_rpc::ReverseRpcServer,
}

struct CdpPolicyState {
  #[allow(dead_code)]
  server: modus_reverse_rpc::ReverseRpcServer,
}

struct KiriRuntimeState {
  #[allow(dead_code)]
  server: modus_reverse_rpc::ReverseRpcServer,
}

struct WindowControlsReverseState {
  #[allow(dead_code)]
  server: modus_reverse_rpc::ReverseRpcServer,
}

async fn execute_plugin_capability(
  host: &PluginHost,
  capability: &'static str,
  context: serde_json::Value,
) -> Result<serde_json::Value, String> {
  host
    .registry()
    .execute(capability, context)
    .await
    .map_err(|error| error.to_string())
}

async fn execute_update_capability(
  host: &PluginHost,
  capability: &'static str,
) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host, capability, serde_json::Value::Null).await
}

#[tauri::command]
async fn modus_update_get_state(
  host: tauri::State<'_, PluginHost>,
) -> Result<serde_json::Value, String> {
  execute_update_capability(host.inner(), CAPABILITY_GET_STATE).await
}

#[tauri::command]
async fn modus_update_check(
  host: tauri::State<'_, PluginHost>,
) -> Result<serde_json::Value, String> {
  execute_update_capability(host.inner(), CAPABILITY_CHECK).await
}

#[tauri::command]
async fn modus_update_install(
  host: tauri::State<'_, PluginHost>,
) -> Result<serde_json::Value, String> {
  execute_update_capability(host.inner(), CAPABILITY_INSTALL).await
}

#[tauri::command]
async fn modus_update_dismiss(
  host: tauri::State<'_, PluginHost>,
) -> Result<serde_json::Value, String> {
  execute_update_capability(host.inner(), CAPABILITY_DISMISS).await
}

#[tauri::command]
async fn modus_update_restart(
  host: tauri::State<'_, PluginHost>,
) -> Result<serde_json::Value, String> {
  execute_update_capability(host.inner(), CAPABILITY_RESTART).await
}

#[tauri::command]
async fn modus_update_open_release(
  host: tauri::State<'_, PluginHost>,
) -> Result<serde_json::Value, String> {
  execute_update_capability(host.inner(), CAPABILITY_OPEN_RELEASE).await
}

#[tauri::command]
async fn modus_update_save_ui_state(
  host: tauri::State<'_, PluginHost>,
  input: serde_json::Value,
) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), CAPABILITY_SAVE_UI_STATE, input).await
}

#[tauri::command]
async fn modus_update_take_restored_ui_state(
  host: tauri::State<'_, PluginHost>,
) -> Result<serde_json::Value, String> {
  execute_update_capability(host.inner(), CAPABILITY_TAKE_RESTORED_UI_STATE).await
}

#[tauri::command]
async fn modus_app_version(host: tauri::State<'_, PluginHost>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), CAPABILITY_APP_VERSION, serde_json::Value::Null).await
}

#[tauri::command]
async fn modus_security_state(
  host: tauri::State<'_, PluginHost>,
) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), CAPABILITY_SECURITY_STATE, serde_json::Value::Null).await
}

#[tauri::command]
async fn modus_rules_list(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), RULES_CAPABILITY_LIST, input).await
}
#[tauri::command]
async fn modus_rules_get_agents(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), RULES_CAPABILITY_GET_AGENTS, input).await
}
#[tauri::command]
async fn modus_rules_save_agents(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), RULES_CAPABILITY_SAVE_AGENTS, input).await
}

#[tauri::command]
async fn modus_preview_read(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), PREVIEW_CAPABILITY_READ, input).await
}

#[tauri::command]
async fn modus_files_list(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), FILES_CAPABILITY_LIST, input).await
}
#[tauri::command]
async fn modus_files_read(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), FILES_CAPABILITY_READ, input).await
}

#[tauri::command]
async fn modus_files_write(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), FILES_CAPABILITY_WRITE, input).await
}

#[tauri::command]
async fn modus_files_watch(host: tauri::State<'_, PluginHost>, input: String) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), FILES_CAPABILITY_WATCH, serde_json::Value::String(input)).await
}

#[tauri::command]
async fn modus_files_watch_status(host: tauri::State<'_, PluginHost>, input: String) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), FILES_CAPABILITY_WATCH_STATUS, serde_json::Value::String(input)).await
}

#[tauri::command]
async fn modus_files_unwatch(host: tauri::State<'_, PluginHost>, input: String) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), FILES_CAPABILITY_UNWATCH, serde_json::Value::String(input)).await
}

#[tauri::command]
async fn modus_skills_list(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), SKILLS_CAPABILITY_LIST, input).await
}

#[tauri::command]
async fn modus_skills_get(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), SKILLS_CAPABILITY_GET, input).await
}

#[tauri::command]
async fn modus_skills_create(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), SKILLS_CAPABILITY_CREATE, input).await
}

#[tauri::command]
async fn modus_subagents_list(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), SUBAGENTS_CAPABILITY_LIST, input).await
}

#[tauri::command]
async fn modus_subagents_get(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), SUBAGENTS_CAPABILITY_GET, input).await
}

#[tauri::command]
async fn modus_subagents_create(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), SUBAGENTS_CAPABILITY_CREATE, input).await
}

#[tauri::command]
async fn modus_subagents_update(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), SUBAGENTS_CAPABILITY_UPDATE, input).await
}

#[tauri::command]
async fn modus_subagents_delete(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), SUBAGENTS_CAPABILITY_DELETE, input).await
}

#[tauri::command]
async fn modus_mcp_entry(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), MCP_CAPABILITY_ENTRY, input).await
}

/// `{ input? }`, keeping a missing argument distinct from an explicit `null`.
fn raw_input_context(request: &tauri::ipc::Request<'_>) -> serde_json::Value {
  let mut context = serde_json::json!({});
  if let tauri::ipc::InvokeBody::Json(serde_json::Value::Object(args)) = request.body()
    && let Some(input) = args.get("input")
  {
    context["input"] = input.clone();
  }
  context
}

#[tauri::command]
async fn modus_mcp_delete(host: tauri::State<'_, PluginHost>, request: tauri::ipc::Request<'_>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), MCP_CAPABILITY_DELETE, raw_input_context(&request)).await
}

#[tauri::command]
async fn modus_mcp_upsert(host: tauri::State<'_, PluginHost>, request: tauri::ipc::Request<'_>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), MCP_CAPABILITY_UPSERT, raw_input_context(&request)).await
}

#[tauri::command]
async fn modus_mcp_set_enabled(host: tauri::State<'_, PluginHost>, request: tauri::ipc::Request<'_>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), MCP_CAPABILITY_SET_ENABLED, raw_input_context(&request)).await
}

#[tauri::command]
async fn modus_mcp_sync(host: tauri::State<'_, PluginHost>, request: tauri::ipc::Request<'_>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), MCP_CAPABILITY_SYNC, raw_input_context(&request)).await
}

#[tauri::command]
async fn modus_mcp_approve(host: tauri::State<'_, PluginHost>, request: tauri::ipc::Request<'_>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), MCP_CAPABILITY_APPROVE, raw_input_context(&request)).await
}

#[tauri::command]
async fn modus_git_is_repository(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), GIT_CAPABILITY_IS_REPOSITORY, input).await
}

#[tauri::command]
async fn modus_git_watch(host: tauri::State<'_, PluginHost>, input: String) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), GIT_CAPABILITY_WATCH, serde_json::Value::String(input)).await
}

#[tauri::command]
async fn modus_git_unwatch(host: tauri::State<'_, PluginHost>, input: String) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), GIT_CAPABILITY_UNWATCH, serde_json::Value::String(input)).await
}

#[tauri::command]
async fn modus_git_init(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), GIT_CAPABILITY_INIT, input).await
}

#[tauri::command]
async fn modus_git_log(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), GIT_CAPABILITY_LOG, input).await
}

#[tauri::command]
async fn modus_git_branches(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), GIT_CAPABILITY_BRANCHES, input).await
}

#[tauri::command]
async fn modus_git_checkout(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), GIT_CAPABILITY_CHECKOUT, input).await
}

#[tauri::command]
async fn modus_git_diff_stats(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), GIT_CAPABILITY_DIFF_STATS, input).await
}

#[tauri::command]
async fn modus_git_diff_session_stats(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), GIT_CAPABILITY_DIFF_SESSION_STATS, input).await
}

#[tauri::command]
async fn modus_git_run_workspace_revision(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), GIT_CAPABILITY_RUN_WORKSPACE_REVISION, input).await
}

#[tauri::command]
async fn modus_git_diff_read(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), GIT_CAPABILITY_DIFF_READ, input).await
}

#[tauri::command]
async fn modus_git_diff_status(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), GIT_CAPABILITY_DIFF_STATUS, input).await
}

#[tauri::command]
async fn modus_git_diff_stage(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), GIT_CAPABILITY_DIFF_STAGE, input).await
}
#[tauri::command]
async fn modus_git_diff_unstage(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), GIT_CAPABILITY_DIFF_UNSTAGE, input).await
}
#[tauri::command]
async fn modus_git_diff_discard_unstaged(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), GIT_CAPABILITY_DIFF_DISCARD_UNSTAGED, input).await
}

#[tauri::command]
async fn modus_git_diff_commit_or_push(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), GIT_CAPABILITY_DIFF_COMMIT_OR_PUSH, input).await
}

#[tauri::command]
async fn modus_git_diff_file_patch(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), GIT_CAPABILITY_DIFF_FILE_PATCH, input).await
}

static DIFF_REVIEW_GENERATIONS: OnceLock<Mutex<std::collections::HashMap<String, u64>>> = OnceLock::new();

#[tauri::command]
async fn modus_git_diff_review(
  window: tauri::Window,
  host: tauri::State<'_, PluginHost>,
  input: serde_json::Value,
) -> Result<serde_json::Value, String> {
  let key = window.label().to_string();
  let generation = {
    let mut generations = DIFF_REVIEW_GENERATIONS.get_or_init(|| Mutex::new(std::collections::HashMap::new())).lock().map_err(|_| "review state lock failed")?;
    let next = generations.get(&key).copied().unwrap_or(0) + 1;
    generations.insert(key.clone(), next);
    next
  };
  let result = execute_plugin_capability(host.inner(), GIT_CAPABILITY_DIFF_REVIEW, input).await;
  let current = {
    let generations = DIFF_REVIEW_GENERATIONS.get_or_init(|| Mutex::new(std::collections::HashMap::new())).lock().map_err(|_| "review state lock failed")?;
    generations.get(&key).copied().unwrap_or(0)
  };
  if current != generation {
    return Ok(serde_json::json!({"state":"superseded"}));
  }
  result
}

#[tauri::command]
async fn modus_context_search(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), CONTEXT_CAPABILITY_SEARCH, input).await
}

#[tauri::command]
async fn modus_terminal_create(window: tauri::Window, host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), TERMINAL_CAPABILITY_CREATE, terminal_window_context(&window, input)).await
}

/// SEC-05: binds the calling window's label — main-owned, never renderer input —
/// into the capability context so terminal write/resize/kill/remove enforce the
/// window's workspace selection inside the plugin regardless of owner mode.
fn terminal_window_context(window: &tauri::Window, input: serde_json::Value) -> serde_json::Value {
  plugins::terminal::terminal_window_context_for_label(window.label(), input)
}

#[tauri::command]
async fn modus_terminal_write(window: tauri::Window, host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), TERMINAL_CAPABILITY_WRITE, terminal_window_context(&window, input)).await
}

#[tauri::command]
async fn modus_terminal_resize(window: tauri::Window, host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), TERMINAL_CAPABILITY_RESIZE, terminal_window_context(&window, input)).await
}

#[tauri::command]
async fn modus_terminal_kill(window: tauri::Window, host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), TERMINAL_CAPABILITY_KILL, terminal_window_context(&window, input)).await
}

#[tauri::command]
async fn modus_terminal_remove(window: tauri::Window, host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), TERMINAL_CAPABILITY_REMOVE, terminal_window_context(&window, input)).await
}

#[tauri::command]
async fn modus_terminal_list(window: tauri::Window, host: tauri::State<'_, PluginHost>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), TERMINAL_CAPABILITY_LIST, terminal_window_context(&window, serde_json::Value::Null)).await
}

#[tauri::command]
async fn modus_model_custom_provider_config(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), MODEL_CONFIG_CAPABILITY_CUSTOM_PROVIDER_CONFIG, input).await
}

#[tauri::command]
async fn modus_model_provider_connection_methods(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), MODEL_CONFIG_CAPABILITY_PROVIDER_CONNECTION_METHODS, input).await
}

#[tauri::command]
async fn modus_workspace_open(host: tauri::State<'_, PluginHost>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), WORKSPACE_CAPABILITY_OPEN, serde_json::Value::Null).await
}
#[tauri::command]
async fn modus_workspace_list(host: tauri::State<'_, PluginHost>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), WORKSPACE_CAPABILITY_LIST, serde_json::Value::Null).await
}
#[tauri::command]
async fn modus_workspace_ensure_chats(host: tauri::State<'_, PluginHost>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), WORKSPACE_CAPABILITY_ENSURE_CHATS, serde_json::Value::Null).await
}
#[tauri::command]
async fn modus_workspace_pin(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), WORKSPACE_CAPABILITY_PIN, input).await
}
/// Capability context `{ windowLabel, input? }` for commands scoped to the calling
/// window's workspace selection; `input` stays absent when the renderer sent `undefined`.
fn window_scoped_context(window: &tauri::Window, request: &tauri::ipc::Request<'_>) -> serde_json::Value {
  let mut context = serde_json::json!({ "windowLabel": window.label() });
  if let tauri::ipc::InvokeBody::Json(serde_json::Value::Object(args)) = request.body()
    && let Some(input) = args.get("input")
  {
    context["input"] = input.clone();
  }
  context
}

#[tauri::command]
async fn modus_workspace_select(
  window: tauri::Window,
  host: tauri::State<'_, PluginHost>,
  request: tauri::ipc::Request<'_>,
) -> Result<serde_json::Value, String> {
  let context = window_scoped_context(&window, &request);
  execute_plugin_capability(host.inner(), WORKSPACE_CAPABILITY_SELECT, context).await
}
#[tauri::command]
async fn modus_harness_insights_get(
  window: tauri::Window,
  host: tauri::State<'_, PluginHost>,
  request: tauri::ipc::Request<'_>,
) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), HARNESS_CAPABILITY_INSIGHTS_GET, window_scoped_context(&window, &request)).await
}
#[tauri::command]
async fn modus_harness_promotions_list(
  window: tauri::Window,
  host: tauri::State<'_, PluginHost>,
  request: tauri::ipc::Request<'_>,
) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), HARNESS_CAPABILITY_PROMOTIONS_LIST, window_scoped_context(&window, &request)).await
}
#[tauri::command]
async fn modus_harness_promotions_promote(
  window: tauri::Window,
  host: tauri::State<'_, PluginHost>,
  request: tauri::ipc::Request<'_>,
) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), HARNESS_CAPABILITY_PROMOTIONS_PROMOTE, window_scoped_context(&window, &request)).await
}
#[tauri::command]
async fn modus_harness_promotions_reject(
  window: tauri::Window,
  host: tauri::State<'_, PluginHost>,
  request: tauri::ipc::Request<'_>,
) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), HARNESS_CAPABILITY_PROMOTIONS_REJECT, window_scoped_context(&window, &request)).await
}
#[tauri::command]
async fn modus_harness_failure_blacklist_list(
  window: tauri::Window,
  host: tauri::State<'_, PluginHost>,
  request: tauri::ipc::Request<'_>,
) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), HARNESS_CAPABILITY_FAILURE_BLACKLIST_LIST, window_scoped_context(&window, &request)).await
}
#[tauri::command]
async fn modus_harness_failure_blacklist_clear(
  window: tauri::Window,
  host: tauri::State<'_, PluginHost>,
  request: tauri::ipc::Request<'_>,
) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), HARNESS_CAPABILITY_FAILURE_BLACKLIST_CLEAR, window_scoped_context(&window, &request)).await
}
#[tauri::command]
async fn modus_project_memory_snapshot(
  window: tauri::Window,
  host: tauri::State<'_, PluginHost>,
  request: tauri::ipc::Request<'_>,
) -> Result<serde_json::Value, String> {
  let context = window_scoped_context(&window, &request);
  execute_plugin_capability(host.inner(), PROJECT_MEMORY_CAPABILITY_SNAPSHOT, context).await
}
#[tauri::command]
async fn modus_project_memory_set_enabled(
  window: tauri::Window,
  host: tauri::State<'_, PluginHost>,
  request: tauri::ipc::Request<'_>,
) -> Result<serde_json::Value, String> {
  let context = window_scoped_context(&window, &request);
  execute_plugin_capability(host.inner(), PROJECT_MEMORY_CAPABILITY_SET_ENABLED, context).await
}
#[tauri::command]
async fn modus_project_memory_verify(
  window: tauri::Window,
  host: tauri::State<'_, PluginHost>,
  request: tauri::ipc::Request<'_>,
) -> Result<serde_json::Value, String> {
  let context = window_scoped_context(&window, &request);
  execute_plugin_capability(host.inner(), PROJECT_MEMORY_CAPABILITY_VERIFY, context).await
}
#[tauri::command]
async fn modus_project_memory_mark_obsolete(
  window: tauri::Window,
  host: tauri::State<'_, PluginHost>,
  request: tauri::ipc::Request<'_>,
) -> Result<serde_json::Value, String> {
  let context = window_scoped_context(&window, &request);
  execute_plugin_capability(host.inner(), PROJECT_MEMORY_CAPABILITY_MARK_OBSOLETE, context).await
}
#[tauri::command]
async fn modus_project_memory_delete(
  window: tauri::Window,
  host: tauri::State<'_, PluginHost>,
  request: tauri::ipc::Request<'_>,
) -> Result<serde_json::Value, String> {
  let context = window_scoped_context(&window, &request);
  execute_plugin_capability(host.inner(), PROJECT_MEMORY_CAPABILITY_DELETE, context).await
}
#[tauri::command]
async fn modus_workspace_rename(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), WORKSPACE_CAPABILITY_RENAME, input).await
}
#[tauri::command]
async fn modus_workspace_reveal(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), WORKSPACE_CAPABILITY_REVEAL, input).await
}

#[tauri::command]
async fn modus_docs_sources_list(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), DOCS_SOURCES_CAPABILITY_LIST, input).await
}
#[tauri::command]
async fn modus_docs_sources_add(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), DOCS_SOURCES_CAPABILITY_ADD, input).await
}
#[tauri::command]
async fn modus_docs_sources_search(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), DOCS_SOURCES_CAPABILITY_SEARCH, input).await
}

#[tauri::command]
async fn modus_checkpoints_list(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), CHECKPOINTS_CAPABILITY_LIST, input).await
}

#[tauri::command]
async fn modus_checkpoints_restore(
  window: tauri::Window,
  host: tauri::State<'_, PluginHost>,
  input: serde_json::Value,
) -> Result<serde_json::Value, String> {
  let checkpoint = match execute_plugin_capability(host.inner(), CHECKPOINTS_CAPABILITY_RESTORE, input).await {
    Ok(checkpoint) => checkpoint,
    Err(error) => {
      log::error!("checkpoint restore failed: {error}");
      return Err(error);
    }
  };
  let _ = window.emit(
    "agent:event",
    serde_json::json!({
      "type": "checkpoint.restored",
      "sessionId": checkpoint.get("sessionId").and_then(serde_json::Value::as_str).unwrap_or(""),
      "checkpointId": checkpoint.get("id").and_then(serde_json::Value::as_str).unwrap_or(""),
    }),
  );
  Ok(checkpoint)
}

#[tauri::command]
async fn modus_reviews_list(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), REVIEWS_CAPABILITY_LIST, input).await
}

#[tauri::command]
async fn modus_agent_event_page_list(
  host: tauri::State<'_, PluginHost>,
  input: serde_json::Value,
) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), AGENT_EVENT_PAGE_CAPABILITY, input).await
}

#[tauri::command]
async fn modus_agent_runs_list(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), AGENT_RUNS_CAPABILITY_LIST, input).await
}

#[tauri::command]
async fn modus_agent_sessions_list(host: tauri::State<'_, PluginHost>, input: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), AGENT_SESSIONS_CAPABILITY_LIST, input.unwrap_or(serde_json::Value::Null)).await
}

#[tauri::command]
async fn modus_agent_sessions_list_archived(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), AGENT_SESSIONS_CAPABILITY_LIST_ARCHIVED, input).await
}

#[tauri::command]
async fn modus_agent_sessions_pin(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), AGENT_SESSIONS_CAPABILITY_PIN, input).await
}

#[tauri::command]
async fn modus_agent_sessions_rename(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), AGENT_SESSIONS_CAPABILITY_RENAME, input).await
}

#[tauri::command]
async fn modus_agent_sessions_restore(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), AGENT_SESSIONS_CAPABILITY_RESTORE, input).await
}

#[tauri::command]
async fn modus_agent_branch_state(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), AGENT_SESSIONS_CAPABILITY_BRANCH_STATE, input).await
}

#[tauri::command]
async fn modus_agent_sessions_archive(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), AGENT_SESSIONS_CAPABILITY_ARCHIVE, input).await
}

#[tauri::command]
async fn modus_agent_sessions_archive_workspace_chats(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), AGENT_SESSIONS_CAPABILITY_ARCHIVE_WORKSPACE_CHATS, input).await
}

fn subagent_worktree_context(input: Option<serde_json::Value>) -> serde_json::Value {
  let mut context = serde_json::Map::new();
  if let Some(input) = input {
    context.insert("input".to_string(), input);
  }
  serde_json::Value::Object(context)
}

#[tauri::command]
async fn modus_subagent_worktrees_apply(host: tauri::State<'_, PluginHost>, input: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), SUBAGENT_WORKTREES_CAPABILITY_APPLY, subagent_worktree_context(input)).await
}

#[tauri::command]
async fn modus_subagent_worktrees_abort_apply(host: tauri::State<'_, PluginHost>, input: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), SUBAGENT_WORKTREES_CAPABILITY_ABORT_APPLY, subagent_worktree_context(input)).await
}

#[tauri::command]
async fn modus_subagent_worktrees_cleanup(host: tauri::State<'_, PluginHost>, input: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), SUBAGENT_WORKTREES_CAPABILITY_CLEANUP, subagent_worktree_context(input)).await
}

#[tauri::command]
async fn modus_agents_list(host: tauri::State<'_, PluginHost>, input: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), AGENTS_CAPABILITY_LIST, input.unwrap_or(serde_json::Value::Null)).await
}

#[tauri::command]
async fn modus_agents_archive(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), AGENTS_CAPABILITY_ARCHIVE, input).await
}

#[tauri::command]
async fn modus_agents_open_chat(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), AGENTS_CAPABILITY_OPEN_CHAT, input).await
}

#[tauri::command]
async fn modus_automations_list(host: tauri::State<'_, PluginHost>, input: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), AUTOMATIONS_CAPABILITY_LIST, input.unwrap_or(serde_json::Value::Null)).await
}

#[tauri::command]
async fn modus_automations_get(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), AUTOMATIONS_CAPABILITY_GET, input).await
}

#[tauri::command]
async fn modus_automations_history(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), AUTOMATIONS_CAPABILITY_HISTORY, input).await
}

#[tauri::command]
async fn modus_automations_delete(host: tauri::State<'_, PluginHost>, input: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
  let input = input.unwrap_or_else(|| serde_json::json!({ AUTOMATIONS_UNDEFINED_INPUT_KEY: true }));
  execute_plugin_capability(host.inner(), AUTOMATIONS_CAPABILITY_DELETE, input).await
}

#[tauri::command]
async fn modus_automations_set_enabled(host: tauri::State<'_, PluginHost>, input: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
  let input = input.unwrap_or_else(|| serde_json::json!({ AUTOMATIONS_UNDEFINED_INPUT_KEY: true }));
  execute_plugin_capability(host.inner(), AUTOMATIONS_CAPABILITY_SET_ENABLED, input).await
}

#[tauri::command]
async fn modus_automations_create(host: tauri::State<'_, PluginHost>, input: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
  let input = input.unwrap_or_else(|| serde_json::json!({ AUTOMATIONS_UNDEFINED_INPUT_KEY: true }));
  execute_plugin_capability(host.inner(), AUTOMATIONS_CAPABILITY_CREATE, input).await
}

#[tauri::command]
async fn modus_automations_update(host: tauri::State<'_, PluginHost>, input: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
  let input = input.unwrap_or_else(|| serde_json::json!({ AUTOMATIONS_UNDEFINED_INPUT_KEY: true }));
  execute_plugin_capability(host.inner(), AUTOMATIONS_CAPABILITY_UPDATE, input).await
}

#[tauri::command]
async fn modus_automations_next_occurrence(host: tauri::State<'_, PluginHost>, input: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
  let input = input.unwrap_or_else(|| serde_json::json!({ AUTOMATIONS_UNDEFINED_INPUT_KEY: true }));
  execute_plugin_capability(host.inner(), AUTOMATIONS_CAPABILITY_NEXT_OCCURRENCE, input).await
}

#[tauri::command]
async fn modus_groups_migration_notice(host: tauri::State<'_, PluginHost>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), GROUPS_MIGRATION_CAPABILITY_NOTICE, serde_json::Value::Null).await
}
#[tauri::command]
async fn modus_groups_migration_dismiss(host: tauri::State<'_, PluginHost>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), GROUPS_MIGRATION_CAPABILITY_DISMISS, serde_json::Value::Null).await
}
#[tauri::command]
async fn modus_groups_migration_transcript(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), GROUPS_MIGRATION_CAPABILITY_TRANSCRIPT, input).await
}

#[tauri::command]
async fn modus_browser_recents_list(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), BROWSER_RECENTS_CAPABILITY_LIST, input).await
}
#[tauri::command]
async fn modus_browser_recents_delete(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), BROWSER_RECENTS_CAPABILITY_DELETE, input).await
}

#[tauri::command]
async fn modus_permission_get_mode(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), PERMISSIONS_CAPABILITY_GET_MODE, input).await
}
#[tauri::command]
async fn modus_permission_set_mode(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), PERMISSIONS_CAPABILITY_SET_MODE, input).await
}
#[tauri::command]
async fn modus_permission_clear_project_mode(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), PERMISSIONS_CAPABILITY_CLEAR_PROJECT_MODE, input).await
}
#[tauri::command]
async fn modus_permission_get_ask_missing_target(host: tauri::State<'_, PluginHost>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), PERMISSIONS_CAPABILITY_GET_ASK_MISSING_TARGET, serde_json::Value::Null).await
}
#[tauri::command]
async fn modus_permission_list_decisions(host: tauri::State<'_, PluginHost>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), PERMISSIONS_CAPABILITY_LIST_DECISIONS, serde_json::Value::Null).await
}

#[tauri::command]
async fn modus_permission_get_adaptive_auto_spawn(host: tauri::State<'_, PluginHost>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), PERMISSIONS_CAPABILITY_GET_ADAPTIVE_AUTO_SPAWN, serde_json::Value::Null).await
}

#[tauri::command]
async fn modus_permission_set_adaptive_auto_spawn(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), PERMISSIONS_CAPABILITY_SET_ADAPTIVE_AUTO_SPAWN, input).await
}

#[tauri::command]
async fn modus_permission_set_ask_missing_target(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), PERMISSIONS_CAPABILITY_SET_ASK_MISSING_TARGET, input).await
}

#[tauri::command]
async fn modus_mcp_open_config(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), CAPABILITY_MCP_OPEN_CONFIG, input).await
}
#[tauri::command]
async fn modus_skills_open_dir(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), CAPABILITY_SKILLS_OPEN_DIR, input).await
}
#[tauri::command]
async fn modus_subagents_open_dir(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), CAPABILITY_SUBAGENTS_OPEN_DIR, input).await
}

#[tauri::command]
async fn modus_personalization_get(host: tauri::State<'_, PluginHost>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), PERSONALIZATION_CAPABILITY_GET, serde_json::Value::Null).await
}

#[tauri::command]
async fn modus_personalization_save(host: tauri::State<'_, PluginHost>, input: serde_json::Value) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), PERSONALIZATION_CAPABILITY_SAVE, input).await
}

#[tauri::command]
async fn modus_personalization_open(host: tauri::State<'_, PluginHost>) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), PERSONALIZATION_CAPABILITY_OPEN, serde_json::Value::Null).await
}

#[tauri::command]
async fn modus_app_startup_metric(
  host: tauri::State<'_, PluginHost>,
  input: serde_json::Value,
) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), STARTUP_CAPABILITY_RECORD, input).await
}

#[tauri::command]
async fn modus_file_open(
  host: tauri::State<'_, PluginHost>,
  input: serde_json::Value,
) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), FILE_CAPABILITY_OPEN, input).await
}

#[tauri::command]
async fn modus_clipboard_write_image(
  host: tauri::State<'_, PluginHost>,
  input: serde_json::Value,
) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), CAPABILITY_WRITE_IMAGE, input).await
}

#[tauri::command]
async fn modus_dialog_save_image(
  host: tauri::State<'_, PluginHost>,
  mut input: serde_json::Value,
) -> Result<serde_json::Value, String> {
  if let Ok(language) = execute_plugin_capability(
    host.inner(),
    UI_LANGUAGE_CAPABILITY_GET_STATE,
    serde_json::Value::Null,
  )
  .await
    && let Some(locale) = language.get("intlLocale").and_then(serde_json::Value::as_str)
    && let Some(object) = input.as_object_mut()
  {
    object.insert("locale".to_string(), serde_json::Value::String(locale.to_string()));
  }
  execute_plugin_capability(host.inner(), CAPABILITY_SAVE_IMAGE, input).await
}

#[tauri::command]
async fn modus_window_minimize(
  host: tauri::State<'_, PluginHost>,
) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), WINDOW_CAPABILITY_MINIMIZE, serde_json::Value::Null).await
}

#[tauri::command]
async fn modus_window_toggle_maximize(
  host: tauri::State<'_, PluginHost>,
) -> Result<serde_json::Value, String> {
  execute_plugin_capability(
    host.inner(),
    WINDOW_CAPABILITY_TOGGLE_MAXIMIZE,
    serde_json::Value::Null,
  )
  .await
}

#[tauri::command]
async fn modus_window_state(
  host: tauri::State<'_, PluginHost>,
) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), WINDOW_CAPABILITY_GET_STATE, serde_json::Value::Null).await
}

#[tauri::command]
async fn modus_window_close(
  host: tauri::State<'_, PluginHost>,
) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), WINDOW_CAPABILITY_CLOSE, serde_json::Value::Null).await
}

#[tauri::command]
async fn modus_ui_language_get(
  host: tauri::State<'_, PluginHost>,
) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), UI_LANGUAGE_CAPABILITY_GET_STATE, serde_json::Value::Null)
    .await
}

#[tauri::command]
async fn modus_ui_language_set(
  host: tauri::State<'_, PluginHost>,
  input: serde_json::Value,
) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), UI_LANGUAGE_CAPABILITY_SET, input).await
}

#[tauri::command]
async fn modus_appearance_get(
  host: tauri::State<'_, PluginHost>,
) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), APPEARANCE_CAPABILITY_GET_STATE, serde_json::Value::Null)
    .await
}

#[tauri::command]
async fn modus_appearance_set(
  host: tauri::State<'_, PluginHost>,
  input: serde_json::Value,
) -> Result<serde_json::Value, String> {
  execute_plugin_capability(host.inner(), APPEARANCE_CAPABILITY_SET, input).await
}

fn random_token() -> String {
  use rand::RngCore;
  let mut bytes = [0u8; 24];
  rand::rng().fill_bytes(&mut bytes);
  bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn renderer_platform() -> &'static str {
  match std::env::consts::OS {
    "macos" => "darwin",
    "windows" => "win32",
    platform => platform,
  }
}

fn renderer_system_version() -> String {
  let info = os_info::get();
  match info.version() {
    os_info::Version::Semantic(..) | os_info::Version::Custom(_) => info.version().to_string(),
    _ => String::new(),
  }
}

/// Packaged layout staged by scripts/stage-bundle-bin.mjs: <resources>/bin holds
/// node + the Rust service binaries, <resources>/sidecar/index.js and
/// <resources>/renderer/ the app files. Returns None in dev.
fn resource_root(app: &tauri::App) -> Option<std::path::PathBuf> {
  use tauri::Manager;
  app.path()
    .resource_dir()
    .ok()
    .filter(|dir| dir.join("sidecar").join("index.js").exists())
}

fn terminal_owner_host_paths(
  resources: Option<std::path::PathBuf>,
  dev_repo_root: impl FnOnce() -> std::io::Result<std::path::PathBuf>,
) -> std::io::Result<(std::path::PathBuf, String)> {
  let root = match resources {
    Some(path) => path,
    None => dev_repo_root()?,
  };
  let fallback = root.to_string_lossy().into_owned();
  Ok((root, fallback))
}

fn sidecar_command(
  manifest: &std::path::Path,
  resources: Option<&std::path::Path>,
) -> Result<Command, Box<dyn std::error::Error>> {
  if let Some(res) = resources {
    let node = res.join("bin").join(if cfg!(windows) { "node.exe" } else { "node" });
    let mut cmd = Command::new(node);
    crate::plugins::hide_console_window(&mut cmd);
    cmd.arg(res.join("sidecar").join("index.js"))
      .current_dir(res)
      .env("MODUS_RESOURCES_PATH", res);
    return Ok(cmd);
  }

  // Dev-only layout: src-tauri -> desktop -> apps -> repo root. This path is
  // compiled into packaged binaries too, so it must stay lazy and must not be
  // canonicalized when packaged resources are present.
  let repo_root = manifest.join("../../..").canonicalize()?;
  let sidecar = manifest.join("../out/sidecar/index.js").canonicalize()?;
  let mut cmd = Command::new("node");
  cmd.arg(&sidecar).current_dir(repo_root);
  Ok(cmd)
}

/// Spawn `node out/sidecar/index.js` and read the `MODUS_RPC_READY <port>` line.
fn spawn_sidecar(app: &tauri::App, terminal_reverse: Option<(u16, String)>, keychain_reverse: Option<(u16, String)>, cdp_policy_reverse: Option<(u16, String)>, kiri_runtime_reverse: Option<(u16, String)>, window_controls_reverse: Option<(u16, String)>) -> Result<(Child, u16, String), Box<dyn std::error::Error>> {
  let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
  let token = random_token();
  let resources = resource_root(app);
  let mut command = sidecar_command(manifest, resources.as_deref())?;

  if let Some((reverse_port, reverse_token)) = terminal_reverse {
    command
      .env("MODUS_TERMINAL_REVERSE_PORT", reverse_port.to_string())
      .env("MODUS_TERMINAL_REVERSE_TOKEN", reverse_token);
  }

  if let Some((keychain_port, keychain_token)) = keychain_reverse {
    command
      .env("MODUS_KEYCHAIN_REVERSE_PORT", keychain_port.to_string())
      .env("MODUS_KEYCHAIN_REVERSE_TOKEN", keychain_token);
  }

  if let Some((cdp_policy_port, cdp_policy_token)) = cdp_policy_reverse {
    command
      .env("MODUS_CDP_POLICY_REVERSE_PORT", cdp_policy_port.to_string())
      .env("MODUS_CDP_POLICY_REVERSE_TOKEN", cdp_policy_token);
  }

  if let Some((kiri_runtime_port, kiri_runtime_token)) = kiri_runtime_reverse {
    command
      .env("MODUS_KIRI_RUNTIME_REVERSE_PORT", kiri_runtime_port.to_string())
      .env("MODUS_KIRI_RUNTIME_REVERSE_TOKEN", kiri_runtime_token);
  }

  if let Some((window_controls_port, window_controls_token)) = window_controls_reverse {
    command
      .env("MODUS_WINDOW_CONTROLS_REVERSE_PORT", window_controls_port.to_string())
      .env("MODUS_WINDOW_CONTROLS_REVERSE_TOKEN", window_controls_token);
  }

  for key in [
    "MODUS_REV003_HIDDEN_VIEW_PROBE",
    "MODUS_REV003_HIDDEN_VIEW_PROBE_RESULT",
    "MODUS_REV003_HIDDEN_VIEW_PROBE_ARTIFACT_ROOT",
    "MODUS_REV003_HIDDEN_VIEW_PROBE_PROVENANCE",
    "MODUS_REV003_HIDDEN_VIEW_PROBE_PROVISION",
    "MODUS_REV003_HIDDEN_VIEW_PROBE_WORKSPACE_ROOT",
    "MODUS_REV003_HIDDEN_VIEW_PROBE_PROVENANCE_OUTPUT",
    "MODUS_REV003_HIDDEN_VIEW_PROBE_NEGATIVE_CONTROLS",
    "MODUS_REV003_HIDDEN_VIEW_PROBE_EXECUTE_NEGATIVE_CONTROLS",
    "MODUS_REV003_CONSUMER_PROBE",
    "MODUS_REV003_CONSUMER_PROBE_RESULT",
    "MODUS_REV003_CONSUMER_PROBE_ARTIFACT_ROOT",
    "MODUS_REV003_CONSUMER_PROBE_CONTROL",
    "MODUS_REV003_PROBE_CRASH_PHASE",
    // Documentation-only forwarding: these hooks act host-side; the sidecar
    // records them factually in control artifacts.
    "MODUS_REV003_PROBE_DISABLE_KIRI_REVERSE",
    "MODUS_REV003_PROBE_MALFORMED_OPERATION",
    "GITHUB_RUN_ID",
    "GITHUB_RUN_ATTEMPT",
  ] {
    if let Ok(value) = std::env::var(key) {
      command.env(key, value);
    }
  }

  let mut child = command
    .env("MODUS_RPC_TOKEN", &token)
    .env("MODUS_RPC_PORT", "0")
    .stdout(Stdio::piped())
    .stderr(Stdio::inherit())
    .spawn()?;

  let mut port = 0u16;
  if let Some(stdout) = child.stdout.take() {
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    loop {
      line.clear();
      if reader.read_line(&mut line)? == 0 {
        break;
      }
      print!("[sidecar] {}", line);
      if let Some(rest) = line.trim().strip_prefix("MODUS_RPC_READY ") {
        port = rest.trim().parse().unwrap_or(0);
        break;
      }
      if std::time::Instant::now() > deadline {
        break;
      }
    }
    // Keep draining sidecar logs in the background.
    std::thread::spawn(move || {
      let mut l = String::new();
      while reader.read_line(&mut l).map(|n| n > 0).unwrap_or(false) {
        print!("[sidecar] {}", l);
        l.clear();
      }
    });
  }
  if port == 0 {
    return Err("sidecar did not report an RPC port".into());
  }
  Ok((child, port, token))
}

/// Serve the renderer over real HTTP on 127.0.0.1 — the opaque `tauri://`
/// scheme breaks WebSocket and localStorage in WebKitGTK.
fn serve_frontend(app: &tauri::App) -> Result<u16, Box<dyn std::error::Error>> {
  let dist = match resource_root(app) {
    Some(res) => res.join("renderer"),
    None => std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
      .join("../out/renderer-web")
      .canonicalize()?,
  };
  let server = tiny_http::Server::http("127.0.0.1:0")
    .map_err(|e| std::io::Error::other(e.to_string()))?;
  let port = server
    .server_addr()
    .to_ip()
    .ok_or_else(|| std::io::Error::other("no listen addr"))?
    .port();

  let probe_csp_variant = security_runtime_probe::csp_variant();
  std::thread::spawn(move || {
    for request in server.incoming_requests() {
      if security_runtime_probe::is_event_request(&request) {
        security_runtime_probe::respond_to_event_request(request);
        continue;
      }
      let root = dist.clone();
      let probe_csp_variant = probe_csp_variant.clone();
      std::thread::spawn(move || {
        let url = request.url().split('?').next().unwrap_or("/").to_string();
        let rel = if url == "/" { "/index.html".to_string() } else { url };
        // Prevent path traversal.
        let rel = rel.trim_start_matches('/');
        if rel.contains("..") {
          let _ = request.respond(
            tiny_http::Response::from_string("forbidden").with_status_code(403),
          );
          return;
        }
        let path = root.join(rel);
        // SPA fallback for clean paths without an extension.
        let path = if path.exists() { path } else { root.join("index.html") };
        let mime = match path.extension().and_then(|e| e.to_str()) {
          Some("html") => "text/html; charset=utf-8",
          Some("js") | Some("mjs") => "text/javascript; charset=utf-8",
          Some("css") => "text/css; charset=utf-8",
          Some("svg") => "image/svg+xml",
          Some("png") => "image/png",
          Some("jpg") | Some("jpeg") => "image/jpeg",
          Some("webp") => "image/webp",
          Some("ico") => "image/x-icon",
          Some("woff") => "font/woff",
          Some("woff2") => "font/woff2",
          Some("json") => "application/json",
          Some("wasm") => "application/wasm",
          Some("ttf") => "font/ttf",
          Some("otf") => "font/otf",
          Some("map") => "application/json",
          _ => "application/octet-stream",
        };
        if probe_csp_variant.is_some() && path.extension().and_then(|e| e.to_str()) == Some("html") {
          if let Ok(html) = std::fs::read_to_string(&path) {
            let rewritten = security_runtime_probe::rewrite_html_for_variant(
              &html,
              probe_csp_variant.as_deref().unwrap_or_default(),
            );
            let response = tiny_http::Response::from_data(rewritten.into_bytes())
              .with_header(tiny_http::Header::from_bytes("Content-Type", mime).unwrap());
            let _ = request.respond(response);
            return;
          }
        }
        match std::fs::File::open(&path) {
          Ok(file) => {
            let response = tiny_http::Response::from_file(file)
              .with_header(tiny_http::Header::from_bytes("Content-Type", mime).unwrap());
            let _ = request.respond(response);
          }
          Err(_) => {
            let _ = request.respond(
              tiny_http::Response::from_string("not found").with_status_code(404),
            );
          }
        }
      });
    }
  });
  Ok(port)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .runtime(tauri_runtime_wry::Wry::default())
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
      app.handle().plugin(tauri_plugin_process::init())?;

      let migration = plugins::electron_migration::migrate_before_state_reads();
      if !migration.errors.is_empty() {
        log::warn!("electron state migration incomplete: {:?}", migration.errors);
      } else if migration.copied > 0 {
        log::info!(
          "electron state migration copied {} entr{}; skipped {} existing",
          migration.copied,
          if migration.copied == 1 { "y" } else { "ies" },
          migration.skipped
        );
      }

      if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        let probe_resources = resource_root(app);
        if probe_resources.is_some() {
          plugins::plugin_boot_probe::run_packaged_boot_probe(probe_resources.as_deref());
        }
      }

      let plugin_host = PluginHost::default();
      let updater_plugin = Arc::new(UpdaterPlugin::new(app.handle().clone()));
      let updater_runtime = updater_plugin.runtime();
      let ui_language_plugin = UiLanguagePlugin::new(app.handle().clone());
      let ui_language_runtime = ui_language_plugin.runtime();
      let appearance_plugin = Arc::new(AppearancePlugin::new(app.handle().clone()));
      let appearance_runtime = appearance_plugin.runtime();
      let window_controls_plugin = Arc::new(WindowControlsPlugin::new(app.handle().clone()));
      let window_controls_runtime = window_controls_plugin.runtime();
      let terminal_rollout = terminal_owner_rollout_decision(
        std::env::var("MODUS_TERMINAL_OWNER").ok().as_deref(),
        std::env::consts::OS,
        std::env::consts::ARCH,
      );
      if terminal_rollout.invalid_override {
        log::warn!(
          "[terminal-rollout] owner decision mode={} default={} platform={} override={} result=invalid-override",
          terminal_rollout.mode.as_str(),
          terminal_rollout.platform_default.as_str(),
          terminal_rollout.platform.as_str(),
          terminal_rollout.override_kind.as_str()
        );
      } else {
        log::info!(
          "[terminal-rollout] owner decision mode={} default={} platform={} override={}",
          terminal_rollout.mode.as_str(),
          terminal_rollout.platform_default.as_str(),
          terminal_rollout.platform.as_str(),
          terminal_rollout.override_kind.as_str()
        );
      }
      let terminal_owner = if terminal_rollout.mode == TerminalOwnerMode::Rust {
        let resources_path = resource_root(app);
        let packaged = resources_path.is_some();
        let (host_search_cwd, fallback_cwd) = terminal_owner_host_paths(resources_path.clone(), || {
          std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../..")
            .canonicalize()
        })?;
        Some(plugins::terminal_owner::start_terminal_owner(
          app.handle().clone(),
          resources_path,
          packaged,
          host_search_cwd,
          fallback_cwd,
          || {},
        )?)
      } else {
        None
      };
      let terminal_reverse = terminal_owner.as_ref().map(|runtime| {
        (runtime.reverse_port(), runtime.reverse_token().to_string())
      });
      let keychain_token = random_token();
      let keychain_server = plugins::keychain::start_keychain_reverse_rpc(keychain_token.clone())
        .map_err(|e| -> Box<dyn std::error::Error> { format!("keychain reverse rpc: {e}").into() })?;
      let keychain_reverse = Some((keychain_server.addr().port(), keychain_token));
      app.manage(KeychainState { server: keychain_server });
      let cdp_policy_token = random_token();
      let cdp_policy_server = plugins::cdp_policy::start_cdp_policy_reverse_rpc(cdp_policy_token.clone())
        .map_err(|e| -> Box<dyn std::error::Error> { format!("CDP policy reverse rpc: {e}").into() })?;
      let cdp_policy_reverse = Some((cdp_policy_server.addr().port(), cdp_policy_token));
      app.manage(CdpPolicyState { server: cdp_policy_server });
      // Probe-only induction (bridge_unavailable): when the packaged host runs
      // with MODUS_REV003_CONSUMER_PROBE=1 and the probe-specific disable env is
      // set, the reverse server genuinely never starts — the sidecar receives
      // no bridge endpoint and the real client fail-closed path is exercised.
      // Outside probe mode this env is inert and production is unchanged.
      let probe_disable_kiri_reverse = std::env::var("MODUS_REV003_CONSUMER_PROBE")
        .is_ok_and(|value| value == "1")
        && std::env::var("MODUS_REV003_PROBE_DISABLE_KIRI_REVERSE")
          .is_ok_and(|value| value == "1");
      let kiri_runtime_reverse = if probe_disable_kiri_reverse {
        eprintln!("[rev003-probe] Kiri runtime reverse server not started: MODUS_REV003_PROBE_DISABLE_KIRI_REVERSE probe induction active");
        None
      } else {
        let kiri_runtime_token = random_token();
        let kiri_runtime_server = plugins::kiri_runtime::start_kiri_runtime_reverse_rpc(kiri_runtime_token.clone())
          .map_err(|e| -> Box<dyn std::error::Error> { format!("Kiri runtime reverse rpc: {e}").into() })?;
        let reverse = Some((kiri_runtime_server.addr().port(), kiri_runtime_token));
        app.manage(KiriRuntimeState { server: kiri_runtime_server });
        reverse
      };
      let window_controls_reverse_token = random_token();
      let window_controls_reverse_server = plugins::window_controls_reverse::start_window_controls_reverse_rpc(
        window_controls_runtime.clone(),
        window_controls_reverse_token.clone(),
      )
      .map_err(|e| -> Box<dyn std::error::Error> { format!("window controls reverse rpc: {e}").into() })?;
      let window_controls_reverse = Some((window_controls_reverse_server.addr().port(), window_controls_reverse_token));
      app.manage(WindowControlsReverseState { server: window_controls_reverse_server });
      let terminal_effect_owner = terminal_owner.as_ref().map(|runtime| runtime.owner_arc());
      tauri::async_runtime::block_on(async {
        plugin_host.load_plugin(updater_plugin).await?;
        plugin_host.load_plugin(Arc::new(ui_language_plugin)).await?;
        plugin_host.load_plugin(appearance_plugin).await?;
        plugin_host.load_plugin(window_controls_plugin).await?;
        plugin_host.load_plugin(Arc::new(ImageToolsPlugin)).await?;
        plugin_host.load_plugin(Arc::new(FileOpenPlugin)).await?;
        plugin_host.load_plugin(Arc::new(StartupMetricsPlugin::new())).await?;
        plugin_host.load_plugin(Arc::new(PersonalizationPlugin)).await?;
        plugin_host.load_plugin(Arc::new(ConfigOpenersPlugin)).await?;
        plugin_host.load_plugin(Arc::new(FilesPlugin::new(app.handle().clone()))).await?;
        plugin_host.load_plugin(Arc::new(PreviewPlugin)).await?;
        plugin_host.load_plugin(Arc::new(RulesPlugin)).await?;
        plugin_host.load_plugin(Arc::new(SkillsPlugin::new(app.handle().clone()))).await?;
        plugin_host.load_plugin(Arc::new(GitPlugin::new(app.handle().clone()))).await?;
        plugin_host.load_plugin(Arc::new(SubagentsPlugin)).await?;
        plugin_host.load_plugin(Arc::new(McpConfigPlugin)).await?;
        plugin_host
          .load_plugin(Arc::new(TerminalPlugin::new(terminal_effect_owner.clone())))
          .await?;
        plugin_host.load_plugin(Arc::new(ModelConfigPlugin)).await?;
        plugin_host.load_plugin(Arc::new(WorkspacesPlugin)).await?;
        plugin_host.load_plugin(Arc::new(AdaptiveHarnessPlugin)).await?;
        plugin_host.load_plugin(Arc::new(ProjectMemoryPlugin)).await?;
        plugin_host.load_plugin(Arc::new(BrowserRecentsPlugin)).await?;
        plugin_host
          .load_plugin(Arc::new(ContextSearchPlugin::new(terminal_effect_owner)))
          .await?;
        plugin_host.load_plugin(Arc::new(DocsSourcesPlugin)).await?;
        plugin_host.load_plugin(Arc::new(GroupsMigrationPlugin)).await?;
        plugin_host.load_plugin(Arc::new(CheckpointsPlugin)).await?;
        plugin_host.load_plugin(Arc::new(ReviewsPlugin)).await?;
        plugin_host.load_plugin(Arc::new(AgentRunsPlugin)).await?;
        plugin_host.load_plugin(Arc::new(AgentEventPagePlugin)).await?;
        plugin_host.load_plugin(Arc::new(AgentSessionsPlugin)).await?;
        plugin_host
          .load_plugin(Arc::new(SubagentWorktreesPlugin::new(app.handle().clone())))
          .await?;
        plugin_host.load_plugin(Arc::new(AgentsPlugin)).await?;
        plugin_host.load_plugin(Arc::new(AutomationsPlugin)).await?;
        plugin_host.load_plugin(Arc::new(PermissionsPlugin)).await?;
        plugin_host
          .load_plugin(Arc::new(ShellInfoPlugin::new(app.handle().clone())))
          .await?;
        plugin_host.enable_plugin(UPDATE_PLUGIN_ID).await?;
        plugin_host.enable_plugin(UI_LANGUAGE_PLUGIN_ID).await?;
        plugin_host.enable_plugin(APPEARANCE_PLUGIN_ID).await?;
        plugin_host.enable_plugin(WINDOW_CONTROLS_PLUGIN_ID).await?;
        plugin_host.enable_plugin(IMAGE_TOOLS_PLUGIN_ID).await?;
        plugin_host.enable_plugin(FILE_OPEN_PLUGIN_ID).await?;
        plugin_host.enable_plugin(STARTUP_METRICS_PLUGIN_ID).await?;
        plugin_host.enable_plugin(PERSONALIZATION_PLUGIN_ID).await?;
        plugin_host.enable_plugin(CONFIG_OPENERS_PLUGIN_ID).await?;
        plugin_host.enable_plugin(FILES_PLUGIN_ID).await?;
        plugin_host.enable_plugin(PREVIEW_PLUGIN_ID).await?;
        plugin_host.enable_plugin(RULES_PLUGIN_ID).await?;
        plugin_host.enable_plugin(SKILLS_PLUGIN_ID).await?;
        plugin_host.enable_plugin(GIT_PLUGIN_ID).await?;
        plugin_host.enable_plugin(SUBAGENTS_PLUGIN_ID).await?;
        plugin_host.enable_plugin(MCP_CONFIG_PLUGIN_ID).await?;
        plugin_host.enable_plugin(TERMINAL_PLUGIN_ID).await?;
        plugin_host.enable_plugin(MODEL_CONFIG_PLUGIN_ID).await?;
        plugin_host.enable_plugin(WORKSPACES_PLUGIN_ID).await?;
        plugin_host.enable_plugin(ADAPTIVE_HARNESS_PLUGIN_ID).await?;
        plugin_host.enable_plugin(PROJECT_MEMORY_PLUGIN_ID).await?;
        plugin_host.enable_plugin(BROWSER_RECENTS_PLUGIN_ID).await?;
        plugin_host.enable_plugin(CONTEXT_SEARCH_PLUGIN_ID).await?;
        plugin_host.enable_plugin(DOCS_SOURCES_PLUGIN_ID).await?;
        plugin_host.enable_plugin(GROUPS_MIGRATION_PLUGIN_ID).await?;
        plugin_host.enable_plugin(CHECKPOINTS_PLUGIN_ID).await?;
        plugin_host.enable_plugin(REVIEWS_PLUGIN_ID).await?;
        plugin_host.enable_plugin(AGENT_RUNS_PLUGIN_ID).await?;
        plugin_host.enable_plugin(AGENT_EVENT_PAGE_PLUGIN_ID).await?;
        plugin_host.enable_plugin(AGENT_SESSIONS_PLUGIN_ID).await?;
        plugin_host.enable_plugin(SUBAGENT_WORKTREES_PLUGIN_ID).await?;
        plugin_host.enable_plugin(AGENTS_PLUGIN_ID).await?;
        plugin_host.enable_plugin(AUTOMATIONS_PLUGIN_ID).await?;
        plugin_host.enable_plugin(PERMISSIONS_PLUGIN_ID).await?;
        plugin_host.enable_plugin(SHELL_INFO_PLUGIN_ID).await
      })
      .map_err(|error| std::io::Error::other(error.to_string()))?;
      app.manage(plugin_host);
      app.manage(updater_runtime);
      if let Some(runtime) = terminal_owner {
        app.manage(TerminalOwnerState {
          runtime: Mutex::new(Some(runtime)),
        });
      }

      let (child, port, token) = spawn_sidecar(app, terminal_reverse, keychain_reverse, cdp_policy_reverse, kiri_runtime_reverse, window_controls_reverse)
        .map_err(|e| std::io::Error::other(e.to_string()))?;
      plugins::sidecar_rpc::configure(port, token.clone());
      plugins::terminal::start_shadow(port, token.clone());
      app.manage(SidecarState {
        child: Mutex::new(Some(child)),
      });

      // Inject the sidecar connection + environment before any page script runs.
      let rpc_json = serde_json::json!({ "port": port, "token": token });
      let env_json = serde_json::json!({
        "platform": renderer_platform(),
        "systemVersion": renderer_system_version(),
        "argv": [
          appearance_runtime.renderer_argument(),
          ui_language_runtime.renderer_argument(),
        ],
      });
      let init_script = format!(
        "window.__MODUS_RPC__={rpc_json};window.__MODUS_ENV__={env_json};{}",
        security_runtime_probe::initialization_script()
      );
      let frontend_port = serve_frontend(app)
        .map_err(|e| std::io::Error::other(e.to_string()))?;
      let webview_url = tauri::WebviewUrl::External(
        format!("http://127.0.0.1:{}/", frontend_port).parse().unwrap(),
      );
      let language_page_load = ui_language_runtime.clone();
      let appearance_page_load = appearance_runtime.clone();
      let window_builder = tauri::WebviewWindowBuilder::new(app, "main", webview_url)
        .title("Praxis")
        .inner_size(1440.0, 900.0)
        .resizable(true)
        .decorations(false)
        .visible(!cfg!(windows))
        .theme(appearance_runtime.preferred_theme())
        .transparent(appearance_runtime.initial_window_transparent())
        .background_color(appearance_runtime.initial_background_color());
      let window = window_builder
        .initialization_script(&init_script)
        .on_page_load(move |_window, payload| {
          if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
            plugins::review_smoke_probe::record_boot_event("main-window-ready");
            language_page_load.emit_current();
            appearance_page_load.emit_current();
          }
        })
        .build()?;
      plugins::review_smoke_probe::record_boot_event("window-built");
      // Keep the native accelerators. On Windows the menu bar would paint
      // behind the frameless WebView, so hide it before glass or first show.
      let menu = tauri::menu::Menu::default(app.handle())?;
      window.set_menu(menu)?;
      #[cfg(windows)]
      window.hide_menu()?;
      appearance_runtime.attach_window(window.clone());
      #[cfg(windows)]
      window.show()?;
      window_controls_runtime.attach_window(window.clone());
      let language_focus = ui_language_runtime.clone();
      let appearance_focus = appearance_runtime.clone();
      let window_controls_events = window_controls_runtime.clone();
      let window_label = window.label().to_string();
      window.on_window_event(move |event| match event {
        tauri::WindowEvent::Resized(_) => {
          window_controls_events.sync_state_after_native_change();
        }
        tauri::WindowEvent::Focused(true) => {
          let _ = language_focus.refresh();
          let _ = appearance_focus.refresh();
        }
        tauri::WindowEvent::ThemeChanged(_) => {
          let _ = appearance_focus.refresh();
        }
        tauri::WindowEvent::Destroyed => {
          plugins::workspace_selection::workspace_selections().clear_window(&window_label);
        }
        _ => {}
      });
      Ok(())
    })
    .invoke_handler(tauri::generate_handler![
      modus_update_get_state,
      modus_update_check,
      modus_update_install,
      modus_update_dismiss,
      modus_update_restart,
      modus_update_open_release,
      modus_update_save_ui_state,
      modus_update_take_restored_ui_state,
      modus_app_version,
      modus_security_state,
      modus_rules_list,
      modus_rules_get_agents,
      modus_rules_save_agents,
      modus_skills_list,
      modus_skills_get,
      modus_skills_create,
      modus_subagents_list,
      modus_subagents_get,
      modus_subagents_create,
      modus_subagents_update,
      modus_subagents_delete,
      modus_mcp_entry,
      modus_mcp_delete,
      modus_mcp_set_enabled,
      modus_mcp_upsert,
      modus_mcp_sync,
      modus_mcp_approve,
      modus_git_is_repository,
      modus_git_watch,
      modus_git_unwatch,
      modus_git_init,
      modus_git_log,
      modus_git_branches,
      modus_git_checkout,
      modus_git_diff_stats,
      modus_git_diff_session_stats,
      modus_git_run_workspace_revision,
      modus_git_diff_read,
      modus_git_diff_status,
      modus_git_diff_stage,
      modus_git_diff_unstage,
      modus_git_diff_discard_unstaged,
      modus_git_diff_commit_or_push,
      modus_git_diff_file_patch,
      modus_git_diff_review,
      modus_preview_read,
      modus_files_list,
      modus_files_read,
      modus_files_write,
      modus_files_watch,
      modus_files_watch_status,
      modus_files_unwatch,
      modus_context_search,
      modus_terminal_create,
      modus_terminal_write,
      modus_terminal_resize,
      modus_terminal_kill,
      modus_terminal_remove,
      modus_terminal_list,
      modus_model_custom_provider_config,
      modus_model_provider_connection_methods,
      modus_workspace_open,
      modus_workspace_list,
      modus_workspace_ensure_chats,
      modus_workspace_pin,
      modus_workspace_select,
      modus_project_memory_snapshot,
      modus_project_memory_set_enabled,
      modus_project_memory_verify,
      modus_project_memory_mark_obsolete,
      modus_project_memory_delete,
      modus_workspace_rename,
      modus_workspace_reveal,
      modus_harness_insights_get,
      modus_harness_promotions_list,
      modus_harness_promotions_promote,
      modus_harness_promotions_reject,
      modus_harness_failure_blacklist_list,
      modus_harness_failure_blacklist_clear,
      modus_docs_sources_list,
      modus_docs_sources_add,
      modus_docs_sources_search,
      modus_checkpoints_list,
      modus_checkpoints_restore,
      modus_reviews_list,
      modus_agent_runs_list,
      modus_agent_event_page_list,
      modus_agent_sessions_list,
      modus_agent_sessions_list_archived,
      modus_agent_sessions_pin,
      modus_agent_sessions_rename,
      modus_agent_sessions_restore,
      modus_agent_branch_state,
      modus_agent_sessions_archive,
      modus_agent_sessions_archive_workspace_chats,
      modus_subagent_worktrees_apply,
      modus_subagent_worktrees_abort_apply,
      modus_subagent_worktrees_cleanup,
      modus_agents_list,
      modus_agents_archive,
      modus_agents_open_chat,
      modus_automations_list,
      modus_automations_get,
      modus_automations_history,
      modus_automations_delete,
      modus_automations_set_enabled,
      modus_automations_create,
      modus_automations_update,
      modus_automations_next_occurrence,
      modus_groups_migration_notice,
      modus_groups_migration_dismiss,
      modus_groups_migration_transcript,
      modus_browser_recents_list,
      modus_browser_recents_delete,
      modus_permission_get_mode,
      modus_permission_set_mode,
      modus_permission_clear_project_mode,
      modus_permission_get_ask_missing_target,
      modus_permission_list_decisions,
      modus_permission_get_adaptive_auto_spawn,
      modus_permission_set_adaptive_auto_spawn,
      modus_permission_set_ask_missing_target,
      modus_mcp_open_config,
      modus_skills_open_dir,
      modus_subagents_open_dir,
      modus_personalization_get,
      modus_personalization_save,
      modus_personalization_open,
      modus_app_startup_metric,
      modus_file_open,
      modus_clipboard_write_image,
      modus_dialog_save_image,
      modus_window_minimize,
      modus_window_toggle_maximize,
      modus_window_state,
      modus_window_close,
      modus_ui_language_get,
      modus_ui_language_set,
      modus_appearance_get,
      modus_appearance_set,
    ])
    .build(tauri::generate_context!())
    .expect("error while building tauri application")
    .run(|app_handle, event| {
      if matches!(&event, tauri::RunEvent::ExitRequested { .. })
        && let Some(runtime) = app_handle.try_state::<UpdateRuntime>()
      {
        runtime.write_restore_snapshot_on_quit();
      }
      if matches!(&event, tauri::RunEvent::Exit)
        && let Some(state) = app_handle.try_state::<TerminalOwnerState>()
        && let Some(runtime) = state.runtime.lock().unwrap().take()
      {
        runtime.shutdown();
      }
      if matches!(&event, tauri::RunEvent::Exit)
        && let Some(state) = app_handle.try_state::<SidecarState>()
        && let Some(mut child) = state.child.lock().unwrap().take()
      {
        let _ = child.kill();
      }
    });
}


#[cfg(test)]
mod sidecar_command_tests {
  use super::{sidecar_command, terminal_owner_host_paths};
  use std::fs;

  fn test_root(name: &str) -> std::path::PathBuf {
    let root = std::env::temp_dir().join(format!("modus-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    root
  }


  #[test]
  fn packaged_terminal_owner_resources_do_not_resolve_dev_repo_root() {
    let root = test_root("packaged-terminal-owner");
    fs::create_dir_all(&root).unwrap();

    let (host_search_cwd, fallback_cwd) = terminal_owner_host_paths(Some(root.clone()), || {
      panic!("packaged terminal owner must not resolve compile-time dev paths")
    })
    .unwrap();

    assert_eq!(host_search_cwd, root);
    assert_eq!(fallback_cwd, root.to_string_lossy().into_owned());
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn dev_terminal_owner_resolves_repo_root_lazily() {
    let root = test_root("dev-terminal-owner");
    fs::create_dir_all(&root).unwrap();
    let canonical = root.canonicalize().unwrap();

    let (host_search_cwd, fallback_cwd) = terminal_owner_host_paths(None, || Ok(canonical.clone()))
      .unwrap();

    assert_eq!(host_search_cwd, canonical);
    assert_eq!(fallback_cwd, canonical.to_string_lossy().into_owned());
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn packaged_resources_do_not_touch_the_compiled_dev_repo_path() {
    let root = test_root("packaged-sidecar");
    fs::create_dir_all(root.join("sidecar")).unwrap();
    fs::write(root.join("sidecar").join("index.js"), "").unwrap();
    let missing_manifest = root.join("missing-runner-manifest");

    let command = sidecar_command(&missing_manifest, Some(&root)).unwrap();

    assert_eq!(command.get_current_dir(), Some(root.as_path()));
    assert_eq!(
      command.get_args().next(),
      Some(root.join("sidecar").join("index.js").as_os_str())
    );
    assert!(command.get_envs().any(|(key, value)| {
      key == "MODUS_RESOURCES_PATH" && value == Some(root.as_os_str())
    }));
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn dev_layout_still_canonicalizes_repo_and_sidecar() {
    let root = test_root("dev-sidecar");
    let manifest = root.join("apps/desktop/src-tauri");
    let sidecar = root.join("apps/desktop/out/sidecar");
    fs::create_dir_all(&manifest).unwrap();
    fs::create_dir_all(&sidecar).unwrap();
    fs::write(sidecar.join("index.js"), "").unwrap();

    let command = sidecar_command(&manifest, None).unwrap();

    assert_eq!(
      command.get_current_dir(),
      Some(root.canonicalize().unwrap().as_path())
    );
    assert_eq!(
      command.get_args().next(),
      Some(sidecar.join("index.js").canonicalize().unwrap().as_os_str())
    );
    let _ = fs::remove_dir_all(root);
  }
}
