//! Adaptive-harness IPC (`harness-insights:get`, `harness-promotions:*`,
//! `harness-failure-blacklist:*`), scoped to the calling window's selected
//! workspace. Ports `adaptive-harness-ipc.ts`, `harness-insights-ipc.ts`,
//! `harness-learning-promotion.ts`, `promoted-policy-store.ts`, and the IPC
//! paths of `failure-blacklist.ts`.

use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use rusqlite::OptionalExtension;
use rusqlite::types::Value as SqlValue;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::sync::Arc;

use super::agent_event_page::{js_trim, js_type_name, unrecognized_keys_issue};
use super::harness_insights::{MIN_COMPARABLE_EPISODES, get_harness_insights_in, iso_from_millis, now_millis, parse_zod_offset_datetime};
use super::workspace_selection::{WorkspaceSelections, workspace_selections};

pub const ADAPTIVE_HARNESS_PLUGIN_ID: &str = "@modus/adaptive-harness";
pub const CAPABILITY_INSIGHTS_GET: &str = "adaptive-harness.insights-get";
pub const CAPABILITY_PROMOTIONS_LIST: &str = "adaptive-harness.promotions-list";
pub const CAPABILITY_PROMOTIONS_PROMOTE: &str = "adaptive-harness.promotions-promote";
pub const CAPABILITY_PROMOTIONS_REJECT: &str = "adaptive-harness.promotions-reject";
pub const CAPABILITY_FAILURE_BLACKLIST_LIST: &str = "adaptive-harness.failure-blacklist-list";
pub const CAPABILITY_FAILURE_BLACKLIST_CLEAR: &str = "adaptive-harness.failure-blacklist-clear";

const CAPABILITIES: [&str; 6] = [
  CAPABILITY_INSIGHTS_GET,
  CAPABILITY_PROMOTIONS_LIST,
  CAPABILITY_PROMOTIONS_PROMOTE,
  CAPABILITY_PROMOTIONS_REJECT,
  CAPABILITY_FAILURE_BLACKLIST_LIST,
  CAPABILITY_FAILURE_BLACKLIST_CLEAR,
];
const INSIGHTS_CHANNEL: &str = "harness-insights:get";
const PROMOTIONS_LIST_CHANNEL: &str = "harness-promotions:list";
const PROMOTE_CHANNEL: &str = "harness-promotions:promote";
const REJECT_CHANNEL: &str = "harness-promotions:reject";
const BLACKLIST_LIST_CHANNEL: &str = "harness-failure-blacklist:list";
const BLACKLIST_CLEAR_CHANNEL: &str = "harness-failure-blacklist:clear";
const CHATS_WORKSPACE_ID: &str = "modus-inbox-chats";
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;
const MAX_BLACKLIST_ENTRIES: i64 = 500;
const PREFERENCE_PREFIX: &str = "harness.promotion.";
const HARNESS_SENDER_ERROR: &str = "Adaptive harness IPC requires a selected workspace sender.";
const HARNESS_SCOPE_ERROR: &str = "Adaptive harness action is outside the current workspace scope.";
const INSIGHTS_SENDER_ERROR: &str = "Harness Insights requires a selected workspace sender.";
const INSIGHTS_SCOPE_ERROR: &str = "Harness Insights is outside the current workspace scope.";

// ---- Zod 4 emulation -------------------------------------------------------

type Issues = Vec<String>;

/// JavaScript `ToNumber` for a JSON value (used by Zod length checks on `{ length }` objects).
fn js_to_number(value: &Value) -> f64 {
  match value {
    Value::Null => 0.0,
    Value::Bool(flag) => f64::from(u8::from(*flag)),
    Value::Number(number) => number.as_f64().unwrap_or(f64::NAN),
    Value::String(text) => js_string_to_number(text),
    Value::Array(_) => js_string_to_number(&js_to_string(value)),
    Value::Object(_) => f64::NAN,
  }
}

fn js_to_string(value: &Value) -> String {
  match value {
    Value::Null => "null".to_string(),
    Value::Bool(flag) => flag.to_string(),
    Value::Number(number) => number.to_string(),
    Value::String(text) => text.clone(),
    Value::Array(items) => items
      .iter()
      .map(|item| if item.is_null() { String::new() } else { js_to_string(item) })
      .collect::<Vec<_>>()
      .join(","),
    Value::Object(_) => "[object Object]".to_string(),
  }
}

fn js_string_to_number(text: &str) -> f64 {
  let text = js_trim(text);
  if text.is_empty() {
    return 0.0;
  }
  let radix = match text.get(..2) {
    Some("0x" | "0X") => Some(16),
    Some("0o" | "0O") => Some(8),
    Some("0b" | "0B") => Some(2),
    _ => None,
  };
  if let Some(radix) = radix {
    let body = &text[2..];
    if body.is_empty() || !body.chars().all(|character| character.is_digit(radix)) {
      return f64::NAN;
    }
    return body.chars().fold(0.0, |value, character| value * f64::from(radix) + f64::from(character.to_digit(radix).unwrap_or(0)));
  }
  let unsigned = text.strip_prefix(['+', '-']).unwrap_or(text);
  if unsigned == "Infinity" {
    return if text.starts_with('-') { f64::NEG_INFINITY } else { f64::INFINITY };
  }
  if !unsigned.starts_with(|character: char| character.is_ascii_digit() || character == '.')
    || !unsigned.chars().all(|character| character.is_ascii_digit() || matches!(character, '.' | 'e' | 'E' | '+' | '-'))
  {
    return f64::NAN;
  }
  text.parse::<f64>().unwrap_or(f64::NAN)
}

