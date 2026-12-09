import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, mkdtemp, open, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { migrateDatabase } from "../db/database";
import { ReviewArtifactStore } from "./review-artifact-store";
import { ReviewExecutionStore } from "./review-execution-store";
import { ReviewLedgerStore, type ReviewLifecycleChange } from "./review-ledger-store";

vi.mock("electron", () => ({ app: {} }));

const scope = {
  runId: "review",
  originSessionId: "session",
  originAgentRunId: "agent-run",
  sourceSnapshotId: "source",
  sessionScope: "child",
};
const payload = Buffer.from("test artifact bytes");
const input = {
  artifactId: "artifact",
  attemptId: "attempt",
  kind: "trace",
  mediaType: "application/json",
  sizeBytes: payload.length,
  sha256: createHash("sha256").update(payload).digest("hex"),
  completeness: "complete",
} as const;
let root: string;
let db: DatabaseSync;
let store: ReviewArtifactStore;

async function* bytes(content = payload) {
  yield content;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "praxis-review-artifacts-"));
  db = new DatabaseSync(join(root, "desktop.sqlite"));
  migrateDatabase(db);
  db.exec(`
    insert into workspaces (id, root_path, display_name, last_opened_at, created_at)
    values ('workspace', '/workspace', 'Workspace', 'now', 'now');
    insert into agent_sessions (id, workspace_id, title, cwd, status, parent_session_id, created_at, updated_at)
    values ('session', 'workspace', 'Origin', '/workspace', 'idle', null, 'now', 'now'),
      ('child', 'workspace', 'Review', '/workspace', 'idle', 'session', 'now', 'now');
    insert into agent_runs (id, session_id, user_message_id, prompt, status, started_at)
    values ('agent-run', 'session', 'origin-message', 'fixture', 'running', 'now');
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
    ledger.transition(scope, { id: `event-${index}`, afterSequence: index + 1, change });
  }
  new ReviewExecutionStore(db).startAttempt(scope, { attemptId: input.attemptId });
  store = new ReviewArtifactStore(root, db);
});

afterEach(async () => {
  db.close();
  await rm(root, { recursive: true, force: true });
});

it("imports more than 10 MiB in chunks and returns an authorized range and identical download after reopening", async () => {
  const chunk = Buffer.alloc(256 * 1024, 0xa7);
  const chunks = 48;
  async function* content() {
    for (let i = 0; i < chunks; i++) yield chunk;
  }
  const hash = createHash("sha256");
  for (let i = 0; i < chunks; i++) hash.update(chunk);
  const large = {
    ...input,
    artifactId: "large-artifact",
    sizeBytes: chunk.length * chunks,
    sha256: hash.digest("hex"),
  };
  const stored = await store.importArtifact(scope, large, content(), { maxBytes: large.sizeBytes });
  expect(stored.sizeBytes).toBe(12 * 1024 * 1024);
  expect(stored.sha256).toBe(large.sha256);
  expect(stored.storageKey).toMatch(/^reviews\/[a-f0-9]{64}\/[a-f0-9]{64}-[a-f0-9]{64}$/);

  db.close();
  db = new DatabaseSync(join(root, "desktop.sqlite"));
  store = new ReviewArtifactStore(root, db);
  const range = await store.openArtifact(scope, stored.artifactId, {
    start: chunk.length - 3,
    endInclusive: chunk.length + 4,
  });
  expect(range.contentLength).toBe(8);
  const received: Buffer[] = [];
  for await (const part of range.stream) received.push(part);
  expect(Buffer.concat(received)).toEqual(Buffer.alloc(8, 0xa7));

  const downloaded = await store.openArtifact(scope, stored.artifactId);
  const downloadedHash = createHash("sha256");
  for await (const part of downloaded.stream) downloadedHash.update(part);
  expect(downloadedHash.digest("hex")).toBe(large.sha256);
  await expect(
    store.openArtifact({ ...scope, sessionScope: "unrelated" }, stored.artifactId),
  ).rejects.toThrow(/scope/);
  await expect(
    store.openArtifact(scope, stored.artifactId, { start: large.sizeBytes }),
  ).rejects.toThrow(/range/);
});

it("resumes at a durable checkpoint after an interrupted export and database reopen", async () => {
  const checkpointBytes = 1024 * 1024;
  const content = Buffer.alloc(3 * checkpointBytes + 17, 0x5a);
  const resumable = {
    ...input,
    artifactId: "resumable",
    kind: "video",
    mediaType: "video/webm",
    scenarioId: "window_minimized",
    capturePolicyId: "review-capture-v1",
    sizeBytes: content.length,
    sha256: createHash("sha256").update(content).digest("hex"),
  };
  const options = { maxBytes: content.length };
  const requested: number[] = [];
  await expect(
    store.importArtifact(
      scope,
      resumable,
      async function* (offset) {
        requested.push(offset);
        yield content.subarray(offset, 2 * checkpointBytes + 99);
        throw new Error("export interrupted");
      },
      options,
    ),
  ).rejects.toThrow(/interrupted/);
  expect(new ReviewExecutionStore(db).listArtifactReferences(scope).artifacts).toEqual([]);

  db.close();
  db = new DatabaseSync(join(root, "desktop.sqlite"));
  store = new ReviewArtifactStore(root, db);
  await expect(store.openArtifact(scope, resumable.artifactId)).rejects.toThrow(/scope/);
  const execution = new ReviewExecutionStore(db);
  expect(execution.listArtifactImportFailures(scope)).toEqual([
    {
      artifactId: resumable.artifactId,
      attemptId: resumable.attemptId,
      reasonCode: "transfer_interrupted",
      completeness: "incomplete_interrupted",
    },
  ]);
  expect(() =>
    execution.listArtifactImportFailures({ ...scope, sessionScope: "another-child" }),
  ).toThrow(/scope/);
  const reference = await store.importArtifact(
    scope,
    resumable,
    async function* (offset) {
      requested.push(offset);
      yield content.subarray(offset, offset + 13);
      yield content.subarray(offset + 13);
    },
    options,
  );
  expect(requested).toEqual([0, 2 * checkpointBytes]);
  expect(execution.listArtifactImportFailures(scope)).toEqual([]);
  expect(reference).toMatchObject({
    sha256: resumable.sha256,
    sizeBytes: content.length,
    sessionScope: scope.sessionScope,
    scenarioId: resumable.scenarioId,
    capturePolicyId: resumable.capturePolicyId,
  });
  const unexpectedTransfer = vi.fn(async function* () {
    yield content;
  });
  await expect(
    store.importArtifact(
      scope,
      {
        ...resumable,
        scenarioId: "another-scenario",
      },
      unexpectedTransfer,
      options,
    ),
  ).rejects.toThrow(/conflicting/i);
  expect(unexpectedTransfer).not.toHaveBeenCalled();
  const download = await store.openArtifact(scope, resumable.artifactId);
  const hash = createHash("sha256");
  for await (const chunk of download.stream) hash.update(chunk);
  expect(hash.digest("hex")).toBe(resumable.sha256);
});

it("does not checkpoint an export's final chunk if the source sends additional bytes", async () => {
  const prefixBytes = 1024 * 1024;
  const content = Buffer.alloc(prefixBytes + 29, 0x4a);
  const resumable = {
    ...input,
    sizeBytes: content.length,
    sha256: createHash("sha256").update(content).digest("hex"),
  };
  const options = { maxBytes: content.length };
  await expect(
    store.importArtifact(
      scope,
      resumable,
      async function* () {
        yield content;
        yield Buffer.from("extra");
      },
      options,
    ),
  ).rejects.toThrow(/expected size/);
  await expect(store.openArtifact(scope, resumable.artifactId)).rejects.toThrow(/scope/);
  const source = vi.fn(async function* (offset: number) {
    yield content.subarray(offset);
  });
  const reference = await store.importArtifact(scope, resumable, source, options);
  expect(source).toHaveBeenCalledExactlyOnceWith(prefixBytes, undefined);
  expect(reference.sha256).toBe(resumable.sha256);
});

const webmFixture = process.env.PRAXIS_REV009_VIDEO_FIXTURE;
it.skipIf(!webmFixture)(
  "resumes a real local WebM above 10 MiB and reopens it by range",
  async () => {
    if (!webmFixture) throw new Error("A local WebM fixture is required");
    const { size } = await stat(webmFixture);
    expect(size).toBeGreaterThan(10 * 1024 * 1024);
    const initialRssBytes = process.resourceUsage().maxRSS * 1024;
    const originalHash = createHash("sha256");
    for await (const part of createReadStream(webmFixture)) originalHash.update(part);
    const sha256 = originalHash.digest("hex");
    const video = {
      ...input,
      artifactId: "local-webm",
      kind: "video",
      mediaType: "video/webm",
      sizeBytes: size,
      sha256,
    };
    const checkpointBytes = 3 * 1024 * 1024;
    await expect(
      store.importArtifact(
        scope,
        video,
        async function* (offset) {
          yield* createReadStream(webmFixture, { start: offset, end: checkpointBytes + 44 });
          throw new Error("injected video export interruption");
        },
        { maxBytes: size },
      ),
    ).rejects.toThrow(/export interruption/);

    db.close();
    db = new DatabaseSync(join(root, "desktop.sqlite"));
    const reopened = new ReviewArtifactStore(root, db);
    const resume = vi.fn((offset: number) => createReadStream(webmFixture, { start: offset }));
    await reopened.importArtifact(scope, video, resume, { maxBytes: size });
    expect(resume).toHaveBeenCalledExactlyOnceWith(checkpointBytes, undefined);
    const start = Math.floor(size / 2);
    const length = 64 * 1024;
    const range = await reopened.openArtifact(scope, "local-webm", {
      start,
      endInclusive: start + length - 1,
    });
    const chunks: Buffer[] = [];
    for await (const chunk of range.stream) chunks.push(chunk);
    const expected = Buffer.alloc(length);
    const source = await open(webmFixture, "r");
    try {
      expect((await source.read(expected, 0, length, start)).bytesRead).toBe(length);
    } finally {
      await source.close();
    }
    expect(Buffer.concat(chunks)).toEqual(expected);
    const download = await reopened.openArtifact(scope, "local-webm");
    const digest = createHash("sha256");
    for await (const chunk of download.stream) digest.update(chunk);
    expect(digest.digest("hex")).toBe(sha256);
    const peakRssBytes = process.resourceUsage().maxRSS * 1024;
    console.info(
      JSON.stringify({
        sizeBytes: size,
        sha256,
        resumedAtBytes: checkpointBytes,
        rangeBytes: length,
        initialRssBytes,
        peakRssBytes,
      }),
    );
  },
  30_000,
);

it("publishes verified bytes before metadata and recovers an interrupted publication without consuming the stream again", async () => {
  db.exec(`create trigger fail_artifact_publication before insert on review_artifacts
    begin select raise(abort, 'injected metadata failure'); end`);
  await expect(
    store.importArtifact(scope, input, bytes(), { maxBytes: input.sizeBytes }),
  ).rejects.toThrow(/injected metadata/);
  const reopened = new ReviewArtifactStore(root, db);
  await expect(reopened.openArtifact(scope, input.artifactId)).rejects.toThrow(/scope/);
  db.exec("drop trigger fail_artifact_publication");
  const unavailableSource: AsyncIterable<Buffer> = {
    [Symbol.asyncIterator]() {
      throw new Error("the original stream is no longer available");
    },
  };
  const recovered = await reopened.importArtifact(scope, input, unavailableSource, {
    maxBytes: input.sizeBytes,
  });
  expect(recovered).toMatchObject({
    sizeBytes: input.sizeBytes,
    sha256: input.sha256,
    completeness: "complete",
  });
  expect(
    await reopened.importArtifact(scope, input, unavailableSource, { maxBytes: input.sizeBytes }),
  ).toEqual(recovered);
});

it("rejects quota, size and digest mismatches before publishing metadata", async () => {
  const maxBytes = input.sizeBytes;
  const execution = new ReviewExecutionStore(db);
  await expect(
    store.importArtifact(scope, input, bytes(), { maxBytes: maxBytes - 1 }),
  ).rejects.toThrow(/quota/);
  expect(execution.listArtifactImportFailures(scope)).toEqual([
    {
      artifactId: input.artifactId,
      attemptId: input.attemptId,
      reasonCode: "quota_exceeded",
      completeness: "incomplete_quota",
    },
  ]);
  await expect(
    store.importArtifact(scope, input, bytes(Buffer.alloc(maxBytes + 1)), { maxBytes }),
  ).rejects.toThrow(/expected size/);
  await expect(
    store.importArtifact(scope, input, bytes(Buffer.alloc(maxBytes)), { maxBytes }),
  ).rejects.toThrow(/SHA-256/);
  expect(execution.listArtifactReferences(scope).artifacts).toEqual([]);
  expect(execution.listArtifactImportFailures(scope)).toEqual([
    {
      artifactId: input.artifactId,
      attemptId: input.attemptId,
      reasonCode: "integrity_mismatch",
      completeness: "missing",
    },
  ]);
});

it("rejects a replaced blob and a same-size blob whose digest changed", async () => {
  const saved = await store.importArtifact(scope, input, bytes(), { maxBytes: input.sizeBytes });
  const blob = join(root, ...saved.storageKey.split("/"));
  await chmod(blob, 0o600);
  await writeFile(blob, Buffer.alloc(input.sizeBytes, 0x42));
  await expect(
    store.openArtifact(scope, input.artifactId, { start: 0, endInclusive: 1 }),
  ).rejects.toThrow(/SHA-256/);

  if (process.platform !== "win32") {
    const outside = join(root, "unrelated-content");
    await writeFile(outside, payload);
    await rm(blob);
    await symlink(outside, blob);
    await expect(store.openArtifact(scope, input.artifactId)).rejects.toThrow(/regular file/);
  }
});
