//! Runtime IO adapters for the Rust terminal service.
//!
//! `modus-terminal-core` intentionally stays pure; this crate owns the small
//! process boundary around the already-Rust `modus-pty-host` binary. The live
//! terminal service can therefore migrate without changing the newline-delimited
//! host protocol or mixing process plumbing into registry/grid state.

use modus_terminal_core::host_protocol::{
    HostCommand, HostEvent, OrderedEnv, TerminalSpawnInput, spawn_host_command,
    terminal_info_for_spawn,
};
use modus_terminal_core::registry::Effects;
use modus_terminal_core::runtime::{RuntimeEffects, TerminalRemoval, TerminalRuntime};
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

mod effects;
mod owner;
mod persistence;
mod reverse;
mod service;

pub use effects::{
    TerminalEffectAction, TerminalEffectDispatcher, TerminalPersistenceReason,
    terminal_effect_actions,
};
pub use owner::{TerminalEffectCallbacks, TerminalEffectOwner};
pub use persistence::{
    TERMINAL_PERSIST_THROTTLE, TerminalPersistencePlanner, TerminalPersistenceScheduler,
};
pub use reverse::{start_terminal_reverse_rpc, terminal_reverse_rpc_handler};
pub use service::{
    TerminalCreateInput, TerminalCreateOutcome, TerminalReadInput, TerminalRunInput,
    TerminalService, TerminalServiceError, TerminalServiceNotification,
};

/// Events produced by the PTY host process boundary.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PtyHostEvent {
    /// A valid newline-delimited host protocol event.
    Event(HostEvent),
    /// A stdout line that did not parse as the host protocol.
    MalformedLine { line: String, error: String },
    /// One stderr line, preserved for diagnostics.
    Stderr(String),
    /// stdout closed, which means this host can no longer report terminal state.
    StdoutClosed,
}

/// ETXTBSY is transient by definition: the kernel reports it while the
/// executable image is still open for writing anywhere in the system, which
/// happens routinely when a freshly built binary or script is executed
/// concurrently. Retrying briefly is the POSIX-endorsed recovery.
fn is_executable_file_busy(error: &io::Error) -> bool {
    #[cfg(unix)]
    {
        error.raw_os_error() == Some(libc::ETXTBSY)
    }
    #[cfg(not(unix))]
    {
        let _ = error;
        false
    }
}

fn spawn_child_with_transient_retry(command: &mut Command) -> io::Result<Child> {
    const MAX_ATTEMPTS: u32 = 5;
    let mut backoff = Duration::from_millis(20);
    for attempt in 0..MAX_ATTEMPTS {
        match command.spawn() {
            Err(error) if is_executable_file_busy(&error) && attempt + 1 < MAX_ATTEMPTS => {
                thread::sleep(backoff);
                backoff *= 2;
            }
            result => return result,
        }
    }
    unreachable!("loop always returns")
}

/// Cloneable write half of a running PTY host.
///
/// The service layer keeps this half while a pump thread owns the host child
/// and receiver. `stdin` was already serialized by `PtyHost`, so exposing the
/// same arc here preserves the single-writer ordering guarantee.
#[derive(Clone)]
pub struct PtyHostWriter {
    stdin: Arc<Mutex<ChildStdin>>,
}

impl PtyHostWriter {
    /// Writes one command line and flushes it, matching `writeHost` semantics.
    pub fn send(&self, command: &HostCommand) -> io::Result<()> {
        let mut stdin = self
            .stdin
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        stdin.write_all(command.to_line().as_bytes())?;
        stdin.flush()
    }
}

/// Running `modus-pty-host` child with a threaded stdout/stderr reader.
pub struct PtyHost {
    child: Child,
    stdin: Arc<Mutex<ChildStdin>>,
    receiver: Receiver<PtyHostEvent>,
}

impl PtyHost {
    /// Starts a host process. The binary itself is expected to implement the
    /// protocol in `modus_terminal_core::host_protocol`.
    pub fn spawn(path: impl AsRef<Path>) -> io::Result<Self> {
        let mut command = Command::new(path.as_ref());
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = spawn_child_with_transient_retry(&mut command)?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| io::Error::other("pty host stdin was not piped"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| io::Error::other("pty host stdout was not piped"))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| io::Error::other("pty host stderr was not piped"))?;

