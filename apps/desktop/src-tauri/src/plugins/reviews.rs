use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::{Map, Value};
use std::sync::Arc;

pub const REVIEWS_PLUGIN_ID: &str = "@modus/reviews";
pub const CAPABILITY_LIST: &str = "reviews.list";
const CAPABILITIES: [&str; 1] = [CAPABILITY_LIST];

fn invalid(channel: &str) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for {channel}: expected object"))
}

fn ensure_schema(connection: &rusqlite::Connection) -> PluginResult<()> {
  connection
    .execute_batch(
      "create table if not exists agent_reviews (
         id text primary key,
         session_id text,
         workspace_id text,
         cwd text not null,
         depth text not null,
         status text not null,
         summary text not null,
         issues_json text not null,
         created_at text not null
       )",
    )
    .map_err(|error| PluginError::execution(format!("could not initialize reviews: {error}")))?;
  Ok(())
}

fn connect() -> PluginResult<rusqlite::Connection> {
  let connection = crate::plugins::sqlite::connect()?;
  ensure_schema(&connection)?;
  Ok(connection)
}

fn trimmed_non_empty(value: Option<&Value>) -> Option<String> {
  value
    .and_then(Value::as_str)
    .map(str::trim)
    .filter(|value| !value.is_empty())
    .map(ToOwned::to_owned)
}

fn valid_positive_integer(value: Option<&Value>) -> Result<Option<u64>, ()> {
  match value {
    None => Ok(None),
    Some(number) => {
      if let Some(integer) = number.as_u64()
        && integer > 0
      {
        return Ok(Some(integer));
      }
      if let Some(float) = number.as_f64()
        && float.is_finite()
        && float.fract() == 0.0
        && float > 0.0
        && float <= u64::MAX as f64
      {
        return Ok(Some(float as u64));
      }
      Err(())
    }
  }
}

fn parse_issue(value: &Value) -> Result<Value, ()> {
  let object = value.as_object().ok_or(())?;
  let severity = object.get("severity").and_then(Value::as_str).ok_or(())?;
  if !matches!(severity, "low" | "medium" | "high") {
    return Err(());
  }
  let id = trimmed_non_empty(object.get("id")).ok_or(())?;
  let title = trimmed_non_empty(object.get("title")).ok_or(())?;
  let detail = trimmed_non_empty(object.get("detail")).ok_or(())?;
  let file = match object.get("file") {
    None => None,
    Some(value) => Some(trimmed_non_empty(Some(value)).ok_or(())?),
  };
  let line = valid_positive_integer(object.get("line"))?;

  let mut output = Map::new();
  output.insert("id".to_string(), Value::String(id));
  output.insert("severity".to_string(), Value::String(severity.to_string()));
  output.insert("title".to_string(), Value::String(title));
  if let Some(file) = file {
    output.insert("file".to_string(), Value::String(file));
  }
  if let Some(line) = line {
    output.insert("line".to_string(), Value::Number(line.into()));
  }
  output.insert("detail".to_string(), Value::String(detail));
  Ok(Value::Object(output))
}

fn parse_issues(raw: &str) -> Vec<Value> {
  let Ok(Value::Array(values)) = serde_json::from_str::<Value>(raw) else {
    return Vec::new();
  };
  let parsed = values.iter().map(parse_issue).collect::<Result<Vec<_>, _>>();
  parsed.unwrap_or_default()
}

fn review_value(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
  let mut value = serde_json::json!({
    "id": row.get::<_, String>(0)?,
    "cwd": row.get::<_, String>(3)?,
    "depth": row.get::<_, String>(4)?,
    "status": row.get::<_, String>(5)?,
    "summary": row.get::<_, String>(6)?,
    "issues": parse_issues(&row.get::<_, String>(7)?),
    "createdAt": row.get::<_, String>(8)?,
  });
  if let Some(session_id) = row.get::<_, Option<String>>(1)? {
    value["sessionId"] = Value::String(session_id);
  }
  if let Some(workspace_id) = row.get::<_, Option<String>>(2)? {
    value["workspaceId"] = Value::String(workspace_id);
  }
  Ok(value)
}

