//! Composition of terminal registry bookkeeping with owned headless VT grids.
//!
//! This is the in-memory state a Rust terminal service will own. It deliberately
//! has no process, timer, SQLite, window or waiter IO: those stay behind the
//! effect list returned by each mutation, preserving the ordering used by
//! `terminal-service.ts` while the live owner is migrated incrementally.

use crate::contracts::{TerminalInfo, TerminalRead};
use crate::grid::TerminalGrid;
use crate::host_protocol::HostEvent;
use crate::registry::{Effects, TerminalRegistry};
use std::collections::HashMap;

/// Rendered terminal text captured before an exit/prune lifecycle mutation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalSnapshot {
    pub id: String,
    pub info: TerminalInfo,
    pub rendered: String,
}

/// Registry effects plus the grid snapshots needed to perform them.
///
/// TypeScript keeps object references in `exitedRecords`, so it can flush a
/// terminal even when the retention cap prunes it in the same exit event. Rust
/// cannot hand out that object after removal, therefore the snapshot is captured
/// here before any grid is dropped.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RuntimeEffects {
    pub registry: Effects,
    pub exit_snapshots: Vec<TerminalSnapshot>,
}

/// State needed by the caller when `removeTerminal` forgets a record.
///
/// TypeScript flushes the rendered grid to persistence before disposing it, so
/// the snapshot is returned here before the grid is dropped.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalRemoval {
    pub info: TerminalInfo,
    pub was_running: bool,
    pub rendered: String,
}

/// Registry plus one VT grid per terminal. Insertion order and all registry
/// semantics remain in `TerminalRegistry`; the map is only keyed lookup state.
#[derive(Default)]
pub struct TerminalRuntime {
    registry: TerminalRegistry,
    grids: HashMap<String, TerminalGrid>,
}

impl TerminalRuntime {
    pub fn registry(&self) -> &TerminalRegistry {
        &self.registry
    }

    pub fn grid(&self, id: &str) -> Option<&TerminalGrid> {
        self.grids.get(id)
    }

    /// Registers a terminal and creates the grid with its initial dimensions.
    /// The caller still sends the host `spawn` command after this mutation.
    pub fn insert(&mut self, info: TerminalInfo) -> Effects {
        self.grids.insert(
            info.id.clone(),
            TerminalGrid::new(info.cols as usize, info.rows as usize),
        );
        self.registry.insert(info)
    }

    /// Applies one host event, folding output into both the raw byte-cursor
    /// buffer and the VT grid before the caller emits renderer events.
    pub fn apply_host_event(&mut self, event: HostEvent, now: &str) -> RuntimeEffects {
        let grid_data = match &event {
            HostEvent::Data { data, .. } => Some(data.clone()),
            HostEvent::Error {
                id: Some(_),
                message,
            } => Some(format!("\r\n[pty-host error] {message}\r\n")),
            _ => None,
        };
        let effects = self.registry.apply_host_event(event, now);
        if let Some(data) = grid_data {
            for id in &effects.data_changed {
                if let Some(grid) = self.grids.get_mut(id) {
                    grid.write(&data);
                }
            }
        }
        let exit_snapshots = self.exit_snapshots(&effects);
        self.drop_pruned_grids(&effects);
        RuntimeEffects {
            registry: effects,
            exit_snapshots,
        }
    }

    /// The PTY host process exited; every live terminal fails with code 1.
    pub fn host_exited(&mut self, now: &str) -> RuntimeEffects {
        let effects = self.registry.host_exited(now);
        let exit_snapshots = self.exit_snapshots(&effects);
        self.drop_pruned_grids(&effects);
        RuntimeEffects {
            registry: effects,
            exit_snapshots,
        }
    }

    fn exit_snapshots(&self, effects: &Effects) -> Vec<TerminalSnapshot> {
        effects
            .exited
            .iter()
            .filter_map(|id| {
                let info = effects
                    .exited_infos
                    .iter()
                    .find(|info| info.id == *id)
                    .cloned()
                    .or_else(|| self.registry.get(id).map(|record| record.info.clone()))?;
                self.grids.get(id).map(|grid| TerminalSnapshot {
                    id: id.clone(),
                    info,
                    rendered: grid.render(),
                })
            })
            .collect()
    }

    fn drop_pruned_grids(&mut self, effects: &Effects) {
        for id in &effects.pruned {
            self.grids.remove(id);
        }
    }

    /// Resize registry metadata and the owned VT grid. Returns whether the
    /// caller must forward the resize to the PTY host.
    pub fn resize(&mut self, id: &str, cols: u32, rows: u32) -> bool {
        if !self.registry.resize(id, cols, rows) {
            return false;
        }
        if let Some(grid) = self.grids.get_mut(id) {
            grid.resize(cols as usize, rows as usize);
        }
        true
    }

