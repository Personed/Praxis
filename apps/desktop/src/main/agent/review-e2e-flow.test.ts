// REV end-to-end Tier D harness — chains the productive review components
// over real SQLite and real git fixtures: dirty/untracked snapshot → reviewer
// seam → capture/export → publication on the original session with crash
// injection at the publication boundary → reopening → orphan cleanup.
//
// Anti-fabrication declaration: the reviewer itself is exercised at the
// execution seam with synthetic structured output. This harness proves the
// plumbing of the review flow only — it is NOT evidence of review verdict
// quality, which requires the model-in-loop Tier M lane.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { migrateDatabase } from "../db/database";
import { listAgentEventRawPage } from "./agent-event-store";
import { ReviewArtifactStore } from "./review-artifact-store";
import { canonicalSourceSnapshotContentDirectory } from "./review-canonical-snapshots";
import { validateReviewContextBundle } from "./review-context-bundle";
import {
  recoverInterruptedReviewContextExecutions,
  settleReviewContextExecution,
  startReviewContextExecution,
} from "./review-context-execution";
import { prepareReviewContextInvocation } from "./review-context-invocation";
import { ReviewDeliveryStore } from "./review-delivery-store";
import { ReviewExecutionStore } from "./review-execution-store";
import { ReviewLedgerStore } from "./review-ledger-store";

vi.mock("electron", () => ({ app: {} }));

vi.mock("../db/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../db/database")>()),
  getDatabase: () => db,
}));

vi.mock("./model-service", () => ({
  findModel: vi.fn((id: string | undefined) =>
    id === "provider/model" ? { provider: "provider", id: "model" } : undefined,
  ),
  resolveModelThinking: vi.fn(() => ({
    model: { provider: "provider", id: "model" },
    thinkingLevel: "high",
    variant: "high",
  })),
}));

const here = dirname(fileURLToPath(import.meta.url));
const fixtureRoot = join(
  here,
  "..",
  "..",
  "..",
  "..",
  "..",
  "docs",
  "super-reviewer",
  "fixtures",
  "rev017",
  "fixture-introduced-defect",
);

const at = "2026-12-08T00:00:00.000Z";
let root: string;
let db: DatabaseSync;

function git(workspace: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: workspace, encoding: "utf8" }).trim();
}

// The reviewed workspace IS the REV-017 introduced-defect fixture: the
// baseline is committed and the defective candidate exists only as dirty
// working-tree content plus an untracked file — the review snapshot must
// capture exactly that state.
function fixtureWorkspace(): string {
  const workspace = join(root, "workspace");
  mkdirSync(join(workspace, "src"), { recursive: true });
  mkdirSync(join(workspace, "test"), { recursive: true });
  for (const rel of ["src/store.mjs", "test/persist.test.mjs", "run.mjs"]) {
    writeFileSync(join(workspace, rel), readFileSync(join(fixtureRoot, "baseline", rel), "utf8"));
  }
  git(workspace, "init");
  git(workspace, "config", "user.email", "fixture@example.test");
  git(workspace, "config", "user.name", "fixture");
  git(workspace, "config", "core.autocrlf", "false");
  git(workspace, "add", ".");
  git(workspace, "commit", "-m", "baseline");

  // Dirty: the defective candidate rewrite of the store.
  writeFileSync(
    join(workspace, "src/store.mjs"),
    readFileSync(join(fixtureRoot, "candidate", "src/store.mjs"), "utf8"),
  );
  // Staged: a new notes file.
  writeFileSync(join(workspace, "notes.txt"), "staged addition\n");
  git(workspace, "add", "notes.txt");
  // Untracked: never added.
  writeFileSync(join(workspace, "untracked.txt"), "untracked content\n");
  return workspace;
}

