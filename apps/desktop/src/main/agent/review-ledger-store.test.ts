import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { migrateDatabase } from "../db/database";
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
  originMessageId: "user-message",
  workspaceId: "workspace",
  mode: "review",
  modelSelection: { providerId: "provider", modelId: "model", effortId: "high" },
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

  it("atomically records queued admission and snapshot binding with their journal rows", () => {
    db.exec(`create trigger fail_event before insert on review_lifecycle_events
      begin select raise(abort, 'injected write failure'); end;`);
    expect(() => ledger.admit(origin)).toThrow("injected write failure");
    expect(db.prepare("select id from review_runs").all()).toHaveLength(0);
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
