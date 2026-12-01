use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use rusqlite::OptionalExtension;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub const CHECKPOINTS_PLUGIN_ID: &str = "@modus/checkpoints";
pub const CAPABILITY_LIST: &str = "checkpoints.list";
pub const CAPABILITY_RESTORE: &str = "checkpoints.restore";
const CAPABILITIES: [&str; 2] = [CAPABILITY_LIST, CAPABILITY_RESTORE];

fn invalid(channel: &str) -> PluginError {
  PluginError::execution(format!("Invalid IPC payload for {channel}: expected object"))
}

fn ensure_schema(connection: &rusqlite::Connection) -> PluginResult<()> {
  crate::plugins::workspaces::ensure_schema(connection)?;
  connection
    .execute_batch(
      "create table if not exists agent_sessions (
         id text primary key,
         workspace_id text not null references workspaces(id) on delete cascade,
         title text not null,
         cwd text not null,
         status text not null,
         created_at text not null,
         updated_at text not null
       );
       create table if not exists agent_checkpoints (
         id text primary key,
         session_id text not null references agent_sessions(id) on delete cascade,
         run_id text,
         user_message_id text,
         cwd text not null,
         commit_hash text not null,
         kind text not null default 'auto',
         created_at text not null
       );
       create index if not exists idx_agent_checkpoints_session
         on agent_checkpoints(session_id);
       create table if not exists agent_events (
         event_cursor integer primary key autoincrement,
         id text not null unique,
         session_id text not null references agent_sessions(id) on delete cascade,
         type text not null,
         payload_json text not null,
         created_at text not null
       );",
    )
    .map_err(|error| PluginError::execution(format!("could not initialize checkpoints: {error}")))?;
  Ok(())
}

fn connect() -> PluginResult<rusqlite::Connection> {
  let connection = crate::plugins::sqlite::connect()?;
  ensure_schema(&connection)?;
  Ok(connection)
}

fn checkpoint_value(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
  let kind = match row.get::<_, String>(6)?.as_str() {
    "restore-backup" => "restore-backup",
    "turn-end" => "turn-end",
    _ => "auto",
  };
  let mut value = serde_json::json!({
    "id": row.get::<_, String>(0)?,
    "sessionId": row.get::<_, String>(1)?,
    "cwd": row.get::<_, String>(4)?,
    "commitHash": row.get::<_, String>(5)?,
    "kind": kind,
    "createdAt": row.get::<_, String>(7)?,
  });
  if let Some(run_id) = row.get::<_, Option<String>>(2)? {
    value["runId"] = Value::String(run_id);
  }
  if let Some(user_message_id) = row.get::<_, Option<String>>(3)? {
    value["userMessageId"] = Value::String(user_message_id);
  }
  Ok(value)
}

fn list_checkpoints_in(connection: &rusqlite::Connection, session_id: &str) -> PluginResult<Value> {
  ensure_schema(connection)?;
  let mut statement = connection
    .prepare(
      "select id, session_id, run_id, user_message_id, cwd, commit_hash, kind, created_at
       from agent_checkpoints
       where session_id = ?1
       order by created_at asc, rowid asc",
    )
    .map_err(|error| PluginError::execution(format!("could not read checkpoints: {error}")))?;
  let rows = statement
    .query_map([session_id], checkpoint_value)
    .map_err(|error| PluginError::execution(format!("could not read checkpoints: {error}")))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|error| PluginError::execution(format!("could not read checkpoints: {error}")))?;
  Ok(Value::Array(rows))
}

fn list_checkpoints(input: &Value) -> PluginResult<Value> {
  let session_id = input
    .as_str()
    .map(str::trim)
    .filter(|value| !value.is_empty())
    .ok_or_else(|| invalid("checkpoint:list"))?;
  list_checkpoints_in(&connect()?, session_id)
}


fn checkpoint_query_row(
  connection: &rusqlite::Connection,
  sql: &str,
  params: &[&dyn rusqlite::ToSql],
) -> PluginResult<Option<Value>> {
  connection
    .query_row(sql, params, checkpoint_value)
    .optional()
    .map_err(|error| PluginError::execution(format!("could not read checkpoint: {error}")))
}

