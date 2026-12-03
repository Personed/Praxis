use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use rusqlite::types::Value as SqlValue;
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

pub const AGENT_EVENT_PAGE_PLUGIN_ID: &str = "@modus/agent-event-page";
pub const CAPABILITY_LIST_PAGE: &str = "agent-events.list-page";
const CAPABILITIES: [&str; 1] = [CAPABILITY_LIST_PAGE];
const CHANNEL: &str = "agent:list-event-page";

const DEFAULT_AGENT_EVENT_PAGE_SIZE: i64 = 128;
pub const MAX_AGENT_EVENT_PAGE_SIZE: i64 = 256;
pub const MAX_RUN_EVENT_PAYLOAD_PAGE_BYTES: i64 = 8 * 1024 * 1024;
const MAX_AGENT_EVENT_SUMMARY_ROWS_PER_KIND: i64 = 512;
const MAX_AGENT_GROUP_ACTIVITY_EVENTS: i64 = 512;
const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;
const QA_FIELDS: [&str; 4] = [
  "__qaCheckSnapshot",
  "__qaCheckConfigStable",
  "__qaCheckSourceStable",
  "__qaCheckSourceRevision",
];
const MESSAGE_STREAM_TYPES: [&str; 5] = [
  "message.started",
  "message.delta",
  "message.completed",
  "thinking.delta",
  "thinking.completed",
];
const TOOL_STREAM_TYPES: [&str; 4] = ["tool.started", "tool.output", "tool.delta", "tool.ended"];

#[derive(Debug, Clone, Default, PartialEq)]
struct PageOptions {
  backward: bool,
  after_cursor: Option<i64>,
  before_cursor: Option<i64>,
  snapshot_cursor: Option<i64>,
  limit: Option<i64>,
  run_id: Option<String>,
  include_summary: bool,
  include_activity: bool,
}

#[derive(Debug, Clone)]
struct EventRow {
  cursor: i64,
  id: String,
  payload_json: String,
  created_at: String,
}

#[derive(Debug, Clone, PartialEq)]
struct EventItem {
  id: String,
  event: Map<String, Value>,
  created_at: Option<String>,
  updated_at: Option<String>,
  range: Option<(i64, i64)>,
}

impl EventItem {
  fn event_type(&self) -> Option<&str> {
    self.event.get("type").and_then(Value::as_str)
  }

  fn into_value(self) -> Value {
    let mut value = Map::new();
    value.insert("id".to_string(), Value::String(self.id));
    value.insert("event".to_string(), Value::Object(self.event));
    if let Some(created_at) = self.created_at {
      value.insert("createdAt".to_string(), Value::String(created_at));
    }
    if let Some(updated_at) = self.updated_at {
      value.insert("updatedAt".to_string(), Value::String(updated_at));
    }
    if let Some((first, last)) = self.range {
      value.insert("sourceCursorRange".to_string(), serde_json::json!({ "first": first, "last": last }));
    }
    Value::Object(value)
  }
}

fn execution(message: impl Into<String>) -> PluginError {
  PluginError::execution(message)
}

fn db_error(error: rusqlite::Error) -> PluginError {
  execution(format!("could not read agent events: {error}"))
}

/* ── IPC validation (mirrors agentEventPageRequestSchema) ─────────────── */

pub(crate) fn js_type_name(value: &Value) -> &'static str {
  match value {
    Value::Null => "null",
    Value::Bool(_) => "boolean",
    Value::Number(_) => "number",
    Value::String(_) => "string",
    Value::Array(_) => "array",
    Value::Object(_) => "object",
  }
}

pub(crate) fn unrecognized_keys_issue(keys: &[&String]) -> String {
  let quoted = keys.iter().map(|key| format!("\"{key}\"")).collect::<Vec<_>>().join(", ");
  if keys.len() == 1 { format!("Unrecognized key: {quoted}") } else { format!("Unrecognized keys: {quoted}") }
}

pub(crate) fn non_empty_trimmed(value: Option<&Value>, max_utf16: Option<usize>) -> Result<String, String> {
  match value {
    None => Err("Invalid input: expected string, received undefined".to_string()),
    Some(Value::String(text)) => {
      let trimmed = js_trim(text);
      if trimmed.is_empty() {
        return Err("Too small: expected string to have >=1 characters".to_string());
      }
      if let Some(max) = max_utf16
        && trimmed.encode_utf16().count() > max
      {
        return Err(format!("Too big: expected string to have <={max} characters"));
      }
      Ok(trimmed.to_string())
    }
    Some(other) => Err(format!("Invalid input: expected string, received {}", js_type_name(other))),
  }
}

pub(crate) fn js_trim(text: &str) -> &str {
  text.trim_matches(|character: char| character.is_whitespace() || character == '\u{FEFF}')
}

fn safe_integer(value: &Value) -> Option<i64> {
  if let Some(integer) = value.as_i64() {
    return (-MAX_SAFE_INTEGER..=MAX_SAFE_INTEGER).contains(&integer).then_some(integer);
  }
  let float = value.as_f64()?;
  (float.fract() == 0.0 && float.abs() <= MAX_SAFE_INTEGER as f64).then_some(float as i64)
}

/// Outcome of one strict Zod object branch: `aborted` mirrors Zod's fatal
/// (type) issues, which hide the branch's issues behind a generic union error.
struct BranchParse {
  aborted: bool,
  issues: Vec<String>,
  options: PageOptions,
}

const INT_TOO_BIG: &str = "Too big: expected int to be <=9007199254740991";
const INT_TOO_SMALL: &str = "Too small: expected int to be >=-9007199254740991";

/// `z.number().int()...`: returns the integer, or `None` for fatal issues.
fn zod_integer(value: &Value, safe_issue_count: usize, issues: &mut Vec<String>) -> Option<i64> {
  let float = value.as_f64()?;
  if value.as_i64().is_none() && value.as_u64().is_none() && float.fract() != 0.0 {
    return None;
  }
  if float > MAX_SAFE_INTEGER as f64 || value.as_u64().is_some_and(|integer| integer > MAX_SAFE_INTEGER as u64) {
    issues.extend(std::iter::repeat_n(INT_TOO_BIG.to_string(), safe_issue_count));
    return Some(i64::MAX);
  }
  if float < -(MAX_SAFE_INTEGER as f64) || value.as_i64().is_some_and(|integer| integer < -MAX_SAFE_INTEGER) {
    issues.extend(std::iter::repeat_n(INT_TOO_SMALL.to_string(), safe_issue_count));
    return Some(i64::MIN);
  }
  Some(value.as_i64().unwrap_or(float as i64))
}

