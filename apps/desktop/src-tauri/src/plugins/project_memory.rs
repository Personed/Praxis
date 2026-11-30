//! Project memory settings and user review actions (`project-memory:*` IPC),
//! scoped to the calling window's selected workspace.

use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value, json};
use std::sync::Arc;

use super::agent_event_page::{js_trim, js_type_name, unrecognized_keys_issue};
use super::workspace_selection::{WorkspaceSelections, workspace_selections};
use super::workspaces::{
  CHATS_WORKSPACE_ID, get_workspace_in, parse_optional_workspace_id, zod_too_small_after_type_error,
};

pub const PROJECT_MEMORY_PLUGIN_ID: &str = "@modus/project-memory";
pub const CAPABILITY_SNAPSHOT: &str = "project-memory.snapshot";
pub const CAPABILITY_SET_ENABLED: &str = "project-memory.set-enabled";
pub const CAPABILITY_VERIFY: &str = "project-memory.verify";
pub const CAPABILITY_MARK_OBSOLETE: &str = "project-memory.mark-obsolete";
pub const CAPABILITY_DELETE: &str = "project-memory.delete";

const CAPABILITIES: [(&str, Action); 5] = [
  (CAPABILITY_SNAPSHOT, Action::Snapshot),
  (CAPABILITY_SET_ENABLED, Action::SetEnabled),
  (CAPABILITY_VERIFY, Action::Verify),
  (CAPABILITY_MARK_OBSOLETE, Action::MarkObsolete),
  (CAPABILITY_DELETE, Action::Delete),
];

/// Per-record evidence cap for renderer-facing DTOs (`PROJECT_MEMORY_EVIDENCE_DTO_LIMIT`).
const EVIDENCE_DTO_LIMIT: i64 = 32;
const LIVE_STATUSES: [&str; 4] = ["candidate", "active", "provisional", "needs_review"];
const VERIFIABLE_STATUSES: [&str; 3] = ["candidate", "provisional", "needs_review"];
const OUTSIDE_SCOPE: &str = "Project memory is outside the current workspace scope.";

#[derive(Clone, Copy)]
enum Action {
  Snapshot,
  SetEnabled,
  Verify,
  MarkObsolete,
  Delete,
}

impl Action {
  fn channel(self) -> &'static str {
    match self {
      Action::Snapshot => "project-memory:snapshot",
      Action::SetEnabled => "project-memory:set-enabled",
      Action::Verify => "project-memory:verify",
      Action::MarkObsolete => "project-memory:mark-obsolete",
      Action::Delete => "project-memory:delete",
    }
  }
}

fn db_error(error: rusqlite::Error) -> PluginError {
  PluginError::execution(format!("could not access project memory: {error}"))
}

/// Mirrors the project-memory tables created by the sidecar's database migration.
pub(crate) fn ensure_schema(connection: &Connection) -> PluginResult<()> {
  super::agent_runs::ensure_schema(connection)?;
  connection
    .execute_batch(
      "create table if not exists project_memory_records (
        id text primary key,
        scope text not null check (scope in ('global', 'project')),
        workspace_id text references workspaces(id) on delete cascade,
        category text not null check (category in ('decision','architecture','convention','constraint','known_issue','solution','failed_attempt','task_result','preference')),
        title text not null,
        claim text not null,
        status text not null check (status in ('candidate','active','provisional','needs_review','superseded','obsolete')),
        verification text not null check (verification in ('user_explicit','agent_observed','tests_passed','parent_verified','unverified')),
        created_at text not null,
        updated_at text not null,
        last_verified_at text,
        supersedes_id text references project_memory_records(id) on delete set null,
        dedupe_key text not null,
        check ((scope = 'global' and workspace_id is null) or (scope = 'project' and workspace_id is not null))
      );
      create table if not exists project_memory_evidence (
        id text primary key,
        memory_id text not null references project_memory_records(id) on delete cascade,
        kind text not null check (kind in ('user_message','run','task','subagent','commit','file','symbol','external_reference')),
        session_id text references agent_sessions(id) on delete set null,
        run_id text,
        user_message_id text,
        task_ref text,
        commit_sha text,
        branch text,
        path text,
        symbol text,
        detached integer not null default 0 check (detached in (0,1)),
        external_reference_json text
      );
      create table if not exists project_memory_events (
        id text primary key,
        memory_id text not null references project_memory_records(id) on delete cascade,
        from_status text,
        to_status text not null check (to_status in ('candidate','active','provisional','needs_review','superseded','obsolete')),
        actor text not null,
        reason text not null,
        idempotency_key text,
        created_at text not null
      );
      create table if not exists project_memory_settings (
        scope text not null check (scope in ('global','project')),
        workspace_id text references workspaces(id) on delete cascade,
        enabled integer not null check (enabled in (0,1)),
        updated_at text not null,
        primary key(scope, workspace_id),
        check ((scope = 'global' and workspace_id is null) or (scope = 'project' and workspace_id is not null))
      );",
    )
    .map_err(db_error)
}

