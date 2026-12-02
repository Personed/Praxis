use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::path::Path;
use std::sync::Arc;

use super::agent_event_page::{js_trim, js_type_name, unrecognized_keys_issue};
use super::workspace_selection::{WorkspaceSelections, workspace_selections};

pub const WORKSPACES_PLUGIN_ID: &str = "@modus/workspaces";
pub const CAPABILITY_LIST: &str = "workspaces.list";
pub const CAPABILITY_ENSURE_CHATS: &str = "workspaces.ensure-chats";
pub const CAPABILITY_PIN: &str = "workspaces.pin";
pub const CAPABILITY_RENAME: &str = "workspaces.rename";
pub const CAPABILITY_REVEAL: &str = "workspaces.reveal";
pub const CAPABILITY_OPEN: &str = "workspaces.open";
pub const CAPABILITY_SELECT: &str = "workspaces.select";

const CAPABILITIES: [&str; 7] = [
  CAPABILITY_LIST,
  CAPABILITY_ENSURE_CHATS,
  CAPABILITY_PIN,
  CAPABILITY_RENAME,
  CAPABILITY_REVEAL,
  CAPABILITY_OPEN,
  CAPABILITY_SELECT,
];
pub(crate) const CHATS_WORKSPACE_ID: &str = "modus-inbox-chats";
const SELECT_COLUMNS: &str = "id, root_path, display_name, is_git_repository, last_opened_at, pinned";

fn invalid(channel: &str) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for {channel}: expected object"))
}

fn now(connection: &rusqlite::Connection) -> PluginResult<String> {
  connection
    .query_row("select strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| row.get(0))
    .map_err(|error| PluginError::execution(format!("could not timestamp workspace store: {error}")))
}

pub(crate) fn ensure_schema(connection: &rusqlite::Connection) -> PluginResult<()> {
  connection
    .execute_batch(
      "create table if not exists workspaces (
         id text primary key,
         root_path text not null unique,
         display_name text not null,
         is_git_repository integer not null default 0,
         last_opened_at text not null,
         created_at text not null,
         pinned integer not null default 0,
         pinned_at text
       )",
    )
    .map_err(|error| PluginError::execution(format!("could not initialize workspace store: {error}")))?;
  for (column, definition) in [("pinned", "integer not null default 0"), ("pinned_at", "text")] {
    let exists = connection
      .prepare("pragma table_info(workspaces)")
      .and_then(|mut statement| {
        statement.query_map([], |row| row.get::<_, String>(1))?.collect::<Result<Vec<_>, _>>()
      })
      .map_err(|error| PluginError::execution(format!("could not inspect workspace store: {error}")))?
      .iter()
      .any(|name| name == column);
    if !exists {
      connection
        .execute_batch(&format!("alter table workspaces add column {column} {definition}"))
        .map_err(|error| PluginError::execution(format!("could not migrate workspace store: {error}")))?;
    }
  }
  Ok(())
}

pub(crate) fn upsert_workspace_in(
  connection: &rusqlite::Connection,
  root_path: &str,
  is_git_repository: bool,
) -> PluginResult<Value> {
  ensure_schema(connection)?;
  let timestamp = now(connection)?;
  let display_name = Path::new(root_path)
    .file_name()
    .map(|name| name.to_string_lossy().to_string())
    .filter(|name| !name.is_empty())
    .unwrap_or_else(|| root_path.to_string());
  connection
    .execute(
      "insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at)
       values (?1, ?2, ?3, ?4, ?5, ?5)
       on conflict(root_path) do update set
         is_git_repository = excluded.is_git_repository,
         last_opened_at = excluded.last_opened_at",
      rusqlite::params![crate::plugins::uuid::random_uuid(), root_path, display_name, if is_git_repository { 1 } else { 0 }, timestamp],
    )
    .map_err(|error| PluginError::execution(format!("could not update workspace store: {error}")))?;
  let mut statement = connection
    .prepare(&format!("select {SELECT_COLUMNS} from workspaces where root_path = ?1"))
    .map_err(|error| PluginError::execution(format!("could not read workspace store: {error}")))?;
  statement
    .query_row([root_path], row_value)
    .map_err(|error| PluginError::execution(format!("could not read workspace store: {error}")))
}

