import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import type { ReviewHistoryStore } from "./review-history-store";
import type { ReviewLedgerScope } from "./review-ledger-store";
import type { ReviewSourceSnapshot } from "./review-source-snapshot";
import {
  REVIEW_BASELINE_DIFF_PER_FILE_MAX_BYTES,
  REVIEW_BASELINE_DIFF_TOTAL_MAX_BYTES,
} from "./review-source-snapshot";

const sha256Pattern = /^sha256:[0-9a-f]{64}$/;
const sourceKind = "rev005-source-snapshot-canonical-artifact";
const contextKind = "rev005-context-snapshot-canonical-artifact";

type PublishedArtifact = {
  artifactDirectory: string;
  artifactPath: string;
};

function sha256Bytes(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function digestHex(snapshotId: string): string {
  if (!sha256Pattern.test(snapshotId)) {
    throw new Error("canonical snapshot id must be a sha256 content digest");
  }
  return snapshotId.slice("sha256:".length);
}

function canonicalDirectory(artifactRoot: string, kind: "source" | "context", hex: string): string {
  return join(resolve(artifactRoot), "canonical-snapshots", kind, hex);
}

export function canonicalSourceSnapshotContentDirectory(
  artifactRoot: string,
  sourceSnapshotId: string,
): string {
  return join(canonicalDirectory(artifactRoot, "source", digestHex(sourceSnapshotId)), "content");
}

async function exists(path: string): Promise<boolean> {
  return await lstat(path).then(
    () => true,
    () => false,
  );
}

async function publishArtifactBytes(
  artifactRoot: string,
  kind: "source" | "context",
  bytes: Buffer,
  populate?: (temporaryDirectory: string) => Promise<void>,
): Promise<PublishedArtifact & { snapshotId: string; alreadyExisted: boolean }> {
  const hex = sha256Bytes(bytes);
  const artifactDirectory = canonicalDirectory(artifactRoot, kind, hex);
  const parent = resolve(artifactDirectory, "..");
  await mkdir(parent, { recursive: true });
  if (await exists(artifactDirectory)) {
    return {
      artifactDirectory,
      artifactPath: join(artifactDirectory, "artifact.json"),
      snapshotId: `sha256:${hex}`,
      alreadyExisted: true,
    };
  }
  const temporary = join(parent, `.tmp-${hex}-${process.pid}-${randomUUID()}`);
  await rm(temporary, { recursive: true, force: true });
  await mkdir(temporary, { recursive: true });
  try {
    if (populate) await populate(temporary);
    await writeFile(join(temporary, "artifact.json"), bytes, { flag: "wx", mode: 0o600 });
    await rename(temporary, artifactDirectory);
  } catch (error) {
    if (await exists(artifactDirectory)) {
      await rm(temporary, { recursive: true, force: true }).catch(() => undefined);
      return {
        artifactDirectory,
        artifactPath: join(artifactDirectory, "artifact.json"),
        snapshotId: `sha256:${hex}`,
        alreadyExisted: true,
      };
    }
    await rm(temporary, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  return {
    artifactDirectory,
    artifactPath: join(artifactDirectory, "artifact.json"),
    snapshotId: `sha256:${hex}`,
    alreadyExisted: false,
  };
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonNegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

async function readCanonicalArtifact(
  artifactRoot: string,
  kind: "source" | "context",
  snapshotId: string,
  expectedKind: string,
): Promise<{ artifact: Record<string, unknown>; artifactPath: string; artifactDirectory: string }> {
  const hex = digestHex(snapshotId);
  const artifactDirectory = canonicalDirectory(artifactRoot, kind, hex);
  const artifactPath = join(artifactDirectory, "artifact.json");
  const bytes = await readFile(artifactPath).catch((error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`canonical ${kind} snapshot artifact is unavailable: ${detail}`);
  });
  if (sha256Bytes(bytes) !== hex) {
    throw new Error(`canonical ${kind} snapshot artifact bytes do not match its content digest`);
  }
  let artifact: unknown;
  try {
    artifact = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`canonical ${kind} snapshot artifact is not valid JSON: ${detail}`);
  }
  if (!object(artifact) || artifact.schemaVersion !== 1 || artifact.kind !== expectedKind) {
    throw new Error(`canonical ${kind} snapshot artifact has an unsupported schema or kind`);
  }
  return { artifact, artifactPath, artifactDirectory };
}

/** Persists the complete frozen review history as one content-addressed
 * canonical artifact. The digest is computed only from the persisted artifact
 * bytes; pagination is an export mechanism and never a substitute for the
 * complete artifact. */
export async function persistCanonicalContextSnapshot(
  history: Pick<ReviewHistoryStore, "readPage">,
  scope: ReviewLedgerScope,
  artifactRoot: string,
): Promise<{ contextSnapshotId: string; artifactPath: string }> {
  const entries: unknown[] = [];
  let snapshot: unknown;
  let cursor: NonNullable<Parameters<ReviewHistoryStore["readPage"]>[1]>["cursor"];
  do {
    const page = history.readPage(scope, cursor ? { limit: 128, cursor } : { limit: 128 });
    if (snapshot === undefined) snapshot = page.snapshot;
    if (JSON.stringify(page.snapshot) !== JSON.stringify(snapshot)) {
      throw new Error("review history snapshot cursor does not identify one frozen snapshot");
    }
    entries.push(...page.entries);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  if (!object(snapshot) || snapshot.entryCount !== entries.length) {
    throw new Error("canonical context export did not capture the complete frozen history");
  }
  const bytes = Buffer.from(
    JSON.stringify({ schemaVersion: 1, kind: contextKind, snapshot, entries }),
  );
  const published = await publishArtifactBytes(artifactRoot, "context", bytes);
  if (published.alreadyExisted) {
    const persisted = await readFile(published.artifactPath);
    if (!persisted.equals(bytes)) {
      throw new Error("canonical context snapshot digest collision or corrupted existing artifact");
    }
  }
  await validateCanonicalContextSnapshot(published.snapshotId, artifactRoot);
  return { contextSnapshotId: published.snapshotId, artifactPath: published.artifactPath };
}

export async function validateCanonicalContextSnapshot(
  contextSnapshotId: string,
  artifactRoot: string,
): Promise<{ snapshot: Record<string, unknown> }> {
  const { artifact } = await readCanonicalArtifact(
    artifactRoot,
    "context",
    contextSnapshotId,
    contextKind,
  );
  if (!object(artifact.snapshot) || !Array.isArray(artifact.entries)) {
    throw new Error("canonical context snapshot artifact is incomplete");
  }
  const originKind = artifact.snapshot.originKind;
  const validLegacyAgentOrigin =
    originKind === undefined &&
    typeof artifact.snapshot.originAgentRunId === "string" &&
    typeof artifact.snapshot.originMessageId === "string" &&
    artifact.snapshot.originRequestEventCursor === undefined;
  const validAgentOrigin =
    originKind === "agent_tool_invocation" &&
    typeof artifact.snapshot.originAgentRunId === "string" &&
    typeof artifact.snapshot.originMessageId === "string" &&
    artifact.snapshot.originRequestEventCursor === null;
  const validWorkspaceOrigin =
    originKind === "workspace_review_action" &&
    artifact.snapshot.originAgentRunId === null &&
    artifact.snapshot.originMessageId === null &&
    Number.isSafeInteger(artifact.snapshot.originRequestEventCursor) &&
    (artifact.snapshot.originRequestEventCursor as number) >= 1;
  if (
    typeof artifact.snapshot.runId !== "string" ||
    typeof artifact.snapshot.originSessionId !== "string" ||
    (!validLegacyAgentOrigin && !validAgentOrigin && !validWorkspaceOrigin) ||
    typeof artifact.snapshot.eventCursor !== "number"
  ) {
    throw new Error("canonical context snapshot artifact has an invalid frozen scope");
  }
  if (artifact.snapshot.entryCount !== artifact.entries.length) {
    throw new Error("canonical context snapshot entry count does not match persisted entries");
  }
  artifact.entries.forEach((entry, index) => {
    if (
      !object(entry) ||
      entry.sequence !== index + 1 ||
      (entry.kind !== "event" && entry.kind !== "legacy_prompt") ||
      typeof entry.recordId !== "string" ||
      (typeof entry.originEventCursor !== "number" && entry.originEventCursor !== null) ||
      typeof entry.payloadJson !== "string" ||
      typeof entry.createdAt !== "string"
    ) {
      throw new Error("canonical context snapshot entries are not a complete ordered sequence");
    }
  });
  return { snapshot: artifact.snapshot };
}

type SourceArtifactSnapshot = Omit<
  ReviewSourceSnapshot,
  "directory" | "sourceSnapshotId" | "materialization"
>;

function safeSnapshotPath(path: string): boolean {
  return (
    !/[\0\\:]/.test(path) && path.split("/").every((part) => part && part !== "." && part !== "..")
  );
}

function validateSourceArtifactShape(
  snapshot: unknown,
): asserts snapshot is SourceArtifactSnapshot {
  if (!object(snapshot) || "directory" in snapshot || "sourceSnapshotId" in snapshot) {
    throw new Error("canonical source snapshot artifact carries forbidden location or digest data");
  }
  if (!Array.isArray(snapshot.files) || !Array.isArray(snapshot.directories)) {
    throw new Error("canonical source snapshot artifact lacks file and directory manifests");
  }
  for (const file of snapshot.files) {
    if (
      !object(file) ||
      typeof file.path !== "string" ||
      typeof file.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(file.sha256) ||
      typeof file.sizeBytes !== "number" ||
      typeof file.mode !== "string" ||
      !safeSnapshotPath(file.path)
    ) {
      throw new Error("canonical source snapshot artifact has an invalid file entry");
    }
  }
  if (
    !snapshot.directories.every((path) => typeof path === "string" && safeSnapshotPath(path)) ||
    new Set(snapshot.files.map((file) => file.path)).size !== snapshot.files.length ||
    new Set(snapshot.directories).size !== snapshot.directories.length
  ) {
    throw new Error(
      "canonical source snapshot artifact has invalid or duplicate directory entries",
    );
  }

  const baselineDiff = snapshot.baselineDiff;
  if (
    !object(baselineDiff) ||
    baselineDiff.schemaVersion !== 1 ||
    baselineDiff.format !== "unified-diff/v1" ||
    baselineDiff.ordering !== "path" ||
    baselineDiff.perFileMaxBytes !== REVIEW_BASELINE_DIFF_PER_FILE_MAX_BYTES ||
    baselineDiff.totalMaxBytes !== REVIEW_BASELINE_DIFF_TOTAL_MAX_BYTES ||
    !Array.isArray(baselineDiff.entries) ||
    !nonNegativeInteger(baselineDiff.includedPatchBytes) ||
    !nonNegativeInteger(baselineDiff.omittedFileCount)
  ) {
    throw new Error("canonical source snapshot artifact has an invalid baseline diff contract");
  }

  let includedPatchBytes = 0;
  let omittedFileCount = 0;
  let previousPath: string | undefined;
  const diffPaths = new Set<string>();
  for (const entry of baselineDiff.entries) {
    if (
      !object(entry) ||
      typeof entry.path !== "string" ||
      !safeSnapshotPath(entry.path) ||
      typeof entry.status !== "string" ||
      typeof entry.staged !== "boolean" ||
      typeof entry.unstaged !== "boolean" ||
      typeof entry.untracked !== "boolean" ||
      (entry.renamedFrom !== undefined &&
        (typeof entry.renamedFrom !== "string" || !safeSnapshotPath(entry.renamedFrom))) ||
      (entry.patch !== null && typeof entry.patch !== "string") ||
      !nonNegativeInteger(entry.patchBytes) ||
      (entry.omission !== null && !object(entry.omission))
    ) {
      throw new Error("canonical source snapshot artifact has an invalid baseline diff entry");
    }
    if (
      previousPath !== undefined &&
      Buffer.compare(Buffer.from(previousPath), Buffer.from(entry.path)) >= 0
    ) {
      throw new Error("canonical source snapshot artifact baseline diff is not ordered by path");
    }
    previousPath = entry.path;
    if (diffPaths.has(entry.path)) {
      throw new Error("canonical source snapshot artifact has duplicate baseline diff paths");
    }
    diffPaths.add(entry.path);
    if (entry.patch === null) {
      if (!object(entry.omission)) {
        throw new Error("canonical source snapshot artifact omits a diff without a reason");
      }
      omittedFileCount += 1;
    } else {
      if (entry.omission !== null || Buffer.byteLength(entry.patch, "utf8") !== entry.patchBytes) {
        throw new Error("canonical source snapshot artifact baseline diff bytes are inconsistent");
      }
      if (entry.patchBytes > REVIEW_BASELINE_DIFF_PER_FILE_MAX_BYTES) {
        throw new Error(
          "canonical source snapshot artifact exceeds the per-file baseline diff cap",
        );
      }
      includedPatchBytes += entry.patchBytes;
    }
    if (entry.omission !== null) {
      const omission = entry.omission;
      if (
        typeof omission.reason !== "string" ||
        ![
          "binary",
          "large",
          "total_cap_exceeded",
          "baseline_unavailable",
          "unsupported_file_type",
        ].includes(omission.reason) ||
        typeof omission.detail !== "string" ||
        omission.detail.length === 0
      ) {
        throw new Error("canonical source snapshot artifact has an invalid baseline diff omission");
      }
    }
  }
  if (
    includedPatchBytes !== baselineDiff.includedPatchBytes ||
    omittedFileCount !== baselineDiff.omittedFileCount ||
    includedPatchBytes > REVIEW_BASELINE_DIFF_TOTAL_MAX_BYTES
  ) {
    throw new Error(
      "canonical source snapshot artifact exceeds or misreports baseline diff bounds",
    );
  }
}

/** Publishes a materialized source snapshot into the canonical content-
 * addressed store. The random materialization directory is a staging area; the
 * returned snapshot points at canonical persisted content and its id is the
 * digest of the persisted canonical artifact bytes. */
export async function canonicalizeReviewSourceSnapshot(
  source: ReviewSourceSnapshot,
  artifactRoot: string,
): Promise<ReviewSourceSnapshot> {
  const { directory, sourceSnapshotId: _stagedSnapshotId, materialization, ...snapshot } = source;
  validateSourceArtifactShape(snapshot);
  const bytes = Buffer.from(JSON.stringify({ schemaVersion: 1, kind: sourceKind, snapshot }));
  const hex = sha256Bytes(bytes);
  const snapshotId = `sha256:${hex}`;
  const target = canonicalDirectory(artifactRoot, "source", hex);
  if (await exists(target)) {
    const canonical = await validateCanonicalSourceSnapshot(snapshotId, artifactRoot);
    await rm(directory, { recursive: true, force: true });
    return {
      ...source,
      sourceSnapshotId: snapshotId,
      directory: canonical.directory,
      materialization: {
        ...materialization,
        copyValidatedAfterCapture: true,
        checks: { ...materialization.checks },
      },
    };
  }

  const published = await publishArtifactBytes(artifactRoot, "source", bytes, async (temporary) => {
    await rename(directory, join(temporary, "content"));
  });
  if (published.alreadyExisted) {
    const canonical = await validateCanonicalSourceSnapshot(snapshotId, artifactRoot);
    await rm(directory, { recursive: true, force: true });
    return {
      ...source,
      sourceSnapshotId: snapshotId,
      directory: canonical.directory,
      materialization: {
        ...materialization,
        copyValidatedAfterCapture: true,
        checks: { ...materialization.checks },
      },
    };
  }
  const canonical = await validateCanonicalSourceSnapshot(snapshotId, artifactRoot);
  return {
    ...source,
    sourceSnapshotId: snapshotId,
    directory: canonical.directory,
    materialization: {
      ...materialization,
      copyValidatedAfterCapture: true,
      checks: { ...materialization.checks },
    },
  };
}

async function hashFile(path: string): Promise<string> {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(path)) {
    digest.update(chunk);
  }
  return digest.digest("hex");
}

/** Validates that a source snapshot id resolves to the canonical artifact and
 * that the persisted content exactly matches that artifact byte-for-byte. */
export async function validateCanonicalSourceSnapshot(
  sourceSnapshotId: string,
  artifactRoot: string,
): Promise<{ directory: string; artifactPath: string; snapshot: SourceArtifactSnapshot }> {
  const { artifact, artifactPath, artifactDirectory } = await readCanonicalArtifact(
    artifactRoot,
    "source",
    sourceSnapshotId,
    sourceKind,
  );
  if (!object(artifact.snapshot)) {
    throw new Error("canonical source snapshot artifact lacks its snapshot manifest");
  }
  validateSourceArtifactShape(artifact.snapshot);
  const snapshot = artifact.snapshot;
  const contentDirectory = join(artifactDirectory, "content");
  const actualFiles = new Set<string>();
  const actualDirectories = new Set<string>();
  async function walk(relativeDirectory: string): Promise<void> {
    const absoluteDirectory = relativeDirectory
      ? join(contentDirectory, relativeDirectory)
      : contentDirectory;
    const entries = await readdir(absoluteDirectory, { withFileTypes: true }).catch(
      (error: unknown) => {
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(`canonical source snapshot content is unavailable: ${detail}`);
      },
    );
    for (const entry of entries) {
      const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink() || (!entry.isFile() && !entry.isDirectory())) {
        throw new Error("canonical source snapshot content contains a non-canonical entry");
      }
      if (entry.isDirectory()) {
        actualDirectories.add(relativePath);
        await walk(relativePath);
      } else {
        actualFiles.add(relativePath);
      }
    }
  }
  await walk("");

  const expectedFiles = new Set(snapshot.files.map((file) => file.path));
  const expectedDirectories = new Set(snapshot.directories);
  const sameSet = (left: Set<string>, right: Set<string>) =>
    left.size === right.size && [...left].every((entry) => right.has(entry));
  if (!sameSet(actualFiles, expectedFiles) || !sameSet(actualDirectories, expectedDirectories)) {
    throw new Error("canonical source snapshot content does not match the persisted manifest");
  }
  for (const file of snapshot.files) {
    const path = join(contentDirectory, file.path);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size !== file.sizeBytes) {
      throw new Error("canonical source snapshot file metadata does not match the manifest");
    }
    const mode = (0o100000 | (stat.mode & 0o777)).toString(8);
    if (mode !== file.mode || (await hashFile(path)) !== file.sha256) {
      throw new Error("canonical source snapshot file bytes do not match the manifest");
    }
  }
  return { directory: contentDirectory, artifactPath, snapshot };
}