/* ── Input validation (projectMemory*Schema, Zod issue text) ── */

fn invalid_payload(action: Action, issues: Vec<String>) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for {}: {}", action.channel(), issues.join(", ")))
}

fn expected(kind: &str, value: Option<&Value>) -> String {
  format!("Invalid input: expected {kind}, received {}", value.map_or("undefined", js_type_name))
}

fn object_input(input: Option<&Value>) -> Result<&Map<String, Value>, Vec<String>> {
  match input {
    Some(Value::Object(object)) => Ok(object),
    other => Err(vec![expected("object", other)]),
  }
}

/// `z.string().trim().min(1)`; pushes its issues and returns the trimmed value when valid.
fn non_empty_string(value: Option<&Value>, issues: &mut Vec<String>) -> Option<String> {
  match value {
    Some(Value::String(text)) => {
      let trimmed = js_trim(text);
      if trimmed.is_empty() {
        issues.push("Too small: expected string to have >=1 characters".to_string());
        return None;
      }
      Some(trimmed.to_string())
    }
    other => {
      issues.push(expected("string", other));
      issues.extend(other.and_then(zod_too_small_after_type_error).map(str::to_string));
      None
    }
  }
}

fn reject_unknown_keys(object: &Map<String, Value>, allowed: &[&str], issues: &mut Vec<String>) {
  let unknown = object.keys().filter(|key| !allowed.contains(&key.as_str())).collect::<Vec<_>>();
  if !unknown.is_empty() {
    issues.push(unrecognized_keys_issue(&unknown));
  }
}

fn parse_memory_id(input: Option<&Value>) -> Result<String, Vec<String>> {
  let object = object_input(input)?;
  let mut issues = Vec::new();
  let memory_id = non_empty_string(object.get("memoryId"), &mut issues);
  reject_unknown_keys(object, &["memoryId"], &mut issues);
  match memory_id {
    Some(memory_id) if issues.is_empty() => Ok(memory_id),
    _ => Err(issues),
  }
}

/// `{ scope: {kind:"global"} | {kind:"project", workspaceId}, enabled }`; the scope is
/// returned as its workspace id (`None` = global).
fn parse_set_enabled(input: Option<&Value>) -> Result<(Option<String>, bool), Vec<String>> {
  let object = object_input(input)?;
  let mut issues = Vec::new();
  let scope = match object.get("scope") {
    Some(Value::Object(scope)) => match scope.get("kind").and_then(Value::as_str) {
      Some("global") => {
        let before = issues.len();
        reject_unknown_keys(scope, &["kind"], &mut issues);
        (issues.len() == before).then_some(None)
      }
      Some("project") => {
        let before = issues.len();
        let workspace_id = non_empty_string(scope.get("workspaceId"), &mut issues);
        reject_unknown_keys(scope, &["kind", "workspaceId"], &mut issues);
        workspace_id.filter(|_| issues.len() == before).map(Some)
      }
      _ => {
        issues.push("Invalid discriminator value. Expected 'global' | 'project'".to_string());
        None
      }
    },
    other => {
      issues.push(expected("object", other));
      None
    }
  };
  let enabled = match object.get("enabled") {
    Some(Value::Bool(enabled)) => Some(*enabled),
    other => {
      issues.push(expected("boolean", other));
      None
    }
  };
  reject_unknown_keys(object, &["scope", "enabled"], &mut issues);
  match (scope, enabled) {
    (Some(scope), Some(enabled)) if issues.is_empty() => Ok((scope, enabled)),
    _ => Err(issues),
  }
}

