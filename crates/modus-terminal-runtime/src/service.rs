//! Concurrent live terminal service state.
//!
//! The pump thread owns host stdout/process lifecycle while callers use the
//! cloneable host writer. Runtime state remains centralized behind one mutex;
//! every data/exit/removal transition notifies the condition variable used by
//! agent-style incremental reads. This is still transport-independent: the
//! reverse-RPC adapter and Tauri plugin can both drive this service without
//! changing terminal semantics.

use crate::{PtyHost, PtyHostEvent, PtyHostWriter, TerminalHostPoll, now_rfc3339};
use modus_terminal_core::agent_run::read_yield_ms;
use modus_terminal_core::contracts::{TerminalInfo, TerminalRead};
use modus_terminal_core::host_protocol::{
    HostCommand, OrderedEnv, TerminalSpawnInput, spawn_host_command, terminal_info_for_spawn,
};
use modus_terminal_core::registry::Effects;
use modus_terminal_core::runtime::{TerminalRemoval, TerminalRuntime};
use std::fmt::{Display, Formatter};
use std::io;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::RecvTimeoutError;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const HOST_POLL_MS: u64 = 25;
const HOST_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Debug)]
pub enum TerminalServiceError {
    Io(io::Error),
    Aborted,
}

impl TerminalServiceError {
    pub fn name(&self) -> &'static str {
        match self {
            Self::Io(_) => "Error",
            Self::Aborted => "AbortError",
        }
    }
}

impl Display for TerminalServiceError {
    fn fmt(&self, formatter: &mut Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(error) => error.fmt(formatter),
            Self::Aborted => formatter.write_str("Tool call aborted by user."),
        }
    }
}

impl std::error::Error for TerminalServiceError {}

impl From<io::Error> for TerminalServiceError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TerminalServiceNotification {
    Host(TerminalHostPoll),
}

type NotificationSink = Arc<dyn Fn(TerminalServiceNotification) + Send + Sync>;

struct ServiceState {
    runtime: TerminalRuntime,
    host_connected: bool,
}

struct Shared {
    state: Mutex<ServiceState>,
    changed: Condvar,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, ServiceState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Input shape of the agent-facing `terminal.read` operation.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TerminalReadInput {
    pub terminal_id: String,
    pub since_cursor: Option<i64>,
    pub max_bytes: Option<usize>,
    pub yield_ms: Option<i64>,
}

/// Live terminal owner used by future Tauri IPC and reverse-RPC adapters.
pub struct TerminalService {
    shared: Arc<Shared>,
    writer: PtyHostWriter,
    stop: Arc<AtomicBool>,
    pump: Option<JoinHandle<()>>,
    fallback_cwd: String,
    agent_env: OrderedEnv,
}

impl TerminalService {
    pub fn start(
        host: PtyHost,
        fallback_cwd: impl Into<String>,
        agent_env: OrderedEnv,
        sink: Option<NotificationSink>,
    ) -> Self {
        let writer = host.writer();
        let shared = Arc::new(Shared {
            state: Mutex::new(ServiceState {
                runtime: TerminalRuntime::default(),
                host_connected: true,
            }),
            changed: Condvar::new(),
        });
        let stop = Arc::new(AtomicBool::new(false));
        let pump = thread::spawn({
            let shared = Arc::clone(&shared);
            let stop = Arc::clone(&stop);
            move || pump_host(host, shared, stop, sink)
        });
        Self {
            shared,
            writer,
            stop,
            pump: Some(pump),
            fallback_cwd: fallback_cwd.into(),
            agent_env,
        }
    }

    /// Registers a terminal, then sends the host spawn command in TypeScript order.
    pub fn spawn_terminal(
        &self,
        id: &str,
        input: &TerminalSpawnInput,
    ) -> Result<(TerminalInfo, Effects), TerminalServiceError> {
        let info = terminal_info_for_spawn(id, input, &now_rfc3339());
        let command = spawn_host_command(id, input, &self.fallback_cwd, self.agent_env.clone());
        let mut state = self.shared.lock();
        let effects = state.runtime.insert(info.clone());
        self.writer.send(&command)?;
        Ok((info, effects))
    }

    pub fn write(&self, id: &str, data: &str) -> Result<bool, TerminalServiceError> {
        let state = self.shared.lock();
        if !state.runtime.accepts_input(id) {
            return Ok(false);
        }
        self.writer.send(&HostCommand::Write {
            id: id.to_string(),
            data: data.to_string(),
        })?;
        Ok(true)
    }