fn now_timestamp(connection: &rusqlite::Connection) -> PluginResult<String> {
  connection
    .query_row("select strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| row.get(0))
    .map_err(|error| PluginError::execution(format!("could not timestamp checkpoint: {error}")))
}

fn resolved_path(path: &str) -> PathBuf {
  let path = Path::new(path);
  let absolute = if path.is_absolute() {
    path.to_path_buf()
  } else {
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/")).join(path)
  };
  let mut normalized = PathBuf::new();
  for component in absolute.components() {
    match component {
      std::path::Component::CurDir => {}
      std::path::Component::ParentDir => {
        normalized.pop();
      }
      _ => normalized.push(component.as_os_str()),
    }
  }
  normalized
}

fn normalized_path_string(path: &str) -> String {
  resolved_path(path).to_string_lossy().into_owned()
}

fn paths_equal(left: &str, right: &str, windows_case_insensitive: bool) -> bool {
  let left = normalized_path_string(left);
  let right = normalized_path_string(right);
  if windows_case_insensitive {
    left.to_lowercase() == right.to_lowercase()
  } else {
    left == right
  }
}

fn same_path(left: &str, right: &str) -> bool {
  paths_equal(left, right, cfg!(windows))
}

fn git_with_env(cwd: &Path, args: &[String], env: &[(&str, &str)]) -> PluginResult<String> {
  let mut command = crate::plugins::git::git_command(cwd, args);
  for (key, value) in env {
    command.env(key, value);
  }
  crate::plugins::git::run_git_command(command)
}

fn is_git_repository(cwd: &Path) -> bool {
  cwd.exists() && crate::plugins::git::run_git_safe(cwd, &["rev-parse", "--is-inside-work-tree"]) == "true"
}

fn capture_checkout_snapshot(cwd: &Path, ref_name: &str, message: &str, parent: Option<&str>) -> PluginResult<String> {
  let index_dir = std::env::temp_dir().join(format!("modus-snapshot-{}", crate::plugins::uuid::random_uuid()));
  std::fs::create_dir_all(&index_dir)
    .map_err(|error| PluginError::execution(format!("could not create checkpoint index: {error}")))?;
  let index_file = index_dir.join("index");
  let index_file_text = index_file.to_string_lossy().to_string();
  let result = (|| {
    let env = [("GIT_INDEX_FILE", index_file_text.as_str())];
    git_with_env(cwd, &["-c".into(), "core.autocrlf=false".into(), "add".into(), "-A".into(), "--".into(), ".".into()], &env)?;
    let tree = git_with_env(cwd, &["write-tree".into()], &env)?.trim().to_string();
    let mut commit_args = vec!["commit-tree".to_string(), tree, "-m".to_string(), message.to_string()];
    if let Some(parent) = parent {
      commit_args.push("-p".to_string());
      commit_args.push(parent.to_string());
    }
    let commit_env = [
      ("GIT_INDEX_FILE", index_file_text.as_str()),
      ("GIT_AUTHOR_NAME", "Modus"),
      ("GIT_AUTHOR_EMAIL", "checkpoint@modus.local"),
      ("GIT_COMMITTER_NAME", "Modus"),
      ("GIT_COMMITTER_EMAIL", "checkpoint@modus.local"),
    ];
    let commit = git_with_env(cwd, &commit_args, &commit_env)?.trim().to_string();
    crate::plugins::git::run_git(cwd, &["update-ref", ref_name, &commit])?;
    Ok(commit)
  })();
  let _ = std::fs::remove_dir_all(&index_dir);
  result
}

fn last_checkpoint_in(connection: &rusqlite::Connection, session_id: &str, cwd: &str) -> PluginResult<Option<Value>> {
  checkpoint_query_row(
    connection,
    "select id, session_id, run_id, user_message_id, cwd, commit_hash, kind, created_at
     from agent_checkpoints
     where session_id = ?1 and cwd = ?2
     order by created_at desc, rowid desc
     limit 1",
    &[&session_id, &cwd],
  )
}

fn create_checkpoint_in(
  connection: &rusqlite::Connection,
  session_id: &str,
  cwd: &str,
  kind: &str,
) -> PluginResult<Option<Value>> {
  if !is_git_repository(Path::new(cwd)) {
    return Ok(None);
  }
  let previous = last_checkpoint_in(connection, session_id, cwd)?;
  let parent = previous
    .as_ref()
    .and_then(|checkpoint| checkpoint.get("commitHash"))
    .and_then(Value::as_str);
  let commit = capture_checkout_snapshot(
    Path::new(cwd),
    &format!("refs/modus/checkpoints/{session_id}"),
    &format!("modus checkpoint ({kind})"),
    parent,
  )?;
  let id = crate::plugins::uuid::random_uuid();
  let created_at = now_timestamp(connection)?;
  connection
    .execute(
      "insert into agent_checkpoints
         (id, session_id, run_id, user_message_id, cwd, commit_hash, kind, created_at)
       values (?1, ?2, null, null, ?3, ?4, ?5, ?6)",
      rusqlite::params![id, session_id, cwd, commit, kind, created_at],
    )
    .map_err(|error| PluginError::execution(format!("could not create checkpoint: {error}")))?;
  checkpoint_query_row(
    connection,
    "select id, session_id, run_id, user_message_id, cwd, commit_hash, kind, created_at
     from agent_checkpoints where id = ?1",
    &[&id],
  )
}

fn assert_safe_relative_path(path: &str) -> PluginResult<()> {
  let trimmed = path.trim();
  if trimmed.is_empty() {
    return Err(PluginError::execution("File path is required."));
  }
  if Path::new(trimmed).is_absolute()
    || trimmed == "."
    || trimmed == ".."
    || trimmed.contains("../")
    || trimmed.contains("..\\")
  {
    return Err(PluginError::execution(format!("Refusing unsafe Git path: {path}")));
  }
  Ok(())
}

fn restore_checkout_snapshot(cwd: &Path, commit: &str) -> PluginResult<()> {
  let snapshot_output = crate::plugins::git::run_git(cwd, &["ls-tree", "-r", "--name-only", "-z", commit])?;
  let snapshot_files = snapshot_output
    .split('\0')
    .filter(|path| !path.is_empty())
    .map(ToOwned::to_owned)
    .collect::<std::collections::HashSet<_>>();
  let current_output = crate::plugins::git::run_git(cwd, &["ls-files", "--cached", "--others", "--exclude-standard", "-z"])?;
  for file in current_output.split('\0').filter(|path| !path.is_empty()) {
    if snapshot_files.contains(file) {
      continue;
    }
    assert_safe_relative_path(file)?;
    let _ = std::fs::remove_file(cwd.join(file));
  }
  if !snapshot_files.is_empty() {
    crate::plugins::git::run_git(cwd, &["-c", "core.autocrlf=false", "restore", "--source", commit, "--worktree", "--", ":/"])?;
  }
  Ok(())
}

fn record_checkpoint_restored_event(connection: &rusqlite::Connection, checkpoint: &Value) -> PluginResult<Value> {
  let event = serde_json::json!({
    "type": "checkpoint.restored",
    "sessionId": checkpoint.get("sessionId").and_then(Value::as_str).unwrap_or(""),
    "checkpointId": checkpoint.get("id").and_then(Value::as_str).unwrap_or(""),
  });
  connection
    .execute(
      "insert into agent_events (id, session_id, type, payload_json, created_at)
       values (?1, ?2, ?3, ?4, ?5)",
      rusqlite::params![
        crate::plugins::uuid::random_uuid(),
        event.get("sessionId").and_then(Value::as_str).unwrap_or(""),
        "checkpoint.restored",
        serde_json::to_string(&event).map_err(|error| PluginError::execution(format!("could not encode checkpoint event: {error}")))?,
        now_timestamp(connection)?,
      ],
    )
    .map_err(|error| PluginError::execution(format!("could not record checkpoint event: {error}")))?;
  Ok(event)
}

fn restore_checkpoint(input: &Value) -> PluginResult<Value> {
  let channel = "checkpoint:restore";
  let object = input.as_object().ok_or_else(|| invalid(channel))?;
  let checkpoint_id = object
    .get("checkpointId")
    .and_then(Value::as_str)
    .map(str::trim)
    .filter(|value| !value.is_empty())
    .ok_or_else(|| invalid(channel))?;
  restore_checkpoint_in(&connect()?, checkpoint_id)
}

fn restore_checkpoint_in(connection: &rusqlite::Connection, checkpoint_id: &str) -> PluginResult<Value> {
  let Some(checkpoint) = checkpoint_query_row(
    connection,
    "select id, session_id, run_id, user_message_id, cwd, commit_hash, kind, created_at
     from agent_checkpoints where id = ?1",
    &[&checkpoint_id],
  )? else {
    return Err(PluginError::execution(format!("Checkpoint not found: {checkpoint_id}")));
  };
  let session_id = checkpoint.get("sessionId").and_then(Value::as_str).unwrap_or("");
  let cwd = checkpoint.get("cwd").and_then(Value::as_str).unwrap_or("");
  let current_cwd = connection
    .query_row("select cwd from agent_sessions where id = ?1", [session_id], |row| row.get::<_, String>(0))
    .optional()
    .map_err(|error| PluginError::execution(format!("could not read checkpoint session: {error}")))?;
  if current_cwd.as_deref().is_none_or(|current| !same_path(current, cwd)) {
    return Err(PluginError::execution(
      "This checkpoint belongs to a different project. Move the session back before restoring it.",
    ));
  }
  create_checkpoint_in(connection, session_id, cwd, "restore-backup")?;
  restore_checkout_snapshot(Path::new(cwd), checkpoint.get("commitHash").and_then(Value::as_str).unwrap_or(""))?;
  record_checkpoint_restored_event(connection, &checkpoint)?;
  Ok(checkpoint)
}

enum CheckpointsCapabilityKind {
  List,
  Restore,
}

struct CheckpointsCapability {
  kind: CheckpointsCapabilityKind,
}

impl CapabilityImplementation for CheckpointsCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      match self.kind {
        CheckpointsCapabilityKind::List => list_checkpoints(&context),
        CheckpointsCapabilityKind::Restore => restore_checkpoint(&context),
      }
    })
  }
}

