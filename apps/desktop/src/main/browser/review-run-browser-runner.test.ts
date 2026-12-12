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
  const captureEvent = (type: string, visibility: string, hiddenState?: string) => {
    captureEvents.push({
      // The production capture owner assigns a monotonic sequence to every
      // event; confirmations are frontier-scoped against it.
      sequence: captureEvents.length + 1,
      type,
      visibility,
      reviewRunId: scope.runId,
      captureSessionId: "capture-1",
      ...(hiddenState ? { hiddenState } : {}),
    });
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
    navigate: async () => {
      events.push("navigate");
    },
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
    isTabVisible: () => tabVisible,
  };
  return {
    beginInputs,
    captureEvent,
    captureEvents,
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
    deps.setPanelOverlay = async (_window, _controlId, active) => {
      captureEvent(
        active ? "panel_suppressed_by_overlay" : "overlay_removed",
        active ? "hidden" : "visible",
        active ? "panel_suppressed_by_overlay" : undefined,
      );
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
    const { captureEvent, captureEvents, deps, runner } = harness();
    deps.focusConversation = (_window, conversationId) => {
      captureEvent(
        conversationId === input.conversationId ? "conversation_resumed" : "conversation_switched",
        conversationId === input.conversationId ? "visible" : "hidden",
        conversationId === input.conversationId ? undefined : "conversation_switched",
      );
      const last = captureEvents.at(-1);
      if (last) last.nextConversationId = conversationId;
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
