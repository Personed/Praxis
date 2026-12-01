//! Concurrent live terminal service state.
//!
//! The pump thread owns host stdout/process lifecycle while callers use the
//! cloneable host writer. Runtime state remains centralized behind one mutex;
//! every data/exit/removal transition notifies the condition variable used by
//! agent-style incremental reads. This is still transport-independent: the
//! reverse-RPC adapter and Tauri plugin can both drive this service without
//! changing terminal semantics.

use crate::{PtyHost, PtyHostEvent, PtyHostWriter, TerminalHostPoll, now_rfc3339};
use modus_terminal_core::agent_run::{
    BACKGROUND_POLL_MS, BackgroundOutcome, DEFAULT_AGENT_COLS, DEFAULT_AGENT_ROWS, ReadyProbe,
    ReadyWhen, RunCommandResult, RunExtras, RunSnapshot, background_yield_ms, command_yield_ms,
    matches_ready_log, read_yield_ms, run_result,
};
use modus_terminal_core::command_policy::{Platform, agent_command_execution, default_shell};
use modus_terminal_core::contracts::{TerminalInfo, TerminalOrigin, TerminalRead, TerminalStatus};
use modus_terminal_core::host_protocol::{
    HostCommand, OrderedEnv, TerminalSpawnInput, spawn_host_command, terminal_info_for_spawn,
};
use modus_terminal_core::output::{derive_title, interactive_shell_args};
use modus_terminal_core::registry::Effects;
use modus_terminal_core::runtime::{TerminalRemoval, TerminalRuntime, TerminalSnapshot};
use serde::{Deserialize, Serialize};
use std::env;
use std::fmt::{Display, Formatter};
use std::io;
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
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
    /// A terminal registration became externally visible after its host spawn
    /// command was accepted. This notification is serialized against host
    /// effects so `terminal.created` cannot be overtaken by output/exit events.
    Registered {
        effects: Effects,
    },
}

type NotificationSink = Arc<dyn Fn(TerminalServiceNotification) + Send + Sync>;
type PtyHostFactory = Arc<dyn Fn() -> io::Result<PtyHost> + Send + Sync>;

struct LazyHost {
    factory: PtyHostFactory,
    writer: Option<PtyHostWriter>,
    pump: Option<JoinHandle<()>>,
}

struct ServiceState {
    runtime: TerminalRuntime,
    host_connected: bool,
    managed_process_generation: u64,
}

struct Shared {
    state: Mutex<ServiceState>,
    changed: Condvar,
    managed_process_changed: Condvar,
}

fn bump_managed_process_generation(shared: &Shared) {
    {
        let mut state = shared.lock();
        state.managed_process_generation = state.managed_process_generation.saturating_add(1);
    }
    shared.managed_process_changed.notify_all();
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, ServiceState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Input shape of the agent-facing `terminal.read` operation.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalReadInput {
    pub terminal_id: String,
    pub since_cursor: Option<i64>,
    pub max_bytes: Option<usize>,
    pub yield_ms: Option<i64>,
}

/// Input shape of the agent-facing `terminal.run` operation. Window and abort
/// signaling stay adapter-specific; the decision/result contract is identical.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalRunInput {
    pub workspace_id: String,
    pub cwd: String,
    pub command: String,
    pub background: bool,
    pub session_id: Option<String>,
    pub run_id: Option<String>,
    pub yield_ms: Option<i64>,
    pub ready_when: Option<ReadyWhen>,
    pub reuse: Option<bool>,
    pub cols: Option<u32>,
    pub rows: Option<u32>,
    pub output_bytes: Option<usize>,
}

/// Input shape of renderer-facing `terminal:create`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalCreateInput {
    pub workspace_id: String,
    pub cwd: Option<String>,
    pub cols: Option<u32>,
    pub rows: Option<u32>,
    pub session_id: Option<String>,
}

/// Result of `createTerminal`; a reused terminal has no registration effects
/// because TypeScript returns early without emitting `terminal.created`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TerminalCreateOutcome {
    Reused(TerminalInfo),
    Spawned(TerminalInfo, Effects),
}

/// Long-poll input for coarse managed-process lifecycle invalidations.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalLifecycleEventsInput {
    /// Omit this on the first call to observe the current generation without
    /// producing an initial invalidation.
    pub since_generation: Option<u64>,
    pub timeout_ms: Option<u64>,
}

/// One coarse lifecycle poll result. `changed` means the generation advanced
/// or wrapped/reset relative to the caller's cursor; it carries no per-event
/// payload because managed-process consumers always re-read the source list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalLifecycleEventsResult {
    pub generation: u64,
    pub changed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ExitWaitOutcome {
    Exited,
    Timeout,
}

