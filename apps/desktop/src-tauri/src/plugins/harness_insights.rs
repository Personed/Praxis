//! `harness-insights:get`: bounded, hypothesis-only reductions over structured
//! workspace run/event metadata (port of `harness-insights-service.ts`).

use modus_plugin_core::{PluginError, Result as PluginResult};
use rusqlite::types::Value as SqlValue;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

pub(crate) const MIN_COMPARABLE_EPISODES: usize = 3;
const MAX_RUNS: usize = 500;
const MAX_EVENTS: usize = 5000;
const MAX_INSIGHTS: usize = 12;
const MAX_SOURCE_REFS_PER_INSIGHT: usize = 24;
const MAX_PATH_LENGTH: usize = 512;
const CHATS_WORKSPACE_ID: &str = "modus-inbox-chats";
const KNOWN_TASK_TYPES: [&str; 7] = ["implementation", "explore", "librarian", "oracle", "reviewer", "debugger", "ui-ux"];
const BUILTIN_ROLES: [&str; 6] = ["explore", "librarian", "oracle", "reviewer", "debugger", "ui-ux"];
const RUN_STATUSES: [&str; 4] = ["completed", "failed", "blocked", "cancelled"];
const INSIGHT_EVENT_TYPES: [&str; 13] = [
  "run.started",
  "run.completed",
  "run.failed",
  "tool.ended",
  "harness.route",
  "harness.qa",
  "harness.continuation",
  "harness.decision",
  "harness.failure",
  "checkpoint.restored",
  "context.updated",
  "subagent.started",
  "subagent.updated",
];
const MS_PER_DAY: i64 = 86_400_000;

fn utf16_len(text: &str) -> usize {
  text.encode_utf16().count()
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
  let year = if month <= 2 { year - 1 } else { year };
  let era = if year >= 0 { year } else { year - 399 } / 400;
  let year_of_era = year - era * 400;
  let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
  let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
  era * 146_097 + day_of_era - 719_468
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
  let days = days + 719_468;
  let era = if days >= 0 { days } else { days - 146_096 } / 146_097;
  let day_of_era = days - era * 146_097;
  let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
  let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
  let shifted_month = (5 * day_of_year + 2) / 153;
  let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
  let month = if shifted_month < 10 { shifted_month + 3 } else { shifted_month - 9 };
  (year_of_era + era * 400 + i64::from(month <= 2), month, day)
}

/// `new Date(ms).toISOString()`, including the expanded-year form.
pub(crate) fn iso_from_millis(ms: i64) -> String {
  let days = ms.div_euclid(MS_PER_DAY);
  let in_day = ms.rem_euclid(MS_PER_DAY);
  let (year, month, day) = civil_from_days(days);
  let year = if (0..=9999).contains(&year) {
    format!("{year:04}")
  } else {
    format!("{}{:06}", if year < 0 { '-' } else { '+' }, year.abs())
  };
  format!(
    "{year}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
    in_day / 3_600_000,
    in_day / 60_000 % 60,
    in_day / 1000 % 60,
    in_day % 1000
  )
}

pub(crate) fn now_millis() -> i64 {
  std::time::SystemTime::now()
    .duration_since(std::time::UNIX_EPOCH)
    .map(|elapsed| elapsed.as_millis() as i64)
    .unwrap_or(0)
}

fn is_leap_year(year: i64) -> bool {
  year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)
}

fn days_in_month(year: i64, month: i64) -> i64 {
  match month {
    2 if is_leap_year(year) => 29,
    2 => 28,
    4 | 6 | 9 | 11 => 30,
    _ => 31,
  }
}

fn digits(bytes: &[u8], start: usize, count: usize) -> Option<i64> {
  let slice = bytes.get(start..start + count)?;
  slice.iter().all(u8::is_ascii_digit).then(|| slice.iter().fold(0, |value, digit| value * 10 + i64::from(digit - b'0')))
}