    /// Forget a terminal after capturing the snapshot TypeScript persists.
    pub fn remove(&mut self, id: &str) -> Option<TerminalRemoval> {
        let info = self.registry.get(id)?.info.clone();
        let rendered = self.render(id)?;
        let was_running = self.registry.remove(id)?;
        self.grids.remove(id);
        Some(TerminalRemoval {
            info,
            was_running,
            rendered,
        })
    }

    pub fn accepts_input(&self, id: &str) -> bool {
        self.registry.accepts_input(id)
    }

    pub fn should_kill(&self, id: &str) -> bool {
        self.registry.should_kill(id)
    }

    pub fn list(&self) -> Vec<TerminalInfo> {
        self.registry.list()
    }

    pub fn read(
        &self,
        id: &str,
        since_cursor: Option<i64>,
        max_bytes: Option<usize>,
    ) -> Option<TerminalRead> {
        self.registry.read(id, since_cursor, max_bytes)
    }

    pub fn read_needs_wait(&self, id: &str, since_cursor: i64) -> bool {
        self.registry.read_needs_wait(id, since_cursor)
    }

    /// Rendered text for persistence or an agent-facing command result.
    pub fn render(&self, id: &str) -> Option<String> {
        Some(self.grids.get(id)?.render())
    }

    /// Raw-output transcript for model context. The registry receives every
    /// host data event before renderer emission, so this cannot lag behind a
    /// terminal frame that the user can already see.
    pub fn transcript(&self, id: &str) -> Option<String> {
        self.registry.transcript(id)
    }

    /// `summarizeTerminals`, with rendered text supplied by the owned grids.
    pub fn summarize(&self, session_id: Option<&str>, workspace_id: Option<&str>) -> String {
        self.registry.summarize(session_id, workspace_id, |id| {
            self.grids
                .get(id)
                .map_or_else(String::new, TerminalGrid::render)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contracts::{TerminalOrigin, TerminalStatus};

    fn info(id: &str) -> TerminalInfo {
        TerminalInfo {
            id: id.into(),
            workspace_id: "w".into(),
            cwd: "/repo".into(),
            shell: "/bin/zsh".into(),
            cols: 10,
            rows: 3,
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
    fn data_updates_raw_output_and_owned_grid_before_exit() {
        let mut runtime = TerminalRuntime::default();
        runtime.insert(info("t"));
        runtime.apply_host_event(
            HostEvent::Data {
                id: "t".into(),
                data: "one\r\ntwo".into(),
            },
            "now",
        );
        runtime.apply_host_event(
            HostEvent::Data {
                id: "t".into(),
                data: "\rX".into(),
            },
            "now",
        );
        assert_eq!(runtime.render("t").as_deref(), Some("one\nXwo"));
        assert_eq!(
            runtime.read("t", None, None).unwrap().output,
            "one\r\ntwo\rX"
        );
        let exit_effects = runtime.apply_host_event(
            HostEvent::Exit {
                id: "t".into(),
                exit_code: Some(0),
            },
            "later",
        );
        let snapshot = exit_effects.exit_snapshots.first().unwrap();
        assert_eq!(snapshot.id, "t");
        assert_eq!(snapshot.rendered, "one\nXwo");
        assert_eq!(snapshot.info.status, TerminalStatus::Exited);
        assert_eq!(snapshot.info.exit_code, Some(0));
        assert_eq!(snapshot.info.ended_at.as_deref(), Some("later"));
        let removal = runtime.remove("t").unwrap();
        assert_eq!(removal.info.id, "t");
        assert!(!removal.was_running);
        assert_eq!(removal.rendered, "one\nXwo");
        assert!(runtime.grid("t").is_none());
    }

    #[test]
    fn resize_uses_the_same_dimensions_for_registry_and_grid() {
        let mut runtime = TerminalRuntime::default();
        runtime.insert(info("t"));
        runtime.apply_host_event(
            HostEvent::Data {
                id: "t".into(),
                data: "a\r\nb\r\nc\r\nd\r\ne\r\n".into(),
            },
            "now",
        );
        assert!(runtime.resize("t", 10, 2));
        assert_eq!(runtime.render("t").as_deref(), Some("a\nb\nc\ne"));
        assert_eq!(runtime.list()[0].rows, 2);
        runtime.apply_host_event(
            HostEvent::Data {
                id: "t".into(),
                data: "f\r\n".into(),
            },
            "now",
        );
        assert_eq!(runtime.render("t").as_deref(), Some("a\nb\nc\nd\ne\nf"));
    }
}
