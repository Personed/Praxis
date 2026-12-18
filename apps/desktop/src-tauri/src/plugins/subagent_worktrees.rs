use crate::plugins::git::{absolute_normalized, resolve_repo_root, run_git, run_git_safe};
use modus_plugin_core::{
  CapabilityFuture, CapabilityImplementation, ModusPlugin, PluginCapabilityProvider, PluginError,
  PluginManifest, PluginPermissions, PluginRequirements, Result as PluginResult, TrustLevel,
};
use serde_json::{Map, Value};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

pub const SUBAGENT_WORKTREES_PLUGIN_ID: &str = "@modus/subagent-worktrees";
pub const CAPABILITY_APPLY: &str = "subagent-worktrees.apply";
pub const CAPABILITY_ABORT_APPLY: &str = "subagent-worktrees.abort-apply";
pub const CAPABILITY_CLEANUP: &str = "subagent-worktrees.cleanup";
const CAPABILITIES: [&str; 3] = [CAPABILITY_APPLY, CAPABILITY_ABORT_APPLY, CAPABILITY_CLEANUP];

const CHANNEL_APPLY: &str = "agent:apply-subagent-worktree";
const CHANNEL_ABORT_APPLY: &str = "agent:abort-subagent-worktree-apply";
const CHANNEL_CLEANUP: &str = "agent:cleanup-subagent-worktree";
const GIT_EVENT: &str = "git:event";
const PENDING_APPLY_MESSAGE: &str =
  "Commit or abort the pending worktree apply before applying another worktree.";

/// Mirrors `sessionIdSchema` (`z.string().trim().min(1)`) and `parseIpcInput`'s message.
/// `None` is the renderer's `undefined` (dropped from the invoke payload).
fn session_id_input(input: Option<&Value>, channel: &str) -> PluginResult<String> {
  let issue = match input {
    Some(Value::String(text)) => {
      let trimmed = text.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}');
      if !trimmed.is_empty() {
        return Ok(trimmed.to_string());
      }
      "Too small: expected string to have >=1 characters".to_string()
    }
    other => {
      let received = match other {
        None => "undefined",
        Some(Value::Null) => "null",
        Some(Value::Bool(_)) => "boolean",
        Some(Value::Number(_)) => "number",
        Some(Value::Array(_)) => "array",
        _ => "object",
      };
      let mut issue = format!("Invalid input: expected string, received {received}");
      if matches!(other, Some(Value::Array(items)) if items.is_empty()) {
        issue.push_str(", Too small: expected array to have >=1 items");
      }
      issue
    }
  };
  Err(PluginError::execution(format!("Invalid IPC payload for {channel}: {issue}")))
}

fn connect() -> PluginResult<rusqlite::Connection> {
  let connection = crate::plugins::sqlite::connect()?;
  crate::plugins::agent_sessions::ensure_schema(&connection)?;
  Ok(connection)
}