pub struct CheckpointsPlugin;

impl CheckpointsPlugin {
  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: CHECKPOINTS_PLUGIN_ID.to_string(),
      name: "Modus Checkpoints".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Agent checkpoint listing and restore capabilities".to_string(),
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

impl ModusPlugin for CheckpointsPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| PluginCapabilityProvider {
        capability_id: (*capability).to_string(),
        capability_api_version: "1.0.0".to_string(),
        implementation: Arc::new(CheckpointsCapability {
          kind: if *capability == CAPABILITY_LIST {
            CheckpointsCapabilityKind::List
          } else {
            CheckpointsCapabilityKind::Restore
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
  fn lists_checkpoints_in_order_with_optional_fields_and_kind_fallback() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    ensure_schema(&connection).unwrap();
    connection.execute("insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at) values ('w', '/repo', 'repo', 0, 'now', 'now')", []).unwrap();
    connection.execute("insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at) values ('s', 'w', 'chat', '/repo', 'idle', 'now', 'now')", []).unwrap();
    connection.execute("insert into agent_checkpoints (id, session_id, run_id, user_message_id, cwd, commit_hash, kind, created_at) values ('c2', 's', null, null, '/repo', 'h2', 'unknown', '2024-01-01T00:00:01.000Z')", []).unwrap();
    connection.execute("insert into agent_checkpoints (id, session_id, run_id, user_message_id, cwd, commit_hash, kind, created_at) values ('c1', 's', 'r', 'm', '/repo', 'h1', 'turn-end', '2024-01-01T00:00:00.000Z')", []).unwrap();
    let rows = list_checkpoints_in(&connection, "s").unwrap();
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["id"], "c1");
    assert_eq!(rows[0]["runId"], "r");
    assert_eq!(rows[0]["userMessageId"], "m");
    assert_eq!(rows[0]["kind"], "turn-end");
    assert_eq!(rows[1]["kind"], "auto");
    assert!(rows[1].get("runId").is_none());
  }

  #[test]
  fn restores_snapshot_after_creating_restore_backup() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    ensure_schema(&connection).unwrap();
    let root = std::env::temp_dir().join(format!("modus-checkpoint-test-{}", crate::plugins::uuid::random_uuid()));
    std::fs::create_dir_all(&root).unwrap();
    crate::plugins::git::run_git(&root, &["init"]).unwrap();
    let cwd = root.to_string_lossy().to_string();
    connection.execute("insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at) values ('w', ?1, 'repo', 1, 'now', 'now')", [&cwd]).unwrap();
    connection.execute("insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at) values ('s', 'w', 'chat', ?1, 'idle', 'now', 'now')", [&cwd]).unwrap();
    std::fs::write(root.join("tracked.txt"), "original").unwrap();

    let initial = create_checkpoint_in(&connection, "s", &cwd, "auto").unwrap().unwrap();
    std::fs::write(root.join("tracked.txt"), "changed").unwrap();
    std::fs::write(root.join("new.txt"), "new").unwrap();

    let restored = restore_checkpoint_in(&connection, initial["id"].as_str().unwrap()).unwrap();
    assert_eq!(restored["id"], initial["id"]);
    assert_eq!(std::fs::read_to_string(root.join("tracked.txt")).unwrap(), "original");
    assert!(!root.join("new.txt").exists());
    let backups = list_checkpoints_in(&connection, "s").unwrap();
    let backups = backups.as_array().unwrap();
    assert_eq!(backups.len(), 2);
    assert_eq!(backups[1]["kind"], "restore-backup");
    let _ = std::fs::remove_dir_all(&root);
  }

