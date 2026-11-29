use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::sync::Arc;

pub const AUTOMATIONS_PLUGIN_ID: &str = "@modus/automations";
pub const CAPABILITY_LIST: &str = "automations.list";
pub const CAPABILITY_GET: &str = "automations.get";
pub const CAPABILITY_HISTORY: &str = "automations.history";

const CAPABILITIES: [&str; 3] = [CAPABILITY_LIST, CAPABILITY_GET, CAPABILITY_HISTORY];
const DEFINITION_COLUMNS: &str = "id, revision, name, instruction, schedule_json, time_zone, next_occurrence_at, workspace_id, cwd, agent_id, provider_id, model_id, thinking_level, thinking_variant, enabled, created_at, updated_at, deleted_at";
const EXECUTION_COLUMNS: &str = "id, automation_id, automation_revision, trigger_key, trigger_kind, scheduled_for, config_snapshot_json, status, session_id, run_id, created_at, started_at, completed_at, error, missed_first, missed_last, missed_count";

fn invalid(channel: &str) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for {channel}: expected object"))
}

fn corrupt(message: &str) -> PluginError {
  PluginError::execution(message.to_string())
}

pub(crate) fn ensure_schema(connection: &rusqlite::Connection) -> PluginResult<()> {
  connection
    .execute_batch(
      "create table if not exists automations (
         id text primary key,
         revision integer not null check(revision >= 1),
         name text not null check(length(name) between 1 and 120),
         instruction text not null check(length(instruction) between 1 and 65536),
         schedule_json text not null,
         time_zone text not null,
         next_occurrence_at text,
         workspace_id text not null,
         cwd text not null,
         agent_id text,
         provider_id text not null,
         model_id text not null,
         thinking_level text not null,
         thinking_variant text,
         enabled integer not null check(enabled in (0, 1)),
         created_at text not null,
         updated_at text not null,
         deleted_at text
       );
       create index if not exists idx_automations_due
         on automations(enabled, next_occurrence_at) where deleted_at is null;

       create table if not exists automation_executions (
         id text primary key,
         automation_id text not null references automations(id) on delete restrict,
         automation_revision integer not null check(automation_revision >= 1),
         trigger_key text not null unique,
         trigger_kind text not null check(trigger_kind in ('scheduled', 'manual', 'missed_interval')),
         scheduled_for text,
         config_snapshot_json text not null,
         status text not null check(status in (
           'claimed', 'running', 'waiting_for_you', 'cancelling', 'cleanup_failed',
           'completed', 'failed', 'cancelled', 'interrupted', 'skipped', 'missed'
         )),
         session_id text,
         run_id text,
         created_at text not null,
         started_at text,
         completed_at text,
         error text,
         missed_first text,
         missed_last text,
         missed_count integer check(missed_count is null or missed_count > 0)
       );
       create index if not exists idx_automation_executions_history
         on automation_executions(automation_id, created_at desc);
       create index if not exists idx_automation_executions_active
         on automation_executions(status) where status in (
           'claimed', 'running', 'waiting_for_you', 'cancelling', 'cleanup_failed'
         );",
    )
    .map_err(|error| PluginError::execution(format!("could not initialize automations: {error}")))?;
  Ok(())
}

fn connect() -> PluginResult<rusqlite::Connection> {
  let connection = crate::plugins::sqlite::connect()?;
  ensure_schema(&connection)?;
  Ok(connection)
}

fn utf16_len(value: &str) -> usize {
  value.encode_utf16().count()
}

fn object<'a>(input: &'a Value, channel: &str, keys: &[&str]) -> PluginResult<&'a serde_json::Map<String, Value>> {
  let object = input.as_object().ok_or_else(|| invalid(channel))?;
  if object.keys().any(|key| !keys.contains(&key.as_str())) {
    return Err(invalid(channel));
  }
  Ok(object)
}

fn required_trimmed_string(
  object: &serde_json::Map<String, Value>,
  key: &str,
  max_len: usize,
  channel: &str,
) -> PluginResult<String> {
  let value = object
    .get(key)
    .and_then(Value::as_str)
    .map(str::trim)
    .filter(|value| !value.is_empty() && utf16_len(value) <= max_len)
    .ok_or_else(|| invalid(channel))?;
  Ok(value.to_string())
}

