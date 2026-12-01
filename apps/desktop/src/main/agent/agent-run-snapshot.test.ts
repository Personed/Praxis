import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

let userData: string;
let fixtureRoot: string;

vi.mock("electron", () => ({
  app: {
    getPath: () => userData,
  },
}));

const { getDatabase } = await import("../db/database");
const { isAgentRunSnapshotCurrent, recordAgentEvent } = await import("./agent-event-store");

function insertSession(sessionId: string): void {
  const now = new Date().toISOString();
  const db = getDatabase();
  db.prepare(
    `insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at)
     values (?, ?, ?, ?, ?, ?)`,
  ).run(`workspace-${sessionId}`, `root-${sessionId}`, "repo", 1, now, now);
  db.prepare(
    `insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, ?)`,
  ).run(sessionId, `workspace-${sessionId}`, "session", userData, "idle", now, now);
}

beforeAll(async () => {
  fixtureRoot = await mkdtemp(join(tmpdir(), "modus-run-snapshot-test-"));
  userData = join(fixtureRoot, "data");
});

afterAll(async () => {
  await rm(fixtureRoot, { recursive: true, force: true }).catch(() => undefined);
});

describe("completed run snapshots", () => {
  it("stays current at the completion cursor until a newer user turn appears", () => {
    const sessionId = `snapshot-${crypto.randomUUID()}`;
    insertSession(sessionId);
    const snapshotCursor = recordAgentEvent({
      type: "run.completed",
      sessionId,
      runId: "run-a",
    });

    expect(isAgentRunSnapshotCurrent(sessionId, "run-a", snapshotCursor)).toBe(true);
    expect(isAgentRunSnapshotCurrent(sessionId, "run-b", snapshotCursor)).toBe(false);

    recordAgentEvent({
      type: "message.started",
      sessionId,
      messageId: "next-user",
      role: "user",
    });
    expect(isAgentRunSnapshotCurrent(sessionId, "run-a", snapshotCursor)).toBe(false);
  });

  it("is superseded by a newer run but not by assistant output", () => {
    const sessionId = `snapshot-${crypto.randomUUID()}`;
    insertSession(sessionId);
    const snapshotCursor = recordAgentEvent({
      type: "run.completed",
      sessionId,
      runId: "run-a",
    });
    recordAgentEvent({
      type: "message.started",
      sessionId,
      messageId: "assistant-only",
      role: "assistant",
    });
    expect(isAgentRunSnapshotCurrent(sessionId, "run-a", snapshotCursor)).toBe(true);

    recordAgentEvent({
      type: "run.started",
      sessionId,
      runId: "run-b",
      delivery: "steer",
    });
    expect(isAgentRunSnapshotCurrent(sessionId, "run-a", snapshotCursor)).toBe(false);
  });
});
