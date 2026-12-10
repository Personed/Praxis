import { createHash } from "node:crypto";
import { type BigIntStats, constants, createWriteStream } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { dirname, isAbsolute, join, posix, relative, sep } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createTwoFilesPatch } from "diff";
import type { FileChange } from "../../shared/contracts";
import { resolveRepo } from "../git/git-repo";
import { runGitBytes } from "../git/git-runner";
import {
  captureCheckoutTree,
  getHeadCommit,
  isGitRepository,
  listChanges,
} from "../git/git-service";

type EntryKind = "file" | "directory" | "symlink" | "submodule" | "special";
type Candidate = { path: string; kind: EntryKind; requiredIgnored?: true };
type Exclusion = {
  path: string;
  reason:
    | "requested"
    | "git_ignored"
    | "repository_metadata"
    | Exclude<EntryKind, "file" | "directory">;
};
type FileStatus =
  | "tracked_unmodified"
  | "modified_unstaged"
  | "staged"
  | "untracked"
  | "renamed"
  | "ignored_required"
  | "non_git_file";
type FileContent = {
  path: string;
  sha256: string;
  sizeBytes: number;
  mode: string;
  binary: boolean;
  lfsPointer: boolean;
};
type MaterializedEntry = FileContent & { status: FileStatus };

export const REVIEW_BASELINE_DIFF_PER_FILE_MAX_BYTES = 64 * 1024;
export const REVIEW_BASELINE_DIFF_TOTAL_MAX_BYTES = 256 * 1024;

type ReviewBaseline =
  | { status: "available"; reference: string }
  | { status: "unavailable"; reason: "no_git_head" | "not_git" };

type ReviewBaselineDiffOmission = {
  reason:
    | "binary"
    | "large"
    | "total_cap_exceeded"
    | "baseline_unavailable"
    | "unsupported_file_type";
  detail: string;
};

export type ReviewBaselineDiffEntry = {
  path: string;
  status: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  renamedFrom?: string;
  patch: string | null;
  patchBytes: number;
  omission: ReviewBaselineDiffOmission | null;
};

export type ReviewBaselineDiff = {
  schemaVersion: 1;
  format: "unified-diff/v1";
  ordering: "path";
  baseline: ReviewBaseline;
  perFileMaxBytes: number;
  totalMaxBytes: number;
  entries: ReviewBaselineDiffEntry[];
  includedPatchBytes: number;
  omittedFileCount: number;
};

type Inventory = {
  gitTree: string | null;
  headSha: string | null;
  candidates: Candidate[];
  ignoredPaths: string[];
  metadataPaths: string[];
  gitChanges: FileChange[];
};

export type ReviewSourceMaterializationVerdict = {
  captureConsistent: boolean;
  mutationDuringCapture: "none_detected" | "detected";
  pathEscapeCount: number;
  symlinkEscapeCount: number;
  copyValidatedAfterCapture: boolean;
  checks: {
    inventoryCompared: boolean;
    filesStatCompared: number;
    filesCopiedNofollow: number;
  };
};

export type ReviewSourceSnapshot = {
  schemaVersion: 1;
  sourceSnapshotId: string;
  directory: string;
  headSha: string | null;
  gitTree: string | null;
  baseline: ReviewBaseline;
  baselineDiff: ReviewBaselineDiff;
  files: MaterializedEntry[];
  directories: string[];
  gitChanges: FileChange[];
  exclusions: Exclusion[];
  materialization: ReviewSourceMaterializationVerdict;
  editorScope: "saved_files_on_disk";
};

function contained(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

function safeRelativePath(path: string): boolean {
  return (
    !/[\0\\:]/.test(path) && path.split("/").every((part) => part && part !== "." && part !== "..")
  );
}

function gitMetadataPath(path: string): boolean {
  return path.split("/").some((part) => part.toLowerCase() === ".git");
}

export function sameReviewFileStat(a: BigIntStats, b: BigIntStats): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.mode === b.mode &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}

