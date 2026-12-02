//! Ordered effect projection for the live terminal owner.
//!
//! TypeScript performs output persistence scheduling, renderer emission, exit
//! flushes, prune disposal and managed-process publication in one fixed order
//! after each host event. `TerminalRuntime` already owns the in-memory grid
//! mutation; this projection preserves the remaining externally visible order
//! without embedding SQLite, windows or timer IO in the runtime crate.

use modus_terminal_core::contracts::TerminalEvent;
use modus_terminal_core::runtime::{RuntimeEffects, TerminalSnapshot};
use std::sync::Arc;

/// Bounded cause for one terminal-output persistence flush.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TerminalPersistenceReason {
    Throttle,
    Exit,
    Removal,
    Shutdown,
}

impl TerminalPersistenceReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Throttle => "throttle",
            Self::Exit => "exit",
            Self::Removal => "removal",
            Self::Shutdown => "shutdown",
        }
    }
}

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

type EmitCallback = Arc<dyn Fn(TerminalEvent) + Send + Sync>;
type FlushCallback = Arc<dyn Fn(&TerminalSnapshot, TerminalPersistenceReason) + Send + Sync>;
type DisposeCallback = Arc<dyn Fn(&str) + Send + Sync>;
type PublishCallback = Arc<dyn Fn() + Send + Sync>;

/// Applies projected terminal effects to embedding callbacks.
///
/// The dispatcher owns no renderer, SQLite or window types. The embedding
/// service supplies those adapters, while this type keeps the ordering and
/// persistence-throttle policy attached to the live runtime.
pub struct TerminalEffectDispatcher {
    scheduler: crate::TerminalPersistenceScheduler,
    emit: EmitCallback,
    flush: FlushCallback,
    dispose: DisposeCallback,
    publish: PublishCallback,
}

impl TerminalEffectDispatcher {
    pub fn new(
        scheduler: crate::TerminalPersistenceScheduler,
        emit: impl Fn(TerminalEvent) + Send + Sync + 'static,
        flush: impl Fn(&TerminalSnapshot, TerminalPersistenceReason) + Send + Sync + 'static,
        dispose: impl Fn(&str) + Send + Sync + 'static,
        publish: impl Fn() + Send + Sync + 'static,
    ) -> Self {
        Self {
            scheduler,
            emit: Arc::new(emit),
            flush: Arc::new(flush),
            dispose: Arc::new(dispose),
            publish: Arc::new(publish),
        }
    }

    pub fn scheduler(&self) -> crate::TerminalPersistenceScheduler {
        self.scheduler.clone()
    }

    /// Registration effects use `spawnTerminal` order: renderer events first,
    /// then managed-process publication. There is deliberately no persistence
    /// work for a newly registered empty terminal.
    pub fn dispatch_registration(&self, effects: &modus_terminal_core::registry::Effects) {
        for event in &effects.events {
            (self.emit)(event.clone());
        }
        if effects.managed_process_changed {
            (self.publish)();
        }
    }

    /// Host effects use the exact `applyHostEventEffects` external ordering.
    pub fn dispatch_runtime(&self, effects: &RuntimeEffects) {
        for action in terminal_effect_actions(effects) {
            match action {
                TerminalEffectAction::SchedulePersist { terminal_id } => {
                    self.scheduler.schedule_data(&terminal_id);
                }
                TerminalEffectAction::Emit(event) => (self.emit)(event),
                TerminalEffectAction::FlushPersist(snapshot) => {
                    self.scheduler.cancel_pending(&snapshot.id);
                    (self.flush)(&snapshot, TerminalPersistenceReason::Exit);
                }
                TerminalEffectAction::DisposePruned { terminal_id } => {
                    (self.dispose)(&terminal_id);
                }
                TerminalEffectAction::PublishManagedProcessChange => (self.publish)(),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use modus_terminal_core::contracts::{TerminalInfo, TerminalOrigin, TerminalStatus};
    use modus_terminal_core::registry::Effects;
    use std::sync::Mutex;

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

    fn event_name(event: &TerminalEvent) -> &'static str {
        match event {
            TerminalEvent::Created { .. } => "terminal.created",
            TerminalEvent::Data { .. } => "terminal.data",
            TerminalEvent::Exit { .. } => "terminal.exit",
        }
    }

    #[test]
    fn dispatcher_applies_registration_before_managed_publication() {
        let log = Arc::new(Mutex::new(Vec::new()));
        let scheduler = crate::TerminalPersistenceScheduler::new(|_| {});
        let dispatcher = TerminalEffectDispatcher::new(
            scheduler,
            {
                let log = Arc::clone(&log);
                move |event| {
                    log.lock()
                        .unwrap()
                        .push(format!("emit:{}", event_name(&event)));
                }
            },
            |_, _| {},
            |_| {},
            {
                let log = Arc::clone(&log);
                move || log.lock().unwrap().push("publish".to_string())
            },
        );
        dispatcher.dispatch_registration(&Effects {
            events: vec![TerminalEvent::Created {
                terminal: Box::new(info("t")),
            }],
            managed_process_changed: true,
            ..Effects::default()
        });
        assert_eq!(
            log.lock().unwrap().as_slice(),
            ["emit:terminal.created", "publish"]
        );
    }

    #[test]
    fn dispatcher_applies_runtime_effects_and_marks_persistence_pending() {
        let log = Arc::new(Mutex::new(Vec::new()));
        let scheduler = crate::TerminalPersistenceScheduler::new(|_| {});
        let observed_scheduler = scheduler.clone();
        let dispatcher = TerminalEffectDispatcher::new(
            scheduler,
            {
                let log = Arc::clone(&log);
                move |event| {
                    log.lock()
                        .unwrap()
                        .push(format!("emit:{}", event_name(&event)));
                }
            },
            {
                let log = Arc::clone(&log);
                move |snapshot, reason| {
                    log.lock()
                        .unwrap()
                        .push(format!("flush:{}:{}", snapshot.id, reason.as_str()));
                }
            },
            {
                let log = Arc::clone(&log);
                move |terminal_id| {
                    log.lock().unwrap().push(format!("dispose:{terminal_id}"));
                }
            },
            {
                let log = Arc::clone(&log);
                move || log.lock().unwrap().push("publish".to_string())
            },
        );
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
        dispatcher.dispatch_runtime(&effects);
        assert!(!observed_scheduler.is_pending("t"));
        assert!(!observed_scheduler.cancel_pending("t"));
        assert_eq!(
            log.lock().unwrap().as_slice(),
            [
                "emit:terminal.data",
                "emit:terminal.exit",
                "flush:t:exit",
                "dispose:old",
                "publish"
            ]
        );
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