function insertOrigin(): void {
  db.prepare(`insert into workspaces (id, root_path, display_name, last_opened_at, created_at)
    values ('workspace', '/workspace', 'Workspace', ?, ?)`).run(at, at);
  db.prepare(`insert into agent_sessions (id, workspace_id, title, cwd, status, parent_session_id, created_at, updated_at)
    values ('origin', 'workspace', 'Origin', ?, 'running', null, ?, ?)`).run(
    join(root, "workspace"),
    at,
    at,
  );
  db.prepare(`insert into agent_sessions (id, workspace_id, title, cwd, status, parent_session_id, created_at, updated_at)
    values ('child', 'workspace', 'Reviewer', ?, 'idle', 'origin', ?, ?)`).run(
    join(root, "workspace"),
    at,
    at,
  );
  db.prepare(`insert into agent_runs (id, session_id, user_message_id, prompt, status, started_at)
    values ('agent-run', 'origin', 'user-message', 'review this', 'running', ?)`).run(at);
  db.prepare(`insert into agent_events (id, session_id, type, payload_json, created_at)
    values ('event-1', 'origin', 'message.started', ?, ?)`).run(
    JSON.stringify({
      type: "message.started",
      sessionId: "origin",
      runId: "agent-run",
      messageId: "user-message",
      role: "user",
    }),
    at,
  );
}

function reopen(): void {
  db.close();
  db = new DatabaseSync(join(root, "desktop.sqlite"));
}

function reviewEvents(sessionId: string) {
  return listAgentEventRawPage(sessionId, { afterCursor: 0 }).events.filter(
    ({ event }) => event.type === "review.result",
  );
}

async function admitAndPrepare(workspace: string) {
  const artifactRoot = join(root, "artifacts");
  const prepared = await prepareReviewContextInvocation({
    artifactRoot,
    workspaceRoot: workspace,
    workspaceId: "workspace",
    originSessionId: "origin",
    originAgentRunId: "agent-run",
    originMessageId: "user-message",
    mode: "build",
    objective: "review this",
    childModelId: "provider/model",
    reviewerPolicy: {
      name: "reviewer",
      readOnly: true,
      tools: ["read"],
      disallowedTools: ["write"],
      isolation: "shared",
    },
    db,
  });
  return { prepared, artifactRoot };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "review-e2e-flow-"));
  db = new DatabaseSync(join(root, "desktop.sqlite"));
  migrateDatabase(db);
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

