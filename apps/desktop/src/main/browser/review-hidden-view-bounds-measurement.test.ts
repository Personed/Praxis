import { describe, expect, it, vi } from "vitest";

import { __invokeIpc, ipcMain } from "../../sidecar/electron-shim";
import {
  clearRendererMeasuredBrowserBounds,
  getRendererMeasuredBrowserBounds,
  measureHiddenViewBrowserSurfaceBounds,
  recordRendererMeasuredBrowserBounds,
  rendererReportEvidenceSizeForTests,
  resetRendererMeasuredBrowserBoundsForTests,
  waitForMeasuredBrowserBoundsInFreshEpoch,
  waitForRendererMeasuredBrowserBounds,
} from "./review-hidden-view-bounds-measurement";

function diagnosticLines(log: { mock: { calls: unknown[][] } }): Record<string, unknown>[] {
  return log.mock.calls
    .map((call) => String(call[0]))
    .filter((line) => line.startsWith("[rev003-bounds-diag] "))
    .map(
      (line) => JSON.parse(line.slice("[rev003-bounds-diag] ".length)) as Record<string, unknown>,
    );
}

async function withHiddenViewProbeEnv<T>(enabled: boolean, run: () => Promise<T> | T): Promise<T> {
  const previous = process.env.MODUS_REV003_HIDDEN_VIEW_PROBE;
  if (enabled) process.env.MODUS_REV003_HIDDEN_VIEW_PROBE = "1";
  else delete process.env.MODUS_REV003_HIDDEN_VIEW_PROBE;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.MODUS_REV003_HIDDEN_VIEW_PROBE;
    else process.env.MODUS_REV003_HIDDEN_VIEW_PROBE = previous;
  }
}

