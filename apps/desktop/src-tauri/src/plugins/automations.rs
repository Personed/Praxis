use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use modus_automations_core::AutomationActiveLedger;
use serde_json::Value;
use std::sync::{Arc, Mutex};

pub const AUTOMATIONS_PLUGIN_ID: &str = "@modus/automations";
pub const CAPABILITY_LIST: &str = "automations.list";
pub const CAPABILITY_GET: &str = "automations.get";
pub const CAPABILITY_HISTORY: &str = "automations.history";
pub const CAPABILITY_DELETE: &str = "automations.delete";
pub const CAPABILITY_SET_ENABLED: &str = "automations.set-enabled";
pub const CAPABILITY_CREATE: &str = "automations.create";
pub const CAPABILITY_UPDATE: &str = "automations.update";
pub const CAPABILITY_NEXT_OCCURRENCE: &str = "automations.next-occurrence";
pub const CAPABILITY_CLAIM_OCCURRENCE: &str = "automations.claim-occurrence";
pub const CAPABILITY_RECORD_MISSED_INTERVAL: &str = "automations.record-missed-interval";
pub const CAPABILITY_SET_EXECUTION_STATUS: &str = "automations.set-execution-status";
pub const CAPABILITY_ATTACH_SESSION: &str = "automations.attach-session";
pub const CAPABILITY_ATTACH_RUN: &str = "automations.attach-run";
pub const CAPABILITY_LIST_UNRESOLVED: &str = "automations.list-unresolved";
pub const CAPABILITY_RECONCILE_UNRESOLVED: &str = "automations.reconcile-unresolved";
pub const CAPABILITY_SCAN_DUE: &str = "automations.scan-due";
pub const CAPABILITY_SCAN_MISSED: &str = "automations.scan-missed";
pub const CAPABILITY_ADMIT_DUE: &str = "automations.admit-due";
pub const CAPABILITY_ADMIT_MANUAL: &str = "automations.admit-manual";
pub const CAPABILITY_ACTIVE_LEDGER: &str = "automations.active-ledger";
pub const CAPABILITY_EXECUTION_CONDUCTOR: &str = "automations.execution-conductor";
pub const CAPABILITY_STOP_PLAN: &str = "automations.stop-plan";

const CAPABILITIES: [&str; 22] = [
  CAPABILITY_LIST,
  CAPABILITY_GET,
  CAPABILITY_HISTORY,
  CAPABILITY_DELETE,
  CAPABILITY_SET_ENABLED,
  CAPABILITY_CREATE,
  CAPABILITY_UPDATE,
  CAPABILITY_NEXT_OCCURRENCE,
  CAPABILITY_CLAIM_OCCURRENCE,
  CAPABILITY_RECORD_MISSED_INTERVAL,
  CAPABILITY_SET_EXECUTION_STATUS,
  CAPABILITY_ATTACH_SESSION,
  CAPABILITY_ATTACH_RUN,
  CAPABILITY_LIST_UNRESOLVED,
  CAPABILITY_RECONCILE_UNRESOLVED,
  CAPABILITY_SCAN_DUE,
  CAPABILITY_SCAN_MISSED,
  CAPABILITY_ADMIT_DUE,
  CAPABILITY_ADMIT_MANUAL,
  CAPABILITY_ACTIVE_LEDGER,
  CAPABILITY_EXECUTION_CONDUCTOR,
  CAPABILITY_STOP_PLAN,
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

const ACTIVE_EXECUTION_STATUSES: [&str; 5] = [
  "claimed",
  "running",
  "waiting_for_you",
  "cancelling",
  "cleanup_failed",
];
const MAX_ERROR_LENGTH: usize = 1000;

fn store_invalid(message: &str) -> PluginError {
  PluginError::execution(message.to_string())
}

/// `canonicalInstant` for the ISO instants produced inside the automation runtime. Inputs that
/// depend on JavaScript's loose `Date.parse` remain sidecar-owned until the runtime bridge moves.
fn canonical_instant(value: &str, field: &str) -> PluginResult<String> {
  let invalid = || store_invalid(&format!("{field} must be a valid date-time."));
  let parsed = chrono::DateTime::parse_from_rfc3339(value.trim()).map_err(|_| invalid())?;
  let milliseconds = parsed.timestamp_millis();
  let instant = chrono::DateTime::<chrono::Utc>::from_timestamp_millis(milliseconds).ok_or_else(invalid)?;
  Ok(instant.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
}

fn require_store_text(value: &str, field: &str, max_length: usize) -> PluginResult<String> {
  let trimmed = crate::plugins::agent_event_page::js_trim(value);
  if trimmed.is_empty() || utf16_len(trimmed) > max_length {
    return Err(store_invalid(&format!(
      "{field} must contain between 1 and {max_length} characters."
    )));
  }
  Ok(trimmed.to_string())
}

fn query_execution(
  connection: &rusqlite::Connection,
  sql: &str,
  params: &[&dyn rusqlite::ToSql],
) -> PluginResult<Value> {
  let mut statement = connection
    .prepare(sql)
    .map_err(|error| PluginError::execution(format!("could not read automation execution: {error}")))?;
  let mut rows = statement
    .query_map(params, |row| Ok(map_execution(row)))
    .map_err(|error| PluginError::execution(format!("could not read automation execution: {error}")))?;
  match rows.next() {
    Some(Ok(Ok(value))) => Ok(value),
    Some(Ok(Err(error))) => Err(error),
    Some(Err(error)) => Err(PluginError::execution(format!("could not read automation execution: {error}"))),
    None => Ok(Value::Null),
  }
}

fn read_execution_in(connection: &rusqlite::Connection, id: &str) -> PluginResult<Value> {
  let sql = format!("select {EXECUTION_COLUMNS} from automation_executions where id = ?1");
  query_execution(connection, &sql, &[&id])
}

fn require_execution_in(connection: &rusqlite::Connection, id: &str) -> PluginResult<Value> {
  let execution = read_execution_in(connection, id)?;
  if execution.is_null() {
    return Err(store_invalid("Automation execution not found."));
  }
  Ok(execution)
}

fn read_execution_by_trigger_key_in(connection: &rusqlite::Connection, trigger_key: &str) -> PluginResult<Value> {
  let sql = format!("select {EXECUTION_COLUMNS} from automation_executions where trigger_key = ?1");
  query_execution(connection, &sql, &[&trigger_key])
}

fn active_status_placeholders() -> String {
  ACTIVE_EXECUTION_STATUSES.iter().map(|_| "?").collect::<Vec<_>>().join(",")
}

fn has_active_execution_in(connection: &rusqlite::Connection, automation_id: Option<&str>) -> PluginResult<bool> {
  let statuses = active_status_placeholders();
  let result = match automation_id {
    Some(automation_id) => {
      let sql = format!("select exists(select 1 from automation_executions where status in ({statuses}) and automation_id = ?6)");
      connection.query_row(
        &sql,
        rusqlite::params![
          ACTIVE_EXECUTION_STATUSES[0],
          ACTIVE_EXECUTION_STATUSES[1],
          ACTIVE_EXECUTION_STATUSES[2],
          ACTIVE_EXECUTION_STATUSES[3],
          ACTIVE_EXECUTION_STATUSES[4],
          automation_id,
        ],
        |row| row.get(0),
      )
    }
    None => {
      let sql = format!("select exists(select 1 from automation_executions where status in ({statuses}))");
      connection.query_row(
        &sql,
        rusqlite::params![
          ACTIVE_EXECUTION_STATUSES[0],
          ACTIVE_EXECUTION_STATUSES[1],
          ACTIVE_EXECUTION_STATUSES[2],
          ACTIVE_EXECUTION_STATUSES[3],
          ACTIVE_EXECUTION_STATUSES[4],
        ],
        |row| row.get(0),
      )
    }
  };
  result.map_err(|error| PluginError::execution(format!("could not read automation executions: {error}")))
}

fn snapshot_from_definition(definition: &Value) -> Value {
  let mut snapshot = serde_json::json!({
    "name": definition["name"],
    "instruction": definition["instruction"],
    "schedule": definition["schedule"],
    "timeZone": definition["timeZone"],
    "workspaceId": definition["workspaceId"],
    "cwd": definition["cwd"],
    "agentId": definition["agentId"],
    "providerId": definition["providerId"],
    "modelId": definition["modelId"],
    "thinkingLevel": definition["thinkingLevel"],
  });
  if let Some(variant) = definition.get("thinkingVariant").and_then(Value::as_str).filter(|variant| !variant.is_empty()) {
    snapshot["thinkingVariant"] = Value::String(variant.to_string());
  }
  snapshot
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ClaimTriggerKind {
  Scheduled,
  Manual,
}

impl ClaimTriggerKind {
  fn as_str(self) -> &'static str {
    match self {
      Self::Scheduled => "scheduled",
      Self::Manual => "manual",
    }
  }
}

struct ClaimOccurrenceInput {
  automation_id: String,
  expected_revision: i64,
  trigger_key: String,
  trigger_kind: ClaimTriggerKind,
  scheduled_for: Option<String>,
  /// Outer `None` is JavaScript `undefined`; inner `None` is an explicit JSON null.
  next_occurrence_at: Option<Option<String>>,
  occurred_at: String,
}

struct ClaimOccurrenceOutcome {
  kind: &'static str,
  execution: Option<Value>,
}

fn claim_occurrence_in(
  connection: &mut rusqlite::Connection,
  input: &ClaimOccurrenceInput,
  now: &str,
) -> PluginResult<ClaimOccurrenceOutcome> {
  ensure_schema(connection)?;
  let write_error = |error: rusqlite::Error| PluginError::execution(format!("could not claim automation occurrence: {error}"));
  let transaction = connection
    .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
    .map_err(write_error)?;
  let outcome = (|| {
    let trigger_key = require_store_text(&input.trigger_key, "triggerKey", 256)?;
    let duplicate = read_execution_by_trigger_key_in(&transaction, &trigger_key)?;
    if !duplicate.is_null() {
      return Ok(ClaimOccurrenceOutcome { kind: "duplicate", execution: Some(duplicate) });
    }

    let definition = get_definition_in(&transaction, &input.automation_id)?;
    if definition.is_null() || definition["revision"].as_i64() != Some(input.expected_revision) {
      return Ok(ClaimOccurrenceOutcome { kind: "stale", execution: None });
    }
    if definition["enabled"].as_bool() != Some(true) {
      return Ok(ClaimOccurrenceOutcome { kind: "disabled", execution: None });
    }
    let occurred_at = canonical_instant(&input.occurred_at, "occurredAt")?;

    let mut canonical_scheduled_for = None;
    let mut canonical_next_occurrence = None;
    if input.trigger_kind == ClaimTriggerKind::Scheduled {
      let Some(scheduled_for) = input.scheduled_for.as_deref() else {
        return Err(store_invalid("Scheduled occurrence requires its due and next instants."));
      };
      if input.next_occurrence_at.is_none() {
        return Err(store_invalid("Scheduled occurrence requires its due and next instants."));
      }
      let scheduled_for = canonical_instant(scheduled_for, "scheduledFor")?;
      if definition["nextOccurrenceAt"].as_str() != Some(scheduled_for.as_str()) {
        return Ok(ClaimOccurrenceOutcome { kind: "stale", execution: None });
      }
      if scheduled_for > occurred_at {
        return Ok(ClaimOccurrenceOutcome { kind: "not-due", execution: None });
      }
      canonical_next_occurrence = match input.next_occurrence_at.as_ref() {
        Some(Some(value)) => Some(canonical_instant(value, "nextOccurrenceAt")?),
        Some(None) => None,
        None => unreachable!(),
      };
      canonical_scheduled_for = Some(scheduled_for);
    } else if input.scheduled_for.is_some() {
      return Err(store_invalid("Manual executions cannot include a scheduled instant."));
    }

    let created_at = canonical_instant(now, "now")?;
    let busy = has_active_execution_in(&transaction, None)?;
    if busy && input.trigger_kind == ClaimTriggerKind::Manual {
      return Ok(ClaimOccurrenceOutcome { kind: "busy", execution: None });
    }

    let status = if busy { "skipped" } else { "claimed" };
    let id = crate::plugins::uuid::random_uuid();
    let snapshot = serde_json::to_string(&snapshot_from_definition(&definition))
      .map_err(|error| PluginError::execution(format!("could not snapshot automation: {error}")))?;
    transaction
      .execute(
        "insert into automation_executions (
           id, automation_id, automation_revision, trigger_key, trigger_kind, scheduled_for,
           config_snapshot_json, status, created_at, completed_at
         ) values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        rusqlite::params![
          id,
          input.automation_id,
          input.expected_revision,
          trigger_key,
          input.trigger_kind.as_str(),
          canonical_scheduled_for,
          snapshot,
          status,
          created_at,
          if busy { Some(created_at.clone()) } else { None },
        ],
      )
      .map_err(write_error)?;

    if input.trigger_kind == ClaimTriggerKind::Scheduled {
      transaction
        .execute(
          "update automations set next_occurrence_at = ?1, updated_at = ?2
           where id = ?3 and revision = ?4 and next_occurrence_at = ?5",
          rusqlite::params![
            canonical_next_occurrence,
            created_at,
            input.automation_id,
            input.expected_revision,
            input.scheduled_for.as_deref().unwrap_or_default(),
          ],
        )
        .map_err(write_error)?;
    }

    Ok(ClaimOccurrenceOutcome {
      kind: if busy { "skipped" } else { "claimed" },
      execution: Some(require_execution_in(&transaction, &id)?),
    })
  })()?;
  transaction.commit().map_err(write_error)?;
  Ok(outcome)
}

struct MissedIntervalInput {
  automation_id: String,
  expected_revision: i64,
  first: String,
  last: String,
  count: i64,
  next_occurrence_at: Option<String>,
  through: String,
}

fn record_missed_interval_in(
  connection: &mut rusqlite::Connection,
  input: &MissedIntervalInput,
  now: &str,
) -> PluginResult<Value> {
  ensure_schema(connection)?;
  let write_error = |error: rusqlite::Error| PluginError::execution(format!("could not record missed automation interval: {error}"));
  let transaction = connection
    .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
    .map_err(write_error)?;
  let execution = (|| {
    if input.count < 1 {
      return Err(store_invalid("A missed interval must contain at least one occurrence."));
    }
    let first = canonical_instant(&input.first, "first")?;
    let last = canonical_instant(&input.last, "last")?;
    let through = canonical_instant(&input.through, "through")?;
    if last < first || through < last {
      return Err(store_invalid("The missed interval dates are out of order."));
    }
    let trigger_key = format!("missed:{}:{first}:{last}", input.automation_id);
    let existing = read_execution_by_trigger_key_in(&transaction, &trigger_key)?;
    if !existing.is_null() {
      return Ok(existing);
    }
    let definition = get_definition_in(&transaction, &input.automation_id)?;
    if definition.is_null()
      || definition["revision"].as_i64() != Some(input.expected_revision)
      || definition["enabled"].as_bool() != Some(true)
      || definition["nextOccurrenceAt"].as_str() != Some(first.as_str())
    {
      return Ok(Value::Null);
    }
    let created_at = canonical_instant(now, "now")?;
    let next_occurrence_at = input
      .next_occurrence_at
      .as_deref()
      .map(|value| canonical_instant(value, "nextOccurrenceAt"))
      .transpose()?;
    let id = crate::plugins::uuid::random_uuid();
    let snapshot = serde_json::to_string(&snapshot_from_definition(&definition))
      .map_err(|error| PluginError::execution(format!("could not snapshot automation: {error}")))?;
    transaction
      .execute(
        "insert into automation_executions (
           id, automation_id, automation_revision, trigger_key, trigger_kind, scheduled_for,
           config_snapshot_json, status, created_at, completed_at, missed_first, missed_last, missed_count
         ) values (?1, ?2, ?3, ?4, 'missed_interval', ?5, ?6, 'missed', ?7, ?7, ?8, ?9, ?10)",
        rusqlite::params![
          id,
          input.automation_id,
          input.expected_revision,
          trigger_key,
          first,
          snapshot,
          created_at,
          first,
          last,
          input.count,
        ],
      )
      .map_err(write_error)?;
    transaction
      .execute(
        "update automations set next_occurrence_at = ?1, updated_at = ?2 where id = ?3 and revision = ?4",
        rusqlite::params![next_occurrence_at, created_at, input.automation_id, input.expected_revision],
      )
      .map_err(write_error)?;
    require_execution_in(&transaction, &id)
  })();
  match execution {
    Ok(execution) => {
      transaction.commit().map_err(write_error)?;
      Ok(execution)
    }
    Err(error) => Err(error),
  }
}

