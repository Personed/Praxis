import { IconArrowLeft, IconGridDots, IconSearch } from "@tabler/icons-react";
import { AnimatePresence, m } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentSessionInfo,
  ContextUsageInfo,
  GitChangeEvent,
  GitStatusSummary,
  ModelInfo,
  PlanRef,
  WorkingChangeStats,
  WorkspaceInfo,
} from "../../../../shared/contracts";
import { EmptyState } from "../../components/ui/Panel";
import { VortexMark } from "../../components/ui/VortexMark";
import { lookupModel, modelIdentityLabel } from "../../lib/modelIdentity";
import { tween } from "../../lib/motion";
import { ICON, ICON_STROKE } from "../../lib/uiDensity";
import { formatUiRelativeTime } from "../../lib/uiIntl";
import { usePortuguese } from "../../lib/uiLocale";
import type { AgentEventHub } from "../agent/agentEventHub";
import { ChatPane } from "../agent/ChatPane";
import { LineDelta } from "../agent/changes/ChangeStats";
import { SubagentSettledDot } from "../agent/SubagentRow";
import { isSubagentSessionLive } from "../agent/subagentUi";
import { ContextModules } from "../contextual/ContextModules";
import {
  normalizeSubagentWorktreePath,
  type SubagentWorktree,
  type SubagentWorktreeActionId,
  subagentComposerReplacement,
  subagentConflictChoiceAfterApply,
  subagentConflictChoiceModel,
  subagentWorktreeActionTargets,
  subagentWorktreeApplyBlockedReason,
  subagentWorktreeReviewCardModel,
  subagentWorktreeWatchPlan,
} from "./subagentWorktreeReview";

export { shouldShowSubagentWorktreeReviewCard } from "./subagentWorktreeReview";

type PanelView = "overview" | "detail";

type SubagentsPanelProps = {
  parentSessionId?: string | undefined;
  sessions: AgentSessionInfo[];
  selectedId?: string | undefined;
  hub: AgentEventHub;
  models: ModelInfo[];
  defaultModel: string;
  contextUsageBySession: Record<string, ContextUsageInfo>;
  workspace: WorkspaceInfo | null;
  onSelect(id: string | undefined): void;
  onSessionsChanged(): void;
  onModelChange(model: string): void;
  onModelConfigChange(model: string, thinkingVariant: string): Promise<void> | void;
  onOpenReview(cwd?: string): void;
  onOpenSubagent(childSessionId: string): void;
  onOpenPlan(plan: PlanRef): void;
  onPlanUpdated(plan: PlanRef): void;
};