fn parse_branch(object: &Map<String, Value>, backward: bool) -> BranchParse {
  let mut result = BranchParse { aborted: false, issues: Vec::new(), options: PageOptions { backward, ..PageOptions::default() } };
  let expected_direction = if backward { "backward" } else { "forward" };
  match object.get("direction") {
    Some(Value::String(direction)) if direction == expected_direction => {}
    None if !backward => {}
    _ => result.aborted = true,
  }
  let cursor_keys: &[&str] = if backward { &["beforeCursor", "snapshotCursor"] } else { &["afterCursor", "snapshotCursor"] };
  for key in cursor_keys {
    let Some(value) = object.get(*key) else { continue };
    match zod_integer(value, 2, &mut result.issues) {
      None => result.aborted = true,
      Some(cursor) => {
        if cursor < 0 {
          result.issues.push("Too small: expected number to be >=0".to_string());
        }
        let slot = match *key {
          "beforeCursor" => &mut result.options.before_cursor,
          "afterCursor" => &mut result.options.after_cursor,
          _ => &mut result.options.snapshot_cursor,
        };
        *slot = Some(cursor);
      }
    }
  }
  if let Some(value) = object.get("limit") {
    match zod_integer(value, 1, &mut result.issues) {
      None => result.aborted = true,
      Some(limit) => {
        if limit < 1 {
          result.issues.push("Too small: expected number to be >=1".to_string());
        } else if limit > MAX_AGENT_EVENT_PAGE_SIZE {
          result.issues.push(format!("Too big: expected number to be <={MAX_AGENT_EVENT_PAGE_SIZE}"));
        }
        result.options.limit = Some(limit);
      }
    }
  }
  if !backward && let Some(value) = object.get("runId") {
    match value {
      Value::String(_) => match non_empty_trimmed(Some(value), Some(128)) {
        Ok(run_id) => result.options.run_id = Some(run_id),
        Err(issue) => result.issues.push(issue),
      },
      _ => result.aborted = true,
    }
  }
  for key in ["includeSummary", "includeActivity"] {
    match object.get(key) {
      None => {}
      Some(Value::Bool(flag)) => {
        if key == "includeSummary" {
          result.options.include_summary = *flag;
        } else {
          result.options.include_activity = *flag;
        }
      }
      Some(_) => result.aborted = true,
    }
  }
  let allowed: &[&str] = if backward {
    &["direction", "beforeCursor", "snapshotCursor", "limit", "includeSummary", "includeActivity"]
  } else {
    &["direction", "afterCursor", "snapshotCursor", "limit", "runId", "includeSummary", "includeActivity"]
  };
  let unknown = object.keys().filter(|key| !allowed.contains(&key.as_str())).collect::<Vec<_>>();
  if !unknown.is_empty() {
    result.issues.push(unrecognized_keys_issue(&unknown));
  }
  result
}

fn parse_options(value: &Value) -> Result<PageOptions, Vec<String>> {
  let generic = || vec!["Invalid input".to_string()];
  let object = value.as_object().ok_or_else(generic)?;
  let branches = [parse_branch(object, true), parse_branch(object, false)];
  if let Some(valid) = branches.iter().find(|branch| !branch.aborted && branch.issues.is_empty()) {
    return Ok(valid.options.clone());
  }
  let mut candidates = branches.into_iter().filter(|branch| !branch.aborted);
  match (candidates.next(), candidates.next()) {
    (Some(only), None) => Err(only.issues),
    _ => Err(generic()),
  }
}

fn parse_request(input: &Value) -> PluginResult<(String, PageOptions)> {
  let invalid = |issues: Vec<String>| execution(format!("Invalid IPC payload for {CHANNEL}: {}", issues.join(", ")));
  let Some(object) = input.as_object() else {
    return Err(invalid(vec![format!("Invalid input: expected object, received {}", js_type_name(input))]));
  };
  let mut issues = Vec::new();
  let session_id = non_empty_trimmed(object.get("sessionId"), None).map_err(|issue| issues.push(issue)).ok();
  let options = match object.get("options") {
    None => {
      issues.push("Invalid input".to_string());
      None
    }
    Some(value) => parse_options(value).map_err(|branch_issues| issues.extend(branch_issues)).ok(),
  };
  let unknown = object.keys().filter(|key| key.as_str() != "sessionId" && key.as_str() != "options").collect::<Vec<_>>();
  if !unknown.is_empty() {
    issues.push(unrecognized_keys_issue(&unknown));
  }
  match (session_id, options) {
    (Some(session_id), Some(options)) if issues.is_empty() => Ok((session_id, options)),
    _ => Err(invalid(issues)),
  }
}

/* ── JavaScript value semantics used by the shared event fold ────────── */

fn js_number_string(number: &serde_json::Number) -> String {
  if let Some(integer) = number.as_i64() {
    return integer.to_string();
  }
  if let Some(integer) = number.as_u64() {
    return integer.to_string();
  }
  let float = number.as_f64().unwrap_or(f64::NAN);
  if float.fract() == 0.0 && float.abs() < 1e21 { format!("{float:.0}") } else { float.to_string() }
}

fn js_string(value: Option<&Value>) -> String {
  match value {
    None => "undefined".to_string(),
    Some(Value::Null) => "null".to_string(),
    Some(Value::Bool(flag)) => flag.to_string(),
    Some(Value::Number(number)) => js_number_string(number),
    Some(Value::String(text)) => text.clone(),
    Some(Value::Array(items)) => items
      .iter()
      .map(|item| if item.is_null() { String::new() } else { js_string(Some(item)) })
      .collect::<Vec<_>>()
      .join(","),
    Some(Value::Object(_)) => "[object Object]".to_string(),
  }
}

fn js_number(value: Option<&Value>) -> f64 {
  match value {
    None => f64::NAN,
    Some(Value::Null) => 0.0,
    Some(Value::Bool(flag)) => f64::from(u8::from(*flag)),
    Some(Value::Number(number)) => number.as_f64().unwrap_or(f64::NAN),
    _ => f64::NAN,
  }
}

fn js_add(left: Option<&Value>, right: Option<&Value>) -> Value {
  let stringish = |value: Option<&Value>| matches!(value, Some(Value::String(_) | Value::Array(_) | Value::Object(_)));
  if stringish(left) || stringish(right) {
    return Value::String(format!("{}{}", js_string(left), js_string(right)));
  }
  let sum = js_number(left) + js_number(right);
  if !sum.is_finite() {
    return Value::Null;
  }
  if sum.fract() == 0.0 && sum.abs() <= MAX_SAFE_INTEGER as f64 {
    return Value::from(sum as i64);
  }
  serde_json::Number::from_f64(sum).map_or(Value::Null, Value::Number)
}

/* ── Shared event fold (port of src/shared/agent-events.ts) ──────────── */

fn fold_key(event: &Map<String, Value>) -> Option<String> {
  let event_type = js_string(event.get("type"));
  // Tool starts/ends are lifecycle events for one call, not for the whole run.
  // Keying them by run alone collapses every same-type tool event in a turn and
  // can erase an earlier terminal tool when a later one hydrates in the same page.
  if matches!(event_type.as_str(), "tool.started" | "tool.ended")
    && let Some(Value::String(tool_call_id)) = event.get("toolCallId")
  {
    return Some(format!("{event_type}:{tool_call_id}"));
  }
  if let Some(Value::String(run_id)) = event.get("runId") {
    return Some(format!("{event_type}:{run_id}"));
  }
  let field = match event.get("type").and_then(Value::as_str)? {
    "message.started" | "message.completed" | "message.delta" | "thinking.delta" => "messageId",
    "tool.output" | "tool.delta" => "toolCallId",
    "session.status" => "sessionId",
    _ => return None,
  };
  Some(format!("{event_type}:{}", js_string(event.get(field))))
}

