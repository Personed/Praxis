import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join, relative } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { getDatabase } from "../db/database";
import { getWorkspace } from "../workspace/workspace-store";
import { validateCanonicalSourceSnapshot } from "./review-canonical-snapshots";
import { type ReviewExecutionScope, ReviewExecutionStore } from "./review-execution-store";
import { ReviewPatchStore } from "./review-patch-store";
import { type ReviewSourceSnapshot, sameReviewFileStat } from "./review-source-snapshot";

type PatchFile = Pick<
  ReviewSourceSnapshot["files"][number],
  "sha256" | "sizeBytes" | "mode" | "binary"
>;
type PatchOperation = {
  path: string;
  operation: "create" | "modify" | "delete";
  before: PatchFile | null;
  after: PatchFile | null;
};

function changedFile(file: ReviewSourceSnapshot["files"][number]): PatchFile {
  return { sha256: file.sha256, sizeBytes: file.sizeBytes, mode: file.mode, binary: file.binary };
}

/** Plan exact file operations from the reviewed and validated isolated copies. */
export async function planReviewPatch(
  artifactRoot: string,
  baseSnapshotId: string,
  resultSnapshotId: string,
) {
  const [{ snapshot: base }, { snapshot: result }] = await Promise.all([
    validateCanonicalSourceSnapshot(baseSnapshotId, artifactRoot),
    validateCanonicalSourceSnapshot(resultSnapshotId, artifactRoot),
  ]);
  const baseFiles = new Map(base.files.map((file) => [file.path, changedFile(file)]));
  const resultFiles = new Map(result.files.map((file) => [file.path, changedFile(file)]));
  const paths = [...new Set([...baseFiles.keys(), ...resultFiles.keys()])].sort();
  const operations: PatchOperation[] = [];
  for (const path of paths) {
    const before = baseFiles.get(path) ?? null;
    const after = resultFiles.get(path) ?? null;
    if (before?.sha256 === after?.sha256 && before?.mode === after?.mode) continue;
    if (path.split("/").some((part) => part.toLowerCase() === ".git")) {
      throw new Error("Review patch contains a Git metadata path");
    }
    operations.push({
      path,
      operation: before ? (after ? "modify" : "delete") : "create",
      before,
      after,
    });
  }
  const beforeDirs = new Set(base.directories);
  const afterDirs = new Set(result.directories);
  const changedDirs = new Set([...beforeDirs, ...afterDirs]);
  for (const directory of changedDirs) {
    if (beforeDirs.has(directory) === afterDirs.has(directory)) continue;
    if (baseFiles.has(directory) || resultFiles.has(directory)) {
      throw new Error("Review patch contains an unsupported file and directory replacement");
    }
    if (!operations.some((operation) => operation.path.startsWith(`${directory}/`))) {
      throw new Error("Review patch contains an unsupported empty directory change");
    }
  }
  const preconditionHash = createHash("sha256")
    .update(JSON.stringify({ baseSnapshotId, resultSnapshotId, operations }))
    .digest("hex");
  return { baseSnapshotId, resultSnapshotId, operations, preconditionHash };
}

type ConflictReason = "changed" | "removed" | "occupied" | "unsafe_path" | "unreadable";

function statIfPresent(path: string) {
  return lstat(path, { bigint: true }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw error;
  });
}

async function checkOperation(
  root: string,
  operation: PatchOperation,
): Promise<ConflictReason | null> {
  try {
    const parts = operation.path.split("/");
    let directory = root;
    for (const parent of parts.slice(0, -1)) {
      directory = join(directory, parent);
      const stat = await statIfPresent(directory);
      if (!stat) return operation.before ? "removed" : null;
      if (!stat.isDirectory() || relative(directory, await realpath(directory)) !== "") {
        return "unsafe_path";
      }
    }
    const path = join(root, operation.path);
    const initial = await statIfPresent(path);
    const expected = operation.before;
    if (!initial) return expected ? "removed" : null;
    if (!initial.isFile() || relative(path, await realpath(path)) !== "") return "unsafe_path";
    if (!expected) return "occupied";
    if (initial.size !== BigInt(expected.sizeBytes) || initial.mode.toString(8) !== expected.mode) {
      return "changed";
    }

    const file = await open(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      if (
        !sameReviewFileStat(initial, await file.stat({ bigint: true })) ||
        relative(path, await realpath(path)) !== ""
      )
        return "changed";
      const digest = createHash("sha256");
      for await (const chunk of file.createReadStream({ autoClose: false })) digest.update(chunk);
      return digest.digest("hex") === expected.sha256 &&
        sameReviewFileStat(initial, await file.stat({ bigint: true })) &&
        sameReviewFileStat(initial, await lstat(path, { bigint: true }))
        ? null
        : "changed";
    } finally {
      await file.close();
    }
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "ELOOP" ? "unsafe_path" : "unreadable";
  }
}

/** Check only the planned targets in the admitted workspace. This makes no workspace writes. */
export async function checkReviewPatchPreconditions(
  scope: ReviewExecutionScope,
  patchId: string,
  artifactRoot: string,
  db: DatabaseSync = getDatabase(),
) {
  const patch = new ReviewPatchStore(db).getPatch(scope, patchId);
  if (patch.status !== "proposed") throw new Error("Review patch is already settled");
  const run = new ReviewExecutionStore(db).getRun(scope);
  const workspace = getWorkspace(run.workspaceId, db);
  if (!workspace || workspace.inbox) throw new Error("Review patch workspace is unavailable");
  const plan = await planReviewPatch(artifactRoot, patch.baseSnapshotId, patch.resultSnapshotId);
  if (plan.preconditionHash !== patch.preconditionHash) {
    throw new Error("Review patch operations do not match the recorded precondition");
  }
  const root = await realpath(workspace.rootPath);
  const conflicts: Array<{ path: string; reason: ConflictReason }> = [];
  for (const operation of plan.operations) {
    const reason = await checkOperation(root, operation);
    if (reason) conflicts.push({ path: operation.path, reason });
  }
  return { plan, conflicts, editorScope: "saved_files_on_disk" as const };
}