fn list_reviews_in(connection: &rusqlite::Connection, cwd: &str) -> PluginResult<Value> {
  ensure_schema(connection)?;
  let mut statement = connection
    .prepare(
      "select id, session_id, workspace_id, cwd, depth, status, summary, issues_json, created_at
       from agent_reviews
       where cwd = ?1
       order by created_at desc
       limit 20",
    )
    .map_err(|error| PluginError::execution(format!("could not read reviews: {error}")))?;
  let rows = statement
    .query_map([cwd], review_value)
    .map_err(|error| PluginError::execution(format!("could not read reviews: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| PluginError::execution(format!("could not read reviews: {error}")))?;
  Ok(Value::Array(rows))
}

fn list_reviews(input: &Value) -> PluginResult<Value> {
  let cwd = input
    .as_str()
    .map(str::trim)
    .filter(|value| !value.is_empty())
    .ok_or_else(|| invalid("review:list"))?;
  list_reviews_in(&connect()?, cwd)
}

struct ReviewsCapability;

impl CapabilityImplementation for ReviewsCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move { list_reviews(&context) })
  }
}

pub struct ReviewsPlugin;

impl ReviewsPlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: REVIEWS_PLUGIN_ID.to_string(),
      name: "Modus Reviews".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Agent review history capability".to_string(),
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

impl ModusPlugin for ReviewsPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| PluginCapabilityProvider {
        capability_id: (*capability).to_string(),
        capability_api_version: "1.0.0".to_string(),
        implementation: Arc::new(ReviewsCapability),
      })
      .collect()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn parses_issues_like_the_typescript_schema() {
    let parsed = parse_issues(
      r#"[{"id":" issue ","severity":"high","title":" title ","file":" src/a.ts ","line":2,"detail":" detail ","extra":true}]"#,
    );
    assert_eq!(parsed.len(), 1);
    assert_eq!(parsed[0]["id"], "issue");
    assert_eq!(parsed[0]["title"], "title");
    assert_eq!(parsed[0]["file"], "src/a.ts");
    assert_eq!(parsed[0]["line"], 2);
    assert!(parsed[0].get("extra").is_none());
    assert!(parse_issues(r#"[{"severity":"high","title":"x","detail":"x"}]"#).is_empty());
    assert!(parse_issues("not-json").is_empty());
  }

  #[test]
  fn lists_reviews_newest_first_with_optional_fields() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    ensure_schema(&connection).unwrap();
    connection.execute("insert into agent_reviews (id, session_id, workspace_id, cwd, depth, status, summary, issues_json, created_at) values ('old', null, null, '/repo', 'fast', 'failed', 'old', 'bad-json', '2024-01-01T00:00:00.000Z')", []).unwrap();
    connection.execute("insert into agent_reviews (id, session_id, workspace_id, cwd, depth, status, summary, issues_json, created_at) values ('new', 's', 'w', '/repo', 'deep', 'completed', 'new', '[]', '2024-01-01T00:00:01.000Z')", []).unwrap();
    connection.execute("insert into agent_reviews (id, session_id, workspace_id, cwd, depth, status, summary, issues_json, created_at) values ('other', null, null, '/other', 'fast', 'completed', 'other', '[]', '2024-01-01T00:00:02.000Z')", []).unwrap();

    let rows = list_reviews_in(&connection, "/repo").unwrap();
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["id"], "new");
    assert_eq!(rows[0]["sessionId"], "s");
    assert_eq!(rows[0]["workspaceId"], "w");
    assert_eq!(rows[1]["id"], "old");
    assert_eq!(rows[1]["issues"], Value::Array(Vec::new()));
    assert!(rows[1].get("sessionId").is_none());
  }
}