export function SubagentsPanel({
  parentSessionId,
  sessions,
  selectedId,
  hub,
  models,
  defaultModel,
  contextUsageBySession,
  workspace,
  onSelect,
  onSessionsChanged,
  onModelChange,
  onModelConfigChange,
  onOpenReview,
  onOpenSubagent,
  onOpenPlan,
  onPlanUpdated,
}: SubagentsPanelProps) {
  const pt = usePortuguese();
  const [view, setView] = useState<PanelView>("overview");
  const [query, setQuery] = useState("");
  const [worktreeBusy, setWorktreeBusy] = useState<string | undefined>();
  const [worktreeError, setWorktreeError] = useState<string | undefined>();
  const [conflictChoiceSessionId, setConflictChoiceSessionId] = useState<string | undefined>();
  const [parentGitStatus, setParentGitStatus] = useState<GitStatusSummary | undefined>();
  const [worktreeStatsBySession, setWorktreeStatsBySession] = useState<
    Record<string, WorkingChangeStats>
  >({});
  const lastSelectedIdRef = useRef<string | undefined>(undefined);

  const subagents = useMemo(
    () => sessions.filter((session) => session.parentSessionId === parentSessionId),
    [sessions, parentSessionId],
  );
  const parentSession = sessions.find((session) => session.id === parentSessionId);
  const parentCwd = parentSession?.cwd;
  const selected = subagents.find((session) => session.id === selectedId);
  const filteredSubagents = useMemo(
    () => subagents.filter((session) => matchesSubagentQuery(session, query, models)),
    [subagents, query, models],
  );

  useEffect(() => {
    if (selectedId && selectedId !== lastSelectedIdRef.current) {
      setView("detail");
    }
    lastSelectedIdRef.current = selectedId;
  }, [selectedId]);

  const refreshParentGitStatus = useCallback(async (): Promise<void> => {
    if (!parentCwd) {
      setParentGitStatus(undefined);
      return;
    }
    setParentGitStatus(await window.modus.diff.status(parentCwd).catch(() => undefined));
  }, [parentCwd]);

  useEffect(() => {
    if (!parentCwd) {
      setParentGitStatus(undefined);
      return;
    }
    let disposed = false;
    void window.modus.git.watch(parentCwd);
    void refreshParentGitStatus();
    const off = window.modus.git.onChanged((event: GitChangeEvent) => {
      if (!disposed && event.cwd === parentCwd) {
        void refreshParentGitStatus();
      }
    });
    return () => {
      disposed = true;
      off();
      void window.modus.git.unwatch(parentCwd);
    };
  }, [parentCwd, refreshParentGitStatus]);

  useEffect(() => {
    const plan = subagentWorktreeWatchPlan(subagents);
    let disposed = false;

    async function refreshWorktreeStats(): Promise<void> {
      const pairs = await Promise.all(
        plan.targets.map(async (target) => {
          const stats = await window.modus.diff
            .statsSince({ cwd: target.path, base: target.base })
            .catch(() => undefined);
          return [target.sessionId, stats] as const;
        }),
      );
      if (!disposed) {
        setWorktreeStatsBySession(
          Object.fromEntries(pairs.filter((entry) => entry[1])) as Record<
            string,
            WorkingChangeStats
          >,
        );
      }
    }

    void refreshWorktreeStats();
    const paths = plan.paths;
    const normalizedPaths = new Set(plan.normalizedPaths);
    for (const path of paths) {
      void window.modus.git.watch(path).catch(() => undefined);
    }
    const off = window.modus.git.onChanged((event: GitChangeEvent) => {
      if (!disposed && normalizedPaths.has(normalizeSubagentWorktreePath(event.cwd))) {
        void refreshWorktreeStats();
      }
    });
    return () => {
      disposed = true;
      off();
      for (const path of paths) {
        void window.modus.git.unwatch(path);
      }
    };
  }, [subagents]);

  const applyBlockedReason =
    selected && selected.status !== "idle" && selected.status !== "completed"
      ? "Only successfully completed subagents can be applied."
      : subagentWorktreeApplyBlockedReason(parentGitStatus);

  async function applyWorktree(session: AgentSessionInfo): Promise<void> {
    setWorktreeBusy("apply");
    setWorktreeError(undefined);
    try {
      const updated = await window.modus.agent.applySubagentWorktree(session.id);
      setConflictChoiceSessionId(subagentConflictChoiceAfterApply(session.id, updated));
    } catch (error) {
      setWorktreeError(error instanceof Error ? error.message : String(error));
    } finally {
      setWorktreeBusy(undefined);
      await refreshParentGitStatus();
      onSessionsChanged();
    }
  }

  async function abortWorktreeApply(session: AgentSessionInfo): Promise<void> {
    setWorktreeBusy("abort");
    setWorktreeError(undefined);
    try {
      await window.modus.agent.abortSubagentWorktreeApply(session.id);
      setConflictChoiceSessionId(undefined);
    } catch (error) {
      setWorktreeError(error instanceof Error ? error.message : String(error));
    } finally {
      setWorktreeBusy(undefined);
      await refreshParentGitStatus();
      onSessionsChanged();
    }
  }

  async function cleanupWorktree(session: AgentSessionInfo): Promise<void> {
    setWorktreeBusy("cleanup");
    setWorktreeError(undefined);
    try {
      const tree = session.subagentWorktree;
      await window.modus.agent.cleanupSubagentWorktree(
        tree?.integrationStatus === "incomplete"
          ? { sessionId: session.id, discardIncompleteBranch: tree.branch }
          : session.id,
      );
      setConflictChoiceSessionId(undefined);
    } catch (error) {
      setWorktreeError(error instanceof Error ? error.message : String(error));
    } finally {
      setWorktreeBusy(undefined);
      await refreshParentGitStatus();
      onSessionsChanged();
    }
  }

  async function askRootToResolve(session: AgentSessionInfo): Promise<void> {
    if (!parentSessionId) return;
    setWorktreeBusy("resolve");
    setWorktreeError(undefined);
    try {
      await window.modus.agent.prompt({
        sessionId: parentSessionId,
        message: formatConflictResolutionPrompt(session, parentCwd),
        context: [],
        delivery: "normal",
        model: parentSession?.model ?? defaultModel,
      });
      setConflictChoiceSessionId(undefined);
    } catch (error) {
      setWorktreeError(error instanceof Error ? error.message : String(error));
    } finally {
      setWorktreeBusy(undefined);
      onSessionsChanged();
    }
  }

  function openDetail(session: AgentSessionInfo): void {
    onSelect(session.id);
    setView("detail");
  }

  const attention = filteredSubagents.filter(
    (session) =>
      session.status === "blocked" || session.status === "failed" || session.status === "error",
  );
  if (!parentSessionId || subagents.length === 0) {
    return (
      <EmptyState
        description="Spawn a subagent from chat to see it here."
        hint="No subagents yet"
        icon={<IconGridDots size={ICON.lg} stroke={ICON_STROKE.lg} />}
      />
    );
  }

  if (view === "detail" && selected) {
    const composerReplacement = subagentComposerReplacement({
      sessionId: selected.id,
      worktree: selected.subagentWorktree,
      conflictChoiceSessionId,
    });
    const actionTargets = subagentWorktreeActionTargets(selected, parentCwd);
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="surface-sidebar flex h-12 shrink-0 items-center gap-2 px-3">
          <button
            aria-label="Back to subagents"
            className="flex size-7 items-center justify-center rounded-md text-fg-faint transition-colors hover:bg-hover hover:text-fg"
            onClick={() => {
              setView("overview");
              // Drop live ChatPane ownership so the parent preview may mount again.
              onSelect(undefined);
            }}
            type="button"
          >
            <IconArrowLeft size={ICON.md} stroke={ICON_STROKE.md} />
          </button>
          <SubagentProviderMark models={models} session={selected} />
          <div className="min-w-0 flex-1 truncate font-medium text-fg text-sm">
            {subagentTitle(selected)}
          </div>
        </div>
        <div className="min-h-0 flex-1">
          <ChatPane
            composerReplacement={
              composerReplacement === "conflict_choice" && selected.subagentWorktree ? (
                <SubagentConflictChoiceCard
                  busy={worktreeBusy}
                  error={worktreeError}
                  onAbort={() => void abortWorktreeApply(selected)}
                  onAskRoot={() => void askRootToResolve(selected)}
                  onResolveMyself={() => setConflictChoiceSessionId(undefined)}
                  worktree={selected.subagentWorktree}
                />
              ) : composerReplacement === "review_card" && selected.subagentWorktree ? (
                <SubagentWorktreeReviewCard
                  applyBlockedReason={applyBlockedReason}
                  busy={worktreeBusy}
                  error={worktreeError}
                  mergeInProgress={Boolean(parentGitStatus?.mergeInProgress)}
                  onAbort={() => void abortWorktreeApply(selected)}
                  onApply={() => void applyWorktree(selected)}
                  onCleanup={() => void cleanupWorktree(selected)}
                  onOpen={() =>
                    void window.modus.file.open({
                      cwd: actionTargets.openCwd,
                      path: actionTargets.openPath,
                    })
                  }
                  onReview={() => onOpenReview(actionTargets.reviewCwd)}
                  onResolveConflict={() => setConflictChoiceSessionId(selected.id)}
                  stats={worktreeStatsBySession[selected.id]}
                  worktree={selected.subagentWorktree}
                />
              ) : undefined
            }
            contextUsage={contextUsageBySession[selected.id]}
            defaultModel={defaultModel}
            hub={hub}
            key={selected.id}
            lite
            models={models}
            onModelChange={onModelChange}
            onModelConfigChange={onModelConfigChange}
            onOpenReview={onOpenReview}
            onOpenPlan={onOpenPlan}
            onOpenSubagent={onOpenSubagent}
            onPlanUpdated={onPlanUpdated}
            onSessionsChanged={onSessionsChanged}
            session={selected}
            workspace={workspace}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      <div className="shrink-0 px-4 pt-3 pb-2">
        <label className="relative block w-full">
          <IconSearch
            className="-translate-y-1/2 pointer-events-none absolute top-1/2 left-2.5 text-fg-faint"
            size={ICON.sm}
            stroke={ICON_STROKE.sm}
          />
          <input
            className="h-8 w-full rounded-md bg-fill pr-3 pl-8 text-sm outline-none transition-colors placeholder:text-fg-faint focus:bg-canvas"
            onChange={(event) => setQuery(event.target.value)}
            placeholder={pt ? "Buscar subagentes…" : "Search subagents..."}
            value={query}
          />
        </label>
      </div>

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        {workspace && attention.length ? (
          <div className="px-4 pb-2">
            <ContextModules
              surface="subagents"
              scope={workspace.id}
              items={[
                {
                  id: "attention",
                  title: pt
                    ? `Precisam de atenção · ${attention.length}`
                    : `Needs attention · ${attention.length}`,
                  icon: <IconGridDots size={16} />,
                  source: pt
                    ? "Estado dos subagentes nesta conversa"
                    : "Subagent status in this conversation",
                  body: attention.slice(0, 3).map((session) => (
                    <button
                      type="button"
                      key={session.id}
                      onClick={() => openDetail(session)}
                      className="flex w-full items-center gap-2 rounded-md py-1 text-left hover:bg-hover"
                    >
                      <span className="min-w-0 flex-1 truncate">
                        {session.subagentTask || session.title}
                      </span>
                      <span className="shrink-0 text-danger">
                        {session.status === "blocked"
                          ? pt
                            ? "Bloqueado"
                            : "Blocked"
                          : pt
                            ? "Falhou"
                            : "Failed"}
                      </span>
                    </button>
                  )),
                },
              ]}
            />
          </div>
        ) : null}
        {filteredSubagents.length === 0 ? (
          <EmptyState
            className="min-h-[220px]"
            hint={pt ? "Nenhum subagente encontrado" : "No matching subagents"}
            icon={<IconGridDots size={ICON.lg} stroke={ICON_STROKE.lg} />}
          />
        ) : (
          <SubagentList
            models={models}
            sessions={filteredSubagents}
            statsBySession={worktreeStatsBySession}
            onOpen={openDetail}
          />
        )}
      </div>
    </div>
  );
}

