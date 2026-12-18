use super::*;
use serde_json::json;
use std::process::Command;

fn sh_git(cwd: &Path, args: &[&str]) {
  let status = Command::new("git")
    .args(["-c", "user.name=Modus", "-c", "user.email=modus@example.com", "-c", "commit.gpgsign=false"])
    .args(args)
    .current_dir(cwd)
    .env("GIT_EDITOR", "true")
    .output()
    .unwrap();
  assert!(status.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&status.stderr));
}

fn temp_repo(name: &str) -> PathBuf {
  let dir = std::env::temp_dir().join(format!("modus-subagent-worktrees-{name}-{}", std::process::id()));
  let _ = std::fs::remove_dir_all(&dir);
  std::fs::create_dir_all(&dir).unwrap();
  let dir = dir.canonicalize().unwrap();
  sh_git(&dir, &["init", "-q", "-b", "main"]);
  std::fs::write(dir.join("a.txt"), "base\n").unwrap();
  sh_git(&dir, &["add", "."]);
  sh_git(&dir, &["commit", "-q", "-m", "base"]);
  std::fs::create_dir_all(dir.join(".git/info")).unwrap();
  std::fs::write(dir.join(".git/info/exclude"), ".modus/worktrees/\n").unwrap();
  dir
}

/// Creates a managed worktree on `modus/child` with one commit changing `a.txt`.
fn child_worktree(repo: &Path, contents: &str) -> PathBuf {
  let path = repo.join(".modus/worktrees/child");
  sh_git(repo, &["worktree", "add", "-q", "-b", "modus/child", path.to_str().unwrap()]);
  std::fs::write(path.join("a.txt"), contents).unwrap();
  sh_git(&path, &["commit", "-q", "-am", "child"]);
  path
}

fn database(parent_cwd: &str, worktree_path: &str, status: &str) -> rusqlite::Connection {
  let connection = rusqlite::Connection::open_in_memory().unwrap();
  crate::plugins::agent_sessions::ensure_schema(&connection).unwrap();
  for column in [
    "parent_session_id",
    "subagent_worktree_path",
    "subagent_worktree_branch",
    "subagent_worktree_base_sha",
    "subagent_integration_status",
    "subagent_changed_files_json",
    "subagent_conflict_files_json",
  ] {
    crate::plugins::agent_sessions::add_column_if_missing(&connection, "agent_sessions", column, "text").unwrap();
  }
  connection
    .execute(
      "insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at)
       values ('w', ?1, 'repo', 1, 'now', 'now')",
      [parent_cwd],
    )
    .unwrap();
  connection
    .execute(
      "insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at)
       values ('parent', 'w', 'parent', ?1, 'idle', 'now', 'now')",
      [parent_cwd],
    )
    .unwrap();
  connection
    .execute(
      "insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at, parent_session_id,
         subagent_worktree_path, subagent_worktree_branch, subagent_worktree_base_sha,
         subagent_integration_status, subagent_changed_files_json)
       values ('child', 'w', 'child', ?1, 'idle', 'now', 'now', 'parent', ?1, 'modus/child', 'base-sha', ?2,
         '[\"a.txt\"]')",
      [worktree_path, status],
    )
    .unwrap();
  connection.execute_batch(
    "alter table agent_events add column run_id generated always as
       (case when json_valid(payload_json) then json_extract(payload_json, '$.runId') end) virtual;
     create table agent_runs (id text, session_id text, status text, started_at text);
     insert into agent_runs values ('run-1', 'child', 'completed', 'now');"
  ).unwrap();
  connection
}

fn raw_worktree_columns(connection: &rusqlite::Connection) -> Vec<Option<String>> {
  connection
    .query_row(
      "select cwd, subagent_worktree_path, subagent_worktree_branch, subagent_worktree_base_sha,
         subagent_integration_status, subagent_changed_files_json, subagent_conflict_files_json
       from agent_sessions where id = 'child'",
      [],
      |row| (0..7).map(|index| row.get::<_, Option<String>>(index)).collect(),
    )
    .unwrap()
}

fn run(connection: &rusqlite::Connection, action: Action, input: Value) -> PluginResult<Outcome> {
  run_action_in(connection, action, Some(&input))
}

fn error(result: PluginResult<Outcome>) -> String {
  match result {
    Ok(outcome) => panic!("expected error, got {}", outcome.session),
    Err(error) => error.to_string(),
  }
}

