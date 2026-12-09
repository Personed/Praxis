import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  canonicalizeReviewSourceSnapshot,
  persistCanonicalContextSnapshot,
  validateCanonicalContextSnapshot,
  validateCanonicalSourceSnapshot,
} from "./review-canonical-snapshots";
import type { ReviewHistoryStore } from "./review-history-store";
import { materializeReviewSource } from "./review-source-snapshot";

function root() {
  return mkdtempSync(join(tmpdir(), "canonical-snapshots-"));
}

describe("canonical review snapshots", () => {
  it("publishes source content canonically and derives the id from persisted artifact bytes", async () => {
    const dir = root();
    const workspace = join(dir, "workspace");
    const staging = join(dir, "staging");
    const artifactRoot = join(dir, "artifacts");
    mkdirSync(workspace, { recursive: true });
    mkdirSync(staging, { recursive: true });
    writeFileSync(join(workspace, "fixture.txt"), "canonical source\n");
    writeFileSync(join(workspace, "excluded.txt"), "binary-ish\n");
    writeFileSync(join(workspace, "baseline.txt"), "baseline\n");

    const staged = await materializeReviewSource(workspace, staging, {
      excludePaths: ["excluded.txt"],
    });
    const canonical = await canonicalizeReviewSourceSnapshot(staged, artifactRoot);
    const hex = canonical.sourceSnapshotId.slice("sha256:".length);
    const artifactPath = join(artifactRoot, "canonical-snapshots", "source", hex, "artifact.json");

    expect(staged.materialization).toMatchObject({
      captureConsistent: true,
      mutationDuringCapture: "none_detected",
      copyValidatedAfterCapture: false,
      checks: {
        inventoryCompared: true,
        filesStatCompared: 2,
        filesCopiedNofollow: 2,
      },
    });
    expect(canonical.materialization).toEqual({
      ...staged.materialization,
      copyValidatedAfterCapture: true,
    });
    const {
      directory: _directory,
      sourceSnapshotId: _stagedId,
      materialization: _materialization,
      ...legacySnapshot
    } = staged;
    const legacyBytes = Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        kind: "rev005-source-snapshot-canonical-artifact",
        snapshot: legacySnapshot,
      }),
    );
    // This is the pre-F2a persisted shape: the verdict is memory-only and must not alter identity bytes.
    expect(readFileSync(artifactPath)).toEqual(legacyBytes);
    expect(JSON.parse(readFileSync(artifactPath, "utf8")).snapshot.materialization).toBeUndefined();
    expect(canonical.directory).toBe(
      join(artifactRoot, "canonical-snapshots", "source", hex, "content"),
    );
    expect(canonical.sourceSnapshotId).toBe(
      `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`,
    );
    await expect(
      validateCanonicalSourceSnapshot(canonical.sourceSnapshotId, artifactRoot),
    ).resolves.toMatchObject({ directory: canonical.directory, artifactPath });
  });

  it("rejects a canonical source artifact or content that no longer matches persisted bytes", async () => {
    const dir = root();
    const workspace = join(dir, "workspace");
    const staging = join(dir, "staging");
    const artifactRoot = join(dir, "artifacts");
    mkdirSync(workspace, { recursive: true });
    mkdirSync(staging, { recursive: true });
    writeFileSync(join(workspace, "fixture.txt"), "canonical source\n");
    const canonical = await canonicalizeReviewSourceSnapshot(
      await materializeReviewSource(workspace, staging),
      artifactRoot,
    );
    const hex = canonical.sourceSnapshotId.slice("sha256:".length);
    const artifactPath = join(artifactRoot, "canonical-snapshots", "source", hex, "artifact.json");
    const bytes = readFileSync(artifactPath);
    bytes[bytes.length - 2] = bytes[bytes.length - 2] === 48 ? 49 : 48;
    await writeFile(artifactPath, bytes);

    await expect(
      validateCanonicalSourceSnapshot(canonical.sourceSnapshotId, artifactRoot),
    ).rejects.toThrow(/bytes do not match/);
    await expect(
      canonicalizeReviewSourceSnapshot(
        await materializeReviewSource(workspace, staging),
        artifactRoot,
      ),
    ).rejects.toThrow(/bytes do not match/);
  });

  it("rejects canonical source content drift even when artifact bytes still match the id", async () => {
    const dir = root();
    const workspace = join(dir, "workspace");
    const staging = join(dir, "staging");
    const artifactRoot = join(dir, "artifacts");
    mkdirSync(workspace, { recursive: true });
    mkdirSync(staging, { recursive: true });
    writeFileSync(join(workspace, "fixture.txt"), "canonical source\n");
    const canonical = await canonicalizeReviewSourceSnapshot(
      await materializeReviewSource(workspace, staging),
      artifactRoot,
    );
    writeFileSync(join(canonical.directory, "fixture.txt"), "drifted\n");

    await expect(
      validateCanonicalSourceSnapshot(canonical.sourceSnapshotId, artifactRoot),
    ).rejects.toThrow(/file metadata does not match/);
  });

  it("persists complete context history canonically and validates sequence completeness", async () => {
    const artifactRoot = join(root(), "artifacts");
    const scope = {
      runId: "run",
      originSessionId: "origin-session",
      originAgentRunId: "origin-run",
    };
    const snapshot = {
      ...scope,
      originKind: "agent_tool_invocation" as const,
      originMessageId: "origin-message",
      originRequestEventCursor: null,
      eventCursor: 2,
      entryCount: 1,
    };
    const history = {
      readPage: () => ({
        snapshot,
        entries: [
          {
            sequence: 1,
            kind: "event" as const,
            recordId: "event-1",
            originEventCursor: 1,
            payloadJson: JSON.stringify({ factual: true }),
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        nextCursor: null,
      }),
    };

    const persisted = await persistCanonicalContextSnapshot(history, scope, artifactRoot);
    const hex = persisted.contextSnapshotId.slice("sha256:".length);
    expect(persisted.artifactPath).toBe(
      join(artifactRoot, "canonical-snapshots", "context", hex, "artifact.json"),
    );
    expect(persisted.contextSnapshotId).toBe(
      `sha256:${createHash("sha256").update(readFileSync(persisted.artifactPath)).digest("hex")}`,
    );
    await expect(
      validateCanonicalContextSnapshot(persisted.contextSnapshotId, artifactRoot),
    ).resolves.toMatchObject({ snapshot });

    const bytes = readFileSync(persisted.artifactPath);
    bytes[bytes.length - 2] = bytes[bytes.length - 2] === 48 ? 49 : 48;
    await writeFile(persisted.artifactPath, bytes);
    await expect(
      validateCanonicalContextSnapshot(persisted.contextSnapshotId, artifactRoot),
    ).rejects.toThrow(/bytes do not match/);
  });

  it("continues to validate pre-origin-kind context artifacts as agent-tool origins", async () => {
    const artifactRoot = join(root(), "artifacts");
    const scope = {
      runId: "run",
      originSessionId: "origin-session",
      originAgentRunId: "origin-run",
    };
    const legacySnapshot = {
      ...scope,
      originMessageId: "origin-message",
      eventCursor: 1,
      entryCount: 1,
    };
    const history = {
      readPage: () => ({
        snapshot: legacySnapshot,
        entries: [
          {
            sequence: 1,
            kind: "event" as const,
            recordId: "event-1",
            originEventCursor: 1,
            payloadJson: JSON.stringify({ factual: true }),
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        nextCursor: null,
      }),
    } as unknown as Pick<ReviewHistoryStore, "readPage">;

    const persisted = await persistCanonicalContextSnapshot(history, scope, artifactRoot);

    await expect(
      validateCanonicalContextSnapshot(persisted.contextSnapshotId, artifactRoot),
    ).resolves.toMatchObject({ snapshot: legacySnapshot });
  });
});
