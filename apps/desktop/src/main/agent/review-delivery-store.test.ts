import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { migrateDatabase } from "../db/database";
import { listAgentEventRawPage, recordAgentEvent } from "./agent-event-store";
import { ReviewArtifactStore } from "./review-artifact-store";
import { ReviewDeliveryStore } from "./review-delivery-store";
import { ReviewExecutionStore } from "./review-execution-store";
import { ReviewLedgerStore, type ReviewLifecycleChange } from "./review-ledger-store";
import { readReviewResultDetails } from "./review-result-details";

vi.mock("electron", () => ({ app: {} }));
vi.mock("../db/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../db/database")>()),
  getDatabase: () => db,
}));

const origin = {
  runId: "review",
  originSessionId: "origin",
  originAgentRunId: "origin-agent-run",
};
const sibling = {
  runId: "other-review",
  originSessionId: "other-session",
  originAgentRunId: "other-agent-run",
};
const input = { resultId: "review-result", summary: "Review summary" };
let db: DatabaseSync;
let root: string;
let store: ReviewDeliveryStore;

function admit(scope = origin): void {
  new ReviewLedgerStore(db).admit({
    ...scope,
    originMessageId: `${scope.originSessionId}-message`,
    workspaceId: "workspace",
    mode: "review",
    modelSelection: {
      providerId: "provider",
      modelId: "model",
      effortId: "high",
      source: "origin-session-user-selection",
    },
    environmentProfileId: "profile",
    policySnapshotId: "policy",
  });
}

function advance(change: ReviewLifecycleChange, scope = origin): void {
  const ledger = new ReviewLedgerStore(db);
  const afterSequence = ledger.getRun(scope).lifecycleSequence;
  ledger.transition(scope, { id: `event-${afterSequence}`, afterSequence, change });
}

function failPreparation(scope = origin): void {
  admit(scope);
  advance({ type: "admitted" }, scope);
  advance({ type: "snapshot_failed", reasonCode: "nothing_captured" }, scope);
}

function reopen(): void {
  db.close();
  db = new DatabaseSync(join(root, "desktop.sqlite"));
  store = new ReviewDeliveryStore(db);
}

function deliveryEvents(sessionId: string, afterCursor = 0) {
  return listAgentEventRawPage(sessionId, { afterCursor }).events.filter(
    ({ event }) => event.type === "review.result",
  );
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "praxis-review-delivery-"));
  db = new DatabaseSync(join(root, "desktop.sqlite"));
  migrateDatabase(db);
  db.exec(`
    insert into workspaces (id, root_path, display_name, last_opened_at, created_at)
    values ('workspace', '/workspace', 'Workspace', 'now', 'now');
    insert into agent_sessions (id, workspace_id, title, cwd, status, parent_session_id, created_at, updated_at)
    values ('origin', 'workspace', 'Origin', '/workspace', 'idle', null, 'now', 'now'),
      ('other-session', 'workspace', 'Other', '/workspace', 'idle', null, 'now', 'now'),
      ('child', 'workspace', 'Review', '/workspace', 'idle', 'origin', 'now', 'now');
    insert into agent_runs (id, session_id, user_message_id, prompt, status, started_at)
    values ('origin-agent-run', 'origin', 'origin-message', 'fixture', 'running', 'now'),
      ('other-agent-run', 'other-session', 'other-session-message', 'fixture', 'running', 'now');
  `);
  store = new ReviewDeliveryStore(db);
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

it("reads the result independently from publication and reconnects only the admitted origin", () => {
  failPreparation();
  failPreparation(sibling);
  const afterCursor = recordAgentEvent({
    type: "agent.started",
    sessionId: origin.originSessionId,
  });
  const first = store.sealResult(origin, input);
  const other = store.sealResult(sibling, { ...input, resultId: "other-result" });
  expect(first).toMatchObject({
    ...origin,
    originMessageId: "origin-message",
    executionStatus: "failed",
    sourceSnapshotId: null,
    attemptId: null,
  });
  expect(store.listPending()).toEqual([origin, sibling]);
  expect(deliveryEvents(origin.originSessionId)).toEqual([]);

  reopen();
  expect(store.getResult(origin)).toEqual(first);
  expect(store.sealResult(origin, input)).toEqual(first);
  expect(() => store.getResult({ ...origin, originSessionId: sibling.originSessionId })).toThrow(
    /scope/,
  );
  expect(() => store.sealResult(origin, { ...input, summary: "Changed" })).toThrow(/different/);
  const differentRun = store.publish(sibling);
  const published = store.publish(origin);
  expect(published).toMatchObject({ shouldNotify: true, event: { result: first } });
  expect(store.listPending()).toEqual([]);

  // The process dies after the cursor commits, before its caller can notify the renderer.
  reopen();
  expect(store.publish(origin)).toEqual({ ...published, shouldNotify: false });
  expect(deliveryEvents(origin.originSessionId, afterCursor).map(({ event }) => event)).toEqual([
    published.event,
  ]);
  expect(deliveryEvents(origin.originSessionId, published.event.eventCursor)).toEqual([]);
  expect(deliveryEvents(sibling.originSessionId).map(({ event }) => event)).toEqual([
    { ...differentRun.event, result: other },
  ]);
  expect(db.prepare("select id, status from agent_runs order by id").all()).toEqual([
    { id: origin.originAgentRunId, status: "running" },
    { id: sibling.originAgentRunId, status: "running" },
  ]);
});

