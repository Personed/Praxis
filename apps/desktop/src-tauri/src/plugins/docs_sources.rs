use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::sync::Arc;

pub const DOCS_SOURCES_PLUGIN_ID: &str = "@modus/docs-sources";
pub const CAPABILITY_LIST: &str = "docs-sources.list";
pub const CAPABILITY_ADD: &str = "docs-sources.add";
pub const CAPABILITY_SEARCH: &str = "docs-sources.search";

const CAPABILITIES: [&str; 3] = [CAPABILITY_LIST, CAPABILITY_ADD, CAPABILITY_SEARCH];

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
       );
       create table if not exists docs_chunks (
         id text primary key,
         source_id text not null references docs_sources(id) on delete cascade,
         heading text,
         content text not null,
         ordinal integer not null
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

struct DocChunkRow {
  id: String,
  source_id: String,
  heading: Option<String>,
  content: String,
  title: String,
  path: Option<String>,
}

fn chunk_value(row: &DocChunkRow, snippet: String, score: usize) -> Value {
  let mut value = serde_json::json!({
    "sourceId": row.source_id.clone(),
    "chunkId": row.id.clone(),
    "title": row.title.clone(),
    "snippet": snippet,
    "score": score,
  });
  if let Some(heading) = &row.heading {
    value["heading"] = Value::String(heading.clone());
  }
  if let Some(path) = &row.path {
    value["path"] = Value::String(path.clone());
  }
  value
}

fn collapse_whitespace(value: &str) -> String {
  let mut collapsed = String::new();
  let mut in_whitespace = false;
  for character in value.chars() {
    if character.is_whitespace() {
      if !in_whitespace {
        collapsed.push(' ');
      }
      in_whitespace = true;
    } else {
      collapsed.push(character);
      in_whitespace = false;
    }
  }
  collapsed
}

fn utf16_slice(value: &str, start: usize, end: usize) -> String {
  let units = value.encode_utf16().collect::<Vec<_>>();
  let start = start.min(units.len());
  let end = end.min(units.len()).max(start);
  String::from_utf16_lossy(&units[start..end])
}

fn utf16_index_of(haystack: &[u16], needle: &[u16]) -> Option<usize> {
  if needle.is_empty() {
    return Some(0);
  }
  haystack.windows(needle.len()).position(|window| window == needle)
}

fn chunk_rows(connection: &rusqlite::Connection, workspace_id: &str, ordered: bool) -> PluginResult<Vec<DocChunkRow>> {
  let sql = if ordered {
    "select c.id, c.source_id, c.heading, c.content, c.ordinal, s.title, s.path
     from docs_chunks c
     join docs_sources s on s.id = c.source_id
     where s.workspace_id = ?1
     order by s.title, c.ordinal
     limit 20"
  } else {
    "select c.id, c.source_id, c.heading, c.content, c.ordinal, s.title, s.path
     from docs_chunks c
     join docs_sources s on s.id = c.source_id
     where s.workspace_id = ?1"
  };
  let mut statement = connection
    .prepare(sql)
    .map_err(|error| PluginError::execution(format!("could not search docs: {error}")))?;
  statement
    .query_map([workspace_id], |row| {
      Ok(DocChunkRow {
        id: row.get(0)?,
        source_id: row.get(1)?,
        heading: row.get(2)?,
        content: row.get(3)?,
        title: row.get(5)?,
        path: row.get(6)?,
      })
    })
    .map_err(|error| PluginError::execution(format!("could not search docs: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| PluginError::execution(format!("could not search docs: {error}")))
}

fn search_docs_in(connection: &rusqlite::Connection, workspace_id: &str, query: &str) -> PluginResult<Value> {
  ensure_schema(connection)?;
  let needle = query.trim().to_lowercase();
  let needle_units = needle.encode_utf16().collect::<Vec<_>>();
  if needle_units.is_empty() {
    let rows = chunk_rows(connection, workspace_id, true)?;
    return Ok(Value::Array(
      rows
        .iter()
        .map(|row| chunk_value(row, collapse_whitespace(&utf16_slice(&row.content, 0, 220)), 1))
        .collect(),
    ));
  }

  let rows = chunk_rows(connection, workspace_id, false)?;
  let mut hits = Vec::new();
  for row in rows {
    let haystack = format!(
      "{}\n{}\n{}",
      row.title,
      row.heading.as_deref().unwrap_or(""),
      row.content,
    )
    .to_lowercase();
    let haystack_units = haystack.encode_utf16().collect::<Vec<_>>();
    let Some(index) = utf16_index_of(&haystack_units, &needle_units) else {
      continue;
    };
    let snippet_start = index.saturating_sub(80);
    let snippet = collapse_whitespace(&utf16_slice(&row.content, snippet_start, snippet_start + 220));
    let heading_matches = row
      .heading
      .as_deref()
      .map(|heading| {
        let heading_units = heading.to_lowercase().encode_utf16().collect::<Vec<_>>();
        utf16_index_of(&heading_units, &needle_units).is_some()
      })
      .unwrap_or(false);
    let score = needle_units.len() + if heading_matches { 10 } else { 0 };
    hits.push((score, chunk_value(&row, snippet, score)));
  }
  hits.sort_by_key(|hit| std::cmp::Reverse(hit.0));
  hits.truncate(20);
  Ok(Value::Array(hits.into_iter().map(|(_, hit)| hit).collect()))
}

fn search_docs(input: &Value) -> PluginResult<Value> {
  let object = input.as_object().ok_or_else(|| invalid("docs:search"))?;
  let workspace_id = required_string(object, "workspaceId", "docs:search")?;
  let query = object
    .get("query")
    .and_then(Value::as_str)
    .ok_or_else(|| invalid("docs:search"))?;
  search_docs_in(&connect()?, workspace_id, query)
}

#[derive(Clone, Copy)]
enum DocsSourcesCapabilityKind {
  List,
  Add,
  Search,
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
        DocsSourcesCapabilityKind::Search => search_docs(&context),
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
            CAPABILITY_ADD => DocsSourcesCapabilityKind::Add,
            _ => DocsSourcesCapabilityKind::Search,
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
  fn searches_chunks_with_heading_boost_and_empty_query_order() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    let source = add_source_in(&connection, "w", "docs/guide.md", Some("/repo/docs/guide.md"), None).unwrap();
    let source_id = source["id"].as_str().unwrap();
    connection
      .execute(
        "insert into docs_chunks (id, source_id, heading, content, ordinal) values (?1, ?2, ?3, ?4, ?5)",
        rusqlite::params!["chunk-1", source_id, "Getting Started", "# Getting Started\nInstall the app\n\nUsage details", 0],
      )
      .unwrap();
    connection
      .execute(
        "insert into docs_chunks (id, source_id, heading, content, ordinal) values (?1, ?2, ?3, ?4, ?5)",
        rusqlite::params!["chunk-2", source_id, Option::<String>::None, "Other notes", 1],
      )
      .unwrap();

    let hits = search_docs_in(&connection, "w", "started").unwrap();
    let hits = hits.as_array().unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0]["chunkId"], "chunk-1");
    assert_eq!(hits[0]["heading"], "Getting Started");
    assert_eq!(hits[0]["path"], "/repo/docs/guide.md");
    assert_eq!(hits[0]["score"], 17);
    assert_eq!(hits[0]["snippet"], "# Getting Started Install the app Usage details");

    let empty = search_docs_in(&connection, "w", "  ").unwrap();
    let empty = empty.as_array().unwrap();
    assert_eq!(empty.len(), 2);
    assert_eq!(empty[0]["chunkId"], "chunk-1");
    assert_eq!(empty[1]["chunkId"], "chunk-2");
    assert_eq!(empty[0]["score"], 1);
  }

  #[test]
  fn manifest_exposes_docs_source_capabilities() {
    assert_eq!(DocsSourcesPlugin::manifest_definition().provides.len(), 3);
  }
}