/** Same mark contract as chat rows: Vortex while live, settled status dot otherwise. */
function SubagentProviderMark({ session }: { session: AgentSessionInfo; models: ModelInfo[] }) {
  if (isSubagentSessionLive(session.status)) {
    return (
      <span className="flex size-5 shrink-0 items-center justify-center">
        <VortexMark className="size-4.5" />
      </span>
    );
  }
  return (
    <span className="flex size-5 shrink-0 items-center justify-center">
      <SubagentSettledDot status={session.status} />
    </span>
  );
}

function SubagentList({
  sessions,
  models,
  statsBySession,
  onOpen,
}: {
  sessions: AgentSessionInfo[];
  models: ModelInfo[];
  statsBySession: Record<string, WorkingChangeStats>;
  onOpen(session: AgentSessionInfo): void;
}) {
  return (
    <div className="flex flex-col gap-2 p-3">
      <AnimatePresence initial={false}>
        {sessions.map((session) => {
          const stats = statsBySession[session.id];
          return (
            <m.button
              animate={{ opacity: 1, y: 0 }}
              className="flex min-h-[58px] w-full items-center gap-3 rounded-md px-3 py-2.5 text-left text-sm transition-colors hover:bg-hover"
              exit={{ opacity: 0, y: -4 }}
              initial={{ opacity: 0, y: 4 }}
              key={session.id}
              layout
              onClick={() => onOpen(session)}
              title={subagentTitle(session)}
              transition={tween("base")}
              type="button"
            >
              <SubagentProviderMark models={models} session={session} />
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-2">
                  <div className="truncate font-medium text-fg">{subagentTitle(session)}</div>
                  {stats && stats.fileCount > 0 ? (
                    <LineDelta added={stats.added} removed={stats.removed} />
                  ) : null}
                </div>
                <div className="truncate text-fg-muted text-xs">
                  {subagentMeta(session, models)}
                </div>
              </div>
            </m.button>
          );
        })}
      </AnimatePresence>
    </div>
  );
}

