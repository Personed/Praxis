//! Tauri-facing composition of the Rust terminal owner.
//!
//! This module is deliberately not started by `lib.rs` yet. It centralizes the
//! concrete adapters that the production cutover will need — PTY-host lookup,
//! SQLite output persistence, renderer event emission and the reverse-RPC
//! endpoint — while managed-process ownership remains an explicit callback
//! because that model is still sidecar-owned.

use modus_plugin_core::{PluginError, Result as PluginResult};
use modus_reverse_rpc::ReverseRpcServer;
use modus_terminal_core::command_policy::{Platform, agent_command_env};
use modus_terminal_core::host_protocol::OrderedEnv;
use modus_terminal_core::runtime::TerminalSnapshot;
use modus_terminal_runtime::{
  PtyHost, TerminalEffectCallbacks, TerminalEffectOwner, TerminalPersistenceReason,
  resolve_pty_host_path_with_source, start_terminal_reverse_rpc,
};
use rusqlite::Connection;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use tauri::{AppHandle, Emitter};

const TERMINAL_EVENT_CHANNEL: &str = "terminal:event";

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
  mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn now_iso() -> String {
  chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// Writes one latest-rendered snapshot with the exact upsert contract used by
/// `terminal-service.ts`; `updated_at` is produced at flush time, not when the
/// dirty output was first observed.
pub(crate) fn persist_terminal_snapshot(
  connection: &Connection,
  snapshot: &TerminalSnapshot,
) -> rusqlite::Result<usize> {
  crate::plugins::terminal::upsert_terminal_output_in(
    connection,
    &snapshot.info,
    &snapshot.rendered,
    &now_iso(),
  )
}


const PERSISTENCE_LOG_EVERY: u64 = 25;
static THROTTLE_SUCCESSES: AtomicU64 = AtomicU64::new(0);
static EXIT_SUCCESSES: AtomicU64 = AtomicU64::new(0);
static REMOVAL_SUCCESSES: AtomicU64 = AtomicU64::new(0);
static SHUTDOWN_SUCCESSES: AtomicU64 = AtomicU64::new(0);

fn persistence_success_counter(reason: TerminalPersistenceReason) -> &'static AtomicU64 {
  match reason {
    TerminalPersistenceReason::Throttle => &THROTTLE_SUCCESSES,
    TerminalPersistenceReason::Exit => &EXIT_SUCCESSES,
    TerminalPersistenceReason::Removal => &REMOVAL_SUCCESSES,
    TerminalPersistenceReason::Shutdown => &SHUTDOWN_SUCCESSES,
  }
}

fn persistence_error_kind(error: &rusqlite::Error) -> String {
  error
    .sqlite_error_code()
    .map(|code| format!("{code:?}"))
    .unwrap_or_else(|| "sqlite".to_string())
}

/// Persists first, then reports the actual outcome. The log deliberately carries
/// only bounded reason/result/count/error-kind metadata.
fn persist_terminal_snapshot_with_rollout_log(
  connection: &Connection,
  snapshot: &TerminalSnapshot,
  reason: TerminalPersistenceReason,
) -> rusqlite::Result<usize> {
  match persist_terminal_snapshot(connection, snapshot) {
    Ok(rows) => {
      let count = persistence_success_counter(reason).fetch_add(1, Ordering::Relaxed) + 1;
      if count == 1 || count % PERSISTENCE_LOG_EVERY == 0 {
        log::info!(
          "[terminal-rollout] persistence flush reason={} result=success count={count}",
          reason.as_str()
        );
      }
      Ok(rows)
    }
    Err(error) => {
      let kind = persistence_error_kind(&error);
      log::error!(
        "[terminal-rollout] persistence flush reason={} result=error kind={kind}",
        reason.as_str()
      );
      Err(error)
    }
  }
}

/// Started owner plus the reverse endpoint Node will use after cutover.
#[allow(dead_code)]
pub(crate) struct TerminalOwnerRuntime {
  owner: Arc<TerminalEffectOwner>,
  reverse_server: ReverseRpcServer,
  reverse_token: String,
}

#[allow(dead_code)]
impl TerminalOwnerRuntime {
  pub(crate) fn owner(&self) -> &TerminalEffectOwner {
    &self.owner
  }

  pub(crate) fn owner_arc(&self) -> Arc<TerminalEffectOwner> {
    Arc::clone(&self.owner)
  }

