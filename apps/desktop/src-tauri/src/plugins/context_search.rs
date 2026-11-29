use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::Value;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

pub const CONTEXT_SEARCH_PLUGIN_ID: &str = "@modus/context-search";
pub const CAPABILITY_SEARCH: &str = "context-search.search";
const CAPABILITIES: [&str; 1] = [CAPABILITY_SEARCH];
const MAX_SUGGESTIONS: usize = 30;
const VALID_KINDS: [&str; 11] = [
  "file",
  "folder",
  "doc",
  "terminal",
  "browser",
  "git-diff",
  "past-chat",
  "project-summary",
  "recent-changes",
  "rules",
  "search",
];

fn invalid() -> PluginError {
  PluginError::execution("Invalid IPC payload for context:search: expected object")
}

fn normalize_path(path: &Path) -> PathBuf {
  let mut normalized = PathBuf::new();
  for component in path.components() {
    match component {
      Component::Prefix(prefix) => normalized.push(prefix.as_os_str()),
      Component::RootDir => normalized.push(component.as_os_str()),
      Component::CurDir => {}
      Component::ParentDir => {
        if !normalized.pop() && !path.is_absolute() {
          normalized.push("..");
        }
      }
      Component::Normal(part) => normalized.push(part),
    }
  }
  normalized
}

fn absolute_path(path: &Path) -> PathBuf {
  if path.is_absolute() {
    path.to_path_buf()
  } else {
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")).join(path)
  }
}

fn resolved_path(path: &Path) -> PathBuf {
  normalize_path(&absolute_path(path))
}

fn inside(root: &Path, target: &Path) -> bool {
  target == root || target.starts_with(root)
}

fn node_join(base: &Path, segment: &str) -> PathBuf {
  if segment.is_empty() {
    return base.to_path_buf();
  }
  let trimmed = if cfg!(windows) {
    segment.trim_start_matches(['/', '\\'])
  } else {
    segment.trim_start_matches('/')
  };
  if trimmed.is_empty() {
    return base.to_path_buf();
  }
  base.join(trimmed)
}

fn relative_detail(root: &Path, directory: &Path) -> String {
  directory
    .strip_prefix(root)
    .unwrap_or(directory)
    .to_string_lossy()
    .replace('\\', "/")
}

fn search_files(cwd: &str, query: &str) -> Vec<Value> {
  let target = query.strip_prefix('@').unwrap_or(query);
  let slash_index = target.rfind('/');
  let (base_segment, filter) = match slash_index {
    Some(index) => (&target[..index], target[index + 1..].to_lowercase()),
    None => ("", target.to_lowercase()),
  };
  let cwd_path = Path::new(cwd);
  let root = resolved_path(cwd_path);
  let base = resolved_path(&node_join(cwd_path, base_segment));
  if !inside(&root, &base) {
    return Vec::new();
  }
  let Ok(entries) = fs::read_dir(&base) else {
    return Vec::new();
  };
  let mut suggestions = Vec::new();
  for entry in entries.flatten() {
    let name = entry.file_name().to_string_lossy().to_string();
    if name == "node_modules" || name == ".git" || name == "target" || !name.to_lowercase().contains(&filter) {
      continue;
    }
    let path = base.join(&name);
    let is_directory = entry.file_type().is_ok_and(|kind| kind.is_dir());
    let kind = if is_directory { "folder" } else { "file" };
    let path_string = path.to_string_lossy().to_string();
    suggestions.push(serde_json::json!({
      "id": format!("{kind}:{path_string}"),
      "type": kind,
      "label": if is_directory { format!("{name}/") } else { name },
      "detail": relative_detail(&root, &base),
      "item": {
        "type": kind,
        "path": path_string,
      },
    }));
    if suggestions.len() >= MAX_SUGGESTIONS {
      break;
    }
  }
  suggestions
}