  #[test]
  fn restore_preserves_the_real_index_and_snapshot_line_endings() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    ensure_schema(&connection).unwrap();
    let root = std::env::temp_dir().join(format!("modus-checkpoint-test-{}", crate::plugins::uuid::random_uuid()));
    std::fs::create_dir_all(&root).unwrap();
    crate::plugins::git::run_git(&root, &["init"]).unwrap();
    crate::plugins::git::run_git(&root, &["config", "user.name", "Modus Test"]).unwrap();
    crate::plugins::git::run_git(&root, &["config", "user.email", "modus@example.test"]).unwrap();
    crate::plugins::git::run_git(&root, &["config", "core.autocrlf", "true"]).unwrap();
    std::fs::write(root.join("tracked.txt"), b"original\n").unwrap();
    crate::plugins::git::run_git(&root, &["add", "tracked.txt"]).unwrap();
    crate::plugins::git::run_git(&root, &["commit", "-m", "initial"]).unwrap();
    let cwd = root.to_string_lossy().to_string();
    connection.execute("insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at) values ('w', ?1, 'repo', 1, 'now', 'now')", [&cwd]).unwrap();
    connection.execute("insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at) values ('s', 'w', 'chat', ?1, 'idle', 'now', 'now')", [&cwd]).unwrap();

