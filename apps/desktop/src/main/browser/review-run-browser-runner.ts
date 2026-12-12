import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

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
  readCaptureEvents?(captureDirectory: string): CaptureEvent[];
  isTabVisible?(tabId: string): boolean | undefined;
  getActiveTabId?(workspaceId: string): string | undefined;
  windowControl?(action: "minimize" | "restore" | "hide" | "show"): Promise<void>;
  getWindowState?(): Promise<NativeWindowState>;
  waitForMeasuredBounds?(tabId: string, timeoutMs?: number): Promise<BrowserBounds>;
  waitForCaptureSurfaceSettled?(tabId: string): Promise<void>;
  setPanelOverlay?(window: BrowserWindowType, controlId: string, active: boolean): Promise<void>;
  focusConversation?(window: BrowserWindowType, conversationId: string): void;
};

function readProductionCaptureEvents(captureDirectory: string): CaptureEvent[] {
  const path = join(captureDirectory, "events.jsonl");
  if (!existsSync(path)) return [];
  const text = readFileSync(path, "utf8").trim();
  if (!text) return [];
  return text.split("\n").map((line) => JSON.parse(line) as CaptureEvent);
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
  constructor(private readonly deps: RunnerDeps) {}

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
        if (window) {
          await this.deps.navigate({ window, workspaceId, tabId, url: step.url });
        } else {
          await this.deps.navigate({ workspaceId, tabId, url: step.url });
        }
        return;
      case "setFrameMarker":
        await this.induceControl(capture, "hidden-view frame marker update", async () => {
          if (!this.deps.setFrameMarker) throw new Error("frame marker control unavailable");
          await this.deps.setFrameMarker(tabId, step.frameMarker);
        });
        return;
      case "hide": {
        const hideFrontier = await this.induceControl(capture, "native view hide", () =>
          this.deps.hideTab(tabId),
        );
        await this.confirmControl(
          capture,
          reviewRunId,
          "native_set_visible_false hidden",
          {
            observe: () => this.deps.isTabVisible?.(tabId) === false,
            event: (event) =>
              event.type === "native_set_visible_false" &&
              event.hiddenState === "native_set_visible_false" &&
              event.visibility === "hidden",
          },
          hideFrontier,
        );
        return;
      }
      case "show": {
        if (!window) throw infrastructureInconclusive("native view show requires the host window");
        const showFrontier = await this.induceControl(capture, "native view show", () =>
          this.deps.showTab(window, tabId, step.bounds),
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
        const deselectFrontier = await this.induceControl(capture, "host tab deselection", () =>
          this.deps.selectTab?.(window, controlTabId),
        );
        await this.confirmControl(
          capture,
          reviewRunId,
          "host tab deselection",
          {
            observe: () => this.deps.getActiveTabId?.(workspaceId) === controlTabId,
            event: (event) =>
              event.type === "tab_deselected" &&
              event.hiddenState === "tab_deselected" &&
              event.visibility === "hidden",
          },
          deselectFrontier,
        );
        return;
      }
      case "reselectTab": {
        if (!window) throw infrastructureInconclusive("tab reselection requires the host window");
        const reselectFrontier = await this.induceControl(capture, "capture tab reselection", () =>
          this.deps.selectTab?.(window, tabId),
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
        const suppressFrontier = await this.induceControl(
          capture,
          "panel overlay suppression",
          async () => {
            if (!this.deps.setPanelOverlay) throw new Error("overlay control unavailable");
            await this.deps.setPanelOverlay(window, step.controlId, true);
          },
        );
        await this.confirmControl(
          capture,
          reviewRunId,
          "panel overlay suppression",
          {
            event: (event) =>
              event.type === "panel_suppressed_by_overlay" &&
              event.hiddenState === "panel_suppressed_by_overlay" &&
              event.visibility === "hidden",
          },
          suppressFrontier,
        );
        return;
      }
      case "removePanelOverlay": {
        if (!window) throw infrastructureInconclusive("overlay removal requires the host window");
        const removalFrontier = await this.induceControl(
          capture,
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
        const switchFrontier = await this.induceControl(capture, "active conversation switch", () =>
          this.deps.focusConversation?.(window, step.conversationId),
        );
        await this.confirmControl(
          capture,
          reviewRunId,
          "active conversation switch",
          {
            event: (event) =>
              event.type === "conversation_switched" &&
              event.visibility === "hidden" &&
              event.hiddenState === "conversation_switched" &&
              event.nextConversationId === step.conversationId,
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
        this.deps.checkpoint(reviewRunId, step.kind, step.frameMarker);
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
    return frontier;
  }

  private captureEvents(capture: CaptureContext): CaptureEvent[] {
    if (!this.deps.readCaptureEvents) {
      throw infrastructureInconclusive("capture event confirmation is unavailable");
    }
    return this.deps.readCaptureEvents(capture.captureDirectory);
  }

  private async confirmControl(
    capture: CaptureContext,
    reviewRunId: string,
    description: string,
    input: {
      observe?: () => boolean | Promise<boolean>;
      event: (event: CaptureEvent) => boolean;
    },
    frontier: number,
  ): Promise<void> {
    if (input.observe) {
      await waitForFactualObservation(`${description} independent observable`, input.observe);
    }
    await waitForFactualObservation(`${description} capture event`, () =>
      this.captureEvents(capture).some(
        (event) =>
          event.reviewRunId === reviewRunId &&
          event.captureSessionId === capture.captureSessionId &&
          typeof event.sequence === "number" &&
          event.sequence > frontier &&
          input.event(event),
      ),
    );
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
    },
  ): Promise<void> {
    const frontier = await this.induceControl(capture, description, async () => {
      if (!this.deps.windowControl) throw new Error("native window control unavailable");
      await this.deps.windowControl(action);
    });
    await this.confirmControl(
      capture,
      reviewRunId,
      description,
      {
        observe: async () => {
          if (!this.deps.getWindowState) return false;
          return expected.state(await this.deps.getWindowState());
        },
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
    readCaptureEvents: readProductionCaptureEvents,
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
    focusConversation: (window, conversationId) => {
      window.webContents.send(IPC_CHANNELS.agentFocusSession, conversationId);
    },
  });
}