pub(crate) fn upsert_workspace(root_path: &str, is_git_repository: bool) -> PluginResult<Value> {
  upsert_workspace_in(&crate::plugins::sqlite::connect()?, root_path, is_git_repository)
}

fn row_value(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
  let id: String = row.get(0)?;
  let inbox = id == CHATS_WORKSPACE_ID;
  let mut value = serde_json::json!({
    "id": id,
    "rootPath": row.get::<_, String>(1)?,
    "displayName": row.get::<_, String>(2)?,
    "isGitRepository": row.get::<_, i64>(3)? == 1,
    "lastOpenedAt": row.get::<_, String>(4)?,
    "pinned": row.get::<_, i64>(5)? == 1,
  });
  if inbox {
    value["inbox"] = Value::Bool(true);
  }
  Ok(value)
}

pub(crate) fn get_workspace_in(connection: &rusqlite::Connection, id: &str) -> PluginResult<Option<Value>> {
  ensure_schema(connection)?;
  let mut statement = connection
    .prepare(&format!("select {SELECT_COLUMNS} from workspaces where id = ?1"))
    .map_err(|error| PluginError::execution(format!("could not read workspace: {error}")))?;
  match statement.query_row([id], row_value) {
    Ok(value) => Ok(Some(value)),
    Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
    Err(error) => Err(PluginError::execution(format!("could not read workspace: {error}"))),
  }
}

fn list_workspaces_in(connection: &rusqlite::Connection, projects_only: bool) -> PluginResult<Value> {
  ensure_schema(connection)?;
  let mut statement = connection
    .prepare(&format!(
      "select {SELECT_COLUMNS} from workspaces order by pinned desc, coalesce(pinned_at, last_opened_at) desc"
    ))
    .map_err(|error| PluginError::execution(format!("could not read workspaces: {error}")))?;
  let rows = statement
    .query_map([], row_value)
    .map_err(|error| PluginError::execution(format!("could not read workspaces: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| PluginError::execution(format!("could not read workspaces: {error}")))?;
  Ok(Value::Array(
    rows.into_iter().filter(|row| !projects_only || row.get("inbox").is_none()).collect(),
  ))
}

fn required_string<'a>(object: &'a serde_json::Map<String, Value>, key: &str, channel: &str) -> PluginResult<&'a str> {
  object
    .get(key)
    .and_then(Value::as_str)
    .map(str::trim)
    .filter(|value| !value.is_empty())
    .ok_or_else(|| invalid(channel))
}

fn object_input<'a>(input: &'a Value, channel: &str) -> PluginResult<&'a serde_json::Map<String, Value>> {
  input.as_object().ok_or_else(|| invalid(channel))
}

/* ── workspace:select (mirrors workspaceSelectSchema + project-memory-ipc) ── */

const SELECT_CHANNEL: &str = "workspace:select";

/// JS `value.length < 1` for the value Zod's `.min(1)` check inspects after a
/// failed string check (it still runs on any non-nullish value with a length).
pub(crate) fn zod_too_small_after_type_error(value: &Value) -> Option<&'static str> {
  match value {
    Value::Array(items) if items.is_empty() => Some("Too small: expected array to have >=1 items"),
    Value::Object(object) => {
      let below_one = match object.get("length")? {
        Value::Null => true,
        Value::Bool(flag) => !flag,
        Value::Number(number) => number.as_f64().is_some_and(|length| length < 1.0),
        Value::String(text) => {
          let text = js_trim(text);
          text.is_empty() || text.parse::<f64>().is_ok_and(|length| length < 1.0)
        }
        Value::Array(items) => items.is_empty(),
        Value::Object(_) => false,
      };
      below_one.then_some("Too small: expected unknown to be >=1")
    }
    _ => None,
  }
}

