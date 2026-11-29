use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use rusqlite::OptionalExtension;
use serde_json::Value;
use std::sync::Arc;

pub const AGENT_SESSIONS_PLUGIN_ID: &str = "@modus/agent-sessions";
pub const CAPABILITY_LIST_ARCHIVED: &str = "agent-sessions.list-archived";
pub const CAPABILITY_PIN: &str = "agent-sessions.pin";
pub const CAPABILITY_RENAME: &str = "agent-sessions.rename";
const CAPABILITIES: [&str; 3] = [CAPABILITY_LIST_ARCHIVED, CAPABILITY_PIN, CAPABILITY_RENAME];

fn invalid(channel: &str) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for {channel}: expected object"))
}

fn column_exists(connection: &rusqlite::Connection, table: &str, column: &str) -> PluginResult<bool> {
  let mut statement = connection
    .prepare(&format!("pragma table_info({table})"))
    .map_err(|error| PluginError::execution(format!("could not inspect agent sessions: {error}")))?;
  let names = statement
    .query_map([], |row| row.get::<_, String>(1))
    .map_err(|error| PluginError::execution(format!("could not inspect agent sessions: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| PluginError::execution(format!("could not inspect agent sessions: {error}")))?;
  Ok(names.iter().any(|name| name == column))
}


fn add_column_if_missing(
  connection: &rusqlite::Connection,
  table: &str,
  column: &str,
  definition: &str,
) -> PluginResult<()> {
  if !column_exists(connection, table, column)? {
    connection
      .execute_batch(&format!("alter table {table} add column {column} {definition}"))
      .map_err(|error| PluginError::execution(format!("could not migrate agent sessions: {error}")))?;
  }
  Ok(())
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
       )",
    )
    .map_err(|error| PluginError::execution(format!("could not initialize agent sessions: {error}")))?;
  Ok(())
}

fn connect() -> PluginResult<rusqlite::Connection> {
  let connection = crate::plugins::sqlite::connect()?;
  ensure_schema(&connection)?;
  Ok(connection)
}

fn parse_json_string_array(text: Option<String>) -> Option<Vec<Value>> {
  let parsed = serde_json::from_str::<Value>(&text?).ok()?;
  let values = parsed.as_array()?;
  Some(
    values
      .iter()
      .filter_map(|value| value.as_str().map(|item| Value::String(item.to_string())))
      .collect(),
  )
}

fn optional_string(row: &rusqlite::Row<'_>, index: usize, target: &mut Value, key: &str) -> rusqlite::Result<()> {
  if let Some(value) = row.get::<_, Option<String>>(index)? {
    target[key] = Value::String(value);
  }
  Ok(())
}

fn session_value(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
  let mut value = serde_json::json!({
    "id": row.get::<_, String>(0)?,
    "workspaceId": row.get::<_, String>(1)?,
    "title": row.get::<_, String>(2)?,
    "cwd": row.get::<_, String>(3)?,
    "status": row.get::<_, String>(4)?,
    "runtime": row.get::<_, String>(5)?,
    "createdAt": row.get::<_, String>(24)?,
    "updatedAt": row.get::<_, String>(25)?,
  });
  optional_string(row, 6, &mut value, "model")?;
  optional_string(row, 7, &mut value, "piSessionId")?;
  optional_string(row, 8, &mut value, "piSessionFile")?;
  optional_string(row, 9, &mut value, "parentSessionId")?;
  optional_string(row, 10, &mut value, "subagentTask")?;
  optional_string(row, 11, &mut value, "subagentType")?;
  optional_string(row, 19, &mut value, "pinnedAt")?;
  optional_string(row, 20, &mut value, "archivedAt")?;
  optional_string(row, 22, &mut value, "agentId")?;
  if row.get::<_, String>(21)? == "group_member" {
    value["kind"] = Value::String("group_member".to_string());
  }
  if row.get::<_, i64>(23)? != 0 {
    value["readOnly"] = Value::Bool(true);
  }
  if row.get::<_, i64>(12)? != 0 {
    value["subagentReadOnly"] = Value::Bool(true);
  }

  let path = row.get::<_, Option<String>>(13)?;
  let branch = row.get::<_, Option<String>>(14)?;
  let base_sha = row.get::<_, Option<String>>(15)?;
  if let (Some(path), Some(branch), Some(base_sha)) = (path, branch, base_sha) {
    let mut worktree = serde_json::json!({
      "path": path,
      "branch": branch,
      "baseSha": base_sha,
      "integrationStatus": row.get::<_, Option<String>>(16)?.unwrap_or_else(|| "running".to_string()),
    });
    if let Some(changed_files) = parse_json_string_array(row.get::<_, Option<String>>(17)?) {
      worktree["changedFiles"] = Value::Array(changed_files);
    }
    if let Some(conflict_files) = parse_json_string_array(row.get::<_, Option<String>>(18)?) {
      worktree["conflictFiles"] = Value::Array(conflict_files);
    }
    value["subagentWorktree"] = worktree;
  }
  Ok(value)
}

const SESSION_COLUMN_NAMES: [(&str, &str); 26] = [
  ("id", "null"),
  ("workspace_id", "null"),
  ("title", "null"),
  ("cwd", "null"),
  ("status", "null"),
  ("runtime", "'pi-sdk'"),
  ("model", "null"),
  ("pi_session_id", "null"),
  ("pi_session_file", "null"),
  ("parent_session_id", "null"),
  ("subagent_task", "null"),
  ("subagent_type", "null"),
  ("subagent_readonly", "0"),
  ("subagent_worktree_path", "null"),
  ("subagent_worktree_branch", "null"),
  ("subagent_worktree_base_sha", "null"),
  ("subagent_integration_status", "null"),
  ("subagent_changed_files_json", "null"),
  ("subagent_conflict_files_json", "null"),
  ("pinned_at", "null"),
  ("archived_at", "null"),
  ("kind", "'chat'"),
  ("agent_id", "null"),
  ("read_only", "0"),
  ("created_at", "null"),
  ("updated_at", "null"),
];

fn session_select_columns(connection: &rusqlite::Connection) -> PluginResult<String> {
  let mut columns = Vec::new();
  for (column, fallback) in SESSION_COLUMN_NAMES {
    if column_exists(connection, "agent_sessions", column)? {
      columns.push(column.to_string());
    } else {
      columns.push(format!("{fallback} as {column}"));
    }
  }
  Ok(columns.join(", "))
}

fn list_archived_in(connection: &rusqlite::Connection, workspace_id: &str) -> PluginResult<Value> {
  ensure_schema(connection)?;
  if !column_exists(connection, "agent_sessions", "archived_at")? {
    return Ok(Value::Array(Vec::new()));
  }
  let columns = session_select_columns(connection)?;
  let parent_filter = if column_exists(connection, "agent_sessions", "parent_session_id")? {
    " and parent_session_id is null"
  } else {
    ""
  };
  let kind_filter = if column_exists(connection, "agent_sessions", "kind")? {
    " and kind = 'chat'"
  } else {
    ""
  };
  let mut statement = connection
    .prepare(&format!(
      "select {columns}
       from agent_sessions
       where workspace_id = ?1 and archived_at is not null{parent_filter}{kind_filter}
       order by archived_at desc"
    ))
    .map_err(|error| PluginError::execution(format!("could not read archived sessions: {error}")))?;
  let rows = statement
    .query_map([workspace_id], session_value)
    .map_err(|error| PluginError::execution(format!("could not read archived sessions: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| PluginError::execution(format!("could not read archived sessions: {error}")))?;
  Ok(Value::Array(rows))
}

fn list_archived(input: &Value) -> PluginResult<Value> {
  let workspace_id = input
    .as_str()
    .map(str::trim)
    .filter(|value| !value.is_empty())
    .ok_or_else(|| invalid("agent:list-archived"))?;
  list_archived_in(&connect()?, workspace_id)
}


fn get_session_in(connection: &rusqlite::Connection, session_id: &str) -> PluginResult<Option<Value>> {
  ensure_schema(connection)?;
  let columns = session_select_columns(connection)?;
  connection
    .query_row(
      &format!(
        "select {columns}
         from agent_sessions
         where id = ?1"
      ),
      [session_id],
      session_value,
    )
    .optional()
    .map_err(|error| PluginError::execution(format!("could not read agent session: {error}")))
}

fn required_trimmed_string<'a>(object: &'a serde_json::Map<String, Value>, key: &str, channel: &str) -> PluginResult<&'a str> {
  object
    .get(key)
    .and_then(Value::as_str)
    .map(str::trim)
    .filter(|value| !value.is_empty())
    .ok_or_else(|| invalid(channel))
}

fn pin(input: &Value) -> PluginResult<Value> {
  let channel = "agent:pin";
  let object = input.as_object().ok_or_else(|| invalid(channel))?;
  let session_id = required_trimmed_string(object, "id", channel)?;
  let pinned = object
    .get("pinned")
    .and_then(Value::as_bool)
    .ok_or_else(|| invalid(channel))?;
  let connection = connect()?;
  add_column_if_missing(&connection, "agent_sessions", "pinned_at", "text")?;
  connection
    .execute(
      "update agent_sessions
       set pinned_at = case when ?2 then strftime('%Y-%m-%dT%H:%M:%fZ', 'now') else null end
       where id = ?1",
      rusqlite::params![session_id, pinned],
    )
    .map_err(|error| PluginError::execution(format!("could not pin agent session: {error}")))?;
  Ok(get_session_in(&connection, session_id)?.unwrap_or(Value::Null))
}

fn rename(input: &Value) -> PluginResult<Value> {
  let channel = "agent:rename";
  let object = input.as_object().ok_or_else(|| invalid(channel))?;
  let session_id = required_trimmed_string(object, "id", channel)?;
  let title = required_trimmed_string(object, "title", channel)?;
  if title.encode_utf16().count() > 200 {
    return Err(invalid(channel));
  }
  let connection = connect()?;
  let Some(mut existing) = get_session_in(&connection, session_id)? else {
    return Ok(Value::Null);
  };
  connection
    .execute("update agent_sessions set title = ?2 where id = ?1", rusqlite::params![session_id, title])
    .map_err(|error| PluginError::execution(format!("could not rename agent session: {error}")))?;
  existing["title"] = Value::String(title.to_string());
  Ok(existing)
}

enum AgentSessionsCapabilityKind {
  ListArchived,
  Pin,
  Rename,
}

struct AgentSessionsCapability {
  kind: AgentSessionsCapabilityKind,
}

impl CapabilityImplementation for AgentSessionsCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      match self.kind {
        AgentSessionsCapabilityKind::ListArchived => list_archived(&context),
        AgentSessionsCapabilityKind::Pin => pin(&context),
        AgentSessionsCapabilityKind::Rename => rename(&context),
      }
    })
  }
}