        let (sender, receiver) = mpsc::channel();
        let stdout_sender = sender.clone();
        thread::spawn(move || {
            let lines = BufReader::new(stdout).lines();
            for line in lines {
                match line {
                    Ok(line) => {
                        let event = match serde_json::from_str::<HostEvent>(&line) {
                            Ok(event) => PtyHostEvent::Event(event),
                            Err(error) => PtyHostEvent::MalformedLine {
                                line,
                                error: error.to_string(),
                            },
                        };
                        if stdout_sender.send(event).is_err() {
                            return;
                        }
                    }
                    Err(error) => {
                        let _ = stdout_sender.send(PtyHostEvent::MalformedLine {
                            line: String::new(),
                            error: error.to_string(),
                        });
                        break;
                    }
                }
            }
            let _ = stdout_sender.send(PtyHostEvent::StdoutClosed);
        });
        thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                if sender.send(PtyHostEvent::Stderr(line)).is_err() {
                    return;
                }
            }
        });

        Ok(Self {
            child,
            stdin: Arc::new(Mutex::new(stdin)),
            receiver,
        })
    }

    pub fn writer(&self) -> PtyHostWriter {
        PtyHostWriter {
            stdin: Arc::clone(&self.stdin),
        }
    }

    /// Writes one command line and flushes it, matching `writeHost` semantics.
    pub fn send(&self, command: &HostCommand) -> io::Result<()> {
        self.writer().send(command)
    }

    pub fn try_recv(&self) -> Result<PtyHostEvent, mpsc::TryRecvError> {
        self.receiver.try_recv()
    }

    pub fn recv_timeout(&self, timeout: Duration) -> Result<PtyHostEvent, RecvTimeoutError> {
        self.receiver.recv_timeout(timeout)
    }

    /// Requests an orderly shutdown. If the host does not exit before
    /// `timeout`, it is killed so terminal ownership cannot leak the process.
    pub fn shutdown(mut self, timeout: Duration) -> io::Result<()> {
        let _ = self.send(&HostCommand::Shutdown);
        self.wait_or_kill(timeout)
    }

    /// Kills the host process immediately and reaps it.
    pub fn kill(mut self) -> io::Result<()> {
        self.child.kill()?;
        self.child.wait()?;
        Ok(())
    }

    fn wait_or_kill(&mut self, timeout: Duration) -> io::Result<()> {
        let deadline = Instant::now() + timeout;
        loop {
            if self.child.try_wait()?.is_some() {
                return Ok(());
            }
            if Instant::now() >= deadline {
                self.child.kill()?;
                self.child.wait()?;
                return Ok(());
            }
            thread::sleep(Duration::from_millis(10));
        }
    }
}

/// Binary name bundled/search for the PTY host on this platform.
pub fn pty_host_executable_name() -> &'static str {
    if cfg!(windows) {
        "modus-pty-host.exe"
    } else {
        "modus-pty-host"
    }
}

/// Bounded classification of the PTY host candidate selected by resolution.
/// This intentionally carries no path or user-directory information.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PtyHostResolutionSource {
    Override,
    PackagedResource,
    CwdRelease,
    WorkspaceRelease,
    CwdDebug,
    WorkspaceDebug,
}

impl PtyHostResolutionSource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Override => "override",
            Self::PackagedResource => "packaged-resource",
            Self::CwdRelease => "cwd-release",
            Self::WorkspaceRelease => "workspace-release",
            Self::CwdDebug => "cwd-debug",
            Self::WorkspaceDebug => "workspace-debug",
        }
    }
}

/// Resolved host path plus bounded source metadata for rollout diagnostics.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PtyHostResolution {
    pub path: PathBuf,
    pub source: PtyHostResolutionSource,
}

