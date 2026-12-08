use super::*;
use crate::plugins::harness_insights::{iso_from_millis, parse_zod_offset_datetime};

const NOW_MS: i64 = 1_800_000_000_000;

fn setup() -> (rusqlite::Connection, WorkspaceSelections, String) {
  let connection = rusqlite::Connection::open_in_memory().unwrap();
  connection.pragma_update(None, "foreign_keys", true).unwrap();
  let workspace = crate::plugins::workspaces::upsert_workspace_in(&connection, "/tmp/harness-repo", true).unwrap();
  ensure_schema(&connection).unwrap();
  let selections = WorkspaceSelections::default();
  let id = workspace["id"].as_str().unwrap().to_string();
  selections.set("main", Some(id.clone()));
  (connection, selections, id)
}

fn call(kind: HarnessCapabilityKind, connection: &rusqlite::Connection, selections: &WorkspaceSelections, input: Option<Value>) -> Result<Value, String> {
  let mut context = json!({ "windowLabel": "main" });
  if let Some(input) = input {
    context["input"] = input;
  }
  handle_in(kind, connection, selections, &context, || NOW_MS).map_err(|error| error.to_string())
}

fn insight(kind: &str, run_ids: &[&str], confidence: &str, sample_count: i64) -> Value {
  json!({
    "id": format!(" {kind}:implementation "), "kind": kind, "claim": "c", "recommendation": "r", "hypothesis": true,
    "period": { "since": "s", "until": "u" }, "sampleCount": sample_count, "confidence": confidence, "limitations": [],
    "sourceRefs": run_ids.iter().map(|run_id| json!({ "runId": run_id })).collect::<Vec<_>>(),
  })
}

