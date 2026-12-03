use super::*;
use serde_json::json;

fn database() -> rusqlite::Connection {
  let connection = rusqlite::Connection::open_in_memory().unwrap();
  ensure_schema(&connection).unwrap();
  connection
    .execute_batch(
      "insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at)
         values ('w', '/repo', 'repo', 1, 'now', 'now');
       insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at)
         values ('s', 'w', 'chat', '/repo', 'idle', 'now', 'now');",
    )
    .unwrap();
  connection
}

fn record_raw(connection: &rusqlite::Connection, event_type: &str, payload_json: &str) -> i64 {
  let count: i64 = connection.query_row("select count(*) from agent_events", [], |row| row.get(0)).unwrap();
  connection
    .execute(
      "insert into agent_events (id, session_id, type, payload_json, created_at) values (?, 's', ?, ?, ?)",
      rusqlite::params![format!("e{}", count + 1), event_type, payload_json, format!("2024-01-01T00:00:{:02}.000Z", count % 60)],
    )
    .unwrap();
  connection.last_insert_rowid()
}

fn record(connection: &rusqlite::Connection, mut payload: Value) -> i64 {
  payload.as_object_mut().unwrap().entry("sessionId").or_insert(json!("s"));
  let event_type = payload["type"].as_str().unwrap().to_string();
  record_raw(connection, &event_type, &payload.to_string())
}

fn request(options: Value) -> Value {
  json!({ "sessionId": " s ", "options": options })
}

fn page(connection: &rusqlite::Connection, options: Value) -> Value {
  let (session_id, options) = parse_request(&request(options)).unwrap();
  list_page(connection, &session_id, &options).unwrap()
}

fn page_error(connection: &rusqlite::Connection, options: Value) -> String {
  let (session_id, options) = parse_request(&request(options)).unwrap();
  list_page(connection, &session_id, &options).unwrap_err().to_string()
}

fn cursors(page: &Value) -> Vec<i64> {
  page["events"].as_array().unwrap().iter().map(|item| item["event"]["eventCursor"].as_i64().unwrap()).collect()
}

fn types(events: &Value) -> Vec<String> {
  events.as_array().unwrap().iter().map(|item| item["event"]["type"].as_str().unwrap().to_string()).collect()
}

fn validation_error(input: Value) -> String {
  parse_request(&input).unwrap_err().to_string()
}

#[test]
fn validation_matches_the_strict_ipc_schema() {
  let prefix = "Invalid IPC payload for agent:list-event-page: ";
  let options = |options: Value| json!({ "sessionId": "a", "options": options });
  let cases = [
    (Value::Null, "Invalid input: expected object, received null"),
    (json!("x"), "Invalid input: expected object, received string"),
    (json!([]), "Invalid input: expected object, received array"),
    (json!({}), "Invalid input: expected string, received undefined, Invalid input"),
    (json!({ "sessionId": "", "options": {} }), "Too small: expected string to have >=1 characters"),
    (json!({ "sessionId": "  ", "options": {} }), "Too small: expected string to have >=1 characters"),
    (json!({ "sessionId": 1, "options": {} }), "Invalid input: expected string, received number"),
    (json!({ "sessionId": "a" }), "Invalid input"),
    (json!({ "sessionId": "a", "options": {}, "extra": 1 }), "Unrecognized key: \"extra\""),
    (json!({ "sessionId": "", "options": null, "z": 1 }), "Too small: expected string to have >=1 characters, Invalid input, Unrecognized key: \"z\""),
    (json!({ "sessionId": "", "options": { "afterCursor": -1 }, "z": 1 }), "Too small: expected string to have >=1 characters, Too small: expected number to be >=0, Unrecognized key: \"z\""),
    (json!({ "sessionId": "a", "options": { "direction": "backward", "q": 1 }, "z": 1 }), "Unrecognized key: \"q\", Unrecognized key: \"z\""),
    (options(json!({ "direction": "backward", "runId": "r" })), "Unrecognized key: \"runId\""),
    (options(json!({ "beforeCursor": 1 })), "Unrecognized key: \"beforeCursor\""),
    (options(json!({ "limit": 257 })), "Too big: expected number to be <=256"),
    (options(json!({ "limit": 0 })), "Too small: expected number to be >=1"),
    (options(json!({ "limit": 1.5 })), "Invalid input"),
    (options(json!({ "limit": "2" })), "Invalid input"),
    (options(json!({ "limit": 9_007_199_254_740_992_u64 })), "Too big: expected int to be <=9007199254740991, Too big: expected number to be <=256"),
    (options(json!({ "afterCursor": -1 })), "Too small: expected number to be >=0"),
    (options(json!({ "afterCursor": 1.5 })), "Invalid input"),
    (options(json!({ "afterCursor": 9_007_199_254_740_992_u64 })), "Too big: expected int to be <=9007199254740991, Too big: expected int to be <=9007199254740991"),
    (options(json!({ "afterCursor": -1e300 })), "Too small: expected int to be >=-9007199254740991, Too small: expected int to be >=-9007199254740991, Too small: expected number to be >=0"),
    (options(json!({ "direction": "backward", "beforeCursor": -1 })), "Too small: expected number to be >=0"),
    (options(json!({ "direction": "backward", "afterCursor": 1, "limit": 0 })), "Too small: expected number to be >=1, Unrecognized key: \"afterCursor\""),
    (options(json!({ "afterCursor": -1, "q": 1, "runId": "" })), "Too small: expected number to be >=0, Too small: expected string to have >=1 characters, Unrecognized key: \"q\""),
    (options(json!({ "runId": "x".repeat(129) })), "Too big: expected string to have <=128 characters"),
    (options(json!({ "runId": 5 })), "Invalid input"),
    (options(json!({ "includeSummary": "x" })), "Invalid input"),
    (options(json!({ "afterCursor": -1, "includeSummary": 1 })), "Invalid input"),
    (options(json!({ "direction": "sideways" })), "Invalid input"),
    (options(json!({ "direction": null })), "Invalid input"),
    (options(json!({ "snapshotCursor": null })), "Invalid input"),
    (options(json!([])), "Invalid input"),
  ];
  for (input, expected) in cases {
    assert_eq!(validation_error(input.clone()), format!("{prefix}{expected}"), "input: {input}");
  }
}