/// Resolve the PTY host in the same precedence order as
/// `terminal-service.ts`: explicit override, bundled resources, then release
/// and debug target directories relative to the working directory.
pub fn resolve_pty_host_path_with_source(
    override_path: Option<&Path>,
    packaged: bool,
    resources_path: Option<&Path>,
    cwd: &Path,
) -> io::Result<PtyHostResolution> {
    let executable = pty_host_executable_name();
    let mut candidates = Vec::new();
    if let Some(path) = override_path {
        candidates.push((PtyHostResolutionSource::Override, path.to_path_buf()));
    }
    if packaged && let Some(resources_path) = resources_path {
        candidates.push((
            PtyHostResolutionSource::PackagedResource,
            resources_path.join("bin").join(executable),
        ));
    }
    candidates.push((
        PtyHostResolutionSource::CwdRelease,
        cwd.join("target").join("release").join(executable),
    ));
    candidates.push((
        PtyHostResolutionSource::WorkspaceRelease,
        cwd.join("..")
            .join("..")
            .join("target")
            .join("release")
            .join(executable),
    ));
    candidates.push((
        PtyHostResolutionSource::CwdDebug,
        cwd.join("target").join("debug").join(executable),
    ));
    candidates.push((
        PtyHostResolutionSource::WorkspaceDebug,
        cwd.join("..")
            .join("..")
            .join("target")
            .join("debug")
            .join(executable),
    ));

    candidates
        .into_iter()
        .find(|(_source, candidate)| candidate.exists())
        .map(|(source, path)| PtyHostResolution { path, source })
        .ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::NotFound,
                format!(
                    "Unable to find {executable}. Run npm --workspace @modus/desktop run build:pty."
                ),
            )
        })
}

/// Resolve the PTY host path without exposing bounded source metadata.
pub fn resolve_pty_host_path(
    override_path: Option<&Path>,
    packaged: bool,
    resources_path: Option<&Path>,
    cwd: &Path,
) -> io::Result<PathBuf> {
    resolve_pty_host_path_with_source(override_path, packaged, resources_path, cwd)
        .map(|resolution| resolution.path)
}

/// Result of polling one host boundary event after applying it to terminal state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TerminalHostPoll {
    /// A protocol event was applied to the registry/grid composition.
    Host { effects: RuntimeEffects },
    /// A stdout line that did not parse as the host protocol.
    MalformedLine { line: String, error: String },
    /// One stderr line, preserved for diagnostics.
    Stderr(String),
    /// The host is gone; every live terminal was failed with exit code 1.
    Disconnected { effects: RuntimeEffects },
}

/// Low-level live owner coupling a `PtyHost` process to the pure terminal
/// runtime. It deliberately leaves throttled persistence, renderer delivery,
/// readiness probes and async waiters to the service layer above it.
pub struct TerminalHostRuntime {
    host: PtyHost,
    runtime: TerminalRuntime,
    fallback_cwd: String,
    agent_env: OrderedEnv,
}

impl TerminalHostRuntime {
    pub fn new(host: PtyHost, fallback_cwd: impl Into<String>, agent_env: OrderedEnv) -> Self {
        Self {
            host,
            runtime: TerminalRuntime::default(),
            fallback_cwd: fallback_cwd.into(),
            agent_env,
        }
    }

    pub fn runtime(&self) -> &TerminalRuntime {
        &self.runtime
    }

    pub fn into_host(self) -> PtyHost {
        self.host
    }

    /// Registers a terminal, then writes the spawn command in the same order as
    /// `terminal-service.ts`. Registry effects are returned so the service layer
    /// can emit `terminal.created` and managed-process invalidation.
    pub fn spawn_terminal(
        &mut self,
        id: &str,
        input: &TerminalSpawnInput,
    ) -> io::Result<(modus_terminal_core::contracts::TerminalInfo, Effects)> {
        let info = terminal_info_for_spawn(id, input, &now_rfc3339());
        let effects = self.runtime.insert(info.clone());
        let command = spawn_host_command(id, input, &self.fallback_cwd, self.agent_env.clone());
        self.host.send(&command)?;
        Ok((info, effects))
    }

    pub fn write(&mut self, id: &str, data: &str) -> io::Result<bool> {
        if !self.runtime.accepts_input(id) {
            return Ok(false);
        }
        self.host.send(&HostCommand::Write {
            id: id.to_string(),
            data: data.to_string(),
        })?;
        Ok(true)
    }

