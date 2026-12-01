//! Shadow projection of the sidecar's renderer terminal event stream.
//!
//! A Rust terminal service can use this projection to mirror live state while
//! TypeScript still owns the authoritative registry. The projection is pure:
//! websocket reading, command interception, persistence and renderer emission
//! stay with the host that embeds it.

use crate::contracts::TerminalEvent;
use crate::host_protocol::HostEvent;
use crate::registry::Effects;
use crate::runtime::{RuntimeEffects, TerminalRemoval, TerminalRuntime};
use serde_json::Value;

/// Parses one sidecar websocket text frame into a terminal renderer event.
///
/// The wire shape is `{type:"event",channel:"terminal:event",args:[payload]}`.
/// RPC replies, malformed JSON, other channels and malformed terminal payloads
/// are ignored because event listeners must never fail the shared sidecar socket.
pub fn parse_sidecar_terminal_event(text: &str) -> Option<TerminalEvent> {
    let message = serde_json::from_str::<Value>(text).ok()?;
    if message.get("type").and_then(Value::as_str) != Some("event")
        || message.get("channel").and_then(Value::as_str) != Some("terminal:event")
    {
        return None;
    }
    let payload = message.get("args")?.as_array()?.first()?.clone();
    serde_json::from_value(payload).ok()
}

/// Result of applying one renderer event to the shadow.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShadowEffects {
    /// A new terminal was inserted; these are the registration effects.
    Created(Effects),
    /// The event repeated an id already present in the shadow. Reconnect/replay
    /// tolerance must not duplicate JavaScript-Map-style insertion order.
    DuplicateCreate,
    /// Data/exit output was applied to registry + grid state.
    Host(RuntimeEffects),
}

/// Shadow state for the authoritative TypeScript terminal service.
#[derive(Default)]
pub struct TerminalShadow {
    runtime: TerminalRuntime,
}

impl TerminalShadow {
    pub fn runtime(&self) -> &TerminalRuntime {
        &self.runtime
    }

    /// Applies one renderer event. `now` is only used when an exit needs an
    /// `endedAt`; the authoritative timestamp remains the TypeScript service's,
    /// so this is suitable only for shadowing, not external wire emission.
    pub fn apply_event(&mut self, event: TerminalEvent, now: &str) -> ShadowEffects {
        match event {
            TerminalEvent::Created { terminal } => {
                if self.runtime.registry().get(&terminal.id).is_some() {
                    return ShadowEffects::DuplicateCreate;
                }
                ShadowEffects::Created(self.runtime.insert(*terminal))
            }
            TerminalEvent::Data { terminal_id, data } => {
                ShadowEffects::Host(self.runtime.apply_host_event(
                    HostEvent::Data {
                        id: terminal_id,
                        data,
                    },
                    now,
                ))
            }
            TerminalEvent::Exit {
                terminal_id,
                exit_code,
                ..
            } => ShadowEffects::Host(self.runtime.apply_host_event(
                HostEvent::Exit {
                    id: terminal_id,
                    exit_code: Some(exit_code),
                },
                now,
            )),
        }
    }

    /// Best-effort command shadow for `terminal:resize`; renderer terminal
    /// events do not carry resize mutations.
    pub fn resize(&mut self, id: &str, cols: u32, rows: u32) -> bool {
        self.runtime.resize(id, cols, rows)
    }

    /// Best-effort command shadow for `terminal:remove`; renderer terminal
    /// events do not carry removal mutations.
    pub fn remove(&mut self, id: &str) -> Option<TerminalRemoval> {
        self.runtime.remove(id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contracts::{TerminalInfo, TerminalOrigin, TerminalStatus};

    fn info(id: &str) -> TerminalInfo {
        TerminalInfo {
            id: id.into(),
            workspace_id: "w".into(),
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
    fn parses_only_terminal_event_broadcast_payloads() {
        let frame = r#"{"type":"event","channel":"terminal:event","args":[{"type":"terminal.data","terminalId":"t","data":"hi"}]}"#;
        assert_eq!(
            parse_sidecar_terminal_event(frame),
            Some(TerminalEvent::Data {
                terminal_id: "t".into(),
                data: "hi".into()
            })
        );
        assert!(
            parse_sidecar_terminal_event(
                r#"{"type":"result","id":1,"value":{"type":"terminal.data"}}"#
            )
            .is_none()
        );
        assert!(
            parse_sidecar_terminal_event(
                r#"{"type":"event","channel":"git:event","args":[{"type":"terminal.data"}]}"#
            )
            .is_none()
        );
        assert!(parse_sidecar_terminal_event("not json").is_none());
    }

    #[test]
    fn renderer_events_project_into_runtime_without_duplicate_creates() {
        let mut shadow = TerminalShadow::default();
        let created = TerminalEvent::Created {
            terminal: Box::new(info("t")),
        };
        assert!(matches!(
            shadow.apply_event(created.clone(), "now"),
            ShadowEffects::Created(_)
        ));
        assert_eq!(
            shadow.apply_event(created, "now"),
            ShadowEffects::DuplicateCreate
        );
        assert_eq!(shadow.runtime().list().len(), 1);

        let effects = shadow.apply_event(
            TerminalEvent::Data {
                terminal_id: "t".into(),
                data: "hello\r\nworld".into(),
            },
            "now",
        );
        let ShadowEffects::Host(runtime_effects) = effects else {
            panic!("data must produce runtime effects");
        };
        assert_eq!(runtime_effects.registry.data_changed, ["t"]);
        assert_eq!(
            shadow.runtime().render("t").as_deref(),
            Some("hello\nworld")
        );

        shadow.apply_event(
            TerminalEvent::Exit {
                terminal_id: "t".into(),
                exit_code: 2,
                signal: None,
            },
            "ended",
        );
        let record = shadow.runtime().registry().get("t").unwrap();
        assert!(record.exited);
        assert_eq!(record.info.exit_code, Some(2));
        assert_eq!(record.info.ended_at.as_deref(), Some("ended"));
    }
}
