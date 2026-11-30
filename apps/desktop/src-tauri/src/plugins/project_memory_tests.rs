use super::*;
use crate::plugins::workspaces::upsert_workspace_in;

struct Fixture {
  connection: Connection,
  selections: WorkspaceSelections,
  workspace: String,
  other_workspace: String,
}

impl Fixture {
  fn new() -> Self {
    let connection = Connection::open_in_memory().unwrap();
    connection.pragma_update(None, "foreign_keys", true).unwrap();
    ensure_schema(&connection).unwrap();
    // The sidecar migration's FTS index, so deletes run through its triggers.
    connection
      .execute_batch(
        "create virtual table project_memory_search using fts5(
           title, claim, content='project_memory_records', content_rowid='rowid',
           tokenize='unicode61 remove_diacritics 2');
         create trigger trg_project_memory_search_insert after insert on project_memory_records begin
           insert into project_memory_search(rowid, title, claim) values (new.rowid, new.title, new.claim);
         end;
         create trigger trg_project_memory_search_delete after delete on project_memory_records begin
           insert into project_memory_search(project_memory_search, rowid, title, claim)
           values ('delete', old.rowid, old.title, old.claim);
         end;",
      )
      .unwrap();
    let id = |path| upsert_workspace_in(&connection, path, true).unwrap()["id"].as_str().unwrap().to_string();
    let workspace = id("/tmp/memory-a");
    let other_workspace = id("/tmp/memory-b");
    Fixture { connection, selections: WorkspaceSelections::default(), workspace, other_workspace }
  }

  fn insert(&self, id: &str, workspace_id: Option<&str>, status: &str, created_at: &str, supersedes: Option<&str>) {
    self
      .connection
      .execute(
        "insert into project_memory_records (id, scope, workspace_id, category, title, claim, status, verification,
           created_at, updated_at, supersedes_id, dedupe_key)
         values (?1, ?2, ?3, 'decision', 'Title ' || ?1, 'Claim for ' || ?1, ?4, 'agent_observed', ?5, ?5, ?6, ?1)",
        params![id, if workspace_id.is_some() { "project" } else { "global" }, workspace_id, status, created_at, supersedes],
      )
      .unwrap();
  }

  fn call(&self, action: Action, input: Option<Value>) -> Result<Value, String> {
    let mut context = json!({ "windowLabel": "main" });
    if let Some(input) = input {
      context["input"] = input;
    }
    execute_in(&self.connection, &self.selections, action, &context).map_err(|error| error.to_string())
  }

  fn select(&self, workspace_id: &str) {
    self.selections.set("main", Some(workspace_id.to_string()));
  }

  fn status(&self, id: &str) -> String {
    self
      .connection
      .query_row("select status from project_memory_records where id = ?", [id], |row| row.get(0))
      .unwrap()
  }
}

fn ids(snapshot: &Value) -> Vec<&str> {
  snapshot["memories"].as_array().unwrap().iter().map(|memory| memory["id"].as_str().unwrap()).collect()
}

