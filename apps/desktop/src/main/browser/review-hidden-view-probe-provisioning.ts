import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

import type { BrowserWindow as BrowserWindowType } from "electron";
import type { BrowserBounds } from "../../shared/contracts";
import { recordAgentEvent } from "../agent/agent-event-store";
import { createAgentRun, updateAgentRunStatus } from "../agent/agent-run-store";
import { createAgentSessionRecord, getAgentSession } from "../agent/agent-store";
import { ReviewExecutionStore } from "../agent/review-execution-store";
import { ReviewHistoryStore } from "../agent/review-history-store";
import { ReviewLedgerStore } from "../agent/review-ledger-store";
import { materializeReviewSource } from "../agent/review-source-snapshot";
import { getDatabase } from "../db/database";
import { removeProject } from "../workspace/workspace-service";
import { upsertWorkspace } from "../workspace/workspace-store";
import {
  closeBrowserTab,
  createBrowserTab,
  forceRemoveBrowserTabContainer,
} from "./browser-service";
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
  ledger: ReviewLedgerStore;
  history: ReviewHistoryStore;
  execution: ReviewExecutionStore;
  conversationExists(sessionId: string): boolean;
  measureInitialBounds(input: {
    window: BrowserWindowType;
    workspaceId: string;
  }): Promise<BrowserBounds>;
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

function identity(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && !value.includes("\0");
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readHiddenViewProbeAdmissionFacts(value: unknown): HiddenViewProbeAdmissionFacts {
  if (!object(value) || !object(value.modelSelection)) {
    throw infrastructureInconclusive("external admission facts are absent or malformed");
  }
  const model = value.modelSelection;
  if (
    !identity(model.providerId) ||
    !identity(model.modelId) ||
    !identity(model.effortId) ||
    !identity(value.environmentProfileId) ||
    !identity(value.policySnapshotId)
  ) {
    throw infrastructureInconclusive(
      "external admission facts must carry the real model, environment and policy selection",
    );
  }
  return {
    modelSelection: {
      providerId: model.providerId,
      modelId: model.modelId,
      effortId: model.effortId,
    },
    environmentProfileId: value.environmentProfileId,
    policySnapshotId: value.policySnapshotId,
  };
}

function contained(path: string, root: string): boolean {
  const relative =
    resolve(root).length === resolve(path).length ? "" : resolve(path).slice(resolve(root).length);
  return resolve(path).startsWith(resolve(root)) && (relative === "" || relative.startsWith(sep));
}

function measuredStopContract(value: Record<string, unknown>): Record<string, unknown> {
  const requiredTrue = [
    "closeHostingTabStopsCapture",
    "closeWorkspaceStopsCapture",
    "cancelOrCompleteRunStopsCapture",
    "containerRemovalStopsCapture",
  ];
  const requiredFalse = [
    "hiddenStateAloneStopsCapture",
    "conversationSwitchWithinSameRunStopsCapture",
  ];
  if (
    !requiredTrue.every((key) => value[key] === true) ||
    !requiredFalse.every((key) => value[key] === false)
  ) {
    throw infrastructureInconclusive(
      "measured stop contract does not corroborate the mandatory hidden-view stop facts",
    );
  }
  return value;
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
    ledger: new ReviewLedgerStore(db),
    history: new ReviewHistoryStore(db),
    execution: new ReviewExecutionStore(db),
    conversationExists: (sessionId) => getAgentSession(sessionId) !== undefined,
    measureInitialBounds: ({ window, workspaceId }) =>
      measureHiddenViewBrowserSurfaceBounds({
        window,
        workspaceId,
        createTab: createBrowserTab,
        closeTab: closeBrowserTab,
      }),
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
          ledger: deps.ledger,
          history: deps.history,
          execution: deps.execution,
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

export function productiveHiddenViewStopContract(): Record<string, unknown> {
  return {
    hiddenStateAloneStopsCapture: false,
    conversationSwitchWithinSameRunStopsCapture: false,
    closeHostingTabStopsCapture: true,
    closeWorkspaceStopsCapture: true,
    cancelOrCompleteRunStopsCapture: true,
    containerRemovalStopsCapture: true,
  };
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
 * facts are external inputs, and validation against live stores happens before
 * the manifest is published. It never executes the hidden-view probe. */
export async function provisionHiddenViewProbeProvenance(input: {
  artifactRoot: string;
  workspaceRoot: string;
  outputPath: string;
  admissionFacts?: HiddenViewProbeAdmissionFacts;
  stopContract?: Record<string, unknown>;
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
  const runtime = deps.runtimeInput?.() ?? runtimeInput();
  const admissionFacts = input.admissionFacts ?? deriveHiddenViewProbeAdmissionFacts(runtime);
  const stopContract = input.stopContract ?? productiveHiddenViewStopContract();
  const scenarioRunIds = states.map((state) => [state, `review-probe:${randomUUID()}`] as const);
  mkdirSync(resolve(input.workspaceRoot), { recursive: true });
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
  const source = await deps.materializeReviewSource(workspace.rootPath, snapshotParent);
  const initialBounds = await deps.measureInitialBounds({
    window: input.virtualWindow,
    workspaceId: workspace.id,
  });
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
      originMessageId,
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
    const history = deps.history.getSnapshot(admission);
    const contextSnapshotId = `sha256:${createHash("sha256")
      .update(JSON.stringify(history))
      .digest("hex")}`;
    deps.ledger.transition(admission, {
      id: `transition:${randomUUID()}`,
      afterSequence: ledgerRun.lifecycleSequence,
      change: {
        type: "snapshot_persisted",
        contextSnapshotId,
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
      attemptId: `attempt:${randomUUID()}`,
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

  const manifest = readHiddenViewProbeProvenanceManifest({
    schemaVersion: 1,
    kind: "rev003-hidden-view-probe-provenance",
    probeOriginLabel: rev003HiddenViewProbeOriginLabel,
    primaryConversationId: primary.id,
    alternateConversationId: alternate.id,
    captureRoot,
    initialBounds,
    runtime,
    stopContract: measuredStopContract(stopContract),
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

/** Probe-only provisioning mode. It is inert unless explicitly enabled and
 * requires externally measured admission/stop/negative-control facts as JSON
 * files; it writes only the provenance manifest and never composes or executes
 * the probe scenarios. */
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
