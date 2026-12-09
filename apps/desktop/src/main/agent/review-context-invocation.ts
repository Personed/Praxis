import { createHash, randomUUID } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { app } from "electron";
import { getDatabase } from "../db/database";
import { findModel, resolveModelThinking } from "./model-service";
import { buildReviewContextBundle } from "./review-context-bundle";
import { ReviewHistoryStore } from "./review-history-store";
import { ReviewLedgerStore, type ReviewOriginKind } from "./review-ledger-store";
import { getWorkspaceReviewRequestEvent } from "./review-request";
import { REVIEWER_CHILD_TOOL_NAMES } from "./reviewer-child-tools";

export const REVIEW_CONTEXT_ENVIRONMENT_PROFILE_ID = "host-pi-canonical-copy-readonly:v1";

type ReviewerPolicy = {
  name: string;
  readOnly: boolean;
  tools?: string[];
  disallowedTools?: string[];
  isolation?: "shared" | "worktree";
};

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [key, stable(entry)]),
    );
  }
  return value;
}

function digest(value: unknown): string {
  return `sha256:${createHash("sha256")
    .update(JSON.stringify(stable(value)))
    .digest("hex")}`;
}

function contained(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && rel !== ".." && !rel.includes(`..${sep}`));
}

function transitionId(): string {
  return `transition:${randomUUID()}`;
}

export function defaultReviewContextArtifactRoot(): string {
  return join(app.getPath("userData"), "review-context-artifacts");
}

export function deriveReviewerChildModelSelection(modelId: string): {
  providerId: string;
  modelId: string;
  effortId: string;
} {
  const model = findModel(modelId);
  if (!model) throw new Error("Reviewer child model is unavailable for factual derivation");
  // runSubagent does not pass a thinking override to create(); the child therefore
  // uses exactly the model's default resolution performed here.
  const thinking = resolveModelThinking(model);
  if (!thinking.variant) throw new Error("Reviewer child effort is not factually derivable");
  return { providerId: model.provider, modelId: model.id, effortId: thinking.variant };
}