/* ── Snapshot DTOs (project-memory-service toRecord / getProjectMemorySnapshot) ── */

fn now_timestamp(connection: &Connection) -> PluginResult<String> {
  connection
    .query_row("select strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| row.get(0))
    .map_err(db_error)
}

fn truthy(value: Option<String>) -> Option<String> {
  value.filter(|value| !value.is_empty())
}

fn evidence_dto(row: &rusqlite::Row<'_>) -> rusqlite::Result<Result<Value, String>> {
  let kind: String = row.get("kind")?;
  let detached = row.get::<_, i64>("detached")? != 0;
  let mut dto = Map::new();
  dto.insert("kind".to_string(), Value::String(kind.clone()));
  let fields: &[(&str, &str)] = if kind == "external_reference" {
    let raw: Option<String> = row.get("external_reference_json")?;
    match serde_json::from_str::<Value>(raw.as_deref().unwrap_or("{}")) {
      Ok(reference) => dto.insert("externalReference".to_string(), reference),
      Err(error) => return Ok(Err(format!("could not parse project memory external reference: {error}"))),
    };
    &[("session_id", "sessionId"), ("run_id", "runId")]
  } else {
    &[
      ("session_id", "sessionId"),
      ("run_id", "runId"),
      ("user_message_id", "userMessageId"),
      ("task_ref", "taskRef"),
      ("commit_sha", "commitSha"),
      ("branch", "branch"),
      ("path", "path"),
      ("symbol", "symbol"),
    ]
  };
  for (column, key) in fields {
    if let Some(value) = truthy(row.get(*column)?) {
      dto.insert((*key).to_string(), Value::String(value));
    }
  }
  if detached {
    dto.insert("detached".to_string(), Value::Bool(true));
  }
  Ok(Ok(Value::Object(dto)))
}

fn record_evidence(connection: &Connection, memory_id: &str) -> PluginResult<Vec<Value>> {
  let mut statement = connection
    .prepare(
      "select * from project_memory_evidence where memory_id = ?
       order by rowid desc limit ?",
    )
    .map_err(db_error)?;
  let rows = statement
    .query_map(params![memory_id, EVIDENCE_DTO_LIMIT], evidence_dto)
    .map_err(db_error)?;
  let mut evidence = Vec::new();
  for row in rows {
    evidence.push(row.map_err(db_error)?.map_err(PluginError::execution)?);
  }
  evidence.reverse();
  Ok(evidence)
}

fn record_dto(connection: &Connection, row: RecordRow) -> PluginResult<Value> {
  let mut record = Map::new();
  record.insert("id".to_string(), Value::String(row.id.clone()));
  record.insert(
    "scope".to_string(),
    if row.scope == "global" {
      json!({ "kind": "global" })
    } else {
      json!({ "kind": "project", "workspaceId": row.workspace_id })
    },
  );
  for (key, value) in [
    ("category", row.category),
    ("title", row.title),
    ("claim", row.claim),
    ("status", row.status),
    ("verification", row.verification),
    ("createdAt", row.created_at),
    ("updatedAt", row.updated_at),
  ] {
    record.insert(key.to_string(), Value::String(value));
  }
  for (key, value) in [("lastVerifiedAt", row.last_verified_at), ("supersedesId", row.supersedes_id)] {
    if let Some(value) = truthy(value) {
      record.insert(key.to_string(), Value::String(value));
    }
  }
  record.insert("evidence".to_string(), Value::Array(record_evidence(connection, &row.id)?));
  Ok(Value::Object(record))
}

struct RecordRow {
  id: String,
  scope: String,
  workspace_id: Option<String>,
  category: String,
  title: String,
  claim: String,
  status: String,
  verification: String,
  created_at: String,
  updated_at: String,
  last_verified_at: Option<String>,
  supersedes_id: Option<String>,
}

fn record_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<RecordRow> {
  Ok(RecordRow {
    id: row.get("id")?,
    scope: row.get("scope")?,
    workspace_id: row.get("workspace_id")?,
    category: row.get("category")?,
    title: row.get("title")?,
    claim: row.get("claim")?,
    status: row.get("status")?,
    verification: row.get("verification")?,
    created_at: row.get("created_at")?,
    updated_at: row.get("updated_at")?,
    last_verified_at: row.get("last_verified_at")?,
    supersedes_id: row.get("supersedes_id")?,
  })
}

fn setting_enabled(connection: &Connection, workspace_id: Option<&str>) -> PluginResult<bool> {
  let scope = if workspace_id.is_some() { "project" } else { "global" };
  let enabled: Option<i64> = connection
    .query_row(
      "select enabled from project_memory_settings where scope = ? and workspace_id is ?",
      params![scope, workspace_id],
      |row| row.get(0),
    )
    .optional()
    .map_err(db_error)?;
  Ok(enabled.is_none_or(|enabled| enabled == 1))
}

fn snapshot_in(connection: &Connection, workspace_id: Option<&str>) -> PluginResult<Value> {
  let workspace_id = workspace_id.filter(|id| !id.is_empty());
  let (sql, params) = match workspace_id {
    Some(id) => (
      "select * from project_memory_records where scope = 'global' or (scope = 'project' and workspace_id = ?) order by created_at desc",
      vec![id],
    ),
    None => ("select * from project_memory_records where scope = 'global' order by created_at desc", Vec::new()),
  };
  let mut statement = connection.prepare(sql).map_err(db_error)?;
  let rows = statement
    .query_map(rusqlite::params_from_iter(params), record_row)
    .map_err(db_error)?
    .collect::<rusqlite::Result<Vec<_>>>()
    .map_err(db_error)?;
  let memories = rows
    .into_iter()
    .map(|row| record_dto(connection, row))
    .collect::<PluginResult<Vec<_>>>()?;
  Ok(json!({
    "globalEnabled": setting_enabled(connection, None)?,
    "projectEnabled": match workspace_id {
      Some(id) => setting_enabled(connection, Some(id))?,
      None => true,
    },
    "memories": memories,
  }))
}

/* ── Status transitions (project-memory-service transition / addEvent) ── */

fn transition(
  connection: &Connection,
  memory_id: &str,
  to: &str,
  reason: &str,
  allowed_from: &[&str],
  verified: bool,
) -> PluginResult<bool> {
  let Some(from) = connection
    .query_row("select status from project_memory_records where id = ?", [memory_id], |row| {
      row.get::<_, String>(0)
    })
    .optional()
    .map_err(db_error)?
  else {
    return Ok(false);
  };
  if !allowed_from.contains(&from.as_str()) {
    return Err(PluginError::execution(format!("Illegal project memory transition: {from} → {to}")));
  }
  let now = now_timestamp(connection)?;
  if verified {
    connection.execute(
      "update project_memory_records set status = ?, verification = 'parent_verified', updated_at = ?, last_verified_at = ? where id = ?",
      params![to, now, now, memory_id],
    )
  } else {
    connection.execute(
      "update project_memory_records set status = ?, updated_at = ? where id = ?",
      params![to, now, memory_id],
    )
  }
  .map_err(db_error)?;
  connection
    .execute(
      "insert or ignore into project_memory_events
       (id, memory_id, from_status, to_status, actor, reason, idempotency_key, created_at) values (?, ?, ?, ?, 'user', ?, null, ?)",
      params![super::uuid::random_uuid(), memory_id, from, to, reason, now_timestamp(connection)?],
    )
    .map_err(db_error)?;
  Ok(true)
}

fn memory_workspace(connection: &Connection, memory_id: &str) -> PluginResult<Option<Option<String>>> {
  connection
    .query_row("select workspace_id from project_memory_records where id = ?", [memory_id], |row| {
      row.get::<_, Option<String>>(0)
    })
    .optional()
    .map_err(db_error)
}

fn in_transaction(connection: &Connection, apply: impl FnOnce() -> PluginResult<()>) -> PluginResult<()> {
  let transaction = crate::plugins::sqlite::immediate_transaction(connection).map_err(db_error)?;
  apply()?;
  transaction.commit().map_err(db_error)
}

fn verify_memory(connection: &Connection, memory_id: &str) -> PluginResult<Value> {
  let Some(workspace_id) = memory_workspace(connection, memory_id)? else {
    return snapshot_in(connection, None);
  };
  in_transaction(connection, || {
    let (status, supersedes_id) = connection
      .query_row(
        "select status, supersedes_id from project_memory_records where id = ?",
        [memory_id],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)),
      )
      .map_err(db_error)?;
    if !VERIFIABLE_STATUSES.contains(&status.as_str()) {
      return Err(PluginError::execution(format!("Illegal project memory transition: {status} → active")));
    }
    if let Some(supersedes_id) = truthy(supersedes_id) {
      transition(connection, &supersedes_id, "superseded", &format!("Superseded by {memory_id}"), &LIVE_STATUSES, false)?;
    }
    transition(connection, memory_id, "active", "Explicitly verified", &VERIFIABLE_STATUSES, true)?;
    Ok(())
  })?;
  snapshot_in(connection, workspace_id.as_deref())
}

