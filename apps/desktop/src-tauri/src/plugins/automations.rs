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
pub const CAPABILITY_DELETE: &str = "automations.delete";
pub const CAPABILITY_SET_ENABLED: &str = "automations.set-enabled";
pub const CAPABILITY_CREATE: &str = "automations.create";
pub const CAPABILITY_UPDATE: &str = "automations.update";
pub const CAPABILITY_NEXT_OCCURRENCE: &str = "automations.next-occurrence";

const CAPABILITIES: [&str; 8] = [
  CAPABILITY_LIST,
  CAPABILITY_GET,
  CAPABILITY_HISTORY,
  CAPABILITY_DELETE,
  CAPABILITY_SET_ENABLED,
  CAPABILITY_CREATE,
  CAPABILITY_UPDATE,
  CAPABILITY_NEXT_OCCURRENCE,
];
const DELETE_CHANNEL: &str = "automation:delete";
const SET_ENABLED_CHANNEL: &str = "automation:set-enabled";
/// Sidecar channel that evaluates `nextAutomationOccurrence` in the TypeScript runtime.
const NEXT_OCCURRENCE_CHANNEL: &str = "automation:next-occurrence";
/// Sidecar channels that parse, resource-validate, and normalize a create/update into a write plan.
const PLAN_CREATE_CHANNEL: &str = "automation:plan-create";
const PLAN_UPDATE_CHANNEL: &str = "automation:plan-update";
/// Sidecar channel that publishes `definitions-changed` and reschedules the TypeScript runtime.
const DEFINITIONS_CHANGED_CHANNEL: &str = "automation:definitions-changed";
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

fn zod_type_name(value: Option<&Value>) -> &'static str {
  match value {
    None => "undefined",
    Some(Value::Null) => "null",
    Some(Value::Bool(_)) => "boolean",
    Some(Value::Number(_)) => "number",
    Some(Value::String(_)) => "string",
    Some(Value::Array(_)) => "array",
    Some(Value::Object(_)) => "object",
  }
}

fn zod_error(channel: &str, issues: &[String]) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for {channel}: {}", issues.join(", ")))
}

fn require_object<'a>(input: Option<&'a Value>, channel: &str) -> PluginResult<&'a serde_json::Map<String, Value>> {
  input.and_then(Value::as_object).ok_or_else(|| {
    zod_error(
      channel,
      &[format!("Invalid input: expected object, received {}", zod_type_name(input))],
    )
  })
}

/// Mirrors `z.string().trim().min(1)` with an optional `.max(n)`, counting UTF-16 units like JS.
fn trimmed_string_field(
  object: &serde_json::Map<String, Value>,
  key: &str,
  max: Option<usize>,
  issues: &mut Vec<String>,
) -> Option<String> {
  match object.get(key) {
    Some(Value::String(value)) => {
      let trimmed = crate::plugins::agent_event_page::js_trim(value);
      let length = utf16_len(trimmed);
      if length < 1 {
        issues.push("Too small: expected string to have >=1 characters".to_string());
      } else if let Some(max) = max.filter(|max| length > *max) {
        issues.push(format!("Too big: expected string to have <={max} characters"));
      } else {
        return Some(trimmed.to_string());
      }
    }
    other => issues.push(format!("Invalid input: expected string, received {}", zod_type_name(other))),
  }
  None
}

fn boolean_field(object: &serde_json::Map<String, Value>, key: &str, issues: &mut Vec<String>) -> Option<bool> {
  match object.get(key) {
    Some(Value::Bool(value)) => Some(*value),
    other => {
      issues.push(format!("Invalid input: expected boolean, received {}", zod_type_name(other)));
      None
    }
  }
}

fn unknown_keys_issue(object: &serde_json::Map<String, Value>, allowed: &[&str], issues: &mut Vec<String>) {
  let unknown = object
    .keys()
    .filter(|key| !allowed.contains(&key.as_str()))
    .map(|key| format!("\"{key}\""))
    .collect::<Vec<_>>();
  if !unknown.is_empty() {
    let label = if unknown.len() == 1 { "key" } else { "keys" };
    issues.push(format!("Unrecognized {label}: {}", unknown.join(", ")));
  }
}

