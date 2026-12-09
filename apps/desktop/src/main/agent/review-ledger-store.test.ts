import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_RUN_EVENT_PAYLOAD_PAGE_BYTES } from "../../shared/agent-events";
import { migrateDatabase } from "../db/database";
import { ReviewHistoryStore } from "./review-history-store";
import {
  type ReviewAdmission,
  ReviewLedgerStore,
  type ReviewLifecycleChange,
} from "./review-ledger-store";

vi.mock("electron", () => ({ app: {} }));

const at = "2026-12-05T00:00:00.000Z";
const origin: ReviewAdmission = {
  runId: "review",
  originSessionId: "origin",
  originAgentRunId: "agent-run",
  originKind: "agent_tool_invocation",
  originMessageId: "user-message",
  originRequestEventCursor: null,
  workspaceId: "workspace",
  mode: "review",
  modelSelection: {
    providerId: "provider",
    modelId: "model",
    effortId: "high",
    source: "origin-session-user-selection" as const,
  },
  environmentProfileId: "profile",
  policySnapshotId: "policy",
};
const snapshots = {
  type: "snapshot_persisted",
  contextSnapshotId: "context",
  sourceSnapshotId: "source",
} as const;

let db: DatabaseSync;
let path: string;
let dir: string;
let ledger: ReviewLedgerStore;

function insertSession(id: string, parent: string | null = null): void {
  db.prepare(`
    insert into agent_sessions (id, workspace_id, title, cwd, status, parent_session_id, created_at, updated_at)
    values (?, 'workspace', ?, '/workspace', 'idle', ?, ?, ?)
  `).run(id, id, parent, at, at);
}

function insertAgentRun(id: string, session: string, message: string): void {
  db.prepare(`
    insert into agent_runs (id, session_id, user_message_id, prompt, status, started_at)
    values (?, ?, ?, 'prompt', 'running', ?)
  `).run(id, session, message, at);
}

function insertEvent(
  id: string,
  session: string,
  type: string,
  payload: Record<string, unknown>,
): number {
  const result = db
    .prepare(`
    insert into agent_events (id, session_id, type, payload_json, created_at)
    values (?, ?, ?, ?, ?)
  `)
    .run(id, session, type, JSON.stringify({ ...payload, sessionId: session, type }), at);
  return Number(result.lastInsertRowid);
}