#[test]
fn validates_inputs_like_the_project_memory_zod_schemas() {
  let fixture = Fixture::new();
  let cases: Vec<(Action, Option<Value>, &str)> = vec![
    (Action::SetEnabled, None, "Invalid input: expected object, received undefined"),
    (Action::SetEnabled, Some(json!([])), "Invalid input: expected object, received array"),
    (
      Action::SetEnabled,
      Some(json!({})),
      "Invalid input: expected object, received undefined, Invalid input: expected boolean, received undefined",
    ),
    (
      Action::SetEnabled,
      Some(json!({ "scope": "global" })),
      "Invalid input: expected object, received string, Invalid input: expected boolean, received undefined",
    ),
    (
      Action::SetEnabled,
      Some(json!({ "scope": { "kind": 1 } })),
      "Invalid discriminator value. Expected 'global' | 'project', Invalid input: expected boolean, received undefined",
    ),
    (
      Action::SetEnabled,
      Some(json!({ "scope": { "kind": "global", "workspaceId": "w" }, "enabled": true })),
      "Unrecognized key: \"workspaceId\"",
    ),
    (
      Action::SetEnabled,
      Some(json!({ "scope": { "kind": "project" }, "enabled": true })),
      "Invalid input: expected string, received undefined",
    ),
    (
      Action::SetEnabled,
      Some(json!({ "scope": { "kind": "project", "workspaceId": "  " }, "enabled": true })),
      "Too small: expected string to have >=1 characters",
    ),
    (
      Action::SetEnabled,
      Some(json!({ "scope": { "kind": "project", "workspaceId": [] }, "enabled": true })),
      "Invalid input: expected string, received array, Too small: expected array to have >=1 items",
    ),
    (
      Action::SetEnabled,
      Some(json!({ "scope": { "kind": "project", "workspaceId": " w ", "x": 1 }, "enabled": false })),
      "Unrecognized key: \"x\"",
    ),
    (
      Action::SetEnabled,
      Some(json!({ "scope": { "kind": "global" }, "enabled": null })),
      "Invalid input: expected boolean, received null",
    ),
    (
      Action::SetEnabled,
      Some(json!({ "extra": 1 })),
      "Invalid input: expected object, received undefined, Invalid input: expected boolean, received undefined, Unrecognized key: \"extra\"",
    ),
    (
      Action::SetEnabled,
      Some(json!({ "scope": { "kind": "x" }, "enabled": 1, "extra": 1 })),
      "Invalid discriminator value. Expected 'global' | 'project', Invalid input: expected boolean, received number, Unrecognized key: \"extra\"",
    ),
    (Action::Verify, Some(Value::Null), "Invalid input: expected object, received null"),
    (Action::Verify, Some(json!({})), "Invalid input: expected string, received undefined"),
    (Action::MarkObsolete, Some(json!({ "memoryId": " " })), "Too small: expected string to have >=1 characters"),
    (Action::Delete, Some(json!({ "memoryId": null })), "Invalid input: expected string, received null"),
    (
      Action::Delete,
      Some(json!({ "memoryId": [] })),
      "Invalid input: expected string, received array, Too small: expected array to have >=1 items",
    ),
    (Action::Verify, Some(json!({ "memoryId": "m", "x": 1 })), "Unrecognized key: \"x\""),
    (
      Action::Verify,
      Some(json!({ "x": 1 })),
      "Invalid input: expected string, received undefined, Unrecognized key: \"x\"",
    ),
    (Action::Snapshot, Some(json!({ "workspaceId": "" })), "Too small: expected string to have >=1 characters"),
    (Action::Snapshot, Some(json!({ "workspaceId": "w", "extra": true })), "Unrecognized key: \"extra\""),
  ];
  for (action, input, issues) in cases {
    assert_eq!(
      fixture.call(action, input.clone()),
      Err(format!("Invalid IPC payload for {}: {issues}", action.channel())),
      "{input:?}"
    );
  }
}

#[test]
fn snapshot_requires_the_window_selection_and_filters_the_inbox() {
  let fixture = Fixture::new();
  let (a, b) = (fixture.workspace.clone(), fixture.other_workspace.clone());
  fixture.insert("global-old", None, "active", "2026-01-01T00:00:00.000Z", None);
  fixture.insert("project-a", Some(&a), "candidate", "2026-01-02T00:00:00.000Z", None);
  fixture.insert("project-b", Some(&b), "candidate", "2026-01-03T00:00:00.000Z", None);

  let global = fixture.call(Action::Snapshot, Some(json!({}))).unwrap();
  assert_eq!((global["globalEnabled"].clone(), global["projectEnabled"].clone()), (json!(true), json!(true)));
  assert_eq!(ids(&global), ["global-old"]);

  assert_eq!(fixture.call(Action::Snapshot, Some(json!({ "workspaceId": "missing" }))), Err("Workspace not found.".into()));
  assert_eq!(
    fixture.call(Action::Snapshot, Some(json!({ "workspaceId": a }))),
    Err("Workspace is outside the current selection.".into())
  );
  fixture.select(&a);
  let scoped = fixture.call(Action::Snapshot, Some(json!({ "workspaceId": format!(" {a} ") }))).unwrap();
  assert_eq!(ids(&scoped), ["project-a", "global-old"]);
  assert_eq!(scoped["memories"][0]["scope"], json!({ "kind": "project", "workspaceId": a }));
  assert_eq!(
    fixture.call(Action::Snapshot, Some(json!({ "workspaceId": b }))),
    Err("Workspace is outside the current selection.".into())
  );

  let inbox = fixture.call(Action::Snapshot, Some(json!({ "workspaceId": "modus-inbox-chats" }))).unwrap();
  assert_eq!(inbox["projectEnabled"], json!(false));
  assert_eq!(ids(&inbox), ["global-old"]);
}

