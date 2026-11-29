use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use modus_ui_contracts::{effective_capabilities, normalize_group_member_capabilities};
use serde_json::Value;
use std::sync::Arc;

pub const AGENTS_PLUGIN_ID: &str = "@modus/agents";
pub const CAPABILITY_LIST: &str = "agents.list";

const CAPABILITIES: [&str; 1] = [CAPABILITY_LIST];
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

enum AgentsCapabilityKind {
  List,
}

struct AgentsCapability {
  kind: AgentsCapabilityKind,
}

impl CapabilityImplementation for AgentsCapability {
  fn execute(&self, context: Value) -> CapabilityFuture<'_> {
    Box::pin(async move {
      if !context.is_null() {
        return Err(PluginError::execution(
          "Invalid IPC payload for agents:list: expected object",
        ));
      }
      match self.kind {
        AgentsCapabilityKind::List => list_agents(),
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
      description: "Agent profile listing capability".to_string(),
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
          kind: AgentsCapabilityKind::List,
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
  fn manifest_exposes_agents_capabilities() {
    assert_eq!(AgentsPlugin::manifest_definition().provides.len(), 1);
  }
}