async function verifyCanonicalPath(path: string): Promise<void> {
  if (relative(path, await realpath(path)) !== "")
    throw new Error("Review snapshot path changed or traverses a link");
}

async function inventoryDirectory(
  root: string,
  excluded: (path: string) => boolean,
  countPathEscape: () => void = () => undefined,
): Promise<Inventory> {
  const candidates: Candidate[] = [];
  const metadataPaths: string[] = [];
  const stack = [{ absolute: root, path: "" }];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    try {
      await verifyCanonicalPath(current.absolute);
    } catch (error) {
      if (error instanceof Error && error.message.includes("traverses a link")) countPathEscape();
      throw error;
    }
    for (const entry of await readdir(current.absolute, { withFileTypes: true })) {
      const path = current.path ? `${current.path}/${entry.name}` : entry.name;
      if (gitMetadataPath(path)) {
        metadataPaths.push(path);
        continue;
      }
      if (excluded(path)) continue;
      if (!safeRelativePath(path)) throw new Error("Unrepresentable review snapshot path");
      const kind = entry.isSymbolicLink()
        ? "symlink"
        : entry.isDirectory()
          ? "directory"
          : entry.isFile()
            ? "file"
            : "special";
      candidates.push({ path, kind });
      if (kind === "directory") stack.push({ absolute: join(current.absolute, entry.name), path });
    }
  }
  candidates.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  return {
    gitTree: null,
    headSha: null,
    gitChanges: [],
    ignoredPaths: [],
    metadataPaths: metadataPaths.sort(),
    candidates,
  };
}

async function gitInventory(root: string, excluded: (path: string) => boolean): Promise<Inventory> {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const prefix = decoder
    .decode(await runGitBytes(root, ["rev-parse", "--show-prefix"]))
    .replace(/\r?\n$/, "");
  const [gitTree, headSha, changes, ignored] = await Promise.all([
    captureCheckoutTree(root),
    getHeadCommit(root),
    listChanges(root, { includeUntrackedFiles: true }),
    runGitBytes(root, [
      "ls-files",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
      "-z",
      "--",
      ".",
    ]),
  ]);
  const tree = decoder.decode(
    await runGitBytes(root, ["ls-tree", "-r", "-z", "--full-tree", gitTree]),
  );
  const candidates: Candidate[] = [];
  for (const entry of tree.split("\0")) {
    if (!entry) continue;
    const tab = entry.indexOf("\t");
    const treePath = entry.slice(tab + 1);
    if (tab < 0 || !treePath.startsWith(prefix))
      throw new Error("Git returned an invalid review snapshot path");
    const path = treePath.slice(prefix.length);
    if (excluded(path)) continue;
    if (!safeRelativePath(path)) throw new Error("Unrepresentable review snapshot path");
    const mode = entry.slice(0, 6);
    if (mode === "160000") candidates.push({ path, kind: "submodule" });
    else if (mode === "120000") candidates.push({ path, kind: "symlink" });
    else if (mode === "100644" || mode === "100755") candidates.push({ path, kind: "file" });
    else throw new Error("Git returned an unsupported review snapshot mode");
  }
  const gitChanges = changes
    .filter(({ path }) => path.startsWith(prefix) && !excluded(path.slice(prefix.length)))
    .map(({ path, renamedFrom, ...change }) => ({
      ...change,
      path: path.slice(prefix.length),
      ...(renamedFrom?.startsWith(prefix) && !excluded(renamedFrom.slice(prefix.length))
        ? { renamedFrom: renamedFrom.slice(prefix.length) }
        : {}),
    }));
  const ignoredPaths = decoder
    .decode(ignored)
    .split("\0")
    .filter(Boolean)
    .map((path) => path.replace(/\/$/, ""));
  return {
    candidates,
    gitTree,
    headSha: headSha ?? null,
    ignoredPaths,
    gitChanges,
    metadataPaths: prefix ? [] : [".git"],
  };
}