/// Mirrors `z.object({ id: z.string().trim().min(1).max(128) }).strict()` issue messages and order.
fn parse_id_input(input: Option<&Value>, channel: &str) -> PluginResult<String> {
  let object = require_object(input, channel)?;
  let mut issues = Vec::new();
  let id = trimmed_string_field(object, "id", Some(128), &mut issues);
  unknown_keys_issue(object, &["id"], &mut issues);
  match id {
    Some(id) if issues.is_empty() => Ok(id),
    _ => Err(zod_error(channel, &issues)),
  }
}

/// Mirrors `workspaceIdSchema.extend({ enabled: z.boolean() }).strict()`; `id` has no max length.
fn parse_set_enabled_input(input: Option<&Value>, channel: &str) -> PluginResult<(String, bool)> {
  let object = require_object(input, channel)?;
  let mut issues = Vec::new();
  let id = trimmed_string_field(object, "id", None, &mut issues);
  let enabled = boolean_field(object, "enabled", &mut issues);
  unknown_keys_issue(object, &["id", "enabled"], &mut issues);
  match (id, enabled) {
    (Some(id), Some(enabled)) if issues.is_empty() => Ok((id, enabled)),
    _ => Err(zod_error(channel, &issues)),
  }
}

fn now_timestamp(connection: &rusqlite::Connection) -> PluginResult<String> {
  connection
    .query_row("select strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| row.get(0))
    .map_err(|error| PluginError::execution(format!("could not timestamp automation: {error}")))
}

const WRITE_ATTEMPTS: usize = 8;

/// Mirrors `AutomationStore.setEnabled` while keeping it atomic against sidecar writers
/// (`claimOccurrence`, missed-interval reconciliation), which Node's event loop used to serialize.
/// Schedule evaluation runs outside the lock because a fallback sidecar call must not
/// wait on a held lock; the write then happens in an IMMEDIATE transaction only if the row is
/// unchanged since the snapshot the math used, otherwise the attempt is recomputed.
fn set_enabled_in(
  connection: &mut rusqlite::Connection,
  id: &str,
  enabled: bool,
  mut next_occurrence: impl FnMut(&Value, &Value, &str) -> PluginResult<Value>,
) -> PluginResult<Value> {
  let write_error = |error: rusqlite::Error| PluginError::execution(format!("could not update automation: {error}"));
  for _ in 0..WRITE_ATTEMPTS {
    let snapshot = get_definition_in(connection, id)?;
    if snapshot.is_null() {
      return Err(corrupt("Automation not found."));
    }
    let timestamp = now_timestamp(connection)?;
    let next_occurrence_at = if enabled {
      match next_occurrence(&snapshot["schedule"], &snapshot["timeZone"], &timestamp)? {
        value @ (Value::Null | Value::String(_)) => value,
        _ => return Err(PluginError::execution("could not schedule automation: invalid next occurrence")),
      }
    } else {
      Value::Null
    };
    let transaction = connection
      .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
      .map_err(write_error)?;
    let current = get_definition_in(&transaction, id)?;
    if current.is_null() {
      return Err(corrupt("Automation not found."));
    }
    if current != snapshot {
      continue;
    }
    transaction
      .execute(
        "update automations set revision = revision + 1, enabled = ?1, next_occurrence_at = ?2, updated_at = ?3
         where id = ?4 and deleted_at is null",
        rusqlite::params![enabled, next_occurrence_at.as_str(), timestamp, id],
      )
      .map_err(write_error)?;
    let definition = get_definition_in(&transaction, id)?;
    transaction.commit().map_err(write_error)?;
    return Ok(definition);
  }
  Err(corrupt("This automation changed. Reload it and try again."))
}

/// Column values from `AutomationStore.planCreate`/`planUpdate` (`AutomationWritePlan`).
struct WritePlan {
  id: String,
  expected_revision: Option<i64>,
  name: String,
  instruction: String,
  schedule_json: String,
  time_zone: String,
  next_occurrence_at: Option<String>,
  workspace_id: String,
  cwd: String,
  agent_id: Option<String>,
  provider_id: String,
  model_id: String,
  thinking_level: String,
  thinking_variant: Option<String>,
  enabled: bool,
  timestamp: String,
}

fn parse_write_plan(value: &Value) -> PluginResult<WritePlan> {
  let invalid = || PluginError::execution("could not save automation: invalid write plan");
  let text = |key: &str| value.get(key).and_then(Value::as_str).map(str::to_string).ok_or_else(invalid);
  let optional_text = |key: &str| match value.get(key) {
    Some(Value::Null) => Ok(None),
    Some(Value::String(text)) => Ok(Some(text.clone())),
    _ => Err(invalid()),
  };
  Ok(WritePlan {
    id: text("id")?,
    expected_revision: match value.get("expectedRevision") {
      Some(Value::Null) => None,
      Some(revision) => Some(revision.as_i64().ok_or_else(invalid)?),
      None => return Err(invalid()),
    },
    name: text("name")?,
    instruction: text("instruction")?,
    schedule_json: text("scheduleJson")?,
    time_zone: text("timeZone")?,
    next_occurrence_at: optional_text("nextOccurrenceAt")?,
    workspace_id: text("workspaceId")?,
    cwd: text("cwd")?,
    agent_id: optional_text("agentId")?,
    provider_id: text("providerId")?,
    model_id: text("modelId")?,
    thinking_level: text("thinkingLevel")?,
    thinking_variant: optional_text("thinkingVariant")?,
    enabled: value.get("enabled").and_then(Value::as_bool).ok_or_else(invalid)?,
    timestamp: text("timestamp")?,
  })
}

/// The raw renderer payload, forwarded so the sidecar applies the exact Zod schema.
fn sidecar_payload(input: &Value) -> Vec<Value> {
  wire_input(input).cloned().into_iter().collect()
}

/// Mirrors the insert in `AutomationStore.createDefinition` for a sidecar-validated plan.
fn create_in(connection: &mut rusqlite::Connection, plan: &WritePlan) -> PluginResult<Value> {
  ensure_schema(connection)?;
  let write_error = |error: rusqlite::Error| PluginError::execution(format!("could not create automation: {error}"));
  let transaction = connection
    .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
    .map_err(write_error)?;
  transaction
    .execute(
      "insert into automations (
         id, revision, name, instruction, schedule_json, time_zone, next_occurrence_at,
         workspace_id, cwd, agent_id, provider_id, model_id, thinking_level, thinking_variant,
         enabled, created_at, updated_at
       ) values (?1, 1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15)",
      rusqlite::params![
        plan.id,
        plan.name,
        plan.instruction,
        plan.schedule_json,
        plan.time_zone,
        plan.next_occurrence_at,
        plan.workspace_id,
        plan.cwd,
        plan.agent_id,
        plan.provider_id,
        plan.model_id,
        plan.thinking_level,
        plan.thinking_variant,
        plan.enabled,
        plan.timestamp,
      ],
    )
    .map_err(write_error)?;
  let definition = get_definition_in(&transaction, &plan.id)?;
  transaction.commit().map_err(write_error)?;
  if definition.is_null() {
    return Err(corrupt("Automation not found."));
  }
  Ok(definition)
}