describe("hidden-view browser bounds measurement", () => {
  it("accepts only renderer-reported post-layout integer bounds", async () => {
    resetRendererMeasuredBrowserBoundsForTests();
    const waiting = waitForRendererMeasuredBrowserBounds("tab-1", 100);
    recordRendererMeasuredBrowserBounds("tab-1", { x: 0, y: 0, width: 800.5, height: 600 });
    recordRendererMeasuredBrowserBounds("tab-2", { x: 0, y: 0, width: 801, height: 600 });
    recordRendererMeasuredBrowserBounds("tab-1", { x: 12, y: 34, width: 800, height: 600 });

    await expect(waiting).resolves.toEqual({ x: 12, y: 34, width: 800, height: 600 });
    expect(getRendererMeasuredBrowserBounds("tab-2")).toEqual({
      x: 0,
      y: 0,
      width: 801,
      height: 600,
    });
    resetRendererMeasuredBrowserBoundsForTests();
  });

  it("creates and closes a measurement-only tab while waiting for factual layout", async () => {
    resetRendererMeasuredBrowserBoundsForTests();
    const closeTab = vi.fn();
    const createTab = vi.fn(() => ({ id: "measurement-tab" }));
    const measurement = measureHiddenViewBrowserSurfaceBounds({
      window: {} as never,
      workspaceId: "workspace-1",
      createTab,
      closeTab,
    });
    expect(createTab).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        workspaceId: "workspace-1",
        select: true,
        url: "about:blank#rev003-layout-measurement",
      }),
    );
    recordRendererMeasuredBrowserBounds("measurement-tab", {
      x: 10,
      y: 20,
      width: 700,
      height: 500,
    });

    await expect(measurement).resolves.toEqual({ x: 10, y: 20, width: 700, height: 500 });
    expect(closeTab).toHaveBeenCalledWith("measurement-tab");
    resetRendererMeasuredBrowserBoundsForTests();
  });

  it("runs the optional tab-created hook after creation and before waiting", async () => {
    resetRendererMeasuredBrowserBoundsForTests();
    const order: string[] = [];
    const measurement = measureHiddenViewBrowserSurfaceBounds({
      window: {} as never,
      workspaceId: "workspace-1",
      createTab: () => {
        order.push("create");
        return { id: "measurement-tab" };
      },
      closeTab: () => {
        order.push("close");
      },
      onMeasurementTabCreated: (tabId) => {
        order.push(`hook:${tabId}`);
      },
      waitForMeasuredBounds: async (tabId) => {
        order.push(`wait:${tabId}`);
        return { x: 1, y: 2, width: 300, height: 200 };
      },
    });

    await expect(measurement).resolves.toEqual({ x: 1, y: 2, width: 300, height: 200 });
    expect(order).toEqual(["create", "hook:measurement-tab", "wait:measurement-tab", "close"]);
    resetRendererMeasuredBrowserBoundsForTests();
  });

  it("fails closed instead of inventing bounds when layout measurement never arrives", async () => {
    resetRendererMeasuredBrowserBoundsForTests();
    await expect(
      measureHiddenViewBrowserSurfaceBounds({
        window: {} as never,
        workspaceId: "workspace-1",
        timeoutMs: 20,
        createTab: () => ({ id: "measurement-tab" }),
        closeTab: () => undefined,
      }),
    ).rejects.toMatchObject({ proofOutcome: "infrastructure_inconclusive" });
    resetRendererMeasuredBrowserBoundsForTests();
  });

  it("distinguishes a silent renderer from invalid-only reports in the timeout detail", async () => {
    process.env.MODUS_REV003_HIDDEN_VIEW_PROBE = "1";
    try {
      const silentError = await measureHiddenViewBrowserSurfaceBounds({
        window: undefined as never,
        workspaceId: "workspace-1",
        timeoutMs: 5,
        createTab: () => ({ id: "tab-silent" }),
        closeTab: () => undefined,
      }).catch((error: unknown) => error);
      expect(String(silentError)).toContain(
        "never emitted any measurement report within this measurement window",
      );

      const invalidErrorPromise = measureHiddenViewBrowserSurfaceBounds({
        window: undefined as never,
        workspaceId: "workspace-1",
        timeoutMs: 20,
        createTab: () => ({ id: "tab-invalid" }),
        closeTab: () => undefined,
      }).catch((error: unknown) => error);
      recordRendererMeasuredBrowserBounds("tab-invalid", {
        x: Number.NaN,
        y: 0,
        width: 0,
        height: 0,
      });
      const invalidError = await invalidErrorPromise;
      expect(String(invalidError)).toContain("invalid or unmatched reports");
    } finally {
      delete process.env.MODUS_REV003_HIDDEN_VIEW_PROBE;
    }
  });

  it("classifies renderer reports for other surfaces as renderer-alive evidence", async () => {
    const errorPromise = measureHiddenViewBrowserSurfaceBounds({
      window: undefined as never,
      workspaceId: "workspace-1",
      timeoutMs: 20,
      createTab: () => ({ id: "tab-requested" }),
      closeTab: () => undefined,
    }).catch((error: unknown) => error);
    recordRendererMeasuredBrowserBounds("tab-other", { x: 0, y: 0, width: 640, height: 480 });
    const error = await errorPromise;
    expect(String(error)).toContain(
      "reports for other surfaces but never for this measurement surface",
    );
    expect(String(error)).not.toContain("never emitted any measurement report");
  });

  it("scopes classification to the measurement window and keeps cleared state bounded", async () => {
    // A report recorded before any measurement window is out-of-window
    // evidence: it must never classify a later measurement as renderer-alive,
    // whether or not it was cleared.
    recordRendererMeasuredBrowserBounds("tab-cleared", { x: 0, y: 0, width: 640, height: 480 });
    clearRendererMeasuredBrowserBounds("tab-cleared");
    expect(getRendererMeasuredBrowserBounds("tab-cleared")).toBeUndefined();
    const errorPromise = measureHiddenViewBrowserSurfaceBounds({
      window: undefined as never,
      workspaceId: "workspace-1",
      timeoutMs: 10,
      createTab: () => ({ id: "tab-cleared" }),
      closeTab: () => undefined,
    }).catch((error: unknown) => error);
    const error = await errorPromise;
    expect(String(error)).toContain(
      "never emitted any measurement report within this measurement window",
    );
    expect(String(error)).not.toContain("reports for other surfaces");
  });

  it("emits fixed-shape probe diagnostics with window flags and numeric bounds", async () => {
    resetRendererMeasuredBrowserBoundsForTests();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await withHiddenViewProbeEnv(true, async () => {
      const measurement = measureHiddenViewBrowserSurfaceBounds({
        window: {
          getBounds: () => ({ x: 4, y: 5, width: 1440, height: 900 }),
          isFocused: () => true,
          isMinimized: () => false,
          isVisible: () => true,
        } as never,
        workspaceId: "workspace-1",
        createTab: () => ({ id: "measurement-tab" }),
        closeTab: () => undefined,
      });
      recordRendererMeasuredBrowserBounds("measurement-tab", {
        x: 10,
        y: 20,
        width: 700,
        height: 500,
      });
      await expect(measurement).resolves.toEqual({ x: 10, y: 20, width: 700, height: 500 });
    });

    const entries = diagnosticLines(log);
    expect(entries.map((entry) => entry.phase)).toEqual([
      "measurement-start",
      "measurement-tab-created",
      "measurement-renderer-report",
      "measurement-recorded",
      "measurement-wait-finished",
    ]);
    expect(entries[0]).toMatchObject({
      schemaVersion: 1,
      channel: null,
      tabId: null,
      workspaceId: "workspace-1",
      outcome: "started",
      windowVisible: true,
      windowMinimized: false,
      windowFocused: true,
      windowBounds: { x: 4, y: 5, width: 1440, height: 900 },
    });
    expect(entries.at(-1)).toMatchObject({
      tabId: "measurement-tab",
      workspaceId: "workspace-1",
      outcome: "measured",
      bounds: { x: 10, y: 20, width: 700, height: 500 },
    });
    expect(String(log.mock.calls[0]?.[0])).not.toContain("about:blank");
    log.mockRestore();
    resetRendererMeasuredBrowserBoundsForTests();
  });

  it("does not emit measurement diagnostics outside probe mode", async () => {
    resetRendererMeasuredBrowserBoundsForTests();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await withHiddenViewProbeEnv(false, async () => {
      const measurement = measureHiddenViewBrowserSurfaceBounds({
        window: {} as never,
        workspaceId: "workspace-1",
        createTab: () => ({ id: "measurement-tab" }),
        closeTab: () => undefined,
      });
      recordRendererMeasuredBrowserBounds("measurement-tab", {
        x: 10,
        y: 20,
        width: 700,
        height: 500,
      });
      await measurement;
    });
    expect(diagnosticLines(log)).toEqual([]);
    log.mockRestore();
    resetRendererMeasuredBrowserBoundsForTests();
  });

  it("logs only the three browser measurement IPC channels in probe mode", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    ipcMain.handle("browser:show", () => "show-ok");
    ipcMain.handle("browser:hide", () => "hide-ok");
    try {
      await withHiddenViewProbeEnv(true, async () => {
        await expect(
          __invokeIpc("browser:show", [
            { tabId: "measurement-tab", bounds: { x: 1, y: 2, width: 300, height: 200 } },
          ]),
        ).resolves.toBe("show-ok");
        await expect(__invokeIpc("browser:hide", [{ tabId: "measurement-tab" }])).resolves.toBe(
          "hide-ok",
        );
      });
    } finally {
      ipcMain.removeHandler("browser:show");
      ipcMain.removeHandler("browser:hide");
    }

    const entries = diagnosticLines(log);
    expect(entries).toHaveLength(2);
    expect(entries.map((entry) => entry.outcome)).toEqual(["received", "success"]);
    expect(entries[0]).toMatchObject({
      phase: "ipc-invoke",
      channel: "browser:show",
      tabId: "measurement-tab",
      workspaceId: null,
      bounds: { x: 1, y: 2, width: 300, height: 200 },
      windowVisible: null,
      windowMinimized: null,
      windowFocused: null,
    });
    expect(String(log.mock.calls[0]?.[0])).not.toContain("about:blank");
    log.mockRestore();
  });

  it("does not emit browser IPC diagnostics outside probe mode", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    ipcMain.handle("browser:show", () => "show-ok");
    try {
      await withHiddenViewProbeEnv(false, async () => {
        await expect(
          __invokeIpc("browser:show", [
            { tabId: "measurement-tab", bounds: { x: 1, y: 2, width: 300, height: 200 } },
          ]),
        ).resolves.toBe("show-ok");
      });
    } finally {
      ipcMain.removeHandler("browser:show");
    }
    expect(diagnosticLines(log)).toEqual([]);
    log.mockRestore();
  });
});

