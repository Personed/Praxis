import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";

function createDb({ sessions = 4, runsPerSession = 80, callsPerRun = 16, duplicates = 0 } = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec(`
  create table agent_events (
    event_cursor integer primary key autoincrement,
    id text not null unique,
    session_id text not null,
    type text not null,
    payload_json text not null,
    created_at text not null,
    run_id generated always as (case when json_valid(payload_json) then json_extract(payload_json, '$.runId') end) virtual,
    tool_call_id generated always as (case when json_valid(payload_json) then json_extract(payload_json, '$.toolCallId') end) virtual
  );
  create index idx_agent_events_session_cursor on agent_events(session_id, event_cursor);
  create index idx_agent_events_session_type_cursor on agent_events(session_id, type, event_cursor);
  create index idx_agent_events_session_run_cursor on agent_events(session_id, run_id, event_cursor);
  create index idx_agent_events_session_tool_call_cursor on agent_events(session_id, tool_call_id, event_cursor);`);
  const insert = db.prepare(
    "insert into agent_events(id, session_id, type, payload_json, created_at) values (?,?,?,?,?)",
  );
  let n = 0;
  for (let s = 0; s < sessions; s++) {
    const sessionId = `session-${s}`;
    for (let r = 0; r < runsPerSession; r++) {
      const runId = `run-${s}-${r}`;
      const event = (type, extra = {}) =>
        insert.run(
          `id-${n++}`,
          sessionId,
          type,
          JSON.stringify({ type, sessionId, runId, ...extra }),
          "2026-01-01T00:00:00Z",
        );
      event("run.started");
      for (let c = 0; c < callsPerRun; c++) {
        for (let d = 0; d <= duplicates; d++) {
          event("tool.started", { toolCallId: `call-${s}-${r}-${c}`, toolName: "terminal_run" });
          event("tool.ended", { toolCallId: `call-${s}-${r}-${c}`, isError: false });
        }
      }
      event("run.completed");
    }
  }
  db.exec("analyze");
  return db;
}

const current = `select e.id, e.payload_json from agent_events e
where e.session_id = ? and e.type in ('tool.started', 'tool.ended')
  and json_extract(e.payload_json, '$.runId') = ?
  and (? is null or e.rowid > ?)
  and not exists (
    select 1 from agent_events original
    where original.session_id = e.session_id and original.type = e.type
      and original.rowid < e.rowid
      and json_extract(original.payload_json, '$.runId') = json_extract(e.payload_json, '$.runId')
      and json_extract(original.payload_json, '$.toolCallId') = json_extract(e.payload_json, '$.toolCallId')
  )
order by e.rowid desc limit ?`;
const generated = `select e.id, e.payload_json from agent_events e
where e.session_id = ? and e.type in ('tool.started', 'tool.ended')
  and e.run_id = ?
  and (? is null or e.rowid > ?)
  and not exists (
    select 1 from agent_events original
    where original.session_id = e.session_id and original.type = e.type
      and original.rowid < e.rowid
      and original.run_id = e.run_id
      and original.tool_call_id = e.tool_call_id
  )
order by e.rowid desc limit ?`;

function bench(name, duplicates) {
  const db = createDb({ duplicates });
  const params = ["session-2", "run-2-40", null, null, 500];
  const statements = { current: db.prepare(current), generated: db.prepare(generated) };
  const expected = JSON.stringify(statements.current.all(...params).map((row) => row.id));
  const actual = JSON.stringify(statements.generated.all(...params).map((row) => row.id));
  console.log(
    `${name}: result equality ${expected === actual}; rows=${statements.current.all(...params).length}; total=${db.prepare("select count(*) c from agent_events").get().c}`,
  );
  for (const variant of ["current", "generated"]) {
    const stmt = statements[variant];
    for (let i = 0; i < 10; i++) stmt.all(...params);
    const samples = [];
    for (let i = 0; i < 30; i++) {
      const start = performance.now();
      stmt.all(...params);
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    console.log(
      `${name} ${variant}: median ${samples[15].toFixed(3)}ms p90 ${samples[27].toFixed(3)}ms`,
    );
  }
  db.close();
}
bench("normal-no-duplicates", 0);
bench("duplicate-heavy", 1);