#[test]
fn validation_matches_zod_issue_text_and_order() {
  let (connection, selections, _) = setup();
  let scoped = "Invalid IPC payload for harness-promotions:list: ";
  for (input, issues) in [
    (None, "Invalid input: expected object, received undefined"),
    (Some(json!([])), "Invalid input: expected object, received array"),
    (Some(json!({ "workspaceId": [] })), "Invalid input: expected string, received array, Too small: expected array to have >=1 items"),
    (Some(json!({ "workspaceId": { "length": {} } })), "Invalid input: expected string, received object, Too small: expected unknown to be >=1, Too big: expected unknown to be <=128"),
    (Some(json!({ "workspaceId": { "length": "0x10" } })), "Invalid input: expected string, received object"),
    (Some(json!({ "workspaceId": { "length": [500] } })), "Invalid input: expected string, received object, Too big: expected unknown to be <=128"),
    (Some(json!({ "workspaceId": { "length": null } })), "Invalid input: expected string, received object, Too small: expected unknown to be >=1"),
    (Some(json!({ "workspaceId": "   " })), "Too small: expected string to have >=1 characters"),
  ] {
    assert_eq!(call(HarnessCapabilityKind::PromotionsList, &connection, &selections, input.clone()), Err(format!("{scoped}{issues}")), "{input:?}");
  }
  let insights = "Invalid IPC payload for harness-insights:get: ";
  for (input, issues) in [
    (json!({ "since": "2026-01-01T00:00Z" }), "Invalid ISO datetime"),
    (json!({ "since": "x", "limit": 0, "cwd": 1 }), "Invalid ISO datetime, Too small: expected number to be >=1, Unrecognized key: \"cwd\""),
    (json!({ "since": 5, "limit": "a" }), "Invalid input: expected string, received number, Invalid input: expected number, received string"),
    (json!({ "limit": 9007199254740992u64 }), "Invalid input: expected string, received undefined, Too big: expected int to be <=9007199254740991, Too big: expected number to be <=200"),
    (json!({ "since": " 2026-01-01T00:00:00Z", "workspaceId": "" }), "Too small: expected string to have >=1 characters, Invalid ISO datetime"),
    (json!({ "since": "2026-02-29T00:00:00Z", "limit": 300, "b": 1, "a": 2 }), "Invalid ISO datetime, Too big: expected number to be <=200, Unrecognized keys: \"b\", \"a\""),
    (json!({ "since": "2024-02-29T00:00:00+01:00", "limit": 1.5 }), "Invalid input: expected int, received number"),
  ] {
    assert_eq!(call(HarnessCapabilityKind::InsightsGet, &connection, &selections, Some(input.clone())), Err(format!("{insights}{issues}")), "{input}");
  }
  let promote = "Invalid IPC payload for harness-promotions:promote: ";
  let mut bad = insight("repeated_failures", &[], "x", 0);
  bad["sampleCount"] = json!(-1.5);
  bad["limitations"] = json!([1]);
  bad["sourceRefs"] = json!([{ "runId": 5, "eventId": null }]);
  bad["period"]["x"] = json!(1);
  let mut too_many = insight("repeated_failures", &[], "high", 0);
  too_many["sampleCount"] = json!(-1e300);
  too_many["limitations"] = json!((0..25).map(|index| json!(index)).collect::<Vec<_>>());
  for (input, issues) in [
    (json!({}), "Invalid input: expected object, received undefined, Invalid input: expected true".to_string()),
    (json!({ "insight": {}, "confirmedByUser": false }), "Invalid input: expected string, received undefined, Invalid input: expected string, received undefined, Invalid input: expected string, received undefined, Invalid input: expected string, received undefined, Invalid input: expected true, Invalid input: expected object, received undefined, Invalid input: expected number, received undefined, Invalid option: expected one of \"low\"|\"medium\"|\"high\", Invalid input: expected array, received undefined, Invalid input: expected array, received undefined, Invalid input: expected true".to_string()),
    (json!({ "insight": bad, "confirmedByUser": true }), "Invalid input: expected int, received number, Invalid option: expected one of \"low\"|\"medium\"|\"high\", Invalid input: expected string, received number, Invalid input: expected string, received number, Invalid input: expected string, received null".to_string()),
    (json!({ "insight": too_many, "confirmedByUser": true }), format!("Too small: expected int to be >=-9007199254740991, Too small: expected number to be >=0, {}, Too big: expected array to have <=24 items", vec!["Invalid input: expected string, received number"; 25].join(", "))),
    (json!({ "insight": null, "confirmedByUser": true }), "Invalid input: expected object, received null".to_string()),
  ] {
    assert_eq!(call(HarnessCapabilityKind::Promote, &connection, &selections, Some(input.clone())), Err(format!("{promote}{issues}")), "{input}");
  }
  assert_eq!(
    call(HarnessCapabilityKind::Reject, &connection, &selections, Some(json!({ "reason": 5 }))),
    Err("Invalid IPC payload for harness-promotions:reject: Invalid input: expected string, received undefined, Invalid input: expected string, received number".to_string())
  );
  assert_eq!(
    call(HarnessCapabilityKind::BlacklistClear, &connection, &selections, Some(json!({ "strategyCode": "   ", "clearAll": "yes" }))),
    Err("Invalid IPC payload for harness-failure-blacklist:clear: Invalid input: expected boolean, received string".to_string())
  );
}