#[test]
fn validation_trims_strings_and_keeps_direction_defaults() {
  let (session_id, options) =
    parse_request(&json!({ "sessionId": "\u{a0}a\u{feff}", "options": { "runId": "  r  ", "direction": "forward", "afterCursor": 1e3 } })).unwrap();
  assert_eq!(session_id, "a");
  assert_eq!(options, PageOptions { after_cursor: Some(1000), run_id: Some("r".to_string()), ..PageOptions::default() });
  let (_, options) = parse_request(&json!({ "sessionId": "a", "options": { "direction": "backward", "beforeCursor": 4, "includeSummary": true } })).unwrap();
  assert!(options.backward && options.include_summary);
  assert_eq!(options.before_cursor, Some(4));
}

#[test]
fn pages_follow_stable_insertion_cursors_inside_a_fixed_snapshot() {
  let connection = database();
  for index in 0..3 {
    record(&connection, json!({ "type": "plan.updated", "index": index, "__qaCheckSnapshot": true }));
  }
  let first = page(&connection, json!({ "limit": 2 }));
  assert_eq!(cursors(&first), vec![1, 2]);
  assert_eq!(first["snapshotCursor"], 3);
  assert_eq!(first["nextCursor"], 2);
  assert_eq!(first["hasMore"], true);
  assert_eq!(first["summaryEvents"], json!([]));
  assert_eq!(first["activityEvents"], json!([]));
  assert_eq!(
    first["events"][0],
    json!({ "id": "e1", "createdAt": "2024-01-01T00:00:00.000Z", "event": { "type": "plan.updated", "index": 0, "sessionId": "s", "eventCursor": 1 } })
  );
  record(&connection, json!({ "type": "plan.updated", "index": 3 }));
  let second = page(&connection, json!({ "afterCursor": 2, "snapshotCursor": 3, "limit": 2 }));
  assert_eq!(cursors(&second), vec![3]);
  assert_eq!(second["hasMore"], false);
  let done = page(&connection, json!({ "afterCursor": 3, "snapshotCursor": 3 }));
  assert_eq!(done, json!({ "events": [], "summaryEvents": [], "activityEvents": [], "snapshotCursor": 3, "hasMore": false }));
}