    pub fn resize(&self, id: &str, cols: u32, rows: u32) -> Result<bool, TerminalServiceError> {
        let mut state = self.shared.lock();
        if !state.runtime.resize(id, cols, rows) {
            return Ok(false);
        }
        self.writer.send(&HostCommand::Resize {
            id: id.to_string(),
            cols,
            rows,
        })?;
        Ok(true)
    }

    pub fn kill(&self, id: &str) -> Result<bool, TerminalServiceError> {
        let state = self.shared.lock();
        if !state.runtime.should_kill(id) {
            return Ok(false);
        }
        self.writer
            .send(&HostCommand::Kill { id: id.to_string() })?;
        Ok(true)
    }

    /// Stops a running terminal first, then forgets it and wakes read waiters,
    /// matching the externally visible ordering of `removeTerminal`.
    pub fn remove(&self, id: &str) -> Result<Option<TerminalRemoval>, TerminalServiceError> {
        let removal = {
            let mut state = self.shared.lock();
            if state.runtime.should_kill(id) {
                self.writer
                    .send(&HostCommand::Kill { id: id.to_string() })?;
            }
            state.runtime.remove(id)
        };
        if removal.is_some() {
            self.shared.changed.notify_all();
        }
        Ok(removal)
    }

    pub fn list(&self) -> Vec<TerminalInfo> {
        self.shared.lock().runtime.list()
    }

    pub fn render(&self, id: &str) -> Option<String> {
        self.shared.lock().runtime.render(id)
    }

    pub fn read_terminal(
        &self,
        input: &TerminalReadInput,
        cancelled: Option<&dyn Fn() -> bool>,
    ) -> Result<Option<TerminalRead>, TerminalServiceError> {
        let mut state = self.shared.lock();
        if !state
            .runtime
            .list()
            .iter()
            .any(|info| info.id == input.terminal_id)
        {
            return Ok(None);
        }

        if let Some(since_cursor) = input.since_cursor {
            let yield_ms = read_yield_ms(input.yield_ms);
            let deadline = Instant::now() + Duration::from_millis(yield_ms.max(0) as u64);
            while state
                .runtime
                .read_needs_wait(&input.terminal_id, since_cursor)
            {
                if cancelled.is_some_and(|cancelled| cancelled()) {
                    return Err(TerminalServiceError::Aborted);
                }
                let now = Instant::now();
                if now >= deadline {
                    break;
                }
                let remaining = deadline.saturating_duration_since(now);
                let step = remaining.min(Duration::from_millis(HOST_POLL_MS));
                let (next_state, _) = self
                    .shared
                    .changed
                    .wait_timeout(state, step)
                    .unwrap_or_else(PoisonError::into_inner);
                state = next_state;
            }
        }

        if cancelled.is_some_and(|cancelled| cancelled()) {
            return Err(TerminalServiceError::Aborted);
        }
        Ok(state
            .runtime
            .read(&input.terminal_id, input.since_cursor, input.max_bytes))
    }

    /// Stops the pump thread. The pump performs the orderly host shutdown so
    /// process ownership stays in exactly one thread.
    pub fn shutdown(mut self) {
        self.stop.store(true, Ordering::SeqCst);
        self.shared.changed.notify_all();
        if let Some(pump) = self.pump.take() {
            let _ = pump.join();
        }
    }
}

impl Drop for TerminalService {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        self.shared.changed.notify_all();
        if let Some(pump) = self.pump.take() {
            let _ = pump.join();
        }
    }
}

