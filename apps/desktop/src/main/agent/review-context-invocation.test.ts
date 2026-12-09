import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PromptImageAttachment } from "../../shared/contracts";
import { migrateDatabase } from "../db/database";
import { validateReviewContextBundle } from "./review-context-bundle";
import {
  deriveReviewerChildModelSelection,
  prepareReviewContextInvocation,
  REVIEW_CONTEXT_ENVIRONMENT_PROFILE_ID,
} from "./review-context-invocation";
import { ReviewHistoryStore } from "./review-history-store";
import { ReviewLedgerStore } from "./review-ledger-store";
import { recordWorkspaceReviewRequest } from "./review-request";

vi.mock("electron", () => ({ app: { getPath: () => mkdtempSync(join(tmpdir(), "modus-test-")) } }));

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

const at = "2026-12-05T00:00:00.000Z";
let dir: string;
let db: DatabaseSync;

function insertOrigin(child = false, attachments: readonly PromptImageAttachment[] = []): void {
  db.prepare(`
    insert into workspaces (id, root_path, display_name, last_opened_at, created_at)
    values ('workspace', '/workspace', 'Workspace', ?, ?)
  `).run(at, at);
  db.prepare(`
    insert into agent_sessions (id, workspace_id, title, cwd, status, parent_session_id, created_at, updated_at)
    values ('origin', 'workspace', 'origin', ?, 'running', null, ?, ?)
  `).run(join(dir, "workspace"), at, at);
  if (child) {
    db.prepare(`
      insert into agent_sessions (id, workspace_id, title, cwd, status, parent_session_id, created_at, updated_at)
      values ('child', 'workspace', 'child', ?, 'idle', 'origin', ?, ?)
    `).run(join(dir, "workspace"), at, at);
  }
  db.prepare(`
    insert into agent_runs (id, session_id, user_message_id, prompt, status, started_at)
    values ('agent-run', 'origin', 'user-message', 'review this', 'running', ?)
  `).run(at);
  db.prepare(`
    insert into agent_events (id, session_id, type, payload_json, created_at)
    values ('event-1', 'origin', 'message.started', ?, ?)
  `).run(
    JSON.stringify({
      type: "message.started",
      sessionId: "origin",
      runId: "agent-run",
      messageId: "user-message",
      role: "user",
      ...(attachments.length ? { attachments } : {}),
    }),
    at,
  );
  db.prepare(`
    insert into agent_events (id, session_id, type, payload_json, created_at)
    values ('event-2', 'origin', 'message.delta', ?, ?)
  `).run(
    JSON.stringify({
      type: "message.delta",
      sessionId: "origin",
      runId: "agent-run",
      messageId: "user-message",
      delta: "review this",
    }),
    at,
  );
}