it("rolls back a cursor that failed to commit and retries the durable intent on reopen", () => {
  failPreparation();
  store.sealResult(origin, input);
  db.exec(`create temp trigger fail_review_publish before update on review_result_outbox
    begin select raise(abort, 'injected failure after append'); end;`);
  expect(() => store.publish(origin)).toThrow(/injected failure after append/);
  expect(deliveryEvents(origin.originSessionId)).toEqual([]);
  expect(store.listPending()).toEqual([origin]);

  reopen();
  const { event } = store.publish(origin);
  expect(deliveryEvents(origin.originSessionId)).toHaveLength(1);
  const { eventCursor, ...original } = event;
  const idempotencyKey = `review-result:${JSON.stringify([origin.runId, input.resultId])}`;
  expect(recordAgentEvent(original, { idempotencyKey })).toBe(eventCursor);
  expect(() =>
    recordAgentEvent(
      { ...original, result: { ...original.result, summary: "Different output" } },
      { idempotencyKey },
    ),
  ).toThrow(/different event/);
  expect(deliveryEvents(origin.originSessionId)).toHaveLength(1);
});

it("rolls back the terminal lifecycle transition if sealing the result fails", () => {
  admit();
  advance({ type: "admitted" });
  const ledger = new ReviewLedgerStore(db);
  const afterSequence = ledger.getRun(origin).lifecycleSequence;
  const transition = {
    id: "snapshot-failed",
    afterSequence,
    change: { type: "snapshot_failed", reasonCode: "nothing_captured" },
  } as const;
  db.exec(`create temp trigger fail_review_seal before insert on review_result_outbox
    begin select raise(abort, 'injected outbox failure'); end;`);
  expect(() => store.finalizeRun(origin, transition, input)).toThrow(/injected outbox failure/);
  expect(ledger.getRun(origin)).toMatchObject({
    executionStatus: "snapshotting",
    lifecycleSequence: afterSequence,
  });
  expect(store.getResult(origin)).toBeNull();

  reopen();
  const sealed = store.finalizeRun(origin, transition, input);
  expect(sealed).toMatchObject({ resultId: input.resultId, executionStatus: "failed" });
  expect(store.finalizeRun(origin, transition, input)).toEqual(sealed);
  expect(store.listPending()).toEqual([origin]);
});

it("keeps archived delivery in history without a live notification", () => {
  failPreparation();
  store.sealResult(origin, input);
  db.exec("update agent_sessions set archived_at = 'now' where id = 'origin'");
  expect(store.publish(origin).shouldNotify).toBe(false);
  expect(deliveryEvents(origin.originSessionId)).toHaveLength(1);
  expect(deliveryEvents(sibling.originSessionId)).toEqual([]);
});

it("replays pending intents on startup and leaves an inaccessible entry for a later retry", () => {
  failPreparation();
  failPreparation(sibling);
  store.sealResult(origin, input);
  store.sealResult(sibling, { ...input, resultId: "other-result" });
  reopen();

  db.exec(`create temp trigger refuse_one_replay before update on review_result_outbox
    when old.review_id = 'review'
    begin select raise(abort, 'injected recovery failure'); end;`);
  const onFailure = vi.fn();
  store.recoverPending(onFailure);
  expect(onFailure).toHaveBeenCalledExactlyOnceWith(origin, expect.any(Error));
  expect(store.listPending()).toEqual([origin]);
  expect(deliveryEvents(origin.originSessionId)).toEqual([]);
  const otherEvents = deliveryEvents(sibling.originSessionId);
  expect(otherEvents).toHaveLength(1);

  reopen();
  onFailure.mockClear();
  store.recoverPending(onFailure);
  store.recoverPending(onFailure);
  expect(onFailure).not.toHaveBeenCalled();
  expect(store.listPending()).toEqual([]);
  expect(deliveryEvents(origin.originSessionId)).toHaveLength(1);
  expect(deliveryEvents(sibling.originSessionId)).toEqual(otherEvents);
});

