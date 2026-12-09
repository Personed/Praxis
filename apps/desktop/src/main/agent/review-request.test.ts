import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { migrateDatabase } from "../db/database";
import { getWorkspaceReviewRequestEvent, recordWorkspaceReviewRequest } from "./review-request";

vi.mock("electron", () => ({ app: {} }));

let dir: string;
let db: DatabaseSync;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "review-request-"));
  db = new DatabaseSync(join(dir, "desktop.sqlite"));
  migrateDatabase(db);
  db.prepare(`
    insert into workspaces (id, root_path, display_name, last_opened_at, created_at)
    values ('workspace', '/workspace', 'Workspace', 'now', 'now')
  `).run();
  db.prepare(`
    insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at)
    values ('session', 'workspace', 'Session', '/workspace', 'idle', 'now', 'now')
  `).run();
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

it("records a factual workspace review request idempotently", () => {
  const input = {
    sessionId: "session",
    workspaceId: "workspace",
    cwd: "/workspace",
    mode: "review",
    objective: "review current changes",
  };
  const first = recordWorkspaceReviewRequest(input, {
    database: db,
    idempotencyKey: "request-1",
  });
  const replay = recordWorkspaceReviewRequest(input, {
    database: db,
    idempotencyKey: "request-1",
  });

  expect(replay).toEqual(first);
  expect(getWorkspaceReviewRequestEvent(first.eventCursor, "session", db)).toEqual(first.event);
  expect(
    db.prepare("select count(*) as count from agent_events where type = 'review.requested'").get(),
  ).toEqual({ count: 1 });
  expect(() =>
    recordWorkspaceReviewRequest(
      { ...input, objective: "different objective" },
      { database: db, idempotencyKey: "request-1" },
    ),
  ).toThrow(/different event/);
});

it("fails closed without factual identity fields", () => {
  expect(() =>
    recordWorkspaceReviewRequest(
      {
        sessionId: "session",
        workspaceId: "workspace",
        cwd: "/workspace",
        mode: "review",
        objective: " ",
      },
      { database: db },
    ),
  ).toThrow(/non-empty/);
});