/// Zod's `minLength`/`maxLength` checks, which also run after a type failure
/// whenever the raw input has a non-undefined `length`.
fn length_checks(value: &Value, min: Option<usize>, max: Option<usize>, issues: &mut Issues) {
  let (length, origin, unit) = match value {
    Value::String(text) => (text.encode_utf16().count() as f64, "string", Some("characters")),
    Value::Array(items) => (items.len() as f64, "array", Some("items")),
    Value::Object(object) => match object.get("length") {
      Some(length) => (js_to_number(length), "unknown", None),
      None => return,
    },
    _ => return,
  };
  let describe = |relation: &str, bound: usize| match unit {
    Some(unit) => format!("expected {origin} to have {relation}{bound} {unit}"),
    None => format!("expected {origin} to be {relation}{bound}"),
  };
  if let Some(min) = min
    && length.partial_cmp(&(min as f64)).is_none_or(std::cmp::Ordering::is_lt)
  {
    issues.push(format!("Too small: {}", describe(">=", min)));
  }
  if let Some(max) = max
    && length.partial_cmp(&(max as f64)).is_none_or(std::cmp::Ordering::is_gt)
  {
    issues.push(format!("Too big: {}", describe("<=", max)));
  }
}

fn type_issue(expected: &str, value: Option<&Value>) -> String {
  format!("Invalid input: expected {expected}, received {}", value.map_or("undefined", js_type_name))
}

/// `z.string()` with optional `.trim()`, `.min()`, `.max()`; `optional` mirrors `.optional()`.
fn zod_string(
  value: Option<&Value>,
  trim: bool,
  min: Option<usize>,
  max: Option<usize>,
  optional: bool,
  issues: &mut Issues,
) -> Option<String> {
  match value {
    None if optional => None,
    Some(Value::String(text)) => {
      let text = if trim { js_trim(text) } else { text.as_str() };
      length_checks(&Value::String(text.to_string()), min, max, issues);
      Some(text.to_string())
    }
    other => {
      issues.push(type_issue("string", other));
      if let Some(other) = other {
        length_checks(other, min, max, issues);
      }
      None
    }
  }
}

/// `z.number().int()` with optional `.min()`/`.max()` (`.nonnegative()` is `min(0)`).
fn zod_int(value: Option<&Value>, min: Option<f64>, max: Option<f64>, optional: bool, issues: &mut Issues) -> Option<f64> {
  let number = match value {
    None if optional => return None,
    Some(Value::Number(number)) => number.as_f64().unwrap_or(f64::NAN),
    other => {
      issues.push(type_issue("number", other));
      return None;
    }
  };
  if number.fract() != 0.0 || !number.is_finite() {
    issues.push("Invalid input: expected int, received number".to_string());
    return None;
  }
  if number > MAX_SAFE_INTEGER {
    issues.push("Too big: expected int to be <=9007199254740991".to_string());
  } else if number < -MAX_SAFE_INTEGER {
    issues.push("Too small: expected int to be >=-9007199254740991".to_string());
  }
  if let Some(min) = min
    && number < min
  {
    issues.push(format!("Too small: expected number to be >={min}"));
  }
  if let Some(max) = max
    && number > max
  {
    issues.push(format!("Too big: expected number to be <={max}"));
  }
  Some(number)
}

fn zod_object<'a>(value: Option<&'a Value>, issues: &mut Issues) -> Option<&'a Map<String, Value>> {
  match value {
    Some(Value::Object(object)) => Some(object),
    other => {
      issues.push(type_issue("object", other));
      None
    }
  }
}

fn zod_array<'a>(value: Option<&'a Value>, issues: &mut Issues) -> Option<&'a Vec<Value>> {
  match value {
    Some(Value::Array(items)) => Some(items),
    other => {
      issues.push(type_issue("array", other));
      if let Some(other) = other {
        length_checks(other, None, Some(24), issues);
      }
      None
    }
  }
}

fn zod_literal_true(value: Option<&Value>, issues: &mut Issues) {
  if value != Some(&Value::Bool(true)) {
    issues.push("Invalid input: expected true".to_string());
  }
}

fn parse_failure(channel: &str, issues: Issues) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for {channel}: {}", issues.join(", ")))
}

fn finish<T>(channel: &str, issues: Issues, parsed: Option<T>) -> PluginResult<T> {
  match parsed {
    Some(parsed) if issues.is_empty() => Ok(parsed),
    _ => Err(parse_failure(channel, issues)),
  }
}

fn workspace_id_field(object: &Map<String, Value>, issues: &mut Issues) -> Option<String> {
  zod_string(object.get("workspaceId"), true, Some(1), Some(128), true, issues)
}

fn parse_workspace_scoped(input: Option<&Value>, channel: &str) -> PluginResult<Option<String>> {
  let mut issues = Issues::new();
  let parsed = zod_object(input, &mut issues).map(|object| workspace_id_field(object, &mut issues));
  finish(channel, issues, parsed)
}

struct InsightsQuery {
  workspace_id: Option<String>,
  since: String,
  limit: Option<usize>,
}

