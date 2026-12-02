//! Newline-delimited JSON protocol spoken with the `modus-pty-host` binary.

use crate::contracts::{TerminalInfo, TerminalOrigin, TerminalStatus};
use serde::ser::SerializeMap;
use serde::{Deserialize, Serialize, Serializer};

/// Ordered environment map: preserves the key order of the TypeScript object
/// literal on the wire (the host itself is order-insensitive).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct OrderedEnv(pub Vec<(String, String)>);

impl Serialize for OrderedEnv {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(self.0.len()))?;
        for (key, value) in &self.0 {
            map.serialize_entry(key, value)?;
        }
        map.end()
    }
}

/// Inputs `spawnTerminal` uses to build `TerminalInfo` and the host command.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSpawnInput {
    pub workspace_id: String,
    pub cwd: String,
    pub shell: String,
    pub cols: u32,
    pub rows: u32,
    pub origin: TerminalOrigin,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub run_id: Option<String>,
    #[serde(default)]
    pub args: Option<Vec<String>>,
}

/// `TerminalInfo` construction shared by interactive and agent terminal spawns.
pub fn terminal_info_for_spawn(
    id: &str,
    input: &TerminalSpawnInput,
    started_at: &str,
) -> TerminalInfo {
    TerminalInfo {
        id: id.to_string(),
        workspace_id: input.workspace_id.clone(),
        cwd: input.cwd.clone(),
        shell: input.shell.clone(),
        cols: input.cols,
        rows: input.rows,
        status: TerminalStatus::Running,
        origin: input.origin,
        started_at: started_at.to_string(),
        command: input.command.clone(),
        title: input.title.clone(),
        session_id: input.session_id.clone(),
        run_id: input.run_id.clone(),
        pid: None,
        exit_code: None,
        ended_at: None,
    }
}

/// Newline-delimited host `spawn` command, before JSON serialization.
pub fn spawn_host_command(
    id: &str,
    input: &TerminalSpawnInput,
    fallback_cwd: &str,
    agent_env: OrderedEnv,
) -> HostCommand {
    HostCommand::Spawn {
        id: id.to_string(),
        shell: input.shell.clone(),
        cwd: if input.cwd.is_empty() {
            fallback_cwd.to_string()
        } else {
            input.cwd.clone()
        },
        cols: input.cols,
        rows: input.rows,
        encoding: "utf-8".to_string(),
        args: input.args.clone(),
        env: (input.origin == TerminalOrigin::Agent).then_some(agent_env),
    }
}

/// Commands written to the host's stdin by the terminal service.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum HostCommand {
    Spawn {
        id: String,
        shell: String,
        cwd: String,
        cols: u32,
        rows: u32,
        encoding: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        args: Option<Vec<String>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        env: Option<OrderedEnv>,
    },
    Write {
        id: String,
        data: String,
    },
    Resize {
        id: String,
        cols: u32,
        rows: u32,
    },
    Kill {
        id: String,
    },
    Shutdown,
}

impl HostCommand {
    /// One protocol line (JSON + `\n`), as `writeHost` sends it.
    pub fn to_line(&self) -> String {
        let mut line = serde_json::to_string(self).expect("host command serializes");
        line.push('\n');
        line
    }
}

/// Events read from the host's stdout.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum HostEvent {
    Spawned {
        id: String,
        #[serde(default)]
        pid: Option<u32>,
    },
    Data {
        id: String,
        data: String,
    },
    Exit {
        id: String,
        #[serde(default)]
        exit_code: Option<i64>,
    },
    Error {
        #[serde(default)]
        id: Option<String>,
        message: String,
    },
}

/// Splits the host stdout stream into events like the TypeScript reader:
/// buffer until `\n`, trim each line, skip blank lines.
#[derive(Debug, Default)]
pub struct HostLineReader {
    buffer: String,
}

impl HostLineReader {
    /// Unterminated trailing bytes retained for the next chunk.
    pub fn buffered(&self) -> &str {
        &self.buffer
    }

