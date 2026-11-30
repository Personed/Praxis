use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::sync::Arc;

pub const AGENT_RUNS_PLUGIN_ID: &str = "@modus/agent-runs";
pub const CAPABILITY_LIST: &str = "agent-runs.list";
const CAPABILITIES: [&str; 1] = [CAPABILITY_LIST];

fn invalid(channel: &str) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for {channel}: expected object"))
}

pub(crate) fn ensure_schema(connection: &rusqlite::Connection) -> PluginResult<()> {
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
       create table if not exists agent_runs (
         id text primary key,
         session_id text not null references agent_sessions(id) on delete cascade,
         user_message_id text,
         prompt text not null,
         status text not null,
         model text,
         started_at text not null,
         completed_at text,
         error text
       )",
    )
    .map_err(|error| PluginError::execution(format!("could not initialize agent runs: {error}")))?;
  Ok(())
}

fn connect() -> PluginResult<rusqlite::Connection> {
  let connection = crate::plugins::sqlite::connect()?;
  ensure_schema(&connection)?;
  Ok(connection)
}

fn run_value(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
  let mut value = serde_json::json!({
    "id": row.get::<_, String>(0)?,
    "sessionId": row.get::<_, String>(1)?,
    "prompt": row.get::<_, String>(3)?,
    "status": row.get::<_, String>(4)?,
    "startedAt": row.get::<_, String>(6)?,
  });
  if let Some(user_message_id) = row.get::<_, Option<String>>(2)? {
    value["userMessageId"] = Value::String(user_message_id);
  }
  if let Some(model) = row.get::<_, Option<String>>(5)? {
    value["model"] = Value::String(model);
  }
  if let Some(completed_at) = row.get::<_, Option<String>>(7)? {
    value["completedAt"] = Value::String(completed_at);
  }
  if let Some(error) = row.get::<_, Option<String>>(8)? {
    value["error"] = Value::String(error);
  }
  Ok(value)
}

fn list_runs_in(connection: &rusqlite::Connection, session_id: &str) -> PluginResult<Value> {
  ensure_schema(connection)?;
  let mut statement = connection
    .prepare(
      "select id, session_id, user_message_id, prompt, status, model, started_at, completed_at, error
       from agent_runs
       where session_id = ?1
       order by started_at asc",
    )
    .map_err(|error| PluginError::execution(format!("could not read agent runs: {error}")))?;
  let rows = statement
    .query_map([session_id], run_value)
    .map_err(|error| PluginError::execution(format!("could not read agent runs: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| PluginError::execution(format!("could not read agent runs: {error}")))?;
  Ok(Value::Array(rows))
}

fn list_runs(input: &Value) -> PluginResult<Value> {
  let session_id = input
    .as_str()
    .map(str::trim)
    .filter(|value| !value.is_empty())
    .ok_or_else(|| invalid("agent:list-runs"))?;
  list_runs_in(&connect()?, session_id)
}

struct AgentRunsCapability;

impl CapabilityImplementation for AgentRunsCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move { list_runs(&context) })
  }
}

pub struct AgentRunsPlugin;

impl AgentRunsPlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: AGENT_RUNS_PLUGIN_ID.to_string(),
      name: "Modus Agent Runs".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Agent run history capability".to_string(),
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

impl ModusPlugin for AgentRunsPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| PluginCapabilityProvider {
        capability_id: (*capability).to_string(),
        capability_api_version: "1.0.0".to_string(),
        implementation: Arc::new(AgentRunsCapability),
      })
      .collect()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn lists_runs_in_order_with_optional_fields() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    ensure_schema(&connection).unwrap();
    connection.execute("insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at) values ('w', '/repo', 'repo', 1, 'now', 'now')", []).unwrap();
    connection.execute("insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at) values ('s', 'w', 'chat', '/repo', 'idle', 'now', 'now')", []).unwrap();
    connection.execute("insert into agent_runs (id, session_id, user_message_id, prompt, status, model, started_at, completed_at, error) values ('r2', 's', null, 'second', 'running', null, '2024-01-01T00:00:01.000Z', null, null)", []).unwrap();
    connection.execute("insert into agent_runs (id, session_id, user_message_id, prompt, status, model, started_at, completed_at, error) values ('r1', 's', 'm', 'first', 'failed', 'model', '2024-01-01T00:00:00.000Z', '2024-01-01T00:00:02.000Z', 'boom')", []).unwrap();

    let rows = list_runs_in(&connection, "s").unwrap();
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["id"], "r1");
    assert_eq!(rows[0]["userMessageId"], "m");
    assert_eq!(rows[0]["model"], "model");
    assert_eq!(rows[0]["completedAt"], "2024-01-01T00:00:02.000Z");
    assert_eq!(rows[0]["error"], "boom");
    assert_eq!(rows[1]["id"], "r2");
    assert!(rows[1].get("userMessageId").is_none());
    assert!(rows[1].get("completedAt").is_none());
  }
}