describe("renderer report evidence boundedness", () => {
  it("does not accumulate unbounded state from repeated production reports outside any measurement window", () => {
    resetRendererMeasuredBrowserBoundsForTests();
    // Production traffic outside measurements reports constantly: thousands of
    // reports must collapse into one entry per tab, never grow unboundedly.
    for (let index = 0; index < 2_000; index += 1) {
      recordRendererMeasuredBrowserBounds("production-tab", {
        x: 0,
        y: 0,
        width: 640,
        height: 480,
      });
    }
    expect(rendererReportEvidenceSizeForTests()).toBe(1);
    for (let index = 0; index < 2_000; index += 1) {
      recordRendererMeasuredBrowserBounds("production-tab", { x: 0, y: 0, width: 0, height: 0 });
    }
    expect(rendererReportEvidenceSizeForTests()).toBe(1);
    resetRendererMeasuredBrowserBoundsForTests();
  });

  it("stays bounded under many distinct forged tab ids", () => {
    resetRendererMeasuredBrowserBoundsForTests();
    // Even if validation upstream were bypassed, arbitrary distinct ids hit
    // the hard cap: evidence can never grow without bound.
    for (let index = 0; index < 500; index += 1) {
      recordRendererMeasuredBrowserBounds(`forged-${index}`, {
        x: 0,
        y: 0,
        width: 640,
        height: 480,
      });
    }
    expect(rendererReportEvidenceSizeForTests()).toBeLessThanOrEqual(128);
    resetRendererMeasuredBrowserBoundsForTests();
  });

  it("retains in-window other-surface evidence across tab close for timeout classification", async () => {
    resetRendererMeasuredBrowserBoundsForTests();
    const closeTab = vi.fn();
    const createTab = vi.fn(() => ({ id: "measurement-tab" }));
    const measurement = measureHiddenViewBrowserSurfaceBounds({
      window: {} as never,
      workspaceId: "workspace-1",
      timeoutMs: 80,
      createTab,
      closeTab,
    });
    const asserted = expect(measurement).rejects.toThrow(
      "emitted measurement reports for other surfaces but never for this measurement surface",
    );
    // A report arrives inside the active window for another surface, then
    // that surface closes before the timeout: the close path must not erase
    // the liveness evidence, or an alive renderer would be misclassified as
    // silent.
    recordRendererMeasuredBrowserBounds("other-surface", { x: 0, y: 0, width: 640, height: 480 });
    clearRendererMeasuredBrowserBounds("other-surface");
    await asserted;
    resetRendererMeasuredBrowserBoundsForTests();
  });

  it("classifies target-report correctly when >128 distinct ids overflow the evidence map in-window", async () => {
    resetRendererMeasuredBrowserBoundsForTests();
    const closeTab = vi.fn();
    const createTab = vi.fn(() => ({ id: "measurement-tab" }));
    const measurement = measureHiddenViewBrowserSurfaceBounds({
      window: {} as never,
      workspaceId: "workspace-1",
      timeoutMs: 150,
      createTab,
      closeTab,
    });
    const asserted = expect(measurement).rejects.toThrow(
      "renderer responded for this surface only with invalid or unmatched reports",
    );
    // The measurement target reports first — with invalid bounds, so the
    // window does not resolve — then a flood of distinct surfaces overflows
    // the 128-entry cap. Even if the target's map entry is evicted, the
    // window-level fact survives and classification must stay exact.
    recordRendererMeasuredBrowserBounds("measurement-tab", { x: 0, y: 0, width: 0, height: 0 });
    for (let index = 0; index < 200; index += 1) {
      recordRendererMeasuredBrowserBounds(`flood-${index}`, {
        x: 0,
        y: 0,
        width: 640,
        height: 480,
      });
    }
    await asserted;
    resetRendererMeasuredBrowserBoundsForTests();
  });

  it("classifies other-surface evidence correctly when >128 distinct ids overflow the evidence map in-window", async () => {
    resetRendererMeasuredBrowserBoundsForTests();
    const closeTab = vi.fn();
    const createTab = vi.fn(() => ({ id: "measurement-tab" }));
    const measurement = measureHiddenViewBrowserSurfaceBounds({
      window: {} as never,
      workspaceId: "workspace-1",
      timeoutMs: 150,
      createTab,
      closeTab,
    });
    const asserted = expect(measurement).rejects.toThrow(
      "emitted measurement reports for other surfaces but never for this measurement surface",
    );
    // One other surface reports in-window, then 200 distinct floods fill the
    // map past capacity: whichever entries eviction drops, the other-surface
    // fact must survive for timeout classification.
    recordRendererMeasuredBrowserBounds("first-other", { x: 0, y: 0, width: 0, height: 0 });
    for (let index = 0; index < 200; index += 1) {
      recordRendererMeasuredBrowserBounds(`flood-${index}`, {
        x: 0,
        y: 0,
        width: 640,
        height: 480,
      });
    }
    await asserted;
    resetRendererMeasuredBrowserBoundsForTests();
  });

  it("still clears measured bounds on close while retaining report evidence", () => {
    resetRendererMeasuredBrowserBoundsForTests();
    recordRendererMeasuredBrowserBounds("closing-tab", { x: 0, y: 0, width: 640, height: 480 });
    expect(getRendererMeasuredBrowserBounds("closing-tab")).toBeDefined();
    clearRendererMeasuredBrowserBounds("closing-tab");
    expect(getRendererMeasuredBrowserBounds("closing-tab")).toBeUndefined();
    expect(rendererReportEvidenceSizeForTests()).toBe(1);
    resetRendererMeasuredBrowserBoundsForTests();
  });

  it("keeps in-window other-surface reports classifiable after heavy out-of-window traffic", async () => {
    resetRendererMeasuredBrowserBoundsForTests();
    for (let index = 0; index < 500; index += 1) {
      recordRendererMeasuredBrowserBounds("noisy-tab", { x: 0, y: 0, width: 640, height: 480 });
    }
    const closeTab = vi.fn();
    const createTab = vi.fn(() => ({ id: "measurement-tab" }));
    const measurement = measureHiddenViewBrowserSurfaceBounds({
      window: {} as never,
      workspaceId: "workspace-1",
      timeoutMs: 80,
      createTab,
      closeTab,
    });
    const asserted = expect(measurement).rejects.toThrow(
      "emitted measurement reports for other surfaces but never for this measurement surface",
    );
    // In-window liveness evidence for another surface must still classify the
    // timeout even after the out-of-window flood above.
    recordRendererMeasuredBrowserBounds("noisy-tab", { x: 0, y: 0, width: 640, height: 480 });
    await asserted;
    resetRendererMeasuredBrowserBoundsForTests();
  });
});