fn truncate_utf16(value: &str, max_units: usize) -> String {
  let mut units = 0;
  let mut end = value.len();
  for (index, character) in value.char_indices() {
    let width = character.len_utf16();
    if units + width > max_units {
      end = index;
      break;
    }
    units += width;
  }
  value[..end].to_string()
}

fn is_terminal_execution_status(status: &str) -> bool {
  matches!(status, "completed" | "failed" | "cancelled" | "interrupted" | "skipped" | "missed")
}

fn set_execution_status_in(
  connection: &rusqlite::Connection,
  execution_id: &str,
  status: &str,
  at: &str,
  error: Option<&str>,
) -> PluginResult<Value> {
  let timestamp = canonical_instant(at, "at")?;
  let terminal = is_terminal_execution_status(status);
  let error = error.map(|error| truncate_utf16(error, MAX_ERROR_LENGTH));
  let changes = connection
    .execute(
      "update automation_executions set status = ?1, completed_at = ?2, error = coalesce(?3, error)
       where id = ?4 and status in ('claimed', 'running', 'waiting_for_you', 'cancelling', 'cleanup_failed')",
      rusqlite::params![status, if terminal { Some(timestamp) } else { None }, error, execution_id],
    )
    .map_err(|error| PluginError::execution(format!("could not update automation execution: {error}")))?;
  if changes == 0 {
    let existing = require_execution_in(connection, execution_id)?;
    if existing["status"].as_str() != Some(status) {
      return Err(store_invalid(&format!(
        "Cannot change execution from {} to {status}.",
        existing["status"].as_str().unwrap_or_default()
      )));
    }
  }
  require_execution_in(connection, execution_id)
}

fn attach_session_in(
  connection: &rusqlite::Connection,
  execution_id: &str,
  session_id: &str,
  started_at: &str,
) -> PluginResult<Value> {
  let session_id = require_store_text(session_id, "sessionId", 128)?;
  let timestamp = canonical_instant(started_at, "startedAt")?;
  connection
    .execute(
      "update automation_executions set session_id = ?1, status = 'running', started_at = ?2
       where id = ?3 and status = 'claimed'",
      rusqlite::params![session_id, timestamp, execution_id],
    )
    .map_err(|error| PluginError::execution(format!("could not update automation execution: {error}")))?;
  require_execution_in(connection, execution_id)
}

fn attach_run_in(connection: &rusqlite::Connection, execution_id: &str, run_id: &str) -> PluginResult<Value> {
  let run_id = require_store_text(run_id, "runId", 128)?;
  connection
    .execute(
      "update automation_executions set run_id = ?1 where id = ?2",
      rusqlite::params![run_id, execution_id],
    )
    .map_err(|error| PluginError::execution(format!("could not update automation execution: {error}")))?;
  require_execution_in(connection, execution_id)
}