/// Mirrors `AutomationStore.updateDefinition` atomically against sidecar writers, like
/// `set_enabled_in`: the sidecar plans from the row outside the lock, and the plan is written only
/// if that row is unchanged; otherwise it is re-planned (and a changed revision then surfaces as
/// the store's revision conflict).
fn update_in(
  connection: &mut rusqlite::Connection,
  id: &str,
  mut plan_update: impl FnMut() -> PluginResult<Value>,
) -> PluginResult<Value> {
  let write_error = |error: rusqlite::Error| PluginError::execution(format!("could not update automation: {error}"));
  for _ in 0..WRITE_ATTEMPTS {
    let snapshot = get_definition_in(connection, id)?;
    let plan = parse_write_plan(&plan_update()?)?;
    let Some(expected_revision) = plan.expected_revision.filter(|_| plan.id == id) else {
      return Err(PluginError::execution("could not update automation: invalid write plan"));
    };
    let transaction = connection
      .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
      .map_err(write_error)?;
    if get_definition_in(&transaction, id)? != snapshot {
      continue;
    }
    transaction
      .execute(
        "update automations set revision = revision + 1, name = ?1, instruction = ?2, schedule_json = ?3,
           time_zone = ?4, next_occurrence_at = ?5, workspace_id = ?6, cwd = ?7, agent_id = ?8,
           provider_id = ?9, model_id = ?10, thinking_level = ?11, thinking_variant = ?12, updated_at = ?13
         where id = ?14 and revision = ?15 and deleted_at is null",
        rusqlite::params![
          plan.name,
          plan.instruction,
          plan.schedule_json,
          plan.time_zone,
          plan.next_occurrence_at,
          plan.workspace_id,
          plan.cwd,
          plan.agent_id,
          plan.provider_id,
          plan.model_id,
          plan.thinking_level,
          plan.thinking_variant,
          plan.timestamp,
          id,
          expected_revision,
        ],
      )
      .map_err(write_error)?;
    let definition = get_definition_in(&transaction, id)?;
    transaction.commit().map_err(write_error)?;
    if definition.is_null() {
      return Err(corrupt("Automation not found."));
    }
    return Ok(definition);
  }
  Err(corrupt("This automation changed. Reload it and try again."))
}