fn session(connection: &rusqlite::Connection, id: &str) -> PluginResult<Option<Value>> {
  crate::plugins::agent_sessions::session_by_id_in(connection, id)
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
  value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn worktree_status(worktree: &Value) -> &str {
  text(worktree, "integrationStatus")
}

/// `{ ...worktree, integrationStatus }` keeping the object's key order.
fn with_status(worktree: &Value, status: &str) -> Value {
  let mut object = worktree.as_object().cloned().unwrap_or_default();
  object.insert("integrationStatus".into(), Value::String(status.to_string()));
  Value::Object(object)
}

fn nul_separated(output: &str) -> Vec<Value> {
  output
    .split('\0')
    .filter(|item| !item.is_empty())
    .map(|item| Value::String(item.to_string()))
    .collect()
}

fn merge_head(cwd: &Path) -> Option<String> {
  Some(run_git_safe(cwd, &["rev-parse", "--verify", "MERGE_HEAD"])).filter(|head| !head.is_empty())
}

fn merge_head_belongs_to_worktree(cwd: &Path, worktree: &Value) -> bool {
  let Some(head) = merge_head(cwd) else {
    return false;
  };
  let branch = format!("{}^{{commit}}", text(worktree, "branch"));
  head == run_git_safe(cwd, &["rev-parse", "--verify", &branch])
}

fn apply_worktree(parent_cwd: &str, worktree: &Value) -> PluginResult<Value> {
  let parent = Path::new(parent_cwd);
  let root = resolve_repo_root(parent)
    .ok_or_else(|| PluginError::execution("Worktree apply requires a Git repository."))?;
  if merge_head(parent).is_some() {
    return Err(PluginError::execution(PENDING_APPLY_MESSAGE));
  }
  if !run_git_safe(&root, &["status", "--porcelain=v1"]).is_empty() {
    return Err(PluginError::execution("Apply requires a clean main workspace."));
  }
  match run_git(&root, &["merge", "--no-commit", "--no-ff", text(worktree, "branch")]) {
    Ok(_) => {
      let mut applied = Map::new();
      for key in ["path", "branch", "baseSha"] {
        applied.insert(key.into(), worktree.get(key).cloned().unwrap_or(Value::Null));
      }
      applied.insert("integrationStatus".into(), Value::String("applied".into()));
      if let Some(changed_files) = worktree.get("changedFiles") {
        applied.insert("changedFiles".into(), changed_files.clone());
      }
      Ok(Value::Object(applied))
    }
    Err(error) => {
      let conflict_files = nul_separated(&run_git_safe(&root, &["diff", "--name-only", "--diff-filter=U", "-z"]));
      if conflict_files.is_empty() {
        return Err(error);
      }
      let mut conflicted = with_status(worktree, "conflict");
      conflicted["conflictFiles"] = Value::Array(conflict_files);
      Ok(conflicted)
    }
  }
}

fn abort_worktree_apply(parent_cwd: &str, worktree: &Value) -> PluginResult<Value> {
  let parent = Path::new(parent_cwd);
  if merge_head(parent).is_none() {
    return Err(PluginError::execution("No pending worktree apply to abort."));
  }
  if !merge_head_belongs_to_worktree(parent, worktree) {
    return Err(PluginError::execution("The pending merge does not belong to this subagent worktree."));
  }
  run_git(parent, &["merge", "--abort"])?;
  let mut ready = with_status(worktree, "ready");
  if let Some(object) = ready.as_object_mut() {
    object.remove("conflictFiles");
  }
  Ok(ready)
}

fn path_key(path: &Path) -> PathBuf {
  if cfg!(windows) {
    PathBuf::from(path.to_string_lossy().to_lowercase())
  } else {
    path.to_path_buf()
  }
}

/// Mirrors `assertManagedWorktreePath`: `relative(root, target)` must be a non-empty
/// path that does not start with `..`.
fn assert_managed_worktree_path(repo_root: &Path, worktree_path: &str) -> PluginResult<()> {
  let root = path_key(&absolute_normalized(&repo_root.join(".modus").join("worktrees")));
  let target = path_key(&absolute_normalized(Path::new(worktree_path)));
  let managed = target.strip_prefix(&root).ok().is_some_and(|rel| {
    rel.components().next().is_some_and(|first| match first {
      Component::Normal(name) => !name.to_string_lossy().starts_with(".."),
      _ => false,
    })
  });
  if managed {
    Ok(())
  } else {
    Err(PluginError::execution("Refusing to manage a worktree outside .modus/worktrees."))
  }
}

fn cleanup_worktree(parent_cwd: &str, worktree: &Value) -> PluginResult<Value> {
  let root = resolve_repo_root(Path::new(parent_cwd))
    .ok_or_else(|| PluginError::execution("Worktree cleanup requires a Git repository."))?;
  let path = text(worktree, "path");
  assert_managed_worktree_path(&root, path)?;
  if worktree_status(worktree) == "incomplete" {
    let branch = text(worktree, "branch");
    let checkout = Path::new(path);
    if !branch.starts_with("modus/")
      || checkout.canonicalize().ok().as_deref() != Some(checkout)
      || run_git_safe(checkout, &["symbolic-ref", "--quiet", "--short", "HEAD"]) != branch
    {
      return Err(PluginError::execution("The incomplete worktree is no longer on the confirmed branch."));
    }
  }
  if merge_head(&root).is_some() {
    if merge_head_belongs_to_worktree(&root, worktree) {
      return Err(PluginError::execution("Commit or abort the pending worktree apply before cleanup."));
    }
    return Err(PluginError::execution("Abort the pending Git merge before cleaning up any worktree."));
  }
  run_git(&root, &["worktree", "remove", "--force", path])?;
  run_git_safe(&root, &["branch", "-D", text(worktree, "branch")]);
  Ok(with_status(worktree, "cleaned"))
}

fn json_list(worktree: &Value, key: &str) -> Option<String> {
  worktree.get(key).map(|files| serde_json::to_string(files).unwrap_or_else(|_| "[]".to_string()))
}

/// Mirrors `updateAgentSessionWorktree(id, worktree) ?? child`.
fn update_session_worktree(
  connection: &rusqlite::Connection,
  child: Value,
  worktree: &Value,
) -> PluginResult<Value> {
  let id = text(&child, "id").to_string();
  if session(connection, &id)?.is_none() {
    return Ok(child);
  }
  for column in [
    "subagent_worktree_path",
    "subagent_worktree_branch",
    "subagent_worktree_base_sha",
    "subagent_integration_status",
    "subagent_changed_files_json",
    "subagent_conflict_files_json",
  ] {
    crate::plugins::agent_sessions::add_column_if_missing(connection, "agent_sessions", column, "text")?;
  }
  connection
    .execute(
      "update agent_sessions
       set subagent_worktree_path = ?1,
           subagent_worktree_branch = ?2,
           subagent_worktree_base_sha = ?3,
           subagent_integration_status = ?4,
           subagent_changed_files_json = ?5,
           subagent_conflict_files_json = ?6
       where id = ?7",
      rusqlite::params![
        worktree.get("path").and_then(Value::as_str),
        worktree.get("branch").and_then(Value::as_str),
        worktree.get("baseSha").and_then(Value::as_str),
        worktree.get("integrationStatus").and_then(Value::as_str),
        json_list(worktree, "changedFiles"),
        json_list(worktree, "conflictFiles"),
        id,
      ],
    )
    .map_err(|error| PluginError::execution(format!("could not update agent session worktree: {error}")))?;
  Ok(session(connection, &id)?.unwrap_or(child))
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Action {
  Apply,
  AbortApply,
  Cleanup,
}

impl Action {
  fn channel(self) -> &'static str {
    match self {
      Self::Apply => CHANNEL_APPLY,
      Self::AbortApply => CHANNEL_ABORT_APPLY,
      Self::Cleanup => CHANNEL_CLEANUP,
    }
  }

  fn git_event_kind(self) -> &'static str {
    match self {
      Self::Cleanup => "refs",
      _ => "index",
    }
  }
}