#[test]
fn enforces_the_calling_windows_selected_workspace_after_validation() {
  let (connection, selections, id) = setup();
  let other = crate::plugins::workspaces::upsert_workspace_in(&connection, "/tmp/harness-other", true).unwrap();
  let other = other["id"].as_str().unwrap();
  let scope = Err(HARNESS_SCOPE_ERROR.to_string());
  assert_eq!(call(HarnessCapabilityKind::BlacklistList, &connection, &selections, Some(json!({ "workspaceId": other }))), scope);
  assert_eq!(call(HarnessCapabilityKind::BlacklistList, &connection, &selections, Some(json!({ "workspaceId": CHATS_WORKSPACE_ID }))), scope);
  assert_eq!(call(HarnessCapabilityKind::BlacklistList, &connection, &selections, Some(json!({ "workspaceId": format!(" {id} ") }))), Ok(json!([])));
  assert_eq!(
    call(HarnessCapabilityKind::InsightsGet, &connection, &selections, Some(json!({ "workspaceId": other, "since": "2026-01-01T00:00:00Z" }))),
    Err(INSIGHTS_SCOPE_ERROR.to_string())
  );
  selections.clear_window("main");
  assert_eq!(call(HarnessCapabilityKind::PromotionsList, &connection, &selections, Some(json!({}))), scope);
  let no_window = handle_in(HarnessCapabilityKind::InsightsGet, &connection, &selections, &json!({ "input": { "since": "2026-01-01T00:00:00Z" } }), || NOW_MS);
  assert_eq!(no_window.map_err(|error| error.to_string()), Err(INSIGHTS_SENDER_ERROR.to_string()));
  selections.set("main", Some("deleted".to_string()));
  assert_eq!(call(HarnessCapabilityKind::PromotionsList, &connection, &selections, Some(json!({}))), scope);
}

#[test]
fn promotes_lists_and_rejects_like_the_typescript_service() {
  let (connection, selections, id) = setup();
  let weak = call(HarnessCapabilityKind::Promote, &connection, &selections, Some(json!({ "insight": insight("repeated_failures", &["r1", "r1"], "low", 1), "confirmedByUser": true })));
  assert_eq!(weak, Ok(json!({ "ok": false, "reasonCodes": ["insufficient_comparable_episodes", "low_confidence", "insufficient_distinct_runs"] })));
  let listed = call(HarnessCapabilityKind::PromotionsList, &connection, &selections, None.or(Some(json!({})))).unwrap();
  assert_eq!(listed[0]["status"], json!("proposed"), "the IPC handler proposes before the gated promote");
  assert_eq!(listed[0]["evidenceRunIds"], json!(["r1"]));
  assert!(listed[0].get("promotedAt").is_none());

  let unsupported = call(HarnessCapabilityKind::Promote, &connection, &selections, Some(json!({ "insight": insight("novel", &["r1", "r2", "r3"], "medium", 3), "confirmedByUser": true })));
  assert_eq!(unsupported, Ok(json!({ "ok": false, "reasonCodes": ["unsupported_policy_kind"] })));

  let promoted = call(HarnessCapabilityKind::Promote, &connection, &selections, Some(json!({ "insight": insight("missing_verification", &["r1", "r2", "r3", "bad id"], "high", 4), "confirmedByUser": true }))).unwrap();
  let now = iso_from_millis(NOW_MS);
  let promotion_id = sha256_prefix(&format!("{id}:missing_verification:implementation:missing_verification"));
  assert_eq!(promoted["ok"], json!(true));
  assert_eq!(promoted["record"]["id"], json!(promotion_id));
  assert_eq!(promoted["record"]["status"], json!("promoted"));
  assert_eq!(promoted["record"]["promotedAt"], json!(now));
  assert_eq!(promoted["record"]["evidenceRunIds"], json!(["r1", "r2", "r3"]));
  let preference: String = connection
    .query_row("select value from app_settings where key = ?1", [format!("harness.promotion.missing_verification:{id}")], |row| row.get(0))
    .unwrap();
  assert_eq!(
    preference,
    format!(
      r#"{{"promotionId":"{promotion_id}","insightId":"missing_verification:implementation","recommendation":"r","promotedAt":"{now}","version":1,"policy":{{"version":1,"promotionId":"{promotion_id}","insightId":"missing_verification:implementation","kind":"missing_verification","effects":[{{"op":"raise_min_verification","level":"standard"}}],"source":"promoted_insight","promotedAt":"{now}"}}}}"#
    )
  );

  let rejected = call(HarnessCapabilityKind::Reject, &connection, &selections, Some(json!({ "promotionId": format!(" {promotion_id} "), "reason": "  " })));
  assert_eq!(rejected, Ok(json!({ "ok": true })));
  let row: (String, Option<String>) = connection
    .query_row("select status, rejection_reason from harness_promotions where id = ?1", [&promotion_id], |row| Ok((row.get(0)?, row.get(1)?)))
    .unwrap();
  assert_eq!(row, ("rejected".to_string(), Some(String::new())));
  let preferences: i64 = connection.query_row("select count(*) from app_settings", [], |row| row.get(0)).unwrap();
  assert_eq!(preferences, 0);
  let listed = call(HarnessCapabilityKind::PromotionsList, &connection, &selections, Some(json!({}))).unwrap();
  let record = listed.as_array().unwrap().iter().find(|record| record["id"] == json!(promotion_id)).unwrap();
  assert_eq!(record["rejectionReason"], json!(""));
  assert_eq!(record["status"], json!("rejected"));
  assert_eq!(call(HarnessCapabilityKind::Reject, &connection, &selections, Some(json!({ "promotionId": "missing" }))), Ok(json!({ "ok": false })));
}

