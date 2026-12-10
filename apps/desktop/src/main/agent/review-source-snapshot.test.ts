import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { rmSync, symlinkSync, watch, writeFileSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  materializeReviewSource,
  REVIEW_BASELINE_DIFF_PER_FILE_MAX_BYTES,
  REVIEW_BASELINE_DIFF_TOTAL_MAX_BYTES,
} from "./review-source-snapshot";

const fsHooks = vi.hoisted(() => ({
  beforeOpen: undefined as undefined | ((path: string) => void),
  beforeRealpath: undefined as undefined | ((path: string) => void),
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: unknown[]) => {
      if (typeof args[0] === "string") fsHooks.beforeOpen?.(args[0]);
      return (actual.open as unknown as (...input: unknown[]) => Promise<unknown>)(...args);
    },
    realpath: async (...args: unknown[]) => {
      if (typeof args[0] === "string") fsHooks.beforeRealpath?.(args[0]);
      return (actual.realpath as unknown as (...input: unknown[]) => Promise<unknown>)(...args);
    },
  };
});

const execFileAsync = promisify(execFile);
let fixture: string;
let project: string;
let snapshots: string;

async function git(...args: string[]): Promise<string> {
  return (await execFileAsync("git", args, { cwd: project, windowsHide: true })).stdout.trim();
}

beforeEach(async () => {
  fixture = await mkdtemp(join(tmpdir(), "praxis-source-snapshot-"));
  project = join(fixture, "project");
  snapshots = join(fixture, "snapshots");
  await mkdir(project);
  await mkdir(snapshots);
});

afterEach(async () => {
  await rm(fixture, { recursive: true, force: true });
});