fn pump_host(
    host: PtyHost,
    shared: Arc<Shared>,
    stop: Arc<AtomicBool>,
    sink: Option<NotificationSink>,
) {
    while !stop.load(Ordering::SeqCst) {
        let event = match host.recv_timeout(Duration::from_millis(HOST_POLL_MS)) {
            Ok(event) => event,
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => PtyHostEvent::StdoutClosed,
        };
        let notification = match event {
            PtyHostEvent::Event(event) => {
                let effects = {
                    let mut state = shared.lock();
                    state.runtime.apply_host_event(event, &now_rfc3339())
                };
                shared.changed.notify_all();
                TerminalServiceNotification::Host(TerminalHostPoll::Host { effects })
            }
            PtyHostEvent::MalformedLine { line, error } => {
                TerminalServiceNotification::Host(TerminalHostPoll::MalformedLine { line, error })
            }
            PtyHostEvent::Stderr(line) => {
                TerminalServiceNotification::Host(TerminalHostPoll::Stderr(line))
            }
            PtyHostEvent::StdoutClosed => {
                let effects = {
                    let mut state = shared.lock();
                    if state.host_connected {
                        state.host_connected = false;
                        state.runtime.host_exited(&now_rfc3339())
                    } else {
                        Default::default()
                    }
                };
                shared.changed.notify_all();
                TerminalServiceNotification::Host(TerminalHostPoll::Disconnected { effects })
            }
        };
        let disconnected = matches!(
            notification,
            TerminalServiceNotification::Host(TerminalHostPoll::Disconnected { .. })
        );
        if let Some(sink) = &sink {
            sink(notification);
        }
        if disconnected {
            break;
        }
    }
    let _ = host.shutdown(HOST_SHUTDOWN_TIMEOUT);
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use modus_terminal_core::contracts::TerminalOrigin;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};

    static NEXT_SCRIPT: AtomicU64 = AtomicU64::new(0);

    fn fake_host() -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!(
            "modus-service-fake-host-{}-{}.sh",
            std::process::id(),
            NEXT_SCRIPT.fetch_add(1, AtomicOrdering::Relaxed)
        ));
        fs::write(
            &path,
            "#!/bin/sh\nwhile IFS= read -r line; do\n  case \"$line\" in\n    *'\"type\":\"spawn\"'*) printf '%s\\n' '{\"type\":\"spawned\",\"id\":\"t\",\"pid\":123}' ;;\n    *'\"type\":\"write\"'*) printf '%s\\n' '{\"type\":\"data\",\"id\":\"t\",\"data\":\"ok\"}' ;;\n    *'\"type\":\"kill\"'*) printf '%s\\n' '{\"type\":\"exit\",\"id\":\"t\",\"exit_code\":7}' ;;\n    *'\"type\":\"shutdown\"'*) exit 0 ;;\n  esac\ndone\n",
        )
        .unwrap();
        let mut permissions = fs::metadata(&path).unwrap().permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&path, permissions).unwrap();
        path
    }

    fn input() -> TerminalSpawnInput {
        TerminalSpawnInput {
            workspace_id: "w".into(),
            cwd: "/".into(),
            shell: "/bin/sh".into(),
            cols: 80,
            rows: 24,
            origin: TerminalOrigin::Agent,
            command: Some("cmd".into()),
            title: None,
            session_id: None,
            run_id: None,
            args: None,
        }
    }

    fn wait_until(mut predicate: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            if predicate() {
                return;
            }
            thread::sleep(Duration::from_millis(10));
        }
        panic!("condition did not become true");
    }

    #[test]
    fn pump_applies_host_events_while_operations_continue() {
        let service = TerminalService::start(
            PtyHost::spawn(fake_host()).unwrap(),
            "/",
            OrderedEnv::default(),
            None,
        );
        service.spawn_terminal("t", &input()).unwrap();
        wait_until(|| service.list().first().and_then(|info| info.pid) == Some(123));

        assert!(service.write("t", "x").unwrap());
        wait_until(|| service.render("t").as_deref() == Some("ok"));

        assert!(service.kill("t").unwrap());
        wait_until(|| service.list().first().and_then(|info| info.exit_code) == Some(7));
        service.shutdown();
    }

    #[test]
    fn incremental_read_waits_for_data_and_observes_cursor() {
        let service = Arc::new(TerminalService::start(
            PtyHost::spawn(fake_host()).unwrap(),
            "/",
            OrderedEnv::default(),
            None,
        ));
        service.spawn_terminal("t", &input()).unwrap();
        wait_until(|| service.list().first().and_then(|info| info.pid) == Some(123));

        let reading = thread::spawn({
            let service = Arc::clone(&service);
            move || {
                service
                    .read_terminal(
                        &TerminalReadInput {
                            terminal_id: "t".into(),
                            since_cursor: Some(0),
                            max_bytes: None,
                            yield_ms: Some(2_000),
                        },
                        None,
                    )
                    .unwrap()
                    .unwrap()
            }
        });
        thread::sleep(Duration::from_millis(50));
        service.write("t", "x").unwrap();
        let read = reading.join().unwrap();
        assert!(read.output.contains("ok"));
        assert!(read.cursor > 0);
    }
}