fn mark_memory_obsolete(connection: &Connection, memory_id: &str) -> PluginResult<Value> {
  let Some(workspace_id) = memory_workspace(connection, memory_id)? else {
    return snapshot_in(connection, None);
  };
  in_transaction(connection, || {
    transition(connection, memory_id, "obsolete", "Marked obsolete", &LIVE_STATUSES, false).map(|_| ())
  })?;
  snapshot_in(connection, workspace_id.as_deref())
}

fn delete_memory(connection: &Connection, memory_id: &str) -> PluginResult<Value> {
  let workspace_id = memory_workspace(connection, memory_id)?.flatten();
  in_transaction(connection, || {
    connection
      .execute("delete from project_memory_records where id = ?", [memory_id])
      .map(|_| ())
      .map_err(db_error)
  })?;
  snapshot_in(connection, workspace_id.as_deref())
}

fn set_enabled(connection: &Connection, workspace_id: Option<&str>, enabled: bool) -> PluginResult<Value> {
  let scope = if workspace_id.is_some() { "project" } else { "global" };
  let existing = connection
    .query_row(
      "select 1 as found from project_memory_settings where scope = ? and workspace_id is ?",
      params![scope, workspace_id],
      |_| Ok(()),
    )
    .optional()
    .map_err(db_error)?;
  let now = now_timestamp(connection)?;
  if existing.is_some() {
    connection.execute(
      "update project_memory_settings set enabled = ?, updated_at = ? where scope = ? and workspace_id is ?",
      params![enabled, now, scope, workspace_id],
    )
  } else {
    connection.execute(
      "insert into project_memory_settings(scope, workspace_id, enabled, updated_at) values (?, ?, ?, ?)",
      params![scope, workspace_id, enabled, now],
    )
  }
  .map_err(db_error)?;
  snapshot_in(connection, workspace_id)
}

