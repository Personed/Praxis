//! Port of `process/managed-process-map.ts` and the `process:*` IPC inputs.
//! The live registries (terminals + GUI apps) stay with their owners; this
//! module only maps, scopes and validates.

use crate::contracts::{TerminalInfo, TerminalOrigin, TerminalStatus};
use crate::ipc::{non_empty_string, object, payload_error};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const PROCESS_LIST: &str = "process:list";
pub const PROCESS_KILL: &str = "process:kill";
/// No-payload signal fanned out to every window on any registry change.
pub const PROCESS_CHANGED: &str = "process:changed";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ManagedProcessKind {
    Terminal,
    App,
}

/// `ManagedProcessInfo`; field order matches both TypeScript mappers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagedProcessInfo {
    pub id: String,
    pub kind: ManagedProcessKind,
    pub origin: TerminalOrigin,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    pub label: String,
    pub status: TerminalStatus,
    pub started_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i64>,
}

/// The fields of `AppProcessInfo` the managed-process view reads.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppProcessSummary {
    pub id: String,
    pub pid: u32,
    pub name: String,
    pub window_title: Option<String>,
    pub workspace_id: Option<String>,
    pub session_id: Option<String>,
    pub run_id: Option<String>,
    pub started_at: String,
    pub status: TerminalStatus,
}

fn basename(value: &str) -> &str {
    value
        .split(['/', '\\'])
        .rfind(|segment| !segment.is_empty())
        .unwrap_or(value)
}

/// `shellName`: basename without a Windows launcher extension.
pub fn shell_name(shell: &str) -> String {
    let base = basename(shell);
    let lower = base.to_ascii_lowercase();
    let stripped = [".exe", ".cmd", ".bat", ".ps1"]
        .iter()
        .find(|extension| lower.ends_with(*extension))
        .map_or(base, |extension| &base[..base.len() - extension.len()]);
    if stripped.is_empty() {
        shell.to_string()
    } else {
        stripped.to_string()
    }
}

pub fn terminal_label(info: &TerminalInfo) -> String {
    if info.origin == TerminalOrigin::Agent
        && let Some(label) = info.title.as_ref().or(info.command.as_ref())
    {
        return label.clone();
    }
    shell_name(&info.shell)
}

pub fn terminal_to_managed(info: &TerminalInfo) -> ManagedProcessInfo {
    ManagedProcessInfo {
        id: info.id.clone(),
        kind: ManagedProcessKind::Terminal,
        origin: info.origin,
        workspace_id: Some(info.workspace_id.clone()),
        session_id: info.session_id.clone(),
        run_id: info.run_id.clone(),
        label: terminal_label(info),
        status: info.status,
        started_at: info.started_at.clone(),
        pid: info.pid,
        window_title: None,
        exit_code: info.exit_code,
    }
}

pub fn app_to_managed(info: &AppProcessSummary) -> ManagedProcessInfo {
    ManagedProcessInfo {
        id: info.id.clone(),
        kind: ManagedProcessKind::App,
        origin: TerminalOrigin::Agent,
        workspace_id: info.workspace_id.clone(),
        session_id: info.session_id.clone(),
        run_id: info.run_id.clone(),
        label: info.name.clone(),
        status: info.status,
        started_at: info.started_at.clone(),
        pid: Some(info.pid),
        window_title: info.window_title.clone(),
        exit_code: None,
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ManagedProcessQuery {
    pub workspace_id: Option<String>,
    pub session_id: Option<String>,
    pub run_id: Option<String>,
    pub origin: Option<TerminalOrigin>,
}

/// `matchesScope`: agent processes isolate by session, user ones by workspace.
pub fn matches_scope(process: &ManagedProcessInfo, query: &ManagedProcessQuery) -> bool {
    match process.origin {
        TerminalOrigin::Agent => {
            query.session_id.is_some() && process.session_id == query.session_id
        }
        TerminalOrigin::User => {
            query.workspace_id.is_some() && process.workspace_id == query.workspace_id
        }
    }
}

/// `selectManagedProcesses`: scope, run and origin filters, oldest first.
pub fn select_managed_processes(
    all: Vec<ManagedProcessInfo>,
    query: &ManagedProcessQuery,
) -> Vec<ManagedProcessInfo> {
    let mut selected: Vec<ManagedProcessInfo> = all
        .into_iter()
        .filter(|process| matches_scope(process, query))
        .filter(|process| query.run_id.is_none() || process.run_id == query.run_id)
        .filter(|process| query.origin.is_none_or(|origin| process.origin == origin))
        .collect();
    selected.sort_by(|a, b| a.started_at.cmp(&b.started_at));
    selected
}

/// `processListSchema` (non-strict; unknown keys stripped).
pub fn parse_process_list(input: Option<&Value>) -> Result<ManagedProcessQuery, String> {
    let object = object(input, PROCESS_LIST)?;
    let mut issues = Vec::new();
    let workspace_id = object
        .get("workspaceId")
        .and_then(|value| non_empty_string(Some(value), &mut issues));
    let session_id = object
        .get("sessionId")
        .and_then(|value| non_empty_string(Some(value), &mut issues));
    let origin = match object.get("origin") {
        None => None,
        Some(Value::String(value)) if value == "user" => Some(TerminalOrigin::User),
        Some(Value::String(value)) if value == "agent" => Some(TerminalOrigin::Agent),
        Some(_) => {
            issues.push("Invalid option: expected one of \"user\"|\"agent\"".into());
            None
        }
    };
    if !issues.is_empty() {
        return Err(payload_error(PROCESS_LIST, &issues));
    }
    Ok(ManagedProcessQuery {
        workspace_id,
        session_id,
        run_id: None,
        origin,
    })
}

/// `processKillSchema`.
pub fn parse_process_kill(input: Option<&Value>) -> Result<String, String> {
    let object = object(input, PROCESS_KILL)?;
    let mut issues = Vec::new();
    non_empty_string(object.get("id"), &mut issues)
        .ok_or_else(|| payload_error(PROCESS_KILL, &issues))
}

#[cfg(test)]
mod tests;