#[test]
fn backward_pages_walk_older_history_in_chronological_order() {
  let connection = database();
  for index in 0..5 {
    record(&connection, json!({ "type": "plan.updated", "index": index }));
  }
  let latest = page(&connection, json!({ "direction": "backward", "limit": 2 }));
  assert_eq!(cursors(&latest), vec![4, 5]);
  assert_eq!(latest["nextCursor"], 4);
  assert_eq!(latest["hasMore"], true);
  let older = page(&connection, json!({ "direction": "backward", "beforeCursor": 4, "snapshotCursor": 5, "limit": 3 }));
  assert_eq!(cursors(&older), vec![1, 2, 3]);
  assert_eq!(older["nextCursor"], 1);
  assert_eq!(older["hasMore"], false);
}

#[test]
fn pages_respect_payload_byte_budget_and_keep_oversized_events_intact() {
  let connection = database();
  let chunk = "x".repeat(3 * 1024 * 1024);
  for _ in 0..3 {
    record(&connection, json!({ "type": "plan.updated", "content": chunk }));
  }
  let first = page(&connection, json!({}));
  assert_eq!(cursors(&first), vec![1, 2]);
  assert_eq!(first["hasMore"], true);
  let oversized = "y".repeat(9 * 1024 * 1024);
  record(&connection, json!({ "type": "plan.updated", "content": oversized }));
  let alone = page(&connection, json!({ "afterCursor": 3 }));
  assert_eq!(cursors(&alone), vec![4]);
  assert_eq!(alone["events"][0]["event"]["content"].as_str().unwrap().len(), oversized.len());
  assert_eq!(alone["hasMore"], false);
}

#[test]
fn expands_and_folds_message_streams_crossing_page_boundaries() {
  let connection = database();
  record(&connection, json!({ "type": "message.started", "messageId": "m", "role": "user" }));
  record(&connection, json!({ "type": "message.delta", "messageId": "m", "delta": "first " }));
  record(&connection, json!({ "type": "message.delta", "messageId": "m", "delta": "second" }));
  record(&connection, json!({ "type": "message.completed", "messageId": "m" }));
  for options in [json!({ "limit": 2 }), json!({ "afterCursor": 2, "limit": 2 })] {
    let page = page(&connection, options);
    assert_eq!(types(&page["events"]), vec!["message.started", "message.delta", "message.completed"]);
    let delta = &page["events"][1];
    assert_eq!(delta["event"]["delta"], "first second");
    assert_eq!(delta["sourceCursorRange"], json!({ "first": 2, "last": 3 }));
    assert_eq!(delta["updatedAt"], "2024-01-01T00:00:02.000Z");
  }
}

#[test]
fn expands_tool_output_streams_crossing_page_boundaries() {
  let connection = database();
  record(&connection, json!({ "type": "tool.started", "toolCallId": "t", "name": "bash" }));
  record(&connection, json!({ "type": "tool.output", "toolCallId": "t", "output": "a" }));
  record(&connection, json!({ "type": "tool.output", "toolCallId": "t", "output": "b" }));
  record(&connection, json!({ "type": "tool.ended", "toolCallId": "t" }));
  let page = page(&connection, json!({ "limit": 2 }));
  assert_eq!(types(&page["events"]), vec!["tool.started", "tool.output", "tool.ended"]);
  assert_eq!(page["events"][1]["event"]["output"], "ab");
  assert_eq!(page["nextCursor"], 2);
}

#[test]
fn tool_stream_expansion_matches_only_exact_string_tool_call_ids() {
  let connection = database();
  record(&connection, json!({ "type": "tool.started", "toolCallId": "t", "toolName": "bash" }));
  record(&connection, json!({ "type": "tool.output", "toolCallId": 123, "output": "noise numeric" }));
  record(&connection, json!({ "type": "tool.output", "output": "noise missing" }));
  record(&connection, json!({ "type": "tool.output", "toolCallId": null, "output": "noise null" }));
  record(&connection, json!({ "type": "tool.output", "toolCallId": "other", "output": "noise other" }));
  record_raw(&connection, "tool.output", "{\"type\":\"tool.output\",");
  record(&connection, json!({ "type": "tool.output", "toolCallId": "t", "output": "target output" }));
  record(&connection, json!({ "type": "tool.ended", "toolCallId": "t", "toolName": "bash", "isError": false }));

  for options in [json!({ "limit": 1 }), json!({ "direction": "backward", "limit": 1 })] {
    let page = page(&connection, options);
    let outputs = page["events"].as_array().unwrap().iter().filter_map(|item| {
      (item["event"]["type"] == "tool.output").then(|| item["event"]["output"].as_str().unwrap().to_string())
    }).collect::<Vec<_>>();
    assert_eq!(outputs, vec!["target output"]);
    assert!(!page.to_string().contains("noise "));
  }
}