/// `{ workspaceId?: string (trimmed, non-empty) }`, strict. `Ok(None)` when omitted.
pub(crate) fn parse_optional_workspace_id(input: Option<&Value>) -> Result<Option<String>, Vec<String>> {
  let object = match input {
    Some(Value::Object(object)) => object,
    Some(other) => return Err(vec![format!("Invalid input: expected object, received {}", js_type_name(other))]),
    None => return Err(vec!["Invalid input: expected object, received undefined".to_string()]),
  };
  let mut issues = Vec::new();
  let mut workspace_id = None;
  match object.get("workspaceId") {
    None => {}
    Some(Value::String(text)) => {
      let trimmed = js_trim(text);
      if trimmed.is_empty() {
        issues.push("Too small: expected string to have >=1 characters".to_string());
      } else {
        workspace_id = Some(trimmed.to_string());
      }
    }
    Some(other) => {
      issues.push(format!("Invalid input: expected string, received {}", js_type_name(other)));
      issues.extend(zod_too_small_after_type_error(other).map(str::to_string));
    }
  }
  let unknown = object.keys().filter(|key| key.as_str() != "workspaceId").collect::<Vec<_>>();
  if !unknown.is_empty() {
    issues.push(unrecognized_keys_issue(&unknown));
  }
  if issues.is_empty() { Ok(workspace_id) } else { Err(issues) }
}

/// `context` is the command envelope `{ windowLabel, input? }`; `input` is the
/// renderer's payload, absent when it was `undefined`.
fn select_workspace_in(
  connection: &rusqlite::Connection,
  selections: &WorkspaceSelections,
  context: &Value,
) -> PluginResult<Value> {
  let window_label = context
    .get("windowLabel")
    .and_then(Value::as_str)
    .ok_or_else(|| PluginError::execution("workspace:select requires a calling window"))?;
  let requested = parse_optional_workspace_id(context.get("input")).map_err(|issues| {
    PluginError::execution(format!("Invalid IPC payload for {SELECT_CHANNEL}: {}", issues.join(", ")))
  })?;
  let workspace_id = requested.filter(|id| id != CHATS_WORKSPACE_ID);
  if let Some(id) = &workspace_id
    && get_workspace_in(connection, id)?.is_none()
  {
    return Err(PluginError::execution("Workspace not found."));
  }
  selections.set(window_label, workspace_id);
  Ok(Value::Null)
}

fn select_workspace(context: &Value) -> PluginResult<Value> {
  select_workspace_in(&crate::plugins::sqlite::connect()?, workspace_selections(), context)
}

fn list_projects(_input: &Value) -> PluginResult<Value> {
  list_workspaces_in(&crate::plugins::sqlite::connect()?, true)
}

fn pin_project_in(connection: &rusqlite::Connection, id: &str, pinned: bool) -> PluginResult<Value> {
  ensure_schema(connection)?;
  if pinned {
    connection
      .execute(
        "update workspaces set pinned = 1, pinned_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?1",
        [id],
      )
      .map_err(|error| PluginError::execution(format!("could not update workspace: {error}")))?;
  } else {
    connection
      .execute("update workspaces set pinned = 0, pinned_at = null where id = ?1", [id])
      .map_err(|error| PluginError::execution(format!("could not update workspace: {error}")))?;
  }
  list_workspaces_in(connection, true)
}

fn pin_project(input: &Value) -> PluginResult<Value> {
  let object = object_input(input, "workspace:pin")?;
  let id = required_string(object, "id", "workspace:pin")?;
  let pinned = object.get("pinned").and_then(Value::as_bool).ok_or_else(|| invalid("workspace:pin"))?;
  pin_project_in(&crate::plugins::sqlite::connect()?, id, pinned)
}

fn rename_project_in(connection: &rusqlite::Connection, id: &str, display_name: &str) -> PluginResult<Value> {
  ensure_schema(connection)?;
  connection
    .execute("update workspaces set display_name = ?1 where id = ?2", [display_name, id])
    .map_err(|error| PluginError::execution(format!("could not rename workspace: {error}")))?;
  list_workspaces_in(connection, true)
}

fn rename_project(input: &Value) -> PluginResult<Value> {
  let object = object_input(input, "workspace:rename")?;
  let id = required_string(object, "id", "workspace:rename")?;
  let display_name = required_string(object, "displayName", "workspace:rename")?;
  if display_name.encode_utf16().count() > 120 {
    return Err(invalid("workspace:rename"));
  }
  rename_project_in(&crate::plugins::sqlite::connect()?, id, display_name)
}

