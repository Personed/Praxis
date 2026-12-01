//! Pure port of the terminal registry state in `terminal-service.ts`: record
//! bookkeeping, raw output cursor, exit/prune policy and the host-event →
//! renderer-event mapping. Process IO, timers, SQLite persistence and the
//! headless VT grid stay with the caller.

use crate::contracts::{TerminalEvent, TerminalInfo, TerminalOrigin, TerminalRead, TerminalStatus};
use crate::host_protocol::HostEvent;
use crate::output::{slice_since, strip_ansi, tail_text};
use crate::text::collapse_whitespace;

/// Cap on retained exited terminals (`MAX_EXITED_RETAINED`).
pub const MAX_EXITED_RETAINED: usize = 40;
/// Cap on the raw output kept for agent reads (`MAX_AGENT_OUTPUT_BYTES`).
pub const MAX_AGENT_OUTPUT_BYTES: usize = 1024 * 1024;
/// Default `readTerminal` byte budget.
pub const DEFAULT_READ_MAX_BYTES: usize = 16 * 1024;

/// Append raw PTY bytes to the capped incremental-read buffer.
pub fn append_terminal_output(
    output: &str,
    produced: u64,
    data: &str,
    max_bytes: usize,
) -> (String, u64) {
    let combined = format!("{output}{data}");
    (
        tail_text(&combined, max_bytes).text,
        produced + data.len() as u64,
    )
}

/// Oldest exited terminal ids beyond the retention cap, stable for timestamp ties.
pub fn terminal_ids_to_prune<'a>(
    records: impl IntoIterator<Item = (bool, &'a str, Option<&'a str>)>,
    max_retained: usize,
) -> Vec<String> {
    let mut exited: Vec<(Option<&str>, &str)> = records
        .into_iter()
        .filter(|(exited, _, _)| *exited)
        .map(|(_, id, ended_at)| (ended_at, id))
        .collect();
    exited.sort_by(|a, b| a.0.unwrap_or_default().cmp(b.0.unwrap_or_default()));
    let excess = exited.len().saturating_sub(max_retained);
    exited
        .into_iter()
        .take(excess)
        .map(|(_, id)| id.to_string())
        .collect()
}

/// Whether a cursor-based read must wait for more output or process exit.
pub fn terminal_read_needs_wait(exited: bool, produced: u64, since_cursor: i64) -> bool {
    !exited && produced as i64 <= since_cursor
}

/// Model-facing transcript projection of the capped raw output. Unlike the
/// VT-grid render, this is not reflowed at the terminal width, so a long token
/// remains contiguous even when the visual terminal wraps it across rows.
pub fn terminal_transcript(output: &str) -> String {
    strip_ansi(output).replace("\r\n", "\n").replace('\r', "")
}

