import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { migrateDatabase } from "./database";

vi.mock("electron", () => ({ app: { getPath: () => "/tmp" } }));

describe("agent_events generated lookup columns", () => {
  it("populates generated columns for migrated and newly inserted rows", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`
      create table workspaces (
        id text primary key,
        root_path text not null unique,
        display_name text not null,
        is_git_repository integer not null default 0,
        last_opened_at text not null,
        created_at text not null
      );
      create table agent_sessions (
        id text primary key,
        workspace_id text not null,
        title text not null,
        cwd text not null,
        status text not null,
        created_at text not null,
        updated_at text not null
      );
      create table agent_events (
        event_cursor integer primary key autoincrement,
        id text not null unique,
        session_id text not null,
        type text not null,
        payload_json text not null,
        created_at text not null
      );
      insert into workspaces values ('w','/w','w',0,'now','now');
      insert into agent_sessions values ('s','w','s','/w','idle','now','now');
      insert into agent_events (id, session_id, type, payload_json, created_at)
        values ('old-event','s','tool.started','{"runId":"run-1","toolCallId":"call-1","messageId":"message-1"}','now');
      insert into agent_events (id, session_id, type, payload_json, created_at)
        values ('malformed-event','s','message.delta','{"messageId":','now');
    `);

    migrateDatabase(db);

    expect(
      db
        .prepare("select run_id, tool_call_id, message_id from agent_events where id = 'old-event'")
        .get(),
    ).toEqual({ run_id: "run-1", tool_call_id: "call-1", message_id: "message-1" });
    expect(
      db.prepare("select message_id from agent_events where id = 'malformed-event'").get(),
    ).toEqual({ message_id: null });
    db.prepare(
      `insert into agent_events (id, session_id, type, payload_json, created_at)
       values ('new-event','s','tool.ended','{"runId":"run-2","toolCallId":"call-2"}','now')`,
    ).run();
    expect(
      db.prepare("select run_id, tool_call_id from agent_events where id = 'new-event'").get(),
    ).toEqual({ run_id: "run-2", tool_call_id: "call-2" });
    db.prepare(
      `insert into agent_events (id, session_id, type, payload_json, created_at)
       values ('numeric-event','s','tool.started','{"runId":123,"toolCallId":"call-num","messageId":123}','now')`,
    ).run();
    expect(
      db
        .prepare(
          `select
             typeof(json_extract(payload_json, '$.runId')) as legacy_type,
             typeof(run_id) as generated_type,
             typeof(json_extract(payload_json, '$.messageId')) as legacy_message_type,
             typeof(message_id) as generated_message_type,
             json_extract(payload_json, '$.runId') = '123' as legacy_string_match,
             run_id = '123' as generated_string_match,
             run_id = 123 as generated_numeric_match
           from agent_events where id = 'numeric-event'`,
        )
        .get(),
    ).toEqual({
      legacy_type: "integer",
      generated_type: "integer",
      legacy_message_type: "integer",
      generated_message_type: "integer",
      legacy_string_match: 0,
      generated_string_match: 0,
      generated_numeric_match: 1,
    });
    expect(
      db
        .prepare(
          "select id from agent_events where session_id = 's' and run_id = 'run-1' and tool_call_id = 'call-1'",
        )
        .get(),
    ).toEqual({ id: "old-event" });
    const plan = db
      .prepare(
        "explain query plan select id from agent_events where session_id = 's' and run_id = 'run-1'",
      )
      .all() as Array<{ detail: string }>;
    expect(plan.some((row) => row.detail.includes("idx_agent_events_session_run_cursor"))).toBe(
      true,
    );
    const messagePlan = db
      .prepare(
        "explain query plan select id from agent_events where session_id = 's' and message_id = 'message-1'",
      )
      .all() as Array<{ detail: string }>;
    expect(
      messagePlan.some((row) => row.detail.includes("idx_agent_events_session_message_cursor")),
    ).toBe(true);
    db.close();
  });
});