fn ensure_chats_in(connection: &rusqlite::Connection, user_data: &Path) -> PluginResult<Value> {
  ensure_schema(connection)?;
  if let Some(existing) = get_workspace_in(connection, CHATS_WORKSPACE_ID)? {
    return Ok(existing);
  }
  let root = user_data.join("inbox-chats");
  std::fs::create_dir_all(&root)
    .map_err(|error| PluginError::execution(format!("could not create inbox workspace: {error}")))?;
  let root_path = root.to_string_lossy().to_string();
  let timestamp = now(connection)?;
  connection
    .execute(
      "insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at)
       values (?1, ?2, 'Chats', 0, ?3, ?3)
       on conflict(id) do update set last_opened_at = excluded.last_opened_at",
      rusqlite::params![CHATS_WORKSPACE_ID, root_path, timestamp],
    )
    .map_err(|error| PluginError::execution(format!("could not update inbox workspace: {error}")))?;
  get_workspace_in(connection, CHATS_WORKSPACE_ID)?
    .ok_or_else(|| PluginError::execution("could not read inbox workspace"))
}

pub(crate) fn ensure_chats_workspace_in(connection: &rusqlite::Connection) -> PluginResult<Value> {
  ensure_chats_in(connection, &crate::plugins::ui_language::user_data_dir())
}

fn ensure_chats(_input: &Value) -> PluginResult<Value> {
  ensure_chats_workspace_in(&crate::plugins::sqlite::connect()?)
}

fn reveal_project(input: &Value) -> PluginResult<Value> {
  let object = object_input(input, "workspace:reveal")?;
  let id = required_string(object, "id", "workspace:reveal")?;
  let connection = crate::plugins::sqlite::connect()?;
  ensure_schema(&connection)?;
  let root = match connection.query_row("select root_path from workspaces where id = ?1", [id], |row| row.get::<_, String>(0)) {
    Ok(root) => Some(root),
    Err(rusqlite::Error::QueryReturnedNoRows) => None,
    Err(error) => return Err(PluginError::execution(format!("could not read workspace: {error}"))),
  };
  if let Some(root) = root {
    crate::plugins::file_open::open_path(Path::new(&root))?;
  }
  Ok(Value::Null)
}

fn open_workspace_title() -> &'static str {
  if crate::plugins::ui_language::current_language() == "pt-BR" {
    "Abrir workspace do Praxis"
  } else {
    "Open Praxis Workspace"
  }
}

fn open_workspace_in(connection: &rusqlite::Connection, root_path: &Path) -> PluginResult<Value> {
  let root = root_path.to_string_lossy().to_string();
  let is_repository = root_path.exists()
    && crate::plugins::git::run_git_safe(root_path, &["rev-parse", "--is-inside-work-tree"]) == "true";
  upsert_workspace_in(connection, &root, is_repository)
}

fn open_workspace(_input: &Value) -> PluginResult<Value> {
  let Some(path) = rfd::FileDialog::new().set_title(open_workspace_title()).pick_folder() else {
    return Ok(Value::Null);
  };
  open_workspace_in(&crate::plugins::sqlite::connect()?, &path)
}

#[derive(Clone, Copy)]
enum WorkspaceCapabilityKind {
  List,
  EnsureChats,
  Pin,
  Rename,
  Reveal,
  Open,
  Select,
}

struct WorkspaceCapability {
  kind: WorkspaceCapabilityKind,
}

impl CapabilityImplementation for WorkspaceCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      match self.kind {
        WorkspaceCapabilityKind::List => list_projects(&context),
        WorkspaceCapabilityKind::EnsureChats => ensure_chats(&context),
        WorkspaceCapabilityKind::Pin => pin_project(&context),
        WorkspaceCapabilityKind::Rename => rename_project(&context),
        WorkspaceCapabilityKind::Reveal => reveal_project(&context),
        WorkspaceCapabilityKind::Open => open_workspace(&context),
        WorkspaceCapabilityKind::Select => select_workspace(&context),
      }
    })
  }
}

pub struct WorkspacesPlugin;