#[test]
fn generated_tool_call_column_preserves_json_dynamic_types() {
  let connection = database();
  let numeric_cursor = record(&connection, json!({ "type": "tool.output", "toolCallId": 123 }));
  record(&connection, json!({ "type": "tool.output", "toolCallId": "123" }));

  let storage_type: String = connection
    .query_row("select typeof(tool_call_id) from agent_events where event_cursor = ?", [numeric_cursor], |row| row.get(0))
    .unwrap();
  assert_eq!(storage_type, "integer");
  for (sql, expected) in [
    ("select count(*) from agent_events where tool_call_id = 123", 1),
    ("select count(*) from agent_events where tool_call_id = '123'", 1),
  ] {
    let count: i64 = connection.query_row(sql, [], |row| row.get(0)).unwrap();
    assert_eq!(count, expected, "{sql}");
  }
}

#[test]
fn tool_stream_lookup_plan_uses_the_generated_tool_call_index() {
  let connection = database();
  for index in 0..100 {
    record(&connection, json!({ "type": "tool.output", "toolCallId": format!("noise-{index}"), "output": "noise" }));
  }
  record(&connection, json!({ "type": "tool.output", "toolCallId": "t", "output": "target" }));
  connection.execute_batch("analyze").unwrap();
  let mut statement = connection
    .prepare(
      "explain query plan select id, payload_json, created_at, rowid as event_cursor
       from agent_events
       where session_id = ? and rowid <= ? and type in (?)
         and json_valid(payload_json)
         and tool_call_id in (?)
       order by rowid asc",
    )
    .unwrap();
  let details = statement
    .query_map(rusqlite::params!["s", 1, "tool.output", "t"], |row| row.get::<_, String>(3))
    .unwrap()
    .collect::<Result<Vec<_>, _>>()
    .unwrap();
  assert!(details.iter().any(|detail| detail.contains("idx_agent_events_session_tool_call_cursor")), "plan: {details:?}");
}

#[test]
fn message_stream_expansion_matches_only_exact_string_message_ids() {
  let connection = database();
  record(&connection, json!({ "type": "message.started", "messageId": "m", "role": "assistant" }));
  record(&connection, json!({ "type": "message.delta", "messageId": 123, "delta": "noise numeric" }));
  record(&connection, json!({ "type": "message.delta", "delta": "noise missing" }));
  record(&connection, json!({ "type": "message.delta", "messageId": null, "delta": "noise null" }));
  record(&connection, json!({ "type": "message.delta", "messageId": "other", "delta": "noise other" }));
  record_raw(&connection, "message.delta", "{\"type\":\"message.delta\",");
  record(&connection, json!({ "type": "message.delta", "messageId": "m", "delta": "target output" }));
  record(&connection, json!({ "type": "message.completed", "messageId": "m" }));

  for options in [json!({ "limit": 1 }), json!({ "direction": "backward", "limit": 1 })] {
    let page = page(&connection, options);
    let outputs = page["events"].as_array().unwrap().iter().filter_map(|item| {
      (item["event"]["type"] == "message.delta").then(|| item["event"]["delta"].as_str().unwrap().to_string())
    }).collect::<Vec<_>>();
    assert_eq!(outputs, vec!["target output"]);
    assert!(!page.to_string().contains("noise "));
  }
}

#[test]
fn generated_message_column_preserves_json_dynamic_types() {
  let connection = database();
  let numeric_cursor = record(&connection, json!({ "type": "message.delta", "messageId": 123 }));
  record(&connection, json!({ "type": "message.delta", "messageId": "123" }));

  let storage_type: String = connection
    .query_row("select typeof(message_id) from agent_events where event_cursor = ?", [numeric_cursor], |row| row.get(0))
    .unwrap();
  assert_eq!(storage_type, "integer");
  for (sql, expected) in [
    ("select count(*) from agent_events where message_id = 123", 1),
    ("select count(*) from agent_events where message_id = '123'", 1),
  ] {
    let count: i64 = connection.query_row(sql, [], |row| row.get(0)).unwrap();
    assert_eq!(count, expected, "{sql}");
  }
}