it("copies the saved checkout, retaining binary bytes and modes without updating HEAD or the real index", async () => {
  await git("init");
  await git("config", "user.name", "Review fixture");
  await git("config", "user.email", "fixture@example.test");
  await git("config", "core.autocrlf", "false");
  await git("config", "status.renames", "true");
  await writeFile(join(project, ".gitignore"), "runtime/\n");
  await writeFile(join(project, "settings.txt"), "base\n");
  await writeFile(join(project, "removed.txt"), "delete me\n");
  await writeFile(join(project, "old.txt"), "rename me\n");
  await writeFile(join(project, "staged.txt"), "base\n");
  await writeFile(join(project, "local-only.txt"), "omitted fixture\n");
  await writeFile(join(project, "script.sh"), "#!/bin/sh\nexit 0\n");
  if (process.platform !== "win32") await chmod(join(project, "script.sh"), 0o755);
  await git("add", ".");
  await git("commit", "-m", "initial");
  await writeFile(join(project, "settings.txt"), "staged bytes\n");
  await writeFile(join(project, "staged.txt"), "staged only\n");
  await git("add", "settings.txt", "staged.txt");
  await writeFile(join(project, "settings.txt"), "current disk bytes\n");
  await git("mv", "old.txt", "new.txt");
  await rm(join(project, "removed.txt"));
  await mkdir(join(project, "assets"));
  const binary = Buffer.from([0, 255, 10, 254]);
  await writeFile(join(project, "assets", "image.bin"), binary);
  await mkdir(join(project, "runtime"));
  await writeFile(join(project, "runtime", "fixture.conf"), "authorized ignored fixture\n");
  await writeFile(join(project, "runtime", "private.conf"), "excluded fixture\n");
  const head = await git("rev-parse", "HEAD");
  const index = await readFile(join(project, ".git", "index"));
  const options = {
    requiredIgnoredPaths: ["runtime/fixture.conf"],
    excludePaths: ["local-only.txt"],
  };

  const first = await materializeReviewSource(project, snapshots, options);
  const second = await materializeReviewSource(project, snapshots, options);
  expect(first.headSha).toBe(head);
  expect(first.baseline).toEqual({ status: "available", reference: head });
  expect(first.sourceSnapshotId).toMatch(/^sha256:[a-f0-9]{64}$/);
  expect(first.sourceSnapshotId).toBe(second.sourceSnapshotId);
  const fileIdentity = first.files.map(({ path, sha256, sizeBytes, mode }) => [
    path,
    sha256,
    sizeBytes,
    mode,
  ]);
  expect(first.sourceSnapshotId).toBe(
    `sha256:${createHash("sha256")
      .update(JSON.stringify([fileIdentity, first.directories]))
      .digest("hex")}`,
  );
  expect(first.materialization).toEqual({
    captureConsistent: true,
    mutationDuringCapture: "none_detected",
    pathEscapeCount: 0,
    symlinkEscapeCount: 0,
    copyValidatedAfterCapture: false,
    checks: {
      inventoryCompared: true,
      filesStatCompared: 7,
      filesCopiedNofollow: 7,
    },
  });
  expect(first.materialization.checks.filesStatCompared).toBe(first.files.length);
  expect(first.materialization.checks.filesCopiedNofollow).toBe(first.files.length);
  expect(first.directory).not.toBe(second.directory);
  expect(first.files).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        path: "assets/image.bin",
        status: "untracked",
        binary: true,
        sha256: createHash("sha256").update(binary).digest("hex"),
      }),
      expect.objectContaining({ path: "settings.txt", status: "modified_unstaged" }),
      expect.objectContaining({ path: "staged.txt", status: "staged" }),
      expect.objectContaining({ path: "new.txt", status: "renamed" }),
      expect.objectContaining({ path: "runtime/fixture.conf", status: "ignored_required" }),
    ]),
  );
  expect(first.gitChanges).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ path: "removed.txt", status: "D" }),
      expect.objectContaining({ path: "settings.txt", staged: true, unstaged: true }),
      expect.objectContaining({ path: "new.txt", renamedFrom: "old.txt" }),
    ]),
  );
  expect(first.baselineDiff).toMatchObject({
    schemaVersion: 1,
    format: "unified-diff/v1",
    ordering: "path",
    baseline: { status: "available", reference: head },
    perFileMaxBytes: REVIEW_BASELINE_DIFF_PER_FILE_MAX_BYTES,
    totalMaxBytes: REVIEW_BASELINE_DIFF_TOTAL_MAX_BYTES,
    omittedFileCount: 1,
  });
  expect(first.baselineDiff).toEqual(second.baselineDiff);
  expect(first.baselineDiff.entries.map(({ path }) => path)).toEqual([
    "assets/image.bin",
    "new.txt",
    "removed.txt",
    "settings.txt",
    "staged.txt",
  ]);
  const diffEntries = new Map(first.baselineDiff.entries.map((entry) => [entry.path, entry]));
  const settingsDiff = diffEntries.get("settings.txt");
  expect(settingsDiff?.patch).toContain("--- a/settings.txt");
  expect(settingsDiff?.patch).toContain("+++ b/settings.txt");
  expect(settingsDiff?.patch).toContain("-base");
  expect(settingsDiff?.patch).toContain("+current disk bytes");
  expect(diffEntries.get("staged.txt")?.patch).toContain("+staged only");
  expect(diffEntries.get("removed.txt")?.patch).toContain("+++ /dev/null");
  expect(diffEntries.get("removed.txt")?.patch).toContain("-delete me");
  expect(diffEntries.get("new.txt")?.patch).toContain("--- a/old.txt");
  expect(diffEntries.get("new.txt")?.patch).toContain("+++ b/new.txt");
  expect(diffEntries.get("assets/image.bin")).toMatchObject({
    patch: null,
    omission: { reason: "binary" },
  });
  const includedPatchBytes = first.baselineDiff.entries
    .filter((entry) => entry.patch !== null)
    .reduce((sum, entry) => sum + entry.patchBytes, 0);
  expect(first.baselineDiff.includedPatchBytes).toBe(includedPatchBytes);
  expect(first.baselineDiff.includedPatchBytes).toBeLessThanOrEqual(
    REVIEW_BASELINE_DIFF_TOTAL_MAX_BYTES,
  );
  expect(await readFile(join(first.directory, "assets", "image.bin"))).toEqual(binary);
  expect(await readFile(join(first.directory, "settings.txt"), "utf8")).toBe(
    "current disk bytes\n",
  );
  expect(await readFile(join(first.directory, "runtime", "fixture.conf"), "utf8")).toBe(
    "authorized ignored fixture\n",
  );
  for (const omitted of [
    "removed.txt",
    "old.txt",
    "local-only.txt",
    ".git",
    "runtime/private.conf",
  ]) {
    await expect(stat(join(first.directory, omitted))).rejects.toMatchObject({ code: "ENOENT" });
  }
  expect(first.exclusions).toEqual(
    expect.arrayContaining([
      { path: "local-only.txt", reason: "requested" },
      { path: ".git", reason: "repository_metadata" },
    ]),
  );
  if (process.platform !== "win32")
    expect((await stat(join(first.directory, "script.sh"))).mode & 0o777).toBe(0o755);
  expect(await readFile(join(project, ".git", "index"))).toEqual(index);
  expect(await git("rev-parse", "HEAD")).toBe(head);

  await git("add", "settings.txt");
  const staged = await materializeReviewSource(project, snapshots, options);
  expect(staged.files.find(({ path }) => path === "settings.txt")?.status).toBe("staged");
  expect(staged.sourceSnapshotId).toBe(first.sourceSnapshotId);
  await writeFile(join(project, "settings.txt"), "edited after capture\n");
  const edited = await materializeReviewSource(project, snapshots, options);
  expect(edited.sourceSnapshotId).not.toBe(first.sourceSnapshotId);
  expect(await readFile(join(first.directory, "settings.txt"), "utf8")).toBe(
    "current disk bytes\n",
  );
});