fn create_definition(input: &Value) -> PluginResult<Value> {
  let plan = parse_write_plan(&crate::plugins::sidecar_rpc::invoke(PLAN_CREATE_CHANNEL, sidecar_payload(input))?)?;
  if plan.expected_revision.is_some() {
    return Err(PluginError::execution("could not create automation: invalid write plan"));
  }
  let definition = create_in(&mut connect()?, &plan)?;
  crate::plugins::sidecar_rpc::invoke(DEFINITIONS_CHANGED_CHANNEL, Vec::new())?;
  Ok(definition)
}

fn update_definition(input: &Value) -> PluginResult<Value> {
  // Only locates the row to snapshot; the sidecar's Zod parse stays authoritative for the payload.
  let id = wire_input(input)
    .and_then(|payload| payload.get("id"))
    .and_then(Value::as_str)
    .map(|id| crate::plugins::agent_event_page::js_trim(id).to_string())
    .unwrap_or_default();
  let args = sidecar_payload(input);
  let definition = update_in(&mut connect()?, &id, || {
    crate::plugins::sidecar_rpc::invoke(PLAN_UPDATE_CHANNEL, args.clone())
  })?;
  crate::plugins::sidecar_rpc::invoke(DEFINITIONS_CHANGED_CHANNEL, Vec::new())?;
  Ok(definition)
}

/// Evaluates schedule math in Rust for standards-compliant inputs. Invalid or loosely
/// Date.parse-able inputs fall back to the sidecar so the unchecked IPC contract keeps
/// exact JavaScript/Intl edge behavior while the runtime still owns that implementation.
fn next_occurrence_fallback(schedule: &Value, time_zone: &Value, after: &Value) -> PluginResult<Value> {
  crate::plugins::sidecar_rpc::invoke(
    NEXT_OCCURRENCE_CHANNEL,
    vec![serde_json::json!({ "schedule": schedule, "timeZone": time_zone, "after": after })],
  )
}

fn next_occurrence_value(schedule: &Value, time_zone: &Value, after: &str) -> PluginResult<Value> {
  let after_value = Value::String(after.to_string());
  let Some(time_zone) = time_zone.as_str() else {
    return next_occurrence_fallback(schedule, time_zone, &after_value);
  };
  match modus_ui_contracts::next_automation_occurrence(schedule, time_zone, after) {
    Ok(value) => Ok(value),
    Err(_) => next_occurrence_fallback(schedule, &Value::String(time_zone.to_string()), &after_value),
  }
}

fn next_occurrence(input: &Value) -> PluginResult<Value> {
  let Some(payload) = wire_input(input).and_then(Value::as_object) else {
    return next_occurrence_fallback(&Value::Null, &Value::Null, &Value::Null);
  };
  let schedule = payload.get("schedule").unwrap_or(&Value::Null);
  let time_zone = payload.get("timeZone").unwrap_or(&Value::Null);
  let after = payload.get("after").unwrap_or(&Value::Null);
  let Some(after_text) = after.as_str() else {
    return next_occurrence_fallback(schedule, time_zone, after);
  };
  next_occurrence_value(schedule, time_zone, after_text)
}

fn set_enabled(input: &Value) -> PluginResult<Value> {
  let (id, enabled) = parse_set_enabled_input(wire_input(input), SET_ENABLED_CHANNEL)?;
  let definition = set_enabled_in(&mut connect()?, &id, enabled, |schedule, time_zone, after| {
    next_occurrence_value(schedule, time_zone, after)
  })?;
  crate::plugins::sidecar_rpc::invoke(DEFINITIONS_CHANGED_CHANNEL, Vec::new())?;
  Ok(definition)
}

