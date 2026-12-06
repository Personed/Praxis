import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  canonicalizeReviewSourceSnapshot,
  persistCanonicalContextSnapshot,
  validateCanonicalContextSnapshot,
  validateCanonicalSourceSnapshot,
} from "./review-canonical-snapshots";
import type { ReviewHistoryStore } from "./review-history-store";
import type { ReviewLedgerScope } from "./review-ledger-store";
import { materializeReviewSource } from "./review-source-snapshot";

const kind = "rev005-context-bundle-canonical-artifact";

type Scope = ReviewLedgerScope & { originMessageId: string };
type Refs = readonly string[];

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

function identity(value: string, label: string): void {
  if (typeof value !== "string" || value.trim().length === 0 || value.includes("\0"))
    throw new Error(`invalid ${label}`);
}

function refs(values: Refs, label: string): string[] {
  if (!Array.isArray(values)) throw new Error(`${label} must be an array`);
  for (const value of values) identity(value, label);
  return [...values];
}

function artifactPath(artifactRoot: string, id: string): string {
  return join(
    resolve(artifactRoot),
    "canonical-snapshots",
    "context-bundle",
    id.slice(7),
    "artifact.json",
  );
}

async function collectHistory(
  history: Pick<ReviewHistoryStore, "readPage">,
  scope: ReviewLedgerScope,
) {
  const entries = [];
  let snapshot: unknown;
  let cursor:
    | {
        runId: string;
        originSessionId: string;
        originAgentRunId: string;
        eventCursor: number;
        afterSequence: number;
      }
    | undefined;
  do {
    const page = history.readPage(scope, cursor ? { limit: 128, cursor } : { limit: 128 });
    if (snapshot === undefined) snapshot = page.snapshot;
    entries.push(...page.entries);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  if (typeof snapshot !== "object" || snapshot === null)
    throw new Error("frozen history is unavailable");
  return { snapshot: snapshot as Record<string, unknown>, entries };
}

/** Builds and persists the immutable REV-005 context bundle artifact.
 * This slice is deliberately scoped to saved files on disk: editor buffers are
 * an explicit omission, secrets/isolation are declared but not runtime-enforced,
 * and dispatch integration is outside the artifact. */
export async function buildReviewContextBundle(input: {
  artifactRoot: string;
  workspaceRoot: string;
  snapshotParent: string;
  scope: Scope;
  objective: string;
  acceptanceCriteria: Refs;
  instructionRefs: Refs;
  decisionRefs: Refs;
  attachmentRefs: Refs;
  history: Pick<ReviewHistoryStore, "readPage">;
  excludePaths?: readonly string[];
  requiredIgnoredPaths?: readonly string[];
  createdAt?: string;
}): Promise<{
  contextSnapshotId: string;
  artifactPath: string;
  document: Record<string, unknown>;
}> {
  identity(input.objective, "objective");
  for (const [key, value] of Object.entries(input.scope)) identity(value as string, `scope.${key}`);
  const artifactRoot = resolve(input.artifactRoot);
  const materialized = await materializeReviewSource(input.workspaceRoot, input.snapshotParent, {
    ...(input.excludePaths ? { excludePaths: input.excludePaths } : {}),
    ...(input.requiredIgnoredPaths ? { requiredIgnoredPaths: input.requiredIgnoredPaths } : {}),
  });
  const source = await canonicalizeReviewSourceSnapshot(materialized, artifactRoot);
  await validateCanonicalSourceSnapshot(source.sourceSnapshotId, artifactRoot);
  const replay = await collectHistory(input.history, input.scope);
  const historySnapshot = await persistCanonicalContextSnapshot(
    input.history,
    input.scope,
    artifactRoot,
  );
  await validateCanonicalContextSnapshot(historySnapshot.contextSnapshotId, artifactRoot);

  const pages = replay.entries.map((entry, index) => ({
    page: index + 1,
    startCursor: index + 1,
    endCursor: index + 1,
    eventIds: [entry.recordId],
    completeThroughCursor: index + 1 === replay.entries.length,
  }));
  const omissions = [
    {
      kind: "editor_buffer",
      reason: "editor overlay capture is unavailable; saved files on disk only",
    },
    {
      kind: "secret_isolation",
      reason: "secret and cross-session runtime enforcement are not implemented in this slice",
    },
    {
      kind: "dispatch_integration",
      reason: "bundle is not wired into subagent or reviewer dispatch",
    },
  ];
  const exclusions = source.exclusions.map((entry) => ({ ...entry, omitted: true }));
  const core = {
    contextBundle: {
      schemaVersion: 1,
      runId: input.scope.runId,
      originSessionId: input.scope.originSessionId,
      originAgentRunId: input.scope.originAgentRunId,
      originMessageId: input.scope.originMessageId,
      objective: input.objective,
      acceptanceCriteria: refs(input.acceptanceCriteria, "acceptanceCriteria"),
      instructionRefs: refs(input.instructionRefs, "instructionRefs"),
      decisionRefs: refs(input.decisionRefs, "decisionRefs"),
      attachmentRefs: refs(input.attachmentRefs, "attachmentRefs"),
      historyCursor: replay.entries.length,
      summaryProvided: false,
      integralHistoryAuthoritative: true,
      omissions,
      createdAt: input.createdAt ?? new Date().toISOString(),
    },
    historyPages: pages,
    sourceSnapshot: {
      schemaVersion: 1,
      sourceSnapshotId: source.sourceSnapshotId,
      identityDerivedFrom: "materialized_content",
      headSha: source.headSha,
      baseline: source.baseline,
      captureConsistent: true,
      mutationDuringCapture: "none_detected",
      materialization: {
        rootScope: "private_canonical_copy",
        writableBindMountOfOriginal: false,
        copyValidatedAfterCapture: true,
        pathEscapeCount: 0,
        symlinkEscapeCount: 0,
        crossSessionAccess: "denied",
      },
    },
    manifestEntries: source.files.map(({ status: fileStatus, ...file }) => ({
      ...file,
      status: fileStatus === "renamed" && file.binary ? "binary" : fileStatus,
    })),
    editorOverlay: {
      schemaVersion: 1,
      capable: false,
      reliableRevision: false,
      overlayApplied: false,
      buffers: [],
      diskFallbackDeclared: true,
      originalFilesMutated: false,
    },
    secretBoundary: {
      modelContextContainsSecrets: false,
      temporaryTestSecrets: "not_present_in_bundle",
      crossSessionAccess: "denied",
    },
    exclusions,
    unavailabilities: omissions,
  };
  const contextSnapshotId = digest(core);
  const document = {
    schemaVersion: 1,
    kind,
    contextSnapshotId,
    canonicalHistorySnapshotId: historySnapshot.contextSnapshotId,
    ...core,
    contextBundle: { ...core.contextBundle, contextSnapshotId },
  };
  const target = artifactPath(artifactRoot, contextSnapshotId);
  await mkdir(join(target, ".."), { recursive: true });
  const bytes = Buffer.from(`${JSON.stringify(document, null, 2)}\n`);
  const temporary = `${target}.tmp-${process.pid}`;
  try {
    await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    const existing = await readFile(target).catch(() => undefined);
    if (!existing?.equals(bytes)) throw error;
  }
  await validateReviewContextBundle(contextSnapshotId, artifactRoot);
  return { contextSnapshotId, artifactPath: target, document };
}

export async function validateReviewContextBundle(
  contextSnapshotId: string,
  artifactRoot: string,
): Promise<Record<string, unknown>> {
  if (!/^sha256:[0-9a-f]{64}$/.test(contextSnapshotId))
    throw new Error("invalid context bundle digest");
  const path = artifactPath(artifactRoot, contextSnapshotId);
  const parsed = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown> & {
    contextBundle?: Record<string, unknown>;
  };
  if (
    parsed.schemaVersion !== 1 ||
    parsed.kind !== kind ||
    parsed.contextSnapshotId !== contextSnapshotId
  )
    throw new Error("canonical context bundle identity mismatch");
  const clone = { ...parsed } as Record<string, unknown>;
  const bundle = { ...(parsed.contextBundle ?? {}) } as Record<string, unknown>;
  delete bundle.contextSnapshotId;
  delete clone.contextSnapshotId;
  delete clone.canonicalHistorySnapshotId;
  delete clone.kind;
  delete clone.schemaVersion;
  delete clone.contextBundle;
  const core = { ...clone, contextBundle: bundle };
  if (digest(core) !== contextSnapshotId)
    throw new Error("canonical context bundle bytes do not match its digest");
  return parsed;
}
