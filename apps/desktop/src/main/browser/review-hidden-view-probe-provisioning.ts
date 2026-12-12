import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

import type { BrowserWindow as BrowserWindowType } from "electron";
import type { BrowserBounds } from "../../shared/contracts";
import { recordAgentEvent } from "../agent/agent-event-store";
import { createAgentRun, updateAgentRunStatus } from "../agent/agent-run-store";
import { createAgentSessionRecord, getAgentSession } from "../agent/agent-store";
import {
  canonicalizeReviewSourceSnapshot,
  persistCanonicalContextSnapshot,
} from "../agent/review-canonical-snapshots";
import { ReviewExecutionStore } from "../agent/review-execution-store";
import { ReviewHistoryStore } from "../agent/review-history-store";
import { ReviewLedgerStore } from "../agent/review-ledger-store";
import { materializeReviewSource } from "../agent/review-source-snapshot";
import { getDatabase } from "../db/database";
import { runGit } from "../git/git-runner";
import { isGitRepository } from "../git/git-service";
import { IPC_CHANNELS } from "../ipc/channels";
import { isWorkspaceSelected, onWorkspaceSelection } from "../ipc/workspace-selection";
import { removeProject } from "../workspace/workspace-service";
import { upsertWorkspace } from "../workspace/workspace-store";
import {
  closeBrowserTab,
  createBrowserTab,
  engageAgentBrowser,
  forceRemoveBrowserTabContainer,
  waitForBrowserTabCdpReady,
} from "./browser-service";
import { reviewRunCaptureRegistry } from "./review-capture-owner";
import { ReviewRunCaptureCoordinator } from "./review-capture-runtime";
import { infrastructureInconclusive } from "./review-hidden-control-error";
import { measureHiddenViewBrowserSurfaceBounds } from "./review-hidden-view-bounds-measurement";
import type { HiddenViewRuntimeInputFact } from "./review-hidden-view-execution-facts";
import { executeHiddenViewNegativeControls } from "./review-hidden-view-negative-control-executor";
import { validateMeasuredHiddenViewNegativeControls } from "./review-hidden-view-negative-controls";
import {
  type HiddenViewProbeProvenanceManifest,
  readHiddenViewProbeProvenanceManifest,
  rev003HiddenViewProbeOriginLabel,
  validateHiddenViewProbeProvenanceManifest,
} from "./review-hidden-view-probe-provenance";

const states = [
  "tab_deselected",
  "panel_suppressed_by_overlay",
  "window_minimized",
  "window_hidden",
  "native_set_visible_false",
  "conversation_switched",
] as const;

type ModelSelection = { providerId: string; modelId: string; effortId: string };
type ProvisionDeps = {
  upsertWorkspace: typeof upsertWorkspace;
  createAgentSessionRecord: typeof createAgentSessionRecord;
  createAgentRun: typeof createAgentRun;
  updateAgentRunStatus: typeof updateAgentRunStatus;
  recordAgentEvent: typeof recordAgentEvent;
  materializeReviewSource: typeof materializeReviewSource;
  canonicalizeSourceSnapshot: typeof canonicalizeReviewSourceSnapshot;
  persistContextSnapshot(
    scope: { runId: string; originSessionId: string; originAgentRunId: string },
    artifactRoot: string,
  ): Promise<{ contextSnapshotId: string; artifactPath: string }>;
  ledger: ReviewLedgerStore;
  history: ReviewHistoryStore;
  execution: ReviewExecutionStore;
  conversationExists(sessionId: string): boolean;
  measureInitialBounds(input: {
    window: BrowserWindowType;
    workspaceId: string;
    onMeasurementTabCreated?(tabId: string): void | Promise<void>;
  }): Promise<BrowserBounds>;
  waitForWorkspaceSelected(workspaceId: string): Promise<void>;
  focusConversation(window: BrowserWindowType, conversationId: string): Promise<void>;
  engageAgentBrowser(target: { tabId: string }, sessionId: string): void;
  waitForCdpReadiness(tabId: string): Promise<void>;
  executeNegativeControls?(input: {
    artifactRoot: string;
    captureRoot: string;
    workspaceParent: string;
    runtime: HiddenViewRuntimeInputFact;
    admissionFacts: HiddenViewProbeAdmissionFacts;
    window: BrowserWindowType;
  }): Promise<unknown[]>;
  runtimeInput?: () => HiddenViewRuntimeInputFact;
};

