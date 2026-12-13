import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { BrowserWindow as BrowserWindowType } from "electron";
import { describe, expect, it, vi } from "vitest";
import type { ReviewDeliveryResult } from "../../shared/review-delivery";
import type { ReviewExecutionScope } from "../agent/review-execution-store";
import type { ReviewExecutionStatus, ReviewLifecycleChange } from "../agent/review-ledger-store";
import { ReviewRunHiddenViewRawFinalizer } from "./review-hidden-view-raw-finalizer";
import { ReviewRunBrowserRunner } from "./review-run-browser-runner";

const scope: ReviewExecutionScope = {
  runId: "review-run-1",
  originSessionId: "origin-session-1",
  originAgentRunId: "origin-agent-run-1",
  sourceSnapshotId: "source-snapshot-1",
  sessionScope: "session-scope-1",
};

const runtime = {
  installationId: "installation-1",
  compatibleProfileKey: "hidden-view-linux-x64",
  platform: "linux-x64",
  ownership: "managed",
} as const;

function harness() {
  const harnessState: { navigatedUrl?: string } = {};
  const events: string[] = [];
  let lifecycleSequence = 1;
  let executionStatus: ReviewExecutionStatus = "running";
  const lifecycle = {
    getRun: () => ({ executionStatus, lifecycleSequence, workspaceId: "workspace-1" }),
    transition: (
      _scope: ReviewExecutionScope,
      input: { afterSequence: number; change: ReviewLifecycleChange },
    ) => {
      expect(input.afterSequence).toBe(lifecycleSequence);
      events.push(`transition:${input.change.type}`);
      lifecycleSequence += 1;
      if (input.change.type === "execution_settled") executionStatus = "collecting";
      if (input.change.type === "collection_completed") executionStatus = "completed";
      if (input.change.type.endsWith("failed")) executionStatus = "failed";
    },
  };
  const beginInputs: unknown[] = [];
  const coordinator = {
    begin: async (input: unknown) => {
      beginInputs.push(input);
      events.push("begin");
      return { captureSessionId: "capture-1", captureDirectory: "capture-dir" };
    },
    complete: async () => {
      events.push("complete");
      return {
        captureDirectory: "capture-dir",
        packageResult: { evidencePackage: true },
        artifactReferences: ["video", "trace"],
      };
    },
    cancel: async () => {
      events.push("cancel");
    },
  };
  let tabVisible = true;
  const captureEvents: Array<Record<string, unknown>> = [];
  const frameIndexRows: Array<Record<string, unknown>> = [];
  let captureClockMs = 1_000;
  let frameCounter = 0;
  const emitCaptureEvent = (
    type: string,
    visibility: string,
    hiddenState?: string,
    extra: Record<string, unknown> = {},
  ) => {
    captureClockMs += 10;
    captureEvents.push({
      // The production capture owner assigns a monotonic sequence and a
      // videoOffsetMs timestamp to every event; confirmations are
      // frontier-scoped against the sequence and the hidden-frame dwell
      // correlates videoOffsetMs with the frames index.
      sequence: captureEvents.length + 1,
      videoOffsetMs: captureClockMs,
      type,
      visibility,
      reviewRunId: scope.runId,
      captureSessionId: "capture-1",
      ...(hiddenState ? { hiddenState } : {}),
      ...extra,
    });
    return captureEvents.at(-1) as Record<string, unknown>;
  };
  const emitHiddenFrame = (input: { offsetMsDelta?: number; visibility?: string } = {}) => {
    frameCounter += 1;
    const name = `frame-${frameCounter}.png`;
    // The real pipeline's frame lands strictly after the hidden transition;
    // the index entry is what packaging validates for videoOffsetMs ordering.
    captureClockMs += input.offsetMsDelta ?? 5;
    frameIndexRows.push({ frame: name, videoOffsetMs: captureClockMs });
    emitCaptureEvent("frame_captured", input.visibility ?? "hidden", undefined, {
      detail: `frames/${name}`,
    });
  };
  const captureEvent = (type: string, visibility: string, hiddenState?: string) => {
    return emitCaptureEvent(type, visibility, hiddenState);
  };
  // Continuous frame pump with production-parity visibility derivation: the
  // real capture owner captures frames on an interval and labels each with
  // the visibility of the latest non-frame transition. Tests that need
  // frame-starvation control the pump explicitly.
  let framePumpActive = true;
  let framePumpVisibilityOverride: string | undefined;
  const framePump = setInterval(() => {
    if (!framePumpActive) return;
    const lastTransition = [...captureEvents]
      .reverse()
      .find((event) => event.type !== "frame_captured");
    const visibility = framePumpVisibilityOverride ?? lastTransition?.visibility ?? "visible";
    emitHiddenFrame({ visibility: visibility as string });
  }, 15);
  framePump.unref?.();
  const stopFramePump = () => {
    framePumpActive = false;
  };
  const deps: ConstructorParameters<typeof ReviewRunBrowserRunner>[0] = {
    lifecycle,
    coordinator,
    createTab: (() => {
      let created = 0;
      return () => {
        events.push("createTab");
        created += 1;
        return { id: `tab-${created}` };
      };
    })(),
    navigate: async (input: { url: string }) => {
      events.push("navigate");
      harnessState.navigatedUrl = input.url;
    },
    probeFixtureDocument: async () => ({
      href: harnessState.navigatedUrl,
      readyState: "complete",
      title: "fixture",
      markerControlType: "function",
      markerGetterType: "function",
      canvasCount: 1,
      scriptCount: 2,
      markerValue: 0,
      markerResources: [],
    }),
    hideTab: () => {
      events.push("hide");
      tabVisible = false;
      captureEvent("native_set_visible_false", "hidden", "native_set_visible_false");
    },
    showTab: () => {
      events.push("show");
      tabVisible = true;
      captureEvent("view_shown", "visible");
    },
    closeTab: () => {
      events.push("close");
    },
    checkpoint: () => {
      events.push("checkpoint");
    },
    readCaptureEvents: () => captureEvents,
    readCaptureFrameIndex: () => frameIndexRows,
    isTabVisible: () => tabVisible,
  };
  return {
    beginInputs,
    captureEvent,
    captureEvents,
    emitCaptureEvent,
    emitHiddenFrame,
    frameIndexRows,
    framePump,
    stopFramePump,
    setFramePumpVisibilityOverride: (visibility: string | undefined) => {
      framePumpVisibilityOverride = visibility;
    },
    events,
    coordinator,
    deps,
    runner: new ReviewRunBrowserRunner(deps),
  };
}