function SubagentWorktreeReviewCard({
  applyBlockedReason,
  busy,
  error,
  mergeInProgress,
  onApply,
  onAbort,
  onCleanup,
  onOpen,
  onReview,
  onResolveConflict,
  stats,
  worktree,
}: {
  applyBlockedReason: string | undefined;
  busy: string | undefined;
  error: string | undefined;
  mergeInProgress: boolean;
  onApply(): void;
  onAbort(): void;
  onCleanup(): void;
  onOpen(): void;
  onReview(): void;
  onResolveConflict(): void;
  stats?: WorkingChangeStats | undefined;
  worktree: SubagentWorktree;
}) {
  const [discardBranch, setDiscardBranch] = useState<string>();
  const model = subagentWorktreeReviewCardModel({
    worktree,
    applyBlockedReason,
    busy,
    mergeInProgress,
    stats,
  });
  const handlers: Record<SubagentWorktreeActionId, () => void> = {
    review: onReview,
    apply: onApply,
    open: onOpen,
    abort: onAbort,
    resolve_conflict: onResolveConflict,
    cleanup:
      worktree.integrationStatus === "incomplete"
        ? () => setDiscardBranch(worktree.branch)
        : onCleanup,
  };
  if (discardBranch === worktree.branch && worktree.integrationStatus === "incomplete") {
    return (
      <div className="mb-2 rounded-xl border border-composer-border bg-elevated p-3 text-sm">
        <p>
          Delete the isolated checkout and branch{" "}
          <code className="break-all">{worktree.branch}</code>? Uncommitted changes will be lost.
        </p>
        <div className="mt-3 flex gap-4">
          <button type="button" onClick={() => setDiscardBranch(undefined)}>
            Keep changes
          </button>
          <button
            type="button"
            className="text-danger"
            disabled={Boolean(busy || mergeInProgress)}
            onClick={() => {
              setDiscardBranch(undefined);
              onCleanup();
            }}
          >
            Delete checkout and branch
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="mb-2 rounded-xl border border-composer-border bg-elevated px-3.5 py-3 shadow-composer-edge">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="font-semibold text-md text-fg leading-snug">{model.title}</div>
          <div className="mt-1 text-fg-subtle text-xs leading-relaxed">{model.detail}</div>
          <div className="mt-2 truncate font-mono text-2xs text-fg-faint">{model.branch}</div>
        </div>
        {model.stats ? (
          <div className="flex shrink-0 items-center gap-1.5 rounded-full bg-chip px-2 py-1 text-fg-muted text-xs">
            <span>
              {model.stats.fileCount} {model.stats.fileNoun}
            </span>
            <LineDelta added={model.stats.added} removed={model.stats.removed} />
          </div>
        ) : null}
      </div>
      {error ? <div className="mt-2 text-danger text-xs">{error}</div> : null}
      <div className="mt-2.5 grid gap-1">
        {model.actions.map((action) => (
          <WorktreeActionButton
            description={action.description}
            disabled={action.disabled}
            index={action.index}
            key={action.id}
            label={action.label}
            onClick={handlers[action.id]}
            recommended={action.recommended}
          />
        ))}
      </div>
    </div>
  );
}

function WorktreeActionButton({
  description,
  disabled,
  index,
  label,
  onClick,
  recommended,
}: {
  description: string;
  disabled?: boolean | undefined;
  index: number;
  label: string;
  onClick(): void;
  recommended?: boolean | undefined;
}) {
  return (
    <button
      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors disabled:opacity-50 ${
        recommended ? "bg-build/12 hover:bg-build/16" : "hover:bg-hover"
      }`}
      disabled={disabled}
      onClick={onClick}
      type="button"
    >
      <span
        className={`flex size-[18px] shrink-0 items-center justify-center rounded-full font-semibold text-2xs ${
          recommended ? "bg-build text-build-fg" : "border border-hairline text-fg-muted"
        }`}
      >
        {index}
      </span>
      <span className="min-w-0">
        <span className="block truncate font-medium text-sm text-fg">{label}</span>
        <span className="block truncate text-fg-muted text-xs">{description}</span>
      </span>
    </button>
  );
}

function SubagentConflictChoiceCard({
  busy,
  error,
  onAbort,
  onAskRoot,
  onResolveMyself,
  worktree,
}: {
  busy: string | undefined;
  error: string | undefined;
  onAbort(): void;
  onAskRoot(): void;
  onResolveMyself(): void;
  worktree: SubagentWorktree;
}) {
  const model = subagentConflictChoiceModel({ worktree, busy });
  return (
    <div className="mb-2 rounded-xl border border-composer-border bg-elevated px-3.5 py-3 shadow-composer-edge">
      <div className="flex min-w-0 items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-md text-fg leading-snug">
            Apply paused with merge conflicts
          </div>
          <div className="mt-1 text-fg-subtle text-xs leading-relaxed">
            Choose how to handle this worktree apply. The merge is still open in the main workspace.
          </div>
          <div className="mt-2 truncate font-mono text-2xs text-fg-faint">{model.branch}</div>
        </div>
      </div>
      {model.filesPreview !== null ? (
        <div className="mt-2 rounded-md bg-code-bg px-2.5 py-2 text-fg-muted text-xs">
          {model.filesPreview}
        </div>
      ) : null}
      {error ? <div className="mt-2 text-danger text-xs">{error}</div> : null}
      <div className="mt-3 grid gap-1">
        <button
          className="rounded-lg bg-build/12 px-2.5 py-2 text-left text-sm text-fg transition-colors hover:bg-build/16 disabled:opacity-50"
          disabled={model.disabled}
          onClick={onAskRoot}
          type="button"
        >
          {model.askRootLabel}
          <span className="mt-0.5 block text-fg-muted text-xs">
            Send the conflict context to the root agent.
          </span>
        </button>
        <button
          className="rounded-lg px-2.5 py-2 text-left text-fg-muted text-sm transition-colors hover:bg-hover hover:text-fg disabled:opacity-50"
          disabled={model.disabled}
          onClick={onAbort}
          type="button"
        >
          {model.abortLabel}
          <span className="mt-0.5 block text-fg-muted text-xs">
            Run git merge --abort and return this worktree to ready.
          </span>
        </button>
        <button
          className="rounded-lg px-2.5 py-2 text-left text-fg-muted text-sm transition-colors hover:bg-hover hover:text-fg disabled:opacity-50"
          disabled={model.disabled}
          onClick={onResolveMyself}
          type="button"
        >
          Resolve myself
          <span className="mt-0.5 block text-fg-muted text-xs">
            Close this panel without changing Git state.
          </span>
        </button>
      </div>
    </div>
  );
}

function matchesSubagentQuery(
  session: AgentSessionInfo,
  query: string,
  models: ModelInfo[],
): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  const info = lookupModel(models, session.model);
  return [
    session.subagentTask,
    session.title,
    session.model,
    info ? modelIdentityLabel(info) : undefined,
    session.status,
    session.subagentType,
    session.subagentWorktree?.integrationStatus,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
    .includes(normalized);
}

function subagentTitle(session: AgentSessionInfo): string {
  return session.subagentTask ?? session.title;
}

function subagentMeta(session: AgentSessionInfo, models: ModelInfo[]): string {
  const info = lookupModel(models, session.model);
  return [
    session.status,
    info ? modelIdentityLabel(info) : undefined,
    relativeTime(session.updatedAt),
  ]
    .filter(Boolean)
    .join(" · ");
}

function relativeTime(value: string): string {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return "";
  return formatUiRelativeTime(Date.now() - time, { maxUnit: "day" });
}

export function formatConflictResolutionPrompt(
  session: AgentSessionInfo,
  parentCwd: string | undefined,
) {
  const worktree = session.subagentWorktree;
  const conflictFiles = worktree?.conflictFiles?.length
    ? worktree.conflictFiles.join(", ")
    : "run git status to inspect unresolved files";
  const changedFiles = worktree?.changedFiles?.length
    ? worktree.changedFiles.join(", ")
    : "unknown";
  return [
    `Resolve the merge conflicts from subagent "${subagentTitle(session)}".`,
    "",
    "Context:",
    `- Main workspace: ${parentCwd ?? session.cwd}`,
    `- Subagent branch: ${worktree?.branch ?? "unknown"}`,
    `- Subagent worktree: ${worktree?.path ?? session.cwd}`,
    `- Base SHA: ${worktree?.baseSha ?? "unknown"}`,
    `- Changed files: ${changedFiles}`,
    `- Conflict files: ${conflictFiles}`,
    "",
    "The merge is already open in the main workspace. Inspect git status, conflict markers, and the relevant diffs. Preserve both intents where correct, resolve the files, run the relevant checks, and summarize what you changed. Do not commit.",
  ].join("\n");
}
