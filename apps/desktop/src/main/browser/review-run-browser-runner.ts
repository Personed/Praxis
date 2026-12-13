import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { BrowserWindow as BrowserWindowType } from "electron";
import type { BrowserBounds } from "../../shared/contracts";
import {
  getNativeWindowState,
  hideNativeWindow,
  minimizeNativeWindow,
  restoreNativeWindow,
  showNativeWindow,
} from "../../sidecar/window-controls-reverse";
import { ReviewArtifactStore } from "../agent/review-artifact-store";
import { ReviewDeliveryStore } from "../agent/review-delivery-store";
import type { ReviewExecutionScope, ReviewExecutionStore } from "../agent/review-execution-store";
import { ReviewExecutionStore as ProductionReviewExecutionStore } from "../agent/review-execution-store";
import type { ReviewLifecycleChange, ReviewRun } from "../agent/review-ledger-store";
import { ReviewLedgerStore as ProductionReviewLedgerStore } from "../agent/review-ledger-store";
import { IPC_CHANNELS } from "../ipc/channels";
import type { KiriEnsureReadyInput } from "../kiri/runtime-reverse";
import {
  closeBrowserTab,
  createBrowserTab,
  hideBrowserTab,
  navigateBrowser,
  probeHiddenViewFixtureDocument,
  REVIEW_MEASUREMENT_SURFACE_URL,
  selectBrowserTab,
  setHiddenViewFrameMarker,
  showBrowserTab,
  waitForBrowserTabFirstLoadPaint,
} from "./browser-service";
import { reviewRunCaptureRegistry } from "./review-capture-owner";
import {
  type HiddenViewArtifactFinalizer,
  ReviewRunCaptureCoordinator,
} from "./review-capture-runtime";
import { infrastructureInconclusive } from "./review-hidden-control-error";
import { setReviewHiddenOverlayActive } from "./review-hidden-overlay-control";
import { waitForMeasuredBrowserBoundsInFreshEpoch } from "./review-hidden-view-bounds-measurement";
import { ReviewRunHiddenViewRawFinalizer } from "./review-hidden-view-raw-finalizer";
import { getTab, workspaceActiveTab } from "./tab-store";

export type ReviewRunBrowserStep =
  | { type: "navigate"; url: string }
  | { type: "setFrameMarker"; frameMarker: number }
  | { type: "hide" }
  | { type: "show"; bounds: BrowserBounds }
  | { type: "deselectTab" }
  | { type: "reselectTab" }
  | { type: "minimizeWindow" }
  | { type: "restoreWindow" }
  | { type: "hideWindow" }
  | { type: "showWindow" }
  | { type: "suppressPanelWithOverlay"; controlId: string }
  | { type: "removePanelOverlay"; controlId: string }
  | { type: "switchConversation"; conversationId: string }
  | { type: "resumeConversation" }
  | {
      type: "checkpoint";
      kind: "beforeHidden" | "duringHidden" | "afterHidden";
      frameMarker: number;
    };

type CaptureEvent = Record<string, unknown>;
type CaptureContext = { captureSessionId: string; captureDirectory: string };
type NativeWindowState = { minimized: boolean; visible: boolean; focused?: boolean };

type RunnerLifecycle = {
  getRun(
    scope: ReviewExecutionScope,
  ): Pick<ReviewRun, "executionStatus" | "lifecycleSequence" | "workspaceId">;
  transition(
    scope: ReviewExecutionScope,
    input: { id: string; afterSequence: number; change: ReviewLifecycleChange },
  ): unknown;
};

type RunnerCoordinator = {
  begin(input: {
    scope: ReviewExecutionScope;
    attemptId: string;
    tabId: string;
    conversationId: string;
    captureRoot: string;
    runtime: Omit<KiriEnsureReadyInput, "requestId" | "consumerId">;
    finalizer?: HiddenViewArtifactFinalizer;
  }): Promise<{ captureSessionId: string; captureDirectory: string }>;
  complete(reviewRunId: string): Promise<{
    captureDirectory: string;
    runtimeOperation?: unknown;
    packageResult?: unknown;
    artifactReferences?: unknown[];
  }>;
  cancel(reviewRunId: string): Promise<void>;
};

type RunnerDeps = {
  lifecycle: RunnerLifecycle;
  delivery?: Pick<ReviewDeliveryStore, "finalizeRun" | "publish">;
  coordinator: RunnerCoordinator;
  createTab(
    window: BrowserWindowType | undefined,
    input: { workspaceId: string; url?: string; select?: boolean },
  ): { id: string };
  navigate(input: {
    window?: BrowserWindowType;
    workspaceId: string;
    tabId: string;
    url: string;
  }): Promise<unknown>;
  hideTab(tabId: string): void;
  showTab(window: BrowserWindowType, tabId: string, bounds: BrowserBounds): void;
  closeTab(tabId: string): void;
  checkpoint(
    reviewRunId: string,
    kind: "beforeHidden" | "duringHidden" | "afterHidden",
    frameMarker: number,
  ): void;
  selectTab?(window: BrowserWindowType, tabId: string): void;
  setFrameMarker?(tabId: string, frameMarker: number): Promise<void>;
  probeFixtureDocument?(tabId: string): Promise<Record<string, unknown>>;
  readCaptureEvents?(captureDirectory: string): CaptureEvent[];
  readCaptureFrameIndex?(captureDirectory: string): Array<Record<string, unknown>>;
  annotateHiddenConfirmation?(input: {
    reviewRunId: string;
    captureSessionId: string;
    sequence: number;
    confirmation: {
      mechanism: string;
      evidence: { observable: string; observation: string };
      independentObservable: true;
      confirmed: true;
      reviewRunId: string;
      captureSessionId: string;
      reference?: Record<string, unknown>;
    };
  }): void;
  isTabVisible?(tabId: string): boolean | undefined;
  getActiveTabId?(workspaceId: string): string | undefined;
  windowControl?(action: "minimize" | "restore" | "hide" | "show"): Promise<void>;
  getWindowState?(): Promise<NativeWindowState>;
  waitForMeasuredBounds?(tabId: string, timeoutMs?: number): Promise<BrowserBounds>;
  waitForCaptureSurfaceSettled?(tabId: string): Promise<void>;
  setPanelOverlay?(
    window: BrowserWindowType,
    controlId: string,
    active: boolean,
  ): Promise<
    | {
        controlId: string;
        active: boolean;
        overlayPresent: boolean;
        suppressed: boolean;
      }
    | undefined
  >;
  focusConversation?(
    window: BrowserWindowType,
    conversationId: string,
  ): Promise<{ conversationId: string; reportedActive: boolean } | undefined>;
};

