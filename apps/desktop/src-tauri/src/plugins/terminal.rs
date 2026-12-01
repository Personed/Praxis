use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider,
  PluginManifest, PluginPermissions, PluginRequirements, TrustLevel,
};
use modus_terminal_core::contracts::TerminalInfo;
use modus_terminal_core::shadow::{TerminalShadow, parse_sidecar_terminal_event};
use rusqlite::OptionalExtension;
use serde_json::Value;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::thread;
use std::time::Duration;
use tungstenite::Message;

pub const TERMINAL_PLUGIN_ID: &str = "@modus/terminal";
pub const CAPABILITY_CREATE: &str = "terminal.create";
pub const CAPABILITY_WRITE: &str = "terminal.write";
pub const CAPABILITY_RESIZE: &str = "terminal.resize";
pub const CAPABILITY_KILL: &str = "terminal.kill";
pub const CAPABILITY_REMOVE: &str = "terminal.remove";
pub const CAPABILITY_LIST: &str = "terminal.list";

const CAPABILITIES: [&str; 6] = [
  CAPABILITY_CREATE,
  CAPABILITY_WRITE,
  CAPABILITY_RESIZE,
  CAPABILITY_KILL,
  CAPABILITY_REMOVE,
  CAPABILITY_LIST,
];

const CREATE_CHANNEL: &str = "terminal:create";
const WRITE_CHANNEL: &str = "terminal:write";
const RESIZE_CHANNEL: &str = "terminal:resize";
const KILL_CHANNEL: &str = "terminal:kill";
const REMOVE_CHANNEL: &str = "terminal:remove";
const LIST_CHANNEL: &str = "terminal:list";

/// Creates the scrollback table using the exact shape owned today by the
/// TypeScript database migration. Kept separate so the Rust terminal owner can
/// activate persistence without changing existing databases.
#[allow(dead_code)]
pub(crate) fn ensure_terminal_output_schema(
  connection: &rusqlite::Connection,
) -> rusqlite::Result<()> {
  connection.execute_batch(
    "create table if not exists terminal_outputs (
      terminal_id text primary key,
      workspace_id text not null,
      cwd text not null,
      output text not null,
      updated_at text not null
    );",
  )
}

/// Exact upsert performed by `persistTerminalOutput`: workspace/cwd identify
/// the original terminal row, while conflict resolution updates only the
/// rendered output and timestamp.
#[allow(dead_code)]
pub(crate) fn upsert_terminal_output_in(
  connection: &rusqlite::Connection,
  info: &TerminalInfo,
  output: &str,
  updated_at: &str,
) -> rusqlite::Result<usize> {
  connection.execute(
    "insert into terminal_outputs (terminal_id, workspace_id, cwd, output, updated_at)
     values (?, ?, ?, ?, ?)
     on conflict(terminal_id) do update set
       output = excluded.output,
       updated_at = excluded.updated_at",
    rusqlite::params![info.id, info.workspace_id, info.cwd, output, updated_at],
  )
}

/// Fallback read used by `getTerminalOutput` when no live terminal exists.
#[allow(dead_code)]
pub(crate) fn terminal_output_in(
  connection: &rusqlite::Connection,
  terminal_id: &str,
) -> rusqlite::Result<Option<String>> {
  connection
    .query_row(
      "select output from terminal_outputs where terminal_id = ?",
      rusqlite::params![terminal_id],
      |row| row.get(0),
    )
    .optional()
}

struct SidecarTerminalCapability {
  channel: &'static str,
  forwards_input: bool,
}

impl CapabilityImplementation for SidecarTerminalCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      let channel = self.channel;
      let forwards_input = self.forwards_input;
      let response = crate::plugins::sidecar_rpc::enqueue_ordered(
        channel,
        if forwards_input {
          vec![context.clone()]
        } else {
          Vec::new()
        },
      )?;
      let result = crate::plugins::sidecar_rpc::run_blocking(move || response.wait()).await?;
      apply_command_shadow(channel, &context);
      Ok(result)
    })
  }
}

static TERMINAL_SHADOW: OnceLock<Mutex<TerminalShadow>> = OnceLock::new();
static TERMINAL_SHADOW_WORKER: OnceLock<()> = OnceLock::new();

fn shadow_lock() -> MutexGuard<'static, TerminalShadow> {
  TERMINAL_SHADOW
    .get_or_init(|| Mutex::new(TerminalShadow::default()))
    .lock()
    .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Starts the sidecar terminal-event shadow exactly once. TypeScript remains
/// authoritative; this mirror exists so a later ownership cutover can compare
/// live state instead of trusting a cold rewrite.
pub fn start_shadow(port: u16, token: String) {
  TERMINAL_SHADOW_WORKER.get_or_init(|| {
    thread::spawn(move || shadow_worker(port, token));
  });
}

fn shadow_worker(port: u16, token: String) {
  loop {
    if let Ok(mut socket) =
      crate::plugins::sidecar_rpc::connect_event_socket(port, &token, &["terminal:event"])
    {
      loop {
        match socket.read() {
          Ok(Message::Text(text)) => {
            if let Some(event) = parse_sidecar_terminal_event(&text) {
              let millis = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|duration| duration.as_millis() as i64)
                .unwrap_or(0);
              let now = chrono::DateTime::<chrono::Utc>::from_timestamp_millis(millis)
                .map(|time| time.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
                .unwrap_or_default();
              shadow_lock().apply_event(event, &now);
            }
          }
          Ok(Message::Close(_)) | Err(_) => break,
          Ok(_) => {}
        }
      }
    }
    thread::sleep(Duration::from_millis(250));
  }
}