impl ModusPlugin for WorkspacesPlugin {
  fn manifest(&self) -> PluginManifest {
    PluginManifest {
      id: WORKSPACES_PLUGIN_ID.to_string(),
      name: "Modus Workspaces".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Workspace recents, pinning, renaming, inbox setup, open, reveal, and per-window selection actions".to_string(),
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
          CAPABILITY_LIST => WorkspaceCapabilityKind::List,
          CAPABILITY_ENSURE_CHATS => WorkspaceCapabilityKind::EnsureChats,
          CAPABILITY_PIN => WorkspaceCapabilityKind::Pin,
          CAPABILITY_RENAME => WorkspaceCapabilityKind::Rename,
          CAPABILITY_REVEAL => WorkspaceCapabilityKind::Reveal,
          CAPABILITY_SELECT => WorkspaceCapabilityKind::Select,
          _ => WorkspaceCapabilityKind::Open,
        };
        PluginCapabilityProvider {
          capability_id: (*capability).to_string(),
          capability_api_version: "1.0.0".to_string(),
          implementation: Arc::new(WorkspaceCapability { kind }),
        }
      })
      .collect()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn select(connection: &rusqlite::Connection, selections: &WorkspaceSelections, input: Option<Value>) -> Result<Value, String> {
    let mut context = serde_json::json!({ "windowLabel": "main" });
    if let Some(input) = input {
      context["input"] = input;
    }
    select_workspace_in(connection, selections, &context).map_err(|error| error.to_string())
  }

  #[test]
  fn select_validates_like_the_workspace_select_zod_schema() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    let selections = WorkspaceSelections::default();
    let prefix = "Invalid IPC payload for workspace:select: ";
    let cases: Vec<(Option<Value>, &str)> = vec![
      (None, "Invalid input: expected object, received undefined"),
      (Some(Value::Null), "Invalid input: expected object, received null"),
      (Some(serde_json::json!(1)), "Invalid input: expected object, received number"),
      (Some(serde_json::json!("x")), "Invalid input: expected object, received string"),
      (Some(serde_json::json!([])), "Invalid input: expected object, received array"),
      (Some(serde_json::json!({ "workspaceId": null })), "Invalid input: expected string, received null"),
      (Some(serde_json::json!({ "workspaceId": "" })), "Too small: expected string to have >=1 characters"),
      (Some(serde_json::json!({ "workspaceId": " \u{a0}\t\u{feff}" })), "Too small: expected string to have >=1 characters"),
      (Some(serde_json::json!({ "workspaceId": 5 })), "Invalid input: expected string, received number"),
      (Some(serde_json::json!({ "workspaceId": true })), "Invalid input: expected string, received boolean"),
      (Some(serde_json::json!({ "workspaceId": ["a"] })), "Invalid input: expected string, received array"),
      (
        Some(serde_json::json!({ "workspaceId": [] })),
        "Invalid input: expected string, received array, Too small: expected array to have >=1 items",
      ),
      (
        Some(serde_json::json!({ "workspaceId": { "length": 0 } })),
        "Invalid input: expected string, received object, Too small: expected unknown to be >=1",
      ),
      (Some(serde_json::json!({ "workspaceId": {} })), "Invalid input: expected string, received object"),
      (Some(serde_json::json!({ "extra": 1 })), "Unrecognized key: \"extra\""),
      (Some(serde_json::json!({ "workspaceId": "w", "a": 1, "b": 2 })), "Unrecognized keys: \"a\", \"b\""),
      (
        Some(serde_json::json!({ "workspaceId": "", "extra": 1 })),
        "Too small: expected string to have >=1 characters, Unrecognized key: \"extra\"",
      ),
    ];
    for (input, issues) in cases {
      assert_eq!(select(&connection, &selections, input.clone()), Err(format!("{prefix}{issues}")), "{input:?}");
    }
    assert_eq!(selections.get("main"), None);
  }

  #[test]
  fn select_sets_trimmed_existing_workspace_and_clears_for_inbox_or_omitted_id() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    let selections = WorkspaceSelections::default();
    let workspace = upsert_workspace_in(&connection, "/tmp/select-repo", true).unwrap();
    let id = workspace["id"].as_str().unwrap().to_string();

    assert_eq!(select(&connection, &selections, Some(serde_json::json!({ "workspaceId": format!(" {id}\u{feff}") }))), Ok(Value::Null));
    assert_eq!(selections.get("main"), Some(id.clone()));
    assert_eq!(selections.get("other"), None);

    assert_eq!(
      select(&connection, &selections, Some(serde_json::json!({ "workspaceId": "missing" }))),
      Err("Workspace not found.".to_string())
    );
    assert_eq!(selections.get("main"), Some(id.clone()), "a failed select keeps the previous selection");

    assert_eq!(select(&connection, &selections, Some(serde_json::json!({ "workspaceId": CHATS_WORKSPACE_ID }))), Ok(Value::Null));
    assert_eq!(selections.get("main"), None);

    selections.set("main", Some(id));
    assert_eq!(select(&connection, &selections, Some(serde_json::json!({}))), Ok(Value::Null));
    assert_eq!(selections.get("main"), None);
  }

  #[test]
  fn select_requires_the_command_window_envelope() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    let error = select_workspace_in(&connection, &WorkspaceSelections::default(), &serde_json::json!({ "input": {} }))
      .unwrap_err()
      .to_string();
    assert_eq!(error, "workspace:select requires a calling window");
  }

  #[test]
  fn upserts_workspace_recents_without_renaming_existing_rows() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    upsert_workspace_in(&connection, "/tmp/repo", false).unwrap();
    connection
      .execute("update workspaces set display_name = 'Custom' where root_path = '/tmp/repo'", [])
      .unwrap();
    upsert_workspace_in(&connection, "/tmp/repo", true).unwrap();
    let row: (String, i64) = connection
      .query_row(
        "select display_name, is_git_repository from workspaces where root_path = '/tmp/repo'",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
      )
      .unwrap();
    assert_eq!(row, ("Custom".to_string(), 1));
  }

  #[test]
  fn ensure_chats_is_idempotent_without_refreshing_existing_rows() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    let root = std::env::temp_dir().join(format!("modus-workspaces-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let first = ensure_chats_in(&connection, &root).unwrap();
    assert_eq!(first["inbox"], true);
    assert!(root.join("inbox-chats").is_dir());
    connection
      .execute(
        "update workspaces set last_opened_at = '2026-01-01T00:00:00.000Z' where id = ?1",
        [CHATS_WORKSPACE_ID],
      )
      .unwrap();
    let second = ensure_chats_in(&connection, &root).unwrap();
    assert_eq!(second["lastOpenedAt"], "2026-01-01T00:00:00.000Z");
    let _ = std::fs::remove_dir_all(root);
  }

  #[test]
  fn pins_renames_and_lists_projects_in_order() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    ensure_schema(&connection).unwrap();
    for (id, path) in [("a", "/tmp/a"), ("b", "/tmp/b")] {
      connection
        .execute(
          "insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at)
           values (?1, ?2, ?1, 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
          [id, path],
        )
        .unwrap();
    }
    // Exercise the SQL shapes without touching the user database.
    {
      let connection = &connection;
      pin_project_in(connection, "b", true).unwrap();
      rename_project_in(connection, "a", "Renamed").unwrap();
      let rows = list_workspaces_in(&connection, true).unwrap();
      let rows = rows.as_array().unwrap();
      assert_eq!(rows[0]["id"], "b");
      assert_eq!(rows[1]["displayName"], "Renamed");
      assert!(rows.iter().all(|row| row.get("inbox").is_none()));
    }
  }

  #[test]
  fn open_workspace_path_upserts_and_returns_workspace_info() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    let root = std::env::temp_dir().join(format!("modus-open-workspace-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();

    let opened = open_workspace_in(&connection, &root).unwrap();
    assert_eq!(opened["rootPath"], root.to_string_lossy().to_string());
    assert_eq!(opened["displayName"], root.file_name().unwrap().to_string_lossy().to_string());
    assert_eq!(opened["isGitRepository"], false);
    assert_eq!(opened["pinned"], false);
    assert!(opened["id"].as_str().is_some_and(|id| !id.is_empty()));

    connection
      .execute("update workspaces set display_name = 'Custom', pinned = 1 where root_path = ?1", [root.to_string_lossy().to_string()])
      .unwrap();
    let reopened = open_workspace_in(&connection, &root).unwrap();
    assert_eq!(reopened["id"], opened["id"]);
    assert_eq!(reopened["displayName"], "Custom");
    assert_eq!(reopened["pinned"], true);

    let _ = std::fs::remove_dir_all(&root);
  }
}
