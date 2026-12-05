use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use rusqlite::Connection;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub const PERMISSIONS_PLUGIN_ID: &str = "@modus/permissions";
pub const CAPABILITY_GET_MODE: &str = "permissions.get-mode";
pub const CAPABILITY_SET_MODE: &str = "permissions.set-mode";
pub const CAPABILITY_CLEAR_PROJECT_MODE: &str = "permissions.clear-project-mode";
pub const CAPABILITY_GET_ASK_MISSING_TARGET: &str = "permissions.get-ask-missing-target";
pub const CAPABILITY_SET_ASK_MISSING_TARGET: &str = "permissions.set-ask-missing-target";
pub const CAPABILITY_LIST_DECISIONS: &str = "permissions.list-decisions";
pub const CAPABILITY_GET_ADAPTIVE_AUTO_SPAWN: &str = "permissions.get-adaptive-auto-spawn";
pub const CAPABILITY_SET_ADAPTIVE_AUTO_SPAWN: &str = "permissions.set-adaptive-auto-spawn";

const CAPABILITIES: [&str; 8] = [
  CAPABILITY_GET_MODE,
  CAPABILITY_SET_MODE,
  CAPABILITY_CLEAR_PROJECT_MODE,
  CAPABILITY_GET_ASK_MISSING_TARGET,
  CAPABILITY_SET_ASK_MISSING_TARGET,
  CAPABILITY_LIST_DECISIONS,
  CAPABILITY_GET_ADAPTIVE_AUTO_SPAWN,
  CAPABILITY_SET_ADAPTIVE_AUTO_SPAWN,
];
const DEFAULT_MODE: &str = "request-approval";
const MODE_KEY: &str = "approval_mode";
const ASK_MISSING_TARGET_KEY: &str = "intent_gate.ask_missing_target";
const ADAPTIVE_AUTO_SPAWN_KEY: &str = "adaptive.auto_spawn_enabled";

fn invalid(channel: &str) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for {channel}: expected object"))
}

fn connect() -> PluginResult<Connection> {
  let connection = crate::plugins::sqlite::connect()?;
  // The TypeScript migrator owns the full schema, but it may still be starting
  // when the shell receives the first settings call. This table is additive
  // and idempotent, so creating it here is safe on both fresh and migrated DBs.
  connection
    .execute(
      "create table if not exists app_settings (
         key text primary key,
         value text,
         updated_at text not null
       )",
      [],
    )
    .map_err(|error| PluginError::execution(format!("could not initialize Praxis settings: {error}")))?;
  Ok(connection)
}

fn read_setting(connection: &Connection, key: &str) -> PluginResult<Option<String>> {
  connection
    .query_row("select value from app_settings where key = ?1", [key], |row| row.get::<_, Option<String>>(0))
    .or_else(|error| match error {
      rusqlite::Error::QueryReturnedNoRows => Ok(None),
      other => Err(PluginError::execution(format!("could not read Praxis settings: {other}"))),
    })
}

fn write_setting(connection: &Connection, key: &str, value: &str) -> PluginResult<()> {
  connection
    .execute(
      "insert into app_settings (key, value, updated_at)
       values (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       on conflict(key) do update set value = excluded.value,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
      rusqlite::params![key, value],
    )
    .map_err(|error| PluginError::execution(format!("could not save Praxis settings: {error}")))?;
  Ok(())
}

fn connect_permission_decisions() -> PluginResult<Connection> {
  let connection = crate::plugins::sqlite::connect()?;
  connection
    .execute(
      "create table if not exists permissions (
         id text primary key,
         action text not null,
         target text not null,
         decision text not null,
         created_at text not null,
         workspace_id text references workspaces(id) on delete cascade,
         tool_name text
       )",
      [],
    )
    .map_err(|error| PluginError::execution(format!("could not initialize permission decisions: {error}")))?;
  Ok(connection)
}

