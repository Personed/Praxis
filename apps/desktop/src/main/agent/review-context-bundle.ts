import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  canonicalizeReviewSourceSnapshot,
  persistCanonicalContextSnapshot,
  validateCanonicalContextSnapshot,
  validateCanonicalSourceSnapshot,
} from "./review-canonical-snapshots";
import type { ReviewHistorySnapshot, ReviewHistoryStore } from "./review-history-store";
import type { ReviewLedgerScope, ReviewOriginKind } from "./review-ledger-store";
import { materializeReviewSource } from "./review-source-snapshot";

const kind = "rev005-context-bundle-canonical-artifact";

export type ReviewContextOrigin = Pick<
  ReviewLedgerScope,
  "originSessionId" | "originAgentRunId"
> & {
  originKind?: ReviewOriginKind;
  originMessageId: string | null;
  originRequestEventCursor?: number | null;
};
type Scope = ReviewLedgerScope & ReviewContextOrigin;
type Refs = readonly string[];
type HistoryEntries = ReturnType<ReviewHistoryStore["readPage"]>["entries"];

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

function identity(value: unknown, label: string): void {
  if (typeof value !== "string" || value.trim().length === 0 || value.includes("\0"))
    throw new Error(`invalid ${label}`);
}

function refs(values: Refs, label: string): string[] {
  if (!Array.isArray(values)) throw new Error(`${label} must be an array`);
  for (const value of values) identity(value, label);
  return [...values];
}