#[test]
fn validates_session_id_like_session_id_schema() {
  let channel = CHANNEL_APPLY;
  let message = |input: Option<Value>| session_id_input(input.as_ref(), channel).unwrap_err().to_string();
  assert_eq!(session_id_input(Some(&json!("  child\u{feff} ")), channel).unwrap(), "child");
  assert_eq!(
    message(None),
    "Invalid IPC payload for agent:apply-subagent-worktree: Invalid input: expected string, received undefined"
  );
  assert_eq!(
    message(Some(json!(null))),
    "Invalid IPC payload for agent:apply-subagent-worktree: Invalid input: expected string, received null"
  );
  assert_eq!(
    message(Some(json!(" \t"))),
    "Invalid IPC payload for agent:apply-subagent-worktree: Too small: expected string to have >=1 characters"
  );
  assert_eq!(
    message(Some(json!([]))),
    "Invalid IPC payload for agent:apply-subagent-worktree: Invalid input: expected string, received array, Too small: expected array to have >=1 items"
  );
  assert_eq!(
    message(Some(json!({ "id": "child" }))),
    "Invalid IPC payload for agent:apply-subagent-worktree: Invalid input: expected string, received object"
  );
  assert_eq!(
    message(Some(json!(1))),
    "Invalid IPC payload for agent:apply-subagent-worktree: Invalid input: expected string, received number"
  );
}

#[test]
fn rejects_missing_subagent_worktree_and_parent_in_order() {
  let connection = database("/nowhere", "/nowhere/.modus/worktrees/child", "ready");
  for action in [Action::Apply, Action::AbortApply, Action::Cleanup] {
    assert_eq!(error(run(&connection, action, json!("missing"))), "Subagent worktree not found.");
    assert_eq!(error(run(&connection, action, json!("parent"))), "Subagent worktree not found.");
  }
  assert_eq!(
    error(run(&connection, Action::AbortApply, json!("child"))),
    "Only applied or conflicted worktree applies can be aborted."
  );
  assert_eq!(
    error(run(&connection, Action::Cleanup, json!("child"))),
    "Only applied or no-change worktrees can be cleaned up."
  );
  connection.execute("update agent_sessions set parent_session_id = 'gone' where id = 'child'", []).unwrap();
  assert_eq!(error(run(&connection, Action::Apply, json!("child"))), "Parent session not found.");
  connection.execute("update agent_sessions set parent_session_id = '' where id = 'child'", []).unwrap();
  assert_eq!(error(run(&connection, Action::Apply, json!("child"))), "Subagent worktree not found.");
}

#[test]
fn apply_abort_reapply_and_cleanup_round_trip() {
  let repo = temp_repo("round-trip");
  let worktree = child_worktree(&repo, "child\n");
  let repo_text = repo.to_string_lossy().to_string();
  let worktree_text = worktree.to_string_lossy().to_string();
  let connection = database(&repo_text, &worktree_text, "ready");

  let applied = run(&connection, Action::Apply, json!(" child ")).unwrap();
  assert_eq!(applied.git_event, json!({ "cwd": repo_text, "kind": "index" }));
  assert_eq!(
    applied.session["subagentWorktree"],
    json!({ "path": worktree_text, "branch": "modus/child", "baseSha": "base-sha",
            "integrationStatus": "applied", "changedFiles": ["a.txt"] })
  );
  assert_eq!(
    raw_worktree_columns(&connection),
    vec![
      Some(worktree_text.clone()),
      Some(worktree_text.clone()),
      Some("modus/child".into()),
      Some("base-sha".into()),
      Some("applied".into()),
      Some("[\"a.txt\"]".into()),
      None,
    ]
  );
  assert_eq!(error(run(&connection, Action::Apply, json!("child"))), PENDING_APPLY_MESSAGE);
  assert_eq!(
    error(run(&connection, Action::Cleanup, json!("child"))),
    "Commit or abort the pending worktree apply before cleanup."
  );

  let aborted = run(&connection, Action::AbortApply, json!("child")).unwrap();
  assert_eq!(aborted.git_event, json!({ "cwd": repo_text, "kind": "index" }));
  assert_eq!(aborted.session["subagentWorktree"]["integrationStatus"], "ready");
  assert_eq!(error(run(&connection, Action::AbortApply, json!("child"))).as_str(), "Only applied or conflicted worktree applies can be aborted.");
  assert!(run_git_safe(&repo, &["rev-parse", "--verify", "MERGE_HEAD"]).is_empty());

  run(&connection, Action::Apply, json!("child")).unwrap();
  sh_git(&repo, &["commit", "-q", "--no-edit"]);
  let cleaned = run(&connection, Action::Cleanup, json!("child")).unwrap();
  assert_eq!(cleaned.git_event, json!({ "cwd": repo_text, "kind": "refs" }));
  assert_eq!(cleaned.session["subagentWorktree"]["integrationStatus"], "cleaned");
  assert_eq!(cleaned.session["subagentWorktree"]["changedFiles"], json!(["a.txt"]));
  assert!(!worktree.exists());
  assert!(run_git_safe(&repo, &["rev-parse", "--verify", "modus/child"]).is_empty());
  let _ = std::fs::remove_dir_all(&repo);
}