fn parse_insights_query(input: Option<&Value>) -> PluginResult<InsightsQuery> {
  let mut issues = Issues::new();
  let parsed = zod_object(input, &mut issues).map(|object| {
    let workspace_id = workspace_id_field(object, &mut issues);
    let since = zod_string(object.get("since"), false, None, None, false, &mut issues);
    if let Some(since) = &since
      && parse_zod_offset_datetime(since).is_none()
    {
      issues.push("Invalid ISO datetime".to_string());
    }
    let limit = zod_int(object.get("limit"), Some(1.0), Some(200.0), true, &mut issues);
    let unknown = object.keys().filter(|key| !matches!(key.as_str(), "workspaceId" | "since" | "limit")).collect::<Vec<_>>();
    if !unknown.is_empty() {
      issues.push(unrecognized_keys_issue(&unknown));
    }
    InsightsQuery { workspace_id, since: since.unwrap_or_default(), limit: limit.map(|limit| limit as usize) }
  });
  finish(INSIGHTS_CHANNEL, issues, parsed)
}

#[derive(Clone, Debug)]
pub(crate) struct PromotionInsight {
  id: String,
  kind: String,
  claim: String,
  recommendation: String,
  sample_count: f64,
  confidence: String,
  limitation_count: usize,
  source_run_ids: Vec<String>,
}

fn parse_promote_input(input: Option<&Value>) -> PluginResult<(Option<String>, PromotionInsight)> {
  let mut issues = Issues::new();
  let parsed = zod_object(input, &mut issues).and_then(|object| {
    let workspace_id = workspace_id_field(object, &mut issues);
    let insight = zod_object(object.get("insight"), &mut issues).map(|insight| {
      let id = zod_string(insight.get("id"), true, Some(1), Some(128), false, &mut issues);
      let kind = zod_string(insight.get("kind"), true, Some(1), Some(64), false, &mut issues);
      let claim = zod_string(insight.get("claim"), true, Some(1), Some(500), false, &mut issues);
      let recommendation = zod_string(insight.get("recommendation"), true, Some(1), Some(800), false, &mut issues);
      zod_literal_true(insight.get("hypothesis"), &mut issues);
      if let Some(period) = zod_object(insight.get("period"), &mut issues) {
        zod_string(period.get("since"), false, None, None, false, &mut issues);
        zod_string(period.get("until"), false, None, None, false, &mut issues);
      }
      let sample_count = zod_int(insight.get("sampleCount"), Some(0.0), None, false, &mut issues);
      let confidence = match insight.get("confidence") {
        Some(Value::String(level)) if matches!(level.as_str(), "low" | "medium" | "high") => Some(level.clone()),
        _ => {
          issues.push("Invalid option: expected one of \"low\"|\"medium\"|\"high\"".to_string());
          None
        }
      };
      let limitation_count = zod_array(insight.get("limitations"), &mut issues).map(|limitations| {
        for limitation in limitations {
          zod_string(Some(limitation), false, None, Some(240), false, &mut issues);
        }
        length_checks(&Value::Array(limitations.clone()), None, Some(24), &mut issues);
        limitations.len()
      });
      let source_run_ids = zod_array(insight.get("sourceRefs"), &mut issues).map(|references| {
        let run_ids = references
          .iter()
          .map(|reference| {
            zod_object(Some(reference), &mut issues).and_then(|reference| {
              let run_id = zod_string(reference.get("runId"), false, None, Some(128), false, &mut issues);
              zod_string(reference.get("eventId"), false, None, Some(128), true, &mut issues);
              run_id
            })
          })
          .collect::<Vec<_>>();
        length_checks(&Value::Array(references.clone()), None, Some(24), &mut issues);
        run_ids.into_iter().flatten().collect::<Vec<_>>()
      });
      Some(PromotionInsight {
        id: id?,
        kind: kind?,
        claim: claim?,
        recommendation: recommendation?,
        sample_count: sample_count?,
        confidence: confidence?,
        limitation_count: limitation_count?,
        source_run_ids: source_run_ids?,
      })
    });
    zod_literal_true(object.get("confirmedByUser"), &mut issues);
    Some((workspace_id, insight.flatten()?))
  });
  finish(PROMOTE_CHANNEL, issues, parsed)
}

fn parse_reject_input(input: Option<&Value>) -> PluginResult<(Option<String>, String, Option<String>)> {
  let mut issues = Issues::new();
  let parsed = zod_object(input, &mut issues).and_then(|object| {
    let workspace_id = workspace_id_field(object, &mut issues);
    let promotion_id = zod_string(object.get("promotionId"), true, Some(1), Some(128), false, &mut issues);
    let reason = zod_string(object.get("reason"), true, None, Some(200), true, &mut issues);
    Some((workspace_id, promotion_id?, reason))
  });
  finish(REJECT_CHANNEL, issues, parsed)
}

fn parse_clear_input(input: Option<&Value>) -> PluginResult<(Option<String>, Option<String>, bool)> {
  let mut issues = Issues::new();
  let parsed = zod_object(input, &mut issues).map(|object| {
    let workspace_id = workspace_id_field(object, &mut issues);
    let strategy_code = zod_string(object.get("strategyCode"), true, None, Some(96), true, &mut issues);
    let clear_all = match object.get("clearAll") {
      None => false,
      Some(Value::Bool(flag)) => *flag,
      other => {
        issues.push(type_issue("boolean", other));
        false
      }
    };
    (workspace_id, strategy_code, clear_all)
  });
  finish(BLACKLIST_CLEAR_CHANNEL, issues, parsed)
}

// ---- Workspace scope -------------------------------------------------------

fn db_error(action: &str) -> impl Fn(rusqlite::Error) -> PluginError + '_ {
  move |error| PluginError::execution(format!("could not {action}: {error}"))
}

fn workspace_exists(connection: &rusqlite::Connection, workspace_id: &str) -> PluginResult<bool> {
  connection
    .query_row("select 1 from workspaces where id = ?1", [workspace_id], |_| Ok(()))
    .optional()
    .map(|found| found.is_some())
    .map_err(db_error("read workspace"))
}