export function reviewContextBundleArtifactPath(artifactRoot: string, id: string): string {
  return artifactPath(artifactRoot, id);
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
  const pages = [];
  let snapshot: ReviewHistorySnapshot | undefined;
  let cursor:
    | {
        runId: string;
        originSessionId: string;
        originAgentRunId: string | null;
        eventCursor: number;
        afterSequence: number;
      }
    | undefined;
  do {
    const page = history.readPage(scope, cursor ? { limit: 128, cursor } : { limit: 128 });
    if (snapshot === undefined) snapshot = page.snapshot;
    entries.push(...page.entries);
    pages.push(page.entries);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  if (typeof snapshot !== "object" || snapshot === null)
    throw new Error("frozen history is unavailable");
  return { snapshot, entries, pages };
}

function historyPage(entries: HistoryEntries, page: number, frozenCursor: number) {
  if (!entries.length) throw new Error("frozen history page is empty");
  const cursors: number[] = [];
  const legacyPromptIdsWithoutCursor: string[] = [];
  for (const entry of entries) {
    const { originEventCursor: cursor } = entry;
    if (cursor === null && entry.kind === "legacy_prompt") {
      legacyPromptIdsWithoutCursor.push(entry.recordId);
    } else if (
      cursor !== null &&
      Number.isSafeInteger(cursor) &&
      cursor > 0 &&
      cursor <= frozenCursor
    ) {
      cursors.push(cursor);
    } else {
      throw new Error("frozen history page has an invalid origin cursor");
    }
  }
  const endCursor = cursors.length ? Math.max(...cursors) : null;
  return {
    page,
    startCursor: cursors.length ? Math.min(...cursors) : null,
    endCursor,
    eventIds: entries.map((entry) => entry.recordId),
    completeThroughCursor: endCursor === frozenCursor,
    ...(legacyPromptIdsWithoutCursor.length ? { legacyPromptIdsWithoutCursor } : {}),
  };
}

/** Builds and persists the immutable REV-005 context bundle artifact.
 * This artifact is deliberately scoped to saved files on disk: editor buffers are
 * an explicit omission and secrets/isolation are declared but not runtime-enforced
 * across sessions. Reviewer dispatch consumes the artifact through REV-006. */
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
  for (const [key, value] of Object.entries(input.scope)) {
    if (
      key === "originKind" ||
      key === "originAgentRunId" ||
      key === "originMessageId" ||
      key === "originRequestEventCursor"
    ) {
      continue;
    }
    identity(value as string, `scope.${key}`);
  }
  if (input.scope.originKind === "workspace_review_action") {
    if (
      input.scope.originAgentRunId !== null ||
      input.scope.originMessageId !== null ||
      !Number.isSafeInteger(input.scope.originRequestEventCursor) ||
      (input.scope.originRequestEventCursor ?? 0) < 1
    ) {
      throw new Error("invalid workspace review action scope");
    }
  } else {
    identity(input.scope.originAgentRunId, "scope.originAgentRunId");
    identity(input.scope.originMessageId, "scope.originMessageId");
  }
  const artifactRoot = resolve(input.artifactRoot);
  const materialized = await materializeReviewSource(input.workspaceRoot, input.snapshotParent, {
    ...(input.excludePaths ? { excludePaths: input.excludePaths } : {}),
    ...(input.requiredIgnoredPaths ? { requiredIgnoredPaths: input.requiredIgnoredPaths } : {}),
    rejectEscapingSymlinks: true,
  });
  const source = await canonicalizeReviewSourceSnapshot(materialized, artifactRoot);
  await validateCanonicalSourceSnapshot(source.sourceSnapshotId, artifactRoot);
  const replay = await collectHistory(input.history, input.scope);
  const frozenHistoryReplay = {
    readPage: (
      _scope: ReviewLedgerScope,
      _options?: {
        limit?: number;
        cursor?: ReviewLedgerScope & { eventCursor: number; afterSequence: number };
      },
    ) => ({
      snapshot: replay.snapshot,
      entries: replay.entries,
      nextCursor: null,
    }),
  };
  const historySnapshot = await persistCanonicalContextSnapshot(
    frozenHistoryReplay,
    input.scope,
    artifactRoot,
  );
  await validateCanonicalContextSnapshot(historySnapshot.contextSnapshotId, artifactRoot);

  const frozenCursor = replay.snapshot.eventCursor;
  if (!Number.isSafeInteger(frozenCursor) || (frozenCursor as number) < 1)
    throw new Error("frozen review history cursor is invalid");
  const historyPages = replay.pages.map((entries, index) =>
    historyPage(entries, index + 1, frozenCursor),
  );
  const omissions = [
    {
      kind: "editor_buffer",
      reason: "editor overlay capture is unavailable; saved files on disk only",
    },
    {
      kind: "secret_isolation",
      reason: "secret and cross-session runtime enforcement are not implemented in this slice",
    },
  ];
  const exclusions = source.exclusions.map((entry) => ({ ...entry, omitted: true }));
  const core = {
    canonicalHistorySnapshotId: historySnapshot.contextSnapshotId,
    contextBundle: {
      schemaVersion: 1,
      runId: input.scope.runId,
      originKind: replay.snapshot.originKind,
      originSessionId: input.scope.originSessionId,
      originAgentRunId: input.scope.originAgentRunId,
      originMessageId: input.scope.originMessageId,
      originRequestEventCursor: replay.snapshot.originRequestEventCursor,
      objective: input.objective,
      acceptanceCriteria: refs(input.acceptanceCriteria, "acceptanceCriteria"),
      instructionRefs: refs(input.instructionRefs, "instructionRefs"),
      decisionRefs: refs(input.decisionRefs, "decisionRefs"),
      attachmentRefs: refs(input.attachmentRefs, "attachmentRefs"),
      historyCursor: frozenCursor,
      historyCursorMeaning: "origin_event_rowid_frozen_at_capture",
      summaryProvided: false,
      integralHistoryAuthoritative: true,
      omissions,
      createdAt: input.createdAt ?? new Date().toISOString(),
    },
    historyPages,
    // materializeReviewSource resolves only after its before/after inventory and
    // per-file stat validation; a mutation during copy throws before this point.
    sourceSnapshot: {
      schemaVersion: 1,
      sourceSnapshotId: source.sourceSnapshotId,
      identityDerivedFrom: "materialized_content",
      headSha: source.headSha,
      baseline: source.baseline,
      baselineDiff: source.baselineDiff,
      gitChanges: source.gitChanges,
      captureConsistent: source.materialization.captureConsistent,
      mutationDuringCapture: source.materialization.mutationDuringCapture,
      materialization: {
        rootScope: "private_canonical_copy",
        writableBindMountOfOriginal: false,
        ...source.materialization,
        crossSessionAccess: "not_enforced_in_this_slice",
      },
    },
    manifestEntries: source.files.map(({ status: fileStatus, ...file }) => ({
      ...file,
      status: fileStatus,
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
      modelContextContainsSecrets: "not_enforced_in_this_slice",
      temporaryTestSecrets: "not_present_in_bundle_but_isolation_not_enforced",
      crossSessionAccess: "not_enforced_in_this_slice",
    },
    exclusions,
    unavailabilities: omissions,
  };
  const contextSnapshotId = digest(core);
  const document = {
    schemaVersion: 1,
    kind,
    contextSnapshotId,
    ...core,
    contextBundle: { ...core.contextBundle, contextSnapshotId },
  };
  const target = artifactPath(artifactRoot, contextSnapshotId);
  await mkdir(join(target, ".."), { recursive: true });
  const bytes = Buffer.from(`${JSON.stringify(document, null, 2)}\n`);
  const temporary = `${target}.tmp-${process.pid}-${randomUUID()}`;
  try {
    await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
    await link(temporary, target);
    await rm(temporary, { force: true });
  } catch {
    await rm(temporary, { force: true }).catch(() => undefined);
    const existing = await readFile(target).catch(() => undefined);
    if (!existing?.equals(bytes))
      throw new Error("canonical context bundle digest collision or corrupted existing artifact");
  }
  await validateReviewContextBundle(contextSnapshotId, artifactRoot);
  return { contextSnapshotId, artifactPath: target, document };
}

export async function validateReviewContextBundle(
  contextSnapshotId: string,
  artifactRoot: string,
  origin?: ReviewContextOrigin & { runId?: string },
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
  delete clone.kind;
  delete clone.schemaVersion;
  delete clone.contextBundle;
  const core = { ...clone, contextBundle: bundle };
  if (digest(core) !== contextSnapshotId)
    throw new Error("canonical context bundle bytes do not match its digest");
  if (
    origin &&
    (bundle.originSessionId !== origin.originSessionId ||
      bundle.originAgentRunId !== origin.originAgentRunId ||
      bundle.originMessageId !== origin.originMessageId ||
      (origin.runId !== undefined && bundle.runId !== origin.runId))
  ) {
    throw new Error("Review context bundle belongs to a different origin session, run, or message");
  }
  if (typeof parsed.canonicalHistorySnapshotId !== "string")
    throw new Error("canonical context bundle lacks its history snapshot reference");
  const sourceSnapshot = parsed.sourceSnapshot as { sourceSnapshotId?: unknown } | undefined;
  if (typeof sourceSnapshot?.sourceSnapshotId !== "string")
    throw new Error("canonical context bundle lacks its source snapshot reference");
  const historyReference = await validateCanonicalContextSnapshot(
    parsed.canonicalHistorySnapshotId,
    artifactRoot,
  );
  const sourceReference = await validateCanonicalSourceSnapshot(
    sourceSnapshot.sourceSnapshotId,
    artifactRoot,
  );
  const historyArtifact = JSON.parse(
    await readFile(
      join(
        resolve(artifactRoot),
        "canonical-snapshots",
        "context",
        parsed.canonicalHistorySnapshotId.slice(7),
        "artifact.json",
      ),
      "utf8",
    ),
  ) as {
    entries: HistoryEntries;
  };
  const savedPages = Array.isArray(parsed.historyPages) ? parsed.historyPages : [];
  let indexedEntries = 0;
  const factualPages = savedPages.map((page, index) => {
    const ids = (page as { eventIds?: unknown } | null)?.eventIds;
    if (!Array.isArray(ids)) throw new Error("canonical history page lacks its entry identities");
    const end = indexedEntries + ids.length;
    const entries = historyArtifact.entries.slice(indexedEntries, end);
    indexedEntries = end;
    return historyPage(entries, index + 1, historyReference.snapshot.eventCursor as number);
  });
  if (
    indexedEntries !== historyArtifact.entries.length ||
    !factualPages.some((page) => page.completeThroughCursor) ||
    JSON.stringify(stable(factualPages)) !== JSON.stringify(stable(savedPages))
  ) {
    throw new Error("canonical history entries do not match the context bundle pages");
  }
  const bundleScope = parsed.contextBundle as Record<string, unknown> | undefined;
  if (
    !bundleScope ||
    historyReference.snapshot.runId !== bundleScope.runId ||
    historyReference.snapshot.originSessionId !== bundleScope.originSessionId ||
    historyReference.snapshot.originAgentRunId !== bundleScope.originAgentRunId ||
    historyReference.snapshot.originMessageId !== bundleScope.originMessageId ||
    historyReference.snapshot.originKind !== bundleScope.originKind ||
    historyReference.snapshot.originRequestEventCursor !== bundleScope.originRequestEventCursor ||
    historyReference.snapshot.eventCursor !== bundleScope.historyCursor
  ) {
    throw new Error("canonical history snapshot scope does not match the context bundle");
  }
  const sourceArtifact = JSON.parse(await readFile(sourceReference.artifactPath, "utf8")) as {
    snapshot?: Record<string, unknown>;
  };
  const bundleSource = parsed.sourceSnapshot as Record<string, unknown>;
  if (
    JSON.stringify(stable(sourceArtifact.snapshot?.files)) !==
      JSON.stringify(stable(parsed.manifestEntries)) ||
    JSON.stringify(stable(sourceArtifact.snapshot?.gitChanges)) !==
      JSON.stringify(stable(bundleSource.gitChanges)) ||
    JSON.stringify(stable(sourceArtifact.snapshot?.baselineDiff)) !==
      JSON.stringify(stable(bundleSource.baselineDiff)) ||
    JSON.stringify(stable(sourceArtifact.snapshot?.baseline)) !==
      JSON.stringify(stable(bundleSource.baseline)) ||
    sourceArtifact.snapshot?.headSha !== bundleSource.headSha
  ) {
    throw new Error("canonical source snapshot content does not match the context bundle");
  }
  const materialization = bundleSource.materialization as Record<string, unknown> | undefined;
  const checks = materialization?.checks as Record<string, unknown> | undefined;
  const manifestCount = Array.isArray(parsed.manifestEntries) ? parsed.manifestEntries.length : -1;
  if (
    !materialization ||
    !checks ||
    bundleSource.captureConsistent !== materialization.captureConsistent ||
    bundleSource.mutationDuringCapture !== materialization.mutationDuringCapture ||
    materialization.captureConsistent !== true ||
    materialization.mutationDuringCapture !== "none_detected" ||
    materialization.pathEscapeCount !== 0 ||
    materialization.symlinkEscapeCount !== 0 ||
    materialization.copyValidatedAfterCapture !== true ||
    checks.inventoryCompared !== true ||
    checks.filesStatCompared !== manifestCount ||
    checks.filesCopiedNofollow !== manifestCount
  ) {
    throw new Error(
      "context bundle materialization verdict is inconsistent with the source snapshot",
    );
  }
  return parsed;
}