/* ── IPC guards (project-memory-ipc.ts) ── */

fn require_workspace(connection: &Connection, workspace_id: &str) -> PluginResult<()> {
  match get_workspace_in(connection, workspace_id)? {
    Some(_) => Ok(()),
    None => Err(PluginError::execution("Workspace not found.")),
  }
}

fn require_current_project(
  connection: &Connection,
  selected: Option<&str>,
  workspace_id: &str,
) -> PluginResult<()> {
  if workspace_id == CHATS_WORKSPACE_ID {
    return Err(PluginError::execution(OUTSIDE_SCOPE));
  }
  require_workspace(connection, workspace_id)?;
  if selected != Some(workspace_id) {
    return Err(PluginError::execution(OUTSIDE_SCOPE));
  }
  Ok(())
}

fn require_memory(connection: &Connection, selected: Option<&str>, memory_id: &str) -> PluginResult<()> {
  let scope = connection
    .query_row(
      "select scope, workspace_id from project_memory_records where id = ?",
      [memory_id],
      |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)),
    )
    .optional()
    .map_err(db_error)?;
  match scope {
    Some((scope, _)) if scope == "global" => Ok(()),
    Some((_, workspace_id)) => match truthy(workspace_id) {
      Some(workspace_id) => require_current_project(connection, selected, &workspace_id),
      None => Err(PluginError::execution("Project memory not found.")),
    },
    None => Err(PluginError::execution("Project memory not found.")),
  }
}