/// `resolveWorkspace`: the requested (or selected) workspace must be the
/// calling window's current non-inbox selection and must still exist.
fn resolve_workspace(
  connection: &rusqlite::Connection,
  selections: &WorkspaceSelections,
  context: &Value,
  requested: Option<String>,
  sender_error: &str,
  scope_error: &str,
) -> PluginResult<String> {
  let window_label = context.get("windowLabel").and_then(Value::as_str).ok_or_else(|| PluginError::execution(sender_error))?;
  let selected = selections.get(window_label);
  let Some(workspace_id) = requested.or_else(|| selected.clone()) else {
    return Err(PluginError::execution(scope_error));
  };
  if workspace_id.is_empty()
    || workspace_id == CHATS_WORKSPACE_ID
    || !workspace_exists(connection, &workspace_id)?
    || selected.as_deref() != Some(workspace_id.as_str())
  {
    return Err(PluginError::execution(scope_error));
  }
  Ok(workspace_id)
}

// ---- Persistence helpers ---------------------------------------------------

pub(crate) fn ensure_schema(connection: &rusqlite::Connection) -> PluginResult<()> {
  crate::plugins::agent_event_page::ensure_schema(connection)?;
  connection
    .execute_batch(
      "create table if not exists app_settings (
         key text primary key,
         value text,
         updated_at text not null
       );
       create table if not exists harness_failure_blacklist (
         id text primary key,
         workspace_id text not null references workspaces(id) on delete cascade,
         signature text not null,
         strategy_code text not null,
         hypothesis_code text,
         hit_count integer not null default 1,
         first_seen_at text not null,
         last_seen_at text not null,
         expires_at text not null,
         status text not null check (status in ('active','cleared','expired')),
         source_run_id text,
         revision_kind text,
         revision text
       );
       create index if not exists idx_harness_failure_blacklist_workspace_status
         on harness_failure_blacklist(workspace_id, status, expires_at);
       create table if not exists harness_promotions (
         id text primary key,
         workspace_id text not null references workspaces(id) on delete cascade,
         insight_id text not null,
         kind text not null,
         claim text not null,
         recommendation text not null,
         confidence text not null,
         sample_count integer not null,
         status text not null check (status in ('proposed','validated','promoted','rejected','expired')),
         evidence_run_ids_json text not null,
         created_at text not null,
         updated_at text not null,
         promoted_at text,
         rejected_at text,
         rejection_reason text
       );
       create index if not exists idx_harness_promotions_workspace_status
         on harness_promotions(workspace_id, status, updated_at desc);",
    )
    .map_err(db_error("initialize adaptive harness store"))?;
  ensure_column(connection, "harness_failure_blacklist", "revision_kind", "text")?;
  ensure_column(connection, "harness_failure_blacklist", "revision", "text")
}

fn ensure_column(
  connection: &rusqlite::Connection,
  table: &str,
  column: &str,
  definition: &str,
) -> PluginResult<()> {
  let exists = connection
    .prepare(&format!("pragma table_xinfo({table})"))
    .and_then(|mut statement| {
      statement
        .query_map([], |row| row.get::<_, String>(1))
        .map(|rows| rows.filter_map(Result::ok).any(|name| name == column))
    })
    .map_err(db_error("inspect table columns"))?;
  if !exists {
    connection
      .execute_batch(&format!("alter table {table} add column {column} {definition}"))
      .map_err(db_error("migrate table columns"))?;
  }
  Ok(())
}

fn safe_id(value: &str) -> bool {
  let bytes = value.as_bytes();
  bytes.first().is_some_and(u8::is_ascii_alphanumeric)
    && bytes.len() <= 128
    && bytes[1..].iter().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b':' | b'-'))
}

fn is_scoped_workspace(workspace_id: &str) -> bool {
  safe_id(workspace_id) && workspace_id != CHATS_WORKSPACE_ID
}

fn sha256_prefix(text: &str) -> String {
  format!("{:x}", Sha256::digest(text.as_bytes()))[..40].to_string()
}

/// `String(value)` for a SQLite column read through better-sqlite3.
fn js_string_of(value: &SqlValue) -> String {
  match value {
    SqlValue::Null => "null".to_string(),
    SqlValue::Integer(integer) => integer.to_string(),
    SqlValue::Real(real) => js_number_value(*real).to_string(),
    SqlValue::Text(text) => text.clone(),
    SqlValue::Blob(bytes) => String::from_utf8_lossy(bytes).to_string(),
  }
}

fn js_number_value(number: f64) -> Value {
  if number.fract() == 0.0 && number.abs() <= MAX_SAFE_INTEGER {
    json!(number as i64)
  } else {
    serde_json::Number::from_f64(number).map_or(Value::Null, Value::Number)
  }
}

/// `Number(value ?? fallback)`; NaN serializes to `null` over IPC.
fn js_number_of(value: &SqlValue, fallback: i64) -> Value {
  match value {
    SqlValue::Null => json!(fallback),
    SqlValue::Integer(integer) => json!(integer),
    SqlValue::Real(real) => js_number_value(*real),
    SqlValue::Text(text) => js_number_value(js_string_to_number(text)),
    SqlValue::Blob(_) => Value::Null,
  }
}

fn sql_json(value: &SqlValue) -> Value {
  match value {
    SqlValue::Null | SqlValue::Blob(_) => Value::Null,
    SqlValue::Integer(integer) => json!(integer),
    SqlValue::Real(real) => js_number_value(*real),
    SqlValue::Text(text) => Value::String(text.clone()),
  }
}

