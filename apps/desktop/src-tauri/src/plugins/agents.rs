use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use modus_ui_contracts::{effective_capabilities, normalize_group_member_capabilities};
use rusqlite::OptionalExtension;
use serde_json::Value;
use std::sync::Arc;

pub const AGENTS_PLUGIN_ID: &str = "@modus/agents";
pub const CAPABILITY_LIST: &str = "agents.list";
pub const CAPABILITY_ARCHIVE: &str = "agents.archive";
pub const CAPABILITY_OPEN_CHAT: &str = "agents.open-chat";

const CAPABILITIES: [&str; 3] = [CAPABILITY_LIST, CAPABILITY_ARCHIVE, CAPABILITY_OPEN_CHAT];
const AGENT_COLUMNS: &str = "id, group_id, name, role, instructions, model_id, default_workspace_id, avatar_face, avatar_color, avatar_shape, template_id, capability_ids_json, supported_task_kinds_json, created_at, updated_at, archived_at, avatar_seed";

fn column_exists(connection: &rusqlite::Connection, table: &str, column: &str) -> PluginResult<bool> {
  let mut statement = connection
    .prepare(&format!("pragma table_info({table})"))
    .map_err(|error| PluginError::execution(format!("could not inspect agents: {error}")))?;
  let names = statement
    .query_map([], |row| row.get::<_, String>(1))
    .map_err(|error| PluginError::execution(format!("could not inspect agents: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| PluginError::execution(format!("could not inspect agents: {error}")))?;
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
      .map_err(|error| PluginError::execution(format!("could not migrate agents: {error}")))?;
  }
  Ok(())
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
       create table if not exists agent_groups (
         id text primary key,
         name text not null,
         workspace_id text references workspaces(id) on delete cascade,
         mode text not null default 'coordinator' check (mode in ('free','coordinator')),
         lead_session_id text references agent_sessions(id) on delete set null,
         created_at text not null,
         updated_at text not null
       );
       create index if not exists idx_agent_groups_workspace
         on agent_groups(workspace_id, updated_at desc);
       create table if not exists agents (
         id text primary key,
         group_id text references agent_groups(id) on delete cascade,
         name text not null collate nocase,
         role text not null default '',
         instructions text not null default '',
         model_id text,
         default_workspace_id text references workspaces(id) on delete set null,
         avatar_face text not null check (avatar_face in ('happy','curious','sleepy','wink','focused','cheeky','calm','bright')),
         avatar_color text not null check (avatar_color in ('red','orange','amber','lime','green','teal','sky','blue','violet','pink','rose','fuchsia','indigo','cyan','emerald','yellow','stone','slate','coral','mint','grape','navy')),
         avatar_shape text not null check (avatar_shape in ('circle','squircle','roundedSquare','hexagon','capsule','blob','diamond','shield','triangle','pentagon')),
         template_id text,
         capability_ids_json text not null default '[]',
         supported_task_kinds_json text not null default '[]',
         created_at text not null,
         updated_at text not null,
         archived_at text,
         avatar_seed text,
         unique (group_id, name)
       )",
    )
    .map_err(|error| PluginError::execution(format!("could not initialize agents: {error}")))?;
  add_column_if_missing(connection, "agent_sessions", "runtime", "text not null default 'pi-sdk'")?;
  add_column_if_missing(connection, "agent_sessions", "model", "text")?;
  add_column_if_missing(connection, "agent_sessions", "kind", "text not null default 'chat' check (kind in ('chat','group_member'))")?;
  add_column_if_missing(connection, "agent_sessions", "agent_id", "text references agents(id) on delete set null")?;
  add_column_if_missing(connection, "agent_sessions", "read_only", "integer not null default 0")?;
  add_column_if_missing(connection, "agents", "capability_ids_json", "text not null default '[]'")?;
  add_column_if_missing(connection, "agents", "supported_task_kinds_json", "text not null default '[]'")?;
  add_column_if_missing(connection, "agents", "avatar_seed", "text")?;
  Ok(())
}

fn connect() -> PluginResult<rusqlite::Connection> {
  let connection = crate::plugins::sqlite::connect()?;
  ensure_schema(&connection)?;
  Ok(connection)
}

fn parse_json_column(row: &rusqlite::Row<'_>, index: usize) -> PluginResult<Value> {
  let text = row
    .get::<_, Option<String>>(index)
    .map_err(|error| PluginError::execution(format!("Agent data could not be read: {error}")))?;
  serde_json::from_str(text.as_deref().unwrap_or("[]"))
    .map_err(|error| PluginError::execution(format!("Agent data could not be read: {error}")))
}

fn handled_capabilities(row: &rusqlite::Row<'_>) -> PluginResult<Value> {
  let capability_ids = parse_json_column(row, 11)?;
  let supported_task_kinds = parse_json_column(row, 12)?;
  let saved = normalize_group_member_capabilities(&serde_json::json!({
    "capabilityIds": capability_ids,
    "supportedTaskKinds": supported_task_kinds,
  }))
  .map_err(|error| PluginError::execution(format!("Agent data could not be read: {error}")))?;
  let mut input = serde_json::json!({
    "capabilityIds": saved.get("capabilityIds").cloned().unwrap_or(Value::Null),
    "supportedTaskKinds": saved.get("supportedTaskKinds").cloned().unwrap_or(Value::Null),
    "role": row.get::<_, String>(3).map_err(|error| PluginError::execution(format!("Agent data could not be read: {error}")))?,
  });
  if let Some(template_id) = row
    .get::<_, Option<String>>(10)
    .map_err(|error| PluginError::execution(format!("Agent data could not be read: {error}")))?
  {
    input["templateId"] = Value::String(template_id);
  }
  Ok(effective_capabilities(&input))
}

fn agent_value(row: &rusqlite::Row<'_>) -> PluginResult<Value> {
  let capabilities = handled_capabilities(row)?;
  let mut value = capabilities.as_object().cloned().unwrap_or_default();
  value.insert("id".to_string(), Value::String(row.get::<_, String>(0).map_err(|error| PluginError::execution(format!("Agent data could not be read: {error}")))?));
  if let Some(group_id) = row.get::<_, Option<String>>(1).map_err(|error| PluginError::execution(format!("Agent data could not be read: {error}")))? {
    value.insert("groupId".to_string(), Value::String(group_id));
  }
  value.insert("name".to_string(), Value::String(row.get::<_, String>(2).map_err(|error| PluginError::execution(format!("Agent data could not be read: {error}")))?));
  value.insert("role".to_string(), Value::String(row.get::<_, String>(3).map_err(|error| PluginError::execution(format!("Agent data could not be read: {error}")))?));
  value.insert("instructions".to_string(), Value::String(row.get::<_, String>(4).map_err(|error| PluginError::execution(format!("Agent data could not be read: {error}")))?));
  if let Some(model_id) = row.get::<_, Option<String>>(5).map_err(|error| PluginError::execution(format!("Agent data could not be read: {error}")))? {
    value.insert("modelId".to_string(), Value::String(model_id));
  }
  if let Some(default_workspace_id) = row.get::<_, Option<String>>(6).map_err(|error| PluginError::execution(format!("Agent data could not be read: {error}")))? {
    value.insert("defaultWorkspaceId".to_string(), Value::String(default_workspace_id));
  }
  value.insert("avatarFace".to_string(), Value::String(row.get::<_, String>(7).map_err(|error| PluginError::execution(format!("Agent data could not be read: {error}")))?));
  value.insert("avatarColor".to_string(), Value::String(row.get::<_, String>(8).map_err(|error| PluginError::execution(format!("Agent data could not be read: {error}")))?));
  value.insert("avatarShape".to_string(), Value::String(row.get::<_, String>(9).map_err(|error| PluginError::execution(format!("Agent data could not be read: {error}")))?));
  let avatar_seed = row
    .get::<_, Option<String>>(16)
    .map_err(|error| PluginError::execution(format!("Agent data could not be read: {error}")))?
    .filter(|seed| !seed.is_empty());
  value.insert("avatarSeed".to_string(), avatar_seed.map(Value::String).unwrap_or(Value::Null));
  if let Some(template_id) = row.get::<_, Option<String>>(10).map_err(|error| PluginError::execution(format!("Agent data could not be read: {error}")))? {
    value.insert("templateId".to_string(), Value::String(template_id));
  }
  value.insert("createdAt".to_string(), Value::String(row.get::<_, String>(13).map_err(|error| PluginError::execution(format!("Agent data could not be read: {error}")))?));
  value.insert("updatedAt".to_string(), Value::String(row.get::<_, String>(14).map_err(|error| PluginError::execution(format!("Agent data could not be read: {error}")))?));
  if let Some(archived_at) = row.get::<_, Option<String>>(15).map_err(|error| PluginError::execution(format!("Agent data could not be read: {error}")))? {
    value.insert("archivedAt".to_string(), Value::String(archived_at));
  }
  Ok(Value::Object(value))
}

fn list_agents_in(connection: &rusqlite::Connection) -> PluginResult<Value> {
  ensure_schema(connection)?;
  let mut statement = connection
    .prepare(&format!(
      "select {AGENT_COLUMNS} from agents order by name collate nocase, id"
    ))
    .map_err(|error| PluginError::execution(format!("could not read agents: {error}")))?;
  let rows = statement
    .query_map([], |row| agent_value(row).map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error))))
    .map_err(|error| PluginError::execution(format!("could not read agents: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| PluginError::execution(format!("could not read agents: {error}")))?;
  Ok(Value::Array(rows))
}

fn list_agents() -> PluginResult<Value> {
  list_agents_in(&connect()?)
}

fn group_error(code: &str, message: impl std::fmt::Display) -> PluginError {
  PluginError::execution(format!("[group-error:{code}] {message}"))
}

fn object_input<'a>(input: &'a Value, channel: &str, keys: &[&str]) -> PluginResult<&'a serde_json::Map<String, Value>> {
  let object = input.as_object().ok_or_else(|| {
    PluginError::execution(format!("Invalid IPC payload for {channel}: expected object"))
  })?;
  if object.keys().any(|key| !keys.contains(&key.as_str())) {
    return Err(PluginError::execution(format!(
      "Invalid IPC payload for {channel}: expected object"
    )));
  }
  Ok(object)
}