function gitFileStatus(change: FileChange | undefined): FileStatus {
  if (change?.renamedFrom) return "renamed";
  if (change?.untracked) return "untracked";
  if (change?.unstaged) return "modified_unstaged";
  if (change?.staged) return "staged";
  return "tracked_unmodified";
}

async function copyRegularFile(
  source: string,
  target: string,
  path: string,
  stat: BigIntStats,
): Promise<FileContent> {
  await verifyCanonicalPath(source);
  let input: Awaited<ReturnType<typeof open>>;
  try {
    input = await open(
      source,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ELOOP") {
      throw new Error("Review snapshot path changed or traverses a link", { cause: error });
    }
    throw error;
  }
  try {
    await verifyCanonicalPath(source);
    if (!sameReviewFileStat(stat, await input.stat({ bigint: true })))
      throw new Error("Review snapshot source changed before copying");
    await mkdir(dirname(target), { recursive: true });
    const digest = createHash("sha256");
    const prefix: Buffer[] = [];
    let sizeBytes = 0;
    let binary = false;
    const measure = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        if (sizeBytes < 128) prefix.push(chunk.subarray(0, 128 - sizeBytes));
        sizeBytes += chunk.length;
        binary ||= chunk.includes(0);
        digest.update(chunk);
        callback(null, chunk);
      },
    });
    await pipeline(
      input.createReadStream({ autoClose: false }),
      measure,
      createWriteStream(target, { flags: "wx", mode: 0o600 }),
    );
    if (
      BigInt(sizeBytes) !== stat.size ||
      !sameReviewFileStat(stat, await input.stat({ bigint: true }))
    ) {
      throw new Error("Review snapshot source changed while copying");
    }
    const permissions = Number(stat.mode & 0o777n);
    await chmod(target, permissions);
    const lfsPointer = Buffer.concat(prefix)
      .toString("ascii")
      .startsWith("version https://git-lfs.github.com/spec/v1\n");
    return {
      path,
      sha256: digest.digest("hex"),
      sizeBytes,
      mode: (0o100000 | permissions).toString(8),
      binary,
      lfsPointer,
    };
  } finally {
    await input.close();
  }
}

type BaselineObject =
  | { status: "available"; bytes: Buffer; sizeBytes: number }
  | { status: "large"; sizeBytes: number }
  | { status: "missing" };

async function readBaselineObject(
  workspaceRoot: string,
  headSha: string,
  path: string,
): Promise<BaselineObject> {
  const spec = `${headSha}:./${path}`;
  let sizeOutput: Buffer;
  try {
    sizeOutput = await runGitBytes(workspaceRoot, ["cat-file", "-s", spec]);
  } catch {
    return { status: "missing" };
  }
  const sizeBytes = Number(sizeOutput.toString("utf8").trim());
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
    throw new Error("Git baseline object size is invalid");
  }
  if (sizeBytes > REVIEW_BASELINE_DIFF_PER_FILE_MAX_BYTES) {
    return { status: "large", sizeBytes };
  }
  const bytes = await runGitBytes(workspaceRoot, ["show", spec], {
    maxBuffer: REVIEW_BASELINE_DIFF_PER_FILE_MAX_BYTES + 1024,
  });
  return { status: "available", bytes, sizeBytes };
}

function baselineDiffOmission(
  reason: ReviewBaselineDiffOmission["reason"],
  detail: string,
): ReviewBaselineDiffOmission {
  return { reason, detail };
}

function diffEntryBase(
  change: FileChange,
): Omit<ReviewBaselineDiffEntry, "patch" | "patchBytes" | "omission"> {
  return {
    path: change.path,
    status: change.status,
    staged: change.staged === true,
    unstaged: change.unstaged === true,
    untracked: change.untracked === true,
    ...(change.renamedFrom ? { renamedFrom: change.renamedFrom } : {}),
  };
}

/**
 * Computes a bounded unified diff from the Git baseline to the exact immutable
 * final content copied into the snapshot. The original worktree is only used to
 * read immutable baseline objects; final bytes always come from the private copy.
 */