export async function prepareReviewContextInvocation(input: {
  artifactRoot: string;
  workspaceRoot: string;
  workspaceId: string;
  originSessionId: string;
  originAgentRunId: string | null;
  originMessageId: string | null | undefined;
  originKind?: ReviewOriginKind;
  originRequestEventCursor?: number | null;
  mode: string;
  objective: string;
  childModelId: string;
  reviewerPolicy: ReviewerPolicy;
  db?: DatabaseSync;
}): Promise<{
  reference: { artifactRoot: string; contextSnapshotId: string; reviewRunId: string };
  runId: string;
  markPreparationFailed: () => void;
  markSnapshotFailed: () => void;
}> {
  const db = input.db ?? getDatabase();
  const artifactRoot = resolve(input.artifactRoot);
  const workspaceRoot = resolve(input.workspaceRoot);
  const originKind = input.originKind ?? "agent_tool_invocation";
  const originRequestEventCursor = input.originRequestEventCursor ?? null;
  if (originKind === "agent_tool_invocation" && !input.originMessageId) {
    throw new Error("Review context requires a factual origin message");
  }
  if (originKind === "workspace_review_action") {
    if (!originRequestEventCursor) {
      throw new Error("Review context requires a factual workspace review request event");
    }
    const request = getWorkspaceReviewRequestEvent(
      originRequestEventCursor,
      input.originSessionId,
      db,
    );
    if (
      !request ||
      request.workspaceId !== input.workspaceId ||
      request.cwd !== workspaceRoot ||
      request.mode !== input.mode ||
      request.objective !== input.objective
    ) {
      throw new Error("Workspace review request does not match the admitted review");
    }
  }
  if (input.reviewerPolicy.readOnly !== true || input.reviewerPolicy.isolation !== "shared") {
    throw new Error("Review context requires the read-only shared reviewer profile");
  }
  const realWorkspaceRoot = await realpath(workspaceRoot);
  if (contained(workspaceRoot, artifactRoot) || contained(realWorkspaceRoot, artifactRoot)) {
    throw new Error("Review context artifact root must be outside the origin workspace");
  }
  await mkdir(artifactRoot, { recursive: true, mode: 0o700 });
  await mkdir(join(artifactRoot, "staging"), { recursive: true, mode: 0o700 });
  const realArtifactRoot = await realpath(artifactRoot);
  if (contained(realWorkspaceRoot, realArtifactRoot)) {
    throw new Error("Review context artifact root must be outside the origin workspace");
  }

  const modelSelection = deriveReviewerChildModelSelection(input.childModelId);
  // REV-006 replaces the requested tool surface with the confined snapshot tools
  // actually registered in the child. Record that effective policy, not a merely
  // nominal read-only profile that the runtime does not honor.
  const effectiveReviewerPolicy = {
    name: input.reviewerPolicy.name,
    readOnly: true,
    tools: [...REVIEWER_CHILD_TOOL_NAMES],
    isolation: "shared" as const,
  };
  const ledger = new ReviewLedgerStore(db);
  const scope = {
    runId: randomUUID(),
    originSessionId: input.originSessionId,
    originAgentRunId: input.originAgentRunId,
  };
  const admission = {
    ...scope,
    originKind,
    originMessageId: input.originMessageId ?? null,
    originRequestEventCursor,
    workspaceId: input.workspaceId,
    mode: input.mode,
    modelSelection: { ...modelSelection, source: "origin-session-user-selection" as const },
    environmentProfileId: REVIEW_CONTEXT_ENVIRONMENT_PROFILE_ID,
    policySnapshotId: digest({
      schemaVersion: 1,
      environmentProfileId: REVIEW_CONTEXT_ENVIRONMENT_PROFILE_ID,
      reviewerPolicy: effectiveReviewerPolicy,
    }),
  };
  ledger.admit(admission);
  let run = ledger.getRun(scope);
  const transition = (change: Parameters<ReviewLedgerStore["transition"]>[1]["change"]) => {
    run = ledger.getRun(scope);
    ledger.transition(scope, {
      id: transitionId(),
      afterSequence: run.lifecycleSequence,
      change,
    });
  };
  transition({ type: "admitted" });

  try {
    const history = new ReviewHistoryStore(db);
    const bundle = await buildReviewContextBundle({
      artifactRoot: realArtifactRoot,
      workspaceRoot: realWorkspaceRoot,
      snapshotParent: join(realArtifactRoot, "staging"),
      scope: {
        ...scope,
        originKind,
        originMessageId: input.originMessageId ?? null,
        originRequestEventCursor,
      },
      objective: input.objective,
      acceptanceCriteria: [],
      instructionRefs: [],
      decisionRefs: [],
      attachmentRefs: history.listOriginAttachmentRefs(scope),
      history,
    });
    const sourceSnapshot = bundle.document.sourceSnapshot as
      | { sourceSnapshotId?: unknown }
      | undefined;
    if (typeof sourceSnapshot?.sourceSnapshotId !== "string") {
      throw new Error("Review context bundle lacks a source snapshot identity");
    }
    transition({
      type: "snapshot_persisted",
      contextSnapshotId: bundle.contextSnapshotId,
      sourceSnapshotId: sourceSnapshot.sourceSnapshotId,
    });
    return {
      reference: {
        artifactRoot: realArtifactRoot,
        contextSnapshotId: bundle.contextSnapshotId,
        reviewRunId: scope.runId,
      },
      runId: scope.runId,
      markPreparationFailed: () =>
        transition({ type: "preparation_failed", reasonCode: "dispatch_rejected" }),
      markSnapshotFailed: () =>
        transition({ type: "snapshot_failed", reasonCode: "snapshot_invalid" }),
    };
  } catch (error) {
    try {
      transition({ type: "snapshot_failed", reasonCode: "snapshot_invalid" });
    } catch {
      // Preserve the original snapshot failure.
    }
    throw error;
  }
}