fn required_id(object: &serde_json::Map<String, Value>, channel: &str) -> PluginResult<String> {
  object
    .get("id")
    .and_then(Value::as_str)
    .map(str::trim)
    .filter(|value| !value.is_empty() && value.encode_utf16().count() <= 128)
    .map(ToOwned::to_owned)
    .ok_or_else(|| PluginError::execution(format!("Invalid IPC payload for {channel}: expected object")))
}

fn sqlite_now(connection: &rusqlite::Connection) -> PluginResult<String> {
  connection
    .query_row("select strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| row.get(0))
    .map_err(|error| PluginError::execution(format!("could not timestamp agent archive: {error}")))
}

fn name_owner(connection: &rusqlite::Connection, name: &str) -> PluginResult<Option<String>> {
  connection
    .query_row(
      "select id from agents where name = ?1 and group_id is null and archived_at is null",
      [name],
      |row| row.get(0),
    )
    .optional()
    .map_err(|error| PluginError::execution(format!("could not read agents: {error}")))
}

fn suffixed_agent_name(base: &str, n: usize) -> String {
  let suffix = format!(" {n}");
  let suffix_units = suffix.encode_utf16().count();
  let base_units: Vec<u16> = base.encode_utf16().collect();
  let keep = 80usize.saturating_sub(suffix_units).min(base_units.len());
  let prefix = String::from_utf16_lossy(&base_units[..keep]);
  format!("{}{}", prefix.trim_end(), suffix)
}

fn archive_agent_in(connection: &rusqlite::Connection, input: &Value) -> PluginResult<Value> {
  let object = object_input(input, "agents:archive", &["id", "archived"])?;
  let id = required_id(object, "agents:archive")?;
  let archived = object.get("archived").and_then(Value::as_bool).ok_or_else(|| {
    PluginError::execution("Invalid IPC payload for agents:archive: expected object")
  })?;
  let transaction = crate::plugins::sqlite::immediate_transaction(connection)
    .map_err(|error| PluginError::execution(format!("could not read agents: {error}")))?;
  let row = connection
    .query_row(
      "select name, group_id, archived_at, updated_at from agents where id = ?1",
      [&id],
      |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?, row.get::<_, Option<String>>(2)?, row.get::<_, String>(3)?)),
    )
    .optional()
    .map_err(|error| PluginError::execution(format!("could not read agents: {error}")))?
    .ok_or_else(|| group_error("agent-not-found", format!("Agent not found: {id}")))?;
  let (name, group_id, archived_at, updated_at) = row;
  if archived || archived_at.is_none() {
    let next_archived_at = if archived {
      match archived_at {
        Some(value) => Some(value),
        None => Some(sqlite_now(connection)?),
      }
    } else {
      None
    };
    connection
      .execute("update agents set archived_at = ?1 where id = ?2", rusqlite::params![next_archived_at, id])
      .map_err(|error| PluginError::execution(format!("could not archive agent: {error}")))?;
    let agents = list_agents_in(connection)?;
    transaction
      .commit()
      .map_err(|error| PluginError::execution(format!("could not archive agent: {error}")))?;
    return Ok(agents);
  }

  let mut next_name = name.clone();
  if group_id.is_none() && name_owner(connection, &name)?.is_some() {
    let mut n = 2usize;
    while name_owner(connection, &suffixed_agent_name(&name, n))?.is_some() {
      n += 1;
    }
    next_name = suffixed_agent_name(&name, n);
  }
  let now = sqlite_now(connection)?;
  let next_updated_at = if next_name == name { updated_at } else { now };
  connection
    .execute(
      "update agents set archived_at = null, name = ?1, updated_at = ?2 where id = ?3",
      rusqlite::params![next_name, next_updated_at, id],
    )
    .map_err(|error| PluginError::execution(format!("could not restore agent: {error}")))?;
  if next_name != name {
    connection
      .execute(
        "update agent_sessions set title = ?1 where agent_id = ?2 and kind = 'chat' and read_only = 0",
        rusqlite::params![next_name, id],
      )
      .map_err(|error| PluginError::execution(format!("could not restore agent: {error}")))?;
  }
  let agents = list_agents_in(connection)?;
  transaction
    .commit()
    .map_err(|error| PluginError::execution(format!("could not restore agent: {error}")))?;
  Ok(agents)
}

