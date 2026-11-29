use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::path::Path;
use std::sync::Arc;

pub const WORKSPACES_PLUGIN_ID: &str = "@modus/workspaces";
pub const CAPABILITY_LIST: &str = "workspaces.list";
pub const CAPABILITY_ENSURE_CHATS: &str = "workspaces.ensure-chats";
pub const CAPABILITY_PIN: &str = "workspaces.pin";
pub const CAPABILITY_RENAME: &str = "workspaces.rename";
pub const CAPABILITY_REVEAL: &str = "workspaces.reveal";
pub const CAPABILITY_OPEN: &str = "workspaces.open";

const CAPABILITIES: [&str; 6] = [
  CAPABILITY_LIST,
  CAPABILITY_ENSURE_CHATS,
  CAPABILITY_PIN,
  CAPABILITY_RENAME,
  CAPABILITY_REVEAL,
  CAPABILITY_OPEN,
];
const CHATS_WORKSPACE_ID: &str = "modus-inbox-chats";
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

fn get_workspace_in(connection: &rusqlite::Connection, id: &str) -> PluginResult<Option<Value>> {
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
    "Abrir workspace do Modus"
  } else {
    "Open Modus Workspace"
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
      description: "Workspace recents, pinning, renaming, inbox setup, open, and reveal actions".to_string(),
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