#[test]
fn blacklist_ipc_lists_expires_and_clears_entries() {
  let (connection, selections, id) = setup();
  let insert = |entry: &str, code: &str, expires: &str, hypothesis: Option<&str>| {
    connection
      .execute(
        "insert into harness_failure_blacklist (id, workspace_id, signature, strategy_code, hypothesis_code, hit_count, first_seen_at, last_seen_at, expires_at, status, source_run_id)
         values (?1, ?2, 'sig', ?3, ?4, 2, '2026-01-01T00:00:00.000Z', ?5, ?5, 'active', null)",
        rusqlite::params![entry, id, code, hypothesis, expires],
      )
      .unwrap();
  };
  insert("a", "same_edit_retry", "2099-01-01T00:00:00.000Z", Some("h"));
  insert("b", "blind_retry", "2098-01-01T00:00:00.000Z", None);
  connection
    .execute(
      "update harness_failure_blacklist set revision_kind = 'revision', revision = 'rev1' where id = 'a'",
      [],
    )
    .unwrap();
  insert("stale", "blind_retry", "2020-01-01T00:00:00.000Z", None);
  let list = || call(HarnessCapabilityKind::BlacklistList, &connection, &selections, Some(json!({ "workspaceId": id }))).unwrap();
  let listed = list();
  assert_eq!(listed.as_array().unwrap().iter().map(|entry| entry["id"].clone()).collect::<Vec<_>>(), vec![json!("a"), json!("b")]);
  assert_eq!(listed[0]["hypothesisCode"], json!("h"));
  assert!(listed[1].get("hypothesisCode").is_none() && listed[1].get("sourceRunId").is_none());
  assert_eq!(listed[0]["hitCount"], json!(2));
  assert_eq!(listed[0]["revisionKind"], json!("revision"));
  assert_eq!(listed[0]["revision"], json!("rev1"));
  assert!(listed[1].get("revisionKind").is_none());
  let status: String = connection.query_row("select status from harness_failure_blacklist where id = 'stale'", [], |row| row.get(0)).unwrap();
  assert_eq!(status, "expired");

  let clear = |input: Value| {
    let mut payload = input.as_object().cloned().unwrap_or_default();
    payload.insert("workspaceId".to_string(), json!(id));
    call(HarnessCapabilityKind::BlacklistClear, &connection, &selections, Some(Value::Object(payload)))
  };
  assert_eq!(clear(json!({ "strategyCode": "  " })), Ok(json!({ "cleared": 0 })));
  assert_eq!(clear(json!({ "strategyCode": " Same-Edit Retry! " })), Ok(json!({ "cleared": 1 })));
  let after_strategy_clear = list();
  assert_eq!(after_strategy_clear.as_array().unwrap().iter().map(|entry| entry["id"].clone()).collect::<Vec<_>>(), vec![json!("b")]);
  assert_eq!(clear(json!({ "clearAll": false, "strategyCode": "9bad" })), Ok(json!({ "cleared": 0 })));
  assert_eq!(clear(json!({ "clearAll": true })), Ok(json!({ "cleared": 1 })));
  let after_clear_all = list();
  assert_eq!(after_clear_all, json!([]));
  assert_eq!(normalize_code("__A..b__"), Some("a_b".to_string()));
}