fn item_cursor(item: &EventItem) -> Option<i64> {
  item.event.get("eventCursor").and_then(|value| {
    let cursor = safe_integer(value)?;
    (value.as_f64()? == cursor as f64).then_some(cursor)
  })
}

fn cursor_range(item: &EventItem) -> Option<(i64, i64)> {
  item.range.or_else(|| item_cursor(item).map(|cursor| (cursor, cursor)))
}

fn fold_into(previous: &EventItem, next: EventItem) -> EventItem {
  let previous_range = cursor_range(previous);
  let next_range = cursor_range(&next);
  let source_range = match (previous_range, next_range) {
    (Some(left), Some(right)) => Some((left.0.min(right.0), left.1.max(right.1))),
    (left, right) => left.or(right),
  };
  let next_created_at = next.created_at.clone();
  let with_end = |mut item: EventItem| {
    if source_range.is_some() {
      item.range = source_range;
    }
    if next_created_at.is_some() {
      item.updated_at = next_created_at.clone();
    }
    item
  };
  let previous_type = previous.event_type();
  let next_type = next.event_type();
  let accumulated_field = match (previous_type, next_type) {
    (Some("message.delta"), Some("message.delta")) | (Some("thinking.delta"), Some("thinking.delta")) => Some("delta"),
    (Some("tool.output"), Some("tool.output")) => Some("output"),
    _ => None,
  };
  let Some(field) = accumulated_field else {
    return next;
  };
  if let (Some(previous_range), Some(next_range)) = (previous_range, next_range) {
    if next_range.0 <= previous_range.0 && next_range.1 >= previous_range.1 {
      return with_end(next);
    }
    if previous_range.0 <= next_range.0 && previous_range.1 >= next_range.1 {
      return with_end(previous.clone());
    }
  }
  let mut event = previous.event.clone();
  for (key, value) in &next.event {
    event.insert(key.clone(), value.clone());
  }
  event.insert(field.to_string(), js_add(previous.event.get(field), next.event.get(field)));
  with_end(EventItem { event, ..previous.clone() })
}

fn fold_events(items: Vec<EventItem>) -> Vec<EventItem> {
  let mut result: Vec<EventItem> = Vec::with_capacity(items.len());
  let mut index_by_key: HashMap<String, usize> = HashMap::new();
  for item in items {
    if let Some(key) = fold_key(&item.event) {
      if let Some(&at) = index_by_key.get(&key) {
        let folded = fold_into(&result[at], item);
        result[at] = folded;
        continue;
      }
      index_by_key.insert(key, result.len());
    }
    result.push(item);
  }
  result
}

/* ── SQLite helpers ──────────────────────────────────────────────────── */