#[test]
fn apply_requires_clean_workspace_and_reports_conflicts() {
  let repo = temp_repo("conflict");
  let worktree = child_worktree(&repo, "child\n");
  let repo_text = repo.to_string_lossy().to_string();
  let connection = database(&repo_text, &worktree.to_string_lossy(), "ready");

  std::fs::write(repo.join("a.txt"), "dirty\n").unwrap();
  assert_eq!(error(run(&connection, Action::Apply, json!("child"))), "Apply requires a clean main workspace.");
  sh_git(&repo, &["commit", "-q", "-am", "parent"]);

  let conflicted = run(&connection, Action::Apply, json!("child")).unwrap();
  assert_eq!(conflicted.git_event, json!({ "cwd": repo_text, "kind": "index" }));
  let info = &conflicted.session["subagentWorktree"];
  assert_eq!(info["integrationStatus"], "conflict");
  assert_eq!(info["conflictFiles"], json!(["a.txt"]));
  assert_eq!(info["changedFiles"], json!(["a.txt"]));
  assert_eq!(raw_worktree_columns(&connection)[6].as_deref(), Some("[\"a.txt\"]"));

  let aborted = run(&connection, Action::AbortApply, json!("child")).unwrap();
  assert_eq!(aborted.session["subagentWorktree"].get("conflictFiles"), None);
  assert_eq!(raw_worktree_columns(&connection)[6], None);
  let _ = std::fs::remove_dir_all(&repo);
}

#[test]
fn apply_rejects_incomplete_or_legacy_ready_after_failure_before_git() {
  let expected = "Only a successfully completed subagent worktree can be applied.";
  for state in ["running", "incomplete", "no_changes", "conflict", "cleaned"] {
    let connection = database("/nowhere", "/nowhere/.modus/worktrees/child", state);
    assert_eq!(error(run(&connection, Action::Apply, json!("child"))), expected);
  }
  let connection = database("/nowhere", "/nowhere/.modus/worktrees/child", "ready");
  for state in ["failed", "cancelled", "blocked", "running"] {
    connection.execute("insert into agent_runs values ('later','child',?1,'now')", [state]).unwrap();
    assert_eq!(error(run(&connection, Action::Apply, json!("child"))), expected);
    connection.execute("delete from agent_runs where id = 'later'", []).unwrap();
  }
  connection.execute("delete from agent_runs", []).unwrap();
  assert_eq!(error(run(&connection, Action::Apply, json!("child"))), expected);
}

#[test]
fn guards_git_preconditions() {
  let connection = database("/definitely/not/a/repo", "/definitely/not/a/repo/.modus/worktrees/child", "applied");
  assert_eq!(error(run(&connection, Action::Apply, json!("child"))), "Only a successfully completed subagent worktree can be applied.");
  let ready = database("/definitely/not/a/repo", "/definitely/not/a/repo/.modus/worktrees/child", "ready");
  assert_eq!(error(run(&ready, Action::Apply, json!("child"))), "Worktree apply requires a Git repository.");
  assert_eq!(error(run(&connection, Action::AbortApply, json!("child"))), "No pending worktree apply to abort.");
  assert_eq!(error(run(&connection, Action::Cleanup, json!("child"))), "Worktree cleanup requires a Git repository.");

  let repo = temp_repo("guards");
  assert!(assert_managed_worktree_path(&repo, &repo.join(".modus/worktrees/child").to_string_lossy()).is_ok());
  for outside in [repo.join(".modus/worktrees"), repo.join(".modus/other"), repo.join(".modus/worktrees/../x")] {
    assert_eq!(
      assert_managed_worktree_path(&repo, &outside.to_string_lossy()).unwrap_err().to_string(),
      "Refusing to manage a worktree outside .modus/worktrees."
    );
  }
  let _ = std::fs::remove_dir_all(&repo);
}