/// Epoch milliseconds for a string matching Zod's `z.string().datetime({ offset: true })`
/// (seconds required, optional fraction, `Z` or `±HH:MM`); `None` when it does not match.
/// Mirrors `Date.parse`, which truncates fractions to milliseconds.
pub(crate) fn parse_zod_offset_datetime(text: &str) -> Option<i64> {
  let bytes = text.as_bytes();
  let year = digits(bytes, 0, 4)?;
  let month = digits(bytes, 5, 2)?;
  let day = digits(bytes, 8, 2)?;
  if bytes.get(4) != Some(&b'-') || bytes.get(7) != Some(&b'-') || bytes.get(10) != Some(&b'T') {
    return None;
  }
  if !(1..=12).contains(&month) || day < 1 || day > days_in_month(year, month) {
    return None;
  }
  let hour = digits(bytes, 11, 2)?;
  let minute = digits(bytes, 14, 2)?;
  let second = digits(bytes, 17, 2)?;
  if bytes.get(13) != Some(&b':') || bytes.get(16) != Some(&b':') || hour > 23 || minute > 59 || second > 59 {
    return None;
  }
  let mut index = 19;
  let mut millis = 0;
  if bytes.get(index) == Some(&b'.') {
    let fraction_start = index + 1;
    index = fraction_start;
    while bytes.get(index).is_some_and(u8::is_ascii_digit) {
      index += 1;
    }
    if index == fraction_start {
      return None;
    }
    let fraction = &text[fraction_start..index.min(fraction_start + 3)];
    millis = format!("{fraction:0<3}").parse::<i64>().ok()?;
  }
  let offset_minutes = match bytes.get(index) {
    Some(b'Z') if index + 1 == bytes.len() => 0,
    Some(sign @ (b'+' | b'-')) if index + 6 == bytes.len() => {
      let hours = digits(bytes, index + 1, 2)?;
      let minutes = digits(bytes, index + 4, 2)?;
      if bytes[index + 3] != b':' || hours > 23 || minutes > 59 {
        return None;
      }
      let offset = hours * 60 + minutes;
      if *sign == b'+' { offset } else { -offset }
    }
    _ => return None,
  };
  Some(
    days_from_civil(year, month, day) * MS_PER_DAY + hour * 3_600_000 + minute * 60_000 + second * 1000 + millis
      - offset_minutes * 60_000,
  )
}

/// Whether `Date.parse` yields a finite time for an ISO-style timestamp
/// (date-only, `T`/space separated, optional seconds/fraction/zone).
fn parses_as_js_date(text: &str) -> bool {
  let bytes = text.as_bytes();
  let (year_len, year_start) = match bytes.first() {
    Some(b'+' | b'-') => (6, 1),
    _ => (4, 0),
  };
  let Some(year) = digits(bytes, year_start, year_len) else { return false };
  let mut index = year_start + year_len;
  let mut month = 1;
  let mut day = 1;
  if bytes.get(index) == Some(&b'-') {
    let Some(value) = digits(bytes, index + 1, 2) else { return false };
    month = value;
    index += 3;
    if bytes.get(index) == Some(&b'-') {
      let Some(value) = digits(bytes, index + 1, 2) else { return false };
      day = value;
      index += 3;
    }
  }
  if !(1..=12).contains(&month) || day < 1 || day > days_in_month(year, month) {
    return false;
  }
  if index == bytes.len() {
    return true;
  }
  if !matches!(bytes.get(index), Some(b'T' | b' ')) {
    return false;
  }
  let (Some(hour), Some(minute)) = (digits(bytes, index + 1, 2), digits(bytes, index + 4, 2)) else { return false };
  if bytes.get(index + 3) != Some(&b':') || hour > 24 || minute > 59 {
    return false;
  }
  index += 6;
  if bytes.get(index) == Some(&b':') {
    let Some(second) = digits(bytes, index + 1, 2) else { return false };
    if second > 59 {
      return false;
    }
    index += 3;
    if bytes.get(index) == Some(&b'.') {
      index += 1;
      let start = index;
      while bytes.get(index).is_some_and(u8::is_ascii_digit) {
        index += 1;
      }
      if index == start {
        return false;
      }
    }
  }
  match &bytes[index..] {
    [] | [b'Z'] => true,
    [b'+' | b'-', rest @ ..] => {
      rest.len() == 5 && rest[2] == b':' && rest.iter().enumerate().all(|(position, byte)| position == 2 || byte.is_ascii_digit())
    }
    _ => false,
  }
}