#[test]
fn snapshot_records_match_the_renderer_dto() {
  let fixture = Fixture::new();
  fixture.insert("global", None, "active", "2026-01-01T00:00:00.000Z", None);
  fixture
    .connection
    .execute_batch(
      "update project_memory_records set last_verified_at = '2026-01-04T00:00:00.000Z', supersedes_id = null where id = 'global';
       insert into project_memory_evidence (id, memory_id, kind, run_id, path, branch, task_ref, detached)
         values ('e1', 'global', 'file', 'run-1', 'src/a.ts', '', null, 1);
       insert into project_memory_evidence (id, memory_id, kind, run_id, user_message_id, external_reference_json)
         values ('e2', 'global', 'external_reference', 'run-2', 'ignored', '{\"url\":\"https://example.com/\",\"origin\":\"agent_supplied_unverified\"}');",
    )
    .unwrap();
  let snapshot = fixture.call(Action::Snapshot, Some(json!({}))).unwrap();
  assert_eq!(
    snapshot["memories"][0],
    json!({
      "id": "global",
      "scope": { "kind": "global" },
      "category": "decision",
      "title": "Title global",
      "claim": "Claim for global",
      "status": "active",
      "verification": "agent_observed",
      "createdAt": "2026-01-01T00:00:00.000Z",
      "updatedAt": "2026-01-01T00:00:00.000Z",
      "lastVerifiedAt": "2026-01-04T00:00:00.000Z",
      "evidence": [
        { "kind": "file", "runId": "run-1", "path": "src/a.ts", "detached": true },
        {
          "kind": "external_reference",
          "externalReference": { "url": "https://example.com/", "origin": "agent_supplied_unverified" },
          "runId": "run-2"
        }
      ]
    })
  );
}

#[test]
fn set_enabled_upserts_settings_inside_the_selected_project() {
  let fixture = Fixture::new();
  let a = fixture.workspace.clone();
  let global = fixture.call(Action::SetEnabled, Some(json!({ "scope": { "kind": "global" }, "enabled": false }))).unwrap();
  assert_eq!(global["globalEnabled"], json!(false));
  let global = fixture.call(Action::SetEnabled, Some(json!({ "scope": { "kind": "global" }, "enabled": true }))).unwrap();
  assert_eq!(global["globalEnabled"], json!(true));

  let project = |workspace_id: &str| Some(json!({ "scope": { "kind": "project", "workspaceId": workspace_id }, "enabled": false }));
  assert_eq!(
    fixture.call(Action::SetEnabled, project("modus-inbox-chats")),
    Err("Project memory is unavailable for the Chats inbox.".into())
  );
  assert_eq!(fixture.call(Action::SetEnabled, project("missing")), Err("Workspace not found.".into()));
  assert_eq!(fixture.call(Action::SetEnabled, project(&a)), Err(OUTSIDE_SCOPE.into()));
  fixture.select(&a);
  let snapshot = fixture.call(Action::SetEnabled, project(&a)).unwrap();
  assert_eq!((snapshot["globalEnabled"].clone(), snapshot["projectEnabled"].clone()), (json!(true), json!(false)));
  let rows: i64 = fixture.connection.query_row("select count(*) from project_memory_settings", [], |row| row.get(0)).unwrap();
  assert_eq!(rows, 2);
}

#[test]
fn verify_activates_supersedes_and_records_events() {
  let fixture = Fixture::new();
  let a = fixture.workspace.clone();
  fixture.insert("old", Some(&a), "active", "2026-01-01T00:00:00.000Z", None);
  fixture.insert("new", Some(&a), "candidate", "2026-01-02T00:00:00.000Z", Some("old"));
  fixture.insert("global", None, "obsolete", "2026-01-03T00:00:00.000Z", None);

  let verify = |memory_id: &str| fixture.call(Action::Verify, Some(json!({ "memoryId": memory_id })));
  assert_eq!(verify("missing"), Err("Project memory not found.".into()));
  assert_eq!(verify("new"), Err(OUTSIDE_SCOPE.into()));
  fixture.select(&fixture.other_workspace);
  assert_eq!(verify("new"), Err(OUTSIDE_SCOPE.into()));
  fixture.select(&a);

  let snapshot = verify(" new ").unwrap();
  assert_eq!(ids(&snapshot), ["global", "new", "old"]);
  assert_eq!((fixture.status("new"), fixture.status("old")), ("active".into(), "superseded".into()));
  let (verification, verified_at): (String, Option<String>) = fixture
    .connection
    .query_row("select verification, last_verified_at from project_memory_records where id = 'new'", [], |row| {
      Ok((row.get(0)?, row.get(1)?))
    })
    .unwrap();
  assert_eq!(verification, "parent_verified");
  assert!(verified_at.is_some());
  let events: Vec<(String, String, String, String, String)> = fixture
    .connection
    .prepare("select memory_id, from_status, to_status, actor, reason from project_memory_events order by rowid")
    .unwrap()
    .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)))
    .unwrap()
    .collect::<rusqlite::Result<_>>()
    .unwrap();
  assert_eq!(
    events,
    [
      ("old".into(), "active".into(), "superseded".into(), "user".into(), "Superseded by new".into()),
      ("new".into(), "candidate".into(), "active".into(), "user".into(), "Explicitly verified".into()),
    ]
  );

  assert_eq!(verify("new"), Err("Illegal project memory transition: active → active".into()));
  assert_eq!(verify("global"), Err("Illegal project memory transition: obsolete → active".into()));
}

