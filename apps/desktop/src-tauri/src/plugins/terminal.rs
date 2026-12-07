use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider,
  PluginError, PluginManifest, PluginPermissions, PluginRequirements, TrustLevel,
};
use modus_terminal_core::contracts::TerminalInfo;
use modus_terminal_core::shadow::{TerminalShadow, parse_sidecar_terminal_event};
use modus_terminal_runtime::{TerminalCreateInput, TerminalCreateOutcome};
use rusqlite::OptionalExtension;
use serde_json::Value;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::thread;
use std::time::Duration;
use tungstenite::Message;

use super::workspace_selection::workspace_selections;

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

struct RustTerminalCapability {
  channel: &'static str,
  owner: Arc<modus_terminal_runtime::TerminalEffectOwner>,
}

fn invalid_input(channel: &str) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for {channel}"))
}

fn non_empty(value: Option<&Value>, channel: &str) -> modus_plugin_core::Result<String> {
  let Some(text) = value.and_then(Value::as_str).map(str::trim) else {
    return Err(invalid_input(channel));
  };
  if text.is_empty() {
    return Err(invalid_input(channel));
  }
  Ok(text.to_string())
}

fn optional_dimension(
  object: &serde_json::Map<String, Value>,
  key: &str,
  min: u32,
  max: u32,
  channel: &str,
) -> modus_plugin_core::Result<Option<u32>> {
  let Some(value) = object.get(key) else {
    return Ok(None);
  };
  let Some(number) = value.as_u64() else {
    return Err(invalid_input(channel));
  };
  let Ok(number) = u32::try_from(number) else {
    return Err(invalid_input(channel));
  };
  if number < min || number > max {
    return Err(invalid_input(channel));
  }
  Ok(Some(number))
}

fn create_input(context: &Value) -> modus_plugin_core::Result<TerminalCreateInput> {
  let Some(object) = context.as_object() else {
    return Err(invalid_input(CREATE_CHANNEL));
  };
  let workspace_id = non_empty(object.get("workspaceId"), CREATE_CHANNEL)?;
  let cwd = match object.get("cwd") {
    Some(value) => Some(non_empty(Some(value), CREATE_CHANNEL)?),
    None => None,
  };
  let cols = optional_dimension(object, "cols", 20, 500, CREATE_CHANNEL)?;
  let rows = optional_dimension(object, "rows", 5, 200, CREATE_CHANNEL)?;
  Ok(TerminalCreateInput {
    workspace_id,
    cwd,
    cols,
    rows,
    session_id: None,
  })
}

/// Builds the window-scoped capability context for terminal operations. The
/// label must come from main-owned state (`window.label()` at the Tauri
/// command boundary) — never from renderer input; a renderer-supplied
/// `windowLabel` key is always overwritten.
pub(crate) fn terminal_window_context_for_label(window_label: &str, input: Value) -> Value {
  match input {
    Value::Object(mut object) => {
      object.insert("windowLabel".to_string(), Value::String(window_label.to_string()));
      Value::Object(object)
    }
    terminal_id => serde_json::json!({ "terminalId": terminal_id, "windowLabel": window_label }),
  }
}

/// SEC-05 closure of the Rust-owner path: when the capability context carries
/// a `windowLabel` (injected by the Tauri command from `window.label()` —
/// main-owned, never renderer input), the terminal's workspace must match the
/// window's selected workspace. Contexts without a window label are internal
/// callers (the sidecar reverse-RPC agent-tool path, already guarded upstream
/// by session/workspace ownership), so they keep their prior behavior.
/// Unknown terminal ids fall through to the service unchanged; windows without
/// a workspace selection fail closed.
fn enforce_window_workspace(
  channel: &str,
  owner: &modus_terminal_runtime::TerminalEffectOwner,
  terminal_id: &str,
  window_label: Option<&str>,
) -> modus_plugin_core::Result<()> {
  let Some(window_label) = window_label else {
    return Ok(());
  };
  let terminals = owner.service().list();
  let Some(terminal) = terminals.iter().find(|terminal| terminal.id == terminal_id) else {
    return Ok(());
  };
  let selection = workspace_selections().get(window_label);
  match selection {
    Some(workspace_id) if workspace_id == terminal.workspace_id => Ok(()),
    _ => Err(PluginError::execution(format!(
      "Terminal {terminal_id} belongs to another workspace; {channel} from this window is not allowed."
    ))),
  }
}