const input = {
  scope,
  attemptId: "attempt-1",
  conversationId: "conversation-1",
  captureRoot: "capture-root",
  runtime,
  steps: [],
};

describe("ReviewRunBrowserRunner", () => {
  it("commits the capture result before notifying its origin session", async () => {
    const { deps, events, runner } = harness();
    const result: ReviewDeliveryResult = {
      schemaVersion: 1,
      resultId: `review:${scope.runId}`,
      runId: scope.runId,
      originSessionId: scope.originSessionId,
      originAgentRunId: scope.originAgentRunId,
      sourceSnapshotId: scope.sourceSnapshotId,
      originMessageId: "origin-message",
      attemptId: input.attemptId,
      executionStatus: "completed",
      reviewVerdict: "pending",
      coverageStatus: "planned",
      testVerdict: "not_run",
      evidenceStatus: "pending",
      summary: "Browser execution and evidence collection finished.",
      artifactRefs: [],
      persistedAt: "now",
    };
    const event = {
      type: "review.result" as const,
      sessionId: scope.originSessionId,
      runId: scope.originAgentRunId,
      eventCursor: 42,
      result,
    };
    const finalizeRun = vi.fn(() => {
      events.push("seal");
      return result;
    });
    const publish = vi.fn(() => {
      events.push("publish");
      return { event, shouldNotify: true };
    });
    deps.delivery = { finalizeRun, publish };
    const send = vi.fn(() => events.push("notify"));
    await runner.run({
      ...input,
      conversationId: "different-visible-conversation",
      window: { webContents: { send } } as unknown as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
    });

    expect(finalizeRun).toHaveBeenCalledWith(
      scope,
      expect.objectContaining({ change: { type: "collection_completed" } }),
      { resultId: result.resultId, summary: result.summary },
    );
    expect(publish).toHaveBeenCalledExactlyOnceWith(scope);
    expect(send).toHaveBeenCalledExactlyOnceWith("agent:event", event);
    expect(events.slice(-6)).toEqual([
      "complete",
      "transition:execution_settled",
      "close",
      "seal",
      "publish",
      "notify",
    ]);
  });

  it("starts capture before browser mutation and finalizes imports before collection completion", async () => {
    const { events, runner } = harness();
    const result = await runner.run({
      ...input,
      window: {} as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      steps: [
        { type: "checkpoint", kind: "beforeHidden", frameMarker: 1 },
        { type: "navigate", url: "https://example.test/start" },
        { type: "hide" },
        { type: "checkpoint", kind: "duringHidden", frameMarker: 2 },
        { type: "show", bounds: { x: 0, y: 0, width: 800, height: 600 } },
        { type: "checkpoint", kind: "afterHidden", frameMarker: 3 },
      ],
    });

    expect(result).toMatchObject({
      tabId: "tab-1",
      captureSessionId: "capture-1",
      captureDirectory: "capture-dir",
      packageResult: { evidencePackage: true },
      artifactReferences: ["video", "trace"],
    });
    expect(events).toEqual([
      "createTab",
      "show",
      "begin",
      "checkpoint",
      "navigate",
      "hide",
      "checkpoint",
      "show",
      "checkpoint",
      "complete",
      "transition:execution_settled",
      "close",
      "transition:collection_completed",
    ]);
  });

  it("cancels capture and records infrastructure failure when a browser step fails", async () => {
    const { deps, events, runner } = harness();
    deps.navigate = async () => {
      events.push("navigate");
      throw new Error("navigation failed");
    };

    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
        steps: [{ type: "navigate", url: "https://example.test" }],
      }),
    ).rejects.toThrow("navigation failed");
    expect(events).toEqual([
      "createTab",
      "show",
      "begin",
      "navigate",
      "cancel",
      "transition:execution_infrastructure_failed",
      "close",
    ]);
  });

  it("does not cancel again when completion already owned capture settlement", async () => {
    const { coordinator, events, runner } = harness();
    coordinator.complete = async () => {
      events.push("complete");
      throw new Error("import failed");
    };

    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      }),
    ).rejects.toThrow("import failed");
    expect(events).toEqual([
      "createTab",
      "show",
      "begin",
      "complete",
      "transition:execution_infrastructure_failed",
      "close",
    ]);
    expect(events).not.toContain("cancel");
  });

  it("closes the created tab and records infrastructure failure when capture cannot begin", async () => {
    const { coordinator, events, runner } = harness();
    coordinator.begin = async () => {
      events.push("begin");
      throw new Error("runtime not ready");
    };

    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      }),
    ).rejects.toThrow("runtime not ready");
    expect(events).toEqual([
      "createTab",
      "show",
      "begin",
      "transition:execution_infrastructure_failed",
      "close",
    ]);
    expect(events).not.toContain("navigate");
    expect(events).not.toContain("cancel");
  });
  it("links the raw hidden-view finalizer when measured hidden-view input is supplied", async () => {
    const { beginInputs, runner } = harness();
    const tracePath = "/tmp/trace.jsonl";

    await runner.run({
      ...input,
      window: {} as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      hiddenView: {
        hiddenState: "window_minimized",
        tracePath,
      },
    });

    expect(beginInputs[0]).toMatchObject({
      finalizer: expect.any(Object),
    });
    expect((beginInputs[0] as { finalizer?: object }).finalizer).toBeInstanceOf(
      ReviewRunHiddenViewRawFinalizer,
    );
  });

  it("confirms host tab deselection/reselection through factual host state and capture events", async () => {
    const { captureEvent, deps, runner } = harness();
    let activeTabId = "tab-2";
    deps.selectTab = (_window, tabId) => {
      activeTabId = tabId;
      captureEvent(
        tabId === "tab-2" ? "tab_reselected" : "tab_deselected",
        tabId === "tab-2" ? "visible" : "hidden",
        tabId === "tab-2" ? undefined : "tab_deselected",
      );
    };
    deps.getActiveTabId = () => activeTabId;

    const result = await runner.run({
      ...input,
      window: {} as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      controlTab: true,
      steps: [{ type: "deselectTab" }, { type: "reselectTab" }],
    });

    expect(result.tabId).toBe("tab-2");
  });

  it("confirms native window minimize/restore through native state and capture events", async () => {
    const { captureEvent, deps, runner } = harness();
    const nativeState = { minimized: false, visible: true };
    deps.windowControl = async (action) => {
      nativeState.minimized = action === "minimize";
      captureEvent(
        action === "minimize" ? "window_minimized" : "window_restored",
        action === "minimize" ? "hidden" : "visible",
        action === "minimize" ? "window_minimized" : undefined,
      );
    };
    deps.getWindowState = async () => nativeState;

    await runner.run({
      ...input,
      window: {} as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      steps: [{ type: "minimizeWindow" }, { type: "restoreWindow" }],
    });
  });

  it("confirms native window hide/show through native state and capture events", async () => {
    const { captureEvent, deps, runner } = harness();
    const nativeState = { minimized: false, visible: true };
    deps.windowControl = async (action) => {
      nativeState.visible = action !== "hide";
      captureEvent(
        action === "hide" ? "window_hidden" : "window_shown",
        action === "hide" ? "hidden" : "visible",
        action === "hide" ? "window_hidden" : undefined,
      );
    };
    deps.getWindowState = async () => nativeState;

    await runner.run({
      ...input,
      window: {} as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      steps: [{ type: "hideWindow" }, { type: "showWindow" }],
    });
  });

  it("confirms overlay suppression/removal through capture events after factual renderer observation", async () => {
    const { captureEvent, deps, runner } = harness();
    deps.setPanelOverlay = async (_window, controlId, active) => {
      captureEvent(
        active ? "panel_suppressed_by_overlay" : "overlay_removed",
        active ? "hidden" : "visible",
        active ? "panel_suppressed_by_overlay" : undefined,
      );
      return { controlId, active, overlayPresent: active, suppressed: active };
    };

    await runner.run({
      ...input,
      window: {} as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      steps: [
        { type: "suppressPanelWithOverlay", controlId: "overlay-1" },
        { type: "removePanelOverlay", controlId: "overlay-1" },
      ],
    });
  });

  it("confirms conversation switch/resume through correlated capture events", async () => {
    const { captureEvent, deps, runner } = harness();
    deps.focusConversation = async (_window, conversationId) => {
      const emitted = captureEvent(
        conversationId === input.conversationId ? "conversation_resumed" : "conversation_switched",
        conversationId === input.conversationId ? "visible" : "hidden",
        conversationId === input.conversationId ? undefined : "conversation_switched",
      );
      if (emitted) emitted.nextConversationId = conversationId;
      return { conversationId, reportedActive: true };
    };

    await runner.run({
      ...input,
      window: {} as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      steps: [
        { type: "switchConversation", conversationId: "conversation-alt" },
        { type: "resumeConversation" },
      ],
    });
  });

  it("fails infrastructure-inconclusive when factual confirmation is absent", async () => {
    const { runner } = harness();
    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
        steps: [{ type: "minimizeWindow" }],
      }),
    ).rejects.toMatchObject({ classification: "infrastructure_inconclusive" });
  });

  it("uses renderer-measured layout bounds before showing the capture tab or starting capture", async () => {
    const { deps, events, runner } = harness();
    deps.waitForMeasuredBounds = async () => ({ x: 0, y: 0, width: 800, height: 600 });

    await runner.run({
      ...input,
      window: {} as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
    });

    expect(events.slice(0, 3)).toEqual(["createTab", "show", "begin"]);
  });

  it("fails closed before capture when renderer-measured bounds diverge from provisioned facts", async () => {
    const { deps, events, runner } = harness();
    deps.waitForMeasuredBounds = async () => ({ x: 0, y: 0, width: 801, height: 600 });

    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    expect(events).not.toContain("show");
    expect(events).not.toContain("begin");
  });

  it("creates the scenario tab on the measurement hash URL when measured bounds verification is active", async () => {
    const { deps, runner } = harness();
    const createInputs: Array<Record<string, unknown>> = [];
    const originalCreate = deps.createTab;
    deps.createTab = (window, input) => {
      createInputs.push(input as Record<string, unknown>);
      return originalCreate(window, input);
    };
    deps.waitForMeasuredBounds = async () => ({ x: 0, y: 0, width: 800, height: 600 });

    await runner.run({
      ...input,
      window: {} as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
    });

    const scenarioInput = createInputs.at(-1);
    expect(scenarioInput?.url).toBe("about:blank#rev003-browser-surface-measurement");
  });

  it("creates the scenario tab without the measurement URL when measured bounds verification is inactive", async () => {
    const { deps, runner } = harness();
    const createInputs: Array<Record<string, unknown>> = [];
    const originalCreate = deps.createTab;
    deps.createTab = (window, input) => {
      createInputs.push(input as Record<string, unknown>);
      return originalCreate(window, input);
    };

    await runner.run({
      ...input,
      window: {} as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
    });

    const scenarioInput = createInputs.at(-1);
    expect(scenarioInput && "url" in scenarioInput).toBe(false);
  });

  it("orders createTab, measured-bounds wait, capture begin and fixture navigation factually", async () => {
    const { deps, events, runner } = harness();
    deps.waitForMeasuredBounds = async () => {
      events.push("measure");
      return { x: 0, y: 0, width: 800, height: 600 };
    };

    await runner.run({
      ...input,
      window: {} as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      steps: [{ type: "navigate", url: "http://127.0.0.1/fixture/index.html" }],
    });

    const createOrder = events.indexOf("createTab");
    const measureOrder = events.indexOf("measure");
    const beginOrder = events.indexOf("begin");
    const navigateOrder = events.indexOf("navigate");
    expect(createOrder).toBeGreaterThanOrEqual(0);
    expect(measureOrder).toBeGreaterThan(createOrder);
    expect(beginOrder).toBeGreaterThan(measureOrder);
    expect(navigateOrder).toBeGreaterThan(beginOrder);
  });

  it("fails closed before capture when the measurement wait itself rejects", async () => {
    const { deps, events, runner } = harness();
    deps.waitForMeasuredBounds = async () => {
      throw new Error("renderer browser-surface layout measurement timed out");
    };

    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    expect(events).not.toContain("show");
    expect(events).not.toContain("begin");
    expect(events).not.toContain("navigate");
  });

  it("orders measurement, load/paint barrier, capture begin and fixture navigation factually", async () => {
    const { deps, events, runner } = harness();
    deps.waitForMeasuredBounds = async () => {
      events.push("measure");
      return { x: 0, y: 0, width: 800, height: 600 };
    };
    deps.waitForCaptureSurfaceSettled = async () => {
      events.push("settle");
    };

    await runner.run({
      ...input,
      window: {} as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      steps: [{ type: "navigate", url: "http://127.0.0.1/fixture/index.html" }],
    });

    const createOrder = events.indexOf("createTab");
    const measureOrder = events.indexOf("measure");
    const showOrder = events.indexOf("show");
    const settleOrder = events.indexOf("settle");
    const beginOrder = events.indexOf("begin");
    const navigateOrder = events.indexOf("navigate");
    expect(createOrder).toBeGreaterThanOrEqual(0);
    expect(measureOrder).toBeGreaterThan(createOrder);
    expect(showOrder).toBeGreaterThan(measureOrder);
    expect(settleOrder).toBeGreaterThan(showOrder);
    expect(beginOrder).toBeGreaterThan(settleOrder);
    expect(navigateOrder).toBeGreaterThan(beginOrder);
  });

  it("fails closed before capture when the load/paint barrier rejects", async () => {
    const { beginInputs, deps, events, runner } = harness();
    deps.waitForMeasuredBounds = async () => ({ x: 0, y: 0, width: 800, height: 600 });
    deps.waitForCaptureSurfaceSettled = async () => {
      throw new Error("first load never committed any document before capture");
    };

    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    expect(events).not.toContain("begin");
    expect(events).not.toContain("navigate");
    expect(beginInputs).toEqual([]);
  });

  it("does not accept a native_set_visible_false event recorded before the induced hide", async () => {
    const { captureEvent, deps, runner } = harness();
    // Contamination: the matching event exists before the action's frontier.
    captureEvent("native_set_visible_false", "hidden", "native_set_visible_false");
    let visible = true;
    deps.isTabVisible = () => visible;
    deps.hideTab = () => {
      visible = false;
      // No post-action capture event: only the pre-existing contaminated one exists.
    };

    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
        steps: [{ type: "hide" }],
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
  }, 10_000);

  it("accepts a native_set_visible_false event emitted after the induced hide frontier", async () => {
    const { runner } = harness();
    await runner.run({
      ...input,
      window: {} as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      steps: [{ type: "hide" }],
    });
  });

  it("does not accept a tab_reselected event recorded before the induced reselection", async () => {
    const { captureEvent, deps, runner } = harness();
    captureEvent("tab_reselected", "visible");
    let activeTabId = "tab-1";
    deps.getActiveTabId = () => activeTabId;
    deps.selectTab = (_window: BrowserWindowType, tabId: string) => {
      activeTabId = tabId;
      // No post-action capture event: only the pre-existing contaminated one.
    };

    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
        steps: [{ type: "reselectTab" }],
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
  }, 10_000);

  it("orders hidden transition, qualifying hidden frame, duringHidden checkpoint and restore factually", async () => {
    const { captureEvents, events, runner } = harness();

    await runner.run({
      ...input,
      window: {} as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      steps: [
        { type: "hide" },
        { type: "checkpoint", kind: "duringHidden", frameMarker: 1 },
        { type: "show", bounds: { x: 0, y: 0, width: 800, height: 600 } },
      ],
    });

    const hiddenTransition = captureEvents.findIndex(
      (event) => event.type === "native_set_visible_false",
    );
    const hiddenFrame = captureEvents.findIndex(
      (event) => event.type === "frame_captured" && event.visibility === "hidden",
    );
    expect(hiddenTransition).toBeGreaterThanOrEqual(0);
    expect(hiddenFrame).toBeGreaterThan(hiddenTransition);
    const checkpointOrder = events.indexOf("checkpoint");
    // The initial pre-capture show also emits "show"; the restore-step show is
    // the last one.
    const restoreShowOrder = events.lastIndexOf("show");
    expect(checkpointOrder).toBeGreaterThan(events.indexOf("hide"));
    expect(restoreShowOrder).toBeGreaterThan(checkpointOrder);
  });

  it("does not count a hidden frame captured before the hidden induction", async () => {
    const { emitCaptureEvent, emitHiddenFrame, stopFramePump, deps, events, runner } = harness();
    stopFramePump();
    // Qualifying-looking frame exists BEFORE the induction; after the hidden
    // transition is confirmed no new frame ever arrives, so the dwell must
    // time out even though a hidden frame exists in the artifact.
    emitHiddenFrame();
    deps.isTabVisible = () => false;
    deps.hideTab = () => {
      emitCaptureEvent("native_set_visible_false", "hidden", "native_set_visible_false");
    };

    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
        steps: [{ type: "hide" }],
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    expect(events).not.toContain("complete");
  }, 10_000);

  it("does not count a posterior frame whose visibility is visible", async () => {
    const { emitCaptureEvent, emitHiddenFrame, stopFramePump, deps, runner } = harness();
    stopFramePump();
    deps.isTabVisible = () => false;
    deps.hideTab = () => {
      emitCaptureEvent("native_set_visible_false", "hidden", "native_set_visible_false");
      // Posterior sequence, but visible — never qualifies for the hidden dwell.
      emitHiddenFrame({ visibility: "visible" });
    };

    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
        steps: [{ type: "hide" }],
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
  }, 10_000);

  it("does not count a posterior-sequence frame colliding on the hidden videoOffsetMs", async () => {
    const { captureEvents, emitCaptureEvent, frameIndexRows, stopFramePump, deps, runner } =
      harness();
    stopFramePump();
    deps.isTabVisible = () => false;
    deps.hideTab = () => {
      const transition = emitCaptureEvent(
        "native_set_visible_false",
        "hidden",
        "native_set_visible_false",
      );
      // Frame with posterior sequence whose index entry collides on the exact
      // same videoOffsetMs as the hidden transition — packaging requires
      // strictly greater, so this must never qualify marginally.
      frameIndexRows.push({ frame: "collide.png", videoOffsetMs: transition?.videoOffsetMs });
      emitCaptureEvent("frame_captured", "hidden", undefined, { detail: "frames/collide.png" });
    };

    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
        steps: [{ type: "hide" }],
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    // The contaminating frame stays in the artifact — nothing is filtered.
    expect(
      captureEvents.some(
        (event) => event.type === "frame_captured" && event.detail === "frames/collide.png",
      ),
    ).toBe(true);
  }, 10_000);

  it("fails before restore, checkpoint and completion when no hidden frame ever arrives", async () => {
    const { emitCaptureEvent, stopFramePump, deps, events, runner } = harness();
    stopFramePump();
    deps.isTabVisible = () => false;
    deps.hideTab = () => {
      emitCaptureEvent("native_set_visible_false", "hidden", "native_set_visible_false");
    };

    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
        steps: [
          { type: "hide" },
          { type: "checkpoint", kind: "duringHidden", frameMarker: 1 },
          { type: "show", bounds: { x: 0, y: 0, width: 800, height: 600 } },
        ],
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    expect(events).not.toContain("checkpoint");
    // Only the initial pre-capture show may exist — never the restore-step one.
    expect(events.indexOf("show")).toBe(events.lastIndexOf("show"));
    expect(events).not.toContain("complete");
  }, 10_000);

  it("applies the hidden-frame dwell uniformly to all six hidden induction types", async () => {
    // Each hidden induction type gets its transition confirmed but no
    // qualifying hidden frame: every one must fail at the dwell, proving the
    // dwell is wired uniformly rather than for a subset of controls.
    const scenarios: Array<{
      name: string;
      wire: (harnessApi: ReturnType<typeof harness>) => void;
      step: Record<string, unknown>;
    }> = [
      {
        name: "native view hide",
        wire: ({ deps, emitCaptureEvent }) => {
          deps.isTabVisible = () => false;
          deps.hideTab = () => {
            emitCaptureEvent("native_set_visible_false", "hidden", "native_set_visible_false");
          };
        },
        step: { type: "hide" },
      },
      {
        name: "host tab deselection",
        wire: ({ deps, emitCaptureEvent }) => {
          deps.selectTab = () => {
            emitCaptureEvent("tab_deselected", "hidden", "tab_deselected");
          };
          deps.getActiveTabId = () => "tab-2";
        },
        step: { type: "deselectTab" },
      },
      {
        name: "window minimize",
        wire: ({ deps, emitCaptureEvent }) => {
          deps.windowControl = async () => {
            emitCaptureEvent("window_minimized", "hidden", "window_minimized");
          };
          deps.getWindowState = async () => ({ minimized: true, visible: true });
        },
        step: { type: "minimizeWindow" },
      },
      {
        name: "window hide",
        wire: ({ deps, emitCaptureEvent }) => {
          deps.windowControl = async () => {
            emitCaptureEvent("window_hidden", "hidden", "window_hidden");
          };
          deps.getWindowState = async () => ({ minimized: false, visible: false });
        },
        step: { type: "hideWindow" },
      },
      {
        name: "panel overlay suppression",
        wire: ({ deps, emitCaptureEvent }) => {
          deps.setPanelOverlay = async () => {
            emitCaptureEvent(
              "panel_suppressed_by_overlay",
              "hidden",
              "panel_suppressed_by_overlay",
            );
            return {
              controlId: "overlay-1",
              active: true,
              overlayPresent: true,
              suppressed: true,
            };
          };
        },
        step: { type: "suppressPanelWithOverlay", controlId: "overlay-1" },
      },
      {
        name: "conversation switch",
        wire: ({ deps, emitCaptureEvent }) => {
          deps.focusConversation = async () => {
            const emitted = emitCaptureEvent(
              "conversation_switched",
              "hidden",
              "conversation_switched",
            );
            if (emitted) emitted.nextConversationId = "conversation-alt";
            return { conversationId: "conversation-alt", reportedActive: true };
          };
        },
        step: { type: "switchConversation", conversationId: "conversation-alt" },
      },
    ];

    await Promise.all(
      scenarios.map(async (scenario) => {
        const harnessApi = harness();
        harnessApi.stopFramePump();
        scenario.wire(harnessApi);
        await expect(
          harnessApi.runner.run({
            ...input,
            window: {} as BrowserWindowType,
            initialBounds: { x: 0, y: 0, width: 800, height: 600 },
            controlTab: scenario.step.type === "deselectTab",
            steps: [scenario.step as never],
          }),
        ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
      }),
    );
  }, 15_000);

  it("orders the full frame-synchronized checkpoint sequence factually", async () => {
    const { captureEvents, deps, events, runner } = harness();
    deps.setFrameMarker = async () => {
      events.push("marker");
    };

    await runner.run({
      ...input,
      window: {} as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      steps: [
        { type: "navigate", url: "https://example.test/fixture" },
        { type: "setFrameMarker", frameMarker: 10 },
        { type: "checkpoint", kind: "beforeHidden", frameMarker: 10 },
        { type: "hide" },
        { type: "checkpoint", kind: "duringHidden", frameMarker: 40 },
        { type: "show", bounds: { x: 0, y: 0, width: 800, height: 600 } },
        { type: "setFrameMarker", frameMarker: 70 },
        { type: "checkpoint", kind: "afterHidden", frameMarker: 70 },
      ],
    });

    // Structural ordering: marker paint → checkpoint before → hidden induction
    // → checkpoint during → restore → marker paint → checkpoint after.
    const positions = {
      marker1: events.indexOf("marker"),
      beforeCheckpoint: events.indexOf("checkpoint"),
      hide: events.indexOf("hide"),
      duringCheckpoint: events.indexOf("checkpoint", events.indexOf("checkpoint") + 1),
      restoreShow: events.lastIndexOf("show"),
      marker2: events.lastIndexOf("marker"),
      afterCheckpoint: events.lastIndexOf("checkpoint"),
    };
    expect(positions.marker1).toBeGreaterThanOrEqual(0);
    expect(positions.beforeCheckpoint).toBeGreaterThan(positions.marker1);
    expect(positions.hide).toBeGreaterThan(positions.beforeCheckpoint);
    expect(positions.duringCheckpoint).toBeGreaterThan(positions.hide);
    expect(positions.restoreShow).toBeGreaterThan(positions.duringCheckpoint);
    expect(positions.marker2).toBeGreaterThan(positions.restoreShow);
    expect(positions.afterCheckpoint).toBeGreaterThan(positions.marker2);

    // Structural monotonicity of the video offsets the checkpoints prove:
    // hidden-visibility frames exist strictly inside the hidden interval and
    // visible frames surround them, so the packaging inequality is structural.
    const hiddenTransition = captureEvents.find(
      (event) => event.type === "native_set_visible_false",
    );
    const hiddenFrames = captureEvents.filter(
      (event) => event.type === "frame_captured" && event.visibility === "hidden",
    );
    expect(hiddenFrames.length).toBeGreaterThan(0);
    expect(
      hiddenFrames.every(
        (event) =>
          typeof event.videoOffsetMs === "number" &&
          typeof hiddenTransition?.videoOffsetMs === "number" &&
          event.videoOffsetMs > hiddenTransition.videoOffsetMs,
      ),
    ).toBe(true);
  });

  it("does not satisfy a visible checkpoint with a single posterior frame — in-flight capture is not post-paint proof", async () => {
    const { emitHiddenFrame, stopFramePump, deps, events, runner } = harness();
    stopFramePump();
    deps.setFrameMarker = async () => {};
    // Exactly one visible frame lands after the checkpoint frontier: a capture
    // already in flight can complete after the paint without having started
    // after it, so the conservative mechanism requires a second posterior
    // frame and this must time out without registering the checkpoint.
    setTimeout(() => emitHiddenFrame({ visibility: "visible" }), 30).unref?.();

    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
        steps: [
          { type: "navigate", url: "https://example.test/fixture" },
          { type: "setFrameMarker", frameMarker: 10 },
          { type: "checkpoint", kind: "beforeHidden", frameMarker: 10 },
        ],
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    expect(events).not.toContain("checkpoint");
    expect(events).not.toContain("complete");
  }, 10_000);

  it("satisfies a visible checkpoint once two posterior frames prove post-paint capture", async () => {
    const { deps, events, runner } = harness();
    deps.setFrameMarker = async () => {};

    await runner.run({
      ...input,
      window: {} as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      steps: [
        { type: "navigate", url: "https://example.test/fixture" },
        { type: "setFrameMarker", frameMarker: 10 },
        { type: "checkpoint", kind: "beforeHidden", frameMarker: 10 },
      ],
    });
    expect(events).toContain("checkpoint");
  });

  it("fails before checkpoint registration when no post-paint frame ever arrives", async () => {
    const { stopFramePump, deps, events, runner } = harness();
    stopFramePump();
    deps.setFrameMarker = async () => {};

    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
        steps: [
          { type: "navigate", url: "https://example.test/fixture" },
          { type: "setFrameMarker", frameMarker: 10 },
          { type: "checkpoint", kind: "beforeHidden", frameMarker: 10 },
        ],
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    expect(events).not.toContain("checkpoint");
    expect(events).not.toContain("complete");
  }, 10_000);

  it("fails closed when the frame marker paint times out", async () => {
    const { deps, events, runner } = harness();
    deps.setFrameMarker = async () => {
      throw new Error("frame marker paint was not observed within 3000ms");
    };

    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
        steps: [{ type: "setFrameMarker", frameMarker: 10 }],
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    expect(events).not.toContain("checkpoint");
    expect(events).not.toContain("complete");
  });

  it("annotates hidden confirmations with the exact adjudicated mechanism per transition type", async () => {
    const annotations: Array<Record<string, unknown>> = [];
    const { captureEvent, deps, runner } = harness();
    deps.annotateHiddenConfirmation = (input) => {
      annotations.push(input as unknown as Record<string, unknown>);
    };
    let activeTabId = "tab-2";
    deps.selectTab = (_window: BrowserWindowType, tabId: string) => {
      activeTabId = tabId;
      const deselected = tabId !== "tab-2";
      captureEvent(
        deselected ? "tab_deselected" : "tab_reselected",
        deselected ? "hidden" : "visible",
        deselected ? "tab_deselected" : undefined,
      );
    };
    deps.getActiveTabId = () => activeTabId;

    await runner.run({
      ...input,
      window: {} as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      controlTab: true,
      steps: [{ type: "deselectTab" }, { type: "reselectTab" }],
    });

    // Exactly one annotation: the hidden deselection — never the visible restore.
    expect(annotations).toHaveLength(1);
    const annotation = annotations[0] as {
      reviewRunId: string;
      captureSessionId: string;
      sequence: number;
      confirmation: {
        mechanism: string;
        independentObservable: boolean;
        confirmed: boolean;
        evidence: { observable: string; observation: string };
        reference: { eventType: string; sequence: number; videoOffsetMs: number };
      };
    };
    expect(annotation.reviewRunId).toBe(scope.runId);
    expect(annotation.captureSessionId).toBe("capture-1");
    expect(typeof annotation.sequence).toBe("number");
    expect(annotation.confirmation.mechanism).toBe("deselect_hosting_tab_factually");
    expect(annotation.confirmation.independentObservable).toBe(true);
    expect(annotation.confirmation.confirmed).toBe(true);
    // Evidence is mechanism-specific and names the concrete independent
    // observable — auditable support for independentObservable: true.
    expect(annotation.confirmation.evidence.observable).toContain("getActiveTabId(workspaceId)");
    expect(annotation.confirmation.evidence.observation).toContain("control tab");
    const external = annotation.confirmation.reference as unknown as Record<string, unknown>;
    expect(external.externalObservable).toContain("getActiveTabId(workspaceId)");
    expect(annotation.confirmation.reference.eventType).toBe("tab_deselected");
    expect(typeof annotation.confirmation.reference.sequence).toBe("number");
    expect(typeof annotation.confirmation.reference.videoOffsetMs).toBe("number");
  });

  it("annotates window and overlay hidden transitions with their exact adjudicated mechanisms", async () => {
    const annotations: Array<Record<string, unknown>> = [];
    const { captureEvent, deps, runner } = harness();
    deps.annotateHiddenConfirmation = (input) => {
      annotations.push(input as unknown as Record<string, unknown>);
    };
    const nativeState = { minimized: false, visible: true };
    deps.windowControl = async (action) => {
      if (action === "minimize") {
        nativeState.minimized = true;
        captureEvent("window_minimized", "hidden", "window_minimized");
      } else if (action === "restore") {
        nativeState.minimized = false;
        captureEvent("window_restored", "visible");
      }
    };
    deps.getWindowState = async () => nativeState;
    deps.setPanelOverlay = async (_window, controlId, active) => {
      captureEvent(
        active ? "panel_suppressed_by_overlay" : "overlay_removed",
        active ? "hidden" : "visible",
        active ? "panel_suppressed_by_overlay" : undefined,
      );
      return { controlId, active, overlayPresent: active, suppressed: active };
    };

    await runner.run({
      ...input,
      window: {} as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      steps: [
        { type: "minimizeWindow" },
        { type: "restoreWindow" },
        { type: "suppressPanelWithOverlay", controlId: "overlay-1" },
        { type: "removePanelOverlay", controlId: "overlay-1" },
      ],
    });

    const mechanisms = annotations.map(
      (annotation) =>
        (annotation as { confirmation: { mechanism: string } }).confirmation.mechanism,
    );
    expect(mechanisms).toEqual([
      "minimize_host_window_factually",
      "suppress_panel_with_overlay_factually",
    ]);
  });

  it("fails closed before restore and completion when the hidden confirmation annotation is rejected", async () => {
    const { deps, events, runner } = harness();
    deps.annotateHiddenConfirmation = () => {
      throw new Error("factualConfirmation annotation cannot be overwritten");
    };

    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
        steps: [
          { type: "hide" },
          { type: "show", bounds: { x: 0, y: 0, width: 800, height: 600 } },
        ],
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    expect(events).not.toContain("checkpoint");
    expect(events).not.toContain("complete");
    // Restore never happened: only the initial pre-capture show exists.
    expect(events.indexOf("show")).toBe(events.lastIndexOf("show"));
  });

  it("writes the factual control trace incrementally with exact correlations", async () => {
    const readTrace = readFileSync;
    const traceDir = mkdtempSync(join(tmpdir(), "modus-trace-test-"));
    const tracePath = join(traceDir, "nested", "control-trace.jsonl");
    try {
      const { deps, runner } = harness();
      deps.setFrameMarker = async () => {};

      await runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
        hiddenView: { hiddenState: "native_set_visible_false", tracePath },
        steps: [
          { type: "navigate", url: "https://example.test/fixture" },
          { type: "setFrameMarker", frameMarker: 10 },
          { type: "checkpoint", kind: "beforeHidden", frameMarker: 10 },
          { type: "hide" },
          { type: "checkpoint", kind: "duringHidden", frameMarker: 40 },
          { type: "show", bounds: { x: 0, y: 0, width: 800, height: 600 } },
          { type: "checkpoint", kind: "afterHidden", frameMarker: 70 },
        ],
      });

      // The trace exists from execution and is incremental JSONL — every line
      // parses independently, carries wall-clock/elapsed/IDs, and facts are
      // ordered factually.
      const lines = readTrace(tracePath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(lines.length).toBeGreaterThan(6);
      for (const line of lines) {
        expect(typeof line.wallClock).toBe("string");
        expect(typeof line.elapsedMs).toBe("number");
      }
      const facts = lines.map((line) => line.fact);
      expect(facts[0]).toBe("runner_started");
      expect(facts).toContain("capture_started");
      expect(facts).toContain("marker_mutated_and_painted");
      expect(facts).toContain("checkpoint_emitted");
      expect(facts).toContain("hidden_frame_confirmed");
      expect(facts).toContain("independent_observable_confirmed");
      expect(facts).toContain("capture_event_confirmed");
      const order = (fact: string) => facts.indexOf(fact);
      expect(order("runner_started")).toBeLessThan(order("capture_started"));
      expect(order("marker_mutated_and_painted")).toBeLessThan(facts.indexOf("checkpoint_emitted"));
      expect(order("control_action_induced")).toBeGreaterThan(order("capture_started"));
      // fixture_control_ready carries the observed factual document evidence
      // that satisfied the readiness barrier.
      const controlReady = lines.find((line) => line.fact === "fixture_control_ready");
      expect(controlReady).toBeDefined();
      expect(controlReady.href).toBe("https://example.test/fixture");
      expect(controlReady.markerControlType).toBe("function");
      expect(controlReady.markerGetterType).toBe("function");
      expect(controlReady.canvasCount).toBe(1);
      expect(controlReady.readyState).toBe("complete");
      // first_capture_frame_confirmed carries exact frame correlation.
      const firstFrame = lines.find((line) => line.fact === "first_capture_frame_confirmed");
      expect(firstFrame).toBeDefined();
      expect(typeof firstFrame.sequence).toBe("number");
      expect(typeof firstFrame.videoOffsetMs).toBe("number");
      expect(firstFrame.frame).toMatch(/^frames\//);
      expect(facts.indexOf("first_capture_frame_confirmed")).toBeLessThan(
        facts.indexOf("fixture_navigation_committed"),
      );
      expect(facts.indexOf("fixture_control_ready")).toBeLessThan(
        facts.indexOf("marker_mutated_and_painted"),
      );
      const hiddenFrame = lines.find((line) => line.fact === "hidden_frame_confirmed");
      expect(hiddenFrame).toMatchObject({
        reviewRunId: scope.runId,
        captureSessionId: "capture-1",
      });
      expect(typeof hiddenFrame.frameVideoOffsetMs).toBe("number");
      const checkpoints = lines.filter((line) => line.fact === "checkpoint_emitted");
      expect(checkpoints.map((line) => line.kind)).toEqual([
        "beforeHidden",
        "duringHidden",
        "afterHidden",
      ]);
      // The trace records the exact correlations of the two visible frames
      // that authorize each before/after checkpoint.
      const correlations = lines.filter((line) => line.fact === "checkpoint_frame_correlation");
      expect(correlations.map((line) => line.kind)).toEqual(["beforeHidden", "afterHidden"]);
      for (const correlation of correlations) {
        expect(typeof correlation.frontierSequence).toBe("number");
        expect(correlation.frames).toHaveLength(2);
        for (const frame of correlation.frames) {
          expect(typeof frame.sequence).toBe("number");
          expect(typeof frame.videoOffsetMs).toBe("number");
          expect(typeof frame.frame).toBe("string");
        }
        // Structurally increasing offsets within each checkpoint pair.
        expect(correlation.frames[1].videoOffsetMs).toBeGreaterThanOrEqual(
          correlation.frames[0].videoOffsetMs,
        );
      }
      // Before/after checkpoint frame correlations are posterior to their frontier.
      for (const correlation of correlations) {
        for (const frame of correlation.frames) {
          expect(frame.sequence).toBeGreaterThan(correlation.frontierSequence);
        }
      }
    } finally {
      rmSync(traceDir, { recursive: true, force: true });
    }
  });

  it("fails closed before capture activity when the control trace cannot be initialized", async () => {
    const { events, runner } = harness();
    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
        hiddenView: {
          hiddenState: "native_set_visible_false",
          // A path through a file-as-directory cannot be created.
          tracePath: join("/dev/null", "impossible", "trace.jsonl"),
        },
        steps: [],
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    expect(events).not.toContain("begin");
  });

  it("never confirms a conversation switch when focusConversation returns immediately without the reverse-RPC report", async () => {
    const { captureEvent, deps, events, runner } = harness();
    // Fire-and-forget composition: emits the capture transition but returns no
    // reverse-RPC active conversation report token — exactly what a production
    // wiring without waitForActiveConversationReport would do.
    deps.focusConversation = async (_window, conversationId) => {
      const emitted = captureEvent(
        conversationId === input.conversationId ? "conversation_resumed" : "conversation_switched",
        conversationId === input.conversationId ? "visible" : "hidden",
        conversationId === input.conversationId ? undefined : "conversation_switched",
      );
      if (emitted) emitted.nextConversationId = conversationId;
      return undefined;
    };

    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
        steps: [{ type: "switchConversation", conversationId: "conversation-alt" }],
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    expect(events).not.toContain("checkpoint");
    expect(events).not.toContain("complete");
  });

  it("orders capture begin → first-frame barrier → fixture navigate → readiness → marker mutation", async () => {
    const { deps, emitHiddenFrame, events, stopFramePump, runner } = harness();
    stopFramePump();
    let markerMutated = false;
    deps.setFrameMarker = async () => {
      markerMutated = true;
    };
    const probed: string[] = [];
    const originalProbe = deps.probeFixtureDocument;
    if (!originalProbe) throw new Error("harness probe missing");
    deps.probeFixtureDocument = async (tabId) => {
      probed.push("probe");
      return originalProbe(tabId);
    };

    const running = runner.run({
      ...input,
      window: {} as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      steps: [
        { type: "navigate", url: "https://example.test/fixture" },
        { type: "setFrameMarker", frameMarker: 10 },
      ],
    });
    // No frame yet: navigation must NOT have happened despite the step being first.
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(events).not.toContain("navigate");
    // The first factual frame releases the barrier; ordering proceeds exactly.
    emitHiddenFrame({ visibility: "visible" });
    await running;
    expect(events.indexOf("navigate")).toBeGreaterThan(-1);
    expect(markerMutated).toBe(true);
    expect(probed.length).toBeGreaterThan(0);
  });

  it("never navigates the fixture when the first capture frame never arrives", async () => {
    const { events, stopFramePump, runner } = harness();
    stopFramePump();
    const startedAt = Date.now();
    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
        steps: [{ type: "navigate", url: "https://example.test/fixture" }],
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    // Bounded — no hang beyond the control confirmation timeout margin.
    expect(Date.now() - startedAt).toBeLessThan(10_000);
    expect(events).not.toContain("navigate");
    expect(events).not.toContain("complete");
  });

  it("does not satisfy the first-frame barrier with a frame of another run/session", async () => {
    const { captureEvents, events, frameIndexRows, stopFramePump, runner } = harness();
    stopFramePump();
    // Foreign-correlation frame: valid shape, wrong reviewRun/captureSession.
    frameIndexRows.push({ frame: "000001.png", videoOffsetMs: 10 });
    captureEvents.push({
      sequence: 1,
      type: "frame_captured",
      visibility: "visible",
      reviewRunId: "review-run-foreign",
      captureSessionId: "capture-foreign",
      conversationId: "conversation-1",
      videoOffsetMs: 10,
      detail: "frames/000001.png",
    });
    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
        steps: [{ type: "navigate", url: "https://example.test/fixture" }],
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    expect(events).not.toContain("navigate");
  });

  it("never mutates the marker while the fixture control is absent", async () => {
    const { deps, runner } = harness();
    deps.probeFixtureDocument = async () => ({
      href: "https://example.test/fixture",
      readyState: "complete",
      title: "fixture",
      markerControlType: "undefined",
      markerGetterType: "undefined",
      canvasCount: 0,
      scriptCount: 1,
    });
    let markerMutated = false;
    deps.setFrameMarker = async () => {
      markerMutated = true;
    };
    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
        steps: [
          { type: "navigate", url: "https://example.test/fixture" },
          { type: "setFrameMarker", frameMarker: 10 },
        ],
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    expect(markerMutated).toBe(false);
  });

  it("satisfies readiness when the control appears after navigation within the timeout", async () => {
    const { deps, runner } = harness();
    let probes = 0;
    deps.probeFixtureDocument = async () => {
      probes += 1;
      const installed = probes >= 3;
      return {
        href: "https://example.test/fixture",
        readyState: "complete",
        title: "fixture",
        markerControlType: installed ? "function" : "undefined",
        markerGetterType: installed ? "function" : "undefined",
        canvasCount: installed ? 1 : 0,
        scriptCount: 2,
      };
    };
    let markerMutated = false;
    deps.setFrameMarker = async () => {
      markerMutated = true;
    };
    await runner.run({
      ...input,
      window: {} as BrowserWindowType,
      initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      steps: [
        { type: "navigate", url: "https://example.test/fixture" },
        { type: "setFrameMarker", frameMarker: 10 },
      ],
    });
    expect(markerMutated).toBe(true);
    expect(probes).toBeGreaterThanOrEqual(3);
  });

  it("does not satisfy readiness against the wrong committed document URL", async () => {
    const { deps, runner } = harness();
    deps.probeFixtureDocument = async () => ({
      href: "about:blank",
      readyState: "complete",
      title: "",
      markerControlType: "function",
      markerGetterType: "function",
      canvasCount: 1,
      scriptCount: 2,
    });
    let markerMutated = false;
    deps.setFrameMarker = async () => {
      markerMutated = true;
    };
    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
        steps: [
          { type: "navigate", url: "https://example.test/fixture" },
          { type: "setFrameMarker", frameMarker: 10 },
        ],
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    expect(markerMutated).toBe(false);
  });

  it("appends factual document diagnostics to the trace when readiness fails", async () => {
    const traceDir = mkdtempSync(join(tmpdir(), "modus-trace-diag-"));
    const tracePath = join(traceDir, "control-trace.jsonl");
    try {
      const { deps, runner } = harness();
      deps.probeFixtureDocument = async () => ({
        href: "https://example.test/fixture",
        readyState: "complete",
        title: "wrong-document",
        markerControlType: "undefined",
        markerGetterType: "undefined",
        canvasCount: 0,
        scriptCount: 1,
      });
      await expect(
        runner.run({
          ...input,
          window: {} as BrowserWindowType,
          initialBounds: { x: 0, y: 0, width: 800, height: 600 },
          hiddenView: { hiddenState: "native_set_visible_false", tracePath },
          steps: [
            { type: "navigate", url: "https://example.test/fixture" },
            { type: "setFrameMarker", frameMarker: 10 },
          ],
        }),
      ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });

      // Diagnostics exist as an incremental trace fact written at failure
      // time — concrete document fields, nothing fabricated.
      const lines = readFileSync(tracePath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const diagnostic = lines.find((line) => line.fact === "fixture_control_readiness_failed");
      expect(diagnostic).toBeDefined();
      expect(diagnostic.href).toBe("https://example.test/fixture");
      expect(diagnostic.readyState).toBe("complete");
      expect(diagnostic.markerControlType).toBe("undefined");
      expect(diagnostic.canvasCount).toBe(0);
      expect(diagnostic.expectedFixtureUrl).toBe("https://example.test/fixture");
      expect(typeof diagnostic.wallClock).toBe("string");
      // It was appended in execution order — after capture started, not as a
      // post-processed reconstruction.
      const facts = lines.map((line) => line.fact);
      expect(facts.indexOf("capture_started")).toBeLessThan(
        facts.indexOf("fixture_control_readiness_failed"),
      );
    } finally {
      rmSync(traceDir, { recursive: true, force: true });
    }
  });

  it("refuses a non-running ReviewRun before creating browser resources", async () => {
    const { deps, events, runner } = harness();
    deps.lifecycle.getRun = () => ({
      executionStatus: "queued",
      lifecycleSequence: 1,
      workspaceId: "workspace-1",
    });

    await expect(
      runner.run({
        ...input,
        window: {} as BrowserWindowType,
        initialBounds: { x: 0, y: 0, width: 800, height: 600 },
      }),
    ).rejects.toThrow("requires a running ReviewRun");
    expect(events).toEqual([]);
  });
});