fn delete_definition_in(connection: &mut rusqlite::Connection, id: &str) -> PluginResult<()> {
  ensure_schema(connection)?;
  let transaction = connection
    .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
    .map_err(|error| PluginError::execution(format!("could not delete automation: {error}")))?;
  if get_definition_in(&transaction, id)?.is_null() {
    return Err(corrupt("Automation not found."));
  }
  let active = transaction
    .query_row(
      "select exists(select 1 from automation_executions where status in (
         'claimed', 'running', 'waiting_for_you', 'cancelling', 'cleanup_failed'
       ) and automation_id = ?1)",
      [id],
      |row| row.get::<_, bool>(0),
    )
    .map_err(|error| PluginError::execution(format!("could not delete automation: {error}")))?;
  if active {
    return Err(corrupt("Stop this automation and wait for it to finish before deleting it."));
  }
  transaction
    .execute(
      "update automations set revision = revision + 1, enabled = 0, next_occurrence_at = null,
         deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       where id = ?1 and deleted_at is null",
      [id],
    )
    .map_err(|error| PluginError::execution(format!("could not delete automation: {error}")))?;
  transaction
    .commit()
    .map_err(|error| PluginError::execution(format!("could not delete automation: {error}")))
}

fn delete_definition(input: &Value) -> PluginResult<Value> {
  let id = parse_id_input(wire_input(input), DELETE_CHANNEL)?;
  delete_definition_in(&mut connect()?, &id)?;
  // The TypeScript runtime still owns the scheduler timer and renderer event delivery.
  crate::plugins::sidecar_rpc::invoke(DEFINITIONS_CHANGED_CHANNEL, Vec::new())?;
  Ok(Value::Null)
}

/// Tauri delivers a missing command argument as the `__modus_undefined` wrapper below.
fn wire_input(input: &Value) -> Option<&Value> {
  match input.get(UNDEFINED_INPUT_KEY) {
    Some(Value::Bool(true)) if input.as_object().is_some_and(|object| object.len() == 1) => None,
    _ => Some(input),
  }
}

pub const UNDEFINED_INPUT_KEY: &str = "__modus_undefined_input";

#[derive(Clone, Copy)]
enum AutomationsCapabilityKind {
  List,
  Get,
  History,
  Delete,
  SetEnabled,
  Create,
  Update,
  NextOccurrence,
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
        AutomationsCapabilityKind::Delete => {
          crate::plugins::sidecar_rpc::run_blocking(move || delete_definition(&context)).await
        }
        AutomationsCapabilityKind::SetEnabled => {
          crate::plugins::sidecar_rpc::run_blocking(move || set_enabled(&context)).await
        }
        AutomationsCapabilityKind::Create => {
          crate::plugins::sidecar_rpc::run_blocking(move || create_definition(&context)).await
        }
        AutomationsCapabilityKind::Update => {
          crate::plugins::sidecar_rpc::run_blocking(move || update_definition(&context)).await
        }
        AutomationsCapabilityKind::NextOccurrence => {
          crate::plugins::sidecar_rpc::run_blocking(move || next_occurrence(&context)).await
        }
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
      description: "Automation definition reads, execution history, and definition mutation capabilities".to_string(),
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
            CAPABILITY_DELETE => AutomationsCapabilityKind::Delete,
            CAPABILITY_SET_ENABLED => AutomationsCapabilityKind::SetEnabled,
            CAPABILITY_CREATE => AutomationsCapabilityKind::Create,
            CAPABILITY_UPDATE => AutomationsCapabilityKind::Update,
            CAPABILITY_NEXT_OCCURRENCE => AutomationsCapabilityKind::NextOccurrence,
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
  fn evaluates_next_occurrence_in_rust_for_daily_and_weekly_schedules() {
    let daily = serde_json::json!({
      "schedule": {"kind": "daily", "localTime": "09:15"},
      "timeZone": "UTC",
      "after": "2025-01-10T09:15:00.000Z"
    });
    assert_eq!(next_occurrence(&daily).unwrap(), "2025-01-11T09:15:00.000Z");

    let weekly = serde_json::json!({
      "schedule": {"kind": "weekly", "daysOfWeek": [1], "localTime": "09:00"},
      "timeZone": "America/New_York",
      "after": "2025-01-12T12:00:00.000Z"
    });
    assert_eq!(next_occurrence(&weekly).unwrap(), "2025-01-13T14:00:00.000Z");
  }