/// Live terminal owner used by future Tauri IPC and reverse-RPC adapters.
pub struct TerminalService {
    shared: Arc<Shared>,
    host: Mutex<LazyHost>,
    stop: Arc<AtomicBool>,
    fallback_cwd: String,
    agent_env: OrderedEnv,
    platform: Platform,
    default_shell: String,
    sink: Option<NotificationSink>,
    effect_order: Arc<Mutex<()>>,
}

impl TerminalService {
    pub fn start(
        host: PtyHost,
        fallback_cwd: impl Into<String>,
        agent_env: OrderedEnv,
        sink: Option<NotificationSink>,
    ) -> Self {
        let service = Self::start_lazy_with_factory(
            Arc::new(|| unreachable!("eager terminal service host factory called")),
            fallback_cwd,
            agent_env,
            sink,
        );
        service.activate_host(host);
        service
    }

    /// Starts the logical service without starting the PTY host process. The
    /// first operation that must write a host command activates the same
    /// service-owned host/pump pair; passive reads and polling never do.
    pub fn start_lazy(
        factory: impl Fn() -> io::Result<PtyHost> + Send + Sync + 'static,
        fallback_cwd: impl Into<String>,
        agent_env: OrderedEnv,
        sink: Option<NotificationSink>,
    ) -> Self {
        Self::start_lazy_with_factory(Arc::new(factory), fallback_cwd, agent_env, sink)
    }

    fn start_lazy_with_factory(
        factory: PtyHostFactory,
        fallback_cwd: impl Into<String>,
        agent_env: OrderedEnv,
        sink: Option<NotificationSink>,
    ) -> Self {
        let platform = if cfg!(windows) {
            Platform::Windows
        } else {
            Platform::Other
        };
        let modus_default_shell = env::var("MODUS_DEFAULT_SHELL").ok();
        let shell_env = env::var("SHELL").ok();
        let default_shell = default_shell(
            platform,
            modus_default_shell.as_deref(),
            shell_env.as_deref(),
            resolve_on_path,
        );
        let shared = Arc::new(Shared {
            state: Mutex::new(ServiceState {
                runtime: TerminalRuntime::default(),
                host_connected: false,
                managed_process_generation: 0,
            }),
            changed: Condvar::new(),
            managed_process_changed: Condvar::new(),
        });
        Self {
            shared,
            host: Mutex::new(LazyHost {
                factory,
                writer: None,
                pump: None,
            }),
            stop: Arc::new(AtomicBool::new(false)),
            fallback_cwd: fallback_cwd.into(),
            agent_env,
            platform,
            default_shell,
            sink,
            effect_order: Arc::new(Mutex::new(())),
        }
    }

    fn host_writer_and_pump(&self, host: PtyHost) -> (PtyHostWriter, JoinHandle<()>) {
        let writer = host.writer();
        let pump = thread::spawn({
            let shared = Arc::clone(&self.shared);
            let stop = Arc::clone(&self.stop);
            let sink = self.sink.clone();
            let effect_order = Arc::clone(&self.effect_order);
            move || pump_host(host, shared, stop, sink, effect_order)
        });
        (writer, pump)
    }

    fn activate_host(&self, host: PtyHost) -> PtyHostWriter {
        let (writer, pump) = self.host_writer_and_pump(host);
        let mut lazy = self.host.lock().unwrap_or_else(PoisonError::into_inner);
        lazy.writer = Some(writer.clone());
        lazy.pump = Some(pump);
        writer
    }

    fn ensure_host(&self) -> Result<PtyHostWriter, TerminalServiceError> {
        let mut lazy = self.host.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(writer) = &lazy.writer {
            return Ok(writer.clone());
        }
        if self.stop.load(Ordering::SeqCst) {
            return Err(
                io::Error::new(io::ErrorKind::BrokenPipe, "terminal service is shut down").into(),
            );
        }
        let factory = Arc::clone(&lazy.factory);
        let host = factory()?;
        if self.stop.load(Ordering::SeqCst) {
            drop(lazy);
            let _ = host.shutdown(HOST_SHUTDOWN_TIMEOUT);
            return Err(
                io::Error::new(io::ErrorKind::BrokenPipe, "terminal service is shut down").into(),
            );
        }
        let (writer, pump) = self.host_writer_and_pump(host);
        lazy.writer = Some(writer.clone());
        lazy.pump = Some(pump);
        Ok(writer)
    }

