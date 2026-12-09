import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildReviewContextBundle } from "./review-context-bundle";
import {
  assertReviewContextContentContained,
  resolveReviewContextDispatch,
} from "./review-context-dispatch";

const origin = {
  originSessionId: "session",
  originAgentRunId: "agent-run",
  originMessageId: "message",
};

function history() {
  const scope = { runId: "run", originSessionId: "session", originAgentRunId: "agent-run" };
  return {
    readPage: () => ({
      snapshot: {
        ...scope,
        originKind: "agent_tool_invocation" as const,
        originMessageId: "message",
        originRequestEventCursor: null,
        eventCursor: 1,
        entryCount: 1,
      },
      entries: [
        {
          sequence: 1,
          kind: "event" as const,
          recordId: "event-1",
          originEventCursor: 1,
          payloadJson: "{}",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      nextCursor: null,
    }),
  };
}

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "rev005-dispatch-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, "source.txt"), "frozen source\n");
  mkdirSync(join(root, "staging"), { recursive: true });
  const built = await buildReviewContextBundle({
    artifactRoot: join(root, "artifacts"),
    workspaceRoot: workspace,
    snapshotParent: join(root, "staging"),
    scope: {
      runId: "run",
      originSessionId: "session",
      originAgentRunId: "agent-run",
      originMessageId: "message",
    },
    objective: "review objective",
    acceptanceCriteria: ["criterion"],
    instructionRefs: ["instruction"],
    decisionRefs: ["decision"],
    attachmentRefs: ["attachment"],
    history: history(),
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  return { built, root, workspace };
}

describe("review context dispatch", () => {
  it("resolves a valid explicit bundle to canonical content and deterministic reference context", async () => {
    const { built, root, workspace } = await fixture();
    const resolved = await resolveReviewContextDispatch({
      reference: {
        artifactRoot: join(root, "artifacts"),
        contextSnapshotId: built.contextSnapshotId,
      },
      workspaceRoot: workspace,
      origin,
      readOnly: true,
    });
    expect(resolved.contextSnapshotId).toBe(built.contextSnapshotId);
    expect(resolved.sourceContentDirectory).toContain(join(root, "artifacts"));
    expect(resolved.promptContext.match(/<review_context_bundle>/g)).toHaveLength(1);
    expect(resolved.promptContext.match(/<\/review_context_bundle>/g)).toHaveLength(1);
    const embedded = resolved.promptContext.match(
      /<review_context_bundle>\n([\s\S]*)\n<\/review_context_bundle>/,
    )?.[1];
    expect(embedded).toBeTruthy();
    expect(JSON.parse(embedded as string)).toEqual(built.document);
    expect(resolved.objective).toBe("review objective");
    expect(resolved.promptContext).toContain('"objective":"review objective"');
    expect(resolved.promptContext).not.toContain("frozen source");
  });

  it("fails post-run revalidation when canonical content is mutated", async () => {
    const { built, root, workspace } = await fixture();
    const resolved = await resolveReviewContextDispatch({
      reference: {
        artifactRoot: join(root, "artifacts"),
        contextSnapshotId: built.contextSnapshotId,
      },
      workspaceRoot: workspace,
      origin,
      readOnly: true,
    });
    writeFileSync(join(resolved.sourceContentDirectory, "source.txt"), "mutated\n");
    await expect(resolved.revalidate()).rejects.toThrow(
      /canonical source snapshot file metadata does not match|content digest|content does not match/,
    );
  });

  it.each([
    ["non-read-only", { readOnly: false }, /requires a read-only subagent/],
    ["missing-read-only", { readOnly: undefined }, /requires a read-only subagent/],
    [
      "worktree",
      { readOnly: true, isolation: "worktree" as const },
      /incompatible with worktree isolation/,
    ],
  ])("rejects %s dispatch before touching the bundle", async (_name, mode, matcher) => {
    const { built, root, workspace } = await fixture();
    await expect(
      resolveReviewContextDispatch({
        reference: {
          artifactRoot: join(root, "artifacts"),
          contextSnapshotId: built.contextSnapshotId,
        },
        workspaceRoot: workspace,
        origin,
        ...mode,
      }),
    ).rejects.toThrow(matcher);
  });

  it("rejects an artifact root contained in the origin workspace before validation", async () => {
    const { built, workspace } = await fixture();
    const inside = join(workspace, "artifacts");
    mkdirSync(inside, { recursive: true });
    await expect(
      resolveReviewContextDispatch({
        reference: { artifactRoot: inside, contextSnapshotId: built.contextSnapshotId },
        workspaceRoot: workspace,
        origin,
        readOnly: true,
      }),
    ).rejects.toThrow(/artifact root must be outside/);
  });

  it("rejects source content outside the artifact root", () => {
    expect(() => assertReviewContextContentContained("/artifact-root", "/elsewhere")).toThrow(
      /escapes its artifact root/,
    );
  });

  it.each([
    "originSessionId",
    "originAgentRunId",
    "originMessageId",
  ] as const)("rejects a mismatch in %s before accessing the frozen history", async (field) => {
    const { built, root, workspace } = await fixture();
    const artifactRoot = join(root, "artifacts");
    const historyId = built.document.canonicalHistorySnapshotId as string;
    writeFileSync(
      join(artifactRoot, "canonical-snapshots", "context", historyId.slice(7), "artifact.json"),
      "invalid history",
    );
    await expect(
      resolveReviewContextDispatch({
        reference: { artifactRoot, contextSnapshotId: built.contextSnapshotId },
        workspaceRoot: workspace,
        origin: { ...origin, [field]: "another-origin" },
        readOnly: true,
      }),
    ).rejects.toThrow(/different origin/);
  });

  it("fails closed when the referenced bundle artifact is inconsistent", async () => {
    const { built, root, workspace } = await fixture();
    writeFileSync(built.artifactPath, JSON.stringify({ schemaVersion: 1, kind: "wrong" }));
    await expect(
      resolveReviewContextDispatch({
        reference: {
          artifactRoot: join(root, "artifacts"),
          contextSnapshotId: built.contextSnapshotId,
        },
        workspaceRoot: workspace,
        origin,
        readOnly: true,
      }),
    ).rejects.toThrow(/digest|kind|context bundle/);
  });
});