fn optional_limit(object: &serde_json::Map<String, Value>, channel: &str) -> PluginResult<i64> {
  let Some(value) = object.get("limit") else {
    return Ok(100);
  };
  let number = value.as_f64().ok_or_else(|| invalid(channel))?;
  if number.fract() != 0.0 || !(1.0..=500.0).contains(&number) {
    return Err(invalid(channel));
  }
  Ok(number as i64)
}

fn definition_value(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
  let schedule_text: String = row.get(4)?;
  let schedule = serde_json::from_str::<Value>(&schedule_text).unwrap_or(Value::Null);
  let thinking_variant: Option<String> = row.get(13)?;
  let deleted_at: Option<String> = row.get(17)?;
  let mut value = serde_json::json!({
    "id": row.get::<_, String>(0)?,
    "revision": row.get::<_, i64>(1)?,
    "name": row.get::<_, String>(2)?,
    "instruction": row.get::<_, String>(3)?,
    "schedule": schedule,
    "timeZone": row.get::<_, String>(5)?,
    "nextOccurrenceAt": row.get::<_, Option<String>>(6)?,
    "workspaceId": row.get::<_, String>(7)?,
    "cwd": row.get::<_, String>(8)?,
    "agentId": row.get::<_, Option<String>>(9)?,
    "providerId": row.get::<_, String>(10)?,
    "modelId": row.get::<_, String>(11)?,
    "thinkingLevel": row.get::<_, String>(12)?,
    "enabled": row.get::<_, i64>(14)? == 1,
    "createdAt": row.get::<_, String>(15)?,
    "updatedAt": row.get::<_, String>(16)?,
  });
  if thinking_variant.as_deref().is_some_and(|item| !item.is_empty()) {
    value["thinkingVariant"] = Value::String(thinking_variant.unwrap_or_default());
  }
  if deleted_at.as_deref().is_some_and(|item| !item.is_empty()) {
    value["deletedAt"] = Value::String(deleted_at.unwrap_or_default());
  }
  Ok(value)
}

fn map_definition(row: &rusqlite::Row<'_>) -> PluginResult<Value> {
  let schedule_text = row
    .get::<_, String>(4)
    .map_err(|error| PluginError::execution(format!("Automation data could not be read: {error}")))?;
  if serde_json::from_str::<Value>(&schedule_text).is_err() {
    return Err(corrupt("Automation data could not be read."));
  }
  definition_value(row)
    .map_err(|error| PluginError::execution(format!("Automation data could not be read: {error}")))
}

fn execution_value(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
  let config_text: String = row.get(6)?;
  let config = serde_json::from_str::<Value>(&config_text).unwrap_or(Value::Null);
  let error: Option<String> = row.get(13)?;
  let missed_first: Option<String> = row.get(14)?;
  let missed_last: Option<String> = row.get(15)?;
  let missed_count: Option<i64> = row.get(16)?;
  let mut value = serde_json::json!({
    "id": row.get::<_, String>(0)?,
    "automationId": row.get::<_, String>(1)?,
    "automationRevision": row.get::<_, i64>(2)?,
    "triggerKey": row.get::<_, String>(3)?,
    "triggerKind": row.get::<_, String>(4)?,
    "scheduledFor": row.get::<_, Option<String>>(5)?,
    "config": config,
    "status": row.get::<_, String>(7)?,
    "sessionId": row.get::<_, Option<String>>(8)?,
    "runId": row.get::<_, Option<String>>(9)?,
    "createdAt": row.get::<_, String>(10)?,
    "startedAt": row.get::<_, Option<String>>(11)?,
    "completedAt": row.get::<_, Option<String>>(12)?,
  });
  if error.as_deref().is_some_and(|item| !item.is_empty()) {
    value["error"] = Value::String(error.unwrap_or_default());
  }
  if missed_first.as_deref().is_some_and(|item| !item.is_empty()) {
    value["missedFirst"] = Value::String(missed_first.unwrap_or_default());
  }
  if missed_last.as_deref().is_some_and(|item| !item.is_empty()) {
    value["missedLast"] = Value::String(missed_last.unwrap_or_default());
  }
  if missed_count.is_some_and(|count| count != 0) {
    value["missedCount"] = serde_json::json!(missed_count.unwrap_or_default());
  }
  Ok(value)
}