  #[test]
  fn elapsed_once_schedules_return_null() {
    let once = serde_json::json!({
      "schedule": {"kind": "once", "at": "2025-01-10T09:15:00.000Z"},
      "timeZone": "UTC",
      "after": "2025-01-10T09:15:00.000Z"
    });
    assert_eq!(next_occurrence(&once).unwrap(), Value::Null);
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

  fn deleted_state(connection: &rusqlite::Connection) -> (i64, i64, Option<String>, Option<String>, Option<String>) {
    connection
      .query_row(
        "select revision, enabled, next_occurrence_at, deleted_at, updated_at from automations where id = 'a'",
        [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
      )
      .unwrap()
  }

  #[test]
  fn soft_deletes_with_store_transitions() {
    let mut connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    connection
      .execute("update automations set next_occurrence_at = '2026-02-01T12:00:00.000Z' where id = 'a'", [])
      .unwrap();
    delete_definition_in(&mut connection, "a").unwrap();
    let (revision, enabled, next, deleted_at, updated_at) = deleted_state(&connection);
    assert_eq!((revision, enabled, next), (3, 0, None));
    let deleted_at = deleted_at.unwrap();
    assert_eq!(deleted_at.len(), "2026-01-01T00:00:00.000Z".len());
    assert!(deleted_at.ends_with('Z'));
    assert_eq!(Some(deleted_at), updated_at);
    assert_eq!(get_definition_in(&connection, "a").unwrap(), Value::Null);
    assert!(delete_definition_in(&mut connection, "a").unwrap_err().to_string().contains("Automation not found."));
  }

  #[test]
  fn refuses_to_delete_with_an_active_execution_and_leaves_the_row() {
    let mut connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    for (status, blocks) in [("completed", false), ("cleanup_failed", true)] {
      connection.execute("delete from automation_executions", []).unwrap();
      connection
        .execute(
          "insert into automation_executions (
             id, automation_id, automation_revision, trigger_key, trigger_kind, config_snapshot_json,
             status, created_at
           ) values ('e', 'a', 2, 'manual:a:1', 'manual', '{}', ?1, '2026-01-01T00:00:00.000Z')",
          [status],
        )
        .unwrap();
      if blocks {
        let error = delete_definition_in(&mut connection, "a").unwrap_err().to_string();
        assert!(error.contains("Stop this automation and wait for it to finish before deleting it."));
        assert_eq!(deleted_state(&connection).0, 2);
      }
    }
  }

  #[test]
  fn reports_corrupt_definitions_like_the_store() {
    let mut connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    connection.execute("update automations set schedule_json = '{' where id = 'a'", []).unwrap();
    let error = delete_definition_in(&mut connection, "a").unwrap_err().to_string();
    assert!(error.contains("Automation data could not be read."));
    assert_eq!(deleted_state(&connection).0, 2);
  }

  #[test]
  fn validates_delete_input_with_zod_messages() {
    let message = |input: Option<Value>| {
      parse_id_input(input.as_ref(), DELETE_CHANNEL)
        .map_err(|error| error.to_string())
    };
    let prefix = "Invalid IPC payload for automation:delete: ";
    for (input, expected) in [
      (None, "Invalid input: expected object, received undefined"),
      (Some(Value::Null), "Invalid input: expected object, received null"),
      (Some(serde_json::json!("x")), "Invalid input: expected object, received string"),
      (Some(serde_json::json!([])), "Invalid input: expected object, received array"),
      (Some(serde_json::json!({})), "Invalid input: expected string, received undefined"),
      (Some(serde_json::json!({"id":1})), "Invalid input: expected string, received number"),
      (Some(serde_json::json!({"id":"  "})), "Too small: expected string to have >=1 characters"),
      (Some(serde_json::json!({"id":"a".repeat(129)})), "Too big: expected string to have <=128 characters"),
      (Some(serde_json::json!({"id":" a ","x":1})), "Unrecognized key: \"x\""),
      (Some(serde_json::json!({"x":1,"y":2})), "Invalid input: expected string, received undefined, Unrecognized keys: \"x\", \"y\""),
      (Some(serde_json::json!({"id":"","x":1})), "Too small: expected string to have >=1 characters, Unrecognized key: \"x\""),
    ] {
      let error = message(input).unwrap_err();
      assert!(error.ends_with(&format!("{prefix}{expected}")), "{error}");
    }
    assert_eq!(message(Some(serde_json::json!({"id":" a "}))).unwrap(), "a");
    assert_eq!(message(Some(serde_json::json!({"id":"é".repeat(128)}))).unwrap().chars().count(), 128);
    assert!(wire_input(&serde_json::json!({ UNDEFINED_INPUT_KEY: true })).is_none());
    assert!(wire_input(&serde_json::json!({"id":"a"})).is_some());
  }

  #[test]
  fn sets_enabled_with_store_transitions_and_bridged_schedule_math() {
    let mut connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    let mut seen = None;
    let enabled = set_enabled_in(&mut connection, "a", true, |schedule, time_zone, after| {
      seen = Some((schedule.clone(), time_zone.clone(), after.to_string()));
      Ok(Value::String("2026-02-01T12:00:00.000Z".to_string()))
    })
    .unwrap();
    let (schedule, time_zone, after) = seen.unwrap();
    assert_eq!(schedule, get_definition_in(&connection, "a").unwrap()["schedule"]);
    assert_eq!(time_zone, enabled["timeZone"]);
    assert_eq!(after.len(), "2026-01-01T00:00:00.000Z".len());
    assert_eq!((enabled["revision"].as_i64(), enabled["enabled"].as_bool()), (Some(3), Some(true)));
    assert_eq!(enabled["nextOccurrenceAt"], "2026-02-01T12:00:00.000Z");
    assert_eq!(enabled["updatedAt"], Value::String(after));

    let disabled = set_enabled_in(&mut connection, "a", false, |_, _, _| panic!("disabling never schedules")).unwrap();
    assert_eq!((disabled["revision"].as_i64(), disabled["enabled"].as_bool()), (Some(4), Some(false)));
    assert!(disabled.get("nextOccurrenceAt").is_none_or(Value::is_null));
  }

  #[test]
  fn set_enabled_surfaces_errors_without_writing() {
    let mut connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    let error = set_enabled_in(&mut connection, "a", true, |_, _, _| {
      Err(PluginError::execution("Invalid IANA time zone: Bogus/Zone"))
    })
    .unwrap_err();
    assert_eq!(error.to_string(), "Invalid IANA time zone: Bogus/Zone");
    assert_eq!(get_definition_in(&connection, "a").unwrap()["revision"], 2);
    let missing = set_enabled_in(&mut connection, "missing", false, |_, _, _| unreachable!()).unwrap_err();
    assert_eq!(missing.to_string(), "Automation not found.");
  }

  #[test]
  fn set_enabled_recomputes_when_a_sidecar_writer_interleaves() {
    let path = std::env::temp_dir().join(format!("modus-set-enabled-{}.db", std::process::id()));
    let _ = std::fs::remove_file(&path);
    let mut connection = rusqlite::Connection::open(&path).unwrap();
    insert_definition(&connection);
    let sidecar = rusqlite::Connection::open(&path).unwrap();
    let mut calls = Vec::new();
    let enabled = set_enabled_in(&mut connection, "a", true, |_, _, _| {
      calls.push(());
      if calls.len() == 1 {
        // A claim advancing the occurrence between the snapshot and the write.
        sidecar
          .execute("update automations set next_occurrence_at = 'claimed' where id = 'a'", [])
          .unwrap();
      }
      Ok(Value::String(format!("next-{}", calls.len())))
    })
    .unwrap();
    assert_eq!(calls.len(), 2);
    assert_eq!((enabled["revision"].as_i64(), enabled["nextOccurrenceAt"].as_str()), (Some(3), Some("next-2")));

    let error = set_enabled_in(&mut connection, "a", true, |_, _, _| {
      sidecar.execute("update automations set updated_at = strftime('%f', 'now') || random() where id = 'a'", []).unwrap();
      Ok(Value::Null)
    })
    .unwrap_err();
    assert_eq!(error.to_string(), "This automation changed. Reload it and try again.");
    assert_eq!(get_definition_in(&connection, "a").unwrap()["revision"], 3);
    drop((connection, sidecar));
    let _ = std::fs::remove_file(&path);
  }

  fn plan(id: &str, expected_revision: Value, name: &str) -> Value {
    serde_json::json!({
      "id": id, "expectedRevision": expected_revision, "name": name, "instruction": "Summarize",
      "scheduleJson": "{\"kind\":\"daily\",\"localTime\":\"09:00\"}", "timeZone": "America/Sao_Paulo",
      "nextOccurrenceAt": "2026-02-01T12:00:00.000Z", "workspaceId": "workspace", "cwd": "/repo",
      "agentId": null, "providerId": "openai", "modelId": "openai/model", "thinkingLevel": "minimal",
      "thinkingVariant": null, "enabled": true, "timestamp": "2026-01-02T00:00:00.000Z"
    })
  }

  #[test]
  fn creates_definitions_from_sidecar_plans_like_the_store() {
    let mut connection = rusqlite::Connection::open_in_memory().unwrap();
    let created = create_in(&mut connection, &parse_write_plan(&plan("new", Value::Null, "Daily")).unwrap()).unwrap();
    assert_eq!(created, get_definition_in(&connection, "new").unwrap());
    assert_eq!((created["revision"].as_i64(), created["enabled"].as_bool()), (Some(1), Some(true)));
    assert_eq!(created["createdAt"], "2026-01-02T00:00:00.000Z");
    assert_eq!(created["updatedAt"], "2026-01-02T00:00:00.000Z");
    assert_eq!(created["schedule"], serde_json::json!({"kind": "daily", "localTime": "09:00"}));
    assert!(created.get("thinkingVariant").is_none_or(Value::is_null));
    assert!(parse_write_plan(&serde_json::json!({"id": "x"})).is_err());
  }

  #[test]
  fn updates_from_sidecar_plans_and_replans_after_interleaved_writes() {
    let path = std::env::temp_dir().join(format!("modus-update-{}.db", std::process::id()));
    let _ = std::fs::remove_file(&path);
    let mut connection = rusqlite::Connection::open(&path).unwrap();
    insert_definition(&connection);
    let sidecar = rusqlite::Connection::open(&path).unwrap();
    let mut calls = 0;
    let updated = update_in(&mut connection, "a", || {
      calls += 1;
      if calls == 1 {
        sidecar.execute("update automations set next_occurrence_at = 'claimed' where id = 'a'", []).unwrap();
      }
      Ok(plan("a", serde_json::json!(2), &format!("Renamed {calls}")))
    })
    .unwrap();
    assert_eq!(calls, 2);
    assert_eq!((updated["revision"].as_i64(), updated["name"].as_str()), (Some(3), Some("Renamed 2")));
    assert_eq!(updated["updatedAt"], "2026-01-02T00:00:00.000Z");
    assert_eq!(updated["createdAt"], "2026-01-01T00:00:00.000Z");

    let error = update_in(&mut connection, "a", || Err(PluginError::execution("This automation changed. Reload it and try again."))).unwrap_err();
    assert_eq!(error.to_string(), "This automation changed. Reload it and try again.");
    let mismatched = update_in(&mut connection, "a", || Ok(plan("other", serde_json::json!(3), "x"))).unwrap_err();
    assert_eq!(mismatched.to_string(), "could not update automation: invalid write plan");
    assert_eq!(get_definition_in(&connection, "a").unwrap()["revision"], 3);
    drop((connection, sidecar));
    let _ = std::fs::remove_file(&path);
  }

  #[test]
  fn validates_set_enabled_input_with_zod_messages() {
    let prefix = "Invalid IPC payload for automation:set-enabled: ";
    for (input, expected) in [
      (None, "Invalid input: expected object, received undefined"),
      (Some(Value::Null), "Invalid input: expected object, received null"),
      (Some(serde_json::json!([])), "Invalid input: expected object, received array"),
      (Some(serde_json::json!({})), "Invalid input: expected string, received undefined, Invalid input: expected boolean, received undefined"),
      (Some(serde_json::json!({"id":"a"})), "Invalid input: expected boolean, received undefined"),
      (Some(serde_json::json!({"enabled":true})), "Invalid input: expected string, received undefined"),
      (Some(serde_json::json!({"id":"  ","enabled":1})), "Too small: expected string to have >=1 characters, Invalid input: expected boolean, received number"),
      (Some(serde_json::json!({"id":1,"enabled":null,"x":1})), "Invalid input: expected string, received number, Invalid input: expected boolean, received null, Unrecognized key: \"x\""),
      (Some(serde_json::json!({"id":" a ","enabled":true,"z":1,"y":2})), "Unrecognized keys: \"z\", \"y\""),
    ] {
      let error = parse_set_enabled_input(input.as_ref(), SET_ENABLED_CHANNEL).unwrap_err().to_string();
      assert_eq!(error, format!("{prefix}{expected}"));
    }
    let long = "a".repeat(300);
    assert_eq!(
      parse_set_enabled_input(Some(&serde_json::json!({"id": format!(" {long} "), "enabled": false})), SET_ENABLED_CHANNEL).unwrap(),
      (long, false)
    );
  }
}
