use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::sync::Arc;

pub const BROWSER_RECENTS_PLUGIN_ID: &str = "@modus/browser-recents";
pub const CAPABILITY_LIST: &str = "browser-recents.list";
pub const CAPABILITY_DELETE: &str = "browser-recents.delete";

const CAPABILITIES: [&str; 2] = [CAPABILITY_LIST, CAPABILITY_DELETE];
const MAX_RECENTS_PER_WORKSPACE: usize = 100;

fn invalid(channel: &str) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for {channel}: expected object"))
}

fn connect() -> PluginResult<rusqlite::Connection> {
  let connection = crate::plugins::sqlite::connect()?;
  ensure_schema(&connection)?;
  Ok(connection)
}

fn ensure_schema(connection: &rusqlite::Connection) -> PluginResult<()> {
  crate::plugins::workspaces::ensure_schema(connection)?;
  connection
    .execute_batch(
      "create table if not exists browser_recents (
         id text primary key,
         workspace_id text not null references workspaces(id) on delete cascade,
         url_key text not null,
         url text not null,
         title text not null,
         favicon text,
         last_opened_at text not null,
         created_at text not null,
         unique(workspace_id, url_key)
       );
       create index if not exists idx_browser_recents_workspace_recent
         on browser_recents(workspace_id, last_opened_at desc);",
    )
    .map_err(|error| PluginError::execution(format!("could not initialize browser recents: {error}")))?;
  Ok(())
}

fn required_string<'a>(object: &'a serde_json::Map<String, Value>, key: &str, channel: &str) -> PluginResult<&'a str> {
  object
    .get(key)
    .and_then(Value::as_str)
    .map(str::trim)
    .filter(|value| !value.is_empty())
    .ok_or_else(|| invalid(channel))
}

fn input_object<'a>(input: &'a Value, channel: &str) -> PluginResult<&'a serde_json::Map<String, Value>> {
  input.as_object().ok_or_else(|| invalid(channel))
}

fn list_recents_in(connection: &rusqlite::Connection, workspace_id: &str) -> PluginResult<Value> {
  ensure_schema(connection)?;
  let mut statement = connection
    .prepare(
      "select id, workspace_id, url, title, favicon, last_opened_at, created_at
       from browser_recents
       where workspace_id = ?1
       order by last_opened_at desc, rowid desc
       limit ?2",
    )
    .map_err(|error| PluginError::execution(format!("could not read browser recents: {error}")))?;
  let rows = statement
    .query_map(rusqlite::params![workspace_id, MAX_RECENTS_PER_WORKSPACE], |row| {
      let mut value = serde_json::json!({
        "id": row.get::<_, String>(0)?,
        "workspaceId": row.get::<_, String>(1)?,
        "url": row.get::<_, String>(2)?,
        "title": row.get::<_, String>(3)?,
        "lastOpenedAt": row.get::<_, String>(5)?,
        "createdAt": row.get::<_, String>(6)?,
      });
      if let Some(favicon) = row.get::<_, Option<String>>(4)? {
        value["favicon"] = Value::String(favicon);
      }
      Ok(value)
    })
    .map_err(|error| PluginError::execution(format!("could not read browser recents: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| PluginError::execution(format!("could not read browser recents: {error}")))?;
  Ok(Value::Array(rows))
}

fn list_recents(input: &Value) -> PluginResult<Value> {
  let workspace_id = required_string(input_object(input, "browser:list-recents")?, "workspaceId", "browser:list-recents")?;
  list_recents_in(&connect()?, workspace_id)
}

fn delete_recent_in(connection: &rusqlite::Connection, id: &str) -> PluginResult<Value> {
  ensure_schema(connection)?;
  connection
    .execute("delete from browser_recents where id = ?1", [id])
    .map_err(|error| PluginError::execution(format!("could not delete browser recent: {error}")))?;
  Ok(Value::Null)
}

fn delete_recent(input: &Value) -> PluginResult<Value> {
  let id = required_string(input_object(input, "browser:delete-recent")?, "id", "browser:delete-recent")?;
  delete_recent_in(&connect()?, id)
}

#[derive(Clone, Copy)]
enum BrowserRecentsCapabilityKind {
  List,
  Delete,
}

struct BrowserRecentsCapability {
  kind: BrowserRecentsCapabilityKind,
}

impl CapabilityImplementation for BrowserRecentsCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      match self.kind {
        BrowserRecentsCapabilityKind::List => list_recents(&context),
        BrowserRecentsCapabilityKind::Delete => delete_recent(&context),
      }
    })
  }
}

pub struct BrowserRecentsPlugin;

impl BrowserRecentsPlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: BROWSER_RECENTS_PLUGIN_ID.to_string(),
      name: "Modus Browser Recents".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Browser recent-history read and delete capabilities".to_string(),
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

impl ModusPlugin for BrowserRecentsPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| PluginCapabilityProvider {
        capability_id: (*capability).to_string(),
        capability_api_version: "1.0.0".to_string(),
        implementation: Arc::new(BrowserRecentsCapability {
          kind: match *capability {
            CAPABILITY_LIST => BrowserRecentsCapabilityKind::List,
            _ => BrowserRecentsCapabilityKind::Delete,
          },
        }),
      })
      .collect()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn insert_workspace(connection: &rusqlite::Connection, id: &str) {
    connection
      .execute(
        "insert or ignore into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at)
         values (?1, ?1, ?1, 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
        [id],
      )
      .unwrap();
  }

  fn insert(connection: &rusqlite::Connection, id: &str, workspace: &str, opened: &str, favicon: Option<&str>) {
    ensure_schema(connection).unwrap();
    insert_workspace(connection, workspace);
    connection
      .execute(
        "insert into browser_recents (id, workspace_id, url_key, url, title, favicon, last_opened_at, created_at)
         values (?1, ?2, ?1, 'https://example.com', ?1, ?3, ?4, ?4)",
        rusqlite::params![id, workspace, favicon, opened],
      )
      .unwrap();
  }

  #[test]
  fn lists_recents_in_browser_order_with_optional_favicon() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    insert(&connection, "older", "w", "2026-01-01T00:00:00.000Z", Some("icon"));
    insert(&connection, "newer", "w", "2026-01-02T00:00:00.000Z", None);
    insert(&connection, "other", "other-workspace", "2026-01-03T00:00:00.000Z", None);
    let rows = list_recents_in(&connection, "w").unwrap();
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["id"], "newer");
    assert!(rows[0].get("favicon").is_none());
    assert_eq!(rows[1]["favicon"], "icon");
  }

  #[test]
  fn delete_only_removes_the_requested_row() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    insert(&connection, "keep", "w", "2026-01-01T00:00:00.000Z", None);
    insert(&connection, "delete", "w", "2026-01-02T00:00:00.000Z", None);
    delete_recent_in(&connection, "delete").unwrap();
    let rows = list_recents_in(&connection, "w").unwrap();
    assert_eq!(rows.as_array().unwrap()[0]["id"], "keep");
  }

  #[test]
  fn manifest_exposes_browser_recent_capabilities() {
    assert_eq!(BrowserRecentsPlugin::manifest_definition().provides.len(), 2);
  }
}