function gitWorkspace(): string {
  const workspace = join(dir, "workspace");
  mkdirSync(workspace, { recursive: true });
  execFileSync("git", ["init"], { cwd: workspace });
  execFileSync("git", ["config", "user.email", "fixture@example.test"], { cwd: workspace });
  execFileSync("git", ["config", "user.name", "fixture"], { cwd: workspace });
  writeFileSync(join(workspace, "file.txt"), "base\n");
  execFileSync("git", ["add", "."], { cwd: workspace });
  execFileSync("git", ["commit", "-m", "base"], { cwd: workspace });
  writeFileSync(join(workspace, "file.txt"), "dirty\n");
  return workspace;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "review-context-invocation-"));
  db = new DatabaseSync(join(dir, "desktop.sqlite"));
  migrateDatabase(db);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("review context invocation", () => {
  it("derives the child effort from the exact default model resolution", () => {
    expect(deriveReviewerChildModelSelection("provider/model")).toEqual({
      providerId: "provider",
      modelId: "model",
      effortId: "high",
    });
    expect(() => deriveReviewerChildModelSelection("missing/model")).toThrow(
      /not factually|unavailable/,
    );
  });

  it("admits and snapshots a reviewer context including the original attachment reference", async () => {
    const originAttachment = {
      type: "image",
      mimeType: "image/png",
      data: "AAECAw==",
      name: "origin.png",
    } as const;
    insertOrigin(true, [originAttachment]);
    db.prepare(`insert into agent_events (id, session_id, type, payload_json, created_at)
      values ('older-attachment', 'origin', 'message.started', ?, ?)`).run(
      JSON.stringify({
        type: "message.started",
        sessionId: "origin",
        messageId: "older-message",
        role: "user",
        attachments: [{ ...originAttachment, name: "older.png" }],
      }),
      at,
    );
    const workspace = gitWorkspace();
    const prepared = await prepareReviewContextInvocation({
      artifactRoot: join(dir, "artifacts"),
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
    expect(prepared.reference.artifactRoot).toBe(realpathSync(join(dir, "artifacts")));
    expect(prepared.reference.contextSnapshotId).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(prepared.reference.reviewRunId).toBe(prepared.runId);
    const context = await validateReviewContextBundle(
      prepared.reference.contextSnapshotId,
      prepared.reference.artifactRoot,
    );
    expect(context.contextBundle).toMatchObject({ attachmentRefs: ["event-1:attachment:0"] });
    expect(JSON.stringify(context)).not.toContain(originAttachment.data);
    const ledger = new ReviewLedgerStore(db);
    const run = ledger.getRun({
      runId: prepared.runId,
      originSessionId: "origin",
      originAgentRunId: "agent-run",
    });
    expect(run).toMatchObject({
      executionStatus: "preparing",
      mode: "build",
      childSessionId: null,
      environmentProfileId: REVIEW_CONTEXT_ENVIRONMENT_PROFILE_ID,
    });
    expect(run.modelSelection).toMatchObject({
      providerId: "provider",
      modelId: "model",
      effortId: "high",
      source: "origin-session-user-selection",
      fallback: "forbidden",
    });
    expect(run.policySnapshotId).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(ledger.listLifecycle(run).events.map((event) => event.change.type)).toEqual([
      "queued",
      "admitted",
      "snapshot_persisted",
    ]);

    db.exec(
      "update agent_events set payload_json = json_remove(payload_json, '$.attachments') where id = 'event-1'",
    );
    const history = new ReviewHistoryStore(db);
    expect(history.getOriginAttachment(run, "event-1:attachment:0")).toEqual(originAttachment);
    expect(() => history.getOriginAttachment(run, "older-attachment:attachment:0")).toThrow(
      /scope/,
    );
    expect(() =>
      history.getOriginAttachment({ ...run, originSessionId: "child" }, "event-1:attachment:0"),
    ).toThrow(/scope/);
  });

  it("admits a workspace review action through its factual request event without an agent run or user message", async () => {
    db.prepare(`
      insert into workspaces (id, root_path, display_name, last_opened_at, created_at)
      values ('workspace', '/workspace', 'Workspace', ?, ?)
    `).run(at, at);
    const workspace = gitWorkspace();
    db.prepare(`
      insert into agent_sessions (id, workspace_id, title, cwd, status, parent_session_id, created_at, updated_at)
      values ('origin', 'workspace', 'origin', ?, 'running', null, ?, ?)
    `).run(workspace, at, at);
    const request = recordWorkspaceReviewRequest(
      {
        sessionId: "origin",
        workspaceId: "workspace",
        cwd: workspace,
        mode: "review",
        objective: "review the current workspace changes",
      },
      { database: db },
    );

    const artifactRoot = join(dir, "artifacts");
    const prepared = await prepareReviewContextInvocation({
      artifactRoot,
      workspaceRoot: workspace,
      workspaceId: "workspace",
      originSessionId: "origin",
      originAgentRunId: null,
      originMessageId: null,
      originKind: "workspace_review_action",
      originRequestEventCursor: request.eventCursor,
      mode: "review",
      objective: "review the current workspace changes",
      childModelId: "provider/model",
      reviewerPolicy: { name: "reviewer", readOnly: true, isolation: "shared" },
      db,
    });

    const scope = {
      runId: prepared.runId,
      originSessionId: "origin",
      originAgentRunId: null,
    };
    const ledger = new ReviewLedgerStore(db);
    const run = ledger.getRun(scope);
    expect(run).toMatchObject({
      originKind: "workspace_review_action",
      originAgentRunId: null,
      originMessageId: null,
      originRequestEventCursor: request.eventCursor,
      executionStatus: "preparing",
    });
    const context = await validateReviewContextBundle(
      prepared.reference.contextSnapshotId,
      artifactRoot,
      { ...scope, originMessageId: null },
    );
    expect(context.contextBundle).toMatchObject({
      originKind: "workspace_review_action",
      originAgentRunId: null,
      originMessageId: null,
      originRequestEventCursor: request.eventCursor,
    });
    await expect(
      prepareReviewContextInvocation({
        artifactRoot,
        workspaceRoot: workspace,
        workspaceId: "workspace",
        originSessionId: "origin",
        originAgentRunId: null,
        originMessageId: null,
        originKind: "workspace_review_action",
        originRequestEventCursor: request.eventCursor,
        mode: "review",
        objective: "a different objective",
        childModelId: "provider/model",
        reviewerPolicy: { name: "reviewer", readOnly: true, isolation: "shared" },
        db,
      }),
    ).rejects.toThrow(/does not match/);

    const history = new ReviewHistoryStore(db);
    const page = history.readPage(scope);
    expect(
      page.entries.some((entry) => JSON.parse(entry.payloadJson).type === "review.requested"),
    ).toBe(true);

    // Like a conversational origin, the mutable event may later be rolled back;
    // the admitted review retains its frozen factual copy and durable cursor.
    db.prepare("delete from agent_events where rowid = ?").run(request.eventCursor);
    db.close();
    db = new DatabaseSync(join(dir, "desktop.sqlite"));
    migrateDatabase(db);
    expect(new ReviewLedgerStore(db).getRun(scope)).toMatchObject({
      originKind: "workspace_review_action",
      originRequestEventCursor: request.eventCursor,
    });
    expect(
      new ReviewHistoryStore(db)
        .readPage(scope)
        .entries.some((entry) => JSON.parse(entry.payloadJson).type === "review.requested"),
    ).toBe(true);
  });

  it("fails closed without a factual origin message and rejects artifact roots inside the workspace", async () => {
    insertOrigin();
    const workspace = gitWorkspace();
    await expect(
      prepareReviewContextInvocation({
        artifactRoot: join(dir, "artifacts"),
        workspaceRoot: workspace,
        workspaceId: "workspace",
        originSessionId: "origin",
        originAgentRunId: "agent-run",
        originMessageId: undefined,
        mode: "build",
        objective: "review this",
        childModelId: "provider/model",
        reviewerPolicy: { name: "reviewer", readOnly: true, isolation: "shared" },
        db,
      }),
    ).rejects.toThrow(/factual origin message/);
    await expect(
      prepareReviewContextInvocation({
        artifactRoot: join(workspace, "artifacts"),
        workspaceRoot: workspace,
        workspaceId: "workspace",
        originSessionId: "origin",
        originAgentRunId: "agent-run",
        originMessageId: "user-message",
        mode: "build",
        objective: "review this",
        childModelId: "provider/model",
        reviewerPolicy: { name: "reviewer", readOnly: true, isolation: "shared" },
        db,
      }),
    ).rejects.toThrow(/outside the origin workspace/);
  });

  it("retains a page of legacy prompts without inventing event cursors", async () => {
    insertOrigin();
    const insertLegacyRun = db.prepare(`insert into agent_runs
      (id, session_id, user_message_id, prompt, status, started_at)
      values (?, 'origin', ?, 'older prompt', 'completed', ?)`);
    const legacyIds = Array.from({ length: 128 }, (_, index) => `legacy-${index}`);
    for (const id of legacyIds) insertLegacyRun.run(id, `${id}-message`, at);
    const artifactRoot = join(dir, "artifacts");
    const prepared = await prepareReviewContextInvocation({
      artifactRoot,
      workspaceRoot: gitWorkspace(),
      workspaceId: "workspace",
      originSessionId: "origin",
      originAgentRunId: "agent-run",
      originMessageId: "user-message",
      mode: "build",
      objective: "review this",
      childModelId: "provider/model",
      reviewerPolicy: { name: "reviewer", readOnly: true, isolation: "shared" },
      db,
    });
    const context = await validateReviewContextBundle(
      prepared.reference.contextSnapshotId,
      artifactRoot,
    );
    expect(context.historyPages).toEqual([
      {
        page: 1,
        startCursor: null,
        endCursor: null,
        eventIds: legacyIds,
        completeThroughCursor: false,
        legacyPromptIdsWithoutCursor: legacyIds,
      },
      {
        page: 2,
        startCursor: 1,
        endCursor: 2,
        eventIds: ["event-1", "event-2"],
        completeThroughCursor: true,
      },
    ]);
    const archived = new ReviewHistoryStore(db).getEntry(
      {
        runId: prepared.runId,
        originSessionId: "origin",
        originAgentRunId: "agent-run",
      },
      "legacy_prompt",
      "legacy-0",
    );
    expect(archived.originEventCursor).toBeNull();
    expect(JSON.parse(archived.payloadJson)).toMatchObject({ prompt: "older prompt" });
  });
});