export type HiddenViewProbeAdmissionFacts = {
  modelSelection: ModelSelection;
  environmentProfileId: string;
  policySnapshotId: string;
};

function contained(path: string, root: string): boolean {
  const relative =
    resolve(root).length === resolve(path).length ? "" : resolve(path).slice(resolve(root).length);
  return resolve(path).startsWith(resolve(root)) && (relative === "" || relative.startsWith(sep));
}

async function assertWorkspaceGitBoundary(workspaceRoot: string): Promise<void> {
  const root = resolve(workspaceRoot);
  if (!(await isGitRepository(root))) return;
  let prefix: string;
  try {
    prefix = (await runGit(root, ["rev-parse", "--show-prefix"])).replace(/\r?\n$/, "");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw infrastructureInconclusive(
      `workspace git boundary cannot be verified factually: ${detail}`,
    );
  }
  if (prefix !== "") {
    throw infrastructureInconclusive(
      "workspace is inside an ancestor git repository; probe source provenance must be isolated or rooted at the workspace",
    );
  }
}

function waitForProductiveWorkspaceSelection(workspaceId: string): Promise<void> {
  if (isWorkspaceSelected(workspaceId)) return Promise.resolve();
  return new Promise((resolvePromise, rejectPromise) => {
    const timeout = setTimeout(() => {
      unsubscribe();
      rejectPromise(
        infrastructureInconclusive(
          "renderer did not productively select the probe workspace before surface readiness timed out",
        ),
      );
    }, 10_000);
    const unsubscribe = onWorkspaceSelection((selectedWorkspaceId) => {
      if (selectedWorkspaceId !== workspaceId) return;
      clearTimeout(timeout);
      unsubscribe();
      resolvePromise();
    });
  });
}

function runtimeInput(): HiddenViewRuntimeInputFact {
  if (process.platform !== "linux" || process.arch !== "x64") {
    throw infrastructureInconclusive("probe provisioning is scoped to Linux x64");
  }
  return {
    installationId: "praxis-kiri-runtime",
    compatibleProfileKey: "linux-x64/reviewer-profile-v1",
    platform: "linux-x64",
    ownership: "managed",
  };
}

function productionDeps(): ProvisionDeps {
  const db = getDatabase();
  const deps: ProvisionDeps = {
    upsertWorkspace,
    createAgentSessionRecord,
    createAgentRun,
    updateAgentRunStatus,
    recordAgentEvent,
    materializeReviewSource,
    canonicalizeSourceSnapshot: canonicalizeReviewSourceSnapshot,
    persistContextSnapshot: (scope, artifactRoot) =>
      persistCanonicalContextSnapshot(deps.history, scope, artifactRoot),
    ledger: new ReviewLedgerStore(db),
    history: new ReviewHistoryStore(db),
    execution: new ReviewExecutionStore(db),
    conversationExists: (sessionId) => getAgentSession(sessionId) !== undefined,
    measureInitialBounds: ({ window, workspaceId, onMeasurementTabCreated }) =>
      measureHiddenViewBrowserSurfaceBounds({
        window,
        workspaceId,
        createTab: createBrowserTab,
        closeTab: closeBrowserTab,
        ...(onMeasurementTabCreated ? { onMeasurementTabCreated } : {}),
      }),
    waitForWorkspaceSelected: waitForProductiveWorkspaceSelection,
    focusConversation: async (window, conversationId) => {
      try {
        await reviewRunCaptureRegistry.waitForActiveConversationReport(conversationId, () => {
          window.webContents.send(IPC_CHANNELS.agentFocusSession, conversationId);
        });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw infrastructureInconclusive(`probe conversation could not be activated: ${detail}`);
      }
    },
    engageAgentBrowser,
    waitForCdpReadiness: (tabId) => waitForBrowserTabCdpReady(tabId),
    executeNegativeControls: (controlInput) =>
      executeHiddenViewNegativeControls({
        ...controlInput,
        deps: {
          upsertWorkspace,
          createAgentSessionRecord,
          createAgentRun,
          updateAgentRunStatus,
          recordAgentEvent,
          materializeReviewSource,
          canonicalizeSourceSnapshot: canonicalizeReviewSourceSnapshot,
          persistContextSnapshot: (scope, artifactRoot) =>
            persistCanonicalContextSnapshot(deps.history, scope, artifactRoot),
          ledger: deps.ledger,
          history: deps.history,
          execution: deps.execution,
          focusConversation: deps.focusConversation,
          waitForWorkspaceSelected: deps.waitForWorkspaceSelected,
          engageAgentBrowser: deps.engageAgentBrowser,
          waitForCdpReadiness: deps.waitForCdpReadiness,
          createTab: createBrowserTab,
          closeTab: closeBrowserTab,
          removeProject,
          forceRemoveContainer: forceRemoveBrowserTabContainer,
          coordinator: () => new ReviewRunCaptureCoordinator({ execution: deps.execution }),
        },
      }),
  };
  return deps;
}

