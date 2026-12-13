/**
 * Central regression proof for hidden-view artifactRef namespacing: two
 * finalize/import flows in distinct runs/attempts with byte-identical frames
 * must both complete against the real artifact store. Before namespacing, the
 * second run collided on the global review_artifacts primary key with
 * "Review artifact is unavailable in the requested scope".
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReviewArtifactStore } from "../agent/review-artifact-store";
import { ReviewExecutionStore } from "../agent/review-execution-store";
import { ReviewLedgerStore, type ReviewLifecycleChange } from "../agent/review-ledger-store";
import { migrateDatabase } from "../db/database";
import { ReviewRunHiddenViewRawFinalizer } from "./review-hidden-view-raw-finalizer";

vi.mock("electron", () => ({ app: {} }));

let root: string;
let db: DatabaseSync;
let store: ReviewArtifactStore;

function scopeFor(runId: string) {
  return {
    runId,
    originSessionId: "session",
    originAgentRunId: "agent-run",
    sourceSnapshotId: "source",
    sessionScope: `child-${runId}`,
  };
}

function admitRun(runId: string, attemptId: string) {
  const scope = scopeFor(runId);
  db.exec(`
    insert into agent_sessions (id, workspace_id, title, cwd, status, parent_session_id, created_at, updated_at)
    values ('child-${runId}', 'workspace', 'Review ${runId}', '/workspace', 'idle', 'session', 'now', 'now');
  `);
  const ledger = new ReviewLedgerStore(db);
  ledger.admit({
    ...scope,
    originKind: "agent_tool_invocation",
    originMessageId: "origin-message",
    originRequestEventCursor: null,
    workspaceId: "workspace",
    mode: "review",
    modelSelection: {
      providerId: "provider",
      modelId: "model",
      effortId: "high",
      source: "origin-session-user-selection" as const,
    },
    environmentProfileId: "profile",
    policySnapshotId: "policy",
  });
  const changes: ReviewLifecycleChange[] = [
    { type: "admitted" },
    {
      type: "snapshot_persisted",
      sourceSnapshotId: scope.sourceSnapshotId,
      contextSnapshotId: "context",
    },
    { type: "environment_ready", childSessionId: scope.sessionScope },
  ];
  for (const [index, change] of changes.entries()) {
    ledger.transition(scope, { id: `event-${runId}-${index}`, afterSequence: index + 1, change });
  }
  new ReviewExecutionStore(db).startAttempt(scope, { attemptId });
  return scope;
}

function writeCapture(captureDirectory: string, captureSessionId: string, frameBytes: Buffer[]) {
  mkdirSync(join(captureDirectory, "frames"), { recursive: true });
  const index = frameBytes
    .map((frame, index) => {
      const name = `${String(index + 1).padStart(6, "0")}.png`;
      writeFileSync(join(captureDirectory, "frames", name), frame);
      return {
        frame: name,
        sha256: createHash("sha256").update(frame).digest("hex"),
        sizeBytes: frame.length,
        sequence: index + 1,
        videoOffsetMs: index * 100,
      };
    })
    .map((entry) => JSON.stringify(entry))
    .join("\n");
  writeFileSync(join(captureDirectory, "frames", "index.jsonl"), `${index}\n`);
  writeFileSync(
    join(captureDirectory, "events.jsonl"),
    `${JSON.stringify({ sequence: 1, type: "capture_started" })}\n`,
  );
  writeFileSync(
    join(captureDirectory, "manifest.json"),
    `${JSON.stringify({
      schemaVersion: 1,
      reviewRunId: "review-run",
      captureSessionId,
      finalizedBeforeRemoval: true,
      ownerActive: false,
      stopReason: "complete_review_run",
      checkpoints: {
        beforeHidden: { frameMarker: 1 },
        duringHidden: { frameMarker: 2 },
        afterHidden: { frameMarker: 3 },
      },
    })}\n`,
  );
}

async function finalizeAndImport(runId: string, attemptId: string, frameBytes: Buffer[]) {
  const scope = scopeFor(runId);
  const runRoot = mkdtempSync(join(tmpdir(), `hidden-unique-${runId}-`));
  const captureDirectory = join(runRoot, "capture");
  const captureSessionId = `capture-${runId}`;
  writeCapture(captureDirectory, captureSessionId, frameBytes);
  const tracePath = join(runRoot, "trace.jsonl");
  writeFileSync(tracePath, `${JSON.stringify({ type: "cdp" })}\n`);
  const finalizer = new ReviewRunHiddenViewRawFinalizer({
    hiddenState: "tab_deselected",
    tracePath,
  });
  const outputDirectory = join(runRoot, "packaged");
  const result = (await finalizer.finalize({
    captureDirectory,
    outputDirectory,
    runId,
    attemptId,
  })) as {
    rawEvidencePackage: {
      artifacts: Array<{
        artifactRef: string;
        kind: string;
        mediaType: string;
        path: string;
        sha256: string;
        sizeBytes: number;
      }>;
    };
  };
  const references = [];
  for (const artifact of result.rawEvidencePackage.artifacts) {
    const content = await readFile(join(outputDirectory, artifact.path));
    references.push(
      await store.importArtifact(
        scope,
        {
          artifactId: artifact.artifactRef,
          attemptId,
          kind: artifact.kind,
          mediaType: artifact.mediaType,
          sizeBytes: artifact.sizeBytes,
          sha256: artifact.sha256,
          completeness: "complete",
          scenarioId: "tab_deselected",
          capturePolicyId: "rev003-hidden-view-raw-v1",
        },
        (async function* () {
          yield content;
        })(),
        { maxBytes: artifact.sizeBytes },
      ),
    );
  }
  return { result, references, runRoot };
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "praxis-hidden-uniqueness-"));
  db = new DatabaseSync(join(root, "desktop.sqlite"));
  migrateDatabase(db);
  db.exec(`
    insert into workspaces (id, root_path, display_name, last_opened_at, created_at)
    values ('workspace', '/workspace', 'Workspace', 'now', 'now');
    insert into agent_sessions (id, workspace_id, title, cwd, status, parent_session_id, created_at, updated_at)
    values ('session', 'workspace', 'Origin', '/workspace', 'idle', null, 'now', 'now');
    insert into agent_runs (id, session_id, user_message_id, prompt, status, started_at)
    values ('agent-run', 'session', 'origin-message', 'fixture', 'running', 'now');
  `);
  store = new ReviewArtifactStore(root, db);
});

afterEach(async () => {
  db.close();
  await rm(root, { recursive: true, force: true });
});

describe("hidden-view artifactRef uniqueness", () => {
  it("completes two finalize/import flows with byte-identical frames in distinct runs", async () => {
    // Byte-identical frames across scenarios are the common case — both
    // scenarios pass through the same marker sequence.
    const frameBytes = [Buffer.from("frame-one"), Buffer.from("frame-two")];
    admitRun("run-a", "attempt-a");
    admitRun("run-b", "attempt-b");

    const first = await finalizeAndImport("run-a", "attempt-a", frameBytes);
    const second = await finalizeAndImport("run-b", "attempt-b", frameBytes);

    const firstIds = first.references.map((ref) => (ref as { artifactId: string }).artifactId);
    const secondIds = second.references.map((ref) => (ref as { artifactId: string }).artifactId);
    expect(firstIds.length).toBeGreaterThan(0);
    expect(secondIds.length).toBe(firstIds.length);
    // Distinct identity per run/attempt/capture — no shared artifactId.
    expect(new Set(firstIds).size).toBe(firstIds.length);
    expect(new Set(secondIds).size).toBe(secondIds.length);
    for (const id of firstIds) {
      expect(secondIds).not.toContain(id);
    }
    // Deterministic namespace auditável: run/attempt/capture na identidade.
    expect(firstIds[0]).toContain("run-a");
    expect(firstIds[0]).toContain("attempt-a");
    expect(firstIds[0]).toContain("capture-run-a");
    expect(secondIds[0]).toContain("run-b");
    // Independent provenance: each reference is openable in its own scope.
    for (const id of firstIds) {
      await expect(store.openArtifact(scopeFor("run-a"), id)).resolves.toBeDefined();
    }
    for (const id of secondIds) {
      await expect(store.openArtifact(scopeFor("run-b"), id)).resolves.toBeDefined();
    }
    await rm(first.runRoot, { recursive: true, force: true });
    await rm(second.runRoot, { recursive: true, force: true });
  });

  it("preserves idempotent same-run re-import through the existing conflict path", async () => {
    const frameBytes = [Buffer.from("frame-one"), Buffer.from("frame-two")];
    admitRun("run-a", "attempt-a");

    const first = await finalizeAndImport("run-a", "attempt-a", frameBytes);
    // Re-importing the exact same artifacts (same deterministic refs, same
    // content) resolves through the artifact store's existing idempotency —
    // no duplicate identities, no error.
    const second = await finalizeAndImport("run-a", "attempt-a", frameBytes);
    const firstIds = first.references.map((ref) => (ref as { artifactId: string }).artifactId);
    const secondIds = second.references.map((ref) => (ref as { artifactId: string }).artifactId);
    expect(secondIds).toEqual(firstIds);
    const rows = db.prepare("select id from review_artifacts order by id").all() as Array<{
      id: string;
    }>;
    expect(rows.length).toBe(new Set(firstIds).size);
    await rm(first.runRoot, { recursive: true, force: true });
    await rm(second.runRoot, { recursive: true, force: true });
  });
});