fn archive_agent(input: &Value) -> PluginResult<Value> {
  archive_agent_in(&connect()?, input)
}

fn open_chat_in(connection: &rusqlite::Connection, input: &Value) -> PluginResult<Value> {
  let object = object_input(input, "agents:open-chat", &["id"])?;
  let id = required_id(object, "agents:open-chat")?;
  let transaction = crate::plugins::sqlite::immediate_transaction(connection)
    .map_err(|error| PluginError::execution(format!("could not read agents: {error}")))?;
  let agent = connection
    .query_row(
      "select name, model_id, default_workspace_id from agents where id = ?1",
      [&id],
      |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?, row.get::<_, Option<String>>(2)?)),
    )
    .optional()
    .map_err(|error| PluginError::execution(format!("could not read agents: {error}")))?
    .ok_or_else(|| group_error("agent-not-found", format!("Agent not found: {id}")))?;
  let (name, model_id, default_workspace_id) = agent;
  if let Some(session_id) = connection
    .query_row(
      "select id from agent_sessions
       where agent_id = ?1 and kind = 'chat' and read_only = 0
       order by updated_at desc, id desc limit 1",
      [&id],
      |row| row.get::<_, String>(0),
    )
    .optional()
    .map_err(|error| PluginError::execution(format!("could not read agent chat: {error}")))?
  {
    return crate::plugins::agent_sessions::session_by_id_in(connection, &session_id)?
      .ok_or_else(|| group_error("session-not-found", format!("Session not found: {session_id}")));
  }

  let project = if let Some(workspace_id) = default_workspace_id {
    connection
      .query_row(
        "select id, root_path from workspaces where id = ?1",
        [workspace_id],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
      )
      .optional()
      .map_err(|error| PluginError::execution(format!("could not read agent workspace: {error}")))?
  } else {
    None
  };
  let (workspace_id, root_path) = match project {
    Some(project) => project,
    None => {
      let inbox = crate::plugins::workspaces::ensure_chats_workspace_in(connection)?;
      (
        inbox.get("id").and_then(Value::as_str).unwrap_or_default().to_string(),
        inbox.get("rootPath").and_then(Value::as_str).unwrap_or_default().to_string(),
      )
    }
  };
  let session_id = crate::plugins::uuid::random_uuid();
  let timestamp = sqlite_now(connection)?;
  connection
    .execute(
      "insert into agent_sessions
         (id, workspace_id, title, cwd, status, runtime, model, kind, agent_id, created_at, updated_at)
       values (?1, ?2, ?3, ?4, 'idle', 'pi-sdk', ?5, 'chat', ?6, ?7, ?7)",
      rusqlite::params![session_id, workspace_id, name, root_path, model_id, id, timestamp],
    )
    .map_err(|error| PluginError::execution(format!("could not create agent chat: {error}")))?;
  let session = crate::plugins::agent_sessions::session_by_id_in(connection, &session_id)?
    .ok_or_else(|| group_error("session-not-found", format!("Session not found: {session_id}")))?;
  transaction
    .commit()
    .map_err(|error| PluginError::execution(format!("could not create agent chat: {error}")))?;
  Ok(session)
}

