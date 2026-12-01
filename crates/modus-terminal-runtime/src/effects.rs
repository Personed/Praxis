//! Ordered effect projection for the live terminal owner.
//!
//! TypeScript performs output persistence scheduling, renderer emission, exit
//! flushes, prune disposal and managed-process publication in one fixed order
//! after each host event. `TerminalRuntime` already owns the in-memory grid
//! mutation; this projection preserves the remaining externally visible order
//! without embedding SQLite, windows or timer IO in the runtime crate.

use modus_terminal_core::contracts::TerminalEvent;
use modus_terminal_core::runtime::{RuntimeEffects, TerminalSnapshot};

/// One externally visible effect, in the exact order TypeScript performs it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TerminalEffectAction {
    /// Output changed; start/coalesce the throttled persistence timer.
    SchedulePersist { terminal_id: String },
    /// Publish one renderer-facing `terminal:event` payload.
    Emit(TerminalEvent),
    /// An exit must synchronously flush the captured rendered snapshot.
    FlushPersist(Box<TerminalSnapshot>),
    /// A retained-record prune drops any remaining per-terminal resources.
    DisposePruned { terminal_id: String },
    /// Managed-process projection consumers must refresh.
    PublishManagedProcessChange,
}

/// Projects runtime effects in the order used by `applyHostEventEffects`:
/// output waiters/persistence, renderer events, exit flushes/waiters, pruned
/// cleanup, then managed-process publication.
pub fn terminal_effect_actions(effects: &RuntimeEffects) -> Vec<TerminalEffectAction> {
    let mut actions = Vec::new();
    for terminal_id in &effects.registry.data_changed {
        actions.push(TerminalEffectAction::SchedulePersist {
            terminal_id: terminal_id.clone(),
        });
    }
    for event in &effects.registry.events {
        actions.push(TerminalEffectAction::Emit(event.clone()));
    }
    for snapshot in &effects.exit_snapshots {
        actions.push(TerminalEffectAction::FlushPersist(Box::new(
            snapshot.clone(),
        )));
    }
    for terminal_id in &effects.registry.pruned {
        actions.push(TerminalEffectAction::DisposePruned {
            terminal_id: terminal_id.clone(),
        });
    }
    if effects.registry.managed_process_changed {
        actions.push(TerminalEffectAction::PublishManagedProcessChange);
    }
    actions
}

#[cfg(test)]
mod tests {
    use super::*;
    use modus_terminal_core::contracts::{TerminalInfo, TerminalOrigin, TerminalStatus};
    use modus_terminal_core::registry::Effects;

    fn info(id: &str) -> TerminalInfo {
        TerminalInfo {
            id: id.into(),
            workspace_id: "w".into(),
            cwd: "/repo".into(),
            shell: "/bin/zsh".into(),
            cols: 80,
            rows: 24,
            status: TerminalStatus::Exited,
            origin: TerminalOrigin::Agent,
            started_at: "start".into(),
            command: None,
            title: None,
            session_id: None,
            run_id: None,
            pid: None,
            exit_code: Some(0),
            ended_at: Some("end".into()),
        }
    }

    #[test]
    fn preserves_typescript_external_effect_order() {
        let effects = RuntimeEffects {
            registry: Effects {
                events: vec![
                    TerminalEvent::Data {
                        terminal_id: "t".into(),
                        data: "x".into(),
                    },
                    TerminalEvent::Exit {
                        terminal_id: "t".into(),
                        exit_code: 0,
                        signal: None,
                    },
                ],
                data_changed: vec!["t".into()],
                exited: vec!["t".into()],
                exited_infos: vec![info("t")],
                pruned: vec!["old".into()],
                pruned_infos: vec![info("old")],
                managed_process_changed: true,
            },
            exit_snapshots: vec![TerminalSnapshot {
                id: "t".into(),
                info: info("t"),
                rendered: "x".into(),
            }],
        };
        let actions = terminal_effect_actions(&effects);
        assert_eq!(actions.len(), 6);
        assert!(matches!(
            actions[0],
            TerminalEffectAction::SchedulePersist { .. }
        ));
        assert!(matches!(
            actions[1],
            TerminalEffectAction::Emit(TerminalEvent::Data { .. })
        ));
        assert!(matches!(
            actions[2],
            TerminalEffectAction::Emit(TerminalEvent::Exit { .. })
        ));
        assert!(matches!(actions[3], TerminalEffectAction::FlushPersist(_)));
        assert!(matches!(
            actions[4],
            TerminalEffectAction::DisposePruned { .. }
        ));
        assert_eq!(
            actions[5],
            TerminalEffectAction::PublishManagedProcessChange
        );
    }
}