#[test]
fn message_stream_lookup_plan_uses_the_generated_message_index() {
  let connection = database();
  for index in 0..100 {
    record(&connection, json!({ "type": "message.delta", "messageId": format!("noise-{index}"), "delta": "noise" }));
  }
  record(&connection, json!({ "type": "message.delta", "messageId": "m", "delta": "target" }));
  connection.execute_batch("analyze").unwrap();
  let mut statement = connection
    .prepare(
      "explain query plan select id, payload_json, created_at, rowid as event_cursor
       from agent_events
       where session_id = ? and rowid <= ? and type in (?, ?, ?, ?, ?)
         and json_valid(payload_json)
         and message_id in (?)
       order by rowid asc",
    )
    .unwrap();
  let details = statement
    .query_map(
      rusqlite::params!["s", 1, "message.started", "message.delta", "message.completed", "thinking.delta", "thinking.completed", "m"],
      |row| row.get::<_, String>(3),
    )
    .unwrap()
    .collect::<Result<Vec<_>, _>>()
    .unwrap();
  assert!(details.iter().any(|detail| detail.contains("idx_agent_events_session_message_cursor")), "plan: {details:?}");
}

#[test]
fn residual_message_lookup_plans_use_the_generated_message_index() {
  let connection = database();
  for index in 0..100 {
    record(&connection, json!({ "type": "message.started", "messageId": format!("noise-{index}"), "role": "user" }));
    record(&connection, json!({ "type": "message.delta", "messageId": format!("noise-{index}"), "delta": "noise" }));
  }
  connection.execute_batch("analyze").unwrap();

  let backfill_sql = "explain query plan select distinct delta.message_id as message_id
    from agent_events delta
    where delta.session_id = ?
      and delta.rowid <= ?
      and delta.type = 'message.delta'
      and json_valid(delta.payload_json)
      and json_type(delta.payload_json, '$.messageId') = 'text'
      and trim(coalesce(json_extract(delta.payload_json, '$.delta'), '')) <> ''
      and delta.message_id in (?)
      and exists (
        select 1 from agent_events started
        where started.session_id = delta.session_id
          and started.rowid <= ?
          and started.type = 'message.started'
          and json_valid(started.payload_json)
          and json_extract(started.payload_json, '$.role') = 'user'
          and started.message_id = delta.message_id
      )";
  let mut statement = connection.prepare(backfill_sql).unwrap();
  let details = statement
    .query_map(rusqlite::params!["s", 1, "user-target", 1], |row| row.get::<_, String>(3))
    .unwrap()
    .collect::<Result<Vec<_>, _>>()
    .unwrap();
  assert!(details.iter().any(|detail| detail.contains("idx_agent_events_session_message_cursor")), "backfill plan: {details:?}");

  let run_boundary_sql = "explain query plan select r.rowid as event_cursor
    from agent_events as message
    join agent_events as r
      on r.session_id = message.session_id
     and r.type = 'run.started'
     and r.rowid = (
       select max(previous.rowid)
       from agent_events as previous
       where previous.session_id = message.session_id
         and previous.type = 'run.started'
         and previous.rowid < message.rowid
     )
    where message.session_id = ? and message.rowid <= ?
      and message.type = 'message.started' and json_valid(message.payload_json)
      and json_extract(message.payload_json, '$.role') = 'assistant'
      and message.message_id in (?)
      and (
        message.rowid between ? and ?
        or message.rowid = (
          select max(previous.rowid)
          from agent_events as previous
          where previous.session_id = message.session_id
            and previous.type = 'message.started'
            and json_valid(previous.payload_json)
            and json_extract(previous.payload_json, '$.role') = 'assistant'
            and previous.message_id = message.message_id
            and previous.rowid < ?
        )
      )";
  let mut statement = connection.prepare(run_boundary_sql).unwrap();
  let details = statement
    .query_map(rusqlite::params!["s", 1, "assistant-target", 1, 2, 1], |row| row.get::<_, String>(3))
    .unwrap()
    .collect::<Result<Vec<_>, _>>()
    .unwrap();
  assert!(details.iter().any(|detail| detail.contains("idx_agent_events_session_message_cursor")), "run boundary plan: {details:?}");
}

#[test]
fn schema_helper_adds_generated_columns_to_an_existing_agent_events_table() {
  let connection = rusqlite::Connection::open_in_memory().unwrap();
  crate::plugins::agent_sessions::ensure_schema(&connection).unwrap();
  ensure_schema(&connection).unwrap();
  let generated_count: i64 = connection
    .query_row(
      "select count(*) from pragma_table_xinfo('agent_events') where name in ('run_id', 'tool_call_id', 'message_id')",
      [],
      |row| row.get(0),
    )
    .unwrap();
  assert_eq!(generated_count, 3);
}

