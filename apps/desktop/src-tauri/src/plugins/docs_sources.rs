use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::sync::Arc;

pub const DOCS_SOURCES_PLUGIN_ID: &str = "@modus/docs-sources";
pub const CAPABILITY_LIST: &str = "docs-sources.list";
pub const CAPABILITY_ADD: &str = "docs-sources.add";

const CAPABILITIES: [&str; 2] = [CAPABILITY_LIST, CAPABILITY_ADD];

fn invalid(channel: &str) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for {channel}: expected object"))
}

fn ensure_schema(connection: &rusqlite::Connection) -> PluginResult<()> {
  connection
    .execute_batch(
      "create table if not exists docs_sources (
         id text primary key,
         workspace_id text not null,
         title text not null,
         path text,
         url text,
         created_at text not null,
         updated_at text not null
       )",
    )
    .map_err(|error| PluginError::execution(format!("could not initialize docs sources: {error}")))?;
  Ok(())
}

fn connect() -> PluginResult<rusqlite::Connection> {
  let connection = crate::plugins::sqlite::connect()?;
  ensure_schema(&connection)?;
  Ok(connection)
}

fn source_value(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
  let mut value = serde_json::json!({
    "id": row.get::<_, String>(0)?,
    "workspaceId": row.get::<_, String>(1)?,
    "title": row.get::<_, String>(2)?,
    "createdAt": row.get::<_, String>(5)?,
    "updatedAt": row.get::<_, String>(6)?,
  });
  if let Some(path) = row.get::<_, Option<String>>(3)? {
    value["path"] = Value::String(path);
  }
  if let Some(url) = row.get::<_, Option<String>>(4)? {
    value["url"] = Value::String(url);
  }
  Ok(value)
}

fn list_sources_in(connection: &rusqlite::Connection, workspace_id: &str) -> PluginResult<Value> {
  ensure_schema(connection)?;
  let mut statement = connection
    .prepare(
      "select id, workspace_id, title, path, url, created_at, updated_at
       from docs_sources
       where workspace_id = ?1
       order by title",
    )
    .map_err(|error| PluginError::execution(format!("could not read docs sources: {error}")))?;
  let rows = statement
    .query_map([workspace_id], source_value)
    .map_err(|error| PluginError::execution(format!("could not read docs sources: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| PluginError::execution(format!("could not read docs sources: {error}")))?;
  Ok(Value::Array(rows))
}

fn list_sources(input: &Value) -> PluginResult<Value> {
  let workspace_id = input
    .as_str()
    .map(str::trim)
    .filter(|value| !value.is_empty())
    .ok_or_else(|| invalid("docs:list"))?;
  list_sources_in(&connect()?, workspace_id)
}

fn required_string<'a>(object: &'a serde_json::Map<String, Value>, key: &str, channel: &str) -> PluginResult<&'a str> {
  object
    .get(key)
    .and_then(Value::as_str)
    .map(str::trim)
    .filter(|value| !value.is_empty())
    .ok_or_else(|| invalid(channel))
}

fn optional_string<'a>(object: &'a serde_json::Map<String, Value>, key: &str, channel: &str) -> PluginResult<Option<&'a str>> {
  match object.get(key) {
    None => Ok(None),
    Some(value) => value
      .as_str()
      .map(str::trim)
      .filter(|value| !value.is_empty())
      .map(Some)
      .ok_or_else(|| invalid(channel)),
  }
}

fn now(connection: &rusqlite::Connection) -> PluginResult<String> {
  connection
    .query_row("select strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| row.get(0))
    .map_err(|error| PluginError::execution(format!("could not timestamp docs source: {error}")))
}

fn add_source_in(
  connection: &rusqlite::Connection,
  workspace_id: &str,
  title: &str,
  path: Option<&str>,
  url: Option<&str>,
) -> PluginResult<Value> {
  ensure_schema(connection)?;
  let timestamp = now(connection)?;
  let id = crate::plugins::uuid::random_uuid();
  connection
    .execute(
      "insert into docs_sources (id, workspace_id, title, path, url, created_at, updated_at)
       values (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
      rusqlite::params![id, workspace_id, title, path, url, timestamp],
    )
    .map_err(|error| PluginError::execution(format!("could not add docs source: {error}")))?;
  let mut value = serde_json::json!({
    "id": id,
    "workspaceId": workspace_id,
    "title": title,
    "createdAt": timestamp,
    "updatedAt": timestamp,
  });
  if let Some(path) = path {
    value["path"] = Value::String(path.to_string());
  }
  if let Some(url) = url {
    value["url"] = Value::String(url.to_string());
  }
  Ok(value)
}

fn add_source(input: &Value) -> PluginResult<Value> {
  let object = input.as_object().ok_or_else(|| invalid("docs:add"))?;
  let workspace_id = required_string(object, "workspaceId", "docs:add")?;
  let title = required_string(object, "title", "docs:add")?;
  let path = optional_string(object, "path", "docs:add")?;
  let url = optional_string(object, "url", "docs:add")?;
  add_source_in(&connect()?, workspace_id, title, path, url)
}

#[derive(Clone, Copy)]
enum DocsSourcesCapabilityKind {
  List,
  Add,
}

struct DocsSourcesCapability {
  kind: DocsSourcesCapabilityKind,
}

impl CapabilityImplementation for DocsSourcesCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      match self.kind {
        DocsSourcesCapabilityKind::List => list_sources(&context),
        DocsSourcesCapabilityKind::Add => add_source(&context),
      }
    })
  }
}

pub struct DocsSourcesPlugin;

impl DocsSourcesPlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: DOCS_SOURCES_PLUGIN_ID.to_string(),
      name: "Modus Docs Sources".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Workspace documentation source list and add capabilities".to_string(),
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

impl ModusPlugin for DocsSourcesPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| PluginCapabilityProvider {
        capability_id: (*capability).to_string(),
        capability_api_version: "1.0.0".to_string(),
        implementation: Arc::new(DocsSourcesCapability {
          kind: match *capability {
            CAPABILITY_LIST => DocsSourcesCapabilityKind::List,
            _ => DocsSourcesCapabilityKind::Add,
          },
        }),
      })
      .collect()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn adds_and_lists_sources_with_optional_fields() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    let added = add_source_in(&connection, "w", "Guide", Some("/repo/docs/guide.md"), None).unwrap();
    assert_eq!(added["workspaceId"], "w");
    assert_eq!(added["path"], "/repo/docs/guide.md");
    assert!(added.get("url").is_none());
    assert_eq!(added["createdAt"], added["updatedAt"]);
    add_source_in(&connection, "w", "API", None, Some("https://example.com")).unwrap();
    add_source_in(&connection, "other", "Afirst", None, None).unwrap();
    let rows = list_sources_in(&connection, "w").unwrap();
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["title"], "API");
    assert_eq!(rows[1]["title"], "Guide");
    assert!(rows[0].get("path").is_none());
  }

  #[test]
  fn manifest_exposes_docs_source_capabilities() {
    assert_eq!(DocsSourcesPlugin::manifest_definition().provides.len(), 2);
  }
}