fn insert_text_if_string(record: &mut Map<String, Value>, key: &str, value: &SqlValue) {
  if let SqlValue::Text(text) = value {
    record.insert(key.to_string(), Value::String(text.clone()));
  }
}

// ---- Promotions ------------------------------------------------------------

fn evaluate_promotion_eligibility(insight: &PromotionInsight) -> (bool, Vec<&'static str>) {
  let mut reason_codes = Vec::new();
  let minimum = MIN_COMPARABLE_EPISODES as f64;
  if insight.sample_count < minimum {
    reason_codes.push("insufficient_comparable_episodes");
  }
  if insight.confidence == "low" {
    reason_codes.push("low_confidence");
  }
  if insight.limitation_count > 6 {
    reason_codes.push("too_many_limitations");
  }
  let mut evidence_runs: Vec<&str> = Vec::new();
  for run_id in &insight.source_run_ids {
    if !evidence_runs.contains(&run_id.as_str()) {
      evidence_runs.push(run_id);
    }
  }
  if evidence_runs.len() < MIN_COMPARABLE_EPISODES {
    reason_codes.push("insufficient_distinct_runs");
  }
  let eligible = insight.sample_count >= minimum && insight.confidence != "low" && evidence_runs.len() >= MIN_COMPARABLE_EPISODES;
  if eligible {
    reason_codes.push("evidence_gate_passed");
  }
  (eligible, reason_codes)
}

fn truncate_utf16(text: &str, max: usize) -> String {
  let mut units = 0;
  text
    .chars()
    .take_while(|character| {
      units += character.len_utf16();
      units <= max
    })
    .collect()
}

/// `proposeHarnessPromotion`: upserts the promotion and returns its record.
fn propose_promotion_in(
  connection: &rusqlite::Connection,
  workspace_id: &str,
  insight: &PromotionInsight,
  now: &str,
) -> PluginResult<Option<Map<String, Value>>> {
  if !is_scoped_workspace(workspace_id) || !safe_id(&insight.id) {
    return Ok(None);
  }
  let (eligible, _) = evaluate_promotion_eligibility(insight);
  let id = sha256_prefix(&format!("{workspace_id}:{}:{}", insight.id, insight.kind));
  let mut evidence_run_ids: Vec<String> = Vec::new();
  for run_id in insight.source_run_ids.iter().filter(|run_id| safe_id(run_id)) {
    if !evidence_run_ids.contains(run_id) {
      evidence_run_ids.push(run_id.clone());
    }
  }
  evidence_run_ids.truncate(24);
  let claim = truncate_utf16(&insight.claim, 500);
  let recommendation = truncate_utf16(&insight.recommendation, 800);
  let status = if eligible { "validated" } else { "proposed" };
  let sample_count = insight.sample_count as i64;
  connection
    .execute(
      "insert into harness_promotions
        (id, workspace_id, insight_id, kind, claim, recommendation, confidence, sample_count,
         status, evidence_run_ids_json, created_at, updated_at)
       values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
       on conflict(id) do update set
         claim = excluded.claim,
         recommendation = excluded.recommendation,
         confidence = excluded.confidence,
         sample_count = excluded.sample_count,
         status = case
           when harness_promotions.status in ('promoted', 'rejected') then harness_promotions.status
           else excluded.status
         end,
         evidence_run_ids_json = excluded.evidence_run_ids_json,
         updated_at = excluded.updated_at",
      rusqlite::params![
        id,
        workspace_id,
        insight.id,
        insight.kind,
        claim,
        recommendation,
        insight.confidence,
        sample_count,
        status,
        serde_json::to_string(&evidence_run_ids).unwrap_or_else(|_| "[]".to_string()),
        now,
        now,
      ],
    )
    .map_err(db_error("store harness promotion"))?;
  let record = json!({
    "id": id,
    "workspaceId": workspace_id,
    "insightId": insight.id,
    "kind": insight.kind,
    "claim": claim,
    "recommendation": recommendation,
    "confidence": insight.confidence,
    "sampleCount": sample_count,
    "status": status,
    "evidenceRunIds": evidence_run_ids,
    "createdAt": now,
    "updatedAt": now,
  });
  Ok(record.as_object().cloned())
}

/// Allowlisted effects per insight kind (`policy-dsl.ts` `KIND_EFFECTS`), as `JSON.stringify` emits them.
fn kind_effects_json(kind: &str) -> Option<&'static str> {
  Some(match kind {
    "repeated_failures" => r#"[{"op":"add_avoid_strategies","codes":["same_edit_retry","blind_retry"]}]"#,
    "same_path_rework" => r#"[{"op":"prefer_replan_on_qa_fail","bias":true},{"op":"add_avoid_strategies","codes":["same_edit_retry"]}]"#,
    "context_pressure" => r#"[{"op":"prefer_retrieve_local","bias":true}]"#,
    "delegation_mismatch" => r#"[{"op":"cap_parallel_children","max":1}]"#,
    "missing_verification" => r#"[{"op":"raise_min_verification","level":"standard"}]"#,
    _ => return None,
  })
}

fn json_string(text: &str) -> String {
  serde_json::to_string(text).unwrap_or_default()
}

