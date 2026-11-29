use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use rusqlite::OptionalExtension;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Arc;

pub const AGENT_SESSIONS_PLUGIN_ID: &str = "@modus/agent-sessions";
pub const CAPABILITY_LIST: &str = "agent-sessions.list";
pub const CAPABILITY_LIST_ARCHIVED: &str = "agent-sessions.list-archived";
pub const CAPABILITY_PIN: &str = "agent-sessions.pin";
pub const CAPABILITY_RENAME: &str = "agent-sessions.rename";
pub const CAPABILITY_RESTORE: &str = "agent-sessions.restore";
const CAPABILITIES: [&str; 5] = [CAPABILITY_LIST, CAPABILITY_LIST_ARCHIVED, CAPABILITY_PIN, CAPABILITY_RENAME, CAPABILITY_RESTORE];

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
  connection
    .execute_batch(
      "create table if not exists agent_events (
         event_cursor integer primary key autoincrement,
         id text not null unique,
         session_id text not null references agent_sessions(id) on delete cascade,
         type text not null,
         payload_json text not null,
         created_at text not null
       )",
    )
    .map_err(|error| PluginError::execution(format!("could not initialize agent events: {error}")))?;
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

pub(crate) fn session_select_columns(connection: &rusqlite::Connection) -> PluginResult<String> {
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


pub(crate) fn session_by_id_in(connection: &rusqlite::Connection, session_id: &str) -> PluginResult<Option<Value>> {
  ensure_schema(connection)?;
  let columns = session_select_columns(connection)?;
  let mut statement = connection
    .prepare(&format!("select {columns} from agent_sessions where id = ?1"))
    .map_err(|error| PluginError::execution(format!("could not read agent session: {error}")))?;
  statement
    .query_row([session_id], session_value)
    .optional()
    .map_err(|error| PluginError::execution(format!("could not read agent session: {error}")))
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



#[derive(Default)]
struct ActivitySnapshot {
  event_cursor: i64,
  pending_input_request_ids: Vec<String>,
}

fn activity_snapshots_in(
  connection: &rusqlite::Connection,
  session_ids: &[String],
) -> PluginResult<HashMap<String, ActivitySnapshot>> {
  let mut snapshots = session_ids
    .iter()
    .map(|id| (id.clone(), ActivitySnapshot::default()))
    .collect::<HashMap<_, _>>();
  if session_ids.is_empty() {
    return Ok(snapshots);
  }
  let ids_json = serde_json::to_string(session_ids)
    .map_err(|error| PluginError::execution(format!("could not encode session ids: {error}")))?;
  let mut cursors = connection
    .prepare(
      "select session_id, coalesce(max(rowid), 0) as event_cursor
       from agent_events
       where session_id in (select value from json_each(?1))
       group by session_id",
    )
    .map_err(|error| PluginError::execution(format!("could not read session activity: {error}")))?;
  let cursor_rows = cursors
    .query_map([&ids_json], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)))
    .map_err(|error| PluginError::execution(format!("could not read session activity: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| PluginError::execution(format!("could not read session activity: {error}")))?;
  for (session_id, event_cursor) in cursor_rows {
    if let Some(snapshot) = snapshots.get_mut(&session_id) {
      snapshot.event_cursor = event_cursor;
    }
  }

  let mut pending = connection
    .prepare(
      "select request.session_id, request.type,
              json_extract(request.payload_json, '$.request.id') as request_id
       from agent_events request
       where request.session_id in (select value from json_each(?1))
         and request.type in ('permission.requested', 'question.requested')
         and json_valid(request.payload_json)
         and json_type(request.payload_json, '$.request.id') = 'text'
         and not exists (
           select 1 from agent_events resolution
           where resolution.session_id = request.session_id
             and resolution.rowid > request.rowid
             and resolution.type = case request.type
               when 'permission.requested' then 'permission.resolved'
               else 'question.resolved' end
             and json_valid(resolution.payload_json)
             and json_extract(resolution.payload_json, '$.requestId') =
               json_extract(request.payload_json, '$.request.id')
         )
         and (request.type <> 'question.requested' or not exists (
           select 1 from agent_events boundary
           where boundary.session_id = request.session_id
             and boundary.rowid > request.rowid
             and boundary.type in (
               'run.started', 'run.completed', 'run.failed', 'run.cancelled', 'run.blocked'
             )
         ))
       order by request.session_id, request.rowid",
    )
    .map_err(|error| PluginError::execution(format!("could not read pending session input: {error}")))?;
  let pending_rows = pending
    .query_map([&ids_json], |row| {
      Ok((
        row.get::<_, String>(0)?,
        row.get::<_, String>(1)?,
        row.get::<_, String>(2)?,
      ))
    })
    .map_err(|error| PluginError::execution(format!("could not read pending session input: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| PluginError::execution(format!("could not read pending session input: {error}")))?;
  for (session_id, kind, request_id) in pending_rows {
    let Some(snapshot) = snapshots.get_mut(&session_id) else { continue };
    let prefix = if kind == "permission.requested" { "permission" } else { "question" };
    let id = format!("{prefix}:{request_id}");
    if !snapshot.pending_input_request_ids.contains(&id) {
      snapshot.pending_input_request_ids.push(id);
    }
  }
  Ok(snapshots)
}

fn attach_activity_snapshots(
  connection: &rusqlite::Connection,
  sessions: &mut [Value],
) -> PluginResult<()> {
  let ids = sessions
    .iter()
    .filter_map(|session| session.get("id").and_then(Value::as_str).map(ToOwned::to_owned))
    .collect::<Vec<_>>();
  let snapshots = activity_snapshots_in(connection, &ids)?;
  for session in sessions {
    let Some(id) = session.get("id").and_then(Value::as_str) else { continue };
    let Some(snapshot) = snapshots.get(id) else { continue };
    if snapshot.event_cursor > 0 {
      session["activitySnapshot"] = serde_json::json!({
        "eventCursor": snapshot.event_cursor,
        "pendingInputRequestIds": snapshot.pending_input_request_ids,
      });
    }
  }
  Ok(())
}

fn list_active_in(connection: &rusqlite::Connection, include_session_id: Option<&str>) -> PluginResult<Value> {
  ensure_schema(connection)?;
  let columns = session_select_columns(connection)?;
  let archived_filter = if column_exists(connection, "agent_sessions", "archived_at")? {
    "archived_at is null"
  } else {
    "1 = 1"
  };
  let kind_filter = if column_exists(connection, "agent_sessions", "kind")? {
    " and kind = 'chat'"
  } else {
    ""
  };
  let pinned_order = if column_exists(connection, "agent_sessions", "pinned_at")? {
    "pinned_at is null, pinned_at desc, "
  } else {
    ""
  };
  let mut statement = connection
    .prepare(&format!(
      "select {columns}
       from agent_sessions
       where {archived_filter}{kind_filter}
       order by {pinned_order}updated_at desc"
    ))
    .map_err(|error| PluginError::execution(format!("could not read agent sessions: {error}")))?;
  let mut sessions = statement
    .query_map([], session_value)
    .map_err(|error| PluginError::execution(format!("could not read agent sessions: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| PluginError::execution(format!("could not read agent sessions: {error}")))?;

  if let Some(include_session_id) = include_session_id
    && !sessions.iter().any(|session| session.get("id").and_then(Value::as_str) == Some(include_session_id))
    && let Some(included) = get_session_in(connection, include_session_id)?
    && included.get("kind").and_then(Value::as_str) != Some("group_member")
  {
    sessions.push(included);
  }
  attach_activity_snapshots(connection, &mut sessions)?;
  Ok(Value::Array(sessions))
}

fn list_active(input: &Value) -> PluginResult<Value> {
  let channel = "agent:list";
  let include_session_id = if input.is_null() {
    None
  } else {
    let object = input.as_object().ok_or_else(|| invalid(channel))?;
    match object.get("includeSessionId") {
      None => None,
      Some(value) => Some(
        value
          .as_str()
          .map(str::trim)
          .filter(|value| !value.is_empty())
          .ok_or_else(|| invalid(channel))?,
      ),
    }
  };
  list_active_in(&connect()?, include_session_id)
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

fn restore_tree_in(connection: &rusqlite::Connection, session_id: &str) -> PluginResult<()> {
  if column_exists(connection, "agent_sessions", "parent_session_id")?
    && column_exists(connection, "agent_sessions", "kind")?
  {
    let mut statement = connection
      .prepare(
        "select id from agent_sessions
         where parent_session_id = ?1 and kind = 'chat'
         order by created_at asc, rowid asc",
      )
      .map_err(|error| PluginError::execution(format!("could not restore agent session: {error}")))?;
    let children = statement
      .query_map([session_id], |row| row.get::<_, String>(0))
      .map_err(|error| PluginError::execution(format!("could not restore agent session: {error}")))?
      .collect::<Result<Vec<_>, _>>()
      .map_err(|error| PluginError::execution(format!("could not restore agent session: {error}")))?;
    for child in children {
      restore_tree_in(connection, &child)?;
    }
  }
  connection
    .execute("update agent_sessions set archived_at = null where id = ?1", [session_id])
    .map_err(|error| PluginError::execution(format!("could not restore agent session: {error}")))?;
  Ok(())
}

fn restore(input: &Value) -> PluginResult<Value> {
  let session_id = input
    .as_str()
    .map(str::trim)
    .filter(|value| !value.is_empty())
    .ok_or_else(|| invalid("agent:restore"))?;
  let connection = connect()?;
  add_column_if_missing(&connection, "agent_sessions", "parent_session_id", "text references agent_sessions(id) on delete cascade")?;
  add_column_if_missing(&connection, "agent_sessions", "kind", "text not null default 'chat' check (kind in ('chat','group_member'))")?;
  add_column_if_missing(&connection, "agent_sessions", "archived_at", "text")?;
  restore_tree_in(&connection, session_id)?;
  Ok(Value::Null)
}

enum AgentSessionsCapabilityKind {
  List,
  ListArchived,
  Pin,
  Rename,
  Restore,
}

struct AgentSessionsCapability {
  kind: AgentSessionsCapabilityKind,
}

impl CapabilityImplementation for AgentSessionsCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      match self.kind {
        AgentSessionsCapabilityKind::List => list_active(&context),
        AgentSessionsCapabilityKind::ListArchived => list_archived(&context),
        AgentSessionsCapabilityKind::Pin => pin(&context),
        AgentSessionsCapabilityKind::Rename => rename(&context),
        AgentSessionsCapabilityKind::Restore => restore(&context),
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
      description: "Agent session listing and archival capabilities".to_string(),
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
            CAPABILITY_LIST => AgentSessionsCapabilityKind::List,
            CAPABILITY_LIST_ARCHIVED => AgentSessionsCapabilityKind::ListArchived,
            CAPABILITY_PIN => AgentSessionsCapabilityKind::Pin,
            CAPABILITY_RENAME => AgentSessionsCapabilityKind::Rename,
            _ => AgentSessionsCapabilityKind::Restore,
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
  fn lists_active_sessions_with_include_and_activity_snapshots() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    ensure_schema(&connection).unwrap();
    connection.execute_batch(
      "alter table agent_sessions add column pinned_at text;
       alter table agent_sessions add column archived_at text;
       alter table agent_sessions add column kind text not null default 'chat';",
    ).unwrap();
    connection.execute("insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at) values ('w', '/repo', 'repo', 1, 'now', 'now')", []).unwrap();
    for (id, pinned, archived, kind, updated) in [
      ("plain", None, None, "chat", "2024-01-01T00:00:01.000Z"),
      ("pinned", Some("2024-01-01T00:00:03.000Z"), None, "chat", "2024-01-01T00:00:00.000Z"),
      ("archived", None, Some("2024-01-01T00:00:04.000Z"), "chat", "2024-01-01T00:00:05.000Z"),
      ("group", None, None, "group_member", "2024-01-01T00:00:06.000Z"),
    ] {
      connection.execute(
        "insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at, pinned_at, archived_at, kind)
         values (?1, 'w', ?1, '/repo', 'idle', 'created', ?4, ?2, ?3, ?5)",
        rusqlite::params![id, pinned, archived, updated, kind],
      ).unwrap();
    }
    connection.execute_batch(
      "insert into agent_events (id, session_id, type, payload_json, created_at) values
       ('e1', 'plain', 'permission.requested', '{\"request\":{\"id\":\"p1\"}}', 'now'),
       ('e2', 'plain', 'question.requested', '{\"request\":{\"id\":\"q1\"}}', 'now'),
       ('e3', 'plain', 'run.started', '{\"runId\":\"r\"}', 'now');",
    ).unwrap();

    let rows = list_active_in(&connection, Some("archived")).unwrap();
    let rows = rows.as_array().unwrap();
    let ids = rows.iter().map(|row| row["id"].as_str().unwrap()).collect::<Vec<_>>();
    assert_eq!(ids, ["pinned", "plain", "archived"]);
    let plain = &rows[1];
    assert!(plain["activitySnapshot"]["eventCursor"].as_i64().unwrap() > 0);
    assert_eq!(plain["activitySnapshot"]["pendingInputRequestIds"], serde_json::json!(["permission:p1"]));
    assert!(rows[0].get("activitySnapshot").is_none());
  }

  #[test]
  fn restore_clears_archived_tree_without_touching_group_members() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    ensure_schema(&connection).unwrap();
    add_column_if_missing(&connection, "agent_sessions", "parent_session_id", "text").unwrap();
    add_column_if_missing(&connection, "agent_sessions", "archived_at", "text").unwrap();
    add_column_if_missing(&connection, "agent_sessions", "kind", "text not null default 'chat'").unwrap();
    connection.execute("insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at) values ('w', '/repo', 'repo', 1, 'now', 'now')", []).unwrap();
    for (id, parent, kind) in [
      ("parent", None, "chat"),
      ("child", Some("parent"), "chat"),
      ("grandchild", Some("child"), "chat"),
      ("group", Some("parent"), "group_member"),
    ] {
      connection.execute(
        "insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at, parent_session_id, archived_at, kind)
         values (?1, 'w', ?1, '/repo', 'idle', 'created', 'updated', ?2, 'archived', ?3)",
        rusqlite::params![id, parent, kind],
      ).unwrap();
    }

    restore_tree_in(&connection, "parent").unwrap();
    let rows = connection
      .prepare("select id, archived_at from agent_sessions order by id")
      .unwrap()
      .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)))
      .unwrap()
      .collect::<Result<Vec<_>, _>>()
      .unwrap();
    assert_eq!(
      rows,
      vec![
        ("child".to_string(), None),
        ("grandchild".to_string(), None),
        ("group".to_string(), Some("archived".to_string())),
        ("parent".to_string(), None),
      ],
    );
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