it.each([
  "pending",
  "published",
])("retains only a tombstone after %s delivery is deleted", (state) => {
  failPreparation();
  store.sealResult(origin, input);
  if (state === "published") store.publish(origin);
  db.exec("delete from agent_sessions where id = 'origin'");
  reopen();
  expect(db.prepare("select review_id from review_delivery_tombstones").all()).toEqual([
    { review_id: origin.runId },
  ]);
  expect(store.listPending()).toEqual([]);
  expect(() => store.publish(origin)).toThrow(/scope/);
  expect(deliveryEvents(origin.originSessionId)).toEqual([]);
  expect(deliveryEvents(sibling.originSessionId)).toEqual([]);
  expect(db.prepare("select count(*) as count from review_result_outbox").get()).toEqual({
    count: 0,
  });
  expect(() => admit({ ...sibling, runId: origin.runId })).toThrow(/cannot be reused/);
});

it("pages settled review attempts through the sealed result's origin", () => {
  admit();
  advance({ type: "admitted" });
  advance({
    type: "snapshot_persisted",
    sourceSnapshotId: "snapshot",
    contextSnapshotId: "context",
  });
  advance({ type: "environment_ready", childSessionId: "child" });
  const scope = { ...origin, sourceSnapshotId: "snapshot", sessionScope: "child" };
  const execution = new ReviewExecutionStore(db);
  for (let number = 1; number <= 21; number++) {
    const attemptId = `attempt-${number}`;
    const retry = number > 1 ? { retryOfAttemptId: `attempt-${number - 1}` } : {};
    execution.startAttempt(scope, { attemptId, ...retry });
    execution.finishAttempt(scope, attemptId, number === 21 ? "completed" : "failed");
  }
  const request = { ...origin, resultId: input.resultId, section: "attempts" } as const;
  expect(() => readReviewResultDetails(request, db)).toThrow(/unavailable/);
  advance({ type: "execution_settled" });
  advance({ type: "collection_completed" });
  store.sealResult(origin, input);
  reopen();

  const first = readReviewResultDetails(request, db);
  expect(first.items).toHaveLength(20);
  const cursor = first.nextCursor;
  if (!cursor) throw new Error("Expected a second page of review attempts");
  expect(readReviewResultDetails({ ...request, cursor }, db)).toEqual({
    items: [
      {
        kind: "attempt",
        id: "attempt-21",
        sequence: 21,
        status: "completed",
        retryOfAttemptId: "attempt-20",
      },
    ],
    nextCursor: null,
  });
  expect(() => readReviewResultDetails({ ...request, section: "tests", cursor }, db)).toThrow(
    /cursor/,
  );
  expect(() => readReviewResultDetails({ ...request, resultId: "other" }, db)).toThrow(
    /unavailable/,
  );
  expect(() =>
    readReviewResultDetails({ ...request, originSessionId: sibling.originSessionId }, db),
  ).toThrow(/scope/);
  expect(store.listPending()).toEqual([origin]);
  expect(deliveryEvents(origin.originSessionId)).toHaveLength(0);
});

it("scopes imported artifact metadata to the captured snapshot and preserves partial evidence", async () => {
  admit();
  expect(() => store.sealResult(origin, input)).toThrow(/terminal/);
  const scope = { ...origin, sourceSnapshotId: "snapshot", sessionScope: "child" };
  advance({ type: "admitted" });
  advance({
    type: "snapshot_persisted",
    sourceSnapshotId: "snapshot",
    contextSnapshotId: "context",
  });
  advance({ type: "environment_ready", childSessionId: "child" });
  const execution = new ReviewExecutionStore(db);
  execution.startAttempt(scope, { attemptId: "attempt" });
  const artifacts = new ReviewArtifactStore(root, db);
  const bytes = Buffer.from("partial capture");
  async function* chunks() {
    yield bytes;
  }
  const reference = await artifacts.importArtifact(
    scope,
    {
      artifactId: "partial-artifact",
      attemptId: "attempt",
      kind: "trace",
      mediaType: "application/json",
      completeness: "partial",
      sizeBytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    },
    chunks(),
    { maxBytes: bytes.length },
  );
  advance({ type: "execution_settled" });
  const transition = {
    id: "collection-completed",
    afterSequence: new ReviewLedgerStore(db).getRun(origin).lifecycleSequence,
    change: { type: "collection_completed" },
  } as const;
  expect(() => store.finalizeRun(origin, transition, input)).toThrow(/settled execution attempt/);
  execution.finishAttempt(scope, "attempt", "completed");
  expect(() =>
    store.finalizeRun(origin, transition, { ...input, artifactIds: ["missing"] }),
  ).toThrow(/scope/);
  const result = store.finalizeRun(origin, transition, input);
  expect(result).toMatchObject({ sourceSnapshotId: "snapshot", attemptId: "attempt" });
  expect(result.artifactRefs).toEqual([
    {
      artifactId: reference.artifactId,
      attemptId: "attempt",
      completeness: "partial",
      kind: "trace",
    },
  ]);
  expect(store.publish(origin).event.result).toEqual(result);
  expect(JSON.stringify(store.getResult(origin))).not.toContain(reference.storageKey);
});
