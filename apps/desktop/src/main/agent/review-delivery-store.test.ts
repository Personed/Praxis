import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { migrateDatabase } from "../db/database";
import { listAgentEventRawPage, recordAgentEvent } from "./agent-event-store";
import { ReviewArtifactStore } from "./review-artifact-store";
import {
  recoverInterruptedReviewContextExecutions,
  startReviewContextExecution,
} from "./review-context-execution";
import { ReviewDeliveryStore } from "./review-delivery-store";
import { ReviewExecutionStore } from "./review-execution-store";
import {
  type ReviewLedgerScope,
  ReviewLedgerStore,
  type ReviewLifecycleChange,
} from "./review-ledger-store";
import { recordWorkspaceReviewRequest } from "./review-request";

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

function admit(scope: ReviewLedgerScope = origin): void {
  new ReviewLedgerStore(db).admit({
    ...scope,
    originKind: "agent_tool_invocation",
    originMessageId: `${scope.originSessionId}-message`,
    originRequestEventCursor: null,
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

function advance(change: ReviewLifecycleChange, scope: ReviewLedgerScope = origin): void {
  const ledger = new ReviewLedgerStore(db);
  const afterSequence = ledger.getRun(scope).lifecycleSequence;
  ledger.transition(scope, { id: `event-${afterSequence}`, afterSequence, change });
}

function failPreparation(scope: ReviewLedgerScope = origin): void {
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

it("notifies a mounted renderer once and leaves post-boot results with their own publishers", () => {
  failPreparation();
  store.sealResult(origin, input);
  const through = store.pendingThrough();
  failPreparation(sibling);
  store.sealResult(sibling, { ...input, resultId: "post-boot" });
  const onFailure = vi.fn();
  const onDelivery = vi.fn();
  store.recoverPending(onFailure, { through, onDelivery });
  store.recoverPending(onFailure, { through, onDelivery });
  expect(onFailure).not.toHaveBeenCalled();
  expect(onDelivery).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      type: "review.result",
      sessionId: origin.originSessionId,
      eventCursor: expect.any(Number),
    }),
  );
  expect(store.listPending()).toEqual([sibling]);
  expect(store.inspectResult({ ...origin, resultId: input.resultId }).reason).toBe(
    "nothing_captured",
  );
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

it("publishes a workspace-action result with no fabricated origin agent run or message", () => {
  const request = recordWorkspaceReviewRequest(
    {
      sessionId: "origin",
      workspaceId: "workspace",
      cwd: "/workspace",
      mode: "review",
      objective: "review workspace changes",
    },
    { database: db },
  );
  const scope = {
    runId: "workspace-review",
    originSessionId: "origin",
    originAgentRunId: null,
  };
  new ReviewLedgerStore(db).admit({
    ...scope,
    originKind: "workspace_review_action",
    originMessageId: null,
    originRequestEventCursor: request.eventCursor,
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
  advance({ type: "admitted" }, scope);
  advance({ type: "snapshot_failed", reasonCode: "nothing_captured" }, scope);

  const result = store.sealResult(scope, input);
  expect(result).toMatchObject({
    originAgentRunId: null,
    originMessageId: null,
    executionStatus: "failed",
  });
  const published = store.publish(scope);
  expect(published.event.runId).toBeNull();
  expect(deliveryEvents("origin").map(({ event }) => event)).toEqual([published.event]);

  reopen();
  expect(store.listPending()).toEqual([]);
  expect(store.getResult(scope)).toEqual(result);
  expect(store.publish(scope)).toEqual({ ...published, shouldNotify: false });
  expect(deliveryEvents("origin")).toHaveLength(1);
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
  await expect(
    artifacts.importArtifact(
      scope,
      {
        artifactId: "quota-video",
        attemptId: "attempt",
        kind: "video",
        mediaType: "video/webm",
        completeness: "complete",
        sizeBytes: bytes.length,
        sha256: reference.sha256,
      },
      chunks(),
      { maxBytes: bytes.length - 1 },
    ),
  ).rejects.toThrow(/quota/);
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
  expect(result.artifactImportFailures).toEqual([
    {
      artifactId: "quota-video",
      attemptId: "attempt",
      reasonCode: "quota_exceeded",
      completeness: "incomplete_quota",
    },
  ]);
  const request = { ...origin, resultId: result.resultId };
  expect(() => store.inspectResult(request)).toThrow(/delivered/);
  expect(store.publish(origin).event.result).toEqual(result);
  expect(() =>
    store.inspectResult({ ...request, originSessionId: sibling.originSessionId }),
  ).toThrow(/scope/);
  expect(() => store.inspectResult({ ...request, resultId: "other-result" })).toThrow(/scope/);
  const details = store.inspectResult(request);
  expect(details.artifacts).toEqual([
    { id: reference.artifactId, sha256: reference.sha256, bytes: bytes.length },
  ]);
  expect(details.runtime).toBeNull();
  expect(JSON.stringify(details)).not.toContain(reference.storageKey);
  expect(JSON.stringify(store.getResult(origin))).not.toContain(reference.storageKey);
});

it("recovers a review whose Pi owner disappeared while leaving live attempts and uncertain commands alone", () => {
  db.exec(`insert into agent_sessions
    (id, workspace_id, title, cwd, status, parent_session_id, created_at, updated_at)
    values ('other-child', 'workspace', 'Live reviewer', '/workspace', 'idle', 'other-session', 'now', 'now')`);
  function start(scope: typeof origin, sessionScope: string) {
    admit(scope);
    advance({ type: "admitted" }, scope);
    advance(
      { type: "snapshot_persisted", sourceSnapshotId: "snapshot", contextSnapshotId: "context" },
      scope,
    );
    return startReviewContextExecution(
      { ...scope, sessionScope, sourceSnapshotId: "snapshot" },
      { contextSnapshotId: "context", originMessageId: `${scope.originSessionId}-message` },
    );
  }
  const lost = start(origin, "child");
  const live = start(sibling, "other-child");
  const command = {
    commandId: "in-flight-command",
    attemptId: lost.attemptId,
    tool: "test",
    cwd: "/workspace",
    argumentsBytes: Buffer.from("{}"),
  };
  const priorExecution = new ReviewExecutionStore(db);
  priorExecution.recordIntent(lost.scope, command);
  expect(priorExecution.claimDispatch(lost.scope, command)).toBe(true);
  const absentPid = process.pid === 99_999 ? 99_998 : 99_999;
  db.prepare("update review_context_attempt_owners set pid = ? where attempt_id = ?").run(
    absentPid,
    lost.attemptId,
  );

  reopen();
  const signal = process.kill.bind(process);
  const probe = vi.spyOn(process, "kill").mockImplementation((pid, code) => {
    if (pid === absentPid && code === 0) {
      throw Object.assign(new Error("No such process"), { code: "ESRCH" });
    }
    return signal(pid, code);
  });
  const onFailure = vi.fn();
  try {
    const execution = new ReviewExecutionStore(db);
    db.exec(`create trigger fail_recovery before insert on review_result_outbox begin
      select raise(abort, 'simulated recovery failure'); end`);
    recoverInterruptedReviewContextExecutions(onFailure);
    expect(onFailure).toHaveBeenCalledOnce();
    expect(execution.getAttempt(lost.scope, lost.attemptId).state).toBe("running");
    expect(store.getResult(origin)).toBeNull();
    db.exec("drop trigger fail_recovery");
    recoverInterruptedReviewContextExecutions(onFailure);
    store.recoverPending(onFailure);
    recoverInterruptedReviewContextExecutions(onFailure);
    store.recoverPending(onFailure);
    expect(onFailure).toHaveBeenCalledOnce();
    expect(execution.getAttempt(lost.scope, lost.attemptId).state).toBe("interrupted");
    expect(execution.getAttempt(live.scope, live.attemptId).state).toBe("running");
    expect(execution.getCommand(lost.scope, command.commandId)).toMatchObject({
      resultState: "uncertain",
      automaticReplayAllowed: false,
    });
    expect(execution.claimDispatch(lost.scope, command)).toBe(false);
    expect(store.getResultForChild(origin.originSessionId, "child")).toMatchObject({
      attemptId: lost.attemptId,
      executionStatus: "failed",
    });
    expect(store.getResult(sibling)).toBeNull();
    expect(deliveryEvents(origin.originSessionId)).toHaveLength(1);
    expect(deliveryEvents(sibling.originSessionId)).toHaveLength(0);
  } finally {
    probe.mockRestore();
  }
});

it("record delivery after a persisted release error and verify a second recovery", async () => {
  const { spawn } = await import("node:child_process");
  const {
    insertPendingReviewRuntimeProvenance,
    markReviewRuntimeReady,
    readReviewRuntimeProvenance,
  } = await import("./review-runtime-provenance-store");
  const { reconcileReviewRuntimeLeases } = await import("./review-runtime-recovery");
  admit();
  advance({ type: "admitted" });
  advance({
    type: "snapshot_persisted",
    sourceSnapshotId: "snapshot",
    contextSnapshotId: "context",
  });
  const lost = startReviewContextExecution(
    { ...origin, sessionScope: "child", sourceSnapshotId: "snapshot" },
    { contextSnapshotId: "context", originMessageId: "origin-message" },
  );
  const owner = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
  await new Promise<void>((resolve, reject) => {
    owner.once("exit", () => resolve());
    owner.once("error", reject);
  });
  if (owner.pid === undefined) throw new Error("Missing owner PID");
  db.prepare("update review_context_attempt_owners set pid=? where attempt_id=?").run(
    owner.pid,
    lost.attemptId,
  );
  const reviewRunId = origin.runId;
  const consumerId = `agent-review:${reviewRunId}`;
  const operationId = "audit-operation";
  insertPendingReviewRuntimeProvenance({ reviewRunId, consumerId }, db);
  markReviewRuntimeReady(
    {
      reviewRunId,
      operationId,
      artifactVersion: "test-version",
      artifactDigest: "a".repeat(64),
      manifestSelected: "test-manifest",
      runtimeEventRefs: [
        { sequence: 1, type: "ensure_ready.started", createdAt: "2026-01-01T00:00:00.000Z" },
      ],
      diagnosticRefs: [],
    },
    db,
  );
  const boots = [];
  for (const online of [false, true]) {
    reopen();
    const errors = vi.fn();
    recoverInterruptedReviewContextExecutions(errors);
    const rpc = vi.fn(async () => {
      if (!online) throw Error("fixture: bridge offline");
      return {
        outcome: "confirmed_cancelled" as const,
        consumerId,
        operationId,
        cancelIntentPersisted: true,
        stopSharedInstallation: false,
        observedCancellation: true,
        automaticCleanupReplayAllowed: false as const,
      };
    });
    const report = await reconcileReviewRuntimeLeases({
      db,
      deps: {
        cancelRuntimeConsumer: rpc,
        readRuntimeEvents: vi.fn(async () => []),
        getRuntimeOperation: vi.fn(async () => null),
      },
    });
    const warning = report.failed > 0 || report.residual > 0 || report.uncertainOwner > 0;
    const before = store.listPending().length;
    store.recoverPending(errors);
    const outcome = readReviewRuntimeProvenance(reviewRunId, db)?.leaseCancelOutcome as {
      outcome?: string;
    };
    const result = store.getResult(origin);
    if (!result) throw new Error("Missing delivered review");
    expect(store.inspectResult({ ...origin, resultId: result.resultId }).runtime).toMatchObject({
      prepared: true,
      release: online ? "confirmed" : "pending",
    });
    boots.push({
      online,
      rpcCalls: rpc.mock.calls.length,
      warning,
      release: outcome?.outcome,
      errors: errors.mock.calls.length,
      before,
      pending: store.listPending().length,
      result: store.getResult(origin)?.executionStatus,
      events: deliveryEvents(origin.originSessionId).length,
    });
  }
  expect(boots[0]).toMatchObject({
    warning: true,
    release: "release_error",
    result: "failed",
    events: 1,
  });
  // A second boot must clear the lease without duplicating delivery.
  expect(boots[1]).toMatchObject({
    release: "confirmed_cancelled",
    events: 1,
    pending: 0,
    errors: 0,
  });
});