function advance(change: ReviewLifecycleChange, scope = origin): void {
  const afterSequence = ledger.getRun(scope).lifecycleSequence;
  ledger.transition(scope, { id: `event-${afterSequence}`, afterSequence, change });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "praxis-review-ledger-"));
  path = join(dir, "desktop.sqlite");
  db = new DatabaseSync(path);
  migrateDatabase(db);
  ledger = new ReviewLedgerStore(db);
  db.prepare(`
    insert into workspaces (id, root_path, display_name, last_opened_at, created_at)
    values ('workspace', '/workspace', 'Workspace', ?, ?)
  `).run(at, at);
  insertSession("origin");
  insertSession("unrelated");
  insertSession("child", "origin");
  insertSession("child-other", "unrelated");
  insertAgentRun("agent-run", "origin", "user-message");
  insertAgentRun("other-run", "origin", "other-message");
  insertAgentRun("unrelated-run", "unrelated", "unrelated-message");
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("review ledger lifecycle", () => {
  it("migrates a database with existing sessions, runs and events, and survives reopening", () => {
    db.exec(`
      drop table review_history_entries;
      drop table review_history_snapshots;
      drop table review_tests;
      drop table review_artifacts;
      drop table review_command_events;
      drop table review_commands;
      drop table review_attempt_settlements;
      drop table review_attempts;
      drop table review_lifecycle_events;
      drop table review_runs;
    `);
    db.prepare(`
      insert into agent_events (id, session_id, type, payload_json, created_at)
      values ('event', 'origin', 'message.started', ?, ?)
    `).run(JSON.stringify({ runId: "agent-run", messageId: "assistant-message" }), at);

    migrateDatabase(db);
    ledger.admit({ ...origin, originMessageId: "assistant-message" });
    advance({ type: "admitted" });
    advance(snapshots);
    db.close();
    db = new DatabaseSync(path);
    migrateDatabase(db);
    ledger = new ReviewLedgerStore(db);

    expect(db.prepare("select id from agent_sessions order by id").all()).toHaveLength(4);
    expect(db.prepare("select id from agent_runs order by id").all()).toHaveLength(3);
    expect(db.prepare("select message_id from agent_events where id = 'event'").get()).toEqual({
      message_id: "assistant-message",
    });
    expect(ledger.getRun(origin)).toMatchObject({
      originMessageId: "assistant-message",
      contextSnapshotId: "context",
      sourceSnapshotId: "source",
      executionStatus: "preparing",
    });
    expect(ledger.listLifecycle(origin).events.map((event) => event.to)).toEqual([
      "queued",
      "snapshotting",
      "preparing",
    ]);
  });

  it("rebuilds pre-origin-kind review rows without losing lifecycle history and survives reopening", () => {
    db.exec("pragma foreign_keys = on");
    db.exec(`
      drop table review_history_entries;
      drop table review_history_snapshots;
      drop table review_tests;
      drop table review_artifacts;
      drop table review_command_events;
      drop table review_commands;
      drop table review_attempt_settlements;
      drop table review_attempts;
      drop table review_lifecycle_events;
      drop table review_runs;

      create table review_runs (
        id text primary key not null,
        schema_version integer not null default 1 check (schema_version = 1),
        origin_session_id text not null references agent_sessions(id) on delete cascade,
        origin_agent_run_id text not null,
        origin_message_id text not null,
        workspace_id text not null,
        mode text not null,
        provider_id text not null,
        model_id text not null,
        effort_id text not null,
        model_selection_source text not null check (model_selection_source in ('origin-session-user-selection', 'origin-session-probe-controlled', 'origin-session-legacy-unclassified')),
        context_snapshot_id text,
        source_snapshot_id text,
        child_session_id text unique,
        environment_profile_id text not null,
        policy_snapshot_id text not null,
        review_verdict text not null default 'pending',
        coverage_status text not null default 'planned',
        test_verdict text not null default 'not_run',
        evidence_status text not null default 'pending',
        patch_status text not null default 'not_requested',
        created_at text not null,
        check ((context_snapshot_id is null) = (source_snapshot_id is null))
      );

      create table review_lifecycle_events (
        review_id text not null references review_runs(id) on delete cascade,
        sequence integer not null check (sequence >= 1),
        id text not null,
        from_status text,
        to_status text not null,
        event_json text not null,
        created_at text not null,
        primary key (review_id, sequence),
        unique (review_id, id)
      );
    `);
    db.prepare(`
      insert into review_runs (
        id, origin_session_id, origin_agent_run_id, origin_message_id, workspace_id, mode,
        provider_id, model_id, effort_id, model_selection_source,
        environment_profile_id, policy_snapshot_id, created_at
      ) values (
        'legacy-review', 'origin', 'agent-run', 'user-message', 'workspace', 'review',
        'provider', 'model', 'high', 'origin-session-user-selection',
        'profile', 'policy', ?
      )
    `).run(at);
    db.prepare(`
      insert into review_lifecycle_events
        (review_id, sequence, id, from_status, to_status, event_json, created_at)
        values ('legacy-review', 1, 'queued', null, 'queued', '{"type":"queued"}', ?)
    `).run(at);

    migrateDatabase(db);

    const legacyScope = {
      runId: "legacy-review",
      originSessionId: "origin",
      originAgentRunId: "agent-run",
    };
    expect(new ReviewLedgerStore(db).getRun(legacyScope)).toMatchObject({
      originKind: "agent_tool_invocation",
      originAgentRunId: "agent-run",
      originMessageId: "user-message",
      originRequestEventCursor: null,
      executionStatus: "queued",
    });
    expect(
      db
        .prepare("select count(*) as count from review_lifecycle_events where review_id = ?")
        .get("legacy-review"),
    ).toEqual({ count: 1 });
    expect(
      db
        .prepare(
          "select name from sqlite_master where type = 'trigger' and name like 'review_delivery_%' order by name",
        )
        .all(),
    ).toEqual([
      { name: "review_delivery_preserve_removed_identity" },
      { name: "review_delivery_remember_removal" },
    ]);

    db.close();
    db = new DatabaseSync(path);
    migrateDatabase(db);
    ledger = new ReviewLedgerStore(db);
    expect(ledger.getRun(legacyScope)).toMatchObject({
      originKind: "agent_tool_invocation",
      executionStatus: "queued",
    });
  });

  it("persists the explicit probe-controlled model origin category without user-selection imitation", () => {
    const probeOrigin: ReviewAdmission = {
      ...origin,
      runId: "probe-review",
      modelSelection: {
        providerId: "provider",
        modelId: "model",
        effortId: "high",
        source: "origin-session-probe-controlled" as const,
      },
    };

    const admitted = ledger.admit(probeOrigin);

    expect(admitted.modelSelection).toMatchObject({
      source: "origin-session-probe-controlled",
      fallback: "forbidden",
    });
    expect(
      db
        .prepare("select model_selection_source as source from review_runs where id = ?")
        .get("probe-review"),
    ).toEqual({ source: "origin-session-probe-controlled" });
    expect(() =>
      ledger.admit({
        ...probeOrigin,
        modelSelection: { ...probeOrigin.modelSelection, source: "origin-session-user-selection" },
      }),
    ).toThrow(/conflicts/);
  });

  it("marks pre-categorization rows as legacy-unclassified instead of rewriting their provenance", () => {
    db.exec(`
      drop table review_history_entries;
      drop table review_history_snapshots;
      drop table review_tests;
      drop table review_artifacts;
      drop table review_command_events;
      drop table review_commands;
      drop table review_attempt_settlements;
      drop table review_attempts;
      drop table review_lifecycle_events;
      drop table review_runs;
      create table review_runs (
        id text primary key not null,
        schema_version integer not null default 1,
        origin_session_id text not null references agent_sessions(id) on delete cascade,
        origin_agent_run_id text not null,
        origin_message_id text not null,
        workspace_id text not null,
        mode text not null,
        provider_id text not null,
        model_id text not null,
        effort_id text not null,
        context_snapshot_id text,
        source_snapshot_id text,
        child_session_id text unique,
        environment_profile_id text not null,
        policy_snapshot_id text not null,
        review_verdict text not null default 'pending',
        coverage_status text not null default 'planned',
        test_verdict text not null default 'not_run',
        evidence_status text not null default 'pending',
        patch_status text not null default 'not_requested',
        created_at text not null
      );
      insert into review_runs (
        id, origin_session_id, origin_agent_run_id, origin_message_id, workspace_id, mode,
        provider_id, model_id, effort_id, environment_profile_id, policy_snapshot_id, created_at
      ) values (
        'legacy-review', 'origin', 'agent-run', 'user-message', 'workspace', 'review',
        'provider', 'model', 'high', 'profile', 'policy', 'now'
      );
    `);

    migrateDatabase(db);
    db.prepare(`
      insert into review_lifecycle_events (review_id, sequence, id, from_status, to_status, event_json, created_at)
      values ('legacy-review', 1, 'legacy-queued', null, 'queued', '{"type":"queued"}', 'now')
    `).run();
    ledger = new ReviewLedgerStore(db);

    expect(
      db
        .prepare("select model_selection_source as source from review_runs where id = ?")
        .get("legacy-review"),
    ).toEqual({ source: "origin-session-legacy-unclassified" });
    expect(ledger.getRun({ ...origin, runId: "legacy-review" }).modelSelection.source).toBe(
      "origin-session-legacy-unclassified",
    );
  });

  it("atomically records queued admission and snapshot binding with their journal rows", () => {
    db.exec(`create trigger fail_event before insert on review_lifecycle_events
      begin select raise(abort, 'injected write failure'); end;`);
    expect(() => ledger.admit(origin)).toThrow("injected write failure");
    expect(db.prepare("select id from review_runs").all()).toHaveLength(0);
    expect(db.prepare("select review_id from review_history_snapshots").all()).toEqual([]);
    expect(db.prepare("select review_id from review_history_entries").all()).toEqual([]);
    db.exec("drop trigger fail_event");
    ledger.admit(origin);
    advance({ type: "admitted" });

    db.exec(`create trigger fail_event before insert on review_lifecycle_events
      begin select raise(abort, 'injected write failure'); end;`);
    expect(() => advance(snapshots)).toThrow("injected write failure");
    expect(ledger.getRun(origin)).toMatchObject({
      executionStatus: "snapshotting",
      contextSnapshotId: null,
      sourceSnapshotId: null,
    });
    db.exec("drop trigger fail_event");
    advance(snapshots);
    expect(ledger.getRun(origin).sourceSnapshotId).toBe("source");
    expect(ledger.listLifecycle(origin).events).toHaveLength(3);
  });

  it("rejects mismatched origins, conflicting admission and cross-review child reuse", () => {
    expect(() => ledger.admit({ ...origin, originAgentRunId: "unrelated-run" })).toThrow(/scope/);
    expect(() => ledger.admit({ ...origin, originMessageId: "other-message" })).toThrow(/scope/);
    expect(() => ledger.admit({ ...origin, workspaceId: "unrelated" })).toThrow(/scope/);
    const queued = ledger.admit(origin);
    expect(ledger.admit(origin)).toEqual(queued);
    expect(() => ledger.admit({ ...origin, policySnapshotId: "different-policy" })).toThrow(
      /conflicts/,
    );

    const otherOrigin = {
      ...origin,
      originSessionId: "unrelated",
      originAgentRunId: "unrelated-run",
      originMessageId: "unrelated-message",
    };
    expect(() => ledger.admit(otherOrigin)).toThrow(/scope/);
    expect(() => ledger.getRun(otherOrigin)).toThrow(/scope/);
    expect(() => ledger.listLifecycle({ ...origin, originAgentRunId: "other-run" })).toThrow(
      /scope/,
    );
    expect(() =>
      ledger.transition(otherOrigin, {
        id: "forged",
        afterSequence: 1,
        change: { type: "cancel_requested" },
      }),
    ).toThrow(/scope/);

    advance({ type: "admitted" });
    advance(snapshots);
    expect(() => advance({ type: "environment_ready", childSessionId: "child-other" })).toThrow(
      /child session/,
    );
    advance({ type: "environment_ready", childSessionId: "child" });

    const next = { ...origin, runId: "next-review" };
    ledger.admit(next);
    advance({ type: "admitted" }, next);
    advance(snapshots, next);
    expect(() => advance({ type: "environment_ready", childSessionId: "child" }, next)).toThrow(
      /child session/,
    );
  });

  it("records blockers, resumes with the same child, and confirms cancellation separately", () => {
    ledger.admit(origin);
    expect(() => advance({ type: "execution_settled" })).toThrow(/Invalid review transition/);
    advance({ type: "admitted" });
    advance(snapshots);
    advance({ type: "environment_ready", childSessionId: "child" });
    advance({ type: "execution_blocked", reasonCode: "environment_lost" });
    expect(ledger.getRun(origin).executionStatus).toBe("blocked");
    expect(ledger.listLifecycle(origin).events.at(-1)?.change).toEqual({
      type: "execution_blocked",
      reasonCode: "environment_lost",
    });
    advance({ type: "blocker_resolved" });
    insertSession("child-replacement", "origin");
    expect(() =>
      advance({ type: "environment_ready", childSessionId: "child-replacement" }),
    ).toThrow(/child session/);
    advance({ type: "environment_ready", childSessionId: "child" });
    advance({ type: "cancel_requested" });
    expect(ledger.getRun(origin).executionStatus).toBe("cancelling");
    advance({ type: "cancel_confirmed" });
    expect(ledger.getRun(origin)).toMatchObject({
      executionStatus: "cancelled",
      childSessionId: "child",
      sourceSnapshotId: "source",
    });
    expect(() => advance({ type: "blocker_resolved" })).toThrow(/Invalid review transition/);
  });

  it("persists lifecycle completion independently from test, coverage and evidence verdicts", () => {
    ledger.admit(origin);
    advance({ type: "admitted" });
    advance(snapshots);
    advance({ type: "environment_ready", childSessionId: "child" });
    advance({ type: "execution_settled" });
    advance({ type: "collection_completed" });
    expect(ledger.getRun(origin)).toMatchObject({
      executionStatus: "completed",
      reviewVerdict: "pending",
      testVerdict: "not_run",
      coverageStatus: "planned",
      evidenceStatus: "pending",
      patchStatus: "not_requested",
    });
    expect(db.prepare("select status from agent_runs where id = 'agent-run'").get()).toEqual({
      status: "running",
    });
  });

  it("deduplicates exact transition retries and rejects stale or conflicting writes", () => {
    ledger.admit(origin);
    const command = { id: "advance", afterSequence: 1, change: { type: "admitted" } } as const;
    const event = ledger.transition(origin, command);

    const otherConnection = new DatabaseSync(path);
    try {
      const otherWriter = new ReviewLedgerStore(otherConnection);
      expect(otherWriter.transition(origin, command)).toEqual(event);
      expect(() =>
        otherWriter.transition(origin, { ...command, change: { type: "cancel_requested" } }),
      ).toThrow(/already used/);
      expect(() =>
        otherWriter.transition(origin, {
          ...command,
          id: "stale",
          change: { type: "cancel_requested" },
        }),
      ).toThrow(/Stale/);
    } finally {
      otherConnection.close();
    }
    expect(ledger.listLifecycle(origin).events).toHaveLength(2);
  });

  it("pages a frozen journal prefix in sequence order while new events are appended", () => {
    ledger.admit(origin);
    advance({ type: "admitted" });
    advance(snapshots);
    const first = ledger.listLifecycle(origin, { limit: 1 });
    const cursor = first.nextCursor;
    expect(first.events.map((event) => event.sequence)).toEqual([1]);
    expect(cursor).toMatchObject({ after: 1, through: 3 });
    if (!cursor) throw new Error("Expected a second page");

    advance({ type: "preparation_blocked", reasonCode: "environment_unavailable" });
    const rest = ledger.listLifecycle(origin, { limit: 2, cursor });
    expect(rest.events.map((event) => event.sequence)).toEqual([2, 3]);
    expect(rest.nextCursor).toBeNull();
    expect(ledger.listLifecycle(origin).events.map((event) => event.sequence)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(() => ledger.listLifecycle(origin, { limit: 0 })).toThrow(/page size/);
    expect(() => ledger.listLifecycle(origin, { cursor: { ...cursor, runId: "another" } })).toThrow(
      /cursor/,
    );
  });
});

describe("frozen review history", () => {
  it("retains more than 500 events, legacy prompts and attachments across rollback and reopening", () => {
    const image = { type: "image", data: "aW1hZ2U=", mimeType: "image/png", name: "fixture.png" };
    const attachmentId = "origin-message-start";
    const attachmentCursor = insertEvent(attachmentId, "origin", "message.started", {
      messageId: origin.originMessageId,
      role: "user",
      attachments: [image],
    });
    insertEvent("unrelated-event", "unrelated", "message.delta", { delta: "other session text" });
    for (let index = 0; index < 520; index++) {
      insertEvent(`delta-${index}`, "origin", "message.delta", {
        messageId: origin.originMessageId,
        delta: `part ${index}`,
      });
    }
    const eventCursor = insertEvent("legacy-start", "origin", "run.started", {
      runId: "other-run",
    });
    ledger.admit(origin);
    const history = new ReviewHistoryStore(db);
    const first = history.readPage(origin, { limit: 200 });
    expect(first.snapshot).toEqual({
      runId: origin.runId,
      originSessionId: origin.originSessionId,
      originKind: "agent_tool_invocation",
      originAgentRunId: origin.originAgentRunId,
      originMessageId: origin.originMessageId,
      originRequestEventCursor: null,
      eventCursor,
      entryCount: 523,
    });
    expect(first.entries.length).toBe(200);

    insertEvent("late-message", "origin", "message.delta", {
      delta: "it was not present at admission",
    });
    ledger.admit(origin);
    expect(history.getSnapshot(origin)).toEqual(first.snapshot);
    db.exec("delete from agent_events where session_id = 'origin'");
    db.exec("delete from agent_runs where session_id = 'origin'");
    db.close();
    db = new DatabaseSync(path);
    migrateDatabase(db);
    const reopened = new ReviewHistoryStore(db);

    const entries = [...first.entries];
    let cursor = first.nextCursor;
    while (cursor) {
      const page = reopened.readPage(origin, { limit: 200, cursor });
      entries.push(...page.entries);
      cursor = page.nextCursor;
    }
    expect(entries.map((entry) => entry.sequence)).toEqual(
      Array.from({ length: 523 }, (_, index) => index + 1),
    );
    expect(entries.at(-2)).toMatchObject({
      kind: "legacy_prompt",
      recordId: "other-run",
      originEventCursor: eventCursor,
    });
    expect(JSON.parse(entries.at(-2)?.payloadJson ?? "null")).toMatchObject({
      messageId: "other-message",
      prompt: "prompt",
    });
    expect(entries.at(-1)?.recordId).toBe("legacy-start");
    expect(
      entries.some(({ recordId }) => recordId === "late-message" || recordId === "unrelated-event"),
    ).toBe(false);
    const attachment = reopened.getEntry(origin, "event", attachmentId);
    expect(attachment.originEventCursor).toBe(attachmentCursor);
    expect(JSON.parse(attachment.payloadJson)).toMatchObject({ attachments: [image] });
    expect(() => reopened.getEntry(origin, "event", "unrelated-event")).toThrow(/scope/);
  });

  it("validates the review origin on page and entry reads, and scopes page cursors", () => {
    insertEvent("other-event", "unrelated", "message.started", {
      role: "user",
      messageId: "unrelated-message",
    });
    ledger.admit(origin);
    const unrelated = {
      ...origin,
      runId: "other-review",
      originSessionId: "unrelated",
      originAgentRunId: "unrelated-run",
      originMessageId: "unrelated-message",
    };
    ledger.admit(unrelated);
    const history = new ReviewHistoryStore(db);
    const cursor = history.readPage(origin, { limit: 1 }).nextCursor;
    if (!cursor) throw new Error("Expected a next page");
    expect(() => history.readPage(unrelated, { cursor })).toThrow(/cursor/);
    expect(() => history.readPage({ ...unrelated, runId: origin.runId })).toThrow(/scope/);
    expect(() => history.getEntry(origin, "event", "other-event")).toThrow(/scope/);
    expect(history.getEntry(unrelated, "event", "other-event").recordId).toBe("other-event");
  });

  it("pages oversized entries alone while preserving the rest of the history", () => {
    insertEvent("big-event", "origin", "message.delta", {
      messageId: origin.originMessageId,
      delta: "x".repeat(MAX_RUN_EVENT_PAYLOAD_PAGE_BYTES),
    });
    insertEvent("following-event", "origin", "message.completed", {
      messageId: origin.originMessageId,
    });
    ledger.admit(origin);
    const history = new ReviewHistoryStore(db);
    const legacy = history.readPage(origin);
    const cursor = legacy.nextCursor;
    if (!cursor) throw new Error("Expected a next page");
    expect(legacy.entries.map(({ kind }) => kind)).toEqual(["legacy_prompt", "legacy_prompt"]);
    const large = history.readPage(origin, { cursor });
    expect(large.entries.map(({ recordId }) => recordId)).toEqual(["big-event"]);
    if (!large.nextCursor) throw new Error("Expected a next page");
    expect(
      history
        .readPage(origin, { cursor: large.nextCursor })
        .entries.map(({ recordId }) => recordId),
    ).toEqual(["following-event"]);
  });
});