fn list_decisions_in(connection: &Connection) -> PluginResult<Value> {
  let mut statement = connection
    .prepare(
      "select id, action, target, decision, created_at
       from permissions
       order by created_at desc
       limit 100",
    )
    .map_err(|error| PluginError::execution(format!("could not read permission decisions: {error}")))?;
  let rows = statement
    .query_map([], |row| {
      Ok(serde_json::json!({
        "id": row.get::<_, String>(0)?,
        "action": row.get::<_, String>(1)?,
        "target": row.get::<_, String>(2)?,
        "decision": row.get::<_, String>(3)?,
        "createdAt": row.get::<_, String>(4)?,
      }))
    })
    .map_err(|error| PluginError::execution(format!("could not read permission decisions: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| PluginError::execution(format!("could not read permission decisions: {error}")))?;
  Ok(Value::Array(rows))
}

fn list_decisions(_input: &Value) -> PluginResult<Value> {
  list_decisions_in(&connect_permission_decisions()?)
}

fn is_mode(value: &str) -> bool {
  matches!(value, "request-approval" | "auto" | "full-access")
}

fn normalize_cwd(cwd: &str) -> String {
  let path = Path::new(cwd);
  let absolute = if path.is_absolute() {
    path.to_path_buf()
  } else {
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")).join(path)
  };
  let mut normalized = PathBuf::new();
  for component in absolute.components() {
    match component {
      std::path::Component::CurDir => {}
      std::path::Component::ParentDir => {
        normalized.pop();
      }
      other => normalized.push(other.as_os_str()),
    }
  }
  normalized.to_string_lossy().replace('\\', "/").trim_end_matches('/').to_string()
}

fn project_key(cwd: &str) -> String {
  format!("approval_mode:cwd:{}", normalize_cwd(cwd))
}

fn global_mode(connection: &Connection) -> PluginResult<String> {
  Ok(read_setting(connection, MODE_KEY)?.filter(|value| is_mode(value)).unwrap_or_else(|| DEFAULT_MODE.to_string()))
}

fn project_mode(connection: &Connection, cwd: Option<&str>) -> PluginResult<Option<String>> {
  let Some(cwd) = cwd else { return Ok(None) };
  Ok(read_setting(connection, &project_key(cwd))?.filter(|value| is_mode(value)))
}

fn mode_state(connection: &Connection, cwd: Option<&str>) -> PluginResult<Value> {
  let global = global_mode(connection)?;
  let project = project_mode(connection, cwd)?;
  let effective = project.clone().unwrap_or_else(|| global.clone());
  Ok(serde_json::json!({ "global": global, "project": project, "effective": effective }))
}

fn optional_cwd<'a>(object: &'a serde_json::Map<String, Value>, channel: &str) -> PluginResult<Option<&'a str>> {
  match object.get("cwd") {
    None => Ok(None),
    Some(value) => value.as_str().filter(|cwd| !cwd.is_empty()).map(Some).ok_or_else(|| invalid(channel)),
  }
}

fn get_mode(input: &Value) -> PluginResult<Value> {
  let empty = serde_json::Map::new();
  let object = if input.is_null() { &empty } else { input.as_object().ok_or_else(|| invalid("permission:get-mode"))? };
  let cwd = optional_cwd(object, "permission:get-mode")?;
  mode_state(&connect()?, cwd)
}

fn set_mode(input: &Value) -> PluginResult<Value> {
  let object = input.as_object().ok_or_else(|| invalid("permission:set-mode"))?;
  let mode = object.get("mode").and_then(Value::as_str).filter(|mode| is_mode(mode)).ok_or_else(|| invalid("permission:set-mode"))?;
  let cwd = optional_cwd(object, "permission:set-mode")?;
  let connection = connect()?;
  let key = cwd.map(project_key).unwrap_or_else(|| MODE_KEY.to_string());
  write_setting(&connection, &key, mode)?;
  mode_state(&connection, cwd)
}

fn clear_project_mode(input: &Value) -> PluginResult<Value> {
  let object = input.as_object().ok_or_else(|| invalid("permission:clear-project-mode"))?;
  let cwd = object.get("cwd").and_then(Value::as_str).filter(|cwd| !cwd.is_empty()).ok_or_else(|| invalid("permission:clear-project-mode"))?;
  let connection = connect()?;
  connection
    .execute("delete from app_settings where key = ?1", [project_key(cwd)])
    .map_err(|error| PluginError::execution(format!("could not save Praxis settings: {error}")))?;
  mode_state(&connection, Some(cwd))
}

fn get_ask_missing_target() -> PluginResult<Value> {
  Ok(Value::Bool(read_setting(&connect()?, ASK_MISSING_TARGET_KEY)?.as_deref() != Some("false")))
}

fn set_ask_missing_target(input: &Value) -> PluginResult<Value> {
  let object = input.as_object().ok_or_else(|| invalid("permission:set-ask-missing-target"))?;
  let enabled = object.get("enabled").and_then(Value::as_bool).ok_or_else(|| invalid("permission:set-ask-missing-target"))?;
  write_setting(&connect()?, ASK_MISSING_TARGET_KEY, if enabled { "true" } else { "false" })?;
  Ok(Value::Bool(enabled))
}

fn get_adaptive_auto_spawn() -> PluginResult<Value> {
  Ok(Value::Bool(read_setting(&connect()?, ADAPTIVE_AUTO_SPAWN_KEY)?.as_deref() == Some("true")))
}

fn set_adaptive_auto_spawn(input: &Value) -> PluginResult<Value> {
  let object = input.as_object().ok_or_else(|| invalid("permission:set-adaptive-auto-spawn"))?;
  let enabled = object.get("enabled").and_then(Value::as_bool).ok_or_else(|| invalid("permission:set-adaptive-auto-spawn"))?;
  write_setting(&connect()?, ADAPTIVE_AUTO_SPAWN_KEY, if enabled { "true" } else { "false" })?;
  Ok(Value::Bool(enabled))
}

#[derive(Clone, Copy)]
enum PermissionCapabilityKind {
  GetMode,
  SetMode,
  ClearProjectMode,
  GetAskMissingTarget,
  SetAskMissingTarget,
  GetAdaptiveAutoSpawn,
  SetAdaptiveAutoSpawn,
  ListDecisions,
}

struct PermissionCapability {
  kind: PermissionCapabilityKind,
}

impl CapabilityImplementation for PermissionCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      match self.kind {
        PermissionCapabilityKind::GetMode => get_mode(&context),
        PermissionCapabilityKind::SetMode => set_mode(&context),
        PermissionCapabilityKind::ClearProjectMode => clear_project_mode(&context),
        PermissionCapabilityKind::GetAskMissingTarget => get_ask_missing_target(),
        PermissionCapabilityKind::SetAskMissingTarget => set_ask_missing_target(&context),
        PermissionCapabilityKind::GetAdaptiveAutoSpawn => get_adaptive_auto_spawn(),
        PermissionCapabilityKind::SetAdaptiveAutoSpawn => set_adaptive_auto_spawn(&context),
        PermissionCapabilityKind::ListDecisions => list_decisions(&context),
      }
    })
  }
}