/// The session returned to the renderer plus the `git:event` payload to emit.
struct Outcome {
  session: Value,
  git_event: Value,
}

// A completed model turn is not enough when the verifier rejected the work.
// Check the latest run's own events, including rows written by older versions.
fn delivery_allows_apply(connection: &rusqlite::Connection, child: &str) -> PluginResult<bool> {
  let (completed, delivery, qa): (bool, Option<String>, Option<String>) = connection
    .query_row(
      "with latest as (
         select id, status from agent_runs where session_id = ?1
         order by started_at desc, rowid desc limit 1
       )
       select coalesce((select status from latest) = 'completed', 0)
         and not exists(select 1 from agent_runs where session_id = ?1 and status in ('running','blocked')),
         (select json_extract(payload_json, '$.delivery') from agent_events
          where session_id = ?1 and run_id = (select id from latest) and type = 'run.completed'
          order by rowid desc limit 1),
         (select json_extract(payload_json, '$.result') from agent_events
          where session_id = ?1 and run_id = (select id from latest) and type = 'harness.qa'
          order by rowid desc limit 1)",
      [child],
      |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .map_err(|error| PluginError::execution(format!("Could not verify subagent completion: {error}")))?;
  if !completed {
    return Ok(false);
  }
  if let Some(raw) = delivery {
    let value = serde_json::from_str::<Value>(&raw).unwrap_or(Value::Null);
    let untracked = text(&value, "status") == "unverified"
      && value["reasonCodes"] == serde_json::json!(["no_tracked_requirements"]);
    if text(&value, "status") != "accepted" && !untracked {
      return Ok(false);
    }
  }
  if let Some(raw) = qa {
    let value = serde_json::from_str::<Value>(&raw).unwrap_or(Value::Null);
    return Ok(value["required"] == false || (value["required"] == true && text(&value, "status") == "passed"));
  }
  Ok(true)
}