#[derive(Clone, Debug)]
pub(crate) struct InsightRun {
  pub run_id: Option<String>,
  pub session_id: Option<String>,
  pub status: Option<String>,
  pub started_at: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct InsightEvent {
  pub event_id: String,
  pub session_id: String,
  pub event_type: String,
  pub created_at: String,
  pub run_id: Option<String>,
  pub task_type: Option<String>,
  pub selected_role: Option<String>,
  pub qa_required: Option<bool>,
  pub qa_status: Option<String>,
  pub is_error: Option<bool>,
  pub exit_code: Option<f64>,
  pub aborted: Option<bool>,
  pub token_total: Option<f64>,
  pub context_tokens: Option<f64>,
  pub context_window: Option<f64>,
  pub context_percent: Option<f64>,
  pub changed_paths: Option<Vec<String>>,
  pub child_status: Option<String>,
}

fn sql_text(value: &SqlValue) -> Option<String> {
  match value {
    SqlValue::Text(text) => Some(text.clone()),
    _ => None,
  }
}

fn sql_number(value: &SqlValue) -> Option<f64> {
  match value {
    SqlValue::Integer(integer) => Some(*integer as f64),
    SqlValue::Real(real) => Some(*real),
    _ => None,
  }
}

fn sql_finite(value: &SqlValue) -> Option<f64> {
  sql_number(value).filter(|number| number.is_finite())
}

fn sql_bounded_text(value: &SqlValue, max: usize) -> Option<String> {
  sql_text(value).filter(|text| utf16_len(text) <= max)
}

fn sqlite_boolean(value: &SqlValue, json_type: &SqlValue) -> Option<bool> {
  let number = sql_number(value);
  match sql_text(json_type).as_deref() {
    Some("true") if number == Some(1.0) => Some(true),
    Some("false") if number == Some(0.0) => Some(false),
    _ => None,
  }
}

fn parse_changed_paths(json_text: &str) -> Option<Vec<String>> {
  let Ok(Value::Array(files)) = serde_json::from_str::<Value>(json_text) else { return None };
  Some(
    files
      .iter()
      .filter_map(|file| match file.get("path") {
        Some(Value::String(path)) if file.is_object() && utf16_len(path) <= 512 && !path.contains('\0') => Some(path.clone()),
        _ => None,
      })
      .take(50)
      .collect(),
  )
}

fn query_error(error: rusqlite::Error) -> PluginError {
  PluginError::execution(format!("could not read harness insight evidence: {error}"))
}

/// Port of `getWorkspaceHarnessInsightEvidence` (only the fields the reducer reads).
pub(crate) fn workspace_evidence_in(
  connection: &rusqlite::Connection,
  workspace_id: &str,
  since: &str,
  until: &str,
) -> PluginResult<(Vec<InsightRun>, Vec<InsightEvent>)> {
  if workspace_id == CHATS_WORKSPACE_ID {
    return Ok((Vec::new(), Vec::new()));
  }
  let mut statement = connection
    .prepare(
      "select r.id, r.session_id, r.status, r.started_at
       from agent_runs r
       join agent_sessions s on s.id = r.session_id
       join workspaces w on w.id = s.workspace_id
       where w.id = ?1 and r.started_at >= ?2 and r.started_at <= ?3
       order by r.started_at desc, r.rowid desc
       limit ?4",
    )
    .map_err(query_error)?;
  let mut raw_runs = statement
    .query_map(rusqlite::params![workspace_id, since, until, MAX_RUNS as i64], |row| {
      Ok((row.get::<_, SqlValue>(0)?, row.get::<_, SqlValue>(1)?, row.get::<_, SqlValue>(2)?, row.get::<_, SqlValue>(3)?))
    })
    .map_err(query_error)?
    .collect::<Result<Vec<_>, _>>()
    .map_err(query_error)?;
  raw_runs.reverse();
  if raw_runs.is_empty() {
    return Ok((Vec::new(), Vec::new()));
  }

  let mut session_ids: Vec<SqlValue> = Vec::new();
  for (_, session_id, _, _) in &raw_runs {
    if !session_ids.contains(session_id) {
      session_ids.push(session_id.clone());
    }
  }
  let placeholders = (0..session_ids.len()).map(|index| format!("?{}", index + 4)).collect::<Vec<_>>().join(",");
  let sql = format!(
    "select e.id as event_id, e.session_id, e.type, e.created_at,
            json_extract(e.payload_json, '$.runId') as run_id,
            json_extract(e.payload_json, '$.taskType') as task_type,
            json_extract(e.payload_json, '$.selectedRole') as selected_role,
            json_extract(e.payload_json, '$.result.required') as qa_required,
            json_type(e.payload_json, '$.result.required') as qa_required_type,
            json_extract(e.payload_json, '$.result.status') as qa_status,
            json_extract(e.payload_json, '$.isError') as is_error,
            json_type(e.payload_json, '$.isError') as is_error_type,
            json_extract(e.payload_json, '$.exitCode') as exit_code,
            json_extract(e.payload_json, '$.aborted') as aborted,
            json_type(e.payload_json, '$.aborted') as aborted_type,
            json_extract(e.payload_json, '$.tokenUsage.totalTokens') as token_total,
            json_extract(e.payload_json, '$.usage.tokens') as context_tokens,
            json_extract(e.payload_json, '$.usage.contextWindow') as context_window,
            json_extract(e.payload_json, '$.usage.percent') as context_percent,
            json_extract(e.payload_json, '$.changes.files') as changed_paths_json,
            json_extract(e.payload_json, '$.status') as child_status
     from agent_events e
     join agent_sessions s on s.id = e.session_id
     join workspaces w on w.id = s.workspace_id
     where w.id = ?1 and e.created_at >= ?2 and e.created_at <= ?3
       and e.session_id in ({placeholders})
       and e.type in (
         'run.started', 'run.completed', 'run.failed', 'tool.ended',
         'harness.route', 'harness.qa', 'harness.continuation',
         'harness.decision', 'harness.failure',
         'checkpoint.restored', 'context.updated', 'subagent.started', 'subagent.updated'
       )
       and json_valid(e.payload_json)
     order by e.rowid desc
     limit ?{}",
    session_ids.len() + 4
  );
  let mut params: Vec<SqlValue> = vec![
    SqlValue::Text(workspace_id.to_string()),
    SqlValue::Text(since.to_string()),
    SqlValue::Text(until.to_string()),
  ];
  params.extend(session_ids);
  params.push(SqlValue::Integer(MAX_EVENTS as i64));
  let mut statement = connection.prepare(&sql).map_err(query_error)?;
  let mut rows = statement
    .query_map(rusqlite::params_from_iter(params), |row| (0..21).map(|index| row.get::<_, SqlValue>(index)).collect::<Result<Vec<_>, _>>())
    .map_err(query_error)?
    .collect::<Result<Vec<_>, _>>()
    .map_err(query_error)?;
  rows.reverse();

  let mut run_session_by_id: HashMap<String, Option<String>> = HashMap::new();
  for (id, session_id, _, _) in &raw_runs {
    if let Some(id) = sql_text(id) {
      run_session_by_id.insert(id, sql_text(session_id));
    }
  }
  let mut events = Vec::new();
  for row in rows {
    let (Some(event_id), Some(session_id), Some(event_type), Some(created_at)) =
      (sql_text(&row[0]), sql_text(&row[1]), sql_text(&row[2]), sql_text(&row[3]))
    else {
      continue;
    };
    let run_id = sql_text(&row[4]).filter(|run_id| !run_id.is_empty());
    if let Some(run_id) = &run_id
      && run_session_by_id.get(run_id).cloned().flatten().as_deref() != Some(session_id.as_str())
    {
      continue;
    }
    events.push(InsightEvent {
      event_id,
      session_id,
      event_type,
      created_at,
      run_id,
      task_type: sql_bounded_text(&row[5], 40),
      selected_role: sql_bounded_text(&row[6], 40),
      qa_required: sqlite_boolean(&row[7], &row[8]),
      qa_status: sql_bounded_text(&row[9], 32),
      is_error: sqlite_boolean(&row[10], &row[11]),
      exit_code: sql_number(&row[12]).filter(|code| code.fract() == 0.0 && code.abs() <= 9_007_199_254_740_991.0),
      aborted: sqlite_boolean(&row[13], &row[14]),
      token_total: sql_finite(&row[15]),
      context_tokens: sql_finite(&row[16]),
      context_window: sql_finite(&row[17]),
      context_percent: sql_finite(&row[18]),
      changed_paths: sql_text(&row[19]).and_then(|paths| parse_changed_paths(&paths)),
      child_status: sql_bounded_text(&row[20], 32),
    });
  }
  let runs = raw_runs
    .into_iter()
    .map(|(id, session_id, status, started_at)| InsightRun {
      run_id: sql_text(&id),
      session_id: sql_text(&session_id),
      status: sql_text(&status),
      started_at: sql_text(&started_at),
    })
    .collect();
  Ok((runs, events))
}

fn valid_id(value: &str) -> bool {
  !value.is_empty() && utf16_len(value) <= 128
}

fn has_drive_prefix(value: &str) -> bool {
  value.as_bytes().first().is_some_and(u8::is_ascii_alphabetic) && value.as_bytes().get(1) == Some(&b':')
}

fn valid_path(value: &str) -> bool {
  let length = utf16_len(value);
  length > 0
    && length <= MAX_PATH_LENGTH
    && !value.chars().any(|character| (character as u32) <= 0x1f || character as u32 == 0x7f)
    && !value.contains('\\')
    && !value.starts_with('/')
    && !has_drive_prefix(value)
    && !value.split('/').any(|part| part.is_empty() || part == "." || part == "..")
}

struct Episode<'a> {
  run_id: String,
  started_at: String,
  task_type: String,
  selected_role: Option<String>,
  events: Vec<&'a InsightEvent>,
  changed_paths: Vec<String>,
  context_pressure: bool,
  token_pressure: bool,
  failed: bool,
  retry_count: usize,
  rollback_count: usize,
  required_qa_missing: bool,
  child_failure: bool,
  routing_mismatch: bool,
}

