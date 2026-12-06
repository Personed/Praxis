import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveProjectModelRevision } from "./project-model-revision";

const execFileAsync = promisify(execFile);
let cwd = "";

async function git(...args: string[]): Promise<void> {
  await execFileAsync("git", args, { cwd, windowsHide: true });
}

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "modus-project-model-revision-"));
  await git("init");
  await git("config", "user.email", "test@example.com");
  await git("config", "user.name", "Modus Test");
  await writeFile(join(cwd, "tracked.txt"), "base\n");
  await git("add", "tracked.txt");
  await git("commit", "-m", "initial");
});

afterEach(async () => {
  await rm(cwd, { force: true, recursive: true });
});

describe("project model workspace revision", () => {
  it("changes after editing tracked content and becomes coherent again after checkout", async () => {
    const clean = await resolveProjectModelRevision(cwd);
    expect(clean).toBeDefined();
    await writeFile(join(cwd, "tracked.txt"), "edited\n");
    const edited = await resolveProjectModelRevision(cwd);
    expect(edited?.head).toBe(clean?.head);
    expect(edited?.revision).not.toBe(clean?.revision);

    await git("checkout", "--", "tracked.txt");
    const reverted = await resolveProjectModelRevision(cwd);
    expect(reverted?.revision).toBe(clean?.revision);
  });

  it("does not self-invalidate when the generated CodeGraph index changes", async () => {
    const clean = await resolveProjectModelRevision(cwd);
    await mkdir(join(cwd, ".codegraph"), { recursive: true });
    await writeFile(join(cwd, ".codegraph", "codegraph.db"), "first\n");

    const indexed = await resolveProjectModelRevision(cwd);
    expect(indexed?.revision).toBe(clean?.revision);
    await writeFile(join(cwd, ".codegraph", "codegraph.db"), "updated\n");
    expect((await resolveProjectModelRevision(cwd))?.revision).toBe(clean?.revision);
  });

  it("changes across a branch switch even when the path is the same", async () => {
    const beforeBranch = await resolveProjectModelRevision(cwd);
    await git("checkout", "-b", "c5-branch");
    await writeFile(join(cwd, "tracked.txt"), "branch\n");
    await git("add", "tracked.txt");
    await git("commit", "-m", "branch change");
    const onBranch = await resolveProjectModelRevision(cwd);

    expect(onBranch?.head).not.toBe(beforeBranch?.head);
    expect(onBranch?.revision).not.toBe(beforeBranch?.revision);
  });
});