#[test]
fn keeps_distinct_tool_lifecycle_events_in_the_same_run_independently_folded() {
  let connection = database();
  record(&connection, json!({ "type": "run.started", "runId": "r" }));
  record(&connection, json!({ "type": "message.started", "messageId": "m1", "role": "assistant" }));
  record(&connection, json!({ "type": "thinking.delta", "messageId": "m1", "delta": "THOUGHT_ZERO" }));
  record(&connection, json!({ "type": "thinking.completed", "messageId": "m1" }));
  record(&connection, json!({ "type": "message.completed", "messageId": "m1" }));
  record(&connection, json!({ "type": "tool.started", "runId": "r", "toolCallId": "tool-one", "toolName": "terminal_run", "args": { "command": "echo TOOL_ONE_OK" } }));
  record(&connection, json!({ "type": "tool.ended", "runId": "r", "toolCallId": "tool-one", "isError": false }));
  record(&connection, json!({ "type": "message.started", "messageId": "m2", "role": "assistant" }));
  record(&connection, json!({ "type": "thinking.delta", "messageId": "m2", "delta": "THOUGHT_MIDDLE" }));
  record(&connection, json!({ "type": "thinking.completed", "messageId": "m2" }));
  record(&connection, json!({ "type": "message.completed", "messageId": "m2" }));
  record(&connection, json!({ "type": "tool.started", "runId": "r", "toolCallId": "tool-two", "toolName": "terminal_run", "args": { "command": "echo TOOL_TWO_OK" } }));
  record(&connection, json!({ "type": "tool.ended", "runId": "r", "toolCallId": "tool-two", "isError": false }));

  let page = page(&connection, json!({ "direction": "backward" }));
  let started = page["events"].as_array().unwrap().iter().filter(|item| item["event"]["type"] == "tool.started").collect::<Vec<_>>();
  assert_eq!(started.len(), 2);
  assert_eq!(started[0]["event"]["toolCallId"], "tool-one");
  assert_eq!(started[0]["event"]["args"]["command"], "echo TOOL_ONE_OK");
  assert_eq!(started[1]["event"]["toolCallId"], "tool-two");
  assert_eq!(started[1]["event"]["args"]["command"], "echo TOOL_TWO_OK");
  let positions = page["events"].as_array().unwrap().iter().map(|item| {
    let event = &item["event"];
    if event["type"] == "tool.started" {
      format!("tool:{}", event["toolCallId"].as_str().unwrap())
    } else if event["type"] == "thinking.delta" {
      format!("thought:{}", event["delta"].as_str().unwrap())
    } else {
      event["type"].as_str().unwrap().to_string()
    }
  }).collect::<Vec<_>>();
  assert!(positions.iter().position(|entry| entry == "tool:tool-one") < positions.iter().position(|entry| entry == "thought:THOUGHT_MIDDLE"));
  assert!(positions.iter().position(|entry| entry == "thought:THOUGHT_MIDDLE") < positions.iter().position(|entry| entry == "tool:tool-two"));
}

#[test]
fn restores_the_owning_run_start_for_assistant_messages_only_when_boundaries_are_valid() {
  let connection = database();
  record(&connection, json!({ "type": "run.started", "runId": "r" }));
  record(&connection, json!({ "type": "message.started", "messageId": "m", "role": "assistant" }));
  record(&connection, json!({ "type": "message.delta", "messageId": "m", "delta": "a" }));
  record(&connection, json!({ "type": "message.delta", "messageId": "m", "delta": "b" }));
  let restored = page(&connection, json!({ "afterCursor": 2, "limit": 2 }));
  assert_eq!(types(&restored["events"]), vec!["run.started", "message.delta"]);
  assert_eq!(restored["events"][1]["event"]["delta"], "ab");

  let terminated = database();
  record(&terminated, json!({ "type": "run.started", "runId": "r" }));
  record(&terminated, json!({ "type": "run.completed", "runId": "r" }));
  record(&terminated, json!({ "type": "message.started", "messageId": "m", "role": "assistant" }));
  record(&terminated, json!({ "type": "message.delta", "messageId": "m", "delta": "late" }));
  let late = page(&terminated, json!({ "afterCursor": 3 }));
  assert_eq!(types(&late["events"]), vec!["message.delta"]);
}