/// Reads the terminal id from either the legacy plain-string context (internal
/// callers) or the window-scoped object the Tauri commands build.
fn terminal_id_of<'a>(context: &'a Value, channel: &str) -> modus_plugin_core::Result<(String, Option<&'a str>)> {
  match context {
    Value::String(_) => Ok((non_empty(Some(context), channel)?, None)),
    Value::Object(object) => {
      let terminal_id = non_empty(object.get("terminalId"), channel)?;
      let window_label = object.get("windowLabel").and_then(Value::as_str);
      Ok((terminal_id, window_label))
    }
    _ => Err(invalid_input(channel)),
  }
}

fn execute_rust_terminal(
  channel: &'static str,
  owner: Arc<modus_terminal_runtime::TerminalEffectOwner>,
  context: Value,
) -> modus_plugin_core::Result<Value> {
  match channel {
    CREATE_CHANNEL => {
      // SEC-05 write path: creation is the origin of every later terminal
      // operation. When the capability context carries a main-owned
      // `windowLabel` (injected at the Tauri boundary, never renderer input),
      // the requested workspace must be exactly the window's selected
      // workspace; a window without a selection fails closed. Contexts
      // without a window label are internal callers and keep prior behavior.
      let window_label = context
        .as_object()
        .and_then(|object| object.get("windowLabel"))
        .and_then(Value::as_str);
      let input = create_input(&context)?;
      if let Some(window_label) = window_label {
        let selection = workspace_selections().get(window_label);
        match selection {
          Some(workspace_id) if workspace_id == input.workspace_id => {}
          _ => {
            return Err(PluginError::execution(format!(
              "Terminal creation targets workspace {}, which is not this window's selected workspace; {CREATE_CHANNEL} from this window is not allowed.",
              input.workspace_id
            )));
          }
        }
      }
      let outcome = owner.service().create_terminal(&input).map_err(|error| {
        PluginError::execution(error.to_string())
      })?;
      let info = match outcome {
        TerminalCreateOutcome::Reused(info) | TerminalCreateOutcome::Spawned(info, _) => info,
      };
      serde_json::to_value(info).map_err(|error| PluginError::execution(error.to_string()))
    }
    WRITE_CHANNEL => {
      let Some(object) = context.as_object() else {
        return Err(invalid_input(channel));
      };
      let terminal_id = non_empty(object.get("terminalId"), channel)?;
      let Some(data) = object.get("data").and_then(Value::as_str) else {
        return Err(invalid_input(channel));
      };
      let window_label = object.get("windowLabel").and_then(Value::as_str);
      enforce_window_workspace(channel, &owner, &terminal_id, window_label)?;
      owner.service().write(&terminal_id, data).map_err(|error| {
        PluginError::execution(error.to_string())
      })?;
      Ok(Value::Null)
    }
    RESIZE_CHANNEL => {
      let Some(object) = context.as_object() else {
        return Err(invalid_input(channel));
      };
      let terminal_id = non_empty(object.get("terminalId"), channel)?;
      let cols = optional_dimension(object, "cols", 20, 500, channel)?.ok_or_else(|| invalid_input(channel))?;
      let rows = optional_dimension(object, "rows", 5, 200, channel)?.ok_or_else(|| invalid_input(channel))?;
      let window_label = object.get("windowLabel").and_then(Value::as_str);
      enforce_window_workspace(channel, &owner, &terminal_id, window_label)?;
      owner.service().resize(&terminal_id, cols, rows).map_err(|error| {
        PluginError::execution(error.to_string())
      })?;
      Ok(Value::Null)
    }
    KILL_CHANNEL => {
      let (terminal_id, window_label) = terminal_id_of(&context, channel)?;
      enforce_window_workspace(channel, &owner, &terminal_id, window_label)?;
      owner.service().kill(&terminal_id).map_err(|error| {
        PluginError::execution(error.to_string())
      })?;
      Ok(Value::Null)
    }
    REMOVE_CHANNEL => {
      let (terminal_id, window_label) = terminal_id_of(&context, channel)?;
      enforce_window_workspace(channel, &owner, &terminal_id, window_label)?;
      owner.remove_terminal(&terminal_id).map_err(|error| {
        PluginError::execution(error.to_string())
      })?;
      Ok(Value::Null)
    }
    LIST_CHANNEL => {
      // SEC-05 read path: window-scoped callers only see their own
      // workspace's terminals. Contexts without a window label are internal
      // callers (the sidecar reverse-RPC agent-tool path, which resolves
      // ownership itself) and keep the unfiltered list.
      let window_label = context
        .as_object()
        .and_then(|object| object.get("windowLabel"))
        .and_then(Value::as_str);
      let terminals = match window_label {
        Some(label) => match workspace_selections().get(label) {
          Some(workspace_id) => owner
            .service()
            .list()
            .into_iter()
            .filter(|terminal| terminal.workspace_id == workspace_id)
            .collect::<Vec<_>>(),
          None => Vec::new(),
        },
        None => owner.service().list(),
      };
      serde_json::to_value(terminals).map_err(|error| PluginError::execution(error.to_string()))
    }
    _ => Err(invalid_input(channel)),
  }
}