fn search_past_chats_in(connection: &rusqlite::Connection, workspace_id: &str, query: &str) -> PluginResult<Vec<Value>> {
  crate::plugins::agent_sessions::ensure_schema(connection)?;
  let columns = crate::plugins::agent_sessions::session_select_columns(connection)?;
  let mut statement = connection
    .prepare(&format!("select {columns} from agent_sessions"))
    .map_err(|error| PluginError::execution(format!("could not read agent sessions: {error}")))?;
  let mut sessions = statement
    .query_map([], |row| {
      Ok(serde_json::json!({
        "id": row.get::<_, String>(0)?,
        "workspaceId": row.get::<_, String>(1)?,
        "title": row.get::<_, String>(2)?,
        "pinnedAt": row.get::<_, Option<String>>(19)?,
        "archivedAt": row.get::<_, Option<String>>(20)?,
        "kind": row.get::<_, String>(21)?,
        "updatedAt": row.get::<_, String>(25)?,
      }))
    })
    .map_err(|error| PluginError::execution(format!("could not read agent sessions: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| PluginError::execution(format!("could not read agent sessions: {error}")))?;
  sessions.retain(|session| {
    session["workspaceId"].as_str() == Some(workspace_id)
      && session["archivedAt"].is_null()
      && session["kind"].as_str() == Some("chat")
  });
  sessions.sort_by(|a, b| {
    b["pinnedAt"].is_string().cmp(&a["pinnedAt"].is_string())
      .then_with(|| b["pinnedAt"].as_str().cmp(&a["pinnedAt"].as_str()))
      .then_with(|| b["updatedAt"].as_str().cmp(&a["updatedAt"].as_str()))
  });
  let needle = query.to_lowercase();
  Ok(
    sessions
      .iter()
      .filter(|session| needle.is_empty() || session["title"].as_str().unwrap_or("").to_lowercase().contains(&needle))
      .take(MAX_SUGGESTIONS)
      .map(|session| {
        let id = session["id"].as_str().unwrap_or("");
        let raw_title = session["title"].as_str().unwrap_or("").trim();
        let title = if raw_title.is_empty() { "New chat" } else { raw_title };
        serde_json::json!({
          "id": format!("past-chat:{id}"),
          "type": "past-chat",
          "label": title,
          "detail": "Past Chat",
          "item": {
            "type": "past-chat",
            "sessionId": id,
            "title": title,
          },
        })
      })
      .collect(),
  )
}

fn search_context(input: &Value) -> PluginResult<Value> {
  let object = input.as_object().ok_or_else(invalid)?;
  let workspace_id = object
    .get("workspaceId")
    .and_then(Value::as_str)
    .map(str::trim)
    .filter(|value| !value.is_empty())
    .ok_or_else(invalid)?;
  let cwd = object
    .get("cwd")
    .and_then(Value::as_str)
    .map(str::trim)
    .filter(|value| !value.is_empty())
    .ok_or_else(invalid)?;
  let query = object.get("query").and_then(Value::as_str).ok_or_else(invalid)?.trim();
  if let Some(kind) = object.get("kind") {
    let kind = kind.as_str().ok_or_else(invalid)?;
    if !VALID_KINDS.contains(&kind) {
      return Err(invalid());
    }
    if kind == "past-chat" {
      let connection = crate::plugins::sqlite::connect()?;
      return Ok(Value::Array(search_past_chats_in(&connection, workspace_id, query)?));
    }
  }
  Ok(Value::Array(search_files(cwd, query)))
}

struct ContextSearchCapability;

impl CapabilityImplementation for ContextSearchCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move { search_context(&context) })
  }
}

pub struct ContextSearchPlugin;

impl ModusPlugin for ContextSearchPlugin {
  fn manifest(&self) -> PluginManifest {
    PluginManifest {
      id: CONTEXT_SEARCH_PLUGIN_ID.to_string(),
      name: "Modus context search".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Search file and past-chat context suggestions".to_string(),
      trust_level: TrustLevel::Core,
      provides: CAPABILITIES.iter().map(|capability| modus_plugin_core::CapabilityProvision {
        capability: (*capability).to_string(),
        api_version: "1.0.0".to_string(),
        config: None,
      }).collect(),
      requires: PluginRequirements { modus: ">=0.2.0".to_string(), capabilities: Vec::new(), plugins: Vec::new() },
      permissions: PluginPermissions::default(),
    }
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    vec![PluginCapabilityProvider {
      capability_id: CAPABILITY_SEARCH.to_string(),
      capability_api_version: "1.0.0".to_string(),
      implementation: Arc::new(ContextSearchCapability),
    }]
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn temp_dir(name: &str) -> PathBuf {
    let path = std::env::temp_dir().join(format!("modus-context-search-{name}-{}", crate::plugins::uuid::random_uuid()));
    fs::create_dir_all(&path).unwrap();
    path
  }

  #[test]
  fn file_search_filters_names_and_preserves_shape() {
    let root = temp_dir("files");
    fs::create_dir(root.join("src")).unwrap();
    fs::write(root.join("src").join("app.ts"), "").unwrap();
    fs::write(root.join("src").join("other.txt"), "").unwrap();
    fs::create_dir(root.join("node_modules")).unwrap();
    let results = search_files(root.to_str().unwrap(), "src/ap");
    assert_eq!(results.len(), 1);
    assert_eq!(results[0]["type"], "file");
    assert_eq!(results[0]["label"], "app.ts");
    assert_eq!(results[0]["detail"], "src");
    assert_eq!(results[0]["item"]["type"], "file");
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn file_search_rejects_workspace_escape() {
    let root = temp_dir("escape");
    assert!(search_files(root.to_str().unwrap(), "../modus").is_empty());
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn past_chat_search_filters_workspace_archive_and_query() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    crate::plugins::agent_sessions::ensure_schema(&connection).unwrap();
    connection.execute("insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at) values ('w1','/tmp/w1','W1',0,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')", []).unwrap();
    connection.execute("insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at) values ('w2','/tmp/w2','W2',0,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')", []).unwrap();
    connection.execute("insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at) values ('s1','w1','Rust Migration','/tmp','idle','2026-01-01T00:00:00.000Z','2026-01-02T00:00:00.000Z')", []).unwrap();
    connection.execute("insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at) values ('s2','w1','Other','/tmp','idle','2026-01-01T00:00:00.000Z','2026-01-03T00:00:00.000Z')", []).unwrap();
    connection.execute("insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at) values ('s3','w2','Rust Elsewhere','/tmp','idle','2026-01-01T00:00:00.000Z','2026-01-04T00:00:00.000Z')", []).unwrap();
    let results = search_past_chats_in(&connection, "w1", "rust").unwrap();
    assert_eq!(results.len(), 1);
    assert_eq!(results[0]["id"], "past-chat:s1");
    assert_eq!(results[0]["detail"], "Past Chat");
    assert_eq!(results[0]["item"]["sessionId"], "s1");
  }
}