export async function computeReviewBaselineDiff(input: {
  workspaceRoot: string;
  snapshotDirectory: string;
  baseline: ReviewBaseline;
  gitChanges: readonly FileChange[];
  files: readonly MaterializedEntry[];
}): Promise<ReviewBaselineDiff> {
  const filesByPath = new Map(input.files.map((file) => [file.path, file]));
  const headSha = input.baseline.status === "available" ? input.baseline.reference : null;
  const sortedChanges = [...input.gitChanges].sort((a, b) =>
    Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)),
  );
  const entries: ReviewBaselineDiffEntry[] = [];

  for (const change of sortedChanges) {
    const deleted = change.status.includes("D");
    const added = change.untracked === true || change.status.includes("A");
    const finalFile = filesByPath.get(change.path);
    let omission: ReviewBaselineDiffOmission | null = null;
    let patch: string | null = null;
    let patchBytes = 0;
    let newBytes = Buffer.alloc(0);
    let oldBytes = Buffer.alloc(0);

    if (finalFile) {
      if (finalFile.sizeBytes > REVIEW_BASELINE_DIFF_PER_FILE_MAX_BYTES) {
        omission = baselineDiffOmission(
          "large",
          "final file exceeds the per-file diff cap; diff omitted",
        );
      } else {
        newBytes = await readFile(join(input.snapshotDirectory, change.path));
      }
    } else if (!deleted) {
      omission = baselineDiffOmission(
        "unsupported_file_type",
        "changed path is not a regular file in the immutable snapshot; diff omitted",
      );
    }

    if (!omission) {
      const baselinePath = change.renamedFrom ?? change.path;
      const needsBaselineObject = !(added && !change.renamedFrom);
      if (needsBaselineObject) {
        if (!headSha) {
          omission = baselineDiffOmission(
            "baseline_unavailable",
            "Git baseline is unavailable; diff omitted",
          );
        } else {
          const baselineObject = await readBaselineObject(
            input.workspaceRoot,
            headSha,
            baselinePath,
          );
          if (baselineObject.status === "missing") {
            omission = baselineDiffOmission(
              "baseline_unavailable",
              "baseline file is unavailable in the Git HEAD object; diff omitted",
            );
          } else if (baselineObject.status === "large") {
            omission = baselineDiffOmission(
              "large",
              "baseline file exceeds the per-file diff cap; diff omitted",
            );
          } else {
            oldBytes = Buffer.from(baselineObject.bytes);
          }
        }
      }
    }

    if (!omission) {
      if ((finalFile?.binary ?? false) || oldBytes.includes(0) || newBytes.includes(0)) {
        omission = baselineDiffOmission("binary", "binary content detected; diff omitted");
      } else {
        const oldName =
          added && !change.renamedFrom ? "/dev/null" : `a/${change.renamedFrom ?? change.path}`;
        const newName = deleted ? "/dev/null" : `b/${change.path}`;
        patch = createTwoFilesPatch(
          oldName,
          newName,
          oldBytes.toString("utf8"),
          newBytes.toString("utf8"),
        );
        patchBytes = Buffer.byteLength(patch, "utf8");
        if (patchBytes > REVIEW_BASELINE_DIFF_PER_FILE_MAX_BYTES) {
          patch = null;
          omission = baselineDiffOmission(
            "large",
            "unified diff exceeds the per-file cap; diff omitted",
          );
        }
      }
    }

    entries.push({ ...diffEntryBase(change), patch, patchBytes, omission });
  }

  let includedPatchBytes = 0;
  const boundedEntries = entries.map((entry) => {
    if (entry.patch === null) return entry;
    if (includedPatchBytes + entry.patchBytes > REVIEW_BASELINE_DIFF_TOTAL_MAX_BYTES) {
      return {
        ...entry,
        patch: null,
        omission: baselineDiffOmission(
          "total_cap_exceeded",
          "total baseline diff cap exceeded; diff omitted",
        ),
      };
    }
    includedPatchBytes += entry.patchBytes;
    return entry;
  });

  return {
    schemaVersion: 1,
    format: "unified-diff/v1",
    ordering: "path",
    baseline: input.baseline,
    perFileMaxBytes: REVIEW_BASELINE_DIFF_PER_FILE_MAX_BYTES,
    totalMaxBytes: REVIEW_BASELINE_DIFF_TOTAL_MAX_BYTES,
    entries: boundedEntries,
    includedPatchBytes,
    omittedFileCount: boundedEntries.filter((entry) => entry.omission !== null).length,
  };
}