    /// Registers a terminal, then sends the host spawn command in TypeScript order.
    pub fn spawn_terminal(
        &self,
        id: &str,
        input: &TerminalSpawnInput,
    ) -> Result<(TerminalInfo, Effects), TerminalServiceError> {
        let info = terminal_info_for_spawn(id, input, &now_rfc3339());
        let command = spawn_host_command(id, input, &self.fallback_cwd, self.agent_env.clone());
        // Always take external-effect ordering before runtime state. Host-effect
        // callbacks may need runtime state; the reverse order could deadlock when
        // a pump callback and a spawning caller wait on each other's mutex.
        let effect_order = self
            .effect_order
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let mut state = self.shared.lock();
        let effects = state.runtime.insert(info.clone());
        self.ensure_host()?.send(&command)?;
        drop(state);
        if let Some(sink) = &self.sink {
            sink(TerminalServiceNotification::Registered {
                effects: effects.clone(),
            });
        }
        if effects.managed_process_changed {
            bump_managed_process_generation(&self.shared);
        }
        drop(effect_order);
        Ok((info, effects))
    }

    /// Renderer-facing interactive terminal creation. When cwd is omitted,
    /// reuse a running user terminal for the workspace home cwd exactly like
    /// `createTerminal`; an explicit cwd always spawns a distinct terminal.
    pub fn create_terminal(
        &self,
        input: &TerminalCreateInput,
    ) -> Result<TerminalCreateOutcome, TerminalServiceError> {
        let cwd = input.cwd.clone().unwrap_or_else(|| {
            dirs::home_dir()
                .map(|path| path.to_string_lossy().into_owned())
                .unwrap_or_else(|| self.fallback_cwd.clone())
        });
        if input.cwd.is_none() {
            let existing = {
                let state = self.shared.lock();
                state
                    .runtime
                    .registry()
                    .find_running_user_terminal(&input.workspace_id, &cwd)
                    .cloned()
            };
            if let Some(info) = existing {
                return Ok(TerminalCreateOutcome::Reused(info));
            }
        }
        let shell = self.default_shell.clone();
        let args = interactive_shell_args(&shell);
        let id = uuid::Uuid::new_v4().to_string();
        let (info, effects) = self.spawn_terminal(
            &id,
            &TerminalSpawnInput {
                workspace_id: input.workspace_id.clone(),
                cwd,
                shell,
                cols: input.cols.unwrap_or(80),
                rows: input.rows.unwrap_or(24),
                origin: TerminalOrigin::User,
                command: None,
                title: None,
                session_id: input.session_id.clone(),
                run_id: None,
                args,
            },
        )?;
        Ok(TerminalCreateOutcome::Spawned(info, effects))
    }