impl CapabilityImplementation for RustTerminalCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      let channel = self.channel;
      let owner = Arc::clone(&self.owner);
      crate::plugins::sidecar_rpc::run_blocking(move || {
        execute_rust_terminal(channel, owner, context)
      })
      .await
    })
  }
}

fn rust_capability(
  channel: &'static str,
  owner: &Arc<modus_terminal_runtime::TerminalEffectOwner>,
) -> Arc<RustTerminalCapability> {
  Arc::new(RustTerminalCapability {
    channel,
    owner: Arc::clone(owner),
  })
}

pub struct TerminalPlugin {
  owner: Option<Arc<modus_terminal_runtime::TerminalEffectOwner>>,
}

impl TerminalPlugin {
  pub fn new(owner: Option<Arc<modus_terminal_runtime::TerminalEffectOwner>>) -> Self {
    Self { owner }
  }
}

impl Default for TerminalPlugin {
  fn default() -> Self {
    Self { owner: None }
  }
}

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
      if let Some(owner) = &self.owner {
        (
          CAPABILITY_CREATE,
          rust_capability(CREATE_CHANNEL, owner) as Arc<dyn CapabilityImplementation>,
        )
      } else {
        (
          CAPABILITY_CREATE,
          sidecar_capability(CREATE_CHANNEL, true) as Arc<dyn CapabilityImplementation>,
        )
      },
      if let Some(owner) = &self.owner {
        (CAPABILITY_WRITE, rust_capability(WRITE_CHANNEL, owner) as Arc<dyn CapabilityImplementation>)
      } else {
        (CAPABILITY_WRITE, sidecar_capability(WRITE_CHANNEL, true) as Arc<dyn CapabilityImplementation>)
      },
      if let Some(owner) = &self.owner {
        (CAPABILITY_RESIZE, rust_capability(RESIZE_CHANNEL, owner) as Arc<dyn CapabilityImplementation>)
      } else {
        (CAPABILITY_RESIZE, sidecar_capability(RESIZE_CHANNEL, true) as Arc<dyn CapabilityImplementation>)
      },
      if let Some(owner) = &self.owner {
        (CAPABILITY_KILL, rust_capability(KILL_CHANNEL, owner) as Arc<dyn CapabilityImplementation>)
      } else {
        (CAPABILITY_KILL, sidecar_capability(KILL_CHANNEL, true) as Arc<dyn CapabilityImplementation>)
      },
      if let Some(owner) = &self.owner {
        (CAPABILITY_REMOVE, rust_capability(REMOVE_CHANNEL, owner) as Arc<dyn CapabilityImplementation>)
      } else {
        (CAPABILITY_REMOVE, sidecar_capability(REMOVE_CHANNEL, true) as Arc<dyn CapabilityImplementation>)
      },
      if let Some(owner) = &self.owner {
        (CAPABILITY_LIST, rust_capability(LIST_CHANNEL, owner) as Arc<dyn CapabilityImplementation>)
      } else {
        (CAPABILITY_LIST, sidecar_capability(LIST_CHANNEL, false) as Arc<dyn CapabilityImplementation>)
      },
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
  use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};

  static NEXT_SCRIPT: AtomicU64 = AtomicU64::new(0);

  fn fake_command_host() -> std::path::PathBuf {
    let path = std::env::temp_dir().join(format!(
      "modus-terminal-plugin-test-host-{}-{}.sh",
      std::process::id(),
      NEXT_SCRIPT.fetch_add(1, AtomicOrdering::Relaxed)
    ));
    std::fs::write(
      &path,
      r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"type":"spawn"'*)
      id=$(printf '%s' "$line" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
      printf '%s\n' "{\"type\":\"spawned\",\"id\":\"$id\",\"pid\":123}"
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
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    path
  }

  fn test_owner() -> Arc<modus_terminal_runtime::TerminalEffectOwner> {
    let script = fake_command_host();
    Arc::new(modus_terminal_runtime::TerminalEffectOwner::start_lazy(
      move || modus_terminal_runtime::PtyHost::spawn(&script),
      "/",
      modus_terminal_core::host_protocol::OrderedEnv::default(),
      modus_terminal_runtime::TerminalEffectCallbacks::new(
        |_snapshot, _reason| {},
        |_event| {},
        |_terminal_id| {},
        || {},
      ),
    ))
  }

  fn create_terminal_in(owner: &modus_terminal_runtime::TerminalEffectOwner, workspace_id: &str) -> String {
    let outcome = owner
      .service()
      .create_terminal(&TerminalCreateInput {
        workspace_id: workspace_id.to_string(),
        cwd: None,
        cols: None,
        rows: None,
        session_id: None,
      })
      .unwrap();
    match outcome {
      TerminalCreateOutcome::Reused(info) | TerminalCreateOutcome::Spawned(info, _) => info.id,
    }
  }

  #[test]
  fn rust_owner_create_enforces_window_workspace() {
    let owner = test_owner();
    workspace_selections().set("window-create-a", Some("ws-a".to_string()));
    workspace_selections().set("window-create-b", Some("ws-b".to_string()));
    workspace_selections().set("window-create-none", None);

    // Same-workspace creation succeeds and the contract is preserved.
    let local = serde_json::json!({ "workspaceId": "ws-a", "windowLabel": "window-create-a" });
    let created = execute_rust_terminal(CREATE_CHANNEL, Arc::clone(&owner), local);
    assert!(created.is_ok(), "same-workspace create must be allowed: {:?}", created.err());

    // Cross-workspace creation is denied before any terminal spawns.
    let foreign = serde_json::json!({ "workspaceId": "ws-b", "windowLabel": "window-create-a" });
    let denied = execute_rust_terminal(CREATE_CHANNEL, Arc::clone(&owner), foreign);
    assert!(denied.is_err(), "cross-workspace create must be denied");
    assert!(denied.unwrap_err().to_string().contains("not this window's selected workspace"));

    // A window without any workspace selection fails closed.
    let unbound = serde_json::json!({ "workspaceId": "ws-a", "windowLabel": "window-create-none" });
    assert!(execute_rust_terminal(CREATE_CHANNEL, Arc::clone(&owner), unbound).is_err());

    // Internal callers without a window label keep prior behavior.
    let internal = serde_json::json!({ "workspaceId": "ws-internal" });
    assert!(
      execute_rust_terminal(CREATE_CHANNEL, Arc::clone(&owner), internal).is_ok(),
      "internal callers without window labels must keep prior behavior",
    );

    // A renderer-supplied windowLabel inside the input is overwritten at the
    // Tauri boundary: `terminal_window_context_for_label` injects the real
    // main-owned label (`window-create-a`, bound to ws-a), replacing the
    // renderer's `window-create-b`. The enforcement then compares ws-b against
    // the real window's selection ws-a and rejects before create_terminal.
    let renderer_input = serde_json::json!({ "workspaceId": "ws-b", "windowLabel": "window-create-b" });
    let boundary_context = terminal_window_context_for_label("window-create-a", renderer_input);
    let laundered = execute_rust_terminal(CREATE_CHANNEL, Arc::clone(&owner), boundary_context);
    assert!(laundered.is_err(), "renderer label overwrite must not launder a foreign workspace");
    assert!(laundered.unwrap_err().to_string().contains("not this window's selected workspace"));

    // Same-workspace positive through the same boundary path.
    let legit_input = serde_json::json!({ "workspaceId": "ws-a", "windowLabel": "window-create-b" });
    let legit_context = terminal_window_context_for_label("window-create-a", legit_input);
    assert!(
      execute_rust_terminal(CREATE_CHANNEL, Arc::clone(&owner), legit_context).is_ok(),
      "same-workspace creation through the boundary context must be allowed even when the renderer supplies a bogus label",
    );
  }

  #[test]
  fn rust_owner_write_resize_kill_remove_enforce_window_workspace() {
    let owner = test_owner();
    let terminal_id = create_terminal_in(&owner, "ws-a");

    workspace_selections().set("window-test-a", Some("ws-a".to_string()));
    workspace_selections().set("window-test-b", Some("ws-b".to_string()));

    let foreign = serde_json::json!({ "terminalId": terminal_id, "data": "ls", "windowLabel": "window-test-b" });
    let result = execute_rust_terminal(WRITE_CHANNEL, Arc::clone(&owner), foreign);
    assert!(result.is_err(), "cross-workspace write must be denied");
    assert!(result.unwrap_err().to_string().contains("belongs to another workspace"));

    let local = serde_json::json!({ "terminalId": terminal_id, "data": "ls", "windowLabel": "window-test-a" });
    assert!(
      execute_rust_terminal(WRITE_CHANNEL, Arc::clone(&owner), local).is_ok(),
      "same-workspace user-terminal write must be allowed",
    );

    let foreign_resize = serde_json::json!({ "terminalId": terminal_id, "cols": 100, "rows": 30, "windowLabel": "window-test-b" });
    assert!(execute_rust_terminal(RESIZE_CHANNEL, Arc::clone(&owner), foreign_resize).is_err());
    let local_resize = serde_json::json!({ "terminalId": terminal_id, "cols": 100, "rows": 30, "windowLabel": "window-test-a" });
    assert!(execute_rust_terminal(RESIZE_CHANNEL, Arc::clone(&owner), local_resize).is_ok());

    let foreign_kill = serde_json::json!({ "terminalId": terminal_id, "windowLabel": "window-test-b" });
    assert!(execute_rust_terminal(KILL_CHANNEL, Arc::clone(&owner), foreign_kill).is_err());
    let foreign_remove = serde_json::json!({ "terminalId": terminal_id, "windowLabel": "window-test-b" });
    assert!(execute_rust_terminal(REMOVE_CHANNEL, Arc::clone(&owner), foreign_remove).is_err());

    // Windows without any workspace selection fail closed.
    let unbound = serde_json::json!({ "terminalId": terminal_id, "windowLabel": "window-test-unbound" });
    assert!(execute_rust_terminal(KILL_CHANNEL, Arc::clone(&owner), unbound).is_err());

    // Same-workspace kill/remove positives: the panel's normal operations in
    // the owning workspace must keep working through the guard.
    let local_kill = serde_json::json!({ "terminalId": terminal_id, "windowLabel": "window-test-a" });
    assert!(
      execute_rust_terminal(KILL_CHANNEL, Arc::clone(&owner), local_kill).is_ok(),
      "same-workspace kill must be allowed",
    );
    let local_remove = serde_json::json!({ "terminalId": terminal_id, "windowLabel": "window-test-a" });
    assert!(
      execute_rust_terminal(REMOVE_CHANNEL, Arc::clone(&owner), local_remove).is_ok(),
      "same-workspace remove must be allowed",
    );

    // Internal callers (no window label) keep their prior behavior: the plain
    // string shape still parses and reaches the service.
    let recreate = create_terminal_in(&owner, "ws-a");
    let internal = serde_json::json!(recreate);
    assert!(execute_rust_terminal(KILL_CHANNEL, Arc::clone(&owner), internal).is_ok());

    workspace_selections().clear_window("window-test-a");
    workspace_selections().clear_window("window-test-b");
  }

  #[test]
  fn rust_owner_list_filters_to_window_workspace() {
    let owner = test_owner();
    let terminal_a = create_terminal_in(&owner, "ws-a");
    let terminal_b = create_terminal_in(&owner, "ws-b");

    workspace_selections().set("window-test-list-a", Some("ws-a".to_string()));

    let context = serde_json::json!({ "windowLabel": "window-test-list-a" });
    let result = execute_rust_terminal(LIST_CHANNEL, Arc::clone(&owner), context)
      .expect("window-scoped list must succeed");
    let entries = result.as_array().expect("list must be an array");
    let workspace_ids: Vec<&str> = entries
      .iter()
      .filter_map(|entry| entry.get("workspace_id").and_then(Value::as_str))
      .collect();
    assert!(
      workspace_ids.iter().all(|workspace| *workspace == "ws-a"),
      "window-scoped list must only contain the sender workspace, got {workspace_ids:?}",
    );
    let ids: Vec<&str> = entries
      .iter()
      .filter_map(|entry| entry.get("id").and_then(Value::as_str))
      .collect();
    assert!(ids.contains(&terminal_a.as_str()), "same-workspace terminal must remain visible");
    assert!(!ids.contains(&terminal_b.as_str()), "foreign workspace terminal must be omitted");

    // Unbound windows fail closed: no workspace selection means an empty list.
    let unbound = serde_json::json!({ "windowLabel": "window-test-list-unbound" });
    let result = execute_rust_terminal(LIST_CHANNEL, Arc::clone(&owner), unbound)
      .expect("unbound list must still succeed");
    assert_eq!(result.as_array().map(Vec::len), Some(0), "unbound window must see no terminals");

    // Internal callers without a window label keep the unfiltered list: the
    // sidecar reverse-RPC agent-tool path needs it to resolve ownership.
    let internal = serde_json::json!({});
    let result = execute_rust_terminal(LIST_CHANNEL, Arc::clone(&owner), internal)
      .expect("internal list must succeed");
    let ids: Vec<&str> = result
      .as_array()
      .expect("list must be an array")
      .iter()
      .filter_map(|entry| entry.get("id").and_then(Value::as_str))
      .collect();
    assert!(ids.contains(&terminal_a.as_str()) && ids.contains(&terminal_b.as_str()));

    workspace_selections().clear_window("window-test-list-a");
  }

  #[test]
  fn window_context_binding_overrides_renderer_supplied_label() {
    // Exercises the exact injection the Tauri commands perform: the renderer
    // supplies a windowLabel inside its input, and the main-owned label must
    // overwrite it. The resulting context is passed through the production
    // execution path for both denial and success.
    let owner = test_owner();
    let terminal_id = create_terminal_in(&owner, "ws-c");
    workspace_selections().set("window-test-c", Some("ws-c".to_string()));

    // Foreign denial first: remove is destructive, so the denial must be
    // proven before any successful removal mutates the registry.
    workspace_selections().set("window-test-foreign", Some("ws-other".to_string()));
    let renderer_input = serde_json::json!({ "terminalId": terminal_id, "windowLabel": "window-test-c" });
    let context = terminal_window_context_for_label("window-test-foreign", renderer_input);
    assert!(
      execute_rust_terminal(REMOVE_CHANNEL, Arc::clone(&owner), context).is_err(),
      "foreign denial must hold through the real injection even when the renderer spoofs the owning label",
    );

    // Renderer tries to spoof a foreign window label; the main-owned label wins.
    let renderer_input = serde_json::json!({ "terminalId": terminal_id, "windowLabel": "window-test-b" });
    let context = terminal_window_context_for_label("window-test-c", renderer_input);
    assert_eq!(context.get("windowLabel").and_then(Value::as_str), Some("window-test-c"));
    assert!(
      execute_rust_terminal(REMOVE_CHANNEL, Arc::clone(&owner), context).is_ok(),
      "same-workspace success must survive the real injection",
    );

    // String-shaped input (kill/remove wire shape) gets wrapped with the label.
    let context = terminal_window_context_for_label("window-test-c", serde_json::json!(terminal_id));
    assert_eq!(context.get("terminalId").and_then(Value::as_str), Some(terminal_id.as_str()));
    assert_eq!(context.get("windowLabel").and_then(Value::as_str), Some("window-test-c"));

    workspace_selections().clear_window("window-test-c");
    workspace_selections().clear_window("window-test-foreign");
  }

  #[test]
  fn manifest_exposes_terminal_ipc_capabilities() {
    let manifest = TerminalPlugin::default().manifest();
    assert_eq!(manifest.id, TERMINAL_PLUGIN_ID);
    let provided: Vec<&str> = manifest
      .provides
      .iter()
      .map(|provision| provision.capability.as_str())
      .collect();
    assert_eq!(provided, CAPABILITIES);
    assert_eq!(TerminalPlugin::default().providers().len(), CAPABILITIES.len());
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