/** Capture the saved project into a private, distinct directory and validate the source again before publishing it. */
export async function materializeReviewSource(
  workspaceDirectory: string,
  snapshotParent: string,
  options: {
    excludePaths?: readonly string[];
    requiredIgnoredPaths?: readonly string[];
    rejectEscapingSymlinks?: boolean;
  } = {},
): Promise<ReviewSourceSnapshot> {
  const root = await realpath(workspaceDirectory);
  const parent = await realpath(snapshotParent);
  if (contained(root, parent))
    throw new Error("Review snapshot storage must be outside the project");
  const requested = [...new Set(options.excludePaths ?? [])];
  if (requested.some((path) => !safeRelativePath(path)))
    throw new Error("Invalid review snapshot exclusion");
  const excluded = (path: string) =>
    gitMetadataPath(path) ||
    requested.some((pattern) => path === pattern || path.startsWith(`${pattern}/`));
  const requiredIgnored = [...new Set(options.requiredIgnoredPaths ?? [])].sort();
  if (requiredIgnored.some((path) => !safeRelativePath(path) || excluded(path))) {
    throw new Error("Invalid required review snapshot file");
  }
  const git = await isGitRepository(root);
  if (!git && resolveRepo(root))
    throw new Error("Git status is unavailable for the review snapshot");
  let pathEscapeCount = 0;
  let symlinkEscapeCount = 0;
  let filesCopiedNofollow = 0;
  const countPathEscape = () => {
    pathEscapeCount += 1;
  };
  const before = git
    ? await gitInventory(root, excluded)
    : await inventoryDirectory(root, excluded, countPathEscape);
  const requiredIgnoredFiles: Candidate[] = [];
  for (const path of requiredIgnored) {
    if (before.candidates.some((candidate) => candidate.path === path && candidate.kind === "file"))
      continue;
    if (
      !before.ignoredPaths.some((ignored) => path === ignored || path.startsWith(`${ignored}/`))
    ) {
      throw new Error("Required ignored snapshot file is unavailable");
    }
    requiredIgnoredFiles.push({ path, kind: "file", requiredIgnored: true });
  }
  const candidates = [...before.candidates, ...requiredIgnoredFiles].sort((a, b) =>
    Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)),
  );
  const inputFiles = new Map<string, BigIntStats>();
  const verifyInputPath = async (path: string): Promise<void> => {
    try {
      await verifyCanonicalPath(path);
    } catch (error) {
      if (error instanceof Error && error.message.includes("traverses a link")) countPathEscape();
      throw error;
    }
  };
  for (const candidate of candidates) {
    if (candidate.kind === "symlink") {
      try {
        if (!contained(root, await realpath(join(root, candidate.path)))) symlinkEscapeCount += 1;
      } catch {
        symlinkEscapeCount += 1;
      }
    }
    if (candidate.kind !== "file") continue;
    const path = join(root, candidate.path);
    await verifyInputPath(path);
    const stat = await lstat(path, { bigint: true });
    if (!stat.isFile()) throw new Error("Review snapshot source is no longer a regular file");
    inputFiles.set(path, stat);
  }
  if (options.rejectEscapingSymlinks === true && symlinkEscapeCount > 0)
    throw new Error("Review snapshot symlink target escapes the workspace or is unavailable");
  const directory = await mkdtemp(join(parent, "review-source-"));
  try {
    const files: MaterializedEntry[] = [];
    const directories = new Set<string>();
    const gitChanges = new Map(before.gitChanges.map((change) => [change.path, change]));
    const exclusions: Exclusion[] = requested.map((path) => ({ path, reason: "requested" }));
    exclusions.push(
      ...before.metadataPaths.map((path) => ({ path, reason: "repository_metadata" as const })),
    );
    exclusions.push(
      ...before.ignoredPaths
        .filter((path) => !excluded(path) && !requiredIgnored.includes(path))
        .map((path) => ({ path, reason: "git_ignored" as const })),
    );
    for (const candidate of candidates) {
      const path = join(root, candidate.path);
      const target = join(directory, candidate.path);
      if (candidate.kind === "directory") {
        await mkdir(target, { recursive: true });
        directories.add(candidate.path);
      } else if (candidate.kind === "file") {
        const stat = inputFiles.get(path);
        if (!stat) throw new Error("Review snapshot file is missing from the initial inventory");
        let entry: FileContent;
        try {
          entry = await copyRegularFile(path, target, candidate.path, stat);
          filesCopiedNofollow += 1;
        } catch (error) {
          if (error instanceof Error && error.message.includes("traverses a link"))
            countPathEscape();
          throw error;
        }
        const status = candidate.requiredIgnored
          ? "ignored_required"
          : git
            ? gitFileStatus(gitChanges.get(candidate.path))
            : "non_git_file";
        files.push({ ...entry, status });
        for (
          let ancestor = posix.dirname(candidate.path);
          ancestor !== ".";
          ancestor = posix.dirname(ancestor)
        )
          directories.add(ancestor);
      } else {
        exclusions.push({ path: candidate.path, reason: candidate.kind });
      }
    }

    const baseline: ReviewBaseline = before.headSha
      ? { status: "available", reference: before.headSha }
      : { status: "unavailable", reason: git ? "no_git_head" : "not_git" };
    const baselineDiff = await computeReviewBaselineDiff({
      workspaceRoot: root,
      snapshotDirectory: directory,
      baseline,
      gitChanges: before.gitChanges,
      files,
    });

    const after = git
      ? await gitInventory(root, excluded)
      : await inventoryDirectory(root, excluded, countPathEscape);
    // The Git tree is a capture aid. Opted-out file changes are outside this snapshot's content.
    if (requested.length > 0) after.gitTree = before.gitTree;
    const inventoryCompared = JSON.stringify(after) === JSON.stringify(before);
    if (!inventoryCompared) {
      throw new Error("Review snapshot inventory changed while copying");
    }
    let filesStatCompared = 0;
    for (const [path, stat] of inputFiles) {
      await verifyInputPath(path);
      if (!sameReviewFileStat(stat, await lstat(path, { bigint: true })))
        throw new Error("Review snapshot source changed while copying");
      filesStatCompared += 1;
    }
    const captureConsistent = inventoryCompared && filesStatCompared === inputFiles.size;
    const fileIdentity = files.map(({ path, sha256, sizeBytes, mode }) => [
      path,
      sha256,
      sizeBytes,
      mode,
    ]);
    const directoryPaths = [...directories].sort();
    const digest = createHash("sha256")
      .update(JSON.stringify([fileIdentity, directoryPaths]))
      .digest("hex");
    return {
      schemaVersion: 1,
      sourceSnapshotId: `sha256:${digest}`,
      directory,
      headSha: before.headSha,
      gitTree: before.gitTree,
      baseline,
      baselineDiff,
      files,
      directories: directoryPaths,
      gitChanges: before.gitChanges,
      exclusions,
      materialization: {
        captureConsistent,
        mutationDuringCapture: captureConsistent ? "none_detected" : "detected",
        pathEscapeCount,
        symlinkEscapeCount,
        copyValidatedAfterCapture: false,
        checks: {
          inventoryCompared,
          filesStatCompared,
          filesCopiedNofollow,
        },
      },
      editorScope: "saved_files_on_disk",
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}