/// `promoteHarnessInsight` with `confirmedByUser: true`.
fn promote_insight_in(
  connection: &rusqlite::Connection,
  workspace_id: &str,
  insight: &PromotionInsight,
  now: &str,
) -> PluginResult<Value> {
  let (eligible, reason_codes) = evaluate_promotion_eligibility(insight);
  if !eligible {
    return Ok(json!({ "ok": false, "reasonCodes": reason_codes }));
  }
  let Some(mut record) = propose_promotion_in(connection, workspace_id, insight, now)? else {
    return Ok(json!({ "ok": false, "reasonCodes": ["invalid_workspace_or_insight"] }));
  };
  let Some(effects) = kind_effects_json(&insight.kind) else {
    return Ok(json!({ "ok": false, "reasonCodes": ["unsupported_policy_kind"] }));
  };
  let promotion_id = record["id"].as_str().unwrap_or_default().to_string();
  let recommendation = record["recommendation"].as_str().unwrap_or_default().to_string();
  let policy = format!(
    r#"{{"version":1,"promotionId":{},"insightId":{},"kind":{},"effects":{effects},"source":"promoted_insight","promotedAt":{}}}"#,
    json_string(&promotion_id),
    json_string(&insight.id),
    json_string(&insight.kind),
    json_string(now)
  );
  let preference = format!(
    r#"{{"promotionId":{},"insightId":{},"recommendation":{},"promotedAt":{},"version":1,"policy":{policy}}}"#,
    json_string(&promotion_id),
    json_string(&insight.id),
    json_string(&recommendation),
    json_string(now)
  );
  connection
    .execute(
      "insert into app_settings (key, value, updated_at) values (?1, ?2, ?3)
       on conflict(key) do update set value = excluded.value, updated_at = excluded.updated_at",
      rusqlite::params![format!("{PREFERENCE_PREFIX}{}:{workspace_id}", insight.kind), preference, now],
    )
    .map_err(db_error("store harness promotion preference"))?;
  connection
    .execute(
      "update harness_promotions
       set status = 'promoted', promoted_at = ?1, updated_at = ?2
       where id = ?3",
      rusqlite::params![now, now, promotion_id],
    )
    .map_err(db_error("promote harness insight"))?;
  record.insert("status".to_string(), json!("promoted"));
  record.insert("promotedAt".to_string(), json!(now));
  record.insert("updatedAt".to_string(), json!(now));
  Ok(json!({ "ok": true, "record": record }))
}

/// `clearPromotedPolicy`.
fn clear_promoted_policy_in(connection: &rusqlite::Connection, workspace_id: &str, kind: &str, reason: &str, now: &str) -> PluginResult<()> {
  if !is_scoped_workspace(workspace_id) || !safe_id(kind) {
    return Ok(());
  }
  let key = format!("{PREFERENCE_PREFIX}{kind}:{workspace_id}");
  let value = connection
    .query_row("select value from app_settings where key = ?1", [&key], |row| row.get::<_, SqlValue>(0))
    .optional()
    .map_err(db_error("read harness promotion preference"))?;
  let promotion_id = match value {
    Some(SqlValue::Text(text)) => match serde_json::from_str::<Value>(&text) {
      Ok(Value::Object(parsed)) => parsed.get("promotionId").and_then(Value::as_str).map(str::to_string),
      _ => None,
    },
    _ => None,
  };
  connection.execute("delete from app_settings where key = ?1", [&key]).map_err(db_error("clear harness promotion preference"))?;
  if let Some(promotion_id) = promotion_id.filter(|promotion_id| safe_id(promotion_id)) {
    connection
      .execute(
        "update harness_promotions
         set status = 'rejected', rejected_at = ?1, rejection_reason = ?2, updated_at = ?3
         where id = ?4 and workspace_id = ?5 and status = 'promoted'",
        rusqlite::params![now, truncate_utf16(reason, 200), now, promotion_id, workspace_id],
      )
      .map_err(db_error("reject harness promotion"))?;
  }
  Ok(())
}

/// `rejectHarnessPromotion`.
fn reject_promotion_in(connection: &rusqlite::Connection, workspace_id: &str, promotion_id: &str, reason: &str, now: &str) -> PluginResult<bool> {
  if !safe_id(workspace_id) || !safe_id(promotion_id) {
    return Ok(false);
  }
  let existing = connection
    .query_row(
      "select kind, status from harness_promotions where id = ?1 and workspace_id = ?2",
      [promotion_id, workspace_id],
      |row| Ok((row.get::<_, SqlValue>(0)?, row.get::<_, SqlValue>(1)?)),
    )
    .optional()
    .map_err(db_error("read harness promotion"))?;
  let Some((kind, status)) = existing else { return Ok(false) };
  if status == SqlValue::Text("promoted".to_string()) {
    clear_promoted_policy_in(connection, workspace_id, &js_string_of(&kind), reason, now)?;
    return Ok(true);
  }
  let changes = connection
    .execute(
      "update harness_promotions
       set status = 'rejected', rejected_at = ?1, rejection_reason = ?2, updated_at = ?3
       where id = ?4 and workspace_id = ?5 and status != 'promoted'",
      rusqlite::params![now, truncate_utf16(reason, 200), now, promotion_id, workspace_id],
    )
    .map_err(db_error("reject harness promotion"))?;
  Ok(changes > 0)
}

