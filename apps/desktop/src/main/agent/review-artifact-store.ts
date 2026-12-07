import { createHash } from "node:crypto";
import { type BigIntStats, constants, createWriteStream } from "node:fs";
import {
  chmod,
  type FileHandle,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  realpath,
  rm,
} from "node:fs/promises";
import { join, relative } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReviewArtifactFailureReason } from "../../shared/review-delivery";
import { getDatabase } from "../db/database";
import {
  ReviewArtifactIntegrityError,
  type ReviewArtifactSource,
  readCheckpointedReviewArtifact,
} from "./review-artifact-checkpoints";
import {
  type ReviewArtifactImport,
  type ReviewArtifactReference,
  type ReviewExecutionScope,
  ReviewExecutionStore,
} from "./review-execution-store";
import { requireReviewLedgerIdentity } from "./review-ledger-store";

type ArtifactRange = { start: number; endInclusive?: number };

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function scopeDirectory(scope: ReviewExecutionScope): string {
  return digest(
    JSON.stringify([
      scope.runId,
      scope.originSessionId,
      scope.originAgentRunId,
      scope.sourceSnapshotId,
      scope.sessionScope,
    ]),
  );
}

function blobName(artifactId: string, sha256: string): string {
  return `${digest(artifactId)}-${sha256}`;
}

function stamp(stat: BigIntStats): string {
  return [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
}

function hasCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException)?.code === code;
}

function validateImport(input: ReviewArtifactImport, maxBytes: number): void {
  for (const value of [input.artifactId, input.attemptId, input.kind, input.mediaType]) {
    requireReviewLedgerIdentity(value);
  }
  for (const value of [input.scenarioId, input.capturePolicyId]) {
    if (value !== undefined && value !== null) requireReviewLedgerIdentity(value);
  }
  if (!/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(input.mediaType)) {
    throw new Error("Invalid review artifact media type");
  }
  if (
    !Number.isSafeInteger(input.sizeBytes) ||
    input.sizeBytes < 0 ||
    typeof input.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(input.sha256) ||
    /^0{64}$/.test(input.sha256) ||
    (input.completeness !== "complete" && input.completeness !== "partial")
  ) {
    throw new Error("Invalid expected review artifact metadata");
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new Error("Invalid review artifact import quota");
  }
}

async function directoryUnder(parent: string, name: string, create: boolean): Promise<string> {
  const path = join(parent, name);
  if (create) {
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
    }
  }
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || relative(path, await realpath(path)) !== "") {
    throw new Error("Review artifact storage path escapes its directory");
  }
  return path;
}

async function removeImportDirectory(directory: string): Promise<void> {
  try {
    if (relative(directory, await realpath(directory)) === "") {
      await rm(directory, { force: true, recursive: true });
    }
  } catch {
    // Cleanup can be retried without losing the import result or error.
  }
}

/** Stores immutable blobs beneath a host-owned root. Callers supply a trusted export stream, never a path. */
export class ReviewArtifactStore {
  private readonly execution: ReviewExecutionStore;
  private verified?: { path: string; stamp: string; sha256: string };

  constructor(
    private readonly root: string,
    db: DatabaseSync = getDatabase(),
  ) {
    this.execution = new ReviewExecutionStore(db);
  }