export function deriveHiddenViewProbeAdmissionFacts(
  runtime: HiddenViewRuntimeInputFact,
): HiddenViewProbeAdmissionFacts {
  return {
    modelSelection: {
      providerId: "rev003-probe-controlled-no-user-workload",
      modelId: "no-model-execution",
      effortId: "not-applicable",
    },
    environmentProfileId: `rev003-hidden-view-probe-environment:${runtime.platform}`,
    policySnapshotId: `rev003-hidden-view-probe-policy:${runtime.compatibleProfileKey}`,
  };
}

/** Establishes the externally admitted provenance consumed by the packaged
 * probe entrypoint. It creates only real product rows through productive
 * stores; the probe-origin message is explicitly non-workload, model/policy
 * facts are derived internally in the probe-controlled category, and validation
 * against live stores happens before the manifest is published. It never
 * executes the hidden-view probe. */
export async function provisionHiddenViewProbeProvenance(input: {
  artifactRoot: string;
  workspaceRoot: string;
  outputPath: string;
  negativeControls?: unknown[];
  executeNegativeControls?: boolean;
  virtualWindow: BrowserWindowType;
  deps?: ProvisionDeps;
}): Promise<HiddenViewProbeProvenanceManifest> {
  const deps = input.deps ?? productionDeps();
  const artifactRoot = resolve(input.artifactRoot);
  const captureRoot = join(artifactRoot, "captures");
  mkdirSync(captureRoot, { recursive: true });
  if (!contained(captureRoot, artifactRoot)) {
    throw infrastructureInconclusive("capture root is not contained in the probe artifact root");
  }
  if ("stopContract" in input) {
    throw infrastructureInconclusive(
      "stopContract input is forbidden; lifecycle facts are derived from measured negative controls",
    );
  }
  if ("admissionFacts" in input) {
    throw infrastructureInconclusive(
      "admission facts input is forbidden; probe-controlled facts are derived internally",
    );
  }
  const runtime = deps.runtimeInput?.() ?? runtimeInput();
  const admissionFacts = deriveHiddenViewProbeAdmissionFacts(runtime);
  const scenarioRunIds = states.map((state) => [state, `review-probe-${randomUUID()}`] as const);
  mkdirSync(resolve(input.workspaceRoot), { recursive: true });
  await assertWorkspaceGitBoundary(input.workspaceRoot);
  const workspace = deps.upsertWorkspace(resolve(input.workspaceRoot), false);
  const title = "REV-003 hidden-view probe origin (no user workload)";
  const origin = deps.createAgentSessionRecord({
    workspaceId: workspace.id,
    title,
    cwd: workspace.rootPath,
    model: admissionFacts.modelSelection.modelId,
  });
  const primary = deps.createAgentSessionRecord({
    workspaceId: workspace.id,
    title: "REV-003 hidden-view probe primary conversation",
    cwd: workspace.rootPath,
    parentSessionId: origin.id,
  });
  const alternate = deps.createAgentSessionRecord({
    workspaceId: workspace.id,
    title: "REV-003 hidden-view probe alternate conversation",
    cwd: workspace.rootPath,
    parentSessionId: origin.id,
  });

  const originMessageId = `probe-origin:${randomUUID()}`;
  const prompt = "REV-003 hidden-view probe admission only; no user workload is executed.";
  deps.recordAgentEvent({
    type: "message.started",
    sessionId: origin.id,
    messageId: originMessageId,
    role: "user",
  });
  deps.recordAgentEvent({
    type: "message.delta",
    sessionId: origin.id,
    messageId: originMessageId,
    delta: prompt,
  });
  deps.recordAgentEvent({
    type: "message.completed",
    sessionId: origin.id,
    messageId: originMessageId,
  });
  const run = deps.createAgentRun({
    sessionId: origin.id,
    prompt,
    userMessageId: originMessageId,
    model: admissionFacts.modelSelection.modelId,
  });
  deps.recordAgentEvent({
    type: "run.started",
    sessionId: origin.id,
    runId: run.id,
    userMessageId: originMessageId,
    delivery: "normal",
  });
  deps.updateAgentRunStatus(run.id, "cancelled");
  deps.recordAgentEvent({ type: "run.cancelled", sessionId: origin.id, runId: run.id });

  const snapshotParent = join(artifactRoot, "source-snapshots");
  mkdirSync(snapshotParent, { recursive: true });
  const materializedSource = await deps.materializeReviewSource(workspace.rootPath, snapshotParent);
  const source = await deps.canonicalizeSourceSnapshot(materializedSource, artifactRoot);
  await deps.waitForWorkspaceSelected(workspace.id);
  await deps.focusConversation(input.virtualWindow, primary.id);
  const negativeControls = input.executeNegativeControls
    ? await (async () => {
        if (!deps.executeNegativeControls) {
          throw infrastructureInconclusive(
            "negative-control executor is unavailable in the productive composition",
          );
        }
        return await deps.executeNegativeControls({
          artifactRoot,
          captureRoot,
          workspaceParent: join(artifactRoot, "negative-control-workspaces"),
          runtime,
          admissionFacts: admissionFacts,
          window: input.virtualWindow,
        });
      })()
    : input.negativeControls;
  const measuredNegativeControls = await validateMeasuredHiddenViewNegativeControls({
    captureRoot,
    negativeControls: negativeControls ?? [],
    scenarioRunIds: new Set(scenarioRunIds.map(([, runId]) => runId)),
  });
  if (input.executeNegativeControls) {
    await deps.focusConversation(input.virtualWindow, primary.id);
    await deps.waitForWorkspaceSelected(workspace.id);
  }
  const scenarios = [];

  for (const [hiddenState, provisionedRunId] of scenarioRunIds) {
    const child = deps.createAgentSessionRecord({
      workspaceId: workspace.id,
      title: `REV-003 hidden-view probe child (${hiddenState}; no user workload)`,
      cwd: workspace.rootPath,
      parentSessionId: origin.id,
    });
    const admission = {
      runId: provisionedRunId,
      originSessionId: origin.id,
      originAgentRunId: run.id,
      originKind: "agent_tool_invocation" as const,
      originMessageId,
      originRequestEventCursor: null,
      workspaceId: workspace.id,
      mode: "review",
      modelSelection: {
        ...admissionFacts.modelSelection,
        source: "origin-session-probe-controlled" as const,
      },
      environmentProfileId: admissionFacts.environmentProfileId,
      policySnapshotId: admissionFacts.policySnapshotId,
    };
    deps.ledger.admit(admission);
    let ledgerRun = deps.ledger.getRun(admission);
    deps.ledger.transition(admission, {
      id: `transition:${randomUUID()}`,
      afterSequence: ledgerRun.lifecycleSequence,
      change: { type: "admitted" },
    });
    ledgerRun = deps.ledger.getRun(admission);
    const contextSnapshot = await deps.persistContextSnapshot(admission, artifactRoot);
    deps.ledger.transition(admission, {
      id: `transition:${randomUUID()}`,
      afterSequence: ledgerRun.lifecycleSequence,
      change: {
        type: "snapshot_persisted",
        contextSnapshotId: contextSnapshot.contextSnapshotId,
        sourceSnapshotId: source.sourceSnapshotId,
      },
    });
    ledgerRun = deps.ledger.getRun(admission);
    deps.ledger.transition(admission, {
      id: `transition:${randomUUID()}`,
      afterSequence: ledgerRun.lifecycleSequence,
      change: { type: "environment_ready", childSessionId: child.id },
    });
    const running = deps.ledger.getRun(admission);
    if (running.executionStatus !== "running") {
      throw infrastructureInconclusive("provisioned ReviewRun did not reach running factually");
    }
    scenarios.push({
      hiddenState,
      scope: {
        runId: running.runId,
        originSessionId: running.originSessionId,
        originAgentRunId: running.originAgentRunId,
        sourceSnapshotId: running.sourceSnapshotId as string,
        sessionScope: running.childSessionId as string,
      },
      attemptId: `attempt-${randomUUID()}`,
      provenance: {
        originMessageId,
        workspaceId: workspace.id,
        mode: "review",
        modelSelection: admissionFacts.modelSelection,
        environmentProfileId: admissionFacts.environmentProfileId,
        policySnapshotId: admissionFacts.policySnapshotId,
      },
    });
  }

  // initialBounds is measured only after every layout-affecting provisioning
  // step (negative controls and scenario provisioning) has completed and the
  // primary conversation is re-focused and stable — immediately before the
  // manifest is assembled. Measuring earlier records bounds from a layout that
  // provisioning itself displaces, which made the exact-equality validation
  // fail on a factual layout shift rather than on a real regression.
  await deps.focusConversation(input.virtualWindow, primary.id);
  await deps.waitForWorkspaceSelected(workspace.id);
  const initialBounds = await deps.measureInitialBounds({
    window: input.virtualWindow,
    workspaceId: workspace.id,
    onMeasurementTabCreated: (tabId) => deps.engageAgentBrowser({ tabId }, primary.id),
  });
  const manifest = readHiddenViewProbeProvenanceManifest({
    schemaVersion: 1,
    kind: "rev003-hidden-view-probe-provenance",
    probeOriginLabel: rev003HiddenViewProbeOriginLabel,
    primaryConversationId: primary.id,
    alternateConversationId: alternate.id,
    captureRoot,
    initialBounds,
    runtime,
    negativeControls: measuredNegativeControls,
    scenarios,
  });
  await validateHiddenViewProbeProvenanceManifest({
    artifactRoot,
    manifest,
    stores: {
      ledger: deps.ledger,
      execution: deps.execution,
      conversationExists: deps.conversationExists,
    },
  });

  const outputPath = resolve(input.outputPath);
  mkdirSync(dirname(outputPath), { recursive: true });
  const temporary = `${outputPath}.tmp-${process.pid}`;
  writeFileSync(temporary, `${JSON.stringify(manifest, null, 2)}\n`);
  await rename(temporary, outputPath);
  return manifest;
}

