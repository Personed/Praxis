import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import {
  canonicalSourceSnapshotContentDirectory,
  validateCanonicalSourceSnapshot,
} from "./review-canonical-snapshots";
import {
  type ReviewContextOrigin,
  reviewContextBundleArtifactPath,
  validateReviewContextBundle,
} from "./review-context-bundle";

export type ReviewContextBundleReference = {
  artifactRoot: string;
  contextSnapshotId: string;
  reviewRunId?: string;
};

export type ResolvedReviewContextDispatch = {
  contextSnapshotId: string;
  sourceSnapshotId: string;
  bundleArtifactPath: string;
  sourceContentDirectory: string;
  objective: string;
  baseline: unknown;
  promptContext: string;
  revalidate: () => Promise<void>;
};

function contained(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

export function assertReviewContextContentContained(
  artifactRoot: string,
  sourceContentDirectory: string,
): void {
  if (!contained(resolve(artifactRoot), resolve(sourceContentDirectory))) {
    throw new Error("review context source content escapes its artifact root");
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Resolves an explicitly supplied REV-005 bundle for a read-only child dispatch.
 * The bundle is revalidated before use and can be revalidated after the child settles. */
export async function resolveReviewContextDispatch(input: {
  reference: ReviewContextBundleReference;
  origin: ReviewContextOrigin;
  workspaceRoot: string;
  readOnly: boolean | undefined;
  isolation?: "shared" | "worktree";
}): Promise<ResolvedReviewContextDispatch> {
  if (input.readOnly !== true) {
    throw new Error("review context dispatch requires a read-only subagent");
  }
  if (input.isolation === "worktree") {
    throw new Error("review context dispatch is incompatible with worktree isolation");
  }
  const artifactRoot = await realpath(resolve(input.reference.artifactRoot));
  const workspaceRoot = await realpath(resolve(input.workspaceRoot));
  if (contained(workspaceRoot, artifactRoot)) {
    throw new Error("review context artifact root must be outside the origin workspace");
  }
  const origin = {
    ...input.origin,
    ...(input.reference.reviewRunId !== undefined ? { runId: input.reference.reviewRunId } : {}),
  };
  const document = await validateReviewContextBundle(
    input.reference.contextSnapshotId,
    artifactRoot,
    origin,
  );
  const sourceSnapshot = document.sourceSnapshot;
  if (!object(sourceSnapshot) || typeof sourceSnapshot.sourceSnapshotId !== "string") {
    throw new Error("review context bundle lacks a source snapshot identity");
  }
  const sourceSnapshotId = sourceSnapshot.sourceSnapshotId;
  await validateCanonicalSourceSnapshot(sourceSnapshotId, artifactRoot);
  const sourceContentDirectory = canonicalSourceSnapshotContentDirectory(
    artifactRoot,
    sourceSnapshotId,
  );
  assertReviewContextContentContained(artifactRoot, sourceContentDirectory);
  const bundleArtifactPath = reviewContextBundleArtifactPath(
    artifactRoot,
    input.reference.contextSnapshotId,
  );
  const contextBundle = document.contextBundle;
  if (!object(contextBundle) || typeof contextBundle.objective !== "string") {
    throw new Error("review context bundle lacks its admitted objective");
  }
  // REV-006 Slice 1: the complete validated bundle enters the initial reviewer
  // prompt exactly once. Large repositories can exceed the model context; that
  // is a declared scale constraint, never a reason to truncate silently.
  const promptContext = [
    "<review_context_bundle>",
    JSON.stringify(document),
    "</review_context_bundle>",
  ].join("\n");
  return {
    contextSnapshotId: input.reference.contextSnapshotId,
    sourceSnapshotId,
    bundleArtifactPath,
    sourceContentDirectory,
    objective: contextBundle.objective,
    baseline: sourceSnapshot.baseline,
    promptContext,
    revalidate: async () => {
      await validateReviewContextBundle(input.reference.contextSnapshotId, artifactRoot, origin);
      await validateCanonicalSourceSnapshot(sourceSnapshotId, artifactRoot);
    },
  };
}