#[test]
fn failed_supersede_rolls_back_the_verification() {
  let fixture = Fixture::new();
  let a = fixture.workspace.clone();
  fixture.insert("old", Some(&a), "obsolete", "2026-01-01T00:00:00.000Z", None);
  fixture.insert("new", None, "candidate", "2026-01-02T00:00:00.000Z", Some("old"));
  assert_eq!(
    fixture.call(Action::Verify, Some(json!({ "memoryId": "new" }))),
    Err("Illegal project memory transition: obsolete → superseded".into())
  );
  assert_eq!(fixture.status("new"), "candidate");
}

#[test]
fn mark_obsolete_and_delete_return_the_memory_workspace_snapshot() {
  let fixture = Fixture::new();
  let a = fixture.workspace.clone();
  fixture.insert("project", Some(&a), "active", "2026-01-02T00:00:00.000Z", None);
  fixture.insert("global", None, "candidate", "2026-01-01T00:00:00.000Z", None);
  fixture
    .connection
    .execute("insert into project_memory_evidence (id, memory_id, kind) values ('e', 'project', 'run')", [])
    .unwrap();

  assert_eq!(fixture.call(Action::MarkObsolete, Some(json!({ "memoryId": "project" }))), Err(OUTSIDE_SCOPE.into()));
  fixture.select(&a);
  let snapshot = fixture.call(Action::MarkObsolete, Some(json!({ "memoryId": "project" }))).unwrap();
  assert_eq!(ids(&snapshot), ["project", "global"]);
  assert_eq!(fixture.status("project"), "obsolete");
  assert_eq!(
    fixture.call(Action::MarkObsolete, Some(json!({ "memoryId": "project" }))),
    Err("Illegal project memory transition: obsolete → obsolete".into())
  );

  let snapshot = fixture.call(Action::Delete, Some(json!({ "memoryId": "project" }))).unwrap();
  assert_eq!(ids(&snapshot), ["global"]);
  let evidence: i64 = fixture.connection.query_row("select count(*) from project_memory_evidence", [], |row| row.get(0)).unwrap();
  assert_eq!(evidence, 0);

  fixture.selections.set("main", None);
  let snapshot = fixture.call(Action::Delete, Some(json!({ "memoryId": "global" }))).unwrap();
  assert_eq!(snapshot["memories"], json!([]));
  assert_eq!(fixture.call(Action::Delete, Some(json!({ "memoryId": "global" }))), Err("Project memory not found.".into()));
}

#[test]
fn memories_of_removed_or_inbox_workspaces_are_out_of_scope() {
  let fixture = Fixture::new();
  fixture.connection.execute_batch("pragma foreign_keys = off").unwrap();
  fixture.insert("orphan", Some("removed"), "active", "2026-01-01T00:00:00.000Z", None);
  fixture.insert("inbox", Some(CHATS_WORKSPACE_ID), "active", "2026-01-01T00:00:00.000Z", None);
  fixture.select("removed");
  assert_eq!(fixture.call(Action::Delete, Some(json!({ "memoryId": "orphan" }))), Err("Workspace not found.".into()));
  fixture.select(CHATS_WORKSPACE_ID);
  assert_eq!(fixture.call(Action::Delete, Some(json!({ "memoryId": "inbox" }))), Err(OUTSIDE_SCOPE.into()));
}

#[test]
fn requires_the_command_window_envelope() {
  let fixture = Fixture::new();
  let error = execute_in(&fixture.connection, &fixture.selections, Action::Snapshot, &json!({ "input": {} }))
    .unwrap_err()
    .to_string();
  assert_eq!(error, "project-memory:snapshot requires a calling window");
}

#[test]
fn transitions_take_the_write_lock_before_reading_status() {
  let path = std::env::temp_dir().join(format!("modus-project-memory-lock-{}.sqlite", crate::plugins::uuid::random_uuid()));
  let holder = Connection::open(&path).unwrap();
  let contender = Connection::open(&path).unwrap();
  contender.busy_timeout(std::time::Duration::ZERO).unwrap();
  let lock = crate::plugins::sqlite::immediate_transaction(&holder).unwrap();
  let mut read = false;
  assert!(in_transaction(&contender, || {
    read = true;
    Ok(())
  })
  .is_err());
  assert!(!read, "status must not be read before the write lock is held");
  drop(lock);
  let _ = std::fs::remove_file(&path);
}
