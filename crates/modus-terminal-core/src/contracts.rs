//! Wire shapes of `shared/contracts` terminal types (`terminal:list`,
//! `terminal:create` results and `terminal:event` payloads).

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TerminalStatus {
    Running,
    Exited,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TerminalOrigin {
    User,
    Agent,
}

/// `TerminalInfo`. Field order follows the object built by `spawnTerminal`
/// (`pid`/`exitCode`/`endedAt` are appended later in TypeScript and are
/// serialized last here as well).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalInfo {
    pub id: String,
    pub workspace_id: String,
    pub cwd: String,
    pub shell: String,
    pub cols: u32,
    pub rows: u32,
    pub status: TerminalStatus,
    pub origin: TerminalOrigin,
    pub started_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<String>,
}

/// `TerminalEvent`, emitted on the `terminal:event` channel.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum TerminalEvent {
    #[serde(rename = "terminal.created")]
    Created { terminal: Box<TerminalInfo> },
    #[serde(rename = "terminal.data", rename_all = "camelCase")]
    Data { terminal_id: String, data: String },
    #[serde(rename = "terminal.exit", rename_all = "camelCase")]
    Exit {
        terminal_id: String,
        exit_code: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        signal: Option<i64>,
    },
}

/// `TerminalRead`, the agent-facing incremental read result.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalRead {
    pub terminal_id: String,
    pub status: TerminalStatus,
    pub origin: TerminalOrigin,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    pub cwd: String,
    pub shell: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i64>,
    pub started_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<String>,
    pub output: String,
    pub cursor: u64,
    pub truncated: bool,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn info() -> TerminalInfo {
        TerminalInfo {
            id: "t1".into(),
            workspace_id: "w1".into(),
            cwd: "/repo".into(),
            shell: "/bin/zsh".into(),
            cols: 80,
            rows: 24,
            status: TerminalStatus::Running,
            origin: TerminalOrigin::User,
            started_at: "2026-01-01T00:00:00.000Z".into(),
            command: None,
            title: None,
            session_id: None,
            run_id: None,
            pid: None,
            exit_code: None,
            ended_at: None,
        }
    }

    #[test]
    fn terminal_info_omits_absent_optional_fields() {
        assert_eq!(
            serde_json::to_value(info()).unwrap(),
            json!({
                "id": "t1",
                "workspaceId": "w1",
                "cwd": "/repo",
                "shell": "/bin/zsh",
                "cols": 80,
                "rows": 24,
                "status": "running",
                "origin": "user",
                "startedAt": "2026-01-01T00:00:00.000Z"
            })
        );
    }

    #[test]
    fn terminal_events_use_renderer_wire_names() {
        assert_eq!(
            serde_json::to_value(TerminalEvent::Data {
                terminal_id: "t1".into(),
                data: "hi".into()
            })
            .unwrap(),
            json!({ "type": "terminal.data", "terminalId": "t1", "data": "hi" })
        );
        assert_eq!(
            serde_json::to_value(TerminalEvent::Exit {
                terminal_id: "t1".into(),
                exit_code: 0,
                signal: None
            })
            .unwrap(),
            json!({ "type": "terminal.exit", "terminalId": "t1", "exitCode": 0 })
        );
        let created = serde_json::to_value(TerminalEvent::Created {
            terminal: Box::new(info()),
        })
        .unwrap();
        assert_eq!(created["type"], "terminal.created");
        assert_eq!(created["terminal"]["workspaceId"], "w1");
    }
}
