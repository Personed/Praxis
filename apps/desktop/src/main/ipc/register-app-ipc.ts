import {
  BrowserWindow,
  type BrowserWindow as BrowserWindowType,
  type IpcMainInvokeEvent,
  ipcMain,
  shell,
} from "electron";
import { MAX_AGENT_EVENT_PAGE_SIZE } from "../../shared/agent-events";
import type { ConversationSuggestion, ReaIntegrationStatus } from "../../shared/contracts";
import {
  isAgentRunSnapshotCurrent,
  listAgentEventPage,
  recordAgentEvent,
} from "../agent/agent-event-store";
import { getAgentSession } from "../agent/agent-store";
import {
  CONVERSATION_SUGGESTIONS_TIMEOUT_MS,
  generateConversationSuggestions,
} from "../agent/conversation-suggestions";
import {
  cancelProviderAuth,
  completeWithModel,
  configureProvider,
  deleteCustomProvider,
  disconnectProvider,
  getDefaultModelId,
  getModelSettings,
  getProviderAuthState,
  getProviderDetail,
  isUsableModelId,
  listModels,
  listProviderConnectionMethods,
  providerConnectionRegistryProbe,
  refreshRemoteModelCatalog,
  respondProviderAuth,
  setDefaultModel,
  setProviderModelsEnabled,
  startProviderAuth,
  testCustomProvider,
  updateModelConfig,
  upsertCustomProvider,
} from "../agent/model-service";
import {
  getProviderLimits,
  refreshProviderLimits,
  setCodexLimitsEnabled,
} from "../agent/provider-limits-service";
import { readReviewResultDetails } from "../agent/review-result-details";
import { startAgentReview } from "../agent/review-service";
import { rollbackToUserMessage } from "../agent/rollback-service";
import { getAgentRuntime } from "../agent/runtime-registry";
import { SessionBranchError, switchSessionBranch } from "../agent/session-branch";
import { createSessionBranchDeps } from "../agent/session-branch-deps";
import { deleteAgentSessionTree } from "../agent/session-lifecycle";
import { getReaSessionManager } from "../agent/tools/rea-tools";
import {
  resolveAgentTurnModel,
  resolveExplicitTurnModel,
  type TurnModelDeps,
  userTurnPromptInput,
} from "../agent/user-turn-model";
import { AGENT_PROFILE_TIMEOUT_MS, generateAgentProfile } from "../agents/agent-profile-generator";
import { deleteAgentWithSessions } from "../agents/agent-teardown";
import {
  createProfile,
  getAgent,
  listAgents,
  requireSessionWritable,
  updateAgent,
} from "../agents/agents-store";
import type { AppearanceController } from "../appearance/appearance-controller";
import { registerAutomationIpcHandlers } from "../automations/automation-ipc";
import { getAutomationService } from "../automations/automation-service-instance";
import {
  closeBrowserTab,
  createBrowserTab,
  dispatchBrowserInput,
  findInBrowserPage,
  hideBrowserTab,
  listBrowserTabs,
  navigateBrowser,
  navigateBrowserBack,
  navigateBrowserForward,
  openBrowserExternal,
  reloadBrowser,
  selectBrowserTab,
  setBrowserBounds,
  setBrowserDesignMode,
  showBrowserTab,
  stopFindInBrowserPage,
  toggleBrowserDevtools,
} from "../browser/browser-service";
import { reviewRunCaptureRegistry } from "../browser/review-capture-owner";
import { recordReviewHiddenOverlayReport } from "../browser/review-hidden-overlay-control";
import { recordRendererMeasuredBrowserBounds } from "../browser/review-hidden-view-bounds-measurement";
import { getComposioService } from "../composio/composio-service-instance";
import { resolveContext } from "../context/context-service";
import { resolveQuestionRequest } from "../interaction/question-broker";
import {
  applyMcpServerUpsert,
  approveMcpServer,
  listMcpServers,
  syncWorkspaceMcp,
} from "../mcp/mcp-service";
import { resolvePermissionRequest } from "../permissions/permission-broker";
import { onManagedProcessChange } from "../process/managed-process-bus";
import { killManagedProcess, listManagedProcesses } from "../process/managed-process-facade";
import {
  createTerminal,
  killTerminal,
  listTerminals,
  removeTerminal,
  resizeTerminal,
  writeTerminal,
} from "../terminal/terminal-service";
import { getUpdateService } from "../updater/update-service";
import { deleteProjectChats, removeProject } from "../workspace/workspace-service";
import { getWorkspace } from "../workspace/workspace-store";
import { registerAgentsIpcHandlers } from "./agents-ipc";
import { registerAppearanceIpcHandlers } from "./appearance-ipc";
import { IPC_CHANNELS } from "./channels";
import { registerComposioIpcHandlers } from "./composio-ipc";
import { toGroupIpcError } from "./group-ipc";
import { registerPlanBuildIpcHandlers } from "./plan-build-ipc";
import { registerWorkspaceSelectIpcHandler } from "./project-memory-ipc";
import { registerProviderLimitsIpcHandlers } from "./provider-limits-ipc";
import {
  agentCreateSchema,
  agentCycleModelSchema,
  agentPromptSchema,
  agentQueueRemoveSchema,
  agentReviewResultDetailsSchema,
  agentRollbackSchema,
  agentSetBranchSchema,
  agentSetModelSchema,
  agentSuggestFollowupsSchema,
  browserBoundsSchema,
  browserCreateTabSchema,
  browserDesignModeSchema,
  browserFindSchema,
  browserFindStopSchema,
  browserHideSchema,
  browserInputSchema,
  browserNavigateSchema,
  browserShowSchema,
  browserTabSchema,
  browserWorkspaceSchema,
  configureProviderSchema,
  contextResolveSchema,
  cwdSchema,
  mcpApproveSchema,
  mcpConfigFilesSchema,
  mcpUpsertSchema,
  parseIpcInput,
  permissionDecideSchema,
  processKillSchema,
  processListSchema,
  providerAuthOperationSchema,
  providerAuthResponseSchema,
  providerAuthStartSchema,
  questionRespondSchema,
  reaGetStatusSchema,
  reaIntegrationStatusSchema,
  reaRetrySchema,
  reaSetEnabledSchema,
  reviewHiddenOverlayReportSchema,
  reviewStartSchema,
  sessionIdSchema,
  sessionMoveSchema,
  setProviderModelsEnabledSchema,
  terminalCreateSchema,
  terminalResizeSchema,
  terminalWriteSchema,
  testCustomProviderSchema,
  updateModelConfigSchema,
  upsertCustomProviderSchema,
  workspaceIdSchema,
} from "./schemas";
import { registerToolFilterIpcHandlers, type ToolFilterIpcController } from "./tool-filter-ipc";
import { assertTrustedSender } from "./trusted-sender";
import { registerUpdateIpcHandlers } from "./update-ipc";
import { clearSelectedWorkspace, getSelectedWorkspace } from "./workspace-selection";