/// `listHarnessPromotions` with its default limit of 50.
fn list_promotions_in(connection: &rusqlite::Connection, workspace_id: &str) -> PluginResult<Value> {
  if !is_scoped_workspace(workspace_id) {
    return Ok(json!([]));
  }
  let mut statement = connection
    .prepare(
      "select id, workspace_id, insight_id, kind, claim, recommendation, confidence, sample_count,
              status, evidence_run_ids_json, created_at, updated_at, promoted_at, rejected_at,
              rejection_reason
       from harness_promotions
       where workspace_id = ?1
       order by updated_at desc
       limit ?2",
    )
    .map_err(db_error("list harness promotions"))?;
  let rows = statement
    .query_map(rusqlite::params![workspace_id, 50], |row| (0..15).map(|index| row.get::<_, SqlValue>(index)).collect::<Result<Vec<_>, _>>())
    .map_err(db_error("list harness promotions"))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(db_error("list harness promotions"))?;
  Ok(Value::Array(
    rows
      .into_iter()
      .map(|row| {
        let evidence_json = if row[9] == SqlValue::Null { "[]".to_string() } else { js_string_of(&row[9]) };
        let mut record = json!({
          "id": js_string_of(&row[0]),
          "workspaceId": js_string_of(&row[1]),
          "insightId": js_string_of(&row[2]),
          "kind": js_string_of(&row[3]),
          "claim": js_string_of(&row[4]),
          "recommendation": js_string_of(&row[5]),
          "confidence": sql_json(&row[6]),
          "sampleCount": js_number_of(&row[7], 0),
          "status": sql_json(&row[8]),
          "evidenceRunIds": serde_json::from_str::<Value>(&evidence_json).unwrap_or_else(|_| json!([])),
          "createdAt": js_string_of(&row[10]),
          "updatedAt": js_string_of(&row[11]),
        });
        if let Some(record) = record.as_object_mut() {
          insert_text_if_string(record, "promotedAt", &row[12]);
          insert_text_if_string(record, "rejectedAt", &row[13]);
          insert_text_if_string(record, "rejectionReason", &row[14]);
        }
        record
      })
      .collect(),
  ))
}

// ---- Failure blacklist -----------------------------------------------------

/// `normalizeCode` from `failure-blacklist.ts`.
fn normalize_code(value: &str) -> Option<String> {
  let lowered = js_trim(value).to_lowercase();
  let mut normalized = String::new();
  let mut in_run = false;
  for character in lowered.chars() {
    if character.is_ascii_lowercase() || character.is_ascii_digit() || character == '_' {
      normalized.push(character);
      in_run = false;
    } else if !in_run {
      normalized.push('_');
      in_run = true;
    }
  }
  let normalized = normalized.trim_matches('_');
  (normalized.as_bytes().first().is_some_and(u8::is_ascii_lowercase) && normalized.len() <= 96).then(|| normalized.to_string())
}

/// `listActiveFailureBlacklist`: expires stale entries, then lists active ones.
fn list_failure_blacklist_in(connection: &rusqlite::Connection, workspace_id: &str, now: &str) -> PluginResult<Value> {
  if !is_scoped_workspace(workspace_id) {
    return Ok(json!([]));
  }
  connection
    .execute(
      "update harness_failure_blacklist
       set status = 'expired'
       where workspace_id = ?1 and status = 'active' and expires_at <= ?2",
      [workspace_id, now],
    )
    .map_err(db_error("expire failure blacklist"))?;
  let mut statement = connection
    .prepare(
      "select id, workspace_id, signature, strategy_code, hypothesis_code, hit_count,
              first_seen_at, last_seen_at, expires_at, status, source_run_id, revision_kind, revision
       from harness_failure_blacklist
       where workspace_id = ?1 and status = 'active' and expires_at > ?2
       order by last_seen_at desc
       limit ?3",
    )
    .map_err(db_error("list failure blacklist"))?;
  let rows = statement
    .query_map(rusqlite::params![workspace_id, now, MAX_BLACKLIST_ENTRIES], |row| {
      (0..13).map(|index| row.get::<_, SqlValue>(index)).collect::<Result<Vec<_>, _>>()
    })
    .map_err(db_error("list failure blacklist"))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(db_error("list failure blacklist"))?;
  Ok(Value::Array(
    rows
      .into_iter()
      .map(|row| {
        let mut entry = Map::new();
        entry.insert("id".to_string(), json!(js_string_of(&row[0])));
        entry.insert("workspaceId".to_string(), json!(js_string_of(&row[1])));
        entry.insert("signature".to_string(), json!(js_string_of(&row[2])));
        entry.insert("strategyCode".to_string(), json!(js_string_of(&row[3])));
        insert_text_if_string(&mut entry, "hypothesisCode", &row[4]);
        entry.insert("hitCount".to_string(), js_number_of(&row[5], 1));
        entry.insert("firstSeenAt".to_string(), json!(js_string_of(&row[6])));
        entry.insert("lastSeenAt".to_string(), json!(js_string_of(&row[7])));
        entry.insert("expiresAt".to_string(), json!(js_string_of(&row[8])));
        entry.insert("status".to_string(), json!("active"));
        insert_text_if_string(&mut entry, "sourceRunId", &row[10]);
        insert_text_if_string(&mut entry, "revisionKind", &row[11]);
        insert_text_if_string(&mut entry, "revision", &row[12]);
        Value::Object(entry)
      })
      .collect(),
  ))
}

/// `clearFailureBlacklist`.
fn clear_failure_blacklist_in(connection: &rusqlite::Connection, workspace_id: &str, strategy_code: Option<&str>, clear_all: bool) -> PluginResult<usize> {
  if !is_scoped_workspace(workspace_id) {
    return Ok(0);
  }
  if clear_all {
    return connection
      .execute(
        "update harness_failure_blacklist set status = 'cleared'
         where workspace_id = ?1 and status = 'active'",
        [workspace_id],
      )
      .map_err(db_error("clear failure blacklist"));
  }
  let Some(strategy_code) = strategy_code.and_then(normalize_code) else { return Ok(0) };
  connection
    .execute(
      "update harness_failure_blacklist set status = 'cleared'
       where workspace_id = ?1 and strategy_code = ?2 and status = 'active'",
      [workspace_id, strategy_code.as_str()],
    )
    .map_err(db_error("clear failure blacklist"))
}