pub struct AgentSessionsPlugin;

impl AgentSessionsPlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: AGENT_SESSIONS_PLUGIN_ID.to_string(),
      name: "Modus Agent Sessions".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Agent session listing capabilities".to_string(),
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

impl ModusPlugin for AgentSessionsPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| PluginCapabilityProvider {
        capability_id: (*capability).to_string(),
        capability_api_version: "1.0.0".to_string(),
        implementation: Arc::new(AgentSessionsCapability {
          kind: match *capability {
            CAPABILITY_LIST_ARCHIVED => AgentSessionsCapabilityKind::ListArchived,
            CAPABILITY_PIN => AgentSessionsCapabilityKind::Pin,
            _ => AgentSessionsCapabilityKind::Rename,
          },
        }),
      })
      .collect()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn lists_archived_chats_with_full_projection() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    ensure_schema(&connection).unwrap();
    connection.execute_batch(
      "create table agents (id text primary key);
       alter table agent_sessions add column runtime text not null default 'pi-sdk';
       alter table agent_sessions add column model text;
       alter table agent_sessions add column pi_session_id text;
       alter table agent_sessions add column pi_session_file text;
       alter table agent_sessions add column parent_session_id text references agent_sessions(id) on delete cascade;
       alter table agent_sessions add column subagent_task text;
       alter table agent_sessions add column subagent_type text;
       alter table agent_sessions add column subagent_readonly integer not null default 0;
       alter table agent_sessions add column subagent_worktree_path text;
       alter table agent_sessions add column subagent_worktree_branch text;
       alter table agent_sessions add column subagent_worktree_base_sha text;
       alter table agent_sessions add column subagent_integration_status text;
       alter table agent_sessions add column subagent_changed_files_json text;
       alter table agent_sessions add column subagent_conflict_files_json text;
       alter table agent_sessions add column pinned_at text;
       alter table agent_sessions add column archived_at text;
       alter table agent_sessions add column kind text not null default 'chat' check (kind in ('chat','group_member'));
       alter table agent_sessions add column agent_id text references agents(id) on delete set null;
       alter table agent_sessions add column read_only integer not null default 0;",
    ).unwrap();
    connection.execute("insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at) values ('w', '/repo', 'repo', 1, 'now', 'now')", []).unwrap();
    connection.execute("insert into agents (id) values ('agent')", []).unwrap();
    connection.execute(
      "insert into agent_sessions (
         id, workspace_id, title, cwd, status, runtime, model, pi_session_id, pi_session_file,
         parent_session_id, subagent_task, subagent_type, subagent_readonly,
         subagent_worktree_path, subagent_worktree_branch, subagent_worktree_base_sha,
         subagent_integration_status, subagent_changed_files_json, subagent_conflict_files_json,
         pinned_at, archived_at, kind, agent_id, read_only, created_at, updated_at
       ) values (
         's', 'w', 'chat', '/repo', 'idle', 'pi-sdk', 'model', 'pi', 'file',
         null, 'task', 'type', 1,
         '/wt', 'branch', 'sha', null, '[\"a\",2,\"b\"]', '[]',
         null, '2024-01-01T00:00:01.000Z', 'chat', 'agent', 1, 'created', 'updated'
       )",
      [],
    ).unwrap();
    connection.execute(
      "insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at, archived_at, kind)
       values ('group', 'w', 'group', '/repo', 'idle', 'created', 'updated', '2024-01-01T00:00:02.000Z', 'group_member')",
      [],
    ).unwrap();

    let rows = list_archived_in(&connection, "w").unwrap();
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 1);
    let row = &rows[0];
    assert_eq!(row["id"], "s");
    assert_eq!(row["runtime"], "pi-sdk");
    assert_eq!(row["model"], "model");
    assert_eq!(row["subagentReadOnly"], true);
    assert_eq!(row["readOnly"], true);
    assert_eq!(row["subagentWorktree"]["integrationStatus"], "running");
    assert_eq!(row["subagentWorktree"]["changedFiles"], serde_json::json!(["a", "b"]));
    assert_eq!(row["subagentWorktree"]["conflictFiles"], serde_json::json!([]));
    assert!(row.get("kind").is_none());
  }

  #[test]
  fn pin_and_rename_updates_do_not_touch_updated_at() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    ensure_schema(&connection).unwrap();
    add_column_if_missing(&connection, "agent_sessions", "pinned_at", "text").unwrap();
    connection.execute("insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at) values ('w', '/repo', 'repo', 1, 'now', 'now')", []).unwrap();
    connection.execute(
      "insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at)
       values ('s', 'w', 'old', '/repo', 'idle', 'created', 'updated')",
      [],
    ).unwrap();
    connection.execute(
      "update agent_sessions
       set pinned_at = case when ?2 then strftime('%Y-%m-%dT%H:%M:%fZ', 'now') else null end
       where id = ?1",
      rusqlite::params!["s", true],
    ).unwrap();
    connection.execute("update agent_sessions set title = ?2 where id = ?1", rusqlite::params!["s", "new"]).unwrap();
    let row = get_session_in(&connection, "s").unwrap().unwrap();
    assert!(row["pinnedAt"].as_str().unwrap().ends_with('Z'));
    assert_eq!(row["title"], "new");
    assert_eq!(row["updatedAt"], "updated");
  }
}