describe("fresh-epoch measured bounds waits", () => {
  it("resolves a target report recorded inside the current epoch", async () => {
    resetRendererMeasuredBrowserBoundsForTests();
    const waitPromise = waitForMeasuredBrowserBoundsInFreshEpoch("tab-target", 200);
    recordRendererMeasuredBrowserBounds("tab-target", { x: 1, y: 2, width: 640, height: 480 });
    await expect(waitPromise).resolves.toEqual({ x: 1, y: 2, width: 640, height: 480 });
    resetRendererMeasuredBrowserBoundsForTests();
  });

  it("satisfies the wait when the target report arrives before waiter registration", async () => {
    resetRendererMeasuredBrowserBoundsForTests();
    // Simulates the renderer responding during measurement setup — after the
    // surface exists but before the waiter registers. The report is cached
    // against the unique measurement tab id, so it is necessarily this
    // measurement surface's report and must satisfy the wait.
    recordRendererMeasuredBrowserBounds("tab-early", { x: 3, y: 4, width: 800, height: 600 });
    await expect(waitForMeasuredBrowserBoundsInFreshEpoch("tab-early", 200)).resolves.toEqual({
      x: 3,
      y: 4,
      width: 800,
      height: 600,
    });
    resetRendererMeasuredBrowserBoundsForTests();
  });

  it("does not classify the new wait with other-surface reports from a prior epoch", async () => {
    resetRendererMeasuredBrowserBoundsForTests();
    // Prior-epoch traffic: another surface reported before this measurement
    // window opened. It must not contaminate classification — the renderer
    // emitted nothing inside the current window.
    recordRendererMeasuredBrowserBounds("tab-stale-other", { x: 0, y: 0, width: 640, height: 480 });
    clearRendererMeasuredBrowserBounds("tab-stale-other");
    const error = await waitForMeasuredBrowserBoundsInFreshEpoch("tab-fresh", 15).catch(
      (waitError: unknown) => waitError,
    );
    expect(String(error)).toContain(
      "never emitted any measurement report within this measurement window",
    );
    expect(String(error)).not.toContain("reports for other surfaces");
    resetRendererMeasuredBrowserBoundsForTests();
  });

  it("classifies in-window other-surface reports distinctly from silence and invalid-only", async () => {
    resetRendererMeasuredBrowserBoundsForTests();
    const otherErrorPromise = waitForMeasuredBrowserBoundsInFreshEpoch("tab-target-2", 20).catch(
      (waitError: unknown) => waitError,
    );
    recordRendererMeasuredBrowserBounds("tab-other-2", { x: 0, y: 0, width: 640, height: 480 });
    const otherError = await otherErrorPromise;
    expect(String(otherError)).toContain(
      "reports for other surfaces but never for this measurement surface",
    );

    resetRendererMeasuredBrowserBoundsForTests();
    const invalidErrorPromise = waitForMeasuredBrowserBoundsInFreshEpoch("tab-target-3", 20).catch(
      (waitError: unknown) => waitError,
    );
    recordRendererMeasuredBrowserBounds("tab-target-3", {
      x: Number.NaN,
      y: 0,
      width: 0,
      height: 0,
    });
    const invalidError = await invalidErrorPromise;
    expect(String(invalidError)).toContain("invalid or unmatched reports");

    resetRendererMeasuredBrowserBoundsForTests();
    const silentError = await waitForMeasuredBrowserBoundsInFreshEpoch("tab-target-4", 15).catch(
      (waitError: unknown) => waitError,
    );
    expect(String(silentError)).toContain(
      "never emitted any measurement report within this measurement window",
    );
    resetRendererMeasuredBrowserBoundsForTests();
  });

  it("serializes measurement windows: a later fresh epoch is not resolved by the earlier window", async () => {
    resetRendererMeasuredBrowserBoundsForTests();
    // First window for one surface completes; a later window for a different
    // surface opens fresh — the first window's target report must not satisfy
    // or classify the second window.
    const firstWait = waitForMeasuredBrowserBoundsInFreshEpoch("tab-serial-1", 200);
    recordRendererMeasuredBrowserBounds("tab-serial-1", { x: 0, y: 0, width: 100, height: 100 });
    await expect(firstWait).resolves.toEqual({ x: 0, y: 0, width: 100, height: 100 });
    const secondError = await waitForMeasuredBrowserBoundsInFreshEpoch("tab-serial-2", 15).catch(
      (waitError: unknown) => waitError,
    );
    expect(String(secondError)).toContain(
      "never emitted any measurement report within this measurement window",
    );
    resetRendererMeasuredBrowserBoundsForTests();
  });
});
