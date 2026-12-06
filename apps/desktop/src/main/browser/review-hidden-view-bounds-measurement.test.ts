import { describe, expect, it, vi } from "vitest";

import {
  getRendererMeasuredBrowserBounds,
  measureHiddenViewBrowserSurfaceBounds,
  recordRendererMeasuredBrowserBounds,
  resetRendererMeasuredBrowserBoundsForTests,
  waitForRendererMeasuredBrowserBounds,
} from "./review-hidden-view-bounds-measurement";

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
});
