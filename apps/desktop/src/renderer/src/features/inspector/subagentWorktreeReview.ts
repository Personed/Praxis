import type {
  AgentSessionInfo,
  GitStatusSummary,
  WorkingChangeStats,
} from "../../../../shared/contracts";

export type SubagentWorktree = NonNullable<AgentSessionInfo["subagentWorktree"]>;

export type SubagentWorktreeActionId =
  | "review"
  | "apply"
  | "open"
  | "abort"
  | "resolve_conflict"
  | "cleanup";

export type SubagentWorktreeAction = {
  id: SubagentWorktreeActionId;
  index: number;
  label: string;
  description: string;
  disabled: boolean;
  recommended: boolean;
};

export type SubagentWorktreeStatsChip = {
  fileCount: number;
  fileNoun: "file" | "files";
  added: number;
  removed: number;
};

export type SubagentWorktreeReviewCardModel = {
  title: string;
  detail: string;
  branch: string;
  stats: SubagentWorktreeStatsChip | null;
  actions: SubagentWorktreeAction[];
};

export type SubagentConflictChoiceModel = {
  branch: string;
  filesPreview: string | null;
  disabled: boolean;
  askRootLabel: string;
  abortLabel: string;
};

export type SubagentComposerReplacement = "conflict_choice" | "review_card" | "none";

export type SubagentWorktreeWatchTarget = {
  sessionId: string;
  path: string;
  base: string;
};

export type SubagentWorktreeWatchPlan = {
  targets: SubagentWorktreeWatchTarget[];
  paths: string[];
  normalizedPaths: string[];
};

export type SubagentWorktreeActionTargets = {
  reviewCwd: string;
  openCwd: string;
  openPath: string;
};

export function shouldShowSubagentWorktreeReviewCard(
  worktree: AgentSessionInfo["subagentWorktree"] | undefined,
): worktree is SubagentWorktree {
  return Boolean(worktree && worktree.integrationStatus !== "cleaned");
}

export function subagentWorktreeApplyBlockedReason(
  status: Pick<GitStatusSummary, "mergeInProgress" | "stagedCount" | "unstagedCount"> | undefined,
): string | undefined {
  return status?.mergeInProgress
    ? "Commit or abort the pending worktree apply before applying another worktree."
    : (status?.stagedCount ?? 0) + (status?.unstagedCount ?? 0) > 0
      ? "Apply requires a clean main workspace."
      : undefined;
}

export function subagentWorktreeReviewCardModel(input: {
  worktree: SubagentWorktree;
  applyBlockedReason: string | undefined;
  busy: string | undefined;
  mergeInProgress: boolean;
  stats?: Pick<WorkingChangeStats, "fileCount" | "added" | "removed"> | undefined;
}): SubagentWorktreeReviewCardModel {
  const { worktree, applyBlockedReason, busy, mergeInProgress, stats } = input;
  const status = worktree.integrationStatus;
  const canApply = status === "ready";
  const canAbort = status === "applied" && mergeInProgress;
  const canCleanup = status === "no_changes" || (status === "applied" && !mergeInProgress);
  const title =
    status === "incomplete"
      ? "Unfinished subagent work"
      : status === "applied"
        ? "Worktree applied"
        : status === "conflict"
          ? "Resolve this paused apply?"
          : status === "no_changes"
            ? "No changes to apply"
            : "Apply this subagent worktree?";
  const detail =
    status === "incomplete"
      ? "The run did not finish successfully. Inspect the changes in the isolated worktree."
      : status === "applied"
        ? mergeInProgress
          ? "Commit or abort before applying another worktree."
          : "Review is complete; cleanup is available."
        : status === "conflict"
          ? "Choose how to handle the merge conflicts in the main workspace."
          : status === "no_changes"
            ? "This worktree does not have changes against its base."
            : (applyBlockedReason ?? "Review the diff, then apply it to the main workspace.");
  const busyDisabled = Boolean(busy);
  const actions: SubagentWorktreeAction[] = [
    {
      id: "review",
      index: 1,
      label: "Review diff",
      description: "Open this worktree diff in the Changes panel.",
      disabled: false,
      recommended: false,
    },
  ];
  if (canApply) {
    actions.push({
      id: "apply",
      index: 2,
      label: busy === "apply" ? "Applying..." : "Apply worktree",
      description: applyBlockedReason ?? "Merge this worktree into the main workspace for review.",
      disabled: Boolean(busy || applyBlockedReason),
      recommended: true,
    });
  }
  actions.push({
    id: "open",
    index: canApply ? 3 : 2,
    label: "Open worktree",
    description: "Open the isolated worktree folder.",
    disabled: busyDisabled,
    recommended: false,
  });
  if (canAbort) {
    actions.push({
      id: "abort",
      index: 3,
      label: busy === "abort" ? "Aborting..." : "Abort apply",
      description: "Run git merge --abort and return this worktree to ready.",
      disabled: busyDisabled,
      recommended: false,
    });
  }
  if (status === "conflict") {
    actions.push({
      id: "resolve_conflict",
      index: 3,
      label: "Resolve conflict",
      description: "Choose whether root, you, or git merge --abort handles this conflict.",
      disabled: busyDisabled,
      recommended: true,
    });
  }
  if (status === "incomplete") {
    actions.push({
      id: "cleanup",
      index: 3,
      label: "Discard unfinished work…",
      description: "Review the confirmation before deleting the isolated changes.",
      disabled: busyDisabled || mergeInProgress,
      recommended: false,
    });
  }
  if (canCleanup) {
    actions.push({
      id: "cleanup",
      index: 3,
      label: busy === "cleanup" ? "Cleaning..." : "Cleanup",
      description: "Remove the completed worktree.",
      disabled: busyDisabled,
      recommended: false,
    });
  }
  return {
    title,
    detail,
    branch: worktree.branch,
    stats:
      stats && stats.fileCount > 0
        ? {
            fileCount: stats.fileCount,
            fileNoun: stats.fileCount === 1 ? "file" : "files",
            added: stats.added,
            removed: stats.removed,
          }
        : null,
    actions,
  };
}