function getSenderWindow(event: IpcMainInvokeEvent): BrowserWindowType {
  const window = BrowserWindow.fromWebContents(event.sender);

  if (!window) {
    throw new Error("Unable to resolve sender window.");
  }

  return window;
}

// SEC-05 closure path: a renderer-supplied terminal id alone proves nothing.
// The sender's workspace binding is main-owned (workspace-selection is keyed
// by the sender object, never by renderer input), so a window may only
// terminate or remove terminals whose workspace matches its own binding.
// Unknown ids fall through to the service unchanged, preserving existing
// behavior for terminals that no longer exist; a sender without a workspace
// binding fails closed.
export function assertTerminalInSenderWorkspace(
  sender: object | undefined,
  terminalId: string,
  channel: string,
): void {
  const terminal = listTerminals().find((candidate) => candidate.id === terminalId);
  if (!terminal) return;
  const senderWorkspace = sender ? getSelectedWorkspace(sender) : undefined;
  if (!senderWorkspace || terminal.workspaceId !== senderWorkspace) {
    throw new Error(
      `Terminal ${terminalId} belongs to another workspace; ${channel} from this window is not allowed.`,
    );
  }
}

export function registerAppIpc({
  appearance,
  toolFilter,
  reaIntegration,
}: {
  appearance?: Pick<AppearanceController, "getState" | "set">;
  toolFilter?: ToolFilterIpcController;
  reaIntegration?: {
    getStatus: () => ReaIntegrationStatus;
    setEnabled: (enabled: boolean) => Promise<ReaIntegrationStatus>;
    retry: () => ReaIntegrationStatus;
  };
} = {}): void {
  const rea = reaIntegration ?? {
    getStatus: () => getReaSessionManager().getIntegrationStatus(),
    setEnabled: (enabled: boolean) => getReaSessionManager().setEnabled(enabled),
    retry: () => getReaSessionManager().retry(),
  };
  if (appearance) registerAppearanceIpcHandlers(ipcMain, assertTrustedSender, appearance);
  if (toolFilter) registerToolFilterIpcHandlers(ipcMain, assertTrustedSender, toolFilter);
  registerAutomationIpcHandlers({
    ipcMain,
    assertTrustedSender,
    resolveWorkspace: getWorkspace,
    service: getAutomationService,
  });

  // Validate explicit 1:1 choices here. Agent App-default selection is sent as `null` so
  // the runtime can bypass stale hot/PI branch models; unlinked legacy rows stay unset to restore.
  const turnModelDeps: TurnModelDeps = {
    defaultModelId: () => getDefaultModelId(),
    isUsable: (modelId) => isUsableModelId(modelId),
  };
  const conversationSuggestionAttempts = new Map<string, Promise<ConversationSuggestion[]>>();
  ipcMain.handle(IPC_CHANNELS.workspaceDeleteChats, async (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(workspaceIdSchema, input, IPC_CHANNELS.workspaceDeleteChats);
    return await deleteProjectChats(parsed.id);
  });

  ipcMain.handle(IPC_CHANNELS.workspaceRemove, async (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(workspaceIdSchema, input, IPC_CHANNELS.workspaceRemove);
    const workspaces = await removeProject(parsed.id);
    clearSelectedWorkspace(parsed.id);
    return workspaces;
  });

  ipcMain.handle(IPC_CHANNELS.agentCreate, async (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(agentCreateSchema, input, IPC_CHANNELS.agentCreate);
    return await getAgentRuntime().create(getSenderWindow(event), {
      workspaceId: parsed.workspaceId,
      cwd: parsed.cwd,
      title: parsed.title,
      ...(parsed.model !== undefined ? { model: parsed.model } : {}),
      ...(parsed.thinkingVariant !== undefined ? { thinkingVariant: parsed.thinkingVariant } : {}),
    });
  });

  ipcMain.handle(IPC_CHANNELS.agentReviewResultDetails, (event, input) => {
    assertTrustedSender(event);
    const { cursor, ...scope } = parseIpcInput(
      agentReviewResultDetailsSchema,
      input,
      IPC_CHANNELS.agentReviewResultDetails,
    );
    return readReviewResultDetails({ ...scope, ...(cursor ? { cursor } : {}) });
  });

  ipcMain.handle(IPC_CHANNELS.agentEnsure, async (event, sessionId: string) => {
    assertTrustedSender(event);
    const parsedSessionId = parseIpcInput(sessionIdSchema, sessionId, IPC_CHANNELS.agentEnsure);
    const session = getAgentSession(parsedSessionId);
    const agentModelId = session?.agentId ? getAgent(session.agentId)?.modelId : undefined;
    const requestedModelId = session
      ? resolveAgentTurnModel(
          agentModelId,
          session.model,
          session.agentId !== undefined,
          turnModelDeps,
        )
      : undefined;
    return await getAgentRuntime().ensure(
      getSenderWindow(event),
      parsedSessionId,
      requestedModelId,
    );
  });

  ipcMain.handle(IPC_CHANNELS.agentReleaseRuntime, async (event, sessionId: string) => {
    assertTrustedSender(event);
    await getAgentRuntime().releaseRuntime(
      parseIpcInput(sessionIdSchema, sessionId, IPC_CHANNELS.agentReleaseRuntime),
    );
  });

  ipcMain.handle(IPC_CHANNELS.agentConversationActive, (event, conversationId) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(
      sessionIdSchema,
      conversationId,
      IPC_CHANNELS.agentConversationActive,
    );
    reviewRunCaptureRegistry.recordActiveConversationSwitch(parsed);
  });

  ipcMain.handle(IPC_CHANNELS.reviewHiddenOverlayReport, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(
      reviewHiddenOverlayReportSchema,
      input,
      IPC_CHANNELS.reviewHiddenOverlayReport,
    );
    recordReviewHiddenOverlayReport(parsed);
  });

  ipcMain.handle(IPC_CHANNELS.agentSuggestFollowups, async (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(
      agentSuggestFollowupsSchema,
      input,
      IPC_CHANNELS.agentSuggestFollowups,
    );
    const session = getAgentSession(parsed.sessionId);
    if (!session) {
      throw new Error(`Unknown agent session: ${parsed.sessionId}`);
    }
    if (!isAgentRunSnapshotCurrent(parsed.sessionId, parsed.runId, parsed.snapshotCursor)) {
      return [];
    }
    const agentModelId = session.agentId ? getAgent(session.agentId)?.modelId : undefined;
    let modelId: string | null | undefined;
    try {
      modelId =
        resolveAgentTurnModel(
          agentModelId,
          session.model,
          session.agentId !== undefined,
          turnModelDeps,
        ) || getDefaultModelId();
    } catch {
      return [];
    }
    if (!modelId) return [];
    const attemptKey = `${parsed.sessionId}:${parsed.runId}:${modelId}`;
    const existingAttempt = conversationSuggestionAttempts.get(attemptKey);
    if (existingAttempt) return await existingAttempt;
    const attempt = (async () => {
      const page = listAgentEventPage(parsed.sessionId, {
        direction: "backward",
        snapshotCursor: parsed.snapshotCursor,
        limit: MAX_AGENT_EVENT_PAGE_SIZE,
      });
      if (!isAgentRunSnapshotCurrent(parsed.sessionId, parsed.runId, parsed.snapshotCursor)) {
        return [];
      }
      const suggestions = await generateConversationSuggestions({
        modelId,
        events: page.events,
        complete: (request) =>
          completeWithModel({
            ...request,
            timeoutMs: CONVERSATION_SUGGESTIONS_TIMEOUT_MS,
          }),
      });
      if (!isAgentRunSnapshotCurrent(parsed.sessionId, parsed.runId, parsed.snapshotCursor)) {
        return [];
      }
      return suggestions;
    })();
    conversationSuggestionAttempts.delete(attemptKey);
    conversationSuggestionAttempts.set(attemptKey, attempt);
    while (conversationSuggestionAttempts.size > 100) {
      const oldest = conversationSuggestionAttempts.keys().next().value;
      if (oldest === undefined) break;
      conversationSuggestionAttempts.delete(oldest);
    }
    return await attempt;
  });

  ipcMain.handle(IPC_CHANNELS.agentPrompt, async (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(agentPromptSchema, input, IPC_CHANNELS.agentPrompt);
    // Migrated history (read_only) refuses new turns.
    try {
      requireSessionWritable(parsed.sessionId);
    } catch (error) {
      throw toGroupIpcError(error);
    }
    // The linked agent's choice is authoritative for its chat. Never trust renderer model/thinking;
    // an unavailable explicit model is rejected here. Unlinked legacy rows remain unset so the
    // runtime can restore their PI branch; a linked agent without a model explicitly uses default.
    const session = getAgentSession(parsed.sessionId);
    const agentModelId = session?.agentId ? getAgent(session.agentId)?.modelId : undefined;
    const turnModelId = resolveAgentTurnModel(
      agentModelId,
      session?.model,
      session?.agentId !== undefined,
      turnModelDeps,
    );
    await getAgentRuntime().prompt(
      getSenderWindow(event),
      userTurnPromptInput(parsed, turnModelId),
    );
  });

  // L2: branch is session state. Name only from the renderer; cwd from the session record.
  const sessionBranchDeps = (event: IpcMainInvokeEvent) =>
    createSessionBranchDeps({
      emit: (agentEvent) => {
        const eventCursor = recordAgentEvent(agentEvent);
        getSenderWindow(event).webContents.send(IPC_CHANNELS.agentEvent, {
          ...agentEvent,
          eventCursor,
        });
      },
      isStreaming: (sessionId) => getAgentRuntime().isSessionStreaming(sessionId),
    });
  const branchIpcError = (error: unknown): Error =>
    error instanceof SessionBranchError ? new Error(error.message) : (error as Error);

  // Rust owns `agent:branch-state`; only the runtime's in-memory streaming flag is read here.
  ipcMain.handle(IPC_CHANNELS.agentSessionStreaming, (event, sessionId: unknown) => {
    assertTrustedSender(event);
    return typeof sessionId === "string" && getAgentRuntime().isSessionStreaming(sessionId);
  });

  ipcMain.handle(IPC_CHANNELS.agentSetBranch, async (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(agentSetBranchSchema, input, IPC_CHANNELS.agentSetBranch);
    try {
      requireSessionWritable(parsed.sessionId);
    } catch (error) {
      throw toGroupIpcError(error);
    }
    try {
      return await switchSessionBranch(sessionBranchDeps(event), parsed.sessionId, parsed.branch);
    } catch (error) {
      throw branchIpcError(error);
    }
  });

  registerPlanBuildIpcHandlers(ipcMain);

  ipcMain.handle(IPC_CHANNELS.agentCompact, async (event, sessionId: string) => {
    assertTrustedSender(event);
    const parsedId = parseIpcInput(sessionIdSchema, sessionId, IPC_CHANNELS.agentCompact);
    requireSessionWritable(parsedId);
    await getAgentRuntime().compact(getSenderWindow(event), parsedId);
  });

  ipcMain.handle(IPC_CHANNELS.agentAbort, async (event, sessionId: string) => {
    assertTrustedSender(event);
    return getAgentRuntime().abort(
      parseIpcInput(sessionIdSchema, sessionId, IPC_CHANNELS.agentAbort),
      getSenderWindow(event),
    );
  });

  ipcMain.handle(IPC_CHANNELS.agentQueueList, async (event, sessionId: string) => {
    assertTrustedSender(event);
    return getAgentRuntime().listQueuedPrompts(
      parseIpcInput(sessionIdSchema, sessionId, IPC_CHANNELS.agentQueueList),
    );
  });

  ipcMain.handle(IPC_CHANNELS.agentQueueRemove, async (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(agentQueueRemoveSchema, input, IPC_CHANNELS.agentQueueRemove);
    requireSessionWritable(parsed.sessionId);
    return getAgentRuntime().removeQueuedPrompt(parsed.sessionId, parsed.id);
  });

  // Cursor-style "edit & resend": rewind conversation + workspace files to
  // just before a user message. The renderer refetches events afterwards and
  // re-prompts with the edited text, so no event is emitted here.
  ipcMain.handle(IPC_CHANNELS.agentRollback, async (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(agentRollbackSchema, input, IPC_CHANNELS.agentRollback);
    requireSessionWritable(parsed.sessionId);
    return await rollbackToUserMessage(getAgentRuntime(), parsed);
  });

  ipcMain.handle(IPC_CHANNELS.agentMove, async (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(sessionMoveSchema, input, IPC_CHANNELS.agentMove);
    const window = getSenderWindow(event);
    return await getAgentRuntime().moveSession(window, parsed);
  });

  ipcMain.handle(IPC_CHANNELS.agentDelete, async (event, sessionId: string) => {
    assertTrustedSender(event);
    const id = parseIpcInput(sessionIdSchema, sessionId, IPC_CHANNELS.agentDelete);
    await deleteAgentSessionTree(id);
  });

  ipcMain.handle(IPC_CHANNELS.agentSetModel, async (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(agentSetModelSchema, input, IPC_CHANNELS.agentSetModel);
    return await getAgentRuntime().setModel(
      getSenderWindow(event),
      parsed.sessionId,
      parsed.model,
      parsed.thinkingVariant ?? parsed.thinkingLevel,
    );
  });

  ipcMain.handle(IPC_CHANNELS.agentCycleModel, async (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(agentCycleModelSchema, input, IPC_CHANNELS.agentCycleModel);
    return await getAgentRuntime().cycleModel(
      getSenderWindow(event),
      parsed.sessionId,
      parsed.direction,
    );
  });

  ipcMain.handle(IPC_CHANNELS.terminalCreate, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(terminalCreateSchema, input, IPC_CHANNELS.terminalCreate);
    // SEC-05 write path: creation is the origin of every later terminal
    // operation, so the target workspace must be the sender window's own
    // main-owned selection — never renderer input. A sender without a
    // workspace binding fails closed.
    const senderWorkspace = event.sender ? getSelectedWorkspace(event.sender) : undefined;
    if (!senderWorkspace || parsed.workspaceId !== senderWorkspace) {
      throw new Error(
        `Terminal creation targets workspace ${parsed.workspaceId}, which is not this window's selected workspace; ${IPC_CHANNELS.terminalCreate} is not allowed.`,
      );
    }
    return createTerminal(getSenderWindow(event), {
      workspaceId: parsed.workspaceId,
      ...(parsed.cwd !== undefined ? { cwd: parsed.cwd } : {}),
      ...(parsed.cols !== undefined ? { cols: parsed.cols } : {}),
      ...(parsed.rows !== undefined ? { rows: parsed.rows } : {}),
    });
  });

  ipcMain.handle(IPC_CHANNELS.terminalWrite, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(terminalWriteSchema, input, IPC_CHANNELS.terminalWrite);
    assertTerminalInSenderWorkspace(event.sender, parsed.terminalId, IPC_CHANNELS.terminalWrite);
    writeTerminal(parsed.terminalId, parsed.data);
  });

  ipcMain.handle(IPC_CHANNELS.terminalResize, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(terminalResizeSchema, input, IPC_CHANNELS.terminalResize);
    assertTerminalInSenderWorkspace(event.sender, parsed.terminalId, IPC_CHANNELS.terminalResize);
    resizeTerminal(parsed.terminalId, parsed.cols, parsed.rows);
  });

  ipcMain.handle(IPC_CHANNELS.terminalKill, (event, terminalId: string) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(sessionIdSchema, terminalId, IPC_CHANNELS.terminalKill);
    assertTerminalInSenderWorkspace(event.sender, parsed, IPC_CHANNELS.terminalKill);
    killTerminal(parsed);
  });

  ipcMain.handle(IPC_CHANNELS.terminalRemove, (event, terminalId: string) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(sessionIdSchema, terminalId, IPC_CHANNELS.terminalRemove);
    assertTerminalInSenderWorkspace(event.sender, parsed, IPC_CHANNELS.terminalRemove);
    removeTerminal(parsed);
  });

  ipcMain.handle(IPC_CHANNELS.terminalList, (event) => {
    assertTrustedSender(event);
    // SEC-05 read path: terminal metadata is workspace-scoped. The sender's
    // binding is main-owned (never renderer input); terminals from other
    // workspaces are omitted entirely, and a sender without a workspace
    // binding sees nothing.
    const senderWorkspace = event.sender ? getSelectedWorkspace(event.sender) : undefined;
    if (!senderWorkspace) return [];
    return listTerminals().filter((terminal) => terminal.workspaceId === senderWorkspace);
  });

  ipcMain.handle(IPC_CHANNELS.processList, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(processListSchema, input, IPC_CHANNELS.processList);
    return listManagedProcesses({
      ...(parsed.workspaceId !== undefined ? { workspaceId: parsed.workspaceId } : {}),
      ...(parsed.sessionId !== undefined ? { sessionId: parsed.sessionId } : {}),
      ...(parsed.origin !== undefined ? { origin: parsed.origin } : {}),
    });
  });

  ipcMain.handle(IPC_CHANNELS.processKill, async (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(processKillSchema, input, IPC_CHANNELS.processKill);
    return killManagedProcess(parsed.id);
  });

  // Observer fan-out: when any registry reports a process created/exited/killed,
  // push a coarse no-payload signal to every window. The renderer re-reads the
  // session-scoped snapshot, so a single signal drives both the composer bar and
  // the terminal panel without per-window bookkeeping here.
  onManagedProcessChange(() => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(IPC_CHANNELS.processChanged);
      }
    }
  });

  ipcMain.handle(IPC_CHANNELS.browserListTabs, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(browserWorkspaceSchema, input, IPC_CHANNELS.browserListTabs);
    return listBrowserTabs(parsed.workspaceId);
  });

  ipcMain.handle(IPC_CHANNELS.browserCreateTab, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(browserCreateTabSchema, input, IPC_CHANNELS.browserCreateTab);
    return createBrowserTab(getSenderWindow(event), {
      workspaceId: parsed.workspaceId,
      ...(parsed.url !== undefined ? { url: parsed.url } : {}),
      select: true,
    });
  });

  ipcMain.handle(IPC_CHANNELS.browserSelectTab, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(browserTabSchema, input, IPC_CHANNELS.browserSelectTab);
    return selectBrowserTab(getSenderWindow(event), parsed.tabId);
  });

  ipcMain.handle(IPC_CHANNELS.browserCloseTab, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(browserTabSchema, input, IPC_CHANNELS.browserCloseTab);
    closeBrowserTab(parsed.tabId);
  });

  ipcMain.handle(IPC_CHANNELS.browserNavigate, async (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(browserNavigateSchema, input, IPC_CHANNELS.browserNavigate);
    return await navigateBrowser({
      window: getSenderWindow(event),
      ...(parsed.workspaceId !== undefined ? { workspaceId: parsed.workspaceId } : {}),
      ...(parsed.tabId !== undefined ? { tabId: parsed.tabId } : {}),
      url: parsed.url,
      ...(parsed.newTab !== undefined ? { newTab: parsed.newTab } : {}),
    });
  });

  ipcMain.handle(IPC_CHANNELS.browserBack, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(browserTabSchema, input, IPC_CHANNELS.browserBack);
    return navigateBrowserBack({ tabId: parsed.tabId });
  });

  ipcMain.handle(IPC_CHANNELS.browserForward, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(browserTabSchema, input, IPC_CHANNELS.browserForward);
    return navigateBrowserForward({ tabId: parsed.tabId });
  });

  ipcMain.handle(IPC_CHANNELS.browserReload, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(browserTabSchema, input, IPC_CHANNELS.browserReload);
    return reloadBrowser({ tabId: parsed.tabId });
  });

  // Renderer rectangles arrive in the renderer's CSS pixels. When the chrome
  // UI is zoomed (Ctrl +/- persists per-origin in Electron), CSS px no longer
  // equal window DIPs — un-scaled bounds shifted the WebContentsView (the
  // "black band beside the page" bug), with the offset growing with x/y.
  const scaleBoundsToWindow = (
    event: IpcMainInvokeEvent,
    bounds: { x: number; y: number; width: number; height: number },
  ) => {
    const zoom = event.sender.getZoomFactor();
    if (zoom === 1) {
      return bounds;
    }
    return {
      x: bounds.x * zoom,
      y: bounds.y * zoom,
      width: bounds.width * zoom,
      height: bounds.height * zoom,
    };
  };

  ipcMain.handle(IPC_CHANNELS.browserSetBounds, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(browserBoundsSchema, input, IPC_CHANNELS.browserSetBounds);
    const scaled = scaleBoundsToWindow(event, parsed.bounds);
    recordRendererMeasuredBrowserBounds(parsed.tabId, scaled);
    setBrowserBounds(parsed.tabId, scaled);
  });

  ipcMain.handle(IPC_CHANNELS.browserShow, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(browserShowSchema, input, IPC_CHANNELS.browserShow);
    const scaled = scaleBoundsToWindow(event, parsed.bounds);
    recordRendererMeasuredBrowserBounds(parsed.tabId, scaled);
    showBrowserTab(
      getSenderWindow(event),
      parsed.tabId,
      scaled,
      parsed.overlayRemoved ? { overlayRemoved: true } : {},
    );
  });

  ipcMain.handle(IPC_CHANNELS.browserHide, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(browserHideSchema, input, IPC_CHANNELS.browserHide);
    hideBrowserTab(parsed.tabId, parsed.hiddenState ? { hiddenState: parsed.hiddenState } : {});
  });

  ipcMain.handle(IPC_CHANNELS.browserInput, async (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(browserInputSchema, input, IPC_CHANNELS.browserInput);
    await dispatchBrowserInput(parsed.tabId, parsed.event);
  });

  ipcMain.handle(IPC_CHANNELS.browserToggleDevtools, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(browserTabSchema, input, IPC_CHANNELS.browserToggleDevtools);
    return toggleBrowserDevtools(parsed.tabId);
  });

  ipcMain.handle(IPC_CHANNELS.browserOpenExternal, async (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(browserTabSchema, input, IPC_CHANNELS.browserOpenExternal);
    await openBrowserExternal(parsed.tabId);
  });

  ipcMain.handle(IPC_CHANNELS.browserDesignMode, async (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(browserDesignModeSchema, input, IPC_CHANNELS.browserDesignMode);
    return await setBrowserDesignMode(
      parsed.tabId,
      parsed.enabled,
      parsed.theme ? parsed.theme : undefined,
    );
  });

  ipcMain.handle(IPC_CHANNELS.browserFind, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(browserFindSchema, input, IPC_CHANNELS.browserFind);
    findInBrowserPage(parsed.tabId, parsed.query, {
      ...(parsed.forward !== undefined ? { forward: parsed.forward } : {}),
      ...(parsed.findNext !== undefined ? { findNext: parsed.findNext } : {}),
      ...(parsed.matchCase !== undefined ? { matchCase: parsed.matchCase } : {}),
    });
  });

  ipcMain.handle(IPC_CHANNELS.browserFindStop, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(browserFindStopSchema, input, IPC_CHANNELS.browserFindStop);
    stopFindInBrowserPage(parsed.tabId, parsed.action ?? "clearSelection");
  });

  ipcMain.handle(IPC_CHANNELS.permissionDecide, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(permissionDecideSchema, input, IPC_CHANNELS.permissionDecide);
    const resolved = resolvePermissionRequest(parsed.requestId, parsed.decision);
    if (!resolved) {
      throw new Error("Permission request is no longer active.");
    }
    return resolved;
  });

  ipcMain.handle(IPC_CHANNELS.questionsRespond, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(questionRespondSchema, input, IPC_CHANNELS.questionsRespond);
    return (
      resolveQuestionRequest(
        parsed.requestId,
        parsed.answers.map((answer) => ({
          questionId: answer.questionId,
          selected: answer.selected,
          ...(answer.custom !== undefined ? { custom: answer.custom } : {}),
        })),
        parsed.skipped,
      ) ?? null
    );
  });

  ipcMain.handle(IPC_CHANNELS.contextResolve, async (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(contextResolveSchema, input, IPC_CHANNELS.contextResolve);
    return await resolveContext(parsed.cwd, parsed.items);
  });

  ipcMain.handle(IPC_CHANNELS.reviewStart, async (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(reviewStartSchema, input, IPC_CHANNELS.reviewStart);
    if (
      parsed.rev003ProbePreparationTimeoutMs !== undefined &&
      process.env.MODUS_REV003_CONSUMER_PROBE !== "1"
    ) {
      throw new Error(
        "REV-003 probe preparation timeout control is unavailable outside probe mode",
      );
    }
    const session = parsed.sessionId ? getAgentSession(parsed.sessionId) : undefined;
    if (parsed.sessionId) {
      const startedEvent = {
        type: "review.started",
        sessionId: parsed.sessionId,
        reviewId: "pending",
      } as const;
      recordAgentEvent(startedEvent);
      getSenderWindow(event).webContents.send(IPC_CHANNELS.agentEvent, startedEvent);
    }
    try {
      const agentModelId = session?.agentId ? getAgent(session.agentId)?.modelId : undefined;
      let reviewModelId = session
        ? resolveAgentTurnModel(
            agentModelId,
            session.model,
            session.agentId !== undefined,
            turnModelDeps,
          )
        : undefined;
      if (session && reviewModelId === undefined) {
        const restored = await getAgentRuntime().ensure(getSenderWindow(event), session.id);
        reviewModelId = resolveExplicitTurnModel(restored.model, turnModelDeps);
      }
      const review = await startAgentReview({
        cwd: parsed.cwd,
        ...(parsed.sessionId !== undefined ? { sessionId: parsed.sessionId } : {}),
        ...(parsed.workspaceId !== undefined ? { workspaceId: parsed.workspaceId } : {}),
        ...(parsed.depth !== undefined ? { depth: parsed.depth } : {}),
        ...(parsed.rev003ProbePreparationTimeoutMs !== undefined
          ? { rev003ProbePreparationTimeoutMs: parsed.rev003ProbePreparationTimeoutMs }
          : {}),
        ...(reviewModelId !== undefined ? { modelId: reviewModelId } : {}),
      });
      if (parsed.sessionId) {
        const completedEvent = {
          type: "review.completed",
          sessionId: parsed.sessionId,
          review,
        } as const;
        recordAgentEvent(completedEvent);
        getSenderWindow(event).webContents.send(IPC_CHANNELS.agentEvent, completedEvent);
      }
      return review;
    } catch (error) {
      if (parsed.sessionId) {
        const failedEvent = {
          type: "review.failed",
          sessionId: parsed.sessionId,
          reviewId: "pending",
          message: error instanceof Error ? error.message : String(error),
        } as const;
        recordAgentEvent(failedEvent);
        getSenderWindow(event).webContents.send(IPC_CHANNELS.agentEvent, failedEvent);
      }
      throw error;
    }
  });

  ipcMain.handle(IPC_CHANNELS.mcpList, (event) => {
    assertTrustedSender(event);
    return listMcpServers();
  });

  // mcp:sync / mcp:approve run in Rust, which reads mcp.json under its lock first.
  ipcMain.handle(IPC_CHANNELS.mcpReconcile, async (event, cwd, files) => {
    assertTrustedSender(event);
    const target = parseIpcInput(cwdSchema, cwd, IPC_CHANNELS.mcpSync);
    const configFiles = parseIpcInput(mcpConfigFilesSchema, files, IPC_CHANNELS.mcpReconcile);
    return await syncWorkspaceMcp(target, configFiles);
  });

  ipcMain.handle(IPC_CHANNELS.mcpApproveReconcile, async (event, input, files) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(mcpApproveSchema, input, IPC_CHANNELS.mcpApprove);
    const configFiles = parseIpcInput(
      mcpConfigFilesSchema,
      files,
      IPC_CHANNELS.mcpApproveReconcile,
    );
    return await approveMcpServer(parsed.cwd, parsed.name, parsed.expectedFingerprint, configFiles);
  });

  ipcMain.handle(IPC_CHANNELS.mcpUpsertApplied, async (event, input, source, files) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(mcpUpsertSchema, input, IPC_CHANNELS.mcpUpsertApplied);
    const target = parseIpcInput(cwdSchema, source, IPC_CHANNELS.mcpUpsertApplied);
    const configFiles = parseIpcInput(mcpConfigFilesSchema, files, IPC_CHANNELS.mcpUpsertApplied);
    const { cwd, ...server } = parsed;
    return await applyMcpServerUpsert(cwd, server, target, configFiles);
  });

  ipcMain.handle(IPC_CHANNELS.reaGetStatus, (event, input) => {
    assertTrustedSender(event);
    parseIpcInput(reaGetStatusSchema, input, IPC_CHANNELS.reaGetStatus);
    return reaIntegrationStatusSchema.parse(rea.getStatus());
  });

  ipcMain.handle(IPC_CHANNELS.reaSetEnabled, async (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(reaSetEnabledSchema, input, IPC_CHANNELS.reaSetEnabled);
    let status: ReaIntegrationStatus;
    try {
      status = await rea.setEnabled(parsed.enabled);
    } catch {
      throw new Error("Unable to save REA settings.");
    }
    return reaIntegrationStatusSchema.parse(status);
  });

  ipcMain.handle(IPC_CHANNELS.reaRetry, (event, input) => {
    assertTrustedSender(event);
    parseIpcInput(reaRetrySchema, input, IPC_CHANNELS.reaRetry);
    return reaIntegrationStatusSchema.parse(rea.retry());
  });

  ipcMain.handle(IPC_CHANNELS.modelList, (event) => {
    assertTrustedSender(event);
    return listModels();
  });

  registerProviderLimitsIpcHandlers(ipcMain, assertTrustedSender, {
    getProviderLimits,
    refreshProviderLimits,
    setCodexLimitsEnabled,
  });

  registerUpdateIpcHandlers(ipcMain, assertTrustedSender, getUpdateService());

  // Deleting an agent takes its 1:1 chats with it: the store transaction
  // detaches them, then each tree is torn down (subagents, runtime, checkpoints) after the
  // commit, before the IPC answers (agents/agent-teardown).
  // The agent model rule: a model of a configured provider (listModels).
  // B4b: a locked (not in plan) Modus model is listed for the picker but is not usable.
  const isModelAvailable = (modelId: string) => listModels().some((model) => model.id === modelId);
  registerAgentsIpcHandlers(ipcMain, assertTrustedSender, {
    listAgents,
    createProfile,
    getAgent,
    isModelAvailable,
    updateAgent,
    deleteAgent: (agentId) => deleteAgentWithSessions(agentId),
    generateAgentProfile: (input) =>
      generateAgentProfile(
        {
          modelId: input.modelId,
          name: input.name,
          description: input.description,
          otherRoles: [...(input.roles ?? [])],
        },
        (request) => completeWithModel({ ...request, timeoutMs: AGENT_PROFILE_TIMEOUT_MS }),
      ),
  });
  registerComposioIpcHandlers(ipcMain, assertTrustedSender, getComposioService);
  registerWorkspaceSelectIpcHandler(ipcMain, assertTrustedSender);

  ipcMain.handle(IPC_CHANNELS.modelSetDefault, (event, model: string) => {
    assertTrustedSender(event);
    setDefaultModel(parseIpcInput(sessionIdSchema, model, IPC_CHANNELS.modelSetDefault));
  });

  ipcMain.handle(IPC_CHANNELS.modelSettings, (event) => {
    assertTrustedSender(event);
    return getModelSettings();
  });

  ipcMain.handle(IPC_CHANNELS.modelRefreshCatalog, (event) => {
    assertTrustedSender(event);
    return refreshRemoteModelCatalog();
  });

  ipcMain.handle(IPC_CHANNELS.modelProviderDetail, (event, provider: string) => {
    assertTrustedSender(event);
    return getProviderDetail(
      parseIpcInput(sessionIdSchema, provider, IPC_CHANNELS.modelProviderDetail),
    );
  });

  ipcMain.handle(IPC_CHANNELS.modelProviderConnectionProbe, (event, provider: string) => {
    assertTrustedSender(event);
    return providerConnectionRegistryProbe(
      parseIpcInput(sessionIdSchema, provider, IPC_CHANNELS.modelProviderConnectionProbe),
    );
  });

  ipcMain.handle(IPC_CHANNELS.modelProviderConnectionMethods, (event, provider: string) => {
    assertTrustedSender(event);
    return listProviderConnectionMethods(
      parseIpcInput(sessionIdSchema, provider, IPC_CHANNELS.modelProviderConnectionMethods),
    );
  });

  ipcMain.handle(IPC_CHANNELS.modelProviderAuthStart, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(
      providerAuthStartSchema,
      input,
      IPC_CHANNELS.modelProviderAuthStart,
    );
    return startProviderAuth(parsed.provider, (url) => shell.openExternal(url), {
      ...(parsed.riskAcknowledged === true ? { riskAcknowledged: true } : {}),
    });
  });

  ipcMain.handle(IPC_CHANNELS.modelProviderAuthState, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(
      providerAuthOperationSchema,
      input,
      IPC_CHANNELS.modelProviderAuthState,
    );
    return getProviderAuthState(parsed.operationId);
  });

  ipcMain.handle(IPC_CHANNELS.modelProviderAuthRespond, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(
      providerAuthResponseSchema,
      input,
      IPC_CHANNELS.modelProviderAuthRespond,
    );
    respondProviderAuth(parsed.operationId, parsed.value);
  });

  ipcMain.handle(IPC_CHANNELS.modelProviderAuthCancel, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(
      providerAuthOperationSchema,
      input,
      IPC_CHANNELS.modelProviderAuthCancel,
    );
    cancelProviderAuth(parsed.operationId);
  });

  ipcMain.handle(IPC_CHANNELS.modelDisconnectProvider, async (event, provider: string) => {
    assertTrustedSender(event);
    await disconnectProvider(
      parseIpcInput(sessionIdSchema, provider, IPC_CHANNELS.modelDisconnectProvider),
    );
  });

  ipcMain.handle(IPC_CHANNELS.modelDeleteCustomProvider, (event, provider: string) => {
    assertTrustedSender(event);
    deleteCustomProvider(
      parseIpcInput(sessionIdSchema, provider, IPC_CHANNELS.modelDeleteCustomProvider),
    );
  });

  ipcMain.handle(IPC_CHANNELS.modelConfigureProvider, async (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(
      configureProviderSchema,
      input,
      IPC_CHANNELS.modelConfigureProvider,
    );
    return await configureProvider(parsed);
  });

  ipcMain.handle(IPC_CHANNELS.modelUpsertCustomProvider, async (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(
      upsertCustomProviderSchema,
      input,
      IPC_CHANNELS.modelUpsertCustomProvider,
    );
    return await upsertCustomProvider(parsed);
  });

  ipcMain.handle(IPC_CHANNELS.modelTestCustomProvider, async (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(
      testCustomProviderSchema,
      input,
      IPC_CHANNELS.modelTestCustomProvider,
    );
    return await testCustomProvider(parsed);
  });

  ipcMain.handle(IPC_CHANNELS.modelUpdateConfig, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(updateModelConfigSchema, input, IPC_CHANNELS.modelUpdateConfig);
    return updateModelConfig(parsed);
  });

  ipcMain.handle(IPC_CHANNELS.modelSetProviderModelsEnabled, (event, input) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(
      setProviderModelsEnabledSchema,
      input,
      IPC_CHANNELS.modelSetProviderModelsEnabled,
    );
    return setProviderModelsEnabled(parsed.provider, parsed.enabled);
  });
}