fn create_episodes<'a>(since: &str, until: &str, runs: &[InsightRun], events: &'a [InsightEvent]) -> Vec<Episode<'a>> {
  let valid_runs = runs
    .iter()
    .filter_map(|run| {
      let (Some(run_id), Some(session_id), Some(status), Some(started_at)) = (&run.run_id, &run.session_id, &run.status, &run.started_at)
      else {
        return None;
      };
      (valid_id(run_id)
        && valid_id(session_id)
        && RUN_STATUSES.contains(&status.as_str())
        && parses_as_js_date(started_at)
        && started_at.as_str() >= since
        && started_at.as_str() <= until)
        .then_some((run_id, session_id, status, started_at))
    })
    .collect::<Vec<_>>();
  let valid_runs = &valid_runs[valid_runs.len().saturating_sub(MAX_RUNS)..];
  let mut episodes: Vec<Episode<'a>> = Vec::new();
  let mut by_run_id: HashMap<&str, usize> = HashMap::new();
  let mut by_session: HashMap<&str, Vec<usize>> = HashMap::new();
  for (run_id, session_id, status, started_at) in valid_runs {
    let index = match by_run_id.get(run_id.as_str()) {
      Some(index) => {
        let index = *index;
        episodes[index] = new_episode(run_id, started_at, status);
        index
      }
      None => {
        episodes.push(new_episode(run_id, started_at, status));
        episodes.len() - 1
      }
    };
    by_run_id.insert(run_id.as_str(), index);
    by_session.entry(session_id.as_str()).or_default().push(index);
  }

  let valid_events = events
    .iter()
    .filter(|event| {
      valid_id(&event.event_id)
        && valid_id(&event.session_id)
        && INSIGHT_EVENT_TYPES.contains(&event.event_type.as_str())
        && parses_as_js_date(&event.created_at)
        && event.created_at.as_str() >= since
        && event.created_at.as_str() <= until
    })
    .collect::<Vec<_>>();
  for event in &valid_events[valid_events.len().saturating_sub(MAX_EVENTS)..] {
    let mut target = event.run_id.as_deref().and_then(|run_id| by_run_id.get(run_id).copied());
    if target.is_none() {
      target = by_session
        .get(event.session_id.as_str())
        .and_then(|candidates| candidates.iter().rev().find(|index| episodes[**index].started_at <= event.created_at).copied());
    }
    let Some(index) = target else { continue };
    let episode = &mut episodes[index];
    episode.events.push(event);
    match event.event_type.as_str() {
      "harness.route" => {
        if let Some(task_type) = event.task_type.as_deref().filter(|task_type| KNOWN_TASK_TYPES.contains(task_type)) {
          episode.task_type = task_type.to_string();
        }
        if let Some(role) = event.selected_role.as_deref().filter(|role| BUILTIN_ROLES.contains(role)) {
          episode.selected_role = Some(role.to_string());
        }
        episode.routing_mismatch = episode.selected_role.as_deref().is_some_and(|role| {
          !role.is_empty() && BUILTIN_ROLES.contains(&episode.task_type.as_str()) && role != episode.task_type
        });
      }
      "run.failed" => episode.failed = true,
      "tool.ended" if event.is_error == Some(true) || event.aborted == Some(true) || event.exit_code.is_some_and(|code| code != 0.0) => {
        episode.failed = true;
      }
      "harness.continuation" => episode.retry_count += 1,
      "checkpoint.restored" => episode.rollback_count += 1,
      "harness.qa" if event.qa_required == Some(true) && event.qa_status.as_deref() != Some("passed") => {
        episode.required_qa_missing = true;
      }
      "run.completed" => {
        if event.token_total.is_some_and(|total| total >= 100_000.0) {
          episode.token_pressure = true;
        }
        for path in event.changed_paths.iter().flatten() {
          if valid_path(path) && !episode.changed_paths.contains(path) {
            episode.changed_paths.push(path.clone());
          }
        }
      }
      "context.updated" => {
        let percent = event.context_percent.or(match (event.context_tokens, event.context_window) {
          (Some(tokens), Some(window)) if window != 0.0 => Some(tokens / window * 100.0),
          _ => None,
        });
        if percent.is_some_and(|percent| percent >= 80.0) {
          episode.context_pressure = true;
        }
        if let Some(tokens) = event.context_tokens
          && (tokens >= 100_000.0 || event.context_window.is_some_and(|window| window > 0.0 && tokens / window >= 0.8))
        {
          episode.token_pressure = true;
        }
      }
      "subagent.updated" => {
        if matches!(event.child_status.as_deref(), Some("failed" | "blocked" | "cancelled")) {
          episode.child_failure = true;
        }
      }
      _ => {}
    }
  }
  episodes
}