/// The synchronous `TerminalRead` projection, independent of registry storage.
pub fn terminal_read_for(
    info: &TerminalInfo,
    output: &str,
    produced: u64,
    since_cursor: Option<i64>,
    max_bytes: Option<usize>,
) -> TerminalRead {
    let slice = slice_since(
        output,
        produced,
        since_cursor,
        max_bytes.unwrap_or(DEFAULT_READ_MAX_BYTES),
    );
    TerminalRead {
        terminal_id: info.id.clone(),
        status: info.status,
        origin: info.origin,
        command: info.command.clone(),
        cwd: info.cwd.clone(),
        shell: info.shell.clone(),
        pid: info.pid,
        exit_code: info.exit_code,
        started_at: info.started_at.clone(),
        ended_at: info.ended_at.clone(),
        output: strip_ansi(&slice.text),
        cursor: produced,
        truncated: slice.truncated,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalRecord {
    pub info: TerminalInfo,
    pub output: String,
    pub produced: u64,
    pub exited: bool,
}

/// Side effects the caller must perform after a state change.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Effects {
    /// Payloads to send on `terminal:event`, in order.
    pub events: Vec<TerminalEvent>,
    /// Terminals whose output changed (throttled persist + `data` waiters).
    pub data_changed: Vec<String>,
    /// Terminals that just exited (flush persist + `exit` waiters).
    pub exited: Vec<String>,
    /// Metadata of newly exited records, captured before retention pruning.
    /// TypeScript exposes object references for the same reason: persistence
    /// still needs metadata even if retention drops the registry entry.
    pub exited_infos: Vec<TerminalInfo>,
    /// Terminals dropped by the retention cap (dispose their grids).
    pub pruned: Vec<String>,
    /// Metadata of records dropped by retention, mirroring `prunedRecords` in
    /// TypeScript without cloning their bounded-but-large raw output buffers.
    pub pruned_infos: Vec<TerminalInfo>,
    /// Whether `publishManagedProcessChange` must fire.
    pub managed_process_changed: bool,
}

/// Insertion-ordered registry, matching JavaScript `Map` iteration order.
#[derive(Debug, Default)]
pub struct TerminalRegistry {
    records: Vec<TerminalRecord>,
}

impl TerminalRegistry {
    pub fn get(&self, id: &str) -> Option<&TerminalRecord> {
        self.records.iter().find(|record| record.info.id == id)
    }

    fn get_mut(&mut self, id: &str) -> Option<&mut TerminalRecord> {
        self.records.iter_mut().find(|record| record.info.id == id)
    }

    /// Registers a freshly spawned terminal; the caller sends the host
    /// `spawn` command. Emits `terminal.created` and a managed-process change.
    pub fn insert(&mut self, info: TerminalInfo) -> Effects {
        self.records.push(TerminalRecord {
            info: info.clone(),
            output: String::new(),
            produced: 0,
            exited: false,
        });
        Effects {
            events: vec![TerminalEvent::Created {
                terminal: Box::new(info),
            }],
            managed_process_changed: true,
            ..Effects::default()
        }
    }

    /// `createTerminal` reuse when no explicit cwd was requested.
    pub fn find_running_user_terminal(
        &self,
        workspace_id: &str,
        cwd: &str,
    ) -> Option<&TerminalInfo> {
        self.records.iter().map(|record| &record.info).find(|info| {
            info.workspace_id == workspace_id
                && info.origin == TerminalOrigin::User
                && info.status == TerminalStatus::Running
                && info.cwd == cwd
        })
    }

    /// `findReusableBackgroundTerminal`.
    pub fn find_reusable_background(
        &self,
        session_id: Option<&str>,
        cwd: &str,
        command: &str,
    ) -> Option<&TerminalRecord> {
        let key = collapse_whitespace(command);
        self.records.iter().find(|record| {
            !record.exited
                && record.info.origin == TerminalOrigin::Agent
                && record.info.session_id.as_deref() == session_id
                && record.info.cwd == cwd
                && record
                    .info
                    .command
                    .as_deref()
                    .is_some_and(|existing| collapse_whitespace(existing) == key)
        })
    }

    pub fn list(&self) -> Vec<TerminalInfo> {
        self.records
            .iter()
            .map(|record| record.info.clone())
            .collect()
    }

    /// Whether a `write` should be forwarded to the host.
    pub fn accepts_input(&self, id: &str) -> bool {
        self.get(id).is_some_and(|record| !record.exited)
    }

    /// Updates the stored size; returns whether the host must be resized.
    pub fn resize(&mut self, id: &str, cols: u32, rows: u32) -> bool {
        match self.get_mut(id) {
            Some(record) if !record.exited => {
                record.info.cols = cols;
                record.info.rows = rows;
                true
            }
            _ => false,
        }
    }

    /// Whether a host `kill` should be sent (record stays as history).
    pub fn should_kill(&self, id: &str) -> bool {
        self.accepts_input(id)
    }

    /// Forgets a terminal. Returns `None` when unknown, else whether it was
    /// still running (the caller then sends a host `kill`). The caller must
    /// also wake waiters with `exit`, flush persistence and dispose the grid.
    pub fn remove(&mut self, id: &str) -> Option<bool> {
        let index = self
            .records
            .iter()
            .position(|record| record.info.id == id)?;
        Some(!self.records.remove(index).exited)
    }

    fn append_output(&mut self, id: &str, data: &str, effects: &mut Effects) {
        if let Some(record) = self.get_mut(id) {
            let (output, produced) = append_terminal_output(
                &record.output,
                record.produced,
                data,
                MAX_AGENT_OUTPUT_BYTES,
            );
            record.output = output;
            record.produced = produced;
            effects.data_changed.push(id.to_string());
        }
    }

    fn mark_exited(&mut self, id: &str, exit_code: i64, now: &str, effects: &mut Effects) {
        let Some(record) = self.get_mut(id) else {
            return;
        };
        if record.exited {
            return;
        }
        record.exited = true;
        record.info.status = TerminalStatus::Exited;
        record.info.exit_code = Some(exit_code);
        record.info.ended_at = Some(now.to_string());
        effects.exited.push(id.to_string());
        effects.exited_infos.push(record.info.clone());
        self.prune_exited(effects);
        effects.managed_process_changed = true;
    }

    /// Drops the oldest exited terminals beyond `MAX_EXITED_RETAINED`.
    fn prune_exited(&mut self, effects: &mut Effects) {
        let pruned = terminal_ids_to_prune(
            self.records.iter().map(|record| {
                (
                    record.exited,
                    record.info.id.as_str(),
                    record.info.ended_at.as_deref(),
                )
            }),
            MAX_EXITED_RETAINED,
        );
        for id in pruned {
            if let Some(index) = self.records.iter().position(|record| record.info.id == id) {
                let record = self.records.remove(index);
                effects.pruned.push(id);
                effects.pruned_infos.push(record.info.clone());
            }
        }
    }

    /// `handleHostEvent`. `now` is the ISO timestamp used for `endedAt`.
    pub fn apply_host_event(&mut self, event: HostEvent, now: &str) -> Effects {
        let mut effects = Effects::default();
        match event {
            HostEvent::Spawned { id, pid } => {
                if let (Some(record), Some(pid)) = (self.get_mut(&id), pid) {
                    record.info.pid = Some(pid);
                }
            }
            HostEvent::Data { id, data } => {
                self.append_output(&id, &data, &mut effects);
                effects.events.push(TerminalEvent::Data {
                    terminal_id: id,
                    data,
                });
            }
            HostEvent::Exit { id, exit_code } => {
                let exit_code = exit_code.unwrap_or(0);
                effects.events.push(TerminalEvent::Exit {
                    terminal_id: id.clone(),
                    exit_code,
                    signal: None,
                });
                self.mark_exited(&id, exit_code, now, &mut effects);
            }
            HostEvent::Error {
                id: Some(id),
                message,
            } => {
                let data = format!("\r\n[pty-host error] {message}\r\n");
                self.append_output(&id, &data, &mut effects);
                effects.events.push(TerminalEvent::Data {
                    terminal_id: id,
                    data,
                });
            }
            HostEvent::Error { id: None, .. } => {}
        }
        effects
    }

    /// The host process exited: every live terminal exits with code 1.
    pub fn host_exited(&mut self, now: &str) -> Effects {
        let mut effects = Effects::default();
        let running: Vec<String> = self
            .records
            .iter()
            .filter(|record| !record.exited)
            .map(|record| record.info.id.clone())
            .collect();
        for id in running {
            if self.get(&id).is_none_or(|record| record.exited) {
                continue;
            }
            effects.events.push(TerminalEvent::Exit {
                terminal_id: id.clone(),
                exit_code: 1,
                signal: None,
            });
            self.mark_exited(&id, 1, now, &mut effects);
        }
        effects
    }

    /// Whether `readTerminal` with `since_cursor` must wait for a change.
    pub fn read_needs_wait(&self, id: &str, since_cursor: i64) -> bool {
        self.get(id).is_some_and(|record| {
            terminal_read_needs_wait(record.exited, record.produced, since_cursor)
        })
    }

    /// The synchronous part of `readTerminal` (after any wait).
    pub fn read(
        &self,
        id: &str,
        since_cursor: Option<i64>,
        max_bytes: Option<usize>,
    ) -> Option<TerminalRead> {
        let record = self.get(id)?;
        Some(terminal_read_for(
            &record.info,
            &record.output,
            record.produced,
            since_cursor,
            max_bytes,
        ))
    }

    /// Raw-output transcript used by context resolution. This stays current for
    /// every host data event even when a VT emulator and xterm diverge on
    /// shell-specific cursor/editing sequences.
    pub fn transcript(&self, id: &str) -> Option<String> {
        self.get(id)
            .map(|record| terminal_transcript(&record.output))
    }

    /// `summarizeTerminals`; `render` supplies each terminal's rendered grid
    /// text (the VT grid is owned by the caller).
    pub fn summarize(
        &self,
        session_id: Option<&str>,
        workspace_id: Option<&str>,
        render: impl Fn(&str) -> String,
    ) -> String {
        let session_id = session_id.filter(|value| !value.is_empty());
        let workspace_id_filter = workspace_id.filter(|value| !value.is_empty());
        let mut records: Vec<&TerminalRecord> = self
            .records
            .iter()
            .filter(|record| {
                if let Some(session_id) = session_id
                    && record.info.session_id.as_deref() != Some(session_id)
                {
                    return record.info.origin == TerminalOrigin::User
                        && Some(record.info.workspace_id.as_str()) == workspace_id;
                }
                if let Some(workspace_id) = workspace_id_filter
                    && record.info.workspace_id != workspace_id
                {
                    return false;
                }
                true
            })
            .collect();
        if records.is_empty() {
            return String::new();
        }
        records.sort_by(|a, b| a.info.started_at.cmp(&b.info.started_at));
        let skip = records.len().saturating_sub(12);
        records
            .into_iter()
            .skip(skip)
            .map(|record| {
                let info = &record.info;
                let state = match info.status {
                    TerminalStatus::Running => "running".to_string(),
                    TerminalStatus::Exited => format!(
                        "exited {}",
                        info.exit_code
                            .map_or_else(|| "?".to_string(), |code| code.to_string())
                    ),
                };
                let pid = info
                    .pid
                    .map_or_else(String::new, |pid| format!(", pid {pid}"));
                let label = info
                    .command
                    .clone()
                    .unwrap_or_else(|| format!("{} (interactive)", info.shell));
                let rendered = render(&info.id);
                let last_line = rendered
                    .split('\n')
                    .map(crate::text::js_trim)
                    .rfind(|line| !line.is_empty())
                    .unwrap_or("");
                let tail = if last_line.is_empty() {
                    String::new()
                } else {
                    format!(" → {}", crate::text::utf16_prefix(last_line, 80))
                };
                format!("- {} [{state}{pid}] {label}{tail}", info.id)
            })
            .collect::<Vec<_>>()
            .join("\n")
    }
}

#[cfg(test)]
mod tests;