it("bounds baseline diffs per file and marks oversized content as omitted", async () => {
  await git("init");
  await git("config", "user.name", "Review fixture");
  await git("config", "user.email", "fixture@example.test");
  await writeFile(join(project, "base.txt"), "base\n");
  await git("add", ".");
  await git("commit", "-m", "initial");
  await writeFile(join(project, "large.txt"), `${"x".repeat(66 * 1024)}\n`);

  const captured = await materializeReviewSource(project, snapshots);
  expect(captured.baselineDiff.entries).toHaveLength(1);
  expect(captured.baselineDiff.entries[0]).toMatchObject({
    path: "large.txt",
    patch: null,
    patchBytes: 0,
    omission: {
      reason: "large",
      detail: "final file exceeds the per-file diff cap; diff omitted",
    },
  });
  expect(captured.baselineDiff.includedPatchBytes).toBe(0);
  expect(captured.baselineDiff.omittedFileCount).toBe(1);
});

it("applies the total baseline diff cap in deterministic path order", async () => {
  await git("init");
  await git("config", "user.name", "Review fixture");
  await git("config", "user.email", "fixture@example.test");
  await writeFile(join(project, "base.txt"), "base\n");
  await git("add", ".");
  await git("commit", "-m", "initial");
  for (const name of ["a.txt", "b.txt", "c.txt", "d.txt", "e.txt"]) {
    await writeFile(join(project, name), `${name.repeat(12_500)}\n`);
  }

  const captured = await materializeReviewSource(project, snapshots);
  expect(captured.baselineDiff.entries.map(({ path }) => path)).toEqual([
    "a.txt",
    "b.txt",
    "c.txt",
    "d.txt",
    "e.txt",
  ]);
  for (const path of ["a.txt", "b.txt", "c.txt", "d.txt"]) {
    expect(captured.baselineDiff.entries.find((entry) => entry.path === path)?.patch).toContain(
      `+++ b/${path}`,
    );
  }
  expect(captured.baselineDiff.entries.find((entry) => entry.path === "e.txt")).toMatchObject({
    patch: null,
    omission: { reason: "total_cap_exceeded" },
  });
  expect(captured.baselineDiff.includedPatchBytes).toBeLessThanOrEqual(
    REVIEW_BASELINE_DIFF_TOTAL_MAX_BYTES,
  );
  expect(captured.baselineDiff.omittedFileCount).toBe(1);
});

it("scopes a Git snapshot to the requested subdirectory and preserves valid Unicode names", async () => {
  await git("init");
  await git("config", "user.name", "Review fixture");
  await git("config", "user.email", "fixture@example.test");
  const subdirectory = join(project, "nested workspace");
  await mkdir(subdirectory);
  const unicodeName = "tracked \uFFFD.txt";
  await writeFile(join(project, "outside.txt"), "outside the snapshot scope\n");
  await writeFile(join(subdirectory, unicodeName), "inside the snapshot scope\n");
  await git("add", ".");
  await git("commit", "-m", "initial");
  await writeFile(join(subdirectory, unicodeName), "inside the updated snapshot scope\n");

  const captured = await materializeReviewSource(subdirectory, snapshots);
  expect(captured.files.map(({ path }) => path)).toEqual([unicodeName]);
  expect(captured.baselineDiff.entries).toHaveLength(1);
  expect(captured.baselineDiff.entries[0]?.patch).toContain("-inside the snapshot scope");
  expect(captured.baselineDiff.entries[0]?.patch).toContain("+inside the updated snapshot scope");
  expect(await readFile(join(captured.directory, unicodeName), "utf8")).toBe(
    "inside the updated snapshot scope\n",
  );
  expect(await readdir(captured.directory)).toEqual([unicodeName]);
});

