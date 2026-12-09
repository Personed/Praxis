import { chmod, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { migrateDatabase } from "../db/database";
import { canonicalizeReviewSourceSnapshot } from "./review-canonical-snapshots";
import { ReviewFindingStore } from "./review-finding-store";
import { ReviewLedgerStore, type ReviewLifecycleChange } from "./review-ledger-store";
import { checkReviewPatchPreconditions, planReviewPatch } from "./review-patch-preflight";
import { ReviewPatchStore } from "./review-patch-store";
import { materializeReviewSource } from "./review-source-snapshot";

vi.mock("electron", () => ({ app: {} }));

const origin = { runId: "review-run", originSessionId: "parent", originAgentRunId: "agent-run" };
let root: string;
let workspace: string;
let artifactRoot: string;
let scope: typeof origin & { sourceSnapshotId: string; sessionScope: string };
let resultId: string;
let db: DatabaseSync;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "praxis-patch-preflight-"));
  workspace = join(root, "workspace");
  const candidate = join(root, "candidate");
  artifactRoot = join(root, "artifacts");
  const staging = join(root, "staging");
  await mkdir(workspace);
  await mkdir(staging);
  await writeFile(join(workspace, "code.txt"), "bug");
  await writeFile(join(workspace, "obsolete.txt"), "old");
  await writeFile(join(workspace, "unrelated.txt"), "stable");
  await writeFile(join(workspace, "tool.sh"), "#!/bin/sh\n");
  await cp(workspace, candidate, { recursive: true });
  await writeFile(join(candidate, "code.txt"), "fix");
  await rm(join(candidate, "obsolete.txt"));
  await mkdir(join(candidate, "docs"));
  await writeFile(join(candidate, "docs", "binary.bin"), Buffer.from([0, 1, 2]));
  if (process.platform !== "win32") {
    await chmod(join(workspace, "tool.sh"), 0o644);
    await chmod(join(candidate, "tool.sh"), 0o755);
  }
  const base = await canonicalizeReviewSourceSnapshot(
    await materializeReviewSource(workspace, staging),
    artifactRoot,
  );
  const result = await canonicalizeReviewSourceSnapshot(
    await materializeReviewSource(candidate, staging),
    artifactRoot,
  );
  resultId = result.sourceSnapshotId;
  scope = { ...origin, sourceSnapshotId: base.sourceSnapshotId, sessionScope: "child" };

  db = new DatabaseSync(join(root, "desktop.sqlite"));
  migrateDatabase(db);
  db.prepare(`insert into workspaces (id, root_path, display_name, last_opened_at, created_at)
    values ('workspace', ?, 'Workspace', 'now', 'now')`).run(workspace);
  db.prepare(`insert into agent_sessions (id, workspace_id, title, cwd, status, parent_session_id, created_at, updated_at)
    values ('parent', 'workspace', 'Parent', ?, 'idle', null, 'now', 'now'),
      ('child', 'workspace', 'Child', ?, 'idle', 'parent', 'now', 'now')`).run(
    workspace,
    candidate,
  );
  db.exec(`insert into agent_runs (id, session_id, user_message_id, prompt, status, started_at)
    values ('agent-run', 'parent', 'origin-message', 'fixture', 'running', 'now')`);
  const ledger = new ReviewLedgerStore(db);
  ledger.admit({
    ...origin,
    originKind: "agent_tool_invocation",
    originMessageId: "origin-message",
    originRequestEventCursor: null,
    workspaceId: "workspace",
    mode: "review",
    modelSelection: {
      providerId: "provider",
      modelId: "model",
      effortId: "high",
      source: "origin-session-user-selection",
    },
    environmentProfileId: "review-profile",
    policySnapshotId: "policy",
  });
  const changes: ReviewLifecycleChange[] = [
    { type: "admitted" },
    {
      type: "snapshot_persisted",
      sourceSnapshotId: base.sourceSnapshotId,
      contextSnapshotId: "context",
    },
    { type: "environment_ready", childSessionId: "child" },
  ];
  for (const [index, change] of changes.entries()) {
    ledger.transition(scope, { id: `admission-${index}`, afterSequence: index + 1, change });
  }
  new ReviewFindingStore(db).recordFinding(scope, {
    findingId: "finding",
    title: "Patch fixture",
    locations: [{ path: "code.txt", startLine: 1, endLine: 1 }],
    expectedBehavior: "fixed",
    observedBehavior: "buggy",
    condition: "fixture",
    impact: "fixture",
    severity: "medium",
    confidence: "hypothesis",
    reproductionTestIds: [],
    evidenceArtifactIds: [],
  });
});