fn list_unresolved_executions_in(connection: &rusqlite::Connection) -> PluginResult<Value> {
  ensure_schema(connection)?;
  let statuses = active_status_placeholders();
  let sql = format!(
    "select {EXECUTION_COLUMNS} from automation_executions where status in ({statuses}) order by created_at asc"
  );
  let mut statement = connection
    .prepare(&sql)
    .map_err(|error| PluginError::execution(format!("could not read automation executions: {error}")))?;
  let rows = statement
    .query_map(ACTIVE_EXECUTION_STATUSES, |row| Ok(map_execution(row)))
    .map_err(|error| PluginError::execution(format!("could not read automation executions: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| PluginError::execution(format!("could not read automation executions: {error}")))?
    .into_iter()
    .collect::<PluginResult<Vec<_>>>()?;
  Ok(Value::Array(rows))
}

fn reconcile_unresolved_in(connection: &rusqlite::Connection, at: &str) -> PluginResult<usize> {
  let timestamp = canonical_instant(at, "at")?;
  let statuses = active_status_placeholders();
  let sql = format!(
    "update automation_executions set status = 'interrupted', completed_at = ?1,
       error = coalesce(error, 'Execution interrupted when Praxis closed.')
     where status in ({statuses})"
  );
  let mut params: Vec<&dyn rusqlite::ToSql> = vec![&timestamp];
  params.extend(ACTIVE_EXECUTION_STATUSES.iter().map(|status| status as &dyn rusqlite::ToSql));
  connection
    .execute(&sql, rusqlite::params_from_iter(params))
    .map_err(|error| PluginError::execution(format!("could not reconcile automation executions: {error}")))
}

fn scheduler_now(connection: &rusqlite::Connection, input: &Value) -> PluginResult<String> {
  match input.as_object().and_then(|object| object.get("now")) {
    Some(Value::String(value)) => canonical_instant(value, "now"),
    None | Some(Value::Null) => now_timestamp(connection),
    _ => Err(PluginError::execution("invalid automation scheduler scan input")),
  }
}

fn instant_plus_milliseconds(value: &str, delta: i64) -> PluginResult<String> {
  let parsed = chrono::DateTime::parse_from_rfc3339(value)
    .map_err(|_| store_invalid("instant must be a valid date-time."))?;
  let milliseconds = parsed.timestamp_millis() + delta;
  let instant = chrono::DateTime::<chrono::Utc>::from_timestamp_millis(milliseconds)
    .ok_or_else(|| store_invalid("instant must be a valid date-time."))?;
  Ok(instant.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
}

fn scan_due_in(connection: &rusqlite::Connection, now: &str) -> PluginResult<Value> {
  let definitions = list_definitions_in(connection)?;
  let mut actions = Vec::new();
  let mut next_wake = None::<String>;
  for definition in definitions.as_array().into_iter().flatten() {
    if definition["enabled"].as_bool() != Some(true) {
      continue;
    }
    let Some(scheduled_for) = definition["nextOccurrenceAt"].as_str() else {
      continue;
    };
    if next_wake.as_deref().is_none_or(|current| scheduled_for < current) {
      next_wake = Some(scheduled_for.to_string());
    }
    if scheduled_for > now {
      continue;
    }
    let next = next_occurrence_value(&definition["schedule"], &definition["timeZone"], scheduled_for)?;
    actions.push(serde_json::json!({
      "automationId": definition["id"],
      "expectedRevision": definition["revision"],
      "triggerKey": format!("scheduled:{}:{scheduled_for}", definition["id"].as_str().unwrap_or_default()),
      "triggerKind": "scheduled",
      "scheduledFor": scheduled_for,
      "nextOccurrenceAt": next,
      "occurredAt": now,
    }));
  }
  Ok(serde_json::json!({ "now": now, "actions": actions, "nextWakeAt": next_wake }))
}

fn scan_missed_in(connection: &rusqlite::Connection, now: &str) -> PluginResult<Value> {
  let definitions = list_definitions_in(connection)?;
  let mut intervals = Vec::new();
  for definition in definitions.as_array().into_iter().flatten() {
    if definition["enabled"].as_bool() != Some(true) {
      continue;
    }
    let Some(first_due) = definition["nextOccurrenceAt"].as_str() else {
      continue;
    };
    if first_due > now {
      continue;
    }
    let after = instant_plus_milliseconds(first_due, -1)?;
    let mut occurrence = next_occurrence_value(&definition["schedule"], &definition["timeZone"], &after)?;
    let mut first = None::<String>;
    let mut last = None::<String>;
    let mut count = 0i64;
    while let Some(value) = occurrence.as_str().map(str::to_string).filter(|value| value.as_str() <= now) {
      first.get_or_insert_with(|| value.clone());
      last = Some(value.clone());
      count += 1;
      occurrence = next_occurrence_value(&definition["schedule"], &definition["timeZone"], &value)?;
    }
    if count > 0 {
      intervals.push(serde_json::json!({
        "automationId": definition["id"],
        "expectedRevision": definition["revision"],
        "first": first,
        "last": last,
        "count": count,
        "nextOccurrenceAt": occurrence,
        "through": now,
      }));
    }
  }
  Ok(serde_json::json!({ "now": now, "intervals": intervals }))
}

fn scan_due_capability(input: &Value) -> PluginResult<Value> {
  let connection = connect()?;
  let now = scheduler_now(&connection, input)?;
  scan_due_in(&connection, &now)
}

fn scan_missed_capability(input: &Value) -> PluginResult<Value> {
  let connection = connect()?;
  let now = scheduler_now(&connection, input)?;
  scan_missed_in(&connection, &now)
}

fn record_missed_intervals_in(connection: &mut rusqlite::Connection, now: &str) -> PluginResult<Vec<Value>> {
  let scan = scan_missed_in(connection, now)?;
  let mut executions = Vec::new();
  for interval in scan["intervals"].as_array().into_iter().flatten() {
    let input = parse_missed_interval_input(interval)?;
    let execution = record_missed_interval_in(connection, &input, now)?;
    if !execution.is_null() {
      executions.push(execution);
    }
  }
  Ok(executions)
}

fn next_wake_in(connection: &rusqlite::Connection) -> PluginResult<Value> {
  let definitions = list_definitions_in(connection)?;
  let mut next_wake = None::<String>;
  for definition in definitions.as_array().into_iter().flatten() {
    if definition["enabled"].as_bool() != Some(true) {
      continue;
    }
    let Some(next_occurrence) = definition["nextOccurrenceAt"].as_str() else {
      continue;
    };
    if next_wake.as_deref().is_none_or(|current| next_occurrence < current) {
      next_wake = Some(next_occurrence.to_string());
    }
  }
  Ok(next_wake.map(Value::String).unwrap_or(Value::Null))
}

/// Shadows the TypeScript scheduler admission loop: claim due occurrences and report which
/// persisted execution the runtime bridge should start, without driving timers or the runtime.
fn admit_due_in(connection: &mut rusqlite::Connection, now: &str) -> PluginResult<Value> {
  let definitions = list_definitions_in(connection)?;
  let mut claims = Vec::new();
  let mut runtime_starts = Vec::new();
  let mut missed = Vec::new();

  for definition in definitions.as_array().into_iter().flatten() {
    let mut current = definition.clone();
    let Some(automation_id) = current["id"].as_str().map(str::to_string) else {
      continue;
    };
    let mut occurrence_count = 0i64;
    loop {
      if current["enabled"].as_bool() != Some(true) {
        break;
      }
      let Some(scheduled_for) = current["nextOccurrenceAt"].as_str().map(str::to_string) else {
        break;
      };
      if scheduled_for.as_str() > now {
        break;
      }
      occurrence_count += 1;
      let next = next_occurrence_value(&current["schedule"], &current["timeZone"], &scheduled_for)?;
      let next_occurrence_at = match next {
        Value::String(value) => Some(value),
        Value::Null => None,
        _ => return Err(corrupt("automation next occurrence has an invalid shape")),
      };
      let Some(expected_revision) = current["revision"].as_i64() else {
        break;
      };
      let trigger_key = format!("scheduled:{automation_id}:{scheduled_for}");
      let input = ClaimOccurrenceInput {
        automation_id: automation_id.clone(),
        expected_revision,
        trigger_key: trigger_key.clone(),
        trigger_kind: ClaimTriggerKind::Scheduled,
        scheduled_for: Some(scheduled_for.clone()),
        next_occurrence_at: Some(next_occurrence_at),
        occurred_at: now.to_string(),
      };
      let outcome = claim_occurrence_in(connection, &input, now)?;
      let mut claim = serde_json::json!({
        "automationId": automation_id.clone(),
        "triggerKey": trigger_key,
        "kind": outcome.kind,
      });
      if let Some(execution) = outcome.execution {
        if outcome.kind == "claimed" {
          runtime_starts.push(serde_json::json!({ "executionId": execution["id"].clone() }));
        }
        claim["execution"] = execution;
      }
      claims.push(claim);

      let refreshed = get_definition_in(connection, &automation_id)?;
      if !refreshed.is_null() {
        current = refreshed;
      }
      if occurrence_count >= 500 {
        missed.extend(record_missed_intervals_in(connection, now)?);
        break;
      }
    }
  }

  Ok(serde_json::json!({
    "now": now,
    "claims": claims,
    "runtimeStarts": runtime_starts,
    "missed": missed,
    "nextWakeAt": next_wake_in(connection)?,
  }))
}

fn admit_due_capability(input: &Value) -> PluginResult<Value> {
  let mut connection = connect()?;
  let now = scheduler_now(&connection, input)?;
  admit_due_in(&mut connection, &now)
}

fn admit_manual_fields(input: &Value) -> PluginResult<(String, bool)> {
  let object = input
    .as_object()
    .ok_or_else(|| PluginError::execution("invalid automation manual admission input"))?;
  if object.keys().any(|key| !matches!(key.as_str(), "id" | "now" | "windowOpen")) {
    return Err(PluginError::execution("invalid automation manual admission input"));
  }
  let id = object
    .get("id")
    .and_then(Value::as_str)
    .map(str::trim)
    .filter(|value| !value.is_empty() && utf16_len(value) <= 128)
    .ok_or_else(|| PluginError::execution("invalid automation manual admission input"))?
    .to_string();
  let window_open = match object.get("windowOpen") {
    None => true,
    Some(Value::Bool(value)) => *value,
    _ => return Err(PluginError::execution("invalid automation manual admission input")),
  };
  Ok((id, window_open))
}

fn manual_external_error(code: &str, message: &str) -> Value {
  serde_json::json!({
    "kind": "error",
    "errorCode": code,
    "errorMessage": message,
  })
}

fn manual_external_start() -> Value {
  serde_json::json!({
    "kind": "start",
    "errorCode": Value::Null,
    "errorMessage": Value::Null,
  })
}

/// Shadows `runNow` admission: build the manual trigger, claim it exactly once, and report the
/// runtime bridge request without invoking the TypeScript runtime. `external` is the decision the
/// current TypeScript `runNow` facade would expose; it is still not routed to production IPC.
fn admit_manual_in(
  connection: &mut rusqlite::Connection,
  id: &str,
  now: &str,
  window_open: bool,
) -> PluginResult<Value> {
  if has_active_execution_in(connection, None)? {
    return Ok(serde_json::json!({
      "kind": "busy",
      "runtimeStart": Value::Null,
      "external": manual_external_error("busy", "Another automation is already running."),
    }));
  }
  if !window_open {
    return Ok(serde_json::json!({
      "kind": "window-closed",
      "runtimeStart": Value::Null,
      "external": manual_external_error("window-closed", "Open Praxis to run an automation."),
    }));
  }
  let definition = get_definition_in(connection, id)?;
  if definition.is_null() {
    return Ok(serde_json::json!({
      "kind": "not-found",
      "runtimeStart": Value::Null,
      "external": manual_external_error("not-found", "Automation not found."),
    }));
  }
  let expected_revision = definition["revision"]
    .as_i64()
    .ok_or_else(|| corrupt("automation definition revision has an invalid shape"))?;
  let trigger_key = format!("manual:{id}:{}", crate::plugins::uuid::random_uuid());
  let input = ClaimOccurrenceInput {
    automation_id: id.to_string(),
    expected_revision,
    trigger_key: trigger_key.clone(),
    trigger_kind: ClaimTriggerKind::Manual,
    scheduled_for: None,
    next_occurrence_at: None,
    occurred_at: now.to_string(),
  };
  let outcome = claim_occurrence_in(connection, &input, now)?;
  let external = if outcome.kind == "claimed" {
    manual_external_start()
  } else if outcome.kind == "busy" {
    manual_external_error("busy", "Another automation is already running.")
  } else {
    manual_external_error("not-found", "This automation is unavailable.")
  };
  let mut value = serde_json::json!({
    "kind": outcome.kind,
    "triggerKey": trigger_key,
    "runtimeStart": Value::Null,
    "external": external,
  });
  if let Some(execution) = outcome.execution {
    if outcome.kind == "claimed" {
      value["runtimeStart"] = serde_json::json!({ "executionId": execution["id"].clone() });
    }
    value["execution"] = execution;
  }
  Ok(value)
}

fn admit_manual_capability(input: &Value) -> PluginResult<Value> {
  let (id, window_open) = admit_manual_fields(input)?;
  let mut connection = connect()?;
  let now = scheduler_now(&connection, input)?;
  admit_manual_in(&mut connection, &id, &now, window_open)
}

fn execution_store_input(input: &Value) -> PluginResult<&serde_json::Map<String, Value>> {
  input
    .as_object()
    .ok_or_else(|| PluginError::execution("invalid automation execution store input"))
}

fn execution_store_string<'a>(object: &'a serde_json::Map<String, Value>, key: &str) -> PluginResult<&'a str> {
  object
    .get(key)
    .and_then(Value::as_str)
    .ok_or_else(|| PluginError::execution("invalid automation execution store input"))
}

fn execution_store_i64(object: &serde_json::Map<String, Value>, key: &str) -> PluginResult<i64> {
  object
    .get(key)
    .and_then(Value::as_i64)
    .ok_or_else(|| PluginError::execution("invalid automation execution store input"))
}

fn execution_store_nullable_string(object: &serde_json::Map<String, Value>, key: &str) -> PluginResult<Option<String>> {
  match object.get(key) {
    Some(Value::Null) => Ok(None),
    Some(Value::String(value)) => Ok(Some(value.clone())),
    _ => Err(PluginError::execution("invalid automation execution store input")),
  }
}

fn parse_claim_occurrence_input(input: &Value) -> PluginResult<ClaimOccurrenceInput> {
  let object = execution_store_input(input)?;
  let trigger_kind = match execution_store_string(object, "triggerKind")? {
    "scheduled" => ClaimTriggerKind::Scheduled,
    "manual" => ClaimTriggerKind::Manual,
    _ => return Err(PluginError::execution("invalid automation execution store input")),
  };
  let next_occurrence_at = match object.get("nextOccurrenceAt") {
    None => None,
    Some(Value::Null) => Some(None),
    Some(Value::String(value)) => Some(Some(value.clone())),
    _ => return Err(PluginError::execution("invalid automation execution store input")),
  };
  Ok(ClaimOccurrenceInput {
    automation_id: execution_store_string(object, "automationId")?.to_string(),
    expected_revision: execution_store_i64(object, "expectedRevision")?,
    trigger_key: execution_store_string(object, "triggerKey")?.to_string(),
    trigger_kind,
    scheduled_for: execution_store_nullable_string(object, "scheduledFor")?,
    next_occurrence_at,
    occurred_at: execution_store_string(object, "occurredAt")?.to_string(),
  })
}

fn claim_occurrence_capability(input: &Value) -> PluginResult<Value> {
  let input = parse_claim_occurrence_input(input)?;
  let mut connection = connect()?;
  let now = now_timestamp(&connection)?;
  let outcome = claim_occurrence_in(&mut connection, &input, &now)?;
  let mut value = serde_json::json!({ "kind": outcome.kind });
  if let Some(execution) = outcome.execution {
    value["execution"] = execution;
  }
  Ok(value)
}

fn parse_missed_interval_input(input: &Value) -> PluginResult<MissedIntervalInput> {
  let object = execution_store_input(input)?;
  Ok(MissedIntervalInput {
    automation_id: execution_store_string(object, "automationId")?.to_string(),
    expected_revision: execution_store_i64(object, "expectedRevision")?,
    first: execution_store_string(object, "first")?.to_string(),
    last: execution_store_string(object, "last")?.to_string(),
    count: execution_store_i64(object, "count")?,
    next_occurrence_at: execution_store_nullable_string(object, "nextOccurrenceAt")?,
    through: execution_store_string(object, "through")?.to_string(),
  })
}

fn record_missed_interval_capability(input: &Value) -> PluginResult<Value> {
  let input = parse_missed_interval_input(input)?;
  let mut connection = connect()?;
  let now = now_timestamp(&connection)?;
  record_missed_interval_in(&mut connection, &input, &now)
}

fn set_execution_status_capability(input: &Value) -> PluginResult<Value> {
  let object = execution_store_input(input)?;
  let connection = connect()?;
  let at = match object.get("at") {
    None | Some(Value::Null) => now_timestamp(&connection)?,
    Some(Value::String(value)) => value.clone(),
    _ => return Err(PluginError::execution("invalid automation execution store input")),
  };
  let error = match object.get("error") {
    None | Some(Value::Null) => None,
    Some(Value::String(value)) => Some(value.as_str()),
    _ => return Err(PluginError::execution("invalid automation execution store input")),
  };
  set_execution_status_in(
    &connection,
    execution_store_string(object, "executionId")?,
    execution_store_string(object, "status")?,
    &at,
    error,
  )
}

fn attach_session_capability(input: &Value) -> PluginResult<Value> {
  let object = execution_store_input(input)?;
  let connection = connect()?;
  let started_at = match object.get("startedAt") {
    None | Some(Value::Null) => now_timestamp(&connection)?,
    Some(Value::String(value)) => value.clone(),
    _ => return Err(PluginError::execution("invalid automation execution store input")),
  };
  attach_session_in(
    &connection,
    execution_store_string(object, "executionId")?,
    execution_store_string(object, "sessionId")?,
    &started_at,
  )
}

fn attach_run_capability(input: &Value) -> PluginResult<Value> {
  let object = execution_store_input(input)?;
  attach_run_in(
    &connect()?,
    execution_store_string(object, "executionId")?,
    execution_store_string(object, "runId")?,
  )
}

fn list_unresolved_capability(_input: &Value) -> PluginResult<Value> {
  list_unresolved_executions_in(&connect()?)
}

fn reconcile_unresolved_capability(input: &Value) -> PluginResult<Value> {
  let connection = connect()?;
  let at = match input.as_object().and_then(|object| object.get("at")) {
    None | Some(Value::Null) => now_timestamp(&connection)?,
    Some(Value::String(value)) => value.clone(),
    _ => return Err(PluginError::execution("invalid automation execution store input")),
  };
  Ok(Value::from(reconcile_unresolved_in(&connection, &at)?))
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

#[derive(Debug, Default)]
struct ShadowExecutionConductor {
  execution_id: Option<String>,
  occupied: bool,
  publications: Vec<String>,
  admission_visibility: Vec<String>,
  aborts: Vec<String>,
  effects: Vec<String>,
  pending_terminal: Option<(String, Option<String>)>,
  releases: usize,
  keep_occupied: usize,
}

impl ShadowExecutionConductor {
  fn reset(&mut self, execution_id: &str) {
    *self = Self::default();
    self.execution_id = Some(execution_id.to_string());
  }

  fn required_execution_id(&self) -> PluginResult<&str> {
    self
      .execution_id
      .as_deref()
      .ok_or_else(|| corrupt("shadow execution conductor has no execution id"))
  }

  fn persist_status(&mut self, connection: &rusqlite::Connection, status: &str, error: Option<&str>, at: &str) -> PluginResult<()> {
    if is_terminal_execution_status(status) {
      self.pending_terminal = Some((status.to_string(), error.map(str::to_string)));
      self.effects.push(format!("persistTerminalPending:{status}"));
      return Ok(());
    }
    let execution_id = self.required_execution_id()?.to_string();
    set_execution_status_in(connection, &execution_id, status, at, error)?;
    self.effects.push(format!("persistStatus:{status}"));
    Ok(())
  }

  fn confirm_pending_terminal(&mut self, connection: &rusqlite::Connection, at: &str) -> PluginResult<()> {
    if let Some((status, error)) = self.pending_terminal.take() {
      let execution_id = self.required_execution_id()?.to_string();
      set_execution_status_in(connection, &execution_id, &status, at, error.as_deref())?;
      self.effects.push(format!("confirmTerminal:{status}"));
    }
    Ok(())
  }

  fn invariant(&self, condition: bool, message: &str) -> PluginResult<()> {
    if condition {
      Ok(())
    } else {
      Err(corrupt(&format!("shadow execution conductor invariant failed: {message}")))
    }
  }

  fn apply(&mut self, connection: &rusqlite::Connection, op: &Value, decisions: &Value, at: &str) -> PluginResult<()> {
    let event_type = op["type"].as_str().ok_or_else(|| invalid("automations.execution-conductor"))?;
    if event_type == "terminalPersisted" {
      self.confirm_pending_terminal(connection, at)?;
    } else if event_type == "terminalPersistFailed" {
      self.pending_terminal = None;
      self.effects.push("dropUnconfirmedTerminal".to_string());
    }

    let empty = Vec::new();
    for decision in decisions.as_array().unwrap_or(&empty) {
      let kind = decision["kind"].as_str().ok_or_else(|| invalid("automations.execution-conductor"))?;
      match kind {
        "occupy" => {
          let execution_id = self.required_execution_id()?.to_string();
          self.invariant(decision["execution_id"].as_str() == Some(execution_id.as_str()), "occupy execution mismatch")?;
          self.occupied = true;
          self.effects.push("occupy".to_string());
        }
        "persistStatus" => {
          let status = decision["status"].as_str().ok_or_else(|| invalid("automations.execution-conductor"))?;
          if event_type == "sessionAttached" && status == "running" {
            let session_id = op["sessionId"].as_str().ok_or_else(|| invalid("automations.execution-conductor"))?;
            let execution_id = self.required_execution_id()?.to_string();
            attach_session_in(connection, &execution_id, session_id, at)?;
            self.effects.push("attachSession:running".to_string());
          } else {
            self.persist_status(connection, status, decision["error"].as_str(), at)?;
          }
        }
        "attachSessionNoop" => {
          let session_id = decision["session_id"].as_str().ok_or_else(|| invalid("automations.execution-conductor"))?;
          let execution_id = self.required_execution_id()?.to_string();
          let execution = attach_session_in(connection, &execution_id, session_id, at)?;
          let status = execution["status"].as_str().ok_or_else(|| invalid("automations.execution-conductor"))?;
          self.invariant(status == "cancelling", "cancelled attach must preserve the readback status")?;
          self.effects.push(format!("attachSessionNoop:{status}"));
        }
        "publishExecution" => {
          let execution_id = self.required_execution_id()?.to_string();
          let execution = require_execution_in(connection, &execution_id)?;
          let status = execution["status"].as_str().ok_or_else(|| invalid("automations.execution-conductor"))?.to_string();
          self.publications.push(status.clone());
          self.effects.push(format!("publishExecution:{status}"));
        }
        "settleAdmission" => {
          self.invariant(!self.publications.is_empty(), "admission cannot settle before publish")?;
          let visibility = self.publications.last().cloned().ok_or_else(|| invalid("automations.execution-conductor"))?;
          self.admission_visibility.push(visibility);
          self.effects.push("settleAdmission".to_string());
        }
        "rejectAdmission" => {
          self.invariant(!self.publications.is_empty(), "admission cannot reject before terminal publish")?;
          let code = decision["code"].as_str().unwrap_or("unavailable");
          self.admission_visibility.push(format!("rejected:{code}"));
          self.effects.push("rejectAdmission".to_string());
        }
        "requestAbort" => {
          let session_id = decision["session_id"].as_str().ok_or_else(|| invalid("automations.execution-conductor"))?;
          self.aborts.push(session_id.to_string());
          self.effects.push("requestAbort".to_string());
        }
        "release" => {
          self.invariant(event_type == "terminalPersisted", "release requires terminal persistence confirmation")?;
          self.invariant(self.pending_terminal.is_none(), "release cannot precede terminal confirmation")?;
          let execution_id = self.required_execution_id()?.to_string();
          let execution = require_execution_in(connection, &execution_id)?;
          let status = execution["status"].as_str().ok_or_else(|| invalid("automations.execution-conductor"))?;
          self.invariant(is_terminal_execution_status(status), "release requires a persisted terminal status")?;
          self.invariant(self.occupied, "release requires an occupied lease")?;
          self.occupied = false;
          self.releases += 1;
          self.effects.push(format!("release:{status}"));
        }
        "keepOccupied" => {
          self.invariant(self.occupied, "keepOccupied requires an occupied lease")?;
          self.keep_occupied += 1;
          self.effects.push("keepOccupied".to_string());
        }
        "scheduleNext" => {
          self.invariant(!self.occupied, "scheduleNext requires a released lease")?;
          self.effects.push("scheduleNext".to_string());
        }
        "startDeadline" | "clearDeadline" | "disposeSession" => {
          self.effects.push(kind.to_string());
        }
        _ => return Err(corrupt(&format!("unexpected ledger decision {kind}"))),
      }
    }
    Ok(())
  }
}

fn conductor_now(connection: &rusqlite::Connection) -> PluginResult<String> {
  connection
    .query_row("select strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| row.get(0))
    .map_err(|error| PluginError::execution(format!("could not read automation conductor time: {error}")))
}

fn execution_conductor_in(
  input: &Value,
  connection: &rusqlite::Connection,
  ledger: &mut AutomationActiveLedger,
  conductor: &mut ShadowExecutionConductor,
) -> PluginResult<Value> {
  let execution_id = input["executionId"].as_str().ok_or_else(|| invalid("automations.execution-conductor"))?;
  let reset = input.get("reset") == Some(&Value::Bool(true));
  if reset {
    *ledger = AutomationActiveLedger::default();
    conductor.reset(execution_id);
  } else if conductor.execution_id.is_none() {
    conductor.reset(execution_id);
  } else {
    conductor.invariant(conductor.execution_id.as_deref() == Some(execution_id), "execution conductor state belongs to another execution")?;
  }

  let at = match input["at"].as_str() {
    Some(at) => at.to_string(),
    None => conductor_now(connection)?,
  };
  let empty = Vec::new();
  let ops = input["events"].as_array().unwrap_or(&empty);
  let mut decision_groups = Vec::new();
  for op in ops {
    let decisions = active_ledger_decisions(ledger, op)?;
    conductor.apply(connection, op, &serde_json::to_value(&decisions).unwrap(), &at)?;
    decision_groups.push(Value::Array(
      decisions.into_iter().map(|decision| serde_json::to_value(decision).unwrap()).collect(),
    ));
  }
  let pending_terminal = conductor
    .pending_terminal
    .as_ref()
    .map(|(status, error)| serde_json::json!({"status": status, "error": error}))
    .unwrap_or(Value::Null);
  Ok(serde_json::json!({
    "decisions": decision_groups,
    "snapshot": ledger.snapshot(),
    "effects": conductor.effects,
    "publications": conductor.publications,
    "admissionVisibility": conductor.admission_visibility,
    "aborts": conductor.aborts,
    "occupied": conductor.occupied,
    "pendingTerminal": pending_terminal,
    "releases": conductor.releases,
    "keepOccupied": conductor.keep_occupied,
  }))
}

fn execution_conductor_capability(
  input: &Value,
  ledger: &mut AutomationActiveLedger,
  conductor: &mut ShadowExecutionConductor,
) -> PluginResult<Value> {
  let connection = connect()?;
  execution_conductor_in(input, &connection, ledger, conductor)
}

fn active_ledger_decisions(
  ledger: &mut AutomationActiveLedger,
  op: &Value,
) -> PluginResult<Vec<modus_automations_core::LedgerDecision>> {
  let kind = op["type"].as_str().ok_or_else(|| invalid("automations.active-ledger"))?;
  let text = |key: &str| op[key].as_str().ok_or_else(|| invalid("automations.active-ledger"));
  Ok(match kind {
    "reserve" => ledger.reserve(text("executionId")?, text("automationId")?, op["windowOpen"].as_bool().unwrap_or(false)),
    "beginStartup" => {
      ledger.begin_startup();
      Vec::new()
    }
    "cancelRequested" => ledger.cancel_requested(text("reason")?),
    "windowClosed" => ledger.window_closed(text("reason")?),
    "serviceStopped" => ledger.service_stopped(text("reason")?),
    "sessionAttached" => ledger.session_attached(text("sessionId")?),
    "questionPending" => ledger.question_pending(text("sessionId")?),
    "turnSettled" => ledger.turn_settled(text("outcome")?, op["error"].as_str()),
    "failBeforePrompt" => ledger.fail_before_prompt(op["code"].as_str(), text("message")?),
    "cancelAfterAttachBeforePrompt" => ledger.cancel_after_attach_before_prompt(),
    "cleanupSucceeded" => ledger.cleanup_succeeded(),
    "cleanupFailed" => ledger.cleanup_failed(text("message")?),
    "terminalPersisted" => ledger.terminal_persisted(),
    "terminalPersistFailed" => ledger.terminal_persist_failed(text("message")?),
    _ => return Err(invalid("automations.active-ledger")),
  })
}

fn active_ledger_capability(input: &Value, ledger: &mut AutomationActiveLedger) -> PluginResult<Value> {
  if input.get("reset") == Some(&Value::Bool(true)) {
    *ledger = AutomationActiveLedger::default();
  }
  let empty = Vec::new();
  let ops = input["events"].as_array().unwrap_or(&empty);
  let mut decision_groups = Vec::new();
  for op in ops {
    decision_groups.push(Value::Array(
      active_ledger_decisions(ledger, op)?.into_iter().map(|decision| serde_json::to_value(decision).unwrap()).collect(),
    ));
  }
  Ok(serde_json::json!({
    "decisions": decision_groups,
    "snapshot": ledger.snapshot(),
  }))
}

fn stop_external_error() -> Value {
  serde_json::json!({
    "kind": "error",
    "errorCode": "not-found",
    "errorMessage": "This automation run is not active.",
  })
}

fn stop_external_success() -> Value {
  serde_json::json!({
    "kind": "stop",
    "errorCode": Value::Null,
    "errorMessage": Value::Null,
  })
}

/// Shadows `stopExecution` admission without mutating persisted state, requesting runtime abort,
/// or consuming any caller. The in-memory lease remains authoritative for the active execution;
/// cloning it for `cancel_requested` produces the same decisions a future conductor would apply.
fn stop_plan_in(input: &Value, connection: &rusqlite::Connection, ledger: &AutomationActiveLedger) -> PluginResult<Value> {
  let object = object(input, "automations.stop-plan", &["executionId", "reason"])?;
  let execution_id = required_trimmed_string(object, "executionId", 128, "automations.stop-plan")?;
  let reason = match object.get("reason") {
    None | Some(Value::Null) => "Automation stopped by the user.".to_string(),
    Some(Value::String(value)) if !value.trim().is_empty() && utf16_len(value) <= MAX_ERROR_LENGTH => value.clone(),
    _ => return Err(invalid("automations.stop-plan")),
  };
  let execution = read_execution_in(connection, &execution_id)?;
  let active_status = execution["status"]
    .as_str()
    .is_some_and(|status| ACTIVE_EXECUTION_STATUSES.contains(&status));
  let lease_snapshot = ledger.snapshot();
  let is_current = ledger.execution_id() == Some(execution_id.as_str()) && lease_snapshot["occupied"] == Value::Bool(true);
  if execution.is_null() || !active_status || !is_current {
    return Ok(serde_json::json!({
      "kind": "not-found",
      "execution": if execution.is_null() { Value::Null } else { execution },
      "external": stop_external_error(),
      "decisions": [],
      "runtimeAbort": Value::Null,
      "lease": lease_snapshot,
    }));
  }

  if lease_snapshot["terminalizing"] == Value::Bool(true) || !lease_snapshot["cancellationReason"].is_null() {
    return Ok(serde_json::json!({
      "kind": "noop",
      "execution": execution,
      "external": stop_external_success(),
      "decisions": [],
      "runtimeAbort": Value::Null,
      "lease": lease_snapshot,
    }));
  }

  let mut planned = ledger.clone();
  let decisions = planned.cancel_requested(&reason);
  let serialized = decisions
    .iter()
    .map(|decision| serde_json::to_value(decision).unwrap())
    .collect::<Vec<Value>>();
  let runtime_abort = serialized
    .iter()
    .find(|decision| decision["kind"] == "requestAbort")
    .map(|decision| serde_json::json!({"sessionId": decision["session_id"].clone()}))
    .unwrap_or(Value::Null);
  Ok(serde_json::json!({
    "kind": "cancel-planned",
    "execution": execution,
    "external": stop_external_success(),
    "decisions": serialized,
    "runtimeAbort": runtime_abort,
    "lease": lease_snapshot,
  }))
}

fn stop_plan_capability(input: &Value, ledger: &mut AutomationActiveLedger) -> PluginResult<Value> {
  let connection = connect()?;
  stop_plan_in(input, &connection, ledger)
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
  ClaimOccurrence,
  RecordMissedInterval,
  SetExecutionStatus,
  AttachSession,
  AttachRun,
  ListUnresolved,
  ReconcileUnresolved,
  ScanDue,
  ScanMissed,
  AdmitDue,
  AdmitManual,
  ActiveLedger,
  ExecutionConductor,
  StopPlan,
}

struct AutomationsCapability {
  kind: AutomationsCapabilityKind,
  ledger: Arc<Mutex<AutomationActiveLedger>>,
  conductor_ledger: Arc<Mutex<AutomationActiveLedger>>,
  conductor: Arc<Mutex<ShadowExecutionConductor>>,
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
        AutomationsCapabilityKind::ClaimOccurrence => {
          crate::plugins::sidecar_rpc::run_blocking(move || claim_occurrence_capability(&context)).await
        }
        AutomationsCapabilityKind::RecordMissedInterval => {
          crate::plugins::sidecar_rpc::run_blocking(move || record_missed_interval_capability(&context)).await
        }
        AutomationsCapabilityKind::SetExecutionStatus => {
          crate::plugins::sidecar_rpc::run_blocking(move || set_execution_status_capability(&context)).await
        }
        AutomationsCapabilityKind::AttachSession => {
          crate::plugins::sidecar_rpc::run_blocking(move || attach_session_capability(&context)).await
        }
        AutomationsCapabilityKind::AttachRun => {
          crate::plugins::sidecar_rpc::run_blocking(move || attach_run_capability(&context)).await
        }
        AutomationsCapabilityKind::ListUnresolved => {
          crate::plugins::sidecar_rpc::run_blocking(move || list_unresolved_capability(&context)).await
        }
        AutomationsCapabilityKind::ReconcileUnresolved => {
          crate::plugins::sidecar_rpc::run_blocking(move || reconcile_unresolved_capability(&context)).await
        }
        AutomationsCapabilityKind::ScanDue => {
          crate::plugins::sidecar_rpc::run_blocking(move || scan_due_capability(&context)).await
        }
        AutomationsCapabilityKind::ScanMissed => {
          crate::plugins::sidecar_rpc::run_blocking(move || scan_missed_capability(&context)).await
        }
        AutomationsCapabilityKind::AdmitDue => {
          crate::plugins::sidecar_rpc::run_blocking(move || admit_due_capability(&context)).await
        }
        AutomationsCapabilityKind::AdmitManual => {
          crate::plugins::sidecar_rpc::run_blocking(move || admit_manual_capability(&context)).await
        }
        AutomationsCapabilityKind::ActiveLedger => {
          let mut ledger = self.ledger.lock().map_err(|_| corrupt("Automation active ledger lock is poisoned"))?;
          active_ledger_capability(&context, &mut ledger)
        }
        AutomationsCapabilityKind::ExecutionConductor => {
          let ledger = Arc::clone(&self.conductor_ledger);
          let conductor = Arc::clone(&self.conductor);
          crate::plugins::sidecar_rpc::run_blocking(move || {
            let mut ledger = ledger.lock().map_err(|_| corrupt("Automation execution conductor ledger lock is poisoned"))?;
            let mut conductor = conductor.lock().map_err(|_| corrupt("Automation execution conductor lock is poisoned"))?;
            execution_conductor_capability(&context, &mut ledger, &mut conductor)
          })
          .await
        }
        AutomationsCapabilityKind::StopPlan => {
          let mut ledger = self.ledger.lock().map_err(|_| corrupt("Automation active ledger lock is poisoned"))?;
          stop_plan_capability(&context, &mut ledger)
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
      description: "Automation definitions, execution history, mutations, and execution-state shadow capabilities".to_string(),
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
    let ledger = Arc::new(Mutex::new(AutomationActiveLedger::default()));
    let conductor_ledger = Arc::new(Mutex::new(AutomationActiveLedger::default()));
    let conductor = Arc::new(Mutex::new(ShadowExecutionConductor::default()));
    CAPABILITIES
      .iter()
      .map(|capability| PluginCapabilityProvider {
        capability_id: (*capability).to_string(),
        capability_api_version: "1.0.0".to_string(),
        implementation: Arc::new(AutomationsCapability {
          ledger: Arc::clone(&ledger),
          conductor_ledger: Arc::clone(&conductor_ledger),
          conductor: Arc::clone(&conductor),
          kind: match *capability {
            CAPABILITY_LIST => AutomationsCapabilityKind::List,
            CAPABILITY_GET => AutomationsCapabilityKind::Get,
            CAPABILITY_DELETE => AutomationsCapabilityKind::Delete,
            CAPABILITY_SET_ENABLED => AutomationsCapabilityKind::SetEnabled,
            CAPABILITY_CREATE => AutomationsCapabilityKind::Create,
            CAPABILITY_UPDATE => AutomationsCapabilityKind::Update,
            CAPABILITY_NEXT_OCCURRENCE => AutomationsCapabilityKind::NextOccurrence,
            CAPABILITY_CLAIM_OCCURRENCE => AutomationsCapabilityKind::ClaimOccurrence,
            CAPABILITY_RECORD_MISSED_INTERVAL => AutomationsCapabilityKind::RecordMissedInterval,
            CAPABILITY_SET_EXECUTION_STATUS => AutomationsCapabilityKind::SetExecutionStatus,
            CAPABILITY_ATTACH_SESSION => AutomationsCapabilityKind::AttachSession,
            CAPABILITY_ATTACH_RUN => AutomationsCapabilityKind::AttachRun,
            CAPABILITY_LIST_UNRESOLVED => AutomationsCapabilityKind::ListUnresolved,
            CAPABILITY_RECONCILE_UNRESOLVED => AutomationsCapabilityKind::ReconcileUnresolved,
            CAPABILITY_SCAN_DUE => AutomationsCapabilityKind::ScanDue,
            CAPABILITY_SCAN_MISSED => AutomationsCapabilityKind::ScanMissed,
            CAPABILITY_ADMIT_DUE => AutomationsCapabilityKind::AdmitDue,
            CAPABILITY_ADMIT_MANUAL => AutomationsCapabilityKind::AdmitManual,
            CAPABILITY_ACTIVE_LEDGER => AutomationsCapabilityKind::ActiveLedger,
            CAPABILITY_EXECUTION_CONDUCTOR => AutomationsCapabilityKind::ExecutionConductor,
            CAPABILITY_STOP_PLAN => AutomationsCapabilityKind::StopPlan,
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

  fn manual_claim(trigger_key: &str) -> ClaimOccurrenceInput {
    ClaimOccurrenceInput {
      automation_id: "a".to_string(),
      expected_revision: 2,
      trigger_key: trigger_key.to_string(),
      trigger_kind: ClaimTriggerKind::Manual,
      scheduled_for: None,
      next_occurrence_at: None,
      occurred_at: "2026-01-01T12:00:00.000Z".to_string(),
    }
  }

  #[test]
  fn claims_manual_occurrences_exactly_once_and_enforces_the_global_busy_slot() {
    let mut connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    let input = manual_claim("manual:a:one");
    let claimed = claim_occurrence_in(&mut connection, &input, "2026-01-01T12:00:00.000Z").unwrap();
    assert_eq!(claimed.kind, "claimed");
    let execution = claimed.execution.unwrap();
    assert_eq!(execution["automationId"], "a");
    assert_eq!(execution["automationRevision"], 2);
    assert_eq!(execution["triggerKey"], "manual:a:one");
    assert_eq!(execution["triggerKind"], "manual");
    assert_eq!(execution["status"], "claimed");
    assert_eq!(execution["scheduledFor"], Value::Null);
    assert_eq!(execution["createdAt"], "2026-01-01T12:00:00.000Z");
    assert_eq!(execution["config"]["name"], "Daily");
    assert_eq!(execution["config"]["thinkingVariant"], "fast");

    let duplicate = claim_occurrence_in(&mut connection, &input, "2026-01-01T12:00:01.000Z").unwrap();
    assert_eq!(duplicate.kind, "duplicate");
    assert_eq!(duplicate.execution.unwrap()["id"], execution["id"]);
    let count: i64 = connection
      .query_row("select count(*) from automation_executions", [], |row| row.get(0))
      .unwrap();
    assert_eq!(count, 1);

    let busy = claim_occurrence_in(&mut connection, &manual_claim("manual:a:two"), "2026-01-01T12:00:02.000Z").unwrap();
    assert_eq!(busy.kind, "busy");
    assert!(busy.execution.is_none());
    let count: i64 = connection
      .query_row("select count(*) from automation_executions", [], |row| row.get(0))
      .unwrap();
    assert_eq!(count, 1);
  }

  #[test]
  fn claims_scheduled_occurrences_and_advances_next_occurrence_atomically() {
    let mut connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    connection
      .execute("update automations set next_occurrence_at = '2026-01-01T09:00:00.000Z' where id = 'a'", [])
      .unwrap();
    let input = ClaimOccurrenceInput {
      automation_id: "a".to_string(),
      expected_revision: 2,
      trigger_key: "scheduled:a:2026-01-01T09:00:00.000Z".to_string(),
      trigger_kind: ClaimTriggerKind::Scheduled,
      scheduled_for: Some("2026-01-01T09:00:00.000Z".to_string()),
      next_occurrence_at: Some(Some("2026-01-02T09:00:00.000Z".to_string())),
      occurred_at: "2026-01-01T09:00:00.000Z".to_string(),
    };
    let claimed = claim_occurrence_in(&mut connection, &input, "2026-01-01T09:00:00.000Z").unwrap();
    assert_eq!(claimed.kind, "claimed");
    let execution = claimed.execution.unwrap();
    assert_eq!(execution["triggerKind"], "scheduled");
    assert_eq!(execution["scheduledFor"], "2026-01-01T09:00:00.000Z");
    let definition = get_definition_in(&connection, "a").unwrap();
    assert_eq!(definition["nextOccurrenceAt"], "2026-01-02T09:00:00.000Z");
    assert_eq!(definition["updatedAt"], "2026-01-01T09:00:00.000Z");

    let stale = claim_occurrence_in(&mut connection, &input, "2026-01-01T09:00:01.000Z").unwrap();
    assert_eq!(stale.kind, "duplicate");
  }

  #[test]
  fn scans_only_the_first_due_action_and_the_next_wake() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    connection
      .execute(
        "update automations set time_zone = 'UTC', next_occurrence_at = '2026-01-01T09:00:00.000Z' where id = 'a'",
        [],
      )
      .unwrap();
    let scan = scan_due_in(&connection, "2026-01-01T10:00:00.000Z").unwrap();
    let actions = scan["actions"].as_array().unwrap();
    assert_eq!(actions.len(), 1);
    assert_eq!(actions[0]["triggerKey"], "scheduled:a:2026-01-01T09:00:00.000Z");
    assert_eq!(actions[0]["nextOccurrenceAt"], "2026-01-02T09:00:00.000Z");
    assert_eq!(scan["nextWakeAt"], "2026-01-01T09:00:00.000Z");
  }

  #[test]
  fn scans_future_wake_times_without_due_actions() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    connection
      .execute(
        "update automations set time_zone = 'UTC', next_occurrence_at = '2026-01-02T09:00:00.000Z' where id = 'a'",
        [],
      )
      .unwrap();
    let scan = scan_due_in(&connection, "2026-01-01T10:00:00.000Z").unwrap();
    assert_eq!(scan["actions"].as_array().unwrap().len(), 0);
    assert_eq!(scan["nextWakeAt"], "2026-01-02T09:00:00.000Z");
  }

  #[test]
  fn scans_elapsed_occurrences_as_one_missed_interval() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    connection
      .execute(
        "update automations set time_zone = 'UTC', next_occurrence_at = '2026-01-01T09:00:00.000Z' where id = 'a'",
        [],
      )
      .unwrap();
    let scan = scan_missed_in(&connection, "2026-01-03T10:00:00.000Z").unwrap();
    let intervals = scan["intervals"].as_array().unwrap();
    assert_eq!(intervals.len(), 1);
    assert_eq!(intervals[0]["first"], "2026-01-01T09:00:00.000Z");
    assert_eq!(intervals[0]["last"], "2026-01-03T09:00:00.000Z");
    assert_eq!(intervals[0]["count"], 3);
    assert_eq!(intervals[0]["nextOccurrenceAt"], "2026-01-04T09:00:00.000Z");
  }

  #[test]
  fn admits_elapsed_occurrences_once_and_records_later_due_occurrences_as_skipped() {
    let mut connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    connection
      .execute(
        "update automations set time_zone = 'UTC', next_occurrence_at = '2026-01-01T09:00:00.000Z' where id = 'a'",
        [],
      )
      .unwrap();

    let admitted = admit_due_in(&mut connection, "2026-01-03T10:00:00.000Z").unwrap();
    let claims = admitted["claims"].as_array().unwrap();
    assert_eq!(claims.len(), 3);
    assert_eq!(claims[0]["kind"], "claimed");
    assert_eq!(claims[0]["execution"]["status"], "claimed");
    assert_eq!(claims[1]["kind"], "skipped");
    assert_eq!(claims[1]["execution"]["status"], "skipped");
    assert_eq!(claims[2]["kind"], "skipped");
    assert_eq!(admitted["runtimeStarts"].as_array().unwrap().len(), 1);
    assert_eq!(admitted["runtimeStarts"][0]["executionId"], claims[0]["execution"]["id"]);
    assert_eq!(admitted["nextWakeAt"], "2026-01-04T09:00:00.000Z");
    assert_eq!(
      get_definition_in(&connection, "a").unwrap()["nextOccurrenceAt"],
      "2026-01-04T09:00:00.000Z",
    );
  }

  #[test]
  fn admits_only_one_runtime_start_across_due_automations() {
    let mut connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    connection
      .execute(
        "update automations set name = 'A daily', time_zone = 'UTC', next_occurrence_at = '2026-01-01T09:00:00.000Z' where id = 'a'",
        [],
      )
      .unwrap();
    connection
      .execute(
        "insert into automations (
           id, revision, name, instruction, schedule_json, time_zone, next_occurrence_at,
           workspace_id, cwd, agent_id, provider_id, model_id, thinking_level, thinking_variant,
           enabled, created_at, updated_at, deleted_at
         ) values (
           'b', 2, 'Z daily', 'Summarize', '{\"kind\":\"daily\",\"localTime\":\"09:30\"}',
           'UTC', '2026-01-01T09:30:00.000Z', 'workspace', '/repo', null, 'openai', 'model', 'minimal',
           null, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:01.000Z', null
         )",
        [],
      )
      .unwrap();

    let admitted = admit_due_in(&mut connection, "2026-01-01T10:00:00.000Z").unwrap();
    let claims = admitted["claims"].as_array().unwrap();
    assert_eq!(claims.len(), 2);
    assert_eq!(claims[0]["automationId"], "a");
    assert_eq!(claims[0]["kind"], "claimed");
    assert_eq!(claims[1]["automationId"], "b");
    assert_eq!(claims[1]["kind"], "skipped");
    assert_eq!(admitted["runtimeStarts"].as_array().unwrap().len(), 1);
    let count: i64 = connection
      .query_row("select count(*) from automation_executions", [], |row| row.get(0))
      .unwrap();
    assert_eq!(count, 2);
  }

  #[test]
  fn admits_manual_run_once_and_returns_only_a_runtime_start_request() {
    let mut connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);

    let admitted = admit_manual_in(&mut connection, "a", "2026-01-01T12:00:00.000Z", true).unwrap();
    assert_eq!(admitted["kind"], "claimed");
    assert_eq!(admitted["execution"]["status"], "claimed");
    assert_eq!(admitted["execution"]["triggerKind"], "manual");
    assert!(admitted["triggerKey"].as_str().unwrap().starts_with("manual:a:"));
    assert_eq!(admitted["runtimeStart"]["executionId"], admitted["execution"]["id"]);
    assert_eq!(admitted["execution"]["createdAt"], "2026-01-01T12:00:00.000Z");
  }

  #[test]
  fn manual_admission_preserves_busy_and_window_closed_decisions_without_writes() {
    let mut connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    admit_manual_in(&mut connection, "a", "2026-01-01T12:00:00.000Z", true).unwrap();

    let busy = admit_manual_in(&mut connection, "a", "2026-01-01T12:00:01.000Z", true).unwrap();
    assert_eq!(busy["kind"], "busy");
    assert_eq!(busy["runtimeStart"], Value::Null);
    let count: i64 = connection
      .query_row("select count(*) from automation_executions", [], |row| row.get(0))
      .unwrap();
    assert_eq!(count, 1);

    let mut closed_connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&closed_connection);
    let closed = admit_manual_in(&mut closed_connection, "a", "2026-01-01T12:00:00.000Z", false).unwrap();
    assert_eq!(closed["kind"], "window-closed");
    assert_eq!(closed["runtimeStart"], Value::Null);
    let closed_count: i64 = closed_connection
      .query_row("select count(*) from automation_executions", [], |row| row.get(0))
      .unwrap();
    assert_eq!(closed_count, 0);
  }

  #[test]
  fn manual_admission_reports_missing_or_disabled_definitions_without_claiming() {
    let mut connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);

    let missing = admit_manual_in(&mut connection, "missing", "2026-01-01T12:00:00.000Z", true).unwrap();
    assert_eq!(missing["kind"], "not-found");
    connection.execute("update automations set enabled = 0 where id = 'a'", []).unwrap();
    let disabled = admit_manual_in(&mut connection, "a", "2026-01-01T12:00:00.000Z", true).unwrap();
    assert_eq!(disabled["kind"], "disabled");
    assert_eq!(disabled["runtimeStart"], Value::Null);
    let count: i64 = connection
      .query_row("select count(*) from automation_executions", [], |row| row.get(0))
      .unwrap();
    assert_eq!(count, 0);
  }

  fn execution_count(connection: &rusqlite::Connection) -> i64 {
    connection
      .query_row("select count(*) from automation_executions", [], |row| row.get(0))
      .unwrap()
  }

  fn seed_active_execution(connection: &mut rusqlite::Connection, status: &str) -> String {
    let admitted = admit_manual_in(connection, "a", "2026-01-01T11:00:00.000Z", true).unwrap();
    let execution_id = admitted["execution"]["id"].as_str().unwrap().to_string();
    if status != "claimed" {
      set_execution_status_in(connection, &execution_id, status, "2026-01-01T11:00:01.000Z", None).unwrap();
    }
    execution_id
  }

  #[test]
  fn manual_admission_matches_shared_decision_fixtures() {
    let fixture: Value = serde_json::from_str(include_str!("fixtures/automation_manual_admission_races.json")).unwrap();
    for scenario in fixture["decisionScenarios"].as_array().unwrap() {
      let name = scenario["name"].as_str().unwrap();
      let mut connection = rusqlite::Connection::open_in_memory().unwrap();
      insert_definition(&connection);
      if let Some(status) = scenario["activeStatus"].as_str() {
        seed_active_execution(&mut connection, status);
      }
      if scenario["definition"].as_str().unwrap() == "disabled" {
        connection.execute("update automations set enabled = 0 where id = 'a'", []).unwrap();
      }
      let target = if scenario["definition"].as_str().unwrap() == "missing" { "missing" } else { "a" };
      let before = execution_count(&connection);
      let admitted = admit_manual_in(
        &mut connection,
        target,
        "2026-01-01T12:00:00.000Z",
        scenario["windowOpen"].as_bool().unwrap(),
      )
      .unwrap();
      let expected = &scenario["expected"];
      assert_eq!(admitted["kind"], expected["rawKind"], "{name}: raw kind");
      assert_eq!(admitted["external"], expected["external"], "{name}: external decision");
      assert_eq!(
        !admitted["runtimeStart"].is_null(),
        expected["runtimeStart"].as_bool().unwrap(),
        "{name}: runtimeStart",
      );
      assert_eq!(
        execution_count(&connection) - before,
        expected["executionCountDelta"].as_i64().unwrap(),
        "{name}: execution count",
      );
    }
  }

  #[test]
  fn manual_admission_claim_survives_as_claimed_when_runtime_start_is_not_consumed() {
    let fixture: Value = serde_json::from_str(include_str!("fixtures/automation_manual_admission_races.json")).unwrap();
    for scenario in fixture["raceScenarios"].as_array().unwrap() {
      assert!(!scenario["expected"]["activationSafe"].as_bool().unwrap());
      assert_eq!(scenario["expected"]["runtimeStartError"], "busy");
      let mut connection = rusqlite::Connection::open_in_memory().unwrap();
      insert_definition(&connection);
      let active_id = seed_active_execution(&mut connection, "running");
      connection
        .execute(
          "update automation_executions set status = ?1, completed_at = '2026-01-01T11:59:00.000Z' where id = ?2",
          rusqlite::params![scenario["terminalStatus"].as_str().unwrap(), active_id],
        )
        .unwrap();

      let admitted = admit_manual_in(&mut connection, "a", "2026-01-01T12:00:00.000Z", true).unwrap();
      assert_eq!(admitted["kind"], scenario["expected"]["manualClaim"]);
      assert_eq!(admitted["execution"]["status"], scenario["expected"]["orphanStatus"]);
      assert!(!admitted["runtimeStart"].is_null());
    }
  }

  #[test]
  fn busy_scheduled_claims_are_recorded_as_skipped_and_still_advance() {
    let mut connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    claim_occurrence_in(&mut connection, &manual_claim("manual:a:busy"), "2026-01-01T08:00:00.000Z").unwrap();
    connection
      .execute("update automations set next_occurrence_at = '2026-01-01T09:00:00.000Z' where id = 'a'", [])
      .unwrap();
    let input = ClaimOccurrenceInput {
      automation_id: "a".to_string(),
      expected_revision: 2,
      trigger_key: "scheduled:a:2026-01-01T09:00:00.000Z".to_string(),
      trigger_kind: ClaimTriggerKind::Scheduled,
      scheduled_for: Some("2026-01-01T09:00:00.000Z".to_string()),
      next_occurrence_at: Some(Some("2026-01-02T09:00:00.000Z".to_string())),
      occurred_at: "2026-01-01T09:00:00.000Z".to_string(),
    };
    let skipped = claim_occurrence_in(&mut connection, &input, "2026-01-01T09:00:00.000Z").unwrap();
    assert_eq!(skipped.kind, "skipped");
    let execution = skipped.execution.unwrap();
    assert_eq!(execution["status"], "skipped");
    assert_eq!(execution["completedAt"], execution["createdAt"]);
    assert_eq!(get_definition_in(&connection, "a").unwrap()["nextOccurrenceAt"], "2026-01-02T09:00:00.000Z");
  }

  #[test]
  fn classifies_not_due_disabled_and_stale_claims_without_writes() {
    let mut connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    connection
      .execute("update automations set next_occurrence_at = '2026-01-01T09:00:00.000Z' where id = 'a'", [])
      .unwrap();
    let scheduled = |trigger_key: &str| ClaimOccurrenceInput {
      automation_id: "a".to_string(),
      expected_revision: 2,
      trigger_key: trigger_key.to_string(),
      trigger_kind: ClaimTriggerKind::Scheduled,
      scheduled_for: Some("2026-01-01T09:00:00.000Z".to_string()),
      next_occurrence_at: Some(None),
      occurred_at: "2026-01-01T08:59:59.999Z".to_string(),
    };
    let not_due = claim_occurrence_in(&mut connection, &scheduled("scheduled:a:not-due"), "2026-01-01T08:59:59.999Z").unwrap();
    assert_eq!(not_due.kind, "not-due");
    connection.execute("update automations set enabled = 0 where id = 'a'", []).unwrap();
    let disabled = claim_occurrence_in(&mut connection, &scheduled("scheduled:a:disabled"), "2026-01-01T09:00:00.000Z").unwrap();
    assert_eq!(disabled.kind, "disabled");
    connection.execute("update automations set enabled = 1, revision = 3 where id = 'a'", []).unwrap();
    let stale = claim_occurrence_in(&mut connection, &scheduled("scheduled:a:stale"), "2026-01-01T09:00:00.000Z").unwrap();
    assert_eq!(stale.kind, "stale");
    let count: i64 = connection
      .query_row("select count(*) from automation_executions", [], |row| row.get(0))
      .unwrap();
    assert_eq!(count, 0);
  }

  #[test]
  fn attaches_session_and_run_then_applies_store_status_transitions() {
    let mut connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    let claimed = claim_occurrence_in(&mut connection, &manual_claim("manual:a:transitions"), "2026-01-01T12:00:00.000Z").unwrap();
    let execution_id = claimed.execution.unwrap()["id"].as_str().unwrap().to_string();

    let running = attach_session_in(&connection, &execution_id, " session-1 ", "2026-01-01T12:00:01.000Z").unwrap();
    assert_eq!(running["status"], "running");
    assert_eq!(running["sessionId"], "session-1");
    assert_eq!(running["startedAt"], "2026-01-01T12:00:01.000Z");

    let waiting = set_execution_status_in(&connection, &execution_id, "waiting_for_you", "2026-01-01T12:00:02.000Z", None).unwrap();
    assert_eq!(waiting["status"], "waiting_for_you");
    assert_eq!(waiting["completedAt"], Value::Null);

    let cancelling = set_execution_status_in(
      &connection,
      &execution_id,
      "cancelling",
      "2026-01-01T12:00:03.000Z",
      Some("Automation stopped by the user."),
    )
    .unwrap();
    assert_eq!(cancelling["status"], "cancelling");
    assert_eq!(cancelling["error"], "Automation stopped by the user.");
    assert_eq!(cancelling["completedAt"], Value::Null);

    let cancelled = set_execution_status_in(&connection, &execution_id, "cancelled", "2026-01-01T12:00:04.000Z", None).unwrap();
    assert_eq!(cancelled["status"], "cancelled");
    assert_eq!(cancelled["completedAt"], "2026-01-01T12:00:04.000Z");
    assert_eq!(cancelled["error"], "Automation stopped by the user.");

    let with_run = attach_run_in(&connection, &execution_id, " run-1 ").unwrap();
    assert_eq!(with_run["runId"], "run-1");
    let invalid = set_execution_status_in(&connection, &execution_id, "running", "2026-01-01T12:00:05.000Z", None).unwrap_err();
    assert_eq!(invalid.to_string(), "Cannot change execution from cancelled to running.");
    let idempotent = set_execution_status_in(&connection, &execution_id, "cancelled", "2026-01-01T12:00:06.000Z", None).unwrap();
    assert_eq!(idempotent["completedAt"], "2026-01-01T12:00:04.000Z");
  }

  #[test]
  fn truncates_execution_errors_like_utf16_text() {
    assert_eq!(truncate_utf16("abc", 1000), "abc");
    assert_eq!(truncate_utf16("abcdef", 3), "abc");
    assert_eq!(truncate_utf16("a😀bc", 2), "a");
    assert_eq!(truncate_utf16("a😀bc", 3), "a😀");
  }

  #[test]
  fn records_missed_intervals_once_and_advances_the_schedule() {
    let mut connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    connection
      .execute("update automations set next_occurrence_at = '2026-01-01T09:00:00.000Z' where id = 'a'", [])
      .unwrap();
    let input = MissedIntervalInput {
      automation_id: "a".to_string(),
      expected_revision: 2,
      first: "2026-01-01T09:00:00.000Z".to_string(),
      last: "2026-01-03T09:00:00.000Z".to_string(),
      count: 3,
      next_occurrence_at: Some("2026-01-04T09:00:00.000Z".to_string()),
      through: "2026-01-03T10:00:00.000Z".to_string(),
    };
    let missed = record_missed_interval_in(&mut connection, &input, "2026-01-03T10:00:00.000Z").unwrap();
    assert_eq!(missed["triggerKind"], "missed_interval");
    assert_eq!(missed["status"], "missed");
    assert_eq!(missed["scheduledFor"], "2026-01-01T09:00:00.000Z");
    assert_eq!(missed["missedFirst"], "2026-01-01T09:00:00.000Z");
    assert_eq!(missed["missedLast"], "2026-01-03T09:00:00.000Z");
    assert_eq!(missed["missedCount"], 3);
    assert_eq!(missed["createdAt"], missed["completedAt"]);
    assert_eq!(get_definition_in(&connection, "a").unwrap()["nextOccurrenceAt"], "2026-01-04T09:00:00.000Z");

    let duplicate = record_missed_interval_in(&mut connection, &input, "2026-01-03T10:00:01.000Z").unwrap();
    assert_eq!(duplicate["id"], missed["id"]);
    let count: i64 = connection
      .query_row("select count(*) from automation_executions", [], |row| row.get(0))
      .unwrap();
    assert_eq!(count, 1);
  }

  #[test]
  fn reconciles_only_unresolved_executions_in_creation_order() {
    let mut connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    let first = claim_occurrence_in(&mut connection, &manual_claim("manual:a:first"), "2026-01-01T12:00:00.000Z").unwrap();
    let first_id = first.execution.unwrap()["id"].as_str().unwrap().to_string();
    attach_session_in(&connection, &first_id, "session-1", "2026-01-01T12:00:01.000Z").unwrap();
    connection
      .execute(
        "insert into automation_executions (
           id, automation_id, automation_revision, trigger_key, trigger_kind, config_snapshot_json,
           status, created_at, completed_at
         ) values ('terminal', 'a', 2, 'manual:a:terminal', 'manual', '{}', 'completed', '2026-01-01T11:00:00.000Z', '2026-01-01T11:01:00.000Z')",
        [],
      )
      .unwrap();

    let unresolved = list_unresolved_executions_in(&connection).unwrap();
    let rows = unresolved.as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["id"], first_id);
    assert_eq!(reconcile_unresolved_in(&connection, "2026-01-01T12:10:00.000Z").unwrap(), 1);
    let interrupted = require_execution_in(&connection, &first_id).unwrap();
    assert_eq!(interrupted["status"], "interrupted");
    assert_eq!(interrupted["completedAt"], "2026-01-01T12:10:00.000Z");
    assert_eq!(interrupted["error"], "Execution interrupted when Praxis closed.");
    assert_eq!(list_unresolved_executions_in(&connection).unwrap(), serde_json::json!([]));
    assert_eq!(require_execution_in(&connection, "terminal").unwrap()["status"], "completed");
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

  fn active_ledger_scenario(name: &str) -> Value {
    let fixture: Value = serde_json::from_str(include_str!(
      "../../../../../crates/modus-automations-core/tests/fixtures/automation-active-ledger.json"
    ))
    .unwrap();
    fixture["scenarios"]
      .as_array()
      .unwrap()
      .iter()
      .find(|scenario| scenario["name"] == name)
      .unwrap_or_else(|| panic!("missing active ledger scenario {name}"))
      .clone()
  }

  fn rewrite_execution_id(value: &mut Value, execution_id: &str) {
    match value {
      Value::Object(object) => {
        for (key, nested) in object.iter_mut() {
          if matches!(key.as_str(), "executionId" | "execution_id") && nested.as_str() == Some("e") {
            *nested = Value::String(execution_id.to_string());
          } else {
            rewrite_execution_id(nested, execution_id);
          }
        }
      }
      Value::Array(values) => {
        for nested in values {
          rewrite_execution_id(nested, execution_id);
        }
      }
      _ => {}
    }
  }

  fn replay_active_ledger_scenario(name: &str, execution_id: &str) -> (Vec<Value>, Vec<Value>) {
    let scenario = active_ledger_scenario(name);
    let mut ops = scenario["ops"].clone();
    let mut expected = scenario["expected"]["decisions"].clone();
    rewrite_execution_id(&mut ops, execution_id);
    rewrite_execution_id(&mut expected, execution_id);

    let mut ledger = AutomationActiveLedger::default();
    let mut decision_groups = Vec::new();
    let mut snapshots = Vec::new();
    for (index, op) in ops.as_array().unwrap().iter().cloned().enumerate() {
      let result = active_ledger_capability(
        &serde_json::json!({
          "reset": index == 0,
          "events": [op],
        }),
        &mut ledger,
      )
      .unwrap();
      let decisions = result["decisions"][0].clone();
      assert_eq!(decisions, expected[index], "{name}: decisions for op {index}");
      decision_groups.push(decisions);
      snapshots.push(result["snapshot"].clone());
    }
    (decision_groups, snapshots)
  }

  fn manual_admission_connection() -> (rusqlite::Connection, Value) {
    let fixture: Value = serde_json::from_str(include_str!("fixtures/automation_manual_admission_races.json")).unwrap();
    let claimed = fixture["decisionScenarios"]
      .as_array()
      .unwrap()
      .iter()
      .find(|scenario| scenario["name"] == "claimed")
      .unwrap();
    let mut connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    let admitted = admit_manual_in(&mut connection, "a", "2026-01-01T12:00:00.000Z", true).unwrap();
    assert_eq!(admitted["kind"], claimed["expected"]["rawKind"]);
    assert_eq!(admitted["external"], claimed["expected"]["external"]);
    assert_eq!(admitted["runtimeStart"]["executionId"], admitted["execution"]["id"]);
    (connection, admitted["execution"].clone())
  }

  fn manual_admission_execution() -> Value {
    manual_admission_connection().1
  }

  fn due_admission_connection() -> (rusqlite::Connection, Value) {
    let mut connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    connection
      .execute(
        "update automations set time_zone = 'UTC', next_occurrence_at = '2026-01-01T09:00:00.000Z' where id = 'a'",
        [],
      )
      .unwrap();
    let admitted = admit_due_in(&mut connection, "2026-01-01T10:00:00.000Z").unwrap();
    assert_eq!(admitted["runtimeStarts"].as_array().unwrap().len(), 1);
    let claim = admitted["claims"][0].clone();
    assert_eq!(claim["kind"], "claimed");
    assert_eq!(admitted["runtimeStarts"][0]["executionId"], claim["execution"]["id"]);
    (connection, claim["execution"].clone())
  }

  fn due_admission_execution() -> Value {
    due_admission_connection().1
  }

  fn admission_boundary_claims() -> Vec<(&'static str, Value)> {
    vec![
      ("admit-manual", manual_admission_execution()),
      ("admit-due", due_admission_execution()),
    ]
  }

  fn has_decision(decisions: &Value, kind: &str) -> bool {
    decisions.as_array().unwrap().iter().any(|decision| decision["kind"] == kind)
  }

  fn conduct_active_ledger_scenario(
    name: &str,
    connection: &rusqlite::Connection,
    execution_id: &str,
  ) -> ShadowExecutionConductor {
    let scenario = active_ledger_scenario(name);
    let mut ops = scenario["ops"].clone();
    let mut expected = scenario["expected"]["decisions"].clone();
    rewrite_execution_id(&mut ops, execution_id);
    rewrite_execution_id(&mut expected, execution_id);

    let mut ledger = AutomationActiveLedger::default();
    let mut conductor = ShadowExecutionConductor::default();
    let result = execution_conductor_in(
      &serde_json::json!({
        "reset": true,
        "executionId": execution_id,
        "at": "2026-01-01T12:00:10.000Z",
        "events": ops,
      }),
      connection,
      &mut ledger,
      &mut conductor,
    )
    .unwrap();
    assert_eq!(result["decisions"], expected, "{name}: conductor decisions");
    assert_eq!(result["effects"], serde_json::to_value(&conductor.effects).unwrap(), "{name}: output effects");
    conductor
  }

  fn insert_execution(connection: &rusqlite::Connection, id: &str, status: &str, session_id: Option<&str>) {
    connection
      .execute(
        "insert into automation_executions (
           id, automation_id, automation_revision, trigger_key, trigger_kind, scheduled_for,
           config_snapshot_json, status, session_id, run_id, created_at, started_at, completed_at,
           error, missed_first, missed_last, missed_count
         ) values (?1, 'a', 2, ?1, 'manual', null, '{\"name\":\"Daily\"}', ?2, ?3, null,
           '2026-01-01T12:00:00.000Z', null, null, null, null, null, null)",
        rusqlite::params![id, status, session_id],
      )
      .unwrap();
  }

  fn stop_plan(ledger: &AutomationActiveLedger, connection: &rusqlite::Connection, execution_id: &str) -> Value {
    stop_plan_in(&serde_json::json!({"executionId": execution_id}), connection, ledger).unwrap()
  }

  fn decision_kinds(plan: &Value) -> Vec<String> {
    plan["decisions"]
      .as_array()
      .unwrap()
      .iter()
      .map(|decision| decision["kind"].as_str().unwrap().to_string())
      .collect()
  }

  #[test]
  fn stop_plan_cancels_before_attach_without_runtime_abort_or_mutation() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    insert_execution(&connection, "e", "claimed", None);
    let mut ledger = AutomationActiveLedger::default();
    ledger.reserve("e", "a", true);

    let plan = stop_plan(&ledger, &connection, "e");
    assert_eq!(plan["kind"], "cancel-planned");
    assert_eq!(plan["external"]["kind"], "stop");
    assert_eq!(plan["runtimeAbort"], Value::Null);
    assert_eq!(decision_kinds(&plan), vec!["clearDeadline", "persistStatus", "publishExecution"]);
    assert_eq!(plan["decisions"][1]["status"], "cancelling");
    assert_eq!(plan["decisions"][1]["error"], "Automation stopped by the user.");
    assert_eq!(read_execution_in(&connection, "e").unwrap()["status"], "claimed", "plan must not write cancellation");
    assert!(ledger.snapshot()["cancellationReason"].is_null(), "plan must not mutate the lease");
  }

  #[test]
  fn stop_plan_after_attach_requests_runtime_abort() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    insert_execution(&connection, "e", "running", Some("s"));
    let mut ledger = AutomationActiveLedger::default();
    ledger.reserve("e", "a", true);
    ledger.session_attached("s");

    let plan = stop_plan(&ledger, &connection, "e");
    assert_eq!(plan["kind"], "cancel-planned");
    assert_eq!(plan["runtimeAbort"]["sessionId"], "s");
    assert_eq!(decision_kinds(&plan), vec!["clearDeadline", "persistStatus", "publishExecution", "requestAbort"]);
  }

  #[test]
  fn stop_plan_noops_for_duplicate_cancellation_and_rejects_non_current_execution() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    insert_execution(&connection, "e", "running", Some("s"));
    insert_execution(&connection, "other", "claimed", None);
    let mut ledger = AutomationActiveLedger::default();
    ledger.reserve("e", "a", true);
    ledger.session_attached("s");
    ledger.cancel_requested("Automation stopped by the user.");

    let duplicate = stop_plan(&ledger, &connection, "e");
    assert_eq!(duplicate["kind"], "noop");
    assert_eq!(duplicate["decisions"].as_array().unwrap().len(), 0);

    let other = stop_plan(&ledger, &connection, "other");
    assert_eq!(other["kind"], "not-found");
    assert_eq!(other["external"]["errorMessage"], "This automation run is not active.");
  }

  #[test]
  fn stop_plan_noops_while_terminalizing() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    insert_definition(&connection);
    insert_execution(&connection, "e", "running", Some("s"));
    let mut ledger = AutomationActiveLedger::default();
    ledger.reserve("e", "a", true);
    ledger.session_attached("s");
    ledger.turn_settled("ok", None);

    let plan = stop_plan(&ledger, &connection, "e");
    assert_eq!(plan["kind"], "noop");
    assert_eq!(plan["decisions"].as_array().unwrap().len(), 0);
    assert_eq!(plan["runtimeAbort"], Value::Null);
  }

  #[test]
  fn stop_plan_is_registered_as_a_compiled_shadow_capability() {
    let manifest = AutomationsPlugin::manifest_definition();
    assert!(
      manifest.provides.iter().any(|provision| provision.capability == CAPABILITY_STOP_PLAN),
      "stop plan must be declared in the plugin manifest",
    );
    assert!(
      AutomationsPlugin.providers().iter().any(|provider| provider.capability_id == CAPABILITY_STOP_PLAN),
      "stop plan must be compiled into the plugin providers",
    );
  }

  #[test]
  fn execution_conductor_is_registered_as_a_compiled_shadow_capability() {
    let manifest = AutomationsPlugin::manifest_definition();
    assert!(
      manifest.provides.iter().any(|provision| provision.capability == CAPABILITY_EXECUTION_CONDUCTOR),
      "execution conductor must be declared in the plugin manifest",
    );
    assert!(
      AutomationsPlugin.providers().iter().any(|provider| provider.capability_id == CAPABILITY_EXECUTION_CONDUCTOR),
      "execution conductor must be compiled into the plugin providers",
    );
  }

  #[test]
  fn shadow_conductor_applies_attach_publish_and_admission_in_lease_order() {
    for (source, (connection, execution)) in [
      ("admit-manual", manual_admission_connection()),
      ("admit-due", due_admission_connection()),
    ] {
      let execution_id = execution["id"].as_str().unwrap();
      let conductor = conduct_active_ledger_scenario("successful-run-releases-and-schedules", &connection, execution_id);
      assert_eq!(conductor.publications, vec!["running", "completed"], "{source}: persisted publication order");
      assert_eq!(conductor.admission_visibility, vec!["running"], "{source}: admission resolves only after running publish");
      assert_eq!(conductor.releases, 1, "{source}: confirmed terminal effect releases once");
      assert!(!conductor.occupied, "{source}: lease is released");
      assert!(
        conductor.effects.windows(2).any(|pair| pair == ["publishExecution:running", "settleAdmission"]),
        "{source}: publish immediately precedes externally visible admission",
      );
      assert!(
        conductor.effects.windows(3).any(|triple| triple == ["confirmTerminal:completed", "publishExecution:completed", "release:completed"]),
        "{source}: terminal confirmation precedes publish and release",
      );
    }
  }

  #[test]
  fn shadow_conductor_preserves_cancellation_abort_and_fail_closed_effects() {
    for (source, (connection, execution)) in [
      ("admit-manual", manual_admission_connection()),
      ("admit-due", due_admission_connection()),
    ] {
      let execution_id = execution["id"].as_str().unwrap();
      let before = conduct_active_ledger_scenario(
        "cancel-during-create-never-aborts-and-admission-still-settles-on-attach",
        &connection,
        execution_id,
      );
      assert!(before.aborts.is_empty(), "{source}: cancellation before sessionId never aborts");
      assert!(
        before.effects.iter().any(|effect| effect == "attachSessionNoop:cancelling"),
        "{source}: attach during cancelling is an explicit no-op readback",
      );
      assert_eq!(before.admission_visibility, vec!["cancelling"], "{source}: cancelled attach settles admission with the readback status");
      assert_eq!(before.releases, 1, "{source}: cancellation release waits for confirmed terminal effect");

      let (after_connection, after_execution) = if source == "admit-manual" {
        manual_admission_connection()
      } else {
        due_admission_connection()
      };
      let after = conduct_active_ledger_scenario(
        "cancel-after-attach-requests-abort-and-terminal-waits-for-settlement",
        &after_connection,
        after_execution["id"].as_str().unwrap(),
      );
      assert_eq!(after.aborts, vec!["s"], "{source}: cancellation after sessionId requests abort");
      assert!(
        after.effects.windows(3).any(|triple| triple == ["confirmTerminal:cancelled", "publishExecution:cancelled", "release:cancelled"]),
        "{source}: cancelled release only follows terminal confirmation",
      );

      let (failed_connection, failed_execution) = if source == "admit-manual" {
        manual_admission_connection()
      } else {
        due_admission_connection()
      };
      let failed = conduct_active_ledger_scenario(
        "terminal-persistence-failure-keeps-the-slot-occupied",
        &failed_connection,
        failed_execution["id"].as_str().unwrap(),
      );
      let final_execution = require_execution_in(&failed_connection, failed_execution["id"].as_str().unwrap()).unwrap();
      assert_eq!(final_execution["status"], "cleanup_failed", "{source}: failed terminal persistence is fail-closed");
      assert_eq!(failed.releases, 0, "{source}: failed terminal persistence never releases");
      assert_eq!(failed.keep_occupied, 1, "{source}: failure keeps lease occupied");
      assert!(failed.occupied, "{source}: fail-closed lease remains occupied");
    }
  }

  #[test]
  fn shadow_conductor_keeps_unconfirmed_terminal_effects_invisible_to_the_store() {
    let (connection, execution) = manual_admission_connection();
    let execution_id = execution["id"].as_str().unwrap();
    let conductor = conduct_active_ledger_scenario(
      "terminal-persist-confirmation-pending-keeps-the-lease-occupied",
      &connection,
      execution_id,
    );
    let stored = require_execution_in(&connection, execution_id).unwrap();
    assert_eq!(stored["status"], "running", "unconfirmed terminal write must not become visible");
    assert_eq!(conductor.releases, 0, "unconfirmed terminal write cannot release");
    assert!(conductor.occupied, "unconfirmed terminal write keeps the lease occupied");
    assert!(conductor.pending_terminal.is_some(), "terminal effect remains pending confirmation");
  }

  #[test]
  fn admission_claims_replay_through_active_ledger_boundary_until_confirmed_release() {
    for (source, execution) in admission_boundary_claims() {
      let execution_id = execution["id"].as_str().unwrap();
      let (decisions, snapshots) = replay_active_ledger_scenario("successful-run-releases-and-schedules", execution_id);

      assert_eq!(snapshots[0]["phase"], "reserved", "{source}: claim reserves synchronously");
      assert_eq!(snapshots[0]["occupied"], true, "{source}: reserve occupies the lease");
      assert!(
        decisions[0].as_array().unwrap().iter().any(|decision| {
          decision["kind"] == "occupy" && decision["execution_id"] == execution_id
        }),
        "{source}: reserve occupies the admitted execution",
      );
      assert_eq!(snapshots[1]["phase"], "starting", "{source}: startup follows reservation");

      let attach = &decisions[2];
      assert_eq!(snapshots[2]["phase"], "attached", "{source}: attach publishes attached lease");
      assert_eq!(snapshots[2]["admission"], "settled", "{source}: attach settles admission");
      assert!(has_decision(attach, "publishExecution"), "{source}: attach publishes the execution");
      assert!(has_decision(attach, "settleAdmission"), "{source}: attach settles admission");

      assert_eq!(snapshots[3]["phase"], "terminalizing", "{source}: settlement is not release");
      assert_eq!(snapshots[3]["occupied"], true, "{source}: terminalizing keeps the lease occupied");
      assert!(
        !has_decision(&decisions[3], "release"),
        "{source}: terminal persistence is still unconfirmed",
      );
      assert!(has_decision(&decisions[4], "release"), "{source}: confirmation releases the lease");
      assert!(has_decision(&decisions[4], "scheduleNext"), "{source}: release schedules the next scan");
      assert_eq!(snapshots[4]["phase"], "released", "{source}: confirmed terminal effects release");
      assert_eq!(snapshots[4]["occupied"], false, "{source}: released lease is free");
    }
  }

  #[test]
  fn admission_claims_follow_shared_cancel_before_and_after_attach_contracts() {
    for (source, execution) in admission_boundary_claims() {
      let execution_id = execution["id"].as_str().unwrap();
      let (before, before_snapshots) = replay_active_ledger_scenario(
        "cancel-during-create-never-aborts-and-admission-still-settles-on-attach",
        execution_id,
      );
      assert_eq!(before_snapshots[2]["phase"], "cancelling", "{source}: cancel before session is lease state");
      assert!(
        !has_decision(&before[2], "requestAbort"),
        "{source}: cancel before sessionId never requests abort",
      );
      assert!(
        has_decision(&before[3], "settleAdmission"),
        "{source}: attach may win the create/cancel race and still settle admission",
      );
      assert!(has_decision(&before[6], "release"), "{source}: pre-prompt cancellation releases only after confirmation");

      let (after, after_snapshots) = replay_active_ledger_scenario(
        "cancel-after-attach-requests-abort-and-terminal-waits-for-settlement",
        execution_id,
      );
      assert_eq!(after_snapshots[3]["phase"], "cancelling", "{source}: cancel after attach enters cancelling");
      assert!(
        after[3].as_array().unwrap().iter().any(|decision| {
          decision["kind"] == "requestAbort" && decision["session_id"] == "s"
        }),
        "{source}: cancel after sessionId requests abort",
      );
      assert!(
        !has_decision(&after[4], "release"),
        "{source}: settled cancellation does not release before persistence confirmation",
      );
      assert!(has_decision(&after[5], "release"), "{source}: confirmed cancellation releases the lease");
    }
  }

  #[test]
  fn admission_claims_keep_the_lease_fail_closed_until_terminal_effects_are_confirmed() {
    for (source, execution) in admission_boundary_claims() {
      let execution_id = execution["id"].as_str().unwrap();
      let (pending_decisions, pending_snapshots) = replay_active_ledger_scenario(
        "terminal-persist-confirmation-pending-keeps-the-lease-occupied",
        execution_id,
      );
      let final_pending = pending_snapshots.last().unwrap();
      assert_eq!(final_pending["phase"], "terminalizing", "{source}: terminal write is in flight");
      assert_eq!(final_pending["occupied"], true, "{source}: unconfirmed terminal effect keeps the lease");
      assert!(
        pending_decisions.iter().all(|decisions| !has_decision(decisions, "release")),
        "{source}: no release decision exists before terminal persistence confirmation",
      );

      let (failed_decisions, failed_snapshots) = replay_active_ledger_scenario(
        "terminal-persistence-failure-keeps-the-slot-occupied",
        execution_id,
      );
      let final_failed = failed_snapshots.last().unwrap();
      assert_eq!(final_failed["occupied"], true, "{source}: persistence failure stays fail-closed");
      assert!(
        has_decision(failed_decisions.last().unwrap(), "keepOccupied"),
        "{source}: persistence failure explicitly keeps the lease occupied",
      );
      assert!(
        failed_decisions.iter().all(|decisions| !has_decision(decisions, "release")),
        "{source}: persistence failure never releases the lease",
      );
    }
  }

  #[test]
  fn active_ledger_capability_replays_shadow_events_without_runtime() {
    let mut ledger = AutomationActiveLedger::default();
    let result = active_ledger_capability(
      &serde_json::json!({
        "reset": true,
        "events": [
          {"type":"reserve","executionId":"e","automationId":"a","windowOpen":true},
          {"type":"beginStartup"},
          {"type":"sessionAttached","sessionId":"s"},
          {"type":"cancelRequested","reason":"Automation stopped by the user."}
        ]
      }),
      &mut ledger,
    )
    .unwrap();
    assert_eq!(result["decisions"].as_array().unwrap().len(), 4);
    assert_eq!(result["decisions"][0][0]["kind"], "occupy");
    assert_eq!(result["decisions"][3].as_array().unwrap().iter().any(|decision| decision["kind"] == "requestAbort"), true);
    assert_eq!(result["snapshot"]["phase"], "cancelling");
    assert_eq!(result["snapshot"]["occupied"], true);
  }
}
