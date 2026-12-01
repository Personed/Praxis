//! Runtime IO adapters for the Rust terminal service.
//!
//! `modus-terminal-core` intentionally stays pure; this crate owns the small
//! process boundary around the already-Rust `modus-pty-host` binary. The live
//! terminal service can therefore migrate without changing the newline-delimited
//! host protocol or mixing process plumbing into registry/grid state.

use modus_terminal_core::host_protocol::{HostCommand, HostEvent};
use std::io::{self, BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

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
        let mut child = command.spawn()?;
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

    /// Writes one command line and flushes it, matching `writeHost` semantics.
    pub fn send(&self, command: &HostCommand) -> io::Result<()> {
        let mut stdin = self
            .stdin
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        stdin.write_all(command.to_line().as_bytes())?;
        stdin.flush()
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
            "#!/bin/sh\nwhile IFS= read -r line; do\n  case \"$line\" in\n    *'\"type\":\"spawn\"'*) printf '%s\\n' '{\"type\":\"spawned\",\"id\":\"t\",\"pid\":123}' ;;\n    *'\"type\":\"write\"'*) printf '%s\\n' '{\"type\":\"data\",\"id\":\"t\",\"data\":\"ok\"}' ;;\n    *'\"type\":\"shutdown\"'*) exit 0 ;;\n  esac\ndone\n",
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
}