    pub fn resize(&mut self, id: &str, cols: u32, rows: u32) -> io::Result<bool> {
        if !self.runtime.resize(id, cols, rows) {
            return Ok(false);
        }
        self.host.send(&HostCommand::Resize {
            id: id.to_string(),
            cols,
            rows,
        })?;
        Ok(true)
    }

    pub fn kill(&mut self, id: &str) -> io::Result<bool> {
        if !self.runtime.should_kill(id) {
            return Ok(false);
        }
        self.host.send(&HostCommand::Kill { id: id.to_string() })?;
        Ok(true)
    }

    /// Forget a terminal. As in TypeScript, a running process is signalled
    /// before the record/grid snapshot is removed from local state.
    pub fn remove(&mut self, id: &str) -> io::Result<Option<TerminalRemoval>> {
        if self.runtime.should_kill(id) {
            self.host.send(&HostCommand::Kill { id: id.to_string() })?;
        }
        Ok(self.runtime.remove(id))
    }

    /// Applies one host-boundary event to the owned runtime state.
    pub fn poll(&mut self, timeout: Duration) -> Result<TerminalHostPoll, RecvTimeoutError> {
        match self.host.recv_timeout(timeout)? {
            PtyHostEvent::Event(event) => Ok(TerminalHostPoll::Host {
                effects: self.runtime.apply_host_event(event, &now_rfc3339()),
            }),
            PtyHostEvent::MalformedLine { line, error } => {
                Ok(TerminalHostPoll::MalformedLine { line, error })
            }
            PtyHostEvent::Stderr(line) => Ok(TerminalHostPoll::Stderr(line)),
            PtyHostEvent::StdoutClosed => Ok(TerminalHostPoll::Disconnected {
                effects: self.runtime.host_exited(&now_rfc3339()),
            }),
        }
    }
}