#[test]
fn lifecycle_run_matching_stays_exact_for_numeric_and_malformed_payloads() {
  let mismatch = database();
  record(&mismatch, json!({ "type": "run.started", "runId": 123 }));
  record(&mismatch, json!({ "type": "run.completed", "runId": "123" }));
  record_raw(&mismatch, "run.completed", "{\"type\":\"run.");
  record(&mismatch, json!({ "type": "message.started", "messageId": "m", "role": "assistant" }));
  record(&mismatch, json!({ "type": "message.delta", "messageId": "m", "delta": "answer" }));
  record(&mismatch, json!({ "type": "message.completed", "messageId": "m" }));
  let mismatch_page = page(&mismatch, json!({ "direction": "backward", "limit": 1 }));
  assert!(types(&mismatch_page["events"]).iter().any(|kind| kind == "run.started"));

  let closed = database();
  record(&closed, json!({ "type": "run.started", "runId": 123 }));
  record(&closed, json!({ "type": "run.completed", "runId": 123 }));
  record(&closed, json!({ "type": "message.started", "messageId": "m", "role": "assistant" }));
  record(&closed, json!({ "type": "message.completed", "messageId": "m" }));
  let closed_page = page(&closed, json!({ "direction": "backward", "limit": 1 }));
  assert!(!types(&closed_page["events"]).iter().any(|kind| kind == "run.started"));
}

#[test]
fn backfills_legacy_user_prompts_from_agent_runs() {
  let connection = database();
  connection
    .execute(
      "insert into agent_runs (id, session_id, user_message_id, prompt, status, started_at) values ('r1', 's', null, 'hello', 'completed', 'start')",
      [],
    )
    .unwrap();
  record(&connection, json!({ "type": "run.started", "runId": "r1" }));
  let page = page(&connection, json!({}));
  assert_eq!(types(&page["events"]), vec!["message.started", "message.delta", "message.completed", "run.started"]);
  assert_eq!(
    page["events"][1],
    json!({ "id": "backfill:r1:user:delta", "createdAt": "start", "event": { "type": "message.delta", "sessionId": "s", "messageId": "user:r1", "delta": "hello" } })
  );
  record(&connection, json!({ "type": "message.started", "messageId": "user:r1", "role": "user" }));
  record(&connection, json!({ "type": "message.delta", "messageId": "user:r1", "delta": "hello" }));
  let persisted = super::tests::page(&connection, json!({ "limit": 1 }));
  assert_eq!(types(&persisted["events"]), vec!["run.started"]);
}

#[test]
fn includes_bounded_summary_and_activity_evidence() {
  let connection = database();
  record(&connection, json!({ "type": "plan.updated", "version": 1 }));
  record(&connection, json!({ "type": "plan.updated", "version": 2 }));
  record(&connection, json!({ "type": "permission.requested", "request": { "id": "p1" } }));
  record(&connection, json!({ "type": "run.started", "runId": "r" }));
  record(&connection, json!({ "type": "question.requested", "request": { "id": "q1" } }));
  record(&connection, json!({ "type": "question.resolved", "requestId": "q1" }));
  record(&connection, json!({ "type": "tool.started", "toolCallId": "t" }));
  let page = page(&connection, json!({ "direction": "backward", "limit": 1, "includeSummary": true, "includeActivity": true }));
  let summary = page["summaryEvents"].as_array().unwrap();
  assert_eq!(summary.iter().map(|item| item["event"]["eventCursor"].as_i64().unwrap()).collect::<Vec<_>>(), vec![2, 3, 4]);
  assert_eq!(types(&page["activityEvents"]), vec!["run.started", "tool.started"]);
  let scoped = super::tests::page(&connection, json!({ "runId": "r", "includeSummary": true, "includeActivity": true }));
  assert_eq!(scoped["summaryEvents"], json!([]));
  assert_eq!(scoped["activityEvents"], json!([]));
}