  pub(crate) fn reverse_port(&self) -> u16 {
    self.reverse_server.addr().port()
  }

  pub(crate) fn reverse_token(&self) -> &str {
    &self.reverse_token
  }

  /// Stop reverse admission first so no new agent operation can arrive while
  /// terminal output is being flushed and the PTY host is shutting down.
  pub(crate) fn shutdown(self) {
    self.reverse_server.shutdown();
    self.owner.shutdown();
  }
}

#[derive(Default)]
struct PtyHostRolloutLog {
  activations: AtomicU64,
  resolution_successes: AtomicU64,
  resolution_errors: AtomicU64,
  spawn_successes: AtomicU64,
  spawn_errors: AtomicU64,
}

static PTY_HOST_ROLLOUT_LOG: PtyHostRolloutLog = PtyHostRolloutLog {
  activations: AtomicU64::new(0),
  resolution_successes: AtomicU64::new(0),
  resolution_errors: AtomicU64::new(0),
  spawn_successes: AtomicU64::new(0),
  spawn_errors: AtomicU64::new(0),
};

impl PtyHostRolloutLog {
  fn activation(&self, packaged: bool) {
    let count = self.activations.fetch_add(1, Ordering::Relaxed) + 1;
    log::info!(
      "[terminal-rollout] pty-host activation platform={} packaged={packaged} count={count}",
      std::env::consts::OS
    );
  }

  fn resolution_success(
    &self,
    source: modus_terminal_runtime::PtyHostResolutionSource,
    packaged: bool,
  ) {
    let count = self.resolution_successes.fetch_add(1, Ordering::Relaxed) + 1;
    log::info!(
      "[terminal-rollout] pty-host resolution result=success source={} platform={} packaged={packaged} count={count}",
      source.as_str(),
      std::env::consts::OS
    );
  }

  fn resolution_error(&self, error: &std::io::Error, packaged: bool) {
    let count = self.resolution_errors.fetch_add(1, Ordering::Relaxed) + 1;
    log::warn!(
      "[terminal-rollout] pty-host resolution result=error kind={:?} platform={} packaged={packaged} count={count}",
      error.kind(),
      std::env::consts::OS
    );
  }

  fn spawn_success(
    &self,
    source: modus_terminal_runtime::PtyHostResolutionSource,
    packaged: bool,
  ) {
    let count = self.spawn_successes.fetch_add(1, Ordering::Relaxed) + 1;
    log::info!(
      "[terminal-rollout] pty-host spawn result=success source={} platform={} packaged={packaged} count={count}",
      source.as_str(),
      std::env::consts::OS
    );
  }

  fn spawn_error(
    &self,
    source: modus_terminal_runtime::PtyHostResolutionSource,
    error: &std::io::Error,
    packaged: bool,
  ) {
    let count = self.spawn_errors.fetch_add(1, Ordering::Relaxed) + 1;
    log::warn!(
      "[terminal-rollout] pty-host spawn result=error source={} kind={:?} platform={} packaged={packaged} count={count}",
      source.as_str(),
      error.kind(),
      std::env::consts::OS
    );
  }
}

fn resolve_and_spawn_pty_host(
  override_path: Option<PathBuf>,
  packaged: bool,
  resources_path: Option<PathBuf>,
  host_search_cwd: PathBuf,
  rollout_log: &PtyHostRolloutLog,
) -> std::io::Result<PtyHost> {
  rollout_log.activation(packaged);
  let resolution = match resolve_pty_host_path_with_source(
    override_path.as_deref(),
    packaged,
    resources_path.as_deref(),
    &host_search_cwd,
  ) {
    Ok(resolution) => {
      rollout_log.resolution_success(resolution.source, packaged);
      resolution
    }
    Err(error) => {
      rollout_log.resolution_error(&error, packaged);
      return Err(error);
    }
  };
  match PtyHost::spawn(&resolution.path) {
    Ok(host) => {
      rollout_log.spawn_success(resolution.source, packaged);
      Ok(host)
    }
    Err(error) => {
      rollout_log.spawn_error(resolution.source, &error, packaged);
      Err(error)
    }
  }
}

fn pty_host_factory(
  override_path: Option<PathBuf>,
  packaged: bool,
  resources_path: Option<PathBuf>,
  host_search_cwd: PathBuf,
) -> impl Fn() -> std::io::Result<PtyHost> + Send + Sync + 'static {
  move || {
    resolve_and_spawn_pty_host(
      override_path.clone(),
      packaged,
      resources_path.clone(),
      host_search_cwd.clone(),
      &PTY_HOST_ROLLOUT_LOG,
    )
  }
}