fn new_episode<'a>(run_id: &str, started_at: &str, status: &str) -> Episode<'a> {
  Episode {
    run_id: run_id.to_string(),
    started_at: started_at.to_string(),
    task_type: "unknown".to_string(),
    selected_role: None,
    events: Vec::new(),
    changed_paths: Vec::new(),
    context_pressure: false,
    token_pressure: false,
    failed: status == "failed",
    retry_count: 0,
    rollback_count: 0,
    required_qa_missing: false,
    child_failure: false,
    routing_mismatch: false,
  }
}

fn confidence_for(rate: f64, sample_count: usize) -> &'static str {
  if sample_count >= 5 && rate >= 0.75 {
    "high"
  } else if rate >= 0.6 {
    "medium"
  } else {
    "low"
  }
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

struct InsightSpec<'a> {
  kind: &'static str,
  task_type: &'a str,
  group_size: usize,
  signal: Vec<usize>,
  claim: String,
  recommendation: &'static str,
  limitations: &'static [&'static str],
  relevant: fn(&str) -> bool,
}

fn build_insight(spec: InsightSpec<'_>, episodes: &[Episode<'_>], since: &str, until: &str) -> Value {
  let mut source_refs: Vec<Value> = Vec::new();
  let mut seen: HashSet<(String, Option<String>)> = HashSet::new();
  for index in &spec.signal {
    let episode = &episodes[*index];
    let relevant = episode.events.iter().filter(|event| (spec.relevant)(&event.event_type)).collect::<Vec<_>>();
    if relevant.is_empty() && seen.insert((episode.run_id.clone(), None)) {
      source_refs.push(json!({ "runId": episode.run_id }));
    }
    for event in relevant {
      let run_id = event.run_id.clone().unwrap_or_else(|| episode.run_id.clone());
      if !seen.insert((run_id.clone(), Some(event.event_id.clone()))) {
        continue;
      }
      source_refs.push(json!({ "runId": run_id, "eventId": event.event_id }));
      if source_refs.len() >= MAX_SOURCE_REFS_PER_INSIGHT {
        break;
      }
    }
    if source_refs.len() >= MAX_SOURCE_REFS_PER_INSIGHT {
      break;
    }
  }
  let signal_rate = spec.signal.len() as f64 / spec.group_size.max(1) as f64;
  let limitations = std::iter::once("Hypothesis from structured local metadata, not a causal diagnosis.")
    .chain(spec.limitations.iter().copied())
    .take(4)
    .collect::<Vec<_>>();
  json!({
    "id": format!("{}:{}", spec.kind, spec.task_type),
    "kind": spec.kind,
    "claim": truncate_utf16(&spec.claim, 240),
    "recommendation": truncate_utf16(spec.recommendation, 320),
    "hypothesis": true,
    "period": { "since": since, "until": until },
    "sampleCount": spec.group_size,
    "confidence": confidence_for(signal_rate, spec.group_size),
    "limitations": limitations,
    "sourceRefs": source_refs,
  })
}