#[test]
fn insights_require_comparable_episodes_and_reduce_signals() {
  let (connection, selections, id) = setup();
  let since = "2026-01-01T00:00:00+01:00";
  let unknown = call(HarnessCapabilityKind::InsightsGet, &connection, &selections, Some(json!({ "since": since }))).unwrap();
  assert_eq!(unknown["evidenceState"], json!("unknown"));
  assert_eq!(unknown["period"], json!({ "since": "2025-12-31T23:00:00.000Z", "until": iso_from_millis(NOW_MS) }));
  assert_eq!(unknown["limitations"], json!(["At least 3 comparable task episodes are required; no recommendation was generated."]));

  connection
    .execute(
      "insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at) values ('s1', ?1, 't', '/tmp', 'idle', '2026-01-01', '2026-01-01')",
      [&id],
    )
    .unwrap_or_else(|_| panic!("agent_sessions columns changed"));
  for (index, run) in ["r1", "r2", "r3"].iter().enumerate() {
    let started = format!("2026-03-0{}T00:00:00.000Z", index + 1);
    connection
      .execute("insert into agent_runs (id, session_id, prompt, status, started_at) values (?1, 's1', 'p', 'failed', ?2)", [run, &started.as_str()])
      .unwrap();
    for (suffix, event_type, payload) in [
      ("route", "harness.route", format!(r#"{{"runId":"{run}","taskType":"implementation"}}"#)),
      ("fail", "run.failed", format!(r#"{{"runId":"{run}"}}"#)),
    ] {
      connection
        .execute(
          "insert into agent_events (id, session_id, type, payload_json, created_at) values (?1, 's1', ?2, ?3, ?4)",
          rusqlite::params![format!("{run}-{suffix}"), event_type, payload, started],
        )
        .unwrap();
    }
  }
  let known = call(HarnessCapabilityKind::InsightsGet, &connection, &selections, Some(json!({ "since": since, "limit": 1 }))).unwrap();
  assert_eq!(known["evidenceState"], json!("known"));
  assert_eq!(known["sampleCount"], json!(3));
  let insights = known["insights"].as_array().unwrap();
  assert_eq!(insights.len(), 1);
  assert_eq!(insights[0]["id"], json!("repeated_failures:implementation"));
  assert_eq!(insights[0]["claim"], json!("Repeated failures or retries appeared in 3 of 3 comparable implementation episodes."));
  assert_eq!(insights[0]["confidence"], json!("medium"));
  assert_eq!(insights[0]["sourceRefs"], json!([{ "runId": "r1", "eventId": "r1-fail" }, { "runId": "r2", "eventId": "r2-fail" }, { "runId": "r3", "eventId": "r3-fail" }]));
}

#[test]
fn datetime_helpers_follow_zod_and_date_semantics() {
  assert_eq!(parse_zod_offset_datetime("2026-01-01T00:00:00.1239Z").map(iso_from_millis), Some("2026-01-01T00:00:00.123Z".to_string()));
  assert_eq!(parse_zod_offset_datetime("0000-01-01T00:00:00+01:00").map(iso_from_millis), Some("-000001-12-31T23:00:00.000Z".to_string()));
  assert_eq!(parse_zod_offset_datetime("9999-12-31T23:59:59-23:59").map(iso_from_millis), Some("+010000-01-01T23:58:59.000Z".to_string()));
  for invalid in ["2026-02-29T00:00:00Z", "2024-02-29T23:59:60Z", "2024-02-29t00:00:00z", "2024-02-29T00:00:00.Z", "2024-02-29T00:00:00+2400", "2026-01-01T00:00Z"] {
    assert_eq!(parse_zod_offset_datetime(invalid), None, "{invalid}");
  }
  assert!(parse_zod_offset_datetime("2024-02-29T00:00:00.123456789-03:30").is_some());
}