/// Starts the unrouted production-shaped owner. `publish_managed_process_change`
/// remains injected because the synchronous managed-process facade has not yet
/// been migrated; starting this function before that boundary is solved would
/// otherwise silently drop composer/process invalidations.
#[allow(dead_code)]
pub(crate) fn start_terminal_owner(
  app: AppHandle,
  resources_path: Option<PathBuf>,
  packaged: bool,
  host_search_cwd: PathBuf,
  fallback_cwd: String,
  publish_managed_process_change: impl Fn() + Send + Sync + 'static,
) -> PluginResult<TerminalOwnerRuntime> {
  let override_path = std::env::var_os("MODUS_PTY_HOST_PATH").map(PathBuf::from);
  let host_factory = pty_host_factory(override_path, packaged, resources_path, host_search_cwd);

  let connection = crate::plugins::sqlite::connect()?;
  crate::plugins::terminal::ensure_terminal_output_schema(&connection)
    .map_err(|error| PluginError::execution(format!("could not initialize terminal output store: {error}")))?;
  let connection = Arc::new(Mutex::new(connection));

  let emit_app = app.clone();
  let callbacks = TerminalEffectCallbacks::new(
    {
      let connection = Arc::clone(&connection);
      move |snapshot, reason| {
        let _ = persist_terminal_snapshot_with_rollout_log(&lock(&connection), snapshot, reason);
      }
    },
    move |event| {
      let _ = emit_app.emit(TERMINAL_EVENT_CHANNEL, event);
    },
    |_terminal_id| {
      // Rust grids are owned memory and disappear with the runtime record; unlike
      // xterm.js there is no external canvas/parser object to dispose here.
    },
    publish_managed_process_change,
  );

  let platform = if cfg!(windows) {
    Platform::Windows
  } else {
    Platform::Other
  };
  let owner = Arc::new(TerminalEffectOwner::start_lazy(
    host_factory,
    fallback_cwd,
    OrderedEnv(agent_command_env(platform)),
    callbacks,
  ));
  let reverse_token = crate::plugins::uuid::random_uuid();
  let reverse_server = start_terminal_reverse_rpc(owner.service_arc(), reverse_token.clone())
    .map_err(|error| PluginError::execution(format!("could not start terminal reverse RPC: {error}")))?;
  Ok(TerminalOwnerRuntime {
    owner,
    reverse_server,
    reverse_token,
  })
}

#[cfg(test)]
mod tests {
  use super::*;
  use modus_terminal_core::contracts::{TerminalInfo, TerminalOrigin, TerminalStatus};