/// Port of `reduceHarnessInsights`.
pub(crate) fn reduce_harness_insights(
  workspace_id: &str,
  since: &str,
  until: &str,
  runs: &[InsightRun],
  events: &[InsightEvent],
  limit: Option<usize>,
) -> Value {
  let output_limit = limit.unwrap_or(MAX_INSIGHTS).clamp(1, MAX_INSIGHTS);
  let episodes = create_episodes(since, until, runs, events);
  let mut groups: Vec<(String, Vec<usize>)> = Vec::new();
  for (index, episode) in episodes.iter().enumerate() {
    if episode.task_type == "unknown" {
      continue;
    }
    match groups.iter_mut().find(|(task_type, _)| *task_type == episode.task_type) {
      Some((_, group)) => group.push(index),
      None => groups.push((episode.task_type.clone(), vec![index])),
    }
  }
  let sample_count = groups.iter().map(|(_, group)| group.len()).max().unwrap_or(0);
  let comparable = groups.iter().filter(|(_, group)| group.len() >= MIN_COMPARABLE_EPISODES).collect::<Vec<_>>();
  if comparable.is_empty() {
    return json!({
      "workspaceId": workspace_id,
      "period": { "since": since, "until": until },
      "evidenceState": "unknown",
      "sampleCount": sample_count,
      "limitations": [format!(
        "At least {MIN_COMPARABLE_EPISODES} comparable task episodes are required; no recommendation was generated."
      )],
      "insights": [],
    });
  }

  let mut insights: Vec<Value> = Vec::new();
  for (task_type, group) in comparable {
    let size = group.len();
    let mut add = |spec: InsightSpec<'_>| {
      if insights.len() < output_limit {
        insights.push(build_insight(spec, &episodes, since, until));
      }
    };
    let select = |predicate: &dyn Fn(&Episode<'_>) -> bool| group.iter().copied().filter(|index| predicate(&episodes[*index])).collect::<Vec<_>>();

    let failures = select(&|episode| episode.failed || episode.retry_count > 0);
    if failures.len() >= 2 {
      add(InsightSpec {
        kind: "repeated_failures",
        task_type,
        group_size: size,
        claim: format!("Repeated failures or retries appeared in {} of {size} comparable {task_type} episodes.", failures.len()),
        signal: failures,
        recommendation: "Review the referenced failure and retry evidence before changing the workflow.",
        limitations: &[],
        relevant: |event_type| matches!(event_type, "run.failed" | "harness.continuation" | "tool.ended"),
      });
    }

    let mut path_episodes: Vec<(&str, Vec<usize>)> = Vec::new();
    for index in group {
      for path in &episodes[*index].changed_paths {
        match path_episodes.iter_mut().find(|(candidate, _)| *candidate == path.as_str()) {
          Some((_, matches)) => matches.push(*index),
          None => path_episodes.push((path.as_str(), vec![*index])),
        }
      }
    }
    let mut repeated_paths = path_episodes.into_iter().filter(|(_, matches)| matches.len() >= 2).collect::<Vec<_>>();
    let rollbacks = select(&|episode| episode.rollback_count > 0);
    if !repeated_paths.is_empty() || rollbacks.len() >= 2 {
      repeated_paths.sort_by_key(|(_, matches)| std::cmp::Reverse(matches.len()));
      let top = repeated_paths.into_iter().next();
      let mut matches: Vec<usize> = Vec::new();
      for index in top.as_ref().map(|(_, matches)| matches.clone()).unwrap_or_default().into_iter().chain(rollbacks) {
        if !matches.contains(&index) {
          matches.push(index);
        }
      }
      add(InsightSpec {
        kind: "same_path_rework",
        task_type,
        group_size: size,
        signal: matches,
        claim: if top.is_some() {
          format!("The same path changed in multiple comparable {task_type} episodes.")
        } else {
          format!("Rollback events appeared in multiple comparable {task_type} episodes.")
        },
        recommendation: "Check whether the referenced changes indicate repeated rework or an unstable boundary.",
        limitations: &[],
        relevant: |event_type| matches!(event_type, "run.completed" | "checkpoint.restored"),
      });
    }

    let pressure = select(&|episode| episode.context_pressure || episode.token_pressure);
    if pressure.len() >= 2 {
      add(InsightSpec {
        kind: "context_pressure",
        task_type,
        group_size: size,
        claim: format!(
          "High context/token usage proxy signals appeared in {} of {size} comparable {task_type} episodes.",
          pressure.len()
        ),
        signal: pressure,
        recommendation: "Consider narrower task batches or earlier summarization; this is only a usage proxy.",
        limitations: &["Context percentage and token totals do not measure answer quality or waste directly."],
        relevant: |event_type| matches!(event_type, "context.updated" | "run.completed"),
      });
    }

    let delegation = select(&|episode| episode.routing_mismatch || episode.child_failure);
    if delegation.len() >= 2 {
      add(InsightSpec {
        kind: "delegation_mismatch",
        task_type,
        group_size: size,
        claim: format!(
          "Routing mismatches or unsuccessful delegated outcomes appeared in {} of {size} comparable {task_type} episodes.",
          delegation.len()
        ),
        signal: delegation,
        recommendation: "Review the role-selection and child outcome references before adjusting routing.",
        limitations: &[],
        relevant: |event_type| matches!(event_type, "harness.route" | "subagent.updated"),
      });
    }

    let verification = select(&|episode| episode.required_qa_missing);
    if verification.len() >= 2 {
      add(InsightSpec {
        kind: "missing_verification",
        task_type,
        group_size: size,
        claim: format!(
          "Required verification was not fully passed in {} of {size} comparable {task_type} episodes.",
          verification.len()
        ),
        signal: verification,
        recommendation: "Review the check evidence and make required verification visible in the completion flow.",
        limitations: &[],
        relevant: |event_type| event_type == "harness.qa",
      });
    }
  }
  json!({
    "workspaceId": workspace_id,
    "period": { "since": since, "until": until },
    "evidenceState": "known",
    "sampleCount": sample_count,
    "limitations": ["Insights are hypotheses from bounded structured metadata, not causal conclusions."],
    "insights": insights,
  })
}