    pub fn push(&mut self, chunk: &str) -> Vec<Result<HostEvent, serde_json::Error>> {
        self.buffer.push_str(chunk);
        let mut events = Vec::new();
        while let Some(index) = self.buffer.find('\n') {
            let line: String = self.buffer.drain(..=index).collect();
            let line = crate::text::js_trim(&line);
            if !line.is_empty() {
                events.push(serde_json::from_str(line));
            }
        }
        events
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spawn_command_matches_typescript_wire_order() {
        let command = HostCommand::Spawn {
            id: "t1".into(),
            shell: "/bin/sh".into(),
            cwd: "/repo".into(),
            cols: 120,
            rows: 30,
            encoding: "utf-8".into(),
            args: Some(vec!["-c".into(), "echo hi".into()]),
            env: Some(OrderedEnv(vec![
                ("CI".into(), "1".into()),
                ("NO_COLOR".into(), "1".into()),
            ])),
        };
        assert_eq!(
            command.to_line(),
            "{\"type\":\"spawn\",\"id\":\"t1\",\"shell\":\"/bin/sh\",\"cwd\":\"/repo\",\"cols\":120,\"rows\":30,\"encoding\":\"utf-8\",\"args\":[\"-c\",\"echo hi\"],\"env\":{\"CI\":\"1\",\"NO_COLOR\":\"1\"}}\n"
        );
        let interactive = HostCommand::Spawn {
            id: "t2".into(),
            shell: "/bin/zsh".into(),
            cwd: "/".into(),
            cols: 80,
            rows: 24,
            encoding: "utf-8".into(),
            args: None,
            env: None,
        };
        assert!(!interactive.to_line().contains("args"));
        assert!(!interactive.to_line().contains("env"));
    }

    #[test]
    fn control_commands_match_typescript_wire() {
        assert_eq!(
            HostCommand::Write {
                id: "t".into(),
                data: "ls\r".into()
            }
            .to_line(),
            "{\"type\":\"write\",\"id\":\"t\",\"data\":\"ls\\r\"}\n"
        );
        assert_eq!(
            HostCommand::Resize {
                id: "t".into(),
                cols: 100,
                rows: 40
            }
            .to_line(),
            "{\"type\":\"resize\",\"id\":\"t\",\"cols\":100,\"rows\":40}\n"
        );
        assert_eq!(
            HostCommand::Kill { id: "t".into() }.to_line(),
            "{\"type\":\"kill\",\"id\":\"t\"}\n"
        );
        assert_eq!(HostCommand::Shutdown.to_line(), "{\"type\":\"shutdown\"}\n");

        let unicode = HostCommand::Write {
            id: "t".into(),
            data: "echo RENDER_UNICODE_🚀 é 中\n".into(),
        }
        .to_line();
        assert!(unicode.contains("RENDER_UNICODE_🚀 é 中"));
        let parsed: HostEvent = serde_json::from_str(
            "{\"type\":\"data\",\"id\":\"t\",\"data\":\"echo RENDER_UNICODE_🚀\"}",
        )
        .unwrap();
        assert_eq!(
            parsed,
            HostEvent::Data {
                id: "t".into(),
                data: "echo RENDER_UNICODE_🚀".into()
            }
        );
    }

    #[test]
    fn reads_host_events_across_chunk_boundaries() {
        let mut reader = HostLineReader::default();
        assert!(
            reader
                .push("{\"type\":\"spawned\",\"id\":\"t\",")
                .is_empty()
        );
        let events = reader.push(
            "\"pid\":42}\n\n  {\"type\":\"data\",\"id\":\"t\",\"data\":\"hé\"}\n{\"type\":\"exit\",\"id\":\"t\",\"exit_code\":null}\n{\"type\":\"error\",\"id\":null,\"message\":\"boom\"}\n",
        );
        let events: Vec<_> = events.into_iter().map(Result::unwrap).collect();
        assert_eq!(
            events,
            vec![
                HostEvent::Spawned {
                    id: "t".into(),
                    pid: Some(42)
                },
                HostEvent::Data {
                    id: "t".into(),
                    data: "hé".into()
                },
                HostEvent::Exit {
                    id: "t".into(),
                    exit_code: None
                },
                HostEvent::Error {
                    id: None,
                    message: "boom".into()
                },
            ]
        );
    }
}