  fn info() -> TerminalInfo {
    TerminalInfo {
      id: "t".into(),
      workspace_id: "w".into(),
      cwd: "/repo".into(),
      shell: "/bin/zsh".into(),
      cols: 80,
      rows: 24,
      status: TerminalStatus::Running,
      origin: TerminalOrigin::Agent,
      started_at: "start".into(),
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
  fn pty_host_factory_defers_missing_host_lookup_until_first_live_use() {
    let missing = std::env::temp_dir().join(format!(
      "modus-missing-pty-host-{}",
      std::process::id()
    ));
    let factory = pty_host_factory(None, false, None, missing);
    let error = match factory() {
      Ok(_) => panic!("missing host unexpectedly spawned"),
      Err(error) => error,
    };
    assert_eq!(error.kind(), std::io::ErrorKind::NotFound);
  }

  #[test]
  fn persist_snapshot_uses_exact_store_shape_and_iso_millis_timestamp() {
    let connection = Connection::open_in_memory().unwrap();
    crate::plugins::terminal::ensure_terminal_output_schema(&connection).unwrap();
    persist_terminal_snapshot(
      &connection,
      &TerminalSnapshot {
        id: "t".into(),
        info: info(),
        rendered: "output".into(),
      },
    )
    .unwrap();
    let row: (String, String, String, String) = connection
      .query_row(
        "select workspace_id, cwd, output, updated_at from terminal_outputs where terminal_id = 't'",
        [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
      )
      .unwrap();
    assert_eq!(row.0, "w");
    assert_eq!(row.1, "/repo");
    assert_eq!(row.2, "output");
    assert_eq!(row.3.len(), 24);
    assert!(row.3.ends_with('Z'));
  }

  #[test]
  fn persistence_success_is_counted_only_after_sqlite_ok() {
    let connection = Connection::open_in_memory().unwrap();
    crate::plugins::terminal::ensure_terminal_output_schema(&connection).unwrap();
    let before = EXIT_SUCCESSES.load(Ordering::Relaxed);
    persist_terminal_snapshot_with_rollout_log(
      &connection,
      &TerminalSnapshot {
        id: "t".into(),
        info: info(),
        rendered: "output".into(),
      },
      TerminalPersistenceReason::Exit,
    )
    .unwrap();
    assert_eq!(EXIT_SUCCESSES.load(Ordering::Relaxed), before + 1);
  }

  #[test]
  fn pty_host_resolution_error_does_not_count_spawn_attempt() {
    let missing = std::env::temp_dir().join(format!(
      "modus-missing-pty-cwd-{}",
      std::process::id()
    ));
    let rollout_log = PtyHostRolloutLog::default();
    let result = resolve_and_spawn_pty_host(None, true, None, missing, &rollout_log);

    assert!(result.is_err());
    assert_eq!(rollout_log.activations.load(Ordering::Relaxed), 1);
    assert_eq!(rollout_log.resolution_errors.load(Ordering::Relaxed), 1);
    assert_eq!(rollout_log.resolution_successes.load(Ordering::Relaxed), 0);
    assert_eq!(rollout_log.spawn_errors.load(Ordering::Relaxed), 0);
    assert_eq!(rollout_log.spawn_successes.load(Ordering::Relaxed), 0);
  }

  #[test]
  fn pty_host_spawn_error_is_reported_after_successful_resolution() {
    let binary = std::env::temp_dir().join(format!(
      "modus-empty-pty-host-{}.exe",
      std::process::id()
    ));
    std::fs::write(&binary, "").unwrap();
    let rollout_log = PtyHostRolloutLog::default();
    let result = resolve_and_spawn_pty_host(
      Some(binary.clone()),
      true,
      None,
      std::env::temp_dir(),
      &rollout_log,
    );
    let _ = std::fs::remove_file(&binary);

    assert!(result.is_err());
    assert_eq!(rollout_log.activations.load(Ordering::Relaxed), 1);
    assert_eq!(rollout_log.resolution_successes.load(Ordering::Relaxed), 1);
    assert_eq!(rollout_log.spawn_errors.load(Ordering::Relaxed), 1);
    assert_eq!(rollout_log.spawn_successes.load(Ordering::Relaxed), 0);
  }


  #[cfg(unix)]
  #[test]
  fn pty_host_spawn_success_is_counted_after_real_spawn() {
    use std::os::unix::fs::PermissionsExt;

    let binary = std::env::temp_dir().join(format!(
      "modus-exit-pty-host-{}.sh",
      std::process::id()
    ));
    std::fs::write(&binary, "#!/bin/sh\nexit 0\n").unwrap();
    let mut permissions = std::fs::metadata(&binary).unwrap().permissions();
    permissions.set_mode(0o755);
    std::fs::set_permissions(&binary, permissions).unwrap();
    let rollout_log = PtyHostRolloutLog::default();
    let result = resolve_and_spawn_pty_host(
      Some(binary.clone()),
      true,
      None,
      std::env::temp_dir(),
      &rollout_log,
    );
    let _ = std::fs::remove_file(&binary);

    assert!(result.is_ok());
    assert_eq!(rollout_log.resolution_successes.load(Ordering::Relaxed), 1);
    assert_eq!(rollout_log.spawn_successes.load(Ordering::Relaxed), 1);
    assert_eq!(rollout_log.spawn_errors.load(Ordering::Relaxed), 0);
  }

  #[test]
  fn persistence_sqlite_error_is_not_counted_as_success() {
    let connection = Connection::open_in_memory().unwrap();
    let before = THROTTLE_SUCCESSES.load(Ordering::Relaxed);
    let result = persist_terminal_snapshot_with_rollout_log(
      &connection,
      &TerminalSnapshot {
        id: "t".into(),
        info: info(),
        rendered: "output".into(),
      },
      TerminalPersistenceReason::Throttle,
    );
    assert!(result.is_err());
    assert_eq!(THROTTLE_SUCCESSES.load(Ordering::Relaxed), before);
  }
}
