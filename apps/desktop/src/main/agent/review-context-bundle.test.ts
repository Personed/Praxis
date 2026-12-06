import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
function root() {
  return mkdtempSync(join(tmpdir(), "rev005-context-bundle-"));
}
function history(entries = 1) {
  const snapshot = {
    runId: "run",
    originSessionId: "session",
    originAgentRunId: "agent-run",
    originMessageId: "message",
    eventCursor: entries,
    entryCount: entries,
  };
  return {
    readPage: () => ({
      snapshot,
      entries: Array.from({ length: entries }, (_, index) => ({
        sequence: index + 1,
        kind: "event" as const,
        recordId: `event-${index + 1}`,
        originEventCursor: index + 1,
        payloadJson: "{}",
        createdAt: "2026-01-01T00:00:00.000Z",
      })),
      nextCursor: null,
    }),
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
  it("builds a contract-valid immutable bundle from a real temporary Git fixture", async () => {
    const dir = root();
    const workspace = join(dir, "workspace");
    mkdirSync(workspace, { recursive: true });
    execFileSync("git", ["init"], { cwd: workspace });
    execFileSync("git", ["config", "user.email", "fixture@example.test"], { cwd: workspace });
    execFileSync("git", ["config", "user.name", "fixture"], { cwd: workspace });
    writeFileSync(join(workspace, "base.txt"), "base\n");
    execFileSync("git", ["add", "."], { cwd: workspace });
    execFileSync("git", ["commit", "-m", "base"], { cwd: workspace });
    writeFileSync(join(workspace, "base.txt"), "dirty\n");
    writeFileSync(join(workspace, "new.bin"), Buffer.from([0, 255]));
    const built = await buildReviewContextBundle(input(dir, workspace));
    expect(validateRev005Fixture("real-git", built.document, contract)).toEqual([]);
    expect((built.document.contextBundle as Record<string, unknown>).omissions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "editor_buffer" }),
        expect.objectContaining({ kind: "dispatch_integration" }),
      ]),
    );
    await expect(
      validateReviewContextBundle(built.contextSnapshotId, join(dir, "artifacts")),
    ).resolves.toMatchObject({ contextSnapshotId: built.contextSnapshotId });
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
    expect(validateRev005Fixture("real-non-git", built.document, contract)).toEqual([]);
    const bytes = readFileSync(built.artifactPath);
    bytes[20] = (bytes[20] ?? 0) ^ 1;
    await writeFile(built.artifactPath, bytes);
    await expect(
      validateReviewContextBundle(built.contextSnapshotId, join(dir, "artifacts")),
    ).rejects.toThrow(/mismatch|digest|JSON/);
  });
});