fn map_execution(row: &rusqlite::Row<'_>) -> PluginResult<Value> {
  let config_text = row
    .get::<_, String>(6)
    .map_err(|error| PluginError::execution(format!("Automation execution data could not be read: {error}")))?;
  if serde_json::from_str::<Value>(&config_text).is_err() {
    return Err(corrupt("Automation execution data could not be read."));
  }
  execution_value(row)
    .map_err(|error| PluginError::execution(format!("Automation execution data could not be read: {error}")))
}

fn list_definitions_in(connection: &rusqlite::Connection) -> PluginResult<Value> {
  ensure_schema(connection)?;
  let sql = format!(
    "select {DEFINITION_COLUMNS} from automations where deleted_at is null order by name collate nocase, id"
  );
  let mut statement = connection
    .prepare(&sql)
    .map_err(|error| PluginError::execution(format!("could not read automations: {error}")))?;
  let rows = statement
    .query_map([], |row| Ok(map_definition(row)))
    .map_err(|error| PluginError::execution(format!("could not read automations: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| PluginError::execution(format!("could not read automations: {error}")))?
    .into_iter()
    .collect::<PluginResult<Vec<_>>>()?;
  Ok(Value::Array(rows))
}

fn get_definition_in(connection: &rusqlite::Connection, id: &str) -> PluginResult<Value> {
  ensure_schema(connection)?;
  let sql = format!("select {DEFINITION_COLUMNS} from automations where id = ?1 and deleted_at is null");
  let mut statement = connection
    .prepare(&sql)
    .map_err(|error| PluginError::execution(format!("could not read automation: {error}")))?;
  let mut rows = statement
    .query_map([id], |row| Ok(map_definition(row)))
    .map_err(|error| PluginError::execution(format!("could not read automation: {error}")))?;
  match rows.next() {
    Some(Ok(Ok(value))) => Ok(value),
    Some(Ok(Err(error))) => Err(error),
    Some(Err(error)) => Err(PluginError::execution(format!("could not read automation: {error}"))),
    None => Ok(Value::Null),
  }
}

fn list_history_in(connection: &rusqlite::Connection, automation_id: &str, limit: i64) -> PluginResult<Value> {
  ensure_schema(connection)?;
  let sql = format!(
    "select {EXECUTION_COLUMNS} from automation_executions where automation_id = ?1 order by created_at desc, id desc limit ?2"
  );
  let mut statement = connection
    .prepare(&sql)
    .map_err(|error| PluginError::execution(format!("could not read automation history: {error}")))?;
  let rows = statement
    .query_map(rusqlite::params![automation_id, limit], |row| Ok(map_execution(row)))
    .map_err(|error| PluginError::execution(format!("could not read automation history: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| PluginError::execution(format!("could not read automation history: {error}")))?
    .into_iter()
    .collect::<PluginResult<Vec<_>>>()?;
  Ok(Value::Array(rows))
}

fn list_definitions(_input: &Value) -> PluginResult<Value> {
  list_definitions_in(&connect()?)
}

fn get_definition(input: &Value) -> PluginResult<Value> {
  let object = object(input, "automation:get", &["id"])?;
  let id = required_trimmed_string(object, "id", 128, "automation:get")?;
  get_definition_in(&connect()?, &id)
}

fn list_history(input: &Value) -> PluginResult<Value> {
  let object = object(input, "automation:history", &["id", "limit"])?;
  let id = required_trimmed_string(object, "id", 128, "automation:history")?;
  let limit = optional_limit(object, "automation:history")?;
  list_history_in(&connect()?, &id, limit)
}

#[derive(Clone, Copy)]
enum AutomationsCapabilityKind {
  List,
  Get,
  History,
}

struct AutomationsCapability {
  kind: AutomationsCapabilityKind,
}

impl CapabilityImplementation for AutomationsCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      match self.kind {
        AutomationsCapabilityKind::List => list_definitions(&context),
        AutomationsCapabilityKind::Get => get_definition(&context),
        AutomationsCapabilityKind::History => list_history(&context),
      }
    })
  }
}

pub struct AutomationsPlugin;

impl AutomationsPlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: AUTOMATIONS_PLUGIN_ID.to_string(),
      name: "Modus Automations".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Automation definition and execution-history read capabilities".to_string(),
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

impl ModusPlugin for AutomationsPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| PluginCapabilityProvider {
        capability_id: (*capability).to_string(),
        capability_api_version: "1.0.0".to_string(),
        implementation: Arc::new(AutomationsCapability {
          kind: match *capability {
            CAPABILITY_LIST => AutomationsCapabilityKind::List,
            CAPABILITY_GET => AutomationsCapabilityKind::Get,
            _ => AutomationsCapabilityKind::History,
          },
        }),
      })
      .collect()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn insert_definition(connection: &rusqlite::Connection) {
    ensure_schema(connection).unwrap();
    connection
      .execute(
        "insert into automations (
           id, revision, name, instruction, schedule_json, time_zone, next_occurrence_at,
           workspace_id, cwd, agent_id, provider_id, model_id, thinking_level, thinking_variant,
           enabled, created_at, updated_at, deleted_at
         ) values (
           'a', 2, 'Daily', 'Summarize', '{\"kind\":\"daily\",\"localTime\":\"09:00\"}',
           'America/Sao_Paulo', null, 'workspace', '/repo', null, 'openai', 'model', 'minimal',
           'fast', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:01.000Z', null
         )",
        [],
      )
      .unwrap();
  }

  #[test]
  fn lists_definitions_with_exact_optional_projection() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);

    let rows = list_definitions_in(&connection).unwrap();
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["id"], "a");
    assert_eq!(rows[0]["revision"], 2);
    assert_eq!(rows[0]["schedule"]["kind"], "daily");
    assert_eq!(rows[0]["nextOccurrenceAt"], Value::Null);
    assert_eq!(rows[0]["agentId"], Value::Null);
    assert_eq!(rows[0]["thinkingVariant"], "fast");
    assert_eq!(rows[0]["enabled"], true);
    assert!(rows[0].get("deletedAt").is_none());
  }

  #[test]
  fn reads_null_when_definition_is_missing_or_deleted() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    assert_eq!(get_definition_in(&connection, "missing").unwrap(), Value::Null);
    connection
      .execute("update automations set deleted_at = '2026-01-02T00:00:00.000Z' where id = 'a'", [])
      .unwrap();
    assert_eq!(get_definition_in(&connection, "a").unwrap(), Value::Null);
  }

  #[test]
  fn lists_history_in_reverse_creation_order_with_optional_fields() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    for (id, created, error, missed_count) in [
      ("e1", "2026-01-01T00:00:00.000Z", Some("boom"), None),
      ("e2", "2026-01-01T00:00:01.000Z", None, Some(2)),
    ] {
      connection
        .execute(
          "insert into automation_executions (
             id, automation_id, automation_revision, trigger_key, trigger_kind, scheduled_for,
             config_snapshot_json, status, session_id, run_id, created_at, started_at, completed_at,
             error, missed_first, missed_last, missed_count
           ) values (?1, 'a', 2, ?1, 'manual', null, '{\"name\":\"Daily\"}', 'failed', null, null, ?2, null, ?2, ?3, null, null, ?4)",
          rusqlite::params![id, created, error, missed_count],
        )
        .unwrap();
    }

    let rows = list_history_in(&connection, "a", 500).unwrap();
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["id"], "e2");
    assert_eq!(rows[0]["config"]["name"], "Daily");
    assert_eq!(rows[0]["missedCount"], 2);
    assert!(rows[0].get("error").is_none());
    assert_eq!(rows[1]["id"], "e1");
    assert_eq!(rows[1]["error"], "boom");
    assert!(rows[1].get("missedCount").is_none());
  }

  #[test]
  fn validates_strict_trimmed_history_input() {
    let input = serde_json::json!({"id":" a ","limit":2.0});
    let parsed = object(&input, "automation:history", &["id", "limit"]).unwrap();
    assert_eq!(required_trimmed_string(parsed, "id", 128, "automation:history").unwrap(), "a");
    assert_eq!(optional_limit(parsed, "automation:history").unwrap(), 2);
    assert!(object(&serde_json::json!({"id":"a","extra":true}), "automation:history", &["id", "limit"]).is_err());
    assert!(optional_limit(
      object(&serde_json::json!({"id":"a","limit":0}), "automation:history", &["id", "limit"]).unwrap(),
      "automation:history",
    ).is_err());
  }
}
