import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  watch,
  writeFileSync,
} from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error structural .mjs validator has no TypeScript declarations
import { validateRev005Fixture } from "../../../scripts/validate-rev005-context-contract.mjs";
import { buildReviewContextBundle, validateReviewContextBundle } from "./review-context-bundle";

const contract = JSON.parse(
  readFileSync(
    new URL(
      "../../../../../docs/super-reviewer/rev005-context-snapshot-contract.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [key, stable(entry)]),
    );
  return value;
}
function digest(value: unknown): string {
  return `sha256:${createHash("sha256")
    .update(JSON.stringify(stable(value)))
    .digest("hex")}`;
}

function root() {
  return mkdtempSync(join(tmpdir(), "rev005-context-bundle-"));
}
function history(entries = 2, pageSize = 1) {
  const scope = { runId: "run", originSessionId: "session", originAgentRunId: "agent-run" };
  const snapshot = {
    ...scope,
    originKind: "agent_tool_invocation" as const,
    originMessageId: "message",
    originRequestEventCursor: null,
    eventCursor: entries,
    entryCount: entries,
  };
  const all = Array.from({ length: entries }, (_, index) => ({
    sequence: index + 1,
    kind: "event" as const,
    recordId: `event-${index + 1}`,
    originEventCursor: index + 1,
    payloadJson: "{}",
    createdAt: "2026-01-01T00:00:00.000Z",
  }));
  return {
    readPage: (_scope: unknown, options?: { cursor?: { afterSequence: number } }) => {
      const after = options?.cursor?.afterSequence ?? 0;
      const pageEntries = all.slice(after, after + pageSize);
      const last = pageEntries.at(-1);
      return {
        snapshot,
        entries: pageEntries,
        nextCursor:
          last && last.sequence < entries
            ? { ...scope, eventCursor: entries, afterSequence: last.sequence }
            : null,
      };
    },
  };
}
function input(dir: string, workspace: string) {
  mkdirSync(join(dir, "staging"), { recursive: true });
  return {
    artifactRoot: join(dir, "artifacts"),
    workspaceRoot: workspace,
    snapshotParent: join(dir, "staging"),
    scope: {
      runId: "run",
      originSessionId: "session",
      originAgentRunId: "agent-run",
      originMessageId: "message",
    },
    objective: "review exactly",
    acceptanceCriteria: ["criterion"],
    instructionRefs: ["instruction"],
    decisionRefs: ["decision"],
    attachmentRefs: ["attachment"],
    history: history(),
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}
describe("review context bundle", () => {
  it("builds an immutable bundle from a real Git fixture and reports only known contract nonconformities", async () => {
    const dir = root();
    const workspace = join(dir, "workspace");
    mkdirSync(workspace, { recursive: true });
    execFileSync("git", ["init"], { cwd: workspace });
    execFileSync("git", ["config", "user.email", "fixture@example.test"], { cwd: workspace });
    execFileSync("git", ["config", "user.name", "fixture"], { cwd: workspace });
    writeFileSync(join(workspace, "base.txt"), "base\n");
    writeFileSync(join(workspace, "removed.txt"), "removed\n");
    writeFileSync(join(workspace, "old.txt"), "rename\n");
    execFileSync("git", ["add", "."], { cwd: workspace });
    execFileSync("git", ["commit", "-m", "base"], { cwd: workspace });
    writeFileSync(join(workspace, "base.txt"), "dirty\n");
    writeFileSync(join(workspace, "staged.txt"), "staged\n");
    execFileSync("git", ["add", "staged.txt"], { cwd: workspace });
    execFileSync("git", ["rm", "removed.txt"], { cwd: workspace });
    execFileSync("git", ["mv", "old.txt", "new.txt"], { cwd: workspace });
    writeFileSync(join(workspace, "new.bin"), Buffer.from([0, 255]));
    const built = await buildReviewContextBundle(input(dir, workspace));
    expect(validateRev005Fixture("real-git", built.document, contract)).toEqual([
      'real-git.sourceSnapshot.materialization.crossSessionAccess: invalid value "not_enforced_in_this_slice"',
      "real-git.secretBoundary: secrets must stay outside model context",
      "real-git.secretBoundary: cross-session access must be denied",
    ]);
    expect((built.document.contextBundle as Record<string, unknown>).omissions).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "editor_buffer" })]),
    );
    expect((built.document.contextBundle as Record<string, unknown>).omissions).toEqual(
      expect.not.arrayContaining([expect.objectContaining({ kind: "dispatch_integration" })]),
    );
    const manifest = built.document.manifestEntries as Array<{
      path: string;
      status: string;
      binary: boolean;
    }>;
    expect(manifest).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "base.txt", status: "modified_unstaged" }),
        expect.objectContaining({ path: "staged.txt", status: "staged" }),
        expect.objectContaining({ path: "new.txt", status: "renamed" }),
        expect.objectContaining({ path: "new.bin", status: "untracked", binary: true }),
      ]),
    );
    const sourceSnapshot = built.document.sourceSnapshot as Record<string, unknown>;
    const verdict = sourceSnapshot.materialization as Record<string, unknown>;
    expect(sourceSnapshot.captureConsistent).toBe(true);
    expect(sourceSnapshot.mutationDuringCapture).toBe("none_detected");
    expect(verdict).toMatchObject({
      captureConsistent: true,
      mutationDuringCapture: "none_detected",
      pathEscapeCount: 0,
      symlinkEscapeCount: 0,
      copyValidatedAfterCapture: true,
      crossSessionAccess: "not_enforced_in_this_slice",
      checks: {
        inventoryCompared: true,
        filesStatCompared: manifest.length,
        filesCopiedNofollow: manifest.length,
      },
    });
    expect((built.document.sourceSnapshot as Record<string, unknown>).gitChanges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "removed.txt", status: "D" }),
        expect.objectContaining({ path: "new.txt", renamedFrom: "old.txt" }),
      ]),
    );
    const baselineDiff = sourceSnapshot.baselineDiff as {
      format: string;
      entries: Array<{ path: string; patch: string | null; omission?: { reason: string } | null }>;
    };
    expect(baselineDiff.format).toBe("unified-diff/v1");
    const diffEntries = new Map(baselineDiff.entries.map((entry) => [entry.path, entry]));
    expect(diffEntries.get("base.txt")?.patch).toContain("+dirty");
    expect(diffEntries.get("new.txt")?.patch).toContain("--- a/old.txt");
    expect(diffEntries.get("removed.txt")?.patch).toContain("+++ /dev/null");
    expect(diffEntries.get("new.bin")).toMatchObject({
      patch: null,
      omission: { reason: "binary" },
    });
    await expect(
      validateReviewContextBundle(built.contextSnapshotId, join(dir, "artifacts")),
    ).resolves.toMatchObject({ contextSnapshotId: built.contextSnapshotId });
    const sourceId = (built.document.sourceSnapshot as { sourceSnapshotId: string })
      .sourceSnapshotId;
    const sourceFile = join(
      dir,
      "artifacts",
      "canonical-snapshots",
      "source",
      sourceId.slice(7),
      "content",
      "base.txt",
    );
    writeFileSync(sourceFile, "drifted\n");
    await expect(
      validateReviewContextBundle(built.contextSnapshotId, join(dir, "artifacts")),
    ).rejects.toThrow(/canonical source|manifest|bytes/);
  });

  it("exaure múltiplas páginas de histórico sem truncamento", async () => {
    const dir = root();
    const workspace = join(dir, "workspace");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "plain.txt"), "plain\n");
    const fixture = input(dir, workspace);
    fixture.history = history(5, 2);
    const built = await buildReviewContextBundle(fixture);
    expect((built.document.historyPages as unknown[]).length).toBe(3);
    expect(
      (built.document.historyPages as Array<{ eventIds: string[] }>).flatMap(
        (page) => page.eventIds,
      ),
    ).toEqual(["event-1", "event-2", "event-3", "event-4", "event-5"]);
  });

  it("rejeita mutação durante a materialização antes de publicar o bundle", async () => {
    const dir = root();
    const workspace = join(dir, "workspace");
    mkdirSync(workspace, { recursive: true });
    const changing = join(workspace, "changing.txt");
    writeFileSync(changing, "original\n");
    const staging = join(dir, "staging");
    mkdirSync(staging, { recursive: true });
    const watcher = watch(staging, (_event, path) => {
      if (!path?.startsWith("review-source-")) return;
      watcher.close();
      writeFileSync(changing, "edited during capture\n");
    });
    try {
      await expect(buildReviewContextBundle(input(dir, workspace))).rejects.toThrow(/changed/);
    } finally {
      watcher.close();
    }
    expect(existsSync(join(dir, "artifacts", "canonical-snapshots", "context-bundle"))).toBe(false);
  });

  it("rejeita symlink que escapa do workspace antes de publicar o bundle", async () => {
    const dir = root();
    const workspace = join(dir, "workspace");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(dir, "outside.txt"), "outside\n");
    symlinkSync(join(dir, "outside.txt"), join(workspace, "outside-link.txt"));
    await expect(buildReviewContextBundle(input(dir, workspace))).rejects.toThrow(
      /symlink target escapes|symlink target is unavailable/,
    );
    expect(existsSync(join(dir, "artifacts", "canonical-snapshots", "context-bundle"))).toBe(false);
  });

  it("rejeita explicitamente um bundle no shape pré-F2a sem proveniência de materialização", async () => {
    const dir = root();
    const workspace = join(dir, "workspace");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "plain.txt"), "plain\n");
    const built = await buildReviewContextBundle(input(dir, workspace));
    const legacy = JSON.parse(JSON.stringify(built.document));
    delete legacy.sourceSnapshot.materialization.checks;
    delete legacy.sourceSnapshot.materialization.captureConsistent;
    delete legacy.sourceSnapshot.materialization.mutationDuringCapture;

    const coreInput = { ...legacy };
    const contextBundle = { ...coreInput.contextBundle };
    delete contextBundle.contextSnapshotId;
    delete coreInput.contextSnapshotId;
    delete coreInput.kind;
    delete coreInput.schemaVersion;
    delete coreInput.contextBundle;
    const legacyId = digest({ ...coreInput, contextBundle });
    legacy.contextSnapshotId = legacyId;
    legacy.contextBundle.contextSnapshotId = legacyId;
    const artifactRoot = join(dir, "artifacts");
    const legacyPath = join(
      artifactRoot,
      "canonical-snapshots",
      "context-bundle",
      legacyId.slice(7),
      "artifact.json",
    );
    mkdirSync(dirname(legacyPath), { recursive: true });
    writeFileSync(legacyPath, `${JSON.stringify(legacy, null, 2)}\n`);

    await expect(validateReviewContextBundle(legacyId, artifactRoot)).rejects.toThrow(
      /materialization verdict is inconsistent/,
    );
  });

  it("supports a real non-Git fixture and fails closed on artifact tampering", async () => {
    const dir = root();
    const workspace = join(dir, "workspace");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "plain.txt"), "plain\n");
    const built = await buildReviewContextBundle(input(dir, workspace));
    expect((built.document.sourceSnapshot as Record<string, unknown>).baseline).toEqual({
      status: "unavailable",
      reason: "not_git",
    });
    expect(
      (built.document.sourceSnapshot as { baselineDiff: { entries: unknown[] } }).baselineDiff
        .entries,
    ).toEqual([]);
    expect(validateRev005Fixture("real-non-git", built.document, contract)).toEqual([
      'real-non-git.sourceSnapshot.materialization.crossSessionAccess: invalid value "not_enforced_in_this_slice"',
      "real-non-git.secretBoundary: secrets must stay outside model context",
      "real-non-git.secretBoundary: cross-session access must be denied",
    ]);
    const tampered = JSON.parse(readFileSync(built.artifactPath, "utf8")) as {
      contextBundle: { objective: string };
    };
    tampered.contextBundle.objective = "semantically altered";
    const tamperedBytes = `${JSON.stringify(tampered, null, 2)}\n`;
    await writeFile(built.artifactPath, tamperedBytes);
    await expect(
      validateReviewContextBundle(built.contextSnapshotId, join(dir, "artifacts")),
    ).rejects.toThrow(/digest/);
    await expect(buildReviewContextBundle(input(dir, workspace))).rejects.toThrow(
      /collision|corrupted existing artifact/,
    );
    expect(readFileSync(built.artifactPath, "utf8")).toBe(tamperedBytes);

    const validBytes = `${JSON.stringify({ ...tampered, contextBundle: { ...tampered.contextBundle, objective: "review exactly" } }, null, 2)}\n`;
    const historyIdTampered = JSON.parse(validBytes) as { canonicalHistorySnapshotId: string };
    historyIdTampered.canonicalHistorySnapshotId = `sha256:${"0".repeat(64)}`;
    await writeFile(built.artifactPath, `${JSON.stringify(historyIdTampered, null, 2)}\n`);
    await expect(
      validateReviewContextBundle(built.contextSnapshotId, join(dir, "artifacts")),
    ).rejects.toThrow(/digest/);

    await writeFile(built.artifactPath, validBytes);
    const historyArtifact = join(
      dir,
      "artifacts",
      "canonical-snapshots",
      "context",
      (built.document.canonicalHistorySnapshotId as string).slice(7),
      "artifact.json",
    );
    const canonicalHistory = JSON.parse(readFileSync(historyArtifact, "utf8")) as {
      entries: Array<{ recordId: string }>;
    };
    const firstEntry = canonicalHistory.entries.at(0);
    if (!firstEntry) throw new Error("canonical history fixture is empty");
    firstEntry.recordId = "semantically-altered-event";
    await writeFile(historyArtifact, JSON.stringify(canonicalHistory));
    await expect(
      validateReviewContextBundle(built.contextSnapshotId, join(dir, "artifacts")),
    ).rejects.toThrow(/content digest/);
  });
});