fn run_action_in(connection: &rusqlite::Connection, action: Action, input: Option<&Value>) -> PluginResult<Outcome> {
  // A legacy cleanup by id alone must never erase a partial checkout. An
  // explicit discard is bound to the confirmed session and branch.
  let discard = input.and_then(Value::as_object).filter(|object| {
    action == Action::Cleanup && object.len() == 2 && object.contains_key("sessionId")
      && object.get("discardIncompleteBranch").and_then(Value::as_str).is_some_and(|name| !name.is_empty())
  });
  let id = session_id_input(discard.and_then(|object| object.get("sessionId")).or(input), action.channel())?;
  let child = session(connection, &id)?;
  let (child, worktree, parent_id) = match child {
    Some(child) => {
      let parent_id = child.get("parentSessionId").and_then(Value::as_str).map(str::to_string);
      match (child.get("subagentWorktree").cloned(), parent_id) {
        (Some(worktree), Some(parent_id)) if !parent_id.is_empty() => (child, worktree, parent_id),
        _ => return Err(PluginError::execution("Subagent worktree not found.")),
      }
    }
    None => return Err(PluginError::execution("Subagent worktree not found.")),
  };
  if let Some(confirm) = discard {
    if worktree_status(&worktree) != "incomplete"
      || !matches!(text(&child, "status"), "error" | "cancelled" | "failed")
      || confirm["discardIncompleteBranch"].as_str() != Some(text(&worktree, "branch"))
    {
      return Err(PluginError::execution("The incomplete worktree has changed. Review it again."));
    }
    let busy: bool = connection
      .query_row(
        "select exists(select 1 from agent_runs where session_id = ?1 and status in ('running','blocked'))",
        [&id],
        |row| row.get(0),
      )
      .map_err(|error| PluginError::execution(format!("Could not verify subagent inactivity: {error}")))?;
    if busy {
      return Err(PluginError::execution("Cannot discard an active subagent worktree."));
    }
  }
  match action {
    Action::AbortApply if !matches!(worktree_status(&worktree), "applied" | "conflict") => {
      return Err(PluginError::execution("Only applied or conflicted worktree applies can be aborted."));
    }
    Action::Cleanup if discard.is_none() && !matches!(worktree_status(&worktree), "applied" | "no_changes") => {
      return Err(PluginError::execution("Only applied or no-change worktrees can be cleaned up."));
    }
    _ => {}
  }
  let parent = session(connection, &parent_id)?.ok_or_else(|| PluginError::execution("Parent session not found."))?;
  let parent_cwd = text(&parent, "cwd").to_string();
  if action == Action::Apply {
    if matches!(worktree_status(&worktree), "applied" | "conflict") && merge_head(Path::new(&parent_cwd)).is_some() {
      return Err(PluginError::execution(PENDING_APPLY_MESSAGE));
    }
    // A legacy "ready" flag may have been persisted before the child failed.
    if worktree_status(&worktree) != "ready" || !matches!(text(&child, "status"), "idle" | "completed") {
      return Err(PluginError::execution("Only a successfully completed subagent worktree can be applied."));
    }
    if !delivery_allows_apply(connection, &id)? {
      return Err(PluginError::execution("Only a successfully completed subagent worktree can be applied."));
    }
  }
  let next = match action {
    Action::Apply => apply_worktree(&parent_cwd, &worktree)?,
    Action::AbortApply => abort_worktree_apply(&parent_cwd, &worktree)?,
    Action::Cleanup => cleanup_worktree(&parent_cwd, &worktree)?,
  };
  let session = update_session_worktree(connection, child, &next)?;
  Ok(Outcome {
    session,
    git_event: serde_json::json!({ "cwd": parent_cwd, "kind": action.git_event_kind() }),
  })
}

struct SubagentWorktreesCapability {
  action: Action,
  app: AppHandle,
}

impl CapabilityImplementation for SubagentWorktreesCapability {
  fn execute<'a>(&'a self, context: Value) -> CapabilityFuture<'a> {
    Box::pin(async move {
      let input = context.get("input");
      let outcome = run_action_in(&connect()?, self.action, input)?;
      let _ = self.app.emit(GIT_EVENT, outcome.git_event);
      Ok(outcome.session)
    })
  }
}

pub struct SubagentWorktreesPlugin {
  app: AppHandle,
}

impl SubagentWorktreesPlugin {
  pub fn new(app: AppHandle) -> Self {
    Self { app }
  }

  fn manifest_definition() -> PluginManifest {
    PluginManifest {
      id: SUBAGENT_WORKTREES_PLUGIN_ID.to_string(),
      name: "Modus Subagent Worktrees".to_string(),
      version: env!("CARGO_PKG_VERSION").to_string(),
      author: "Modus contributors".to_string(),
      description: "Apply, abort, and clean up subagent Git worktrees into their parent workspace".to_string(),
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

impl ModusPlugin for SubagentWorktreesPlugin {
  fn manifest(&self) -> PluginManifest {
    Self::manifest_definition()
  }

  fn providers(&self) -> Vec<PluginCapabilityProvider> {
    CAPABILITIES
      .iter()
      .map(|capability| PluginCapabilityProvider {
        capability_id: (*capability).to_string(),
        capability_api_version: "1.0.0".to_string(),
        implementation: Arc::new(SubagentWorktreesCapability {
          action: match *capability {
            CAPABILITY_APPLY => Action::Apply,
            CAPABILITY_ABORT_APPLY => Action::AbortApply,
            _ => Action::Cleanup,
          },
          app: self.app.clone(),
        }),
      })
      .collect()
  }
}

#[cfg(test)]
#[path = "subagent_worktrees_tests.rs"]
mod tests;