pub(crate) fn now_rfc3339() -> String {
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0);
    chrono::DateTime::<chrono::Utc>::from_timestamp_millis(millis)
        .map(|time| time.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
        .unwrap_or_default()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use modus_terminal_core::contracts::TerminalOrigin;
    use modus_terminal_core::host_protocol::TerminalSpawnInput;
    use modus_terminal_core::host_protocol::{OrderedEnv, spawn_host_command};
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_SCRIPT: AtomicU64 = AtomicU64::new(0);

    fn fake_host() -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!(
            "modus-fake-pty-host-{}-{}.sh",
            std::process::id(),
            NEXT_SCRIPT.fetch_add(1, Ordering::Relaxed)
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

    fn recv(host: &PtyHost) -> PtyHostEvent {
        host.recv_timeout(Duration::from_secs(2)).unwrap()
    }

    #[test]
    fn spawn_recovers_from_transient_executable_file_busy() {
        let path = std::env::temp_dir().join(format!(
            "modus-etxtbsy-retry-{}-{}.sh",
            std::process::id(),
            NEXT_SCRIPT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::write(&path, "#!/bin/sh\nprintf 'ready\\n'\n").unwrap();
        let mut permissions = fs::metadata(&path).unwrap().permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&path, permissions).unwrap();

        // Holding the file open for writing is exactly what makes the kernel
        // answer exec(2) with ETXTBSY; the retry must ride through it once the
        // writer closes.
        let write_held = fs::OpenOptions::new().append(true).open(&path).unwrap();
        let spawn_path = path.clone();
        let spawned = thread::spawn(move || {
            let mut command = Command::new(spawn_path);
            spawn_child_with_transient_retry(&mut command)
        });
        thread::sleep(Duration::from_millis(150));
        drop(write_held);

        let mut child = spawned
            .join()
            .expect("spawn thread panicked")
            .expect("spawn must succeed once the transient writer closes");
        let status = child.wait().unwrap();
        assert!(status.success());
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn round_trips_commands_and_shutdown() {
        let host = PtyHost::spawn(fake_host()).unwrap();
        let input = TerminalSpawnInput {
            workspace_id: "w".into(),
            cwd: "/".into(),
            shell: "/bin/sh".into(),
            cols: 80,
            rows: 24,
            origin: TerminalOrigin::User,
            command: None,
            title: None,
            session_id: None,
            run_id: None,
            args: None,
        };
        host.send(&spawn_host_command("t", &input, "/", OrderedEnv::default()))
            .unwrap();
        assert_eq!(
            recv(&host),
            PtyHostEvent::Event(HostEvent::Spawned {
                id: "t".into(),
                pid: Some(123)
            })
        );
        host.send(&HostCommand::Write {
            id: "t".into(),
            data: "x".into(),
        })
        .unwrap();
        assert_eq!(
            recv(&host),
            PtyHostEvent::Event(HostEvent::Data {
                id: "t".into(),
                data: "ok".into()
            })
        );
        host.shutdown(Duration::from_secs(2)).unwrap();
    }

    #[test]
    fn host_runtime_applies_spawn_data_and_exit_to_owned_state() {
        let host = PtyHost::spawn(fake_host()).unwrap();
        let mut host_runtime = TerminalHostRuntime::new(host, "/", OrderedEnv::default());
        let input = TerminalSpawnInput {
            workspace_id: "w".into(),
            cwd: "/".into(),
            shell: "/bin/sh".into(),
            cols: 80,
            rows: 24,
            origin: TerminalOrigin::User,
            command: None,
            title: None,
            session_id: None,
            run_id: None,
            args: None,
        };
        let (info, effects) = host_runtime.spawn_terminal("t", &input).unwrap();
        assert_eq!(info.id, "t");
        assert_eq!(effects.events.len(), 1);

        let TerminalHostPoll::Host { effects } = host_runtime.poll(Duration::from_secs(2)).unwrap()
        else {
            panic!("expected spawned host event");
        };
        assert!(effects.registry.events.is_empty());
        assert_eq!(host_runtime.runtime().list()[0].pid, Some(123));

        assert!(host_runtime.write("t", "x").unwrap());
        let TerminalHostPoll::Host { effects } = host_runtime.poll(Duration::from_secs(2)).unwrap()
        else {
            panic!("expected data host event");
        };
        assert_eq!(effects.registry.data_changed, vec!["t"]);
        assert_eq!(host_runtime.runtime().render("t").as_deref(), Some("ok"));

        assert!(host_runtime.kill("t").unwrap());
        let TerminalHostPoll::Host { effects } = host_runtime.poll(Duration::from_secs(2)).unwrap()
        else {
            panic!("expected exit host event");
        };
        assert_eq!(effects.registry.exited, vec!["t"]);
        assert_eq!(host_runtime.runtime().list()[0].exit_code, Some(7));
        host_runtime
            .into_host()
            .shutdown(Duration::from_secs(2))
            .unwrap();
    }

    #[test]
    fn resolves_pty_host_with_typescript_precedence() {
        let root = std::env::temp_dir().join(format!("modus-pty-path-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let cwd = root.join("cwd");
        let debug = cwd.join("target").join("debug");
        fs::create_dir_all(&debug).unwrap();
        let binary = debug.join(pty_host_executable_name());
        fs::write(&binary, "").unwrap();

        assert_eq!(
            resolve_pty_host_path(None, false, None, &cwd).unwrap(),
            binary
        );
        assert_eq!(
            resolve_pty_host_path_with_source(None, false, None, &cwd)
                .unwrap()
                .source,
            PtyHostResolutionSource::CwdDebug
        );

        let resources = root.join("resources");
        fs::create_dir_all(resources.join("bin")).unwrap();
        let packaged_binary = resources.join("bin").join(pty_host_executable_name());
        fs::write(&packaged_binary, "").unwrap();
        assert_eq!(
            resolve_pty_host_path_with_source(None, true, Some(&resources), &cwd)
                .unwrap()
                .source,
            PtyHostResolutionSource::PackagedResource
        );

        let override_binary = root.join("override-host");
        fs::write(&override_binary, "").unwrap();
        assert_eq!(
            resolve_pty_host_path_with_source(Some(&override_binary), true, Some(&resources), &cwd)
                .unwrap()
                .source,
            PtyHostResolutionSource::Override
        );
        assert!(resolve_pty_host_path(None, false, None, &root.join("missing")).is_err());
        let _ = fs::remove_dir_all(&root);
    }
}
