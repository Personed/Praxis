use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalProcessInput {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub workspace_id: String,
    #[serde(default)]
    pub shell: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub origin: String,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub run_id: Option<String>,
    #[serde(default)]
    pub pid: Option<i64>,
    #[serde(default)]
    pub exit_code: Option<i64>,
    #[serde(default)]
    pub started_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppProcessInput {
    pub id: String,
    pub pid: i64,
    pub name: String,
    pub window_title: Option<String>,
    pub workspace_id: Option<String>,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub run_id: Option<String>,
    #[serde(default)]
    pub started_at: String,
    #[serde(default)]
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ManagedProcessInfo {
    pub id: String,
    pub kind: String,
    #[serde(default)]
    pub origin: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[serde(default)]
    pub run_id: Option<String>,
    pub label: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub started_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[serde(default)]
    pub pid: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[serde(default)]
    pub exit_code: Option<i64>,
}

fn basename(value: &str) -> &str {
    value
        .split(['/', '\\'])
        .rfind(|part| !part.is_empty())
        .unwrap_or(value)
}

pub fn shell_name(shell: &str) -> String {
    let base = basename(shell);
    let lower = base.to_ascii_lowercase();
    for extension in [".exe", ".cmd", ".bat", ".ps1"] {
        if lower.ends_with(extension) {
            let stripped = &base[..base.len() - extension.len()];
            return if stripped.is_empty() {
                shell.to_string()
            } else {
                stripped.to_string()
            };
        }
    }
    if base.is_empty() {
        shell.to_string()
    } else {
        base.to_string()
    }
}

pub fn terminal_label(info: &TerminalProcessInput) -> String {
    if info.origin == "agent" {
        info.title
            .clone()
            .or_else(|| info.command.clone())
            .unwrap_or_else(|| shell_name(&info.shell))
    } else {
        shell_name(&info.shell)
    }
}

pub fn terminal_to_managed(info: &TerminalProcessInput) -> ManagedProcessInfo {
    ManagedProcessInfo {
        id: info.id.clone(),
        kind: "terminal".to_string(),
        origin: info.origin.clone(),
        workspace_id: Some(info.workspace_id.clone()),
        session_id: info.session_id.clone(),
        run_id: info.run_id.clone(),
        label: terminal_label(info),
        status: info.status.clone(),
        started_at: info.started_at.clone(),
        pid: info.pid,
        window_title: None,
        exit_code: info.exit_code,
    }
}

pub fn app_to_managed(info: &AppProcessInput) -> ManagedProcessInfo {
    ManagedProcessInfo {
        id: info.id.clone(),
        kind: "app".to_string(),
        origin: "agent".to_string(),
        workspace_id: info.workspace_id.clone(),
        session_id: info.session_id.clone(),
        run_id: info.run_id.clone(),
        label: info.name.clone(),
        status: info.status.clone(),
        started_at: info.started_at.clone(),
        pid: Some(info.pid),
        window_title: info.window_title.clone(),
        exit_code: None,
    }
}

pub fn matches_scope(process: &ManagedProcessInfo, scope: &Map<String, Value>) -> bool {
    if process.origin == "agent" {
        scope
            .get("sessionId")
            .and_then(Value::as_str)
            .is_some_and(|session| process.session_id.as_deref() == Some(session))
    } else {
        scope
            .get("workspaceId")
            .and_then(Value::as_str)
            .is_some_and(|workspace| process.workspace_id.as_deref() == Some(workspace))
    }
}

pub fn select_managed_processes(
    all: &[ManagedProcessInfo],
    query: &Map<String, Value>,
) -> Vec<ManagedProcessInfo> {
    let run_id = query.get("runId").and_then(Value::as_str);
    let origin = query.get("origin").and_then(Value::as_str);
    let mut selected = all
        .iter()
        .filter(|process| matches_scope(process, query))
        .filter(|process| run_id.is_none_or(|run| process.run_id.as_deref() == Some(run)))
        .filter(|process| origin.is_none_or(|value| process.origin == value))
        .cloned()
        .collect::<Vec<_>>();
    selected.sort_by(|a, b| a.started_at.cmp(&b.started_at));
    selected
}

pub fn select_managed_process_sources(
    terminals: &[TerminalProcessInput],
    apps: &[AppProcessInput],
    query: &Map<String, Value>,
) -> Vec<ManagedProcessInfo> {
    let all = terminals
        .iter()
        .map(terminal_to_managed)
        .chain(apps.iter().map(app_to_managed))
        .collect::<Vec<_>>();
    select_managed_processes(&all, query)
}

/// ECMAScript WhiteSpace + LineTerminator (`String.prototype.trim`).
fn is_js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\u{0009}'
            | '\u{000A}'
            | '\u{000B}'
            | '\u{000C}'
            | '\u{000D}'
            | '\u{0020}'
            | '\u{00A0}'
            | '\u{1680}'
            | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
}

fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_whitespace)
}

/// `parseWindowsProcess` from `platform-process-ops.ts`: parse PowerShell
/// `Get-Process` output as trimmed name/window-title lines.
pub fn parse_windows_process(stdout: &str, pid: i64) -> Value {
    let lines = stdout.split('\n').map(js_trim).collect::<Vec<_>>();
    let name = lines.first().copied().unwrap_or("");
    let window_title = lines.get(1).copied().unwrap_or("");
    let mut output = serde_json::json!({
        "pid": pid,
        "name": if name.is_empty() { format!("pid {pid}") } else { name.to_string() },
    });
    if !window_title.is_empty() {
        output["windowTitle"] = Value::String(window_title.to_string());
    }
    output
}

/// `parseUnixProcess` from `platform-process-ops.ts`: reduce trimmed `ps`
/// output to the final slash-separated command component.
pub fn parse_unix_process(stdout: &str, pid: i64) -> Value {
    let command = js_trim(stdout);
    let basename = command.rsplit('/').next().unwrap_or(command);
    serde_json::json!({
        "pid": pid,
        "name": if basename.is_empty() { format!("pid {pid}") } else { basename.to_string() },
    })
}