afterEach(async () => {
  db?.close();
  await rm(root, { recursive: true, force: true });
});

async function propose(preconditionHash?: string) {
  const plan = await planReviewPatch(artifactRoot, scope.sourceSnapshotId, resultId);
  new ReviewPatchStore(db).recordProposal(scope, {
    patchId: "patch",
    findingId: "finding",
    baseSnapshotId: scope.sourceSnapshotId,
    resultSnapshotId: resultId,
    preconditionHash: preconditionHash ?? plan.preconditionHash,
  });
  return plan;
}

it("pins file operations and observes only their live preconditions", async () => {
  const plan = await propose();
  expect(plan.operations).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ path: "code.txt", operation: "modify" }),
      expect.objectContaining({
        path: "docs/binary.bin",
        operation: "create",
        after: expect.objectContaining({ binary: true }),
      }),
      expect.objectContaining({ path: "obsolete.txt", operation: "delete" }),
    ]),
  );
  if (process.platform !== "win32") {
    expect(plan.operations).toContainEqual(
      expect.objectContaining({
        path: "tool.sh",
        before: expect.objectContaining({ mode: "100644" }),
        after: expect.objectContaining({ mode: "100755" }),
      }),
    );
  }
  await writeFile(join(workspace, "unrelated.txt"), "user edit");
  expect(await checkReviewPatchPreconditions(scope, "patch", artifactRoot, db)).toEqual({
    plan,
    conflicts: [],
    editorScope: "saved_files_on_disk",
  });
  expect(await readFile(join(workspace, "code.txt"), "utf8")).toBe("bug");
  expect(await readFile(join(workspace, "unrelated.txt"), "utf8")).toBe("user edit");

  await writeFile(join(workspace, "code.txt"), "new");
  await rm(join(workspace, "obsolete.txt"));
  await mkdir(join(workspace, "docs"));
  await writeFile(join(workspace, "docs", "binary.bin"), "occupied");
  expect((await checkReviewPatchPreconditions(scope, "patch", artifactRoot, db)).conflicts).toEqual(
    [
      { path: "code.txt", reason: "changed" },
      { path: "docs/binary.bin", reason: "occupied" },
      { path: "obsolete.txt", reason: "removed" },
    ],
  );
});

it.skipIf(process.platform === "win32")(
  "refuses a linked directory in a patch target",
  async () => {
    await propose();
    const outside = join(root, "outside");
    await mkdir(outside);
    await symlink(outside, join(workspace, "docs"));
    expect(
      (await checkReviewPatchPreconditions(scope, "patch", artifactRoot, db)).conflicts,
    ).toEqual([{ path: "docs/binary.bin", reason: "unsafe_path" }]);
  },
);

it("refuses a precondition hash from a different plan or a different origin", async () => {
  await propose("b".repeat(64));
  await expect(checkReviewPatchPreconditions(scope, "patch", artifactRoot, db)).rejects.toThrow(
    /recorded precondition/,
  );
  await expect(
    checkReviewPatchPreconditions(
      { ...scope, originSessionId: "other" },
      "patch",
      artifactRoot,
      db,
    ),
  ).rejects.toThrow(/scope/);
});

it("rejects a directory-only change that has no supported file operation", async () => {
  const candidate = join(root, "candidate");
  await mkdir(join(candidate, "empty"));
  const snapshot = await materializeReviewSource(candidate, join(root, "staging"));
  const result = await canonicalizeReviewSourceSnapshot(snapshot, artifactRoot);
  await expect(
    planReviewPatch(artifactRoot, scope.sourceSnapshotId, result.sourceSnapshotId),
  ).rejects.toThrow(/unsupported empty directory change/);
});