// ---- Capability handlers ---------------------------------------------------

#[derive(Clone, Copy)]
enum HarnessCapabilityKind {
  InsightsGet,
  PromotionsList,
  Promote,
  Reject,
  BlacklistList,
  BlacklistClear,
}

fn harness_scope(
  connection: &rusqlite::Connection,
  selections: &WorkspaceSelections,
  context: &Value,
  requested: Option<String>,
) -> PluginResult<String> {
  resolve_workspace(connection, selections, context, requested, HARNESS_SENDER_ERROR, HARNESS_SCOPE_ERROR)
}

fn handle_in(
  kind: HarnessCapabilityKind,
  connection: &rusqlite::Connection,
  selections: &WorkspaceSelections,
  context: &Value,
  now_ms: impl Fn() -> i64,
) -> PluginResult<Value> {
  let input = context.get("input");
  match kind {
    HarnessCapabilityKind::InsightsGet => {
      let query = parse_insights_query(input)?;
      let workspace_id = resolve_workspace(connection, selections, context, query.workspace_id, INSIGHTS_SENDER_ERROR, INSIGHTS_SCOPE_ERROR)?;
      ensure_schema(connection)?;
      get_harness_insights_in(connection, &workspace_id, &query.since, query.limit, now_ms())
    }
    HarnessCapabilityKind::PromotionsList => {
      let requested = parse_workspace_scoped(input, PROMOTIONS_LIST_CHANNEL)?;
      let workspace_id = harness_scope(connection, selections, context, requested)?;
      ensure_schema(connection)?;
      list_promotions_in(connection, &workspace_id)
    }
    HarnessCapabilityKind::Promote => {
      let (requested, insight) = parse_promote_input(input)?;
      let workspace_id = harness_scope(connection, selections, context, requested)?;
      ensure_schema(connection)?;
      let transaction = crate::plugins::sqlite::immediate_transaction(connection).map_err(db_error("promote harness insight"))?;
      propose_promotion_in(connection, &workspace_id, &insight, &iso_from_millis(now_ms()))?;
      let result = promote_insight_in(connection, &workspace_id, &insight, &iso_from_millis(now_ms()))?;
      transaction.commit().map_err(db_error("promote harness insight"))?;
      Ok(result)
    }
    HarnessCapabilityKind::Reject => {
      let (requested, promotion_id, reason) = parse_reject_input(input)?;
      let workspace_id = harness_scope(connection, selections, context, requested)?;
      ensure_schema(connection)?;
      let reason = reason.unwrap_or_else(|| "user_rejected".to_string());
      let transaction = crate::plugins::sqlite::immediate_transaction(connection).map_err(db_error("reject harness promotion"))?;
      let ok = reject_promotion_in(connection, &workspace_id, &promotion_id, &reason, &iso_from_millis(now_ms()))?;
      transaction.commit().map_err(db_error("reject harness promotion"))?;
      Ok(json!({ "ok": ok }))
    }
    HarnessCapabilityKind::BlacklistList => {
      let requested = parse_workspace_scoped(input, BLACKLIST_LIST_CHANNEL)?;
      let workspace_id = harness_scope(connection, selections, context, requested)?;
      ensure_schema(connection)?;
      list_failure_blacklist_in(connection, &workspace_id, &iso_from_millis(now_ms()))
    }
    HarnessCapabilityKind::BlacklistClear => {
      let (requested, strategy_code, clear_all) = parse_clear_input(input)?;
      let workspace_id = harness_scope(connection, selections, context, requested)?;
      ensure_schema(connection)?;
      let strategy_code = strategy_code.filter(|code| !code.is_empty());
      let cleared = clear_failure_blacklist_in(connection, &workspace_id, strategy_code.as_deref(), clear_all)?;
      Ok(json!({ "cleared": cleared }))
    }
  }
}

struct HarnessCapability {
  kind: HarnessCapabilityKind,
}

impl CapabilityImplementation for HarnessCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      let connection = crate::plugins::sqlite::connect()?;
      crate::plugins::workspaces::ensure_schema(&connection)?;
      handle_in(self.kind, &connection, workspace_selections(), &context, now_millis)
    })
  }
}

pub struct AdaptiveHarnessPlugin;

impl ModusPlugin for AdaptiveHarnessPlugin {
  fn manifest(&self) -> PluginManifest {
    PluginManifest {
      id: ADAPTIVE_HARNESS_PLUGIN_ID.to_string(),
      name: "Modus Adaptive Harness".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Workspace-scoped harness insights, guarded insight promotions, and failure blacklist actions".to_string(),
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

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| {
        let kind = match *capability {
          CAPABILITY_INSIGHTS_GET => HarnessCapabilityKind::InsightsGet,
          CAPABILITY_PROMOTIONS_LIST => HarnessCapabilityKind::PromotionsList,
          CAPABILITY_PROMOTIONS_PROMOTE => HarnessCapabilityKind::Promote,
          CAPABILITY_PROMOTIONS_REJECT => HarnessCapabilityKind::Reject,
          CAPABILITY_FAILURE_BLACKLIST_LIST => HarnessCapabilityKind::BlacklistList,
          _ => HarnessCapabilityKind::BlacklistClear,
        };
        PluginCapabilityProvider {
          capability_id: (*capability).to_string(),
          capability_api_version: "1.0.0".to_string(),
          implementation: Arc::new(HarnessCapability { kind }),
        }
      })
      .collect()
  }
}

#[cfg(test)]
#[path = "adaptive_harness_tests.rs"]
mod tests;