/// `context` is the command envelope `{ windowLabel, input? }`.
fn execute_in(
  connection: &Connection,
  selections: &WorkspaceSelections,
  action: Action,
  context: &Value,
) -> PluginResult<Value> {
  let window_label = context
    .get("windowLabel")
    .and_then(Value::as_str)
    .ok_or_else(|| PluginError::execution(format!("{} requires a calling window", action.channel())))?;
  let selected = selections.get(window_label);
  let selected = selected.as_deref();
  let input = context.get("input");
  match action {
    Action::Snapshot => {
      let workspace_id = parse_optional_workspace_id(input).map_err(|issues| invalid_payload(action, issues))?;
      let inbox = workspace_id.as_deref() == Some(CHATS_WORKSPACE_ID);
      if let Some(id) = workspace_id.as_deref().filter(|_| !inbox) {
        require_workspace(connection, id)?;
        if selected != Some(id) {
          return Err(PluginError::execution("Workspace is outside the current selection."));
        }
      }
      let mut snapshot = snapshot_in(connection, workspace_id.as_deref())?;
      if inbox {
        snapshot["projectEnabled"] = Value::Bool(false);
        if let Some(Value::Array(memories)) = snapshot.get_mut("memories") {
          memories.retain(|memory| memory["scope"]["kind"] == "global");
        }
      }
      Ok(snapshot)
    }
    Action::SetEnabled => {
      let (workspace_id, enabled) = parse_set_enabled(input).map_err(|issues| invalid_payload(action, issues))?;
      if let Some(id) = workspace_id.as_deref() {
        if id == CHATS_WORKSPACE_ID {
          return Err(PluginError::execution("Project memory is unavailable for the Chats inbox."));
        }
        require_current_project(connection, selected, id)?;
      }
      set_enabled(connection, workspace_id.as_deref(), enabled)
    }
    Action::Verify | Action::MarkObsolete | Action::Delete => {
      let memory_id = parse_memory_id(input).map_err(|issues| invalid_payload(action, issues))?;
      require_memory(connection, selected, &memory_id)?;
      match action {
        Action::Verify => verify_memory(connection, &memory_id),
        Action::MarkObsolete => mark_memory_obsolete(connection, &memory_id),
        _ => delete_memory(connection, &memory_id),
      }
    }
  }
}

struct ProjectMemoryCapability {
  action: Action,
}

impl CapabilityImplementation for ProjectMemoryCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      let connection = crate::plugins::sqlite::connect()?;
      ensure_schema(&connection)?;
      execute_in(&connection, workspace_selections(), self.action, &context)
    })
  }
}

pub struct ProjectMemoryPlugin;

impl ModusPlugin for ProjectMemoryPlugin {
  fn manifest(&self) -> PluginManifest {
    PluginManifest {
      id: PROJECT_MEMORY_PLUGIN_ID.to_string(),
      name: "Modus Project Memory".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Project memory snapshot, enablement, and review actions scoped to the window's workspace".to_string(),
      trust_level: TrustLevel::Core,
      provides: CAPABILITIES
        .iter()
        .map(|(capability, _)| modus_plugin_core::CapabilityProvision {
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
      .map(|(capability, action)| PluginCapabilityProvider {
        capability_id: (*capability).to_string(),
        capability_api_version: "1.0.0".to_string(),
        implementation: Arc::new(ProjectMemoryCapability { action: *action }),
      })
      .collect()
  }
}

#[cfg(test)]
#[path = "project_memory_tests.rs"]
mod tests;