it("captures a non-Git directory with explicit exclusions and without following links", async () => {
  await mkdir(join(project, "empty"));
  await mkdir(join(project, "nested", ".git"), { recursive: true });
  await writeFile(join(project, "index.html"), "<main>fixture</main>\n");
  await writeFile(join(project, "local-only.txt"), "omitted fixture\n");
  await writeFile(join(project, "nested", ".git", "config"), "repository metadata fixture\n");
  await writeFile(join(project, "target.txt"), "inside\n");
  if (process.platform !== "win32") {
    await symlink(join(project, "target.txt"), join(project, "link.txt"));
  }

  const captured = await materializeReviewSource(project, snapshots, {
    excludePaths: ["local-only.txt"],
  });
  expect(captured).toMatchObject({
    headSha: null,
    baseline: { status: "unavailable", reason: "not_git" },
    editorScope: "saved_files_on_disk",
  });
  expect(captured.files.map(({ path, status }) => [path, status])).toEqual([
    ["index.html", "non_git_file"],
    ["target.txt", "non_git_file"],
  ]);
  expect(captured.directories).toEqual(["empty", "nested"]);
  expect(captured.exclusions).toEqual(
    expect.arrayContaining([{ path: "nested/.git", reason: "repository_metadata" }]),
  );
  if (process.platform !== "win32")
    expect(captured.exclusions).toContainEqual({ path: "link.txt", reason: "symlink" });
  await expect(stat(join(captured.directory, "link.txt"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(stat(join(captured.directory, "nested", ".git"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(await readdir(join(captured.directory, "empty"))).toEqual([]);
});

it("rejects snapshot storage inside the source and paths that escape the project", async () => {
  await expect(materializeReviewSource(project, project)).rejects.toThrow(/outside the project/);
  await expect(
    materializeReviewSource(project, snapshots, { excludePaths: ["../secret"] }),
  ).rejects.toThrow(/exclusion/);
  await expect(
    materializeReviewSource(project, snapshots, { requiredIgnoredPaths: ["../secret"] }),
  ).rejects.toThrow(/required/);
  expect(await readdir(snapshots)).toEqual([]);
});

it("counts but does not reject escaping or dangling symlinks by default", async () => {
  if (process.platform === "win32") return;
  await writeFile(join(project, "inside.txt"), "inside\n");
  const external = join(fixture, "outside.txt");
  await writeFile(external, "outside\n");
  await symlink(external, join(project, "link.txt"));
  await symlink(join(fixture, "missing.txt"), join(project, "dangling.txt"));

  const captured = await materializeReviewSource(project, snapshots);
  expect(captured.materialization.symlinkEscapeCount).toBe(2);
  expect(captured.files.map(({ path }) => path)).toEqual(["inside.txt"]);
  expect(captured.exclusions).toEqual(
    expect.arrayContaining([
      { path: "link.txt", reason: "symlink" },
      { path: "dangling.txt", reason: "symlink" },
    ]),
  );
  await expect(stat(join(captured.directory, "link.txt"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("rejects an escaping symlink before copying when the caller opts in", async () => {
  if (process.platform === "win32") return;
  await writeFile(join(project, "inside.txt"), "inside\n");
  const external = join(fixture, "outside.txt");
  await writeFile(external, "outside\n");
  await symlink(external, join(project, "link.txt"));

  await expect(
    materializeReviewSource(project, snapshots, { rejectEscapingSymlinks: true }),
  ).rejects.toThrow(/symlink target escapes the workspace/);
  expect(await readdir(snapshots)).toEqual([]);
});

it("discards a snapshot when a source file is replaced by a link before copying metadata", async () => {
  if (process.platform === "win32") return;
  const changing = join(project, "linked.txt");
  await writeFile(changing, "regular file\n");
  const external = join(fixture, "outside.txt");
  await writeFile(external, "outside\n");
  fsHooks.beforeRealpath = (path) => {
    if (path !== changing) return;
    fsHooks.beforeRealpath = undefined;
    rmSync(changing);
    symlinkSync(external, changing);
  };
  try {
    await expect(materializeReviewSource(project, snapshots)).rejects.toThrow(/traverses a link/);
    expect(await readdir(snapshots)).toEqual([]);
  } finally {
    fsHooks.beforeRealpath = undefined;
  }
});

it("normalizes ELOOP when a source file is replaced by a link before O_NOFOLLOW open", async () => {
  if (process.platform === "win32") return;
  const changing = join(project, "linked.txt");
  await writeFile(changing, "regular file\n");
  const external = join(fixture, "outside.txt");
  await writeFile(external, "outside\n");
  fsHooks.beforeOpen = (path) => {
    if (path !== changing) return;
    fsHooks.beforeOpen = undefined;
    rmSync(changing);
    symlinkSync(external, changing);
  };
  try {
    await expect(materializeReviewSource(project, snapshots)).rejects.toThrow(/traverses a link/);
    expect(await readdir(snapshots)).toEqual([]);
  } finally {
    fsHooks.beforeOpen = undefined;
  }
});

it("discards a snapshot when a source file changes after the initial inventory", async () => {
  await writeFile(join(project, "a.bin"), Buffer.alloc(8 * 1024 * 1024));
  const changing = join(project, "z.txt");
  await writeFile(changing, "original\n");
  const watcher = watch(snapshots, (_event, path) => {
    if (!path?.startsWith("review-source-")) return;
    watcher.close();
    writeFileSync(changing, "edited during capture\n");
  });
  try {
    await expect(materializeReviewSource(project, snapshots)).rejects.toThrow(/changed/);
    expect(await readFile(changing, "utf8")).toBe("edited during capture\n");
    expect(await readdir(snapshots)).toEqual([]);
  } finally {
    watcher.close();
  }
});