#[test]
fn run_scoped_pages_return_bounded_tool_evidence_and_fail_closed() {
  let connection = database();
  record(&connection, json!({ "type": "plan.updated" }));
  record(&connection, json!({ "type": "run.started", "runId": "r" }));
  record(&connection, json!({ "type": "message.delta", "messageId": "m", "delta": "x" }));
  record(&connection, json!({ "type": "tool.started", "toolCallId": "t" }));
  record(&connection, json!({ "type": "tool.ended", "toolCallId": "t" }));
  record(&connection, json!({ "type": "run.completed", "runId": "r" }));
  record(&connection, json!({ "type": "tool.started", "toolCallId": "after" }));
  let first = page(&connection, json!({ "runId": "r", "limit": 3 }));
  assert_eq!(types(&first["events"]), vec!["run.started", "tool.started", "tool.ended"]);
  assert_eq!(first["hasMore"], true);
  let rest = page(&connection, json!({ "runId": "r", "afterCursor": 5, "limit": 3 }));
  assert_eq!(types(&rest["events"]), vec!["run.completed"]);
  assert_eq!(rest["hasMore"], false);
  assert_eq!(page_error(&connection, json!({ "runId": "missing" })), "Run-scoped event history is unavailable: run start was not found.");

  let overlapping = database();
  record(&overlapping, json!({ "type": "run.started", "runId": "a" }));
  record(&overlapping, json!({ "type": "run.started", "runId": "b" }));
  let overlap = "Run-scoped event history is unavailable because run boundaries overlap.";
  assert_eq!(page_error(&overlapping, json!({ "runId": "b" })), overlap);
  assert_eq!(page_error(&overlapping, json!({ "runId": "a" })), overlap);

  let oversized = database();
  record(&oversized, json!({ "type": "run.started", "runId": "r" }));
  record(&oversized, json!({ "type": "tool.output", "toolCallId": "t", "output": "z".repeat(9 * 1024 * 1024) }));
  assert_eq!(page_error(&oversized, json!({ "runId": "r" })), "Run tool evidence page exceeds the safe transfer limit.");
}

#[test]
fn malformed_persisted_payloads_fail_without_exposing_content() {
  let connection = database();
  record_raw(&connection, "plan.updated", "secret-not-json");
  assert_eq!(page_error(&connection, json!({})), "Invalid persisted agent event payload (event e1, cursor 1).");
  let arrays = database();
  record_raw(&arrays, "plan.updated", "[1]");
  assert_eq!(page_error(&arrays, json!({})), "Invalid persisted agent event payload (event e1, cursor 1).");
}

#[test]
fn store_level_limits_are_capped_and_cursors_validated() {
  let connection = database();
  for _ in 0..300 {
    record(&connection, json!({ "type": "plan.updated" }));
  }
  let options = PageOptions { limit: Some(MAX_SAFE_INTEGER), ..PageOptions::default() };
  let page = list_page(&connection, "s", &options).unwrap();
  assert_eq!(page["events"].as_array().unwrap().len(), 256);
  assert_eq!(page["hasMore"], true);
  let bad = PageOptions { after_cursor: Some(-1), ..PageOptions::default() };
  assert_eq!(list_page(&connection, "s", &bad).unwrap_err().to_string(), "Agent event cursor must be a non-negative safe integer.");
}

#[test]
fn fold_matches_javascript_accumulation_semantics() {
  let item = |cursor: i64, event: Value| EventItem {
    id: format!("e{cursor}"),
    event: { let mut event = event.as_object().unwrap().clone(); event.insert("eventCursor".into(), json!(cursor)); event },
    created_at: Some(format!("t{cursor}")),
    updated_at: None,
    range: None,
  };
  let folded = fold_events(vec![
    item(1, json!({ "type": "thinking.delta", "messageId": "m", "delta": 1 })),
    item(2, json!({ "type": "thinking.delta", "messageId": "m", "delta": 2 })),
    item(3, json!({ "type": "thinking.delta", "messageId": "m" })),
    item(4, json!({ "type": "session.status", "sessionId": "s", "status": "idle" })),
    item(5, json!({ "type": "session.status", "sessionId": "s", "status": "busy" })),
  ]);
  assert_eq!(folded.len(), 2);
  assert_eq!(folded[0].event["delta"], json!(null));
  assert_eq!(folded[0].range, Some((1, 3)));
  assert_eq!(folded[1].event["status"], "busy");
  assert_eq!(js_add(Some(&json!("a")), None), json!("aundefined"));
  assert_eq!(js_add(Some(&json!(1)), Some(&json!(2))), json!(3));
}

#[test]
fn plugin_provides_the_event_page_capability() {
  let plugin = AgentEventPagePlugin;
  assert_eq!(plugin.manifest().id, AGENT_EVENT_PAGE_PLUGIN_ID);
  assert_eq!(plugin.providers().iter().map(|provider| provider.capability_id.as_str()).collect::<Vec<_>>(), vec![CAPABILITY_LIST_PAGE]);
}