/**
 * Exact annotation mechanisms per hidden transition type, adjudicated by the
 * Backend: the annotation identifies factually HOW the hidden state was
 * induced, never a generic description.
 */
const HIDDEN_INDUCTION_MECHANISM: Record<string, string> = {
  tab_deselected: "deselect_hosting_tab_factually",
  panel_suppressed_by_overlay: "suppress_panel_with_overlay_factually",
  window_minimized: "minimize_host_window_factually",
  window_hidden: "hide_host_window_factually",
  native_set_visible_false: "set_native_view_invisible_factually",
  conversation_switched: "switch_active_conversation_within_same_run_factually",
};

/**
 * Incremental factual control trace: one JSON line per fact, appended
 * synchronously as the fact happens — never post-processed reconstruction.
 * Write failure at any point is infrastructure-inconclusive evidence that the
 * trace is incomplete, so it fails closed instead of producing a partial
 * artifact silently.
 */
class HiddenViewControlTrace {
  private readonly startedAt = Date.now();

  constructor(private readonly path: string) {
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "");
    } catch (error) {
      throw infrastructureInconclusive(
        `control trace could not be initialized: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  record(fact: string, details: Record<string, unknown> = {}): void {
    const line = {
      fact,
      wallClock: new Date().toISOString(),
      elapsedMs: Date.now() - this.startedAt,
      ...details,
    };
    try {
      appendFileSync(this.path, `${JSON.stringify(line)}\n`);
    } catch (error) {
      throw infrastructureInconclusive(
        `control trace append failed for ${fact}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

function readProductionCaptureEvents(captureDirectory: string): CaptureEvent[] {
  const path = join(captureDirectory, "events.jsonl");
  if (!existsSync(path)) return [];
  const text = readFileSync(path, "utf8").trim();
  if (!text) return [];
  return text.split("\n").map((line) => JSON.parse(line) as CaptureEvent);
}

function readProductionCaptureFrameIndex(captureDirectory: string): Array<Record<string, unknown>> {
  const path = join(captureDirectory, "frames", "index.jsonl");
  if (!existsSync(path)) return [];
  const text = readFileSync(path, "utf8").trim();
  if (!text) return [];
  return text.split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
}

const CONTROL_CONFIRMATION_TIMEOUT_MS = 3_000;
const CONTROL_CONFIRMATION_POLL_MS = 25;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForFactualObservation(
  description: string,
  observe: () => boolean | Promise<boolean>,
): Promise<void> {
  const deadline = Date.now() + CONTROL_CONFIRMATION_TIMEOUT_MS;
  for (;;) {
    if (await observe()) return;
    if (Date.now() >= deadline) {
      throw infrastructureInconclusive(`${description} was not factually confirmed`);
    }
    await sleep(CONTROL_CONFIRMATION_POLL_MS);
  }
}

/**
 * Productive browser-runner spine for a ReviewRun that is already admitted and
 * running in the real ledger. Capture starts before the first step mutates the
 * page and is finalized/imported before collection completes. This is not a
 * complete REV-008 runner and produces no hidden-view proof by itself.
 */
export class ReviewRunBrowserRunner {
  private activeTrace: HiddenViewControlTrace | undefined;
  private firstCaptureFrameConfirmed = false;
  private fixtureControlReady = false;
  private lastFixtureUrl: string | undefined;

  constructor(private readonly deps: RunnerDeps) {}

  private trace(
    fact: string,
    details: Record<string, unknown> = {},
    ids: { reviewRunId?: string; captureSessionId?: string } = {},
  ): void {
    this.activeTrace?.record(fact, { ...ids, ...details });
  }

  async run(input: {
    scope: ReviewExecutionScope;
    attemptId: string;
    conversationId: string;
    captureRoot: string;
    runtime: Omit<KiriEnsureReadyInput, "requestId" | "consumerId">;
    steps: ReviewRunBrowserStep[];
    window: BrowserWindowType;
    initialBounds: BrowserBounds;
    finalizer?: HiddenViewArtifactFinalizer;
    hiddenView?: {
      hiddenState: string;
      tracePath: string;
    };
    controlTab?: boolean;
    onStep?(step: ReviewRunBrowserStep): void;
  }): Promise<{
    tabId: string;
    captureSessionId: string;
    captureDirectory: string;
    packageResult?: unknown;
    artifactReferences?: unknown[];
    runtimeOperation?: unknown;
  }> {
    const initialRun = this.deps.lifecycle.getRun(input.scope);
    if (initialRun.executionStatus !== "running") {
      throw new Error("ReviewRun browser execution requires a running ReviewRun");
    }
    this.firstCaptureFrameConfirmed = false;
    this.fixtureControlReady = false;
    this.lastFixtureUrl = undefined;
    if (input.hiddenView) {
      // Trace initialization is fail-closed BEFORE any capture activity: a
      // trace that cannot be written is not a factual control record.
      this.activeTrace = new HiddenViewControlTrace(input.hiddenView.tracePath);
      this.trace("runner_started", {
        reviewRunId: input.scope.runId,
        hiddenState: input.hiddenView.hiddenState,
      });
    }

    let tabId: string | undefined;
    let controlTabId: string | undefined;
    let tabClosed = false;
    let controlTabClosed = false;
    let captureActive = false;
    let completionAttempted = false;
    let captureCompleted = false;
    let executionSettled = false;
    try {
      if (input.controlTab) {
        const control = this.deps.createTab(input.window, {
          workspaceId: initialRun.workspaceId,
          select: false,
        });
        controlTabId = control.id;
      }
      // When measured-bounds verification is active the scenario tab is created
      // on the non-user-workload measurement URL: BrowserPanel correctly does
      // not mount a viewport for pure about:blank (product visual design, not
      // to be changed), so the measurement surface needs the hash URL to ever
      // produce a renderer layout report. The hash URL is not workload: the
      // capture still begins before any fixture navigation or workload.
      const measurementActive = this.deps.waitForMeasuredBounds !== undefined;
      const tab = this.deps.createTab(input.window, {
        workspaceId: initialRun.workspaceId,
        ...(measurementActive ? { url: REVIEW_MEASUREMENT_SURFACE_URL } : {}),
        select: true,
      });
      tabId = tab.id;
      if (this.deps.waitForMeasuredBounds) {
        let measured: BrowserBounds;
        try {
          measured = await this.deps.waitForMeasuredBounds(tabId);
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          throw infrastructureInconclusive(
            `initial browser bounds could not be measured after renderer layout: ${detail}`,
          );
        }
        for (const key of ["x", "y", "width", "height"] as const) {
          if (measured[key] !== input.initialBounds[key]) {
            throw infrastructureInconclusive(
              `initialBounds.${key}=${input.initialBounds[key]} does not match renderer-measured browser bounds ${measured[key]}`,
            );
          }
        }
      }
      this.deps.showTab(input.window, tabId, input.initialBounds);
      if (this.deps.waitForCaptureSurfaceSettled) {
        // Readiness/load/paint barrier: the measurement URL load is
        // fire-and-forget at tab creation, CDP readiness alone does not prove
        // the first document committed or painted, and navigating the fixture
        // before that first commit can abort it into a wrong-document race.
        // The capture only begins after this surface has factually settled.
        try {
          await this.deps.waitForCaptureSurfaceSettled(tabId);
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          throw infrastructureInconclusive(
            `capture surface did not settle its first load/paint before capture: ${detail}`,
          );
        }
      }
      const finalizer =
        input.finalizer ??
        (input.hiddenView ? new ReviewRunHiddenViewRawFinalizer(input.hiddenView) : undefined);
      this.trace("capture_surface_settled", { reviewRunId: input.scope.runId });
      const capture = await this.deps.coordinator.begin({
        scope: input.scope,
        attemptId: input.attemptId,
        tabId,
        conversationId: input.conversationId,
        captureRoot: input.captureRoot,
        runtime: input.runtime,
        ...(finalizer ? { finalizer } : {}),
      });
      captureActive = true;
      this.trace("capture_started", {
        reviewRunId: input.scope.runId,
        captureSessionId: capture.captureSessionId,
      });

      for (const step of input.steps) {
        await this.executeStep(
          step,
          input.window,
          initialRun.workspaceId,
          tabId,
          input.scope.runId,
          input.conversationId,
          controlTabId,
          capture,
        );
        input.onStep?.(step);
      }

      this.trace("capture_completing", {
        reviewRunId: input.scope.runId,
        captureSessionId: capture.captureSessionId,
      });
      completionAttempted = true;
      const completion = await this.deps.coordinator.complete(input.scope.runId);
      captureActive = false;
      captureCompleted = true;
      this.transition(input.scope, { type: "execution_settled" });
      executionSettled = true;
      this.closeTab(tabId);
      tabClosed = true;
      if (controlTabId) {
        this.closeTab(controlTabId);
        controlTabClosed = true;
      }
      this.transition(
        input.scope,
        { type: "collection_completed" },
        { window: input.window, summary: "Browser execution and evidence collection finished." },
      );
      return {
        tabId,
        captureSessionId: capture.captureSessionId,
        captureDirectory: completion.captureDirectory,
        ...(completion.packageResult !== undefined
          ? { packageResult: completion.packageResult }
          : {}),
        ...(completion.artifactReferences !== undefined
          ? { artifactReferences: completion.artifactReferences }
          : {}),
        ...(completion.runtimeOperation !== undefined
          ? { runtimeOperation: completion.runtimeOperation }
          : {}),
      };
    } catch (error) {
      if (captureActive && !completionAttempted) {
        await this.deps.coordinator.cancel(input.scope.runId).catch((cancelError) => {
          console.warn(
            "[modus] Could not cancel ReviewRun browser capture after failure.",
            cancelError,
          );
        });
        captureActive = false;
      }
      if (!captureCompleted) {
        this.transitionFailure(
          input.scope,
          { type: "execution_infrastructure_failed", reasonCode: "browser_runner_failed" },
          input.window,
          "Browser review execution failed.",
        );
      } else if (executionSettled) {
        this.transitionFailure(
          input.scope,
          { type: "collection_failed", reasonCode: "browser_runner_collection_failed" },
          input.window,
          "Browser review evidence collection failed.",
        );
      }
      throw error;
    } finally {
      if (tabId && !tabClosed) {
        try {
          this.closeTab(tabId);
        } catch (closeError) {
          console.warn("[modus] Could not close ReviewRun browser tab.", closeError);
        }
      }
      if (controlTabId && !controlTabClosed) {
        try {
          this.closeTab(controlTabId);
        } catch (closeError) {
          console.warn("[modus] Could not close ReviewRun browser control tab.", closeError);
        }
      }
    }
  }

  private async executeStep(
    step: ReviewRunBrowserStep,
    window: BrowserWindowType | undefined,
    workspaceId: string,
    tabId: string,
    reviewRunId: string,
    originalConversationId: string,
    controlTabId: string | undefined,
    capture: CaptureContext,
  ): Promise<void> {
    switch (step.type) {
      case "navigate":
        // First-frame barrier: the capture pipeline must have produced at
        // least one factual frame for this exact run/session before fixture
        // navigation. A capturePage in flight during navigation can be
        // disrupted and never settle (run 49046352189); this barrier proves
        // the pipeline operational before any mutation — no post-mutation
        // pixel claim needed because nothing has been mutated yet.
        await this.awaitFirstCaptureFrame(capture, reviewRunId);
        if (window) {
          await this.deps.navigate({ window, workspaceId, tabId, url: step.url });
        } else {
          await this.deps.navigate({ workspaceId, tabId, url: step.url });
        }
        this.lastFixtureUrl = step.url;
        this.fixtureControlReady = false;
        this.trace("fixture_navigation_committed", {
          reviewRunId,
          captureSessionId: capture.captureSessionId,
          step: "navigate",
          url: step.url,
        });
        return;
      case "setFrameMarker":
        await this.awaitFixtureControlReady(tabId, capture, reviewRunId);
        await this.induceControl(
          capture,
          reviewRunId,
          "hidden-view frame marker update",
          async () => {
            if (!this.deps.setFrameMarker) throw new Error("frame marker control unavailable");
            await this.deps.setFrameMarker(tabId, step.frameMarker);
          },
        );
        this.trace("marker_mutated_and_painted", {
          reviewRunId,
          captureSessionId: capture.captureSessionId,
          step: "setFrameMarker",
          frameMarker: step.frameMarker,
        });
        return;
      case "hide": {
        const hideFrontier = await this.induceControl(
          capture,
          reviewRunId,
          "native view hide",
          () => this.deps.hideTab(tabId),
        );
        await this.confirmHiddenControl(
          capture,
          reviewRunId,
          "native_set_visible_false hidden",
          {
            observe: () => this.deps.isTabVisible?.(tabId) === false,
            event: (event) =>
              event.type === "native_set_visible_false" &&
              event.hiddenState === "native_set_visible_false" &&
              event.visibility === "hidden",
            evidence: {
              observable:
                "host native view visibility, queried independently of the induced action via isTabVisible(tabId)",
              observation:
                "isTabVisible(tabId) observed false — the hosting native view is factually not visible after the induced hide",
            },
          },
          hideFrontier,
        );
        return;
      }
      case "show": {
        if (!window) throw infrastructureInconclusive("native view show requires the host window");
        const showFrontier = await this.induceControl(
          capture,
          reviewRunId,
          "native view show",
          () => this.deps.showTab(window, tabId, step.bounds),
        );
        await this.confirmControl(
          capture,
          reviewRunId,
          "native view visible restoration",
          {
            observe: () => this.deps.isTabVisible?.(tabId) === true,
            event: (event) =>
              event.type === "view_shown" &&
              event.visibility === "visible" &&
              event.hiddenState === undefined,
          },
          showFrontier,
        );
        return;
      }
      case "deselectTab": {
        if (!window) throw infrastructureInconclusive("tab deselection requires the host window");
        if (!controlTabId) {
          throw infrastructureInconclusive("tab deselection requires a factual control tab");
        }
        const deselectFrontier = await this.induceControl(
          capture,
          reviewRunId,
          "host tab deselection",
          () => this.deps.selectTab?.(window, controlTabId),
        );
        await this.confirmHiddenControl(
          capture,
          reviewRunId,
          "host tab deselection",
          {
            observe: () => this.deps.getActiveTabId?.(workspaceId) === controlTabId,
            event: (event) =>
              event.type === "tab_deselected" &&
              event.hiddenState === "tab_deselected" &&
              event.visibility === "hidden",
            evidence: {
              observable:
                "host workspace active tab identity, queried independently of the induced action via getActiveTabId(workspaceId)",
              observation:
                "getActiveTabId(workspaceId) observed equal to the control tab id — the scenario tab is factually no longer the active tab after the induced selection",
            },
          },
          deselectFrontier,
        );
        return;
      }
      case "reselectTab": {
        if (!window) throw infrastructureInconclusive("tab reselection requires the host window");
        const reselectFrontier = await this.induceControl(
          capture,
          reviewRunId,
          "capture tab reselection",
          () => this.deps.selectTab?.(window, tabId),
        );
        await this.confirmControl(
          capture,
          reviewRunId,
          "capture tab reselection",
          {
            observe: () => this.deps.getActiveTabId?.(workspaceId) === tabId,
            event: (event) =>
              event.type === "tab_reselected" &&
              event.visibility === "visible" &&
              event.hiddenState === undefined,
          },
          reselectFrontier,
        );
        return;
      }
      case "minimizeWindow":
        await this.windowControl(capture, reviewRunId, step.type, "minimize", {
          state: (native) => native.minimized === true,
          eventType: "window_minimized",
          hiddenState: "window_minimized",
          visibility: "hidden",
          evidence: {
            observable:
              "host window state, queried independently of the induced action via getWindowState()",
            observation:
              "getWindowState() reports minimized === true — the host window is factually minimized after the induced minimize",
          },
        });
        return;
      case "restoreWindow":
        await this.windowControl(capture, reviewRunId, step.type, "restore", {
          state: (native) => native.minimized === false,
          eventType: "window_restored",
          visibility: "visible",
        });
        return;
      case "hideWindow":
        await this.windowControl(capture, reviewRunId, step.type, "hide", {
          state: (native) => native.visible === false,
          eventType: "window_hidden",
          hiddenState: "window_hidden",
          visibility: "hidden",
          evidence: {
            observable:
              "host window visibility, queried independently of the induced action via getWindowState()",
            observation:
              "getWindowState() reports visible === false — the host window is factually not visible after the induced hide",
          },
        });
        return;
      case "showWindow":
        await this.windowControl(capture, reviewRunId, step.type, "show", {
          state: (native) => native.visible === true,
          eventType: "window_shown",
          visibility: "visible",
        });
        return;
      case "suppressPanelWithOverlay": {
        if (!window)
          throw infrastructureInconclusive("overlay suppression requires the host window");
        // The induced overlay command resolves only after the renderer's
        // post-layout observation report (overlayPresent && suppressed) — an
        // observation produced by the renderer layout pipeline, independent of
        // the capture instrumentation. The report content is captured so the
        // confirmation can truthfully cite it as the independent observable.
        let overlayReport:
          | { controlId: string; active: boolean; overlayPresent: boolean; suppressed: boolean }
          | undefined;
        const suppressFrontier = await this.induceControl(
          capture,
          reviewRunId,
          "panel overlay suppression",
          async () => {
            if (!this.deps.setPanelOverlay) throw new Error("overlay control unavailable");
            const report = await this.deps.setPanelOverlay(window, step.controlId, true);
            overlayReport = report ?? undefined;
          },
        );
        await this.confirmHiddenControl(
          capture,
          reviewRunId,
          "panel overlay suppression",
          {
            observe: () => overlayReport !== undefined,
            event: (event) =>
              event.type === "panel_suppressed_by_overlay" &&
              event.hiddenState === "panel_suppressed_by_overlay" &&
              event.visibility === "hidden",
            evidence: {
              observable: `renderer post-layout observation report for controlId ${step.controlId} (overlayPresent && suppressed), produced by the renderer layout pipeline independently of the capture instrumentation`,
              observation:
                overlayReport !== undefined
                  ? `renderer reported overlayPresent=${String(overlayReport.overlayPresent)} suppressed=${String(overlayReport.suppressed)} for controlId ${overlayReport.controlId} after the induced suppression`
                  : `renderer post-layout report for controlId ${step.controlId} awaited inside the induced suppression command`,
            },
          },
          suppressFrontier,
        );
        return;
      }
      case "removePanelOverlay": {
        if (!window) throw infrastructureInconclusive("overlay removal requires the host window");
        const removalFrontier = await this.induceControl(
          capture,
          reviewRunId,
          "panel overlay removal",
          async () => {
            if (!this.deps.setPanelOverlay) throw new Error("overlay control unavailable");
            await this.deps.setPanelOverlay(window, step.controlId, false);
          },
        );
        await this.confirmControl(
          capture,
          reviewRunId,
          "panel overlay removal",
          {
            event: (event) =>
              event.type === "overlay_removed" &&
              event.visibility === "visible" &&
              event.hiddenState === undefined,
          },
          removalFrontier,
        );
        return;
      }
      case "switchConversation": {
        if (!window) {
          throw infrastructureInconclusive("conversation switching requires the host window");
        }
        // The induced focus command must return the renderer reverse-RPC
        // active conversation report token for the target conversation — the
        // productive composition awaits `waitForActiveConversationReport`
        // before producing it. A fire-and-forget implementation returns no
        // token and never confirms: immediate return is not evidence.
        let activeConversationReport:
          | { conversationId: string; reportedActive: boolean }
          | undefined;
        const switchFrontier = await this.induceControl(
          capture,
          reviewRunId,
          "active conversation switch",
          async () => {
            const report = await this.deps.focusConversation?.(window, step.conversationId);
            if (
              report !== undefined &&
              report.conversationId === step.conversationId &&
              report.reportedActive === true
            ) {
              activeConversationReport = report;
            }
          },
        );
        await this.confirmHiddenControl(
          capture,
          reviewRunId,
          "active conversation switch",
          {
            observe: () => activeConversationReport !== undefined,
            event: (event) =>
              event.type === "conversation_switched" &&
              event.visibility === "hidden" &&
              event.hiddenState === "conversation_switched" &&
              event.nextConversationId === step.conversationId,
            evidence: {
              observable: `renderer reverse-RPC active conversation report for conversationId ${step.conversationId} (waitForActiveConversationReport), produced by the renderer session state independently of the capture instrumentation`,
              observation: `the renderer reported conversationId ${step.conversationId} as the active conversation after the induced switch`,
            },
          },
          switchFrontier,
        );
        return;
      }
      case "resumeConversation": {
        if (!window) {
          throw infrastructureInconclusive("conversation resumption requires the host window");
        }
        const resumeFrontier = await this.induceControl(
          capture,
          reviewRunId,
          "original conversation resumption",
          () => this.deps.focusConversation?.(window, originalConversationId),
        );
        await this.confirmControl(
          capture,
          reviewRunId,
          "original conversation resumption",
          {
            event: (event) =>
              event.type === "conversation_resumed" &&
              event.visibility === "visible" &&
              event.hiddenState === undefined &&
              event.nextConversationId === originalConversationId,
          },
          resumeFrontier,
        );
        return;
      }
      case "checkpoint":
        await this.executeCheckpoint(step, capture, reviewRunId);
        return;
    }
  }

  /**
   * Induces a control action and returns the capture-event frontier taken
   * immediately before the action ran: confirmations must only accept events
   * with a sequence strictly after this frontier, because a matching event
   * already recorded before the action proves nothing about the action's own
   * effect. Events emitted synchronously by the action itself are never lost:
   * the frontier is the maximum sequence observed BEFORE the action began.
   */
  private async induceControl(
    capture: CaptureContext,
    reviewRunId: string,
    description: string,
    action: () => unknown | Promise<unknown>,
  ): Promise<number> {
    const frontier = this.captureEvents(capture).reduce(
      (max, event) =>
        typeof event.sequence === "number" && event.sequence > max ? event.sequence : max,
      0,
    );
    try {
      await action();
    } catch (error) {
      throw infrastructureInconclusive(
        `${description} could not be induced factually: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    this.trace("control_action_induced", {
      reviewRunId,
      captureSessionId: capture.captureSessionId,
      mechanism: description,
      frontierSequence: frontier,
    });
    return frontier;
  }

  private captureEvents(capture: CaptureContext): CaptureEvent[] {
    if (!this.deps.readCaptureEvents) {
      throw infrastructureInconclusive("capture event confirmation is unavailable");
    }
    return this.deps.readCaptureEvents(capture.captureDirectory);
  }

  private captureFrameIndex(capture: CaptureContext): Array<Record<string, unknown>> {
    if (!this.deps.readCaptureFrameIndex) {
      throw infrastructureInconclusive("capture frame index confirmation is unavailable");
    }
    return this.deps.readCaptureFrameIndex(capture.captureDirectory);
  }

  private async confirmControl(
    capture: CaptureContext,
    reviewRunId: string,
    description: string,
    input: {
      observe?: () => boolean | Promise<boolean>;
      event: (event: CaptureEvent) => boolean;
      evidence?: { observable: string; observation: string };
    },
    frontier: number,
  ): Promise<CaptureEvent> {
    if (input.observe) {
      await waitForFactualObservation(`${description} independent observable`, input.observe);
      this.trace("independent_observable_confirmed", {
        reviewRunId,
        captureSessionId: capture.captureSessionId,
        mechanism: description,
        ...(input.evidence !== undefined
          ? { observable: input.evidence.observable, observation: input.evidence.observation }
          : {}),
      });
    }
    let matched: CaptureEvent | undefined;
    await waitForFactualObservation(`${description} capture event`, () => {
      matched = this.captureEvents(capture).find(
        (event) =>
          event.reviewRunId === reviewRunId &&
          event.captureSessionId === capture.captureSessionId &&
          typeof event.sequence === "number" &&
          event.sequence > frontier &&
          input.event(event),
      );
      return matched !== undefined;
    });
    if (!matched) {
      throw infrastructureInconclusive(`${description} capture event was not factually confirmed`);
    }
    this.trace("capture_event_confirmed", {
      reviewRunId,
      captureSessionId: capture.captureSessionId,
      mechanism: description,
      eventType: matched.type,
      sequence: matched.sequence,
      videoOffsetMs: matched.videoOffsetMs,
    });
    return matched;
  }

  /**
   * Hidden-frame dwell: after a hidden induction is confirmed, the induced
   * state is factually held until the capture pipeline itself produces the
   * first frame inside the hidden interval — a `frame_captured` event with
   * hidden visibility whose sequence is posterior to the hidden transition
   * AND whose correlated frames/index.jsonl entry has a strictly greater
   * videoOffsetMs than the hidden event (packaging validates
   * `frame.videoOffsetMs > firstHidden.videoOffsetMs`; sequence alone is not
   * sufficient because same-millisecond collisions exist). A frame that
   * collides on the same millisecond never qualifies marginally: the wait
   * continues for a strictly posterior real frame. Nothing is fabricated,
   * forced, or filtered — the dwell only holds the already-induced state
   * until the real pipeline produces evidence, and any timeout fails closed
   * as infrastructure_inconclusive before restore/checkpoint/completion.
   */
  private async awaitHiddenFrameEvidence(
    capture: CaptureContext,
    reviewRunId: string,
    description: string,
    hiddenEvent: CaptureEvent,
  ): Promise<void> {
    const hiddenSequence = hiddenEvent.sequence;
    const hiddenOffset = hiddenEvent.videoOffsetMs;
    if (typeof hiddenSequence !== "number" || typeof hiddenOffset !== "number") {
      throw infrastructureInconclusive(
        `${description} hidden transition event lacks factual sequence/videoOffsetMs`,
      );
    }
    let qualifyingFrame: CaptureEvent | undefined;
    let qualifyingOffsetMs: number | undefined;
    await waitForFactualObservation(`${description} hidden-state capture frame`, () => {
      qualifyingFrame = this.captureEvents(capture).find((event) => {
        if (
          event.reviewRunId !== reviewRunId ||
          event.captureSessionId !== capture.captureSessionId ||
          event.type !== "frame_captured" ||
          event.visibility !== "hidden"
        ) {
          return false;
        }
        if (typeof event.sequence !== "number" || event.sequence <= hiddenSequence) {
          return false;
        }
        if (typeof event.detail !== "string" || !event.detail.startsWith("frames/")) {
          return false;
        }
        const frameName = event.detail.slice("frames/".length);
        const entry = this.captureFrameIndex(capture).find((row) => row.frame === frameName);
        if (
          entry !== undefined &&
          typeof entry.videoOffsetMs === "number" &&
          entry.videoOffsetMs > hiddenOffset
        ) {
          qualifyingOffsetMs = entry.videoOffsetMs;
          return true;
        }
        return false;
      });
      return qualifyingFrame !== undefined;
    });
    this.trace("hidden_frame_confirmed", {
      reviewRunId,
      captureSessionId: capture.captureSessionId,
      mechanism: description,
      frameDetail: qualifyingFrame?.detail,
      sequence: qualifyingFrame?.sequence,
      frameVideoOffsetMs: qualifyingOffsetMs,
      hiddenEventSequence: hiddenEvent.sequence,
      hiddenEventVideoOffsetMs: hiddenEvent.videoOffsetMs,
    });
  }

  /**
   * First-frame barrier: bounded wait for at least one factual captured frame
   * of the exact reviewRunId/captureSessionId, correlated to a real
   * frames/index.jsonl entry — the same strict correlation discipline as the
   * frame-sync checkpoints. Nothing is forced or fabricated and the capture
   * cadence is untouched; timeout or missing/corrupt correlation fails closed
   * as infrastructure_inconclusive BEFORE any fixture navigation.
   */
  private async awaitFirstCaptureFrame(
    capture: CaptureContext,
    reviewRunId: string,
  ): Promise<void> {
    if (this.firstCaptureFrameConfirmed) return;
    let confirmed: { sequence: number; videoOffsetMs: number; frame: string } | undefined;
    await waitForFactualObservation("first factual capture frame before fixture navigation", () => {
      confirmed = undefined;
      for (const event of this.captureEvents(capture)) {
        if (
          event.reviewRunId !== reviewRunId ||
          event.captureSessionId !== capture.captureSessionId ||
          event.type !== "frame_captured" ||
          typeof event.sequence !== "number" ||
          typeof event.detail !== "string" ||
          !event.detail.startsWith("frames/")
        ) {
          continue;
        }
        const frameName = event.detail.slice("frames/".length);
        const entry = this.captureFrameIndex(capture).find((row) => row.frame === frameName);
        if (entry === undefined || typeof entry.videoOffsetMs !== "number") {
          continue;
        }
        confirmed = {
          sequence: event.sequence,
          videoOffsetMs: entry.videoOffsetMs as number,
          frame: frameName,
        };
        break;
      }
      return confirmed !== undefined;
    });
    if (!confirmed) {
      throw infrastructureInconclusive("first capture frame was not factually confirmed");
    }
    const frame = confirmed as { sequence: number; videoOffsetMs: number; frame: string };
    this.firstCaptureFrameConfirmed = true;
    this.trace("first_capture_frame_confirmed", {
      reviewRunId,
      captureSessionId: capture.captureSessionId,
      sequence: frame.sequence,
      videoOffsetMs: frame.videoOffsetMs,
      frame: `frames/${frame.frame}`,
    });
  }

  /**
   * Fixture-control readiness barrier: bounded polling of the real target
   * document until the fixture control is factually installed — exact
   * committed fixture URL, `typeof globalThis.setHiddenViewFrameMarker ===
   * "function"`, and canvas corroboration — without ever executing the
   * mutating control during readiness. Module/deferred script execution may
   * settle after navigation commit, so this polls rather than checking once.
   * Timeout writes factual document diagnostics to the control trace before
   * failing closed as infrastructure_inconclusive BEFORE any mutation.
   */
  private async awaitFixtureControlReady(
    tabId: string,
    capture: CaptureContext,
    reviewRunId: string,
  ): Promise<void> {
    if (this.fixtureControlReady) return;
    if (!this.deps.probeFixtureDocument) {
      throw infrastructureInconclusive("fixture document probing is unavailable");
    }
    if (!this.lastFixtureUrl) {
      throw infrastructureInconclusive(
        "frame marker mutation requires a committed fixture navigation first",
      );
    }
    const fixtureUrl = this.lastFixtureUrl;
    let facts: Record<string, unknown> | undefined;
    const ready = (probe: Record<string, unknown> | undefined): boolean =>
      probe !== undefined &&
      probe.href === fixtureUrl &&
      probe.markerControlType === "function" &&
      typeof probe.canvasCount === "number" &&
      (probe.canvasCount as number) >= 1;
    try {
      await waitForFactualObservation("fixture control readiness", async () => {
        try {
          facts = await this.deps.probeFixtureDocument?.(tabId);
        } catch {
          facts = undefined;
        }
        return ready(facts);
      });
    } catch (error) {
      // Factual failure diagnostics: only directly observable document facts,
      // never fabricated console/network errors; unavailable facts omitted.
      if (facts !== undefined) {
        const diagnostic: Record<string, unknown> = {
          reviewRunId,
          captureSessionId: capture.captureSessionId,
          expectedFixtureUrl: fixtureUrl,
        };
        for (const key of [
          "href",
          "readyState",
          "title",
          "canvasCount",
          "scriptCount",
          "markerControlType",
          "markerGetterType",
          "markerValue",
          "markerResources",
        ]) {
          if (facts[key] !== undefined && facts[key] !== null) diagnostic[key] = facts[key];
        }
        this.trace("fixture_control_readiness_failed", diagnostic);
      } else {
        this.trace("fixture_control_readiness_failed", {
          reviewRunId,
          captureSessionId: capture.captureSessionId,
          expectedFixtureUrl: fixtureUrl,
          probeUnavailable: true,
        });
      }
      throw error;
    }
    if (!ready(facts)) {
      throw infrastructureInconclusive("fixture control readiness was not factually confirmed");
    }
    this.fixtureControlReady = true;
    const document: Record<string, unknown> = {};
    // Factual document evidence that satisfied the barrier — the observed
    // facts themselves, not just the expected fixture URL.
    for (const key of [
      "href",
      "readyState",
      "canvasCount",
      "markerControlType",
      "markerGetterType",
    ]) {
      if (facts?.[key] !== undefined) document[key] = facts[key];
    }
    this.trace("fixture_control_ready", {
      reviewRunId,
      captureSessionId: capture.captureSessionId,
      ...document,
    });
  }

  /**
   * Frame-synchronized checkpoint: a checkpoint is only registered after the
   * real capture pipeline produced frame evidence posterior to the frontier
   * that the checkpoint semantically follows.
   *
   * - `duringHidden`: the frontier is the hidden transition event itself —
   *   the qualifying frame must be hidden-visibility, posterior in sequence,
   *   correlated to a frames/index.jsonl entry whose videoOffsetMs is
   *   strictly greater than the hidden event's (packaging validates
   *   `frame.videoOffsetMs > firstHidden.videoOffsetMs`; sequence alone is
   *   insufficient because same-millisecond collisions exist). A frame
   *   colliding on the same millisecond never qualifies marginally.
   * - `beforeHidden`/`afterHidden`: the frontier is the checkpoint execution
   *   start, which is strictly posterior to the marker paint completing in
   *   the preceding `setFrameMarker` step (paint-factual via double-rAF).
   *   Because a capture already in flight can COMPLETE after the frontier
   *   without having STARTED after the paint, a single posterior frame event
   *   is not factual post-paint evidence. The capture owner serializes frame
   *   captures through `captureChain` — frame N+1 only begins after frame N
   *   completes — so requiring TWO posterior visible frames makes the second
   *   one factual post-paint evidence: the first completed after the
   *   frontier, therefore the second both started and completed after the
   *   paint. This conservative choice avoids inventing capture-start
   *   timestamps in the owner/product.
   *
   * Any timeout or absence fails closed as infrastructure_inconclusive
   * before the checkpoint is registered — nothing is fabricated, forced, or
   * filtered from the artifact.
   */
  private async executeCheckpoint(
    step: Extract<ReviewRunBrowserStep, { type: "checkpoint" }>,
    capture: CaptureContext,
    reviewRunId: string,
  ): Promise<void> {
    if (step.kind === "duringHidden") {
      const hiddenEvent = [...this.captureEvents(capture)]
        .reverse()
        .find(
          (event) =>
            event.reviewRunId === reviewRunId &&
            event.captureSessionId === capture.captureSessionId &&
            event.type !== "frame_captured" &&
            event.visibility === "hidden",
        );
      if (!hiddenEvent) {
        throw infrastructureInconclusive(
          "duringHidden checkpoint requires a factually confirmed hidden transition",
        );
      }
      await this.awaitHiddenFrameEvidence(
        capture,
        reviewRunId,
        "duringHidden checkpoint",
        hiddenEvent,
      );
    } else {
      const frontier = this.captureEvents(capture).reduce(
        (max, event) =>
          typeof event.sequence === "number" && event.sequence > max ? event.sequence : max,
        0,
      );
      let qualifyingFrames: Array<{
        sequence: number;
        videoOffsetMs: number;
        frame: string;
      }> = [];
      await waitForFactualObservation(`${step.kind} checkpoint post-paint capture frames`, () => {
        qualifyingFrames = [];
        for (const event of this.captureEvents(capture)) {
          if (
            event.reviewRunId !== reviewRunId ||
            event.captureSessionId !== capture.captureSessionId ||
            event.type !== "frame_captured" ||
            event.visibility !== "visible"
          ) {
            continue;
          }
          if (typeof event.sequence !== "number" || event.sequence <= frontier) {
            continue;
          }
          if (typeof event.detail !== "string" || !event.detail.startsWith("frames/")) {
            continue;
          }
          const frameName = event.detail.slice("frames/".length);
          const entry = this.captureFrameIndex(capture).find((row) => row.frame === frameName);
          if (entry === undefined || typeof entry.videoOffsetMs !== "number") {
            continue;
          }
          qualifyingFrames.push({
            sequence: event.sequence,
            videoOffsetMs: entry.videoOffsetMs as number,
            frame: frameName,
          });
        }
        return qualifyingFrames.length >= 2;
      });
      // Record the exact frame correlations that authorize this checkpoint in
      // the control trace: both post-frontier visible frames with their real
      // index videoOffsetMs — the factual basis of the conservative in-flight
      // invariant documented above.
      this.trace("checkpoint_frame_correlation", {
        reviewRunId,
        captureSessionId: capture.captureSessionId,
        kind: step.kind,
        frontierSequence: frontier,
        frames: qualifyingFrames.slice(0, 2),
      });
    }
    this.deps.checkpoint(reviewRunId, step.kind, step.frameMarker);
    this.trace("checkpoint_emitted", {
      reviewRunId,
      captureSessionId: capture.captureSessionId,
      kind: step.kind,
      frameMarker: step.frameMarker,
    });
  }

  private async confirmHiddenControl(
    capture: CaptureContext,
    reviewRunId: string,
    description: string,
    input: {
      observe?: () => boolean | Promise<boolean>;
      event: (event: CaptureEvent) => boolean;
      evidence?: { observable: string; observation: string };
    },
    frontier: number,
  ): Promise<void> {
    const hiddenEvent = await this.confirmControl(
      capture,
      reviewRunId,
      description,
      input,
      frontier,
    );
    // Measurement metadata consumption of the capture-owner annotation API:
    // the hidden transition was factually confirmed by frontier-scoped capture
    // instrumentation plus the independent host-state observation, so the
    // confirmation is annotated onto the artifact event before finalize with
    // the exact adjudicated mechanism for the hidden transition type. Nothing
    // is invented: the annotation records exactly the confirmation that
    // already ran, restore/visible events are never annotated here, and any
    // rejection fails closed before checkpoint/restore/completion.
    if (this.deps.annotateHiddenConfirmation) {
      const mechanism = HIDDEN_INDUCTION_MECHANISM[hiddenEvent.type as string];
      if (!mechanism) {
        throw infrastructureInconclusive(
          `${description} hidden event type ${String(hiddenEvent.type)} has no adjudicated annotation mechanism`,
        );
      }
      try {
        this.deps.annotateHiddenConfirmation({
          reviewRunId,
          captureSessionId: capture.captureSessionId,
          sequence: hiddenEvent.sequence as number,
          confirmation: {
            mechanism,
            evidence: (() => {
              // independentObservable: true must never rest on the capture
              // pipeline observing itself — every hidden induction carries an
              // explicit evidence descriptor naming its concrete independent
              // observable (host-state query or renderer observation report).
              if (input.evidence === undefined) {
                throw infrastructureInconclusive(
                  `${description} hidden confirmation has no concrete independent observable evidence descriptor`,
                );
              }
              return input.evidence;
            })(),
            independentObservable: true,
            confirmed: true,
            reviewRunId,
            captureSessionId: capture.captureSessionId,
            reference: {
              eventType: hiddenEvent.type,
              sequence: hiddenEvent.sequence,
              videoOffsetMs: hiddenEvent.videoOffsetMs,
              ...(input.observe !== undefined
                ? {
                    externalObservable:
                      input.evidence?.observable ?? `${description} independent observable`,
                  }
                : {}),
            },
          },
        });
      } catch (error) {
        throw infrastructureInconclusive(
          `${description} factual confirmation could not be annotated: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      this.trace("hidden_confirmation_annotated", {
        reviewRunId,
        captureSessionId: capture.captureSessionId,
        mechanism,
        eventType: hiddenEvent.type,
        sequence: hiddenEvent.sequence,
      });
    }
    await this.awaitHiddenFrameEvidence(capture, reviewRunId, description, hiddenEvent);
  }

  private async windowControl(
    capture: CaptureContext,
    reviewRunId: string,
    description: string,
    action: "minimize" | "restore" | "hide" | "show",
    expected: {
      state(native: NativeWindowState): boolean;
      eventType: string;
      hiddenState?: string;
      visibility: "hidden" | "visible";
      evidence?: { observable: string; observation: string };
    },
  ): Promise<void> {
    const frontier = await this.induceControl(capture, reviewRunId, description, async () => {
      if (!this.deps.windowControl) throw new Error("native window control unavailable");
      await this.deps.windowControl(action);
    });
    const confirm = (
      expected.visibility === "hidden" ? this.confirmHiddenControl : this.confirmControl
    ).bind(this);
    await confirm(
      capture,
      reviewRunId,
      description,
      {
        observe: async () => {
          if (!this.deps.getWindowState) return false;
          return expected.state(await this.deps.getWindowState());
        },
        ...(expected.evidence !== undefined ? { evidence: expected.evidence } : {}),
        event: (event) =>
          event.type === expected.eventType &&
          event.visibility === expected.visibility &&
          (expected.hiddenState === undefined
            ? event.hiddenState === undefined
            : event.hiddenState === expected.hiddenState),
      },
      frontier,
    );
  }

  private closeTab(tabId: string): void {
    this.deps.closeTab(tabId);
  }

  private transition(
    scope: ReviewExecutionScope,
    change: ReviewLifecycleChange,
    final?: { window: BrowserWindowType; summary: string },
  ): void {
    const run = this.deps.lifecycle.getRun(scope);
    const transition = {
      id: `review-browser-runner-${scope.runId}-${change.type}-${run.lifecycleSequence + 1}`,
      afterSequence: run.lifecycleSequence,
      change,
    };
    const delivery = this.deps.delivery;
    if (!delivery || !final) {
      this.deps.lifecycle.transition(scope, transition);
      return;
    }
    delivery.finalizeRun(scope, transition, {
      resultId: `review:${scope.runId}`,
      summary: final.summary,
    });
    try {
      const published = delivery.publish(scope);
      if (published.shouldNotify)
        final.window.webContents.send(IPC_CHANNELS.agentEvent, published.event);
    } catch (error) {
      console.warn(
        "[modus] Could not notify the origin of the committed browser review result.",
        error,
      );
    }
  }

  private transitionFailure(
    scope: ReviewExecutionScope,
    change: ReviewLifecycleChange,
    window: BrowserWindowType,
    summary: string,
  ): void {
    try {
      this.transition(scope, change, { window, summary });
    } catch (transitionError) {
      console.warn(
        "[modus] Could not record ReviewRun browser-runner lifecycle failure.",
        transitionError,
      );
    }
  }
}

export function createReviewRunBrowserRunner(input: {
  artifactRoot: string;
  lifecycle?: RunnerLifecycle;
  execution?: ReviewExecutionStore;
  coordinator?: RunnerCoordinator;
}): ReviewRunBrowserRunner {
  const execution = input.execution ?? new ProductionReviewExecutionStore();
  return new ReviewRunBrowserRunner({
    lifecycle: input.lifecycle ?? new ProductionReviewLedgerStore(),
    delivery: new ReviewDeliveryStore(),
    coordinator:
      input.coordinator ??
      new ReviewRunCaptureCoordinator({
        execution,
        artifactStore: new ReviewArtifactStore(input.artifactRoot),
      }),
    createTab: createBrowserTab,
    navigate: navigateBrowser,
    hideTab: hideBrowserTab,
    showTab: showBrowserTab,
    closeTab: closeBrowserTab,
    checkpoint: (reviewRunId, kind, frameMarker) =>
      reviewRunCaptureRegistry.checkpointForRun(reviewRunId, kind, frameMarker),
    selectTab: (window, tabId) => selectBrowserTab(window, tabId),
    setFrameMarker: (tabId, frameMarker) => setHiddenViewFrameMarker(tabId, frameMarker),

    probeFixtureDocument: (tabId) => probeHiddenViewFixtureDocument(tabId),
    readCaptureEvents: readProductionCaptureEvents,
    readCaptureFrameIndex: readProductionCaptureFrameIndex,
    annotateHiddenConfirmation: (input) =>
      reviewRunCaptureRegistry.annotateHiddenEventConfirmation(
        input.reviewRunId,
        input.captureSessionId,
        { sequence: input.sequence, confirmation: input.confirmation },
      ),
    isTabVisible: (tabId) => {
      const view = getTab(tabId)?.view as { isVisible?: () => boolean } | undefined;
      return view?.isVisible?.();
    },
    getActiveTabId: (workspaceId) => workspaceActiveTab(workspaceId)?.info.id,
    windowControl: async (action) => {
      if (action === "minimize") await minimizeNativeWindow();
      else if (action === "restore") await restoreNativeWindow();
      else if (action === "hide") await hideNativeWindow();
      else await showNativeWindow();
    },
    getWindowState: () => getNativeWindowState(),
    waitForMeasuredBounds: (tabId, timeoutMs) =>
      waitForMeasuredBrowserBoundsInFreshEpoch(tabId, timeoutMs),
    waitForCaptureSurfaceSettled: (tabId) =>
      waitForBrowserTabFirstLoadPaint(tabId, { expectedUrl: REVIEW_MEASUREMENT_SURFACE_URL }),
    setPanelOverlay: (window, controlId, active) =>
      setReviewHiddenOverlayActive({ window, controlId, active }),
    focusConversation: async (window, conversationId) => {
      // Await the renderer reverse-RPC report that the target conversation
      // became active before producing the confirmation token — a
      // fire-and-forget send alone is not factual evidence of the switch.
      await reviewRunCaptureRegistry.waitForActiveConversationReport(conversationId, () => {
        window.webContents.send(IPC_CHANNELS.agentFocusSession, conversationId);
      });
      return { conversationId, reportedActive: true };
    },
  });
}