describe("REV end-to-end flow (Tier D plumbing, productive components)", () => {
  it("chains snapshot → seam → capture → publication → reopening → cleanup on a dirty/untracked workspace", async () => {
    insertOrigin();
    const workspace = fixtureWorkspace();
    const headBefore = git(workspace, "rev-parse", "HEAD");
    const indexBefore = git(workspace, "write-tree");

    // Stage 1 — admission and dirty/untracked snapshot through the productive path.
    const { prepared, artifactRoot } = await admitAndPrepare(workspace);
    const scope = {
      runId: prepared.runId,
      originSessionId: "origin",
      originAgentRunId: "agent-run",
    };
    const ledger = new ReviewLedgerStore(db);
    const admitted = ledger.getRun(scope);
    expect(admitted.executionStatus).toBe("preparing");
    expect(admitted.sourceSnapshotId).toMatch(/^sha256:/);
    expect(ledger.listLifecycle(admitted).events.map((event) => event.change.type)).toEqual([
      "queued",
      "admitted",
      "snapshot_persisted",
    ]);

    // The canonical materialized copy carries the dirty candidate bytes and
    // the untracked file; the original workspace is untouched.
    const contentDir = canonicalSourceSnapshotContentDirectory(
      artifactRoot,
      admitted.sourceSnapshotId as string,
    );
    expect(readFileSync(join(contentDir, "src/store.mjs"), "utf8")).toBe(
      readFileSync(join(fixtureRoot, "candidate", "src/store.mjs"), "utf8"),
    );
    expect(readFileSync(join(contentDir, "untracked.txt"), "utf8")).toBe("untracked content\n");
    expect(git(workspace, "rev-parse", "HEAD")).toBe(headBefore);
    expect(git(workspace, "write-tree")).toBe(indexBefore);

    const bundle = await validateReviewContextBundle(
      prepared.reference.contextSnapshotId,
      artifactRoot,
    );
    expect(bundle.contextBundle).toBeDefined();

    // Stage 2 — execution starts; the reviewer runs at the seam (Pi child in
    // production; synthetic structured output here — plumbing only).
    const execution = startReviewContextExecution(
      {
        ...scope,
        sourceSnapshotId: admitted.sourceSnapshotId as string,
        sessionScope: "child",
      },
      {
        contextSnapshotId: admitted.contextSnapshotId as string,
        originMessageId: "user-message",
      },
    );
    expect(
      new ReviewExecutionStore(db).getAttempt(execution.scope, execution.attemptId).state,
    ).toBe("running");

    // Stage 3 — capture/export: evidence artifact imported into the durable store.
    const captureBytes = Buffer.from("review capture evidence bytes");
    const artifactStoreRoot = join(root, "artifact-store");
    mkdirSync(artifactStoreRoot, { recursive: true });
    const artifacts = new ReviewArtifactStore(artifactStoreRoot, db);
    const imported = await artifacts.importArtifact(
      execution.scope,
      {
        artifactId: "capture-1",
        attemptId: execution.attemptId,
        kind: "capture",
        mediaType: "application/octet-stream",
        sizeBytes: captureBytes.length,
        sha256: createHash("sha256").update(captureBytes).digest("hex"),
        completeness: "complete",
      },
      (async function* () {
        yield captureBytes;
      })(),
      { maxBytes: 1_048_576 },
    );
    expect(imported.artifactId).toBe("capture-1");

    // Stage 4 — settle: terminal transition and result sealing commit atomically.
    const sealed = settleReviewContextExecution(execution, {
      status: "completed",
      summary: "plumbing-only synthetic reviewer output",
    });
    expect(sealed.executionStatus).toBe("completed");
    expect(sealed.runId).toBe(prepared.runId);

    // Stage 5 — publication on the original session: event and cursor commit
    // in the same transaction.
    const delivery = new ReviewDeliveryStore(db);
    const first = delivery.publish(scope);
    expect(first.shouldNotify).toBe(true);
    expect(first.event.type).toBe("review.result");
    const events = reviewEvents("origin");
    expect(events).toHaveLength(1);

    // Redelivery is deduplicated by stable keys: same cursor, no new event.
    const replay = delivery.publish(scope);
    expect(replay.shouldNotify).toBe(false);
    expect(replay.event.eventCursor).toBe(first.event.eventCursor);
    expect(reviewEvents("origin")).toHaveLength(1);

    // Stage 6 — reopening: the result outlives the process boundary.
    reopen();
    const reopenedDelivery = new ReviewDeliveryStore(db);
    const result = reopenedDelivery.getResult(scope);
    expect(result).toMatchObject({
      resultId: sealed.resultId,
      executionStatus: "completed",
      summary: "plumbing-only synthetic reviewer output",
    });
    // The exported capture artifact is durable across the reopen: reference
    // metadata intact and bytes readable from the store.
    const reopenedArtifacts = new ReviewArtifactStore(artifactStoreRoot, db);
    const opened = await reopenedArtifacts.openArtifact(execution.scope, "capture-1");
    expect(opened.artifact).toMatchObject({
      artifactId: "capture-1",
      runId: prepared.runId,
      completeness: "complete",
    });
    expect(opened.contentLength).toBe(captureBytes.length);
    opened.stream.destroy();
    expect(reviewEvents("origin")).toHaveLength(1);

    // Stage 7 — cleanup: no unsettled attempts or pending intents remain.
    expect(
      new ReviewExecutionStore(db).getAttempt(execution.scope, execution.attemptId).state,
    ).toBe("completed");
    expect(reopenedDelivery.listPending()).toHaveLength(0);
    const failures: unknown[] = [];
    reopenedDelivery.recoverPending((_scope, error) => failures.push(error));
    expect(failures).toHaveLength(0);
    expect(reviewEvents("origin")).toHaveLength(1);
  });

  it("converges to a single result when a crash hits the publication boundary", async () => {
    insertOrigin();
    const workspace = fixtureWorkspace();
    const { prepared } = await admitAndPrepare(workspace);
    const scope = {
      runId: prepared.runId,
      originSessionId: "origin",
      originAgentRunId: "agent-run",
    };
    const admitted = new ReviewLedgerStore(db).getRun(scope);
    const execution = startReviewContextExecution(
      {
        ...scope,
        sourceSnapshotId: admitted.sourceSnapshotId as string,
        sessionScope: "child",
      },
      {
        contextSnapshotId: admitted.contextSnapshotId as string,
        originMessageId: "user-message",
      },
    );

    // The result is sealed (persisted) but the process crashes before any
    // publication is attempted — simulated by closing the database boundary
    // without calling publish.
    settleReviewContextExecution(execution, {
      status: "completed",
      summary: "sealed before the crash",
    });
    expect(reviewEvents("origin")).toHaveLength(0);
    reopen();

    // Startup recovery republishes the durable intent exactly once.
    const delivery = new ReviewDeliveryStore(db);
    const failures: unknown[] = [];
    delivery.recoverPending((_scope, error) => failures.push(error));
    expect(failures).toHaveLength(0);
    expect(reviewEvents("origin")).toHaveLength(1);

    // Recovery is idempotent: repeated passes never duplicate the card.
    delivery.recoverPending((_scope, error) => failures.push(error));
    new ReviewDeliveryStore(db).recoverPending(() => {});
    expect(reviewEvents("origin")).toHaveLength(1);
    expect(failures).toHaveLength(0);
    expect(delivery.getResult(scope)?.summary).toBe("sealed before the crash");
  });

  it("reconciles orphaned executions as interrupted without replaying uncertain effects", async () => {
    insertOrigin();
    const workspace = fixtureWorkspace();
    const { prepared } = await admitAndPrepare(workspace);
    const scope = {
      runId: prepared.runId,
      originSessionId: "origin",
      originAgentRunId: "agent-run",
    };
    const admitted = new ReviewLedgerStore(db).getRun(scope);
    const execution = startReviewContextExecution(
      {
        ...scope,
        sourceSnapshotId: admitted.sourceSnapshotId as string,
        sessionScope: "child",
      },
      {
        contextSnapshotId: admitted.contextSnapshotId as string,
        originMessageId: "user-message",
      },
    );

    // The owning process dies mid-execution — simulated with an absent pid.
    const absentPid = process.pid === 99_999 ? 99_998 : 99_999;
    db.prepare("update review_context_attempt_owners set pid = ? where attempt_id = ?").run(
      absentPid,
      execution.attemptId,
    );
    reopen();

    const kill = process.kill.bind(process);
    const probe = vi.spyOn(process, "kill").mockImplementation((pid, code) => {
      if (pid === absentPid && code === 0) {
        throw Object.assign(new Error("No such process"), { code: "ESRCH" });
      }
      return kill(pid, code);
    });
    try {
      const failures: unknown[] = [];
      recoverInterruptedReviewContextExecutions((_scope, error) => failures.push(error));
      expect(failures).toHaveLength(0);
      expect(
        new ReviewExecutionStore(db).getAttempt(execution.scope, execution.attemptId).state,
      ).toBe("interrupted");

      // The interrupted outcome is sealed and publishable as a failed review,
      // never silently dropped.
      const delivery = new ReviewDeliveryStore(db);
      delivery.recoverPending(() => {});
      expect(delivery.getResult(scope)?.executionStatus).toBe("failed");
      expect(reviewEvents("origin")).toHaveLength(1);

      // Cleanup leaves nothing pending.
      expect(delivery.listPending()).toHaveLength(0);
    } finally {
      probe.mockRestore();
    }
  });
});