pub struct PermissionsPlugin;

impl PermissionsPlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: PERMISSIONS_PLUGIN_ID.to_string(),
      name: "Modus Permissions".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Approval mode and permission settings capabilities".to_string(),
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
}

impl ModusPlugin for PermissionsPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| {
        let kind = match *capability {
          CAPABILITY_GET_MODE => PermissionCapabilityKind::GetMode,
          CAPABILITY_SET_MODE => PermissionCapabilityKind::SetMode,
          CAPABILITY_CLEAR_PROJECT_MODE => PermissionCapabilityKind::ClearProjectMode,
          CAPABILITY_GET_ASK_MISSING_TARGET => PermissionCapabilityKind::GetAskMissingTarget,
          CAPABILITY_SET_ASK_MISSING_TARGET => PermissionCapabilityKind::SetAskMissingTarget,
          CAPABILITY_GET_ADAPTIVE_AUTO_SPAWN => PermissionCapabilityKind::GetAdaptiveAutoSpawn,
          CAPABILITY_SET_ADAPTIVE_AUTO_SPAWN => PermissionCapabilityKind::SetAdaptiveAutoSpawn,
          CAPABILITY_LIST_DECISIONS => PermissionCapabilityKind::ListDecisions,
          _ => unreachable!("unmapped permissions capability"),
        };
        PluginCapabilityProvider {
          capability_id: (*capability).to_string(),
          capability_api_version: "1.0.0".to_string(),
          implementation: Arc::new(PermissionCapability { kind }),
        }
      })
      .collect()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn normalizes_approval_cwd_like_node() {
    assert_eq!(normalize_cwd("repo/../repo/"), std::env::current_dir().unwrap().join("repo").to_string_lossy().replace('\\', "/"));
  }

  #[test]
  fn stores_and_reads_approval_settings() {
    let connection = Connection::open_in_memory().unwrap();
    connection
      .execute(
        "create table app_settings (key text primary key, value text, updated_at text not null)",
        [],
      )
      .unwrap();
    assert_eq!(global_mode(&connection).unwrap(), DEFAULT_MODE);
    write_setting(&connection, MODE_KEY, "auto").unwrap();
    write_setting(&connection, &project_key("/repo"), "full-access").unwrap();
    let state = mode_state(&connection, Some("/repo")).unwrap();
    assert_eq!(state["global"], "auto");
    assert_eq!(state["project"], "full-access");
    assert_eq!(state["effective"], "full-access");
    let updated_at: String = connection
      .query_row("select updated_at from app_settings where key = ?1", [MODE_KEY], |row| row.get(0))
      .unwrap();
    assert!(updated_at.ends_with('Z') && updated_at.len() == 24, "{updated_at}");
  }

  #[test]
  fn lists_recent_permission_decisions() {
    let connection = Connection::open_in_memory().unwrap();
    connection
      .execute_batch(
        "create table permissions (
           id text primary key,
           action text not null,
           target text not null,
           decision text not null,
           created_at text not null,
           workspace_id text,
           tool_name text
         );
         insert into permissions (id, action, target, decision, created_at) values
           ('old', 'write', '/tmp/a', 'allow', '2026-01-01T00:00:00.000Z'),
           ('new', 'bash', 'ls', 'deny', '2026-01-02T00:00:00.000Z')",
      )
      .unwrap();
    let rows = list_decisions_in(&connection).unwrap();
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["id"], "new");
    assert_eq!(rows[0]["createdAt"], "2026-01-02T00:00:00.000Z");
    assert!(rows[0].get("workspaceId").is_none());
  }

  #[test]
  fn manifest_exposes_permission_capabilities() {
    assert_eq!(PermissionsPlugin::manifest_definition().provides.len(), 8);
    assert!(PermissionsPlugin::manifest_definition()
      .provides
      .iter()
      .any(|capability| capability.capability == CAPABILITY_GET_ADAPTIVE_AUTO_SPAWN));
  }
}