  async importArtifact(
    scope: ReviewExecutionScope,
    input: ReviewArtifactImport,
    source: AsyncIterable<Uint8Array> | ReviewArtifactSource,
    options: { maxBytes: number; signal?: AbortSignal },
  ): Promise<ReviewArtifactReference> {
    validateImport(input, options.maxBytes);
    options.signal?.throwIfAborted();
    this.execution.getAttempt(scope, input.attemptId);
    if (input.sizeBytes > options.maxBytes) {
      this.failImport(
        scope,
        input,
        "quota_exceeded",
        new Error("Review artifact exceeds its import quota"),
      );
    }

    const scopeDir = scopeDirectory(scope);
    const name = blobName(input.artifactId, input.sha256);
    const storageKey = `reviews/${scopeDir}/${name}`;
    const parent = await this.scopedParent(scopeDir, true);
    const published = join(parent, name);
    const scenarioId = input.scenarioId ?? null;
    const capturePolicyId = input.capturePolicyId ?? null;
    const provenance =
      scenarioId === null && capturePolicyId === null ? [] : [scenarioId, capturePolicyId];
    const checkpointName = `resume-${digest(
      JSON.stringify([
        input.artifactId,
        input.attemptId,
        input.kind,
        input.mediaType,
        input.sizeBytes,
        input.sha256,
        input.completeness,
        ...provenance,
      ]),
    )}`;
    const existing = await this.recordPublished(
      scope,
      input,
      published,
      storageKey,
      options.signal,
    );
    if (existing) {
      await removeImportDirectory(join(parent, checkpointName));
      return existing;
    }

    const staging = await mkdtemp(join(parent, "import-"));
    let checkpoints: string | undefined;
    let discardCheckpoints = false;
    let transferring = false;
    try {
      let stream: AsyncIterable<Uint8Array>;
      if (typeof source === "function") {
        checkpoints = await directoryUnder(parent, checkpointName, true);
        stream = readCheckpointedReviewArtifact(
          checkpoints,
          input.sizeBytes,
          source,
          options.signal,
        );
      } else {
        stream = source;
      }
      const stagedFile = join(staging, "content");
      const hash = createHash("sha256");
      let sizeBytes = 0;
      const measure = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          sizeBytes += chunk.length;
          if (sizeBytes > input.sizeBytes) {
            callback(
              new ReviewArtifactIntegrityError("Review artifact stream exceeded its expected size"),
            );
            return;
          }
          hash.update(chunk);
          callback(null, chunk);
        },
      });
      transferring = true;
      await pipeline(
        Readable.from(stream),
        measure,
        createWriteStream(stagedFile, { flags: "wx", mode: 0o600, flush: true }),
        { signal: options.signal },
      );
      transferring = false;
      const sha256 = hash.digest("hex");
      if (sizeBytes !== input.sizeBytes || sha256 !== input.sha256) {
        discardCheckpoints = true;
        throw new ReviewArtifactIntegrityError(
          "Review artifact stream size or SHA-256 did not match the export manifest",
        );
      }
      await chmod(stagedFile, 0o400);
      options.signal?.throwIfAborted();
      if (relative(parent, await realpath(parent)) !== "")
        throw new Error("Review artifact storage path changed during import");
      // A committed blob may exist after interruption before metadata publication.
      try {
        await link(stagedFile, published);
      } catch (error) {
        if (!hasCode(error, "EEXIST")) throw error;
      }
      const file = await this.openVerified(published, input, options.signal);
      await file.close();
      options.signal?.throwIfAborted();
      const reference = this.execution.recordArtifactReference(scope, { ...input, storageKey });
      discardCheckpoints = true;
      return reference;
    } catch (error) {
      if (typeof source === "function" && hasCode(error, "ENOENT")) {
        // A concurrent import may already have published and removed the checkpoints.
        const reference = await this.recordPublished(
          scope,
          input,
          published,
          storageKey,
          options.signal,
        );
        if (reference) return reference;
      }
      if (error instanceof ReviewArtifactIntegrityError) {
        this.failImport(scope, input, "integrity_mismatch", error);
      }
      if (transferring) this.failImport(scope, input, "transfer_interrupted", error);
      throw error;
    } finally {
      await removeImportDirectory(staging);
      if (discardCheckpoints && checkpoints) await removeImportDirectory(checkpoints);
    }
  }

  private failImport(
    scope: ReviewExecutionScope,
    input: ReviewArtifactImport,
    reason: ReviewArtifactFailureReason,
    error: unknown,
  ): never {
    try {
      this.execution.recordArtifactImportFailure(scope, input, reason);
    } catch (recordError) {
      throw new AggregateError(
        [error, recordError],
        "Could not record the review artifact import failure",
      );
    }
    throw error;
  }

  async openArtifact(scope: ReviewExecutionScope, artifactId: string, range?: ArtifactRange) {
    const artifact = this.execution.getArtifactReference(scope, artifactId);
    const scopeDir = scopeDirectory(scope);
    const name = blobName(artifact.artifactId, artifact.sha256);
    if (artifact.storageKey !== `reviews/${scopeDir}/${name}`) {
      throw new Error("Review artifact storage identity does not match");
    }
    const start = range?.start ?? 0;
    const end = range?.endInclusive ?? artifact.sizeBytes - 1;
    if (
      range &&
      (!Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end < start ||
        end >= artifact.sizeBytes)
    ) {
      throw new RangeError("Invalid review artifact range");
    }
    const parent = await this.scopedParent(scopeDir, false);
    const file = await this.openVerified(join(parent, name), artifact);
    try {
      return {
        artifact,
        start,
        endInclusive: end,
        contentLength: end - start + 1,
        stream: range ? file.createReadStream({ start, end }) : file.createReadStream({ start }),
      };
    } catch (error) {
      await file.close();
      throw error;
    }
  }

  private async recordPublished(
    scope: ReviewExecutionScope,
    input: ReviewArtifactImport,
    path: string,
    storageKey: string,
    signal?: AbortSignal,
  ): Promise<ReviewArtifactReference | null> {
    const file = await this.openVerified(path, input, signal).catch((error: unknown) => {
      if (hasCode(error, "ENOENT")) return null;
      throw error;
    });
    if (!file) return null;
    await file.close();
    signal?.throwIfAborted();
    return this.execution.recordArtifactReference(scope, { ...input, storageKey });
  }

  private async scopedParent(scopeDir: string, create: boolean): Promise<string> {
    const root = await realpath(this.root);
    return directoryUnder(await directoryUnder(root, "reviews", create), scopeDir, create);
  }

  private async openVerified(
    path: string,
    expected: { sizeBytes: number; sha256: string },
    signal?: AbortSignal,
  ): Promise<FileHandle> {
    signal?.throwIfAborted();
    const inspected = await lstat(path, { bigint: true });
    if (
      !inspected.isFile() ||
      inspected.size !== BigInt(expected.sizeBytes) ||
      relative(path, await realpath(path)) !== ""
    ) {
      throw new Error("Review artifact is not a regular file with the stored size");
    }
    const file = await open(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const identity = stamp(inspected);
      if (
        stamp(await file.stat({ bigint: true })) !== identity ||
        relative(path, await realpath(path)) !== ""
      )
        throw new Error("Review artifact changed while opening");
      if (
        this.verified?.path === path &&
        this.verified.stamp === identity &&
        this.verified.sha256 === expected.sha256
      )
        return file;

      const hash = createHash("sha256");
      const buffer = Buffer.allocUnsafe(64 * 1024);
      let position = 0;
      while (position < expected.sizeBytes) {
        signal?.throwIfAborted();
        const remaining = Math.min(buffer.length, expected.sizeBytes - position);
        const { bytesRead } = await file.read(buffer, 0, remaining, position);
        if (bytesRead === 0) throw new Error("Review artifact ended before its stored size");
        hash.update(buffer.subarray(0, bytesRead));
        position += bytesRead;
      }
      if (
        hash.digest("hex") !== expected.sha256 ||
        stamp(await file.stat({ bigint: true })) !== identity
      ) {
        throw new Error("Review artifact SHA-256 did not match its stored content");
      }
      this.verified = { path, stamp: identity, sha256: expected.sha256 };
      return file;
    } catch (error) {
      await file.close();
      throw error;
    }
  }
}