/// Port of `getHarnessInsights` for an already scope-checked workspace.
pub(crate) fn get_harness_insights_in(
  connection: &rusqlite::Connection,
  workspace_id: &str,
  since: &str,
  limit: Option<usize>,
  now_ms: i64,
) -> PluginResult<Value> {
  let now = iso_from_millis(now_ms);
  let since_ms = parse_zod_offset_datetime(since);
  let window_start = since_ms.map(iso_from_millis).unwrap_or_else(|| now.clone());
  let workspace_found = || -> PluginResult<bool> {
    connection
      .query_row("select 1 as found from workspaces where id = ?1", [workspace_id], |_| Ok(()))
      .map(|()| true)
      .or_else(|error| match error {
        rusqlite::Error::QueryReturnedNoRows => Ok(false),
        error => Err(query_error(error)),
      })
  };
  if workspace_id.is_empty()
    || workspace_id == CHATS_WORKSPACE_ID
    || since_ms.is_none_or(|since_ms| since_ms > now_ms)
    || !workspace_found()?
  {
    return Ok(reduce_harness_insights(workspace_id, &window_start, &now, &[], &[], limit));
  }
  let (runs, events) = workspace_evidence_in(connection, workspace_id, &window_start, &now)?;
  Ok(reduce_harness_insights(workspace_id, &window_start, &now, &runs, &events, limit))
}