fn open_chat(input: &Value) -> PluginResult<Value> {
  open_chat_in(&connect()?, input)
}

enum AgentsCapabilityKind {
  List,
  Archive,
  OpenChat,
}

struct AgentsCapability {
  kind: AgentsCapabilityKind,
}

impl CapabilityImplementation for AgentsCapability {
  fn execute(&self, context: Value) -> CapabilityFuture<'_> {
    Box::pin(async move {
      match self.kind {
        AgentsCapabilityKind::List => {
          if !context.is_null() {
            return Err(PluginError::execution(
              "Invalid IPC payload for agents:list: expected object",
            ));
          }
          list_agents()
        }
        AgentsCapabilityKind::Archive => archive_agent(&context),
        AgentsCapabilityKind::OpenChat => open_chat(&context),
      }
    })
  }
}

pub struct AgentsPlugin;

impl AgentsPlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: AGENTS_PLUGIN_ID.to_string(),
      name: "Modus Agents".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Agent profile list, archive, and chat capabilities".to_string(),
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

impl ModusPlugin for AgentsPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| PluginCapabilityProvider {
        capability_id: (*capability).to_string(),
        capability_api_version: "1.0.0".to_string(),
        implementation: Arc::new(AgentsCapability {
          kind: match *capability {
            CAPABILITY_LIST => AgentsCapabilityKind::List,
            CAPABILITY_ARCHIVE => AgentsCapabilityKind::Archive,
            _ => AgentsCapabilityKind::OpenChat,
          },
        }),
      })
      .collect()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn insert_agent(connection: &rusqlite::Connection, id: &str, name: &str) {
    ensure_schema(connection).unwrap();
    connection
      .execute(
        "insert into agents (
           id, group_id, name, role, instructions, model_id, default_workspace_id,
           avatar_face, avatar_color, avatar_shape, template_id,
           capability_ids_json, supported_task_kinds_json, created_at, updated_at, archived_at, avatar_seed
         ) values (?1, null, ?2, 'Builder', '', null, null,
           'happy', 'blue', 'circle', null, ?3, ?4, '2025-01-01T00:00:00.000Z', '2025-01-02T00:00:00.000Z', null, null)",
        rusqlite::params![id, name, "[\"docs\",\"implement\"]", "[\"code\",\"docs\"]"],
      )
      .unwrap();
  }

  #[test]
  fn lists_agents_in_case_insensitive_name_order_with_projection() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_agent(&connection, "b", "zeta");
    insert_agent(&connection, "a", "Alpha");
    let rows = list_agents_in(&connection).unwrap();
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["id"], "a");
    assert_eq!(rows[0]["capabilityIds"], serde_json::json!(["implement", "docs"]));
    assert_eq!(rows[0]["supportedTaskKinds"], serde_json::json!(["code", "docs"]));
    assert_eq!(rows[0]["avatarSeed"], Value::Null);
    assert!(rows[0].get("groupId").is_none());
    assert!(rows[0].get("archivedAt").is_none());
    assert_eq!(rows[1]["id"], "b");
  }

  #[test]
  fn falls_back_to_role_capabilities_when_saved_lists_are_incomplete() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    ensure_schema(&connection).unwrap();
    connection
      .execute(
        "insert into agents (
           id, group_id, name, role, instructions, model_id, default_workspace_id,
           avatar_face, avatar_color, avatar_shape, template_id,
           capability_ids_json, supported_task_kinds_json, created_at, updated_at, archived_at, avatar_seed
         ) values ('fallback', null, 'Fallback', 'Builder', '', null, null,
           'happy', 'blue', 'circle', null, '[]', '[]', '2025-01-01T00:00:00.000Z', '2025-01-02T00:00:00.000Z', null, '')",
        [],
      )
      .unwrap();
    let rows = list_agents_in(&connection).unwrap();
    assert!(rows[0]["capabilityIds"].as_array().unwrap().len() > 0);
    assert!(rows[0]["supportedTaskKinds"].as_array().unwrap().len() > 0);
  }

  #[test]
  fn rejects_invalid_saved_capabilities() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    ensure_schema(&connection).unwrap();
    connection
      .execute(
        "insert into agents (
           id, group_id, name, role, instructions, model_id, default_workspace_id,
           avatar_face, avatar_color, avatar_shape, template_id,
           capability_ids_json, supported_task_kinds_json, created_at, updated_at, archived_at, avatar_seed
         ) values ('bad', null, 'Bad', 'Builder', '', null, null,
           'happy', 'blue', 'circle', null, '[\"unknown\"]', '[]', '2025-01-01T00:00:00.000Z', '2025-01-02T00:00:00.000Z', null, null)",
        [],
      )
      .unwrap();
    assert!(list_agents_in(&connection).is_err());
  }


  #[test]
  fn archives_idempotently_and_restores_with_deduped_name() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_agent(&connection, "a", "Alpha");
    let first = archive_agent_in(&connection, &serde_json::json!({"id":"a","archived":true})).unwrap();
    let archived_at = first.as_array().unwrap()[0]["archivedAt"].as_str().unwrap().to_string();
    let second = archive_agent_in(&connection, &serde_json::json!({"id":" a ","archived":true})).unwrap();
    assert_eq!(second.as_array().unwrap()[0]["archivedAt"], archived_at);

    insert_agent(&connection, "b", "Alpha");
    let restored = archive_agent_in(&connection, &serde_json::json!({"id":"a","archived":false})).unwrap();
    let rows = restored.as_array().unwrap();
    let restored_row = rows.iter().find(|row| row["id"] == "a").unwrap();
    assert_eq!(restored_row["name"], "Alpha 2");
    assert!(restored_row.get("archivedAt").is_none());
  }

  #[test]
  fn archive_rejects_unknown_or_missing_agents_and_bad_input() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    ensure_schema(&connection).unwrap();
    let error = archive_agent_in(&connection, &serde_json::json!({"id":"missing","archived":true})).unwrap_err();
    assert!(error.to_string().contains("[group-error:agent-not-found] Agent not found: missing"));
    assert!(archive_agent_in(&connection, &serde_json::json!({"id":"missing","archived":true,"extra":1})).is_err());
    assert!(archive_agent_in(&connection, &serde_json::json!({"id":"missing"})).is_err());
  }


  #[test]
  fn opens_and_reuses_agent_chat_in_default_workspace() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    ensure_schema(&connection).unwrap();
    connection
      .execute(
        "insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at)
         values ('w', '/repo', 'Repo', 1, '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z')",
        [],
      )
      .unwrap();
    insert_agent(&connection, "a", "Alpha");
    connection
      .execute("update agents set model_id = 'model', default_workspace_id = 'w' where id = 'a'", [])
      .unwrap();

    let opened = open_chat_in(&connection, &serde_json::json!({"id":" a "})).unwrap();
    assert_eq!(opened["workspaceId"], "w");
    assert_eq!(opened["title"], "Alpha");
    assert_eq!(opened["cwd"], "/repo");
    assert_eq!(opened["status"], "idle");
    assert_eq!(opened["runtime"], "pi-sdk");
    assert_eq!(opened["model"], "model");
    assert_eq!(opened["agentId"], "a");
    assert!(opened.get("kind").is_none());
    assert!(opened.get("readOnly").is_none());

    let reopened = open_chat_in(&connection, &serde_json::json!({"id":"a"})).unwrap();
    assert_eq!(reopened["id"], opened["id"]);
  }

  #[test]
  fn open_chat_looks_up_the_existing_chat_under_the_write_lock() {
    let path = std::env::temp_dir().join(format!("modus-open-chat-lock-{}.sqlite", crate::plugins::uuid::random_uuid()));
    let holder = rusqlite::Connection::open(&path).unwrap();
    ensure_schema(&holder).unwrap();
    holder
      .execute(
        "insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at)
         values ('w', '/repo', 'Repo', 1, '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z')",
        [],
      )
      .unwrap();
    insert_agent(&holder, "a", "Alpha");
    holder.execute("update agents set default_workspace_id = 'w' where id = 'a'", []).unwrap();
    let opened = open_chat_in(&holder, &serde_json::json!({"id":"a"})).unwrap();

    let contender = rusqlite::Connection::open(&path).unwrap();
    contender.busy_timeout(std::time::Duration::ZERO).unwrap();
    let lock = crate::plugins::sqlite::immediate_transaction(&holder).unwrap();
    let error = open_chat_in(&contender, &serde_json::json!({"id":"a"})).unwrap_err();
    assert!(error.to_string().contains("could not read agents"), "{error}");
    drop(lock);
    assert_eq!(open_chat_in(&contender, &serde_json::json!({"id":"a"})).unwrap()["id"], opened["id"]);
    let _ = std::fs::remove_file(&path);
  }

  #[test]
  fn open_chat_rejects_missing_agents_and_bad_input() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    ensure_schema(&connection).unwrap();
    let error = open_chat_in(&connection, &serde_json::json!({"id":"missing"})).unwrap_err();
    assert!(error.to_string().contains("[group-error:agent-not-found] Agent not found: missing"));
    assert!(open_chat_in(&connection, &serde_json::json!({"id":"missing","extra":true})).is_err());
  }

  #[test]
  fn manifest_exposes_agents_capabilities() {
    assert_eq!(AgentsPlugin::manifest_definition().provides.len(), 3);
  }
}