function readJsonFile(path: string, label: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw infrastructureInconclusive(`${label} cannot be read as factual JSON: ${detail}`);
  }
}

export function hiddenViewProbeProvisioningActivated(env: NodeJS.ProcessEnv): boolean {
  return env.MODUS_REV003_HIDDEN_VIEW_PROBE_PROVISION === "1";
}

/** Probe-only provisioning mode. It is inert unless explicitly enabled.
 * Admission facts are derived internally; stop lifecycle facts are never input
 * here or written to the pre-execution manifest. Negative-control measurements
 * may be supplied as JSON only when the in-process factual executor is not
 * enabled. The mode writes only the provenance manifest and never composes or
 * executes the probe scenarios. */
export async function runRev003HiddenViewProbeProvisioning(
  env: NodeJS.ProcessEnv,
  input: { virtualWindow: BrowserWindowType },
): Promise<void> {
  if (!hiddenViewProbeProvisioningActivated(env)) return;
  const artifactRoot = env.MODUS_REV003_HIDDEN_VIEW_PROBE_ARTIFACT_ROOT;
  const workspaceRoot = env.MODUS_REV003_HIDDEN_VIEW_PROBE_WORKSPACE_ROOT;
  const outputPath = env.MODUS_REV003_HIDDEN_VIEW_PROBE_PROVENANCE_OUTPUT;
  const negativePath = env.MODUS_REV003_HIDDEN_VIEW_PROBE_NEGATIVE_CONTROLS;
  const executeNegativeControls =
    env.MODUS_REV003_HIDDEN_VIEW_PROBE_EXECUTE_NEGATIVE_CONTROLS === "1";
  if (
    !artifactRoot ||
    !workspaceRoot ||
    !outputPath ||
    (!negativePath && !executeNegativeControls)
  ) {
    throw infrastructureInconclusive(
      "probe provisioning requires artifact/workspace/output inputs and either measured negative controls or executor activation",
    );
  }
  await provisionHiddenViewProbeProvenance({
    artifactRoot,
    workspaceRoot,
    outputPath,
    ...(negativePath
      ? { negativeControls: readJsonFile(negativePath, "measured negative controls") as unknown[] }
      : {}),
    executeNegativeControls,
    virtualWindow: input.virtualWindow,
  });
}