    std::fs::write(root.join("snapshot-only.txt"), b"snapshot\n").unwrap();
    let initial = create_checkpoint_in(&connection, "s", &cwd, "auto").unwrap().unwrap();
    std::fs::write(root.join("tracked.txt"), b"changed\r\n").unwrap();
    std::fs::write(root.join("snapshot-only.txt"), b"changed\r\n").unwrap();

    restore_checkpoint_in(&connection, initial["id"].as_str().unwrap()).unwrap();

    assert_eq!(std::fs::read(root.join("tracked.txt")).unwrap(), b"original\n");
    assert_eq!(std::fs::read(root.join("snapshot-only.txt")).unwrap(), b"snapshot\n");
    assert_eq!(crate::plugins::git::run_git(&root, &["diff", "--cached", "--name-only"]).unwrap(), "");
    let _ = std::fs::remove_dir_all(&root);
  }

  #[test]
  fn windows_path_comparison_ignores_case_only_for_windows_semantics() {
    assert!(paths_equal("C:/Users/Test/repo", "c:/users/test/repo", true));
    assert!(!paths_equal("C:/Users/Test/repo", "c:/users/test/repo", false));
    assert!(paths_equal("C:/Users/Test/./repo", "c:/users/test/repo", true));
    assert!(paths_equal("C:/Users/Álvaro/repo", "c:/users/álvaro/repo", true));
    assert!(!paths_equal("C:/Users/Álvaro/repo", "c:/users/álvaro/repo", false));
  }
}