fn apply_command_shadow(channel: &str, context: &Value) {
  let mut shadow = shadow_lock();
  apply_command_shadow_to(&mut shadow, channel, context);
}

fn apply_command_shadow_to(shadow: &mut TerminalShadow, channel: &str, context: &Value) {
  match channel {
    RESIZE_CHANNEL => {
      let Some(id) = context.get("terminalId").and_then(Value::as_str) else {
        return;
      };
      let Some(cols) = context.get("cols").and_then(Value::as_u64) else {
        return;
      };
      let Some(rows) = context.get("rows").and_then(Value::as_u64) else {
        return;
      };
      if let (Ok(cols), Ok(rows)) = (u32::try_from(cols), u32::try_from(rows)) {
        shadow.resize(id, cols, rows);
      }
    }
    REMOVE_CHANNEL => {
      if let Some(id) = context.as_str() {
        shadow.remove(id);
      }
    }
    _ => {}
  }
}

fn sidecar_capability(
  channel: &'static str,
  forwards_input: bool,
) -> Arc<SidecarTerminalCapability> {
  Arc::new(SidecarTerminalCapability {
    channel,
    forwards_input,
  })
}

pub struct TerminalPlugin;

impl ModusPlugin for TerminalPlugin {
  fn manifest(&self) -> PluginManifest {
    PluginManifest {
      id: TERMINAL_PLUGIN_ID.to_string(),
      name: "Modus terminal".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Terminal IPC boundary for the live terminal service".to_string(),
      trust_level: TrustLevel::Core,
      provides: CAPABILITIES
        .iter()
        .map(|capability| modus_plugin_core::CapabilityProvision {
          capability: (*capability).to_string(),
          api_version: "1.0.0".to_string(),
          config: None,
        })
        .collect(),
      requires: PluginRequirements {
        modus: ">=0.2.0".to_string(),
        capabilities: Vec::new(),
        plugins: Vec::new(),
      },
      permissions: PluginPermissions::default(),
    }
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    [
      (CAPABILITY_CREATE, sidecar_capability(CREATE_CHANNEL, true)),
      (CAPABILITY_WRITE, sidecar_capability(WRITE_CHANNEL, true)),
      (CAPABILITY_RESIZE, sidecar_capability(RESIZE_CHANNEL, true)),
      (CAPABILITY_KILL, sidecar_capability(KILL_CHANNEL, true)),
      (CAPABILITY_REMOVE, sidecar_capability(REMOVE_CHANNEL, true)),
      (CAPABILITY_LIST, sidecar_capability(LIST_CHANNEL, false)),
    ]
    .into_iter()
    .map(|(capability, implementation)| PluginCapabilityProvider {
      capability_id: capability.to_string(),
      capability_api_version: "1.0.0".to_string(),
      implementation,
    })
    .collect()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn manifest_exposes_terminal_ipc_capabilities() {
    let manifest = TerminalPlugin.manifest();
    assert_eq!(manifest.id, TERMINAL_PLUGIN_ID);
    let provided: Vec<&str> = manifest
      .provides
      .iter()
      .map(|provision| provision.capability.as_str())
      .collect();
    assert_eq!(provided, CAPABILITIES);
    assert_eq!(TerminalPlugin.providers().len(), CAPABILITIES.len());
  }

  #[test]
  fn resize_and_remove_commands_update_the_shadow() {
    let mut shadow = TerminalShadow::default();
    let created = parse_sidecar_terminal_event(
      r#"{"type":"event","channel":"terminal:event","args":[{"type":"terminal.created","terminal":{"id":"t","workspaceId":"w","cwd":"/repo","shell":"/bin/zsh","cols":80,"rows":24,"status":"running","origin":"user","startedAt":"now"}}]}"#,
    )
    .unwrap();
    shadow.apply_event(created, "now");
    apply_command_shadow_to(
      &mut shadow,
      RESIZE_CHANNEL,
      &serde_json::json!({ "terminalId": "t", "cols": 100, "rows": 30 }),
    );
    let record = shadow.runtime().registry().get("t").unwrap();
    assert_eq!((record.info.cols, record.info.rows), (100, 30));
    apply_command_shadow_to(&mut shadow, REMOVE_CHANNEL, &serde_json::json!("t"));
    assert!(shadow.runtime().list().is_empty());
  }

  fn persisted_info(id: &str) -> TerminalInfo {
    TerminalInfo {
      id: id.into(),
      workspace_id: "w".into(),
      cwd: "/repo".into(),
      shell: "/bin/zsh".into(),
      cols: 80,
      rows: 24,
      status: modus_terminal_core::contracts::TerminalStatus::Exited,
      origin: modus_terminal_core::contracts::TerminalOrigin::Agent,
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
  fn terminal_output_store_preserves_typescript_upsert_and_fallback_read() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    ensure_terminal_output_schema(&connection).unwrap();
    assert_eq!(terminal_output_in(&connection, "t").unwrap(), None);

    upsert_terminal_output_in(&connection, &persisted_info("t"), "first", "one").unwrap();
    assert_eq!(
      terminal_output_in(&connection, "t").unwrap().as_deref(),
      Some("first")
    );

    upsert_terminal_output_in(&connection, &persisted_info("t"), "second", "two").unwrap();
    assert_eq!(
      terminal_output_in(&connection, "t").unwrap().as_deref(),
      Some("second")
    );
    let updated_at: String = connection
      .query_row(
        "select updated_at from terminal_outputs where terminal_id = 't'",
        [],
        |row| row.get(0),
      )
      .unwrap();
    assert_eq!(updated_at, "two");
  }
}
