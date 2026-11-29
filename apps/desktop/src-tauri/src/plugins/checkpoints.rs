use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::sync::Arc;

pub const CHECKPOINTS_PLUGIN_ID: &str = "@modus/checkpoints";
pub const CAPABILITY_LIST: &str = "checkpoints.list";
const CAPABILITIES: [&str; 1] = [CAPABILITY_LIST];

fn invalid(channel: &str) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for {channel}: expected object"))
}

fn ensure_schema(connection: &rusqlite::Connection) -> PluginResult<()> {
  crate::plugins::workspaces::ensure_schema(connection)?;
  connection
    .execute_batch(
      "create table if not exists agent_sessions (
         id text primary key,
         workspace_id text not null references workspaces(id) on delete cascade,
         title text not null,
         cwd text not null,
         status text not null,
         created_at text not null,
         updated_at text not null
       );
       create table if not exists agent_checkpoints (
         id text primary key,
         session_id text not null references agent_sessions(id) on delete cascade,
         run_id text,
         user_message_id text,
         cwd text not null,
         commit_hash text not null,
         kind text not null default 'auto',
         created_at text not null
       );
       create index if not exists idx_agent_checkpoints_session
         on agent_checkpoints(session_id);",
    )
    .map_err(|error| PluginError::execution(format!("could not initialize checkpoints: {error}")))?;
  Ok(())
}

fn connect() -> PluginResult<rusqlite::Connection> {
  let connection = crate::plugins::sqlite::connect()?;
  ensure_schema(&connection)?;
  Ok(connection)
}

fn checkpoint_value(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
  let kind = match row.get::<_, String>(6)?.as_str() {
    "restore-backup" => "restore-backup",
    "turn-end" => "turn-end",
    _ => "auto",
  };
  let mut value = serde_json::json!({
    "id": row.get::<_, String>(0)?,
    "sessionId": row.get::<_, String>(1)?,
    "cwd": row.get::<_, String>(4)?,
    "commitHash": row.get::<_, String>(5)?,
    "kind": kind,
    "createdAt": row.get::<_, String>(7)?,
  });
  if let Some(run_id) = row.get::<_, Option<String>>(2)? {
    value["runId"] = Value::String(run_id);
  }
  if let Some(user_message_id) = row.get::<_, Option<String>>(3)? {
    value["userMessageId"] = Value::String(user_message_id);
  }
  Ok(value)
}

fn list_checkpoints_in(connection: &rusqlite::Connection, session_id: &str) -> PluginResult<Value> {
  ensure_schema(connection)?;
  let mut statement = connection
    .prepare(
      "select id, session_id, run_id, user_message_id, cwd, commit_hash, kind, created_at
       from agent_checkpoints
       where session_id = ?1
       order by created_at asc, rowid asc",
    )
    .map_err(|error| PluginError::execution(format!("could not read checkpoints: {error}")))?;
  let rows = statement
    .query_map([session_id], checkpoint_value)
    .map_err(|error| PluginError::execution(format!("could not read checkpoints: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| PluginError::execution(format!("could not read checkpoints: {error}")))?;
  Ok(Value::Array(rows))
}

fn list_checkpoints(input: &Value) -> PluginResult<Value> {
  let session_id = input
    .as_str()
    .map(str::trim)
    .filter(|value| !value.is_empty())
    .ok_or_else(|| invalid("checkpoint:list"))?;
  list_checkpoints_in(&connect()?, session_id)
}

struct CheckpointsCapability;

impl CapabilityImplementation for CheckpointsCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move { list_checkpoints(&context) })
  }
}

pub struct CheckpointsPlugin;

impl CheckpointsPlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: CHECKPOINTS_PLUGIN_ID.to_string(),
      name: "Modus Checkpoints".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Agent checkpoint listing capability".to_string(),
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

impl ModusPlugin for CheckpointsPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| PluginCapabilityProvider {
        capability_id: (*capability).to_string(),
        capability_api_version: "1.0.0".to_string(),
        implementation: Arc::new(CheckpointsCapability),
      })
      .collect()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn lists_checkpoints_in_order_with_optional_fields_and_kind_fallback() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    ensure_schema(&connection).unwrap();
    connection.execute("insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at) values ('w', '/repo', 'repo', 0, 'now', 'now')", []).unwrap();
    connection.execute("insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at) values ('s', 'w', 'chat', '/repo', 'idle', 'now', 'now')", []).unwrap();
    connection.execute("insert into agent_checkpoints (id, session_id, run_id, user_message_id, cwd, commit_hash, kind, created_at) values ('c2', 's', null, null, '/repo', 'h2', 'unknown', '2024-01-01T00:00:01.000Z')", []).unwrap();
    connection.execute("insert into agent_checkpoints (id, session_id, run_id, user_message_id, cwd, commit_hash, kind, created_at) values ('c1', 's', 'r', 'm', '/repo', 'h1', 'turn-end', '2024-01-01T00:00:00.000Z')", []).unwrap();
    let rows = list_checkpoints_in(&connection, "s").unwrap();
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["id"], "c1");
    assert_eq!(rows[0]["runId"], "r");
    assert_eq!(rows[0]["userMessageId"], "m");
    assert_eq!(rows[0]["kind"], "turn-end");
    assert_eq!(rows[1]["kind"], "auto");
    assert!(rows[1].get("runId").is_none());
  }
}
