import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

let userData: string;

vi.mock("electron", () => ({
  app: { getPath: () => userData },
}));

const { getDatabase } = await import("../db/database");
const { createAgentRun, updateAgentRunStatus } = await import("./agent-run-store");
const { getLastTurnComparison, createCheckpoint, deleteSessionCheckpoints, restoreCheckpoint } =
  await import("./checkpoint-service");

beforeAll(async () => {
  userData = await mkdtemp(join(tmpdir(), "modus-checkpoint-test-"));
});

afterAll(async () => {
  await rm(userData, { recursive: true, force: true }).catch(() => undefined);
});

function insertSession(sessionId: string, cwd: string): void {
  const now = new Date().toISOString();
  const workspaceId = `workspace-${sessionId}`;
  const db = getDatabase();
  db.prepare(
    `insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at)
     values (?, ?, ?, ?, ?, ?)`,
  ).run(workspaceId, cwd, "repo", 1, now, now);
  db.prepare(
    `insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, ?)`,
  ).run(sessionId, workspaceId, "session", cwd, "idle", now, now);
}

function insertCheckpoint(
  sessionId: string,
  runId: string,
  cwd: string,
  kind: "auto" | "turn-end",
  commit: string,
): void {
  getDatabase()
    .prepare(
      `insert into agent_checkpoints
       (id, session_id, run_id, user_message_id, cwd, commit_hash, kind, created_at)
       values (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(randomUUID(), sessionId, runId, null, cwd, commit, kind, new Date().toISOString());
}

describe("getLastTurnComparison", () => {
  it("uses the live checkout while running, then freezes at the terminal snapshot", () => {
    const sessionId = `session-${randomUUID()}`;
    const cwd = join(userData, sessionId);
    insertSession(sessionId, cwd);
    const run = createAgentRun({ sessionId, prompt: "change files" });
    insertCheckpoint(sessionId, run.id, cwd, "auto", "start-commit");

    expect(getLastTurnComparison(sessionId, cwd)).toMatchObject({
      state: "ready",
      comparison: {
        from: "start-commit",
        runId: run.id,
        status: "running",
        live: true,
      },
    });

    updateAgentRunStatus(run.id, "completed");
    expect(getLastTurnComparison(sessionId, cwd)).toEqual({
      state: "unavailable",
      reason: "missing-end",
      message: "Available after the next completed turn.",
    });

    insertCheckpoint(sessionId, run.id, cwd, "turn-end", "end-commit");
    expect(getLastTurnComparison(sessionId, cwd)).toMatchObject({
      state: "ready",
      comparison: {
        from: "start-commit",
        to: "end-commit",
        status: "completed",
        live: false,
      },
    });
  });

  it("rejects snapshots from another linked worktree", () => {
    const sessionId = `session-${randomUUID()}`;
    const cwd = join(userData, sessionId);
    insertSession(sessionId, cwd);
    const run = createAgentRun({ sessionId, prompt: "change files" });
    insertCheckpoint(sessionId, run.id, cwd, "auto", "start-commit");

    expect(getLastTurnComparison(sessionId, join(cwd, "other"))).toMatchObject({
      state: "unavailable",
      reason: "worktree-mismatch",
    });
  });

  it.each(["failed", "cancelled"] as const)("keeps a %s turn reviewable", (status) => {
    const sessionId = `session-${randomUUID()}`;
    const cwd = join(userData, sessionId);
    insertSession(sessionId, cwd);
    const run = createAgentRun({ sessionId, prompt: "change files" });
    insertCheckpoint(sessionId, run.id, cwd, "auto", "start-commit");
    updateAgentRunStatus(run.id, status);
    insertCheckpoint(sessionId, run.id, cwd, "turn-end", "end-commit");

    expect(getLastTurnComparison(sessionId, cwd)).toMatchObject({
      state: "ready",
      comparison: { status, live: false },
    });
  });

  it("reports the absence of a turn without throwing", () => {
    const sessionId = `session-${randomUUID()}`;
    const cwd = join(userData, sessionId);
    insertSession(sessionId, cwd);

    expect(getLastTurnComparison(sessionId, cwd)).toMatchObject({
      state: "unavailable",
      reason: "no-turn",
    });
  });
});

describe("checkpoints after a workspace move", () => {
  async function twoRepositories() {
    const id = `move-${randomUUID()}`;
    const source = join(userData, `${id}-source`);
    const target = join(userData, `${id}-target`);
    for (const directory of [source, target]) {
      await mkdir(directory);
      execFileSync("git", ["init", "--quiet", directory]);
      await writeFile(join(directory, "file.txt"), directory);
    }
    insertSession(id, source);
    return { id, source, target };
  }

  it("starts a separate checkpoint chain in an unrelated destination repository", async () => {
    const f = await twoRepositories();
    const original = await createCheckpoint({ sessionId: f.id, cwd: f.source });
    getDatabase().prepare("update agent_sessions set cwd = ? where id = ?").run(f.target, f.id);
    const moved = await createCheckpoint({ sessionId: f.id, cwd: f.target });
    expect(original?.commitHash).toBeTruthy();
    expect(moved?.commitHash).toBeTruthy();
    expect(moved?.cwd).toBe(f.target);
    const parents = execFileSync(
      "git",
      ["-C", f.target, "rev-list", "--parents", "-n", "1", moved?.commitHash ?? ""],
      { encoding: "utf8" },
    )
      .trim()
      .split(" ");
    expect(parents).toHaveLength(1);
    expect(
      getDatabase()
        .prepare("select count(*) as count from agent_checkpoints where session_id = ?")
        .get(f.id),
    ).toEqual({ count: 2 });
    await deleteSessionCheckpoints(f.id, f.target);
    for (const directory of [f.source, f.target]) {
      expect(() =>
        execFileSync(
          "git",
          ["-C", directory, "show-ref", "--verify", `refs/modus/checkpoints/${f.id}`],
          { stdio: "pipe" },
        ),
      ).toThrow();
    }
  });

  it("refuses restoration into an old project after a move without changing its files", async () => {
    const f = await twoRepositories();
    const original = await createCheckpoint({ sessionId: f.id, cwd: f.source });
    await writeFile(join(f.source, "file.txt"), "New source changes must survive.");
    getDatabase().prepare("update agent_sessions set cwd = ? where id = ?").run(f.target, f.id);
    await expect(restoreCheckpoint(original?.id ?? "")).rejects.toThrow(/project|workspace/i);
    expect(await readFile(join(f.source, "file.txt"), "utf8")).toBe(
      "New source changes must survive.",
    );
  });

  it("restores the worktree without staging snapshot files or converting line endings", async () => {
    const sessionId = `session-${randomUUID()}`;
    const cwd = join(userData, sessionId);
    await mkdir(cwd);
    execFileSync("git", ["init", "--quiet", cwd]);
    execFileSync("git", ["-C", cwd, "config", "user.name", "Modus Test"]);
    execFileSync("git", ["-C", cwd, "config", "user.email", "modus@example.test"]);
    execFileSync("git", ["-C", cwd, "config", "core.autocrlf", "true"]);
    await writeFile(join(cwd, "tracked.txt"), "original\n");
    execFileSync("git", ["-C", cwd, "add", "tracked.txt"]);
    execFileSync("git", ["-C", cwd, "commit", "-m", "initial"]);
    insertSession(sessionId, cwd);

    await writeFile(join(cwd, "snapshot-only.txt"), "snapshot\n");
    const original = await createCheckpoint({ sessionId, cwd });
    await writeFile(join(cwd, "tracked.txt"), "changed\r\n");
    await writeFile(join(cwd, "snapshot-only.txt"), "changed\r\n");

    await restoreCheckpoint(original?.id ?? "");

    expect(await readFile(join(cwd, "tracked.txt"), "utf8")).toBe("original\n");
    expect(await readFile(join(cwd, "snapshot-only.txt"), "utf8")).toBe("snapshot\n");
    expect(
      execFileSync("git", ["-C", cwd, "diff", "--cached", "--name-only"], { encoding: "utf8" }),
    ).toBe("");
  });
});