export function subagentConflictChoiceModel(input: {
  worktree: SubagentWorktree;
  busy: string | undefined;
}): SubagentConflictChoiceModel {
  const files = input.worktree.conflictFiles ?? [];
  return {
    branch: input.worktree.branch,
    filesPreview:
      files.length > 0
        ? `${files.slice(0, 4).join(", ")}${files.length > 4 ? `, +${files.length - 4}` : ""}`
        : null,
    disabled: Boolean(input.busy),
    askRootLabel: input.busy === "resolve" ? "Asking root..." : "Ask root to resolve",
    abortLabel: input.busy === "abort" ? "Aborting..." : "Abort apply",
  };
}

export function subagentComposerReplacement(input: {
  sessionId: string;
  worktree: AgentSessionInfo["subagentWorktree"] | undefined;
  conflictChoiceSessionId: string | undefined;
}): SubagentComposerReplacement {
  if (
    input.worktree &&
    input.conflictChoiceSessionId === input.sessionId &&
    input.worktree.integrationStatus === "conflict"
  ) {
    return "conflict_choice";
  }
  return shouldShowSubagentWorktreeReviewCard(input.worktree) ? "review_card" : "none";
}

export function subagentConflictChoiceAfterApply(
  sessionId: string,
  updated: Pick<AgentSessionInfo, "subagentWorktree">,
): string | undefined {
  return updated.subagentWorktree?.integrationStatus === "conflict" ? sessionId : undefined;
}

export function normalizeSubagentWorktreePath(path: string | undefined): string {
  return (path ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

export function subagentWorktreeWatchPlan(
  sessions: ReadonlyArray<Pick<AgentSessionInfo, "id" | "subagentWorktree">>,
): SubagentWorktreeWatchPlan {
  const targets: SubagentWorktreeWatchTarget[] = [];
  for (const session of sessions) {
    const worktree = session.subagentWorktree;
    if (worktree?.path && worktree.baseSha && shouldShowSubagentWorktreeReviewCard(worktree)) {
      targets.push({ sessionId: session.id, path: worktree.path, base: worktree.baseSha });
    }
  }
  const paths = Array.from(new Set(targets.map((target) => target.path)));
  const normalizedPaths = Array.from(new Set(paths.map(normalizeSubagentWorktreePath)));
  return { targets, paths, normalizedPaths };
}

export function subagentWorktreeActionTargets(
  session: Pick<AgentSessionInfo, "cwd" | "subagentWorktree">,
  parentCwd: string | undefined,
): SubagentWorktreeActionTargets {
  const worktreePath = session.subagentWorktree?.path ?? session.cwd;
  return {
    reviewCwd: worktreePath,
    openCwd: parentCwd ?? session.cwd,
    openPath: worktreePath,
  };
}