    pub fn write(&self, id: &str, data: &str) -> Result<bool, TerminalServiceError> {
        let state = self.shared.lock();
        if !state.runtime.accepts_input(id) {
            return Ok(false);
        }
        self.ensure_host()?.send(&HostCommand::Write {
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
        self.ensure_host()?.send(&HostCommand::Resize {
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
        self.ensure_host()?
            .send(&HostCommand::Kill { id: id.to_string() })?;
        Ok(true)
    }

    /// Stops a running terminal first, then forgets it and wakes read waiters,
    /// matching the externally visible ordering of `removeTerminal`.
    pub fn remove(&self, id: &str) -> Result<Option<TerminalRemoval>, TerminalServiceError> {
        let removal = {
            let mut state = self.shared.lock();
            if state.runtime.should_kill(id) {
                self.ensure_host()?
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

    /// Model-facing transcript used by reverse `terminal.render` context
    /// resolution. It intentionally avoids terminal-width reflow.
    pub fn transcript(&self, id: &str) -> Option<String> {
        self.shared.lock().runtime.transcript(id)
    }

    /// Atomically captures terminal metadata and its rendered grid. Persistence
    /// uses this single-lock snapshot so a timer cannot combine metadata and
    /// output observed on opposite sides of an exit/resize transition.
    pub fn snapshot(&self, id: &str) -> Option<TerminalSnapshot> {
        let state = self.shared.lock();
        let info = state
            .runtime
            .list()
            .into_iter()
            .find(|info| info.id == id)?;
        let rendered = state.runtime.render(id)?;
        Some(TerminalSnapshot {
            id: id.to_string(),
            info,
            rendered,
        })
    }

    /// Passive model-facing terminal summary; persistence fallback stays with
    /// the embedding service because this owner does not know SQLite.
    pub fn summarize(&self, session_id: Option<&str>, workspace_id: Option<&str>) -> String {
        self.shared
            .lock()
            .runtime
            .summarize(session_id, workspace_id)
    }

    /// Long-poll the coarse managed-process generation. The first call may omit
    /// `since_generation` to initialize its cursor without a spurious change.
    pub fn lifecycle_events(
        &self,
        input: &TerminalLifecycleEventsInput,
        cancelled: Option<&dyn Fn() -> bool>,
    ) -> Result<TerminalLifecycleEventsResult, TerminalServiceError> {
        const MAX_TIMEOUT: Duration = Duration::from_millis(30_000);
        const CANCELLATION_SLICE: Duration = Duration::from_millis(100);

        let timeout = input
            .timeout_ms
            .map(Duration::from_millis)
            .unwrap_or(MAX_TIMEOUT)
            .min(MAX_TIMEOUT);
        let deadline = Instant::now() + timeout;
        let mut state = self.shared.lock();
        let Some(since_generation) = input.since_generation else {
            return Ok(TerminalLifecycleEventsResult {
                generation: state.managed_process_generation,
                changed: false,
            });
        };
        loop {
            let generation = state.managed_process_generation;
            if generation != since_generation {
                return Ok(TerminalLifecycleEventsResult {
                    generation,
                    changed: true,
                });
            }
            if is_cancelled(cancelled) {
                return Err(TerminalServiceError::Aborted);
            }
            let now = Instant::now();
            if now >= deadline {
                return Ok(TerminalLifecycleEventsResult {
                    generation,
                    changed: false,
                });
            }
            let wait = deadline
                .saturating_duration_since(now)
                .min(CANCELLATION_SLICE);
            let (guard, _) = self
                .shared
                .managed_process_changed
                .wait_timeout(state, wait)
                .unwrap_or_else(PoisonError::into_inner);
            state = guard;
        }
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

    fn info(&self, id: &str) -> Option<TerminalInfo> {
        self.shared
            .lock()
            .runtime
            .list()
            .into_iter()
            .find(|info| info.id == id)
    }

    fn run_result_for(
        &self,
        id: &str,
        background: bool,
        output_bytes: Option<usize>,
        started: Instant,
        extras: RunExtras,
    ) -> Result<RunCommandResult, TerminalServiceError> {
        let state = self.shared.lock();
        let info = state
            .runtime
            .list()
            .into_iter()
            .find(|info| info.id == id)
            .ok_or_else(|| io::Error::other("terminal disappeared before its result"))?;
        let rendered = state.runtime.render(id).unwrap_or_default();
        let produced = state
            .runtime
            .read(id, None, Some(0))
            .map(|read| read.cursor)
            .unwrap_or_default();
        Ok(run_result(
            RunSnapshot {
                info: &info,
                rendered: &rendered,
                produced,
                background,
                output_bytes,
                duration_ms: started.elapsed().as_millis() as u64,
            },
            extras,
        ))
    }

    fn wait_for_exit(
        &self,
        id: &str,
        timeout: Duration,
        cancelled: Option<&dyn Fn() -> bool>,
    ) -> Result<ExitWaitOutcome, TerminalServiceError> {
        let deadline = Instant::now() + timeout;
        let mut state = self.shared.lock();
        loop {
            let exited = state
                .runtime
                .list()
                .into_iter()
                .find(|info| info.id == id)
                .is_some_and(|info| info.status == TerminalStatus::Exited);
            if exited {
                return Ok(ExitWaitOutcome::Exited);
            }
            if is_cancelled(cancelled) {
                drop(state);
                let _ = self.kill(id);
                return Err(TerminalServiceError::Aborted);
            }
            let now = Instant::now();
            if now >= deadline {
                return Ok(ExitWaitOutcome::Timeout);
            }
            let step = deadline
                .saturating_duration_since(now)
                .min(Duration::from_millis(HOST_POLL_MS));
            let (next_state, _) = self
                .shared
                .changed
                .wait_timeout(state, step)
                .unwrap_or_else(PoisonError::into_inner);
            state = next_state;
        }
    }

    fn evaluate_ready(
        &self,
        id: &str,
        ready_when: &ReadyWhen,
        cancelled: Option<&dyn Fn() -> bool>,
    ) -> Result<Option<String>, TerminalServiceError> {
        for probe in ready_when.probes() {
            if is_cancelled(cancelled) {
                return Err(TerminalServiceError::Aborted);
            }
            match probe {
                ReadyProbe::Log(pattern) => {
                    if self
                        .render(id)
                        .is_some_and(|output| matches_ready_log(&output, pattern))
                    {
                        return Ok(Some(probe.signal()));
                    }
                }
                ReadyProbe::Port(port) => {
                    if check_port(port, Duration::from_millis(500), cancelled)? {
                        return Ok(Some(probe.signal()));
                    }
                }
                ReadyProbe::Http(url) => {
                    if check_http(url, Duration::from_millis(1_500), cancelled)? {
                        return Ok(Some(probe.signal()));
                    }
                }
            }
        }
        Ok(None)
    }

    fn wait_for_ready_or_exit(
        &self,
        id: &str,
        timeout: Duration,
        ready_when: Option<&ReadyWhen>,
        cancelled: Option<&dyn Fn() -> bool>,
    ) -> Result<BackgroundOutcome, TerminalServiceError> {
        let deadline = Instant::now() + timeout;
        loop {
            if self
                .info(id)
                .is_some_and(|info| info.status == TerminalStatus::Exited)
            {
                return Ok(BackgroundOutcome::Exited);
            }
            if is_cancelled(cancelled) {
                let _ = self.kill(id);
                return Err(TerminalServiceError::Aborted);
            }
            if let Some(ready_when) = ready_when
                && let Some(signal) = self.evaluate_ready(id, ready_when, cancelled)?
            {
                return Ok(BackgroundOutcome::Ready(signal));
            }
            let now = Instant::now();
            if now >= deadline {
                return Ok(if ready_when.is_some() {
                    BackgroundOutcome::AliveNotReady
                } else {
                    BackgroundOutcome::Alive
                });
            }
            let step = deadline
                .saturating_duration_since(now)
                .min(Duration::from_millis(BACKGROUND_POLL_MS as u64));
            let state = self.shared.lock();
            let _ = self
                .shared
                .changed
                .wait_timeout(state, step)
                .unwrap_or_else(PoisonError::into_inner);
        }
    }

    /// Agent-facing command execution, including reuse, port preflight,
    /// foreground timeout promotion and background readiness evaluation.
    pub fn run_agent_command(
        &self,
        input: &TerminalRunInput,
        cancelled: Option<&dyn Fn() -> bool>,
    ) -> Result<RunCommandResult, TerminalServiceError> {
        if is_cancelled(cancelled) {
            return Err(TerminalServiceError::Aborted);
        }
        let started = Instant::now();

        if input.background && input.reuse != Some(false) {
            let existing = {
                let state = self.shared.lock();
                state
                    .runtime
                    .registry()
                    .find_reusable_background(
                        input.session_id.as_deref(),
                        &input.cwd,
                        &input.command,
                    )
                    .map(|record| record.info.id.clone())
            };
            if let Some(id) = existing {
                if is_cancelled(cancelled) {
                    return Err(TerminalServiceError::Aborted);
                }
                return self.run_result_for(
                    &id,
                    input.background,
                    input.output_bytes,
                    started,
                    RunExtras::reused(),
                );
            }
        }

        let mut port_in_use = None;
        if input.background
            && let Some(port) = input.ready_when.as_ref().and_then(|ready| ready.port)
            && check_port(port, Duration::from_millis(500), cancelled)?
        {
            port_in_use = Some(port);
        }

        let execution = agent_command_execution(
            &input.command,
            &input.cwd,
            &self.default_shell,
            self.platform,
            &self.fallback_cwd,
        );
        if is_cancelled(cancelled) {
            return Err(TerminalServiceError::Aborted);
        }
        let id = uuid::Uuid::new_v4().to_string();
        self.spawn_terminal(
            &id,
            &TerminalSpawnInput {
                workspace_id: input.workspace_id.clone(),
                cwd: input.cwd.clone(),
                shell: execution.shell,
                cols: input.cols.unwrap_or(DEFAULT_AGENT_COLS),
                rows: input.rows.unwrap_or(DEFAULT_AGENT_ROWS),
                origin: TerminalOrigin::Agent,
                command: Some(input.command.clone()),
                title: Some(derive_title(&input.command)),
                session_id: input.session_id.clone(),
                run_id: input.run_id.clone(),
                args: Some(execution.args),
            },
        )?;

        if input.background {
            let timeout = Duration::from_millis(background_yield_ms(input.yield_ms) as u64);
            let outcome =
                self.wait_for_ready_or_exit(&id, timeout, input.ready_when.as_ref(), cancelled)?;
            if is_cancelled(cancelled) {
                let _ = self.kill(&id);
                return Err(TerminalServiceError::Aborted);
            }
            return self.run_result_for(
                &id,
                input.background,
                input.output_bytes,
                started,
                RunExtras::background(outcome, port_in_use),
            );
        }

        let timeout = Duration::from_millis(command_yield_ms(input.yield_ms) as u64);
        let outcome = self.wait_for_exit(&id, timeout, cancelled)?;
        if is_cancelled(cancelled) {
            let _ = self.kill(&id);
            return Err(TerminalServiceError::Aborted);
        }
        self.run_result_for(
            &id,
            input.background,
            input.output_bytes,
            started,
            RunExtras::foreground(outcome == ExitWaitOutcome::Timeout),
        )
    }

    /// Stops the pump thread. The pump performs the orderly host shutdown so
    /// process ownership stays in exactly one thread.
    pub fn shutdown(&self) {
        self.stop.store(true, Ordering::SeqCst);
        self.shared.changed.notify_all();
        if let Some(pump) = self
            .host
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .pump
            .take()
        {
            let _ = pump.join();
        }
    }
}

impl Drop for TerminalService {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn resolve_on_path(exe: &str) -> Option<String> {
    env::split_paths(&env::var_os("PATH")?)
        .map(|dir| dir.join(exe))
        .find(|candidate| candidate.exists())
        .map(|candidate| candidate.to_string_lossy().into_owned())
}

fn is_cancelled(cancelled: Option<&dyn Fn() -> bool>) -> bool {
    cancelled.is_some_and(|cancelled| cancelled())
}

fn check_port(
    port: u32,
    timeout: Duration,
    cancelled: Option<&dyn Fn() -> bool>,
) -> Result<bool, TerminalServiceError> {
    if is_cancelled(cancelled) {
        return Err(TerminalServiceError::Aborted);
    }
    let Ok(port) = u16::try_from(port) else {
        return Ok(false);
    };
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let connected = TcpStream::connect_timeout(&address, timeout).is_ok();
    if is_cancelled(cancelled) {
        return Err(TerminalServiceError::Aborted);
    }
    Ok(connected)
}

fn check_http(
    url: &str,
    timeout: Duration,
    cancelled: Option<&dyn Fn() -> bool>,
) -> Result<bool, TerminalServiceError> {
    if is_cancelled(cancelled) {
        return Err(TerminalServiceError::Aborted);
    }
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(timeout)
        .timeout_read(timeout)
        .redirects(0)
        .build();
    let ok = agent
        .get(url)
        .call()
        .map(|response| (200..400).contains(&response.status()))
        .unwrap_or(false);
    if is_cancelled(cancelled) {
        return Err(TerminalServiceError::Aborted);
    }
    Ok(ok)
}

fn pump_host(
    host: PtyHost,
    shared: Arc<Shared>,
    stop: Arc<AtomicBool>,
    sink: Option<NotificationSink>,
    effect_order: Arc<Mutex<()>>,
) {
    shared.lock().host_connected = true;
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
        let managed_process_changed = match &notification {
            TerminalServiceNotification::Host(TerminalHostPoll::Host { effects })
            | TerminalServiceNotification::Host(TerminalHostPoll::Disconnected { effects }) => {
                effects.registry.managed_process_changed
            }
            _ => false,
        };
        if let Some(sink) = &sink {
            let _effect_order = effect_order.lock().unwrap_or_else(PoisonError::into_inner);
            sink(notification);
            if managed_process_changed {
                bump_managed_process_generation(&shared);
            }
        } else if managed_process_changed {
            bump_managed_process_generation(&shared);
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
    use std::sync::Arc;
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

    fn fake_command_host() -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!(
            "modus-service-command-host-{}-{}.sh",
            std::process::id(),
            NEXT_SCRIPT.fetch_add(1, AtomicOrdering::Relaxed)
        ));
        fs::write(
            &path,
            r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"type":"spawn"'*)
      id=$(printf '%s' "$line" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
      printf '%s\n' "{\"type\":\"spawned\",\"id\":\"$id\",\"pid\":123}"
      case "$line" in
        *exit-now*)
          printf '%s\n' "{\"type\":\"data\",\"id\":\"$id\",\"data\":\"done\\n\"}"
          printf '%s\n' "{\"type\":\"exit\",\"id\":\"$id\",\"exit_code\":3}"
          ;;
        *serve-ready*)
          printf '%s\n' "{\"type\":\"data\",\"id\":\"$id\",\"data\":\"ready\\n\"}"
          ;;
      esac
      ;;
    *'"type":"kill"'*)
      id=$(printf '%s' "$line" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
      printf '%s\n' "{\"type\":\"exit\",\"id\":\"$id\",\"exit_code\":9}"
      ;;
    *'"type":"shutdown"'*) exit 0 ;;
  esac
done
"#,
        )
        .unwrap();
        let mut permissions = fs::metadata(&path).unwrap().permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&path, permissions).unwrap();
        path
    }

    fn run_input(command: &str, background: bool) -> TerminalRunInput {
        TerminalRunInput {
            workspace_id: "w".into(),
            cwd: "/".into(),
            command: command.into(),
            background,
            session_id: Some("s".into()),
            run_id: None,
            yield_ms: Some(1_000),
            ready_when: None,
            reuse: None,
            cols: None,
            rows: None,
            output_bytes: None,
        }
    }

    fn lazy_service(script: std::path::PathBuf, starts: Arc<AtomicU64>) -> TerminalService {
        TerminalService::start_lazy(
            move || {
                starts.fetch_add(1, AtomicOrdering::Relaxed);
                PtyHost::spawn(&script)
            },
            "/",
            OrderedEnv::default(),
            None,
        )
    }

    fn starts(count: &Arc<AtomicU64>) -> u64 {
        count.load(AtomicOrdering::Relaxed)
    }

    fn seed_running_terminal(service: &TerminalService) {
        let info = terminal_info_for_spawn("t", &input(), &now_rfc3339());
        service.shared.lock().runtime.insert(info);
    }

    #[test]
    fn lazy_list_lifecycle_and_shutdown_do_not_start_host() {
        let start_count = Arc::new(AtomicU64::new(0));
        let service = lazy_service(fake_command_host(), Arc::clone(&start_count));

        assert!(service.list().is_empty());
        let handshake = service
            .lifecycle_events(
                &TerminalLifecycleEventsInput {
                    since_generation: Some(0),
                    timeout_ms: Some(10),
                },
                None,
            )
            .unwrap();
        assert!(!handshake.changed);
        assert_eq!(starts(&start_count), 0);

        service.shutdown();
        service.shutdown();
        assert_eq!(starts(&start_count), 0);
    }

    #[test]
    fn lazy_create_starts_host_on_first_host_command() {
        let start_count = Arc::new(AtomicU64::new(0));
        let service = lazy_service(fake_command_host(), Arc::clone(&start_count));
        assert_eq!(starts(&start_count), 0);

        let outcome = service
            .create_terminal(&TerminalCreateInput {
                workspace_id: "w".into(),
                cwd: Some("/".into()),
                ..TerminalCreateInput::default()
            })
            .unwrap();

        assert!(matches!(outcome, TerminalCreateOutcome::Spawned(_, _)));
        assert_eq!(starts(&start_count), 1);
        service.shutdown();
    }

    #[test]
    fn lazy_run_starts_host_on_first_command() {
        let start_count = Arc::new(AtomicU64::new(0));
        let service = lazy_service(fake_command_host(), Arc::clone(&start_count));
        assert_eq!(starts(&start_count), 0);

        service
            .run_agent_command(&run_input("exit-now", false), None)
            .unwrap();

        assert_eq!(starts(&start_count), 1);
        service.shutdown();
    }

    #[test]
    fn lazy_write_and_resize_start_host_for_live_terminals() {
        let write_count = Arc::new(AtomicU64::new(0));
        let write_service = lazy_service(fake_host(), Arc::clone(&write_count));
        seed_running_terminal(&write_service);
        assert_eq!(starts(&write_count), 0);
        assert!(write_service.write("t", "x").unwrap());
        assert_eq!(starts(&write_count), 1);
        write_service.shutdown();

        let resize_count = Arc::new(AtomicU64::new(0));
        let resize_service = lazy_service(fake_host(), Arc::clone(&resize_count));
        seed_running_terminal(&resize_service);
        assert_eq!(starts(&resize_count), 0);
        assert!(resize_service.resize("t", 100, 30).unwrap());
        assert_eq!(starts(&resize_count), 1);
        resize_service.shutdown();
    }

    #[test]
    fn lifecycle_generation_tracks_registration_and_first_exit_only() {
        let service = TerminalService::start(
            PtyHost::spawn(fake_host()).unwrap(),
            "/",
            OrderedEnv::default(),
            None,
        );
        let handshake = service
            .lifecycle_events(&TerminalLifecycleEventsInput::default(), None)
            .unwrap();
        assert_eq!(handshake.generation, 0);
        assert!(!handshake.changed);

        service.spawn_terminal("t", &input()).unwrap();
        let after_spawn = service
            .lifecycle_events(
                &TerminalLifecycleEventsInput {
                    since_generation: Some(0),
                    timeout_ms: Some(0),
                },
                None,
            )
            .unwrap();
        assert_eq!(after_spawn.generation, 1);
        assert!(after_spawn.changed);

        assert!(service.write("t", "x").unwrap());
        wait_until(|| service.render("t").as_deref() == Some("ok"));
        let after_data = service
            .lifecycle_events(
                &TerminalLifecycleEventsInput {
                    since_generation: Some(1),
                    timeout_ms: Some(0),
                },
                None,
            )
            .unwrap();
        assert_eq!(after_data.generation, 1);
        assert!(!after_data.changed);

        assert!(service.kill("t").unwrap());
        wait_until(|| service.list().first().and_then(|info| info.exit_code) == Some(7));
        let after_exit = service
            .lifecycle_events(
                &TerminalLifecycleEventsInput {
                    since_generation: Some(1),
                    timeout_ms: Some(0),
                },
                None,
            )
            .unwrap();
        assert_eq!(after_exit.generation, 2);
        assert!(after_exit.changed);

        assert!(service.remove("t").unwrap().is_some());
        let after_remove = service
            .lifecycle_events(
                &TerminalLifecycleEventsInput {
                    since_generation: Some(2),
                    timeout_ms: Some(0),
                },
                None,
            )
            .unwrap();
        assert_eq!(after_remove.generation, 2);
        assert!(!after_remove.changed);
        service.shutdown();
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
    fn registration_notification_precedes_immediate_host_output() {
        let notifications = Arc::new(Mutex::new(Vec::new()));
        let sink_notifications = Arc::clone(&notifications);
        let service = TerminalService::start(
            PtyHost::spawn(fake_command_host()).unwrap(),
            "/",
            OrderedEnv::default(),
            Some(Arc::new(move |notification| {
                let label = match notification {
                    TerminalServiceNotification::Registered { .. } => "registered",
                    TerminalServiceNotification::Host(TerminalHostPoll::Host { .. }) => "host",
                    TerminalServiceNotification::Host(TerminalHostPoll::Disconnected {
                        ..
                    }) => "disconnected",
                    _ => "diagnostic",
                };
                sink_notifications.lock().unwrap().push(label);
            })),
        );
        let mut spawn = input();
        spawn.command = Some("exit-now".into());
        spawn.args = Some(vec!["exit-now".into()]);
        service.spawn_terminal("t", &spawn).unwrap();
        wait_until(|| {
            notifications
                .lock()
                .unwrap()
                .iter()
                .filter(|label| **label == "host")
                .count()
                >= 3
        });
        let notifications = notifications.lock().unwrap();
        assert_eq!(notifications.first().copied(), Some("registered"));
        assert!(notifications.iter().skip(1).any(|label| *label == "host"));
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

    #[test]
    fn foreground_run_waits_for_exit_and_returns_rendered_result() {
        let service = TerminalService::start(
            PtyHost::spawn(fake_command_host()).unwrap(),
            "/",
            OrderedEnv::default(),
            None,
        );
        let result = service
            .run_agent_command(&run_input("exit-now", false), None)
            .unwrap();
        assert_eq!(result.status, TerminalStatus::Exited);
        assert_eq!(result.exit_code, Some(3));
        assert!(result.output.contains("done"));
        assert!(!result.timed_out);
        service.shutdown();
    }

    #[test]
    fn background_run_reports_ready_from_log_probe() {
        let service = TerminalService::start(
            PtyHost::spawn(fake_command_host()).unwrap(),
            "/",
            OrderedEnv::default(),
            None,
        );
        let mut input = run_input("serve-ready", true);
        input.ready_when = Some(ReadyWhen {
            log: Some("ready".into()),
            ..ReadyWhen::default()
        });
        let result = service.run_agent_command(&input, None).unwrap();
        assert_eq!(result.status, TerminalStatus::Running);
        assert_eq!(result.alive, Some(true));
        assert_eq!(result.ready, Some(true));
        assert_eq!(result.ready_signal.as_deref(), Some("log matched /ready/"));
        service.shutdown();
    }

    #[test]
    fn cancelled_foreground_run_kills_without_deadlocking() {
        let service = Arc::new(TerminalService::start(
            PtyHost::spawn(fake_command_host()).unwrap(),
            "/",
            OrderedEnv::default(),
            None,
        ));
        let cancelled = Arc::new(AtomicBool::new(false));
        let running = thread::spawn({
            let service = Arc::clone(&service);
            let cancelled = Arc::clone(&cancelled);
            move || {
                let is_cancelled = || cancelled.load(Ordering::SeqCst);
                service.run_agent_command(&run_input("stay", false), Some(&is_cancelled))
            }
        });
        thread::sleep(Duration::from_millis(50));
        cancelled.store(true, Ordering::SeqCst);
        let error = running.join().unwrap().unwrap_err();
        assert_eq!(error.name(), "AbortError");
        wait_until(|| service.list().first().and_then(|info| info.exit_code) == Some(9));
        drop(service);
    }

    #[test]
    fn create_terminal_reuses_home_terminal_only_when_cwd_is_implicit() {
        let service = TerminalService::start(
            PtyHost::spawn(fake_host()).unwrap(),
            "/",
            OrderedEnv::default(),
            None,
        );
        let first = service
            .create_terminal(&TerminalCreateInput {
                workspace_id: "w".into(),
                ..TerminalCreateInput::default()
            })
            .unwrap();
        let TerminalCreateOutcome::Spawned(first_info, effects) = first else {
            panic!("first implicit create must spawn");
        };
        assert_eq!(effects.events.len(), 1);

        let second = service
            .create_terminal(&TerminalCreateInput {
                workspace_id: "w".into(),
                ..TerminalCreateInput::default()
            })
            .unwrap();
        assert_eq!(second, TerminalCreateOutcome::Reused(first_info.clone()));

        let explicit = service
            .create_terminal(&TerminalCreateInput {
                workspace_id: "w".into(),
                cwd: Some("/".into()),
                ..TerminalCreateInput::default()
            })
            .unwrap();
        let TerminalCreateOutcome::Spawned(explicit_info, _) = explicit else {
            panic!("explicit cwd must spawn a distinct terminal");
        };
        assert_ne!(explicit_info.id, first_info.id);
        assert_eq!(service.list().len(), 2);
        service.shutdown();
    }
}