#[test]
fn worktree_updates_never_write_back_the_session_cwd() {
  let connection = database("/repo", "/repo/.modus/worktrees/child", "pending");
  connection
    .execute_batch(
      "create trigger forbid_cwd_write before update of cwd on agent_sessions
       begin select raise(abort, 'cwd written'); end;",
    )
    .unwrap();
  let child = session(&connection, "child").unwrap().unwrap();
  let updated = update_session_worktree(
    &connection,
    child,
    &json!({ "path": "/repo/.modus/worktrees/child", "branch": "modus/child", "baseSha": "base-sha", "integrationStatus": "applied", "changedFiles": [], "conflictFiles": [] }),
  )
  .unwrap();
  assert_eq!(updated["cwd"], json!("/repo/.modus/worktrees/child"));
  let status: String = connection
    .query_row("select subagent_integration_status from agent_sessions where id = 'child'", [], |row| row.get(0))
    .unwrap();
  assert_eq!(status, "applied");
}

#[test]
fn partial_checkout_requires_explicit_matching_confirmation_and_a_stopped_child() {
  let repo = temp_repo("discard");
  let worktree = child_worktree(&repo, "work in progress\n");
  std::fs::write(worktree.join("unsaved.txt"), "partial").unwrap();
  let connection = database(&repo.to_string_lossy(), &worktree.to_string_lossy(), "incomplete");
  let confirm = json!({"sessionId":"child", "discardIncompleteBranch":"modus/child"});
  assert!(run(&connection, Action::Cleanup, json!("child")).is_err());
  assert!(run(&connection, Action::Cleanup, confirm.clone()).is_err());
  connection.execute("update agent_sessions set status='error' where id='child'", []).unwrap();
  assert!(run(&connection, Action::Cleanup, json!({"sessionId":"child", "discardIncompleteBranch":"modus/different"})).is_err());
  connection.execute("update agent_runs set status='running'", []).unwrap();
  assert!(run(&connection, Action::Cleanup, confirm.clone()).is_err());
  assert!(worktree.join("unsaved.txt").exists());
  connection.execute("update agent_runs set status='failed'", []).unwrap();
  let cleaned = run(&connection, Action::Cleanup, confirm).unwrap();
  assert_eq!(cleaned.session["subagentWorktree"]["integrationStatus"], "cleaned");
  assert!(!worktree.exists());
  assert_eq!(std::fs::read_to_string(repo.join("a.txt")).unwrap(), "base\n");
  let _ = std::fs::remove_dir_all(&repo);
}

#[test]
fn a_completed_turn_never_overrides_failed_qa_or_declined_delivery() {
  let connection = database("/nowhere", "/nowhere/.modus/worktrees/child", "ready");
  let record = |id: &str, kind: &str, payload: Value| {
    connection.execute(
      "insert into agent_events (id, session_id, type, payload_json, created_at) values (?1,'child',?2,?3,'now')",
      rusqlite::params![id, kind, payload.to_string()],
    ).unwrap();
  };
  record("1", "harness.qa", json!({"runId":"older", "result":{"required":true,"status":"failed"}}));
  assert!(delivery_allows_apply(&connection, "child").unwrap());
  record("2", "run.completed", json!({"runId":"run-1","delivery":{"status":"verification_failed"}}));
  assert!(!delivery_allows_apply(&connection, "child").unwrap());
  record("3", "run.completed", json!({"runId":"run-1","delivery":{"status":"accepted"}}));
  record("4", "harness.qa", json!({"runId":"run-1","result":{"required":true,"status":"failed"}}));
  assert!(!delivery_allows_apply(&connection, "child").unwrap());
  record("5", "harness.qa", json!({"runId":"run-1","result":{"required":true,"status":"passed"}}));
  assert!(delivery_allows_apply(&connection, "child").unwrap());
}