fn column_exists(connection: &rusqlite::Connection, table: &str, column: &str) -> PluginResult<bool> {
  let mut statement = connection
    .prepare(&format!("pragma table_xinfo({table})"))
    .map_err(|error| execution(format!("could not inspect agent events: {error}")))?;
  let names = statement
    .query_map([], |row| row.get::<_, String>(1))
    .map_err(|error| execution(format!("could not inspect agent events: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| execution(format!("could not inspect agent events: {error}")))?;
  Ok(names.iter().any(|name| name == column))
}

fn add_column_if_missing(connection: &rusqlite::Connection, column: &str, definition: &str) -> PluginResult<()> {
  if !column_exists(connection, "agent_events", column)? {
    connection
      .execute_batch(&format!("alter table agent_events add column {column} {definition}"))
      .map_err(|error| execution(format!("could not migrate agent events: {error}")))?;
  }
  Ok(())
}

pub(crate) fn ensure_schema(connection: &rusqlite::Connection) -> PluginResult<()> {
  crate::plugins::agent_runs::ensure_schema(connection)?;
  connection
    .execute_batch(
      "create table if not exists agent_events (
         event_cursor integer primary key autoincrement,
         id text not null unique,
         session_id text not null references agent_sessions(id) on delete cascade,
         type text not null,
         payload_json text not null,
         created_at text not null,
         run_id generated always as (case when json_valid(payload_json) then json_extract(payload_json, '$.runId') end) virtual,
         tool_call_id generated always as (case when json_valid(payload_json) then json_extract(payload_json, '$.toolCallId') end) virtual,
         message_id generated always as (case when json_valid(payload_json) then json_extract(payload_json, '$.messageId') end) virtual
       );
       create index if not exists idx_agent_events_session_id on agent_events(session_id)",
    )
    .map_err(|error| execution(format!("could not initialize agent events: {error}")))?;
  add_column_if_missing(
    connection,
    "run_id",
    "generated always as (case when json_valid(payload_json) then json_extract(payload_json, '$.runId') end) virtual",
  )?;
  add_column_if_missing(
    connection,
    "tool_call_id",
    "generated always as (case when json_valid(payload_json) then json_extract(payload_json, '$.toolCallId') end) virtual",
  )?;
  add_column_if_missing(
    connection,
    "message_id",
    "generated always as (case when json_valid(payload_json) then json_extract(payload_json, '$.messageId') end) virtual",
  )?;
  connection
    .execute_batch(
      "create index if not exists idx_agent_events_session_tool_call_cursor on agent_events(session_id, tool_call_id, event_cursor);
       create index if not exists idx_agent_events_session_message_cursor on agent_events(session_id, message_id, event_cursor)",
    )
    .map_err(|error| execution(format!("could not initialize agent events: {error}")))
}

fn placeholders(count: usize) -> String {
  vec!["?"; count].join(", ")
}

fn text(value: &str) -> SqlValue {
  SqlValue::Text(value.to_string())
}

fn texts<'a>(values: impl IntoIterator<Item = &'a String>) -> Vec<SqlValue> {
  values.into_iter().map(|value| text(value)).collect()
}

fn type_values(types: &[&str]) -> Vec<SqlValue> {
  types.iter().map(|value| text(value)).collect()
}

fn identity_lookup_sql(field: &str) -> String {
  if field == "toolCallId" {
    "tool_call_id".to_string()
  } else {
    "message_id".to_string()
  }
}

fn read_text(row: &rusqlite::Row<'_>, index: usize) -> rusqlite::Result<String> {
  Ok(match row.get::<_, SqlValue>(index)? {
    SqlValue::Text(value) => value,
    SqlValue::Blob(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
    SqlValue::Integer(value) => value.to_string(),
    SqlValue::Real(value) => value.to_string(),
    SqlValue::Null => "null".to_string(),
  })
}

/// Rows must select `id, payload_json, created_at, event_cursor` in that order.
fn query_event_rows(connection: &rusqlite::Connection, sql: &str, params: Vec<SqlValue>) -> PluginResult<Vec<EventRow>> {
  let mut statement = connection.prepare(sql).map_err(db_error)?;
  statement
    .query_map(rusqlite::params_from_iter(params), |row| {
      Ok(EventRow { id: read_text(row, 0)?, payload_json: read_text(row, 1)?, created_at: read_text(row, 2)?, cursor: row.get(3)? })
    })
    .map_err(db_error)?
    .collect::<Result<Vec<_>, _>>()
    .map_err(db_error)
}

fn query_candidates(connection: &rusqlite::Connection, sql: &str, params: Vec<SqlValue>) -> PluginResult<Vec<(i64, Option<i64>)>> {
  let mut statement = connection.prepare(sql).map_err(db_error)?;
  statement
    .query_map(rusqlite::params_from_iter(params), |row| Ok((row.get(0)?, row.get(1)?)))
    .map_err(db_error)?
    .collect::<Result<Vec<_>, _>>()
    .map_err(db_error)
}

fn query_optional_i64(connection: &rusqlite::Connection, sql: &str, params: Vec<SqlValue>) -> PluginResult<Option<Option<i64>>> {
  use rusqlite::OptionalExtension;
  connection
    .query_row(sql, rusqlite::params_from_iter(params), |row| row.get::<_, Option<i64>>(0))
    .optional()
    .map_err(db_error)
}

fn is_safe(value: i64) -> bool {
  (-MAX_SAFE_INTEGER..=MAX_SAFE_INTEGER).contains(&value)
}

fn parse_row(row: &EventRow) -> PluginResult<EventItem> {
  let invalid = || execution(format!("Invalid persisted agent event payload (event {}, cursor {}).", row.id, row.cursor));
  let Ok(Value::Object(mut payload)) = serde_json::from_str::<Value>(&row.payload_json) else {
    return Err(invalid());
  };
  for field in QA_FIELDS {
    payload.remove(field);
  }
  payload.insert("eventCursor".to_string(), Value::from(row.cursor));
  Ok(EventItem { id: row.id.clone(), event: payload, created_at: Some(row.created_at.clone()), updated_at: None, range: None })
}

fn parse_rows(rows: &[EventRow]) -> PluginResult<Vec<EventItem>> {
  rows.iter().map(parse_row).collect()
}

/* ── Page reads (port of listAgentEventPage) ─────────────────────────── */

fn list_page(connection: &rusqlite::Connection, session_id: &str, options: &PageOptions) -> PluginResult<Value> {
  let run_id = options.run_id.as_deref();
  let after_cursor = if options.backward { None } else { Some(options.after_cursor.unwrap_or(0)) };
  let before_cursor = if options.backward { options.before_cursor } else { None };
  let requested_limit = options.limit.unwrap_or(DEFAULT_AGENT_EVENT_PAGE_SIZE);
  if let Some(run_id) = run_id
    && (js_trim(run_id).is_empty() || run_id.encode_utf16().count() > 128)
  {
    return Err(execution("Agent run ID must be a non-empty string of at most 128 characters."));
  }
  if run_id.is_some() && options.backward {
    return Err(execution("Run-scoped agent event pages only support forward traversal."));
  }
  if [after_cursor, before_cursor].into_iter().flatten().any(|cursor| !is_safe(cursor) || cursor < 0) {
    return Err(execution("Agent event cursor must be a non-negative safe integer."));
  }
  if !is_safe(requested_limit) || requested_limit < 1 {
    return Err(execution("Agent event page size must be a positive safe integer."));
  }
  let limit = requested_limit.min(MAX_AGENT_EVENT_PAGE_SIZE);
  let snapshot_cursor = match options.snapshot_cursor {
    Some(cursor) => cursor,
    None => query_optional_i64(
      connection,
      "select coalesce(max(rowid), 0) as cursor from agent_events where session_id = ?",
      vec![text(session_id)],
    )?
    .flatten()
    .unwrap_or(0),
  };
  if !is_safe(snapshot_cursor) || snapshot_cursor < 0 {
    return Err(execution("Agent event snapshot cursor must be a non-negative safe integer."));
  }

  let (mut rows, has_more) = match run_id {
    Some(run_id) => list_run_tool_rows(connection, session_id, run_id, after_cursor.unwrap_or(0), snapshot_cursor, limit)?,
    None => list_bounded_rows(connection, session_id, options.backward, after_cursor, before_cursor, snapshot_cursor, limit)?,
  };
  if options.backward {
    rows.reverse();
  }
  let parsed = parse_rows(&rows)?;
  let events = if run_id.is_some() {
    parsed
  } else {
    let page_events = match expand_streams(connection, session_id, &rows, &parsed, snapshot_cursor)? {
      Some(expanded) => fold_events(expanded),
      None => parsed,
    };
    backfill_user_prompts(connection, session_id, page_events, snapshot_cursor)?
  };
  let summary = if run_id.is_none() && options.include_summary { list_summary(connection, session_id, snapshot_cursor)? } else { Vec::new() };
  let activity = if run_id.is_none() && options.include_activity { list_activity(connection, session_id, snapshot_cursor)? } else { Vec::new() };
  let next_cursor = if options.backward { rows.first() } else { rows.last() }.map(|row| row.cursor);
  let to_values = |items: Vec<EventItem>| Value::Array(items.into_iter().map(EventItem::into_value).collect());
  let mut page = Map::new();
  page.insert("events".to_string(), to_values(events));
  page.insert("summaryEvents".to_string(), to_values(summary));
  page.insert("activityEvents".to_string(), to_values(activity));
  page.insert("snapshotCursor".to_string(), Value::from(snapshot_cursor));
  if let Some(next_cursor) = next_cursor {
    page.insert("nextCursor".to_string(), Value::from(next_cursor));
  }
  page.insert("hasMore".to_string(), Value::Bool(has_more));
  Ok(Value::Object(page))
}

fn list_bounded_rows(
  connection: &rusqlite::Connection,
  session_id: &str,
  backward: bool,
  after_cursor: Option<i64>,
  before_cursor: Option<i64>,
  snapshot_cursor: i64,
  page_limit: i64,
) -> PluginResult<(Vec<EventRow>, bool)> {
  let candidates = if !backward {
    query_candidates(
      connection,
      "select rowid as event_cursor, length(cast(payload_json as blob)) as payload_bytes
       from agent_events
       where session_id = ? and rowid > ? and rowid <= ?
       order by rowid asc limit ?",
      vec![text(session_id), SqlValue::Integer(after_cursor.unwrap_or(0)), SqlValue::Integer(snapshot_cursor), SqlValue::Integer(page_limit + 1)],
    )?
  } else if let Some(before_cursor) = before_cursor {
    query_candidates(
      connection,
      "select rowid as event_cursor, length(cast(payload_json as blob)) as payload_bytes
       from agent_events
       where session_id = ? and rowid < ? and rowid <= ?
       order by rowid desc limit ?",
      vec![text(session_id), SqlValue::Integer(before_cursor), SqlValue::Integer(snapshot_cursor), SqlValue::Integer(page_limit + 1)],
    )?
  } else {
    query_candidates(
      connection,
      "select rowid as event_cursor, length(cast(payload_json as blob)) as payload_bytes
       from agent_events
       where session_id = ? and rowid <= ?
       order by rowid desc limit ?",
      vec![text(session_id), SqlValue::Integer(snapshot_cursor), SqlValue::Integer(page_limit + 1)],
    )?
  };

  let mut selected: Vec<i64> = Vec::new();
  let mut total_payload_bytes = 0_i64;
  let mut has_more = false;
  for (index, (cursor, payload_bytes)) in candidates.iter().enumerate() {
    let payload_bytes = match payload_bytes {
      Some(bytes) if is_safe(*cursor) && is_safe(*bytes) && *bytes >= 0 => *bytes,
      _ => return Err(execution("Agent event page has invalid stored payload sizes.")),
    };
    if selected.len() as i64 >= page_limit {
      has_more = true;
      break;
    }
    if payload_bytes > MAX_RUN_EVENT_PAYLOAD_PAGE_BYTES - total_payload_bytes {
      if selected.is_empty() {
        // An event is indivisible at this API boundary: return it alone.
        selected.push(*cursor);
        has_more = index + 1 < candidates.len();
        break;
      }
      has_more = true;
      break;
    }
    selected.push(*cursor);
    total_payload_bytes += payload_bytes;
  }
  if selected.is_empty() {
    return Ok((Vec::new(), has_more));
  }
  let mut params = vec![text(session_id), SqlValue::Integer(snapshot_cursor)];
  params.extend(selected.iter().map(|cursor| SqlValue::Integer(*cursor)));
  let rows = query_event_rows(
    connection,
    &format!(
      "select id, payload_json, created_at, rowid as event_cursor
       from agent_events
       where session_id = ? and rowid <= ?
         and rowid in ({})
       order by rowid {}",
      placeholders(selected.len()),
      if backward { "desc" } else { "asc" }
    ),
    params,
  )?;
  Ok((rows, has_more))
}

struct OrderedIds {
  order: Vec<String>,
  seen: HashSet<String>,
}

impl OrderedIds {
  fn new() -> Self {
    Self { order: Vec::new(), seen: HashSet::new() }
  }

  fn insert(&mut self, id: &str) {
    if self.seen.insert(id.to_string()) {
      self.order.push(id.to_string());
    }
  }

  fn is_empty(&self) -> bool {
    self.order.is_empty()
  }
}

fn expand_streams(
  connection: &rusqlite::Connection,
  session_id: &str,
  page_rows: &[EventRow],
  page_events: &[EventItem],
  snapshot_cursor: i64,
) -> PluginResult<Option<Vec<EventItem>>> {
  let (Some(first), Some(last)) = (page_rows.first(), page_rows.last()) else {
    return Ok(None);
  };
  let (first_cursor, last_cursor) = (first.cursor, last.cursor);
  let mut page_message_ids = OrderedIds::new();
  let mut page_tool_call_ids = OrderedIds::new();
  for item in page_events {
    let event_type = item.event_type().unwrap_or_default();
    if matches!(event_type, "message.started" | "message.completed" | "thinking.completed" | "message.delta" | "thinking.delta")
      && let Some(Value::String(message_id)) = item.event.get("messageId")
    {
      page_message_ids.insert(message_id);
    } else if matches!(event_type, "tool.started" | "tool.output" | "tool.ended")
      && let Some(Value::String(tool_call_id)) = item.event.get("toolCallId")
    {
      page_tool_call_ids.insert(tool_call_id);
    }
  }

  let find_cross_boundary_ids = |types: &[&str], field: &str, ids: &OrderedIds| -> PluginResult<OrderedIds> {
    let mut crossed = OrderedIds::new();
    if ids.is_empty() {
      return Ok(crossed);
    }
    let mut params = vec![text(session_id), SqlValue::Integer(snapshot_cursor)];
    params.extend(type_values(types));
    params.extend([SqlValue::Integer(first_cursor), SqlValue::Integer(last_cursor)]);
    params.extend(texts(&ids.order));
    let sql = format!(
      "select payload_json from agent_events
       where session_id = ? and rowid <= ? and type in ({})
         and (rowid < ? or rowid > ?) and json_valid(payload_json)
         and {} in ({})",
      placeholders(types.len()),
      identity_lookup_sql(field),
      placeholders(ids.order.len())
    );
    let mut statement = connection.prepare(&sql).map_err(db_error)?;
    let payloads = statement
      .query_map(rusqlite::params_from_iter(params), |row| read_text(row, 0))
      .map_err(db_error)?
      .collect::<Result<Vec<_>, _>>()
      .map_err(db_error)?;
    for payload in payloads {
      // Invalid records are surfaced when their cursor is read as a page.
      if let Ok(Value::Object(payload)) = serde_json::from_str::<Value>(&payload)
        && let Some(Value::String(identity)) = payload.get(field)
      {
        crossed.insert(identity);
      }
    }
    Ok(crossed)
  };
  let message_ids = find_cross_boundary_ids(&["message.delta", "thinking.delta"], "messageId", &page_message_ids)?;
  let tool_call_ids = find_cross_boundary_ids(&["tool.output"], "toolCallId", &page_tool_call_ids)?;
  if message_ids.is_empty() && tool_call_ids.is_empty() && page_message_ids.is_empty() {
    return Ok(None);
  }

  // Preflight the complete stream rows before materializing them so a page
  // never expands past the payload budget; callers continue by cursor instead.
  let mut expanded_bytes = page_rows.iter().map(|row| row.payload_json.len() as i64).sum::<i64>();
  if expanded_bytes > MAX_RUN_EVENT_PAYLOAD_PAGE_BYTES {
    return Ok(None);
  }
  let additional_bytes = |types: &[&str], field: &str, ids: &OrderedIds| -> PluginResult<Option<i64>> {
    if ids.is_empty() {
      return Ok(Some(0));
    }
    let mut params = vec![text(session_id), SqlValue::Integer(snapshot_cursor), SqlValue::Integer(first_cursor), SqlValue::Integer(last_cursor)];
    params.extend(type_values(types));
    params.extend(texts(&ids.order));
    let sql = format!(
      "select coalesce(sum(length(cast(payload_json as blob))), 0) as payload_bytes
       from agent_events
       where session_id = ? and rowid <= ? and (rowid < ? or rowid > ?)
         and type in ({}) and json_valid(payload_json)
         and {} in ({})",
      placeholders(types.len()),
      identity_lookup_sql(field),
      placeholders(ids.order.len())
    );
    Ok(query_optional_i64(connection, &sql, params)?.flatten())
  };
  let message_bytes = additional_bytes(&MESSAGE_STREAM_TYPES, "messageId", &message_ids)?;
  let tool_bytes = additional_bytes(&TOOL_STREAM_TYPES, "toolCallId", &tool_call_ids)?;
  let (Some(message_bytes), Some(tool_bytes)) = (message_bytes, tool_bytes) else {
    return Ok(None);
  };
  if !is_safe(message_bytes)
    || !is_safe(tool_bytes)
    || message_bytes < 0
    || tool_bytes < 0
    || message_bytes > MAX_RUN_EVENT_PAYLOAD_PAGE_BYTES - expanded_bytes
  {
    return Ok(None);
  }
  expanded_bytes += message_bytes;
  if tool_bytes > MAX_RUN_EVENT_PAYLOAD_PAGE_BYTES - expanded_bytes {
    return Ok(None);
  }
  expanded_bytes += tool_bytes;

  let run_rows_from = format!(
    "
    from agent_events as message
    join agent_events as r
      on r.session_id = message.session_id
     and r.type = 'run.started'
     and r.rowid = (
       select max(previous.rowid)
       from agent_events as previous
       where previous.session_id = message.session_id
         and previous.type = 'run.started'
         and previous.rowid < message.rowid
     )
     and not exists (
       select 1
       from agent_events as terminal
       where terminal.session_id = message.session_id
         and terminal.rowid > r.rowid
         and terminal.rowid < message.rowid
         and terminal.type in ('run.completed', 'run.failed', 'run.blocked', 'run.cancelled')
         and json_valid(terminal.payload_json)
         and terminal.run_id = r.run_id
     )
     and not exists (
       select 1
       from agent_events as earlier_run
       where earlier_run.session_id = message.session_id
         and earlier_run.type = 'run.started'
         and earlier_run.rowid < r.rowid
         and json_valid(earlier_run.payload_json)
         and not exists (
           select 1
           from agent_events as earlier_terminal
           where earlier_terminal.session_id = message.session_id
             and earlier_terminal.rowid > earlier_run.rowid
             and earlier_terminal.rowid < message.rowid
             and earlier_terminal.type in (
               'run.completed', 'run.failed', 'run.blocked', 'run.cancelled'
             )
             and json_valid(earlier_terminal.payload_json)
             and earlier_terminal.run_id = earlier_run.run_id
         )
     )
    where message.session_id = ? and message.rowid <= ?
      and message.type = 'message.started' and json_valid(message.payload_json)
      and json_extract(message.payload_json, '$.role') = 'assistant'
      and json_extract(message.payload_json, '$.messageId') in ({})
      and (
        message.rowid between ? and ?
        or message.rowid = (
          select max(previous.rowid)
          from agent_events as previous
          where previous.session_id = message.session_id
            and previous.type = 'message.started'
            and json_valid(previous.payload_json)
            and json_extract(previous.payload_json, '$.role') = 'assistant'
            and json_extract(previous.payload_json, '$.messageId') =
              json_extract(message.payload_json, '$.messageId')
            and previous.rowid < ?
        )
      )",
    placeholders(page_message_ids.order.len())
  );
  let mut run_rows_params = vec![text(session_id), SqlValue::Integer(snapshot_cursor)];
  run_rows_params.extend(texts(&page_message_ids.order));
  run_rows_params.extend([SqlValue::Integer(first_cursor), SqlValue::Integer(last_cursor), SqlValue::Integer(first_cursor)]);
  if !page_message_ids.is_empty() {
    let mut params = run_rows_params.clone();
    params.extend([SqlValue::Integer(first_cursor), SqlValue::Integer(last_cursor)]);
    let candidates = query_candidates(
      connection,
      &format!(
        "select r.rowid as event_cursor, max(length(cast(r.payload_json as blob))) as payload_bytes
         {run_rows_from}
         and (r.rowid < ? or r.rowid > ?)
         group by r.rowid
         order by r.rowid asc"
      ),
      params,
    )?;
    for (cursor, payload_bytes) in candidates {
      match payload_bytes {
        Some(bytes) if is_safe(cursor) && is_safe(bytes) && bytes >= 0 && bytes <= MAX_RUN_EVENT_PAYLOAD_PAGE_BYTES - expanded_bytes => {
          expanded_bytes += bytes;
        }
        _ => return Ok(None),
      }
    }
  }

  let mut expanded: BTreeMap<i64, EventRow> = page_rows.iter().map(|row| (row.cursor, row.clone())).collect();
  let mut load_rows = |types: &[&str], field: &str, ids: &OrderedIds| -> PluginResult<()> {
    if ids.is_empty() {
      return Ok(());
    }
    let mut params = vec![text(session_id), SqlValue::Integer(snapshot_cursor)];
    params.extend(type_values(types));
    params.extend(texts(&ids.order));
    let rows = query_event_rows(
      connection,
      &format!(
        "select id, payload_json, created_at, rowid as event_cursor
         from agent_events
         where session_id = ? and rowid <= ? and type in ({})
           and json_valid(payload_json)
           and {} in ({})
         order by rowid asc",
        placeholders(types.len()),
        identity_lookup_sql(field),
        placeholders(ids.order.len())
      ),
      params,
    )?;
    for row in rows {
      expanded.insert(row.cursor, row);
    }
    Ok(())
  };
  load_rows(&MESSAGE_STREAM_TYPES, "messageId", &message_ids)?;
  load_rows(&TOOL_STREAM_TYPES, "toolCallId", &tool_call_ids)?;
  if !page_message_ids.is_empty() {
    let rows = query_event_rows(
      connection,
      &format!("select r.id, r.payload_json, r.created_at, r.rowid as event_cursor {run_rows_from} order by r.rowid asc"),
      run_rows_params,
    )?;
    for row in rows {
      expanded.insert(row.cursor, row);
    }
  }
  Ok(Some(parse_rows(&expanded.into_values().collect::<Vec<_>>())?))
}

fn run_range(connection: &rusqlite::Connection, session_id: &str, run_id: &str, snapshot_cursor: i64) -> PluginResult<(i64, i64)> {
  let start = query_optional_i64(
    connection,
    "select rowid as event_cursor
     from agent_events
     where session_id = ? and rowid <= ? and type = 'run.started'
       and json_valid(payload_json) and json_extract(payload_json, '$.runId') = ?
     order by rowid desc limit 1",
    vec![text(session_id), SqlValue::Integer(snapshot_cursor), text(run_id)],
  )?
  .flatten()
  .ok_or_else(|| execution("Run-scoped event history is unavailable: run start was not found."))?;
  let overlap = || execution("Run-scoped event history is unavailable because run boundaries overlap.");
  let prior_overlap = query_optional_i64(
    connection,
    "select 1 as found
     from agent_events as previous
     where previous.session_id = ? and previous.rowid < ?
       and previous.type = 'run.started' and json_valid(previous.payload_json)
       and coalesce(json_extract(previous.payload_json, '$.runId'), '') <> ?
       and not exists (
         select 1
         from agent_events as terminal
         where terminal.session_id = previous.session_id
           and terminal.rowid > previous.rowid and terminal.rowid < ?
           and terminal.type in (
             'run.completed', 'run.failed', 'run.blocked', 'run.cancelled'
           )
           and json_valid(terminal.payload_json)
           and json_extract(terminal.payload_json, '$.runId') =
             json_extract(previous.payload_json, '$.runId')
       )
     limit 1",
    vec![text(session_id), SqlValue::Integer(start), text(run_id), SqlValue::Integer(start)],
  )?;
  if prior_overlap.is_some() {
    return Err(overlap());
  }
  let terminal = query_optional_i64(
    connection,
    "select rowid as event_cursor
     from agent_events
     where session_id = ? and rowid > ? and rowid <= ?
       and type in ('run.completed', 'run.failed', 'run.blocked', 'run.cancelled')
       and json_valid(payload_json) and json_extract(payload_json, '$.runId') = ?
     order by rowid asc limit 1",
    vec![text(session_id), SqlValue::Integer(start), SqlValue::Integer(snapshot_cursor), text(run_id)],
  )?
  .flatten();
  let end_cursor = terminal.unwrap_or(snapshot_cursor);
  let overlap_end = terminal.map_or(snapshot_cursor, |cursor| cursor - 1);
  let later_overlap = query_optional_i64(
    connection,
    "select 1 as found
     from agent_events
     where session_id = ? and rowid > ? and rowid <= ? and type = 'run.started'
       and json_valid(payload_json)
       and coalesce(json_extract(payload_json, '$.runId'), '') <> ?
     limit 1",
    vec![text(session_id), SqlValue::Integer(start), SqlValue::Integer(overlap_end), text(run_id)],
  )?;
  // A session is single-run: never mix events from overlapping runs.
  if later_overlap.is_some() {
    return Err(overlap());
  }
  Ok((start, end_cursor))
}

const RUN_TOOL_TYPES_SQL: &str = "type in (
  'run.started', 'run.completed', 'run.failed', 'run.blocked', 'run.cancelled',
  'tool.started', 'tool.output', 'tool.ended'
)";

fn list_run_tool_rows(
  connection: &rusqlite::Connection,
  session_id: &str,
  run_id: &str,
  after_cursor: i64,
  snapshot_cursor: i64,
  page_limit: i64,
) -> PluginResult<(Vec<EventRow>, bool)> {
  let (start, end) = run_range(connection, session_id, run_id, snapshot_cursor)?;
  let params = || vec![text(session_id), SqlValue::Integer(start), SqlValue::Integer(end), SqlValue::Integer(after_cursor), SqlValue::Integer(page_limit)];
  let page_bytes = query_optional_i64(
    connection,
    &format!(
      "select coalesce(sum(payload_bytes), 0) as payload_bytes
       from (
         select length(cast(payload_json as blob)) as payload_bytes
         from agent_events
         where session_id = ? and rowid >= ? and rowid <= ? and rowid > ? and {RUN_TOOL_TYPES_SQL}
         order by rowid asc limit ?
       )"
    ),
    params(),
  )?
  .flatten();
  if !matches!(page_bytes, Some(bytes) if is_safe(bytes) && bytes <= MAX_RUN_EVENT_PAYLOAD_PAGE_BYTES) {
    return Err(execution("Run tool evidence page exceeds the safe transfer limit."));
  }
  let has_more = query_optional_i64(
    connection,
    &format!(
      "select 1 as found
       from agent_events
       where session_id = ? and rowid >= ? and rowid <= ? and rowid > ? and {RUN_TOOL_TYPES_SQL}
       order by rowid asc limit 1 offset ?"
    ),
    params(),
  )?
  .is_some();
  let rows = query_event_rows(
    connection,
    &format!(
      "select id, payload_json, created_at, rowid as event_cursor
       from agent_events
       where session_id = ? and rowid >= ? and rowid <= ? and rowid > ? and {RUN_TOOL_TYPES_SQL}
       order by rowid asc limit ?"
    ),
    params(),
  )?;
  Ok((rows, has_more))
}

fn list_summary(connection: &rusqlite::Connection, session_id: &str, snapshot_cursor: i64) -> PluginResult<Vec<EventItem>> {
  let queries: [(&[&str], i64); 4] = [
    (&["plan.updated"], 1),
    (&["session.status"], 1),
    (&["run.started", "run.completed", "run.failed", "run.cancelled", "run.blocked"], 1),
    (&["subagent.started", "subagent.updated"], MAX_AGENT_EVENT_SUMMARY_ROWS_PER_KIND),
  ];
  let mut rows = Vec::new();
  for (types, limit) in queries {
    let mut params = vec![text(session_id), SqlValue::Integer(snapshot_cursor)];
    params.extend(type_values(types));
    params.push(SqlValue::Integer(limit));
    rows.extend(query_event_rows(
      connection,
      &format!(
        "select id, payload_json, created_at, rowid as event_cursor
         from agent_events
         where session_id = ? and rowid <= ? and type in ({})
         order by rowid desc
         limit ?",
        placeholders(types.len())
      ),
      params,
    )?);
  }
  for (request_type, resolution_type) in [("permission.requested", "permission.resolved"), ("question.requested", "question.resolved")] {
    rows.extend(query_event_rows(
      connection,
      "select request.id, request.payload_json, request.created_at, request.rowid as event_cursor
       from agent_events request
       where request.session_id = ?
         and request.rowid <= ?
         and request.type = ?
         and json_valid(request.payload_json)
         and json_type(request.payload_json, '$.request.id') = 'text'
         and (? <> 'question.requested' or not exists (
           select 1 from agent_events boundary
           where boundary.session_id = request.session_id and boundary.rowid > request.rowid
             and boundary.rowid <= ?
             and boundary.type in ('run.started', 'run.completed', 'run.failed', 'run.cancelled', 'run.blocked')
         ))
         and not exists (
           select 1 from agent_events resolution
           where resolution.session_id = request.session_id
             and resolution.rowid > request.rowid
             and resolution.rowid <= ?
             and resolution.type = ?
             and json_valid(resolution.payload_json)
             and json_type(resolution.payload_json, '$.requestId') = 'text'
             and json_extract(resolution.payload_json, '$.requestId') =
               json_extract(request.payload_json, '$.request.id')
         )
       order by request.rowid desc
       limit 1",
      vec![
        text(session_id),
        SqlValue::Integer(snapshot_cursor),
        text(request_type),
        text(request_type),
        SqlValue::Integer(snapshot_cursor),
        SqlValue::Integer(snapshot_cursor),
        text(resolution_type),
      ],
    )?);
  }
  rows.sort_by_key(|row| row.cursor);
  parse_rows(&rows)
}

fn list_activity(connection: &rusqlite::Connection, session_id: &str, snapshot_cursor: i64) -> PluginResult<Vec<EventItem>> {
  let Some(latest_run) = query_optional_i64(
    connection,
    "select rowid as event_cursor
     from agent_events
     where session_id = ? and rowid <= ? and type = 'run.started'
     order by rowid desc limit 1",
    vec![text(session_id), SqlValue::Integer(snapshot_cursor)],
  )?
  .flatten() else {
    return Ok(Vec::new());
  };
  let start_rows = query_event_rows(
    connection,
    "select id, payload_json, created_at, rowid as event_cursor
     from agent_events where session_id = ? and rowid = ? and rowid <= ?",
    vec![text(session_id), SqlValue::Integer(latest_run), SqlValue::Integer(snapshot_cursor)],
  )?;
  let event_types = [
    "run.started", "run.completed", "run.failed", "run.blocked", "run.cancelled", "message.started", "message.delta",
    "message.completed", "thinking.delta", "thinking.completed", "tool.started", "tool.delta", "tool.ended",
  ];
  let mut params = vec![text(session_id), SqlValue::Integer(latest_run), SqlValue::Integer(snapshot_cursor)];
  params.extend(type_values(&event_types));
  params.push(SqlValue::Integer(MAX_AGENT_GROUP_ACTIVITY_EVENTS - 1));
  let recent_rows = query_event_rows(
    connection,
    &format!(
      "select id, payload_json, created_at, rowid as event_cursor
       from agent_events
       where session_id = ? and rowid >= ? and rowid <= ? and type in ({})
       order by rowid desc limit ?",
      placeholders(event_types.len())
    ),
    params,
  )?;
  let mut by_cursor: BTreeMap<i64, EventRow> = BTreeMap::new();
  for row in start_rows.into_iter().take(1).chain(recent_rows) {
    by_cursor.insert(row.cursor, row);
  }
  parse_rows(&by_cursor.into_values().collect::<Vec<_>>())
}

fn sql_bind(value: Option<&Value>) -> SqlValue {
  match value {
    Some(Value::String(text)) => SqlValue::Text(text.clone()),
    Some(Value::Bool(flag)) => SqlValue::Integer(i64::from(*flag)),
    Some(Value::Number(number)) => number.as_i64().map_or_else(|| SqlValue::Real(number.as_f64().unwrap_or(f64::NAN)), SqlValue::Integer),
    _ => SqlValue::Null,
  }
}

fn backfill_user_prompts(
  connection: &rusqlite::Connection,
  session_id: &str,
  events: Vec<EventItem>,
  snapshot_cursor: i64,
) -> PluginResult<Vec<EventItem>> {
  let run_ids = events
    .iter()
    .filter(|item| item.event_type() == Some("run.started"))
    .map(|item| sql_bind(item.event.get("runId")))
    .collect::<Vec<_>>();
  if run_ids.is_empty() {
    return Ok(events);
  }
  let mut params = vec![text(session_id)];
  let run_id_count = run_ids.len();
  params.extend(run_ids);
  let mut statement = connection
    .prepare(&format!(
      "select id, user_message_id, prompt, started_at
       from agent_runs
       where session_id = ? and id in ({})",
      placeholders(run_id_count)
    ))
    .map_err(db_error)?;
  let runs = statement
    .query_map(rusqlite::params_from_iter(params), |row| {
      Ok((read_text(row, 0)?, row.get::<_, Option<String>>(1)?, read_text(row, 2)?, read_text(row, 3)?))
    })
    .map_err(db_error)?
    .collect::<Result<Vec<_>, _>>()
    .map_err(db_error)?;
  if runs.is_empty() {
    return Ok(events);
  }
  let message_id_for = |run_id: &str, user_message_id: &Option<String>| user_message_id.clone().unwrap_or_else(|| format!("user:{run_id}"));
  let mut message_ids = OrderedIds::new();
  for (run_id, user_message_id, _, _) in &runs {
    message_ids.insert(&message_id_for(run_id, user_message_id));
  }
  let mut params = vec![text(session_id), SqlValue::Integer(snapshot_cursor)];
  params.extend(texts(&message_ids.order));
  params.push(SqlValue::Integer(snapshot_cursor));
  let mut statement = connection
    .prepare(&format!(
      "select distinct json_extract(delta.payload_json, '$.messageId') as message_id
       from agent_events delta
       where delta.session_id = ?
         and delta.rowid <= ?
         and delta.type = 'message.delta'
         and json_valid(delta.payload_json)
         and json_type(delta.payload_json, '$.messageId') = 'text'
         and trim(coalesce(json_extract(delta.payload_json, '$.delta'), '')) <> ''
         and json_extract(delta.payload_json, '$.messageId') in ({})
         and exists (
           select 1 from agent_events started
           where started.session_id = delta.session_id
             and started.rowid <= ?
             and started.type = 'message.started'
             and json_valid(started.payload_json)
             and json_extract(started.payload_json, '$.role') = 'user'
             and json_extract(started.payload_json, '$.messageId') =
               json_extract(delta.payload_json, '$.messageId')
         )",
      placeholders(message_ids.order.len())
    ))
    .map_err(db_error)?;
  let persisted = statement
    .query_map(rusqlite::params_from_iter(params), |row| read_text(row, 0))
    .map_err(db_error)?
    .collect::<Result<HashSet<_>, _>>()
    .map_err(db_error)?;
  let mut missing: HashMap<String, Vec<EventItem>> = HashMap::new();
  for (run_id, user_message_id, prompt, started_at) in runs {
    let message_id = message_id_for(&run_id, &user_message_id);
    if persisted.contains(&message_id) {
      continue;
    }
    let item = |suffix: &str, event: Value| EventItem {
      id: format!("backfill:{run_id}:user:{suffix}"),
      event: event.as_object().cloned().unwrap_or_default(),
      created_at: Some(started_at.clone()),
      updated_at: None,
      range: None,
    };
    let backfill = vec![
      item("start", serde_json::json!({ "type": "message.started", "sessionId": session_id, "messageId": message_id, "role": "user" })),
      item("delta", serde_json::json!({ "type": "message.delta", "sessionId": session_id, "messageId": message_id, "delta": prompt })),
      item("completed", serde_json::json!({ "type": "message.completed", "sessionId": session_id, "messageId": message_id })),
    ];
    missing.insert(run_id, backfill);
  }
  if missing.is_empty() {
    return Ok(events);
  }
  let mut result = Vec::with_capacity(events.len() + missing.len() * 3);
  for item in events {
    if item.event_type() == Some("run.started")
      && let Some(Value::String(run_id)) = item.event.get("runId")
      && let Some(backfill) = missing.remove(run_id)
    {
      result.extend(backfill);
    }
    result.push(item);
  }
  Ok(result)
}

fn list_event_page_in(connection: &mut rusqlite::Connection, session_id: &str, options: &PageOptions) -> PluginResult<Value> {
  ensure_schema(connection)?;
  // One read transaction keeps every page query on the same SQLite snapshot.
  let transaction = connection.transaction().map_err(db_error)?;
  let page = list_page(&transaction, session_id, options)?;
  transaction.commit().map_err(db_error)?;
  Ok(page)
}

fn list_event_page(input: &Value) -> PluginResult<Value> {
  let (session_id, options) = parse_request(input)?;
  let mut connection = crate::plugins::sqlite::connect()?;
  list_event_page_in(&mut connection, &session_id, &options)
}

struct AgentEventPageCapability;

impl CapabilityImplementation for AgentEventPageCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move { list_event_page(&context) })
  }
}

pub struct AgentEventPagePlugin;

impl AgentEventPagePlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: AGENT_EVENT_PAGE_PLUGIN_ID.to_string(),
      name: "Modus Agent Event Pages".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Bounded, cursor-stable agent event history pages".to_string(),
      trust_level: TrustLevel::Core,
      provides: CAPABILITIES
        .iter()
        .map(|capability| modus_plugin_core::CapabilityProvision {
          capability: (*capability).to_string(),
          api_version: "1.0.0".to_string(),
          config: None,
        })
        .collect(),
      requires: PluginRequirements { modus: ">=0.2.0".to_string(), capabilities: Vec::new(), plugins: Vec::new() },
      permissions: PluginPermissions::default(),
    }
  }
}

impl ModusPlugin for AgentEventPagePlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| PluginCapabilityProvider {
        capability_id: (*capability).to_string(),
        capability_api_version: "1.0.0".to_string(),
        implementation: Arc::new(AgentEventPageCapability),
      })
      .collect()
  }
}

#[cfg(test)]
#[path = "agent_event_page_tests.rs"]
mod tests;
